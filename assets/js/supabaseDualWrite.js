/**
 * Firestore Primary 성공 후 Supabase Secondary (Strangler Fig 1단계).
 * @see docs/DUAL_RUN_REMOTE_CONFIG.md, docs/SUPABASE_AUTH_BRIDGE.md
 */

const REMOTE_CONFIG_KEY_STATUS = 'dual_write_status';
const REMOTE_CONFIG_KEY_SHADOW_UIDS = 'dual_write_shadow_uids';
const REMOTE_CONFIG_KEY_CANARY_PERCENT = 'dual_write_canary_percent';
const REMOTE_CONFIG_KEY_INDOOR_STATUS = 'indoor_write_status';
const REMOTE_CONFIG_KEY_INDOOR_CANARY = 'indoor_write_canary_percent';

const DEFAULT_SHADOW_WHITELIST = ['Ys8GQZYyf3ZoEunSVGKnWNbtSkv2'];
const DEFAULT_CANARY_PERCENT = 10;
const UID_NAMESPACE_DEFAULT = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/** @type {{ status: string, shadowUids: string[], canaryPercent: number, lastFetchAt: number }} */
let dualRunCache = {
  status: 'OFF',
  shadowUids: DEFAULT_SHADOW_WHITELIST.slice(),
  canaryPercent: DEFAULT_CANARY_PERCENT,
  lastFetchAt: 0,
};

/** @type {{ status: string, canaryPercent: number, lastFetchAt: number }} */
let indoorWriteCache = {
  status: 'OFF',
  canaryPercent: DEFAULT_CANARY_PERCENT,
  lastFetchAt: 0,
};

let supabaseClientPromise = null;

function getConfig() {
  const c =
    (typeof window !== 'undefined' && window.STELVIO_SUPABASE_CONFIG) || {};
  return {
    supabaseUrl: String(c.supabaseUrl || '').trim(),
    supabaseAnonKey: String(c.supabaseAnonKey || '').trim(),
    authBridgeUrl: String(c.authBridgeUrl || '').trim(),
    uidNamespace: String(c.uidNamespace || UID_NAMESPACE_DEFAULT).trim(),
  };
}

function parseDualWriteStatus(raw) {
  const n = String(raw || '')
    .trim()
    .toUpperCase();
  if (['OFF', 'SHADOW', 'CANARY', 'FULL'].includes(n)) return n;
  return 'OFF';
}

function parseShadowUidList(raw) {
  if (!raw || !String(raw).trim()) return [];
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch (_) {
      /* comma split */
    }
  }
  return trimmed.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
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
  const uid = String(firebaseUid || '').trim();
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

/**
 * Secondary **쓰기** 게이트 — @see docs/DUAL_RUN_REMOTE_CONFIG.md
 * SHADOW: whitelist · CANARY: whitelist + hash% · FULL: 전체
 * @param {string|undefined} firebaseUid
 * @returns {{ execute: boolean, status: string, reason: string, userId?: string }}
 */
export function evaluateSupabaseDualWrite(firebaseUid) {
  const override =
    typeof window !== 'undefined' && window.STELVIO_DUAL_WRITE_LOCAL_OVERRIDE;
  const status = override
    ? parseDualWriteStatus(override.status || override)
    : dualRunCache.status;
  const uid = String(firebaseUid || '').trim();

  if (status === 'OFF') {
    return { execute: false, status, reason: 'dual_write_status=OFF' };
  }

  if (status === 'FULL') {
    return {
      execute: true,
      status,
      reason: 'dual_write_status=FULL',
      userId: uid,
    };
  }

  const shadowList = mergeUidLists(
    DEFAULT_SHADOW_WHITELIST,
    dualRunCache.shadowUids,
    override && Array.isArray(override.shadowUids) ? override.shadowUids : []
  );

  if (status === 'SHADOW') {
    if (uid && shadowList.includes(uid)) {
      return {
        execute: true,
        status,
        reason: 'dual_write_status=SHADOW, whitelist',
        userId: uid,
      };
    }
    return {
      execute: false,
      status,
      reason: 'dual_write_status=SHADOW, not in whitelist',
      userId: uid,
    };
  }

  if (status === 'CANARY') {
    if (uid && shadowList.includes(uid)) {
      return {
        execute: true,
        status,
        reason: 'dual_write_status=CANARY, shadow whitelist',
        userId: uid,
      };
    }
    const pct = dualRunCache.canaryPercent;
    if (uid && isUidInCanaryPercent(uid, pct)) {
      return {
        execute: true,
        status,
        reason: 'dual_write_status=CANARY, hash bucket<' + pct,
        userId: uid,
      };
    }
    return {
      execute: false,
      status,
      reason: 'dual_write_status=CANARY, outside bucket',
      userId: uid,
    };
  }

  return {
    execute: false,
    status,
    reason: 'dual_write_status unknown: ' + status,
    userId: uid,
  };
}

export function shouldRunSupabaseDualWrite(firebaseUid) {
  return evaluateSupabaseDualWrite(firebaseUid).execute;
}

/**
 * Phase 3+ — Supabase Primary ingest (서버 evaluateSupabasePrimaryIngest와 동일).
 * FULL 이면 Firestore users/logs 에 쓰지 않고 Supabase rides 만 기록.
 * @param {string|undefined} firebaseUid
 */
export function evaluateSupabasePrimaryIngest(firebaseUid) {
  const override =
    typeof window !== 'undefined' && window.STELVIO_DUAL_WRITE_LOCAL_OVERRIDE;
  const status = override
    ? parseDualWriteStatus(override.status || override)
    : dualRunCache.status;
  const uid = String(firebaseUid || '').trim();

  if (status === 'OFF') {
    return { usePrimary: false, reason: 'dual_write_status=OFF', status };
  }
  if (status === 'FULL') {
    return { usePrimary: true, reason: 'dual_write_status=FULL', status };
  }

  const shadowList = mergeUidLists(
    DEFAULT_SHADOW_WHITELIST,
    dualRunCache.shadowUids,
    override && Array.isArray(override.shadowUids) ? override.shadowUids : []
  );

  if (status === 'SHADOW') {
    const inShadow = uid && shadowList.includes(uid);
    return {
      usePrimary: inShadow,
      reason: inShadow ? 'dual_write_status=SHADOW(uid)' : 'dual_write_status=SHADOW(skip)',
      status,
    };
  }

  if (status === 'CANARY') {
    if (uid && shadowList.includes(uid)) {
      return {
        usePrimary: true,
        reason: 'dual_write_status=CANARY, shadow whitelist',
        status,
      };
    }
    const pct = dualRunCache.canaryPercent;
    if (uid && isUidInCanaryPercent(uid, pct)) {
      return {
        usePrimary: true,
        reason: 'dual_write_status=CANARY, hash bucket<' + pct,
        status,
      };
    }
    return {
      usePrimary: false,
      reason: 'dual_write_status=CANARY, outside bucket',
      status,
    };
  }

  return { usePrimary: false, reason: 'dual_write_status=' + status, status };
}

/** Phase 4 — FULL Primary 성공 시 Firestore shadow 중단 (기본 ON). */
export function isPhase4FirestoreLogShadowStopped() {
  if (
    typeof window !== 'undefined' &&
    window.STELVIO_FIRESTORE_SHADOW_WRITE === true
  ) {
    return false;
  }
  return true;
}

/**
 * Supabase rides 에 Strava activity_id 존재 여부 (Phase 4 중복 확인).
 * @param {string} activityId
 */
export async function fetchStravaRideExists(activityId) {
  await syncSupabaseSessionFromBridge();
  const supabase = await getSupabaseClient();
  const { data: sess } = await supabase.auth.getSession();
  if (!sess.session || !sess.session.user) {
    throw new Error('Supabase auth session 없음');
  }
  const actId = String(activityId || '').trim();
  if (!actId) return false;
  const { data, error } = await supabase
    .from('rides')
    .select('activity_id')
    .eq('user_id', sess.session.user.id)
    .eq('source', 'strava')
    .eq('activity_id', actId)
    .maybeSingle();
  if (error) throw error;
  return !!(data && data.activity_id);
}

/**
 * 오픈라이딩·소모임·Functions ingest — SHADOW/CANARY/FULL이면 Secondary ON (서버와 동일).
 * 훈련 저장은 evaluateSupabaseDualWrite(SHADOW 화이트리스트) 사용.
 */
export function evaluateSecondaryIngestWrite(firebaseUid) {
  const override =
    typeof window !== 'undefined' && window.STELVIO_DUAL_WRITE_LOCAL_OVERRIDE;
  const status = override
    ? parseDualWriteStatus(override.status || override)
    : dualRunCache.status;
  const uid = String(firebaseUid || '').trim();

  if (status === 'OFF') {
    return { execute: false, status, reason: 'dual_write_status=OFF', userId: uid };
  }
  return {
    execute: true,
    status,
    reason: 'dual_write_status=' + status + ', ingest=all_users',
    userId: uid,
  };
}

export async function refreshDualRunFromRemoteConfig(force = false) {
  const override =
    typeof window !== 'undefined' && window.STELVIO_DUAL_WRITE_LOCAL_OVERRIDE;
  if (override) {
    dualRunCache.status = parseDualWriteStatus(
      override.status || override
    );
    if (Array.isArray(override.shadowUids)) {
      dualRunCache.shadowUids = mergeUidLists(
        DEFAULT_SHADOW_WHITELIST,
        override.shadowUids
      );
    }
    return dualRunCache;
  }

  const minInterval = 5 * 60 * 1000;
  const now = Date.now();
  if (!force && now - dualRunCache.lastFetchAt < minInterval) {
    return dualRunCache;
  }

  try {
    const appMod = await import(
      '/assets/js/vendor/firebasejs/10.14.1/firebase-app.js'
    );
    const rcMod = await import(
      '/assets/js/vendor/firebasejs/10.14.1/firebase-remote-config.js'
    );
    const getApp = appMod.getApp;
    const getRemoteConfig = rcMod.getRemoteConfig;
    const fetchAndActivate = rcMod.fetchAndActivate;
    const getValue = rcMod.getValue;

    let app;
    try {
      app = getApp('authV9');
    } catch (_) {
      const apps = appMod.getApps && appMod.getApps();
      app = apps && apps[0];
    }
    if (!app) {
      console.warn('[supabaseDualWrite] Firebase app 없음 — RC 스킵');
      return dualRunCache;
    }

    const rc = getRemoteConfig(app);
    rc.settings.minimumFetchIntervalMillis = force ? 0 : 300000;
    await fetchAndActivate(rc);

    const status = parseDualWriteStatus(
      getValue(rc, REMOTE_CONFIG_KEY_STATUS).asString()
    );
    const rcShadow = parseShadowUidList(
      getValue(rc, REMOTE_CONFIG_KEY_SHADOW_UIDS).asString()
    );
    let canaryPercent = getValue(rc, REMOTE_CONFIG_KEY_CANARY_PERCENT).asNumber();
    if (!Number.isFinite(canaryPercent) || canaryPercent <= 0) {
      canaryPercent = DEFAULT_CANARY_PERCENT;
    }

    dualRunCache = {
      status,
      shadowUids: mergeUidLists(DEFAULT_SHADOW_WHITELIST, rcShadow),
      canaryPercent: Math.min(100, Math.max(0, Math.trunc(canaryPercent))),
      lastFetchAt: now,
    };
    console.log('[supabaseDualWrite] Remote Config', {
      status: dualRunCache.status,
      shadowCount: dualRunCache.shadowUids.length,
      canaryPercent: dualRunCache.canaryPercent,
      channel:
        typeof window !== 'undefined' && window.StelvioAppChannel
          ? window.StelvioAppChannel
          : 'web',
    });
  } catch (err) {
    console.warn('[supabaseDualWrite] Remote Config fetch 실패:', err);
  }
  return dualRunCache;
}

/* UUID v5 (Firebase UID → Supabase user id) */
function parseUuidBytes(uuid) {
  const hex = uuid.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToUuid(bytes) {
  const hex = [];
  for (let i = 0; i < bytes.length; i++) {
    hex.push((bytes[i] + 0x100).toString(16).slice(1));
  }
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  );
}

function uuidv5(name, namespaceUuid) {
  const namespace = parseUuidBytes(namespaceUuid);
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(String(name));
  const data = new Uint8Array(namespace.length + nameBytes.length);
  data.set(namespace);
  data.set(nameBytes, namespace.length);

  return crypto.subtle.digest('SHA-1', data).then(function (hash) {
    const h = new Uint8Array(hash);
    h[6] = (h[6] & 0x0f) | 0x50;
    h[8] = (h[8] & 0x3f) | 0x80;
    return bytesToUuid(h.slice(0, 16));
  });
}

function resolveUserUuid(firebaseUid, uidNamespace) {
  const raw = String(firebaseUid || '').trim();
  if (!raw) return null;
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      raw
    )
  ) {
    return raw.toLowerCase();
  }
  return uuidv5(raw, uidNamespace);
}

function num(v, fallback = null) {
  if (v == null || v === '') return fallback;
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

function toRideDate(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
    }
    return null;
  }
  if (typeof raw === 'object' && raw !== null && typeof raw.toDate === 'function') {
    return raw.toDate().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' });
  }
  return null;
}

function buildStelvioActivityId(logDocId) {
  return 'stelvio:' + logDocId;
}

/**
 * @param {string} firebaseUid
 * @param {string} logDocId
 * @param {object} log
 * @param {string} uidNamespace
 */
async function mapTrainingLogToRideRow(firebaseUid, logDocId, log, uidNamespace) {
  const userId = await resolveUserUuid(firebaseUid, uidNamespace);
  const rideDate = toRideDate(log.date);
  if (!userId || !rideDate) return null;

  const duration =
    int(log.duration_sec) || int(log.time) || 0;
  const source = str(log.source)?.toLowerCase() === 'strava' ? 'strava' : 'stelvio';
  let activityId = str(log.activity_id);
  if (!activityId) {
    activityId =
      source === 'strava' ? logDocId : buildStelvioActivityId(logDocId);
  }

  return {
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
    // 2026-10-20: 아웃도어 라이딩(GPS) — 값이 있을 때만 보냄(다른 기록 저장 시 기존 값을 null 로 덮지 않게)
    ...(log.max_speed_kmh != null && Number(log.max_speed_kmh) > 0 ? { max_speed_kmh: num(log.max_speed_kmh) } : {}),
    ...(log.moving_time_sec != null && Number(log.moving_time_sec) > 0 ? { moving_time_sec: int(log.moving_time_sec) } : {}),
    ...(log.race_speed_series && Array.isArray(log.race_speed_series.x) && log.race_speed_series.x.length ? { race_speed_series_json: log.race_speed_series } : {}),
    ...(Array.isArray(log.workout_segments) && log.workout_segments.length ? { workout_segments_json: log.workout_segments } : {}),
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
    max_hr_1min: int(log.max_hr_1min, 0) || null,
    max_hr_5min: int(log.max_hr_5min, 0) || null,
    max_hr_10min: int(log.max_hr_10min, 0) || null,
    max_hr_20min: int(log.max_hr_20min, 0) || null,
    max_hr_40min: int(log.max_hr_40min, 0) || null,
    max_hr_60min: int(log.max_hr_60min, 0) || null,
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
      log.time_in_zones && typeof log.time_in_zones === 'object'
        ? log.time_in_zones
        : null,
    segment_avg_watts_json:
      Array.isArray(log.segment_avg_watts) && log.segment_avg_watts.length
        ? log.segment_avg_watts
        : null,
  };
}

async function getFirebaseIdToken() {
  let user = null;
  if (typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser) {
    user = window.authV9.currentUser;
  } else if (typeof window !== 'undefined' && window.auth && window.auth.currentUser) {
    user = window.auth.currentUser;
  }
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('Firebase 로그인 세션이 없습니다.');
  }
  return user.getIdToken(true);
}

/*
 * 비용 절감(2026-09-28): mintSupabaseSessionHttp(Cloud Run) 호출 폭증 방지.
 * 이관 후 RPC·세션·중고랜드·위치추적이 각자 토큰을 발급받고, 앱 시작 시 동시 RPC 가
 * 빈 캐시를 보고 한꺼번에 발급 요청(초당 4~6건)을 보내 이 함수가 Cloud Run 호출 1위가 됐다.
 * → 발급 결과를 Firebase 계정별로 localStorage 에 공유 캐시하고, 진행 중 발급은 window 에 1개만 둔다
 *   (모듈이 ?v= 별로 여러 번 로드돼도 공유되도록 window·localStorage 사용).
 */
const MINTED_SESSION_CACHE_KEY = 'stelvio_sb_minted_session_v1';

function currentFirebaseUidAny() {
  try {
    if (typeof window !== 'undefined') {
      if (window.authV9 && window.authV9.currentUser) return String(window.authV9.currentUser.uid || '');
      if (window.auth && window.auth.currentUser) return String(window.auth.currentUser.uid || '');
    }
  } catch (e) {}
  return '';
}

/*
 * 토큰의 실제 만료 시각(JWT exp, 초) — 2026-10-24: 예전엔 캐시에서 꺼낸 '이미 받은' 토큰도 '지금 + expires_in'으로
 * 만료 시각을 다시 계산해 만료된 토큰을 1시간씩 계속 유효하다고 보고 써서 RPC 가 "JWT expired"(401)로 실패했다
 * (루트맵 즐겨찾기 핀 0개 등). 토큰에 적힌 exp 를 그대로 쓴다.
 */
function jwtExpSec(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return 0;
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    return Number(json.exp) || 0;
  } catch (e) {
    return 0;
  }
}

function readMintedSessionCache(fbUid) {
  if (!fbUid) return null;
  let c = null;
  try { c = JSON.parse(localStorage.getItem(MINTED_SESSION_CACHE_KEY) || 'null'); } catch (e) { c = null; }
  const nowSec = Math.floor(Date.now() / 1000);
  if (c && c.fbUid === fbUid && c.session && c.session.access_token && Number(c.exp) > nowSec + 120) {
    const realExp = jwtExpSec(c.session.access_token);
    if (!realExp || realExp > nowSec + 120) return c.session;
  }
  return null;
}

function writeMintedSessionCache(fbUid, session) {
  if (!fbUid || !session) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = jwtExpSec(session.access_token) || nowSec + (Number(session.expires_in) || 3600);
  try { localStorage.setItem(MINTED_SESSION_CACHE_KEY, JSON.stringify({ fbUid, exp, session })); } catch (e) {}
}

function sharedMintInFlight(fbUid, run) {
  const w = typeof window !== 'undefined' ? window : {};
  const f = w.__stelvioMintInFlight;
  if (f && f.fbUid === fbUid && f.promise) return f.promise;
  const promise = run()
    .then(function (session) {
      writeMintedSessionCache(fbUid, session);
      return session;
    })
    .finally(function () {
      if (w.__stelvioMintInFlight && w.__stelvioMintInFlight.promise === promise) w.__stelvioMintInFlight = null;
    });
  w.__stelvioMintInFlight = { fbUid, promise };
  return promise;
}

/** 공유 캐시 → 진행 중 발급 합류 → (없을 때만) Firebase ID 토큰으로 새로 발급 */
export async function getMintedSupabaseSession() {
  const cfg = getConfig();
  if (!cfg.authBridgeUrl) throw new Error('authBridgeUrl 미설정');
  const fbUid = currentFirebaseUidAny();
  if (!fbUid) throw new Error('Firebase 로그인 세션이 없습니다.');
  const cached = readMintedSessionCache(fbUid);
  if (cached) return cached;
  return sharedMintInFlight(fbUid, async function () {
    const idToken = await getFirebaseIdToken();
    return mintSupabaseSessionRaw(cfg.authBridgeUrl, idToken);
  });
}

export async function fetchSupabaseSessionFromBridge(authBridgeUrl, firebaseIdToken) {
  const fbUid = currentFirebaseUidAny();
  const cached = readMintedSessionCache(fbUid);
  if (cached) return cached;
  if (!fbUid) return mintSupabaseSessionRaw(authBridgeUrl, firebaseIdToken);
  return sharedMintInFlight(fbUid, function () {
    return mintSupabaseSessionRaw(authBridgeUrl, firebaseIdToken);
  });
}

async function mintSupabaseSessionRaw(authBridgeUrl, firebaseIdToken) {
  const url = authBridgeUrl.replace(/\/+$/, '');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + firebaseIdToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({}),
  });
  let body = {};
  try {
    body = await res.json();
  } catch (_) {
    body = {};
  }
  if (!res.ok) {
    const msg =
      (body.error && body.error.message) ||
      'Auth bridge HTTP ' + res.status;
    throw new Error(msg);
  }
  if (!body.success || !body.session || !body.session.access_token) {
    throw new Error('Auth bridge 응답에 session.access_token이 없습니다.');
  }
  return body.session;
}

export async function getSupabaseClient() {
  const cfg = getConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    throw new Error(
      'STELVIO_SUPABASE_CONFIG: supabaseAnonKey가 비어 있습니다. stelvioSupabaseConfig.js 또는 window.__STELVIO_SUPABASE__ 설정'
    );
  }
  if (!supabaseClientPromise) {
    supabaseClientPromise = (async function () {
      const { createClient } = await import(
        'https://esm.sh/@supabase/supabase-js@2.49.1'
      );
      // autoRefreshToken: false — access_token/refresh_token 모두 mintSupabaseSessionHttp가 직접
      // 서명하는 커스텀 JWT라 GoTrue가 자기 세션 저장소에 추적하는 진짜 refresh token이 아니다.
      // true로 두면 SDK가 백그라운드 타이머로 GoTrue의 실제 /token?grant_type=refresh_token을
      // 호출해 이 커스텀 refresh_token으로 갱신을 시도하고, GoTrue가 이를 거부하면 SDK가 세션을
      // 지워버려 이후 아무 호출에서나 "Auth session missing!"이 난다(2026-08 중고랜드 상품 등록
      // 중 확인 — 이미지 업로드처럼 여러 단계를 거치는 동안 백그라운드 갱신과 경합했을 가능성).
      // 세션 갱신은 syncSupabaseSessionFromBridge()가 만료 2분 전 재발급으로 직접 처리한다.
      return createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: false,
          storage: typeof window !== 'undefined' ? window.localStorage : undefined,
        },
      });
    })();
  }
  return supabaseClientPromise;
}

export async function syncSupabaseSessionFromBridge() {
  const cfg = getConfig();
  if (!cfg.authBridgeUrl) {
    throw new Error('authBridgeUrl 미설정');
  }
  const supabase = await getSupabaseClient();
  // getSession()이 정상이면 세션 없음을 { session: null }로 resolve해야 하지만, 커스텀 JWT를
  // GoTrue가 내부적으로 무효 판단해 정리하는 과정과 겹치면 드물게 throw하는 경우가 관측됐다
  // ("Auth session missing!" — 2026-08 중고랜드 목록 조회 중 확인). 그 경우도 "기존 세션 없음"과
  // 동일하게 취급해 아래에서 새로 발급하면 되므로 여기서 삼킨다.
  let existing = { session: null };
  try {
    const res = await supabase.auth.getSession();
    existing = res.data || existing;
  } catch (e) {
    existing = { session: null };
  }
  if (existing.session && existing.session.expires_at) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (existing.session.expires_at > nowSec + 120) {
      return existing.session;
    }
  }
  const minted = await getMintedSupabaseSession();
  const { data, error } = await supabase.auth.setSession({
    access_token: minted.access_token,
    refresh_token: minted.refresh_token,
  });
  if (error) throw error;
  if (!data.session) throw new Error('Supabase setSession 실패');
  return data.session;
}

/**
 * 비용 절감(2026-09): Cloud Run 조회 함수 대신 Supabase RPC 를 로그인 사용자 토큰으로 직접 호출.
 *
 * mintSupabaseSessionHttp 토큰은 GoTrue 가 추적하는 세션이 아닌 커스텀 JWT 라 setSession() 을 쓰면
 * /auth/v1/user 403 → "Auth session missing!" 이 난다(중고랜드 marketService.js 와 같은 이유).
 * 그래서 supabase-js 의 accessToken 콜백으로 토큰만 붙이는 전용 클라이언트를 쓴다.
 * 토큰은 Firebase 계정별로 localStorage 에 캐시해 앱을 다시 열어도 만료(1시간) 전까지 재발급하지 않는다.
 */
const RPC_TOKEN_CACHE_KEY = 'stelvio_sb_rpc_token_v1';
let rpcClientPromise = null;

function currentFirebaseUid() {
  try {
    if (typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser) {
      return String(window.authV9.currentUser.uid || '');
    }
  } catch (e) {}
  return '';
}

async function getFreshRpcAccessToken() {
  /* authV9 만 보면 compat(window.auth) 로그인 화면에서 uid 가 비어 RPC 가 늘 Cloud Run 으로 폴백됐다 */
  const fbUid = currentFirebaseUidAny();
  if (!fbUid) throw new Error('Firebase 로그인 필요');
  const nowSec = Math.floor(Date.now() / 1000);
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(RPC_TOKEN_CACHE_KEY) || 'null'); } catch (e) { cached = null; }
  if (cached && cached.fbUid === fbUid && cached.token && Number(cached.exp) > nowSec + 120) {
    return cached.token;
  }
  const minted = await getMintedSupabaseSession();
  const entry = { fbUid, token: minted.access_token, exp: jwtExpSec(minted.access_token) || nowSec + (Number(minted.expires_in) || 3600) };
  try { localStorage.setItem(RPC_TOKEN_CACHE_KEY, JSON.stringify(entry)); } catch (e) {}
  return entry.token;
}

function getRpcSupabaseClient() {
  if (!rpcClientPromise) {
    rpcClientPromise = (async function () {
      const cfg = getConfig();
      if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('STELVIO_SUPABASE_CONFIG 미설정');
      const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.49.1');
      return createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        accessToken: getFreshRpcAccessToken,
      });
    })();
  }
  return rpcClientPromise;
}

/**
 * RPC 는 auth.uid() 로 본인만 조회한다. 실패 시 throw — 호출부가 기존 Cloud Run 경로로 폴백.
 * @param {string} fnName
 * @param {object} [args]
 */
function clearRpcTokenCaches() {
  try { localStorage.removeItem(RPC_TOKEN_CACHE_KEY); } catch (e) {}
  try { localStorage.removeItem(MINTED_SESSION_CACHE_KEY); } catch (e) {}
}

/**
 * 로그인 사용자 토큰(RPC 와 같은 커스텀 JWT)으로 Supabase Edge Function 호출(2026-10-24, 루트맵 카카오 길찾기).
 * 응답 JSON 을 그대로 돌려준다(success:false 도 예외 없이 반환 — 호출한 쪽에서 code 로 판단).
 */
export async function callSupabaseEdgeAsUser(name, body) {
  const cfg = getConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('Supabase 설정 없음');
  const post = async (token) => fetch(cfg.supabaseUrl + '/functions/v1/' + name, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, apikey: cfg.supabaseAnonKey },
    body: JSON.stringify(body || {})
  });
  let res = await post(await getFreshRpcAccessToken());
  if (res.status === 401) {
    clearRpcTokenCaches();
    res = await post(await getFreshRpcAccessToken());
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!data) throw new Error('HTTP ' + res.status);
  return data;
}

export async function callSupabaseRpcAsUser(fnName, args) {
  await getFreshRpcAccessToken(); // 로그인·토큰 확보 실패를 먼저 드러냄
  const supabase = await getRpcSupabaseClient();
  let { data, error } = await supabase.rpc(fnName, args || {});
  // 토큰 만료(401 "JWT expired")면 저장된 토큰을 버리고 새로 받아 한 번 더
  if (error && /jwt expired|jwt|401/i.test(String(error.message || error.code || ''))) {
    clearRpcTokenCaches();
    await getFreshRpcAccessToken();
    ({ data, error } = await supabase.rpc(fnName, args || {}));
  }
  if (error) throw error;
  if (data && data.success === false) throw new Error(data.error || fnName + ' 실패');
  return data;
}

export async function writeRideToSupabase(rideRow) {
  const supabase = await getSupabaseClient();
  const { data: sess } = await supabase.auth.getSession();
  if (!sess.session || !sess.session.user) {
    throw new Error('Supabase auth session 없음');
  }
  if (rideRow.user_id !== sess.session.user.id) {
    throw new Error('RLS user_id 불일치');
  }
  const { error } = await supabase.from('rides').upsert(rideRow, {
    onConflict: 'user_id,activity_id',
    ignoreDuplicates: false,
  });
  if (error) {
    if (error.code === '23505') return;
    throw error;
  }
}

function notifyRankingMetricsLiveAfterRideWrite() {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.stelvioPollRankingMetricsLiveMeta === 'function') {
      window.stelvioPollRankingMetricsLiveMeta().catch(function () {});
    }
    if (typeof window.stelvioHandleRankingMetricsLiveUpdate === 'function') {
      window.stelvioHandleRankingMetricsLiveUpdate({ source: 'ride_write' }).catch(function () {});
    }
  } catch (_eNotify) {}
}

/**
 * Firestore log → Supabase rides upsert (training·Strava 공통).
 * @param {string} userId Firebase UID
 * @param {string} logDocId Firestore logs 문서 ID
 * @param {object} log 저장된 log 필드
 * @param {'training'|'strava'} label 로그 구분
 */
async function runSecondaryRideUpsert(userId, logDocId, log, label, options = {}) {
  await refreshDualRunFromRemoteConfig(true);
  let decision = evaluateSecondaryIngestWrite(userId);
  const forceRankingSync = options.force === true;
  if (!decision.execute && forceRankingSync) {
    decision = {
      execute: true,
      status: 'FORCED',
      reason: 'ranking_rides_sync_forced',
      userId,
    };
  }
  if (!decision.execute) {
    console.log('[supabaseDualWrite] ' + label + ' secondary 스킵:', decision.reason);
    return { skipped: true, reason: decision.reason };
  }

  const cfg = getConfig();
  if (!logDocId || !log) {
    console.warn('[supabaseDualWrite] ' + label + ' logDocId/log 없음');
    return { skipped: true, reason: 'missing log payload' };
  }

  const session = await syncSupabaseSessionFromBridge();
  const row = await mapTrainingLogToRideRow(
    userId,
    logDocId,
    log,
    cfg.uidNamespace
  );
  if (!row) {
    console.warn('[supabaseDualWrite] ' + label + ' ride row 매핑 실패');
    return { skipped: true, reason: 'map failed' };
  }
  if (session && session.user && session.user.id) {
    row.user_id = session.user.id;
  }

  await writeRideToSupabase(row);
  console.log('[supabaseDualWrite] ' + label + ' rides upsert OK', {
    userId,
    activity_id: row.activity_id,
    ride_date: row.ride_date,
    source: row.source,
    status: decision.status,
  });
  notifyRankingMetricsLiveAfterRideWrite();
  return { skipped: false, activity_id: row.activity_id };
}

/**
 * saveTrainingSession Firestore 성공 후 호출.
 * @param {string} userId Firebase UID
 * @param {object} trainingData 입력
 * @param {object} txResult runTransaction 반환값
 */
export async function runSecondaryAfterTrainingSave(
  userId,
  trainingData,
  txResult
) {
  const logDocId = txResult && txResult.trainingLogId;
  const log =
    (txResult && txResult.trainingLogData) ||
    buildFallbackLogFromTrainingData(trainingData, txResult);
  return runSecondaryRideUpsert(userId, logDocId, log, 'training', { force: true });
}

/**
 * saveStravaActivityToFirebase Firestore 성공(또는 기존 log backfill) 후 호출.
 * @param {string} userId Firebase UID
 * @param {string} logDocId Firestore logs 문서 ID
 * @param {object} trainingLog 저장·조회된 log 필드
 */
export async function runSecondaryAfterStravaSave(userId, logDocId, trainingLog) {
  return runSecondaryRideUpsert(userId, logDocId, trainingLog, 'strava', { force: true });
}

export function evaluateIndoorPrimaryWrite(firebaseUid) {
  const status = indoorWriteCache.status;
  const uid = String(firebaseUid || '').trim();
  if (status === 'OFF') {
    return { usePrimary: false, reason: 'indoor_write_status=OFF' };
  }
  if (status === 'FULL') {
    return { usePrimary: true, reason: 'indoor_write_status=FULL', status };
  }
  if (status === 'CANARY') {
    const inCanary = isUidInCanaryPercent(uid, indoorWriteCache.canaryPercent);
    return {
      usePrimary: inCanary,
      reason: inCanary
        ? 'indoor_write_status=CANARY(' + indoorWriteCache.canaryPercent + '%)'
        : 'indoor_write_status=CANARY(skip)',
      status,
    };
  }
  return { usePrimary: false, reason: 'indoor_write_status=' + status };
}

export async function refreshIndoorWriteFromRemoteConfig(force = false) {
  const minInterval = 5 * 60 * 1000;
  const now = Date.now();
  if (!force && now - indoorWriteCache.lastFetchAt < minInterval) {
    return indoorWriteCache;
  }
  try {
    const appMod = await import(
      '/assets/js/vendor/firebasejs/10.14.1/firebase-app.js'
    );
    const rcMod = await import(
      '/assets/js/vendor/firebasejs/10.14.1/firebase-remote-config.js'
    );
    const getApp = appMod.getApp;
    const getRemoteConfig = rcMod.getRemoteConfig;
    const fetchAndActivate = rcMod.fetchAndActivate;
    const getValue = rcMod.getValue;
    let app;
    try {
      app = getApp('authV9');
    } catch (_) {
      const apps = appMod.getApps && appMod.getApps();
      app = apps && apps[0];
    }
    if (!app) return indoorWriteCache;
    const rc = getRemoteConfig(app);
    rc.settings.minimumFetchIntervalMillis = force ? 0 : 300000;
    await fetchAndActivate(rc);
    const status = parseDualWriteStatus(
      getValue(rc, REMOTE_CONFIG_KEY_INDOOR_STATUS).asString()
    );
    let canaryPercent = getValue(rc, REMOTE_CONFIG_KEY_INDOOR_CANARY).asNumber();
    if (!Number.isFinite(canaryPercent) || canaryPercent <= 0) {
      canaryPercent = DEFAULT_CANARY_PERCENT;
    }
    indoorWriteCache = {
      status,
      canaryPercent: Math.min(100, Math.max(0, Math.trunc(canaryPercent))),
      lastFetchAt: now,
    };
    console.log('[supabaseDualWrite] indoor Remote Config', indoorWriteCache);
  } catch (err) {
    console.warn('[supabaseDualWrite] indoor Remote Config fetch 실패:', err);
  }
  return indoorWriteCache;
}

/**
 * Phase 5 — 실내 훈련 Supabase Primary (rides + users.points).
 * point_history는 onIndoorLogCreatedReward → PointRewardService가 기록.
 */
export async function runPrimaryIndoorTrainingSave(userId, trainingData, txResult) {
  const decision = evaluateIndoorPrimaryWrite(userId);
  if (!decision.usePrimary) {
    return { skipped: true, reason: decision.reason };
  }
  const logDocId = txResult && txResult.trainingLogId;
  const log =
    (txResult && txResult.trainingLogData) ||
    buildFallbackLogFromTrainingData(trainingData, txResult);
  await syncSupabaseSessionFromBridge();
  const cfg = getConfig();
  const row = await mapTrainingLogToRideRow(userId, logDocId, log, cfg.uidNamespace);
  if (!row) {
    return { skipped: true, reason: 'map failed' };
  }
  await writeRideToSupabase(row);

  const supabase = await getSupabaseClient();
  const userUuid = await resolveUserUuid(userId, cfg.uidNamespace);
  const patch = {
    rem_points: txResult.userUpdateData && txResult.userUpdateData.rem_points,
    acc_points: txResult.userUpdateData && txResult.userUpdateData.acc_points,
    expiry_date:
      txResult.userUpdateData && txResult.userUpdateData.expiry_date
        ? String(txResult.userUpdateData.expiry_date).slice(0, 10)
        : null,
    last_training_date: log && log.date ? String(log.date).slice(0, 10) : null,
  };
  const { error } = await supabase.from('users').update(patch).eq('id', userUuid);
  if (error) throw error;
  console.log('[supabaseDualWrite] indoor primary OK', {
    userId,
    userUuid,
    activity_id: row.activity_id,
    reason: decision.reason,
  });
  notifyRankingMetricsLiveAfterRideWrite();
  return { skipped: false, reason: decision.reason, activity_id: row.activity_id };
}

function buildFallbackLogFromTrainingData(trainingData, txResult) {
  const td = trainingData || {};
  const now = new Date();
  const dateStr =
    td.date ||
    now.getFullYear() +
      '-' +
      String(now.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(now.getDate()).padStart(2, '0');
  return {
    source: 'stelvio',
    date: dateStr,
    duration_sec: Number(td.duration) || 0,
    distance_km: td.distance_km,
    avg_speed_kmh: td.avg_speed_kmh,
    max_speed_kmh: td.max_speed_kmh,
    race_speed_series: td.race_speed_series,
    workout_segments: td.workout_segments,
    elevation_gain: td.elevation_gain,
    weighted_watts: td.weighted_watts,
    avg_watts: td.avg_watts,
    workout_id: td.workout_id,
    title: td.title,
    tss: txResult && txResult.earnedPoints,
    earned_points: txResult && txResult.earnedPoints,
    activity_id: buildStelvioActivityId(
      txResult && txResult.trainingLogId
    ),
    tss_applied: false,
  };
}

if (typeof window !== 'undefined') {
  window.refreshDualRunFromRemoteConfig = refreshDualRunFromRemoteConfig;
  window.shouldRunSupabaseDualWrite = shouldRunSupabaseDualWrite;
  window.syncSupabaseSessionFromBridge = syncSupabaseSessionFromBridge;
  window.stelvioGetMintedSupabaseSession = getMintedSupabaseSession;
  window.stelvioSupabaseRpc = callSupabaseRpcAsUser;
}
