/**
 * Cloud Functions — Strava ingest Dual-Write (Phase 3: Supabase Primary Canary 지원).
 * Service Role로 RLS 우회 upsert (Webhook·배치 Strava 동기화용).
 *
 * Secret: SUPABASE_SERVICE_ROLE_KEY
 * Params: SUPABASE_URL, STELVIO_UID_NAMESPACE, STELVIO_UID_UUID_MODE
 *
 * @see docs/DUAL_RUN_REMOTE_CONFIG.md, functions/stravaDualWrite.js
 *
 * Phase 3 쓰기 순서: dual_write_status·canary_percent 로 Supabase Primary / Firestore Shadow 결정.
 * 롤백: dual_write_status=OFF 또는 DUAL_WRITE_SUPABASE_PRIMARY=false
 */
const { v5: uuidv5 } = require("uuid");
const { defineSecret, defineString } = require("firebase-functions/params");
const { createClient } = require("@supabase/supabase-js");
const { sanitizePeakPowerWattsOnRow } = require("./peakPowerMonotonic");

const supabaseServiceRoleKey = defineSecret("SUPABASE_SERVICE_ROLE_KEY");
const supabaseUrlParam = defineString("SUPABASE_URL", {
  description: "Supabase project URL",
});
const uidNamespaceParam = defineString("STELVIO_UID_NAMESPACE", {
  default: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
});
const uidModeParam = defineString("STELVIO_UID_UUID_MODE", {
  default: "v5",
});

const REMOTE_CONFIG_KEY_STATUS = "dual_write_status";
const REMOTE_CONFIG_KEY_SHADOW_UIDS = "dual_write_shadow_uids";
const REMOTE_CONFIG_KEY_CANARY_PERCENT = "dual_write_canary_percent";

const DEFAULT_SHADOW_WHITELIST = ["Ys8GQZYyf3ZoEunSVGKnWNbtSkv2"];
const DEFAULT_CANARY_PERCENT = 10;
/** Phase 3-3: 이 비율 이상 CANARY 시 onUserLogWritten ④⑤ Supabase 트리거에 위임 */
const DEFAULT_FIREBASE_SIDE_EFFECTS_OFF_CANARY_PERCENT = 50;
const SHADOW_TTL_DAYS = 30;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @type {{ status: string, shadowUids: string[], canaryPercent: number, lastFetchAt: number }} */
let dualRunCache = {
  status: "OFF",
  shadowUids: DEFAULT_SHADOW_WHITELIST.slice(),
  canaryPercent: DEFAULT_CANARY_PERCENT,
  lastFetchAt: 0,
};

let supabaseAdminClient = null;

function parseDualWriteStatus(raw) {
  const n = String(raw || "")
    .trim()
    .toUpperCase();
  if (["OFF", "SHADOW", "CANARY", "FULL"].includes(n)) return n;
  return "OFF";
}

function parseShadowUidList(raw) {
  if (!raw || !String(raw).trim()) return [];
  const trimmed = String(raw).trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch (_) {
      /* comma split */
    }
  }
  return trimmed
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function mergeUidLists() {
  const sets = new Set();
  for (let i = 0; i < arguments.length; i++) {
    const arr = arguments[i];
    if (!arr) continue;
    for (const u of arr) {
      const t = String(u).trim();
      if (t) sets.add(t);
    }
  }
  return Array.from(sets);
}

function isUidInCanaryPercent(firebaseUid, percent) {
  const uid = String(firebaseUid || "").trim();
  if (!uid) return false;
  const clamped = Math.min(100, Math.max(0, Math.trunc(percent)));
  if (clamped <= 0) return false;
  if (clamped >= 100) return true;
  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  }
  return hash % 100 < clamped;
}

function parseIngestBool(raw) {
  if (raw === true || raw === 1) return true;
  const s = String(raw ?? "")
    .trim()
    .toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

function isSupabasePrimaryIngestEnvDisabled() {
  const raw = process.env.DUAL_WRITE_SUPABASE_PRIMARY;
  if (raw == null || String(raw).trim() === "") return false;
  return !parseIngestBool(raw);
}

function getFirebaseSideEffectsOffCanaryPercent() {
  const raw = process.env.FIREBASE_LOG_SIDE_EFFECTS_OFF_CANARY_PERCENT;
  if (raw != null && String(raw).trim() !== "") {
    const n = Math.trunc(Number(raw));
    if (Number.isFinite(n)) return Math.min(100, Math.max(0, n));
  }
  return DEFAULT_FIREBASE_SIDE_EFFECTS_OFF_CANARY_PERCENT;
}

/**
 * Phase 4-2: FULL + Primary 성공 시 users/logs shadow 중단 (기본 ON).
 * 롤백: FIRESTORE_SHADOW_WRITE=true
 */
function isPhase4FirestoreLogShadowStopped() {
  if (parseIngestBool(process.env.FIRESTORE_SHADOW_WRITE) === true) return false;
  const raw = process.env.PHASE4_STOP_FIRESTORE_LOG_SHADOW;
  if (raw != null && String(raw).trim() !== "") {
    return parseIngestBool(raw);
  }
  return true;
}

function isFirestoreShadowWriteEnabled() {
  if (parseIngestBool(process.env.FIRESTORE_SHADOW_WRITE) === false) return false;
  if (String(process.env.FIRESTORE_SHADOW_WRITE || "").trim().toLowerCase() === "false") {
    return false;
  }
  if (
    isPhase4FirestoreLogShadowStopped() &&
    dualRunCache.status === "FULL"
  ) {
    return false;
  }
  return true;
}

/**
 * Phase 4-3: Supabase Primary ingest 성공 후 Firestore users/logs mirror 여부.
 * 기본 false — Primary OK면 mirror 생략, 실패 시에만 fallback write.
 * 롤백: STRAVA_FIRESTORE_MIRROR=true
 * @param {boolean} supabaseOk
 */
function shouldMirrorStravaLogToFirestoreAfterSupabaseOk(supabaseOk) {
  if (!supabaseOk) return true;
  return parseIngestBool(process.env.STRAVA_FIRESTORE_MIRROR) === true;
}

/**
 * Phase 4 FULL — Supabase Primary 실패 시 Firestore fallback 금지 (일원화).
 * 롤백: FIRESTORE_SHADOW_WRITE=true 또는 STRAVA_FIRESTORE_MIRROR=true
 * @param {{ usePrimary?: boolean }} primaryDecision
 */
function shouldSkipFirestoreStravaFallbackOnSupabaseFailure(primaryDecision) {
  if (!primaryDecision || primaryDecision.usePrimary !== true) return false;
  if (parseIngestBool(process.env.STRAVA_FIRESTORE_MIRROR) === true) return false;
  return isPhase4FirestoreLogShadowStopped();
}

function isOnUserLogWrittenEnabled() {
  const raw = process.env.ON_USER_LOG_WRITTEN_ENABLED;
  if (raw != null && String(raw).trim() !== "") {
    return parseIngestBool(raw);
  }
  return false;
}

/**
 * Phase 3 — Supabase Primary ingest 대상 UID (CANARY·SHADOW·FULL).
 * OFF 이면 Firestore Primary(레거시) 유지.
 */
function evaluateSupabasePrimaryIngest(firebaseUid) {
  if (isSupabasePrimaryIngestEnvDisabled()) {
    return { usePrimary: false, reason: "DUAL_WRITE_SUPABASE_PRIMARY=false" };
  }
  if (process.env.SUPABASE_INGEST_DUAL_WRITE === "false") {
    return { usePrimary: false, reason: "SUPABASE_INGEST_DUAL_WRITE=false" };
  }

  const status = dualRunCache.status;
  const uid = String(firebaseUid || "").trim();

  if (status === "OFF") {
    return { usePrimary: false, reason: "dual_write_status=OFF" };
  }
  if (status === "FULL") {
    return { usePrimary: true, reason: "dual_write_status=FULL", status };
  }
  if (status === "SHADOW") {
    const inShadow =
      dualRunCache.shadowUids.includes(uid) ||
      DEFAULT_SHADOW_WHITELIST.includes(uid);
    return {
      usePrimary: inShadow,
      reason: inShadow ? "dual_write_status=SHADOW(uid)" : "dual_write_status=SHADOW(skip)",
      status,
    };
  }
  if (status === "CANARY") {
    const inCanary = isUidInCanaryPercent(uid, dualRunCache.canaryPercent);
    return {
      usePrimary: inCanary,
      reason: inCanary
        ? `dual_write_status=CANARY(${dualRunCache.canaryPercent}%)`
        : `dual_write_status=CANARY(skip_${dualRunCache.canaryPercent}%)`,
      status,
      canaryPercent: dualRunCache.canaryPercent,
    };
  }

  return { usePrimary: false, reason: `dual_write_status=${status || "unknown"}` };
}

/**
 * onUserLogWritten ③ Supabase upsert 생략 — Primary 경로에서 이미 rides upsert 됨.
 */
function shouldSkipOnUserLogWrittenSupabaseUpsert(firebaseUid) {
  return evaluateSupabasePrimaryIngest(firebaseUid).usePrimary === true;
}

/**
 * onUserLogWritten ④⑤ 생략 — Supabase PG 트리거(yearly_peaks·open_ride)에 위임.
 * CANARY ≥50% 또는 FULL/SHADOW(primary UID) 에서 Primary ingest 사용자만.
 */
function shouldSkipFirebaseLogSideEffects(firebaseUid) {
  const primary = evaluateSupabasePrimaryIngest(firebaseUid);
  if (!primary.usePrimary) return false;

  const status = dualRunCache.status;
  if (status === "FULL" || status === "SHADOW") return true;
  if (status === "CANARY") {
    return dualRunCache.canaryPercent >= getFirebaseSideEffectsOffCanaryPercent();
  }
  return false;
}

function getShadowTtlDays() {
  const raw = process.env.FIRESTORE_SHADOW_TTL_DAYS;
  const n = raw != null ? Math.trunc(Number(raw)) : SHADOW_TTL_DAYS;
  return Number.isFinite(n) && n > 0 ? n : SHADOW_TTL_DAYS;
}

/**
 * Secondary **쓰기**(Strava·훈련 ingest) — 전 사용자 대상.
 * SHADOW/CANARY/FULL 은 “Secondary 기록 켜짐” 의미만 가지며, UID별 쓰기 제한은 하지 않음.
 * 읽기 Canary(랭킹 MV)는 rankingReadConfig (SUPABASE_WHITELIST_UIDS / USE_SUPABASE_GLOBAL) 전용.
 */
function evaluateSecondaryIngestWrite(firebaseUid) {
  const status = dualRunCache.status;
  const uid = String(firebaseUid || "").trim();

  if (process.env.SUPABASE_INGEST_DUAL_WRITE === "false") {
    return {
      execute: false,
      status: "OFF",
      reason: "SUPABASE_INGEST_DUAL_WRITE=false",
    };
  }

  if (status === "OFF") {
    return { execute: false, status, reason: "dual_write_status=OFF" };
  }

  return {
    execute: true,
    status,
    reason: `dual_write_status=${status}, ingest=all_users`,
    userId: uid,
  };
}

/** @deprecated 읽기 라우팅용 — 쓰기는 evaluateSecondaryIngestWrite 사용 */
function evaluateSupabaseDualWrite(firebaseUid) {
  return evaluateSecondaryIngestWrite(firebaseUid);
}

function readRcParameterValue(template, key) {
  const param = template.parameters && template.parameters[key];
  if (!param) return undefined;
  const dv = param.defaultValue;
  if (dv && dv.value !== undefined && dv.value !== null) {
    return String(dv.value);
  }
  const cv = param.conditionalValues;
  if (cv && typeof cv === "object") {
    for (const k of Object.keys(cv)) {
      const entry = cv[k];
      if (entry && entry.value !== undefined && entry.value !== null) {
        return String(entry.value);
      }
    }
  }
  return undefined;
}

async function refreshDualRunFromRemoteConfig(admin, force = false) {
  const minInterval = 5 * 60 * 1000;
  const now = Date.now();
  if (!force && now - dualRunCache.lastFetchAt < minInterval) {
    return dualRunCache;
  }

  const envRaw = process.env.DUAL_WRITE_STATUS;
  const envStatus = parseDualWriteStatus(envRaw);
  if (envRaw != null && String(envRaw).trim() !== "") {
    dualRunCache.status = envStatus;
    const envCanary = Number(process.env.DUAL_WRITE_CANARY_PERCENT);
    if (Number.isFinite(envCanary) && envCanary >= 0) {
      dualRunCache.canaryPercent = Math.min(100, Math.trunc(envCanary));
    }
    dualRunCache.lastFetchAt = now;
    console.log("[supabaseDualWriteServer] DUAL_WRITE_STATUS env", envStatus);
    return dualRunCache;
  }

  if (!admin || !admin.remoteConfig) {
    return dualRunCache;
  }

  try {
    const template = await admin.remoteConfig().getTemplate();
    const status = parseDualWriteStatus(
      readRcParameterValue(template, REMOTE_CONFIG_KEY_STATUS)
    );
    const rcShadow = parseShadowUidList(
      readRcParameterValue(template, REMOTE_CONFIG_KEY_SHADOW_UIDS)
    );
    let canaryPercent = Number(
      readRcParameterValue(template, REMOTE_CONFIG_KEY_CANARY_PERCENT)
    );
    if (!Number.isFinite(canaryPercent) || canaryPercent <= 0) {
      canaryPercent = DEFAULT_CANARY_PERCENT;
    }

    dualRunCache = {
      status,
      shadowUids: mergeUidLists(DEFAULT_SHADOW_WHITELIST, rcShadow),
      canaryPercent: Math.min(100, Math.max(0, Math.trunc(canaryPercent))),
      lastFetchAt: now,
    };
    console.log("[supabaseDualWriteServer] Remote Config", {
      status: dualRunCache.status,
      shadowCount: dualRunCache.shadowUids.length,
      canaryPercent: dualRunCache.canaryPercent,
    });
  } catch (err) {
    console.warn("[supabaseDualWriteServer] Remote Config fetch 실패:", err);
  }
  return dualRunCache;
}

function resolveUserUuid(firebaseUid, uidNamespace, uidMode) {
  const raw = String(firebaseUid || "").trim();
  if (!raw) return null;
  if (uidMode === "literal" || UUID_RE.test(raw)) {
    return raw.toLowerCase();
  }
  return uuidv5(raw, uidNamespace);
}

function num(v, fallback = null) {
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function int(v, fallback = 0) {
  const n = num(v, fallback);
  return n == null ? fallback : Math.trunc(n);
}

function str(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

/** Firestore log.date → 서울 YMD (랭킹 day bucket·daily_summaries와 동일) */
function toSeoulRideDateYmd(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "string") {
    const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
    }
    return null;
  }
  let d = null;
  if (typeof raw === "object" && raw !== null && typeof raw.toDate === "function") {
    d = raw.toDate();
  } else if (raw instanceof Date) {
    d = raw;
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

function toRideDate(raw) {
  return toSeoulRideDateYmd(raw);
}

function mapTrainingLogToRideRow(firebaseUid, logDocId, log, uidConfig) {
  const userId = resolveUserUuid(
    firebaseUid,
    uidConfig.uidNamespace,
    uidConfig.uidMode
  );
  const rideDate = toRideDate(log.date);
  if (!userId || !rideDate) return null;

  const sourceRaw = str(log.source)?.toLowerCase();
  const source = sourceRaw === "strava" ? "strava" : "stelvio";
  let activityId = str(log.activity_id);
  if (!activityId) {
    activityId = source === "strava" ? logDocId : "stelvio:" + logDocId;
  }

  const duration = int(log.duration_sec) || int(log.time) || 0;
  const weightForPeaks = num(log.weight) || num(log.weight_at_ride_kg) || null;

  const row = {
    user_id: userId,
    source,
    activity_id: activityId,
    activity_type: str(log.activity_type),
    title: str(log.title),
    ride_date: rideDate,
    workout_id: str(log.workout_id),
    duration_sec: duration,
    distance_km: num(log.distance_km),
    elevation_gain_m: num(log.elevation_gain),
    avg_speed_kmh: num(log.avg_speed_kmh),
    weight_at_ride_kg: num(log.weight),
    ftp_at_time: num(log.ftp_at_time),
    avg_watts: num(log.avg_watts),
    weighted_watts: num(log.weighted_watts),
    max_watts: num(log.max_watts),
    tss: num(log.tss) ?? 0,
    intensity_factor: num(log.if),
    kilojoules: num(log.kilojoules),
    ...(Number(log.calories) > 0 ? { calories: num(log.calories) } : {}),
    earned_points: int(log.earned_points, 0),
    avg_hr: int(log.avg_hr, 0) || null,
    max_hr: int(log.max_hr, 0) || null,
    max_hr_5sec: int(log.max_hr_5sec, 0) || null,
    avg_cadence: int(log.avg_cadence, 0) || null,
    efficiency_factor: num(log.efficiency_factor),
    rpe: int(log.rpe, 0) || null,
    max_1min_watts: num(log.max_1min_watts),
    max_5min_watts: num(log.max_5min_watts),
    max_10min_watts: num(log.max_10min_watts),
    max_20min_watts: num(log.max_20min_watts),
    max_30min_watts: num(log.max_30min_watts),
    max_40min_watts: num(log.max_40min_watts),
    max_60min_watts: num(log.max_60min_watts),
    max_hr_1min: int(log.max_hr_1min, 0) || null,
    max_hr_5min: int(log.max_hr_5min, 0) || null,
    max_hr_10min: int(log.max_hr_10min, 0) || null,
    max_hr_20min: int(log.max_hr_20min, 0) || null,
    max_hr_40min: int(log.max_hr_40min, 0) || null,
    max_hr_60min: int(log.max_hr_60min, 0) || null,
    tss_applied: Boolean(log.tss_applied),
    summary_polyline: str(log.summary_polyline),
    elevation_profile_json:
      log.elevation_profile != null
        ? log.elevation_profile
        : log.elevation_profile_json != null
          ? log.elevation_profile_json
          : null,
    route_profile_updated_at: log.route_profile_updated_at || null,
    time_in_zones_json:
      log.time_in_zones && typeof log.time_in_zones === "object"
        ? log.time_in_zones
        : null,
    segment_avg_watts_json:
      Array.isArray(log.segment_avg_watts) && log.segment_avg_watts.length
        ? log.segment_avg_watts
        : null,
  };
  if (weightForPeaks != null && weightForPeaks > 0) {
    sanitizePeakPowerWattsOnRow(row, weightForPeaks);
  }
  // 평속 랭킹(2026-10-24): 로그에 값이 있을 때만 싣는다(없는 로그로 덮어써 기존 값이 지워지지 않게)
  for (const m of [1, 5, 10, 20, 40, 60]) {
    for (const k of [`max_${m}min_speed_kmh`, `rank_${m}min_speed_kmh`]) {
      const v = num(log[k]);
      if (v != null && v > 0) row[k] = v;
    }
  }
  { const ms = num(log.max_speed_kmh); if (ms != null && ms > 0) row.max_speed_kmh = ms; } // 최고 속도(값 있을 때만)
  if (log.race_speed_series && Array.isArray(log.race_speed_series.x) && log.race_speed_series.x.length) row.race_speed_series_json = log.race_speed_series; // Race 속도 그래프
  return row;
}

const RETRYABLE_FETCH_MAX_ATTEMPTS = 3;
const RETRYABLE_FETCH_BASE_DELAY_MS = 300;

/** Supabase 호출 중 순간 네트워크 오류(TypeError: fetch failed 등)만 재시도 — HTTP 응답이 온 경우(4xx/5xx)는 그대로 통과 */
async function fetchWithRetry(input, init) {
  let lastErr;
  for (let attempt = 1; attempt <= RETRYABLE_FETCH_MAX_ATTEMPTS; attempt++) {
    try {
      return await fetch(input, init);
    } catch (err) {
      lastErr = err;
      if (attempt === RETRYABLE_FETCH_MAX_ATTEMPTS) break;
      console.warn(
        `[supabaseDualWriteServer] fetch 재시도 (${attempt}/${RETRYABLE_FETCH_MAX_ATTEMPTS}):`,
        err && err.message ? err.message : err
      );
      await new Promise((r) => setTimeout(r, RETRYABLE_FETCH_BASE_DELAY_MS * attempt));
    }
  }
  throw lastErr;
}

function getSupabaseAdminClient() {
  const url = String(supabaseUrlParam.value() || "").trim();
  let serviceKey;
  try {
    serviceKey = String(supabaseServiceRoleKey.value() || "").trim();
  } catch (err) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY Secret 미연결: " + err.message);
  }
  if (!url || !serviceKey) {
    throw new Error("SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY 미설정");
  }
  if (!supabaseAdminClient) {
    supabaseAdminClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchWithRetry },
    });
  }
  return supabaseAdminClient;
}

async function writeRideToSupabase(rideRow) {
  const supabase = getSupabaseAdminClient();
  const { error } = await supabase.from("rides").upsert(rideRow, {
    onConflict: "user_id,activity_id",
    ignoreDuplicates: false,
  });
  if (error) {
    if (error.code === "23505") return;
    throw error;
  }
}

async function resolveSupabaseUserIdForFirebaseUid(firebaseUid) {
  const uidConfig = {
    uidNamespace: String(uidNamespaceParam.value() || "").trim(),
    uidMode: String(uidModeParam.value() || "v5").trim(),
  };
  const supabase = getSupabaseAdminClient();
  return resolveRideUserIdForFirebaseUid(supabase, firebaseUid, uidConfig);
}

/** Phase 4 — shadow 중단 시 Strava activity_id 중복·TSS 조회용 */
async function fetchStravaActivityIdsForUser(firebaseUid, sinceDateStr) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId) return new Set();

  const supabase = getSupabaseAdminClient();
  let query = supabase
    .from("rides")
    .select("activity_id")
    .eq("user_id", userId)
    .eq("source", "strava");
  if (sinceDateStr) {
    query = query.gte("ride_date", sinceDateStr);
  }
  const { data, error } = await query.limit(5000);
  if (error) throw error;

  const ids = new Set();
  for (const row of data || []) {
    const id = str(row.activity_id);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Stelvio(비-Strava) 로그가 존재하는 날짜 집합 — getStelvioLogDates의 Supabase 대체.
 * users/{uid}/logs 1년 range 스캔(WHERE date >= ?, 비용 최다 쿼리 중 하나) 대신 rides에서 조회.
 */
async function fetchStelvioLogDatesForUser(firebaseUid, sinceDateStr) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId) return new Set();

  const supabase = getSupabaseAdminClient();
  let query = supabase
    .from("rides")
    .select("ride_date")
    .eq("user_id", userId)
    .neq("source", "strava");
  if (sinceDateStr) {
    query = query.gte("ride_date", sinceDateStr);
  }
  const { data, error } = await query.limit(5000);
  if (error) throw error;

  const dates = new Set();
  for (const row of data || []) {
    const d = str(row.ride_date);
    if (d) dates.add(d);
  }
  return dates;
}

/** Phase 4 — shadow 중단 시 특정 activity_id 존재 여부 (range query 대신 in 필터) */
async function fetchStravaActivityIdsExistForUser(firebaseUid, activityIds) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId) return new Set();

  const list = [...new Set((activityIds || []).map((id) => str(id)).filter(Boolean))];
  if (list.length === 0) return new Set();

  const supabase = getSupabaseAdminClient();
  const ids = new Set();
  const chunkSize = 100;
  for (let i = 0; i < list.length; i += chunkSize) {
    const chunk = list.slice(i, i + chunkSize);
    const { data, error } = await supabase
      .from("rides")
      .select("activity_id")
      .eq("user_id", userId)
      .eq("source", "strava")
      .in("activity_id", chunk);
    if (error) throw error;
    for (const row of data || []) {
      const id = str(row.activity_id);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/** Strava Run — Supabase public.activities 존재 여부 (갭 탐지용) */
async function fetchStravaRunningActivityIdsExistForUser(firebaseUid, activityIds) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId) return new Set();

  const list = [...new Set((activityIds || []).map((id) => str(id)).filter(Boolean))];
  if (list.length === 0) return new Set();

  const supabase = getSupabaseAdminClient();
  const ids = new Set();
  const chunkSize = 100;
  for (let i = 0; i < list.length; i += chunkSize) {
    const chunk = list.slice(i, i + chunkSize);
    const { data, error } = await supabase
      .from("activities")
      .select("activity_id")
      .eq("user_id", userId)
      .in("activity_id", chunk);
    if (error) throw error;
    for (const row of data || []) {
      const id = str(row.activity_id);
      if (id) ids.add(id);
    }
  }
  return ids;
}

async function fetchStravaTssSumForDate(firebaseUid, dateStr) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId || !dateStr) return 0;

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("rides")
    .select("tss, activity_type, distance_km")
    .eq("user_id", userId)
    .eq("source", "strava")
    .eq("ride_date", dateStr);
  if (error) throw error;

  const excluded = new Set(["run", "swim", "walk", "trailrun", "weighttraining"]);
  let sum = 0;
  for (const row of data || []) {
    const activityType = str(row.activity_type);
    if (activityType && excluded.has(activityType.toLowerCase())) continue;
    const dist = num(row.distance_km, 0) || 0;
    if (dist <= 0) continue;
    sum += num(row.tss, 0) || 0;
  }
  return sum;
}

/**
 * 오늘(KST) 날짜에 STRAVA 연동으로 수집된 기록이 CYCLE/RUN 각각 있는지 여부.
 * 베이스캠프 "나의 기록" 버튼 배지용 — 개수가 아니라 존재 여부만 필요하므로 boolean으로 반환.
 * activity_type 분류는 fetchStravaTssSumForDate와 동일한 기준 재사용.
 */
async function fetchStravaActivityPresenceForDate(firebaseUid, dateStr) {
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId || !dateStr) return { hasCycle: false, hasRun: false };

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("rides")
    .select("activity_type")
    .eq("user_id", userId)
    .eq("source", "strava")
    .eq("ride_date", dateStr);
  if (error) throw error;

  const runTypes = new Set(["run", "trailrun"]);
  const nonCycleTypes = new Set(["run", "trailrun", "swim", "walk", "weighttraining"]);
  let hasCycle = false;
  let hasRun = false;
  for (const row of data || []) {
    const activityType = String(str(row.activity_type) || "").toLowerCase();
    if (runTypes.has(activityType)) hasRun = true;
    else if (!nonCycleTypes.has(activityType)) hasCycle = true;
    if (hasCycle && hasRun) break;
  }
  return { hasCycle, hasRun };
}

function isSupabaseForeignKeyUserError(error) {
  if (!error) return false;
  const code = String(error.code || "");
  const message = String(error.message || error.details || "");
  return (
    code === "23503" &&
    (
      message.includes("rides_user_id_fkey") ||
      message.includes("rides") ||
      message.includes("user_id")
    )
  );
}

async function resolveRideUserIdForFirebaseUid(supabase, firebaseUid, uidConfig) {
  const fallbackId = resolveUserUuid(
    firebaseUid,
    uidConfig.uidNamespace,
    uidConfig.uidMode
  );
  try {
    const { data, error } = await supabase
      .from("users")
      .select("id")
      .eq("firebase_uid", String(firebaseUid || "").trim())
      .maybeSingle();
    if (error) {
      console.warn("[supabaseDualWriteServer] firebase_uid 사용자 매핑 조회 실패:", {
        firebaseUid,
        message: error.message || String(error),
      });
      return fallbackId;
    }
    return data && data.id ? String(data.id) : fallbackId;
  } catch (err) {
    console.warn("[supabaseDualWriteServer] firebase_uid 사용자 매핑 예외:", {
      firebaseUid,
      message: err && err.message ? err.message : String(err),
    });
    return fallbackId;
  }
}

const EXCLUDED_RANKING_ACTIVITY_TYPES = new Set([
  "run",
  "swim",
  "walk",
  "trailrun",
  "weighttraining",
]);

function isCyclingLogForRankingSync(logDoc) {
  const source = String((logDoc && logDoc.source) || "").toLowerCase();
  if (source !== "strava") return true;
  const type = String((logDoc && logDoc.activity_type) || "")
    .trim()
    .toLowerCase();
  if (!type) return true;
  return !EXCLUDED_RANKING_ACTIVITY_TYPES.has(type);
}

/** Supabase rides mirror 실패·스킵 시 갭 탐지 재시도 큐에 등록 */
async function markSupabaseRidesMirrorRetry(db, userId, logDocId, logDoc, reason) {
  if (!db || !userId) return;
  try {
    const rankingDayRollup = require("./rankingDayRollup");
    const stravaSyncRetry = require("./stravaSyncRetry");
    const ymd = rankingDayRollup.normalizeLogDateToSeoulYmd(logDoc && logDoc.date);
    if (!ymd) return;
    await stravaSyncRetry.markStravaSyncRetryPending(db, userId, {
      dateFrom: ymd,
      dateTo: ymd,
      reason: String(reason || "supabase_mirror").slice(0, 40),
      status: 500,
      activityId: logDocId,
    });
  } catch (err) {
    console.warn(
      "[supabaseDualWriteServer] mark mirror retry failed:",
      userId,
      logDocId,
      err && err.message ? err.message : err
    );
  }
}

/**
 * Firestore training·Strava log → Supabase rides upsert (주간 TSS·랭킹 원천).
 * @param {import('firebase-admin')} admin
 * @param {string} userId Firebase UID
 * @param {string} logDocId Firestore logs 문서 ID
 * @param {object} logDoc 저장된 log 필드
 */
async function runSecondaryAfterLogSave(admin, userId, logDocId, logDoc, options = {}) {
  await refreshDualRunFromRemoteConfig(admin, true);
  const db = admin && typeof admin.firestore === "function" ? admin.firestore() : null;
  let decision = evaluateSecondaryIngestWrite(userId);
  const forceStravaIngest =
    options.force === true || process.env.SUPABASE_STRAVA_INGEST_ALWAYS !== "false";
  if (!decision.execute) {
    if (
      forceStravaIngest &&
      process.env.SUPABASE_INGEST_DUAL_WRITE !== "false"
    ) {
      decision = {
        execute: true,
        status: "FORCED",
        reason: `${decision.reason}; strava_ingest_forced`,
        userId,
      };
    } else {
      console.log(
        "[supabaseDualWriteServer] strava secondary 스킵:",
        decision.reason
      );
      if (forceStravaIngest && db) {
        await markSupabaseRidesMirrorRetry(db, userId, logDocId, logDoc, "ingest_off");
      }
      return { skipped: true, reason: decision.reason };
    }
  }

  if (!logDocId || !logDoc) {
    console.warn("[supabaseDualWriteServer] strava logDocId/log 없음");
    return { skipped: true, reason: "missing log payload" };
  }

  const uidConfig = {
    uidNamespace: uidNamespaceParam.value(),
    uidMode: uidModeParam.value() === "literal" ? "literal" : "v5",
  };

  const row = mapTrainingLogToRideRow(userId, logDocId, logDoc, uidConfig);
  if (!row) {
    console.warn("[supabaseDualWriteServer] strava ride row 매핑 실패", {
      userId,
      logDocId,
      date: logDoc.date,
    });
    if (forceStravaIngest && db) {
      await markSupabaseRidesMirrorRetry(db, userId, logDocId, logDoc, "map_failed");
    }
    return { skipped: true, reason: "map failed" };
  }

  const supabase = getSupabaseAdminClient();
  row.user_id = await resolveRideUserIdForFirebaseUid(supabase, userId, uidConfig);
  try {
    await writeRideToSupabase(row);
  } catch (error) {
    if (!isSupabaseForeignKeyUserError(error)) {
      if (forceStravaIngest && db) {
        await markSupabaseRidesMirrorRetry(db, userId, logDocId, logDoc, "write_failed");
      }
      throw error;
    }
    console.warn("[supabaseDualWriteServer] rides user_id FK 실패, Supabase 사용자 보정 후 재시도:", {
      userId,
      logDocId,
      mappedUserId: row.user_id,
      message: error.message || String(error),
    });
    const supabaseUserProvision = require("./supabaseUserProvision");
    await supabaseUserProvision.provisionSupabaseUserAfterProfile(admin, userId);
    row.user_id = await resolveRideUserIdForFirebaseUid(supabase, userId, uidConfig);
    await writeRideToSupabase(row);
  }
  console.log("[supabaseDualWriteServer] rides upsert OK", {
    userId,
    activity_id: row.activity_id,
    ride_date: row.ride_date,
    source: row.source,
    status: decision.status,
  });
  try {
    const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
    if (typeof rankingBuildMetaSupabase.touchRankingMetricsLiveMeta === "function") {
      await rankingBuildMetaSupabase.touchRankingMetricsLiveMeta();
    }
  } catch (eLiveTouch) {
    console.warn(
      "[supabaseDualWriteServer] ranking_metrics_live touch warn:",
      eLiveTouch && eLiveTouch.message ? eLiveTouch.message : eLiveTouch
    );
  }
  return { skipped: false, activity_id: row.activity_id };
}

/** @deprecated runSecondaryAfterLogSave 와 동일 */
async function runSecondaryAfterStravaLogSave(admin, userId, logDocId, logDoc, options = {}) {
  return runSecondaryAfterLogSave(admin, userId, logDocId, logDoc, options);
}

/**
 * 기간 내 사이클 로그 수집 — Supabase rides 우선, Firestore reads 최소 폴백.
 * @param {{ purpose?: 'read'|'gap_mirror'|'firestore_to_supabase_sync' }} [options]
 * @returns {Promise<Array<{ id: string, data: object }>>}
 */
async function collectFirestoreCyclingLogDocsInDateRange(
  db,
  adminApp,
  userId,
  startStr,
  endStr,
  options = {}
) {
  const logsReadRouter = require("./logsReadRouter");
  return logsReadRouter.collectCyclingLogDocEntriesInDateRange(
    db,
    adminApp,
    userId,
    startStr,
    endStr,
    options
  );
}

/** @param {string} firebaseUid @param {string} startStr @param {string} endStr */
async function listSupabaseRideActivityIdsInDateRange(firebaseUid, startStr, endStr) {
  const ids = new Set();
  const userId = await resolveSupabaseUserIdForFirebaseUid(firebaseUid);
  if (!userId) return ids;

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("rides")
    .select("activity_id")
    .eq("user_id", userId)
    .gte("ride_date", startStr)
    .lte("ride_date", endStr);
  if (error) {
    console.warn(
      "[supabaseDualWriteServer] supabase ride ids query failed:",
      firebaseUid,
      error.message || String(error)
    );
    return ids;
  }
  for (const row of data || []) {
    const id = str(row.activity_id);
    if (id) ids.add(id);
  }
  return ids;
}

/** @deprecated listSupabaseRideActivityIdsInDateRange 사용 */
async function listSupabaseStravaActivityIdsInDateRange(firebaseUid, startStr, endStr) {
  return listSupabaseRideActivityIdsInDateRange(firebaseUid, startStr, endStr);
}

/**
 * Firestore에만 있고 Supabase rides에 없는 Strava 로그 → mirror (갭 보정).
 * @returns {Promise<{ checked: number, missing: number, mirrored: number, failed: number }>}
 */
async function syncFirestoreSupabaseRidesGapsForUser(db, admin, userId, startStr, endStr) {
  if (!db || !admin || !userId || !startStr || !endStr) {
    return { checked: 0, missing: 0, mirrored: 0, failed: 0 };
  }

  const logs = await collectFirestoreCyclingLogDocsInDateRange(
    db,
    admin,
    userId,
    startStr,
    endStr,
    { purpose: "gap_mirror" }
  );
  if (!logs.length) {
    return { checked: 0, missing: 0, mirrored: 0, failed: 0 };
  }

  const supabaseIds = await listSupabaseRideActivityIdsInDateRange(userId, startStr, endStr);
  const missing = logs.filter((entry) => {
    const actId = str(entry.data.activity_id) || str(entry.id);
    return actId && !supabaseIds.has(actId);
  });

  if (!missing.length) {
    return { checked: logs.length, missing: 0, mirrored: 0, failed: 0 };
  }

  let mirrored = 0;
  let failed = 0;
  for (const entry of missing) {
    try {
      const result = await runSecondaryAfterLogSave(admin, userId, entry.id, entry.data, {
        force: true,
      });
      if (result && result.skipped) {
        failed += 1;
        console.warn("[supabaseDualWriteServer] rides gap mirror skipped:", {
          userId,
          logDocId: entry.id,
          reason: result.reason,
        });
      } else {
        mirrored += 1;
      }
    } catch (err) {
      failed += 1;
      console.warn(
        "[supabaseDualWriteServer] rides gap mirror failed:",
        userId,
        entry.id,
        err && err.message ? err.message : err
      );
    }
  }

  if (mirrored > 0) {
    console.log("[supabaseDualWriteServer] rides gap mirror OK", {
      userId,
      startStr,
      endStr,
      checked: logs.length,
      missing: missing.length,
      mirrored,
      failed,
    });
  }

  return {
    checked: logs.length,
    missing: missing.length,
    mirrored,
    failed,
  };
}

async function syncUserLogsInRangeToSupabase(db, admin, userId, startStr, endStr) {
  const logs = await collectFirestoreCyclingLogDocsInDateRange(
    db,
    admin,
    userId,
    startStr,
    endStr,
    { purpose: "firestore_to_supabase_sync" }
  );
  let synced = 0;
  for (const entry of logs) {
    /* eslint-disable no-await-in-loop */
    const result = await runSecondaryAfterLogSave(admin, userId, entry.id, entry.data, {
      force: true,
    });
    /* eslint-enable no-await-in-loop */
    if (result && !result.skipped) synced += 1;
  }
  return synced;
}

const RANKING_LOG_SYNC_CONCURRENCY = 8;

/**
 * Firestore ranking_day_totals → Supabase daily_summaries TSS/KM (Stelvio rides 누락 보정).
 * @returns {Promise<number>} upserted day count
 */
/**
 * @param {boolean} [forceReconcile=false] true면 이미 존재하는 버킷도 강제 재계산 후 Supabase로 push.
 *   같은 날 두 번째 이상 활동이 들어올 때 false로 두면 첫 활동 기준으로 이미 만들어진(더 이상 최신이 아닌)
 *   버킷을 그대로 읽어 Supabase daily_summaries를 "이전 값으로" 덮어써 버리는 문제가 있다
 *   (예: 0.3 TSS 활동 → 98.2 TSS 활동이 같은 날 연달아 들어오면 두 번째 처리 시 버킷이 최신화되지 않은 채
 *   push되어 daily_summaries가 0.3으로 되돌아감). 활동 저장 직후 단일 날짜 동기화(processStravaActivity·
 *   onUserLogWritten)에서는 반드시 true로 호출해야 한다. 다수 사용자·다일 구간을 도는 주간 parity 배치에서는
 *   비용 때문에 기본값(false)을 유지한다.
 *
 *   [2026-08] TSS 산출 로직 버그 수정 후 Supabase만 재계산·백필했는데, 갱신되지 않은(오래된) Firestore
 *   버킷을 이 함수가 그대로 다시 push해 Supabase 값이 며칠 뒤 정기 배치(scheduledWeeklyTssSupabaseParity 등)
 *   실행 시 원래의 잘못된 값으로 되돌아가는 회귀가 실제로 발생했다. 근본 원인은 fn_sync_daily_summary_
 *   buckets_from_firestore RPC가 Supabase 기존 값의 최신 여부와 무관하게 무조건 덮어쓴다는 데 있었다 —
 *   각 버킷의 reconciled_at을 함께 전달해, RPC가 Supabase 기존 reconciled_at보다 오래된 버킷은 스킵하도록
 *   고쳤다(아래 buckets.push의 reconciled_at 필드 참고).
 */
async function syncRankingDayBucketsToSupabaseForUser(db, userId, startStr, endStr, forceReconcile) {
  const rankingDayRollup = require("./rankingDayRollup");
  if (!db || !userId || !startStr || !endStr) return 0;

  const userSnap = await db.collection("users").doc(userId).get();
  if (!userSnap.exists) return 0;
  const userData = userSnap.data() || {};

  await rankingDayRollup.ensureRankingBucketsFilledForRange(
    db,
    userId,
    userData,
    startStr,
    endStr,
    forceReconcile === true
  );

  const dates = rankingDayRollup.listInclusiveYmdsSeoul(startStr, endStr);
  if (!dates.length) return 0;

  const refs = dates.map((ymd) => rankingDayRollup.bucketRef(db, userId, ymd));
  const snaps = await rankingDayRollup.chunkedGetAll(db, refs, 30);
  const buckets = [];
  snaps.forEach((snap, i) => {
    if (!snap || !snap.exists) return;
    const b = snap.data() || {};
    const tssStrava = Number(b.tss_strava_sum) || 0;
    const tssStelvio = Number(b.tss_stelvio_sum) || 0;
    const kmStrava = Number(b.km_strava_sum) || 0;
    const kmStelvio = Number(b.km_stelvio_sum) || 0;
    if (tssStrava <= 0 && tssStelvio <= 0 && kmStrava <= 0 && kmStelvio <= 0) return;
    /* Firestore 버킷 자체의 reconciled_at을 함께 보내 RPC가 "이 버킷이 Supabase의 기존
     * 값보다 실제로 더 최신인지" 판단할 수 있게 한다 — 없으면 RPC가 무조건 최신으로 간주. */
    const reconciledAtIso =
      b.reconciled_at && typeof b.reconciled_at.toDate === "function"
        ? b.reconciled_at.toDate().toISOString()
        : null;
    buckets.push({
      summary_date: dates[i],
      tss_strava_sum: Math.round(tssStrava * 100) / 100,
      tss_stelvio_sum: Math.round(tssStelvio * 100) / 100,
      km_strava_sum: Math.round(kmStrava * 1000) / 1000,
      km_stelvio_sum: Math.round(kmStelvio * 1000) / 1000,
      reconciled_at: reconciledAtIso,
    });
  });
  if (!buckets.length) return 0;

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("fn_sync_daily_summary_buckets_from_firestore", {
    p_firebase_uid: userId,
    p_buckets: buckets,
  });
  if (error) {
    throw error;
  }
  const synced = Number(data) || buckets.length;
  if (synced > 0) {
    try {
      const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
      if (typeof rankingBuildMetaSupabase.touchRankingMetricsLiveMeta === "function") {
        await rankingBuildMetaSupabase.touchRankingMetricsLiveMeta();
      }
    } catch (eLiveTouch) {
      console.warn(
        "[supabaseDualWriteServer] ranking_metrics_live touch after bucket sync:",
        eLiveTouch && eLiveTouch.message ? eLiveTouch.message : eLiveTouch
      );
    }
  }
  return synced;
}

/**
 * 주간 TSS Supabase parity — rides 로그 upsert + ranking_day_totals → daily_summaries.
 */
async function syncUsersWeeklyTssParityToSupabase(db, admin, userIds, startStr, endStr) {
  if (!db || !admin || !userIds || !userIds.length || !startStr || !endStr) {
    return { ridesSynced: 0, bucketsSynced: 0 };
  }
  const uniqueIds = Array.from(
    new Set((userIds || []).map((id) => String(id || "").trim()).filter(Boolean))
  );
  let ridesSynced = 0;
  let bucketsSynced = 0;

  for (let i = 0; i < uniqueIds.length; i += RANKING_LOG_SYNC_CONCURRENCY) {
    const batch = uniqueIds.slice(i, i + RANKING_LOG_SYNC_CONCURRENCY);
    /* eslint-disable no-await-in-loop */
    const results = await Promise.all(
      batch.map(async (userId) => {
        let rides = 0;
        let buckets = 0;
        let ridesGapMirrored = 0;
        try {
          const gap = await syncFirestoreSupabaseRidesGapsForUser(
            db,
            admin,
            userId,
            startStr,
            endStr
          );
          ridesGapMirrored = Number(gap.mirrored) || 0;
          rides = ridesGapMirrored;
        } catch (gapErr) {
          console.warn(
            "[supabaseDualWriteServer] rides gap mirror:",
            userId,
            gapErr && gapErr.message ? gapErr.message : gapErr
          );
        }
        try {
          buckets = await syncRankingDayBucketsToSupabaseForUser(db, userId, startStr, endStr);
        } catch (bucketErr) {
          console.warn(
            "[supabaseDualWriteServer] weekly TSS bucket sync:",
            userId,
            bucketErr && bucketErr.message ? bucketErr.message : bucketErr
          );
        }
        return { rides, ridesGapMirrored, buckets };
      })
    );
    /* eslint-enable no-await-in-loop */
    results.forEach((r) => {
      ridesSynced += Number(r.rides) || 0;
      bucketsSynced += Number(r.buckets) || 0;
    });
  }

  return { ridesSynced, bucketsSynced };
}

/**
 * ranking_day_totals에 이번 주(또는 지정 구간) 활동이 있는 전체 사용자 Supabase TSS parity.
 * @returns {Promise<{ users: number, ridesSynced: number, bucketsSynced: number }>}
 */
async function runWeeklyTssSupabaseParityForActiveUsers(db, admin, startStr, endStr, stravaUserIdsOverride) {
  const rankingDayRollup = require("./rankingDayRollup");
  const stravaGapDetect = require("./stravaGapDetect");
  if (!db || !admin || !startStr || !endStr) {
    return { users: 0, ridesSynced: 0, bucketsSynced: 0 };
  }
  const bucketUserIds = await rankingDayRollup.findUserIdsWithRankingDayTotalsInRange(
    db,
    startStr,
    endStr
  );
  const stravaUserIds = Array.isArray(stravaUserIdsOverride)
    ? stravaUserIdsOverride
    : await stravaGapDetect.listStravaConnectedUserIds(db);
  const mergedIds = Array.from(new Set([...bucketUserIds, ...stravaUserIds]));
  if (!mergedIds.length) {
    return { users: 0, ridesSynced: 0, bucketsSynced: 0 };
  }
  const sortedIds = mergedIds.slice().sort();
  const result = await syncUsersWeeklyTssParityToSupabase(
    db,
    admin,
    sortedIds,
    startStr,
    endStr
  );
  return {
    users: sortedIds.length,
    bucketUsers: bucketUserIds.length,
    stravaUsers: stravaUserIds.length,
    ridesSynced: result.ridesSynced,
    bucketsSynced: result.bucketsSynced,
  };
}

/**
 * 주간 TSS 조회 전 — Firestore logs를 Supabase rides에 맞춤 (Stelvio 누락·ride_date UTC 오차 보정).
 * @param {import('firebase-admin').firestore.Firestore} db
 * @param {import('firebase-admin')} admin
 * @param {string[]} userIds Firebase UID
 * @param {string} startStr YYYY-MM-DD
 * @param {string} endStr YYYY-MM-DD
 */
async function syncUsersLogsToSupabaseForDateRange(db, admin, userIds, startStr, endStr) {
  if (!db || !admin || !userIds || !userIds.length || !startStr || !endStr) return { synced: 0 };
  const uniqueIds = Array.from(
    new Set((userIds || []).map((id) => String(id || "").trim()).filter(Boolean))
  );
  let synced = 0;
  for (let i = 0; i < uniqueIds.length; i += RANKING_LOG_SYNC_CONCURRENCY) {
    const batch = uniqueIds.slice(i, i + RANKING_LOG_SYNC_CONCURRENCY);
    /* eslint-disable no-await-in-loop */
    const counts = await Promise.all(
      batch.map(async (userId) => {
        try {
          return await syncUserLogsInRangeToSupabase(db, admin, userId, startStr, endStr);
        } catch (e) {
          console.warn(
            "[supabaseDualWriteServer] syncUsersLogsToSupabaseForDateRange:",
            userId,
            e && e.message ? e.message : e
          );
          return 0;
        }
      })
    );
    /* eslint-enable no-await-in-loop */
    counts.forEach((n) => {
      synced += Number(n) || 0;
    });
  }
  return { synced };
}

/** Cloud Function options.secrets 에 추가 */
function appendServiceRoleSecret(options) {
  const o = Object.assign({}, options);
  o.secrets = Array.isArray(o.secrets) ? o.secrets.slice() : [];
  if (!o.secrets.includes(supabaseServiceRoleKey)) {
    o.secrets.push(supabaseServiceRoleKey);
  }
  return o;
}

module.exports = {
  supabaseServiceRoleKey,
  supabaseUrlParam,
  uidNamespaceParam,
  uidModeParam,
  runSecondaryAfterLogSave,
  runSecondaryAfterStravaLogSave,
  syncUsersLogsToSupabaseForDateRange,
  syncRankingDayBucketsToSupabaseForUser,
  syncUsersWeeklyTssParityToSupabase,
  syncFirestoreSupabaseRidesGapsForUser,
  syncUserLogsInRangeToSupabase,
  collectFirestoreCyclingLogDocsInDateRange,
  runWeeklyTssSupabaseParityForActiveUsers,
  toSeoulRideDateYmd,
  appendServiceRoleSecret,
  mapTrainingLogToRideRow,
  resolveRideUserIdForFirebaseUid,
  isSupabaseForeignKeyUserError,
  writeRideToSupabase,
  evaluateSecondaryIngestWrite,
  evaluateSupabasePrimaryIngest,
  shouldSkipOnUserLogWrittenSupabaseUpsert,
  shouldSkipFirebaseLogSideEffects,
  isFirestoreShadowWriteEnabled,
  shouldMirrorStravaLogToFirestoreAfterSupabaseOk,
  shouldSkipFirestoreStravaFallbackOnSupabaseFailure,
  isPhase4FirestoreLogShadowStopped,
  isOnUserLogWrittenEnabled,
  getShadowTtlDays,
  evaluateSupabaseDualWrite,
  refreshDualRunFromRemoteConfig,
  resolveUserUuid,
  getSupabaseAdminClient,
  isUidInCanaryPercent,
  fetchStravaActivityIdsForUser,
  fetchStravaActivityIdsExistForUser,
  fetchStravaRunningActivityIdsExistForUser,
  fetchStravaTssSumForDate,
  fetchStravaActivityPresenceForDate,
  fetchStelvioLogDatesForUser,
};
