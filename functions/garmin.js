"use strict";
/**
 * Garmin Connect (Activity API) 연동 — OAuth2 PKCE 연결/해제 + activityDetails push 수신.
 * 저장은 Strava 파이프라인(processStravaActivity)을 그대로 타고, activity_id "garmin-" 접두어로 구분한다.
 * (source 는 "strava" = 외부 기기 기록. 접두어가 있는 기록은 AI 분석에서 제외 — Garmin 약관.)
 * 토큰·수신함 컬렉션(garminTokens, garminOAuthStates, garminInbox)은 Firestore 규칙에 없어 서버 전용이다.
 */
const crypto = require("crypto");
const zlib = require("zlib");
const { defineSecret } = require("firebase-functions/params");

const clientIdSecret = defineSecret("GARMIN_CLIENT_ID");
const clientSecretSecret = defineSecret("GARMIN_CLIENT_SECRET");
const SECRETS = [clientIdSecret, clientSecretSecret];

const REDIRECT_URI = "https://us-central1-stelvio-ai.cloudfunctions.net/garminOAuthCallback";
const APP_URL = "https://stelvio.ai.kr/";
const TOKEN_URL = "https://diauth.garmin.com/di-oauth2-service/oauth/token";
const API = "https://apis.garmin.com/partner-gateway/rest/user";
const ID_PREFIX = "garmin-";
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_GAP_SEC = 30; // 이보다 긴 샘플 공백은 일시정지로 본다

const CYCLING_TYPES = {
  CYCLING: "Ride",
  ROAD_BIKING: "Ride",
  TRACK_CYCLING: "Ride",
  CYCLOCROSS: "GravelRide",
  GRAVEL_CYCLING: "GravelRide",
  RECUMBENT_CYCLING: "Ride",
  MOUNTAIN_BIKING: "MountainBikeRide",
  DOWNHILL_BIKING: "MountainBikeRide",
  BMX: "Ride",
  INDOOR_CYCLING: "VirtualRide",
  VIRTUAL_RIDE: "VirtualRide",
  E_BIKE_FITNESS: "EBikeRide",
  E_BIKE_MOUNTAIN: "EMountainBikeRide",
};

// [Strava type, sport_type] — 러닝은 public.activities 로 간다
const RUNNING_TYPES = {
  RUNNING: ["Run", "Run"],
  STREET_RUNNING: ["Run", "Run"],
  TRACK_RUNNING: ["Run", "Run"],
  TREADMILL_RUNNING: ["Run", "Run"],
  INDOOR_RUNNING: ["Run", "Run"],
  ULTRA_RUN: ["Run", "Run"],
  OBSTACLE_RUN: ["Run", "Run"],
  TRAIL_RUNNING: ["Run", "TrailRun"],
  VIRTUAL_RUN: ["VirtualRun", "VirtualRun"],
};

const isGarminId = (id) => String(id || "").startsWith(ID_PREFIX);
const b64url = (buf) => buf.toString("base64url");

/* ───────── 순수 계산 ───────── */

/** Garmin samples(값은 다음 샘플까지 유효) → 1Hz 스트림. Strava streams 와 같은 모양. */
function samplesToStreams(samples) {
  const list = (Array.isArray(samples) ? samples : [])
    .filter((s) => s && Number.isFinite(Number(s.startTimeInSeconds)))
    .sort((a, b) => a.startTimeInSeconds - b.startTimeInSeconds);
  const has = (k) => list.some((s) => Number.isFinite(s[k]));
  const keys = { watts: "powerInWatts", heartrate: "heartRate", altitude: "elevationInMeters", distance: "totalDistanceInMeters", cadence: "stepsPerMinute" };
  const out = { success: list.length > 0, time: [], watts: null, heartrate: null, altitude: null, distance: null, cadence: null };
  const present = Object.entries(keys).filter(([, k]) => has(k));
  present.forEach(([name]) => { out[name] = []; });
  const last = {};
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const gap = i + 1 < list.length ? list[i + 1].startTimeInSeconds - s.startTimeInSeconds : 1;
    const seconds = gap > 0 && gap <= MAX_GAP_SEC ? gap : gap > MAX_GAP_SEC ? 1 : 0;
    for (let j = 0; j < seconds; j++) {
      out.time.push(s.startTimeInSeconds - list[0].startTimeInSeconds + j);
      for (const [name, k] of present) {
        // 파워 누락은 0(타력 주행), 심박·고도·거리는 직전 값 유지
        const v = Number.isFinite(s[k]) ? s[k] : name === "watts" ? 0 : last[name] || 0;
        out[name].push(v);
        last[name] = v;
      }
    }
  }
  // Strava 러닝 케이던스는 한 발 기준(steps/min ÷ 2)
  if (out.cadence) out.cadence = out.cadence.map((v) => Math.round(v / 2));
  return out;
}

/** Strava splits_metric 과 같은 모양의 1km 구간 (마지막은 남은 거리) */
function kmSplits({ time, distance, heartrate }) {
  if (!Array.isArray(distance) || distance.length < 2) return null;
  const splits = [];
  let from = 0;
  for (let i = 1; i < distance.length; i++) {
    const meters = distance[i] - distance[from];
    if (meters < 1000 && !(i === distance.length - 1 && meters >= 50)) continue;
    const elapsed = time[i] - time[from];
    const hr = heartrate ? heartrate.slice(from, i + 1).filter((v) => v > 0) : [];
    splits.push({
      distance: Math.round(meters),
      elapsed_time: Math.round(elapsed),
      average_speed: elapsed > 0 ? Math.round((meters / elapsed) * 100) / 100 : null,
      average_heartrate: hr.length ? Math.round(hr.reduce((a, b) => a + b, 0) / hr.length) : null,
      max_heartrate: hr.length ? Math.max(...hr) : null,
    });
    from = i;
  }
  return splits;
}

function powerStats(watts) {
  if (!Array.isArray(watts) || !watts.length) return { avg: null, np: null, kj: null, max: null };
  let sum = 0;
  let max = 0;
  let win = 0;
  let sum4 = 0;
  let n4 = 0;
  for (let i = 0; i < watts.length; i++) {
    sum += watts[i];
    if (watts[i] > max) max = watts[i];
    win += watts[i];
    if (i >= 30) win -= watts[i - 30];
    if (i >= 29) { sum4 += Math.pow(win / 30, 4); n4++; }
  }
  const avg = sum / watts.length;
  return {
    avg: Math.round(avg),
    np: Math.round(n4 ? Math.pow(sum4 / n4, 0.25) : avg),
    kj: Math.round(sum / 1000),
    max: Math.round(max),
  };
}

/** activityDetails 항목 → Strava 저장 파이프라인이 받는 {activity, streamsRes, run}. 라이딩·러닝이 아니면 null. */
function toStravaShape(item) {
  const s = (item && item.summary) || {};
  const garminType = String(s.activityType || "").toUpperCase();
  const run = RUNNING_TYPES[garminType];
  const sportType = run ? run[1] : CYCLING_TYPES[garminType];
  const activityId = item && (item.activityId || s.activityId);
  if (!sportType || !activityId) return null;
  const streamsRes = samplesToStreams(item.samples);
  const p = powerStats(streamsRes.watts);
  const hr = Number(s.averageHeartRateInBeatsPerMinute) || null;
  const local = new Date((Number(s.startTimeInSeconds) + Number(s.startTimeOffsetInSeconds || 0)) * 1000);
  // 기기명이 "Garmin Edge 530" 처럼 오면 출처 표시가 "Garmin Garmin" 이 되므로 앞의 Garmin 은 뗀다
  const device = String(s.deviceName || "").trim().replace(/^(garmin\b\s*)+/i, "");
  const activity = {
    id: ID_PREFIX + activityId,
    // Garmin 출처 표시(attribution) — 제목이 보이는 모든 화면에 따라간다
    name: `${s.activityName || (run ? "러닝" : "라이딩")} · Garmin${device && device !== "unknown" ? " " + device : ""}`,
    sport_type: sportType,
    trainer: sportType === "VirtualRide",
    start_date_local: local.toISOString(),
    distance: Number(s.distanceInMeters) || 0,
    moving_time: Number(s.durationInSeconds) || streamsRes.time.length,
    average_speed: Number(s.averageSpeedInMetersPerSecond) || null,
    average_cadence: s.averageBikeCadenceInRoundsPerMinute ?? null,
    average_heartrate: hr,
    max_heartrate: s.maxHeartRateInBeatsPerMinute ?? null,
    total_elevation_gain: s.totalElevationGainInMeters ?? null,
    average_watts: p.avg,
    weighted_average_watts: p.np,
    max_watts: p.max,
    kilojoules: p.kj,
    map: item.polyline ? { summary_polyline: item.polyline } : null,
  };
  if (run) {
    const cadence = Number(s.averageRunCadenceInStepsPerMinute);
    activity.type = run[0];
    activity.average_cadence = cadence ? cadence / 2 : null;
    activity.elapsed_time = streamsRes.time.length ? streamsRes.time[streamsRes.time.length - 1] + 1 : activity.moving_time;
    activity.splits_metric = kmSplits(streamsRes);
    // 구간 기록(1~42km)은 Strava 스트림 조회 대신 이 값을 쓴다
    activity.prefetched_streams = { ...streamsRes, success: !!streamsRes.distance && streamsRes.time.length > 1 };
  }
  return { activity, streamsRes, run: !!run };
}

function isSameRide(a, b) {
  const dur = Number(a.duration_sec) || 0;
  // 시작 시각을 둘 다 알면 시간대 겹침으로 판정(실내 훈련은 기기·앱마다 거리·이동시간이 다르다)
  const sa = Date.parse(a.start_date_local);
  const sb = Date.parse(b.start_date_local);
  const durB = Number(b.duration_sec) || 0;
  if (Number.isFinite(sa) && Number.isFinite(sb) && dur > 0 && durB > 0) {
    const overlap = Math.min(sa + dur * 1000, sb + durB * 1000) - Math.max(sa, sb);
    return overlap >= 500 * Math.min(dur, durB); // 짧은 쪽의 절반 이상
  }
  const dist = Number(a.distance_km) || 0;
  return (
    dur > 0 &&
    Math.abs(dur - (Number(b.duration_sec) || 0)) <= Math.max(120, dur * 0.05) &&
    Math.abs(dist - (Number(b.distance_km) || 0)) <= Math.max(1, dist * 0.05)
  );
}

/** Google encoded polyline (Strava summary_polyline 과 같은 형식). points: [[lat, lng], ...] */
function encodePolyline(points) {
  let out = "";
  let prev = [0, 0];
  const put = (delta) => {
    let v = delta < 0 ? ~(delta << 1) : delta << 1;
    for (; v >= 0x20; v >>= 5) out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    out += String.fromCharCode(v + 63);
  };
  for (const p of points) {
    const cur = [Math.round(p[0] * 1e5), Math.round(p[1] * 1e5)];
    put(cur[0] - prev[0]);
    put(cur[1] - prev[1]);
    prev = cur;
  }
  return out;
}

function routePolyline(samples) {
  const pts = samples
    .filter((s) => s && Number.isFinite(s.latitudeInDegree) && Number.isFinite(s.longitudeInDegree))
    .map((s) => [s.latitudeInDegree, s.longitudeInDegree]);
  if (pts.length < 2) return null;
  // shortcut: 최대 약 500점 균등 추출 — 급커브가 뭉개져 보이면 Douglas-Peucker 로 교체
  const step = Math.max(1, Math.ceil(pts.length / 500));
  return encodePolyline(pts.filter((_, i) => i % step === 0 || i === pts.length - 1));
}

/** Firestore 1MB 한도에 맞게 필요한 필드만 남긴다. */
function slimDetail(item) {
  const keep = ["startTimeInSeconds", "powerInWatts", "heartRate", "elevationInMeters", "totalDistanceInMeters", "stepsPerMinute"];
  const samples = Array.isArray(item.samples) ? item.samples : [];
  return {
    activityId: item.activityId,
    summary: item.summary,
    polyline: routePolyline(samples), // 좌표 원본은 버리고 경로 문자열만 남긴다
    samples: samples.map((s) => Object.fromEntries(keep.filter((k) => s[k] != null).map((k) => [k, s[k]]))),
  };
}

/* ───────── 보기 전용 사본 ───────── */

/**
 * 일지의 Garmin 탭용 사본(users/{uid}/garminViews, 규칙 없음 = 서버만 접근).
 * 같은 활동이 Strava 에 있어 rides/activities 에서 빠져도 남는다. 합산·랭킹·AI 입력에는 쓰지 않는다.
 */
async function saveGarminView(db, userId, shaped, processStravaActivity) {
  const activity = { ...shaped.activity }; // 저장 파이프라인이 값을 고치므로 사본을 넘긴다
  let log;
  if (shaped.run) {
    const row = require("./processRunningActivity").mapStravaRunningToActivityRow(activity, userId);
    log = row && require("./supabaseGroupReader").mapActivityRowToTrainingLog(row);
  } else {
    const result = await processStravaActivity(db, 0, activity.id, { userId, prefetched: { ...shaped, activity }, viewOnly: true });
    if (result && result.error) throw new Error(result.error);
    log = result && result.logDoc && { ...result.logDoc, earned_points: 0 };
  }
  if (!log) return;
  // 배열 중첩은 Firestore 에 못 넣으므로 문자열로 보관
  await db.collection("users").doc(userId).collection("garminViews").doc(activity.id)
    .set({ date: log.date, run: shaped.run, json: JSON.stringify(log) });
}

/* ───────── 중복(Strava ↔ Garmin) ───────── */

/** 같은 날짜의 같은 활동으로 보이는 외부기기 기록 activity_id 목록. table: rides(라이딩) | activities(러닝) */
/** rides 에는 시작 시각 열이 없어 Garmin 연결 회원만 따로 적어 둔다. */
const startRef = (db, userId, activityId) => db.collection("users").doc(userId).collection("activityStarts").doc(String(activityId));

async function findSameRides(db, supabaseDualWriteServer, userId, logDoc, table = "rides") {
  const rideUserId = await supabaseDualWriteServer.resolveSupabaseUserIdForFirebaseUid(userId);
  if (!rideUserId) return { rideUserId: null, ids: [] };
  const { data, error } = await supabaseDualWriteServer
    .getSupabaseAdminClient()
    .from(table)
    .select(table === "rides" ? "activity_id, duration_sec, distance_km" : "activity_id, duration_sec, distance_km, start_date")
    .eq("user_id", rideUserId)
    .eq("source", "strava")
    .eq(table === "rides" ? "ride_date" : "activity_date", logDoc.date);
  if (error) throw error;
  const ids = [];
  for (const r of data || []) {
    if (String(r.activity_id) === String(logDoc.activity_id)) continue;
    let start = r.start_date;
    if (table === "rides") start = ((await startRef(db, userId, r.activity_id).get()).data() || {}).start;
    if (isSameRide(logDoc, { ...r, start_date_local: start })) ids.push(String(r.activity_id));
  }
  return { rideUserId, ids };
}

async function deleteRide(db, supabaseDualWriteServer, userId, rideUserId, activityId, table) {
  const { error } = await supabaseDualWriteServer
    .getSupabaseAdminClient()
    .from(table) // activities 삭제는 run_activity_efforts 로 cascade
    .delete()
    .eq("user_id", rideUserId)
    .eq("activity_id", activityId);
  if (error) throw error;
  if (table === "rides") await db.collection("users").doc(userId).collection("logs").doc(activityId).delete();
}

/**
 * 저장 직후 호출(stravaDualWrite). 원칙: 같은 라이딩은 하나만, Strava 우선.
 * 방금 저장한 것이 Garmin 이고 Strava 기록이 있으면 자신을, Strava 면 겹치는 Garmin 기록을 지운다.
 */
async function reconcileDuplicate(db, supabaseDualWriteServer, userId, logDoc, table = "rides") {
  if (table === "rides" && logDoc.start_date_local) await startRef(db, userId, logDoc.activity_id).set({ start: logDoc.start_date_local });
  const { rideUserId, ids } = await findSameRides(db, supabaseDualWriteServer, userId, logDoc, table);
  if (isGarminId(logDoc.activity_id)) {
    if (ids.some((id) => !isGarminId(id))) await deleteRide(db, supabaseDualWriteServer, userId, rideUserId, logDoc.activity_id, table);
    return;
  }
  for (const id of ids.filter(isGarminId)) await deleteRide(db, supabaseDualWriteServer, userId, rideUserId, id, table);
}

/* ───────── Garmin HTTP ───────── */

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientIdSecret.value().trim(),
      client_secret: clientSecretSecret.value().trim(),
      ...params,
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error(`Garmin token ${res.status}: ${j.error || "실패"}`);
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token,
    expiresAt: Date.now() + (Number(j.expires_in || 0) - 600) * 1000,
    refreshExpiresAt: Date.now() + Number(j.refresh_token_expires_in || 0) * 1000,
  };
}

async function garminGet(path, accessToken) {
  const res = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Garmin ${path} ${res.status}`);
  return res.json();
}

/** Garmin 에서 가져온 활동 기록 전부 삭제(Garmin 쪽 연결 해지·삭제 요청). 일별 합계는 DB 트리거가 다시 계산한다. */
async function deleteGarminData(admin, supabaseDualWriteServer, userId) {
  const db = admin.firestore();
  const userRef = db.collection("users").doc(userId);
  const dates = new Set();
  const rideDates = new Set();
  const rideUserId = await supabaseDualWriteServer.resolveSupabaseUserIdForFirebaseUid(userId);
  if (rideUserId) {
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    for (const [table, dateCol] of [["rides", "ride_date"], ["activities", "activity_date"]]) {
      const { data, error } = await supabase
        .from(table) // activities 삭제는 run_activity_efforts 로 cascade
        .delete()
        .eq("user_id", rideUserId)
        .like("activity_id", `${ID_PREFIX}%`)
        .select(dateCol);
      if (error) throw error;
      for (const row of data || []) {
        dates.add(String(row[dateCol]));
        if (table === "rides") rideDates.add(String(row[dateCol]));
      }
    }
  }
  const idField = admin.firestore.FieldPath.documentId();
  for (const d of (await userRef.collection("garminViews").get()).docs) await d.ref.delete();
  const logs = await userRef.collection("logs").where(idField, ">=", ID_PREFIX).where(idField, "<", `${ID_PREFIX}\uf8ff`).get();
  for (const d of logs.docs) await d.ref.delete();
  for (const d of logs.docs) await startRef(db, userId, d.id).delete();
  // 합쳐 둔 일별 경로 캐시에도 좌표가 남으므로 삭제(일지는 남은 기록으로 다시 그린다)
  for (const ymd of dates) await userRef.collection("daily_route_profiles").doc(ymd).delete();
  for (const ymd of rideDates) {
    await supabaseDualWriteServer
      .syncRankingDayBucketsToSupabaseForUser(db, userId, ymd, ymd, true)
      .catch((e) => console.warn("[garmin] 랭킹 버킷 갱신 실패:", userId, ymd, e.message));
  }
  // shortcut: 연간 PR(yearly_peaks)과 적립 포인트는 되돌리지 않음 — 일반 회원 공개 전에 재계산 추가
  console.log("[garmin] Garmin 데이터 삭제:", userId, { days: dates.size, logs: logs.size });
}

/** Garmin 등록 해제 + 토큰 삭제. 환경설정 '연결 해제'와 계정 삭제가 함께 쓴다. */
async function disconnectUser(db, uid) {
  const ref = db.collection("garminTokens").doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return false;
  // 토큰을 먼저 지운다: 아래 해제 요청에 뒤따르는 Garmin 통지가 '데이터 삭제'로 처리되지 않게
  await ref.delete();
  try {
    let t = snap.data();
    if (!(t.expiresAt > Date.now())) t = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refreshToken });
    const res = await fetch(`${API}/registration`, { method: "DELETE", headers: { Authorization: `Bearer ${t.accessToken}` } });
    if (!res.ok) console.warn("[garmin] 등록 해제 응답:", uid, res.status);
  } catch (e) {
    console.warn("[garmin] 등록 해제 실패(토큰은 삭제):", uid, e.message);
  }
  return true;
}

/* ───────── 핸들러 ───────── */

const STATE_RE = /^[A-Za-z0-9_-]{20,64}$/;
const activityAllowed = (t) => !Array.isArray(t.permissions) || t.permissions.includes("ACTIVITY_EXPORT");

function takeState(db, state) {
  const ref = db.collection("garminOAuthStates").doc(state);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) tx.delete(ref);
    return snap.exists ? snap.data() : null;
  });
}

async function saveConnection(db, uid, connection) {
  // 같은 Garmin 계정이 다른 회원에 남아 있으면 제거(한 계정 = 한 회원)
  const others = await db.collection("garminTokens").where("garminUserId", "==", connection.garminUserId).get();
  await Promise.all(others.docs.filter((d) => d.id !== uid).map((d) => d.ref.delete()));
  await db.collection("garminTokens").doc(uid).set({ ...connection, connectedAt: Date.now() });
}

/**
 * Garmin 에서 가져온 기록이 하나라도 있는가. 있으면 AI 로 아무것도 보내지 않는다 —
 * PR·FTP·합산 부하 같은 파생값까지 Garmin 데이터이며, 서면 승인(약관 15.11) 전이다.
 */
async function hasGarminRecords(supabaseDualWriteServer, uid) {
  const rideUserId = await supabaseDualWriteServer.resolveSupabaseUserIdForFirebaseUid(uid);
  if (!rideUserId) return false;
  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  for (const table of ["rides", "activities"]) {
    const { data, error } = await supabase
      .from(table)
      .select("activity_id")
      .eq("user_id", rideUserId)
      .like("activity_id", `${ID_PREFIX}%`)
      .limit(1);
    if (error) throw error;
    if (data && data.length) return true;
  }
  return false;
}

/** 환경설정 화면 API. action: status | start | confirm | disconnect | views | aiAllowed */
async function handleConnect(req, res, { admin, verifyAuth, setCors, supabaseDualWriteServer }) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(204).send("");
  if (req.method !== "POST") return res.status(405).json({ success: false, error: "POST만 지원합니다." });
  try {
    const { uid } = await verifyAuth(req);
    const db = admin.firestore();
    const action = (req.body && req.body.action) || "status";
    if (action === "status") {
      const snap = await db.collection("garminTokens").doc(uid).get();
      const t = snap.exists ? snap.data() : null;
      return res.json({
        success: true,
        connected: !!t && !t.deregistered,
        activityAllowed: !!t && activityAllowed(t),
        expired: !!t && !!t.refreshExpiresAt && t.refreshExpiresAt < Date.now(),
      });
    }
    if (action === "views") {
      const snap = await db.collection("users").doc(uid).collection("garminViews").orderBy("date", "desc").limit(500).get();
      return res.json({ success: true, views: snap.docs.map((d) => ({ run: !!d.data().run, log: JSON.parse(d.data().json) })) });
    }
    if (action === "aiAllowed") {
      // 관리자·부관리자가 다른 회원을 분석할 때는 그 회원 기록도 확인
      const uids = [uid];
      const subject = String((req.body && req.body.subject) || "");
      if (subject && subject !== uid && /^[A-Za-z0-9_-]{6,128}$/.test(subject)) {
        const grade = String(((await db.collection("users").doc(uid).get()).data() || {}).grade);
        if (grade === "1" || grade === "3") uids.push(subject);
      }
      for (const id of uids) {
        if (await hasGarminRecords(supabaseDualWriteServer, id)) return res.json({ success: true, allowed: false });
      }
      return res.json({ success: true, allowed: true });
    }
    if (action === "disconnect") {
      await disconnectUser(db, uid);
      return res.json({ success: true, connected: false });
    }
    if (action === "confirm") {
      // 로그인 CSRF 방어: 연결을 시작한 계정과 돌아온 브라우저의 로그인 계정이 같아야 저장한다
      const state = String((req.body && req.body.state) || "");
      if (!STATE_RE.test(state)) return res.status(400).json({ success: false, error: "잘못된 요청입니다." });
      const pending = await takeState(db, state); // 1회용 — 계정이 달라도 폐기
      if (!pending || !pending.result || Date.now() - pending.createdAt > STATE_TTL_MS) {
        return res.status(400).json({ success: false, error: "연결 시간이 지났습니다. 다시 연결해 주세요." });
      }
      if (pending.uid !== uid) return res.status(403).json({ success: false, error: "연결을 시작한 계정과 로그인 계정이 다릅니다." });
      await saveConnection(db, uid, pending.result);
      return res.json({ success: true, connected: true, activityAllowed: activityAllowed(pending.result), expired: false });
    }
    if (action === "start") {
      // Garmin 30일 사전 통지 기간: 관리자(grade=1)만. 통지 후 30일이 지나면 이 두 줄과 app.js 의 표시 토글을 제거
      const user = await db.collection("users").doc(uid).get();
      if (String((user.data() || {}).grade) !== "1") return res.status(403).json({ success: false, error: "아직 준비 중인 기능입니다." });
      const state = b64url(crypto.randomBytes(24));
      const verifier = b64url(crypto.randomBytes(48));
      await db.collection("garminOAuthStates").doc(state).set({ uid, verifier, createdAt: Date.now() });
      const url = "https://connect.garmin.com/oauth2Confirm?" + new URLSearchParams({
        response_type: "code",
        client_id: clientIdSecret.value().trim(),
        code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
        code_challenge_method: "S256",
        redirect_uri: REDIRECT_URI,
        state,
      });
      return res.json({ success: true, url });
    }
    return res.status(400).json({ success: false, error: "알 수 없는 요청입니다." });
  } catch (e) {
    console.error("[garminConnect]", e.message);
    return res.status(e.status || 500).json({ success: false, error: e.status ? e.message : "Garmin 연결 처리에 실패했습니다." });
  }
}

async function handleOAuthCallback(req, res, { admin }) {
  const back = (result) => res.redirect(302, `${APP_URL}?garmin=${result}`);
  try {
    const state = String(req.query.state || "");
    const code = String(req.query.code || "");
    if (!STATE_RE.test(state)) return back("failed");
    const db = admin.firestore();
    const pending = await takeState(db, state); // 1회용
    if (!code || !pending || !pending.verifier || Date.now() - pending.createdAt > STATE_TTL_MS) return back("failed");
    const tokens = await tokenRequest({ grant_type: "authorization_code", code, code_verifier: pending.verifier, redirect_uri: REDIRECT_URI });
    const { userId: garminUserId } = await garminGet("id", tokens.accessToken);
    if (!garminUserId) return back("failed");
    const perms = await garminGet("permissions", tokens.accessToken).catch(() => null);
    const permissions = Array.isArray(perms) ? perms : perms && perms.permissions;
    // 아직 저장하지 않는다 — 앱이 로그인 상태로 confirm 을 불러야 확정
    await db.collection("garminOAuthStates").doc(state).set({
      uid: pending.uid,
      createdAt: pending.createdAt,
      result: { ...tokens, garminUserId, ...(Array.isArray(permissions) ? { permissions } : {}) },
    });
    return back(`confirm&gs=${state}`);
  } catch (e) {
    console.error("[garminOAuthCallback]", e.message);
    return back("failed");
  }
}

/** Garmin push. 수신함에 먼저 저장한 뒤 200 — 저장 실패면 500 으로 Garmin 이 재전송한다. */
async function handleWebhook(req, res, { admin }) {
  if (req.method !== "POST") return res.status(200).send("ok");
  if (req.get("garmin-client-id") !== clientIdSecret.value().trim()) {
    console.warn("[garminWebhook] garmin-client-id 불일치/없음. 헤더:", Object.keys(req.headers).join(","));
    return res.status(401).send("unauthorized");
  }
  try {
    const db = admin.firestore();
    const body = req.body || {};
    const byGarminId = (id) => db.collection("garminTokens").where("garminUserId", "==", String(id)).get();
    for (const d of body.deregistrations || []) {
      // 바로 해지 표시(새 활동 차단)하고, 데이터 삭제는 수신함에서 재시도 가능하게 처리
      const snap = await byGarminId(d.userId);
      for (const x of snap.docs) {
        await x.ref.update({ deregistered: true });
        await db.collection("garminInbox").add({ deregister: true, uid: x.id, receivedAt: Date.now() });
      }
    }
    for (const c of body.userPermissionsChange || []) {
      const snap = await byGarminId(c.userId);
      await Promise.all(snap.docs.map((x) => x.ref.update({ permissions: c.permissions || [] })));
    }
    for (const item of body.activityDetails || []) {
      if (!item || !item.userId || !toStravaShape({ ...item, samples: [] })) continue; // 라이딩·러닝만
      const gz = zlib.gzipSync(JSON.stringify(slimDetail(item)));
      if (gz.length > 1000000) {
        console.error("[garminWebhook] 활동이 너무 큼, 건너뜀:", item.activityId, gz.length);
        continue;
      }
      await db.collection("garminInbox").add({ garminUserId: String(item.userId), gz, receivedAt: Date.now() });
    }
    return res.status(200).send("ok");
  } catch (e) {
    console.error("[garminWebhook]", e.message);
    return res.status(500).send("retry");
  }
}

/** 수신함 1건 → 훈련 기록 저장. 실패 시 throw(트리거 재시도), 24시간 지나면 포기. */
async function processInboxDoc(snap, { admin, supabaseDualWriteServer, processStravaActivity, processRunningActivity }) {
  const db = admin.firestore();
  const data = snap && snap.data();
  if (!data) return;
  if (data.deregister) {
    const tokenRef = db.collection("garminTokens").doc(data.uid);
    const token = await tokenRef.get();
    if (token.exists && !token.data().deregistered) return snap.ref.delete(); // 그사이 다시 연결함
    await deleteGarminData(admin, supabaseDualWriteServer, data.uid);
    await tokenRef.delete();
    return snap.ref.delete();
  }
  if (Date.now() - data.receivedAt > 24 * 3600 * 1000) return snap.ref.delete();
  const owner = await db.collection("garminTokens").where("garminUserId", "==", data.garminUserId).limit(1).get();
  if (owner.empty || owner.docs[0].data().deregistered) return snap.ref.delete(); // 해제한 사용자
  const userId = owner.docs[0].id;
  const shaped = toStravaShape(JSON.parse(zlib.gunzipSync(data.gz).toString("utf8")));
  if (shaped) {
    await saveGarminView(db, userId, shaped, processStravaActivity);
    const logLike = {
      activity_id: shaped.activity.id,
      date: shaped.activity.start_date_local.slice(0, 10),
      start_date_local: shaped.activity.start_date_local,
      duration_sec: Math.round(shaped.activity.moving_time),
      distance_km: shaped.activity.distance / 1000,
    };
    const { ids } = await findSameRides(db, supabaseDualWriteServer, userId, logLike, shaped.run ? "activities" : "rides");
    if (!ids.length && shaped.run) {
      const result = await processRunningActivity(db, 0, shaped.activity.id, shaped.activity, { userId });
      if (result && result.upserted && !result.efforts) throw new Error("run efforts 저장 실패"); // 재시도
    } else if (!ids.length) {
      // Strava 도 연결한 회원은 같은 라이딩이 Strava 로도 오므로 포인트는 그쪽에서만 적립(이중 적립 방지)
      const user = await db.collection("users").doc(userId).get();
      const result = await processStravaActivity(db, 0, shaped.activity.id, {
        userId,
        prefetched: shaped,
        skipPointUpdate: !!(user.data() || {}).strava_refresh_token,
      });
      if (result && result.error) throw new Error(result.error);
    }
  }
  return snap.ref.delete();
}

module.exports = {
  SECRETS,
  isGarminId,
  handleConnect,
  handleOAuthCallback,
  handleWebhook,
  processInboxDoc,
  disconnectUser,
  reconcileDuplicate,
  _test: { encodePolyline, kmSplits, samplesToStreams, powerStats, toStravaShape, isSameRide, slimDetail },
};
