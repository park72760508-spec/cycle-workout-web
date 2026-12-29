/**
 * 관리자 비밀번호 초기화 Callable Function (v2)
 * Strava 토큰 교환/갱신 Callable (v2) - Client Secret은 서버에서만 사용
 * Strava 전날 갭 탐지 동기화 스케줄 함수 (Firebase 기반, 매일 00:10 Asia/Seoul)
 */
const { onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentWritten, onDocumentCreated } = require("firebase-functions/v2/firestore");
/** v1 전용(runWith · firestore.document). v7 패키지 루트는 v2라 runWith 미제공 → /v1 필요 */
const functions = require("firebase-functions/v1");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const zlib = require("zlib");

// Secret Manager에서 STRAVA_CLIENT_SECRET 읽기
// 임시: Secret 설정 문제로 인해 하드코딩된 값 사용 (보안상 권장하지 않음, 나중에 Secret으로 변경 필요)
const STRAVA_CLIENT_SECRET_VALUE = "6cd67a28f1c516c0f004f1c7f97f4d74be187d85";

// Secret 사용 시도 (실패하면 하드코딩된 값 사용)
let STRAVA_CLIENT_SECRET;
try {
  STRAVA_CLIENT_SECRET = defineSecret("STRAVA_CLIENT_SECRET");
} catch (e) {
  console.warn("[Functions] Secret 정의 실패, 하드코딩된 값 사용:", e.message);
  STRAVA_CLIENT_SECRET = null; // Secret 없음
}

/** 알리고 카카오 API — Secret Manager. 이 키를 읽으려면 각 함수 옵션에 `secrets`로 연결해야 함 (v2). */
const aligoApiKeySecret = defineSecret("ALIGO_API_KEY");
const aligoUserIdSecret = defineSecret("ALIGO_USER_ID");
const aligoTokenSecret = defineSecret("ALIGO_TOKEN");
/** 대회 신청 알림톡 — applyForCompetition(VPC 미적용) → competitionApplyAlimtalkHttpsRelay(VPC) 내부 호출 인증용.
 *  meetupInviteAlimtalkHttpsRelay와 동일 이유: 알리고 kakaoapi는 egress IP 화이트리스트가 있어
 *  Direct VPC egress가 적용된 릴레이(onRequest)에서만 알림톡을 직접 호출한다. */
const competitionAlimRelaySecret = defineSecret("COMPETITION_ALIM_RELAY_SECRET");
/** 중고랜드 알림톡 — tossPaymentWebhook(VPC 미적용, 결제 웹훅이라 네트워킹 변경 리스크를 피함) →
 *  marketAlimtalkHttpsRelay(VPC) 내부 호출 인증용. 위 경쟁 릴레이와 동일 이유·구조. */
const marketAlimRelaySecret = defineSecret("MARKET_ALIM_RELAY_SECRET");
/** 중고랜드 알림톡 대기열(Firestore) — 결제 웹훅 응답과 알림톡 발송을 분리 */
const MARKET_ALIMTALK_QUEUE_COLLECTION = "market_alimtalk_queue";
/** Supabase Postgres 트리거(notify_market_order_delivered, market_orders AFTER UPDATE) →
 *  notifyMarketOrderDeliveredWebhook 실시간 호출 인증용 공유 비밀. Supabase Vault의
 *  market_delivery_notify_trigger_secret와 같은 값이어야 한다. */
const marketDeliveryTriggerSecret = defineSecret("MARKET_DELIVERY_TRIGGER_SECRET");

/** 대회 선착순 신청 — 토스페이먼츠 · Upstash Redis Secret Manager (functions:secrets:set로 등록). */
const tossSecretKeySecret = defineSecret("TOSS_SECRET_KEY");
const upstashRedisRestUrlSecret = defineSecret("UPSTASH_REDIS_REST_URL");
const upstashRedisRestTokenSecret = defineSecret("UPSTASH_REDIS_REST_TOKEN");

/** 라이딩/러닝 모임 출발 지역 날씨 — 기상청 단기예보 조회서비스(공공데이터포털) 서비스키 */
const kmaServiceKeySecret = defineSecret("KMA_SERVICE_KEY");

if (!admin.apps.length) {
  admin.initializeApp();
}

const stravaConnectionReader = require("./stravaConnectionReader");
const rankingDayRollup = require("./rankingDayRollup");
const { sanitizePeakPowerWattsOnRow, capPeakPowerMonotonicInPlace } = require("./peakPowerMonotonic");
const kmaWeatherService = require("./kmaWeatherService");

/** 5초 ≥ 1분 ≥ 5분 ≥ 10분 ≥ 20분 ≥ 40분 ≥ 60분 — 파워와 동일 원칙을 심박에도 적용(2026-08).
 * capPeakPowerMonotonicInPlace는 필드명 배열을 받는 범용 함수라 그대로 재사용한다. */
const HR_PEAK_FIELDS_ASC_DURATION = [
  "max_hr_5sec",
  "max_hr_1min",
  "max_hr_5min",
  "max_hr_10min",
  "max_hr_20min",
  "max_hr_40min",
  "max_hr_60min",
];
function capHrPeaksMonotonicOnRow(row) {
  if (!row) return row;
  capPeakPowerMonotonicInPlace(row, HR_PEAK_FIELDS_ASC_DURATION);
  return row;
}
/** 부분 업데이트(updateData)만으로는 기존 문서(existingRow)에 남아있는 다른 구간 값과
 * 조합했을 때만 단조성이 깨질 수 있다 — existingRow와 합친 뷰로 보정한 뒤, 실제로 바뀐
 * 필드만 updateData에 다시 반영해 Firestore에도 그 값이 저장되게 한다. */
function capHrPeaksMonotonicOnPartialUpdate(updateData, existingRow) {
  if (!updateData) return updateData;
  const merged = Object.assign({}, existingRow || {}, updateData);
  capHrPeaksMonotonicOnRow(merged);
  for (const f of HR_PEAK_FIELDS_ASC_DURATION) {
    if (Object.prototype.hasOwnProperty.call(updateData, f) && updateData[f] !== merged[f]) {
      updateData[f] = merged[f];
    }
  }
  return updateData;
}
const peakBoardFast = require("./peakBoardFast");
const supabaseDualWriteServer = require("./supabaseDualWriteServer");
const marketImageSearch = require("./marketImageSearch");
const appConfigCache = require("./appConfigCache");
const { getCachedCallerGrade } = require("./callerGradeCache");
const stravaDualWrite = require("./stravaDualWrite");
let stravaRouteMerge;
try {
  stravaRouteMerge = require("./stravaRouteMerge");
} catch (e) {
  console.warn("[functions/index.js] stravaRouteMerge 모듈을 찾을 수 없어 일일 경로 병합 기능을 비활성화합니다:", e.message);
  stravaRouteMerge = {
    saveMergedDailyRouteProfile: async () => {
      throw new Error("stravaRouteMerge module unavailable");
    },
  };
}
const stravaSyncRetry = require("./stravaSyncRetry");
const stravaGapDetect = require("./stravaGapDetect");
const dynamicFtpServer = require("./dynamicFtpServer");
const stravaLogRead = require("./stravaLogRead");
const garmin = require("./garmin");
const rankingReadRouter = require("./rankingReadRouter");
const rankingReadConfig = require("./rankingReadConfig");
const supabaseRankingReader = require("./supabaseRankingReader");
const rankingParity = require("./rankingParity");
const rankingReadRoutingAdmin = require("./rankingReadRoutingAdmin");
const rankingReadRoutingPublic = require("./rankingReadRoutingPublic");
const groupReadRouter = require("./groupReadRouter");
const supabaseGroupReader = require("./supabaseGroupReader");
const gpxCourseLibraryReader = require("./gpxCourseLibraryReader");
const { withComputeCache } = require("./httpComputeCache");
const groupReadRoutingPublic = require("./groupReadRoutingPublic");
const logsReadRoutingPublic = require("./logsReadRoutingPublic");
const groupDualWriteTriggers = require("./groupDualWriteTriggers");
const supabaseGroupDualWrite = require("./supabaseGroupDualWriteServer");
const ridingGroupSupabaseWrites = require("./ridingGroupSupabaseWrites");
const clubWorkoutWrites = require("./clubWorkoutWrites");
const clubMissions = require("./clubMissions");
const rankingBoardSnapshots = require("./rankingBoardSnapshots");
const weeklyTssRankingBuilder = require("./weeklyTssRankingBuilder");
const tossPaymentsClient = require("./tossPaymentsClient");
const raceRedisClient = require("./raceRedisClient");

/** Firestore users 문서의 프로필 사진 URL (랭킹·클라이언트 표시용, 없으면 null) */
function profileImageUrlFromUserData(data) {
  if (!data || typeof data !== "object") return null;
  const v = data.profileImageUrl;
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/** 탈퇴(비활성) 사용자 — 랭킹·집계·프로필 노출 제외 (데이터는 보존) */
function isRankingEligibleUserData(data) {
  if (!data || typeof data !== "object") return false;
  if (data.is_active === false) return false;
  const accountStatus = String(data.account_status || "").trim().toLowerCase();
  if (accountStatus === "withdrawn" || accountStatus === "suspended" || accountStatus === "inactive" || accountStatus === "deleted") {
    return false;
  }
  const legacyStatus = String(data.status || "").trim().toLowerCase();
  if (legacyStatus === "withdrawn" || legacyStatus === "inactive" || legacyStatus === "deleted") {
    return false;
  }
  return true;
}

function filterRankingEligibleUserDocs(docs) {
  return (docs || []).filter((d) => isRankingEligibleUserData(d.data()));
}

/** API 응답·집계에서 탈퇴 사용자 행 제거 후 순위 재부여 */
function filterWithdrawnUsersFromRankingPayload(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const cats = ["Supremo", "Assoluto", "Bianco", "Rosa", "Infinito", "Leggenda"];
  if (payload.byCategory && typeof payload.byCategory === "object") {
    const nextCat = {};
    for (const cat of cats) {
      const rows = Array.isArray(payload.byCategory[cat]) ? payload.byCategory[cat] : [];
      const kept = rows.filter((r) => r && isRankingEligibleUserData(r) && r.isWithdrawn !== true);
      nextCat[cat] = kept.map((r, i) => ({ ...r, rank: i + 1 }));
    }
    payload.byCategory = nextCat;
  }
  const filterEntries = (arr) => {
    if (!Array.isArray(arr)) return arr;
    const kept = arr.filter((r) => r && isRankingEligibleUserData(r) && r.isWithdrawn !== true);
    return kept.map((r, i) => ({ ...r, rank: i + 1 }));
  };
  if (Array.isArray(payload.entries)) payload.entries = filterEntries(payload.entries);
  if (Array.isArray(payload.ranking)) payload.ranking = filterEntries(payload.ranking);
  if (Array.isArray(payload.fullEntries)) payload.fullEntries = filterEntries(payload.fullEntries);
  if (payload.myRankSupremo && !isRankingEligibleUserData(payload.myRankSupremo)) {
    payload.myRankSupremo = null;
  }
  if (payload.currentUser && !isRankingEligibleUserData(payload.currentUser)) {
    payload.currentUser = null;
  }
  try {
    const peakMovement = require("./rankingPeakMovement");
    if (typeof peakMovement.recomputePeakRankMovementAfterEligibleFilter === "function") {
      peakMovement.recomputePeakRankMovementAfterEligibleFilter(payload);
    }
    if (String(payload.durationType || "").trim() === "tss") {
      try {
        const peakSupabase = require("./rankingPeakMovementSupabase");
        if (typeof peakSupabase.syncEntriesRankMovementFromSupremo === "function") {
          peakSupabase.syncEntriesRankMovementFromSupremo(payload);
        }
      } catch (eTssSync) {
        console.warn(
          "[filterWithdrawnUsersFromRankingPayload] TSS entries rank sync skipped:",
          eTssSync && eTssSync.message ? eTssSync.message : eTssSync
        );
      }
    }
  } catch (eReMv) {
    console.warn(
      "[filterWithdrawnUsersFromRankingPayload] rank movement recompute skipped:",
      eReMv && eReMv.message ? eReMv.message : eReMv
    );
  }
  return payload;
}

/** 랭킹 응답·집계 행에 탈퇴 여부 전달 (클라이언트에서 일반/관리자 분기) */
function rankingUserStatusFieldsFromData(data) {
  const withdrawn = !isRankingEligibleUserData(data);
  const accountStatus = withdrawn
    ? "withdrawn"
    : (String(data.account_status || "active").trim() || "active");
  return { account_status: accountStatus, isWithdrawn: withdrawn };
}

function weeklyTop10RowFromEntry(e, index) {
  return {
    rank: index + 1,
    userId: e.userId,
    name: e.name,
    totalTss: Math.round(e.totalTss * 100) / 100,
    is_private: e.is_private === true,
    account_status: e.account_status || "active",
    isWithdrawn: e.isWithdrawn === true,
    rankChange: e.rankChange,
    previousBoardRank: e.previousBoardRank,
  };
}

/** uid 목록으로 users 문서 배치 조회 → profileImageUrl 맵 (랭킹 스냅샷·집계 행 보강용) */
async function fetchProfileImageUrlsMapForUsers(db, userIds) {
  const urlById = new Map();
  const unique = [...new Set((userIds || []).map((x) => String(x).trim()).filter(Boolean))];
  /** Firestore getAll은 한 번에 최대 10문서 — RTT·연결 수를 줄이기 위해 10묶음 병렬 여러 개 */
  const CHUNK = 10;
  const PARALLEL_GROUPS = Math.min(
    Math.max(1, Number(process.env.RANK_PROFILE_IMAGE_GETALL_PARALLEL) || 6),
    12
  );
  for (let i = 0; i < unique.length; i += CHUNK * PARALLEL_GROUPS) {
    const wave = [];
    for (let g = 0; g < PARALLEL_GROUPS && i + g * CHUNK < unique.length; g++) {
      const slice = unique.slice(i + g * CHUNK, i + (g + 1) * CHUNK);
      if (!slice.length) break;
      const refs = slice.map((id) => db.collection("users").doc(id));
      wave.push(
        db.getAll(...refs).then((snaps) => ({ slice, snaps }))
      );
    }
    const settled = await Promise.all(wave);
    for (let w = 0; w < settled.length; w++) {
      const { slice, snaps } = settled[w];
      for (let j = 0; j < slice.length; j++) {
        const id = slice[j];
        const docSnap = snaps[j];
        if (docSnap && docSnap.exists) urlById.set(id, profileImageUrlFromUserData(docSnap.data()));
        else urlById.set(id, null);
      }
    }
  }
  return urlById;
}

/**
 * users·heptagon_cohort_ranks 등 문서에서 비공개 동의어를 통일 (집계 캐시 스냅샷에 플래그가 누락·구형인 경우 대비)
 */
function privacyFlagFromFirestoreDoc(data) {
  if (!data || typeof data !== "object") return false;
  const v =
    data.is_private !== undefined && data.is_private !== null
      ? data.is_private
      : data.isPrivate;
  return v === true || v === "true" || v === 1 || v === "1";
}

/**
 * 집계본/캐시 행에 최신 users.is_private 반영 (TSS·거리·피크 탭이 GC 대비 스냅샷을 쓰는 경로에서 비공개가 풀리는 문제 방지)
 * Firestore users를 비공개(is_private)의 원천으로 삼아, 조회된 행에 한해 최신값으로 덮어쓴다.
 * (users 문서 미조회 행은 기존 값을 유지 — Supabase 경로에서 비공개가 잘못 해제되지 않도록)
 */
async function hydrateRankingBoardPrivacyFromUsers(db, byCategory, entries) {
  if (!byCategory || typeof byCategory !== "object" || !db) return;
  const idSet = new Set();
  const addFromRow = (r) => {
    if (r && r.userId != null) idSet.add(String(r.userId).trim());
  };
  for (const k of Object.keys(byCategory)) {
    const rows = byCategory[k];
    if (!Array.isArray(rows)) continue;
    for (const r of rows) addFromRow(r);
  }
  if (Array.isArray(entries)) {
    for (const r of entries) addFromRow(r);
  }
  const ids = [...idSet].filter((x) => x.length > 0);
  if (!ids.length) return;

  const privMap = new Map();
  const nameMap = new Map();
  const userDataMap = new Map();
  const FieldPath = admin.firestore.FieldPath;
  const CHUNK = 30;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    // 주의: chunk id를 false로 선(先)세팅하지 않는다.
    // Supabase 읽기 경로에서도 이 함수를 호출하는데, users 문서가 조회되지 않은 행(탈퇴/id 불일치 등)을
    // 무조건 is_private=false로 덮어쓰면 이미 비공개로 표시되던 행이 잘못 공개될 수 있다.
    // Firestore users 문서가 실제로 조회된 행만 아래 apply()에서 최신 is_private(원천)로 반영한다.
    try {
      const qSnap = await db.collection("users").where(FieldPath.documentId(), "in", chunk).get();
      qSnap.forEach((doc) => {
        const data = doc.data() || {};
        userDataMap.set(doc.id, data);
        privMap.set(doc.id, privacyFlagFromFirestoreDoc(data));
        const nm =
          (data.name && String(data.name).trim()) ||
          (data.displayName && String(data.displayName).trim()) ||
          (data.display_name && String(data.display_name).trim()) ||
          "";
        if (nm && nm !== "비공개") nameMap.set(doc.id, nm);
      });
    } catch (e) {
      console.warn("[hydrateRankingBoardPrivacyFromUsers]", e && e.message ? e.message : e);
    }
  }

  const apply = (r) => {
    if (!r || r.userId == null) return;
    const id = String(r.userId).trim();
    if (!privMap.has(id)) return;
    r.is_private = privMap.get(id);
    if (nameMap.has(id)) {
      r.name = nameMap.get(id);
    }
    const userData = userDataMap.get(id);
    if (userData) {
      const statusFields = rankingUserStatusFieldsFromData(userData);
      r.account_status = statusFields.account_status;
      r.isWithdrawn = statusFields.isWithdrawn;
    }
  };
  for (const k of Object.keys(byCategory)) {
    const rows = byCategory[k];
    if (!Array.isArray(rows)) continue;
    for (const r of rows) apply(r);
  }
  if (Array.isArray(entries)) {
    for (const r of entries) apply(r);
  }
}

// ── 저비용 비공개 오버레이 (대규모 트래픽 대비) ──────────────────────────────
// hydrateRankingBoardPrivacyFromUsers는 보드의 "모든 행"에 대해 users 문서를 읽으므로
// (피크 보드는 카테고리당 최대 수천 행) 10만 가입자·per-user CDN 캐시 환경에서 읽기 비용이 과도하다.
// 대신 "현재 비공개(is_private=true)인 사용자 id 집합"만 조회한다.
//  - Supabase public.users.is_private=true(비공개, 소수)만 조회 — Firestore 샤드 색인(구현) 대신
//    이미 onUserProfileWritten으로 동기화되는 Supabase 미러를 직접 조회해 Firestore 읽기를 제거했다.
//  - 인메모리 TTL 캐시로 함수 인스턴스당 조회 횟수를 고정(요청량과 무관하게 상한).
//  - 집합에 속한 행만 is_private=true로 강제(강등 없음) → 동기화 지연 시에도 비공개가 풀리지 않음.
let _privateUserIdSetCache = null;
let _privateUserIdSetCacheAt = 0;
// 비공개 집합 인메모리 캐시 TTL. 피크 보드 CDN 캐시(s-maxage=300s)와 맞춰 조회 빈도를 낮춘다.
// (비공개 토글이 보드에 반영되기까지 최대 이 정도 지연 — 수용 가능)
const PRIVATE_USER_ID_SET_TTL_MS = 300 * 1000;

/**
 * 비공개 사용자 id(firebase_uid) 집합을 Supabase public.users에서 조회해 캐시.
 * Supabase 조회 실패 시(장애 등) Firestore users(is_private=true) 원천으로 1회 폴백.
 */
async function getPrivateUserIdSetCached(db) {
  const now = Date.now();
  if (_privateUserIdSetCache && now - _privateUserIdSetCacheAt < PRIVATE_USER_ID_SET_TTL_MS) {
    return _privateUserIdSetCache;
  }
  try {
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    const { data, error } = await supabase
      .from("users")
      .select("firebase_uid")
      .eq("is_private", true)
      .not("firebase_uid", "is", null);
    if (error) throw error;
    const set = new Set();
    for (const row of data || []) {
      if (row.firebase_uid) set.add(String(row.firebase_uid));
    }
    _privateUserIdSetCache = set;
    _privateUserIdSetCacheAt = now;
    return set;
  } catch (e) {
    console.warn("[getPrivateUserIdSetCached] Supabase 조회 실패, Firestore 폴백:", e && e.message ? e.message : e);
    if (!db) return _privateUserIdSetCache;
    try {
      const q = await db.collection("users").where("is_private", "==", true).select().get();
      const set = new Set();
      q.forEach((doc) => set.add(String(doc.id)));
      _privateUserIdSetCache = set;
      _privateUserIdSetCacheAt = now;
      return set;
    } catch (e2) {
      console.warn("[getPrivateUserIdSetCached] Firestore 폴백도 실패:", e2 && e2.message ? e2.message : e2);
      // 두 조회 모두 실패 시 직전 캐시 유지(있으면) — 일시 오류로 비공개가 풀리지 않도록
      return _privateUserIdSetCache;
    }
  }
}

/**
 * 저비용 비공개 오버레이: 비공개 사용자 집합에 속한 행만 is_private=true로 강제.
 * (집합에 없다고 공개로 강등하지 않음 — Supabase가 이미 비공개면 유지)
 */
async function applyRankingBoardPrivacyOverlay(db, byCategory, entries) {
  const privateSet = await getPrivateUserIdSetCached(db);
  if (!privateSet || privateSet.size === 0) return;
  const apply = (r) => {
    if (!r || r.userId == null) return;
    if (privateSet.has(String(r.userId).trim())) r.is_private = true;
  };
  if (byCategory && typeof byCategory === "object") {
    for (const k of Object.keys(byCategory)) {
      const rows = byCategory[k];
      if (Array.isArray(rows)) for (const r of rows) apply(r);
    }
  }
  if (Array.isArray(entries)) {
    for (const r of entries) apply(r);
  }
}

/**
 * 랭킹 응답의 byCategory(및 선택적 entries)에 users.profileImageUrl 최신값 반영.
 * 집계 캐시(ranking_aggregates 등)에는 필드가 없거나 오래된 경우가 있어 GC와 동일하게 HTTP 응답 직전에 보강.
 *
 * 중요: 기존에는 profileImageUrl이 비어 있을 때만 보강했지만,
 * 사용자가 프로필 사진을 교체하면 Firebase Storage 토큰이 바뀌어 캐시된 구 URL이 403을 반환한다.
 * PC 브라우저는 디스크 캐시로 구 이미지를 보여줄 수 있지만 모바일은 캐시가 없어 깨진 이미지가 표시된다.
 * 이를 방지하기 위해 모든 항목의 URL을 항상 users 컬렉션의 최신값으로 덮어쓴다.
 */
async function hydrateRankingBoardProfileImages(db, byCategory, entries) {
  if (!byCategory || typeof byCategory !== "object") return;
  const idSet = new Set();
  const collectId = (r) => {
    if (!r || !r.userId) return;
    idSet.add(String(r.userId).trim());
  };
  for (const k of Object.keys(byCategory)) {
    const rows = byCategory[k];
    if (!Array.isArray(rows)) continue;
    for (const r of rows) collectId(r);
  }
  if (Array.isArray(entries)) {
    for (const r of entries) collectId(r);
  }
  const ids = [...idSet].filter(Boolean);
  if (!ids.length) return;
  const urlMap = await fetchProfileImageUrlsMapForUsers(db, ids);
  const apply = (r) => {
    if (!r || !r.userId) return;
    const u = String(r.userId).trim();
    if (!urlMap.has(u)) return;
    const fresh = urlMap.get(u);
    if (fresh != null) r.profileImageUrl = fresh;
  };
  for (const k of Object.keys(byCategory)) {
    const rows = byCategory[k];
    if (!Array.isArray(rows)) continue;
    for (const r of rows) apply(r);
  }
  if (Array.isArray(entries)) {
    for (const r of entries) apply(r);
  }
}

// CORS 설정: Firebase Functions v2 onCall - 허용할 출처 (localhost는 개발/테스트용)
const CORS_ORIGINS = [
  "https://stelvio.ai.kr",
  "https://www.stelvio.ai.kr",
  "http://localhost",
  "http://localhost:3000",
  "http://localhost:5000",
  "http://localhost:8080",
  "http://127.0.0.1",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5000",
  "http://127.0.0.1:8080",
];

/** 1일 500 이상 TSS: 치팅으로 간주, 합산·포인트 적립 제외 (주간 TOP10, Strava 동기화 공통) */
const TSS_PER_DAY_CHEAT_THRESHOLD = 500;

/** Strava에서 TSS·포인트·FTP·MMP 제외할 활동 타입. Run, Swim, Walk, TrailRun, WeightTraining */
const EXCLUDED_ACTIVITY_TYPES = new Set(["run", "swim", "walk", "trailrun", "weighttraining"]);

/** Strava 로그가 MMP/수집 대상인지. source가 strava가 아니면 true(Stelvio 등).
 *  Strava: Run, Swim, Walk, TrailRun, WeightTraining 제외, 나머지(Ride, VirtualRide 등) 수집 */
function isCyclingForMmp(logData) {
  const source = String(logData.source || "").toLowerCase();
  if (source !== "strava") return true; // Stelvio 등: 항상 수집
  const type = String(logData.activity_type || "").trim().toLowerCase();
  if (!type) return true; // activity_type 없음: 수집 (마이그레이션 전 legacy 포함)
  return !EXCLUDED_ACTIVITY_TYPES.has(type); // Run/Swim/Walk만 제외
}

/**
 * Phase 6 — appConfig/supabase_read_routing.useSupabaseLogsRead 가 켜져 있으면
 * users/{uid}/logs(Firestore) 대신 Supabase rides 에서 기간 내 라이딩 로그를 읽는다.
 * @returns {Promise<object[]|null>} 훈련 로그 배열(이미 isCyclingForMmp 필터됨) 또는 null
 */
async function tryFetchCyclingLogsFromSupabaseRidesInRange(userId, startStr, endStr) {
  try {
    const logsReadRouter = require("./logsReadRouter");
    const routeCfg = await logsReadRouter.loadLogsReadRouteConfig(admin);
    if (!routeCfg.useSupabaseLogsRead) return null;
    const entries = await logsReadRouter.tryFetchLogEntriesFromSupabase(
      userId,
      startStr,
      endStr
    );
    if (entries === null) return null;
    return entries
      .map((entry) => entry.data)
      .filter((d) => isCyclingForMmp(d));
  } catch (e) {
    console.warn(
      "[supabaseLogsRead] rides 기간 조회 실패 — Firestore 폴백:",
      (e && e.message) || e
    );
    return null;
  }
}

/**
 * 기간 내 싸이클링 로그(데이터 객체) — cutover 시 Supabase rides, 그 외/실패 시 Firestore logs.
 * 반환 배열은 isCyclingForMmp 로 필터링된 로그 데이터 객체.
 */
async function fetchCyclingLogsInDateRangeRouted(db, userId, startStr, endStr) {
  const logsReadRouter = require("./logsReadRouter");
  const logs = await logsReadRouter.fetchCyclingLogDataInDateRange(
    db,
    admin,
    userId,
    startStr,
    endStr
  );
  return logs.filter((d) => isCyclingForMmp(d));
}

// CORS 헤더 설정 헬퍼 (preflight 및 실제 응답에 사용)
function setCorsHeaders(req, res) {
  const origin = req.headers.origin || "";
  const allowed = CORS_ORIGINS.some(
    (o) => (typeof o === "string" ? origin === o : o.test(origin))
  );
  if (allowed && origin) {
    res.set("Access-Control-Allow-Origin", origin);
  } else if (CORS_ORIGINS.indexOf("*") !== -1) {
    res.set("Access-Control-Allow-Origin", "*");
  } else if (origin) {
    res.set("Access-Control-Allow-Origin", origin);
  }
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Access-Control-Max-Age", "3600");
}

// 관리자 비밀번호 초기화: onRequest로 CORS preflight(OPTIONS) 수동 처리 (새 이름으로 배포, 기존 callable과 구분)
exports.adminResetUserPasswordHttp = onRequest(
  { cors: false },
  async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: { code: "method-not-allowed", message: "POST만 허용됩니다." } });
      return;
    }

    const sendError = (code, message, status = 400) => {
      res.status(status).json({ error: { code, message } });
    };

    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        sendError("unauthenticated", "로그인한 후에만 비밀번호 초기화를 할 수 있습니다.", 401);
        return;
      }
      const idToken = authHeader.split("Bearer ")[1];
      let decodedToken;
      try {
        decodedToken = await admin.auth().verifyIdToken(idToken);
      } catch (e) {
        sendError("unauthenticated", "로그인이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.", 401);
        return;
      }
      const callerUid = decodedToken.uid;

      let body = {};
      try {
        body = typeof req.body === "object" && req.body !== null ? req.body : {};
      } catch (e) {
        sendError("invalid-argument", "요청 본문이 올바르지 않습니다.");
        return;
      }
      const targetUserId = body.targetUserId ? String(body.targetUserId).trim() : null;
      const newPassword = body.newPassword ? String(body.newPassword) : null;

      if (!targetUserId) {
        sendError("invalid-argument", "대상 사용자 ID(targetUserId)가 필요합니다.");
        return;
      }
      if (!newPassword || newPassword.length < 6) {
        sendError("invalid-argument", "새 비밀번호는 6자 이상이어야 합니다.");
        return;
      }

      const callerDoc = await admin.firestore().collection("users").doc(callerUid).get();
      if (!callerDoc.exists) {
        sendError("permission-denied", "호출자 정보를 찾을 수 없습니다.", 403);
        return;
      }
      const grade = callerDoc.data().grade;
      const isAdmin = grade === 1 || grade === "1";
      if (!isAdmin) {
        sendError("permission-denied", "관리자(grade=1)만 다른 사용자의 비밀번호를 초기화할 수 있습니다.", 403);
        return;
      }

      const targetUserRef = admin.firestore().collection("users").doc(targetUserId);
      const targetUserSnap = await targetUserRef.get();
      if (!targetUserSnap.exists) {
        sendError("not-found", "대상 사용자 정보를 찾을 수 없습니다. 사용자 목록에서 선택한 계정인지 확인해 주세요.", 404);
        return;
      }
      const targetData = targetUserSnap.data() || {};
      const authUid =
        (targetData.uid && String(targetData.uid).trim()) ||
        (targetData.id && String(targetData.id).trim()) ||
        targetUserId;
      if (!authUid || authUid.length > 128) {
        sendError("invalid-argument", "대상 사용자 ID가 올바르지 않습니다.");
        return;
      }

      let resolvedAuthUid = null;
      try {
        await admin.auth().getUser(authUid);
        resolvedAuthUid = authUid;
      } catch (getUserErr) {
        const code = getUserErr.code || (getUserErr.errorInfo && getUserErr.errorInfo.code);
        if (code === "auth/user-not-found") {
          const email = targetData.email && String(targetData.email).trim();
          if (email) {
            try {
              const userRecord = await admin.auth().getUserByEmail(email);
              resolvedAuthUid = userRecord.uid;
              console.log("[adminResetUserPassword] 이메일로 Auth UID 조회 성공:", { email, uid: resolvedAuthUid });
            } catch (emailErr) {
              console.error("[adminResetUserPassword] getUserByEmail 실패:", emailErr);
              sendError("not-found", "해당 사용자는 Firebase 로그인 계정이 없습니다. 이메일/비밀번호로 가입한 사용자만 비밀번호 초기화가 가능합니다.", 404);
              return;
            }
          } else {
            sendError("not-found", "해당 사용자는 Firebase 로그인 계정이 없습니다. 이메일/비밀번호로 가입한 사용자만 비밀번호 초기화가 가능합니다.", 404);
            return;
          }
        } else {
          console.error("[adminResetUserPassword] getUser 실패:", getUserErr);
          sendError("internal", "대상 사용자 확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", 500);
          return;
        }
      }

      if (!resolvedAuthUid) {
        sendError("not-found", "대상 사용자를 Firebase Auth에서 찾을 수 없습니다.", 404);
        return;
      }

      console.log("[adminResetUserPassword] 비밀번호 변경 시도:", { targetUserId, resolvedAuthUid });
      await admin.auth().updateUser(resolvedAuthUid, { password: newPassword });
      console.log("[adminResetUserPassword] 비밀번호 변경 완료:", resolvedAuthUid);
      res.status(200).json({ result: { success: true, message: "비밀번호가 초기화되었습니다." } });
    } catch (err) {
      const code = err.code || (err.errorInfo && err.errorInfo.code);
      const rawMessage = (err && err.message) ? String(err.message).trim() : "";
      console.error("[adminResetUserPassword] 오류 code=", code, "message=", rawMessage, "err=", err);

      if (code === "auth/user-not-found") {
        sendError("not-found", "대상 사용자를 Firebase Auth에서 찾을 수 없습니다.", 404);
        return;
      }
      if (code === "auth/weak-password") {
        sendError("invalid-argument", "비밀번호가 너무 약합니다. 6자 이상 입력해 주세요.");
        return;
      }
      if (code === "auth/invalid-uid" || code === "auth/argument-error") {
        sendError("invalid-argument", "대상 사용자 ID가 올바르지 않습니다. 사용자 목록에서 다시 선택해 주세요.");
        return;
      }
      if (code === "auth/operation-not-allowed") {
        sendError("failed-precondition", "비밀번호 변경이 허용되지 않은 로그인 방식입니다.", 412);
        return;
      }

      const userMessage =
        /^internal$/i.test(rawMessage) || !rawMessage
          ? "비밀번호 변경 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요."
          : rawMessage;
      sendError("internal", userMessage, 500);
    }
  }
);

/** 본인 확인용: 전화번호(contact)·생년(birth_year) 일치 시 이메일/비밀번호 계정 비밀번호만 변경 (로그인 불필요) */
function selfResetDigitsOnly(raw) {
  return String(raw || "").replace(/\D+/g, "");
}
function selfResetFormatContactForDb(digitsRaw) {
  const d = selfResetDigitsOnly(digitsRaw);
  if (!d) return "";
  if (d.length < 7) return d;
  const head = d.slice(0, 3);
  const tail = d.slice(-4);
  const mid = d.slice(head.length, d.length - tail.length);
  return `${head}-${mid}-${tail}`;
}

const SELF_SERVICE_RESET_GENERIC =
  "등록된 정보와 일치하지 않습니다. 전화번호·생년·비밀번호를 다시 확인해 주세요.";

exports.selfServiceResetPasswordHttp = onRequest(
  { cors: false },
  async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({ error: { code: "method-not-allowed", message: "POST만 허용됩니다." } });
      return;
    }

    const sendError = (code, message, status = 400) => {
      res.status(status).json({ error: { code, message } });
    };

    try {
      let body = {};
      try {
        const raw = req.body;
        if (typeof raw === "string") {
          try {
            body = JSON.parse(raw) || {};
          } catch (eParse) {
            body = {};
          }
        } else if (typeof raw === "object" && raw !== null) {
          body = raw;
        }
      } catch (e) {
        sendError("invalid-argument", "요청 본문이 올바르지 않습니다.");
        return;
      }

      const contactRaw = body.contact != null ? String(body.contact).trim() : "";
      const birthYearRaw = body.birthYear != null ? String(body.birthYear).trim() : "";
      const newPassword = body.newPassword != null ? String(body.newPassword) : "";
      const newPasswordConfirm = body.newPasswordConfirm != null ? String(body.newPasswordConfirm) : "";

      const phoneDigits = selfResetDigitsOnly(contactRaw);
      if (phoneDigits.length < 10 || phoneDigits.length > 11) {
        sendError("invalid-argument", "ID(전화번호)를 올바르게 입력해 주세요.");
        return;
      }
      if (!birthYearRaw || !/^\d{4}$/.test(birthYearRaw)) {
        sendError("invalid-argument", "생년(4자리)을 입력해 주세요.");
        return;
      }
      const birthYearNum = parseInt(birthYearRaw, 10);
      if (!Number.isFinite(birthYearNum) || birthYearNum < 1900 || birthYearNum > 2100) {
        sendError("invalid-argument", "생년(4자리)을 올바르게 입력해 주세요.");
        return;
      }
      if (!newPassword || newPassword.length < 6) {
        sendError("invalid-argument", "비밀번호 초기화 번호는 6자 이상이어야 합니다.");
        return;
      }
      if (newPassword !== newPasswordConfirm) {
        sendError("invalid-argument", "비밀번호 초기화 번호와 확인 입력이 일치하지 않습니다.");
        return;
      }

      const db = admin.firestore();
      const formattedContact = selfResetFormatContactForDb(contactRaw);

      let snaps = await db.collection("users").where("contact", "==", formattedContact).limit(5).get();
      if (snaps.empty && phoneDigits !== formattedContact) {
        snaps = await db.collection("users").where("contact", "==", phoneDigits).limit(5).get();
      }

      if (snaps.empty || snaps.size !== 1) {
        sendError("permission-denied", SELF_SERVICE_RESET_GENERIC, 403);
        return;
      }

      const doc = snaps.docs[0];
      const data = doc.data() || {};
      const storedBirth = data.birth_year;
      const storedBirthNum =
        storedBirth == null || storedBirth === "" ? NaN : parseInt(String(storedBirth), 10);
      if (!Number.isFinite(storedBirthNum) || storedBirthNum !== birthYearNum) {
        sendError("permission-denied", SELF_SERVICE_RESET_GENERIC, 403);
        return;
      }

      const authUidFromDoc =
        (data.uid && String(data.uid).trim()) ||
        (data.id && String(data.id).trim()) ||
        doc.id;

      let resolvedAuthUid = null;
      try {
        await admin.auth().getUser(authUidFromDoc);
        resolvedAuthUid = authUidFromDoc;
      } catch (getUserErr) {
        const code = getUserErr.code || (getUserErr.errorInfo && getUserErr.errorInfo.code);
        if (code === "auth/user-not-found") {
          const email =
            (data.email && String(data.email).trim()) || `${phoneDigits}@stelvio.ai`;
          try {
            const userRecord = await admin.auth().getUserByEmail(email);
            resolvedAuthUid = userRecord.uid;
          } catch (emailErr) {
            sendError("permission-denied", SELF_SERVICE_RESET_GENERIC, 403);
            return;
          }
        } else {
          console.error("[selfServiceResetPassword] getUser 실패:", getUserErr);
          sendError("internal", "계정 확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", 500);
          return;
        }
      }

      if (!resolvedAuthUid) {
        sendError("permission-denied", SELF_SERVICE_RESET_GENERIC, 403);
        return;
      }

      try {
        await admin.auth().updateUser(resolvedAuthUid, { password: newPassword });
      } catch (updErr) {
        const code = updErr.code || (updErr.errorInfo && updErr.errorInfo.code);
        const rawMessage = (updErr && updErr.message) ? String(updErr.message).trim() : "";
        console.error("[selfServiceResetPassword] updateUser 오류 code=", code, "message=", rawMessage);
        if (code === "auth/weak-password") {
          sendError("invalid-argument", "비밀번호가 너무 약합니다. 6자 이상으로 다시 입력해 주세요.");
          return;
        }
        if (code === "auth/user-not-found") {
          sendError("permission-denied", SELF_SERVICE_RESET_GENERIC, 403);
          return;
        }
        if (code === "auth/operation-not-allowed") {
          sendError(
            "failed-precondition",
            "이 계정은 비밀번호 로그인을 사용할 수 없습니다. 관리자에게 문의해 주세요.",
            412
          );
          return;
        }
        sendError("internal", "비밀번호 변경 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", 500);
        return;
      }

      res.status(200).json({
        result: { success: true, message: "비밀번호가 변경되었습니다. 새 비밀번호로 로그인해 주세요." },
      });
    } catch (err) {
      console.error("[selfServiceResetPassword] 오류:", err);
      sendError("internal", "처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", 500);
    }
  }
);

/**
 * 회원가입 전화번호 문자(SMS) 인증 — 알리고 일반 SMS API(apis.aligo.in/send/) 사용.
 * 카카오 알림톡용 ALIGO_TOKEN은 필요 없다(SMS는 key/user_id만 사용 — aligoapi 패키지의
 * aligo_sms.js 예제 참고). 발신번호는 알리고 콘솔에 SMS용으로 사전등록된 번호를 사용한다.
 *
 * 코드는 Firestore phone_otp_codes/{phoneDigits}에 평문으로 저장한다 — 3분 만료·5회 시도
 * 제한이 걸린 단발성 저가치 비밀번호라 admin 전용 접근(클라이언트 직접 조회 불가)만으로
 * 충분하다고 판단(비밀번호·결제정보 등과는 위협 모델이 다름).
 */
const ALIGO_SMS_SENDER = "01050149029";
const PHONE_OTP_COLLECTION = "phone_otp_codes";
const PHONE_OTP_TTL_MS = 3 * 60 * 1000; // 3분 — 코드베이스에 재사용할 기존 인증 유효시간 값이 없어 신규 도입
// 재전송 쿨다운은 인증번호 유효시간과 동일하게 맞춘다(기존 코드가 아직 유효한 동안엔
// 새 코드를 또 받을 필요가 없음 — 버튼에 표시되는 시간도 이 값을 그대로 사용).
const PHONE_OTP_RESEND_COOLDOWN_MS = PHONE_OTP_TTL_MS;
const PHONE_OTP_MAX_SENDS_PER_DAY = 5;
const PHONE_OTP_MAX_ATTEMPTS = 5;
// SMS 발송 테스트가 끝나 정상 로직(기가입 번호 차단)으로 복원됨.
const PHONE_OTP_TEMP_SKIP_DUPLICATE_CHECK = false;

function phoneOtpDigitsOnly(raw) {
  return String(raw || "").replace(/\D/g, "");
}

function isValidKoreanMobileDigits(digits) {
  return /^01[0-9]\d{7,8}$/.test(digits);
}

function phoneOtpTodayStr() {
  return new Date().toISOString().slice(0, 10);
}

/** withdrawn(탈퇴) 계정과 동일한 판정 기준(assets/js/userManager.js의 getUserAccountStatus)을
 * 서버에서도 재현 — 탈퇴 계정은 재가입 대상이라 "이미 등록된 번호" 차단에서 제외한다. */
function phoneOtpIsWithdrawnAccountData(d) {
  if (!d) return false;
  if (d.is_active === false) return true;
  const s = String(d.account_status || d.status || "").trim().toLowerCase();
  if (s === "withdrawn" || s === "inactive" || s === "deleted" || s === "deactivated") return true;
  if (d.withdrawn_at && String(d.withdrawn_at).trim() && s !== "active") return true;
  return false;
}

/** 이미 가입된(탈퇴하지 않은) 전화번호인지 확인 — selfServiceResetPasswordHttp와 동일한
 * formatted/digits 두 변형 조회 패턴을 재사용한다. */
async function phoneOtpIsAlreadyRegisteredActive(db, digits) {
  const formatted = selfResetFormatContactForDb(digits);
  let snaps = await db.collection("users").where("contact", "==", formatted).limit(5).get();
  if (snaps.empty && digits !== formatted) {
    snaps = await db.collection("users").where("contact", "==", digits).limit(5).get();
  }
  if (snaps.empty) return false;
  return snaps.docs.some((doc) => !phoneOtpIsWithdrawnAccountData(doc.data() || {}));
}

// 알리고 SMS API도 카카오 알림톡 API와 동일하게 발송 IP 화이트리스트를 요구한다
// (result_code=-101 "인증오류입니다.-IP" 실측 확인) — 카카오 릴레이 함수들과 동일한
// Cloud NAT 고정 IP(34.64.250.77, asia-northeast3)로 나가도록 동일 VPC 옵션을 적용한다.
const aligoKakaoNatEgressForSms = require("./lib/aligoKakaoNatEgress");
const sendPhoneVerificationCodeOptions = {
  ...aligoKakaoNatEgressForSms.ALIGO_KAKAO_CLOUD_FUNCTIONS_VPC_EGRESS_OPTS,
  cors: false,
  secrets: [aligoApiKeySecret, aligoUserIdSecret],
};
exports.sendPhoneVerificationCode = onRequest(sendPhoneVerificationCodeOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const digits = phoneOtpDigitsOnly(body.phone);
    if (!isValidKoreanMobileDigits(digits)) {
      res.status(400).json({ success: false, error: "올바른 휴대폰 번호를 입력해 주세요." });
      return;
    }

    const db = admin.firestore();
    // TEMP: SMS 발송 자체(IP 화이트리스트 수정) 테스트를 위해 기가입 번호 차단을 잠시 우회.
    // 테스트 종료 후 PHONE_OTP_TEMP_SKIP_DUPLICATE_CHECK를 false로 되돌려 정상 로직 복원할 것.
    if (!PHONE_OTP_TEMP_SKIP_DUPLICATE_CHECK && (await phoneOtpIsAlreadyRegisteredActive(db, digits))) {
      res.status(409).json({ success: false, error: "이미 등록된 번호입니다." });
      return;
    }
    const docRef = db.collection(PHONE_OTP_COLLECTION).doc(digits);
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() : null;
    const nowMs = Date.now();

    if (existing && existing.lastSentAt && nowMs - existing.lastSentAt.toMillis() < PHONE_OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((PHONE_OTP_RESEND_COOLDOWN_MS - (nowMs - existing.lastSentAt.toMillis())) / 1000);
      res.status(429).json({ success: false, error: `잠시 후 다시 시도해 주세요. (${waitSec}초 후 재전송 가능)` });
      return;
    }
    const today = phoneOtpTodayStr();
    const sentTodayCount = existing && existing.sendCountDate === today ? Number(existing.sendCountToday) || 0 : 0;
    if (sentTodayCount >= PHONE_OTP_MAX_SENDS_PER_DAY) {
      res.status(429).json({ success: false, error: "오늘 요청 가능한 인증번호 전송 횟수를 초과했습니다." });
      return;
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));

    const { scrubAligoCredential } = require("./lib/aligoCredentials");
    const apikey = scrubAligoCredential(aligoApiKeySecret.value());
    const userid = scrubAligoCredential(aligoUserIdSecret.value());
    if (!apikey || !userid) {
      console.error("[sendPhoneVerificationCode] ALIGO_API_KEY/ALIGO_USER_ID 미설정");
      res.status(500).json({ success: false, error: "문자 발송 설정이 올바르지 않습니다. 관리자에게 문의해 주세요." });
      return;
    }

    const aligoapi = require("aligoapi");
    const smsReq = {
      headers: { "content-type": "application/json" },
      body: {
        sender: ALIGO_SMS_SENDER,
        receiver: digits,
        msg: `[STELVIO] 인증번호 [${code}]를 입력해 주세요. (3분 이내 유효)`,
        msg_type: "SMS",
      },
    };
    const smsAuth = { key: apikey, user_id: userid };
    const raw = await aligoapi.send(smsReq, smsAuth);
    const resultCode = raw && raw.result_code !== undefined ? String(raw.result_code) : "";
    if (resultCode !== "1") {
      console.error("[sendPhoneVerificationCode] Aligo SMS 전송 실패:", JSON.stringify(raw));
      res.status(502).json({ success: false, error: "문자 전송에 실패했습니다. 잠시 후 다시 시도해 주세요." });
      return;
    }

    await docRef.set({
      code,
      expiresAt: admin.firestore.Timestamp.fromMillis(nowMs + PHONE_OTP_TTL_MS),
      attempts: 0,
      verified: false,
      verifiedAt: null,
      lastSentAt: admin.firestore.Timestamp.fromMillis(nowMs),
      sendCountToday: sentTodayCount + 1,
      sendCountDate: today,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    res.status(200).json({ success: true, expiresInSeconds: PHONE_OTP_TTL_MS / 1000 });
  } catch (e) {
    console.error("[sendPhoneVerificationCode]", e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: "인증번호 전송 중 오류가 발생했습니다." });
  }
});

const verifyPhoneVerificationCodeOptions = { cors: false };
exports.verifyPhoneVerificationCode = onRequest(verifyPhoneVerificationCodeOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const digits = phoneOtpDigitsOnly(body.phone);
    const code = String(body.code || "").trim();
    if (!isValidKoreanMobileDigits(digits) || !/^[0-9]{6}$/.test(code)) {
      res.status(400).json({ success: false, error: "요청 값이 올바르지 않습니다." });
      return;
    }

    const db = admin.firestore();
    const docRef = db.collection(PHONE_OTP_COLLECTION).doc(digits);
    const snap = await docRef.get();
    if (!snap.exists) {
      res.status(400).json({ success: false, error: "인증번호를 먼저 요청해 주세요." });
      return;
    }
    const data = snap.data();
    if (data.verified === true) {
      res.status(200).json({ success: true });
      return;
    }
    if (!data.expiresAt || data.expiresAt.toMillis() < Date.now()) {
      res.status(400).json({ success: false, error: "인증번호가 만료되었습니다. 다시 요청해 주세요." });
      return;
    }
    if ((Number(data.attempts) || 0) >= PHONE_OTP_MAX_ATTEMPTS) {
      res.status(400).json({ success: false, error: "시도 횟수를 초과했습니다. 인증번호를 다시 요청해 주세요." });
      return;
    }
    if (String(data.code) !== code) {
      await docRef.update({ attempts: admin.firestore.FieldValue.increment(1) });
      res.status(400).json({ success: false, error: "인증번호가 일치하지 않습니다." });
      return;
    }

    await docRef.update({ verified: true, verifiedAt: admin.firestore.FieldValue.serverTimestamp() });
    res.status(200).json({ success: true });
  } catch (e) {
    console.error("[verifyPhoneVerificationCode]", e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: "인증번호 확인 중 오류가 발생했습니다." });
  }
});

/**
 * Strava 인증 코드를 액세스/리프레시 토큰으로 교환하고 users/{userId}에 저장.
 * Client Secret은 서버(Secret Manager)에서만 사용. appConfig/strava에서 client_id, redirect_uri 읽음.
 * onRequest로 변경하여 CORS 수동 처리
 */
// Secret이 있으면 secrets 배열에 포함, 없으면 Secret 없이 배포
const exchangeStravaCodeConfig = supabaseDualWriteServer.appendServiceRoleSecret({ cors: CORS_ORIGINS });
if (STRAVA_CLIENT_SECRET) {
  exchangeStravaCodeConfig.secrets.push(STRAVA_CLIENT_SECRET);
}

exports.exchangeStravaCode = onRequest(
  exchangeStravaCodeConfig,
  async (req, res) => {
    // OPTIONS preflight 요청 처리 (Firebase Functions v2의 cors 옵션과 함께 사용)
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Origin", req.headers.origin || "*");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.set("Access-Control-Max-Age", "3600");
      res.status(204).send("");
      return;
    }

    // CORS 헤더 설정 (실제 요청에 대해)
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.some(allowed => 
      typeof allowed === 'string' ? origin === allowed : allowed.test(origin)
    )) {
      res.set("Access-Control-Allow-Origin", origin);
    } else if (CORS_ORIGINS.length === 0) {
      res.set("Access-Control-Allow-Origin", "*");
    }
    res.set("Access-Control-Allow-Credentials", "true");

    try {
      const data = req.method === "POST" ? req.body : {};
      const code = typeof data.code === "string" ? data.code.trim() : "";
      const userId = data.userId != null ? String(data.userId).trim() : "";

      if (!code || !userId) {
        throw new HttpsError(
          "invalid-argument",
          "code와 userId가 필요합니다."
        );
      }

      const db = admin.firestore();
      const appConfig = await appConfigCache.getAppConfigDocCached(admin, "strava");
      if (!appConfig) {
        throw new HttpsError(
          "failed-precondition",
          "Strava 앱 설정(appConfig/strava)이 없습니다. Firestore에 strava_client_id, strava_redirect_uri를 설정하세요."
        );
      }

      const clientId = appConfig.strava_client_id || "";
      const redirectUri = appConfig.strava_redirect_uri || "";
      
      // Secret에서 값을 가져오되, 없거나 빈 값이면 하드코딩된 값 사용
      let clientSecret;
      if (STRAVA_CLIENT_SECRET) {
        try {
          let secretValue = STRAVA_CLIENT_SECRET.value();
          // Secret 값에서 따옴표 제거 (JSON 파싱 오류 방지)
          if (secretValue && typeof secretValue === 'string') {
            secretValue = secretValue.trim();
            // 앞뒤 따옴표 제거
            if ((secretValue.startsWith('"') && secretValue.endsWith('"')) ||
                (secretValue.startsWith("'") && secretValue.endsWith("'"))) {
              secretValue = secretValue.slice(1, -1);
            }
          }
          clientSecret = secretValue && secretValue.trim() ? secretValue : STRAVA_CLIENT_SECRET_VALUE;
        } catch (e) {
          console.warn("[exchangeStravaCode] Secret 값 읽기 실패, 하드코딩된 값 사용:", e.message);
          clientSecret = STRAVA_CLIENT_SECRET_VALUE;
        }
      } else {
        clientSecret = STRAVA_CLIENT_SECRET_VALUE;
      }

      // Secret 값 검증 (앞부분만 로그)
      const expectedSecretPrefix = "6cd67a28f1"; // 실제 Secret의 앞 10자
      const actualSecretPrefix = clientSecret ? clientSecret.substring(0, 10) : "";
      const secretMatches = actualSecretPrefix === expectedSecretPrefix;
      
      console.log("[exchangeStravaCode] 설정 확인:", {
        hasClientId: !!clientId,
        hasRedirectUri: !!redirectUri,
        hasClientSecret: !!clientSecret,
        clientId: clientId,
        redirectUri: redirectUri,
        clientIdLength: clientId.length,
        redirectUriLength: redirectUri.length,
        clientSecretLength: clientSecret ? clientSecret.length : 0,
        clientSecretPrefix: actualSecretPrefix + "...", // Secret 일부만 로그
        secretMatches: secretMatches, // Secret 값이 올바른지 확인
        codeLength: code ? code.length : 0,
        codePrefix: code ? code.substring(0, 10) + "..." : "없음"
      });
      
      if (!secretMatches && clientSecret) {
        console.warn("[exchangeStravaCode] ⚠️ Secret 값이 예상과 다릅니다. Secret Manager 값을 확인하세요.");
      }

      if (!clientId || !clientSecret || !redirectUri) {
        const missing = [];
        if (!clientId) missing.push("strava_client_id");
        if (!clientSecret) missing.push("STRAVA_CLIENT_SECRET");
        if (!redirectUri) missing.push("strava_redirect_uri");
        throw new HttpsError(
          "failed-precondition",
          `Strava 설정이 불완전합니다. 누락된 항목: ${missing.join(", ")}`
        );
      }

      const tokenUrl = "https://www.strava.com/api/v3/oauth/token";
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      });

      const tokenRes = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        const errorDetails = {
          status: tokenRes.status,
          statusText: tokenRes.statusText,
          response: tokenData,
          requestBody: {
            client_id: clientId,
            redirect_uri: redirectUri,
            code: code ? code.substring(0, 10) + "..." : "없음",
            grant_type: "authorization_code",
            hasClientSecret: !!clientSecret,
            clientSecretLength: clientSecret ? clientSecret.length : 0
          }
        };
        console.error("[exchangeStravaCode] Strava API 오류:", JSON.stringify(errorDetails, null, 2));
        
        // 더 자세한 오류 메시지
        let errorMsg = "Strava 토큰 교환 실패: ";
        if (tokenData.error) {
          errorMsg += tokenData.error;
          if (tokenData.error_description) {
            errorMsg += " - " + tokenData.error_description;
          }
        } else if (tokenData.message) {
          errorMsg += tokenData.message;
        } else {
          errorMsg += `HTTP ${tokenRes.status}`;
        }
        
        throw new HttpsError("internal", errorMsg);
      }

      const accessToken = tokenData.access_token || "";
      const refreshToken = tokenData.refresh_token || "";
      const expiresAt = tokenData.expires_at != null ? Number(tokenData.expires_at) : 0;
      const scopeUpdate = buildStravaScopeUpdate(tokenData);
      const athleteId = tokenData.athlete != null && tokenData.athlete.id != null ? Number(tokenData.athlete.id) : null;

      if (!accessToken || !refreshToken) {
        throw new HttpsError(
          "internal",
          "Strava에서 access_token 또는 refresh_token을 받지 못했습니다."
        );
      }

      const userRef = db.collection("users").doc(userId);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        throw new HttpsError("not-found", "해당 사용자를 찾을 수 없습니다.");
      }

      const prevAthleteId = Number((userSnap.data() || {}).strava_athlete_id) || 0;
      // 재연동 시 Strava가 이전과 다른 athlete_id를 반환하면(다른 계정으로 승인) 조용히 덮어쓰지 않고
      // 감사 로그·플래그를 남긴다 — 잘못된 계정 연결로 이후 활동이 통째로 수집되지 않는 사고 방지.
      const athleteMismatch =
        prevAthleteId > 0 && athleteId != null && athleteId > 0 && athleteId !== prevAthleteId;
      if (athleteMismatch) {
        console.error(
          "[exchangeStravaCode] ⚠️ STRAVA ATHLETE MISMATCH — 재연동 시 이전과 다른 Strava 계정이 연결됨:",
          { userId, previousAthleteId: prevAthleteId, newAthleteId: athleteId }
        );
      }

      const updateData = {
        strava_access_token: accessToken,
        strava_refresh_token: refreshToken,
        strava_expires_at: expiresAt,
        ...scopeUpdate,
      };
      if (athleteId != null) updateData.strava_athlete_id = athleteId;
      if (athleteMismatch) {
        updateData.strava_athlete_id_prev = prevAthleteId;
        updateData.strava_athlete_mismatch_at = new Date().toISOString();
        updateData.strava_athlete_mismatch_pending_review = true;
      }
      await userRef.update(updateData);
      await stravaSyncRetry.clearStravaAuthInvalidOnReconnect(db, userId);
      await stravaSyncRetry.scheduleStravaReconnectBackfill(db, userId);

      res.status(200).json(
        athleteMismatch
          ? { success: true, athleteMismatch: true, previousAthleteId: prevAthleteId, newAthleteId: athleteId }
          : { success: true }
      );
    } catch (err) {
      console.error("[exchangeStravaCode]", err);
      if (!res.headersSent) {
        const statusCode = (err && err.code === "invalid-argument") ? 400 :
          (err && err.code === "not-found") ? 404 :
          (err && err.code === "failed-precondition") ? 412 : 500;
        res.status(statusCode).json({
          success: false,
          error: (err && err.message) || "Strava 토큰 교환 중 오류가 발생했습니다."
        });
      }
    }
  }
);

/**
 * Strava 리프레시 토큰으로 액세스 토큰 갱신 후 users/{userId} 업데이트.
 * 클라이언트는 userId만 전달; 리프레시 토큰은 서버가 Firestore에서 읽음.
 * onRequest로 변경하여 CORS 수동 처리
 */
// refreshStravaToken도 동일한 설정 사용
const refreshStravaTokenConfig = supabaseDualWriteServer.appendServiceRoleSecret({ cors: CORS_ORIGINS });
if (STRAVA_CLIENT_SECRET) {
  refreshStravaTokenConfig.secrets.push(STRAVA_CLIENT_SECRET);
}

exports.refreshStravaToken = onRequest(
  refreshStravaTokenConfig,
  async (req, res) => {
    // OPTIONS preflight 요청 처리 (Firebase Functions v2의 cors 옵션과 함께 사용)
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Origin", req.headers.origin || "*");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.set("Access-Control-Max-Age", "3600");
      res.status(204).send("");
      return;
    }

    // CORS 헤더 설정 (실제 요청에 대해)
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.some(allowed => 
      typeof allowed === 'string' ? origin === allowed : allowed.test(origin)
    )) {
      res.set("Access-Control-Allow-Origin", origin);
    } else if (CORS_ORIGINS.length === 0) {
      res.set("Access-Control-Allow-Origin", "*");
    }
    res.set("Access-Control-Allow-Credentials", "true");

    try {
      const data = req.method === "POST" ? req.body : {};
      const userId = data.userId != null ? String(data.userId).trim() : "";

      if (!userId) {
        throw new HttpsError(
          "invalid-argument",
          "userId가 필요합니다."
        );
      }

      const db = admin.firestore();
      const userRef = db.collection("users").doc(userId);
      const userSnap = await userRef.get();
      if (!userSnap.exists) {
        throw new HttpsError("not-found", "해당 사용자를 찾을 수 없습니다.");
      }

      const refreshToken = userSnap.data().strava_refresh_token || "";
      if (!refreshToken) {
        throw new HttpsError(
          "failed-precondition",
          "해당 사용자에게 Strava 리프레시 토큰이 없습니다."
        );
      }

      const appConfig = await appConfigCache.getAppConfigDocCached(admin, "strava");
      if (!appConfig) {
        throw new HttpsError(
          "failed-precondition",
          "Strava 앱 설정(appConfig/strava)이 없습니다."
        );
      }

      const clientId = appConfig.strava_client_id || "";
      
      // Secret에서 값을 가져오되, 없거나 빈 값이면 하드코딩된 값 사용
      let clientSecret;
      if (STRAVA_CLIENT_SECRET) {
        try {
          let secretValue = STRAVA_CLIENT_SECRET.value();
          // Secret 값에서 따옴표 제거 (JSON 파싱 오류 방지)
          if (secretValue && typeof secretValue === 'string') {
            secretValue = secretValue.trim();
            // 앞뒤 따옴표 제거
            if ((secretValue.startsWith('"') && secretValue.endsWith('"')) ||
                (secretValue.startsWith("'") && secretValue.endsWith("'"))) {
              secretValue = secretValue.slice(1, -1);
            }
          }
          clientSecret = secretValue && secretValue.trim() ? secretValue : STRAVA_CLIENT_SECRET_VALUE;
        } catch (e) {
          console.warn("[refreshStravaToken] Secret 값 읽기 실패, 하드코딩된 값 사용:", e.message);
          clientSecret = STRAVA_CLIENT_SECRET_VALUE;
        }
      } else {
        clientSecret = STRAVA_CLIENT_SECRET_VALUE;
      }

      if (!clientId || !clientSecret) {
        throw new HttpsError(
          "failed-precondition",
          "Strava 설정이 불완전합니다."
        );
      }

      const tokenUrl = "https://www.strava.com/api/v3/oauth/token";
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });

      const tokenRes = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok) {
        const msg = tokenData.message || tokenData.error || `Strava ${tokenRes.status}`;
        throw new HttpsError("internal", "Strava 토큰 갱신 실패: " + msg);
      }

      const accessToken = tokenData.access_token || "";
      const newRefreshToken = tokenData.refresh_token || refreshToken;
      const expiresAt = tokenData.expires_at != null ? Number(tokenData.expires_at) : 0;
      const scopeUpdate = buildStravaScopeUpdate(tokenData);

      if (!accessToken) {
        throw new HttpsError(
          "internal",
          "Strava에서 access_token을 받지 못했습니다."
        );
      }

      await userRef.update({
        strava_access_token: accessToken,
        strava_refresh_token: newRefreshToken,
        strava_expires_at: expiresAt,
        ...scopeUpdate,
      });

      res.status(200).json({ success: true, accessToken, scope: scopeUpdate.strava_scope || undefined });
    } catch (err) {
      console.error("[refreshStravaToken]", err);
      if (!res.headersSent) {
        const statusCode = (err && err.code === "invalid-argument") ? 400 :
          (err && err.code === "not-found") ? 404 :
          (err && err.code === "failed-precondition") ? 412 : 500;
        res.status(statusCode).json({
          success: false,
          error: (err && err.message) || "Strava 토큰 갱신 중 오류가 발생했습니다."
        });
      }
    }
  }
);

// ---------- Strava 전날 로그 동기화 (Firebase 기반, 수동 동기화와 동일한 Firestore 사용자/로그/포인트 사용) ----------
function getStravaClientSecret() {
  let clientSecret = STRAVA_CLIENT_SECRET_VALUE;
  if (STRAVA_CLIENT_SECRET) {
    try {
      let v = STRAVA_CLIENT_SECRET.value();
      if (v && typeof v === "string") {
        v = v.trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        if (v) clientSecret = v;
      }
    } catch (e) {
      console.warn("[stravaSyncPreviousDay] Secret 읽기 실패, 기본값 사용:", e.message);
    }
  }
  return clientSecret;
}

function normalizeStravaScopes(scope) {
  return String(scope || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildStravaScopeUpdate(tokenData) {
  if (!tokenData || tokenData.scope == null) return {};
  const scopes = normalizeStravaScopes(tokenData.scope);
  return {
    strava_scope: scopes.join(" "),
    strava_scope_checked_at: new Date().toISOString(),
    strava_has_activity_read: scopes.includes("activity:read"),
    strava_has_activity_read_all: scopes.includes("activity:read_all"),
  };
}

/** STELVIO rTSS: 프로필 체중 없을 때 가정 체중 (kJ 가드레일·W/kg 가중치용) */
const STELVIO_RTSS_DEFAULT_WEIGHT_KG = 70;

/**
 * 지속시간별 생리학적으로 타당한 IF(강도계수=NP/FTP) 상한.
 * Coggan/Allen의 IF 구간 정의(Training and Racing with a Power Meter) 기준 —
 * FTP 자체가 "약 60분간 유지 가능한 최대 파워"로 정의되므로, 60~90분을 넘어서는
 * 라이딩에서 IF가 1.0 이상으로 수 시간 유지되는 것은 생리학적으로 불가능하다
 * (그게 가능하다면 그 라이딩의 NP 자체가 실제 FTP에 더 가깝다는 뜻).
 * FTP를 실제보다 낮게(오래돼) 설정한 사용자가 장시간 라이딩을 하면 TSS가 IF²에
 * 비례해 폭증하는 문제(예: 4시간 라이딩·IF 1.07 → TSS 474)를 막기 위해,
 * Garmin/TrainingPeaks 등이 FTP 자동 감지에 쓰는 것과 동일한 파워-지속시간
 * 곡선 개념으로 라이딩 시간별 IF 상한을 두고 그 이상은 클램프한다.
 */
function maxPlausibleIntensityFactorForDuration(durationSec) {
  const min = Number(durationSec) / 60;
  if (min <= 20) return 1.3; // 무산소/VO2max성 짧은 최대 노력
  if (min <= 60) return 1.1; // FTP 테스트 길이 내외의 임계 구간
  if (min <= 90) return 0.98; // 장시간 임계/스위트스팟 경계
  if (min <= 180) return 0.88; // 템포~스위트스팟(1.5~3시간)
  if (min <= 300) return 0.8; // 장거리 템포~엔듀런스(3~5시간)
  return 0.72; // 5시간 이상 초장거리 엔듀런스
}

/**
 * STELVIO 글로벌 개정 TSS (rTSS) — W/kg 가중치
 * [수정] kJ 가드레일 재설계 (클라이언트 stelvioRtss.js와 동일한 로직 적용)
 *  구버전 wPerKg < 2.5 → tssPerKJ > 15.0, wPerKg > 4.0 → tssPerKJ < 6.0 로직은
 *  정상 범위(0.05~0.8 TSS/kJ)보다 10~100배 높아 비정상 파워 데이터 입력 시 수천~수만 TSS 발생.
 *  (예: 2026-05-09~12 기간 TSS 4173·9927·9927.2 버그의 원인)
 *  변경 후: 1.5 TSS/kJ 단일 상한 + 500 TSS 절대 상한으로 통일.
 * [수정] 지속시간별 IF 상한 가드레일 추가 (클라이언트 stelvioRtss.js와 동일한 로직 적용)
 *  FTP가 실제보다 낮게 설정된 사용자가 장시간(수 시간) 라이딩을 하면, kJ/500 상한에
 *  걸리지 않는 범위 내에서도 IF²에 비례해 TSS가 비정상적으로 높게 산출되는 문제가
 *  있었다(예: 76kg·FTP 159W 사용자가 3.5~3.9시간 라이딩에서 IF 1.07~1.11을 기록해
 *  하루 TSS 462.7·474.8 산출 — 일반 라이더 기준 상식적으로 납득하기 어려운 수치).
 *  IF 1.0 이상을 1시간 넘게 유지하는 것은 FTP 정의상 불가능하므로, 근본 원인인
 *  IF 계산 단계에서 지속시간별 상한(maxPlausibleIntensityFactorForDuration)을 적용한다.
 */
function calculateStelvioRevisedTSS(durationSec, avgPower, np, ftp, weight) {
  const d = Number(durationSec);
  // 비정상 파워 데이터 방어: 최대 2500W (세계 최고 스프린터 피크 파워 수준)
  const npN = Math.min(Number(np), 2500);
  const ftpN = Number(ftp);
  const w = Number(weight);
  const avgN = Math.min(Number(avgPower), 2500);
  if (!ftpN || !w || ftpN <= 0 || w <= 0) return 0;
  if (npN <= 0 || avgN <= 0) return 0;
  if (!d || d <= 0) return 0;
  const rawIfFactor = npN / ftpN;
  const ifCap = maxPlausibleIntensityFactorForDuration(d);
  const ifFactor = Math.min(rawIfFactor, ifCap);
  const baseTSS = (d / 3600) * ifFactor * ifFactor * 100;
  const totalKJ = (avgN * d) / 1000;
  if (totalKJ <= 0) return 0;
  const wPerKg = ftpN / w;
  let wFactor = Math.pow(3.0 / wPerKg, 0.15);
  wFactor = Math.max(0.8, Math.min(1.2, wFactor));
  let adjustedTSS = baseTSS * wFactor;
  // TSS/kJ 상한: 정상 라이딩 최대 허용치(1.5 TSS/kJ) 초과 시 보정
  const tssPerKJ = adjustedTSS / totalKJ;
  if (tssPerKJ > 1.5) {
    adjustedTSS = totalKJ * 1.5;
  }
  // 단일 세션 절대 상한: 약 8시간 극한 레이스 기준 500 TSS
  if (adjustedTSS > 500) {
    adjustedTSS = 500;
  }
  return Math.round(adjustedTSS * 10) / 10;
}

function computeTssFromActivity(activity, ftp, weightKg) {
  const durationSec = Number(activity.moving_time) || 0;
  if (durationSec <= 0) return 0;
  const np = Number(activity.weighted_average_watts) || Number(activity.average_watts) || 0;
  if (np <= 0) return 0;
  ftp = Number(ftp) || 0;
  if (ftp <= 0) return 0;
  const avgW = Number(activity.average_watts) || 0;
  const avgForTss = avgW > 0 ? avgW : np;
  const wEff = (Number(weightKg) > 0) ? Number(weightKg) : STELVIO_RTSS_DEFAULT_WEIGHT_KG;
  return Math.max(0, calculateStelvioRevisedTSS(durationSec, avgForTss, np, ftp, wEff));
}

/** Strava API Rate Limit: 15분당 100회. 429 시 Retry-After(또는 60초) 대기, 최대 15분(900초)까지 대기 */
async function waitForStravaRateLimit(res) {
  if (res.status !== 429) return;
  const retryAfter = parseInt(res.headers.get("retry-after") || "60", 10);
  const waitMs = Math.min(retryAfter * 1000, 900000); // 최대 15분 (Strava 15분 단위 리셋)
  console.log(`[Strava] 429 Rate Limit, ${waitMs / 1000}초 대기 후 재시도`);
  await new Promise((r) => setTimeout(r, waitMs));
}

/** Strava API 호출 간 딜레이 (Rate Limit 예방: 15분당 100회 → 9초 간격 필요) */
const STRAVA_CALL_DELAY_MS = 9000;

/**
 * Strava 403 "Application Status Inactive" 판별.
 * Strava 개발자 프로그램 정책상 앱이 비활성/미승인 상태이면 모든 사용자 호출이
 * 403 {"resource":"Application","field":"Status","code":"Inactive"} 로 실패한다.
 * 이는 특정 사용자 토큰 문제가 아니라 client_id(앱) 레벨 공통 장애이므로,
 * 사용자별 재시도로는 복구되지 않고 Strava 설정(https://www.strava.com/settings/api)에서
 * 앱 재활성화/티어 상향 승인이 필요하다.
 */
function isStravaApplicationInactiveError(status, bodyText) {
  if (Number(status) !== 403) return false;
  const t = String(bodyText || "").toLowerCase();
  return t.includes("inactive") && (t.includes("application") || t.includes("status"));
}

/** 앱 비활성 상태를 운영자가 로그에서 즉시 식별하도록 남기는 공통 마커 로그 */
function logStravaApplicationInactive(context, extra) {
  console.error(
    "[Strava][APP_INACTIVE] Strava 애플리케이션이 비활성(Inactive) 상태입니다. " +
      "전체 사용자 수집 공통 장애 — https://www.strava.com/settings/api 에서 앱 상태/티어 확인 필요.",
    { context: context || "unknown", ...(extra || {}) }
  );
}

/** Strava 상세 활동 API 호출. 429 시 최대 5회 재시도 */
async function fetchStravaActivityDetail(accessToken, activityId) {
  const url = `https://www.strava.com/api/v3/activities/${activityId}`;
  const maxRetries = 5;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
      let res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.status === 429) {
        await waitForStravaRateLimit(res);
        continue;
      }
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        const appInactive = isStravaApplicationInactiveError(res.status, bodyText);
        if (appInactive) logStravaApplicationInactive("fetchStravaActivityDetail", { activityId });
        return {
          success: false,
          status: res.status,
          appInactive,
          error: `Strava ${res.status}${appInactive ? " Application Inactive" : ""}`,
        };
      }
      const activity = await res.json().catch(() => null);
      return activity ? { success: true, activity } : { success: false, error: "Invalid response" };
    } catch (e) {
      if (attempt === maxRetries) return { success: false, error: e.message || "Request failed" };
    }
  }
  return { success: false, error: "Strava 429 retries exhausted" };
}

const MAX_STRAVA_ELEVATION_PROFILE_POINTS = 160;

function downsampleNumericStreamArray(arr, maxN) {
  if (!Array.isArray(arr) || !arr.length) return null;
  if (arr.length <= maxN) {
    return arr.map((v) => Math.round(Number(v) || 0));
  }
  const n = arr.length;
  const step = Math.ceil(n / maxN);
  const out = [];
  for (let i = 0; i < n; i += step) out.push(Math.round(Number(arr[i]) || 0));
  const last = Math.round(Number(arr[n - 1]) || 0);
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/** Strava activity + streams → Firestore/Supabase 라우트 프로파일 필드 */
function buildStravaRouteProfileFields(activity, streamsRes) {
  const polyRaw =
    activity && activity.map && activity.map.summary_polyline
      ? String(activity.map.summary_polyline).trim()
      : activity && activity.summary_polyline
        ? String(activity.summary_polyline).trim()
        : "";
  const summaryPolyline = polyRaw || null;
  let elevationProfile = null;
  if (
    streamsRes &&
    streamsRes.success &&
    Array.isArray(streamsRes.altitude) &&
    streamsRes.altitude.length > 0
  ) {
    elevationProfile = downsampleNumericStreamArray(
      streamsRes.altitude,
      MAX_STRAVA_ELEVATION_PROFILE_POINTS
    );
  }
  if (!summaryPolyline && !elevationProfile) return null;
  return {
    summary_polyline: summaryPolyline,
    elevation_profile: elevationProfile,
    route_profile_updated_at: new Date().toISOString(),
  };
}

/** Firestore Strava 로그에 코스 polyline·고도 프로파일 보강이 필요한지 */
function stravaLogNeedsRouteProfile(logData) {
  const d = logData || {};
  if (!String(d.summary_polyline || "").trim()) return true;
  if (d.elevation_profile == null && d.elevation_profile_json == null) return true;
  if (Array.isArray(d.elevation_profile) && d.elevation_profile.length < 2) return true;
  if (Array.isArray(d.elevation_profile_json) && d.elevation_profile_json.length < 2) return true;
  return false;
}

/** Strava Streams API 호출 (watts, heartrate, altitude). 429 시 최대 5회 재시도 */
async function fetchStravaStreams(accessToken, activityId) {
  const url = `https://www.strava.com/api/v3/activities/${activityId}/streams?keys=time,watts,heartrate,altitude,distance&key_by_type=true`;
  const maxRetries = 5;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
      let res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.status === 429) {
        await waitForStravaRateLimit(res);
        continue;
      }
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        const appInactive = isStravaApplicationInactiveError(res.status, bodyText);
        if (appInactive) logStravaApplicationInactive("fetchStravaStreams", { activityId });
        return { success: false, status: res.status, appInactive, watts: null, heartrate: null, altitude: null, time: null };
      }
      const raw = await res.json().catch(() => null);
      let wattsArray = null;
      let heartrateArray = null;
      let altitudeArray = null;
      let timeArray = null;
      let distanceArray = null;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        wattsArray = Array.isArray(raw.watts) ? raw.watts : (raw.watts && Array.isArray(raw.watts.data) ? raw.watts.data : null);
        heartrateArray = Array.isArray(raw.heartrate)
          ? raw.heartrate
          : raw.heartrate && Array.isArray(raw.heartrate.data)
            ? raw.heartrate.data
            : null;
        altitudeArray = Array.isArray(raw.altitude)
          ? raw.altitude
          : raw.altitude && Array.isArray(raw.altitude.data)
            ? raw.altitude.data
            : null;
        timeArray = Array.isArray(raw.time) ? raw.time : (raw.time && Array.isArray(raw.time.data) ? raw.time.data : null);
        distanceArray = Array.isArray(raw.distance) ? raw.distance : (raw.distance && Array.isArray(raw.distance.data) ? raw.distance.data : null);
      } else {
        const streamArray = Array.isArray(raw) ? raw : raw && Array.isArray(raw.data) ? raw.data : [];
        const wattsStream = streamArray.find((s) => s && String(s.type || "").toLowerCase() === "watts");
        const heartrateStream = streamArray.find((s) => s && String(s.type || "").toLowerCase() === "heartrate");
        const altitudeStream = streamArray.find((s) => s && String(s.type || "").toLowerCase() === "altitude");
        const timeStream = streamArray.find((s) => s && String(s.type || "").toLowerCase() === "time");
        wattsArray = wattsStream && Array.isArray(wattsStream.data) ? wattsStream.data : null;
        heartrateArray = heartrateStream && Array.isArray(heartrateStream.data) ? heartrateStream.data : null;
        altitudeArray = altitudeStream && Array.isArray(altitudeStream.data) ? altitudeStream.data : null;
        timeArray = timeStream && Array.isArray(timeStream.data) ? timeStream.data : null;
        const distanceStream = streamArray.find((s) => s && String(s.type || "").toLowerCase() === "distance");
        distanceArray = distanceStream && Array.isArray(distanceStream.data) ? distanceStream.data : null;
      }
      return { success: true, watts: wattsArray, heartrate: heartrateArray, altitude: altitudeArray, time: timeArray, distance: distanceArray };
    } catch (e) {
      if (attempt === maxRetries) return { success: false, watts: null, heartrate: null, time: null };
    }
  }
  return { success: false, watts: null, heartrate: null, time: null };
}

/*
 * 평속 랭킹(2026-10-24): 아웃도어 라이딩 1·5·10·20·40·60분 피크 평균속도(km/h).
 *  - max_{N}min_speed_kmh : 기록 그대로의 최고 평속(일일 기록용, GPS 오류만 제외)
 *  - rank_{N}min_speed_kmh: 순위용 — 그 구간 평균 경사가 -1.5%보다 내리막이면 제외(긴 내리막 속도 제외),
 *                           사람이 낼 수 없는 속도(차량 탑승·GPS 튐)도 제외
 *  - 실내·가상(VirtualRide 등)은 계산 안 함, 전기자전거는 기록만 하고 순위용은 비움
 */
// 구간별 순위 상한: 2026-10-25 모두 70 km/h(기록 전체 평균 60 km/h까지 인정하는 기준과 맞춤) — 70 초과 구간은 순위 제외
const SPEED_PEAK_WINDOWS = [
  { min: 1, sec: 60, rankCap: 70 },
  { min: 5, sec: 300, rankCap: 70 },
  { min: 10, sec: 600, rankCap: 70 },
  { min: 20, sec: 1200, rankCap: 70 },
  { min: 40, sec: 2400, rankCap: 70 },
  { min: 60, sec: 3600, rankCap: 70 },
];
const SPEED_RAW_CAP_KMH = 100;
const SPEED_RANK_MIN_GRADE = -0.015;
/** 기록 전체 평균속도가 이보다 빠르면(차량 이동·GPS 오류) 순위용 값 없음 — 2026-10-25: 45 → 60(실제 시합 평속 허용) */
const SPEED_RANK_MAX_RIDE_AVG_KMH = 60;
/** Strava 활동에 GPS 경로가 있는지(실내 로라·가상 활동은 'Ride' 여도 경로 없음 → 평속 순위 제외) */
function stravaActivityHasGps(a) {
  if (!a || typeof a !== "object") return null;
  const m = a.map || {};
  if (String(m.summary_polyline || m.polyline || "").trim()) return true;
  if (Array.isArray(a.start_latlng) && a.start_latlng.length === 2) return true;
  return false;
}
/** 파워 데이터가 있으면: 구간 평균 파워 < 평지 단독 주행 필요 파워 × 이 비율 → 순위 제외(드래프팅·뒷바람 여유 포함) */
const SPEED_RANK_MIN_POWER_RATIO = 0.45;
const SPEED_OUTDOOR_TYPES = new Set(["ride", "mountainbikeride", "gravelride", "ebikeride", "emountainbikeride", "velomobile"]);
/** 평지·무풍 단독 주행 필요 파워(W) — CdA 0.30, 75kg, Crr 0.004, 공기밀도 1.2, 경사 반영 */
function speedRequiredWatts(vMs, grade) {
  const m = 75, g = 9.81;
  return 0.5 * 1.2 * 0.30 * vMs * vMs * vMs + 0.004 * m * g * vMs + m * g * vMs * grade;
}
function computeSpeedPeaksFromStreams(streamsRes, activityType, isTrainer, hasGps) {
  const out = {};
  if (!streamsRes || !streamsRes.success) return out;
  const type = String(activityType || "").trim().toLowerCase();
  if (isTrainer === true || !SPEED_OUTDOOR_TYPES.has(type)) return out;
  const t = streamsRes.time, d = streamsRes.distance, a = streamsRes.altitude, w = streamsRes.watts;
  if (!Array.isArray(t) || !Array.isArray(d) || t.length < 2 || d.length !== t.length) return out;
  const n = t.length;
  const hasAlt = Array.isArray(a) && a.length === n;
  const hasPow = Array.isArray(w) && w.length === n && w.some((x) => Number(x) > 0);
  // 파워 누적합(구간 평균 파워 계산용 — 시간 가중)
  let pc = null;
  if (hasPow) {
    pc = new Float64Array(n);
    for (let k = 1; k < n; k++) pc[k] = pc[k - 1] + (Number(w[k]) || 0) * Math.max(0, Number(t[k]) - Number(t[k - 1]));
  }
  const totalSec = Number(t[n - 1]) - Number(t[0]);
  const rideAvg = totalSec > 0 ? ((Number(d[n - 1]) - Number(d[0])) / totalSec) * 3.6 : 0;
  // 순위용: 전기자전거 제외, GPS 경로 없는 기록(실내 로라·가상) 제외, 기록 전체 평균 60km/h 초과 제외
  const rankable = type !== "ebikeride" && type !== "emountainbikeride" && hasGps !== false && rideAvg <= SPEED_RANK_MAX_RIDE_AVG_KMH;
  for (const win of SPEED_PEAK_WINDOWS) {
    let best = 0, bestRank = 0, j = 0;
    for (let i = 0; i < n; i++) {
      if (j < i) j = i;
      while (j < n && Number(t[j]) - Number(t[i]) < win.sec) j++;
      if (j >= n) break;
      const span = Number(t[j]) - Number(t[i]);
      if (!(span > 0) || span > win.sec * 1.5) continue; // 기록 끊김(긴 일시정지)은 제외
      const dist = Number(d[j]) - Number(d[i]);
      if (!(dist > 0)) continue;
      const kmh = (dist / span) * 3.6;
      if (kmh > SPEED_RAW_CAP_KMH) continue;
      if (kmh > best) best = kmh;
      if (!rankable || kmh > win.rankCap || kmh <= bestRank) continue;
      const grade = hasAlt ? (Number(a[j]) - Number(a[i])) / dist : 0;
      if (grade < SPEED_RANK_MIN_GRADE) continue;
      if (hasPow) {
        const avgW = (pc[j] - pc[i]) / span;
        if (avgW < speedRequiredWatts(dist / span, Math.max(0, grade)) * SPEED_RANK_MIN_POWER_RATIO) continue;
      }
      bestRank = kmh;
    }
    if (best > 0) out[`max_${win.min}min_speed_kmh`] = Math.round(best * 10) / 10;
    if (bestRank > 0) out[`rank_${win.min}min_speed_kmh`] = Math.round(bestRank * 10) / 10;
  }
  capSpeedPeaksMonotonicInPlace(out);
  // 최고 속도(상세 기록 그래프 Max): 5초 평균 최고값(GPS 순간 튐 완화) — Strava 활동 max_speed 가 있으면 호출부에서 그 값 우선
  if (out.max_1min_speed_kmh > 0) {
    let mx = 0, j5 = 0;
    for (let i = 0; i < n; i++) {
      if (j5 < i) j5 = i;
      while (j5 < n && Number(t[j5]) - Number(t[i]) < 5) j5++;
      if (j5 >= n) break;
      const sp5 = Number(t[j5]) - Number(t[i]);
      if (!(sp5 > 0) || sp5 > 8) continue;
      const v = ((Number(d[j5]) - Number(d[i])) / sp5) * 3.6;
      if (v > mx && v <= SPEED_RAW_CAP_KMH) mx = v;
    }
    if (mx > 0) out.max_speed_kmh = Math.round(Math.max(mx, out.max_1min_speed_kmh) * 10) / 10;
  }
  return out;
}
/** Strava 활동의 최고 속도(m/s → km/h)가 있으면 평속 결과의 max_speed_kmh 를 그 값으로 */
function withStravaMaxSpeed(sp, activity) {
  const ms = activity && Number(activity.max_speed);
  if (sp && sp.max_1min_speed_kmh > 0 && ms > 0 && ms * 3.6 <= SPEED_RAW_CAP_KMH) {
    sp.max_speed_kmh = Math.round(Math.max(ms * 3.6, sp.max_1min_speed_kmh) * 10) / 10;
  }
  return sp;
}
/**
 * 평속 프로파일 단조 규칙(피크 파워 capPeakPowerMonotonicInPlace 와 같은 방식): 1분 ≥ 5분 ≥ 10분 ≥ 20분 ≥ 40분 ≥ 60분.
 * 긴 구간이 앞 구간보다 크면 앞 구간 값으로 맞추고, 앞 구간이 없으면(제외) 긴 구간도 비움.
 */
function capSpeedPeaksMonotonicInPlace(out) {
  for (const pre of ["max", "rank"]) {
    let prev = null;
    SPEED_PEAK_WINDOWS.forEach((win, idx) => {
      const k = `${pre}_${win.min}min_speed_kmh`;
      const v = Number(out[k]) || 0;
      if (idx === 0) { prev = v > 0 ? v : null; return; }
      if (prev == null || !(v > 0)) { delete out[k]; prev = null; return; }
      if (v > prev) out[k] = prev;
      prev = Number(out[k]);
    });
  }
  return out;
}

async function fetchStravaActivitiesPage(accessToken, afterUnix, beforeUnix, page, perPage) {
  const url =
    `https://www.strava.com/api/v3/athlete/activities?after=${afterUnix}&before=${beforeUnix}` +
    `&per_page=${perPage || 200}&page=${page || 1}`;
  const maxRetries = 8;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.status === 429) {
        await waitForStravaRateLimit(res);
        continue;
      }
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        const appInactive = isStravaApplicationInactiveError(res.status, bodyText);
        if (appInactive) logStravaApplicationInactive("fetchStravaActivitiesPage", { afterUnix, beforeUnix, page });
        return {
          success: false,
          status: res.status,
          appInactive,
          activities: [],
          error: `Strava ${res.status}${appInactive ? " Application Inactive" : ""}`,
        };
      }
      const activities = await res.json().catch(() => []);
      return {
        success: true,
        status: res.status,
        activities: Array.isArray(activities) ? activities : [],
      };
    } catch (e) {
      if (attempt === maxRetries) {
        return {
          success: false,
          status: 0,
          activities: [],
          error: e && e.message ? e.message : "Request failed",
        };
      }
    }
  }
  return { success: false, status: 429, activities: [], error: "Strava 429 retries exhausted" };
}

/** max_watts 필드: 1초 순간 최대가 아닌 5초 롤링 평균의 최대 (필드명 max_watts 유지) */
const MAX_WATTS_WINDOW_SEC = 5;

/**
 * O(N) 슬라이딩 윈도우로 최대 평균 파워(MMP) 계산.
 * watts 배열: 인덱스 1초당 1개 값. seconds 구간의 최대 평균 파워 반환.
 */
function calculateMaxAveragePower(wattsArray, seconds) {
  if (!wattsArray || wattsArray.length < seconds) return 0;
  const arr = wattsArray;
  const len = arr.length;
  let sum = 0;
  for (let i = 0; i < seconds; i++) sum += Number(arr[i]) || 0;
  let maxAvg = sum / seconds;
  for (let i = seconds; i < len; i++) {
    sum -= Number(arr[i - seconds]) || 0;
    sum += Number(arr[i]) || 0;
    const avg = sum / seconds;
    if (avg > maxAvg) maxAvg = avg;
  }
  return Math.round(maxAvg);
}

/** 파워 스트림(1Hz)에서 max_watts — 5초 롤링 평균 최대, 5초 미만이면 순간 최대 */
function calculateMaxWattsFromPowerStream(wattsArray) {
  if (!wattsArray || wattsArray.length === 0) return null;
  const smoothed = smoothPowerSpikes(wattsArray);
  if (smoothed.length >= MAX_WATTS_WINDOW_SEC) {
    const v = calculateMaxAveragePower(smoothed, MAX_WATTS_WINDOW_SEC);
    return v > 0 ? v : null;
  }
  const instant = Math.max(...smoothed.map((w) => Number(w) || 0));
  return instant > 0 ? Math.round(instant) : null;
}

/** 심박 스트림 배열에서 구간별 최대 평균 심박 및 전체 최대 심박 계산 (MMP와 동일한 구간)
 *  - 스파이크 제거(smoothHeartRateSpikes) 후 5초 롤링 평균의 최대를 max_hr로 사용 (신뢰도 향상)
 *  - 5초 미만이면 순간 최대 사용 */
function calculateMaxHeartRatePeaks(heartrateArray) {
  if (!heartrateArray || heartrateArray.length === 0) return null;
  const raw = heartrateArray.map((v) => Number(v) || 0);
  const arr = smoothHeartRateSpikes(raw);
  const maxHr5sec = arr.length >= 5 ? Math.round(calculateMaxAveragePower(arr, 5)) : 0;
  const maxHrInstant = arr.length > 0 ? Math.max(...arr.filter((v) => v > 0)) : 0;
  const maxHr = maxHr5sec > 0 ? maxHr5sec : (maxHrInstant > 0 ? maxHrInstant : 0);
  if (maxHr <= 0) return null;
  return {
    max_hr_5sec: arr.length >= 5 ? maxHr5sec : null,
    max_hr_1min: arr.length >= 60 ? Math.round(calculateMaxAveragePower(arr, 60)) : null,
    max_hr_5min: arr.length >= 300 ? Math.round(calculateMaxAveragePower(arr, 300)) : null,
    max_hr_10min: arr.length >= 600 ? Math.round(calculateMaxAveragePower(arr, 600)) : null,
    max_hr_20min: arr.length >= 1200 ? Math.round(calculateMaxAveragePower(arr, 1200)) : null,
    max_hr_40min: arr.length >= 2400 ? Math.round(calculateMaxAveragePower(arr, 2400)) : null,
    max_hr_60min: arr.length >= 3600 ? Math.round(calculateMaxAveragePower(arr, 3600)) : null,
    max_hr: maxHr,
  };
}

/** MMP/심박 필드가 비어있는지 (null, undefined, '', NaN) 체크. 값이 없으면 true */
function isEmptyMmpValue(v) {
  if (v == null || v === undefined || v === "") return true;
  if (typeof v === "number" && isNaN(v)) return true;
  return false;
}

/**
 * Strava Webhook 활동 생성 이벤트 처리 (비동기 호출용).
 * owner_id(Strava athlete ID)로 유저 조회 → Activity 상세 + Streams 병렬 호출 → MMP 계산 → TSS/포인트 정산 → 저장.
 * 실패 시 { error, status, userId?, activityId } 반환 (재시도 큐 연동용).
 */
function buildProcessStravaActivityFailure(activityId, meta) {
  return {
    userId: meta && meta.userId ? meta.userId : null,
    activityId: String(activityId),
    userTss: 0,
    isNew: false,
    error: (meta && meta.error) || "processStravaActivity 실패",
    status: meta && meta.status != null ? Number(meta.status) : 0,
    activityDate: meta && meta.activityDate ? meta.activityDate : null,
  };
}

async function processStravaActivity(db, ownerId, objectId, options = {}) {
  const skipPointUpdate = Boolean(options && options.skipPointUpdate);
  const ownerIdNum = Number(ownerId);
  const activityId = String(objectId);
  // options.userId가 오면 athlete_id 조회를 건너뛰고 해당 유저 문서를 직접 사용한다.
  // (스케줄/갭 스캔·재시도 경로는 이미 userId를 알고 있으므로, strava_athlete_id 누락·불일치가 있어도 수집이 되도록 한다.)
  const forcedUserId = options && options.userId ? String(options.userId).trim() : "";
  if (!activityId || (!ownerIdNum && !forcedUserId)) {
    console.warn("[processStravaActivity] owner_id 또는 object_id 없음:", { ownerId, objectId });
    return buildProcessStravaActivityFailure(activityId, { error: "owner_id 또는 object_id 없음" });
  }
  let userDoc;
  if (forcedUserId) {
    const forcedSnap = await db.collection("users").doc(forcedUserId).get();
    if (!forcedSnap.exists) {
      console.warn("[processStravaActivity] userId=", forcedUserId, "문서 없음");
      return buildProcessStravaActivityFailure(activityId, { userId: forcedUserId, error: "user_not_found" });
    }
    userDoc = forcedSnap;
  } else {
    const usersSnap = await db.collection("users").where("strava_athlete_id", "==", ownerIdNum).limit(1).get();
    if (usersSnap.empty) {
      console.warn("[processStravaActivity] strava_athlete_id=", ownerIdNum, "에 해당하는 유저 없음");
      return buildProcessStravaActivityFailure(activityId, { error: "user_not_found" });
    }
    userDoc = usersSnap.docs[0];
  }
  const userId = userDoc.id;
  const userData = userDoc.data();
  const profileFtp = Number(userData.ftp) || 0;

  // Garmin 등 이미 받은 데이터(options.prefetched)는 Strava 토큰·API 조회를 건너뛴다.
  let detailRes;
  let streamsRes;
  if (options.prefetched) {
    detailRes = { success: true, activity: options.prefetched.activity };
    streamsRes = options.prefetched.streamsRes;
  } else {
  // 만료 5분 전 이내거나 토큰 없을 때만 갱신 (무조건 갱신 시 Rotating Refresh Token 경쟁 조건 방지)
  let accessToken = userData.strava_access_token || "";
  const tokenExpiresAt = Number(userData.strava_expires_at || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!accessToken || tokenExpiresAt < nowSec + 300) {
    try {
      const tokenResult = await refreshStravaTokenForUser(db, userId);
      accessToken = tokenResult.accessToken;
    } catch (e) {
      console.error("[processStravaActivity] 토큰 갱신 실패:", userId, e.message);
      return buildProcessStravaActivityFailure(activityId, {
        userId,
        error: `토큰 갱신 실패: ${e.message}`,
        status: 401,
      });
    }
  }

  [detailRes, streamsRes] = await Promise.all([
    fetchStravaActivityDetail(accessToken, activityId),
    fetchStravaStreams(accessToken, activityId),
  ]);
  if ((detailRes && detailRes.status === 401) || (streamsRes && streamsRes.status === 401)) {
    try {
      const tokenResult = await refreshStravaTokenForUser(db, userId);
      accessToken = tokenResult.accessToken;
      [detailRes, streamsRes] = await Promise.all([
        fetchStravaActivityDetail(accessToken, activityId),
        fetchStravaStreams(accessToken, activityId),
      ]);
    } catch (e) {
      console.error("[processStravaActivity] 401 후 토큰 재갱신 실패:", userId, e.message);
      return buildProcessStravaActivityFailure(activityId, {
        userId,
        error: `401 후 토큰 재갱신 실패: ${e.message}`,
        status: 401,
      });
    }
  }

  if (!detailRes.success || !detailRes.activity) {
    const failStatus = Number(detailRes && detailRes.status) || 0;
    console.warn("[processStravaActivity] 활동 상세 조회 실패:", activityId, detailRes.error);
    return buildProcessStravaActivityFailure(activityId, {
      userId,
      error: detailRes.error || "활동 상세 조회 실패",
      status: failStatus || (String(detailRes.error || "").includes("429") ? 429 : 0),
    });
  }

  }

  const activity = detailRes.activity;

  // moving_time 오염 방어: 실내 트레이너 등에서 기록 종료를 못 해 GPS 자동일시정지가 걸리지 않으면
  // Strava가 실제 페달링 시간이 아니라 방치된 전체 경과시간을 moving_time으로 보고할 수 있다.
  // (2026-08-12 실사례: 홍경희 Pd8oNdgYcrZqeQ09rq4OyYBS3iF2, activity 19705200710 —
  //  moving_time=82562초(22.9시간) 보고. time 스트림 자체도 0~82562초 전체를 span해 "첫~마지막
  //  샘플 차이"로는 못 잡았음 — 샘플 간 gap 하나가 79436초(22시간)였고 나머지는 전부 1초 간격의
  //  정상 기록이었음. 즉 "총 경과시간"이 아니라 "연속 기록 구간의 합"이 진짜 활동시간이다.
  //  gap>30초(신호 드롭 허용 여유)인 구간을 제외하고 합산하면 2813초(46.9분)로, 같은 활동의
  //  time_in_zones 합(2778~2816초)과 사실상 일치 — 그런데도 TSS는 kJ 상한 가드레일에 걸릴
  //  정도로(445.8) 부풀려졌음.)
  if (streamsRes.success && Array.isArray(streamsRes.time) && streamsRes.time.length > 1) {
    const MAX_CONTINUOUS_GAP_SEC = 30;
    const t = streamsRes.time;
    let continuousDurationSec = 0;
    for (let i = 1; i < t.length; i++) {
      const gap = Number(t[i]) - Number(t[i - 1]);
      if (gap > 0 && gap <= MAX_CONTINUOUS_GAP_SEC) continuousDurationSec += gap;
    }
    const reportedMovingTime = Number(activity.moving_time) || 0;
    if (
      continuousDurationSec > 0 &&
      reportedMovingTime > continuousDurationSec * 1.5 &&
      reportedMovingTime - continuousDurationSec > 300
    ) {
      // average_watts는 Strava가 kilojoules(실제 일량, gap과 무관하게 유효)를 원래(오염된)
      // moving_time으로 나눠 보고한 값이라 duration만 고치면 avg_watts가 새 duration과
      // 안 맞아 TSS 내부 kJ 가드레일(avgPower*duration/1000)이 실제보다 훨씬 작은 값으로
      // 잘못 계산되어 TSS가 오히려 과소 산정된다(2026-08-12: 위 사례에서 445.8→15.2로만 보정돼
      // Garmin 산출치 42와 여전히 크게 어긋남 — kilojoules 기준 재계산 후 38.1로 정정, 정합).
      const kilojoules = Number(activity.kilojoules) || 0;
      const correctedAvgWatts = kilojoules > 0 ? (kilojoules * 1000) / continuousDurationSec : null;
      console.warn("[processStravaActivity] moving_time 이상치 감지(비연속 gap 포함), 연속 기록 구간 합으로 보정:", {
        activityId,
        userId,
        reportedMovingTimeSec: reportedMovingTime,
        continuousDurationSec,
        reportedAvgWatts: activity.average_watts,
        correctedAvgWatts,
      });
      activity.moving_time = Math.round(continuousDurationSec);
      if (correctedAvgWatts != null) {
        activity.average_watts = correctedAvgWatts;
      }
    }
  }

  // TSS 산출 FTP: 프로필 FTP와 "이 라이딩 시점 기준" 동적 FTP(최근 6개 구간 PR 가중평균) 중
  // 더 높은 값을 사용 — 프로필 FTP를 낮게 설정/방치한 사용자의 TSS 과다 산정을 막는다.
  // 미래 PR이 과거 라이딩에 소급 적용되지 않도록 반드시 이 라이딩 날짜 이전(포함) 기록만 사용.
  let tssFtp = profileFtp;
  try {
    const activityDateStr = String(activity.start_date_local || activity.start_date || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(activityDateStr)) {
      const dynStart = new Date(`${activityDateStr}T00:00:00`);
      dynStart.setDate(dynStart.getDate() - 200);
      const dynStartStr = dynStart.toISOString().slice(0, 10);
      const historyLogs = await fetchCyclingLogsInDateRangeRouted(db, userId, dynStartStr, activityDateStr);
      const dynResult = dynamicFtpServer.calculateDynamicFtp(historyLogs, activityDateStr);
      if (dynResult.success && dynResult.newFtp > tssFtp) {
        console.log("[processStravaActivity] 동적 FTP가 프로필보다 높아 채택:", {
          userId,
          activityId,
          activityDateStr,
          profileFtp,
          dynamicFtp: dynResult.newFtp,
        });
        tssFtp = dynResult.newFtp;
      }
    }
  } catch (e) {
    console.warn("[processStravaActivity] 동적 FTP 계산 실패(프로필 FTP로 진행):", userId, e && e.message);
  }

  const mapped = mapStravaActivityToLogSchema(activity, userId, tssFtp, userData.weight ?? userData.weightKg);

  let max1minWatts = null;
  let max5minWatts = null;
  let max10minWatts = null;
  let max20minWatts = null;
  let max30minWatts = null;
  let max40minWatts = null;
  let max60minWatts = null;
  let maxWattsFromStream = null;
  if (streamsRes.success && Array.isArray(streamsRes.watts) && streamsRes.watts.length > 0) {
    const watts = smoothPowerSpikes(streamsRes.watts);
    max1minWatts = calculateMaxAveragePower(watts, 60);
    max5minWatts = calculateMaxAveragePower(watts, 300);
    max10minWatts = calculateMaxAveragePower(watts, 600);
    max20minWatts = calculateMaxAveragePower(watts, 1200);
    max30minWatts = calculateMaxAveragePower(watts, 1800);
    max40minWatts = calculateMaxAveragePower(watts, 2400);
    max60minWatts = calculateMaxAveragePower(watts, 3600);
    maxWattsFromStream = calculateMaxWattsFromPowerStream(watts);
  }

  const hrPeaks = streamsRes.success && Array.isArray(streamsRes.heartrate) && streamsRes.heartrate.length > 0
    ? calculateMaxHeartRatePeaks(streamsRes.heartrate)
    : null;

  let timeInZones = null;
  if (streamsRes.success && (streamsRes.watts?.length > 0 || streamsRes.heartrate?.length > 0)) {
    const effectiveFtp = getFTPWithFallback(userData, streamsRes.watts || []);
    timeInZones = await calculateZoneTimesFromStreams({
      wattsArray: streamsRes.watts || [],
      hrArray: streamsRes.heartrate || [],
      ftp: effectiveFtp,
      userId,
      db,
      dateStr: mapped.date || "",
    });
  }

  const tssAppliedAt = new Date().toISOString();
  const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
    ? Number(userData.weight ?? userData.weightKg)
    : null;
  const logDoc = {
    activity_id: mapped.activity_id,
    user_id: mapped.user_id,
    source: mapped.source,
    activity_type: mapped.activity_type ?? null,
    date: mapped.date,
    title: mapped.title,
    distance_km: mapped.distance_km,
    duration_sec: mapped.duration_sec,
    time: mapped.time,
    avg_cadence: mapped.avg_cadence,
    avg_hr: mapped.avg_hr,
    max_hr: mapped.max_hr,
    avg_watts: mapped.avg_watts,
    max_watts: maxWattsFromStream ?? mapped.max_watts,
    weighted_watts: mapped.weighted_watts,
    kilojoules: mapped.kilojoules,
    calories: mapped.calories ?? null,
    elevation_gain: mapped.elevation_gain,
    avg_speed_kmh: mapped.avg_speed_kmh ?? null,
    left_right_balance: mapped.left_right_balance ?? null,
    pedal_smoothness_left: mapped.pedal_smoothness_left ?? null,
    pedal_smoothness_right: mapped.pedal_smoothness_right ?? null,
    torque_effectiveness_left: mapped.torque_effectiveness_left ?? null,
    torque_effectiveness_right: mapped.torque_effectiveness_right ?? null,
    rpe: mapped.rpe,
    ftp_at_time: mapped.ftp_at_time,
    if: mapped.if,
    tss: mapped.tss,
    efficiency_factor: mapped.efficiency_factor,
    time_in_zones: timeInZones || mapped.time_in_zones,
    earned_points: mapped.earned_points,
    workout_id: mapped.workout_id,
    start_date_local: activity.start_date_local || activity.start_date || null, // Garmin 중복 판정용
    tss_applied: true,
    tss_applied_at: tssAppliedAt,
    created_at: mapped.created_at,
  };
  if (userWeight != null) logDoc.weight = userWeight;
  if (max1minWatts != null) logDoc.max_1min_watts = max1minWatts;
  if (max5minWatts != null) logDoc.max_5min_watts = max5minWatts;
  if (max10minWatts != null) logDoc.max_10min_watts = max10minWatts;
  if (max20minWatts != null) logDoc.max_20min_watts = max20minWatts;
  if (max30minWatts != null) logDoc.max_30min_watts = max30minWatts;
  if (max40minWatts != null) logDoc.max_40min_watts = max40minWatts;
  if (max60minWatts != null) logDoc.max_60min_watts = max60minWatts;
  Object.assign(logDoc, withStravaMaxSpeed(computeSpeedPeaksFromStreams(streamsRes, mapped.activity_type, activity && activity.trainer, stravaActivityHasGps(activity)), activity));
  if (userWeight != null && userWeight > 0) {
    sanitizePeakPowerWattsOnRow(logDoc, userWeight);
  }
  if (hrPeaks) {
    if (hrPeaks.max_hr_5sec != null) logDoc.max_hr_5sec = hrPeaks.max_hr_5sec;
    if (hrPeaks.max_hr_1min != null) logDoc.max_hr_1min = hrPeaks.max_hr_1min;
    if (hrPeaks.max_hr_5min != null) logDoc.max_hr_5min = hrPeaks.max_hr_5min;
    if (hrPeaks.max_hr_10min != null) logDoc.max_hr_10min = hrPeaks.max_hr_10min;
    if (hrPeaks.max_hr_20min != null) logDoc.max_hr_20min = hrPeaks.max_hr_20min;
    if (hrPeaks.max_hr_40min != null) logDoc.max_hr_40min = hrPeaks.max_hr_40min;
    if (hrPeaks.max_hr_60min != null) logDoc.max_hr_60min = hrPeaks.max_hr_60min;
    if (hrPeaks.max_hr != null) logDoc.max_hr = hrPeaks.max_hr;
    capHrPeaksMonotonicOnRow(logDoc);
  }

  const routeProfile = buildStravaRouteProfileFields(activity, streamsRes);
  if (routeProfile) {
    if (routeProfile.summary_polyline) logDoc.summary_polyline = routeProfile.summary_polyline;
    if (routeProfile.elevation_profile) logDoc.elevation_profile = routeProfile.elevation_profile;
    logDoc.route_profile_updated_at = routeProfile.route_profile_updated_at;
  }

  // Run/Swim/Walk/TrailRun/WeightTraining 등 비라이딩 활동은 라이딩 기록 컬렉션에 저장하지 않음
  if (!isCyclingForMmp(mapped)) {
    console.log(`[processStravaActivity] 비라이딩 활동 저장 제외: userId=${userId} activityId=${activityId} activity_type=${mapped.activity_type}`);
    return { userId, activityId, userTss: 0, isNew: false };
  }

  // Garmin 보기 전용 사본: 같은 항목을 계산만 하고 저장·포인트·랭킹에는 반영하지 않는다
  if (options.viewOnly) return { userId, activityId, logDoc };

  const isNew = !(await stravaLogRead.hasStravaActivityLog(db, userId, activityId, {
    supabaseDualWriteServer,
  }));

  const logsRef = db.collection("users").doc(userId).collection("logs");
  try {
    await stravaDualWrite.dualWriteStravaActivityLog(
      admin,
      userId,
      activityId,
      logDoc,
      () => logsRef.doc(activityId).set(logDoc, { merge: true })
    );
  } catch (e) {
    console.error("[processStravaActivity] dual-write 실패:", userId, activityId, e.message);
    return buildProcessStravaActivityFailure(activityId, {
      userId,
      error: `dual-write 실패: ${e.message}`,
      status: 500,
      activityDate: mapped.date || null,
    });
  }

  const activityDateYmd = rankingDayRollup.normalizeLogDateToSeoulYmd(mapped.date);
  if (activityDateYmd) {
    try {
      await supabaseDualWriteServer.syncRankingDayBucketsToSupabaseForUser(
        db,
        userId,
        activityDateYmd,
        activityDateYmd,
        true
      );
    } catch (parityErr) {
      console.warn(
        "[processStravaActivity] daily_summary bucket parity:",
        userId,
        activityDateYmd,
        parityErr && parityErr.message ? parityErr.message : parityErr
      );
    }
  }

  let userTss = 0;
  if (isCyclingForMmp(mapped) && isNew && mapped.tss > 0 && (mapped.distance_km || 0) !== 0) {
    const dateStr = mapped.date || "";
    const dayTotal = await getTotalTssForDate(db, userId, dateStr);
    if (dayTotal >= TSS_PER_DAY_CHEAT_THRESHOLD) {
      userTss = 0; // 1일 500+ TSS 치팅: 포인트 적립 제외
    } else {
      const stelvioDates = await getStelvioLogDates(db, userId);
      if (stelvioDates.has(dateStr)) {
        const stelvioPoints = await getStelvioPointsForDate(db, userId, dateStr);
        const diff = Math.max(0, (mapped.tss || 0) - (stelvioPoints || 0));
        userTss = diff;
      } else {
        userTss = mapped.tss || 0;
      }
    }
  }

  if (userTss > 0 && !skipPointUpdate) {
    try {
      await updateUserMileageInFirestore(db, userId, userTss);
    } catch (e) {
      console.error("[processStravaActivity] 포인트 업데이트 실패:", userId, e.message);
    }
  }

  console.log("[processStravaActivity] 완료:", { userId, activityId, isNew, userTss, max5minWatts, max10minWatts, max30minWatts });
  return { userId, activityId, userTss, isNew, activityDate: mapped.date || null };
}

function pickFirstFiniteNumberFromStravaActivity(obj, keys) {
  if (!obj || !keys || !keys.length) return null;
  for (let i = 0; i < keys.length; i++) {
    const v = obj[keys[i]];
    if (v == null || v === "") continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function computeAvgSpeedKmhFromStravaActivity(activity, distanceKm, durationSec) {
  const avgMs = Number(activity && activity.average_speed);
  if (Number.isFinite(avgMs) && avgMs > 0) {
    return Math.round(avgMs * 3.6 * 100) / 100;
  }
  const d = Number(distanceKm) || 0;
  const t = Number(durationSec) || 0;
  if (d > 0 && t > 0) {
    return Math.round((d / (t / 3600)) * 100) / 100;
  }
  return null;
}

function extractStravaPedalingExtrasFromActivity(activity) {
  if (!activity || typeof activity !== "object") {
    return {
      left_right_balance: null,
      pedal_smoothness_left: null,
      pedal_smoothness_right: null,
      torque_effectiveness_left: null,
      torque_effectiveness_right: null,
    };
  }
  return {
    left_right_balance: pickFirstFiniteNumberFromStravaActivity(activity, [
      "left_right_balance",
      "average_left_right_balance",
      "avg_left_right_balance",
    ]),
    pedal_smoothness_left: pickFirstFiniteNumberFromStravaActivity(activity, [
      "average_pedal_smoothness_left",
      "pedal_smoothness_left",
      "avg_pedal_smoothness_left",
    ]),
    pedal_smoothness_right: pickFirstFiniteNumberFromStravaActivity(activity, [
      "average_pedal_smoothness_right",
      "pedal_smoothness_right",
      "avg_pedal_smoothness_right",
    ]),
    torque_effectiveness_left: pickFirstFiniteNumberFromStravaActivity(activity, [
      "average_torque_effectiveness_left",
      "torque_effectiveness_left",
      "avg_torque_effectiveness_left",
    ]),
    torque_effectiveness_right: pickFirstFiniteNumberFromStravaActivity(activity, [
      "average_torque_effectiveness_right",
      "torque_effectiveness_right",
      "avg_torque_effectiveness_right",
    ]),
  };
}

/**
 * Strava 활동 → 로그 스키마 매핑 (수동 동기화 mapStravaActivityToSchema와 동일한 필드)
 * 상세 API 응답 기준으로 avg_hr, max_hr, avg_cadence, elevation_gain, kilojoules 등 포함.
 * @param {number} [weightKg] - 체중(kg), rTSS
 */
function mapStravaActivityToLogSchema(activity, userId, ftpAtTime, weightKg) {
  const title = activity.name || "";
  const startDateLocal = activity.start_date_local || activity.start_date || "";
  let dateStr = "";
  if (startDateLocal) {
    try {
      const localDateMatch = String(startDateLocal).match(/^(\d{4}-\d{2}-\d{2})/);
      dateStr = localDateMatch
        ? localDateMatch[1]
        : new Date(startDateLocal).toISOString().split("T")[0];
    } catch (e) {
      dateStr = String(startDateLocal).split("T")[0] || "";
    }
  }
  const distanceMeters = Number(activity.distance) || 0;
  const distanceKm = Math.round((distanceMeters / 1000) * 100) / 100;
  const durationSec = Math.round(Number(activity.moving_time) || 0);
  const avgCadence = activity.average_cadence != null ? Number(activity.average_cadence) : null;
  const avgHr = activity.average_heartrate != null ? Number(activity.average_heartrate) : null;
  const maxHr = activity.max_heartrate != null ? Number(activity.max_heartrate) : null;
  const avgWatts = activity.average_watts != null ? Number(activity.average_watts) : null;
  const maxWatts = activity.max_watts != null ? Number(activity.max_watts) : null;
  const weightedWatts = activity.weighted_average_watts != null ? Number(activity.weighted_average_watts) : null;
  const kilojoules = activity.kilojoules != null ? Number(activity.kilojoules) : null;
  const calories = Number(activity.calories) > 0 ? Number(activity.calories) : null;
  const elevationGain = activity.total_elevation_gain != null ? Number(activity.total_elevation_gain) : null;
  const rpe = activity.perceived_exertion != null ? Number(activity.perceived_exertion) : null;
  const ftp = Number(ftpAtTime) || 0;
  const np = weightedWatts != null ? weightedWatts : (avgWatts != null ? avgWatts : 0);
  const avgForTss = (avgWatts != null && avgWatts > 0) ? avgWatts : np;
  const wEff = (Number(weightKg) > 0) ? Number(weightKg) : STELVIO_RTSS_DEFAULT_WEIGHT_KG;
  let ifValue = null;
  if (ftp > 0 && np > 0) ifValue = Math.round((np / ftp) * 1000) / 1000;
  let tss = 0;
  if (ftp > 0 && np > 0 && durationSec > 0) {
    tss = Math.max(0, calculateStelvioRevisedTSS(durationSec, avgForTss, np, ftp, wEff));
  }
  let efficiencyFactor = null;
  if (np > 0 && avgHr != null && avgHr > 0) efficiencyFactor = Math.round((np / avgHr) * 100) / 100;
  const now = new Date().toISOString();
  const activityType = String(activity.sport_type || activity.type || "").trim() || null;
  const avgSpeedKmh = computeAvgSpeedKmhFromStravaActivity(activity, distanceKm, durationSec);
  const pedaling = extractStravaPedalingExtrasFromActivity(activity);
  return {
    activity_id: String(activity.id || ""),
    user_id: userId,
    source: "strava",
    activity_type: activityType,
    title,
    date: dateStr,
    distance_km: distanceKm,
    duration_sec: durationSec,
    time: durationSec,
    avg_cadence: avgCadence,
    avg_hr: avgHr,
    max_hr: maxHr,
    avg_watts: avgWatts,
    max_watts: maxWatts,
    weighted_watts: weightedWatts,
    kilojoules: kilojoules,
    calories: calories,
    elevation_gain: elevationGain,
    avg_speed_kmh: avgSpeedKmh,
    left_right_balance: pedaling.left_right_balance,
    pedal_smoothness_left: pedaling.pedal_smoothness_left,
    pedal_smoothness_right: pedaling.pedal_smoothness_right,
    torque_effectiveness_left: pedaling.torque_effectiveness_left,
    torque_effectiveness_right: pedaling.torque_effectiveness_right,
    rpe: rpe,
    ftp_at_time: ftp > 0 ? ftp : null,
    if: ifValue,
    tss: tss,
    efficiency_factor: efficiencyFactor,
    time_in_zones: null,
    earned_points: 0,
    workout_id: null,
    created_at: now,
  };
}

/**
 * 한국(Asia/Seoul) 기준 "전날" 00:00~23:59 구간을 반환.
 * Cloud Functions 서버는 UTC이므로, 서버 시간이 아닌 서울 시간 기준으로 계산해야
 * 한국 사용자 기준 "어제" 로그를 올바르게 가져온다.
 */
function getYesterdayAfterBefore() {
  const now = new Date();
  // 오늘 날짜를 서울 시간 기준 YYYY-MM-DD로 얻기
  const todaySeoulStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const [y, m, d] = todaySeoulStr.split("-").map(Number);
  // 전날(서울 기준) 날짜 계산
  const todaySeoul = new Date(y, m - 1, d);
  todaySeoul.setDate(todaySeoul.getDate() - 1);
  const yesterY = todaySeoul.getFullYear();
  const yesterM = todaySeoul.getMonth() + 1;
  const yesterD = todaySeoul.getDate();
  const pad = (n) => String(n).padStart(2, "0");
  const dateFrom = `${yesterY}-${pad(yesterM)}-${pad(yesterD)}`;
  const dateTo = dateFrom;
  // 서울 시간 00:00:00, 23:59:59.999 를 Unix 타임스탬프로 (Strava API는 UTC Unix 사용)
  const startSeoul = new Date(`${dateFrom}T00:00:00+09:00`);
  const endSeoul = new Date(`${dateTo}T23:59:59.999+09:00`);
  const afterUnix = Math.floor(startSeoul.getTime() / 1000);
  const beforeUnix = Math.floor(endSeoul.getTime() / 1000);
  return { afterUnix, beforeUnix, dateFrom, dateTo };
}

/**
 * 한국(Asia/Seoul) 기준 "오늘" 00:00~23:59 구간을 반환.
 * 일요일 19시 당일 Strava 수집 스케줄에서 사용.
 */
function getTodayAfterBefore() {
  const now = new Date();
  const todaySeoulStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const [y, m, d] = todaySeoulStr.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  const dateFrom = `${y}-${pad(m)}-${pad(d)}`;
  const dateTo = dateFrom;
  const startSeoul = new Date(`${dateFrom}T00:00:00+09:00`);
  const endSeoul = new Date(`${dateTo}T23:59:59.999+09:00`);
  const afterUnix = Math.floor(startSeoul.getTime() / 1000);
  const beforeUnix = Math.floor(endSeoul.getTime() / 1000);
  return { afterUnix, beforeUnix, dateFrom, dateTo };
}

async function getStelvioLogDates(db, userId) {
  const dates = new Set();
  // [비용절감] 전체 로그 스캔 대신 최근 1년치만 조회 (Strava 비교는 최근 데이터만 필요)
  const cutoffDate = new Date();
  cutoffDate.setFullYear(cutoffDate.getFullYear() - 1);
  const cutoffStr = cutoffDate.toISOString().split("T")[0];

  // Phase 4 — shadow 중단(기본 ON) 시 users/logs 1년 range 스캔(최다 비용 쿼리) 대신 Supabase rides 조회
  if (supabaseDualWriteServer.isPhase4FirestoreLogShadowStopped()) {
    try {
      const sbDates = await supabaseDualWriteServer.fetchStelvioLogDatesForUser(userId, cutoffStr);
      sbDates.forEach((d) => dates.add(d));
      return dates;
    } catch (sbErr) {
      console.warn("[getStelvioLogDates] supabase 조회 실패, Firestore로 폴백:", userId, sbErr.message);
    }
  }

  const snapshot = await db.collection("users").doc(userId).collection("logs")
    .where("date", ">=", cutoffStr)
    .get();
  snapshot.docs.forEach((doc) => {
    const log = doc.data();
    if (log.source === "strava") return;
    let dateStr = "";
    if (log.date) {
      if (typeof log.date === "string") dateStr = log.date;
      else if (log.date.toDate) dateStr = log.date.toDate().toISOString().split("T")[0];
      else if (log.date instanceof Date) dateStr = log.date.toISOString().split("T")[0];
    }
    if (dateStr) dates.add(dateStr);
  });
  return dates;
}

/** 해당 날짜의 1일 총 TSS (Strava 우선, 없으면 Stelvio). 500+ 치팅 제외 판단용. */
async function getTotalTssForDate(db, userId, dateStr) {
  if (!userId || !dateStr) return 0;
  try {
    const snapshot = await db.collection("users").doc(userId).collection("logs").where("date", "==", dateStr).get();
    let strava = 0;
    let stelvio = 0;
    snapshot.docs.forEach((doc) => {
      const d = doc.data();
      if (!isCyclingForMmp(d)) return; // Run, Swim, Walk, TrailRun 제외
      const tss = Number(d.tss) || 0;
      const isStrava = String(d.source || "").toLowerCase() === "strava";
      if (isStrava) strava += tss;
      else stelvio += tss;
    });
    if (supabaseDualWriteServer.isPhase4FirestoreLogShadowStopped()) {
      try {
        strava = await supabaseDualWriteServer.fetchStravaTssSumForDate(userId, dateStr);
      } catch (sbErr) {
        console.warn("[getTotalTssForDate] supabase strava TSS 조회 실패:", dateStr, sbErr.message);
      }
    }
    return strava > 0 ? strava : stelvio;
  } catch (e) {
    console.warn("[getTotalTssForDate]", dateStr, e.message);
    return 0;
  }
}

/** 해당 날짜의 Stelvio(앱) 적립 포인트 합계 조회. 차액 적립 시 사용. */
async function getStelvioPointsForDate(db, userId, dateStr) {
  if (!userId || !dateStr) return 0;
  try {
    const snapshot = await db.collection("users").doc(userId).collection("logs").where("date", "==", dateStr).get();
    let sum = 0;
    snapshot.docs.forEach((doc) => {
      const log = doc.data();
      if (log.source === "strava") return;
      const pts = Number(log.earned_points != null ? log.earned_points : log.tss) || 0;
      sum += pts;
    });
    return sum;
  } catch (e) {
    console.warn("[getStelvioPointsForDate]", dateStr, e.message);
    return 0;
  }
}

async function getExistingStravaActivityIds(db, userId, activityIds) {
  if (Array.isArray(activityIds) && activityIds.length > 0) {
    const { ids } = await stravaLogRead.getExistingStravaLogDocsByActivityIds(db, userId, activityIds, {
      supabaseDualWriteServer,
    });
    return ids;
  }
  const ids = new Set();
  // legacy: activityIds 미지정 시 1년 range query
  const cutoffDate = new Date();
  cutoffDate.setFullYear(cutoffDate.getFullYear() - 1);
  const cutoffStr = cutoffDate.toISOString().split("T")[0];
  const snapshot = await db.collection("users").doc(userId).collection("logs")
    .where("source", "==", "strava")
    .where("date", ">=", cutoffStr)
    .get();
  snapshot.docs.forEach((doc) => {
    const data = doc.data();
    if (data.activity_id) ids.add(String(data.activity_id));
  });
  if (supabaseDualWriteServer.isPhase4FirestoreLogShadowStopped()) {
    try {
      const sbIds = await supabaseDualWriteServer.fetchStravaActivityIdsForUser(userId, cutoffStr);
      sbIds.forEach((id) => ids.add(id));
    } catch (sbErr) {
      console.warn("[getExistingStravaActivityIds] supabase 조회 실패:", userId, sbErr.message);
    }
  }
  return ids;
}

/** activityIds 있으면 doc.getAll, 없으면 legacy 1년 range query */
async function getExistingStravaLogsMap(db, userId, activityIds) {
  if (Array.isArray(activityIds) && activityIds.length > 0) {
    const { ids, docMap, readCount } = await stravaLogRead.getExistingStravaLogDocsByActivityIds(
      db,
      userId,
      activityIds,
      { supabaseDualWriteServer }
    );
    return { ids, docMap, readCount };
  }
  const ids = new Set();
  const docMap = new Map();
  // legacy: activityIds 미지정 시 1년 range query
  const cutoffDate = new Date();
  cutoffDate.setFullYear(cutoffDate.getFullYear() - 1);
  const cutoffStr = cutoffDate.toISOString().split("T")[0];
  const snapshot = await db.collection("users").doc(userId).collection("logs")
    .where("source", "==", "strava")
    .where("date", ">=", cutoffStr)
    .get();
  snapshot.docs.forEach((doc) => {
    const data = doc.data();
    const actId = data.activity_id ? String(data.activity_id) : null;
    if (actId) {
      ids.add(actId);
      docMap.set(actId, { ref: doc.ref, data });
    }
  });
  return { ids, docMap, readCount: snapshot.size };
}

async function refreshStravaTokenForUser(db, userId) {
  const userRef = db.collection("users").doc(userId);
  const userSnap = await userRef.get();
  if (!userSnap.exists) throw new Error("사용자를 찾을 수 없습니다.");
  const initialUserData = userSnap.data() || {};
  const refreshToken = initialUserData.strava_refresh_token || "";
  if (!refreshToken) throw new Error("Strava 리프레시 토큰이 없습니다.");
  const appConfig = await appConfigCache.getAppConfigDocCached(admin, "strava");
  if (!appConfig) throw new Error("Strava 앱 설정이 없습니다.");
  const clientId = appConfig.strava_client_id || "";
  const clientSecret = getStravaClientSecret();
  if (!clientId || !clientSecret) throw new Error("Strava 설정이 불완전합니다.");
  const tokenUrl = "https://www.strava.com/api/v3/oauth/token";
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  let tokenRes = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  let tokenData = await tokenRes.json().catch(() => ({}));
  let refreshTokenUsed = String(refreshToken);
  if (!tokenRes.ok) {
    /*
     * Strava refresh token은 회전형이다. 웹훅·수동·스케줄이 같은 사용자를 동시에 갱신하면
     * 한 요청은 이미 사용된 refresh token으로 실패할 수 있으므로 최신 사용자 문서를 다시 읽어 복구한다.
     */
    const latestSnap = await userRef.get();
    const latest = latestSnap.exists ? latestSnap.data() || {} : {};
    const latestAccess = String(latest.strava_access_token || "");
    const latestRefresh = String(latest.strava_refresh_token || "");
    const latestExpires = Number(latest.strava_expires_at || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (latestAccess && latestRefresh && latestRefresh !== String(refreshToken) && latestExpires > nowSec + 300) {
      console.warn("[refreshStravaTokenForUser] concurrent refresh recovered:", userId);
      return { accessToken: latestAccess };
    }
    if (latestRefresh && latestRefresh !== String(refreshToken)) {
      refreshTokenUsed = latestRefresh;
      const retryBody = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: latestRefresh,
      });
      tokenRes = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: retryBody.toString(),
      });
      tokenData = await tokenRes.json().catch(() => ({}));
    }
  }
  if (!tokenRes.ok) {
    const errMsg = tokenData.message || tokenData.error || `Strava ${tokenRes.status}`;
    await stravaSyncRetry.markStravaAuthInvalid(db, userId, {
      reason: "refresh_token_invalid",
      error: errMsg,
      evidence: {
        httpStatus: tokenRes.status,
        tokenData,
        errorText: errMsg,
        refreshTokenTried: refreshTokenUsed,
      },
    });
    throw new Error(errMsg);
  }
  const accessToken = tokenData.access_token || "";
  const newRefreshToken = tokenData.refresh_token || refreshToken;
  const expiresAt = tokenData.expires_at != null ? Number(tokenData.expires_at) : 0;
  const scopeUpdate = buildStravaScopeUpdate(tokenData);
  if (!accessToken) throw new Error("Strava에서 access_token을 받지 못했습니다.");
  const updatePayload = {
    strava_access_token: accessToken,
    strava_refresh_token: newRefreshToken,
    strava_expires_at: expiresAt,
    ...scopeUpdate,
  };
  let lastSaveErr = null;
  for (let saveAttempt = 0; saveAttempt < 3; saveAttempt++) {
    try {
      await userRef.update(updatePayload);
      return { accessToken, scope: scopeUpdate.strava_scope || "" };
    } catch (saveErr) {
      lastSaveErr = saveErr;
      console.warn("[refreshStravaTokenForUser] Firestore save retry:", userId, saveAttempt + 1, saveErr.message || saveErr);
      await new Promise((r) => setTimeout(r, 400 * (saveAttempt + 1)));
    }
  }
  console.error("[refreshStravaTokenForUser] CRITICAL token rotated but Firestore save failed:", userId, lastSaveErr && lastSaveErr.message);
  throw new Error("Strava 토큰 갱신 후 저장 실패: " + (lastSaveErr && lastSaveErr.message ? lastSaveErr.message : "unknown"));
}

async function updateUserMileageInFirestore(db, userId, todayTss) {
  const userRef = db.collection("users").doc(userId);
  const userSnap = await userRef.get();
  if (!userSnap.exists) throw new Error("사용자를 찾을 수 없습니다.");
  const userData = userSnap.data();
  let accPoints = Number(userData.acc_points || 0);
  let remPoints = Number(userData.rem_points || 0);
  const expiryDate = userData.expiry_date || "";
  const lastTrainingDate = userData.last_training_date || "";
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentDate = today.toISOString().split("T")[0];
  let shouldResetAccPoints = false;
  if (lastTrainingDate) {
    try {
      const lastYear = new Date(lastTrainingDate).getFullYear();
      if (lastYear < currentYear) shouldResetAccPoints = true;
    } catch (e) { /* ignore */ }
  } else {
    shouldResetAccPoints = true;
  }
  if (shouldResetAccPoints) accPoints = 0;
  const calcPool = remPoints + todayTss;
  const addDays = Math.floor(calcPool / 500);
  const newRemPoints = calcPool % 500;
  const newAccPoints = accPoints + todayTss;
  let newExpiryDate = expiryDate;
  // 이미 만료된 사용자: 오늘 기준 + addDays 적용. 미만료: 기존 만료일 + addDays
  if (addDays > 0) {
    try {
      let baseDate;
      if (expiryDate) {
        const expiry = new Date(expiryDate);
        expiry.setHours(0, 0, 0, 0);
        const todayStart = new Date(today);
        todayStart.setHours(0, 0, 0, 0);
        baseDate = expiry.getTime() < todayStart.getTime()
          ? new Date(today.getTime())
          : new Date(expiry.getTime());
      } else {
        baseDate = new Date(today.getTime());
      }
      baseDate.setDate(baseDate.getDate() + addDays);
      newExpiryDate = baseDate.toISOString().split("T")[0];
    } catch (e) { /* ignore */ }
  }
  const updateData = {
    acc_points: newAccPoints,
    rem_points: newRemPoints,
    last_training_date: currentDate,
  };
  if (addDays > 0 && newExpiryDate) updateData.expiry_date = newExpiryDate;
  await userRef.update(updateData);
  return { acc_points: newAccPoints, rem_points: newRemPoints, expiry_date: newExpiryDate };
}

// ---------- 1000명 규모 설계 상수 ----------
const STRAVA_SYNC_CHUNK_SIZE = 50;        // 청크당 사용자 수 (팬아웃)
const STRAVA_SYNC_CONCURRENCY = 10;      // 청크 내 동시 처리 사용자 수
const STRAVA_SYNC_CHUNK_THRESHOLD = 100; // 이 인원 초과 시 청크 팬아웃 사용
/**
 * "전체 사용자 한 번에" 방식(stravaSyncSunday/manualStravaSyncTodaySeoul)의 안전 상한.
 * Strava 앱 전체 일일 한도(1000회/day, 이 파일의 "1000명 규모 설계 상수" 원래 설계값)를 이 작업
 * 혼자서 넘기지 않도록 하는 값 — 사용자 수가 이 값을 넘으면 실패/타임아웃이 사실상 확정이므로
 * 예산을 낭비하며 시도하는 대신 건너뛴다(회전 갭 스캔이 지속적으로 커버하므로 안전).
 */
const STRAVA_FULL_SCAN_MAX_USERS = 1000;
const INTERNAL_SYNC_SECRET = "stelvio-internal-sync-v1"; // 청크 HTTP 인증 (필요 시 Secret으로 교체)

async function ensureExistingStravaLogMirroredToSupabase(userId, logDocId, logData, contextLabel) {
  if (!userId || !logDocId || !logData) return false;
  if (!isCyclingForMmp(logData)) return false;
  try {
    await supabaseDualWriteServer.runSecondaryAfterStravaLogSave(
      admin,
      userId,
      logDocId,
      {
        ...logData,
        source: "strava",
        activity_id: logData.activity_id || logDocId,
      },
      { force: true }
    );
    return true;
  } catch (e) {
    console.warn(
      `[${contextLabel || "stravaSync"}] existing Firebase log → Supabase rides mirror failed:`,
      userId,
      logDocId,
      e && e.message ? e.message : e
    );
    try {
      const stravaSyncRetry = require("./stravaSyncRetry");
      const ymd = rankingDayRollup.normalizeLogDateToSeoulYmd(logData.date);
      if (ymd) {
        await stravaSyncRetry.markStravaSyncRetryPending(admin.firestore(), userId, {
          dateFrom: ymd,
          dateTo: ymd,
          reason: "mirror_failed",
          status: 500,
          activityId: logDocId,
        });
      }
    } catch (markErr) {
      console.warn("[stravaSync] mark mirror retry failed:", userId, logDocId, markErr.message);
    }
    return false;
  }
}

async function recordStravaActivityFetchDiagnostic(db, userId, diagnostic) {
  try {
    const count = Number(diagnostic && diagnostic.count);
    const status = Number(diagnostic && diagnostic.status);
    const update = {
      strava_last_activity_fetch_at: new Date().toISOString(),
      strava_last_activity_fetch_status: Number.isFinite(status) ? status : 0,
      strava_last_activity_fetch_count: Number.isFinite(count) ? count : 0,
      strava_last_activity_fetch_pages: Number(diagnostic && diagnostic.pages) || 0,
      strava_last_activity_fetch_empty: Number.isFinite(count) ? count === 0 : true,
      strava_last_activity_fetch_range: {
        dateFrom: diagnostic && diagnostic.dateFrom ? String(diagnostic.dateFrom) : null,
        dateTo: diagnostic && diagnostic.dateTo ? String(diagnostic.dateTo) : null,
        afterUnix: Number(diagnostic && diagnostic.afterUnix) || null,
        beforeUnix: Number(diagnostic && diagnostic.beforeUnix) || null,
      },
    };
    if (diagnostic && diagnostic.source) update.strava_last_activity_fetch_source = String(diagnostic.source).slice(0, 80);
    if (diagnostic && diagnostic.scope) update.strava_last_activity_fetch_scope = String(diagnostic.scope).slice(0, 300);
    if (diagnostic && diagnostic.hasActivityRead != null) {
      update.strava_last_activity_fetch_has_activity_read = diagnostic.hasActivityRead === true;
    }
    if (diagnostic && diagnostic.hasActivityReadAll != null) {
      update.strava_last_activity_fetch_has_activity_read_all = diagnostic.hasActivityReadAll === true;
    }
    if (diagnostic && diagnostic.storedAthleteId != null) {
      update.strava_last_activity_fetch_stored_athlete_id = Number(diagnostic.storedAthleteId) || null;
    }
    if (diagnostic && diagnostic.tokenAthleteId != null) {
      update.strava_last_activity_fetch_token_athlete_id = Number(diagnostic.tokenAthleteId) || null;
    }
    if (diagnostic && diagnostic.athleteIdMatches != null) {
      update.strava_last_activity_fetch_athlete_id_matches = diagnostic.athleteIdMatches === true;
    }
    if (diagnostic && diagnostic.hint) {
      update.strava_last_activity_fetch_hint = String(diagnostic.hint).slice(0, 500);
    } else {
      // hint가 빈 문자열(정상 조회 성공)이면 이전 실패 때 남은 힌트 문구가 그대로 남아있지
      // 않도록 지운다 — error 필드는 바로 아래에서 이미 이렇게 처리하고 있었는데 hint만
      // 빠져 있었다. 방치하면 이후 정상 동기화된 뒤에도 "0건 조회" 같은 옛 힌트가 남아
      // 관리자가 진단 시 최신 상태를 오판하는 원인이 된다.
      update.strava_last_activity_fetch_hint = admin.firestore.FieldValue.delete();
    }
    if (diagnostic && diagnostic.error) {
      update.strava_last_activity_fetch_error = String(diagnostic.error).slice(0, 500);
    } else {
      update.strava_last_activity_fetch_error = admin.firestore.FieldValue.delete();
    }
    await db.collection("users").doc(userId).update(update);
  } catch (e) {
    console.warn(
      "[recordStravaActivityFetchDiagnostic] failed:",
      userId,
      e && e.message ? e.message : e
    );
  }
}

function buildStravaFetchDiagnosticBase(userData, source) {
  const scope = String((userData && userData.strava_scope) || "").trim();
  return {
    source,
    scope,
    hasActivityRead:
      userData && userData.strava_has_activity_read != null
        ? userData.strava_has_activity_read === true
        : normalizeStravaScopes(scope).includes("activity:read"),
    hasActivityReadAll:
      userData && userData.strava_has_activity_read_all != null
        ? userData.strava_has_activity_read_all === true
        : normalizeStravaScopes(scope).includes("activity:read_all"),
    storedAthleteId: userData && userData.strava_athlete_id != null ? Number(userData.strava_athlete_id) : null,
  };
}

function buildEmptyStravaFetchHint(diagnosticBase, count, status) {
  const hasReadAll = diagnosticBase && diagnosticBase.hasActivityReadAll === true;
  const hasRead = diagnosticBase && diagnosticBase.hasActivityRead === true;
  if (Number(status) === 403) {
    return "Strava가 403(Forbidden)을 반환했습니다. 앱이 비활성(Application Inactive) 상태이면 전체 사용자 공통 장애이므로 https://www.strava.com/settings/api 에서 앱 상태/티어 승인을 확인해야 합니다.";
  }
  if (Number(status) !== 200) return "Strava 활동 목록 API가 200이 아니어서 수집 실패 상태입니다.";
  if (!hasReadAll && !hasRead) return "활동 읽기 권한(activity:read 또는 activity:read_all)이 없어 활동 목록을 가져올 수 없습니다.";
  if (hasReadAll && Number(count) === 0) {
    return "activity:read_all 권한은 있으나 조회 기간 활동 목록이 0건입니다. 기간 내 실제 라이딩 없음, 다른 Strava 계정 연결, 또는 Strava 활동 공개/계정 상태를 확인해야 합니다.";
  }
  if (Number(count) === 0) return "조회 기간 활동 목록이 0건입니다. 기간과 연결 계정을 확인해야 합니다.";
  return "";
}

async function fetchStravaAthleteProfileDiagnostic(accessToken) {
  if (!accessToken) return null;
  try {
    const res = await fetch("https://www.strava.com/api/v3/athlete", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return { status: res.status, athleteId: null };
    const athlete = await res.json().catch(() => null);
    return {
      status: res.status,
      athleteId: athlete && athlete.id != null ? Number(athlete.id) : null,
    };
  } catch (e) {
    return { status: 0, athleteId: null, error: e && e.message ? e.message : String(e) };
  }
}

/** 단일 사용자 Strava 동기화 (병렬 배치용). Webhook 실패 보완: MMP(5/10/30분 파워) 없으면 Streams로 보완. */
async function processOneUserStravaSync(db, userId, userData, { afterUnix, beforeUnix, dateFrom, dateTo }) {
  const ftp = Number(userData.ftp) || 0;
  // 만료 5분 전 이내거나 토큰 없을 때만 갱신 (무조건 갱신 시 Rotating Refresh Token 경쟁 조건 방지)
  let accessToken = userData.strava_access_token || "";
  const tokenExpiresAt = Number(userData.strava_expires_at || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!accessToken || tokenExpiresAt < nowSec + 300) {
    try {
      const tokenResult = await refreshStravaTokenForUser(db, userId);
      accessToken = tokenResult.accessToken;
    } catch (e) {
      const errMsg = e && e.message ? e.message : String(e);
      const authInvalidConfirmed = await stravaSyncRetry.isUserStravaAuthInvalidConfirmed(db, userId);
      await recordStravaActivityFetchDiagnostic(db, userId, {
        afterUnix,
        beforeUnix,
        dateFrom,
        dateTo,
        status: 0,
        count: 0,
        pages: 0,
        error: `토큰 갱신 실패: ${errMsg}`,
        hint: authInvalidConfirmed
          ? "Strava refresh_token이 만료·무효화되었습니다. 환경설정에서 Strava를 다시 연결해 주세요."
          : "토큰 갱신에 실패했습니다. 일시적 오류일 수 있으며 pending 재시도가 계속됩니다. 반복 실패 시 Strava 재연결을 시도해 주세요.",
      });
      return {
        userId,
        processed: 0,
        newActivities: 0,
        userTss: 0,
        error: `토큰 갱신 실패: ${errMsg}`,
        authInvalid: authInvalidConfirmed,
      };
    }
  }
  // 자가복구(핀셋): 동기화 대상이 된 유저의 strava_athlete_id가 없으면 GET /athlete로 즉시 채워 웹훅 역인덱스를 완성한다.
  if (!(Number(userData.strava_athlete_id) > 0)) {
    await ensureStravaAthleteId(db, userId, userData, accessToken);
  }
  const activities = [];
  let page = 1;
  let firstPageStatus = 0;
  while (page <= 10) {
    let pageRes = await stravaSyncRetry.fetchActivitiesPageWithOuter429Retry(
      fetchStravaActivitiesPage,
      accessToken,
      afterUnix,
      beforeUnix,
      page,
      200,
      `stravaSync:${userId}`
    );
    if (!pageRes.success && pageRes.status === 401) {
      try {
        const tokenResult = await refreshStravaTokenForUser(db, userId);
        accessToken = tokenResult.accessToken;
        pageRes = await fetchStravaActivitiesPage(accessToken, afterUnix, beforeUnix, page, 200);
      } catch (e) {
        await recordStravaActivityFetchDiagnostic(db, userId, {
          afterUnix,
          beforeUnix,
          dateFrom,
          dateTo,
          status: 401,
          count: 0,
          pages: page,
          error: `토큰 재갱신 실패: ${e.message}`,
        });
        return { userId, processed: 0, newActivities: 0, userTss: 0, error: `토큰 재갱신 실패: ${e.message}` };
      }
    }
    if (page === 1) firstPageStatus = pageRes.status || 0;
    if (!pageRes.success) {
      const failStatus = pageRes.status || 0;
      const appInactive = pageRes.appInactive === true;
      await recordStravaActivityFetchDiagnostic(db, userId, {
        afterUnix,
        beforeUnix,
        dateFrom,
        dateTo,
        status: failStatus,
        count: activities.length,
        pages: page,
        error: `활동 조회 실패: ${pageRes.status || pageRes.error}`,
        hint: appInactive
          ? "Strava 애플리케이션이 비활성(Inactive) 상태입니다. 특정 사용자 문제가 아닌 앱(client_id) 공통 장애이며, https://www.strava.com/settings/api 에서 앱 상태/티어를 확인해 재활성화·승인해야 수집이 재개됩니다."
          : undefined,
      });
      // 앱 비활성(403 Inactive)은 사용자별 재시도로 복구 불가 → pending 큐에 쌓지 않음(무의미한 재시도·쿼터 소모 방지).
      // 앱 재활성화 후 스케줄 동기화가 자동으로 재수집한다.
      if (failStatus === 429) {
        await stravaSyncRetry.markStravaSyncRetryPending(db, userId, {
          dateFrom,
          dateTo,
          afterUnix,
          beforeUnix,
          reason: "429",
          status: 429,
        });
      }
      return {
        userId,
        processed: 0,
        newActivities: 0,
        userTss: 0,
        appInactive,
        status: failStatus,
        error: `활동 조회 실패: ${pageRes.status || pageRes.error}`,
      };
    }
    activities.push(...pageRes.activities);
    if (pageRes.activities.length < 200) break;
    page += 1;
  }
  const actCount = activities.length;
  console.log(`[stravaSync] userId=${userId} athlete_id=${userData.strava_athlete_id || "?"} activities=${actCount} status=${firstPageStatus} pages=${page}`);
  if (actCount === 0 || firstPageStatus !== 200) {
    const diagnosticBase = buildStravaFetchDiagnosticBase(userData, "processOneUserStravaSync");
    await recordStravaActivityFetchDiagnostic(db, userId, {
      ...diagnosticBase,
      afterUnix,
      beforeUnix,
      dateFrom,
      dateTo,
      status: firstPageStatus,
      count: actCount,
      pages: page,
      hint: buildEmptyStravaFetchHint(diagnosticBase, actCount, firstPageStatus),
    });
  }
  const syncActivityIds = (Array.isArray(activities) ? activities : [])
    .map((act) => (act && act.id != null ? String(act.id) : ""))
    .filter(Boolean);
  const { ids: existingIds, docMap: existingDocMap, readCount: existingLogReadCount } =
    await getExistingStravaLogsMap(db, userId, syncActivityIds);
  if (syncActivityIds.length > 0) {
    console.log(`[stravaSync] userId=${userId} existingLogReads=${existingLogReadCount}/${syncActivityIds.length}`);
  }
  const stelvioDates = await getStelvioLogDates(db, userId);
  const logsRef = db.collection("users").doc(userId).collection("logs");
  /** 같은 날 Stelvio가 있는 날짜별 Strava TSS 합산 → 차액만 추가 적립 */
  const stelvioDateStravaTssAccumulator = new Map();
  /** Stelvio 없는 날짜별 Strava TSS 합산 (1일 500+ 치팅 제외용) */
  const dateOnlyStravaTss = new Map();
  let userTss = 0;
  let newActivities = 0;
  const processRunningActivity = require("./processRunningActivity");
  for (const act of Array.isArray(activities) ? activities : []) {
    const actId = String(act.id);
    try {
    if (processRunningActivity.isRunningStravaActivityType(act.type, act.sport_type)) {
      let detailedRun = act;
      const runDetailRes = await fetchStravaActivityDetail(accessToken, actId);
      if (runDetailRes.success && runDetailRes.activity) detailedRun = runDetailRes.activity;
      const ownerId = Number(userData.strava_athlete_id);
      if (ownerId) {
        try {
          await processRunningActivity.processRunningActivity(db, ownerId, actId, detailedRun);
          newActivities += 1;
        } catch (runErr) {
          console.warn(
            "[processOneUserStravaSync] RUN ingest failed:",
            userId,
            actId,
            runErr && runErr.message ? runErr.message : runErr
          );
          const runYmd = rankingDayRollup.normalizeLogDateToSeoulYmd(
            detailedRun.start_date_local || detailedRun.start_date || act.start_date_local || act.start_date
          );
          await stravaSyncRetry.markStravaSyncRetryPending(db, userId, {
            dateFrom: runYmd || dateFrom,
            dateTo: runYmd || dateTo,
            afterUnix,
            beforeUnix,
            reason: "run_ingest_failed",
            status: (runErr && runErr.status) || 500,
            activityId: actId,
          });
        }
      }
      continue;
    }
    // Firestore doc만 업데이트 경로. Supabase-only(Phase4)는 docMap 없음 → 아래 신규 ingest로 dual-write
    if (existingDocMap.has(actId)) {
      const entry = existingDocMap.get(actId);
      const d = entry.data;
      const powerFields = ['max_1min_watts', 'max_5min_watts', 'max_10min_watts', 'max_20min_watts', 'max_30min_watts', 'max_40min_watts', 'max_60min_watts', 'max_watts'];
      const hrFields = ['max_hr_5sec', 'max_hr_1min', 'max_hr_5min', 'max_hr_10min', 'max_hr_20min', 'max_hr_40min', 'max_hr_60min', 'max_hr'];
      const needsMmp = powerFields.some((f) => isEmptyMmpValue(d[f]));
      const needsHrPeaks = hrFields.some((f) => isEmptyMmpValue(d[f]));
      const needsTimeInZones = !d.time_in_zones || !d.time_in_zones.power;
      const needsWeight = d.weight == null;
      const needsActivityType = !String(d.activity_type || "").trim();
      const needsRouteProfile = stravaLogNeedsRouteProfile(d);
      if ((needsMmp || needsHrPeaks || needsTimeInZones || needsWeight || needsActivityType || needsRouteProfile) && entry) {
        const streamsRes = await fetchStravaStreams(accessToken, actId);
        const updateData = {};
        Object.assign(updateData, withStravaMaxSpeed(computeSpeedPeaksFromStreams(streamsRes, d.activity_type || act.sport_type || act.type, act.trainer, stravaActivityHasGps(act)), act));
        if (needsActivityType) {
          const at = String(act.sport_type || act.type || "").trim() || null;
          if (at) updateData.activity_type = at;
        }
        const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
          ? Number(userData.weight ?? userData.weightKg)
          : null;
        if (needsWeight && userWeight != null) updateData.weight = userWeight;
        if (streamsRes.success && Array.isArray(streamsRes.watts) && streamsRes.watts.length > 0) {
          const watts = smoothPowerSpikes(streamsRes.watts);
          updateData.max_1min_watts = calculateMaxAveragePower(watts, 60);
          updateData.max_5min_watts = calculateMaxAveragePower(watts, 300);
          updateData.max_10min_watts = calculateMaxAveragePower(watts, 600);
          updateData.max_20min_watts = calculateMaxAveragePower(watts, 1200);
          updateData.max_30min_watts = calculateMaxAveragePower(watts, 1800);
          updateData.max_40min_watts = calculateMaxAveragePower(watts, 2400);
          updateData.max_60min_watts = calculateMaxAveragePower(watts, 3600);
          const streamMaxW = calculateMaxWattsFromPowerStream(watts);
          if (streamMaxW != null) updateData.max_watts = streamMaxW;
          else if (act.max_watts != null) updateData.max_watts = Number(act.max_watts);
        }
        const hrPeaks = streamsRes.success && Array.isArray(streamsRes.heartrate) && streamsRes.heartrate.length > 0 ? calculateMaxHeartRatePeaks(streamsRes.heartrate) : null;
        if (hrPeaks) {
          if (hrPeaks.max_hr_5sec != null) updateData.max_hr_5sec = hrPeaks.max_hr_5sec;
          if (hrPeaks.max_hr_1min != null) updateData.max_hr_1min = hrPeaks.max_hr_1min;
          if (hrPeaks.max_hr_5min != null) updateData.max_hr_5min = hrPeaks.max_hr_5min;
          if (hrPeaks.max_hr_10min != null) updateData.max_hr_10min = hrPeaks.max_hr_10min;
          if (hrPeaks.max_hr_20min != null) updateData.max_hr_20min = hrPeaks.max_hr_20min;
          if (hrPeaks.max_hr_40min != null) updateData.max_hr_40min = hrPeaks.max_hr_40min;
          if (hrPeaks.max_hr_60min != null) updateData.max_hr_60min = hrPeaks.max_hr_60min;
          if (hrPeaks.max_hr != null) updateData.max_hr = hrPeaks.max_hr;
          capHrPeaksMonotonicOnPartialUpdate(updateData, d);
        }
        if (streamsRes.success && (streamsRes.watts?.length > 0 || streamsRes.heartrate?.length > 0)) {
          const effectiveFtp = getFTPWithFallback(userData, streamsRes.watts || []);
          const timeInZones = await calculateZoneTimesFromStreams({
            wattsArray: streamsRes.watts || [],
            hrArray: streamsRes.heartrate || [],
            ftp: effectiveFtp,
            userId,
            db,
            dateStr: d.date || "",
          });
          updateData.time_in_zones = timeInZones;
        }
        if (needsRouteProfile) {
          let detailAct = act;
          const detailResUp = await fetchStravaActivityDetail(accessToken, actId);
          if (detailResUp.success && detailResUp.activity) detailAct = detailResUp.activity;
          const routeUp = buildStravaRouteProfileFields(detailAct, streamsRes);
          if (routeUp) {
            if (routeUp.summary_polyline) updateData.summary_polyline = routeUp.summary_polyline;
            if (routeUp.elevation_profile) updateData.elevation_profile = routeUp.elevation_profile;
            updateData.route_profile_updated_at = routeUp.route_profile_updated_at;
          }
        }
        if (Object.keys(updateData).length > 0) {
          const mergedLog = { ...d, ...updateData };
          await stravaDualWrite.dualWriteStravaActivityLog(
            admin,
            userId,
            actId,
            mergedLog,
            () => entry.ref.update(updateData)
          );
        } else {
          await ensureExistingStravaLogMirroredToSupabase(
            userId,
            actId,
            d,
            "processOneUserStravaSync"
          );
        }
      } else {
        await ensureExistingStravaLogMirroredToSupabase(
          userId,
          actId,
          d,
          "processOneUserStravaSync:existing_complete"
        );
      }
      continue;
    }
    let detailedActivity = act;
    const detailRes = await fetchStravaActivityDetail(accessToken, actId);
    if (detailRes.success && detailRes.activity) detailedActivity = detailRes.activity;
    const mapped = mapStravaActivityToLogSchema(detailedActivity, userId, ftp, userData.weight ?? userData.weightKg);
    const streamsRes = await fetchStravaStreams(accessToken, actId);
    let max1minWatts = null;
    let max5minWatts = null;
    let max10minWatts = null;
    let max20minWatts = null;
    let max30minWatts = null;
    let max40minWatts = null;
    let max60minWatts = null;
    let maxWattsFromStream = null;
    if (streamsRes.success && Array.isArray(streamsRes.watts) && streamsRes.watts.length > 0) {
      const watts = smoothPowerSpikes(streamsRes.watts);
      max1minWatts = calculateMaxAveragePower(watts, 60);
      max5minWatts = calculateMaxAveragePower(watts, 300);
      max10minWatts = calculateMaxAveragePower(watts, 600);
      max20minWatts = calculateMaxAveragePower(watts, 1200);
      max30minWatts = calculateMaxAveragePower(watts, 1800);
      max40minWatts = calculateMaxAveragePower(watts, 2400);
      max60minWatts = calculateMaxAveragePower(watts, 3600);
      maxWattsFromStream = calculateMaxWattsFromPowerStream(watts);
    }
    const hrPeaks = streamsRes.success && Array.isArray(streamsRes.heartrate) && streamsRes.heartrate.length > 0 ? calculateMaxHeartRatePeaks(streamsRes.heartrate) : null;
    let timeInZones = null;
    if (streamsRes.success && (streamsRes.watts?.length > 0 || streamsRes.heartrate?.length > 0)) {
      const effectiveFtp = getFTPWithFallback(userData, streamsRes.watts || []);
      timeInZones = await calculateZoneTimesFromStreams({
        wattsArray: streamsRes.watts || [],
        hrArray: streamsRes.heartrate || [],
        ftp: effectiveFtp,
        userId,
        db,
        dateStr: mapped.date || "",
      });
    }
    const dateStr = mapped.date || "";
    const activityTss = mapped.tss || 0;
    const distanceKm = mapped.distance_km || 0;
    const tssAppliedAt = new Date().toISOString();
    const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
      ? Number(userData.weight ?? userData.weightKg)
      : null;
    const logDoc = {
      activity_id: mapped.activity_id,
      user_id: mapped.user_id,
      source: mapped.source,
      activity_type: mapped.activity_type ?? null,
      date: mapped.date,
      title: mapped.title,
      distance_km: mapped.distance_km,
      duration_sec: mapped.duration_sec,
      time: mapped.time,
      avg_cadence: mapped.avg_cadence,
      avg_hr: mapped.avg_hr,
      max_hr: mapped.max_hr,
      avg_watts: mapped.avg_watts,
      max_watts: maxWattsFromStream ?? mapped.max_watts,
      weighted_watts: mapped.weighted_watts,
      kilojoules: mapped.kilojoules,
      calories: mapped.calories ?? null,
      elevation_gain: mapped.elevation_gain,
      avg_speed_kmh: mapped.avg_speed_kmh ?? null,
      left_right_balance: mapped.left_right_balance ?? null,
      pedal_smoothness_left: mapped.pedal_smoothness_left ?? null,
      pedal_smoothness_right: mapped.pedal_smoothness_right ?? null,
      torque_effectiveness_left: mapped.torque_effectiveness_left ?? null,
      torque_effectiveness_right: mapped.torque_effectiveness_right ?? null,
      rpe: mapped.rpe,
      ftp_at_time: mapped.ftp_at_time,
      if: mapped.if,
      tss: mapped.tss,
      efficiency_factor: mapped.efficiency_factor,
      time_in_zones: timeInZones || mapped.time_in_zones,
      earned_points: mapped.earned_points,
      workout_id: mapped.workout_id,
      tss_applied: true,
      tss_applied_at: tssAppliedAt,
      created_at: mapped.created_at,
    };
    if (userWeight != null) logDoc.weight = userWeight;
    if (max1minWatts != null) logDoc.max_1min_watts = max1minWatts;
    if (max5minWatts != null) logDoc.max_5min_watts = max5minWatts;
    if (max10minWatts != null) logDoc.max_10min_watts = max10minWatts;
    if (max20minWatts != null) logDoc.max_20min_watts = max20minWatts;
    if (max30minWatts != null) logDoc.max_30min_watts = max30minWatts;
    if (max40minWatts != null) logDoc.max_40min_watts = max40minWatts;
    if (max60minWatts != null) logDoc.max_60min_watts = max60minWatts;
    Object.assign(logDoc, withStravaMaxSpeed(computeSpeedPeaksFromStreams(streamsRes, mapped.activity_type, detailedActivity && detailedActivity.trainer, stravaActivityHasGps(detailedActivity)), detailedActivity));
    if (hrPeaks) {
      if (hrPeaks.max_hr_5sec != null) logDoc.max_hr_5sec = hrPeaks.max_hr_5sec;
      if (hrPeaks.max_hr_1min != null) logDoc.max_hr_1min = hrPeaks.max_hr_1min;
      if (hrPeaks.max_hr_5min != null) logDoc.max_hr_5min = hrPeaks.max_hr_5min;
      if (hrPeaks.max_hr_10min != null) logDoc.max_hr_10min = hrPeaks.max_hr_10min;
      if (hrPeaks.max_hr_20min != null) logDoc.max_hr_20min = hrPeaks.max_hr_20min;
      if (hrPeaks.max_hr_40min != null) logDoc.max_hr_40min = hrPeaks.max_hr_40min;
      if (hrPeaks.max_hr_60min != null) logDoc.max_hr_60min = hrPeaks.max_hr_60min;
      if (hrPeaks.max_hr != null) logDoc.max_hr = hrPeaks.max_hr;
      capHrPeaksMonotonicOnRow(logDoc);
    }
    const routeProfileBatch = buildStravaRouteProfileFields(detailedActivity, streamsRes);
    if (routeProfileBatch) {
      if (routeProfileBatch.summary_polyline) logDoc.summary_polyline = routeProfileBatch.summary_polyline;
      if (routeProfileBatch.elevation_profile) logDoc.elevation_profile = routeProfileBatch.elevation_profile;
      logDoc.route_profile_updated_at = routeProfileBatch.route_profile_updated_at;
    }
    // Run/Swim/Walk/TrailRun/WeightTraining 등 비라이딩 활동은 저장하지 않음
    if (!isCyclingForMmp(mapped)) {
      console.log(`[processOneUserStravaSync] 비라이딩 활동 저장 제외: userId=${userId} actId=${actId} activity_type=${mapped.activity_type}`);
      continue;
    }
    await stravaDualWrite.dualWriteStravaActivityLog(
      admin,
      userId,
      actId,
      logDoc,
      () => logsRef.doc(actId).set(logDoc, { merge: true })
    );
    existingIds.add(actId);
    newActivities += 1;
    if (isCyclingForMmp(mapped)) {
      if (stelvioDates.has(dateStr)) {
        if (distanceKm !== 0) {
          const prev = stelvioDateStravaTssAccumulator.get(dateStr) || 0;
          stelvioDateStravaTssAccumulator.set(dateStr, prev + activityTss);
        }
      } else {
        if (distanceKm !== 0) {
          const prev = dateOnlyStravaTss.get(dateStr) || 0;
          dateOnlyStravaTss.set(dateStr, prev + activityTss);
        }
      }
    }
    } catch (actErr) {
      console.warn(
        "[processOneUserStravaSync] activity skipped:",
        userId,
        actId,
        actErr && actErr.message ? actErr.message : actErr
      );
    }
  }
  for (const [dateStr, tss] of dateOnlyStravaTss) {
    if (tss < TSS_PER_DAY_CHEAT_THRESHOLD) userTss += tss;
  }
  for (const [dateStr, stravaSum] of stelvioDateStravaTssAccumulator) {
    const stelvioPoints = await getStelvioPointsForDate(db, userId, dateStr);
    const dayTotal = stelvioPoints + (stravaSum || 0);
    if (dayTotal >= TSS_PER_DAY_CHEAT_THRESHOLD) continue; // 1일 500+ TSS 치팅: 포인트 적립 제외
    const diff = Math.max(0, (stravaSum || 0) - (stelvioPoints || 0));
    if (diff > 0) {
      userTss += diff;
      console.log(`[processOneUserStravaSync] 차액 추가 적립: ${userId} ${dateStr} Stelvio ${stelvioPoints} + Strava합 ${stravaSum} → 추가 ${diff}`);
    }
  }
  await stravaSyncRetry.clearStravaSyncRetryPending(db, userId, {
    count: newActivities,
  });
  if (dateFrom && dateTo) {
    try {
      await supabaseDualWriteServer.syncUsersWeeklyTssParityToSupabase(
        db,
        admin,
        [userId],
        dateFrom,
        dateTo
      );
    } catch (parityErr) {
      console.warn(
        "[processOneUserStravaSync] Supabase TSS parity sync:",
        userId,
        parityErr && parityErr.message ? parityErr.message : parityErr
      );
    }
  }
  return { userId, processed: 1, newActivities, userTss, error: null };
}

/**
 * 지정 구간에 대해 Strava 로그 수집 및 Firestore 반영.
 * userIdsFilter 있으면 해당 사용자만 처리(청크 워커용). 없으면 전체.
 * 1000명 대비: 사용자별 병렬 배치(STRAVA_SYNC_CONCURRENCY) 처리.
 */
async function runStravaSyncForRange(db, { afterUnix, beforeUnix, dateFrom, dateTo }, logPrefix, userIdsFilter) {
  const prefix = logPrefix || "[stravaSync]";
  const errors = [];
  let processed = 0;
  let newActivitiesTotal = 0;
  const totalTssByUser = {};
  console.log(`${prefix} 시작`, { dateFrom, dateTo, userCount: userIdsFilter ? userIdsFilter.length : "all" });

  let docs;
  if (userIdsFilter && userIdsFilter.length > 0) {
    const snapshots = await Promise.all(userIdsFilter.map((id) => db.collection("users").doc(id).get()));
    docs = snapshots.filter((s) => s.exists).map((s) => ({ id: s.id, data: () => s.data() }));
  } else {
    docs = await stravaConnectionReader.fetchStravaConnectedUserDocSnaps(db);
  }
  if (docs.length === 0) {
    console.log(`${prefix} 처리 대상 사용자 없음`);
    return;
  }

  const concurrency = stravaSyncRetry.STRAVA_SYNC_CONCURRENCY_SAFE;
  for (let i = 0; i < docs.length; i += concurrency) {
    const batch = docs.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      batch.map((doc) => processOneUserStravaSync(db, doc.id, doc.data(), { afterUnix, beforeUnix, dateFrom, dateTo }))
    );
    const results = settled.map((r, idx) => {
      if (r.status === "fulfilled") return r.value;
      const doc = batch[idx];
      return {
        userId: doc && doc.id ? doc.id : "(unknown)",
        processed: 0,
        newActivities: 0,
        userTss: 0,
        error: r.reason && r.reason.message ? r.reason.message : String(r.reason),
      };
    });
    for (const r of results) {
      if (r.error) errors.push(`사용자 ${r.userId}: ${r.error}`);
      if (r.processed) processed += 1;
      newActivitiesTotal += r.newActivities || 0;
      if (r.userTss > 0) totalTssByUser[r.userId] = (totalTssByUser[r.userId] || 0) + r.userTss;
    }
    if (i + concurrency < docs.length) {
      await new Promise((r) => setTimeout(r, stravaSyncRetry.STRAVA_USER_BATCH_DELAY_MS));
    }
  }

  for (const uid of Object.keys(totalTssByUser)) {
    const tss = totalTssByUser[uid];
    if (tss <= 0) continue;
    try {
      await updateUserMileageInFirestore(db, uid, tss);
    } catch (e) {
      errors.push(`사용자 ${uid}: 포인트 업데이트 실패 - ${e.message}`);
    }
  }

  const summary = {
    processed,
    newActivities: newActivitiesTotal,
    usersProcessed: docs.length,
    errors: errors.length,
    errorDetails: errors,
    tssByUser: totalTssByUser,
    dateFrom,
    dateTo,
  };
  console.log(`${prefix} 완료`, {
    processed,
    newActivities: newActivitiesTotal,
    errors: errors.length,
    dateFrom,
    dateTo,
    dualWriteIngest:
      "Firebase Primary + Supabase Secondary (all users when dual_write_status≠OFF)",
  });
  if (errors.length) console.warn(`${prefix} 오류:`, errors);
  return summary;
}

/** 1000명 대비: Strava 동기화 청크 워커 (50명/요청). 스케줄러가 팬아웃 호출. */
const runStravaSyncChunkOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: false,
  timeoutSeconds: 540,
});
if (STRAVA_CLIENT_SECRET) {
  runStravaSyncChunkOptions.secrets = runStravaSyncChunkOptions.secrets || [];
  if (!runStravaSyncChunkOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    runStravaSyncChunkOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
exports.runStravaSyncChunk = onRequest(
  runStravaSyncChunkOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST only" });
      return;
    }
    const secret = req.headers["x-internal-secret"] || req.query.secret;
    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    let body;
    try {
      body = typeof req.body === "object" ? req.body : JSON.parse(req.body || "{}");
    } catch (e) {
      res.status(400).json({ success: false, error: "Invalid JSON" });
      return;
    }
    const { startStr, endStr, dateFrom, dateTo, userIds } = body;
    const ids = Array.isArray(userIds) ? userIds.slice(0, STRAVA_SYNC_CHUNK_SIZE) : [];
    if (ids.length === 0) {
      res.status(200).json({ success: true, processed: 0 });
      return;
    }
    const pad = (n) => String(n).padStart(2, "0");
    const from = dateFrom || startStr;
    const to = dateTo || endStr;
    const startSeoul = new Date(`${from}T00:00:00+09:00`);
    const endSeoul = new Date(`${to}T23:59:59.999+09:00`);
    const afterUnix = Math.floor(startSeoul.getTime() / 1000);
    const beforeUnix = Math.floor(endSeoul.getTime() / 1000);
    const db = admin.firestore();
    await runStravaSyncForRange(
      db,
      { afterUnix, beforeUnix, dateFrom: from, dateTo: to },
      "[stravaSyncChunk]",
      ids
    );
    res.status(200).json({ success: true, userIds: ids.length });
  }
);

/**
 * strava_athlete_id 보장(핀셋) — 없으면 GET /athlete로 즉시 채워 웹훅 owner_id 역인덱스를 완성한다(유저당 API 1회).
 * 활동 유무와 무관하게 authoritative athlete id를 얻는다. 이미 있으면 API 호출 없음.
 * @returns {Promise<number>} athleteId (실패 시 0)
 */
async function ensureStravaAthleteId(db, userId, userData, accessToken) {
  const existing = Number(userData && userData.strava_athlete_id);
  if (Number.isFinite(existing) && existing > 0) return existing;
  if (!accessToken) return 0;
  try {
    const athleteRes = await fetch("https://www.strava.com/api/v3/athlete", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!athleteRes.ok) {
      console.warn("[ensureStravaAthleteId] /athlete 실패:", userId, athleteRes.status);
      return 0;
    }
    const athlete = await athleteRes.json().catch(() => ({}));
    const athleteId = athlete && athlete.id != null ? Number(athlete.id) : 0;
    if (!Number.isFinite(athleteId) || athleteId <= 0) return 0;
    await db.collection("users").doc(userId).update({ strava_athlete_id: athleteId });
    console.log("[ensureStravaAthleteId] backfill:", userId, "→", athleteId);
    return athleteId;
  } catch (e) {
    console.warn("[ensureStravaAthleteId] 실패:", userId, e && e.message ? e.message : e);
    return 0;
  }
}

/**
 * 타겟 athlete_id 백필 — strava_refresh_token은 있으나 strava_athlete_id가 없는 유저만 GET /athlete로 채운다.
 * 전체 활동 스캔이 아니라 "누락 유저"라는 작고 점점 줄어드는 집합만 처리(유저당 API 1회).
 * 웹훅 owner_id→user 역인덱스를 완성해, athlete_id 누락으로 인한 실시간 수집 실패를 근절하는 핀셋 안전망.
 * @param {import('firebase-admin').firestore.Firestore} db
 * @param {{ maxUsers?: number, delayMs?: number }} [options]
 * @returns {Promise<{ total: number, successCount: number, failCount: number }>}
 */
async function runStravaAthleteIdBackfill(db, options = {}) {
  const maxUsers = Math.max(1, Math.min(5000, Number(options.maxUsers) || 2000));
  const delayMs = Number.isFinite(Number(options.delayMs)) ? Number(options.delayMs) : 500;
  let candidates = await stravaConnectionReader.listStravaAthleteIdBackfillFirebaseUids(maxUsers);
  if (!candidates.length) {
    const usersSnap = await db.collection("users").where("strava_refresh_token", "!=", "").get();
    for (const doc of usersSnap.docs) {
      const data = doc.data();
      const aid = Number(data.strava_athlete_id);
      if (data.strava_athlete_id == null || data.strava_athlete_id === undefined || !Number.isFinite(aid) || aid <= 0) {
        candidates.push(doc.id);
      }
      if (candidates.length >= maxUsers) break;
    }
  }
  const total = candidates.length;
  let successCount = 0;
  let failCount = 0;
  for (const userId of candidates) {
    try {
      const tokenResult = await refreshStravaTokenForUser(db, userId);
      const athleteId = await ensureStravaAthleteId(db, userId, {}, tokenResult.accessToken);
      if (athleteId > 0) successCount += 1;
      else failCount += 1;
    } catch (e) {
      failCount += 1;
      console.warn("[stravaAthleteIdBackfill] 실패:", userId, e && e.message ? e.message : e);
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  return { total, successCount, failCount };
}

/**
 * Strava Athlete ID 마이그레이션 (1회성/수동).
 * strava_refresh_token은 있으나 strava_athlete_id가 없는 유저에 대해 /athlete API로 ID 조회 후 업데이트.
 * Rate Limit 방어: 순차 처리 + 유저당 500ms 대기.
 */
const migrateStravaAthleteIdsOptions = { cors: false, timeoutSeconds: 540 };
if (STRAVA_CLIENT_SECRET) {
  migrateStravaAthleteIdsOptions.secrets = [STRAVA_CLIENT_SECRET];
}
exports.migrateStravaAthleteIds = onRequest(
  migrateStravaAthleteIdsOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const secret = req.headers["x-internal-secret"] || req.query.secret;
    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }
    const db = admin.firestore();
    const maxUsers = Number(req.query.maxUsers || (req.body && req.body.maxUsers)) || 2000;
    const summary = await runStravaAthleteIdBackfill(db, { maxUsers });
    res.status(200).json({
      success: true,
      total: summary.total,
      successCount: summary.successCount,
      failCount: summary.failCount,
    });
  }
);

/**
 * 타겟 athlete_id 백필 스케줄 — 매일 01:30(서울). strava_athlete_id 누락 유저만 소량(maxUsers) GET /athlete로 채운다.
 * 정상 상태에선 대상이 거의 0이라 비용/레이트리밋 부담이 미미하며, 누락이 생겨도 하루 내 웹훅 역인덱스가 복구된다.
 * (전체 활동 스캔이 아닌 핀셋 안전망 — 해제한 전체 갭 스캔과 무관하게 athlete_id 문제만 전담)
 */
const stravaAthleteIdBackfillScheduleOptions = {
  schedule: "30 1 * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 540,
  memory: "512MiB",
};
if (STRAVA_CLIENT_SECRET) {
  stravaAthleteIdBackfillScheduleOptions.secrets = [STRAVA_CLIENT_SECRET];
}
exports.stravaAthleteIdBackfillSchedule = onSchedule(
  stravaAthleteIdBackfillScheduleOptions,
  async () => {
    const db = admin.firestore();
    // Strava 일일 레이트리밋(1000/day) 보호를 위해 스케줄 실행당 소량만 처리(누락 집합은 점진 소진).
    const summary = await runStravaAthleteIdBackfill(db, { maxUsers: 150, delayMs: 800 });
    console.log("[stravaAthleteIdBackfillSchedule] 완료", summary);
  }
);

/**
 * strava_webhook_retries 큐의 pending 상태를 집계한다(대시보드·모니터 공용).
 * @param {import('firebase-admin').firestore.Firestore} db
 * @param {{ limit?: number, includeEntries?: boolean }} [options]
 */
async function summarizeStravaWebhookRetryQueue(db, options = {}) {
  const limit = Math.max(1, Math.min(1000, Number(options.limit) || 500));
  const includeEntries = options.includeEntries !== false;
  const rows = await stravaGapDetect.listPendingStravaWebhookRetries(db, { maxEntries: limit });
  const byReason = {};
  let unresolvedCount = 0;
  let resolvableCount = 0;
  let oldestFailedAt = null;
  const entries = [];
  rows.forEach((d) => {
    const reason = String(d.reason || "unknown");
    byReason[reason] = (byReason[reason] || 0) + 1;
    if (reason === "user_unresolved" || !d.user_id) unresolvedCount += 1;
    else resolvableCount += 1;
    const failedAt = d.failed_at || null;
    if (failedAt && (!oldestFailedAt || String(failedAt) < String(oldestFailedAt))) oldestFailedAt = failedAt;
    if (includeEntries) {
      entries.push({
        id: d.id,
        owner_id: d.owner_id ?? null,
        object_id: d.object_id ?? null,
        user_id: d.user_id ?? null,
        reason,
        status: d.status ?? null,
        failed_at: failedAt,
        error: d.error ? String(d.error).slice(0, 300) : null,
      });
    }
  });
  // 영구 실패(dead) 건수 — count 집계(1,000건당 1 read)로만 가시화
  let deadCount = null;
  try {
    const agg = await db.collection("strava_webhook_retries").where("status_queue", "==", "dead").count().get();
    deadCount = agg.data().count;
  } catch (eDead) {
    console.warn("[summarizeStravaWebhookRetryQueue] dead count failed:", eDead.message || eDead);
  }
  return {
    pendingCount: rows.length,
    deadCount,
    truncated: rows.length >= limit,
    unresolvedCount,
    resolvableCount,
    byReason,
    oldestFailedAt,
    entries,
  };
}

/**
 * 관리자: Strava 웹훅 재시도 큐 상태 조회 — user_unresolved 등 미해결 이벤트 가시화(대시보드용).
 * 인증: X-Internal-Secret 또는 관리자(grade=1) Firebase Bearer.
 */
const adminStravaWebhookRetryStatusOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 120,
});
exports.adminStravaWebhookRetryStatus = onRequest(
  adminStravaWebhookRetryStatusOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    try {
      const db = admin.firestore();
      const rawSecret =
        req.headers["x-internal-secret"] ||
        req.headers["X-Internal-Secret"] ||
        req.query.secret;
      let authorized = rawSecret === INTERNAL_SYNC_SECRET;
      if (!authorized) {
        const uid = await getUidFromRequest(req, res);
        if (!uid) return;
        const grade = await getCachedCallerGrade(db, uid);
        if (grade !== "1") {
          res.status(403).json({
            success: false,
            error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
          });
          return;
        }
        authorized = true;
      }
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 200));
      const summary = await summarizeStravaWebhookRetryQueue(db, { limit, includeEntries: true });
      res.status(200).json({ success: true, ...summary });
    } catch (err) {
      console.error("[adminStravaWebhookRetryStatus]", err);
      res.status(500).json({
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

/**
 * 관리자: Strava 앱의 실제 push_subscriptions 등록 상태를 Strava API에서 직접 조회.
 * 2026-08-02 점검 중 드러난 맹점 — 재시도 큐(strava_webhook_retries)가 텅 비어 있는 것과
 * "구독 자체가 없어서 이벤트가 원천적으로 안 옴"을 구분할 방법이 이 앱에 전혀 없었다(둘 다 큐가
 * 비어 "정상"처럼 보임). 구독 목록이 비어 있거나 callback_url이 우리 stravaWebhook 주소와
 * 다르면 그 자체가 원인이므로, 정기 점검 시 가장 먼저 확인해야 하는 값이다.
 * 인증: X-Internal-Secret 또는 관리자(grade=1) Firebase Bearer.
 */
const adminStravaSubscriptionStatusOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 30,
});
if (STRAVA_CLIENT_SECRET) {
  adminStravaSubscriptionStatusOptions.secrets = adminStravaSubscriptionStatusOptions.secrets || [];
  if (!adminStravaSubscriptionStatusOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    adminStravaSubscriptionStatusOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
exports.adminStravaSubscriptionStatus = onRequest(
  adminStravaSubscriptionStatusOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    try {
      const db = admin.firestore();
      const rawSecret =
        req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"] || req.query.secret;
      let authorized = rawSecret === INTERNAL_SYNC_SECRET;
      if (!authorized) {
        const uid = await getUidFromRequest(req, res);
        if (!uid) return;
        const grade = await getCachedCallerGrade(db, uid);
        if (grade !== "1") {
          res.status(403).json({
            success: false,
            error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
          });
          return;
        }
        authorized = true;
      }

      const appConfig = await appConfigCache.getAppConfigDocCached(admin, "strava");
      const clientId = appConfig && appConfig.strava_client_id;
      const clientSecret = getStravaClientSecret();
      if (!clientId || !clientSecret) {
        res.status(500).json({ success: false, error: "Strava 앱 설정이 불완전합니다(client_id/secret)." });
        return;
      }

      const params = new URLSearchParams({ client_id: String(clientId), client_secret: clientSecret });
      const stravaRes = await fetch(`https://www.strava.com/api/v3/push_subscriptions?${params.toString()}`);
      const subscriptions = await stravaRes.json().catch(() => null);

      /**
       * Strava는 모든 API 응답에 15분 윈도우 기준 레이트리밋 헤더를 실어 보낸다.
       * X-RateLimit-*  = "Overall"(전체 요청), X-ReadRateLimit-* = "Read"(읽기 요청) —
       * Strava 개발자 대시보드의 "Requests every 15 minutes" 그래프와 동일한 두 계열이다.
       * 무료 등급 초과·유료 결제 반영 여부는 limit 값 자체의 변화로 확인 가능하다
       * (예: 무료 100/1000 → 유료 등급으로 상향되면 limit 값이 커짐).
       */
      const rateLimit = {
        overall: {
          limit: stravaRes.headers.get("x-ratelimit-limit"),
          usage: stravaRes.headers.get("x-ratelimit-usage"),
        },
        read: {
          limit: stravaRes.headers.get("x-readratelimit-limit"),
          usage: stravaRes.headers.get("x-readratelimit-usage"),
        },
      };

      const healthSnap = await db.collection("appConfig").doc("strava_webhook_health").get();
      const lastReceivedAt = healthSnap.exists ? healthSnap.data().lastReceivedAt : null;
      const lastReceivedMs =
        lastReceivedAt && typeof lastReceivedAt.toMillis === "function" ? lastReceivedAt.toMillis() : 0;

      res.status(200).json({
        success: stravaRes.ok,
        httpStatus: stravaRes.status,
        rateLimitBlocked: stravaRes.status === 429,
        rateLimit,
        subscriptionCount: Array.isArray(subscriptions) ? subscriptions.length : 0,
        subscriptions: Array.isArray(subscriptions) ? subscriptions : subscriptions,
        lastWebhookReceivedAt: lastReceivedMs > 0 ? new Date(lastReceivedMs).toISOString() : null,
        staleHours: lastReceivedMs > 0 ? Number(((Date.now() - lastReceivedMs) / 3600000).toFixed(1)) : null,
      });
    } catch (err) {
      console.error("[adminStravaSubscriptionStatus]", err);
      res.status(500).json({ success: false, error: err && err.message ? err.message : String(err) });
    }
  }
);

/**
 * Strava 웹훅 재시도 큐 모니터 — 6시간마다(서울). pending 적체·user_unresolved를 구조화 로그로 경보.
 * (Cloud Logging 로그 기반 경보/알림에 연동 가능 — 외부 유료 API 미사용)
 */
exports.stravaWebhookRetryMonitorSchedule = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "0 */6 * * *",
    timeZone: "Asia/Seoul",
    timeoutSeconds: 120,
  }),
  async () => {
    const db = admin.firestore();
    const summary = await summarizeStravaWebhookRetryQueue(db, { limit: 1000, includeEntries: false });
    if (summary.unresolvedCount > 0 || summary.pendingCount >= 50) {
      console.error("[stravaWebhookRetryMonitor] ALERT: 웹훅 재시도 큐 적체", {
        pendingCount: summary.pendingCount,
        deadCount: summary.deadCount,
        unresolvedCount: summary.unresolvedCount,
        resolvableCount: summary.resolvableCount,
        byReason: summary.byReason,
        oldestFailedAt: summary.oldestFailedAt,
        truncated: summary.truncated,
      });
    } else {
      console.log("[stravaWebhookRetryMonitor] OK", {
        pendingCount: summary.pendingCount,
        deadCount: summary.deadCount,
        byReason: summary.byReason,
      });
    }

    // 재시도 큐 적체가 없는 것과 "구독이 죽어서 이벤트 자체가 안 옴"은 구분해야 한다 —
    // 후자는 큐가 텅 비어 위 체크로는 절대 못 잡는다(실패한 게 없으니 재시도 대상도 없음).
    // stravaWebhook 핸들러가 POST를 받을 때마다 기록하는 lastReceivedAt으로 별도 판정한다.
    try {
      const healthSnap = await db.collection("appConfig").doc("strava_webhook_health").get();
      const lastReceivedAt = healthSnap.exists ? healthSnap.data().lastReceivedAt : null;
      const lastReceivedMs = lastReceivedAt && typeof lastReceivedAt.toMillis === "function" ? lastReceivedAt.toMillis() : 0;
      const staleHours = lastReceivedMs > 0 ? (Date.now() - lastReceivedMs) / 3600000 : Infinity;
      const STRAVA_WEBHOOK_STALE_ALERT_HOURS = 24;
      if (staleHours > STRAVA_WEBHOOK_STALE_ALERT_HOURS) {
        console.error("[stravaWebhookRetryMonitor] ALERT: 웹훅 이벤트 수신이 끊긴 것으로 보임(구독 만료 가능성)", {
          lastReceivedAt: lastReceivedMs > 0 ? new Date(lastReceivedMs).toISOString() : null,
          staleHours: Number(staleHours.toFixed(1)),
          hint: "Strava push_subscriptions 등록 상태 확인 필요 — 큐 적체가 0이어도 구독이 죽으면 이벤트가 아예 안 들어와 재시도 큐로는 감지되지 않는다.",
        });
      } else {
        console.log("[stravaWebhookRetryMonitor] 웹훅 수신 정상", { staleHours: Number(staleHours.toFixed(1)) });
      }
    } catch (healthErr) {
      console.warn("[stravaWebhookRetryMonitor] 웹훅 헬스 체크 실패(무시):", healthErr && healthErr.message);
    }
  }
);

/** strava_webhook_retries "done" 문서 보관 기간(일). 이 기간이 지난 처리 완료 문서는 삭제한다. */
const STRAVA_WEBHOOK_RETRY_DONE_TTL_DAYS = 30;

/**
 * strava_webhook_retries TTL 정리 — 매일 04:00(서울).
 * status_queue="done"이고 processed_at이 TTL(기본 30일)보다 오래된 문서를 배치 삭제하여 컬렉션 무한 증가를 방지한다.
 * pending 문서(processed_at=null)는 대상에서 제외(status_queue 조건으로 안전 분리).
 */
exports.stravaWebhookRetryCleanupSchedule = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "0 4 * * *",
    timeZone: "Asia/Seoul",
    timeoutSeconds: 540,
    memory: "256MiB",
  }),
  async () => {
    const cutoffIso = new Date(
      Date.now() - STRAVA_WEBHOOK_RETRY_DONE_TTL_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    let deleted = 0;
    // 실행당 상한(20배치 × 500 = 10,000건)으로 타임아웃 방지. 남으면 다음날 이어서 정리.
    for (let batchNo = 0; batchNo < 20; batchNo += 1) {
      /* eslint-disable no-await-in-loop */
      const { data, error } = await supabase
        .from("strava_webhook_retries")
        .select("id")
        .eq("status_queue", "done")
        .lt("processed_at", cutoffIso)
        .order("processed_at", { ascending: true })
        .limit(500);
      if (error) {
        console.warn("[stravaWebhookRetryCleanup] select failed:", error.message);
        break;
      }
      if (!data || data.length === 0) break;
      const { error: delError } = await supabase
        .from("strava_webhook_retries")
        .delete()
        .in("id", data.map((row) => row.id));
      /* eslint-enable no-await-in-loop */
      if (delError) {
        console.warn("[stravaWebhookRetryCleanup] delete failed:", delError.message);
        break;
      }
      deleted += data.length;
      if (data.length < 500) break;
    }
    console.log("[stravaWebhookRetryCleanup] 완료", {
      deleted,
      ttlDays: STRAVA_WEBHOOK_RETRY_DONE_TTL_DAYS,
      cutoff: cutoffIso,
    });
  }
);

/** Strava API Rate Limit: 15분당 100회. 85회에서 중단하여 여유 확보. */
const STRAVA_API_CALL_LIMIT = 85;

/**
 * 수동 Strava 동기화 (과거 1~6개월, MMP 포함).
 * months / days / maxActivities+windowMonths / startDate~endDate 로 기간·건수 설정.
 * maxActivities: Strava after~before 구간(기본 최근 windowMonths개월)에서 최신순 최대 N개 활동만 처리.
 * Rate Limit: 활동당 1초 대기, API 85회 도달 시 중단, hasMore 반환.
 */
const manualStravaSyncWithMmpOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 3600,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  manualStravaSyncWithMmpOptions.secrets = manualStravaSyncWithMmpOptions.secrets || [];
  if (!manualStravaSyncWithMmpOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    manualStravaSyncWithMmpOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
function setManualSyncCorsHeaders(req, res) {
  const origin = req.headers.origin || "";
  const allowed = CORS_ORIGINS.some((o) => (typeof o === "string" ? origin === o : o.test(origin)));
  res.set("Access-Control-Allow-Origin", (allowed && origin) ? origin : "https://stelvio.ai.kr");
  res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.set("Access-Control-Max-Age", "3600");
}

exports.manualStravaSyncWithMmp = onRequest(
  manualStravaSyncWithMmpOptions,
  async (req, res) => {
    setManualSyncCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const forceRecalcTimeInZones = String(req.query?.forceRecalcTimeInZones || req.body?.forceRecalcTimeInZones || "").toLowerCase() === "true";
    const daysParam = req.query?.days || req.body?.days;
    const monthsParam = req.query?.months || req.body?.months;
    const maxActivitiesParam = req.query?.maxActivities ?? req.body?.maxActivities;
    const windowMonthsParam = req.query?.windowMonths ?? req.body?.windowMonths;
    const startDateParam = req.query?.startDate || req.body?.startDate;
    const endDateParam = req.query?.endDate || req.body?.endDate;
    const targetUsersParam = String(req.query?.targetUsers || req.body?.targetUsers || "").toLowerCase();
    const targetUidParam = String(req.query?.targetUid || req.body?.targetUid || "").trim();
    let maxActivitiesCap = null;
    console.log("[manualStravaSyncWithMmp] 요청 수신:", req.method, "months=", monthsParam, "days=", daysParam, "maxActivities=", maxActivitiesParam, "windowMonths=", windowMonthsParam, "startDate=", startDateParam, "endDate=", endDateParam, "targetUsers=", targetUsersParam, "targetUid=", targetUidParam ? "[provided]" : "", "forceRecalcTimeInZones=", forceRecalcTimeInZones);

    try {
    const uid = await getUidFromRequest(req, res);
    if (!uid) {
      console.warn("[manualStravaSyncWithMmp] 인증 실패: Authorization Bearer 토큰 없음 또는 유효하지 않음");
      return;
    }
    console.log("[manualStravaSyncWithMmp] 인증 성공, userId:", uid);

    const db = admin.firestore();
    let userIdsToProcess = [uid];
    if (targetUidParam) {
      const callerGrade = await getCachedCallerGrade(db, uid);
      if (callerGrade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1)만 targetUid를 사용할 수 있습니다." });
        return;
      }
      userIdsToProcess = [targetUidParam];
      console.log("[manualStravaSyncWithMmp] 관리자 단일 사용자 대상:", targetUidParam);
    } else if (targetUsersParam === "all" || targetUsersParam === "admin") {
      if (!startDateParam || !endDateParam || !String(startDateParam).trim() || !String(endDateParam).trim()) {
        res.status(400).json({ success: false, error: "targetUsers=all|admin 사용 시 startDate와 endDate가 필요합니다." });
        return;
      }
      const callerGrade = await getCachedCallerGrade(db, uid);
      if (callerGrade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1)만 사용할 수 있습니다." });
        return;
      }
      userIdsToProcess = await stravaConnectionReader.listStravaConnectedFirebaseUids(db);
      if (targetUsersParam === "admin") {
        userIdsToProcess = [uid];
        console.log("[manualStravaSyncWithMmp] 관리자 MMP: 현재 로그인 관리자 1명 대상");
      }
      console.log("[manualStravaSyncWithMmp] targetUsers=" + targetUsersParam + ", 대상 " + userIdsToProcess.length + "명");
    }

    let afterUnix;
    let beforeUnix;
    let dateFromForDiagnostic;
    let dateToForDiagnostic;
    if (startDateParam && endDateParam && String(startDateParam).trim() && String(endDateParam).trim()) {
      const startYmd = String(startDateParam).trim().slice(0, 10);
      const endYmd = String(endDateParam).trim().slice(0, 10);
      const start = new Date(`${startYmd}T00:00:00+09:00`);
      const end = new Date(`${endYmd}T23:59:59.999+09:00`);
      if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        res.status(400).json({ success: false, error: "startDate 또는 endDate 형식이 올바르지 않습니다. (YYYY-MM-DD)" });
        return;
      }
      if (start > end) {
        res.status(400).json({ success: false, error: "시작일이 종료일보다 늦을 수 없습니다." });
        return;
      }
      afterUnix = Math.floor(start.getTime() / 1000);
      beforeUnix = Math.floor(end.getTime() / 1000);
      dateFromForDiagnostic = startYmd;
      dateToForDiagnostic = endYmd;
    } else {
      const now = new Date();
      beforeUnix = Math.floor(now.getTime() / 1000);
      const afterDate = new Date(now);
      const isBulkTarget = targetUsersParam === "all" || targetUsersParam === "admin";
      if (
        !isBulkTarget &&
        maxActivitiesParam != null &&
        maxActivitiesParam !== ""
      ) {
        maxActivitiesCap = Math.max(1, Math.min(200, parseInt(String(maxActivitiesParam), 10) || 30));
        const wm = Math.max(1, Math.min(12, parseInt(String(windowMonthsParam ?? "3"), 10) || 3));
        afterDate.setMonth(afterDate.getMonth() - wm);
      } else if (daysParam != null && daysParam !== "") {
        const days = Math.max(1, parseInt(daysParam, 10) || 10);
        afterDate.setDate(afterDate.getDate() - days);
      } else {
        const months = Math.min(6, Math.max(1, parseInt(monthsParam || "1", 10) || 1));
        afterDate.setMonth(afterDate.getMonth() - months);
      }
      afterUnix = Math.floor(afterDate.getTime() / 1000);
      dateFromForDiagnostic = new Date(afterUnix * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
      dateToForDiagnostic = new Date(beforeUnix * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
    }

    let totalProcessed = 0;
    let totalUpdated = 0;
    let totalCreated = 0;
    let totalRunProcessed = 0;
    let globalApiCallCount = 0;
    const processRunningActivityModule = require("./processRunningActivity");
    const userResults = [];

    for (const targetUid of userIdsToProcess) {
      if (globalApiCallCount >= STRAVA_API_CALL_LIMIT) {
        console.log("[manualStravaSyncWithMmp] API 한도 도달, 조기 종료");
        break;
      }
      try {
        const uid = targetUid;
        const userRef = db.collection("users").doc(uid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          console.warn("[manualStravaSyncWithMmp] 사용자 없음, 건너뜀:", uid);
          continue;
        }
    const userData = userSnap.data();
    const ftp = Number(userData.ftp) || 0;

    let accessToken = userData.strava_access_token || "";
    const tokenExpiresAt = Number(userData.strava_expires_at || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    try {
      if (!accessToken || tokenExpiresAt < nowSec + 300) {
        const tokenResult = await refreshStravaTokenForUser(db, uid);
        accessToken = tokenResult.accessToken;
      }
    } catch (e) {
      console.warn("[manualStravaSyncWithMmp] 토큰 갱신 실패, 건너뜀:", uid, e.message);
        const diagnosticBase = buildStravaFetchDiagnosticBase(userData, "manualStravaSyncWithMmp");
        await recordStravaActivityFetchDiagnostic(db, uid, {
          ...diagnosticBase,
          afterUnix,
          beforeUnix,
          dateFrom: dateFromForDiagnostic,
          dateTo: dateToForDiagnostic,
          status: 0,
          count: 0,
          pages: 0,
          error: `토큰 갱신 실패: ${e && e.message ? e.message : String(e)}`,
          hint: "Strava refresh_token이 만료·무효화되었거나 다른 동기화가 토큰을 회전시켰습니다. Strava 재연결 후 다시 실행해야 합니다.",
        });
        userResults.push({
          userId: uid,
          status: 0,
          activitiesFound: 0,
          processedCount: 0,
          updatedCount: 0,
          createdCount: 0,
          error: `토큰 갱신 실패: ${e && e.message ? e.message : String(e)}`,
          hint: "Strava 재연결 후 다시 실행해야 합니다.",
        });
      continue;
    }

    let apiCallCount = globalApiCallCount;
    const allActivities = [];
    let page = 1;
    let firstPageStatus = 0;
    const fetchActivitiesWithRetry = async (retriesLeft = 5) => {
      const actRes = await fetch(
        `https://www.strava.com/api/v3/athlete/activities?after=${afterUnix}&before=${beforeUnix}&per_page=200&page=${page}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (actRes.status === 429 && retriesLeft > 0) {
        await waitForStravaRateLimit(actRes);
        console.log(`[manualStravaSyncWithMmp] 429 재시도 (${retriesLeft}회 남음)`);
        return fetchActivitiesWithRetry(retriesLeft - 1);
      }
      return actRes;
    };
    while (apiCallCount < STRAVA_API_CALL_LIMIT) {
      if (page > 1) await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
      const actRes = await fetchActivitiesWithRetry();
      apiCallCount += 1;
      if (page === 1) firstPageStatus = actRes.status || 0;
      if (!actRes.ok) {
        const diagnosticBase = buildStravaFetchDiagnosticBase(userData, "manualStravaSyncWithMmp");
        await recordStravaActivityFetchDiagnostic(db, uid, {
          ...diagnosticBase,
          afterUnix,
          beforeUnix,
          dateFrom: dateFromForDiagnostic,
          dateTo: dateToForDiagnostic,
          status: actRes.status,
          count: allActivities.length,
          pages: page,
          error: `활동 조회 실패: ${actRes.status}`,
          hint: buildEmptyStravaFetchHint(diagnosticBase, allActivities.length, actRes.status),
        });
        throw new Error(`활동 조회 실패: ${actRes.status}`);
      }
      const pageActivities = await actRes.json().catch(() => []);
      if (page === 1) {
        console.log(`[manualStravaSyncWithMmp] userId=${uid} athlete_id=${userData.strava_athlete_id || "?"} 1st_page_activities=${Array.isArray(pageActivities) ? pageActivities.length : 0} status=${actRes.status}`);
      }
      if (!Array.isArray(pageActivities) || pageActivities.length === 0) break;
      allActivities.push(...pageActivities);
      if (maxActivitiesCap != null && allActivities.length >= maxActivitiesCap) break;
      if (pageActivities.length < 200) break;
      page += 1;
    }

    const activitiesToProcess =
      maxActivitiesCap != null ? allActivities.slice(0, maxActivitiesCap) : allActivities;
    if (maxActivitiesCap != null) {
      console.log(
        `[manualStravaSyncWithMmp] userId=${uid} maxActivitiesCap=${maxActivitiesCap} fetched=${allActivities.length} process=${activitiesToProcess.length}`
      );
    }
    const diagnosticBase = buildStravaFetchDiagnosticBase(userData, "manualStravaSyncWithMmp");
    const manualDiagnostic = {
      ...diagnosticBase,
      afterUnix,
      beforeUnix,
      dateFrom: dateFromForDiagnostic,
      dateTo: dateToForDiagnostic,
      status: firstPageStatus || 200,
      count: allActivities.length,
      pages: page,
      hint: buildEmptyStravaFetchHint(diagnosticBase, allActivities.length, firstPageStatus || 200),
    };
    if (allActivities.length === 0 && firstPageStatus === 200) {
      const athleteDiag = await fetchStravaAthleteProfileDiagnostic(accessToken);
      if (athleteDiag) {
        manualDiagnostic.tokenAthleteId = athleteDiag.athleteId;
        if (athleteDiag.athleteId != null && diagnosticBase.storedAthleteId != null) {
          manualDiagnostic.athleteIdMatches = Number(athleteDiag.athleteId) === Number(diagnosticBase.storedAthleteId);
          if (!manualDiagnostic.athleteIdMatches) {
            manualDiagnostic.hint = "토큰 소유 Strava athlete_id가 users 문서의 strava_athlete_id와 다릅니다. 다른 Strava 계정이 연결된 상태이므로 재연결이 필요합니다.";
          }
        }
        if (athleteDiag.error) manualDiagnostic.error = `athlete 진단 실패: ${athleteDiag.error}`;
      }
    }
    await recordStravaActivityFetchDiagnostic(db, uid, manualDiagnostic);
    if (activitiesToProcess.length === 0) {
      userResults.push({
        userId: uid,
        athleteId: userData.strava_athlete_id || null,
        status: firstPageStatus || 200,
        activitiesFound: allActivities.length,
        processedCount: 0,
        updatedCount: 0,
        createdCount: 0,
        hint: manualDiagnostic.hint || "",
      });
    }

    const logsRef = db.collection("users").doc(uid).collection("logs");
    const stelvioDates = await getStelvioLogDates(db, uid);
    const stelvioDateStravaTssAccumulator = new Map();
    const dateOnlyStravaTss = new Map();
    let processedCount = 0;
    let updatedCount = 0;
    let createdCount = 0;
    let runProcessedCount = 0;
    let userTss = 0;

    for (const act of activitiesToProcess) {
      if (apiCallCount >= STRAVA_API_CALL_LIMIT) break;
      const actId = String(act.id);
      let logDocRef = logsRef.doc(actId);
      let logSnap = await logDocRef.get();
      if (!logSnap.exists) {
        const qSnap = await logsRef.where("activity_id", "==", actId).limit(1).get();
        if (!qSnap.empty) {
          logDocRef = qSnap.docs[0].ref;
          logSnap = qSnap.docs[0];
        }
      }
      let exists = logSnap.exists;
      if (!exists) {
        exists = await stravaLogRead.hasStravaActivityLog(db, uid, actId, {
          supabaseDualWriteServer,
        });
      }

      if (exists) {
        const existingData = logSnap.exists ? logSnap.data() : {};
        const powerFields = ['max_1min_watts', 'max_5min_watts', 'max_10min_watts', 'max_20min_watts', 'max_30min_watts', 'max_40min_watts', 'max_60min_watts', 'max_watts'];
        const hrFields = ['max_hr_5sec', 'max_hr_1min', 'max_hr_5min', 'max_hr_10min', 'max_hr_20min', 'max_hr_40min', 'max_hr_60min', 'max_hr'];
        const needsMmp = powerFields.some((f) => isEmptyMmpValue(existingData[f]));
        const needsHrPeaks = hrFields.some((f) => isEmptyMmpValue(existingData[f]));
        const needsTimeInZones = forceRecalcTimeInZones || !existingData.time_in_zones || !existingData.time_in_zones.power;
        const needsWeight = existingData.weight == null;
        const needsActivityType = !String(existingData.activity_type || "").trim();
        const needsRouteProfile = stravaLogNeedsRouteProfile(existingData);
        if (needsMmp || needsHrPeaks || needsTimeInZones || needsWeight || needsActivityType || needsRouteProfile) {
          if (apiCallCount >= STRAVA_API_CALL_LIMIT) break;
          const updateData = {};
          if (needsActivityType) {
            const at = String(act.sport_type || act.type || "").trim() || null;
            if (at) updateData.activity_type = at;
          }
          await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
          const streamsRes = await fetchStravaStreams(accessToken, actId);
          apiCallCount += 1;
          Object.assign(updateData, withStravaMaxSpeed(computeSpeedPeaksFromStreams(streamsRes, existingData.activity_type || act.sport_type || act.type, act.trainer, stravaActivityHasGps(act)), act));
          const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
            ? Number(userData.weight ?? userData.weightKg)
            : null;
          if (needsWeight && userWeight != null) updateData.weight = userWeight;
          const rawWatts = streamsRes.success && Array.isArray(streamsRes.watts) ? streamsRes.watts : null;
          const wattsArray = rawWatts && rawWatts.length > 0 ? smoothPowerSpikes(rawWatts) : null;
          console.log(`[manualStravaSyncWithMmp] [Activity ID: ${actId}] Watts Array Length:`, wattsArray?.length || 0);
          if (wattsArray && wattsArray.length > 0) {
            updateData.max_1min_watts = calculateMaxAveragePower(wattsArray, 60);
            updateData.max_5min_watts = calculateMaxAveragePower(wattsArray, 300);
            updateData.max_10min_watts = calculateMaxAveragePower(wattsArray, 600);
            updateData.max_20min_watts = calculateMaxAveragePower(wattsArray, 1200);
            updateData.max_30min_watts = calculateMaxAveragePower(wattsArray, 1800);
            updateData.max_40min_watts = calculateMaxAveragePower(wattsArray, 2400);
            updateData.max_60min_watts = calculateMaxAveragePower(wattsArray, 3600);
            const streamMaxW = calculateMaxWattsFromPowerStream(wattsArray);
            if (streamMaxW != null) updateData.max_watts = streamMaxW;
            else if (act.max_watts != null) updateData.max_watts = Number(act.max_watts);
            console.log(`[manualStravaSyncWithMmp] [Activity ID: ${actId}] Calculated MMP: 1m=${updateData.max_1min_watts}, 5m=${updateData.max_5min_watts}, 10m=${updateData.max_10min_watts}, 20m=${updateData.max_20min_watts}, 30m=${updateData.max_30min_watts}, 40m=${updateData.max_40min_watts}, 60m=${updateData.max_60min_watts}, max=${updateData.max_watts || "?"}`);
          }
          const hrPeaks = streamsRes.success && Array.isArray(streamsRes.heartrate) && streamsRes.heartrate.length > 0 ? calculateMaxHeartRatePeaks(streamsRes.heartrate) : null;
          if (hrPeaks) {
            if (hrPeaks.max_hr_5sec != null) updateData.max_hr_5sec = hrPeaks.max_hr_5sec;
            if (hrPeaks.max_hr_1min != null) updateData.max_hr_1min = hrPeaks.max_hr_1min;
            if (hrPeaks.max_hr_5min != null) updateData.max_hr_5min = hrPeaks.max_hr_5min;
            if (hrPeaks.max_hr_10min != null) updateData.max_hr_10min = hrPeaks.max_hr_10min;
            if (hrPeaks.max_hr_20min != null) updateData.max_hr_20min = hrPeaks.max_hr_20min;
            if (hrPeaks.max_hr_40min != null) updateData.max_hr_40min = hrPeaks.max_hr_40min;
            if (hrPeaks.max_hr_60min != null) updateData.max_hr_60min = hrPeaks.max_hr_60min;
            if (hrPeaks.max_hr != null) updateData.max_hr = hrPeaks.max_hr;
            capHrPeaksMonotonicOnPartialUpdate(updateData, existingData);
          }
          if (streamsRes.success && (streamsRes.watts?.length > 0 || streamsRes.heartrate?.length > 0)) {
            const effectiveFtp = getFTPWithFallback(userData, streamsRes.watts || []);
            const timeInZones = await calculateZoneTimesFromStreams({
              wattsArray: streamsRes.watts || [],
              hrArray: streamsRes.heartrate || [],
              ftp: effectiveFtp,
              userId: uid,
              db,
              dateStr: existingData.date || "",
            });
            updateData.time_in_zones = timeInZones;
          }
          if (needsRouteProfile) {
            let detailAct = act;
            if (apiCallCount < STRAVA_API_CALL_LIMIT) {
              await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
              const detailResUp = await fetchStravaActivityDetail(accessToken, actId);
              apiCallCount += 1;
              if (detailResUp.success && detailResUp.activity) detailAct = detailResUp.activity;
            }
            const routeUp = buildStravaRouteProfileFields(detailAct, streamsRes);
            if (routeUp) {
              if (routeUp.summary_polyline) updateData.summary_polyline = routeUp.summary_polyline;
              if (routeUp.elevation_profile) updateData.elevation_profile = routeUp.elevation_profile;
              updateData.route_profile_updated_at = routeUp.route_profile_updated_at;
            }
          }
          if (Object.keys(updateData).length > 0) {
            const mergedLog = { ...existingData, ...updateData };
            await stravaDualWrite.dualWriteStravaActivityLog(
              admin,
              uid,
              actId,
              mergedLog,
              function () {
                if (logSnap.exists) {
                  return logDocRef.update(updateData);
                }
                return logDocRef.set(mergedLog, { merge: true });
              }
            );
            updatedCount += 1;
          } else if (logSnap.exists) {
            await ensureExistingStravaLogMirroredToSupabase(
              uid,
              actId,
              existingData,
              "manualStravaSyncWithMmp"
            );
          } else {
            await ensureExistingStravaLogMirroredToSupabase(
              uid,
              actId,
              Object.assign({ activity_id: actId, source: "strava" }, existingData),
              "manualStravaSyncWithMmp"
            );
          }
          processedCount += 1;
        }
      } else {
        if (apiCallCount >= STRAVA_API_CALL_LIMIT - 1) break;
        await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
        const detailRes = await fetchStravaActivityDetail(accessToken, actId);
        apiCallCount += 1;
        if (!detailRes.success || !detailRes.activity) {
          await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
          continue;
        }
        const activity = detailRes.activity;

        // Run/VirtualRun/TrailRun → 기존 러닝 파이프라인 재사용 (웹훅·벌크동기화와 동일 경로)
        if (processRunningActivityModule.isRunningStravaActivityType(activity.type, activity.sport_type)) {
          const ownerId = Number(userData.strava_athlete_id);
          if (ownerId) {
            try {
              await processRunningActivityModule.processRunningActivity(db, ownerId, actId, activity);
              runProcessedCount += 1;
              console.log(`[manualStravaSyncWithMmp] RUN 활동 저장 완료: uid=${uid} actId=${actId} activity_type=${activity.type}`);
            } catch (runErr) {
              console.warn(`[manualStravaSyncWithMmp] RUN ingest failed: uid=${uid} actId=${actId}`, runErr && runErr.message ? runErr.message : runErr);
              const runYmd = rankingDayRollup.normalizeLogDateToSeoulYmd(activity.start_date_local || activity.start_date);
              await stravaSyncRetry.markStravaSyncRetryPending(db, uid, {
                dateFrom: runYmd,
                dateTo: runYmd,
                reason: "run_ingest_failed",
                status: (runErr && runErr.status) || 500,
                activityId: actId,
              });
            }
          }
          await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
          continue;
        }

        await new Promise((r) => setTimeout(r, STRAVA_CALL_DELAY_MS));
        const streamsRes = await fetchStravaStreams(accessToken, actId);
        apiCallCount += 1;
        const mapped = mapStravaActivityToLogSchema(activity, uid, ftp, userData.weight ?? userData.weightKg);
        const rawWatts = streamsRes.success && Array.isArray(streamsRes.watts) ? streamsRes.watts : null;
        const wattsArray = rawWatts && rawWatts.length > 0 ? smoothPowerSpikes(rawWatts) : null;
        console.log(`[manualStravaSyncWithMmp] [Activity ID: ${actId}] Watts Array Length:`, wattsArray?.length || 0);
        let max1minWatts = null;
        let max5minWatts = null;
        let max10minWatts = null;
        let max20minWatts = null;
        let max30minWatts = null;
        let max40minWatts = null;
        let max60minWatts = null;
        let maxWattsFromStream = null;
        if (wattsArray && wattsArray.length > 0) {
          max1minWatts = calculateMaxAveragePower(wattsArray, 60);
          max5minWatts = calculateMaxAveragePower(wattsArray, 300);
          max10minWatts = calculateMaxAveragePower(wattsArray, 600);
          max20minWatts = calculateMaxAveragePower(wattsArray, 1200);
          max30minWatts = calculateMaxAveragePower(wattsArray, 1800);
          max40minWatts = calculateMaxAveragePower(wattsArray, 2400);
          max60minWatts = calculateMaxAveragePower(wattsArray, 3600);
          maxWattsFromStream = calculateMaxWattsFromPowerStream(wattsArray);
          console.log(`[manualStravaSyncWithMmp] [Activity ID: ${actId}] Calculated MMP: 1m=${max1minWatts}, 5m=${max5minWatts}, 10m=${max10minWatts}, 20m=${max20minWatts}, 30m=${max30minWatts}, 40m=${max40minWatts}, 60m=${max60minWatts}, max=${maxWattsFromStream}`);
        }
        const hrPeaks = streamsRes.success && Array.isArray(streamsRes.heartrate) && streamsRes.heartrate.length > 0 ? calculateMaxHeartRatePeaks(streamsRes.heartrate) : null;
        let timeInZones = mapped.time_in_zones;
        if (streamsRes.success && (streamsRes.watts?.length > 0 || streamsRes.heartrate?.length > 0)) {
          const effectiveFtp = getFTPWithFallback(userData, streamsRes.watts || []);
          timeInZones = await calculateZoneTimesFromStreams({
            wattsArray: streamsRes.watts || [],
            hrArray: streamsRes.heartrate || [],
            ftp: effectiveFtp,
            userId: uid,
            db,
            dateStr: mapped.date || "",
          });
        }
        const tssAppliedAt = new Date().toISOString();
        const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
          ? Number(userData.weight ?? userData.weightKg)
          : null;
        const logDoc = {
          activity_id: mapped.activity_id,
          user_id: mapped.user_id,
          source: mapped.source,
          activity_type: mapped.activity_type ?? null,
          date: mapped.date,
          title: mapped.title,
          distance_km: mapped.distance_km,
          duration_sec: mapped.duration_sec,
          time: mapped.time,
          avg_cadence: mapped.avg_cadence,
          avg_hr: mapped.avg_hr,
          max_hr: mapped.max_hr,
          avg_watts: mapped.avg_watts,
          max_watts: maxWattsFromStream ?? mapped.max_watts,
          weighted_watts: mapped.weighted_watts,
          kilojoules: mapped.kilojoules,
          calories: mapped.calories ?? null,
          elevation_gain: mapped.elevation_gain,
          avg_speed_kmh: mapped.avg_speed_kmh ?? null,
          left_right_balance: mapped.left_right_balance ?? null,
          pedal_smoothness_left: mapped.pedal_smoothness_left ?? null,
          pedal_smoothness_right: mapped.pedal_smoothness_right ?? null,
          torque_effectiveness_left: mapped.torque_effectiveness_left ?? null,
          torque_effectiveness_right: mapped.torque_effectiveness_right ?? null,
          rpe: mapped.rpe,
          ftp_at_time: mapped.ftp_at_time,
          if: mapped.if,
          tss: mapped.tss,
          efficiency_factor: mapped.efficiency_factor,
          time_in_zones: timeInZones,
          earned_points: mapped.earned_points,
          workout_id: mapped.workout_id,
          tss_applied: true,
          tss_applied_at: tssAppliedAt,
          created_at: mapped.created_at,
          max_1min_watts: max1minWatts,
          max_5min_watts: max5minWatts,
          max_10min_watts: max10minWatts,
          max_20min_watts: max20minWatts,
          max_30min_watts: max30minWatts,
          max_40min_watts: max40minWatts,
          max_60min_watts: max60minWatts,
        };
        Object.assign(logDoc, withStravaMaxSpeed(computeSpeedPeaksFromStreams(streamsRes, mapped.activity_type, activity && activity.trainer, stravaActivityHasGps(activity)), activity));
        if (userWeight != null && userWeight > 0) {
          sanitizePeakPowerWattsOnRow(logDoc, userWeight);
        }
        if (hrPeaks) {
          if (hrPeaks.max_hr_5sec != null) logDoc.max_hr_5sec = hrPeaks.max_hr_5sec;
          if (hrPeaks.max_hr_1min != null) logDoc.max_hr_1min = hrPeaks.max_hr_1min;
          if (hrPeaks.max_hr_5min != null) logDoc.max_hr_5min = hrPeaks.max_hr_5min;
          if (hrPeaks.max_hr_10min != null) logDoc.max_hr_10min = hrPeaks.max_hr_10min;
          if (hrPeaks.max_hr_20min != null) logDoc.max_hr_20min = hrPeaks.max_hr_20min;
          if (hrPeaks.max_hr_40min != null) logDoc.max_hr_40min = hrPeaks.max_hr_40min;
          if (hrPeaks.max_hr_60min != null) logDoc.max_hr_60min = hrPeaks.max_hr_60min;
          if (hrPeaks.max_hr != null) logDoc.max_hr = hrPeaks.max_hr;
          capHrPeaksMonotonicOnRow(logDoc);
        }
        if (userWeight != null) logDoc.weight = userWeight;
        const routeProfileManual = buildStravaRouteProfileFields(activity, streamsRes);
        if (routeProfileManual) {
          if (routeProfileManual.summary_polyline) logDoc.summary_polyline = routeProfileManual.summary_polyline;
          if (routeProfileManual.elevation_profile) logDoc.elevation_profile = routeProfileManual.elevation_profile;
          logDoc.route_profile_updated_at = routeProfileManual.route_profile_updated_at;
        }
        // Swim/Walk/WeightTraining 등 비라이딩 활동은 저장하지 않음 (Run/VirtualRun/TrailRun은 위에서 이미 처리됨)
        if (!isCyclingForMmp(mapped)) {
          console.log(`[manualStravaSyncWithMmp] 비라이딩 활동 저장 제외: uid=${uid} actId=${actId} activity_type=${mapped.activity_type}`);
          continue;
        }
        await stravaDualWrite.dualWriteStravaActivityLog(
          admin,
          uid,
          actId,
          logDoc,
          () => logDocRef.set(logDoc, { merge: true })
        );
        createdCount += 1;
        processedCount += 1;
        const dateStr = mapped.date || "";
        const activityTss = mapped.tss || 0;
        const distanceKm = mapped.distance_km || 0;
        if (isCyclingForMmp(mapped) && activityTss > 0 && distanceKm !== 0) {
          if (stelvioDates.has(dateStr)) {
            const prev = stelvioDateStravaTssAccumulator.get(dateStr) || 0;
            stelvioDateStravaTssAccumulator.set(dateStr, prev + activityTss);
          } else {
            const prev = dateOnlyStravaTss.get(dateStr) || 0;
            dateOnlyStravaTss.set(dateStr, prev + activityTss);
          }
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    for (const [dateStr, tss] of dateOnlyStravaTss) {
      if (tss < TSS_PER_DAY_CHEAT_THRESHOLD) userTss += tss;
    }
    for (const [dateStr, stravaSum] of stelvioDateStravaTssAccumulator) {
      const stelvioPoints = await getStelvioPointsForDate(db, uid, dateStr);
      const dayTotal = stelvioPoints + (stravaSum || 0);
      if (dayTotal >= TSS_PER_DAY_CHEAT_THRESHOLD) continue; // 1일 500+ TSS 치팅: 포인트 적립 제외
      const diff = Math.max(0, (stravaSum || 0) - (stelvioPoints || 0));
      if (diff > 0) userTss += diff;
    }
    if (userTss > 0) {
      try {
        await updateUserMileageInFirestore(db, uid, userTss);
      } catch (e) {
        console.warn("[manualStravaSyncWithMmp] 포인트 업데이트 실패:", e.message);
      }
    }

    const datesToMerge = new Set();
    for (const act of activitiesToProcess) {
      const rawStart = act.start_date_local || act.start_date || "";
      const ds = rawStart ? String(rawStart).slice(0, 10) : "";
      if (ds) datesToMerge.add(ds);
    }
    if (dateFromForDiagnostic && dateToForDiagnostic) {
      let dCur = new Date(`${dateFromForDiagnostic}T12:00:00+09:00`);
      const dEnd = new Date(`${dateToForDiagnostic}T12:00:00+09:00`);
      while (dCur <= dEnd) {
        datesToMerge.add(dCur.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" }));
        dCur.setDate(dCur.getDate() + 1);
      }
    }
    const dailyMergeResults = [];
    for (const mergeDate of datesToMerge) {
      try {
        const daySnap = await logsRef.where("date", "==", mergeDate).where("source", "==", "strava").get();
        const mergeRes = await stravaRouteMerge.saveMergedDailyRouteProfile(
          db,
          uid,
          mergeDate,
          daySnap.docs.map((doc) => doc.data() || {})
        );
        dailyMergeResults.push({ date: mergeDate, ...mergeRes });
      } catch (mergeErr) {
        console.warn("[manualStravaSyncWithMmp] daily merge", mergeDate, mergeErr.message);
      }
    }

    globalApiCallCount = apiCallCount;
    totalProcessed += processedCount;
    totalUpdated += updatedCount;
    totalCreated += createdCount;
    totalRunProcessed += runProcessedCount;
    if (activitiesToProcess.length > 0) {
      userResults.push({
        userId: uid,
        athleteId: userData.strava_athlete_id || null,
        status: firstPageStatus || 200,
        activitiesFound: allActivities.length,
        activitiesProcessed: activitiesToProcess.length,
        processedCount,
        updatedCount,
        createdCount,
        runProcessedCount,
        dailyRouteMerges: dailyMergeResults,
      });
    }
    } catch (userErr) {
      console.warn("[manualStravaSyncWithMmp] 사용자 처리 실패:", targetUid, userErr.message);
      userResults.push({
        userId: targetUid,
        status: 0,
        activitiesFound: 0,
        processedCount: 0,
        updatedCount: 0,
        createdCount: 0,
        error: userErr && userErr.message ? userErr.message : String(userErr),
      });
    }
    }

    const hasMore = globalApiCallCount >= STRAVA_API_CALL_LIMIT;
    res.status(200).json({
      success: true,
      processedCount: totalProcessed,
      updatedCount: totalUpdated,
      createdCount: totalCreated,
      runProcessedCount: totalRunProcessed,
      hasMore,
      apiCallCount: globalApiCallCount,
      userResults,
    });
    } catch (err) {
      console.error("[manualStravaSyncWithMmp] 오류:", err);
      res.status(500).json({ success: false, error: err.message || "동기화 중 오류가 발생했습니다." });
    }
  }
);

/** 스케줄 실행 시 1000명 대비: 인원 > 100이면 청크 URL로 팬아웃, 아니면 in-process 병렬 처리 */
async function runStravaSyncWithFanOut(db, range, logPrefix, getChunkUrl) {
  // dead-letter(재연결 필요 확정) 사용자는 청크 예산 낭비 방지를 위해 제외
  const userIds = await stravaConnectionReader.listStravaConnectedFirebaseUidsExcludingDeadLetter(db);
  if (userIds.length === 0) {
    console.log(`${logPrefix} Strava 연결 사용자 없음`);
    return;
  }
  if (userIds.length > STRAVA_FULL_SCAN_MAX_USERS) {
    console.warn(
      `${logPrefix} 연동 ${userIds.length}명 > 안전 상한 ${STRAVA_FULL_SCAN_MAX_USERS}명 — Strava 일일 한도(1000/day) 초과가 확정적이라 건너뜀. 회전 갭 스캔(stravaRotatingGapScanSchedule)이 지속 커버.`
    );
    return;
  }
  if (userIds.length <= STRAVA_SYNC_CHUNK_THRESHOLD) {
    await runStravaSyncForRange(db, range, logPrefix, null);
    return;
  }
  const chunkUrl = typeof getChunkUrl === "function" ? await getChunkUrl() : null;
  if (!chunkUrl) {
    console.warn(`${logPrefix} 청크 URL 미설정(appConfig/sync.runStravaSyncChunkUrl), in-process로 진행 (${userIds.length}명)`);
    await runStravaSyncForRange(db, range, logPrefix, null);
    return;
  }
  const chunks = [];
  for (let i = 0; i < userIds.length; i += STRAVA_SYNC_CHUNK_SIZE) {
    chunks.push(userIds.slice(i, i + STRAVA_SYNC_CHUNK_SIZE));
  }
  const { dateFrom, dateTo, afterUnix, beforeUnix } = range;
  const failed = [];
  for (let ci = 0; ci < chunks.length; ci++) {
    const userIdsChunk = chunks[ci];
    try {
      const res = await fetch(chunkUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Secret": INTERNAL_SYNC_SECRET,
        },
        body: JSON.stringify({
          startStr: dateFrom,
          endStr: dateTo,
          dateFrom,
          dateTo,
          userIds: userIdsChunk,
        }),
      });
      if (!res.ok) failed.push(res.status);
    } catch (fetchErr) {
      failed.push(fetchErr && fetchErr.message ? fetchErr.message : "fetch_error");
    }
    if (ci < chunks.length - 1) {
      await new Promise((r) => setTimeout(r, stravaSyncRetry.STRAVA_CHUNK_FANOUT_DELAY_MS));
    }
  }
  if (failed.length) {
    console.warn(`${logPrefix} 청크 실패 ${failed.length}/${chunks.length}`, failed);
  }
  console.log(`${logPrefix} 팬아웃 완료(순차)`, { chunks: chunks.length, totalUsers: userIds.length });
}

/**
 * 매일 00:10(Asia/Seoul) 갭 탐지형 Strava 동기화.
 * - A: strava_sync_retry_pending
 * - B: strava_webhook_retries 큐
 * - C: 어제~오늘 API 페이지네이션 vs Supabase diff → 사이클(rides)·Run(activities) 누락 ingest
 * (구 02:00 전체 스캔 runStravaSyncWithFanOut 대체)
 */
const stravaSyncScheduleOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "10 0 * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 1800,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  stravaSyncScheduleOptions.secrets = stravaSyncScheduleOptions.secrets || [];
  if (!stravaSyncScheduleOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaSyncScheduleOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}

async function runStravaGapDetectPreviousDayJob(db, logPrefix) {
  const yesterday = getYesterdayAfterBefore();
  const today = getTodayAfterBefore();
  const range = stravaSyncRetry.ymdRangeToUnix({
    dateFrom: yesterday.dateFrom,
    dateTo: today.dateTo,
  });
  return stravaGapDetect.runGapDetectSyncJob(
    db,
    range,
    {
      refreshStravaTokenForUser,
      fetchStravaActivitiesPage,
      processStravaActivity,
      processOneUserStravaSync,
      supabaseDualWriteServer,
    },
    logPrefix || "[stravaSyncPreviousDay]",
    { includeGapScanAllUsers: true }
  );
}

// [스케줄 해제 2026-07] 새벽 전체 갭 스캔(00:10) — 전체 사용자 스캔은 Strava 레이트리밋(1000/day)·함수 타임아웃으로
// 확장 불가하여 스케줄 해제. 웹훅 실패 복구는 stravaSyncRetrySchedule의 타겟 드레인(runStravaGapDetectTargetedJob)이 대체.
// 필요 시 runStravaGapDetectPreviousDayJob(db)로 수동 실행 가능.
// exports.stravaSyncPreviousDay = onSchedule(
//   stravaSyncScheduleOptions,
//   async () => {
//     const db = admin.firestore();
//     await runStravaGapDetectPreviousDayJob(db, "[stravaSyncPreviousDay]");
//   }
// );

/**
 * 당일(서울) Strava 갭 탐지 — 웹훅·새벽 배치 누락 보완.
 * 점심·저녁에 당일 활동이 이미 올라온 뒤 누락분만 processStravaActivity.
 */
const stravaSyncTodayGapOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "0 12,20 * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 1800,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  stravaSyncTodayGapOptions.secrets = stravaSyncTodayGapOptions.secrets || [];
  if (!stravaSyncTodayGapOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaSyncTodayGapOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
async function runStravaGapDetectTodayJob(db, logPrefix) {
  const today = getTodayAfterBefore();
  const range = stravaSyncRetry.ymdRangeToUnix({
    dateFrom: today.dateFrom,
    dateTo: today.dateTo,
  });
  return stravaGapDetect.runGapDetectSyncJob(
    db,
    range,
    {
      refreshStravaTokenForUser,
      fetchStravaActivitiesPage,
      processStravaActivity,
      processOneUserStravaSync,
      supabaseDualWriteServer,
    },
    logPrefix || "[stravaSyncTodayGap]",
    { includeGapScanAllUsers: true }
  );
}
// [스케줄 해제 2026-07] 당일 전체 갭 스캔(12:00,20:00) — 위 새벽 배치와 동일 사유로 스케줄 해제.
// 웹훅 실패 복구는 stravaSyncRetrySchedule의 타겟 드레인(runStravaGapDetectTargetedJob)이 대체.
// 필요 시 runStravaGapDetectTodayJob(db)로 수동 실행 가능.
// exports.stravaSyncTodayGap = onSchedule(
//   stravaSyncTodayGapOptions,
//   async () => {
//     const db = admin.firestore();
//     await runStravaGapDetectTodayJob(db, "[stravaSyncTodayGap]");
//   }
// );

/**
 * 일요일 19시(Asia/Seoul)에 당일(일요일) Strava 로그 수집. 1000명 대비 청크 팬아웃.
 * [스케줄 정지 2026-09-07] 앱 공유 레이트리밋(429) — Cloud Scheduler PAUSED.
 */
const stravaSyncSundayOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "0 19 * * 0",
  timeZone: "Asia/Seoul",
  // 청크 팬아웃 사이 45초 지연(Strava rate-limit 페이싱) × 청크 수가 늘면서 540초로는
  // 부족해져 5주 연속 타임아웃 실패 — Cloud Scheduler HTTP 최대치인 1800초로 상향.
  timeoutSeconds: 1800,
});
if (STRAVA_CLIENT_SECRET) {
  stravaSyncSundayOptions.secrets = stravaSyncSundayOptions.secrets || [];
  if (!stravaSyncSundayOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaSyncSundayOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
// exports.stravaSyncSunday = onSchedule(
//   stravaSyncSundayOptions,
//   async (event) => {
//     const db = admin.firestore();
//     const range = getTodayAfterBefore();
//     const getChunkUrl = async () => {
//       const cfg = await appConfigCache.getAppConfigDocCached(admin, "sync");
//       return cfg ? cfg.runStravaSyncChunkUrl || null : null;
//     };
//     await runStravaSyncWithFanOut(db, range, "[stravaSyncSunday]", getChunkUrl);
//   }
// );

/**
 * 수동/긴급: Asia/Seoul 기준 오늘(00:00~23:59) Strava 로그 재수집.
 * 새벽 배치·웹훅 누락 보완 시 사용. stravaSyncSunday와 동일한 기간 로직 및 청크 팬아웃.
 * 인증: X-Internal-Secret(STELVIO 내부, runStravaSyncChunk 동일) 또는 관리자(grade=1) Firebase Bearer.
 */
const manualStravaSyncTodaySeoulOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: false,
  // stravaSyncSunday와 동일한 runStravaSyncWithFanOut 사용 — 540초로는 청크가 많을 때 부족
  timeoutSeconds: 1800,
});
if (STRAVA_CLIENT_SECRET) {
  manualStravaSyncTodaySeoulOptions.secrets =
    manualStravaSyncTodaySeoulOptions.secrets || [];
  if (!manualStravaSyncTodaySeoulOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    manualStravaSyncTodaySeoulOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
/**
 * 기존 Strava 로그에 summary_polyline·고도 프로파일 백필 (수동·오늘 일지용)
 * POST { date?: "YYYY-MM-DD", userId?: "firebaseUid" } — userId 생략 시 grade=1 관리자 본인만
 */
async function backfillStravaRouteProfileForUserDate(db, userId, dateStr) {
  const userSnap = await db.collection("users").doc(userId).get();
  if (!userSnap.exists) return { updated: 0, skipped: 0, errors: ["user not found"] };
  const userData = userSnap.data() || {};
  let accessToken = userData.strava_access_token || "";
  const tokenExpiresAt = Number(userData.strava_expires_at || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!accessToken || tokenExpiresAt < nowSec + 300) {
    const tokenResult = await refreshStravaTokenForUser(db, userId);
    accessToken = tokenResult.accessToken;
  }
  const logsRef = db.collection("users").doc(userId).collection("logs");
  const snap = await logsRef.where("date", "==", dateStr).where("source", "==", "strava").get();
  let updated = 0;
  let skipped = 0;
  const errors = [];
  for (const doc of snap.docs) {
    const d = doc.data() || {};
    const actId = String(d.activity_id || doc.id || "");
    if (!actId) {
      skipped++;
      continue;
    }
    if (!stravaLogNeedsRouteProfile(d)) {
      skipped++;
      continue;
    }
    try {
      const [detailRes, streamsRes] = await Promise.all([
        fetchStravaActivityDetail(accessToken, actId),
        fetchStravaStreams(accessToken, actId),
      ]);
      if (!detailRes.success || !detailRes.activity) {
        errors.push(`${actId}: detail fail`);
        continue;
      }
      const routeUp = buildStravaRouteProfileFields(detailRes.activity, streamsRes);
      if (!routeUp) {
        skipped++;
        continue;
      }
      const updateData = {};
      if (routeUp.summary_polyline) updateData.summary_polyline = routeUp.summary_polyline;
      if (routeUp.elevation_profile) updateData.elevation_profile = routeUp.elevation_profile;
      updateData.route_profile_updated_at = routeUp.route_profile_updated_at;
      const mergedLog = { ...d, ...updateData };
      await stravaDualWrite.dualWriteStravaActivityLog(
        admin,
        userId,
        actId,
        mergedLog,
        () => doc.ref.update(updateData)
      );
      updated++;
    } catch (e) {
      errors.push(`${actId}: ${e && e.message ? e.message : String(e)}`);
    }
  }
  let dailyRouteMerge = { saved: false, reason: "no_logs" };
  try {
    const afterSnap = await logsRef.where("date", "==", dateStr).where("source", "==", "strava").get();
    dailyRouteMerge = await stravaRouteMerge.saveMergedDailyRouteProfile(
      db,
      userId,
      dateStr,
      afterSnap.docs.map((doc) => doc.data() || {})
    );
  } catch (mergeErr) {
    console.warn("[backfillStravaRouteProfileForUserDate] daily merge save:", mergeErr.message);
    dailyRouteMerge = { saved: false, error: mergeErr.message };
  }
  return { updated, skipped, errors, dailyRouteMerge };
}

const backfillStravaRouteProfileOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 540,
});
if (STRAVA_CLIENT_SECRET) {
  backfillStravaRouteProfileOptions.secrets =
    backfillStravaRouteProfileOptions.secrets || [];
  if (!backfillStravaRouteProfileOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    backfillStravaRouteProfileOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
exports.backfillStravaRouteProfileForDate = onRequest(
  backfillStravaRouteProfileOptions,
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST only" });
      return;
    }
    try {
      const db = admin.firestore();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
      const dateStr = String(body.date || req.query.date || todayStr).slice(0, 10);
      let targetUid = body.userId ? String(body.userId).trim() : "";
      const rawSecret =
        req.headers["x-internal-secret"] ||
        req.headers["X-Internal-Secret"] ||
        req.query.secret;
      if (!targetUid) {
        if (rawSecret === INTERNAL_SYNC_SECRET) {
          res.status(400).json({ success: false, error: "userId required with internal secret" });
          return;
        }
        const callerUid = await getUidFromRequest(req, res);
        if (!callerUid) return;
        targetUid = callerUid;
      } else if (rawSecret !== INTERNAL_SYNC_SECRET) {
        const callerUid = await getUidFromRequest(req, res);
        if (!callerUid) return;
        const grade = await getCachedCallerGrade(db, callerUid);
        if (grade !== "1" && callerUid !== targetUid) {
          res.status(403).json({ success: false, error: "권한 없음" });
          return;
        }
      }
      const result = await backfillStravaRouteProfileForUserDate(db, targetUid, dateStr);
      res.status(200).json({ success: true, date: dateStr, userId: targetUid, ...result });
    } catch (err) {
      console.error("[backfillStravaRouteProfileForDate]", err);
      res.status(500).json({
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

/**
 * 429 등으로 실패한 Strava 동기화 재수집 (저동시성 순차).
 * POST body/query: dateFrom, dateTo (YYYY-MM-DD, 기본=오늘 서울)
 * 인증: X-Internal-Secret 또는 관리자(grade=1) Bearer
 */
const stravaSync429RetryOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: false,
  timeoutSeconds: 3600,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  stravaSync429RetryOptions.secrets = stravaSync429RetryOptions.secrets || [];
  if (!stravaSync429RetryOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaSync429RetryOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}

async function runStravaSyncRetryJob(db, dateFrom, dateTo, logPrefix) {
  const range = stravaSyncRetry.ymdRangeToUnix({ dateFrom, dateTo });
  const userIds = await stravaSyncRetry.listUsersNeedingStravaSyncRetry(db, {
    dateFrom: range.dateFrom,
    dateTo: range.dateTo,
    maxUsers: 500,
  });
  if (userIds.length === 0) {
    console.log(`${logPrefix} 재시도 대상 없음`, range);
    return { userIds: [], ok: 0, fail: 0, total: 0, results: [] };
  }
  return stravaSyncRetry.runStravaSyncRetrySequential(
    db,
    range,
    userIds,
    logPrefix,
    processOneUserStravaSync,
    processStravaActivity
  );
}

/**
 * 타겟 갭 드레인 — 전체 사용자 스캔 없이 A_pending + B_webhook 미완료 큐만 처리.
 * includeGapScanAllUsers:false → 처리량 O(실패건수).
 * todayOnly(기본 true for hourly): 과거 pending 스킵, Asia/Seoul 당일 수신 미완료만.
 */
async function runStravaGapDetectTargetedJob(db, logPrefix, options = {}) {
  const today = getTodayAfterBefore();
  const todayOnly = options.todayOnly !== false;
  const todayYmd = String(options.todayYmd || today.dateFrom).slice(0, 10);
  // 당일 모드: 수집/갭 판정 구간도 오늘만. 그 외(수동 등)는 어제~오늘 유지 가능.
  const range = todayOnly
    ? stravaSyncRetry.ymdRangeToUnix({ dateFrom: todayYmd, dateTo: todayYmd })
    : stravaSyncRetry.ymdRangeToUnix({
        dateFrom: getYesterdayAfterBefore().dateFrom,
        dateTo: today.dateTo,
      });
  const hourlyDefaults = {
    includeGapScanAllUsers: false,
    retryableOnly: true,
    todayOnly: true,
    todayYmd,
    maxUsers: Number(options.maxUsers) > 0 ? Number(options.maxUsers) : 20,
    concurrency: Number(options.concurrency) > 0 ? Number(options.concurrency) : 1,
    abortAfter429: Number(options.abortAfter429) > 0 ? Number(options.abortAfter429) : 3,
    skip429SecondPass: options.skip429SecondPass !== false,
  };
  return stravaGapDetect.runGapDetectSyncJob(
    db,
    range,
    {
      refreshStravaTokenForUser,
      fetchStravaActivitiesPage,
      processStravaActivity,
      processOneUserStravaSync,
      supabaseDualWriteServer,
    },
    logPrefix || "[stravaSyncRetryTargeted]",
    {
      ...hourlyDefaults,
      ...options,
      includeGapScanAllUsers: false,
      todayOnly,
      todayYmd,
    }
  );
}

/** @deprecated stravaSync429RetryJob — runStravaSyncRetryJob 사용 */
const runStrava429RetryJob = runStravaSyncRetryJob;

exports.runStravaSync429Retry = onRequest(stravaSync429RetryOptions, async (req, res) => {
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST only" });
    return;
  }
  try {
    const db = admin.firestore();
    const rawSecret =
      req.headers["x-internal-secret"] ||
      req.headers["X-Internal-Secret"] ||
      req.query.secret;
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    if (!authorized) {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const grade = await getCachedCallerGrade(db, uid);
      if (grade !== "1") {
        res.status(403).json({
          success: false,
          error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
        });
        return;
      }
      authorized = true;
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const today = getTodayAfterBefore();
    const dateFrom = String(body.dateFrom || req.query.dateFrom || today.dateFrom).slice(0, 10);
    const dateTo = String(body.dateTo || req.query.dateTo || dateFrom).slice(0, 10);
    const summary = await runStravaSyncRetryJob(db, dateFrom, dateTo, "[runStravaSync429Retry]");
    res.status(200).json({
      success: true,
      dateFrom,
      dateTo,
      retriedUsers: summary.total,
      ok: summary.ok,
      fail: summary.fail,
      results: (summary.results || []).map((r) => ({
        userId: r.userId,
        newActivities: r.newActivities,
        error: r.error || null,
      })),
    });
  } catch (err) {
    console.error("[runStravaSync429Retry]", err);
    res.status(500).json({
      success: false,
      error: err && err.message ? err.message : String(err),
    });
  }
});

/**
 * 미완료(재시도 가능) 큐만 시간당 저속 드레인 — Asia/Seoul 매시 20분.
 * - A_pending + B_webhook 중 404/401/403 제외
 * - **당일(KST) 수신/실패 미완료만** (과거 pending 스킵)
 * - 회당 최대 20명, concurrency 1, 연속 429 시 중단
 */
const stravaSyncRetryScheduleOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "20 * * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 1800,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  stravaSyncRetryScheduleOptions.secrets =
    stravaSyncRetryScheduleOptions.secrets || [];
  if (!stravaSyncRetryScheduleOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaSyncRetryScheduleOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
exports.stravaSyncRetrySchedule = onSchedule(
  stravaSyncRetryScheduleOptions,
  async () => {
    const db = admin.firestore();
    const todayYmd = getTodayAfterBefore().dateFrom;
    console.log("[stravaSyncRetrySchedule] hourly today-only incomplete drain 시작", {
      at: new Date().toISOString(),
      todayYmd,
    });
    const summary = await runStravaGapDetectTargetedJob(db, "[stravaSyncRetrySchedule:hourly]", {
      maxUsers: 20,
      concurrency: 1,
      retryableOnly: true,
      todayOnly: true,
      todayYmd,
      abortAfter429: 3,
      skip429SecondPass: true,
    });
    console.log("[stravaSyncRetrySchedule] hourly today-only incomplete drain 완료", summary);
  }
);
/** stravaSync429RetrySchedule 제거됨(2026-08-20) — 중복 스케줄 방지. 수동은 runStravaSync429Retry 사용. */

/**
 * 전체 사용자 순환 갭 스캔 — Strava 웹훅이 아예 도착하지 않아 strava_sync_retry_pending /
 * strava_webhook_retries 어느 큐에도 잡히지 않는 케이스의 안전망.
 * (2026-08-02 사례: 박지성(Ys8GQZYyf3ZoEunSVGKnWNbtSkv2)의 라이딩 종료 후 stravaWebhook이
 *  전혀 호출되지 않았고, 재시도 큐에도 진입 기록이 없어 stravaSyncRetrySchedule의 타겟 드레인
 *  (A_pending·B_webhook)으로는 애초에 감지 불가능했음 — 웹훅 자체가 오지 않으면 아무 흔적도
 *  안 남는다는 것이 근본 원인.)
 *
 * 과거의 전체 스캔(stravaSyncPreviousDay/stravaSyncTodayGap, 2026-07 스케줄 해제)은 매 실행마다
 * "전 사용자"를 스캔해 Strava 앱 전체 레이트리밋(1000회/day)을 초과했다. 이번엔 회전 커서로
 * 매 실행마다 일부 사용자만(batchSize) 스캔하고, appConfig/strava_rotating_gap_scan에 커서를
 * 저장해 다음 실행이 이어받는다 — 레이트리밋 예산 안에서 며칠에 걸쳐 전원을 커버한다.
 */
// 2026-09-05 재발(동일 사용자, 위 주석 사례): 활동 사용자 풀이 291명까지 늘어난 상태에서
// 하루 4회 x active 48슬롯 = 192슬롯/일로는 291명을 하루 안에 다 못 돌아(1회전에 7회 실행,
// 약 1.5일 소요) — 라이딩 직후 확인한 시점에 아직 그 사용자 차례가 안 돌아온 상태였다.
// Strava 레이트리밋(6000회/day)에는 아직 여유가 커서(스캔 도입 당시 실측 사용량 1,665/6000),
// 활동 사용자 슬롯을 하루 400개(291명 대비 여유 있게)로 늘려 최악의 경우에도 하루 안에는
// 반드시 재스캔되도록 한다.
const STRAVA_ROTATING_GAP_SCAN_BATCH_SIZE = 112;
/** 배치 중 활동 사용자에게 배정하는 슬롯 — 사용자 수가 늘어도 활동 사용자군은 매 회전마다 빠르게 커버 */
const STRAVA_ROTATING_GAP_SCAN_ACTIVE_SLICE = 100;
/** 배치 중 비활동 사용자에게 배정하는 슬롯 — 느리더라도 결국 전원 커버(완전히 배제하지 않음) */
const STRAVA_ROTATING_GAP_SCAN_INACTIVE_SLICE = 12;
const stravaRotatingGapScanOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "15 4,10,16,22 * * *", // 하루 4회, stravaSyncRetrySchedule(3,6,9시)과 겹치지 않게 배치
  timeZone: "Asia/Seoul",
  timeoutSeconds: 1800,
  memory: "1GiB",
});
if (STRAVA_CLIENT_SECRET) {
  stravaRotatingGapScanOptions.secrets = stravaRotatingGapScanOptions.secrets || [];
  if (!stravaRotatingGapScanOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    stravaRotatingGapScanOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}

/** pool에서 커서 다음 take명을 가져오고 전진된 커서를 반환(pool이 비었으면 빈 배치). */
function advanceRotatingCursorOverPool(pool, prevCursor, take) {
  if (!pool.length || take <= 0) return { batch: [], nextCursor: prevCursor };
  const actualTake = Math.min(take, pool.length);
  const start = ((prevCursor % pool.length) + pool.length) % pool.length;
  const batch = [];
  for (let i = 0; i < actualTake; i++) {
    batch.push(pool[(start + i) % pool.length]);
  }
  return { batch, nextCursor: start + actualTake };
}

/**
 * 연동 전체 사용자(dead-letter 제외)를 활동성 기준(최근 30일 주행거리 실적 여부)으로 나눠, 활동 사용자 위주로
 * 우선 스캔하되 비활동 사용자도 느린 주기로 결국 전원 커버하는 배치를 만든다.
 * 사용자 수가 1만명으로 늘어도, 실제로 놓치면 안 되는 "활동 사용자" 집합은 훨씬 작게 유지되므로
 * 이 집합의 회전 주기는 총 사용자 수가 아니라 활동 사용자 수에 비례해 안정적으로 유지된다.
 */
async function getNextRotatingGapScanBatch(db, batchSize) {
  const { active, inactive } = await stravaConnectionReader.listStravaConnectedFirebaseUidsByRecency(db);
  const total = active.length + inactive.length;
  if (!total) return { batch: [], total: 0 };

  const cursorRef = db.collection("appConfig").doc("strava_rotating_gap_scan");
  const cursorSnap = await cursorRef.get();
  const prev = cursorSnap.exists ? cursorSnap.data() || {} : {};
  // cursor(구버전 단일 커서)는 activeCursor로 승계 — 마이그레이션 시 재스캔 범위가 튀지 않게 함
  const prevActiveCursor = Number(prev.activeCursor != null ? prev.activeCursor : prev.cursor || 0);
  const prevInactiveCursor = Number(prev.inactiveCursor || 0);

  const activeTakeWanted = Math.min(STRAVA_ROTATING_GAP_SCAN_ACTIVE_SLICE, batchSize);
  let activeResult = advanceRotatingCursorOverPool(active, prevActiveCursor, activeTakeWanted);

  let inactiveTakeWanted = Math.min(
    STRAVA_ROTATING_GAP_SCAN_INACTIVE_SLICE,
    batchSize - activeResult.batch.length
  );
  // 활동 풀이 작아 슬롯이 남으면 비활동 풀로 이월
  inactiveTakeWanted += activeTakeWanted - activeResult.batch.length;
  let inactiveResult = advanceRotatingCursorOverPool(inactive, prevInactiveCursor, inactiveTakeWanted);

  // 비활동 풀도 작아 여전히 슬롯이 남으면 활동 풀에서 추가로 당겨온다(예산 낭비 방지)
  const stillLeftover = batchSize - activeResult.batch.length - inactiveResult.batch.length;
  if (stillLeftover > 0 && activeResult.batch.length < active.length) {
    const extra = advanceRotatingCursorOverPool(active, activeResult.nextCursor, stillLeftover);
    activeResult = { batch: activeResult.batch.concat(extra.batch), nextCursor: extra.nextCursor };
  }

  const batch = activeResult.batch.concat(inactiveResult.batch);

  await cursorRef.set(
    {
      activeCursor: activeResult.nextCursor,
      inactiveCursor: inactiveResult.nextCursor,
      activeTotal: active.length,
      inactiveTotal: inactive.length,
      totalUsers: total,
      lastBatchSize: batch.length,
      lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return { batch, total };
}

// [스케줄 정지 2026-09-07] 순환 갭 스캔도 앱 공유 레이트리밋(429) 소진 — Cloud Scheduler PAUSED.
// exports.stravaRotatingGapScanSchedule = onSchedule(stravaRotatingGapScanOptions, async () => {
//   const db = admin.firestore();
//   const { batch, total } = await getNextRotatingGapScanBatch(db, STRAVA_ROTATING_GAP_SCAN_BATCH_SIZE);
//   if (!batch.length) {
//     console.log("[stravaRotatingGapScanSchedule] 연결된 사용자 없음 — 건너뜀");
//     return;
//   }
//   const yesterday = getYesterdayAfterBefore();
//   const today = getTodayAfterBefore();
//   const range = stravaSyncRetry.ymdRangeToUnix({
//     dateFrom: yesterday.dateFrom,
//     dateTo: today.dateTo,
//   });
//   console.log("[stravaRotatingGapScanSchedule] 시작", {
//     batchSize: batch.length,
//     totalConnected: total,
//   });
//   const result = await stravaGapDetect.runGapDetectSyncJob(
//     db,
//     range,
//     {
//       refreshStravaTokenForUser,
//       fetchStravaActivitiesPage,
//       processStravaActivity,
//       processOneUserStravaSync,
//       supabaseDualWriteServer,
//     },
//     "[stravaRotatingGapScanSchedule]",
//     { includeGapScanAllUsers: false, gapScanUserIds: batch }
//   );
//   console.log("[stravaRotatingGapScanSchedule] 완료", result);
// });

exports.manualStravaSyncTodaySeoul = onRequest(
  manualStravaSyncTodaySeoulOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST only" });
      return;
    }
    try {
      const db = admin.firestore();
      const rawSecret =
        req.headers["x-internal-secret"] ||
        req.headers["X-Internal-Secret"] ||
        req.query.secret;
      let authorized = rawSecret === INTERNAL_SYNC_SECRET;

      if (!authorized) {
        const uid = await getUidFromRequest(req, res);
        if (!uid) return;
        const grade = await getCachedCallerGrade(db, uid);
        if (grade !== "1") {
          res.status(403).json({
            success: false,
            error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
          });
          return;
        }
        authorized = true;
      }

      const range = getTodayAfterBefore();
      const getChunkUrl = async () => {
        const cfg = await appConfigCache.getAppConfigDocCached(admin, "sync");
        return cfg ? cfg.runStravaSyncChunkUrl || null : null;
      };
      await runStravaSyncWithFanOut(db, range, "[manualStravaSyncTodaySeoul]", getChunkUrl);
      res.status(200).json({
        success: true,
        message:
          "오늘(Asia/Seoul) 구간 Strava 동기화를 실행했습니다. Functions 로그 [manualStravaSyncTodaySeoul] / 청크 [stravaSyncChunk] 를 확인하세요.",
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        afterUnix: range.afterUnix,
        beforeUnix: range.beforeUnix,
      });
    } catch (err) {
      console.error("[manualStravaSyncTodaySeoul]", err);
      res.status(500).json({
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

// ---------- 주간 마일리지 TOP10 랭킹 (Choose Your Path 입장 시 팝업) ----------
/** 현재 주 월요일 00:00 ~ 오늘 23:59 (Asia/Seoul) 날짜 문자열 반환. weekOffset: 0=현재주, -1=전주 */
function getWeekRangeSeoul(weekOffset = 0) {
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const [y, m, d] = todayStr.split("-").map(Number);
  const today = new Date(y, m - 1, d);
  const dayOfWeek = today.getDay();
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(today);
  monday.setDate(today.getDate() + mondayOffset);
  if (weekOffset < 0) {
    monday.setDate(monday.getDate() + weekOffset * 7);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const pad = (n) => String(n).padStart(2, "0");
    const startStr = `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
    const endStr = `${sunday.getFullYear()}-${pad(sunday.getMonth() + 1)}-${pad(sunday.getDate())}`;
    return { startStr, endStr };
  }
  const pad = (n) => String(n).padStart(2, "0");
  const startStr = `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
  const endStr = `${y}-${pad(m)}-${pad(d)}`;
  return { startStr, endStr };
}

/** YYYY-MM-DD — 전일 (로컬 달력, 주간 TSS 집계 키 롤오버용) */
function previousCalendarDayStr(dateStr) {
  if (!dateStr || String(dateStr).length < 10) return null;
  const parts = String(dateStr).split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function weeklyTssBoardPayloadHasRows(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (Array.isArray(payload.entries) && payload.entries.length > 0) return true;
  const sup = payload.byCategory && payload.byCategory.Supremo;
  return Array.isArray(sup) && sup.length > 0;
}

/**
 * Supabase 라우팅이 켜져 있으면 fn_weekly_tss_leaderboard_live로 짧은 TTL(RANKING_SUPABASE_LIVE_MAX_AGE_MS)만
 * 신선도로 인정하고, 지나면 즉시 라이브 재조회 후 캐시에 되써서 다음 요청은 캐시로 응답한다.
 * 03:40·09:00 배치 스케줄 사이(최대 26h) 공백 동안 당일 라이딩이 랭킹보드에 반영되지 않는 문제의 근본 해결.
 * 실패·미라우팅이면 null → 호출측이 기존 26h 캐시·stale 폴백 체인으로 처리(Supabase 장애 시 안전망).
 */
async function tryLiveWeeklyTssPayloadFromSupabase(db, cacheKey, startStr, endStr, gender) {
  try {
    const cfg = rankingReadConfig.getRankingReadConfig();
    if (!cfg || cfg.useSupabaseGlobal !== true) return null;

    const recentCache = await readRankingAggregatePayloadIfFresh(
      db,
      cacheKey,
      RANKING_SUPABASE_LIVE_MAX_AGE_MS
    );
    if (recentCache && weeklyTssBoardPayloadHasRows(recentCache)) {
      return { payload: recentCache, cacheKey, precomputed: true };
    }

    const live = await supabaseRankingReader.fetchWeeklyTssRanking(admin, startStr, endStr, gender);
    if (!live || !weeklyTssBoardPayloadHasRows(live)) return null;
    const payload = { byCategory: live.byCategory, entries: live.entries, startStr, endStr };
    await writeRankingAggregatePayload(db, cacheKey, payload);
    return { payload, cacheKey, precomputed: true };
  } catch (e) {
    console.warn(
      "[readWeeklyTssRankingPayloadForHttp] Supabase 라이브 폴백 실패, 캐시 체인으로 폴백:",
      e && e.message ? e.message : e
    );
    return null;
  }
}

/**
 * personal_dist(30일 거리) 탭용 — tryLiveWeeklyTssPayloadFromSupabase와 동일 패턴.
 * 짧은 TTL 캐시 → 없으면 fn_personal_dist_leaderboard_live 라이브 조회 후 캐시에 되쓰기.
 */
async function tryLivePersonalDistPayloadFromSupabase(db, cacheKey, startStr, endStr, gender) {
  try {
    const cfg = rankingReadConfig.getRankingReadConfig();
    if (!cfg || cfg.useSupabaseGlobal !== true) return null;

    const recentCache = await readRankingAggregatePayloadIfFresh(
      db,
      cacheKey,
      RANKING_SUPABASE_LIVE_MAX_AGE_MS
    );
    if (recentCache && recentCache.byCategory) return recentCache;

    const live = await supabaseRankingReader.fetchPersonalDist(admin, startStr, endStr, gender);
    if (!live || !live.byCategory) return null;
    const payload = { byCategory: live.byCategory, entries: live.entries, startStr, endStr };
    await writeRankingAggregatePayload(db, cacheKey, payload);
    return payload;
  } catch (e) {
    console.warn(
      "[personal_dist] Supabase 라이브 폴백 실패, 캐시 체인으로 폴백:",
      e && e.message ? e.message : e
    );
    return null;
  }
}

/**
 * 주간 TSS HTTP: endStr(오늘)이 바뀌면 새 cacheKey에 집계가 없어 빈 보드가 나오는 문제 방지.
 * 0) Supabase 라이브(짧은 TTL) 1) 당일 키 fresh/stale 2) 같은 주 시작·전일 endStr 키 stale 3) null → 라이브 재집계
 */
async function readWeeklyTssRankingPayloadForHttp(db, startStr, endStr, gender) {
  const cacheKey = `peakRanking_weekly_tss_v2_${gender}_${startStr}_${endStr}`;
  const liveHit = await tryLiveWeeklyTssPayloadFromSupabase(db, cacheKey, startStr, endStr, gender);
  if (liveHit) return liveHit;
  const fresh = await readRankingAggregatePayloadIfFresh(db, cacheKey);
  if (fresh && weeklyTssBoardPayloadHasRows(fresh)) {
    return { payload: fresh, cacheKey, precomputed: true };
  }
  const staleExact = await readRankingAggregatePayloadAllowStale(
    db,
    cacheKey,
    RANKING_HTTP_STALE_FALLBACK_MS
  );
  if (
    staleExact &&
    weeklyTssBoardPayloadHasRows(staleExact) &&
    (!staleExact.startStr || String(staleExact.startStr) === startStr)
  ) {
    return { payload: staleExact, cacheKey, precomputed: true, staleAggregate: true };
  }
  const prevEnd = previousCalendarDayStr(endStr);
  if (prevEnd && prevEnd >= startStr) {
    const prevKey = `peakRanking_weekly_tss_v2_${gender}_${startStr}_${prevEnd}`;
    const stalePrev = await readRankingAggregatePayloadAllowStale(
      db,
      prevKey,
      RANKING_HTTP_STALE_FALLBACK_MS
    );
    if (stalePrev && weeklyTssBoardPayloadHasRows(stalePrev)) {
      return {
        payload: stalePrev,
        cacheKey: prevKey,
        precomputed: true,
        staleAggregate: true,
        dataThroughEndStr: prevEnd,
      };
    }
  }
  /** 새 주(월) 시작·이번 주 집계 없음 → 전주 확정 순위 */
  const prevRange = getWeekRangeSeoul(-1);
  if (prevRange && prevRange.startStr && prevRange.endStr) {
    const prevWeekKey = `peakRanking_weekly_tss_v2_${gender}_${prevRange.startStr}_${prevRange.endStr}`;
    let prevWeekPayload = await readRankingAggregatePayloadIfFresh(db, prevWeekKey);
    if (!prevWeekPayload || !weeklyTssBoardPayloadHasRows(prevWeekPayload)) {
      prevWeekPayload = await readRankingAggregatePayloadAllowStale(
        db,
        prevWeekKey,
        RANKING_HTTP_STALE_FALLBACK_MS
      );
    }
    if (!prevWeekPayload || !weeklyTssBoardPayloadHasRows(prevWeekPayload)) {
      const weeklyAggKey = `weekly_ranking_full_${prevRange.startStr}_${prevRange.endStr}`;
      const weeklyAgg = await readRankingAggregatePayloadAllowStale(
        db,
        weeklyAggKey,
        RANKING_HTTP_STALE_FALLBACK_MS
      );
      if (
        weeklyAgg &&
        Array.isArray(weeklyAgg.fullEntries) &&
        weeklyAgg.fullEntries.length > 0
      ) {
        prevWeekPayload = {
          byCategory: { Supremo: weeklyAgg.fullEntries.slice(), Assoluto: [], Bianco: [], Rosa: [], Infinito: [], Leggenda: [] },
          entries: weeklyAgg.fullEntries.slice(),
          startStr: prevRange.startStr,
          endStr: prevRange.endStr,
        };
      }
    }
    if (prevWeekPayload && weeklyTssBoardPayloadHasRows(prevWeekPayload)) {
      return {
        payload: prevWeekPayload,
        cacheKey: prevWeekKey,
        precomputed: true,
        staleAggregate: true,
        prevWeekFallback: true,
        displayStartStr: prevRange.startStr,
        displayEndStr: prevRange.endStr,
      };
    }
  }
  return null;
}

/** getPeakPowerRanking(tss) — readWeeklyTssRankingPayloadForHttp 결과 → HTTP JSON (TOP10·TSS 탭 동일 필드) */
async function buildPeakTssRankingResponseFromHttpHit(db, tssHit, startStr, endStr, gender, uid) {
  if (!tssHit || !tssHit.payload || !weeklyTssBoardPayloadHasRows(tssHit.payload)) return null;
  const tssPayload = tssHit.payload;
  const tssCat = tssPayload.byCategory || emptyPeakRankingByCategory();
  const tssEnt = Array.isArray(tssPayload.entries) ? tssPayload.entries : tssCat.Supremo || [];
  const outStartStr =
    tssHit.prevWeekFallback && tssHit.displayStartStr ? tssHit.displayStartStr : startStr;
  const outEndStr =
    tssHit.prevWeekFallback && tssHit.displayEndStr ? tssHit.displayEndStr : endStr;
  const outTss = {
    success: true,
    byCategory: tssCat,
    startStr: outStartStr,
    endStr: outEndStr,
    period: "weekly",
    durationType: "tss",
    gender,
    precomputed: !!tssHit.precomputed,
    staleAggregate: !!tssHit.staleAggregate,
  };
  if (tssHit.prevWeekFallback) {
    outTss.prevWeekFallback = true;
    outTss.displayStartStr = tssHit.displayStartStr || outStartStr;
    outTss.displayEndStr = tssHit.displayEndStr || outEndStr;
  }
  if (tssHit.dataThroughEndStr && tssHit.dataThroughEndStr !== endStr) {
    outTss.dataThroughEndStr = tssHit.dataThroughEndStr;
  }
  if (uid) {
    let current = null;
    let nextUser = null;
    for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
      const arr = tssCat[c] || [];
      const idx = arr.findIndex((e) => e.userId === uid);
      if (idx >= 0) {
        current = arr[idx];
        nextUser = idx > 0 ? arr[idx - 1] : null;
        break;
      }
    }
    if (current) {
      outTss.currentUser = current;
      outTss.motivationMessage = buildMotivationMessage(current, nextUser);
    }
  }
  const tssFbEntries = Array.isArray(tssEnt) && tssEnt.length ? tssEnt : outTss.byCategory.Supremo;
  await hydratePeakRankMovementOnPayload(db, outTss.byCategory, tssFbEntries, `peak_tss_weekly_${gender}`);
  if (!outTss.entries && Array.isArray(outTss.byCategory.Supremo)) {
    outTss.entries = outTss.byCategory.Supremo.slice();
  }
  return outTss;
}

/** getWeeklyRanking TOP10용 — TSS 집계 entries 배열 */
async function readWeeklyTssEntriesForTop10Http(db, startStr, endStr) {
  const hit = await readWeeklyTssRankingPayloadForHttp(db, startStr, endStr, "all");
  if (!hit || !hit.payload) return null;
  const ent = hit.payload.entries;
  if (Array.isArray(ent) && ent.length > 0) return ent;
  const sup = hit.payload.byCategory && hit.payload.byCategory.Supremo;
  if (Array.isArray(sup) && sup.length > 0) return sup;
  return null;
}

function userMatchesWeeklyTssGenderFilter(userData, genderFilter) {
  if (!genderFilter || genderFilter === "all") return true;
  const gender = String((userData && (userData.gender || userData.sex)) || "").toLowerCase();
  const want =
    genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
  const match =
    gender === "m" || gender === "male" || gender === "남"
      ? "male"
      : gender === "f" || gender === "female" || gender === "여"
        ? "female"
        : null;
  return match === want;
}

function weeklyTssEntryFromUserDoc(doc, totalTss) {
  const userId = doc.id;
  const data = doc.data() || {};
  const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
  const challenge = data.challenge || "Fitness";
  const leagueCategory = getLeagueCategory(challenge, birthYear);
  if (!leagueCategory) return null;
  return {
    userId,
    name: data.name || "(이름 없음)",
    totalTss: Math.round(totalTss * 100) / 100,
    ageCategory: leagueCategory,
    gender: String(data.gender || data.sex || "").toLowerCase(),
    is_private: privacyFlagFromFirestoreDoc(data),
    profileImageUrl: profileImageUrlFromUserData(data),
    ...rankingUserStatusFieldsFromData(data),
  };
}

function rerankWeeklyTssEntries(entries) {
  const sorted = (entries || []).slice().sort((a, b) => b.totalTss - a.totalTss);
  const withRank = sorted.map((e, i) => ({ ...e, rank: i + 1 }));
  const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  withRank.forEach((e) => {
    if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
  });
  return { entries: withRank, byCategory };
}

/** ranking_aggregates 문서 updatedAt (ms) — 없으면 null */
async function getRankingAggregateUpdatedAtMs(db, cacheKey) {
  if (!db || !cacheKey) return null;
  try {
    const snap = await db.collection(RANKING_AGGREGATES_COLLECTION).doc(cacheKey).get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const u = d.updatedAt && (d.updatedAt.toMillis ? d.updatedAt.toMillis() : d.updatedAt);
    return u ? Number(u) : null;
  } catch (e) {
    return null;
  }
}

/** 주간 TSS all 집계가 maxAgeMs보다 오래됐는지 */
async function isWeeklyTssAllAggregateStale(db, wStart, wEnd, maxAgeMs) {
  const key = `peakRanking_weekly_tss_v2_all_${wStart}_${wEnd}`;
  const updatedAt = await getRankingAggregateUpdatedAtMs(db, key);
  if (!updatedAt) return true;
  return Date.now() - updatedAt > maxAgeMs;
}

/** 당일 ranking_day_totals 문서가 있는 userId 목록 (collectionGroup, docId=ymd) */
async function findUserIdsWithRankingDayOnDate(db, ymd) {
  if (!ymd) return [];
  const FieldPath = admin.firestore.FieldPath;
  const coll = rankingDayRollup.RANKING_DAY_TOTALS_COLL;
  try {
    const snap = await db.collectionGroup(coll).where(FieldPath.documentId(), "==", ymd).get();
    const ids = [];
    snap.forEach((docSnap) => {
      const uid = docSnap.ref.parent && docSnap.ref.parent.parent ? docSnap.ref.parent.parent.id : "";
      if (uid) ids.push(uid);
    });
    return ids;
  } catch (e) {
    console.warn("[findUserIdsWithRankingDayOnDate]", ymd, e && e.message ? e.message : e);
    return [];
  }
}

/**
 * 자정 직후: 전일 endStr 집계 + 오늘 하루 버킷만 합산 (users 전체 스캔 대체).
 * 월요일(새 주) 또는 전일 집계 없으면 전체 스캔으로 폴백.
 */
async function buildWeeklyTssBoardIncrementalFromPreviousDay(db, wStart, wEnd, genderFilter, usersSnap) {
  const prevEnd = previousCalendarDayStr(wEnd);
  if (!prevEnd || prevEnd < wStart) {
    return getWeeklyTssRankingBoardEntries(db, wStart, wEnd, genderFilter, usersSnap);
  }
  const prevKey = `peakRanking_weekly_tss_v2_${genderFilter}_${wStart}_${prevEnd}`;
  const prevPayload = await readRankingAggregatePayloadAllowStale(
    db,
    prevKey,
    RANKING_HTTP_STALE_FALLBACK_MS
  );
  if (!prevPayload || !weeklyTssBoardPayloadHasRows(prevPayload)) {
    return getWeeklyTssRankingBoardEntries(db, wStart, wEnd, genderFilter, usersSnap);
  }

  const prevRows = Array.isArray(prevPayload.entries)
    ? prevPayload.entries
    : prevPayload.byCategory?.Supremo || [];
  const userDocMap = new Map();
  if (usersSnap && usersSnap.docs) {
    usersSnap.docs.forEach((d) => userDocMap.set(d.id, d));
  }

  const merged = [];
  const seen = new Set();

  for (let i = 0; i < prevRows.length; i += WEEKLY_TSS_BATCH_SIZE) {
    const slice = prevRows.slice(i, i + WEEKLY_TSS_BATCH_SIZE);
    /* eslint-disable no-await-in-loop */
    const batchOut = await Promise.all(
      slice.map(async (row) => {
        const userId = row.userId;
        if (!userId) return null;
        let doc = userDocMap.get(userId);
        let userData = doc ? doc.data() : null;
        if (!userData) {
          const us = await db.collection("users").doc(userId).get();
          if (!us.exists) return null;
          userData = us.data();
          userDocMap.set(userId, us);
        }
        if (!userMatchesWeeklyTssGenderFilter(userData, genderFilter)) return null;
        const dayTss = await rankingDayRollup.weeklyTssSumFromDayBuckets(
          db,
          userId,
          userData,
          wEnd,
          wEnd
        );
        const newTotal = Math.round((Number(row.totalTss) + dayTss) * 100) / 100;
        if (newTotal <= 0) return null;
        const userDoc = userDocMap.get(userId);
        const fresh = userDoc ? weeklyTssEntryFromUserDoc(userDoc, newTotal) : null;
        if (!fresh) return null;
        return { ...row, ...fresh, totalTss: newTotal };
      })
    );
    /* eslint-enable no-await-in-loop */
    batchOut.forEach((r) => {
      if (r && r.userId) {
        seen.add(r.userId);
        merged.push(r);
      }
    });
  }

  const newDayUserIds = await findUserIdsWithRankingDayOnDate(db, wEnd);
  for (let ni = 0; ni < newDayUserIds.length; ni += WEEKLY_TSS_BATCH_SIZE) {
    const uidBatch = newDayUserIds.slice(ni, ni + WEEKLY_TSS_BATCH_SIZE);
    /* eslint-disable no-await-in-loop */
    const added = await Promise.all(
      uidBatch.map(async (userId) => {
        if (seen.has(userId)) return null;
        let doc = userDocMap.get(userId);
        if (!doc) {
          const us = await db.collection("users").doc(userId).get();
          if (!us.exists) return null;
          doc = us;
          userDocMap.set(userId, us);
        }
        const userData = doc.data();
        if (!userMatchesWeeklyTssGenderFilter(userData, genderFilter)) return null;
        const totalTssRaw = await getWeeklyTssForUser(db, userId, wStart, wEnd, userData);
        if (totalTssRaw <= 0) return null;
        return weeklyTssEntryFromUserDoc(doc, totalTssRaw);
      })
    );
    /* eslint-enable no-await-in-loop */
    added.forEach((r) => {
      if (r && r.userId) {
        seen.add(r.userId);
        merged.push(r);
      }
    });
  }

  return rerankWeeklyTssEntries(merged);
}

async function persistWeeklyTssBoardsAndTop10(db, wStart, wEnd, boardsByGender) {
  let entriesCurrent = null;
  for (const gender of ["all", "M", "F"]) {
    const tss = boardsByGender[gender];
    if (!tss) continue;
    if (gender === "all") {
      entriesCurrent = (tss.entries || []).map((e) => ({
        userId: e.userId,
        name: e.name,
        totalTss: e.totalTss,
        is_private: e.is_private === true,
        rankChange: e.rankChange,
        previousBoardRank: e.previousBoardRank,
      }));
    }
    const keyTss = `peakRanking_weekly_tss_v2_${gender}_${wStart}_${wEnd}`;
    await writeRankingAggregatePayload(db, keyTss, {
      byCategory: tss.byCategory,
      entries: tss.entries,
      startStr: wStart,
      endStr: wEnd,
    });
  }
  const top10Current = (entriesCurrent || []).slice(0, 10).map((e, i) => weeklyTop10RowFromEntry(e, i));
  await writeRankingAggregatePayload(db, `weekly_ranking_full_${wStart}_${wEnd}`, {
    fullEntries: entriesCurrent || [],
    ranking: top10Current,
    startStr: wStart,
    endStr: wEnd,
  });
  return { entriesCurrent, top10Current };
}

/** 23:00 마스터 집계 — running / complete / failed (헵타곤 메타와 동일 패턴) */
async function markMasterDailyRankingRebuildRunning(db, extra) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  await db.collection("ranking_meta").doc(RANKING_MASTER_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "running",
      runningAt: admin.firestore.FieldValue.serverTimestamp(),
      lastError: admin.firestore.FieldValue.delete(),
      failedAt: admin.firestore.FieldValue.delete(),
      ...(extra && typeof extra === "object" ? extra : {}),
    },
    { merge: true }
  );
}

async function markMasterDailyRankingRebuildComplete(db, summary) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  await db.collection("ranking_meta").doc(RANKING_MASTER_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "complete",
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      runningAt: admin.firestore.FieldValue.delete(),
      lastError: admin.firestore.FieldValue.delete(),
      failedAt: admin.firestore.FieldValue.delete(),
      summary: summary && typeof summary === "object" ? summary : null,
    },
    { merge: true }
  );
}

async function markMasterDailyRankingRebuildFailed(db, err, partial) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const msg = err && err.message ? String(err.message) : err ? String(err) : "unknown";
  await db.collection("ranking_meta").doc(RANKING_MASTER_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "failed",
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
      runningAt: admin.firestore.FieldValue.delete(),
      lastError: msg.slice(0, 2000),
      partialSummary: partial && typeof partial === "object" ? partial : null,
    },
    { merge: true }
  );
}

async function markManualRankingPhaseMeta(db, phase, status, extra) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  await db.collection("ranking_meta").doc(RANKING_PHASE_REBUILD_META_DOC).set(
    {
      dateKst,
      phase: String(phase || ""),
      status: String(status || ""),
      progressAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(extra && typeof extra === "object" ? extra : {}),
    },
    { merge: true }
  );
}

/** 28일 피크 → ranking_aggregates peakRanking_v2_monthly_* (Max~60분 전체) */
async function runRankingAggregatePeakMonthly28d(db, usersSnap = null, opts) {
  const t0 = Date.now();
  const { startStr: r90s, endStr: r90e } = getRolling90DaysRangeSeoul();
  const useRollups = !(opts && opts.legacyOnePass === true);
  /** 기본 true — 553명×28버킷 선처리는 60분 타임아웃 유발. 보드 조립 시 rollup miss 만 개별 갱신 */
  const skipRollupBatch = opts && opts.skipRollupBatch === false ? false : true;
  const skipUsersFetch = useRollups && skipRollupBatch && !(opts && opts.skipUsersFetch === false);
  const allowLegacyFallback = !!(opts && opts.allowLegacyFallback);
  let snap = usersSnap;
  if (!snap && !skipUsersFetch) snap = await db.collection("users").get();
  const userCount = snap ? snap.size : 0;
  try {
    await markManualRankingPhaseMeta(db, "peak_monthly", "running", {
      r90s,
      r90e,
      userCount,
      peakBuildMode: useRollups ? "peak_28d_rollup" : "legacy_one_pass",
      skipRollupBatch,
      skipUsersFetch,
    });
    const skipRankHistory = opts && opts.skipRankHistory !== false;
    let allDur;
    let boardStats = null;
    if (useRollups) {
      const fastBuilt = await buildPeakPowerFromPeak28dRollupsFast(db, r90s, r90e, null);
      allDur = fastBuilt.boards;
      boardStats = fastBuilt.stats;
      const fastOk =
        boardStats.used > 0 &&
        allDur &&
        allDur.all &&
        allDur.all.max &&
        Array.isArray(allDur.all.max.entries) &&
        allDur.all.max.entries.length > 0;
      if (!fastOk) {
        if (!allowLegacyFallback) {
          throw new Error(
            `peak_28d fast board insufficient: rollupRows=${boardStats.rollupRows} used=${boardStats.used} skippedNoMeta=${boardStats.skippedNoMeta}. ` +
              "Supabase stelvio_ranking_metrics_backfill_chunk(pg_cron) 대기 후 재시도. allowLegacyFallback=1 은 비권장(60분+)."
          );
        }
        console.warn("[runRankingAggregatePeakMonthly28d] fast insufficient — legacy one-pass (allowLegacyFallback)");
        if (!snap) snap = await db.collection("users").get();
        allDur = await buildPeakPowerFromPeak28dRollupsOnePass(db, r90s, r90e, snap, null);
        boardStats = { mode: "legacy_one_pass_fallback", prior: boardStats };
      }
    } else {
      if (!snap) snap = await db.collection("users").get();
      allDur = await buildPeakPowerAllDurationsForRangeAllGendersOnePass(db, r90s, r90e, snap, null);
      boardStats = { mode: "legacy_one_pass" };
    }
    const writeJobs = [];
    for (const gender of ["all", "M", "F"]) {
      for (const durationType of Object.keys(DURATION_FIELDS)) {
        writeJobs.push(
          (async () => {
            const pack = allDur[gender][durationType];
            if (!skipRankHistory) {
              await applyPeakRankChanges(db, pack.byCategory, `peak_${durationType}_monthly_${gender}`);
            }
            const ckey = `peakRanking_v2_monthly_${durationType}_${gender}_${r90s}_${r90e}`;
            await writeRankingAggregatePayload(db, ckey, {
              byCategory: pack.byCategory,
              entries: pack.entries,
              startStr: r90s,
              endStr: r90e,
              cohortAvgHrBpm: pack.cohortAvgHrBpm,
            });
          })()
        );
      }
    }
    await Promise.all(writeJobs);
    const wrote = writeJobs.length;
    const ms = Date.now() - t0;
    const result = {
      phase: "peak_monthly",
      wrote,
      ms,
      startStr: r90s,
      endStr: r90e,
      userCount: snap ? snap.size : userCount,
      peakBuildMode: useRollups ? "peak_28d_rollup" : "legacy_one_pass",
      peakMethod: rankingDayRollup.PEAK_METHOD_NINETY_DAY_TOP2_DAILY,
      skipRollupBatch,
      skipUsersFetch,
      boardStats,
      skipRankHistory,
    };
    await markManualRankingPhaseMeta(db, "peak_monthly", "complete", result);
    console.log("[runRankingAggregatePeakMonthly28d] done", result);
    return result;
  } catch (ePeak) {
    const msFail = Date.now() - t0;
    console.error("[runRankingAggregatePeakMonthly28d] failed", ePeak && ePeak.message ? ePeak.message : ePeak);
    try {
      await markManualRankingPhaseMeta(db, "peak_monthly", "failed", {
        lastError: ePeak && ePeak.message ? ePeak.message : String(ePeak),
        ms: msFail,
        startStr: r90s,
        endStr: r90e,
        userCount: snap ? snap.size : userCount,
        skipRollupBatch,
      });
    } catch (_eMeta) {}
    throw ePeak;
  }
}

/** 28일 피크 단일 구간만 (max | 1min | 5min | 10min | 20min | 40min | 60min) */
async function runRankingAggregatePeakMonthlyOneDuration(db, durationType, usersSnap = null) {
  if (!DURATION_FIELDS[durationType]) {
    throw new Error(`invalid_duration:${durationType}`);
  }
  const t0 = Date.now();
  const { startStr: r90s, endStr: r90e } = getRolling90DaysRangeSeoul();
  const snap = usersSnap ?? (await db.collection("users").get());
  await markManualRankingPhaseMeta(db, "peak_duration", "running", {
    durationType,
    r90s,
    r90e,
    userCount: snap.size,
  });
  await rankingDayRollup.rebuildPeak28dRollupsBatch(db, snap.docs, r90s, r90e, { ensureMissingDays: false });
  const allDur = await buildPeakPowerFromPeak28dRollupsOnePass(db, r90s, r90e, snap, durationType);
  let wrote = 0;
  for (const gender of ["all", "M", "F"]) {
    const pack = allDur[gender][durationType];
    await applyPeakRankChanges(db, pack.byCategory, `peak_${durationType}_monthly_${gender}`);
    const ckey = `peakRanking_v2_monthly_${durationType}_${gender}_${r90s}_${r90e}`;
    await writeRankingAggregatePayload(db, ckey, {
      byCategory: pack.byCategory,
      entries: pack.entries,
      startStr: r90s,
      endStr: r90e,
      cohortAvgHrBpm: pack.cohortAvgHrBpm,
    });
    wrote++;
  }
  const ms = Date.now() - t0;
  const result = {
    phase: "peak_duration",
    durationType,
    wrote,
    ms,
    startStr: r90s,
    endStr: r90e,
    userCount: snap.size,
    cacheKeyExample: `peakRanking_v2_monthly_${durationType}_all_${r90s}_${r90e}`,
  };
  await markManualRankingPhaseMeta(db, "peak_duration", "complete", result);
  console.log("[runRankingAggregatePeakMonthlyOneDuration] done", result);
  return result;
}

/** 30일 개인 거리 랭킹 */
async function runRankingAggregatePersonalDist30d(db, usersSnap = null) {
  const t0 = Date.now();
  const { startStr: r30s, endStr: r30e } = getRolling30DaysRangeSeoul();
  const snap = usersSnap ?? (await db.collection("users").get());
  await markManualRankingPhaseMeta(db, "personal_dist", "running", { r30s, r30e, userCount: snap.size });
  let wrote = 0;
  for (const gender of ["all", "M", "F"]) {
    const dist = await getRolling30dDistanceRankingBoardEntries(db, r30s, r30e, gender, snap);
    await applyPeakRankChanges(db, dist.byCategory, `peak_personal_dist_rolling30_${gender}`);
    const keyD = `peakRanking_personal_dist_30d_${gender}_${r30s}_${r30e}`;
    await writeRankingAggregatePayload(db, keyD, {
      byCategory: dist.byCategory,
      entries: dist.entries,
      startStr: r30s,
      endStr: r30e,
    });
    wrote++;
  }
  const ms = Date.now() - t0;
  const result = { phase: "personal_dist", wrote, ms, startStr: r30s, endStr: r30e, userCount: snap.size };
  await markManualRankingPhaseMeta(db, "personal_dist", "complete", result);
  console.log("[runRankingAggregatePersonalDist30d] done", result);
  return result;
}

/** 90일 독주(항속) — 피크·GC와 동일 롤링 창·일 버킷 rollup */
function personalSpeedAggregateCacheKey(gender, startStr, endStr) {
  return `peakRanking_personal_speed_90d_${gender}_${startStr}_${endStr}`;
}

function personalSpeedRankHistoryKey(gender) {
  return `peak_personal_speed_rolling90d_${gender}`;
}

async function runRankingAggregatePersonalSpeed28d(db, usersSnap = null, opts) {
  const t0 = Date.now();
  const { startStr: r90s, endStr: r90e } = getRolling90DaysRangeSeoul();
  const snap = usersSnap ?? (await db.collection("users").get());
  const allUserDocs = snap.docs;
  await markManualRankingPhaseMeta(db, "personal_speed", "running", {
    r90s,
    r90e,
    userCount: snap.size,
    period: rankingDayRollup.PERSONAL_SPEED_PERIOD_ROLLING,
  });
  const psMetaRef = db.collection("ranking_meta").doc("personal_speed_logic");
  const psMetaSnap = await psMetaRef.get();
  const psMetaVer = psMetaSnap.exists ? Number((psMetaSnap.data() || {}).version) : 0;
  if (psMetaVer < rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION) {
    await resetPersonalSpeedRankingDerivedState(db, r90s, r90e);
    await psMetaRef.set({
      version: rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION,
      period: rankingDayRollup.PERSONAL_SPEED_PERIOD_ROLLING,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  const psRollup = await rankingDayRollup.preparePersonalSpeedRankingRebuild(db, allUserDocs, r90s, r90e, {
    ensureMissingDays: !!(opts && opts.ensureMissingDays),
    fromBucketsOnly: opts && opts.fromBucketsOnly === false ? false : true,
    skipUnchanged: opts && opts.skipUnchanged === false ? false : true,
  });
  console.log("[runRankingAggregatePersonalSpeed28d] rollup", psRollup);
  let wrote = 0;
  for (const gender of ["all", "M", "F"]) {
    const spd = await getPersonalSpeedRankingBoardEntriesFromRollups(db, r90s, r90e, gender, snap, {
      fromRollupsOnly: true,
      syncRollups: false,
    });
    spd.dashboardLogRouteEnriched = true;
    await applyPeakRankChanges(db, spd.byCategory, personalSpeedRankHistoryKey(gender));
    const keyS = personalSpeedAggregateCacheKey(gender, r90s, r90e);
    await persistPersonalSpeedRankingPack(db, keyS, spd, r90s, r90e);
    wrote++;
  }
  const ms = Date.now() - t0;
  const result = {
    phase: "personal_speed",
    wrote,
    ms,
    startStr: r90s,
    endStr: r90e,
    period: rankingDayRollup.PERSONAL_SPEED_PERIOD_ROLLING,
    psRollup,
    userCount: snap.size,
  };
  await markManualRankingPhaseMeta(db, "personal_speed", "complete", result);
  console.log("[runRankingAggregatePersonalSpeed28d] done", result);
  return result;
}

/** @deprecated 이름 호환 */ const runRankingAggregatePersonalSpeed183d = runRankingAggregatePersonalSpeed28d;

/** 장시간 구간 진행·멈춤 확인용 — Firestore만 새로고침해도 lastPhase·progressAt 갱신 */
async function markMasterDailyRankingRebuildProgress(db, lastPhase, extra) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  await db.collection("ranking_meta").doc(RANKING_MASTER_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "running",
      lastPhase: String(lastPhase || ""),
      progressAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(extra && typeof extra === "object" ? extra : {}),
    },
    { merge: true }
  );
}

/** GC 헵타곤 스냅샷(03:20 KST) 완료 시각 — 집계 여부 확인용 */
async function markHeptagonDailyRebuildComplete(db, resultSummary) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const wrote = resultSummary && Number(resultSummary.wrote) > 0 ? Number(resultSummary.wrote) : 0;
  if (wrote < 1) {
    throw new Error(
      "heptagon_daily_rebuild_complete_rejected_zero_writes"
    );
  }
  await db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "complete",
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
      runningAt: admin.firestore.FieldValue.delete(),
      lastError: admin.firestore.FieldValue.delete(),
      summary: resultSummary && typeof resultSummary === "object" ? resultSummary : null,
    },
    { merge: true }
  );
}

async function markHeptagonRebuildRunning(db) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  await db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "running",
      runningAt: admin.firestore.FieldValue.serverTimestamp(),
      lastError: admin.firestore.FieldValue.delete(),
      failedAt: admin.firestore.FieldValue.delete(),
    },
    { merge: true }
  );
}

async function markHeptagonRebuildFailed(db, err) {
  const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const msg = err && err.message ? err.message : String(err || "unknown");
  await db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC).set(
    {
      dateKst,
      status: "failed",
      runningAt: admin.firestore.FieldValue.delete(),
      lastError: msg,
      failedAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}

/** 마스터 집계 HTTP — running 고착 시 자동 해제 (헵타곤과 동일 25분) */
async function masterManualRebuildAlreadyRunning(db, opts) {
  const force = opts && opts.force === true;
  try {
    const ref = db.collection("ranking_meta").doc(RANKING_MASTER_REBUILD_META_DOC);
    const snap = await ref.get();
    if (!snap.exists) return false;
    const d = snap.data() || {};
    if (String(d.status || "") !== "running" || !d.runningAt) return false;
    const t =
      typeof d.runningAt.toMillis === "function"
        ? d.runningAt.toMillis()
        : d.runningAt instanceof Date
          ? d.runningAt.getTime()
          : 0;
    const runningMs = t > 0 ? Date.now() - t : HEPTAGON_REBUILD_RUNNING_STALE_MS + 1;
    if (force || runningMs >= HEPTAGON_REBUILD_RUNNING_STALE_MS) {
      await ref.set(
        {
          status: "failed",
          runningAt: admin.firestore.FieldValue.delete(),
          lastError: force ? "manual_force_clear_running" : "stale_running_lock_cleared",
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      console.warn("[masterManualRebuildAlreadyRunning] stale running lock cleared", {
        runningMs,
        force: !!force,
      });
      return false;
    }
    return true;
  } catch (_e) {
    return false;
  }
}

/** 수동 HTTP 중복 실행 억제 — running 고착 시 자동 해제 */
async function heptagonManualRebuildAlreadyRunning(db, opts) {
  const force = opts && opts.force === true;
  try {
    const ref = db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC);
    const snap = await ref.get();
    if (!snap.exists) return false;
    const d = snap.data() || {};
    if (String(d.status || "") !== "running" || !d.runningAt) return false;
    const t =
      typeof d.runningAt.toMillis === "function"
        ? d.runningAt.toMillis()
        : d.runningAt instanceof Date
          ? d.runningAt.getTime()
          : 0;
    const runningMs = t > 0 ? Date.now() - t : HEPTAGON_REBUILD_RUNNING_STALE_MS + 1;
    if (force || runningMs >= HEPTAGON_REBUILD_RUNNING_STALE_MS) {
      await ref.set(
        {
          status: "failed",
          runningAt: admin.firestore.FieldValue.delete(),
          lastError: force
            ? "manual_force_clear_running"
            : "stale_running_lock_cleared",
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      console.warn("[heptagonManualRebuildAlreadyRunning] stale running lock cleared", {
        runningMs,
        force: !!force,
      });
      return false;
    }
    return true;
  } catch (_e) {
    return false;
  }
}

function startHeptagonCohortRanksRebuildInBackground(db) {
  markHeptagonRebuildRunning(db)
    .then(() => runHeptagonCohortRanksRebuildJob())
    .then((r) => markHeptagonDailyRebuildComplete(db, r))
    .then(() => console.log("[heptagon background rebuild] ok"))
    .catch((e) => {
      console.error("[heptagon background rebuild]", e && e.message ? e.message : e);
      return markHeptagonRebuildFailed(db, e);
    });
}

/** 사용자 로그에서 주간 TSS 합계 (날짜별: strava 우선, 없으면 stelvio) — ranking_day_totals 일 버킹 집계 */
async function getWeeklyTssForUser(db, userId, startStr, endStr, userDataCached = null) {
  try {
    const userData = userDataCached
      ?? (await db.collection("users").doc(userId).get()).data()
      ?? {};
    return await rankingDayRollup.weeklyTssSumFromDayBuckets(db, userId, userData, startStr, endStr);
  } catch (e) {
    console.warn("[getWeeklyTssForUser]", userId, e.message);
    return 0;
  }
}

/** 사용자 로그에서 기간 내 라이딩 거리 합계(km) — ranking_day_totals 기반 */
async function getRolling30dCyclingKmForUser(db, userId, startStr, endStr, userDataCached = null) {
  try {
    const userData = userDataCached
      ?? (await db.collection("users").doc(userId).get()).data()
      ?? {};
    return await rankingDayRollup.rollingKmSumFromDayBuckets(db, userId, userData, startStr, endStr);
  } catch (e) {
    console.warn("[getRolling30dCyclingKmForUser]", userId, e.message);
    return 0;
  }
}

/** 해당 주간에 1일 500 이상 TSS가 있는지 여부 (포인트 적립 제외 판단용) */
async function hasWeeklyTssCheatDay(db, userId, startStr, endStr) {
  try {
    const us = await db.collection("users").doc(userId).get();
    const userData = us.exists ? us.data() : {};
    return await rankingDayRollup.cheatDayPresentFromBuckets(db, userId, userData, startStr, endStr);
  } catch (e) {
    console.warn("[hasWeeklyTssCheatDay]", userId, e.message);
    return false;
  }
}

const WEEKLY_RANKING_CACHE_TTL_MS = 5 * 60 * 1000; // 5분
const WEEKLY_TSS_BATCH_SIZE = 50; // 1000명 대비: 20배치로 완료

/**
 * 주간 마일리지 TOP10 / getWeeklyRanking — TSS 랭킹보드 탭과 동일 풀·정렬
 * (리그 분류 가능 사용자만, getWeeklyTssForUser 동일, gender=all)
 */
async function getWeeklyRankingEntries(db, startStr, endStr, usersSnap = null) {
  const { entries } = await getWeeklyTssRankingBoardEntries(db, startStr, endStr, "all", usersSnap);
  return entries.map((e) => ({
    userId: e.userId,
    name: e.name,
    totalTss: e.totalTss,
    is_private: privacyFlagFromFirestoreDoc(e),
  }));
}

/** 주간 랭킹 TOP10 조회 (캐시 5분 + 병렬 50명/배치, 1000명 대비 타임아웃 9분)
 * 쿼리: week=prev → 전주 랭킹 (새 주 시작 후 현재주 순위자 없을 때 사용) */
const getWeeklyRankingOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 540,
});
exports.getWeeklyRanking = onRequest(
  getWeeklyRankingOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    try {
    const db = admin.firestore();
    const weekParam = (req.query && req.query.week) || "";
    const userIdParam = (req.query && req.query.userId) || "";
    const usePrevWeek = weekParam === "prev";
    const { startStr, endStr } = usePrevWeek ? getWeekRangeSeoul(-1) : getWeekRangeSeoul();

    /* 비용 절감 4단계: 계산 전에 live epoch 를 잡아 주간 TOP10 공용 스냅샷 키로 쓴다 */
    const weeklyLiveEpochPre = await supabaseRankingReader.fetchLiveBoardEpochKst();
    const weeklyReadRoute = await rankingReadConfig.shouldReadRankingFromSupabase(
      admin,
      userIdParam
    );
    const weeklyFromSupabase = await rankingReadRouter.tryBuildWeeklyRankingFromSupabase(
      admin,
      req.query || {},
      { getWeekRangeSeoul }
    );
    if (weeklyFromSupabase) {
      const ent = weeklyFromSupabase.allEntries || [];
      delete weeklyFromSupabase.allEntries;
      // 비공개(is_private)는 Supabase 동기화 지연/누락 시 공개로 노출될 수 있어 응답 직전 보강한다.
      // 응답에 실제로 나가는 배열(ranking(top10)·myRank)만 대상으로, 저비용 비공개 집합 오버레이 사용.
      // (allEntries(ent)는 위에서 응답에서 제거되므로 보강 대상에서 제외 — 불필요한 조회 방지)
      const weeklyPrivacyRows = [];
      if (Array.isArray(weeklyFromSupabase.ranking)) {
        weeklyFromSupabase.ranking.forEach((r) => weeklyPrivacyRows.push(r));
      }
      if (weeklyFromSupabase.myRank) weeklyPrivacyRows.push(weeklyFromSupabase.myRank);
      const weeklyFromSupabaseRead =
        weeklyFromSupabase.readSource === "supabase" ||
        weeklyFromSupabase.readBackend === "supabase";
      if (weeklyFromSupabaseRead) {
        await applyRankingBoardPrivacyOverlay(db, { Supremo: weeklyPrivacyRows }, null);
      } else {
        // Firebase 폴백: 스냅샷 기반이라 users 기준 비공개·프로필 URL 보강
        await hydrateRankingBoardPrivacyFromUsers(db, { Supremo: weeklyPrivacyRows }, null);
        await hydrateRankingBoardProfileImages(db, { Supremo: weeklyPrivacyRows }, null);
      }
      const hasRanking =
        Array.isArray(weeklyFromSupabase.ranking) && weeklyFromSupabase.ranking.length > 0;
      const fromSupabaseRead =
        weeklyFromSupabase.readSource === "supabase" ||
        weeklyFromSupabase.readBackend === "supabase";
      if (
        fromSupabaseRead ||
        hasRanking ||
        usePrevWeek ||
        weeklyFromSupabase.pendingAggregate
      ) {
        filterWithdrawnUsersFromRankingPayload(weeklyFromSupabase);
        if (weeklyFromSupabaseRead) {
          // 공용 스냅샷: 앱이 내 순위(myRank)를 계산할 전체 행에도 같은 비공개 오버레이를 적용
          await applyRankingBoardPrivacyOverlay(db, { Supremo: ent }, null);
          await rankingBoardSnapshots.maybeWriteWeeklyTop10Snapshot(
            req.query || {},
            weeklyFromSupabase,
            ent,
            weeklyLiveEpochPre
          );
        }
        res.set("Access-Control-Allow-Origin", "*");
        res.set("Cache-Control", "no-store");
        return res.status(200).json(weeklyFromSupabase);
      }
    }

    if (weeklyReadRoute.route === "supabase") {
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Cache-Control", "no-store");
      return res.status(200).json({
        success: true,
        ranking: [],
        startStr,
        endStr,
        readBackend: "supabase",
        readSource: "supabase",
        pendingAggregate: true,
        supabaseReadBlockedFirebaseFallback: true,
        message: "Supabase 주간 TSS 랭킹을 불러오는 중입니다.",
      });
    }

    if (!rankingReadConfig.safeIsFirebaseRankingReadAllowed()) {
      res.set("Cache-Control", "no-store");
      return res.status(200).json({
        success: true,
        ranking: [],
        startStr,
        endStr,
        readBackend: "supabase",
        readSource: "supabase",
        pendingAggregate: true,
        message: "Firebase 주간 랭킹 Read 비활성(Supabase 전용).",
      });
    }

    const buildWeeklyRankingResponse = (entries, precomputed, weekOpts) => {
      weekOpts = weekOpts || {};
      const rs = weekOpts.startStr != null ? weekOpts.startStr : startStr;
      const re = weekOpts.endStr != null ? weekOpts.endStr : endStr;
      const top10 = entries.slice(0, 10).map((e, i) => ({
        rank: i + 1,
        userId: e.userId,
        name: e.name,
        totalTss: Math.round(e.totalTss * 100) / 100,
        rankChange: e.rankChange,
        previousBoardRank: e.previousBoardRank,
        is_private: e.is_private === true,
        profileImageUrl: e.profileImageUrl || null,
      }));
      let myRank = null;
      if (userIdParam) {
        // 전체 entries에서 내 순위를 찾아 TOP10 밖이면 myRank로 반환
        const userIdx = entries.findIndex((e) => e.userId === userIdParam);
        const e = entries[userIdx];
        if (e) {
          const r = {
            rank: userIdx + 1,
            userId: e.userId,
            name: e.name,
            totalTss: Math.round(e.totalTss * 100) / 100,
            rankChange: e.rankChange,
            previousBoardRank: e.previousBoardRank,
            is_private: e.is_private === true,
            profileImageUrl: e.profileImageUrl || null,
          };
          if (userIdx >= 10) myRank = r;  // TOP10 밖일 때만 별도 표시
        }
      }
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Cache-Control", "no-store");
      const rankBody = {
        success: true,
        ranking: top10,
        startStr: rs,
        endStr: re,
        myRank: myRank || undefined,
      };
      if (weekOpts.prevWeekFallback) rankBody.prevWeekFallback = true;
      if (precomputed === true) rankBody.precomputed = true;
      else if (precomputed === false) rankBody.liveComputed = true;
      rankBody.readBackend = "firebase";
      rankBody.readSource = "firebase";
      /* baseline 메타 동봉 → 클라이언트가 상승/보합/하락 전체 재계산.
         (Firebase 경로도 Supabase 경로와 동일하게 등락 표시) */
      const rmMeta = entries && entries._rankMovementMeta;
      if (rmMeta) {
        if (rmMeta.rankMovementPrevDayByCategory)
          rankBody.rankMovementPrevDayByCategory = rmMeta.rankMovementPrevDayByCategory;
        if (rmMeta.rankMovementCompareBaselineByCategory)
          rankBody.rankMovementCompareBaselineByCategory =
            rmMeta.rankMovementCompareBaselineByCategory;
        if (rmMeta.rankMovementSource) rankBody.rankMovementSource = rmMeta.rankMovementSource;
        if (rmMeta.rankMovementAsOfSeoul)
          rankBody.rankMovementAsOfSeoul = rmMeta.rankMovementAsOfSeoul;
        rankBody.rankMovementHydrated = rmMeta.rankMovementHydrated === true;
      }
      return res.status(200).json(rankBody);
    };

    // ── 1순위: TSS탭과 동일한 집계 문서 (peakRanking_weekly_tss_v2_all_*) ──
    // TOP10 모달과 TSS탭이 항상 동일한 데이터를 표시하도록 같은 소스 공유.
    const tssCacheKey = `peakRanking_weekly_tss_v2_all_${startStr}_${endStr}`;
    const tssAgg = await readRankingAggregatePayloadIfFresh(db, tssCacheKey);
    if (tssAgg && tssAgg.startStr === startStr && tssAgg.endStr === endStr && Array.isArray(tssAgg.entries)) {
      const entries = tssAgg.entries; // 전체 순위 배열 (rank, userId, name, totalTss, is_private, profileImageUrl 등)
      await hydrateRankingBoardPrivacyFromUsers(db, { Supremo: entries }, entries);
      await hydrateRankingBoardProfileImages(db, { Supremo: entries }, entries);
      const hydratedTss = await hydrateWeeklyRankingEntriesRankMovement(db, entries);
      return buildWeeklyRankingResponse(hydratedTss, true);
    }

    // ── 2순위: weekly_ranking_full_* (수동 집계가 직접 쓴 문서) ──
    const weeklyAggKey = `weekly_ranking_full_${startStr}_${endStr}`;
    const weeklyAgg = await readRankingAggregatePayloadIfFresh(db, weeklyAggKey);
    const aggMatchesWeek =
      weeklyAgg &&
      weeklyAgg.startStr === startStr &&
      weeklyAgg.endStr === endStr &&
      Array.isArray(weeklyAgg.fullEntries);

    if (aggMatchesWeek) {
      await hydrateRankingBoardPrivacyFromUsers(db, { Supremo: weeklyAgg.fullEntries }, weeklyAgg.fullEntries);
      await hydrateRankingBoardProfileImages(db, { Supremo: weeklyAgg.fullEntries }, weeklyAgg.fullEntries);
      const hydratedWeekly = await hydrateWeeklyRankingEntriesRankMovement(db, weeklyAgg.fullEntries);
      return buildWeeklyRankingResponse(hydratedWeekly, true);
    }

    // 구버전 cache/* 문서는 startStr/endStr가 일치할 때만 사용 (집계 주간과 불일치 시 잘못된 주차 데이터 노출 방지)
    const cacheRef = db.collection("cache").doc(usePrevWeek ? "weeklyRankingPrev" : "weeklyRanking");
    const cacheSnap = await cacheRef.get();
    const nowMs = Date.now();
    if (cacheSnap.exists) {
      const data = cacheSnap.data() || {};
      const legacyStart = data.startStr != null ? String(data.startStr) : "";
      const legacyEnd = data.endStr != null ? String(data.endStr) : "";
      const ranking = Array.isArray(data.ranking) ? data.ranking : [];
      const legacyMatches = legacyStart === startStr && legacyEnd === endStr && ranking.length > 0;
      if (legacyMatches) {
        const fullEntries = Array.isArray(data.fullEntries) ? data.fullEntries : [];
        const mergeHydrate = ranking.concat(fullEntries);
        if (mergeHydrate.length) {
          await hydrateRankingBoardPrivacyFromUsers(db, { Supremo: mergeHydrate }, null);
          await hydrateRankingBoardProfileImages(db, { Supremo: mergeHydrate }, null);
        }
        const updatedAt = data.updatedAt && (data.updatedAt.toMillis ? data.updatedAt.toMillis() : data.updatedAt);
        const ageMin = updatedAt ? Math.round((nowMs - updatedAt) / 60000) : null;
        const legacyEntries = fullEntries.length
          ? fullEntries
          : ranking.map((e, i) => ({
              userId: e.userId,
              name: e.name,
              totalTss: e.totalTss,
              rank: e.rank != null ? e.rank : i + 1,
              is_private: e.is_private === true,
              profileImageUrl: e.profileImageUrl || null,
            }));
        const hydratedLegacy = await hydrateWeeklyRankingEntriesRankMovement(db, legacyEntries);
        const rankBodyLegacy = {
          success: true,
          ranking: hydratedLegacy.slice(0, 10).map((e, i) => ({
            rank: i + 1,
            userId: e.userId,
            name: e.name,
            totalTss: Math.round((e.totalTss || 0) * 100) / 100,
            rankChange: e.rankChange,
            previousBoardRank: e.previousBoardRank,
            is_private: e.is_private === true,
            profileImageUrl: e.profileImageUrl || null,
          })),
          startStr,
          endStr,
          cached: true,
          stale: true,
          cacheAgeMin: ageMin,
          rebuilding: true,
          readBackend: "firebase",
          readSource: "firebase",
        };
        if (userIdParam) {
          const userIdx = hydratedLegacy.findIndex((e) => e.userId === userIdParam);
          if (userIdx >= 10) {
            const e = hydratedLegacy[userIdx];
            rankBodyLegacy.myRank = {
              rank: userIdx + 1,
              userId: e.userId,
              name: e.name,
              totalTss: Math.round((e.totalTss || 0) * 100) / 100,
              rankChange: e.rankChange,
              previousBoardRank: e.previousBoardRank,
              is_private: e.is_private === true,
              profileImageUrl: e.profileImageUrl || null,
            };
          }
        }
        res.set("Access-Control-Allow-Origin", "*");
        res.set("Cache-Control", "no-store");
        return res.status(200).json(rankBodyLegacy);
      }
    }

    // 사전 집계 miss: stale(전일 endStr 키 포함) → 주간 TSS는 HTTP 라이브 재집계 허용(자정 직후 빈 목록 방지)
    if (!ALLOW_RANKING_HTTP_LIVE_REBUILD) {
      const weeklyStale = await readRankingAggregatePayloadAllowStale(db, weeklyAggKey, RANKING_HTTP_STALE_FALLBACK_MS);
      const weeklyStaleMatchesWeek =
        weeklyStale &&
        (!weeklyStale.startStr || String(weeklyStale.startStr) === startStr) &&
        (!weeklyStale.endStr || String(weeklyStale.endStr) === endStr);
      if (weeklyStaleMatchesWeek && Array.isArray(weeklyStale.fullEntries) && weeklyStale.fullEntries.length > 0) {
        const hydratedStale = await hydrateWeeklyRankingEntriesRankMovement(db, weeklyStale.fullEntries);
        return buildWeeklyRankingResponse(hydratedStale, true);
      }
      const fromTssRoll = await readWeeklyTssEntriesForTop10Http(db, startStr, endStr);
      if (fromTssRoll && fromTssRoll.length > 0) {
        const mapped = fromTssRoll.map((e) => ({
          userId: e.userId,
          name: e.name,
          totalTss: e.totalTss,
          is_private: e.is_private === true,
          profileImageUrl: e.profileImageUrl || null,
        }));
        const hydratedMapped = await hydrateWeeklyRankingEntriesRankMovement(db, mapped);
        return buildWeeklyRankingResponse(hydratedMapped, true);
      }
    }
    const weeklyLiveKey = tssCacheKey;
    const mayLiveWeekly =
      ALLOW_RANKING_HTTP_LIVE_REBUILD &&
      (await tryAcquireRankingHttpLiveRebuildLock(db, weeklyLiveKey));
    if (mayLiveWeekly) {
      try {
        const usersSnap = await db.collection("users").get();
        const tssBoard = await getWeeklyTssRankingBoardEntries(db, startStr, endStr, "all", usersSnap);
        const liveEntries = (tssBoard.entries || []).map((e) => ({
          userId: e.userId,
          name: e.name,
          totalTss: e.totalTss,
          is_private: e.is_private === true,
        }));
        if (liveEntries.length > 0) {
          try {
            await writeRankingAggregatePayload(db, weeklyAggKey, {
              fullEntries: liveEntries,
              ranking: liveEntries.slice(0, 10).map((e, i) => ({
                rank: i + 1,
                userId: e.userId,
                name: e.name,
                totalTss: Math.round(e.totalTss * 100) / 100,
                is_private: e.is_private === true,
              })),
              startStr,
              endStr,
            });
            await writeRankingAggregatePayload(db, weeklyLiveKey, {
              byCategory: tssBoard.byCategory,
              entries: tssBoard.entries,
              startStr,
              endStr,
            });
          } catch (writeErr) {
            console.warn("[getWeeklyRanking] aggregate write after live compute:", writeErr && writeErr.message ? writeErr.message : writeErr);
          }
          const hydratedLive = await hydrateWeeklyRankingEntriesRankMovement(db, liveEntries);
          return buildWeeklyRankingResponse(hydratedLive, false);
        }
      } catch (liveErr) {
        console.error("[getWeeklyRanking] live getWeeklyTssRankingBoardEntries failed:", liveErr && liveErr.message ? liveErr.message : liveErr);
      }
    }

    if (!usePrevWeek) {
      const prevRange = getWeekRangeSeoul(-1);
      const prevEntries = await readWeeklyTssEntriesForTop10Http(
        db,
        prevRange.startStr,
        prevRange.endStr
      );
      if (prevEntries && prevEntries.length > 0) {
        const hydratedPrev = await hydrateWeeklyRankingEntriesRankMovement(db, prevEntries);
        return buildWeeklyRankingResponse(hydratedPrev, true, {
          startStr: prevRange.startStr,
          endStr: prevRange.endStr,
          prevWeekFallback: true,
        });
      }
    }

    res.set("Cache-Control", "no-store");
    res.status(200).json({
      success: true,
      ranking: [],
      startStr,
      endStr,
      rebuilding: true,
      message: "랭킹 집계 준비 중입니다. 잠시 후 다시 시도해주세요.",
    });
    } catch (errWeekly) {
      console.error(
        "[getWeeklyRanking] unhandled",
        errWeekly && errWeekly.stack ? errWeekly.stack : errWeekly
      );
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Cache-Control", "no-store");
      if (!res.headersSent) {
        res.status(200).json({
          success: true,
          ranking: [],
          readBackend: "supabase",
          readSource: "supabase",
          pendingAggregate: true,
          error: "weekly_ranking_internal",
          message:
            errWeekly && errWeekly.message
              ? String(errWeekly.message)
              : "주간 랭킹 조회 중 오류가 발생했습니다.",
        });
      }
    }
  }
);

/** 일요일 21:00 Asia/Seoul 주간 랭킹 확정 및 1/2/3등 포인트 지급 (1000명 대비 타임아웃 9분)
 * 1일 500+ TSS 치팅: 합산 제외 + 포인트 적립 대상에서도 제외 (hasWeeklyTssCheatDay)
 *
 * 2026-09 조사: 이 함수에 SUPABASE_SERVICE_ROLE_KEY Secret이 누락되어 있어
 * fetchWeeklyTssRanking(주간 TSS 정상 조회)이 "SUPABASE_URL 또는
 * SUPABASE_SERVICE_ROLE_KEY 미설정"으로 매주 실패 → 항상 비상 폴백(getWeeklyRankingEntries,
 * 전체 사용자 Firestore 풀스캔)으로 떨어지고 있었다. 그 폴백 내부에서도 사용자별
 * tryFetchUserRangeSummaryFromSupabase가 같은 이유로 매번 실패해 다시 Firestore 버킷 스캔으로
 * 재폴백 — 이중으로 비싸다. Cloud Monitoring으로 5주 연속 매주 일요일 20:55~21:00 KST에
 * Firestore NOT_FOUND 읽기 약 22만 건이 반복되는 것을 실측 확인했다(로그에서도 실행마다
 * "Supabase weekly TSS failed" 확인). Secret을 붙여 정상 경로(Supabase 단일 조회)가 항상
 * 성공하도록 수정 — 랭킹·포인트 지급 로직 자체는 변경 없음. */
const finalizeWeeklyOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "0 21 * * 0",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 540,
});
exports.finalizeWeeklyRanking = onSchedule(
  finalizeWeeklyOptions,
  async (event) => {
    const db = admin.firestore();
    const { startStr, endStr } = getWeekRangeSeoul();
    /* 2026-10-08: 순위는 Supabase(fn_weekly_tss_leaderboard_live, 1일 500+ TSS 치팅 주는 RPC 가 이미 제외)
     * 단일 경로만 사용. 예전 비상 폴백(getWeeklyRankingEntries — Firestore 전체 사용자 풀스캔, 실행당
     * 수십만 건 읽기)은 제거하고, 일시 오류는 재시도 후에도 실패하면 지급을 보류하고 오류로 남긴다
     * (weekly_ranking_awards 로 중복 지급이 막혀 있어 수동 재실행해도 안전). */
    let entries = null;
    let lastErr = null;
    for (let attempt = 1; attempt <= 3 && entries === null; attempt++) {
      try {
        const sbWeekly = await supabaseRankingReader.fetchWeeklyTssRanking(admin, startStr, endStr, "all");
        entries = Array.isArray(sbWeekly && sbWeekly.entries) ? sbWeekly.entries : [];
        console.log("[finalizeWeeklyRanking] Supabase weekly TSS source", {
          attempt,
          entries: entries.length,
          supabaseWeeklyTssSource: sbWeekly && sbWeekly.supabaseWeeklyTssSource,
        });
      } catch (eSbWeekly) {
        lastErr = eSbWeekly;
        console.warn("[finalizeWeeklyRanking] Supabase weekly TSS failed (attempt " + attempt + "):", eSbWeekly && eSbWeekly.message ? eSbWeekly.message : eSbWeekly);
        if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 10000));
      }
    }
    if (entries === null) {
      console.error("[finalizeWeeklyRanking] 주간 순위 조회 실패 — 포인트 지급 보류(수동 재실행 필요)", {
        startStr,
        endStr,
        error: lastErr && lastErr.message ? lastErr.message : String(lastErr),
      });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    const points = [100, 50, 30]; // 1등 100SP, 2등 50SP, 3등 30SP
    const pointRecipients = entries.slice(0, 3);
    const paid = [];
    for (let i = 0; i < pointRecipients.length; i++) {
      const u = pointRecipients[i];
      const rank = i + 1;
      const add = points[i];
      // 지급 직전 기록 — (week_start, rank) 가 이미 있으면 이번 주 해당 순위는 지급 완료/진행된 것으로 보고 건너뜀
      const { error: claimErr } = await supabase.from("weekly_ranking_awards").insert({
        week_start: startStr,
        week_end: endStr,
        rank,
        firebase_uid: String(u.userId),
        user_name: u.name || null,
        total_tss: u.totalTss != null ? Number(u.totalTss) : null,
        points: add,
        status: "pending",
      });
      if (claimErr) {
        if (claimErr.code === "23505") {
          console.log("[finalizeWeeklyRanking] 이미 지급 기록 있음 — 건너뜀:", rank + "등", startStr);
        } else {
          console.error("[finalizeWeeklyRanking] 지급 기록 실패 — 지급 보류:", rank + "등", u.name, claimErr.message);
        }
        continue;
      }
      try {
        // 원자적 증가 — 같은 시각 다른 적립·사용 트랜잭션과 겹쳐도 값이 덮어써지지 않게
        await db.collection("users").doc(String(u.userId)).update({
          rem_points: admin.firestore.FieldValue.increment(add),
          acc_points: admin.firestore.FieldValue.increment(add),
        });
        await supabase
          .from("weekly_ranking_awards")
          .update({ status: "paid", paid_at: new Date().toISOString() })
          .eq("week_start", startStr)
          .eq("rank", rank);
        paid.push(rank + "등 " + u.name + " +" + add + "SP");
        console.log("[finalizeWeeklyRanking] 포인트 지급:", rank + "등", u.name, "+" + add + "SP");
      } catch (ePay) {
        const msg = ePay && ePay.message ? ePay.message : String(ePay);
        await supabase
          .from("weekly_ranking_awards")
          .update({ status: "failed", error: msg.slice(0, 500) })
          .eq("week_start", startStr)
          .eq("rank", rank);
        console.error("[finalizeWeeklyRanking] 포인트 지급 실패(수동 확인 필요):", rank + "등", u.name, msg);
      }
    }
    console.log("[finalizeWeeklyRanking] 완료", { startStr, endStr, paid });
  }
);

// ---------- STELVIO 랭킹 보드 (피크 파워 W/kg 기반) ----------
const DURATION_FIELDS = {
  "1min": "max_1min_watts",
  "5min": "max_5min_watts",
  "10min": "max_10min_watts",
  "20min": "max_20min_watts",
  "40min": "max_40min_watts",
  "60min": "max_60min_watts",
  max: "max_watts",
};

/** 구간별 심박 피크 필드 (로그 집계·코호트 평균 심박용) */
const DURATION_HR_FIELDS = {
  "1min": "max_hr_1min",
  "5min": "max_hr_5min",
  "10min": "max_hr_10min",
  "20min": "max_hr_20min",
  "40min": "max_hr_40min",
  "60min": "max_hr_60min",
};

/** Andrew Coggan World Class 한계치 - 초과 시 센서 오류(이상치)로 간주. W/kg OR 절대 W 중 하나라도 초과하면 제외 */
const PEAK_POWER_LIMITS = {
  max: { wkg: 25.0, watts: 2200 },
  "1min": { wkg: 12.0, watts: 900 },
  "5min": { wkg: 8.0, watts: 700 },
  "10min": { wkg: 7.0, watts: 600 },
  "20min": { wkg: 6.5, watts: 550 },
  "40min": { wkg: 6.0, watts: 500 },
  "60min": { wkg: 5.8, watts: 450 },
};

const POWER_SPIKE_THRESHOLD_W = 2000;
const POWER_SPIKE_JUMP_W = 1000;
const HR_MAX_BPM = 220;
/** 심박 스파이크: 1초 만에 HR_SPIKE_JUMP_BPM 이상 튀는 값 → 인접 평균으로 대체 */
const HR_SPIKE_JUMP_BPM = 25;
const DEFAULT_FTP_W = 150;
const DEFAULT_MAX_HR = 190;

/**
 * 1초 단위 Raw Data에서 2000W 초과 스파이크 및 1초 만에 1000W 이상 튀는 값을 직전 3초·직후 3초 평균으로 대체
 * @param {number[]} rawDataArray - 1초당 1개 파워 값 배열
 * @returns {number[]} 스파이크 보간된 배열 (원본 변경 없음)
 */
function smoothPowerSpikes(rawDataArray) {
  if (!rawDataArray || rawDataArray.length === 0) return rawDataArray;
  const arr = rawDataArray.map((v) => Number(v) || 0);
  const len = arr.length;
  for (let i = 0; i < len; i++) {
    const prev = i > 0 ? arr[i - 1] : arr[i];
    const isOverThreshold = arr[i] > POWER_SPIKE_THRESHOLD_W;
    const isSpikeJump = i > 0 && Math.abs(arr[i] - prev) > POWER_SPIKE_JUMP_W;
    if (!isOverThreshold && !isSpikeJump) continue;
    const before = [];
    for (let b = 1; b <= 3; b++) {
      if (i - b >= 0) before.push(arr[i - b]);
    }
    const after = [];
    for (let a = 1; a <= 3; a++) {
      if (i + a < len) after.push(arr[i + a]);
    }
    const combined = [...before, ...after];
    arr[i] = combined.length > 0
      ? Math.round(combined.reduce((s, v) => s + v, 0) / combined.length)
      : POWER_SPIKE_THRESHOLD_W;
  }
  return arr;
}

/**
 * 심박 스트림에서 평균 대비 갑자기 튀는 값(스파이크) 제거 → 인접값 평균으로 대체
 * - 1초 만에 HR_SPIKE_JUMP_BPM(25) 이상 변동 시 스파이크로 간주
 * - 220bpm 초과도 스파이크로 간주
 * @param {number[]} rawHrArray - 1초당 1개 심박 값 배열
 * @returns {number[]} 스파이크 보간된 배열
 */
function smoothHeartRateSpikes(rawHrArray) {
  if (!rawHrArray || rawHrArray.length === 0) return rawHrArray || [];
  const arr = rawHrArray.map((v) => Number(v) || 0);
  const len = arr.length;
  for (let i = 0; i < len; i++) {
    const prev = i > 0 ? arr[i - 1] : arr[i];
    const isOverMax = arr[i] > HR_MAX_BPM;
    const isSpikeJump = i > 0 && Math.abs(arr[i] - prev) > HR_SPIKE_JUMP_BPM;
    if (!isOverMax && !isSpikeJump) continue;
    const before = [];
    for (let b = 1; b <= 3; b++) {
      if (i - b >= 0 && arr[i - b] > 0 && arr[i - b] <= HR_MAX_BPM) before.push(arr[i - b]);
    }
    const after = [];
    for (let a = 1; a <= 3; a++) {
      if (i + a < len && arr[i + a] > 0 && arr[i + a] <= HR_MAX_BPM) after.push(arr[i + a]);
    }
    const combined = [...before, ...after];
    arr[i] = combined.length > 0
      ? Math.round(combined.reduce((s, v) => s + v, 0) / combined.length)
      : (prev > 0 && prev <= HR_MAX_BPM ? prev : 0);
  }
  return arr;
}

/**
 * users/yearly_peaks/{year}에서 max_hr 조회. 없으면 null.
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} userId
 * @param {number|string} year - 라이딩 연도 (스트림 날짜에서 파싱)
 * @returns {Promise<number|null>}
 */
async function getMaxHRForYear(db, userId, year) {
  if (!db || !userId || year == null) return null;
  try {
    const yearStr = String(year);
    const ref = db.collection("users").doc(userId).collection("yearly_peaks").doc(yearStr);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const data = snap.data();
    const maxHr = data && (data.max_hr != null || data.max_heartrate != null)
      ? Number(data.max_hr ?? data.max_heartrate)
      : null;
    return maxHr != null && maxHr > 0 ? maxHr : null;
  } catch (e) {
    console.warn("[getMaxHRForYear] 조회 실패:", userId, year, e.message);
    return null;
  }
}

/** Max HR from user logs in the last 365 days (server local date). */
async function getMaxHRRolling365FromLogs(db, userId) {
  if (!db || !userId) return null;
  const pad = (n) => String(n).padStart(2, "0");
  const localYmd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const end = new Date();
  const start = new Date(end.getTime());
  start.setDate(start.getDate() - 365);
  const startStr = localYmd(start);
  const endStr = localYmd(end);
  const coll = db.collection("users").doc(userId).collection("logs");
  const seen = new Set();
  let bestHr = 0;
  const considerLog = (d) => {
    const hr = Math.max(
      Number(d.max_hr_5sec) || 0,
      Number(d.max_hr) || 0,
      Number(d.max_heartrate) || 0
    );
    if (hr > 0 && hr <= HR_MAX_BPM && hr > bestHr) bestHr = hr;
  };
  const consider = (docSnap) => considerLog(docSnap.data() || {});

  const supabaseLogs = await tryFetchCyclingLogsFromSupabaseRidesInRange(
    userId,
    startStr,
    endStr
  );
  if (supabaseLogs) {
    supabaseLogs.forEach((d) => considerLog(d));
    return bestHr > 0 ? bestHr : null;
  }

  try {
    const startDate = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
    const endDate = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59, 999);
    const snap1 = await coll
      .where("date", ">=", admin.firestore.Timestamp.fromDate(startDate))
      .where("date", "<=", admin.firestore.Timestamp.fromDate(endDate))
      .get();
    snap1.forEach((doc) => {
      seen.add(doc.id);
      consider(doc);
    });
  } catch (e) {
    console.warn("[getMaxHRRolling365FromLogs] Timestamp query:", e.message);
  }
  try {
    const snap2 = await coll.where("date", ">=", startStr).where("date", "<=", endStr).get();
    snap2.forEach((doc) => {
      if (seen.has(doc.id)) return;
      consider(doc);
    });
  } catch (e) {
    console.warn("[getMaxHRRolling365FromLogs] string query:", e.message);
  }
  return bestHr > 0 ? bestHr : null;
}

/**
 * FTP Fallback: 사용자 프로필 FTP 없으면 20분 MMP의 95% 또는 기본값 150W
 * @param {Object} userData - users 문서 데이터
 * @param {number[]} [wattsArray] - 파워 스트림 (20분 MMP 계산용)
 * @returns {number} FTP (W)
 */
function getFTPWithFallback(userData, wattsArray) {
  const ftp = Number(userData?.ftp) || 0;
  if (ftp > 0) return ftp;
  if (wattsArray && wattsArray.length >= 1200) {
    const smoothed = smoothPowerSpikes(wattsArray);
    const max20min = calculateMaxAveragePower(smoothed, 1200);
    if (max20min > 0) return Math.round(max20min * 0.95);
  }
  return DEFAULT_FTP_W;
}

/**
 * 심박 스트림 노이즈 필터: 220bpm 초과 무시 (null로 대체하여 해당 초는 HR 존 계산에서 제외)
 * @param {number[]} hrArray
 * @returns {number[]} 필터된 배열 (무효값은 -1로 표시하여 무시)
 */
function filterHRWithNoise(hrArray) {
  if (!hrArray || hrArray.length === 0) return [];
  return hrArray.map((v) => {
    const n = Number(v) || 0;
    if (n <= 0 || n > HR_MAX_BPM) return -1;
    return n;
  });
}

/**
 * Coggan 7-Zone: 파워(W) → 존 인덱스 (0=Coasting, 1~7)
 * Z0: 0W, Z1: <55%, Z2: 56-75%, Z3: 76-90%, Z4: 91-105%, Z5: 106-120%, Z6: 121-150%, Z7: >150%
 */
function getPowerZoneIndex(powerW, ftp) {
  const p = Number(powerW) || 0;
  if (p <= 0) return 0;
  if (!ftp || ftp <= 0) return 1;
  const pct = (p / ftp) * 100;
  if (pct < 55) return 1;
  if (pct <= 75) return 2;
  if (pct <= 90) return 3;
  if (pct <= 105) return 4;
  if (pct <= 120) return 5;
  if (pct <= 150) return 6;
  return 7;
}

/**
 * 심박 존: Max HR 기준 5존
 * Z1: 50-60%, Z2: 60-70%, Z3: 70-80%, Z4: 80-90%, Z5: 90-100%
 */
function getHRZoneIndex(hrBpm, maxHr) {
  const hr = Number(hrBpm) || 0;
  if (hr <= 0 || !maxHr || maxHr <= 0) return null;
  const pct = (hr / maxHr) * 100;
  if (pct < 50) return null;
  if (pct < 60) return 1;
  if (pct < 70) return 2;
  if (pct < 80) return 3;
  if (pct < 90) return 4;
  if (pct <= 100) return 5;
  return null;
}

/**
 * 파워 스트림에서 존별 누적 시간(초) 계산. 노이즈 필터 적용된 smoothPowerSpikes 결과 사용.
 */
function calculateTimeInPowerZones(wattsArray, ftp) {
  const zones = { z0: 0, z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };
  if (!wattsArray || wattsArray.length === 0 || !ftp || ftp <= 0) return zones;
  wattsArray.forEach((w) => {
    const idx = getPowerZoneIndex(w, ftp);
    zones[`z${idx}`] = (zones[`z${idx}`] || 0) + 1;
  });
  return zones;
}

/**
 * 심박 스트림에서 존별 누적 시간(초) 계산. 220bpm 초과 무시.
 */
function calculateTimeInHRZones(hrArray, maxHr) {
  const zones = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 };
  if (!hrArray || hrArray.length === 0 || !maxHr || maxHr <= 0) return zones;
  const filtered = filterHRWithNoise(hrArray);
  filtered.forEach((hr) => {
    if (hr < 0) return;
    const idx = getHRZoneIndex(hr, maxHr);
    if (idx != null) zones[`z${idx}`] = (zones[`z${idx}`] || 0) + 1;
  });
  return zones;
}

/**
 * 스트림 데이터로 Power/HR 존 시간 계산.
 * HR max: rolling 365d from user logs; current stream can raise it.
 * @param {Object} opts - { wattsArray, hrArray, ftp, userId, db, dateStr }
 * @returns {Promise<{ power: Object, hr: Object }>}
 */
async function calculateZoneTimesFromStreams(opts) {
  const { wattsArray, hrArray, ftp, userId, db } = opts;
  const powerZones = { z0: 0, z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };
  const hrZones = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 };

  const effectiveFtp = ftp > 0 ? ftp : DEFAULT_FTP_W;
  const smoothedWatts = wattsArray && wattsArray.length > 0 ? smoothPowerSpikes(wattsArray) : [];
  if (smoothedWatts.length > 0) {
    Object.assign(powerZones, calculateTimeInPowerZones(smoothedWatts, effectiveFtp));
  }

  let maxHr = DEFAULT_MAX_HR;
  let rollingHr = 0;
  if (userId && db) {
    const fromRolling = await getMaxHRRolling365FromLogs(db, userId);
    if (fromRolling != null && fromRolling > 0) rollingHr = fromRolling;
  }
  if (rollingHr > 0) maxHr = rollingHr;
  if (hrArray && hrArray.length > 0) {
    const fromStream = Math.max(...hrArray.map((v) => Number(v) || 0).filter((v) => v > 0 && v <= HR_MAX_BPM));
    if (fromStream > maxHr) maxHr = fromStream;
  }
  if (hrArray && hrArray.length > 0) {
    Object.assign(hrZones, calculateTimeInHRZones(hrArray, maxHr));
  }

  return { power: powerZones, hr: hrZones };
}

/**
 * 피크 파워 기록 검증 (World Class 한계치 초과 시 false)
 * @param {string} durationType - "5min"|"10min"|"20min"|"40min"|"60min"|"max"
 * @param {number} watts - 절대 파워 (W)
 * @param {number} weightKg - 체중 (kg), Floor 45 적용 후
 * @returns {boolean} true=유효, false=이상치
 */
function validatePeakPowerRecord(durationType, watts, weightKg) {
  const limit = PEAK_POWER_LIMITS[durationType];
  if (!limit || !weightKg || weightKg <= 0) return true;
  const wkg = watts / weightKg;
  if (wkg > limit.wkg) return false;
  if (watts > limit.watts) return false;
  return true;
}

/** 의심 기록을 suspicious_power_records에 Pending으로 저장 */
async function saveSuspiciousPowerRecord(db, { userId, year, date, durationType, watts, wkg, weightKg, source, activityId, logId, activityType }) {
  try {
    await db.collection("suspicious_power_records").add({
      userId,
      year,
      date: date || null,
      durationType,
      watts,
      wkg,
      weightKg,
      source: source || "unknown",
      activity_type: activityType ?? null, // 로그분석 시 다른 데이터 유입 확인용
      activity_id: activityId || null,
      log_id: logId || null,
      status: "pending",
      created_at: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.warn("[saveSuspiciousPowerRecord] 저장 실패:", e.message);
  }
}

/** 로그의 피크 파워를 검증 후 연간 최고 기록에 업서트. 무효 시 suspicious_power_records에 Pending 저장
 * weight: log.weight 우선, 없으면 userData.weight 사용 (W/kg 산출 정확도) */
async function upsertYearlyPeakFromLog(db, userId, userData, logData, logId) {
  if (!isCyclingForMmp(logData)) return; // Run 등 비사이클링 Strava 로그는 MMP 제외
  const rawWeight = Number(logData.weight || userData.weight || userData.weightKg || 0);
  if (rawWeight <= 0) return;
  const weightKg = Math.max(rawWeight, 45);
  const dateStr = logData.date || "";
  const year = dateStr ? parseInt(dateStr.substring(0, 4), 10) : new Date().getFullYear();
  if (isNaN(year)) return;
  const source = String(logData.source || "stelvio").toLowerCase();

  const validRecords = {};
  for (const [durationType, field] of Object.entries(DURATION_FIELDS)) {
    const watts = Number(logData[field]) || 0;
    if (watts <= 0) continue;
    const valid = validatePeakPowerRecord(durationType, watts, weightKg);
    if (!valid) {
      const wkg = Math.round((watts / weightKg) * 100) / 100;
      await saveSuspiciousPowerRecord(db, {
        userId,
        year,
        date: dateStr,
        durationType,
        watts,
        wkg,
        weightKg,
        source,
        activityId: logData.activity_id || null,
        logId,
        activityType: logData.activity_type ?? (source === "strava" ? "Unknown" : "Stelvio"),
      });
      continue;
    }
    const wkg = Math.round((watts / weightKg) * 100) / 100;
    validRecords[field] = { watts, wkg };
  }

  const activityTypeForMmp = String(logData.activity_type || (source === "strava" ? "Unknown" : "Stelvio")).trim() || null;

  const yearlyRef = db.collection("users").doc(userId).collection("yearly_peaks").doc(String(year));
  const snap = await yearlyRef.get();
  const current = snap.exists ? snap.data() : {};
  const merged = {
    year,
    weight_kg: weightKg,
    updated_at: admin.firestore.FieldValue.serverTimestamp(),
    activity_type: activityTypeForMmp, // 로그분석 시 다른 데이터 유입 확인용
  };
  let changed = false;
  for (const [field, { watts, wkg }] of Object.entries(validRecords)) {
    const prevWatts = Number(current[field]) || 0;
    if (watts > prevWatts) {
      merged[field] = watts;
      merged[field.replace("_watts", "_wkg")] = wkg;
      changed = true;
    }
  }
  // max_hr: 5초 평균 최대 우선(max_hr_5sec), 없으면 max_hr/max_heartrate (프로필 화면 표시용)
  // max_hr_date: 해당 max_hr 달성일
  const logMaxHr = Number(logData.max_hr_5sec ?? logData.max_hr ?? logData.max_heartrate) || 0;
  if (logMaxHr > 0) {
    const prevMaxHr = Number(current.max_hr) || 0;
    if (logMaxHr > prevMaxHr) {
      merged.max_hr = logMaxHr;
      merged.max_hr_date = dateStr || null;
      changed = true;
    }
  }
  if (changed) await yearlyRef.set(merged, { merge: true });
}

/** Asia/Seoul 기준 월간 구간 (YYYY-MM-DD) */
function getMonthRangeSeoul(year, month) {
  const y = year != null ? year : new Date().getFullYear();
  const m = month != null ? month : new Date().getMonth() + 1;
  const pad = (n) => String(n).padStart(2, "0");
  const startStr = `${y}-${pad(m)}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const endStr = `${y}-${pad(m)}-${pad(lastDay)}`;
  return { startStr, endStr };
}

/** Asia/Seoul 기준 연간 구간 (YYYY-MM-DD) */
function getYearRangeSeoul(year) {
  const y = year != null ? year : new Date().getFullYear();
  const pad = (n) => String(n).padStart(2, "0");
  return { startStr: `${y}-01-01`, endStr: `${y}-12-31` };
}

/**
 * 서울 달력 YYYY-MM-DD에 delta일 가감 (Asia/Seoul 고정, 한국 DST 없음).
 * Cloud Functions 런타임 타임존과 무관하게 start/end 와 listInclusiveYmdsSeoul 일수를 맞춤.
 */
function addDaysSeoulYmd(ymdStr, deltaDays) {
  const msPerDay = 86400000;
  const t = new Date(`${ymdStr}T12:00:00+09:00`).getTime() + deltaDays * msPerDay;
  return new Date(t).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

/** Asia/Seoul 달력 기준 오늘 포함 역산 최근 30일 (YYYY-MM-DD). 거리 등 비피크 랭킹용. */
function getRolling30DaysRangeSeoul() {
  const endStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const startStr = addDaysSeoulYmd(endStr, -29);
  return { startStr, endStr };
}

/** Asia/Seoul 달력 기준 오늘 포함 역산 최근 28일(7×4주). legacy·기타 용도 — 독주·CYCLE 피크는 getRolling90DaysRangeSeoul. */
function getRolling28DaysRangeSeoul() {
  const endStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const startStr = addDaysSeoulYmd(endStr, -27);
  return { startStr, endStr };
}

/** CYCLE 피크·GC·헵타곤 rollup — 오늘 포함 최근 90일 */
function getRolling90DaysRangeSeoul() {
  const endStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const startStr = addDaysSeoulYmd(endStr, -89);
  return { startStr, endStr };
}

/** Asia/Seoul 달력 기준 오늘 포함 역산 최근 약 6개월(183일, YYYY-MM-DD). 1시간 항속·맞춤 필터 60분 피크와 동일. */
function getRolling183DaysRangeSeoul() {
  const endStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const startStr = addDaysSeoulYmd(endStr, -182);
  return { startStr, endStr };
}

/** 03:20 KST 헵타곤 배치 직후부터 요구되는 최소 asOfSeoul (YYYY-MM-DD) */
function getMinHeptagonSnapshotAsOfSeoulYmd() {
  const now = Date.now();
  const kstNow = new Date(now + 9 * 3600000);
  const todayHept = Date.UTC(
    kstNow.getUTCFullYear(),
    kstNow.getUTCMonth(),
    kstNow.getUTCDate(),
    18,
    20,
    0
  );
  const lastHept = todayHept <= now ? todayHept : todayHept - 86400000;
  return new Date(lastHept).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

/** 대시보드·오픈라이딩과 동일 — 평지 항속(km/h) 역산 */
function calculateSpeedOnFlat(power, weight) {
  const P = Number(power);
  const m = Number(weight);
  if (!Number.isFinite(P) || P <= 0 || !Number.isFinite(m) || m <= 0) return 0;
  const rho = 1.225;
  const g = 9.81;
  const Crr = 0.0045;
  let CdA = 0.328 + (m - 70) * 0.0012;
  if (CdA < 0.22) CdA = 0.22;
  if (CdA > 0.42) CdA = 0.42;
  const powerAtV = (vMs) => 0.5 * rho * CdA * vMs * vMs * vMs + Crr * m * g * vMs;
  let lo = 0.1;
  let hi = 40;
  for (let i = 0; i < 55; i++) {
    const mid = (lo + hi) / 2;
    if (powerAtV(mid) < P) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) / 2) * 3.6;
}

/**
 * 대시보드 「나의 1시간 항속 능력」과 동일 (rankingDayRollup 공용 산식).
 */
function computeOneHourSustainedSpeedKmhFromBuckets(userData, bucketSnaps, startStr, endStr) {
  let peak60 = 0;
  const rawW =
    Number(
      userData &&
        (userData.weight != null
          ? userData.weight
          : userData.weightKg != null
            ? userData.weightKg
            : userData.weight_kg)
    ) || 0;
  const weightKgFall = rawW > 0 ? Math.max(rawW, 45) : 70;
  (bucketSnaps || []).forEach((snap) => {
    if (!snap || !snap.exists) return;
    const row = snap.data() || {};
    const ymd = row.ymd || snap.id || "";
    if (!ymd || ymd < startStr || ymd > endStr) return;
    const wRaw = Number(row.max_60min_watts) || 0;
    const w = rankingDayRollup.peak60minWattsFromLogValidated(
      { max_60min_watts: wRaw, max_40min_watts: row.max_40min_watts, max_20min_watts: row.max_20min_watts, max_10min_watts: row.max_10min_watts },
      weightKgFall
    );
    if (w > peak60) peak60 = w;
  });
  const m = rankingDayRollup.buildPersonalSpeedMetricsFromUserAndPeak60(userData, peak60, "");
  if (!m) return { speedKmh: 0, referenceWatts: 0, weightKg: 0 };
  return { speedKmh: m.speedKmh, referenceWatts: m.referenceWatts, weightKg: m.weightKg };
}

/** @deprecated 랭킹 명예의 전당(365d 롤링 피크) 집계 폐지. HR 등 레거시 참조용만 유지. */
function getRolling365DaysRangeSeoul() {
  const endStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const startStr = addDaysSeoulYmd(endStr, -364);
  return { startStr, endStr };
}

/** 생년월일 기준 연령대: Bianco(≤39), Rosa(40~49), Infinito(50~59), Leggenda(≥60) - 일반부용 */
function getAgeCategory(birthYear) {
  if (birthYear == null || birthYear === "") return null;
  const y = Number(birthYear);
  if (isNaN(y)) return null;
  const thisYear = new Date().getFullYear();
  const age = thisYear - y;
  if (age <= 39) return "Bianco";
  if (age <= 49) return "Rosa";
  if (age <= 59) return "Infinito";
  return "Leggenda";
}

/** challenge 기준 리그 분류: Elite/PRO → Assoluto(선수부), Fitness/GranFondo/Racing → Bianco/Rosa/Infinito/Leggenda(일반부) */
function getLeagueCategory(challenge, birthYear) {
  const ch = String(challenge || "").trim();
  if (ch === "Elite" || ch === "PRO") return "Assoluto";
  const ageCat = getAgeCategory(birthYear);
  return ageCat; // Bianco, Rosa, Infinito, Leggenda
}

/** 연간 구간 여부 (YYYY-01-01 ~ YYYY-12-31) */
function isYearlyRange(startStr, endStr) {
  if (!startStr || !endStr) return false;
  const m = startStr.match(/^(\d{4})-01-01$/);
  const m2 = endStr.match(/^(\d{4})-12-31$/);
  return m && m2 && m[1] === m2[1];
}

/** 사용자별 해당 기간 내 최고 피크 파워(W) 및 W/kg. Weight Floor 45kg, validatePeakPowerRecord 적용.
 *  연간(명예의 전당)일 때는 yearly_peaks에서 조회(사전 집계 데이터, 서버 부하 최소화)
 *  보안: 현재 연도는 yearly_peaks와 logs를 재검증하여 yearly_peaks 누락 시 logs 최대치 반영 */
async function getPeakPowerForUser(db, userId, userData, startStr, endStr, durationType) {
  const field = DURATION_FIELDS[durationType];
  if (!field) return null;
  const rawWeight = Number(userData.weight || userData.weightKg || 0);
  if (rawWeight <= 0) return null;
  const weightKg = Math.max(rawWeight, 45);

  if (isYearlyRange(startStr, endStr)) {
    const year = startStr.substring(0, 4);
    const yearlyRef = db.collection("users").doc(userId).collection("yearly_peaks").doc(year);
    const yearlySnap = await yearlyRef.get();
    let watts = 0;
    let wkgVal = 0;
    if (yearlySnap.exists) {
      const d = yearlySnap.data();
      watts = Number(d[field]) || 0;
      wkgVal = Number(d[field.replace("_watts", "_wkg")]) || (watts > 0 ? Math.round((watts / weightKg) * 100) / 100 : 0);
    }
    // 보안: 현재 연도는 logs와 재검증 (onUserLogWritten 누락·트리거 배포 전 로그 등 방지)
    const isCurrentYear = year === String(new Date().getFullYear());
    if (isCurrentYear) {
      const logs = await fetchCyclingLogsInDateRangeRouted(db, userId, startStr, endStr);
      let maxWattsFromLogs = 0;
      let maxHrFromLogs = 0;
      let maxHrDateFromLogs = null;
      let contributingActivityType = null;
      logs.forEach((d) => {
        if (!isCyclingForMmp(d)) return;
        const w = Number(d[field]) || 0;
        if (w > 0 && validatePeakPowerRecord(durationType, w, weightKg) && w > maxWattsFromLogs) {
          maxWattsFromLogs = w;
          contributingActivityType = d.activity_type ?? (String(d.source || "").toLowerCase() === "strava" ? "Unknown" : "Stelvio");
        }
        const hr = Number(d.max_hr_5sec ?? d.max_hr ?? d.max_heartrate) || 0;
        if (hr > 0 && hr > maxHrFromLogs) {
          maxHrFromLogs = hr;
          maxHrDateFromLogs = (d.date && String(d.date).trim()) || null;
        }
      });
      const currentMaxHr = yearlySnap.exists ? Number(yearlySnap.data().max_hr) || 0 : 0;
      const shouldUpdateMaxHr = maxHrFromLogs > currentMaxHr;
      const powerNeedsCorrection = maxWattsFromLogs > watts;
      if (powerNeedsCorrection) {
        watts = maxWattsFromLogs;
        wkgVal = Math.round((maxWattsFromLogs / weightKg) * 100) / 100;
      }
      if (powerNeedsCorrection || shouldUpdateMaxHr) {
        // yearly_peaks 보정 (향후 조회 시 로그 스캔 불필요, max_hr 포함)
        try {
          const wkgField = field.replace("_watts", "_wkg");
          const updateData = {
            year: parseInt(year, 10),
            [field]: watts,
            [wkgField]: wkgVal,
            weight_kg: weightKg,
            updated_at: admin.firestore.FieldValue.serverTimestamp(),
            activity_type: contributingActivityType ?? null,
          };
          if (shouldUpdateMaxHr) {
            updateData.max_hr = maxHrFromLogs;
            if (maxHrDateFromLogs) updateData.max_hr_date = maxHrDateFromLogs;
          }
          await yearlyRef.set(updateData, { merge: true });
        } catch (e) {
          console.warn("[getPeakPowerForUser] yearly_peaks 보정 실패:", userId, year, e.message);
        }
      }
    }
    if (watts <= 0 || wkgVal <= 0) return null;
    return { watts, wkg: wkgVal, weightKg };
  }

  const logs = await fetchCyclingLogsInDateRangeRouted(db, userId, startStr, endStr);

  let maxWatts = 0;
  logs.forEach((d) => {
    if (!isCyclingForMmp(d)) return;
    const watts = Number(d[field]) || 0;
    if (watts <= 0) return;
    if (!validatePeakPowerRecord(durationType, watts, weightKg)) return;
    if (watts > maxWatts) maxWatts = watts;
  });
  if (maxWatts <= 0) return null;
  const wkg = Math.round((maxWatts / weightKg) * 100) / 100;
  return { watts: maxWatts, wkg, weightKg };
}

const PEAK_POWER_BATCH_SIZE = 50;

/** 기간 내 싸이클링 로그에서 duration별 최고 심박(bpm) */
async function getPeakHrForUser(db, userId, startStr, endStr, durationType) {
  const field = DURATION_HR_FIELDS[durationType];
  if (!field) return null;
  const logs = await fetchCyclingLogsInDateRangeRouted(db, userId, startStr, endStr);
  let maxHr = 0;
  logs.forEach((d) => {
    if (!isCyclingForMmp(d)) return;
    const dateStr = normalizeLogDateToSeoulYmd(d.date);
    if (!dateStr || dateStr < startStr || dateStr > endStr) return;
    const hr = Number(d[field]) || 0;
    if (hr < 40 || hr > HR_MAX_BPM) return;
    if (hr > maxHr) maxHr = hr;
  });
  if (maxHr <= 0) return null;
  return { hr: maxHr };
}

/** 전체 사용자 대상 duration별 피크 심박 산술평균 (랭킹과 동일 성별·리그 필터)
 * [비용절감] usersSnap을 외부에서 주입받아 중복 users.get() 방지 */
async function getCohortAvgPeakHrBpm(db, startStr, endStr, durationType, genderFilter, usersSnap = null) {
  if (!DURATION_HR_FIELDS[durationType]) return null;
  const snap = usersSnap ?? await db.collection("users").get();
  const docs = snap.docs;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < docs.length; i += PEAK_POWER_BATCH_SIZE) {
    const batch = docs.slice(i, i + PEAK_POWER_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (doc) => {
        const userId = doc.id;
        const data = doc.data();
        const gender = String(data.gender || data.sex || "").toLowerCase();
        if (genderFilter && genderFilter !== "all") {
          const g = genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
          const match = gender === "m" || gender === "male" || gender === "남" ? "male" : (gender === "f" || gender === "female" || gender === "여" ? "female" : null);
          if (match !== g) return null;
        }
        const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
        const challenge = data.challenge || "Fitness";
        const leagueCategory = getLeagueCategory(challenge, birthYear);
        if (!leagueCategory) return null;
        const peak = await getPeakHrForUser(db, userId, startStr, endStr, durationType);
        if (!peak || peak.hr <= 0) return null;
        return peak.hr;
      })
    );
    results.forEach((h) => { if (h != null) { sum += h; n++; } });
  }
  if (n === 0) return null;
  return Math.round((sum / n) * 10) / 10;
}

/** 현재 사용자 조회 순서: 연령·선수부 리그 우선(동기부여·추월은 부문 내 상대), Supremo(전체)는 폴백 */
const PEAK_RANKING_USER_LOOKUP_ORDER = ["Assoluto", "Bianco", "Rosa", "Infinito", "Leggenda", "Supremo"];

/** 피크 파워 랭킹 엔트리 (기간·종목·성별·연령대별)
 * [비용절감] usersSnap을 외부에서 주입받아 중복 users.get() 방지 */
async function getPeakPowerRankingEntries(db, startStr, endStr, durationType, genderFilter, usersSnap = null) {
  const snap = usersSnap ?? await db.collection("users").get();
  const docs = snap.docs;
  const entries = [];
  for (let i = 0; i < docs.length; i += PEAK_POWER_BATCH_SIZE) {
    const batch = docs.slice(i, i + PEAK_POWER_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (doc) => {
        const userId = doc.id;
        const data = doc.data();
        if (!isRankingEligibleUserData(data)) return null;
        const name = data.name || "(이름 없음)";
        const gender = String(data.gender || data.sex || "").toLowerCase();
        if (genderFilter && genderFilter !== "all") {
          const g = genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
          const match = gender === "m" || gender === "male" || gender === "남" ? "male" : (gender === "f" || gender === "female" || gender === "여" ? "female" : null);
          if (match !== g) return null;
        }
        const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
        const challenge = data.challenge || "Fitness";
        const leagueCategory = getLeagueCategory(challenge, birthYear);
        if (!leagueCategory) return null;
        const peak = await getPeakPowerForUser(db, userId, data, startStr, endStr, durationType);
        if (!peak || peak.wkg <= 0) return null;
        return {
          userId,
          name,
          wkg: peak.wkg,
          watts: peak.watts,
          weightKg: peak.weightKg,
          ageCategory: leagueCategory,
          gender,
          is_private: privacyFlagFromFirestoreDoc(data),
          profileImageUrl: profileImageUrlFromUserData(data),
          ...rankingUserStatusFieldsFromData(data),
        };
      })
    );
    results.forEach((r) => { if (r) entries.push(r); });
  }
  entries.sort((a, b) => b.wkg - a.wkg);
  const withRank = entries.map((e, i) => ({ ...e, rank: i + 1 }));
  const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  withRank.forEach((e) => {
    if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
  });
  return { entries: withRank, byCategory };
}

/** 주간 TSS 랭킹 보드: 주간 마일리지 TOP10과 동일한 TSS 합산 규칙(getWeeklyTssForUser), 성별·리그 분류는 피크 파워와 동일
 * [비용절감] usersSnap을 외부에서 주입받아 중복 users.get() 방지 */
async function getWeeklyTssRankingBoardEntries(db, startStr, endStr, genderFilter, usersSnap = null) {
  return weeklyTssRankingBuilder.buildWeeklyTssRankingBoardEntries(
    db,
    startStr,
    endStr,
    genderFilter,
    usersSnap
  );
}

/** 개인: 최근 30일(서울) 라이딩 거리 합 — 성별·리그 분류는 주간 TSS 랭킹과 동일
 * [비용절감] usersSnap을 외부에서 주입받아 중복 users.get() 방지 */
async function getRolling30dDistanceRankingBoardEntries(db, startStr, endStr, genderFilter, usersSnap = null) {
  const snap = usersSnap ?? await db.collection("users").get();
  const docs = snap.docs;
  const entries = [];
  for (let i = 0; i < docs.length; i += WEEKLY_TSS_BATCH_SIZE) {
    const batch = docs.slice(i, i + WEEKLY_TSS_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (doc) => {
        const userId = doc.id;
        const data = doc.data();
        if (!isRankingEligibleUserData(data)) return null;
        const name = data.name || "(이름 없음)";
        const gender = String(data.gender || data.sex || "").toLowerCase();
        if (genderFilter && genderFilter !== "all") {
          const g = genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
          const match = gender === "m" || gender === "male" || gender === "남" ? "male" : (gender === "f" || gender === "female" || gender === "여" ? "female" : null);
          if (match !== g) return null;
        }
        const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
        const challenge = data.challenge || "Fitness";
        const leagueCategory = getLeagueCategory(challenge, birthYear);
        if (!leagueCategory) return null;
        const totalKmRaw = await getRolling30dCyclingKmForUser(db, userId, startStr, endStr, data);
        if (totalKmRaw <= 0) return null;
        const totalKm = Math.round(totalKmRaw * 100) / 100;
        return {
          userId,
          name,
          totalKm,
          ageCategory: leagueCategory,
          gender,
          is_private: privacyFlagFromFirestoreDoc(data),
          profileImageUrl: profileImageUrlFromUserData(data),
          ...rankingUserStatusFieldsFromData(data),
        };
      })
    );
    results.forEach((r) => { if (r) entries.push(r); });
  }
  entries.sort((a, b) => b.totalKm - a.totalKm);
  const withRank = entries.map((e, i) => ({ ...e, rank: i + 1 }));
  const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  withRank.forEach((e) => {
    if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
  });
  return { entries: withRank, byCategory };
}

/**
 * 항속 보드: 대시보드와 동일(getUserTrainingLogs 400건·6개월·max_60min_watts) 로그 루트로 일괄 산출.
 * @param {{ maxUsers?: number, logBatchSize?: number, syncRollups?: boolean }} [opts]
 */
async function getPersonalSpeedRankingBoardEntriesFromRollups(db, startStr, endStr, genderFilter, usersSnap = null, opts = {}) {
  const snap = usersSnap ?? await db.collection("users").get();
  const docs = snap.docs;
  if (opts && opts.fromRollupsOnly) {
    const rollupMap = await rankingDayRollup.fetchPersonalSpeed6mRollupMap(
      db,
      docs.map((d) => d.id)
    );
    const entries = [];
    for (let di = 0; di < docs.length; di++) {
      const doc = docs[di];
      const userId = doc.id;
      const data = doc.data() || {};
      if (!isRankingEligibleUserData(data)) continue;
      if (!rankingDayRollup.userHasWeightForPersonalSpeed(data)) continue;
      const rollup = rollupMap.get(userId);
      if (
        !rollup ||
        rollup.windowStart !== startStr ||
        rollup.windowEnd !== endStr ||
        !(Number(rollup.speedKmh) > 0)
      ) {
        continue;
      }
      const gender = String(data.gender || data.sex || "").toLowerCase();
      if (genderFilter && genderFilter !== "all") {
        const g = genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
        const match =
          gender === "m" || gender === "male" || gender === "남"
            ? "male"
            : gender === "f" || gender === "female" || gender === "여"
              ? "female"
              : null;
        if (match !== g) continue;
      }
      const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
      const challenge = data.challenge || "Fitness";
      const leagueCategory = getLeagueCategory(challenge, birthYear);
      if (!leagueCategory) continue;
      entries.push({
        userId,
        name: data.name || "(이름 없음)",
        speedKmh: Number(rollup.speedKmh),
        peak60minWatts: Number(rollup.peak60minWatts) || 0,
        referenceWatts: Number(rollup.referenceWatts) || Number(rollup.peak60minWatts) || 0,
        weightKg: Number(rollup.weightKg) || 0,
        ageCategory: leagueCategory,
        gender,
        is_private: privacyFlagFromFirestoreDoc(data),
        profileImageUrl: profileImageUrlFromUserData(data),
        ...rankingUserStatusFieldsFromData(data),
      });
    }
    entries.sort((a, b) => b.speedKmh - a.speedKmh);
    const withRank = entries.map((e, i) => ({ ...e, rank: i + 1 }));
    const byCategory = {
      Supremo: withRank,
      Bianco: [],
      Rosa: [],
      Infinito: [],
      Leggenda: [],
      Assoluto: [],
    };
    withRank.forEach((e) => {
      if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
    });
    return { entries: withRank, byCategory };
  }
  const logBatchSize =
    opts && opts.logBatchSize != null && Number.isFinite(Number(opts.logBatchSize))
      ? Math.max(1, Math.floor(Number(opts.logBatchSize)))
      : 25;
  const maxUsers =
    opts && opts.maxUsers != null && Number.isFinite(Number(opts.maxUsers))
      ? Math.max(0, Math.floor(Number(opts.maxUsers)))
      : 0;
  const syncRollups = !opts || opts.syncRollups !== false;

  const candidates = [];
  for (let di = 0; di < docs.length; di++) {
    const doc = docs[di];
    const data = doc.data() || {};
    if (!isRankingEligibleUserData(data)) continue;
    if (!rankingDayRollup.userHasWeightForPersonalSpeed(data)) continue;
    const gender = String(data.gender || data.sex || "").toLowerCase();
    if (genderFilter && genderFilter !== "all") {
      const g = genderFilter === "M" || genderFilter === "male" || genderFilter === "남" ? "male" : "female";
      const match =
        gender === "m" || gender === "male" || gender === "남"
          ? "male"
          : gender === "f" || gender === "female" || gender === "여"
            ? "female"
            : null;
      if (match !== g) continue;
    }
    const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
    const challenge = data.challenge || "Fitness";
    const leagueCategory = getLeagueCategory(challenge, birthYear);
    if (!leagueCategory) continue;
    candidates.push({ doc, data, leagueCategory, gender });
    if (maxUsers > 0 && candidates.length >= maxUsers) break;
  }

  const entries = [];
  for (let ci = 0; ci < candidates.length; ci += logBatchSize) {
    const batch = candidates.slice(ci, ci + logBatchSize);
    /* eslint-disable no-await-in-loop */
    await Promise.all(
      batch.map(async ({ doc, data, leagueCategory, gender }) => {
        const userId = doc.id;
        try {
          const metrics = await rankingDayRollup.computePersonalSpeedMetricsFromLogsDashboardRoute(
            db,
            userId,
            data,
            startStr,
            endStr
          );
          if (!metrics || !(metrics.peak60minWatts > 0) || !(metrics.speedKmh > 0)) return;
          if (syncRollups) {
            await rankingDayRollup.writePersonalSpeed6mRollupDoc(
              db,
              userId,
              data,
              startStr,
              endStr,
              metrics
            );
          }
          entries.push({
            userId,
            name: data.name || "(이름 없음)",
            speedKmh: metrics.speedKmh,
            peak60minWatts: metrics.peak60minWatts,
            referenceWatts: metrics.referenceWatts,
            weightKg: metrics.weightKg,
            ageCategory: leagueCategory,
            gender,
            is_private: privacyFlagFromFirestoreDoc(data),
            profileImageUrl: profileImageUrlFromUserData(data),
            ...rankingUserStatusFieldsFromData(data),
          });
        } catch (ePs) {
          console.warn("[personal_speed] log-route metrics 실패:", userId, ePs.message);
        }
      })
    );
    /* eslint-enable no-await-in-loop */
  }
  entries.sort((a, b) => b.speedKmh - a.speedKmh);
  const withRank = entries.map((e, i) => ({ ...e, rank: i + 1 }));
  const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  withRank.forEach((e) => {
    if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
  });
  return { entries: withRank, byCategory };
}

/** rides.date → 서울 YYYY-MM-DD */
function rideDocDateToSeoulYmd(rideDate) {
  if (!rideDate) return "";
  try {
    let d;
    if (typeof rideDate.toDate === "function") d = rideDate.toDate();
    else if (rideDate instanceof admin.firestore.Timestamp) d = rideDate.toDate();
    else if (rideDate instanceof Date) d = rideDate;
    else if (typeof rideDate === "string") return String(rideDate).slice(0, 10);
    else return "";
    if (!d || isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  } catch (_e) {
    return "";
  }
}

/** users/{uid}/logs 문서 date를 서울 YYYY-MM-DD로 정규화 */
function normalizeLogDateToSeoulYmd(logDate) {
  if (!logDate) return "";
  try {
    if (typeof logDate === "string") {
      const s = String(logDate).trim();
      const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (!m) return s.slice(0, 10);
      return `${m[1]}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
    }
    let d = null;
    if (typeof logDate.toDate === "function") d = logDate.toDate();
    else if (logDate instanceof admin.firestore.Timestamp) d = logDate.toDate();
    else if (logDate instanceof Date) d = logDate;
    if (!d || isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  } catch (_e) {
    return "";
  }
}

/** 로그 거리 km 추출 (legacy distance meters 가능성 보정) */
function extractLogDistanceKm(logData) {
  const km = Number(logData && logData.distance_km);
  if (Number.isFinite(km) && km > 0) return km;
  const raw = Number(logData && logData.distance);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  // legacy 필드가 m 단위인 경우를 보정
  if (raw >= 300) return Math.round((raw / 1000) * 100) / 100;
  return raw;
}

function pickHostRepresentativeDistanceKm(logs, plannedKm) {
  const p = Number(plannedKm) || 0;
  if (!(p > 0)) {
    let maxKm = 0;
    for (const l of logs) {
      const d = extractLogDistanceKm(l);
      if (d > maxKm) maxKm = d;
    }
    return maxKm;
  }
  const lo = p * 0.9;
  const hi = p * 1.1;
  const cands = [];
  for (const l of logs) {
    const d = extractLogDistanceKm(l);
    if (d <= 0) continue;
    if ((d >= lo && d <= hi) || d > p) cands.push(d);
  }
  if (cands.length === 0) return 0;
  cands.sort((a, b) => Math.abs(a - p) - Math.abs(b - p));
  return cands[0] || 0;
}

async function getUserStravaDistanceKmForRideDate(db, userId, ymd, rideData) {
  const logsSnap = await db.collection("users").doc(String(userId).trim()).collection("logs")
    .where("date", "==", ymd)
    .where("source", "==", "strava")
    .get();
  if (logsSnap.empty) return 0;
  const logs = [];
  logsSnap.docs.forEach((doc) => {
    const d = doc.data() || {};
    if (!isCyclingForMmp(d)) return;
    const km = extractLogDistanceKm(d);
    if (km > 0) logs.push(d);
  });
  if (logs.length === 0) return 0;

  const hostUid = String(rideData && rideData.hostUserId ? rideData.hostUserId : "").trim();
  const uid = String(userId).trim();
  if (hostUid && uid === hostUid) {
    return pickHostRepresentativeDistanceKm(logs, Number(rideData && rideData.distance) || 0);
  }

  let sum = 0;
  logs.forEach((l) => {
    sum += extractLogDistanceKm(l);
  });
  return Math.round(sum * 100) / 100;
}

/**
 * onUserLogWritten 오픈라이딩 Strava 거리 sync — Phase 1 기본 OFF (rides 복합 인덱스 오류·Supabase 이관 전).
 * 활성화: OPEN_RIDING_PARTICIPANT_STRAVA_SYNC_ENABLED=1
 */
function isOpenRidingParticipantStravaSyncEnabled() {
  const raw = process.env.OPEN_RIDING_PARTICIPANT_STRAVA_SYNC_ENABLED;
  if (raw == null || String(raw).trim() === "") return false;
  const s = String(raw).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

/**
 * users/{uid}/logs 쓰기 시 오픈 라이딩 합산용 participantStravaReview 자동 동기화.
 * 앱 로그인/상세 진입 여부와 무관하게 서버(Admin SDK)에서 반영.
 */
async function syncOpenRidingParticipantDistanceByLog(db, userId, logData) {
  const source = String(logData && logData.source ? logData.source : "").toLowerCase();
  if (source !== "strava") return;
  if (!isCyclingForMmp(logData || {})) return;
  const ymd = normalizeLogDateToSeoulYmd(logData && logData.date);
  if (!ymd) return;
  const startTs = admin.firestore.Timestamp.fromDate(new Date(`${ymd}T00:00:00+09:00`));
  const endTs = admin.firestore.Timestamp.fromDate(new Date(`${ymd}T23:59:59.999+09:00`));
  const ridesSnap = await db.collection("rides")
    .where("participants", "array-contains", String(userId))
    .where("date", ">=", startTs)
    .where("date", "<=", endTs)
    .get();
  if (ridesSnap.empty) return;

  let batch = db.batch();
  let writes = 0;
  for (const rideDoc of ridesSnap.docs) {
    const ride = rideDoc.data() || {};
    if (String(ride.rideStatus || "active") === "cancelled") continue;
    const rideYmd = rideDocDateToSeoulYmd(ride.date);
    if (!rideYmd || rideYmd !== ymd) continue;
    const participants = Array.isArray(ride.participants) ? ride.participants : [];
    const hasUser = participants.some((p) => String(p || "").trim() === String(userId).trim());
    if (!hasUser) continue;
    const distKm = await getUserStravaDistanceKmForRideDate(db, userId, ymd, ride);
    if (!(distKm > 0)) continue;
    const partRef = db.collection("rides").doc(rideDoc.id).collection("participantStravaReview").doc(String(userId).trim());
    batch.set(partRef, {
      rideDateYmd: ymd,
      distanceKm: distKm,
      source: "strava",
      syncedBy: "functions_onUserLogWritten",
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    writes++;
    if (writes % 450 === 0) {
      await batch.commit();
      batch = db.batch();
    }
  }
  if (writes % 450 !== 0) {
    await batch.commit();
  }
}

/**
 * 과거 오픈 라이딩 participantStravaReview 백필.
 * GET/POST ?secret=INTERNAL_SYNC_SECRET&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&rideId=선택&dryRun=1&cleanMissing=1&limit=300
 */
exports.backfillOpenRidingParticipantStravaReview = onRequest(
  { cors: true, timeoutSeconds: 540 },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    res.set("Access-Control-Allow-Origin", "*");
    const secret = req.query.secret || req.body?.secret || "";
    if (secret !== INTERNAL_SYNC_SECRET) {
      return res.status(403).json({ success: false, error: "인증 필요" });
    }

    const rideId = String(req.query.rideId || req.body?.rideId || "").trim();
    const dryRun = String(req.query.dryRun || req.body?.dryRun || "0") === "1";
    const cleanMissing = String(req.query.cleanMissing || req.body?.cleanMissing || "0") === "1";
    const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit || req.body?.limit || "300", 10) || 300));
    const startDate = String(req.query.startDate || req.body?.startDate || "").trim();
    const endDate = String(req.query.endDate || req.body?.endDate || "").trim();
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;

    const db = admin.firestore();
    /** @type {admin.firestore.QuerySnapshot<admin.firestore.DocumentData>} */
    let ridesSnap;
    if (rideId) {
      const one = await db.collection("rides").doc(rideId).get();
      ridesSnap = {
        docs: one.exists ? [one] : [],
        size: one.exists ? 1 : 0,
        empty: !one.exists,
      };
    } else {
      let s = startDate;
      let e = endDate;
      if (!dateRe.test(s) || !dateRe.test(e)) {
        const now = new Date();
        const today = now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
        const d = new Date(`${today}T00:00:00+09:00`);
        const past = new Date(d.getTime() - (120 * 24 * 60 * 60 * 1000));
        const pad = (n) => String(n).padStart(2, "0");
        s = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}`;
        e = today;
      }
      const tsStart = admin.firestore.Timestamp.fromDate(new Date(`${s}T00:00:00+09:00`));
      const tsEnd = admin.firestore.Timestamp.fromDate(new Date(`${e}T23:59:59.999+09:00`));
      ridesSnap = await db.collection("rides")
        .where("date", ">=", tsStart)
        .where("date", "<=", tsEnd)
        .limit(limit)
        .get();
    }

    let scannedRides = 0;
    let processedRides = 0;
    let participantScans = 0;
    let writtenDocs = 0;
    let deletedDocs = 0;
    let skippedCancelled = 0;
    let errors = 0;
    let batch = db.batch();
    let batchOps = 0;

    for (const rideDoc of ridesSnap.docs) {
      scannedRides++;
      const ride = rideDoc.data() || {};
      if (String(ride.rideStatus || "active") === "cancelled") {
        skippedCancelled++;
        continue;
      }
      const rideYmd = rideDocDateToSeoulYmd(ride.date);
      if (!rideYmd) continue;
      const participants = Array.isArray(ride.participants) ? ride.participants : [];
      const uniqParticipants = [...new Set(participants.map((x) => String(x || "").trim()).filter(Boolean))];
      if (uniqParticipants.length === 0) continue;
      processedRides++;

      for (const uid of uniqParticipants) {
        participantScans++;
        try {
          const km = await getUserStravaDistanceKmForRideDate(db, uid, rideYmd, ride);
          const partRef = db.collection("rides").doc(rideDoc.id).collection("participantStravaReview").doc(uid);
          if (km > 0) {
            if (!dryRun) {
              batch.set(partRef, {
                rideDateYmd: rideYmd,
                distanceKm: km,
                source: "strava",
                syncedBy: "functions_backfillOpenRidingParticipantStravaReview",
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              }, { merge: true });
              batchOps++;
            }
            writtenDocs++;
          } else if (cleanMissing) {
            if (!dryRun) {
              batch.delete(partRef);
              batchOps++;
            }
            deletedDocs++;
          }
        } catch (e) {
          errors++;
          console.warn("[backfillOpenRidingParticipantStravaReview] participant 처리 실패:", rideDoc.id, uid, e.message);
        }

        if (!dryRun && batchOps >= 450) {
          await batch.commit();
          batch = db.batch();
          batchOps = 0;
        }
      }
    }

    if (!dryRun && batchOps > 0) {
      await batch.commit();
    }

    return res.status(200).json({
      success: true,
      dryRun,
      cleanMissing,
      rideId: rideId || null,
      scannedRides,
      processedRides,
      participantScans,
      writtenDocs,
      deletedDocs,
      skippedCancelled,
      errors,
    });
  }
);

/**
 * 그룹: 최근 30일 내 오픈 라이딩을 방장(hostUserId)별로 합산.
 * 각 일정의 점수 = 해당 일정일에 확정 참가자 각각의 라이딩 거리(일별 규칙 동일) 합.
 */
async function getRolling30dGroupDistanceByHostEntries(db, startStr, endStr, viewerUid, genderFilter) {
  const memo = new Map();
  async function dailyKmCached(uid, ymd) {
    const key = `${uid}|${ymd}`;
    if (memo.has(key)) return memo.get(key);
    const v = await getRolling30dCyclingKmForUser(db, uid, ymd, ymd);
    memo.set(key, v);
    return v;
  }
  const tsStart = admin.firestore.Timestamp.fromDate(new Date(`${startStr}T00:00:00+09:00`));
  const tsEnd = admin.firestore.Timestamp.fromDate(new Date(`${endStr}T23:59:59.999+09:00`));
  const ridesSnap = await db.collection("rides")
    .where("date", ">=", tsStart)
    .where("date", "<=", tsEnd)
    .get();
  const byHost = new Map();
  const viewer = viewerUid ? String(viewerUid).trim() : "";
  for (const doc of ridesSnap.docs) {
    const r = doc.data();
    if (String(r.rideStatus || "active") === "cancelled") continue;
    const hostKey = String(r.hostUserId || "").trim();
    if (!hostKey) continue;
    const ymd = rideDocDateToSeoulYmd(r.date);
    if (!ymd || ymd < startStr || ymd > endStr) continue;
    const partsRaw = Array.isArray(r.participants) ? r.participants : [];
    const parts = [...new Set(partsRaw.map((x) => String(x).trim()).filter(Boolean))];
    let rideScore = 0;
    for (const pUid of parts) {
      rideScore += await dailyKmCached(pUid, ymd);
    }
    if (rideScore <= 0) continue;
    if (!byHost.has(hostKey)) {
      byHost.set(hostKey, {
        hostUserId: hostKey,
        name: String(r.hostName || "(이름 없음)").trim().slice(0, 80) || "(이름 없음)",
        totalKm: 0,
        participated: false,
      });
    }
    const agg = byHost.get(hostKey);
    agg.totalKm += rideScore;
    if (viewer && parts.includes(viewer)) agg.participated = true;
  }
  const entries = [];
  const hostKeys = Array.from(byHost.keys());
  const profileSnaps = await Promise.all(
    hostKeys.map((hid) => db.collection("users").doc(hid).get().catch(() => null)),
  );
  const urlByHostId = new Map();
  const profileByHostId = new Map();
  hostKeys.forEach((hid, i) => {
    const sn = profileSnaps[i];
    if (sn && sn.exists) {
      const ud = sn.data();
      urlByHostId.set(hid, profileImageUrlFromUserData(ud));
      profileByHostId.set(hid, ud);
    } else {
      urlByHostId.set(hid, null);
      profileByHostId.set(hid, null);
    }
  });
  for (const [, v] of byHost) {
    const ud = profileByHostId.get(v.hostUserId);
    if (!userMatchesWeeklyTssGenderFilter(ud, genderFilter)) continue;
    const genderRaw = ud ? String(ud.gender || ud.sex || "").toLowerCase() : "";
    entries.push({
      userId: v.hostUserId,
      hostUserId: v.hostUserId,
      name: v.name,
      totalKm: Math.round(v.totalKm * 100) / 100,
      ageCategory: "Supremo",
      gender: genderRaw,
      is_private: false,
      rankingKind: "group",
      currentUserParticipated: !!v.participated,
      profileImageUrl: urlByHostId.get(v.hostUserId) || null,
    });
  }
  entries.sort((a, b) => b.totalKm - a.totalKm);
  const withRank = entries.map((e, i) => ({ ...e, rank: i + 1 }));
  const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  return { entries: withRank, byCategory };
}

// ---------- 랭킹 사전 집계 (스케줄러) + ranking_aggregates (HTTP 빠른 읽기) ----------
const RANKING_AGGREGATES_COLLECTION = "ranking_aggregates";
/** ranking_aggregates 읽기 허용 최대 경과 시간. 집계 cron 간격보다 길게 두어 사용자 요청 시 전체 재스캔 빈도를 줄임 */
const RANKING_AGG_MAX_STALE_MS = 26 * 60 * 60 * 1000; // 26시간 (하루 1회 23:00 기준 최대 24h 공백 + 여유)
/**
 * daily_summaries 기반 live RPC(fn_weekly_tss_leaderboard_live·fn_personal_dist_leaderboard_live)가
 * 붙어있는 탭(TSS·30일 거리) 전용 짧은 신선도 — 03:40·09:00 배치 사이(최대 26h) 동안 당일 라이딩이
 * 랭킹보드에 반영되지 않는 공백을 막는다. RANKING_AGG_MAX_STALE_MS(26h) 캐시는 Supabase 장애 시 폴백으로 유지.
 */
const RANKING_SUPABASE_LIVE_MAX_AGE_MS = 5 * 60 * 1000;
/** 헵타곤 재집계: 마스터 23:00 타임아웃·수동 재시도 시에도 ranking_aggregates 피크 보드 읽기 허용 */
const HEPTAGON_AGG_STALE_MS = 8 * 24 * 60 * 60 * 1000;
const HEPTAGON_REBUILD_RUNNING_STALE_MS = 25 * 60 * 1000;
/** HTTP에서 users×logs 전체 재집계 허용(기본 false — 사전집계·stale만 반환, 과금 폭탄 방지) */
const ALLOW_RANKING_HTTP_LIVE_REBUILD = process.env.ALLOW_RANKING_HTTP_LIVE_REBUILD === "1";
const RANKING_HTTP_STALE_FALLBACK_MS = 14 * 24 * 60 * 60 * 1000;
/** 동일 cacheKey HTTP 라이브 재집계 동시 실행 방지(23~01시 접속 폭주 시 users 전체 스캔 중복 억제) */
const RANKING_HTTP_LIVE_REBUILD_LOCK_MS = 10 * 60 * 1000;
/** (레거시) stale 판정용 — 일 2회(03:40·09:00) 집계로 대체, 수동 호출 시에만 사용 */
const RANKING_HOURLY_TSS_REFRESH_MIN_AGE_MS = 90 * 60 * 1000;
/** KST 09:00 — 주간 마일리지 TOP10·TSS 보드 낮 1회 전체 재집계 */
const WEEKLY_MILEAGE_TOP10_DAYTIME_CRON = "0 9 * * *";
const RANKING_MASTER_REBUILD_META_DOC = "master_daily_rebuild";
/** 수동 부분 집계(피크·독주·거리) 진행 상태 */
const RANKING_PHASE_REBUILD_META_DOC = "manual_ranking_phase_rebuild";
const RANKING_HEPTAGON_REBUILD_META_DOC = "heptagon_daily_rebuild";

function emptyPeakRankingByCategory() {
  return { Supremo: [], Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
}

function rankingBoardPayloadHasRows(payload) {
  return weeklyTssBoardPayloadHasRows(payload);
}

/** peakRanking_* / weekly_tss_* 등 집계 docId 끝의 start_end 추출 */
function parseRankingAggregateDateRangeFromCacheKey(cacheKey) {
  const m = String(cacheKey || "").match(/_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
  if (!m) return null;
  return { startStr: m[1], endStr: m[2] };
}

/**
 * 사전집계 miss 시 stale(전일 endStr 키 포함) 반환.
 * 없으면 null → 호출부에서 라이브 재집계(빈 pending 응답으로 UI가 비는 문제 방지).
 * @returns {Promise<object|null>}
 */
async function tryAcquireRankingHttpLiveRebuildLock(db, cacheKey) {
  if (!db || !cacheKey) return true;
  const safeId = String(cacheKey).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
  const ref = db.collection("ranking_meta").doc(`http_live_${safeId}`);
  const now = Date.now();
  try {
    const snap = await ref.get();
    if (snap.exists) {
      const untilMs = Number((snap.data() || {}).untilMs) || 0;
      if (untilMs > now) return false;
    }
    await ref.set({
      cacheKey,
      untilMs: now + RANKING_HTTP_LIVE_REBUILD_LOCK_MS,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return true;
  } catch (eLock) {
    console.warn("[tryAcquireRankingHttpLiveRebuildLock]", cacheKey, eLock && eLock.message);
    return true;
  }
}

async function tryPeakRankingHttpStaleOrPending(db, cacheKey) {
  const tryStaleKey = async (key) => {
    const aggStale = await readRankingAggregatePayloadAllowStale(db, key, RANKING_HTTP_STALE_FALLBACK_MS);
    if (aggStale && rankingBoardPayloadHasRows(aggStale)) {
      return { payload: aggStale, staleAggregate: true, precomputed: true };
    }
    return null;
  };

  let hit = await tryStaleKey(cacheKey);
  if (hit) return hit;

  const range = parseRankingAggregateDateRangeFromCacheKey(cacheKey);
  if (range) {
    const prevEnd = previousCalendarDayStr(range.endStr);
    if (prevEnd && prevEnd >= range.startStr) {
      const prevKey = cacheKey.replace(
        `_${range.startStr}_${range.endStr}`,
        `_${range.startStr}_${prevEnd}`
      );
      hit = await tryStaleKey(prevKey);
      if (hit) {
        hit.dataThroughEndStr = prevEnd;
        return hit;
      }
    }
  }

  return null;
}
/** KST 03:40 — 03:20 헵타곤(최대 9분) 완료 후 마스터. 피크·헵타곤 complete 게이트. */
const RANKING_REBUILD_CRON = "40 3 * * *";
const RANKING_AGGREGATION_CONTROL_DOC = {
  collection: "appConfig",
  doc: "ranking_aggregation_control",
};
/** 클라이언트 캐시 롤오버(KST 04:00) — 마스터 TOP10 반영 여유 */
const RANKING_MASTER_ROLLOVER_UTC_HOUR = 19;
const RANKING_MASTER_ROLLOVER_UTC_MIN = 0;
const RANKING_ONE_PASS_BATCH = 50;

/** 비-GC 탭(Max/1분/5분/…/거리/TSS) 순위 등락 스냅샷 컬렉션 */
const PEAK_RANK_HISTORY_COL = "peak_rank_history";

/** GC 헵타곤 cohort 와 동일: 부문별 보드 순위 기준 등락 (전체 Supremo 순위와 분리) */
const PEAK_RANK_BOARD_CATEGORIES = ["Supremo", "Assoluto", "Bianco", "Rosa", "Infinito", "Leggenda"];
const peakRankMovementCore = require("./rankingPeakMovement");
const {
  normalizePeakRankHistoryDoc,
  computePeakRankMovementFields,
  payloadHasRankMovement,
} = peakRankMovementCore;

function parseRankingAggregationBool(raw, fallback) {
  if (raw == null || raw === "") return fallback;
  const s = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on", "firebase", "enabled"].includes(s)) return true;
  if (["0", "false", "no", "off", "supabase", "disabled"].includes(s)) return false;
  return fallback;
}

/**
 * Firebase 표시용 랭킹 사전집계 스케줄 게이트.
 * 기본값은 Supabase 모드(비활성). 긴급 복구는 Firestore
 * appConfig/ranking_aggregation_control 또는 관리자 HTTP로 즉시 전환한다.
 */
async function shouldRunFirebaseRankingScheduledJob(db, jobName) {
  const defaultEnabled = parseRankingAggregationBool(
    process.env.FIREBASE_RANKING_SCHEDULED_ENABLED,
    false
  );
  let cfg = {};
  try {
    const snap = await db
      .collection(RANKING_AGGREGATION_CONTROL_DOC.collection)
      .doc(RANKING_AGGREGATION_CONTROL_DOC.doc)
      .get();
    if (snap.exists) cfg = snap.data() || {};
  } catch (eCfg) {
    console.warn(
      "[rankingAggregationControl] config read failed; using env/default",
      eCfg && eCfg.message ? eCfg.message : eCfg
    );
  }

  const mode = String(cfg.mode || "").trim().toLowerCase();
  let enabled =
    cfg.firebaseScheduledEnabled === true ||
    mode === "firebase" ||
    defaultEnabled === true;

  if (cfg.firebaseScheduledEnabled === false || mode === "supabase") {
    enabled = false;
  }
  if (cfg.enabledJobs && cfg.enabledJobs[jobName] === true) {
    enabled = true;
  }
  if (cfg.disabledJobs && cfg.disabledJobs[jobName] === true) {
    enabled = false;
  }

  if (!enabled) {
    console.log("[rankingAggregationControl] Firebase scheduled aggregation skipped", {
      jobName,
      mode: mode || "supabase(default)",
      firebaseScheduledEnabled: cfg.firebaseScheduledEnabled,
    });
  }
  return enabled;
}

/** Supabase 주간 TSS parity 스케줄 — Firebase 집계 비활성(supabase 모드)에서도 기본 ON */
function shouldRunSupabaseWeeklyTssParitySchedule() {
  const raw = process.env.SUPABASE_WEEKLY_TSS_PARITY_SCHEDULE_ENABLED;
  if (raw != null && String(raw).trim() !== "") {
    return parseRankingAggregationBool(raw, true);
  }
  return true;
}

/**
 * Supabase pg_cron 주간 TSS 마스터 집계 — parity 동기화 후 RPC 호출.
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ forceReconcile?: boolean, logPrefix?: string }} [opts]
 */
async function runSupabaseWeeklyTssMasterPipeline(db, opts) {
  opts = opts || {};
  const logPrefix = opts.logPrefix || "[runSupabaseWeeklyTssMasterPipeline]";
  const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const t0 = Date.now();

  if (opts.forceReconcile) {
    const sharedUsersSnap = await db.collection("users").get();
    const { startStr: wPrevS, endStr: wPrevE } = getWeekRangeSeoul(-1);
    const allUserDocs = sharedUsersSnap.docs;
    const RECONCILE_BATCH = 10;
    for (let i = 0; i < allUserDocs.length; i += RECONCILE_BATCH) {
      const batch = allUserDocs.slice(i, i + RECONCILE_BATCH);
      await Promise.all(
        batch.map(async (userDoc) => {
          const uid = userDoc.id;
          const udata = userDoc.data() || {};
          try {
            await rankingDayRollup.ensureRankingBucketsFilledForRange(db, uid, udata, wStart, wEnd, true);
            await rankingDayRollup.ensureRankingBucketsFilledForRange(db, uid, udata, wPrevS, wPrevE, true);
          } catch (eRec) {
            console.warn(logPrefix, "bucket reconcile failed:", uid, eRec && eRec.message);
          }
        })
      );
    }
  }

  try {
    const parityResult = await supabaseDualWriteServer.runWeeklyTssSupabaseParityForActiveUsers(
      db,
      admin,
      wStart,
      wEnd
    );
    console.log(logPrefix, "parity done", parityResult);
  } catch (parityErr) {
    console.warn(
      logPrefix,
      "parity warn:",
      parityErr && parityErr.message ? parityErr.message : parityErr
    );
  }

  const rpcResult = await rankingBuildMetaSupabase.runMasterDailyRebuildWeeklyTss();
  if (!rpcResult.ok) {
    throw new Error(rpcResult.error || "fn_master_daily_rebuild_weekly_tss failed");
  }
  return { mode: "supabase_master", ms: Date.now() - t0, wStart, wEnd };
}

/**
 * Supabase pg_cron 09:00 낮 갱신 — parity 후 RPC (pg_cron 실패 시 Functions 백업).
 */
async function runSupabaseWeeklyTssDaytimePipeline(db, logPrefix) {
  const prefix = logPrefix || "[runSupabaseWeeklyTssDaytimePipeline]";
  const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const t0 = Date.now();
  try {
    const { batch: stravaUserIds } = await getNextWeeklyTssParityStravaBatch(db);
    await supabaseDualWriteServer.runWeeklyTssSupabaseParityForActiveUsers(db, admin, wStart, wEnd, stravaUserIds);
  } catch (parityErr) {
    console.warn(prefix, "parity warn:", parityErr && parityErr.message ? parityErr.message : parityErr);
  }
  const rpcResult = await rankingBuildMetaSupabase.runWeeklyTssDaytimeRefresh();
  if (!rpcResult.ok) {
    throw new Error(rpcResult.error || "fn_weekly_tss_daytime_refresh failed");
  }
  return { mode: "supabase_daytime", ms: Date.now() - t0 };
}

const WEEKLY_TSS_PARITY_ROTATION_BATCH_SIZE = 300;
const WEEKLY_TSS_PARITY_ROTATION_ACTIVE_SLICE = 250;
const WEEKLY_TSS_PARITY_ROTATION_INACTIVE_SLICE = 50;

/**
 * Weekly TSS Parity 스케줄(하루 4회: scheduledWeeklyTssSupabaseParity ×2, scheduledPreMasterWeeklyTssParity,
 * scheduledWeeklyTop10PeakRefresh) 전용 Strava 대상 사용자 배치 — getNextRotatingGapScanBatch와 동일한
 * 원리로 active/inactive 모두 고정 배치만 처리한다. 유저 수가 늘어도 1회 실행 시간은 항상 일정하게
 * 유지되고, 대신 한 사용자가 이 안전망에 의해 재점검되는 주기가 유저 수에 비례해 늘어난다(의도된
 * 트레이드오프 — Strava 실시간 dual-write가 이미 주 경로라 이 잡은 순수 안전망).
 * stravaRotatingGapScanSchedule과는 별도 커서를 써서 두 스케줄의 회전 진행이 서로 간섭하지 않는다.
 */
async function getNextWeeklyTssParityStravaBatch(db) {
  const { active, inactive } = await stravaConnectionReader.listStravaConnectedFirebaseUidsByRecency(db);
  const total = active.length + inactive.length;
  if (!total) return { batch: [], total: 0 };

  const cursorRef = db.collection("appConfig").doc("weekly_tss_parity_rotation");
  const cursorSnap = await cursorRef.get();
  const prev = cursorSnap.exists ? cursorSnap.data() || {} : {};
  const prevActiveCursor = Number(prev.activeCursor || 0);
  const prevInactiveCursor = Number(prev.inactiveCursor || 0);

  const activeTakeWanted = Math.min(WEEKLY_TSS_PARITY_ROTATION_ACTIVE_SLICE, active.length);
  let activeResult = advanceRotatingCursorOverPool(active, prevActiveCursor, activeTakeWanted);

  let inactiveTakeWanted = Math.min(
    WEEKLY_TSS_PARITY_ROTATION_INACTIVE_SLICE,
    WEEKLY_TSS_PARITY_ROTATION_BATCH_SIZE - activeResult.batch.length
  );
  inactiveTakeWanted += activeTakeWanted - activeResult.batch.length;
  let inactiveResult = advanceRotatingCursorOverPool(inactive, prevInactiveCursor, inactiveTakeWanted);

  const stillLeftover =
    WEEKLY_TSS_PARITY_ROTATION_BATCH_SIZE - activeResult.batch.length - inactiveResult.batch.length;
  if (stillLeftover > 0 && activeResult.batch.length < active.length) {
    const extra = advanceRotatingCursorOverPool(active, activeResult.nextCursor, stillLeftover);
    activeResult = { batch: activeResult.batch.concat(extra.batch), nextCursor: extra.nextCursor };
  }

  const batch = activeResult.batch.concat(inactiveResult.batch);

  await cursorRef.set(
    {
      activeCursor: activeResult.nextCursor,
      inactiveCursor: inactiveResult.nextCursor,
      activeTotal: active.length,
      inactiveTotal: inactive.length,
      totalUsers: total,
      lastBatchSize: batch.length,
      lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return { batch, total };
}

/**
 * 이번 주 활동 사용자 전원 Firestore → Supabase 주간 TSS parity (rides + daily_summaries).
 */
async function runWeeklyTssSupabaseParityScheduledJob(db, logPrefix) {
  const prefix = logPrefix || "[scheduledWeeklyTssSupabaseParity]";
  const { startStr, endStr } = getWeekRangeSeoul();
  const t0 = Date.now();
  const { batch: stravaUserIds } = await getNextWeeklyTssParityStravaBatch(db);
  const result = await supabaseDualWriteServer.runWeeklyTssSupabaseParityForActiveUsers(
    db,
    admin,
    startStr,
    endStr,
    stravaUserIds
  );
  let runningGap = { users: 0, ingested: 0, failed: 0, missing: 0, apiCalls: 0 };
  try {
    const range = stravaSyncRetry.ymdRangeToUnix({ dateFrom: startStr, dateTo: endStr });
    runningGap = await stravaGapDetect.syncUsersRunningActivitiesGapParity(
      db,
      stravaUserIds,
      range,
      {
        refreshStravaTokenForUser,
        fetchStravaActivitiesPage,
        supabaseDualWriteServer,
      }
    );
  } catch (runParityErr) {
    console.warn(
      prefix,
      "RUN activities gap parity warn:",
      runParityErr && runParityErr.message ? runParityErr.message : runParityErr
    );
  }
  console.log(prefix, "done", {
    startStr,
    endStr,
    ms: Date.now() - t0,
    ...result,
    runningGap,
    stravaScopeUsers: stravaUserIds.length,
  });
  return { startStr, endStr, ...result, runningGap };
}

/** GC rebuildHeptagonCohortRanks 와 동일: 집계 순위 맵이 실제로 바뀌었는지 */
function peakBoardRankMapsEqual(a, b) {
  if (!a || typeof a !== "object") a = {};
  if (!b || typeof b !== "object") b = {};
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (Math.floor(Number(a[k])) !== Math.floor(Number(b[k]))) return false;
  }
  return true;
}

function peakRankChangesAllZero(chMap) {
  if (!chMap || typeof chMap !== "object") return false;
  const vals = Object.values(chMap);
  if (!vals.length) return false;
  return vals.every((v) => Number(v) === 0);
}

async function readPeakRankHistoryNorm(db, historyKey) {
  let prevNorm = normalizePeakRankHistoryDoc(null);
  if (!db || !historyKey) return prevNorm;
  const peakMovement = require("./rankingPeakMovement");

  function normHasPrevDayBaseline(norm) {
    norm = normalizePeakRankHistoryDoc(norm);
    const prevDay = norm.prevDayRanksByCategory || {};
    for (let i = 0; i < PEAK_RANK_BOARD_CATEGORIES.length; i++) {
      const cat = PEAK_RANK_BOARD_CATEGORIES[i];
      const m = prevDay[cat];
      if (m && typeof m === "object" && Object.keys(m).length > 0) return true;
    }
    return false;
  }

  try {
    const snap = await db.collection(PEAK_RANK_HISTORY_COL).doc(historyKey).get();
    if (snap.exists) prevNorm = normalizePeakRankHistoryDoc(snap.data());
  } catch (eRead) {
    console.warn("[readPeakRankHistoryNorm] 실패:", historyKey, eRead && eRead.message);
  }
  const legacyKey =
    typeof peakMovement.resolveLegacyPeakRankHistoryKey === "function"
      ? peakMovement.resolveLegacyPeakRankHistoryKey(historyKey)
      : null;
  if (legacyKey && !normHasPrevDayBaseline(prevNorm)) {
    try {
      const legacySnap = await db.collection(PEAK_RANK_HISTORY_COL).doc(legacyKey).get();
      if (legacySnap.exists) {
        const legacyNorm = normalizePeakRankHistoryDoc(legacySnap.data());
        if (normHasPrevDayBaseline(legacyNorm)) {
          prevNorm = {
            ...prevNorm,
            prevDayRanksByCategory: legacyNorm.prevDayRanksByCategory,
          };
        } else if (legacyNorm.ranksByCategory && Object.keys(legacyNorm.ranksByCategory).length) {
          const prevDay = {};
          for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
            const m = legacyNorm.ranksByCategory[cat];
            if (m && typeof m === "object" && Object.keys(m).length) prevDay[cat] = m;
          }
          if (Object.keys(prevDay).length) {
            prevNorm = { ...prevNorm, prevDayRanksByCategory: prevDay };
          }
        }
      }
    } catch (eLegacy) {
      console.warn("[readPeakRankHistoryNorm] legacy baseline 실패:", legacyKey, eLegacy && eLegacy.message);
    }
  }
  return prevNorm;
}

/**
 * HTTP 응답용 — peak_rank_history 읽기만 하고 행에 등락 주입(쓰기 없음).
 */
async function hydratePeakRankMovementFromHistory(db, byCategory, historyKey) {
  if (!db || !historyKey || !byCategory || typeof byCategory !== "object") return null;
  try {
    const route = await rankingReadConfig.shouldReadRankingFromSupabase(admin, null);
    if (route.route === "supabase") {
      const peakMovementSupabase = require("./rankingPeakMovementSupabase");
      /* wrap.byCategory === byCategory(동일 참조) → 행 등락 주입 + baseline 메타를 wrap 에서 회수 */
      const wrap = { byCategory };
      await peakMovementSupabase.hydratePeakRankMovementOnPayload(wrap, historyKey, {
        admin,
        persistSnapshot: false,
      });
      return {
        rankMovementPrevDayByCategory: wrap.rankMovementPrevDayByCategory || {},
        rankMovementCompareBaselineByCategory: wrap.rankMovementCompareBaselineByCategory || {},
        rankMovementSource: wrap.rankMovementSource,
        rankMovementHistoryKey: wrap.rankMovementHistoryKey || historyKey,
        rankMovementAsOfSeoul: wrap.rankMovementAsOfSeoul,
        rankMovementHydrated: wrap.rankMovementHydrated === true,
      };
    }
  } catch (eSbHydr) {
    console.warn(
      "[hydratePeakRankMovementFromHistory] Supabase hydrate skipped:",
      eSbHydr && eSbHydr.message ? eSbHydr.message : eSbHydr
    );
  }
  const todayYmd = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const prevNorm = await readPeakRankHistoryNorm(db, historyKey);
  const snap = computePeakRankMovementFields(byCategory, prevNorm, todayYmd, {
    tssWeeklyAbsolute: String(historyKey || "").startsWith("peak_tss_weekly_"),
  });
  return {
    rankMovementPrevDayByCategory: (snap && snap.newPrevDayRanksByCategory) || {},
    rankMovementCompareBaselineByCategory: (snap && snap.compareBaselineByCategory) || {},
    rankMovementHistoryKey: historyKey,
    rankMovementAsOfSeoul: (snap && snap.asOfSeoul) || todayYmd,
    rankMovementHydrated: payloadHasRankMovement({ byCategory }),
  };
}

/** 주간 마일리지 TOP10 — peak_rank_history 기준 전날 마지막 순위 대비 등락 재계산 */
async function hydrateWeeklyRankingEntriesRankMovement(db, entries) {
  if (!db || !Array.isArray(entries) || entries.length === 0) return entries;
  const supremo = entries.map((e, i) => ({
    userId: e.userId,
    name: e.name,
    totalTss: e.totalTss,
    rank: e.rank != null ? e.rank : i + 1,
    ageCategory: e.ageCategory || "Supremo",
    is_private: e.is_private === true,
    profileImageUrl: e.profileImageUrl || null,
  }));
  const byCategory = {
    Supremo: supremo,
    Assoluto: [],
    Bianco: [],
    Rosa: [],
    Infinito: [],
    Leggenda: [],
  };
  const rankMovementMeta = await hydratePeakRankMovementFromHistory(
    db,
    byCategory,
    "peak_tss_weekly_all"
  );
  /* TOP10 응답에 baseline 메타 동봉 → 클라이언트가 전체(상승/보합/하락) 재계산 가능.
     배열 참조에 비열거형 속성으로 부착(기존 호출부 영향 없음). */
  try {
    Object.defineProperty(supremo, "_rankMovementMeta", {
      value: rankMovementMeta || null,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  } catch (eDefMeta) {
    supremo._rankMovementMeta = rankMovementMeta || null;
  }
  return supremo;
}

/**
 * 03:00(마스터 03:40) 공식 집계·수동 full 집계 후 peak_rank_history 저장.
 * 당일 중간 집계는 ranksByCategory만 갱신하고 prevDayRanksByCategory(전일 03:00 공식 순위)는 유지.
 */
async function applyPeakRankChanges(db, byCategory, historyKey) {
  if (!db || !historyKey || !byCategory || typeof byCategory !== "object") return;
  const todayYmd = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const prevNorm = await readPeakRankHistoryNorm(db, historyKey);
  let eligibleByCategory = byCategory;
  try {
    const rankingEligibility = require("./rankingEligibility");
    if (typeof rankingEligibility.filterEligibleByCategory === "function") {
      eligibleByCategory = rankingEligibility.filterEligibleByCategory(byCategory);
    }
  } catch (_eElig) {}
  const snapFields = computePeakRankMovementFields(eligibleByCategory, prevNorm, todayYmd, {
    tssWeeklyAbsolute: String(historyKey || "").startsWith("peak_tss_weekly_"),
  });

  try {
    await db.collection(PEAK_RANK_HISTORY_COL).doc(historyKey).set({
      asOfSeoul: todayYmd,
      ranksByCategory: snapFields.newRanksByCategory,
      rankChangesByCategory: snapFields.newRankChangesByCategory,
      previousRanksByCategory: snapFields.newPreviousRanksByCategory,
      prevDayRanksByCategory: snapFields.newPrevDayRanksByCategory,
      officialBaselineLabel: "prev_day_03h_kst",
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (eWrite) {
    console.warn("[applyPeakRankChanges] 스냅샷 저장 실패:", historyKey, eWrite && eWrite.message);
  }
  try {
    const { applyPeakRankChangesSupabase } = require("./rankingPeakMovementSupabase");
    await applyPeakRankChangesSupabase(byCategory, historyKey, { admin });
  } catch (eSb) {
    console.warn(
      "[applyPeakRankChanges] Supabase 스냅샷 저장 실패:",
      historyKey,
      eSb && eSb.message ? eSb.message : eSb
    );
  }
}

/** @deprecated 전체(Supremo) 등락을 부문에 복사하지 않음 — applyPeakRankChanges 가 부문별 처리 */
function propagatePeakRankMovementAcrossCategories() {}

/**
 * 집계/캐시 응답에 peak_rank_history 기준 전날 대비 등락 주입 (TSS·거리·피크 공통).
 * @param {import('firebase-admin').firestore.Firestore} db
 * @param {Record<string, any[]>|null|undefined} byCategory
 * @param {any[]|null|undefined} entries
 * @param {string} historyKey
 */
async function hydratePeakRankMovementOnPayload(db, byCategory, entries, historyKey) {
  if (!db || !historyKey || !byCategory) return;
  const hasAny = PEAK_RANK_BOARD_CATEGORIES.some(
    (cat) => Array.isArray(byCategory[cat]) && byCategory[cat].length > 0
  );
  if (!hasAny) return;
  await hydratePeakRankMovementFromHistory(db, byCategory, historyKey);
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} cacheKey
 * @param {number} [maxAgeMs] 기본 RANKING_AGG_MAX_STALE_MS(26h)
 * @returns {Promise<object|null>} payload
 */
async function readRankingAggregatePayloadIfFresh(db, cacheKey, maxAgeMs) {
  if (!db || !cacheKey) return null;
  try {
    const ref = db.collection(RANKING_AGGREGATES_COLLECTION).doc(cacheKey);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const updatedAt = d.updatedAt && (d.updatedAt.toMillis ? d.updatedAt.toMillis() : d.updatedAt);
    const maxAge = Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : RANKING_AGG_MAX_STALE_MS;
    if (!updatedAt || (Date.now() - updatedAt > maxAge)) return null;
    return d.payload && typeof d.payload === "object" ? d.payload : null;
  } catch (e) {
    console.warn("[readRankingAggregatePayloadIfFresh]", cacheKey, e.message);
    return null;
  }
}

/** 집계 직후·HTTP 폴백용 — 만료된 사전 집계도 허용 (전체 재스캔 방지) */
async function readRankingAggregatePayloadAllowStale(db, cacheKey, maxStaleMs) {
  if (!db || !cacheKey) return null;
  try {
    const ref = db.collection(RANKING_AGGREGATES_COLLECTION).doc(cacheKey);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const updatedAt = d.updatedAt && (d.updatedAt.toMillis ? d.updatedAt.toMillis() : d.updatedAt);
    if (maxStaleMs > 0 && updatedAt && Date.now() - updatedAt > maxStaleMs) return null;
    return d.payload && typeof d.payload === "object" ? d.payload : null;
  } catch (e) {
    console.warn("[readRankingAggregatePayloadAllowStale]", cacheKey, e.message);
    return null;
  }
}

const PERSONAL_SPEED_STALE_AGG_MS = 14 * 24 * 60 * 60 * 1000;

function personalSpeedAggregateHasPeak60Entries(payload) {
  const lists = [];
  if (Array.isArray(payload.entries)) lists.push(payload.entries);
  const bc = payload.byCategory;
  if (bc && typeof bc === "object") {
    for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
      if (Array.isArray(bc[cat])) lists.push(bc[cat]);
    }
  }
  for (let li = 0; li < lists.length; li++) {
    const arr = lists[li];
    for (let i = 0; i < arr.length; i++) {
      const e = arr[i];
      if (e && Number(e.peak60minWatts) > 0 && Number(e.speedKmh) > 0) return true;
    }
  }
  return false;
}

/** 60분 피크 없이 speed만 있는 구 행이 섞이면 false */
function personalSpeedPackRowsAllHaveLogPeak(payload) {
  const lists = [];
  if (Array.isArray(payload.entries)) lists.push(payload.entries);
  const bc = payload.byCategory;
  if (bc && typeof bc === "object") {
    for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
      if (Array.isArray(bc[cat])) lists.push(bc[cat]);
    }
  }
  for (let li = 0; li < lists.length; li++) {
    const arr = lists[li];
    for (let i = 0; i < arr.length; i++) {
      const e = arr[i];
      if (!e) continue;
      if (Number(e.speedKmh) > 0 && !(Number(e.peak60minWatts) > 0)) return false;
    }
  }
  return true;
}

function personalSpeedAggregateLogicOk(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (Number(payload.personalSpeedLogicVersion) < rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION) {
    return false;
  }
  if (payload.peakDataSource !== rankingDayRollup.PERSONAL_SPEED_PEAK_DATA_SOURCE) {
    return false;
  }
  if (!personalSpeedPackRowsAllHaveLogPeak(payload)) return false;
  return personalSpeedAggregateHasPeak60Entries(payload);
}

/** 23:00·수동 집계로 저장된 pack — HTTP에서 전원 로그 재조회(enrich) 생략 가능 */
function personalSpeedPrecomputedTrustworthy(payload) {
  return personalSpeedAggregateLogicOk(payload) && payload.dashboardLogRouteEnriched === true;
}

/**
 * 항속 보드: 60분 MMP·speed 둘 다 있는 행만 유지 후 재정렬(대시보드 rankingStrict와 동일 대상).
 */
function sanitizePersonalSpeedRankingPack(pack) {
  const emptyCats = { Supremo: [], Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  if (!pack || !pack.byCategory) {
    return { byCategory: emptyCats, entries: [] };
  }
  const keep = (row) =>
    row &&
    row.userId &&
    Number(row.peak60minWatts) > 0 &&
    Number(row.speedKmh) > 0;
  const byCategory = { ...emptyCats };
  const merged = [];
  for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
    const arr = Array.isArray(pack.byCategory[cat]) ? pack.byCategory[cat] : [];
    const next = arr.filter(keep).sort((a, b) => b.speedKmh - a.speedKmh);
    byCategory[cat] = next.map((e, i) => ({ ...e, rank: i + 1 }));
    next.forEach((r) => merged.push(r));
  }
  merged.sort((a, b) => b.speedKmh - a.speedKmh);
  const seen = new Set();
  const entries = [];
  merged.forEach((e) => {
    const id = String(e.userId);
    if (seen.has(id)) return;
    seen.add(id);
    entries.push(e);
  });
  entries.forEach((e, i) => {
    e.rank = i + 1;
  });
  if (!byCategory.Supremo.length && entries.length) {
    byCategory.Supremo = entries.map((e, i) => ({ ...e, rank: i + 1 }));
  }
  return { byCategory, entries };
}

/**
 * 6개월 항속 사전집계 — ranking_aggregates + cache 동시 기록(클라이언트·HTTP 빠른 조회).
 */
async function persistPersonalSpeedRankingPack(db, cacheKey, pack, startStr, endStr) {
  const sanitized = sanitizePersonalSpeedRankingPack(pack);
  const payload = {
    ...sanitized,
    startStr,
    endStr,
    personalSpeedLogicVersion: rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION,
    peakDataSource: rankingDayRollup.PERSONAL_SPEED_PEAK_DATA_SOURCE,
    ...(pack && pack.dashboardLogRouteEnriched === true ? { dashboardLogRouteEnriched: true } : {}),
  };
  await writeRankingAggregatePayload(db, cacheKey, payload);
  await db
    .collection("cache")
    .doc(cacheKey)
    .set({
      ...payload,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  return payload;
}

/**
 * 사전집계·캐시 응답: 대시보드와 동일 로그 루트로 60분 피크·속도 재산출(구 rollup/FTP 잔여 보정).
 */
async function enrichPersonalSpeedPackFromLogs(db, pack, startStr, endStr) {
  if (!pack || !pack.byCategory || !db) return pack;
  const userIds = new Set();
  for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
    const arr = pack.byCategory[cat];
    if (!Array.isArray(arr)) continue;
    arr.forEach((e) => {
      if (e && e.userId) userIds.add(String(e.userId));
    });
  }
  if (!userIds.size) return pack;
  const userRefs = [...userIds].map((uid) => db.collection("users").doc(uid));
  const userSnaps = [];
  for (let ri = 0; ri < userRefs.length; ri += 300) {
    const chunk = userRefs.slice(ri, ri + 300);
    /* eslint-disable no-await-in-loop */
    const part = chunk.length ? await db.getAll(...chunk) : [];
    /* eslint-enable no-await-in-loop */
    part.forEach((snap) => userSnaps.push(snap));
  }
  const userById = new Map();
  userSnaps.forEach((snap) => {
    if (snap.exists) userById.set(snap.id, snap.data() || {});
  });

  const remapRow = async (row) => {
    if (!row || !row.userId) return null;
    const data = userById.get(String(row.userId));
    if (!data) return null;
    const metrics = await rankingDayRollup.computePersonalSpeedMetricsFromLogsDashboardRoute(
      db,
      String(row.userId),
      data,
      startStr,
      endStr
    );
    if (!metrics || !(metrics.peak60minWatts > 0) || !(metrics.speedKmh > 0)) return null;
    return {
      ...row,
      speedKmh: metrics.speedKmh,
      peak60minWatts: metrics.peak60minWatts,
      referenceWatts: metrics.referenceWatts,
      weightKg: metrics.weightKg,
    };
  };

  const allRows = [];
  const ENRICH_BATCH = 40;
  for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
    const arr = pack.byCategory[cat];
    if (!Array.isArray(arr)) {
      pack.byCategory[cat] = [];
      continue;
    }
    const next = [];
    for (let bi = 0; bi < arr.length; bi += ENRICH_BATCH) {
      const batch = arr.slice(bi, bi + ENRICH_BATCH);
      /* eslint-disable no-await-in-loop */
      const mapped = await Promise.all(batch.map((row) => remapRow(row)));
      /* eslint-enable no-await-in-loop */
      mapped.forEach((r) => {
        if (r) next.push(r);
      });
    }
    next.sort((a, b) => b.speedKmh - a.speedKmh);
    pack.byCategory[cat] = next.map((e, i) => ({ ...e, rank: i + 1 }));
    if (cat === "Supremo") {
      next.forEach((r) => allRows.push(r));
    }
  }
  pack.peakDataSource = rankingDayRollup.PERSONAL_SPEED_PEAK_DATA_SOURCE;
  pack.personalSpeedLogicVersion = rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION;
  if (!allRows.length) {
    for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
      (pack.byCategory[cat] || []).forEach((r) => allRows.push(r));
    }
  }
  const seen = new Set();
  const merged = [];
  allRows.sort((a, b) => b.speedKmh - a.speedKmh);
  allRows.forEach((e) => {
    const id = String(e.userId || "");
    if (!id || seen.has(id)) return;
    seen.add(id);
    merged.push(e);
  });
  pack.entries = merged.map((e, i) => ({ ...e, rank: i + 1 }));
  pack.dashboardLogRouteEnriched = true;
  return pack;
}

/** 항속 탭 순위 등락·사전집계·cache 초기화 (FTP 폴백 제거·산식 변경 시) */
async function resetPersonalSpeedRankingDerivedState(db, startStr, endStr) {
  if (!db) return { historyDeleted: 0, cachesDeleted: 0 };
  let historyDeleted = 0;
  let cachesDeleted = 0;
  const genders = ["all", "M", "F"];
  for (let gi = 0; gi < genders.length; gi++) {
    const gender = genders[gi];
    const historyKey = personalSpeedRankHistoryKey(gender);
    try {
      await db.collection(PEAK_RANK_HISTORY_COL).doc(historyKey).delete();
      historyDeleted += 1;
    } catch (_eH) {}
    const cacheKey = personalSpeedAggregateCacheKey(gender, startStr, endStr);
    try {
      await db.collection(RANKING_AGGREGATES_COLLECTION).doc(cacheKey).delete();
      cachesDeleted += 1;
    } catch (_eA) {}
    try {
      await db.collection("cache").doc(cacheKey).delete();
      cachesDeleted += 1;
    } catch (_eC) {}
  }
  return { historyDeleted, cachesDeleted };
}

/**
 * 월간(28일) 60분 피크 사전 집계 → 항속(km/h) 보드로 변환 (6개월 집계 miss 시 빠른 폴백)
 */
function transformPeakBoardToPersonalSpeed(byCategory) {
  if (!byCategory || typeof byCategory !== "object") return null;
  const out = { Supremo: [], Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
  let hasAny = false;
  for (const cat of PEAK_RANK_BOARD_CATEGORIES) {
    const rows = Array.isArray(byCategory[cat]) ? byCategory[cat] : [];
    const mapped = [];
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i];
      if (!e || !e.userId) continue;
      const weightKg = Number(e.weightKg) > 0 ? Number(e.weightKg) : 0;
      let watts = Number(e.watts) || 0;
      if (!(watts > 0) && e.wkg != null && weightKg > 0) {
        watts = Number(e.wkg) * weightKg;
      }
      if (!(watts > 0) || !(weightKg > 0)) continue;
      const referenceWatts = Math.round(watts * 10) / 10;
      const speedKmh = Math.round(calculateSpeedOnFlat(referenceWatts, weightKg) * 10) / 10;
      if (!(speedKmh > 0)) continue;
      const peak60minWatts = Math.round(watts * 10) / 10;
      mapped.push({
        userId: e.userId,
        name: e.name || "(이름 없음)",
        speedKmh,
        peak60minWatts,
        referenceWatts: peak60minWatts,
        weightKg,
        ageCategory: e.ageCategory || cat,
        gender: e.gender,
        is_private: e.is_private === true,
        profileImageUrl: e.profileImageUrl || null,
        rankChange: e.rankChange,
        previousBoardRank: e.previousBoardRank,
      });
      hasAny = true;
    }
    mapped.sort((a, b) => b.speedKmh - a.speedKmh);
    out[cat] = mapped.map((row, idx) => ({ ...row, rank: idx + 1 }));
  }
  if (!hasAny) return null;
  const entries = (out.Supremo || []).slice();
  return { byCategory: out, entries };
}

async function getPersonalSpeedRankingFromMonthly60minFallback(db, gender) {
  const { startStr, endStr } = getRolling90DaysRangeSeoul();
  const cacheKey = `peakRanking_v2_monthly_60min_${gender}_${startStr}_${endStr}`;
  let agg =
    (await readRankingAggregatePayloadIfFresh(db, cacheKey)) ||
    (await readRankingAggregatePayloadAllowStale(db, cacheKey, PERSONAL_SPEED_STALE_AGG_MS));
  if (!agg || !agg.byCategory) {
    const cacheRef = db.collection("cache").doc(cacheKey);
    const cacheSnap = await cacheRef.get();
    if (cacheSnap.exists) {
      const data = cacheSnap.data() || {};
      if (data.byCategory) agg = data;
    }
  }
  if (!agg || !agg.byCategory) return null;
  const pack = transformPeakBoardToPersonalSpeed(agg.byCategory);
  if (!pack) return null;
  const r90 = getRolling90DaysRangeSeoul();
  return {
    ...pack,
    startStr: r90.startStr,
    endStr: r90.endStr,
    approximate: true,
    approximateSource: "monthly_60min_peak",
  };
}

/**
 * HTTP 폴백·수동 집계와 동일 — 6개월 로그에서 60분 MMP → km/h (rollup.speedKmh 캐시 미신뢰).
 */
async function getPersonalSpeedRankingBoardFromRollupsCG(db, startStr, endStr, genderFilter) {
  try {
    const usersSnap = await db.collection("users").get();
    return await getPersonalSpeedRankingBoardEntriesFromRollups(db, startStr, endStr, genderFilter, usersSnap, {
      logBatchSize: 25,
      syncRollups: false,
    });
  } catch (eCg) {
    console.warn("[getPersonalSpeedRankingBoardFromRollupsCG]", eCg && eCg.message ? eCg.message : eCg);
    return null;
  }
}

/** 독주 API·캐시: 요청 사용자 본인 행만 대시보드 「1시간 항속」과 동일 로그 루트로 덮어씀 */
async function patchPersonalSpeedViewerFromDashboardRoute(db, out, viewerUid, startStr, endStr) {
  if (!db || !viewerUid || !out || !out.byCategory) return;
  let userData = null;
  try {
    const userSnap = await db.collection("users").doc(String(viewerUid)).get();
    if (!userSnap.exists) return;
    userData = userSnap.data() || {};
  } catch (_eUs) {
    return;
  }
  let metrics = null;
  try {
    metrics = await rankingDayRollup.computePersonalSpeedMetricsFromLogsDashboardRoute(
      db,
      String(viewerUid),
      userData,
      startStr,
      endStr
    );
  } catch (eMet) {
    console.warn("[patchPersonalSpeedViewerFromDashboardRoute]", viewerUid, eMet && eMet.message);
    return;
  }
  if (!metrics || !(metrics.speedKmh > 0) || !(metrics.peak60minWatts > 0)) return;

  function patchRow(row) {
    if (!row || String(row.userId) !== String(viewerUid)) return;
    row.speedKmh = metrics.speedKmh;
    row.peak60minWatts = metrics.peak60minWatts;
    row.referenceWatts = metrics.referenceWatts;
    row.weightKg = metrics.weightKg;
  }

  for (const c of PEAK_RANK_BOARD_CATEGORIES) {
    const arr = out.byCategory[c];
    if (Array.isArray(arr)) arr.forEach(patchRow);
  }
  if (Array.isArray(out.entries)) out.entries.forEach(patchRow);
  if (out.currentUser) patchRow(out.currentUser);
  if (out.myRankSupremo) patchRow(out.myRankSupremo);
  out.viewerSpeedFromDashboardLogs = true;
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} cacheKey
 * @param {object} payload
 */
async function writeRankingAggregatePayload(db, cacheKey, payload) {
  if (!db || !cacheKey || !payload) return;
  const ref = db.collection(RANKING_AGGREGATES_COLLECTION).doc(cacheKey);
  await ref.set({
    payload,
    version: 1,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
}

/**
 * 기간·로그 스냅샷에서 구간별 최고 W(동시 계산) — getPeakPowerForUser(로그 경로)와 동일 규칙
 * @param {string} startStr
 * @param {string} endStr
 */
function computeUserPeaksAllDurationsFromSnapshot(userData, snapshot, startStr, endStr) {
  const rawWeight = Number(userData.weight || userData.weightKg || 0);
  if (rawWeight <= 0) return null;
  const weightKg = Math.max(rawWeight, 45);
  const maxW = {};
  for (const dt of Object.keys(DURATION_FIELDS)) maxW[dt] = 0;
  snapshot.docs.forEach((doc) => {
    const d = doc.data();
    if (!isCyclingForMmp(d)) return;
    const dateStr = normalizeLogDateToSeoulYmd(d.date);
    if (!dateStr || dateStr < startStr || dateStr > endStr) return;
    for (const dt of Object.keys(DURATION_FIELDS)) {
      const field = DURATION_FIELDS[dt];
      const watts = Number(d[field]) || 0;
      if (watts <= 0) continue;
      if (!validatePeakPowerRecord(dt, watts, weightKg)) continue;
      if (watts > maxW[dt]) maxW[dt] = watts;
    }
  });
  const peaks = {};
  for (const dt of Object.keys(DURATION_FIELDS)) {
    const mw = maxW[dt];
    if (mw > 0) {
      peaks[dt] = { watts: mw, wkg: Math.round((mw / weightKg) * 100) / 100, weightKg };
    }
  }
  return Object.keys(peaks).length ? { weightKg, peaks } : null;
}

/** 코호트 평균 심박(구간별): 동일 기간·로그에서 HR 필드 최댓값 */
function maxHrByDurationFromSnapshot(snapshot, startStr, endStr) {
  const out = {};
  for (const dt of Object.keys(DURATION_HR_FIELDS)) out[dt] = 0;
  snapshot.docs.forEach((doc) => {
    const d = doc.data();
    if (!isCyclingForMmp(d)) return;
    const dateStr = normalizeLogDateToSeoulYmd(d.date);
    if (!dateStr || dateStr < startStr || dateStr > endStr) return;
    for (const dt of Object.keys(DURATION_HR_FIELDS)) {
      const field = DURATION_HR_FIELDS[dt];
      const hr = Number(d[field]) || 0;
      if (hr < 40 || hr > HR_MAX_BPM) continue;
      if (hr > out[dt]) out[dt] = hr;
    }
  });
  return out;
}

function genderKeyFromUserData(data) {
  const gender = String(data.gender || data.sex || "").toLowerCase();
  return gender === "m" || gender === "male" || gender === "남" ? "M" : (gender === "f" || gender === "female" || gender === "여" ? "F" : null);
}

/**
 * 성별 3종(all, M, F) 동시·로그 1회/사용자 (스케줄러 부하 절감)
 * @returns {Promise<Record<string, Record<string, { entries: any[], byCategory: object, cohortAvgHrBpm: number|null }>>>}
 *         outer: gender "all"|"M"|"F", inner: durationType
 */
/**
 * collectionGroup(peak_28d) 1~2회 조회 + 메모리 정렬 — users×rollup·인라인 28버킷 재빌드 없음.
 * @param {string|null} [onlyDuration]
 */
async function buildPeakPowerFromPeak28dRollupsFast(db, startStr, endStr, onlyDuration = null) {
  const t0 = Date.now();
  let rows = await peakBoardFast.fetchPeak28dRollupsForWindow(db, startStr, endStr);
  let built = peakBoardFast.buildPeakBoardsFromRollupRows(rows, startStr, endStr, {
    getLeagueCategory,
    privacyFlagFromFirestoreDoc,
    profileImageUrlFromUserData,
    rankingUserStatusFieldsFromData,
    DURATION_FIELDS,
    DURATION_HR_FIELDS,
  });
  if (built.stats.skippedNoMeta > 0 && built.stats.rollupRows > 0) {
    rows = await peakBoardFast.enrichRollupRowsMissingUserMeta(db, rows, getLeagueCategory);
    built = peakBoardFast.buildPeakBoardsFromRollupRows(rows, startStr, endStr, {
      getLeagueCategory,
      privacyFlagFromFirestoreDoc,
      profileImageUrlFromUserData,
      rankingUserStatusFieldsFromData,
      DURATION_FIELDS,
      DURATION_HR_FIELDS,
    });
    built.stats.enriched = true;
  }
  const ms = Date.now() - t0;
  built.stats.ms = ms;
  console.log("[buildPeakPowerFromPeak28dRollupsFast]", built.stats);
  if (!onlyDuration) return built;
  const out = { all: {}, M: {}, F: {} };
  ["all", "M", "F"].forEach((g) => {
    out[g] = {};
    if (built.boards[g] && built.boards[g][onlyDuration]) {
      out[g][onlyDuration] = built.boards[g][onlyDuration];
    }
  });
  return { boards: out, stats: built.stats };
}

/**
 * peak_28d rollup 1 read/사용자 — 일 버킷 28회×전체 users 스캔 대신 보드 조립 (4주 1피크 규칙).
 * @param {string|null} [onlyDuration] max|1min|… 단일 구간
 */
async function buildPeakPowerFromPeak28dRollupsOnePass(db, startStr, endStr, usersSnap = null, onlyDuration = null) {
  const genders = ["all", "M", "F"];
  const durKeys =
    onlyDuration && DURATION_FIELDS[onlyDuration]
      ? [onlyDuration]
      : Object.keys(DURATION_FIELDS);
  const byGenderDur = {};
  genders.forEach((g) => {
    byGenderDur[g] = {};
    for (const dt of durKeys) {
      byGenderDur[g][dt] = { raw: [] };
    }
  });
  const cohortSum = { all: {}, M: {}, F: {} };
  const cohortN = { all: {}, M: {}, F: {} };
  genders.forEach((g) => {
    for (const dt of Object.keys(DURATION_HR_FIELDS)) {
      cohortSum[g][dt] = 0;
      cohortN[g][dt] = 0;
    }
  });

  const snap = usersSnap ?? (await db.collection("users").get());
  const docs = snap.docs;
  let rollupMiss = 0;

  for (let i = 0; i < docs.length; i += RANKING_ONE_PASS_BATCH) {
    const batch = docs.slice(i, i + RANKING_ONE_PASS_BATCH);
    const batchIds = batch.map((d) => d.id);
    const rollupMap = await rankingDayRollup.fetchPeak28dRollupMap(db, batchIds, startStr, endStr);
    await Promise.all(
      batch.map(async (udoc) => {
        const userId = udoc.id;
        const data = udoc.data();
        const name = data.name || "(이름 없음)";
        const gKey = genderKeyFromUserData(data);
        const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
        const challenge = data.challenge || "Fitness";
        const leagueCategory = getLeagueCategory(challenge, birthYear);
        if (!leagueCategory) return;

        let hit = rollupMap.get(userId);
        if (!hit || !hit.peakMap) {
          rollupMiss++;
          const rebuilt = await rankingDayRollup.rebuildPeak28dRollupFromBuckets(
            db,
            userId,
            data,
            startStr,
            endStr,
            { ensureMissingDays: false, getLeagueCategory }
          );
          hit = { peakMap: rebuilt.peakMap, hrMax: rebuilt.hrMax || {} };
        }
        const peakMap = hit.peakMap;
        const hrMax = hit.hrMax || {};
        for (const slot of genders) {
          if (slot === "M" && gKey !== "M") continue;
          if (slot === "F" && gKey !== "F") continue;
          for (const dth of Object.keys(DURATION_HR_FIELDS)) {
            if (hrMax[dth] > 0) {
              cohortSum[slot][dth] += hrMax[dth];
              cohortN[slot][dth] += 1;
            }
          }
        }
        if (!peakMap || !peakMap.peaks) return;
        for (const dt of Object.keys(peakMap.peaks)) {
          const p = peakMap.peaks[dt];
          if (!p || p.wkg <= 0) continue;
          const row = {
            userId,
            name,
            wkg: p.wkg,
            watts: p.watts,
            weightKg: p.weightKg,
            ageCategory: leagueCategory,
            gender: String(data.gender || data.sex || "").toLowerCase(),
            is_private: privacyFlagFromFirestoreDoc(data),
            profileImageUrl: profileImageUrlFromUserData(data),
            ...rankingUserStatusFieldsFromData(data),
          };
          for (const slot of genders) {
            if (slot === "M" && gKey !== "M") continue;
            if (slot === "F" && gKey !== "F") continue;
            byGenderDur[slot][dt].raw.push({ ...row });
          }
        }
      })
    );
  }

  console.log("[buildPeakPowerFromPeak28dRollupsOnePass] rollupMiss", rollupMiss, "users", docs.length);

  const out = { all: {}, M: {}, F: {} };
  genders.forEach((g) => {
    for (const dt of durKeys) {
      const raw = byGenderDur[g][dt].raw;
      raw.sort((a, b) => b.wkg - a.wkg);
      const withRank = raw.map((e, j) => ({ ...e, rank: j + 1 }));
      const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
      withRank.forEach((e) => {
        if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
      });
      let cohortAvgHrBpm = null;
      if (DURATION_HR_FIELDS[dt] && cohortN[g][dt] > 0) {
        cohortAvgHrBpm = Math.round((cohortSum[g][dt] / cohortN[g][dt]) * 10) / 10;
      }
      out[g][dt] = {
        entries: withRank,
        byCategory,
        cohortAvgHrBpm: cohortAvgHrBpm != null && !isNaN(cohortAvgHrBpm) ? cohortAvgHrBpm : null,
      };
    }
  });
  return out;
}

/** [비용절감] usersSnap을 외부에서 주입받아 중복 users.get() 방지
 * @param {string|null} [onlyDuration] max|1min|… 지정 시 해당 구간만 집계·반환(수동 1구간 재실행용) */
async function buildPeakPowerAllDurationsForRangeAllGendersOnePass(db, startStr, endStr, usersSnap = null, onlyDuration = null) {
  const genders = ["all", "M", "F"];
  const durKeys =
    onlyDuration && DURATION_FIELDS[onlyDuration]
      ? [onlyDuration]
      : Object.keys(DURATION_FIELDS);
  const byGenderDur = {};
  genders.forEach((g) => {
    byGenderDur[g] = {};
    for (const dt of durKeys) {
      byGenderDur[g][dt] = { raw: [] };
    }
  });
  const cohortSum = { all: {}, M: {}, F: {} };
  const cohortN = { all: {}, M: {}, F: {} };
  genders.forEach((g) => {
    for (const dt of Object.keys(DURATION_HR_FIELDS)) {
      cohortSum[g][dt] = 0;
      cohortN[g][dt] = 0;
    }
  });

  const snap = usersSnap ?? await db.collection("users").get();
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += RANKING_ONE_PASS_BATCH) {
    const batch = docs.slice(i, i + RANKING_ONE_PASS_BATCH);
    await Promise.all(
      batch.map(async (udoc) => {
        const userId = udoc.id;
        const data = udoc.data();
        const name = data.name || "(이름 없음)";
        const gKey = genderKeyFromUserData(data);
        const birthYear = data.birth_year ?? data.birthYear ?? data.birth?.year ?? null;
        const challenge = data.challenge || "Fitness";
        const leagueCategory = getLeagueCategory(challenge, birthYear);
        if (!leagueCategory) return;

        await rankingDayRollup.ensureRankingBucketsFilledForRange(db, userId, data, startStr, endStr);
        const dates = rankingDayRollup.listInclusiveYmdsSeoul(startStr, endStr);
        const refs = dates.map((ymd) => rankingDayRollup.bucketRef(db, userId, ymd));
        const bucketSnaps = await rankingDayRollup.chunkedGetAll(db, refs, 30);
        const peakMap = rankingDayRollup.computeFourWeekGcStylePeaksFromBucketSnaps(
          data,
          bucketSnaps,
          startStr,
          endStr
        );
        const hrMax = rankingDayRollup.maxHrByDurationFromBucketSnaps(bucketSnaps, startStr, endStr);
        for (const slot of genders) {
          if (slot === "M" && gKey !== "M") continue;
          if (slot === "F" && gKey !== "F") continue;
          for (const dth of Object.keys(DURATION_HR_FIELDS)) {
            if (hrMax[dth] > 0) {
              cohortSum[slot][dth] += hrMax[dth];
              cohortN[slot][dth] += 1;
            }
          }
        }
        if (!peakMap) return;
        for (const dt of Object.keys(peakMap.peaks)) {
          const p = peakMap.peaks[dt];
          if (!p || p.wkg <= 0) continue;
          const row = {
            userId,
            name,
            wkg: p.wkg,
            watts: p.watts,
            weightKg: p.weightKg,
            ageCategory: leagueCategory,
            gender: String(data.gender || data.sex || "").toLowerCase(),
            is_private: privacyFlagFromFirestoreDoc(data),
            profileImageUrl: profileImageUrlFromUserData(data),
            ...rankingUserStatusFieldsFromData(data),
          };
          for (const slot of genders) {
            if (slot === "M" && gKey !== "M") continue;
            if (slot === "F" && gKey !== "F") continue;
            byGenderDur[slot][dt].raw.push({ ...row });
          }
        }
      })
    );
  }

  const out = { all: {}, M: {}, F: {} };
  genders.forEach((g) => {
    for (const dt of durKeys) {
      const raw = byGenderDur[g][dt].raw;
      raw.sort((a, b) => b.wkg - a.wkg);
      const withRank = raw.map((e, j) => ({ ...e, rank: j + 1 }));
      const byCategory = { Supremo: withRank, Bianco: [], Rosa: [], Infinito: [], Leggenda: [], Assoluto: [] };
      withRank.forEach((e) => {
        if (byCategory[e.ageCategory]) byCategory[e.ageCategory].push(e);
      });
      let cohortAvgHrBpm = null;
      if (DURATION_HR_FIELDS[dt] && cohortN[g][dt] > 0) {
        cohortAvgHrBpm = Math.round((cohortSum[g][dt] / cohortN[g][dt]) * 10) / 10;
      }
      out[g][dt] = { entries: withRank, byCategory, cohortAvgHrBpm: cohortAvgHrBpm != null && !isNaN(cohortAvgHrBpm) ? cohortAvgHrBpm : null };
    }
  });
  return out;
}

/**
 * uid가 참가한 방장 id 집합(최근 30일·서울, rides 스캔 1회)
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} uid
 */
/**
 * 클럽/그룹 랭킹 탭의 "내가 참가한 모임" 표시(currentUserParticipated)용 — 뷰어가 참가한
 * 오픈 라이딩의 호스트 uid 집합을 조회한다.
 * [2026-08] Firestore rides 전체 스캔(랭킹보드 클럽 탭 요청마다 매번 발생, 라우팅 설정과
 * 무관하게 항상 실행됨) 대신 Supabase open_ride_participants/open_rides를 사용하도록 변경
 * — 랭킹보드 표시 로직에서 Firestore 조회 트래픽을 없애기 위함(기존 반환 형태·시맨틱 동일:
 * 취소되지 않고 날짜 범위 내인 라이딩만, 호스트 firebase uid Set).
 */
async function getHostUserIdsForOpenRidesParticipation(db, uid, startStr, endStr) {
  const out = new Set();
  if (!uid) return out;
  const uidStr = String(uid).trim();
  try {
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();

    const { data: viewerRow, error: viewerErr } = await supabase
      .from("users")
      .select("id")
      .eq("firebase_uid", uidStr)
      .maybeSingle();
    if (viewerErr || !viewerRow || !viewerRow.id) return out;
    const viewerUuid = String(viewerRow.id);

    const { data: partRows, error: partErr } = await supabase
      .from("open_ride_participants")
      .select("ride_id")
      .eq("user_id", viewerUuid)
      .eq("is_waitlist", false);
    if (partErr || !partRows || !partRows.length) return out;
    const rideIds = Array.from(
      new Set(partRows.map((r) => r && r.ride_id).filter(Boolean).map(String))
    );
    if (!rideIds.length) return out;

    const { data: rideRows, error: rideErr } = await supabase
      .from("open_rides")
      .select("host_user_id, ride_date, status")
      .in("id", rideIds)
      .gte("ride_date", startStr)
      .lte("ride_date", endStr)
      .neq("status", "cancelled");
    if (rideErr || !rideRows || !rideRows.length) return out;
    const hostUuids = Array.from(
      new Set(rideRows.map((r) => r && r.host_user_id).filter(Boolean).map(String))
    );
    if (!hostUuids.length) return out;

    const { data: hostUserRows, error: hostErr } = await supabase
      .from("users")
      .select("id, firebase_uid")
      .in("id", hostUuids);
    if (hostErr || !hostUserRows) return out;
    hostUserRows.forEach((u) => {
      const fUid = u && u.firebase_uid ? String(u.firebase_uid).trim() : "";
      if (fUid) out.add(fUid);
    });
    return out;
  } catch (e) {
    console.warn(
      "[getHostUserIdsForOpenRidesParticipation] Supabase 조회 실패:",
      e && e.message ? e.message : e
    );
    return out;
  }
}

/**
 * 그룹 랭킹 응답(집계본)에 참가 여부·랭크만 뷰어에 맞게 덮어쓰기
 * @param {string|null} uid
 */
async function applyGroupRankingParticipationForViewer(db, byCategory, entries, startStr, endStr, uid) {
  if (!byCategory || !Array.isArray(entries)) return;
  const hostSet = await getHostUserIdsForOpenRidesParticipation(db, uid, startStr, endStr);
  const sup = byCategory.Supremo;
  if (Array.isArray(sup)) {
    for (const row of sup) {
      if (row && row.userId) {
        row.currentUserParticipated = hostSet.has(String(row.userId).trim());
      }
    }
  }
  for (const row of entries) {
    if (row && row.userId) {
      row.currentUserParticipated = hostSet.has(String(row.userId).trim());
    }
  }
}

/**
 * 주간 TSS·TOP10 전체 스캔 집계 (수동·마스터 03:40·09:00 스케줄).
 * @param {FirebaseFirestore.Firestore} db
 */
async function refreshWeeklyMileageTop10AggregatesOnly(db) {
  const t0 = Date.now();
  const writeFirebaseWeekly =
    await shouldRunFirebaseRankingScheduledJob(db, "scheduledWeeklyTop10PeakRefresh");
  if (!writeFirebaseWeekly) {
    const r = await runSupabaseWeeklyTssDaytimePipeline(
      db,
      "[refreshWeeklyMileageTop10AggregatesOnly]"
    );
    console.log("[refreshWeeklyMileageTop10AggregatesOnly] supabase daytime (Firebase write skipped)", r);
    return r;
  }
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const { startStr: wPrevS, endStr: wPrevE } = getWeekRangeSeoul(-1);
  const sharedUsersSnap = await db.collection("users").get();
  console.log("[refreshWeeklyMileageTop10AggregatesOnly] start", {
    userCount: sharedUsersSnap.size,
    wStart,
    wEnd,
    wPrevS,
    wPrevE,
  });

  try {
    const parityResult = await supabaseDualWriteServer.runWeeklyTssSupabaseParityForActiveUsers(
      db,
      admin,
      wStart,
      wEnd
    );
    console.log("[refreshWeeklyMileageTop10AggregatesOnly] supabase weekly TSS parity sync", {
      wStart,
      wEnd,
      ...parityResult,
    });
  } catch (syncErr) {
    console.warn(
      "[refreshWeeklyMileageTop10AggregatesOnly] supabase parity warn:",
      syncErr && syncErr.message ? syncErr.message : syncErr
    );
  }

  const boardsByGender = {};
  for (const gender of ["all", "M", "F"]) {
    const tssPayload = await supabaseRankingReader.fetchWeeklyTssRanking(
      admin,
      wStart,
      wEnd,
      gender
    );
    boardsByGender[gender] = {
      entries: (tssPayload && tssPayload.entries) || [],
      byCategory: (tssPayload && tssPayload.byCategory) || {},
    };
    const tssBoard = boardsByGender[gender];
    if (tssBoard && tssBoard.byCategory) {
      await applyPeakRankChanges(db, tssBoard.byCategory, `peak_tss_weekly_${gender}`);
    }
  }
  await persistWeeklyTssBoardsAndTop10(db, wStart, wEnd, boardsByGender);

  const entriesPrev = await getWeeklyRankingEntries(db, wPrevS, wPrevE, sharedUsersSnap);
  const top10Prev = entriesPrev.slice(0, 10).map((e, i) => weeklyTop10RowFromEntry(e, i));
  await writeRankingAggregatePayload(db, `weekly_ranking_full_${wPrevS}_${wPrevE}`, {
    fullEntries: entriesPrev,
    ranking: top10Prev,
    startStr: wPrevS,
    endStr: wPrevE,
  });

  console.log("[refreshWeeklyMileageTop10AggregatesOnly] done", { ms: Date.now() - t0 });
  return { mode: "full", ms: Date.now() - t0 };
}

/**
 * A안 00:05 — 전일 집계 + 오늘 1일 버킷 증분 (users 전체 스캔 없음).
 */
async function refreshWeeklyTssMidnightIncremental(db) {
  const t0 = Date.now();
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const prevEnd = previousCalendarDayStr(wEnd);
  const sharedUsersSnap = await db.collection("users").get();
  console.log("[refreshWeeklyTssMidnightIncremental] start", {
    wStart,
    wEnd,
    prevEnd,
    userCount: sharedUsersSnap.size,
  });

  const boardsByGender = {};
  for (const gender of ["all", "M", "F"]) {
    boardsByGender[gender] = await buildWeeklyTssBoardIncrementalFromPreviousDay(
      db,
      wStart,
      wEnd,
      gender,
      sharedUsersSnap
    );
  }
  await persistWeeklyTssBoardsAndTop10(db, wStart, wEnd, boardsByGender);
  console.log("[refreshWeeklyTssMidnightIncremental] done", { ms: Date.now() - t0 });
  return { mode: "incremental", ms: Date.now() - t0 };
}

/**
 * (레거시) 집계가 minAgeMs 이상 지났을 때만 전체 TSS 스캔 — 일 2회 스케줄로 대체됨.
 */
async function refreshWeeklyMileageTop10IfStale(db, minAgeMs) {
  const maxAge = minAgeMs != null ? minAgeMs : RANKING_HOURLY_TSS_REFRESH_MIN_AGE_MS;
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const stale = await isWeeklyTssAllAggregateStale(db, wStart, wEnd, maxAge);
  if (!stale) {
    console.log("[refreshWeeklyMileageTop10IfStale] skip (fresh aggregate)", { wStart, wEnd, maxAgeMs: maxAge });
    return { skipped: true, reason: "fresh" };
  }
  return refreshWeeklyMileageTop10AggregatesOnly(db);
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {boolean} [forceReconcile=false] true이면 집계 전 모든 사용자의 현재·이전 주 일 버킷을 logs에서 강제 재계산.
 * @param {{ skipPersonalSpeed?: boolean }} [opts] skipPersonalSpeed=true면 183일 독주 구간 생략(수동 긴급 완료용).
 */
async function runRebuildRankingAggregatesCore(db, forceReconcile, opts) {
  const t0 = Date.now();
  let wrote = 0;
  let lastPhase = "init";
  const { startStr: wStart, endStr: wEnd } = getWeekRangeSeoul();
  const { startStr: wPrevS, endStr: wPrevE } = getWeekRangeSeoul(-1);
  const { startStr: r90s, endStr: r90e } = getRolling90DaysRangeSeoul();
  const { startStr: r30s, endStr: r30e } = getRolling30DaysRangeSeoul();
  const skipPersonalSpeed = !!(opts && opts.skipPersonalSpeed);
  try {
    await markMasterDailyRankingRebuildRunning(db, {
      forceReconcile: !!forceReconcile,
      skipPersonalSpeed,
      timeoutLimitSec: 3600,
    });
    lastPhase = "users_fetch";
  // [비용절감] users 컬렉션을 단 1회만 읽어 모든 랭킹 함수에 공유 주입 (기존 10회 → 1회)
  const sharedUsersSnap = await db.collection("users").get();
  console.log("[runRebuildRankingAggregatesCore] users snapshot fetched once, docs:", sharedUsersSnap.size,
    { forceReconcile: !!forceReconcile, skipPersonalSpeed, wStart, wEnd });
  await markMasterDailyRankingRebuildProgress(db, "users_fetch_done", {
    userCount: sharedUsersSnap.size,
    elapsedMs: Date.now() - t0,
  });

  // ── 0. 버킷 강제 재계산 (수동 집계 시에만 실행) ──
  // 사용자 루프를 집계 루프와 분리하지 않고 여기서 일괄 처리함으로써 Firestore 읽기 중복을 줄임.
  const allUserDocs = sharedUsersSnap.docs;
  if (forceReconcile) {
    const RECONCILE_BATCH = 10; // 동시 처리 사용자 수 (타임아웃 방지)
    for (let i = 0; i < allUserDocs.length; i += RECONCILE_BATCH) {
      const batch = allUserDocs.slice(i, i + RECONCILE_BATCH);
      await Promise.all(batch.map(async (userDoc) => {
        const uid = userDoc.id;
        const udata = userDoc.data() || {};
        try {
          await rankingDayRollup.ensureRankingBucketsFilledForRange(db, uid, udata, wStart, wEnd, true);
          await rankingDayRollup.ensureRankingBucketsFilledForRange(db, uid, udata, wPrevS, wPrevE, true);
        } catch (e) {
          console.warn("[runRebuildRankingAggregatesCore] bucket reconcile 실패:", uid, e && e.message);
        }
      }));
    }
    console.log("[runRebuildRankingAggregatesCore] 버킷 강제 재계산 완료, ms:", Date.now() - t0);
  }

  lastPhase = "supabase_weekly_tss_parity";
  if (!(opts && opts.skipSupabaseParity)) {
  try {
    const parityEarly = await supabaseDualWriteServer.runWeeklyTssSupabaseParityForActiveUsers(
      db,
      admin,
      wStart,
      wEnd
    );
    console.log("[runRebuildRankingAggregatesCore] supabase weekly TSS parity", parityEarly);
    await markMasterDailyRankingRebuildProgress(db, "supabase_weekly_tss_parity_done", {
      ...parityEarly,
      elapsedMs: Date.now() - t0,
    });
  } catch (parityErr) {
    console.warn(
      "[runRebuildRankingAggregatesCore] supabase weekly TSS parity warn:",
      parityErr && parityErr.message ? parityErr.message : parityErr
    );
  }
  }

  const writeFirebaseWeeklyTss = await shouldRunFirebaseRankingScheduledJob(
    db,
    "rebuildRankingAggregates"
  );

  // ── 1. 주간 TSS 집계 (gender=all,M,F) — Supabase pg_cron 03:40 대체 시 Firebase Write 생략 ──
  let weeklyRankingFullCurrent = null;
  if (writeFirebaseWeeklyTss) {
  for (const gender of ["all", "M", "F"]) {
    const tss = await getWeeklyTssRankingBoardEntries(db, wStart, wEnd, gender, sharedUsersSnap);
    await applyPeakRankChanges(db, tss.byCategory, `peak_tss_weekly_${gender}`);
    if (gender === "all") {
      weeklyRankingFullCurrent = tss.entries.map((e) => ({
        userId: e.userId,
        name: e.name,
        totalTss: e.totalTss,
        is_private: e.is_private === true,
        rankChange: e.rankChange,
        previousBoardRank: e.previousBoardRank,
      }));
    }
    const keyTss = `peakRanking_weekly_tss_v2_${gender}_${wStart}_${wEnd}`;
    await writeRankingAggregatePayload(db, keyTss, {
      byCategory: tss.byCategory,
      entries: tss.entries,
      startStr: wStart,
      endStr: wEnd,
    });
    wrote++;
  }

  // ── 2. weekly_ranking_full_* 을 가장 먼저 기록 ──
  const entriesCurrent = weeklyRankingFullCurrent || [];
  const top10Current = entriesCurrent.slice(0, 10).map((e, i) => weeklyTop10RowFromEntry(e, i));
  const weeklyKey = `weekly_ranking_full_${wStart}_${wEnd}`;
  await writeRankingAggregatePayload(db, weeklyKey, {
    fullEntries: entriesCurrent,
    ranking: top10Current,
    startStr: wStart,
    endStr: wEnd,
  });
  wrote++;
  console.log("[runRebuildRankingAggregatesCore] weekly_ranking_full 저장 완료", { wStart, wEnd, entries: entriesCurrent.length });
  await markMasterDailyRankingRebuildProgress(db, "weekly_tss_top10_done", { wrote, elapsedMs: Date.now() - t0 });

  // ── 3. 이전 주 TOP10 ──
  const entriesPrevEarly = await getWeeklyRankingEntries(db, wPrevS, wPrevE, sharedUsersSnap);
  const top10PrevEarly = entriesPrevEarly.slice(0, 10).map((e, i) => weeklyTop10RowFromEntry(e, i));
  const weeklyKeyPrevEarly = `weekly_ranking_full_${wPrevS}_${wPrevE}`;
  await writeRankingAggregatePayload(db, weeklyKeyPrevEarly, {
    fullEntries: entriesPrevEarly,
    ranking: top10PrevEarly,
    startStr: wPrevS,
    endStr: wPrevE,
  });
  wrote++;
  } else {
    console.log(
      "[runRebuildRankingAggregatesCore] weekly TSS/TOP10 Firebase aggregate skipped (Supabase pg_cron primary)"
    );
    await markMasterDailyRankingRebuildProgress(db, "weekly_tss_supabase_primary", {
      wrote,
      elapsedMs: Date.now() - t0,
    });
  }

  // 28일 피크·헵타곤 — 02:50·03:20 선행 완료 후 본 마스터(03:40)가 TSS·TOP10 등 갱신
  lastPhase = "after_peak_0250_heptagon_0320";
  await markMasterDailyRankingRebuildProgress(db, lastPhase, {
    wrote,
    elapsedMs: Date.now() - t0,
    peakSchedule: "scheduledPeak28dBoardAndHeptagon 02:50 KST",
    heptagonSchedule: "scheduledPeak28dHeptagonOnly 03:20 KST",
    masterSchedule: "fn_master_daily_rebuild_weekly_tss pg_cron 03:40 KST",
  });
  /** 주간 TSS·TOP10 완료 시점 — 이후 독주(28d) 구간 타임아웃 시에도 마스터 메타 확인 가능 */
  try {
    await markMasterDailyRankingRebuildComplete(db, {
      wrote,
      ms: Date.now() - t0,
      phase: "weekly_core",
      partial: true,
      r90s,
      r90e,
    });
  } catch (ePartialMeta) {
    console.warn("[runRebuildRankingAggregatesCore] weekly_core partial meta failed:", ePartialMeta && ePartialMeta.message);
  }

  // ── 4. 30일 거리 랭킹 ──
  lastPhase = "rolling30_dist";
  await markMasterDailyRankingRebuildProgress(db, lastPhase, { wrote, elapsedMs: Date.now() - t0 });
  const distRes = await runRankingAggregatePersonalDist30d(db, sharedUsersSnap);
  wrote += distRes.wrote;

  // ── 4-1. 90일 항속(독주) — 일 버킷 rollup
  if (!skipPersonalSpeed) {
    const psRes = await runRankingAggregatePersonalSpeed28d(db, sharedUsersSnap, {
      fromBucketsOnly: true,
      skipUnchanged: true,
    });
    wrote += psRes.wrote;
    await markMasterDailyRankingRebuildProgress(db, "personal_speed_done", {
      wrote,
      elapsedMs: Date.now() - t0,
      psRollup: psRes.psRollup,
    });
  } else {
    console.log("[runRebuildRankingAggregatesCore] personal_speed skipped (skipPersonalSpeed=1)");
    await markMasterDailyRankingRebuildProgress(db, "personal_speed_skipped", {
      wrote,
      elapsedMs: Date.now() - t0,
    });
  }

  lastPhase = "group_dist";
  await markMasterDailyRankingRebuildProgress(db, lastPhase, { wrote, elapsedMs: Date.now() - t0 });
  for (const gender of ["all", "M", "F"]) {
    const group = await getRolling30dGroupDistanceByHostEntries(db, r30s, r30e, null, gender);
    await applyPeakRankChanges(db, group.byCategory, `peak_group_dist_rolling30_${gender}`);
    const keyG = `peakRanking_group_dist_30d_${gender}_${r30s}_${r30e}`;
    await writeRankingAggregatePayload(db, keyG, {
      byCategory: group.byCategory,
      entries: group.entries,
      startStr: r30s,
      endStr: r30e,
      gender,
    });
    wrote++;
  }

  const ms = Date.now() - t0;
  lastPhase = "done";
  console.log("[runRebuildRankingAggregatesCore] done", { wrote, ms });
  await markMasterDailyRankingRebuildComplete(db, { wrote, ms, phase: "full", partial: false });
  return { wrote, ms };
  } catch (eCore) {
    const msFail = Date.now() - t0;
    console.error("[runRebuildRankingAggregatesCore] failed", lastPhase, eCore && eCore.message ? eCore.message : eCore);
    try {
      await markMasterDailyRankingRebuildFailed(db, eCore, { wrote, ms: msFail, lastPhase });
    } catch (eMetaFail) {
      console.warn("[runRebuildRankingAggregatesCore] failed meta write:", eMetaFail && eMetaFail.message);
    }
    throw eCore;
  }
}

/**
 * 스케줄 마스터 선행 조건: 당일 02:50 피크 보드·03:20 헵타곤 완료.
 * @param {boolean} [opts.skipGate]
 */
async function assertPeakHeptagonCompleteBeforeMaster(db, opts) {
  if (opts && opts.skipGate) return;
  const todayKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
  const peakSnap = await db.collection("ranking_meta").doc("peak_28d_board_refresh").get();
  const peak = peakSnap.exists ? peakSnap.data() || {} : {};
  if (String(peak.dateKst || "") !== todayKst || String(peak.status || "") !== "complete") {
    throw new Error(
      `peak_28d_board_refresh not ready (${peak.status || "missing"}, dateKst=${peak.dateKst || ""}, need=${todayKst})`
    );
  }
  const heptSnap = await db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC).get();
  const hept = heptSnap.exists ? heptSnap.data() || {} : {};
  if (String(hept.dateKst || "") !== todayKst || String(hept.status || "") !== "complete") {
    throw new Error(
      `heptagon_daily_rebuild not ready (${hept.status || "missing"}, dateKst=${hept.dateKst || ""}, need=${todayKst})`
    );
  }
}

/**
 * KST 03:38 — pg_cron 03:40 마스터 직전 Firestore→Supabase 주간 TSS parity (Supabase 집계 모드 전용)
 * [스케줄 정지 2026-09-07] 잡 내부 Strava gap parity가 429 증폭 — Cloud Scheduler PAUSED.
 */
const scheduledPreMasterWeeklyTssParityOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "38 3 * * *",
  timeZone: "Asia/Seoul",
  memory: "1GiB",
  timeoutSeconds: 1800,
});
if (STRAVA_CLIENT_SECRET) {
  scheduledPreMasterWeeklyTssParityOptions.secrets =
    scheduledPreMasterWeeklyTssParityOptions.secrets || [];
  if (!scheduledPreMasterWeeklyTssParityOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    scheduledPreMasterWeeklyTssParityOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
// exports.scheduledPreMasterWeeklyTssParity = onSchedule(
//   scheduledPreMasterWeeklyTssParityOptions,
//   async () => {
//     if (await shouldRunFirebaseRankingScheduledJob(admin.firestore(), "rebuildRankingAggregates")) {
//       return;
//     }
//     if (!shouldRunSupabaseWeeklyTssParitySchedule()) return;
//     const db = admin.firestore();
//     try {
//       await runWeeklyTssSupabaseParityScheduledJob(db, "[scheduledPreMasterWeeklyTssParity]");
//     } catch (e) {
//       console.error("[scheduledPreMasterWeeklyTssParity]", e && e.message ? e.message : e);
//       throw e;
//     }
//   }
// );

/* rebuildRankingAggregates: 2026-09-25 삭제 — Supabase pg_cron 이 대체(비용 절감 1단계에서 일시중지 후 제거) */

/**
 * 수동: `rebuildRankingAggregates`(03:40 마스터)와 동일. ?skipPeakHeptagonGate=1 선행 게이트 생략.
 * (구버전: TOP10만 먼저 응답 후 백그라운드 — 9분 제한에 피크·독주가 거의 항상 중단됨)
 * GET/POST ?secret=stelvio-internal-sync-v1
 * 선택: ?forceReconcile=true — TSS 일 버킷 logs 강제 재계산
 * 예: Invoke-RestMethod -Uri "https://us-central1-stelvio-ai.cloudfunctions.net/manualRebuildWeeklyRanking?secret=stelvio-internal-sync-v1"
 */
exports.manualRebuildWeeklyRanking = onRequest(
  { cors: true, timeoutSeconds: 3600, memory: "2GiB" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }

    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;

    const db = admin.firestore();
    if (!authorized) {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const grade = await getCachedCallerGrade(db, uid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    const forceReconcile =
      String(req.query?.forceReconcile || req.body?.forceReconcile || "").toLowerCase() === "true" ||
      String(req.query?.forceReconcile || req.body?.forceReconcile || "") === "1";
    const skipPersonalSpeed =
      String(req.query?.skipPersonalSpeed || req.body?.skipPersonalSpeed || "").toLowerCase() === "true" ||
      String(req.query?.skipPersonalSpeed || req.body?.skipPersonalSpeed || "") === "1";
    const forceRun =
      String(req.query?.force || req.body?.force || "").toLowerCase() === "true" ||
      String(req.query?.force || req.body?.force || "") === "1";
    const skipPeakHeptagonGate =
      String(req.query?.skipPeakHeptagonGate || req.body?.skipPeakHeptagonGate || "").toLowerCase() === "true" ||
      String(req.query?.skipPeakHeptagonGate || req.body?.skipPeakHeptagonGate || "") === "1";
    const startedAt = new Date().toISOString();

    if (await masterManualRebuildAlreadyRunning(db, { force: forceRun })) {
      res.status(409).json({
        success: false,
        error:
          "마스터 랭킹 집계가 이미 실행 중입니다. 25분 후 재시도하거나 ?force=1 로 고착 running 을 해제하세요.",
        checkMetaDoc: `ranking_meta/${RANKING_MASTER_REBUILD_META_DOC}`,
      });
      return;
    }

    res.status(202).json({
      success: true,
      accepted: true,
      startedAt,
      forceReconcile,
      skipPersonalSpeed,
      message:
        "전체 랭킹 집계를 시작했습니다. Firestore ranking_meta/master_daily_rebuild 의 lastPhase·progressAt 으로 진행을 확인하세요. 60분 타임아웃.",
      logKeywords: [
        "[runRebuildRankingAggregatesCore] weekly_ranking_full 저장 완료",
        "[runRebuildRankingAggregatesCore] done",
        "[manualRebuildWeeklyRanking] 완료",
      ],
      checkMetaDoc: `ranking_meta/${RANKING_MASTER_REBUILD_META_DOC}`,
      progressFields: ["lastPhase", "progressAt", "elapsedMs"],
    });

    try {
      await assertPeakHeptagonCompleteBeforeMaster(db, { skipGate: skipPeakHeptagonGate });
      const useFirebaseWeekly = await shouldRunFirebaseRankingScheduledJob(
        db,
        "rebuildRankingAggregates"
      );
      let r;
      if (!useFirebaseWeekly) {
        const sbMaster = await runSupabaseWeeklyTssMasterPipeline(db, {
          forceReconcile,
          logPrefix: "[manualRebuildWeeklyRanking]",
        });
        r = await runRebuildRankingAggregatesCore(db, forceReconcile, {
          skipPersonalSpeed,
          skipSupabaseParity: true,
        });
        r = { ...r, supabaseWeeklyMaster: sbMaster };
      } else {
        r = await runRebuildRankingAggregatesCore(db, forceReconcile, { skipPersonalSpeed });
      }
      console.log("[manualRebuildWeeklyRanking] 완료", JSON.stringify({ ...r, startedAt, forceReconcile }));
    } catch (e) {
      console.error("[manualRebuildWeeklyRanking] full 집계 오류:", e && e.message ? e.message : e);
      try {
        await markMasterDailyRankingRebuildFailed(db, e, { startedAt, forceReconcile, source: "manualRebuildWeeklyRanking" });
      } catch (eMeta) {
        console.warn("[manualRebuildWeeklyRanking] failed meta write:", eMeta && eMeta.message);
      }
    }
  }
);

/**
 * 수동 부분 집계 — TSS·TOP10 없이 피크·독주·거리만 따로 실행.
 * GET ?secret=stelvio-internal-sync-v1&phase=...
 *
 * phase:
 *   peak_monthly     — Max~60분 28일 전체 (21문서: 7구간×3성별)
 *   peak_duration    — 28일 단일 구간 (+ duration=max|1min|5min|10min|20min|40min|60min)
 *   personal_speed   — 독주 90일
 *   personal_dist    — 개인 거리 30일
 *
 * 진행: ranking_meta/manual_ranking_phase_rebuild
 */
exports.manualRebuildRankingPhase = onRequest(
  { cors: true, timeoutSeconds: 3600, memory: "2GiB" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }

    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    const db = admin.firestore();
    if (!authorized) {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const grade = await getCachedCallerGrade(db, uid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    const phase = String(req.query.phase || req.body?.phase || "")
      .trim()
      .toLowerCase();
    const duration = String(req.query.duration || req.body?.duration || "").trim();
    const validPhases = ["peak_monthly", "peak_duration", "personal_speed", "personal_dist"];
    if (!validPhases.includes(phase)) {
      res.status(400).json({
        success: false,
        error: "phase 필수: peak_monthly | peak_duration | personal_speed | personal_dist",
        durations: Object.keys(DURATION_FIELDS),
      });
      return;
    }
    if (phase === "peak_duration" && !DURATION_FIELDS[duration]) {
      res.status(400).json({
        success: false,
        error: "peak_duration 은 duration 필수",
        durations: Object.keys(DURATION_FIELDS),
      });
      return;
    }

    const startedAt = new Date().toISOString();
    const r90 = getRolling90DaysRangeSeoul();
    res.status(202).json({
      success: true,
      accepted: true,
      startedAt,
      phase,
      duration: phase === "peak_duration" ? duration : null,
      rolling90: r90,
      checkMetaDoc: `ranking_meta/${RANKING_PHASE_REBUILD_META_DOC}`,
      message: "부분 집계 시작. Firestore manual_ranking_phase_rebuild 의 status·progressAt 확인.",
    });

    try {
      let r;
      if (phase === "peak_monthly") {
        r = await runRankingAggregatePeakMonthly28d(db, null, {
          skipRollupBatch: true,
          skipUsersFetch: true,
          allowLegacyFallback: false,
        });
      } else if (phase === "peak_duration") {
        r = await runRankingAggregatePeakMonthlyOneDuration(db, duration);
      } else if (phase === "personal_speed") {
        r = await runRankingAggregatePersonalSpeed28d(db, null, { fromBucketsOnly: true });
      } else {
        r = await runRankingAggregatePersonalDist30d(db);
      }
      console.log("[manualRebuildRankingPhase] 완료", JSON.stringify({ startedAt, ...r }));
    } catch (e) {
      console.error("[manualRebuildRankingPhase]", phase, e && e.message ? e.message : e);
      try {
        await markManualRankingPhaseMeta(db, phase, "failed", {
          lastError: e && e.message ? e.message : String(e),
          duration: phase === "peak_duration" ? duration : null,
        });
      } catch (eMeta) {
        console.warn("[manualRebuildRankingPhase] failed meta write:", eMeta && eMeta.message);
      }
    }
  }
);

/* scheduledWeeklyTop10PeakRefresh: 2026-09-25 삭제 — Supabase pg_cron 이 대체(비용 절감 1단계에서 일시중지 후 제거) */

/** @deprecated KST 00:05 증분 스케줄 제거 — TOP10은 03:40 마스터 + 09:00 2회만 갱신. refreshWeeklyTssMidnightIncremental()은 수동용 유지 */

/**
 * KST 04:45·21:45 — 이번 주 활동 사용자 전원 Supabase 주간 TSS parity (Strava 지연 수집 보정)
 * [스케줄 정지 2026-09-07] Strava gap parity 호출로 앱 레이트리밋(429) 소진 — Cloud Scheduler PAUSED.
 */
const scheduledWeeklyTssSupabaseParityOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  schedule: "45 4,21 * * *",
  timeZone: "Asia/Seoul",
  memory: "1GiB",
  timeoutSeconds: 1800,
});
if (STRAVA_CLIENT_SECRET) {
  scheduledWeeklyTssSupabaseParityOptions.secrets =
    scheduledWeeklyTssSupabaseParityOptions.secrets || [];
  if (!scheduledWeeklyTssSupabaseParityOptions.secrets.includes(STRAVA_CLIENT_SECRET)) {
    scheduledWeeklyTssSupabaseParityOptions.secrets.push(STRAVA_CLIENT_SECRET);
  }
}
// exports.scheduledWeeklyTssSupabaseParity = onSchedule(
//   scheduledWeeklyTssSupabaseParityOptions,
//   async () => {
//     if (!shouldRunSupabaseWeeklyTssParitySchedule()) {
//       console.log("[scheduledWeeklyTssSupabaseParity] skipped (env disabled)");
//       return;
//     }
//     const db = admin.firestore();
//     try {
//       await runWeeklyTssSupabaseParityScheduledJob(db, "[scheduledWeeklyTssSupabaseParity]");
//     } catch (e) {
//       console.error("[scheduledWeeklyTssSupabaseParity]", e && e.message ? e.message : e);
//       throw e;
//     }
//   }
// );

/**
 * KST 02:50 — Strava 00:10 갭 탐지 직후 peak_28d rollup → 피크 보드(21) → 헵타곤 GC.
 * 23:00 마스터 타임아웃·고착 시에도 Max~60분·7축이 당일 갱신되도록 분리.
 */
/* scheduledPeak28dBoardAndHeptagon: 2026-09-25 삭제 — Supabase pg_cron 이 대체(비용 절감 1단계에서 일시중지 후 제거) */

/** peak_28d rollup 청크 백필 — Supabase pg_cron stelvio_ranking_metrics_backfill_chunk 로 이관 (2026-06-28). */

/* scheduledPeak28dHeptagonOnly: 2026-09-25 삭제 — Supabase pg_cron 이 대체(비용 절감 1단계에서 일시중지 후 제거) */

/**
 * 관리자(grade=1): 랭킹·집계 Read DB 전환 — appConfig/supabase_read_routing
 * GET: 현재 readSource(firebase|supabase) · POST/JSON body: { readSource: "firebase"|"supabase" }
 */
exports.adminSupabaseReadRouting = onRequest(
  { cors: true, timeoutSeconds: 30 },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET 또는 POST만 지원합니다." });
      return;
    }

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const payload = await rankingReadRoutingAdmin.handleAdminSupabaseReadRouting(
        admin,
        req,
        req.method,
        uid
      );
      res.status(200).json(payload);
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminSupabaseReadRouting]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/**
 * 관리자(grade=1): Firebase 표시용 랭킹 사전집계 스케줄 ON/OFF.
 * 기본은 Supabase 모드(OFF). POST { mode:"firebase", firebaseScheduledEnabled:true } 로 긴급 활성화.
 */
exports.adminRankingAggregationControl = onRequest(
  { cors: true, timeoutSeconds: 30 },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET 또는 POST만 지원합니다." });
      return;
    }

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const db = admin.firestore();
      const ref = db
        .collection(RANKING_AGGREGATION_CONTROL_DOC.collection)
        .doc(RANKING_AGGREGATION_CONTROL_DOC.doc);

      if (req.method === "POST") {
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const modeRaw = String(body.mode || req.query.mode || "").trim().toLowerCase();
        const mode = modeRaw === "firebase" ? "firebase" : "supabase";
        const firebaseScheduledEnabled =
          body.firebaseScheduledEnabled != null
            ? body.firebaseScheduledEnabled === true || String(body.firebaseScheduledEnabled).toLowerCase() === "true"
            : mode === "firebase";
        const next = {
          mode,
          firebaseScheduledEnabled,
          disabledJobs: body.disabledJobs && typeof body.disabledJobs === "object" ? body.disabledJobs : {},
          enabledJobs: body.enabledJobs && typeof body.enabledJobs === "object" ? body.enabledJobs : {},
          updatedBy: uid,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        await ref.set(next, { merge: true });
      }

      const snap = await ref.get();
      res.status(200).json({
        success: true,
        docPath: `${RANKING_AGGREGATION_CONTROL_DOC.collection}/${RANKING_AGGREGATION_CONTROL_DOC.doc}`,
        defaultMode: "supabase",
        control: snap.exists ? snap.data() : { mode: "supabase", firebaseScheduledEnabled: false },
        emergencyEnableExample: {
          mode: "firebase",
          firebaseScheduledEnabled: true,
          disabledJobs: {},
          enabledJobs: {},
        },
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminRankingAggregationControl]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/**
 * 관리자(grade=1): Supabase public.users.firebase_uid 역매핑 1회/보정 동기화.
 * 랭킹 조회·스냅샷 생성이 Firestore users 전체 스캔 없이 Supabase만으로 동작하게 한다.
 */
exports.adminSyncSupabaseFirebaseUidMap = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "1GiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const db = admin.firestore();
      const snap = await db.collection("users").select().get();
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      const uidConfig = {
        uidNamespace: supabaseDualWriteServer.uidNamespaceParam.value(),
        uidMode: supabaseDualWriteServer.uidModeParam.value() === "literal" ? "literal" : "v5",
      };
      const rows = snap.docs
        .map((doc) => {
          const supabaseId = supabaseDualWriteServer.resolveUserUuid(
            doc.id,
            uidConfig.uidNamespace,
            uidConfig.uidMode
          );
          return supabaseId ? { id: supabaseId, firebase_uid: doc.id } : null;
        })
        .filter(Boolean);

      let updated = 0;
      for (let i = 0; i < rows.length; i += 25) {
        const chunk = rows.slice(i, i + 25);
        await Promise.all(chunk.map(async (row) => {
          const { error } = await supabase
            .from("users")
            .update({ firebase_uid: row.firebase_uid })
            .eq("id", row.id);
          if (error) throw error;
          updated += 1;
        }));
      }

      res.status(200).json({
        success: true,
        scanned: snap.size,
        updated,
        message: "Supabase users.firebase_uid 역매핑 동기화 완료",
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminSyncSupabaseFirebaseUidMap]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/**
 * 관리자(grade=1): Firestore users/{uid}/logs 의 Strava 로그를 Supabase rides로 재전송.
 * dual_write_status와 무관하게 STRAVA ingest 백필은 강제 실행한다.
 */
exports.adminBackfillStravaLogsToSupabase = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 3600, memory: "1GiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, callerUid);
      const db = admin.firestore();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const targetUsers = String(body.targetUsers || req.query.targetUsers || "").trim().toLowerCase();
      const requestedUid = String(body.uid || body.userId || req.query.uid || req.query.userId || "").trim();
      const startDate = String(body.startDate || req.query.startDate || "").trim();
      const endDate = String(body.endDate || req.query.endDate || "").trim();
      const startAfterUid = String(body.startAfterUid || req.query.startAfterUid || "").trim();
      const dryRun = String(body.dryRun ?? req.query.dryRun ?? "false").toLowerCase() === "true";
      const maxUsers = Math.max(1, Math.min(300, Number(body.maxUsers || req.query.maxUsers || 50) || 50));
      const maxLogsPerUser = Math.max(
        1,
        Math.min(3000, Number(body.maxLogsPerUser || req.query.maxLogsPerUser || 1000) || 1000)
      );

      let userDocs = [];
      if (targetUsers === "all") {
        let usersQuery = db
          .collection("users")
          .orderBy(admin.firestore.FieldPath.documentId())
          .limit(maxUsers);
        if (startAfterUid) usersQuery = usersQuery.startAfter(startAfterUid);
        const usersSnap = await usersQuery.get();
        userDocs = usersSnap.docs;
      } else {
        const uid = requestedUid || callerUid;
        const userSnap = await db.collection("users").doc(uid).get();
        if (!userSnap.exists) {
          res.status(404).json({ success: false, error: "대상 사용자를 찾을 수 없습니다." });
          return;
        }
        userDocs = [userSnap];
      }

      let scannedUsers = 0;
      let provisionedUsers = 0;
      let scannedLogs = 0;
      let migratedLogs = 0;
      let skippedLogs = 0;
      let failedLogs = 0;
      let truncatedUsers = 0;
      const errors = [];

      for (const userDoc of userDocs) {
        const userId = userDoc.id;
        scannedUsers += 1;
        if (!dryRun) {
          try {
            await supabaseUserProvision.provisionSupabaseUserAfterProfile(admin, userId);
            provisionedUsers += 1;
          } catch (e) {
            errors.push({
              userId,
              phase: "provision",
              message: e && e.message ? e.message : String(e),
            });
          }
        }

        const logsSnap = await db
          .collection("users")
          .doc(userId)
          .collection("logs")
          .where("source", "==", "strava")
          .limit(maxLogsPerUser)
          .get();
        if (logsSnap.size >= maxLogsPerUser) truncatedUsers += 1;

        for (const logDoc of logsSnap.docs) {
          const log = logDoc.data() || {};
          const dateStr = rankingDayRollup.normalizeLogDateToSeoulYmd(log.date);
          if (startDate && dateStr && dateStr < startDate) {
            skippedLogs += 1;
            continue;
          }
          if (endDate && dateStr && dateStr > endDate) {
            skippedLogs += 1;
            continue;
          }
          scannedLogs += 1;
          if (dryRun) continue;
          try {
            const result = await supabaseDualWriteServer.runSecondaryAfterStravaLogSave(
              admin,
              userId,
              logDoc.id,
              log,
              { force: true }
            );
            if (result && result.skipped) skippedLogs += 1;
            else migratedLogs += 1;
          } catch (e) {
            failedLogs += 1;
            if (errors.length < 30) {
              errors.push({
                userId,
                logId: logDoc.id,
                activityId: log.activity_id || null,
                date: log.date || null,
                message: e && e.message ? e.message : String(e),
              });
            }
          }
        }
      }

      let parityUsers = 0;
      let parityRidesSynced = 0;
      let parityBucketsSynced = 0;
      if (!dryRun && startDate && endDate) {
        const parityUserIds = userDocs.map((d) => d.id);
        try {
          const parity = await supabaseDualWriteServer.syncUsersWeeklyTssParityToSupabase(
            db,
            admin,
            parityUserIds,
            startDate,
            endDate
          );
          parityUsers = parityUserIds.length;
          parityRidesSynced = parity.ridesSynced;
          parityBucketsSynced = parity.bucketsSynced;
        } catch (parityErr) {
          errors.push({
            phase: "weekly_tss_parity",
            message: parityErr && parityErr.message ? parityErr.message : String(parityErr),
          });
        }
      }

      const lastUser = userDocs[userDocs.length - 1];
      res.status(200).json({
        success: true,
        dryRun,
        scannedUsers,
        provisionedUsers,
        scannedLogs,
        migratedLogs,
        skippedLogs,
        failedLogs,
        truncatedUsers,
        parityUsers,
        parityRidesSynced,
        parityBucketsSynced,
        nextStartAfterUid:
          targetUsers === "all" && userDocs.length === maxUsers && lastUser ? lastUser.id : null,
        errors,
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminBackfillStravaLogsToSupabase]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/**
 * 긴급 복구 도구: 특정 사용자·날짜의 daily_summaries를 Supabase rides(원본 소스)에서 직접 재계산.
 * Firestore ranking_day_totals 버킷·Strava 재동기화(processOneUserStravaSync) 경로를 전부 우회한다
 * — 그 경로들은 stale 버킷을 그대로 push하거나(수정 완료) 기존 활동 재조회 시 date 누락으로 실패하는 등
 * 이번 인시던트에서 확인된 약점이 있어, rides 테이블만을 신뢰하는 fn_reconcile_daily_summary를 직접 호출한다.
 * 이후 Firestore 버킷도 강제 재계산해 동기화한다.
 * 인증: X-Internal-Secret(runStravaSyncChunk와 동일).
 * POST { uid, date(YYYY-MM-DD) }
 */
exports.adminReconcileDailySummaryForUserDate = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 60 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }
    const secret = req.headers["x-internal-secret"] || req.query.secret;
    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }

    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const uid = String(body.uid || req.query.uid || "").trim();
      const dateYmd = String(body.date || req.query.date || "").trim();
      if (!uid || !/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) {
        res.status(400).json({ success: false, error: "uid, date(YYYY-MM-DD) 필요" });
        return;
      }

      const db = admin.firestore();
      const userSnap = await db.collection("users").doc(uid).get();
      if (!userSnap.exists) {
        res.status(404).json({ success: false, error: "사용자를 찾을 수 없습니다." });
        return;
      }
      const userData = userSnap.data() || {};

      const uidConfig = {
        uidNamespace: String(supabaseDualWriteServer.uidNamespaceParam.value() || "").trim(),
        uidMode: String(supabaseDualWriteServer.uidModeParam.value() || "v5").trim(),
      };
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      const supabaseUserId = await supabaseDualWriteServer.resolveRideUserIdForFirebaseUid(
        supabase,
        uid,
        uidConfig
      );
      if (!supabaseUserId) {
        res.status(404).json({ success: false, error: "Supabase 사용자 매핑을 찾을 수 없습니다." });
        return;
      }

      const { data: rides, error: ridesErr } = await supabase
        .from("rides")
        .select("activity_id, source, tss, distance_km")
        .eq("user_id", supabaseUserId)
        .eq("ride_date", dateYmd);
      if (ridesErr) throw ridesErr;

      const { error: rpcErr } = await supabase.rpc("fn_reconcile_daily_summary", {
        p_user_id: supabaseUserId,
        p_date: dateYmd,
      });
      if (rpcErr) throw rpcErr;

      const { data: summaryAfter, error: summaryErr } = await supabase
        .from("daily_summaries")
        .select("tss_strava_sum, tss_stelvio_sum, km_strava_sum, km_stelvio_sum, reconciled_at")
        .eq("user_id", supabaseUserId)
        .eq("summary_date", dateYmd)
        .maybeSingle();
      if (summaryErr) throw summaryErr;

      /* reconcileUserRankingDayBucket의 Supabase 우선 조회(tryBuildDayBucketPayloadFromSupabase)는
       * rankingReadConfig 캐시가 useSupabaseLogsRead=true로 갱신돼 있어야 동작한다. 콜드 인스턴스에서
       * 갱신 없이 호출하면 기본값(false)으로 막혀 Firestore logs(현재 비어있음) 폴백 → 전부 0 → 버킷 삭제로
       * 이어진다(이번 인시던트에서 실제로 발생). 반드시 먼저 강제 갱신한다. */
      await rankingReadConfig.refreshRankingReadConfig(admin, true);
      await rankingDayRollup.reconcileUserRankingDayBucket(db, uid, dateYmd, userData);
      await supabaseDualWriteServer.syncRankingDayBucketsToSupabaseForUser(
        db,
        uid,
        dateYmd,
        dateYmd,
        true
      );

      res.status(200).json({
        success: true,
        uid,
        date: dateYmd,
        ridesFound: (rides || []).length,
        rides: rides || [],
        dailySummaryAfter: summaryAfter || null,
      });
    } catch (e) {
      console.warn("[adminReconcileDailySummaryForUserDate]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

const SCAN_STALE_SUMMARY_EXCLUDED_TYPES = new Set([
  "run", "swim", "walk", "trailrun", "weighttraining",
]);

function scanIsCyclingRideRow(row) {
  const type = String(row && row.activity_type || "").trim().toLowerCase();
  if (!type) return true;
  return !SCAN_STALE_SUMMARY_EXCLUDED_TYPES.has(type);
}

/** rides/daily_summaries 전체 페이지네이션 조회 (page당 1000행) */
async function scanFetchAllRows(supabase, table, columns, filterFn) {
  const PAGE = 1000;
  let from = 0;
  const out = [];
  for (;;) {
    let q = supabase.from(table).select(columns).range(from, from + PAGE - 1);
    if (typeof filterFn === "function") q = filterFn(q);
    const { data, error } = await q;
    if (error) throw error;
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

/**
 * 전체 스캔: 하루 2건 이상 Strava 활동이 있는 사용자·날짜 중, daily_summaries.tss_strava_sum이
 * rides 원본 합계와 어긋나 있는 건(=이번 인시던트와 동일한 증상, 두 번째 활동이 stale 버킷에
 * 덮어써진 케이스)을 찾아낸다. fix=true면 발견 즉시 fn_reconcile_daily_summary로 복구한다.
 * 인증: X-Internal-Secret. GET/POST { fix?: boolean, tolerance?: number }
 */
exports.adminScanStaleDailySummaries = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "512MiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "Content-Type, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const secret = req.headers["x-internal-secret"] || req.query.secret;
    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "Forbidden" });
      return;
    }

    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const doFix = String(body.fix ?? req.query.fix ?? "false").toLowerCase() === "true";
      const tolerance = Number(body.tolerance ?? req.query.tolerance ?? 0.05) || 0.05;

      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();

      const rides = await scanFetchAllRows(
        supabase,
        "rides",
        "user_id, ride_date, tss, source, activity_type",
        (q) => q.eq("source", "strava")
      );

      const byKey = new Map(); // `${user_id}|${ride_date}` -> { sum, count }
      for (const r of rides) {
        if (!scanIsCyclingRideRow(r)) continue;
        if (!r.user_id || !r.ride_date) continue;
        const key = `${r.user_id}|${r.ride_date}`;
        const cur = byKey.get(key) || { sum: 0, count: 0 };
        cur.sum += Number(r.tss) || 0;
        cur.count += 1;
        byKey.set(key, cur);
      }

      const candidateKeys = [...byKey.entries()].filter(([, v]) => v.count >= 2);

      const summaries = await scanFetchAllRows(
        supabase,
        "daily_summaries",
        "user_id, summary_date, tss_strava_sum"
      );
      const summaryByKey = new Map();
      for (const s of summaries) {
        summaryByKey.set(`${s.user_id}|${s.summary_date}`, Number(s.tss_strava_sum) || 0);
      }

      const drifted = [];
      for (const [key, v] of candidateKeys) {
        const [userId, rideDate] = key.split("|");
        const actual = summaryByKey.has(key) ? summaryByKey.get(key) : 0;
        const expected = Math.round(v.sum * 100) / 100;
        if (Math.abs(actual - expected) > tolerance) {
          drifted.push({
            supabaseUserId: userId,
            date: rideDate,
            rideCount: v.count,
            expectedTssStravaSum: expected,
            actualTssStravaSum: Math.round(actual * 100) / 100,
          });
        }
      }

      // firebase_uid·이름 보강
      if (drifted.length > 0) {
        const uniqueUserIds = [...new Set(drifted.map((d) => d.supabaseUserId))];
        const { data: users, error: usersErr } = await supabase
          .from("users")
          .select("id, firebase_uid, name")
          .in("id", uniqueUserIds);
        if (!usersErr && users) {
          const profileMap = new Map(users.map((u) => [u.id, u]));
          drifted.forEach((d) => {
            const p = profileMap.get(d.supabaseUserId);
            d.firebaseUid = p ? p.firebase_uid : null;
            d.name = p ? p.name : null;
          });
        }
      }

      let fixed = [];
      let fixErrors = [];
      if (doFix && drifted.length > 0) {
        await rankingReadConfig.refreshRankingReadConfig(admin, true);
        const db = admin.firestore();
        for (const d of drifted) {
          try {
            const { error: rpcErr } = await supabase.rpc("fn_reconcile_daily_summary", {
              p_user_id: d.supabaseUserId,
              p_date: d.date,
            });
            if (rpcErr) throw rpcErr;
            if (d.firebaseUid) {
              const userSnap = await db.collection("users").doc(d.firebaseUid).get();
              if (userSnap.exists) {
                await rankingDayRollup.reconcileUserRankingDayBucket(
                  db,
                  d.firebaseUid,
                  d.date,
                  userSnap.data() || {}
                );
                await supabaseDualWriteServer.syncRankingDayBucketsToSupabaseForUser(
                  db,
                  d.firebaseUid,
                  d.date,
                  d.date,
                  true
                );
              }
            }
            fixed.push({ supabaseUserId: d.supabaseUserId, date: d.date });
          } catch (e) {
            fixErrors.push({
              supabaseUserId: d.supabaseUserId,
              date: d.date,
              error: e && e.message ? e.message : String(e),
            });
          }
        }
      }

      res.status(200).json({
        success: true,
        ridesScanned: rides.length,
        summariesScanned: summaries.length,
        candidateDayCount: candidateKeys.length,
        driftedCount: drifted.length,
        drifted,
        fixApplied: doFix,
        fixed,
        fixErrors,
      });
    } catch (e) {
      console.warn("[adminScanStaleDailySummaries]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 관리자(grade=1): 이번 주(또는 지정 구간) ranking_day_totals 활동 사용자 전원
 * Firestore → Supabase 주간 TSS parity (rides + daily_summaries).
 * POST { startDate?, endDate?, offset?, limit?, dryRun? }
 */
exports.adminBackfillWeeklyTssSupabaseParity = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({
    cors: true,
    timeoutSeconds: 3600,
    memory: "1GiB",
  }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, callerUid);
      const db = admin.firestore();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const weekDefault = getWeekRangeSeoul();
      const startStr = String(body.startDate || req.query.startDate || weekDefault.startStr).slice(
        0,
        10
      );
      const endStr = String(body.endDate || req.query.endDate || weekDefault.endStr).slice(0, 10);
      const offset = Math.max(0, Number(body.offset || req.query.offset || 0) || 0);
      const limit = Math.max(1, Math.min(200, Number(body.limit || req.query.limit || 50) || 50));
      const dryRun = String(body.dryRun ?? req.query.dryRun ?? "false").toLowerCase() === "true";

      const activeUserIds = (
        await rankingDayRollup.findUserIdsWithRankingDayTotalsInRange(db, startStr, endStr)
      )
        .slice()
        .sort();
      const batch = activeUserIds.slice(offset, offset + limit);

      if (dryRun) {
        res.status(200).json({
          success: true,
          dryRun: true,
          startStr,
          endStr,
          totalActiveUsers: activeUserIds.length,
          batchSize: batch.length,
          offset,
          nextOffset: offset + batch.length < activeUserIds.length ? offset + batch.length : null,
        });
        return;
      }

      let ridesSynced = 0;
      let bucketsSynced = 0;
      if (batch.length > 0) {
        const parity = await supabaseDualWriteServer.syncUsersWeeklyTssParityToSupabase(
          db,
          admin,
          batch,
          startStr,
          endStr
        );
        ridesSynced = parity.ridesSynced;
        bucketsSynced = parity.bucketsSynced;
      }

      res.status(200).json({
        success: true,
        startStr,
        endStr,
        totalActiveUsers: activeUserIds.length,
        processedUsers: batch.length,
        offset,
        nextOffset: offset + batch.length < activeUserIds.length ? offset + batch.length : null,
        ridesSynced,
        bucketsSynced,
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminBackfillWeeklyTssSupabaseParity]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/** 관리자(grade=1): Supabase 비-GC 랭킹 등락 스냅샷 즉시 재생성. */
exports.adminRebuildSupabaseRankSnapshots = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 300, memory: "512MiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      const { error } = await supabase.rpc("fn_rebuild_peak_rank_board_snapshots");
      if (error) throw error;
      res.status(200).json({
        success: true,
        message: "Supabase peak_rank_board_snapshots 재생성 완료",
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminRebuildSupabaseRankSnapshots]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/**
 * 전 사용자 — 랭킹 Read DB (Firebase vs Supabase) 공개 조회.
 * 클라이언트 IndexedDB·API 캐시 네임스페이스 분리용.
 */
exports.getRankingReadRoutingPublic = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 15 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=60, s-maxage=60");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      const payload = await rankingReadRoutingPublic.getPublicRankingReadRouting(admin);
      res.status(200).json(payload);
    } catch (e) {
      console.warn("[getRankingReadRoutingPublic]", e.message || e);
      res.status(500).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

/** Supabase pg_cron ranking_build_meta — IndexedDB 무효화·프리페치용 (Firestore ranking_meta 대체) */
exports.getRankingBuildMetaPublic = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 15 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=30, s-maxage=30");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
      const buildMeta = await rankingBuildMetaSupabase.fetchRankingBuildMetaFromSupabase();
      res.status(200).json({
        success: true,
        buildMetaSource: "supabase",
        buildMeta: {
          master: buildMeta.master,
          heptagon: buildMeta.heptagon,
          personalSpeed: buildMeta.personalSpeed,
          peak28d: buildMeta.peak28d,
          rankingMetricsLive: buildMeta.rankingMetricsLive,
        },
        buildMetaFingerprint: buildMeta.fingerprint || "",
        runPrivacyVersion: buildMeta.runPrivacyVersion || 0,
        error: buildMeta.error || undefined,
      });
    } catch (e) {
      console.warn("[getRankingBuildMetaPublic]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * appConfig/strava(비민감 OAuth client_id·redirect_uri) 공개 조회 — Supabase app_config 미러 사용.
 * Client Secret은 포함하지 않음(Secret Manager 전용). 앱 로드마다 매번 Firestore를 읽던 것을 대체.
 */
exports.getAppConfigPublic = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 15 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=300, s-maxage=300");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      const strava = await appConfigCache.getAppConfigDocCached(admin, "strava");
      res.status(200).json({
        success: true,
        strava: strava
          ? {
              strava_client_id: strava.strava_client_id || null,
              strava_redirect_uri: strava.strava_redirect_uri || null,
            }
          : null,
      });
    } catch (e) {
      console.warn("[getAppConfigPublic]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 러닝 랭킹보드 — Supabase RPC thin gateway (연산 없음).
 *
 * [사이클 영향 검토 — 2026-06-10]
 * - getWeeklyRanking / getPeakPowerRanking / rankingReadRouter: 미수정
 * - Firestore users/logs·rides·랭킹 집계: 미접촉
 * - Supabase public.rides·daily_summaries·MV: 미접촉
 * - supabase.rpc('get_running_leaderboard_published') — 일 1회(23:00 KST) 스냅샷 우선
 */
exports.getRunningLeaderboard = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 60 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      await supabaseDualWriteServer.refreshDualRunFromRemoteConfig(admin, true);
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      const runningRankingMovement = require("./runningRankingMovement");
      const peakMovement = require("./rankingPeakMovement");
      const weekParam = (req.query && req.query.week) || "";
      const usePrevWeek = weekParam === "prev";

      if (usePrevWeek) {
        const { startStr, endStr } = getWeekRangeSeoul(-1);
        const prevRes = await supabase.rpc("get_running_weekly_distance_leaderboard", {
          p_week_offset: -1,
        });
        if (prevRes.error) {
          console.error("[getRunningLeaderboard] prev week", prevRes.error);
          return res.status(500).json({ success: false, error: prevRes.error.message });
        }
        const leaderboard = Array.isArray(prevRes.data) ? prevRes.data : [];
        res.set("Cache-Control", "public, max-age=300, s-maxage=300");
        return res.status(200).json({
          success: true,
          leaderboard,
          leaderboardSource: "prev_week_live",
          leaderboardAsOfSeoul: endStr,
          leaderboardAggregatedAt: new Date().toISOString(),
          prevWeekFallback: true,
          weekStartStr: startStr,
          weekEndStr: endStr,
          rankMovementSource: "supabase",
          rankMovementAsOfSeoul: endStr,
          rankMovementByKey: {},
        });
      }

      const [lbRes, snapRes] = await Promise.all([
        supabase.rpc("get_running_leaderboard_published"),
        runningRankingMovement.fetchAllRunRankSnapshots(),
      ]);
      let { data, error } = lbRes;
      if (error) {
        console.error("[getRunningLeaderboard]", error);
        return res.status(500).json({ success: false, error: error.message });
      }
      let published =
        data && typeof data === "object" && !Array.isArray(data) ? data : {};
      let leaderboard = Array.isArray(published.leaderboard)
        ? published.leaderboard
        : Array.isArray(data)
          ? data
          : [];
      let leaderboardAsOfSeoul = published.as_of_seoul
        ? String(published.as_of_seoul).trim().slice(0, 10)
        : "";
      const todayKst = peakMovement.seoulTodayYmd();
      if (
        (published.source === "snapshot" || !published.source) &&
        leaderboardAsOfSeoul &&
        leaderboardAsOfSeoul < todayKst
      ) {
        const liveRes = await supabase.rpc("get_running_leaderboard");
        if (!liveRes.error && Array.isArray(liveRes.data)) {
          leaderboard = liveRes.data;
          leaderboardAsOfSeoul = todayKst;
          published = {
            source: "live",
            aggregated_at: new Date().toISOString(),
          };
        }
      }
      // 요청 URL 이 일자(d)·비공개버전(pv)로 캐시가 무효화되므로 장기 캐시로 함수 호출을 최소화.
      // - 매일(KST 날짜 변경) 1회 자동 갱신, 비공개 토글 시 pv 증가로 즉시 갱신.
      // - 라이브 폴백 응답은 좀 더 짧게 유지.
      const cacheMaxAge = published.source === "live" ? 300 : 86400;
      res.set("Cache-Control", `public, max-age=${cacheMaxAge}, s-maxage=${cacheMaxAge}`);
      return res.status(200).json({
        success: true,
        leaderboard,
        leaderboardSource: published.source || "snapshot",
        leaderboardAsOfSeoul,
        leaderboardAggregatedAt: published.aggregated_at || "",
        rankMovementSource: "supabase",
        rankMovementAsOfSeoul: snapRes.asOfSeoul || leaderboardAsOfSeoul || "",
        rankMovementByKey: snapRes.byKey || {},
      });
    } catch (e) {
      console.error("[getRunningLeaderboard]", e);
      return res.status(500).json({
        success: false,
        error: e && e.message ? e.message : String(e),
      });
    }
  }
);

/**
 * Phase 6 — 훈련 로그 Read DB (Firebase logs vs Supabase rides) 공개 조회.
 */
exports.getLogsReadRoutingPublic = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 15 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=60, s-maxage=60");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      const payload = await logsReadRoutingPublic.getPublicLogsReadRouting(admin);
      res.status(200).json(payload);
    } catch (e) {
      console.warn("[getLogsReadRoutingPublic]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 전 사용자 — 라이딩 모임 Read DB (Firebase vs Supabase) 공개 조회.
 */
exports.getGroupsReadRoutingPublic = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 15 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Cache-Control", "public, max-age=60, s-maxage=60");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    try {
      const payload = await groupReadRoutingPublic.getPublicGroupsReadRouting(admin);
      res.status(200).json(payload);
    } catch (e) {
      console.warn("[getGroupsReadRoutingPublic]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 오픈 라이딩 단건 Read — Supabase Canary → Firebase 폴백 (Firestore JSON 형태).
 */
exports.getOpenRideForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const rideId = String(req.query.rideId || req.query.id || "").trim();
    if (!rideId) {
      res.status(400).json({ success: false, error: "rideId 필요" });
      return;
    }
    try {
      const fromSb = await groupReadRouter.tryFetchOpenRideFromSupabase(admin, db, req.query);
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const fromFb = await groupReadRouter.fetchOpenRideFromFirebase(db, rideId);
      if (fromFb) {
        res.status(200).json(fromFb);
        return;
      }
      res.status(404).json({ success: false, error: "not_found" });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 오픈 라이딩/러닝 모임 "출발 지역" 날씨 — 기상청 단기예보(getVilageFcst) 06/08/10/12/14/16시.
 * GET ?region=<시도 구군>&date=<YYYY-MM-DD>
 */
// 기상청 API(apis.data.go.kr) 연결 지연·실패가 us-central1 등 원거리 리전에서 두드러져
// asia-northeast3(서울)로 배포 — 클라이언트 호출 URL도 함께 변경해야 함(OpenRidingScreens.jsx).
const getOpenRidingDepartureWeatherOptions = {
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 30,
  secrets: [kmaServiceKeySecret],
};
exports.getOpenRidingDepartureWeather = onRequest(
  getOpenRidingDepartureWeatherOptions,
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const region = String(req.query.region || "").trim();
    const date = String(req.query.date || "").trim();
    if (!region || !date) {
      res.status(400).json({ success: false, error: "region, date 필요" });
      return;
    }
    try {
      const serviceKey = kmaServiceKeySecret.value();
      if (!serviceKey) {
        res.status(500).json({ success: false, error: "kma_service_key_missing" });
        return;
      }
      res.set("Cache-Control", "public, max-age=1800, s-maxage=1800");
      const result = await kmaWeatherService.getDepartureWeatherForRegion(
        region,
        date,
        serviceKey,
        admin.firestore(),
        { allHours: String(req.query.hours || "") === "all" } // 루트맵 날씨 카드: 0~22시
      );
      res.status(result.success ? 200 : 400).json(result);
    } catch (e) {
      console.warn("[getOpenRidingDepartureWeather]", e && e.message ? e.message : e);
      res.status(500).json({ success: false, error: e && e.message ? e.message : String(e) });
    }
  }
);

/**
 * 기간 내 오픈 라이딩 목록 Read — Supabase Canary → Firebase 폴백.
 */
exports.getOpenRidesInDateRangeForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 45 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const startStr = String(req.query.startStr || req.query.start || "").trim();
    const endStr = String(req.query.endStr || req.query.end || "").trim();
    if (!startStr || !endStr) {
      res.status(400).json({ success: false, error: "startStr, endStr 필요 (YYYY-MM-DD)" });
      return;
    }
    try {
      const fromSb = await groupReadRouter.tryFetchOpenRidesRangeFromSupabase(
        admin,
        db,
        req.query
      );
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const from = admin.firestore.Timestamp.fromDate(new Date(startStr + "T00:00:00+09:00"));
      const to = admin.firestore.Timestamp.fromDate(new Date(endStr + "T23:59:59+09:00"));
      const snap = await db
        .collection("rides")
        .where("date", ">=", from)
        .where("date", "<=", to)
        .orderBy("date", "asc")
        .get();
      const rides = snap.docs.map((d) => ({
        id: d.id,
        ...d.data(),
        readBackend: "firebase",
      }));
      res.status(200).json({
        success: true,
        rides,
        startStr,
        endStr,
        readBackend: "firebase",
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 훈련일지 달력 Read — Supabase rides (Service Role relay, Auth Bridge 불필요).
 * GET ?uid=&limit=200  또는  ?uid=&year=&month=
 */
exports.getTrainingLogsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 라이딩 로그만 조회할 수 있습니다." });
      return;
    }

    const yearRaw = req.query.year;
    const monthRaw = req.query.month;
    const startRaw = req.query.start;
    const endRaw = req.query.end;
    const hasMonth =
      yearRaw != null &&
      String(yearRaw).trim() !== "" &&
      monthRaw != null &&
      String(monthRaw).trim() !== "";
    const hasRange =
      startRaw != null &&
      String(startRaw).trim() !== "" &&
      endRaw != null &&
      String(endRaw).trim() !== "";

    try {
      let logs;
      if (hasRange) {
        logs = await supabaseGroupReader.fetchUserRideLogsInDateRange(
          requestedUid,
          String(startRaw),
          String(endRaw)
        );
      } else if (hasMonth) {
        logs = await supabaseGroupReader.fetchUserRideLogsForMonth(
          requestedUid,
          Number(yearRaw),
          Number(monthRaw)
        );
      } else {
        const limit = Number(req.query.limit) || 200;
        logs = await supabaseGroupReader.fetchUserRideLogsRecent(requestedUid, limit);
      }
      res.status(200).json({
        success: true,
        logs,
        readBackend: "supabase",
        readSource: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getTrainingLogsForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * RUN 구간 피크 Read — Supabase run_activity_efforts (Service Role relay).
 * GET ?uid=&limit=400
 */
exports.getRunEffortsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 러닝 구간 기록만 조회할 수 있습니다." });
      return;
    }

    try {
      const limit = Number(req.query.limit) || 400;
      const includeWalk = String(req.query.includeWalk || "") === "1";
      const efforts = await supabaseGroupReader.fetchUserRunEffortsRecent(requestedUid, limit, { includeWalk });
      res.status(200).json({
        success: true,
        efforts,
        readBackend: "supabase",
        readSource: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getRunEffortsForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * RUN 훈련 로그 Read — Supabase activities (Service Role relay).
 * GET ?uid=&limit=400
 */
exports.getRunActivitiesForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 러닝 활동만 조회할 수 있습니다." });
      return;
    }

    try {
      const limit = Number(req.query.limit) || 400;
      const logs = await supabaseGroupReader.fetchUserRunActivitiesRecent(requestedUid, limit);
      res.status(200).json({
        success: true,
        logs,
        readBackend: "supabase",
        readSource: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getRunActivitiesForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * RUN 주간 TSS Read — Supabase activities.tss (오늘 포함 최근 7일)
 * GET ?uid=
 */
exports.getRunWeeklyTssForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 러닝 TSS만 조회할 수 있습니다." });
      return;
    }

    try {
      const weekly = await supabaseGroupReader.fetchUserRunWeeklyTss(requestedUid);
      res.status(200).json({
        success: true,
        weeklyTss: weekly.totalTss,
        fromYmd: weekly.fromYmd,
        toYmd: weekly.toYmd,
        activityCount: weekly.activityCount,
        readBackend: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getRunWeeklyTssForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 라이딩 모임 상세 "레벨"(나의 평지 항속 능력) — 랭킹보드 독주 탭과 동일 산출 로직으로
 * rides 저장 트리거가 이미 계산해 둔 user_ranking_metrics를 단건 조회(재계산 없음).
 * GET ?uid=
 */
exports.getUserSoloSpeedForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 항속 능력만 조회할 수 있습니다." });
      return;
    }

    try {
      const metrics = await supabaseGroupReader.fetchUserSoloSpeedMetrics(requestedUid);
      res.status(200).json({
        success: true,
        speedKmh: metrics.speedKmh,
        peak60Watts: metrics.peak60Watts,
        peak60Date: metrics.peak60Date,
        windowStart: metrics.windowStart,
        windowEnd: metrics.windowEnd,
        updatedAt: metrics.updatedAt,
        readBackend: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getUserSoloSpeedForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/** 자기 자신의 연간 최고기록 조회 — 같은 화면 재진입/새로고침 시 반복 호출 대비 짧게 캐싱.
 *  본인 데이터만 조회 가능한 엔드포인트라 캐시 키에 uid를 포함해도 다른 사용자와 섞이지 않는다. */
const YEARLY_PEAKS_CACHE_TTL_MS = 60000;

/**
 * PR 표시용 yearly_peaks Read — Supabase (Service Role relay).
 * GET ?uid=&year=2026
 */
exports.getYearlyPeaksForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    const yearRaw = req.query.year;
    const yearNum = Number(yearRaw);
    if (!requestedUid || !Number.isFinite(yearNum)) {
      res.status(400).json({ success: false, error: "uid, year 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 yearly_peaks만 조회할 수 있습니다." });
      return;
    }

    try {
      const cacheKey = "yearly_peaks_v1__" + requestedUid + "__" + yearNum;
      let peaks = await supabaseRankingReader.readRankingComputeCache(
        admin,
        cacheKey,
        YEARLY_PEAKS_CACHE_TTL_MS
      );
      if (peaks === null || peaks === undefined) {
        peaks = await supabaseGroupReader.fetchYearlyPeaksForYear(requestedUid, yearNum);
        // 캐시는 값이 있을 때만(null 저장 시 "미존재"와 "미조회"를 구분 못 해 매번 재조회하게 됨).
        if (peaks) {
          await supabaseRankingReader
            .writeRankingComputeCache(admin, cacheKey, peaks)
            .catch(function () {});
        }
      }
      res.status(200).json({
        success: true,
        year: yearNum,
        peaks: peaks || null,
        readBackend: "supabase",
        via: "service_role_relay",
      });
    } catch (e) {
      console.warn("[getYearlyPeaksForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * Firestore users/logs → Supabase rides 백필 (Dual-Write 누락 보정).
 * POST { userId?, date?: "YYYY-MM-DD" } — userId 생략 시 호출자 본인, date 생략 시 오늘(서울)
 */
exports.backfillFirestoreRidesToSupabase = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 120 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST only" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;

    const db = admin.firestore();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const today = getTodayAfterBefore();
    const targetUid = String(body.userId || callerUid).trim();
    const dateYmd = String(body.date || today.dateFrom).slice(0, 10);

    if (targetUid !== String(callerUid).trim()) {
      const grade = await getCachedCallerGrade(db, callerUid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "다른 사용자 백필은 관리자(grade=1)만 가능합니다." });
        return;
      }
    }

    try {
      try {
        const provision = require("./supabaseUserProvision");
        await provision.provisionSupabaseUserAfterProfile(admin, targetUid);
      } catch (provErr) {
        console.warn("[backfillFirestoreRidesToSupabase] provision skip:", provErr.message || provErr);
      }

      const logsSnap = await db
        .collection("users")
        .doc(targetUid)
        .collection("logs")
        .where("date", "==", dateYmd)
        .where("source", "==", "strava")
        .get();

      const results = [];
      for (const doc of logsSnap.docs) {
        const data = doc.data() || {};
        const actType = String(data.activity_type || "").trim().toLowerCase();
        if (["run", "swim", "walk", "trailrun", "weighttraining"].includes(actType)) {
          results.push({ id: doc.id, skipped: true, reason: "non_cycling" });
          continue;
        }
        try {
          const r = await supabaseDualWriteServer.runSecondaryAfterStravaLogSave(
            admin,
            targetUid,
            doc.id,
            data,
            { force: true }
          );
          results.push({ id: doc.id, ok: true, result: r });
        } catch (e) {
          results.push({ id: doc.id, ok: false, error: e.message || String(e) });
        }
      }

      res.status(200).json({
        success: true,
        userId: targetUid,
        date: dateYmd,
        processed: results.length,
        results,
      });
    } catch (e) {
      console.warn("[backfillFirestoreRidesToSupabase]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 후기 전용 월별 라이딩 로그 Read — Firestore 훈련일지 반영 지연 시 Supabase rides에서 보강.
 * 요청자는 본인 로그만 조회 가능.
 */
exports.getOpenRideReviewLogsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    const year = Number(req.query.year);
    const month = Number(req.query.month);
    if (!requestedUid || !Number.isFinite(year) || !Number.isFinite(month)) {
      res.status(400).json({ success: false, error: "uid, year, month 필요" });
      return;
    }

    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 라이딩 로그만 조회할 수 있습니다." });
      return;
    }

    try {
      const logs = await supabaseGroupReader.fetchUserRideLogsForMonth(
        requestedUid,
        year,
        month
      );
      res.status(200).json({
        success: true,
        logs,
        readBackend: "supabase",
        readSource: "supabase",
      });
    } catch (e) {
      console.warn("[getOpenRideReviewLogsForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 소모임 단건 Read — Supabase Canary → Firebase 폴백 (Firestore JSON 형태).
 */
exports.getRidingGroupForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const groupId = String(req.query.groupId || req.query.id || "").trim();
    if (!groupId) {
      res.status(400).json({ success: false, error: "groupId 필요" });
      return;
    }
    const includeJoinRequests =
      req.query.includeJoinRequests === "1" || req.query.includeJoinRequests === "true";
    try {
      const groupCacheKey =
        "riding_group_read_v1__" + groupId + "__" + (includeJoinRequests ? "1" : "0");
      const fromSb = await withComputeCache(
        admin,
        groupCacheKey,
        8000,
        () => groupReadRouter.tryFetchRidingGroupFromSupabase(admin, db, req.query)
      );
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const fromFb = await groupReadRouter.fetchRidingGroupFromFirebase(db, groupId, {
        includeMembers: true,
        includeJoinRequests,
      });
      if (fromFb) {
        res.status(200).json(fromFb);
        return;
      }
      res.status(404).json({ success: false, error: "not_found" });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 클럽 전용 워크아웃 목록 Read — 그룹세션(인도어 훈련 모임) 생성 화면의 워크아웃 선택기용.
 * 기존 워크아웃(GAS listWorkouts) 응답과 동일한 {success, items:[{...,segments:[]}]} shape.
 */
exports.getClubWorkoutsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const groupId = String(req.query.groupId || "").trim();
    if (!groupId) {
      res.status(400).json({ success: false, error: "groupId 필요" });
      return;
    }
    try {
      const items = await clubWorkoutWrites.fetchClubWorkoutsForRead(admin, groupId);
      res.status(200).json({ success: true, items });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 승인된 소모임 목록 Read — Supabase Canary → Firebase 폴백.
 */
exports.getApprovedRidingGroupsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 45 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    try {
      const fromSb = await groupReadRouter.tryFetchApprovedRidingGroupsFromSupabase(
        admin,
        db,
        req.query
      );
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const snap = await db
        .collection("stelvio_riding_groups")
        .where("status", "==", "APPROVED")
        .orderBy("createdAt", "desc")
        .limit(Math.min(Number(req.query.limit) || 200, 500))
        .get();
      const groups = snap.docs.map((d) => ({ id: d.id, ...d.data(), readBackend: "firebase" }));
      res.status(200).json({ success: true, groups, readBackend: "firebase" });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 내 소mo임 목록 Read — Supabase 우선(Canary 무관) → Firebase 1회 배치 폴백.
 * Firestore U×G onSnapshot 대체.
 */
exports.getMyRidingGroupsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 45 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const uid = String(req.query.uid || req.query.userId || "").trim();
    if (!uid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }
    try {
      const fromSb = await withComputeCache(
        admin,
        "my_riding_groups_read_v1__" + uid,
        15000,
        () => groupReadRouter.tryFetchMyRidingGroupsFromSupabase(admin, req.query)
      );
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const groups = await groupReadRouter.fetchMyRidingGroupsFromFirebase(db, uid);
      res.status(200).json({
        success: true,
        groups,
        readBackend: "firebase",
        readSource: "firebase",
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 클럽 UI — 보이는 그룹 중 내 멤버십 ID Set.
 */
exports.getMyGroupMembershipsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const uid = String(req.query.uid || req.query.userId || "").trim();
    const rawIds = req.query.groupIds || req.query.ids || "";
    const groupIds = String(rawIds)
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!uid || !groupIds.length) {
      res.status(400).json({ success: false, error: "uid, groupIds 필요" });
      return;
    }
    try {
      const fromSb = await groupReadRouter.tryFetchMyGroupMembershipsFromSupabase(admin, req.query);
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const memberGroupIds = await groupReadRouter.fetchMyGroupMembershipsFromFirebase(
        db,
        uid,
        groupIds
      );
      res.status(200).json({
        success: true,
        memberGroupIds,
        readBackend: "firebase",
        readSource: "firebase",
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 랭킹 소셜 — 내 소mo임 멤버 UID·프로필 맵 (M×K getDocs 대체).
 */
exports.getMyGroupContactSetForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 45 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }
    const db = admin.firestore();
    const uid = String(req.query.uid || req.query.userId || "").trim();
    const rawIds = req.query.groupIds || req.query.ids || "";
    const groupIds = String(rawIds)
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!uid || !groupIds.length) {
      res.status(400).json({ success: false, error: "uid, groupIds 필요" });
      return;
    }
    try {
      const contactCacheKey =
        "my_group_contact_set_v1__" + uid + "__" + groupIds.slice().sort().join(",");
      const fromSb = await withComputeCache(
        admin,
        contactCacheKey,
        10000,
        () => groupReadRouter.tryFetchMyGroupContactSetFromSupabase(admin, req.query)
      );
      if (fromSb) {
        res.status(200).json(fromSb);
        return;
      }
      const payload = await groupReadRouter.fetchMyGroupContactSetFromFirebase(db, groupIds);
      res.status(200).json({
        success: true,
        uids: payload.uids,
        map: payload.map,
        readBackend: "firebase",
        readSource: "firebase",
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/** 전화번호 정규화 (assets/js/app.js _normPhone 동일 로직) */
function normalizePhoneDigitsForBadge(input) {
  var d = String(input || "").replace(/\D/g, "");
  if (d.slice(0, 2) === "82" && d.length >= 10) d = "0" + d.slice(2);
  return d.slice(0, 15);
}

/**
 * 모임 정산 항목에서 특정 uid의 분담액 합계 — 1/n 분담 후 10원 단위 절상.
 * assets/js/openRiding/OpenRidingScreens.jsx의 openRidingRoundUpTo10 +
 * computeOpenRidingSettlementBreakdown과 동일 로직(Node.js 버전).
 */
function computeRideSettlementUnpaidShareForUid(settlement, uid) {
  if (!settlement || !Array.isArray(settlement.items)) return 0;
  var uidStr = String(uid);
  var total = 0;
  settlement.items.forEach((item) => {
    var amount = Number(item && item.amount) || 0;
    var uids = Array.isArray(item && item.participantUids) ? item.participantUids.map(String) : [];
    if (!uids.length || amount <= 0 || uids.indexOf(uidStr) === -1) return;
    total += Math.ceil(amount / uids.length / 10) * 10;
  });
  return total;
}

/**
 * 베이스캠프 알림 배지 — 초대 라이딩/러닝·모임 가입신청·친구요청 집계 (1회성 조회).
 * assets/js/app.js 의 4개 전역 상시 onSnapshot(초대 rides, 소mo임 목록 + 그룹별 joinRequests 팬아웃,
 * friendRequests)을 대체하는 단발 조회 엔드포인트 — 클라이언트는 이 API를 주기적으로 폴링한다.
 * 모임 가입신청은 Supabase(riding_groups·riding_group_join_requests)에서, 라이딩/러닝 초대와
 * 친구요청은 Supabase 미러가 없어 Firestore 1회 조회로 집계한다(리스너 제거가 핵심 — 백엔드는 유지).
 */
exports.getBasecampBadgeCountsForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }
    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 알림 배지만 조회할 수 있습니다." });
      return;
    }

    const db = admin.firestore();
    try {
      const counts = await withComputeCache(
        admin,
        "basecamp_badge_counts_v1__" + requestedUid,
        15000,
        async () => {
          const userSnap = await db.collection("users").doc(requestedUid).get();
          const userData = userSnap.exists ? userSnap.data() || {} : {};
          const normPhone = normalizePhoneDigitsForBadge(
            userData.phone || userData.phoneNumber || userData.contact || userData.tel || ""
          );

          // Cloud Functions 서버는 UTC이므로 서울 시간 기준 자정으로 명시 계산해야 함
          // (getTodayAfterBefore 등 기존 관례와 동일) — 그렇지 않으면 KST 자정이 지나도
          // UTC 자정(=KST 오전 9시)까지 최대 9시간 만료된 라이딩 초대가 계속 배지에 잡힘.
          const todaySeoulStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
          const todayTs = admin.firestore.Timestamp.fromDate(new Date(`${todaySeoulStr}T00:00:00+09:00`));

          const ridesPromise =
            normPhone.length >= 8
              ? db
                  .collection("rides")
                  .where("invitedList", "array-contains", normPhone)
                  .get()
                  .then((snap) => {
                    var cycleCount = 0;
                    var runCount = 0;
                    var crewInviteCycle = 0;
                    var crewInviteRun = 0;
                    // 카테고리(CYCLE/RUN)별로 분리 — 크루 리스트 화면은 clubCategory로 필터링된
                    // 크루만 보여주므로, 맵도 카테고리별로 나눠야 화면에 보이는 크루의 id와만 매칭된다.
                    // (섞어서 하나로 두면 RUN 크루 초대 건수가 CYCLE 클럽 탭 배지에도 합산되는데,
                    // CYCLE 크루 리스트엔 그 RUN 크루가 안 보여 숫자만 있고 매칭 배지가 없는 버그 발생)
                    var crewInviteMapCycle = {};
                    var crewInviteMapRun = {};
                    snap.forEach((doc) => {
                      var d = doc.data() || {};
                      var rideDate = d.date;
                      if (rideDate && typeof rideDate.toDate === "function") {
                        if (rideDate.toDate() < todayTs.toDate()) return;
                      }
                      var parts = Array.isArray(d.participants) ? d.participants : [];
                      if (parts.indexOf(requestedUid) !== -1) return;
                      var cat = d.category != null ? String(d.category).trim().toUpperCase() : "";
                      // 크루(그룹)가 생성한 모임(rides.groupId 있음)에 의한 초대는 "크루" 배지 쪽으로
                      // 집계하고 "라이딩/러닝" 개인 초대 집계에서는 제외한다(중복 카운트 방지).
                      var gid = d.groupId ? String(d.groupId).trim() : "";
                      var isCrewRide = !!gid;
                      if (cat === "RUN") {
                        if (isCrewRide) crewInviteRun++;
                        else runCount++;
                      } else if (isCrewRide) {
                        crewInviteCycle++;
                      } else {
                        cycleCount++;
                      }
                      if (isCrewRide) {
                        if (cat === "RUN") crewInviteMapRun[gid] = (crewInviteMapRun[gid] || 0) + 1;
                        else crewInviteMapCycle[gid] = (crewInviteMapCycle[gid] || 0) + 1;
                      }
                    });
                    return {
                      ridesCycle: cycleCount,
                      ridesRun: runCount,
                      crewInviteCycle: crewInviteCycle,
                      crewInviteRun: crewInviteRun,
                      crewInviteMapCycle: crewInviteMapCycle,
                      crewInviteMapRun: crewInviteMapRun,
                    };
                  })
                  .catch(() => ({
                    ridesCycle: 0,
                    ridesRun: 0,
                    crewInviteCycle: 0,
                    crewInviteRun: 0,
                    crewInviteMapCycle: {},
                    crewInviteMapRun: {},
                  }))
              : Promise.resolve({
                  ridesCycle: 0,
                  ridesRun: 0,
                  crewInviteCycle: 0,
                  crewInviteRun: 0,
                  crewInviteMapCycle: {},
                  crewInviteMapRun: {},
                });

          const friendsPromise = db
            .collection("friendRequests")
            .where("toUid", "==", requestedUid)
            .where("status", "==", "pending")
            .count()
            .get()
            .then((snap) => snap.data().count || 0)
            .catch(() => 0);

          const groupsPromise = supabaseGroupReader
            .fetchOwnedGroupsPendingJoinRequestCount(admin, requestedUid)
            .catch(() => 0);

          const stravaTodayPromise = supabaseDualWriteServer
            .fetchStravaActivityPresenceForDate(requestedUid, todaySeoulStr)
            .catch(() => ({ hasCycle: false, hasRun: false }));

          // "내가 주최한 모임" 배지 — invitedList와 무관하게 hostUserId 기준으로 별도 집계.
          // groupId가 있는(크루 상세에서 생성한) 모임은 크루별로도 나눠 hostedInCrewMap에 담아
          // 크루 리스트 화면의 아바타별 배지·클럽 탭 배지에 쓴다. crewInviteMap과 마찬가지로
          // CYCLE/RUN을 분리해야 화면에 보이는(clubCategory로 필터링된) 크루의 id와만 매칭된다.
          const hostedRidesPromise = db
            .collection("rides")
            .where("hostUserId", "==", requestedUid)
            .get()
            .then((snap) => {
              var hostedCycle = 0;
              var hostedRun = 0;
              var hostedInCrewMapCycle = {};
              var hostedInCrewMapRun = {};
              snap.forEach((doc) => {
                var d = doc.data() || {};
                var rideDate = d.date;
                if (rideDate && typeof rideDate.toDate === "function") {
                  if (rideDate.toDate() < todayTs.toDate()) return;
                }
                if (String(d.rideStatus || "active") === "cancelled") return;
                var cat = d.category != null ? String(d.category).trim().toUpperCase() : "";
                var isRunRide = cat === "RUN";
                if (isRunRide) hostedRun++;
                else hostedCycle++;
                var gid = d.groupId ? String(d.groupId).trim() : "";
                if (gid) {
                  if (isRunRide) hostedInCrewMapRun[gid] = (hostedInCrewMapRun[gid] || 0) + 1;
                  else hostedInCrewMapCycle[gid] = (hostedInCrewMapCycle[gid] || 0) + 1;
                }
              });
              return {
                hostedCycle: hostedCycle,
                hostedRun: hostedRun,
                hostedInCrewMapCycle: hostedInCrewMapCycle,
                hostedInCrewMapRun: hostedInCrewMapRun,
              };
            })
            .catch(() => ({ hostedCycle: 0, hostedRun: 0, hostedInCrewMapCycle: {}, hostedInCrewMapRun: {} }));

          // "미입금 정산" 배지 — 내가 확정 참가자인 모임(과거 포함, 날짜 제한 없음) 중
          // settlement.items로 계산한 내 분담액이 있고 아직 paidUids에 없는 것만 카운트.
          // hostedRidesPromise와 동일하게 fetch-then-filter-in-JS — 정산은 모임이 끝난 뒤
          // 이뤄지는 경우가 많아 날짜로 미리 거르면 안 된다.
          const settlementPromise = db
            .collection("rides")
            .where("participants", "array-contains", requestedUid)
            .get()
            .then((snap) => {
              var unpaidCycle = 0;
              var unpaidRun = 0;
              snap.forEach((doc) => {
                var d = doc.data() || {};
                if (String(d.rideStatus || "active") === "cancelled") return;
                var settlement = d.settlement || null;
                if (!settlement) return;
                var owed = computeRideSettlementUnpaidShareForUid(settlement, requestedUid);
                if (owed <= 0) return;
                var paidUids = Array.isArray(settlement.paidUids) ? settlement.paidUids.map(String) : [];
                if (paidUids.indexOf(requestedUid) !== -1) return;
                var cat = d.category != null ? String(d.category).trim().toUpperCase() : "";
                if (cat === "RUN") unpaidRun++;
                else unpaidCycle++;
              });
              return { settlementUnpaidCycle: unpaidCycle, settlementUnpaidRun: unpaidRun };
            })
            .catch(() => ({ settlementUnpaidCycle: 0, settlementUnpaidRun: 0 }));

          const [ridesCounts, friends, groups, stravaToday, hostedCounts, settlementCounts] = await Promise.all([
            ridesPromise,
            friendsPromise,
            groupsPromise,
            stravaTodayPromise,
            hostedRidesPromise,
            settlementPromise,
          ]);

          return {
            success: true,
            ridesCycle: ridesCounts.ridesCycle,
            ridesRun: ridesCounts.ridesRun,
            crewInviteCycle: ridesCounts.crewInviteCycle || 0,
            crewInviteRun: ridesCounts.crewInviteRun || 0,
            crewInviteMapCycle: ridesCounts.crewInviteMapCycle || {},
            crewInviteMapRun: ridesCounts.crewInviteMapRun || {},
            hostedCycle: hostedCounts.hostedCycle || 0,
            hostedRun: hostedCounts.hostedRun || 0,
            hostedInCrewMapCycle: hostedCounts.hostedInCrewMapCycle || {},
            hostedInCrewMapRun: hostedCounts.hostedInCrewMapRun || {},
            friends: friends,
            groups: groups || 0,
            stravaTodayCycle: !!stravaToday.hasCycle,
            stravaTodayRun: !!stravaToday.hasRun,
            settlementUnpaidCycle: settlementCounts.settlementUnpaidCycle || 0,
            settlementUnpaidRun: settlementCounts.settlementUnpaidRun || 0,
          };
        }
      );

      res.status(200).json(counts);
    } catch (e) {
      console.warn("[getBasecampBadgeCountsForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 오픈라이딩 룸 화면 — 내가 방장인 소mo임들의 가입신청 대기 건수(총합 + 그룹별 breakdown).
 * openRidingGroupService.js 의 subscribeMyManagedGroupsJoinRequestCounts 전역 fan-out
 * onSnapshot(오너 그룹 목록 + 그룹별 joinRequests, 그룹 수만큼 리스너) 대체.
 */
exports.getManagedGroupsPendingJoinRequestCountForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }
    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 관리 모임만 조회할 수 있습니다." });
      return;
    }

    try {
      const { total, countMap } = await withComputeCache(
        admin,
        "managed_groups_pending_join_v1__" + requestedUid,
        10000,
        () => supabaseGroupReader.fetchOwnedGroupsPendingJoinRequestBreakdown(admin, requestedUid)
      );
      res.status(200).json({ success: true, total: total || 0, countMap: countMap || {} });
    } catch (e) {
      console.warn("[getManagedGroupsPendingJoinRequestCountForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 오픈라이딩 룸 화면 — 특정 소mo임에 대한 내(uid) 가입신청 대기 상태.
 * openRidingGroupService.js 의 subscribeRidingGroupMyJoinRequest 단건 onSnapshot 대체.
 */
exports.getMyGroupJoinRequestStatusForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    const groupId = String(req.query.groupId || "").trim();
    if (!requestedUid || !groupId) {
      res.status(400).json({ success: false, error: "uid, groupId 필요" });
      return;
    }
    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 가입신청 상태만 조회할 수 있습니다." });
      return;
    }

    try {
      const row = await withComputeCache(
        admin,
        "my_group_join_request_status_v1__" + requestedUid + "__" + groupId,
        8000,
        () => supabaseGroupReader.fetchMyGroupJoinRequestStatus(admin, groupId, requestedUid)
      );
      res.status(200).json({ success: true, row: row || null });
    } catch (e) {
      console.warn("[getMyGroupJoinRequestStatusForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 라이딩/러닝 모임 생성 화면 "GPX 파일(선택) → 즐겨찾기 코스" 팝업 —
 * 내가 host로 만든 모임 중 GPX가 등록된 것들을 gpx_url 기준 중복 제외 후 반환.
 */
exports.getMyGpxCoursesForRead = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 60, invoker: "public" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET") {
      res.status(405).json({ success: false, error: "GET만 지원합니다." });
      return;
    }

    const requestedUid = String(req.query.uid || req.query.userId || "").trim();
    const category = String(req.query.category || "CYCLE").trim().toUpperCase() === "RUN" ? "RUN" : "CYCLE";
    if (!requestedUid) {
      res.status(400).json({ success: false, error: "uid 필요" });
      return;
    }
    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 코스 목록만 조회할 수 있습니다." });
      return;
    }

    try {
      const courses = await withComputeCache(
        admin,
        "my_gpx_courses_v1__" + requestedUid + "__" + category,
        30000,
        () => gpxCourseLibraryReader.fetchMyGpxCourses(admin, requestedUid, category)
      );
      res.status(200).json({ success: true, courses: courses || [] });
    } catch (e) {
      console.warn("[getMyGpxCoursesForRead]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 라이딩/러닝 모임 생성·수정 시 방금 첨부한 GPX가 내 기존 코스 라이브러리와 지오메트리상
 * 같은 코스인지 확인. 매치되면 기존 gpxUrl을 돌려줘서 새 Storage 업로드 없이 재사용하게 해
 * 중복 코스맵이 쌓이는 것을 원천 차단한다.
 * POST { uid, category, gpxText }
 */
exports.matchExistingGpxCourse = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 60, invoker: "public" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const requestedUid = String(body.uid || body.userId || "").trim();
    const category = String(body.category || "CYCLE").trim().toUpperCase() === "RUN" ? "RUN" : "CYCLE";
    const gpxText = typeof body.gpxText === "string" ? body.gpxText : "";
    if (!requestedUid || !gpxText.trim()) {
      res.status(400).json({ success: false, error: "uid, gpxText 필요" });
      return;
    }
    const callerUid = await getUidFromRequest(req, res);
    if (!callerUid) return;
    if (String(callerUid).trim() !== requestedUid) {
      res.status(403).json({ success: false, error: "본인 코스만 비교할 수 있습니다." });
      return;
    }

    try {
      const match = await gpxCourseLibraryReader.findMatchingExistingCourse(admin, requestedUid, category, gpxText);
      res.status(200).json({ success: true, matched: !!match, course: match || null });
    } catch (e) {
      console.warn("[matchExistingGpxCourse]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 크루/클럽 가입·승인·거절·탈퇴 — Supabase Primary 쓰기 4종 공용 핸들러.
 * @see functions/ridingGroupSupabaseWrites.js — 검증·Supabase 쓰기·Firestore 동기 미러링 로직
 */
function registerRidingGroupSupabaseWriteEndpoint(exportName, handlerFn, extraCfg) {
  exports[exportName] = onRequest(
    supabaseDualWriteServer.appendServiceRoleSecret(Object.assign({ cors: true, timeoutSeconds: 30 }, extraCfg || {})),
    async (req, res) => {
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      if (req.method === "OPTIONS") {
        res.status(204).send("");
        return;
      }
      if (req.method !== "POST") {
        res.status(405).json({ success: false, error: "POST만 지원합니다." });
        return;
      }
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      try {
        const result = await handlerFn(admin, uid, req.body || {});
        res.status(200).json(result);
      } catch (e) {
        const status = e instanceof ridingGroupSupabaseWrites.WriteError ? e.status : 500;
        if (status >= 500) console.error("[" + exportName + "]", e.message || e);
        res.status(status).json({ success: false, error: e.message || String(e) });
      }
    }
  );
}

registerRidingGroupSupabaseWriteEndpoint(
  "joinRidingGroupSupabase",
  ridingGroupSupabaseWrites.handleJoinRidingGroup
);
registerRidingGroupSupabaseWriteEndpoint(
  "approveRidingGroupJoinRequestSupabase",
  ridingGroupSupabaseWrites.handleApproveJoinRequest
);
registerRidingGroupSupabaseWriteEndpoint(
  "rejectRidingGroupJoinRequestSupabase",
  ridingGroupSupabaseWrites.handleRejectJoinRequest
);
registerRidingGroupSupabaseWriteEndpoint(
  "leaveRidingGroupSupabase",
  ridingGroupSupabaseWrites.handleLeaveRidingGroup
);
registerRidingGroupSupabaseWriteEndpoint(
  "setRidingGroupJoinRequestExpirySupabase",
  ridingGroupSupabaseWrites.handleSetJoinRequestExpiry
);
registerRidingGroupSupabaseWriteEndpoint(
  "updateRidingGroupMemberExpirySupabase",
  ridingGroupSupabaseWrites.handleUpdateMemberExpiry
);
registerRidingGroupSupabaseWriteEndpoint(
  "createClubWorkoutSupabase",
  clubWorkoutWrites.handleCreateClubWorkout
);
registerRidingGroupSupabaseWriteEndpoint(
  "deleteClubWorkoutSupabase",
  clubWorkoutWrites.handleDeleteClubWorkout
);

/** 클럽 챌린지 미션 — 조회(내 진행 포함)·생성/수정(방장·관리자)·단계 완료(훈련 저장 직후) */
clubMissions.setStravaHelpers({ refreshStravaTokenForUser, fetchStravaStreams });
registerRidingGroupSupabaseWriteEndpoint("getClubMissionSupabase", clubMissions.handleGetClubMission, { timeoutSeconds: 60 });
registerRidingGroupSupabaseWriteEndpoint("saveClubMissionSupabase", clubMissions.handleSaveClubMission);
registerRidingGroupSupabaseWriteEndpoint(
  "completeClubMissionStepSupabase",
  clubMissions.handleCompleteClubMissionStep,
  { timeoutSeconds: 60 }
);

/**
 * 운영 도구(관리자 grade=1 전용) — 전체 크루/클럽의 Firestore↔Supabase 멤버·가입신청 드리프트
 * 스캔 및 복구. GET(또는 ?dryRun=1)은 리포트만, POST는 실제 복구까지 수행.
 * @see functions/ridingGroupSupabaseWrites.js handleBackfillRidingGroupMembers
 */
exports.manualBackfillRidingGroupMembers = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET 또는 POST만 지원합니다." });
      return;
    }
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const dryRun = req.method === "GET" || req.query.dryRun === "1" || req.query.dryRun === "true";
      const result = await ridingGroupSupabaseWrites.handleBackfillRidingGroupMembers(admin, { dryRun });
      res.status(200).json(result);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error("[manualBackfillRidingGroupMembers]", e.message || e);
      res.status(status).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 운영 진단 도구(관리자 grade=1 전용) — 특정 사용자 Firestore users/{uid} 문서의 프로필 사진
 * 관련 필드 원본 값 확인(프로필 선택 화면에서 사진이 갑자기 안 보이는 문의 조사용). 읽기 전용.
 */
exports.adminDebugUserProfile = onRequest(
  { cors: true, timeoutSeconds: 30, invoker: "public" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const targetUid = String(req.query.uid || "").trim();
      if (!targetUid) {
        res.status(400).json({ success: false, error: "uid 쿼리 파라미터가 필요합니다." });
        return;
      }
      const snap = await admin.firestore().collection("users").doc(targetUid).get();
      if (!snap.exists) {
        res.status(404).json({ success: false, error: "해당 uid의 users 문서를 찾을 수 없습니다." });
        return;
      }
      const d = snap.data() || {};
      res.status(200).json({
        success: true,
        uid: targetUid,
        fields: Object.keys(d).sort(),
        doc: d,
      });
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error("[adminDebugUserProfile]", e.message || e);
      res.status(status).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 운영 도구(관리자 grade=1 전용) — Storage profile_images/{uid}_profile.{webp|jpg}는 있는데
 * Firestore users/{uid}.profileImageUrl은 비어 있는 계정을 찾아 복구한다(2026-08 굵은다리 케이스
 * 조사 중 발견 — apiUpdateUser가 updateDoc()을 써서, users 문서가 아직 없는 타이밍에 사진을
 * 올리면 Storage 업로드는 성공하고 Firestore 반영만 조용히 실패할 수 있었다). GET(dryRun)은
 * 리포트만, POST는 실제 복구까지 수행. uids를 주면 그 사용자들만, 안 주면 프로필 사진
 * 전체를 스캔한다(용량에 따라 시간이 걸릴 수 있음).
 */
exports.adminRepairMissingProfileImages = onRequest(
  { cors: true, timeoutSeconds: 300, memory: "512MiB", invoker: "public" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const dryRun = req.method !== "POST";
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const onlyUids =
        Array.isArray(body.uids) && body.uids.length
          ? new Set(body.uids.map((u) => String(u || "").trim()).filter(Boolean))
          : null;

      const bucket = admin.storage().bucket();
      const [files] = await bucket.getFiles({ prefix: "profile_images/" });
      const fileRe = /^profile_images\/([^/]+)_profile\.(webp|jpg)$/;
      const byUid = new Map();
      for (const f of files) {
        const m = fileRe.exec(f.name);
        if (!m) continue;
        const fUid = m[1];
        if (onlyUids && !onlyUids.has(fUid)) continue;
        // 같은 uid에 webp/jpg 둘 다 있으면 webp 우선(현재 인코딩 기본값과 일치)
        const prev = byUid.get(fUid);
        if (!prev || (prev.ext === "jpg" && m[2] === "webp")) {
          byUid.set(fUid, { file: f, ext: m[2] });
        }
      }

      const report = [];
      const db = admin.firestore();
      let checked = 0;
      for (const [targetUid, hit] of byUid.entries()) {
        checked += 1;
        const userSnap = await db.collection("users").doc(targetUid).get();
        const existingUrl = userSnap.exists ? userSnap.data().profileImageUrl : undefined;
        if (existingUrl) continue; // 이미 정상 — 리포트에 안 올림

        let downloadUrl = null;
        try {
          const [urls] = await hit.file.getSignedUrl({
            action: "read",
            expires: "01-01-2100",
          });
          downloadUrl = urls;
        } catch (eSign) {
          // getSignedUrl은 서비스 계정에 signBlob 권한 필요 — 실패 시 공개 다운로드 URL(토큰 방식)로 폴백
          try {
            const [meta] = await hit.file.getMetadata();
            const token =
              meta.metadata && meta.metadata.firebaseStorageDownloadTokens
                ? String(meta.metadata.firebaseStorageDownloadTokens).split(",")[0]
                : null;
            if (token) {
              downloadUrl =
                "https://firebasestorage.googleapis.com/v0/b/" +
                bucket.name +
                "/o/" +
                encodeURIComponent(hit.file.name) +
                "?alt=media&token=" +
                token;
            }
          } catch (eMeta) {
            console.warn("[adminRepairMissingProfileImages] getMetadata failed:", targetUid, eMeta.message || eMeta);
          }
        }

        const entry = {
          uid: targetUid,
          userDocExists: userSnap.exists,
          storagePath: hit.file.name,
          resolvedUrl: downloadUrl,
        };
        if (!dryRun && downloadUrl) {
          try {
            await db
              .collection("users")
              .doc(targetUid)
              .set({ profileImageUrl: downloadUrl }, { merge: true });
            entry.repaired = true;
          } catch (eWrite) {
            entry.repaired = false;
            entry.error = eWrite.message || String(eWrite);
          }
        }
        report.push(entry);
      }

      res.status(200).json({
        success: true,
        dryRun,
        scannedStorageFiles: files.length,
        checkedUids: checked,
        mismatches: report.length,
        report,
      });
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error("[adminRepairMissingProfileImages]", e.message || e);
      res.status(status).json({ success: false, error: e.message || String(e) });
    }
  }
);

/** 클라이언트 Secondary relay — Firestore Primary 성공 후 open_rides upsert */
exports.ingestOpenRideDualWriteRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const body = req.body || {};
      const firestoreDocId = String(body.firestoreDocId || "").trim();
      const rideData = body.rideData;
      const actorUid = String(body.actorUid || rideData?.hostUserId || "").trim();
      if (!firestoreDocId || !rideData) {
        res.status(400).json({ success: false, error: "firestoreDocId, rideData 필요" });
        return;
      }
      const result = await supabaseGroupDualWrite.runSecondaryAfterOpenRideWrite(
        admin,
        firestoreDocId,
        rideData,
        actorUid
      );
      res.status(200).json({ success: true, ...result });
    } catch (e) {
      console.warn("[ingestOpenRideDualWriteRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * 클라이언트 Secondary relay — open_rides 하드 삭제(모임 삭제).
 * Firestore Primary 삭제 성공 후 호출 — 실패해도 onOpenRideWrittenDualWrite 트리거가 백업으로 정리한다.
 */
exports.ingestOpenRideDeleteRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const body = req.body || {};
      const firestoreDocId = String(body.firestoreDocId || "").trim();
      if (!firestoreDocId) {
        res.status(400).json({ success: false, error: "firestoreDocId 필요" });
        return;
      }
      await supabaseGroupDualWrite.deleteOpenRideFromSupabase(firestoreDocId);
      res.status(200).json({ success: true });
    } catch (e) {
      console.warn("[ingestOpenRideDeleteRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/** 클라이언트 Secondary relay — riding_groups upsert */
exports.ingestRidingGroupDualWriteRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const body = req.body || {};
      const firestoreDocId = String(body.firestoreDocId || "").trim();
      const groupData = body.groupData;
      const actorUid = String(body.actorUid || groupData?.createdBy || "").trim();
      if (!firestoreDocId || !groupData) {
        res.status(400).json({ success: false, error: "firestoreDocId, groupData 필요" });
        return;
      }
      const result = await supabaseGroupDualWrite.runSecondaryAfterRidingGroupWrite(
        admin,
        firestoreDocId,
        groupData,
        actorUid,
        {
          syncMembersFromFirestore: !!body.syncMembers,
          syncJoinRequestsFromFirestore: !!body.syncJoinRequests,
        }
      );
      res.status(200).json({ success: true, ...result });
    } catch (e) {
      console.warn("[ingestRidingGroupDualWriteRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

Object.assign(exports, groupDualWriteTriggers);

/* scheduledRankingParityAudit: 2026-09-25 삭제 — Supabase pg_cron 이 대체(비용 절감 1단계에서 일시중지 후 제거) */

// ---------- STELVIO 헵타곤·GC 랭킹: heptagon_cohort_ranks (일 1회 03:20 KST — scheduledPeak28dHeptagonOnly) ----------
const heptagonCohortRanks = require("./heptagonCohortRanks");
const heptagonDashboardSupabaseReader = require("./heptagonDashboardSupabaseReader");

const getHeptagonDashboardCohortOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 30,
});
/**
 * 대시보드 헵타곤/옥타곤 카드 전용 — 클라이언트 직접 Firestore 조회(heptagon_cohort_ranks, limit 최대 10000)를
 * Supabase 서버 프록시로 대체(트래픽 절감). op=bySumDesc|entry|boardN — stelvioHeptagonRankLog.js 참고.
 */
exports.getHeptagonDashboardCohort = onRequest(getHeptagonDashboardCohortOptions, async (req, res) => {
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Cache-Control", "public, max-age=60, s-maxage=60, stale-while-revalidate=30");
  const op = String(req.query.op || "").trim();
  const params = {
    monthKey: req.query.monthKey,
    filterCategory: req.query.filterCategory,
    filterGender: req.query.filterGender,
    userId: req.query.userId,
    limit: req.query.limit,
  };
  try {
    let payload;
    if (op === "bySumDesc") {
      payload = await heptagonDashboardSupabaseReader.fetchCohortBySumDesc(admin, params);
    } else if (op === "entry") {
      payload = await heptagonDashboardSupabaseReader.fetchCohortEntry(admin, params);
    } else if (op === "boardN") {
      payload = await heptagonDashboardSupabaseReader.fetchCohortBoardN(admin, params);
    } else {
      res.status(400).json({ ok: false, error: "unknown op" });
      return;
    }
    res.status(200).json(payload);
  } catch (e) {
    console.error("[getHeptagonDashboardCohort]", op, e && e.message ? e.message : e);
    res.status(200).json({ ok: false, error: String(e && e.message ? e.message : e) });
  }
});

/** 스케줄·수동 배치 공통 — `scheduledPeak28dHeptagonOnly` / `manualRebuildHeptagonCohortRanks` */
async function runHeptagonCohortRanksRebuildJob() {
  const db = admin.firestore();
  const readAllowStaleForHeptagon = async (dbRef, cacheKey) =>
    readRankingAggregatePayloadAllowStale(dbRef, cacheKey, HEPTAGON_AGG_STALE_MS);
  return heptagonCohortRanks.runRebuildHeptagonCohortRanks(db, {
    getPeakPowerRankingEntries,
    getLeagueCategory,
    getRolling90DaysRangeSeoul,
    admin,
    readRankingAggregatePayloadIfFresh,
    readRankingAggregatePayloadAllowStale: readAllowStaleForHeptagon,
    buildPeakPowerAllDurationsForRangeAllGendersOnePass: buildPeakPowerFromPeak28dRollupsOnePass,
  });
}

/**
 * 수동: 28일 피크 보드(21) + 헵타곤 GC — step 분리 권장(553명·DEADLINE 방지).
 * GET/POST ?secret=... [&force=1] [&step=peak|heptagon|both]  기본 both(순차·60분)
 */
exports.manualPeak28dBoardAndHeptagon = onRequest(
  { cors: true, timeoutSeconds: 3600, memory: "2GiB" },
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    if (rawSecret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "secret required" });
      return;
    }
    const forceRun =
      String(req.query?.force || req.body?.force || "").toLowerCase() === "true" ||
      String(req.query?.force || req.body?.force || "") === "1";
    const stepRaw = String(req.query?.step || req.body?.step || "both")
      .trim()
      .toLowerCase();
    const step = stepRaw === "peak" || stepRaw === "heptagon" ? stepRaw : "both";
    const db = admin.firestore();
    if (step !== "peak" && (await heptagonManualRebuildAlreadyRunning(db, { force: forceRun }))) {
      res.status(409).json({
        success: false,
        error: "헵타곤 running — ?force=1 후 재시도",
        checkMetaDoc: `ranking_meta/${RANKING_HEPTAGON_REBUILD_META_DOC}`,
      });
      return;
    }
    const dateKst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
    let peakRes = null;
    let heptRes = null;
    try {
      if (step === "peak" || step === "both") {
        await db.collection("ranking_meta").doc("peak_28d_board_refresh").set(
          { dateKst, status: "running", runningAt: admin.firestore.FieldValue.serverTimestamp(), step },
          { merge: true }
        );
        peakRes = await runRankingAggregatePeakMonthly28d(db, null, {
          ensureMissingDays: false,
          skipRollupBatch: true,
          skipUsersFetch: true,
          allowLegacyFallback: false,
        });
        await db.collection("ranking_meta").doc("peak_28d_board_refresh").set(
          {
            dateKst,
            status: "complete",
            completedAt: admin.firestore.FieldValue.serverTimestamp(),
            runningAt: admin.firestore.FieldValue.delete(),
            peakSummary: peakRes,
            step,
          },
          { merge: true }
        );
        console.log("[manualPeak28dBoardAndHeptagon] peak done", peakRes);
      }
      if (step === "heptagon" || step === "both") {
        await markHeptagonRebuildRunning(db);
        heptRes = await runHeptagonCohortRanksRebuildJob();
        await markHeptagonDailyRebuildComplete(db, heptRes);
        console.log("[manualPeak28dBoardAndHeptagon] heptagon done", heptRes);
      }
      if (step === "both" && peakRes && heptRes) {
        await db.collection("ranking_meta").doc("peak_28d_board_refresh").set(
          { heptagonSummary: heptRes, source: "manualPeak28dBoardAndHeptagon" },
          { merge: true }
        );
      }
      res.status(200).json({
        success: true,
        step,
        peakRes,
        heptRes,
        message:
          step === "peak"
            ? "28일 피크 보드(21) 완료. 헵타곤은 step=heptagon 으로 실행."
            : step === "heptagon"
              ? "헵타곤 완료."
              : "피크·헵타곤 완료.",
        checkMetaDocs: ["ranking_meta/peak_28d_board_refresh", `ranking_meta/${RANKING_HEPTAGON_REBUILD_META_DOC}`],
      });
    } catch (e) {
      console.error("[manualPeak28dBoardAndHeptagon]", e && e.message ? e.message : e);
      const msg = e && e.message ? String(e.message).slice(0, 2000) : String(e);
      try {
        if (step === "peak" || step === "both") {
          await db.collection("ranking_meta").doc("peak_28d_board_refresh").set(
            {
              dateKst,
              status: "failed",
              failedAt: admin.firestore.FieldValue.serverTimestamp(),
              lastError: msg,
            },
            { merge: true }
          );
        }
        if (step === "heptagon" || step === "both") {
          await markHeptagonRebuildFailed(db, e);
        }
      } catch (_eMeta) {}
      res.status(500).json({ success: false, error: msg, step });
    }
  }
);

/** @deprecated 23:35 스케줄 제거 — `scheduledPeak28dHeptagonOnly`(03:20 KST) 로 대체. 수동은 manualRebuildHeptagonCohortRanks. */

/**
 * 수동: 헵타곤 코호트 스냅샷 + GC 랭킹용 `heptagon_cohort_ranks` 재빌드 (스케줄 본과 동일).
 * 인증:
 * - POST: `X-Internal-Secret`(INTERNAL_SYNC_SECRET) 또는 `?secret=` 또는 grade=1 Firebase Bearer.
 * - GET: `?secret=INTERNAL_SYNC_SECRET` 만 허용 (주소창·즐겨찾기용 — 시크릿이 URL/이력에 남음).
 * GET/POST https://<region>-stelvio-ai.cloudfunctions.net/manualRebuildHeptagonCohortRanks
 */
exports.manualRebuildHeptagonCohortRanks = onRequest(
  {
    cors: false,
    timeoutSeconds: 540,
    memory: "2GiB",
  },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }

    const forceRun =
      String(req.query?.force || req.body?.force || "").toLowerCase() === "true" ||
      String(req.query?.force || req.body?.force || "") === "1";

    const runAccepted = async (db) => {
      if (await heptagonManualRebuildAlreadyRunning(db, { force: forceRun })) {
        res.status(409).json({
          success: false,
          error:
            "헵타곤 재집계가 이미 실행 중입니다. 25분 후 재시도하거나 ?force=1 로 고착 running 을 해제하세요.",
          checkMetaDoc: `ranking_meta/${RANKING_HEPTAGON_REBUILD_META_DOC}`,
        });
        return;
      }
      const startedAt = new Date().toISOString();
      res.status(202).json({
        success: true,
        accepted: true,
        startedAt,
        message:
          "헵타곤(GC) 재집계를 시작했습니다. 약 2~9분 후 ranking_meta/heptagon_daily_rebuild status=complete·heptagon_cohort_ranks asOfSeoul(오늘)을 확인하세요.",
        checkMetaDoc: `ranking_meta/${RANKING_HEPTAGON_REBUILD_META_DOC}`,
        logKeyword: "[runRebuildHeptagonCohortRanks] done",
      });
      try {
        await markHeptagonRebuildRunning(db);
        const r = await runHeptagonCohortRanksRebuildJob();
        await markHeptagonDailyRebuildComplete(db, r);
        console.log("[manualRebuildHeptagonCohortRanks] 완료", JSON.stringify({ ...r, startedAt }));
      } catch (err) {
        console.error("[manualRebuildHeptagonCohortRanks]", err && err.message ? err.message : err);
        await markHeptagonRebuildFailed(db, err);
      }
    };

    if (req.method === "GET") {
      if (req.query.secret !== INTERNAL_SYNC_SECRET) {
        res.status(403).json({
          success: false,
          error:
            "주소창은 GET 요청만 보냅니다. 내부용 시크릿이 필요합니다: URL에 ?secret=(INTERNAL_SYNC_SECRET과 동일 값) 추가, 또는 POST로 X-Internal-Secret 헤더를 보내세요.",
        });
        return;
      }
      try {
        const db = admin.firestore();
        await runAccepted(db);
      } catch (err) {
        console.error("[manualRebuildHeptagonCohortRanks]", err);
        res.status(500).json({
          success: false,
          error: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (req.method !== "POST") {
      res.status(405).json({
        success: false,
        error: "GET(?secret=) 또는 POST 로 호출하세요. Bearer 관리자는 POST 전용입니다.",
      });
      return;
    }
    try {
      const db = admin.firestore();
      const rawSecret =
        req.headers["x-internal-secret"] ||
        req.headers["X-Internal-Secret"] ||
        req.query.secret;
      let authorized = rawSecret === INTERNAL_SYNC_SECRET;

      if (!authorized) {
        const uid = await getUidFromRequest(req, res);
        if (!uid) return;
        const grade = await getCachedCallerGrade(db, uid);
        if (grade !== "1") {
          res.status(403).json({
            success: false,
            error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
          });
          return;
        }
        authorized = true;
      }

      await runAccepted(db);
    } catch (err) {
      console.error("[manualRebuildHeptagonCohortRanks]", err);
      res.status(500).json({
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

/**
 * [1회성 검증] 순위 등락 미리보기 — 읽기 전용, Firestore 쓰기 없음.
 *
 * 현재 `heptagon_cohort_ranks` 의 sumPositionScores 로 새 순위를 재계산해
 * "rebuildHeptagonCohortRanks 실행 시 어떤 rankChange 가 기록될지" 미리 확인합니다.
 *
 * GET https://<region>-stelvio-ai.cloudfunctions.net/previewHeptagonRankChanges
 *   ?secret=stelvio-internal-sync-v1
 *   &gender=all          (all|M|F, 기본 all)
 *   &category=Supremo    (Supremo|Assoluto|Bianco|Rosa|Infinito|Leggenda, 기본 Supremo)
 *   &limit=50            (최대 200, 기본 50)
 */
exports.previewHeptagonRankChanges = onRequest(
  { cors: false, timeoutSeconds: 120, memory: "512MiB" },
  async (req, res) => {
    const secret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({ success: false, error: "?secret= 값이 올바르지 않습니다." });
      return;
    }

    const todayYmd = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
    const monthKey = heptagonCohortRanks.getMonthKeyKstNow();
    const filterGender = req.query.gender || "all";
    const filterCategory = req.query.category || "Supremo";
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    try {
      const db = admin.firestore();

      const snap = await db
        .collection(heptagonCohortRanks.HEPTAGON_COHORT_COL)
        .where("monthKey", "==", monthKey)
        .where("filterGender", "==", filterGender)
        .where("filterCategory", "==", filterCategory)
        .get();

      if (snap.empty) {
        res.status(200).json({
          success: true,
          message: "해당 조건의 문서가 없습니다.",
          monthKey, filterGender, filterCategory,
        });
        return;
      }

      // sumPositionScores 기준 재정렬 → 신규 순위 계산 (rebuildHeptagonCohortRanks 와 동일 정렬)
      const rows = snap.docs.map((doc) => {
        const d = doc.data();
        return {
          docId: doc.id,
          userId: d.userId || "",
          displayName: (d.displayName || "(이름없음)").toString().trim(),
          boardRank: d.boardRank != null && isFinite(Number(d.boardRank)) ? Math.floor(Number(d.boardRank)) : null,
          sumPositionScores: d.sumPositionScores != null && isFinite(Number(d.sumPositionScores)) ? Number(d.sumPositionScores) : 0,
          asOfSeoul: d.asOfSeoul || "",
          yesterdayOfficialBoardRank:
            d.yesterdayOfficialBoardRank != null && isFinite(Number(d.yesterdayOfficialBoardRank))
              ? Math.floor(Number(d.yesterdayOfficialBoardRank))
              : null,
          storedPreviousBoardRank: d.previousBoardRank != null ? Number(d.previousBoardRank) : null,
          storedRankChange: d.rankChange != null ? Number(d.rankChange) : null,
        };
      });

      rows.sort((a, b) => {
        if (b.sumPositionScores !== a.sumPositionScores) return b.sumPositionScores - a.sumPositionScores;
        return String(a.userId).localeCompare(String(b.userId));
      });

      const docsAsOf = rows.length > 0 ? rows[0].asOfSeoul : null;
      const isNewDay = docsAsOf !== todayYmd;

      const samples = rows.slice(0, limit).map((r, i) => {
        const newRank = i + 1;
        let yesterdayOfficial = null;
        if (r.asOfSeoul && r.asOfSeoul !== todayYmd && r.boardRank != null) {
          yesterdayOfficial = r.boardRank;
        } else if (r.yesterdayOfficialBoardRank != null) {
          yesterdayOfficial = r.yesterdayOfficialBoardRank;
        }
        const prevRank = yesterdayOfficial;
        const change = prevRank != null ? prevRank - newRank : null;
        return {
          newRank,
          prevRank,
          rankChange: change,
          direction: change == null ? "신규" : change > 0 ? `↑${change}` : change < 0 ? `↓${Math.abs(change)}` : "-",
          userId: r.userId,
          displayName: r.displayName,
          sumPositionScores: Number(r.sumPositionScores.toFixed(2)),
          asOfSeoul: r.asOfSeoul,
          storedPreviousBoardRank: r.storedPreviousBoardRank,
          storedRankChange: r.storedRankChange,
        };
      });

      const summary = {
        total: rows.length,
        shown: samples.length,
        isNewDay,
        todayYmd,
        docsAsOf,
        improved: samples.filter((r) => r.rankChange != null && r.rankChange > 0).length,
        declined: samples.filter((r) => r.rankChange != null && r.rankChange < 0).length,
        same: samples.filter((r) => r.rankChange === 0).length,
        newEntry: samples.filter((r) => r.rankChange == null).length,
      };

      res.status(200).json({
        success: true,
        monthKey,
        filterGender,
        filterCategory,
        note: isNewDay
          ? "✅ 문서가 어제 기준입니다. 아래 samples 의 rankChange 가 실제 갱신 시 저장될 값입니다. manualApplyRankChanges 로 지금 바로 적용할 수 있습니다."
          : "ℹ️ 오늘 이미 갱신된 문서입니다. 등락은 yesterdayOfficialBoardRank(전일 03:20 정규 집계) 기준으로 계산됩니다.",
        summary,
        samples,
      });
    } catch (err) {
      console.error("[previewHeptagonRankChanges]", err);
      res.status(500).json({ success: false, error: err && err.message ? err.message : String(err) });
    }
  }
);

/**
 * [1회성 수동 적용] 순위 등락(rankChange / previousBoardRank) 을 지금 즉시 계산·저장.
 * — 스케줄 본(`scheduledPeak28dHeptagonOnly` 03:20) 과 동일한 코드 경로 실행.
 * — 먼저 `previewHeptagonRankChanges` 로 예상 변동을 확인한 뒤 실행 권장.
 *
 * GET  https://<region>-stelvio-ai.cloudfunctions.net/manualApplyRankChanges?secret=stelvio-internal-sync-v1
 * POST X-Internal-Secret: stelvio-internal-sync-v1
 *
 * 응답: { success, monthKey, startStr, endStr, wrote, ms, peakSource }
 */
exports.manualApplyRankChanges = onRequest(
  { cors: false, timeoutSeconds: 540, memory: "2GiB" },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }

    const secret =
      req.query.secret ||
      req.headers["x-internal-secret"] ||
      req.headers["X-Internal-Secret"];

    if (secret !== INTERNAL_SYNC_SECRET) {
      res.status(403).json({
        success: false,
        error: "인증 실패 — GET: ?secret=stelvio-internal-sync-v1 / POST: X-Internal-Secret 헤더 사용",
      });
      return;
    }

    // 프록시 타임아웃 대응: 202 를 먼저 응답하고 Cloud Run 인스턴스가 백그라운드에서 작업을 계속 실행.
    // Cloud Run(Firebase Functions v2)은 res.json() 이후에도 timeoutSeconds(540s)까지 핸들러가 실행됨.
    const startedAt = new Date().toISOString();
    console.log("[manualApplyRankChanges] 수동 1회 실행 시작", startedAt);
    res.status(202).json({
      success: true,
      status: "started",
      message:
        "작업이 시작되었습니다. 약 2~4분 후 Firebase Console → Functions → 로그에서 " +
        "'[manualApplyRankChanges] 완료' 메시지를 확인하세요.",
      startedAt,
      logKeyword: "[manualApplyRankChanges] 완료",
    });

    // 응답 후 실행 — 프록시가 연결을 끊어도 Cloud Run 인스턴스는 계속 동작
    try {
      const r = await runHeptagonCohortRanksRebuildJob();
      console.log("[manualApplyRankChanges] 완료", JSON.stringify({ ...r, startedAt }));
    } catch (err) {
      console.error("[manualApplyRankChanges] 오류", err && err.message ? err.message : String(err));
    }
  }
);

/** 동기부여 메시지 (주간 TSS 랭킹) */
function buildMotivationMessageTss(currentUser, nextUser) {
  if (!currentUser || !nextUser || currentUser.rank >= nextUser.rank) return null;
  const diffTss = Number(nextUser.totalTss) - Number(currentUser.totalTss);
  if (diffTss <= 0) return null;
  const need = Math.ceil(diffTss);
  return `${currentUser.name}님 현재 ${currentUser.rank}위! 앞선 사용자와의 차이는 ${diffTss.toFixed(1)} TSS입니다. 주간 합계를 ${need} TSS 이상 더 올리면 추월할 수 있습니다. 도전해 보세요!`;
}

/** 동기부여 메시지 (30일 거리 랭킹 — 개인·그룹 공통) */
function buildMotivationMessageKm(currentUser, nextUser) {
  if (!currentUser || !nextUser || currentUser.rank >= nextUser.rank) return null;
  const diffKm = Number(nextUser.totalKm) - Number(currentUser.totalKm);
  if (diffKm <= 0) return null;
  const need = Math.ceil(diffKm * 10) / 10;
  return `${currentUser.name}님 현재 ${currentUser.rank}위! 앞선 사용자와의 차이는 ${diffKm.toFixed(1)} km입니다. ${need.toFixed(1)} km 이상 더 올리면 추월할 수 있습니다. 도전해 보세요!`;
}

/** 동기부여 메시지 (6개월 1시간 항속 km/h 랭킹) */
function buildMotivationMessageSpeed(currentUser, nextUser) {
  if (!currentUser || !nextUser || currentUser.rank >= nextUser.rank) return null;
  const diff = Number(nextUser.speedKmh) - Number(currentUser.speedKmh);
  if (diff <= 0) return null;
  const need = Math.ceil(diff * 10) / 10;
  return `${currentUser.name}님 현재 ${currentUser.rank}위! 앞선 사용자와의 차이는 ${diff.toFixed(1)} km/h입니다. ${need.toFixed(1)} km/h 이상 올리면 추월할 수 있습니다. 도전해 보세요!`;
}

/** 훈련일지 5주차 구간 (오늘-6일 ~ 오늘, Asia/Seoul) — Weekly TSS Load와 동일 */
function getWeek5RangeSeoul(todayStr) {
  const pad = (n) => String(n).padStart(2, "0");
  let y, m, d;
  if (todayStr && /^\d{4}-\d{2}-\d{2}$/.test(todayStr)) {
    const parts = todayStr.split("-").map(Number);
    y = parts[0]; m = parts[1]; d = parts[2];
  } else {
    const now = new Date();
    const koreaStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
    [y, m, d] = koreaStr.split("-").map(Number);
  }
  const today = new Date(y, m - 1, d);
  const start = new Date(today);
  start.setDate(today.getDate() - 6);
  const startStr = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const endStr = `${y}-${pad(m)}-${pad(d)}`;
  return { startStr, endStr };
}

/** 추월하기 분석: TSS 차이 및 목표 파워(W) 향상치 계산 (시스템 계산, AI 의존 없음) */
function computeOvertakeMetrics(myData, rivalData, myWeightKg) {
  const myWkg = Number(myData?.wkg) || 0;
  const rivalWkg = Number(rivalData?.wkg) || 0;
  const myTSS = Number(myData?.weeklyTss) ?? 0;
  const rivalTSS = Number(rivalData?.weeklyTss) ?? 0;
  const weightKg = Math.max(Number(myWeightKg) || 0, 45);
  const diffWkg = Math.max(0, rivalWkg - myWkg);
  const targetPowerIncrease = Math.ceil(diffWkg * weightKg);
  const tssDiff = rivalTSS - myTSS;
  return {
    myPower: Number(myData?.watts) || 0,
    rivalPower: Number(rivalData?.watts) || 0,
    myWkg,
    rivalWkg,
    myTSS,
    rivalTSS,
    tssDiff,
    targetPowerIncrease,
  };
}

/** 동기부여 메시지 생성 */
function buildMotivationMessage(currentUser, nextUser) {
  if (!currentUser || !nextUser || currentUser.rank >= nextUser.rank) return null;
  if (currentUser.gcScore != null && nextUser.gcScore != null) {
    const diff = Number(nextUser.gcScore) - Number(currentUser.gcScore);
    if (!(diff > 0)) return null;
    return `${currentUser.name}님 현재 ${currentUser.rank}위! 바로 앞 순위와의 환산 점수 차는 약 ${diff.toFixed(1)}점입니다.`;
  }
  if (currentUser.speedKmh != null && nextUser.speedKmh != null) {
    return buildMotivationMessageSpeed(currentUser, nextUser);
  }
  if (currentUser.totalKm != null && nextUser.totalKm != null) {
    return buildMotivationMessageKm(currentUser, nextUser);
  }
  if (currentUser.totalTss != null && nextUser.totalTss != null) {
    return buildMotivationMessageTss(currentUser, nextUser);
  }
  const diffWkg = nextUser.wkg - currentUser.wkg;
  if (diffWkg <= 0) return null;
  const weightKg = Number(currentUser.weightKg) || 0;
  if (weightKg <= 0) return null;
  const requiredWatts = Math.ceil(diffWkg * weightKg);
  const targetWatts = (currentUser.watts || 0) + requiredWatts;
  return `${currentUser.name}님 현재 ${currentUser.rank}위! 앞선 사용자와의 차이는 ${diffWkg.toFixed(2)} W/kg로, ${requiredWatts}W 향상 시키면(목표 파워: ${targetWatts}W) 추월할 수 있습니다. 도전해 보세요!`;
}

/** GC 헵타곤: 부문·성별별 최대 포함 행(단일 Firestore 조회 한도 초과분은 페이지로 이어받음). */
const GC_RANKING_MAX_ROWS_PER_CATEGORY = 10000;
/** 한 번 페이지 조회 크기(Firestore 1 라운드트립당 문서 상한을 완만히 둠). */
const GC_RANKING_FETCH_PAGE_SIZE = 2500;

/**
 * GC(헵타곤 환산): `heptagon_cohort_ranks` 읽기.
 * 표시 순위는 헵타곤 공식 `boardRank`를 우선 사용해 GC와 헵타곤 카드 순위를 동기화한다.
 */
async function buildStelvioGcRankingPayload(db, monthKey, filterGender) {
  const col = db.collection(heptagonCohortRanks.HEPTAGON_COHORT_COL);
  const categories = heptagonCohortRanks.HEPTAGON_CATEGORIES;
  const byCategory = { Supremo: [], Assoluto: [], Bianco: [], Rosa: [], Infinito: [], Leggenda: [] };

  let snapshotRangeStart = "";
  let snapshotRangeEnd = "";
  let snapshotAsOfSeoul = "";
  /** 여러 문서 중 가장 최신 asOfSeoul·range 메타 사용(첫 페이지만 보면 구 스냅샷으로 오판하는 문제 방지) */
  function captureSnapshotMeta(d) {
    if (!d) return;
    if (d.rangeStart == null || String(d.rangeStart).trim() === "") return;
    const rs = String(d.rangeStart).trim();
    const re = d.rangeEnd != null ? String(d.rangeEnd).trim() : "";
    const asOf = d.asOfSeoul != null ? String(d.asOfSeoul).trim().slice(0, 10) : "";
    if (!snapshotRangeStart) {
      snapshotRangeStart = rs;
      snapshotRangeEnd = re;
    }
    if (asOf && (!snapshotAsOfSeoul || asOf > snapshotAsOfSeoul)) {
      snapshotAsOfSeoul = asOf;
    }
  }

  const categoryRowsLists = await Promise.all(
    categories.map(async (cat) => {
      const rawDocs = [];
      let cursor = null;
      while (rawDocs.length < GC_RANKING_MAX_ROWS_PER_CATEGORY) {
        const room = GC_RANKING_MAX_ROWS_PER_CATEGORY - rawDocs.length;
        let q = col
          .where("monthKey", "==", monthKey)
          .where("filterCategory", "==", cat)
          .where("filterGender", "==", filterGender)
          .orderBy("sumPositionScores", "desc")
          .limit(Math.min(GC_RANKING_FETCH_PAGE_SIZE, room));
        if (cursor) q = q.startAfter(cursor);
        const snap = await q.get();
        if (!snap || snap.empty || !snap.docs.length) break;
        for (let di = 0; di < snap.docs.length; di++) {
          const d = snap.docs[di].data();
          if (d && d.userId) rawDocs.push(d);
        }
        const got = snap.docs.length;
        if (got < Math.min(GC_RANKING_FETCH_PAGE_SIZE, room)) break;
        cursor = snap.docs[snap.docs.length - 1];
        if (!cursor) break;
      }
      return { cat, rawDocs };
    })
  );

  const prevMonthKey = heptagonCohortRanks.getPreviousMonthKeyKst(monthKey);
  let prevCategoryRowsLists = [];
  if (prevMonthKey) {
    prevCategoryRowsLists = await Promise.all(
      categories.map(async (cat) => {
        const rawDocs = [];
        let cursor = null;
        while (rawDocs.length < GC_RANKING_MAX_ROWS_PER_CATEGORY) {
          const room = GC_RANKING_MAX_ROWS_PER_CATEGORY - rawDocs.length;
          let q = col
            .where("monthKey", "==", prevMonthKey)
            .where("filterCategory", "==", cat)
            .where("filterGender", "==", filterGender)
            .orderBy("sumPositionScores", "desc")
            .limit(Math.min(GC_RANKING_FETCH_PAGE_SIZE, room));
          if (cursor) q = q.startAfter(cursor);
          const snap = await q.get();
          if (!snap || snap.empty || !snap.docs.length) break;
          for (let di = 0; di < snap.docs.length; di++) {
            const d = snap.docs[di].data();
            if (d && d.userId) rawDocs.push(d);
          }
          const got = snap.docs.length;
          if (got < Math.min(GC_RANKING_FETCH_PAGE_SIZE, room)) break;
          cursor = snap.docs[snap.docs.length - 1];
          if (!cursor) break;
        }
        return { cat, rawDocs };
      })
    );
  }

  const prevByCat = {};
  for (let pi = 0; pi < prevCategoryRowsLists.length; pi++) {
    prevByCat[prevCategoryRowsLists[pi].cat] = prevCategoryRowsLists[pi].rawDocs;
  }

  for (let cri = 0; cri < categoryRowsLists.length; cri++) {
    const pr = categoryRowsLists[cri];
    const cat = pr.cat;
    let mergedRaw = pr.rawDocs || [];
    if (prevByCat[cat] && prevByCat[cat].length) {
      mergedRaw = mergedRaw.concat(prevByCat[cat]);
    }
    const latestDocs = heptagonCohortRanks.filterLatestGcDocsWithRankMovement(mergedRaw);
    const rows = [];
    for (let di = 0; di < latestDocs.length; di++) {
        const d = latestDocs[di];
        captureSnapshotMeta(d);
        const uid = String(d.userId);
        const gcScore = d.sumPositionScores != null && isFinite(Number(d.sumPositionScores)) ? Number(d.sumPositionScores) : 0;
        const g =
          filterGender === "F"
            ? "female"
            : filterGender === "M"
              ? "male"
              : "";
        rows.push({
          userId: uid,
          name: (d.displayName && String(d.displayName).trim()) || "(이름 없음)",
          ageCategory: d.ageCategory != null ? String(d.ageCategory) : "",
          gender: g,
          is_private: privacyFlagFromFirestoreDoc(d),
          rank: d.boardRank != null && isFinite(Number(d.boardRank)) ? Math.floor(Number(d.boardRank)) : di + 1,
          gcScore,
          rankChange: (function () {
            const raw =
              d.rankChange != null
                ? d.rankChange
                : d.rank_change != null
                  ? d.rank_change
                  : null;
            return raw != null && isFinite(Number(raw)) ? Math.round(Number(raw)) : null;
          })(),
          previousBoardRank: (function () {
            const raw =
              d.previousBoardRank != null
                ? d.previousBoardRank
                : d.previous_board_rank != null
                  ? d.previous_board_rank
                  : d.yesterdayOfficialBoardRank != null
                    ? d.yesterdayOfficialBoardRank
                    : d.yesterday_official_board_rank != null
                      ? d.yesterday_official_board_rank
                      : null;
            return raw != null && isFinite(Number(raw)) ? Math.floor(Number(raw)) : null;
          })(),
        });
    }
    byCategory[cat] = heptagonCohortRanks.rerankGcBoardRows(rows);
  }
  await hydrateRankingBoardProfileImages(db, byCategory);
  const entries = (byCategory.Supremo || []).slice();
  await hydrateRankingBoardPrivacyFromUsers(db, byCategory, entries);
  try {
    const rankingEligibility = require("./rankingEligibility");
    if (typeof rankingEligibility.filterEligibleByCategory === "function") {
      const filtered = rankingEligibility.filterEligibleByCategory(byCategory);
      for (const cat of Object.keys(filtered)) {
        byCategory[cat] = filtered[cat];
      }
      const filteredEntries = rankingEligibility.filterEligibleRankingRows(entries).map((r, i) => ({
        ...r,
        rank: i + 1,
      }));
      entries.length = 0;
      filteredEntries.forEach((r) => entries.push(r));
    }
  } catch (eGcFilter) {
    console.warn(
      "[buildStelvioGcRankingPayload] withdrawn filter skipped:",
      eGcFilter && eGcFilter.message ? eGcFilter.message : eGcFilter
    );
  }
  return { byCategory, entries, snapshotRangeStart, snapshotRangeEnd, snapshotAsOfSeoul };
}

const PEAK_RANKING_CACHE_TTL_MS = 5 * 60 * 1000;

const getPeakPowerRankingOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 540,
});
/** 피크 파워 랭킹 API */
exports.getPeakPowerRanking = onRequest(
  getPeakPowerRankingOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const durationTypeEarly = req.query.duration || "5min";
    if (durationTypeEarly === "tss") {
      res.set("Cache-Control", "no-store");
    } else {
      res.set("Cache-Control", "public, max-age=300, s-maxage=300, stale-while-revalidate=60");
    }
    const origJsonPeak = res.json.bind(res);
    /**
     * 응답이 카테고리별 전체 보드(수백 행)를 포함해 평균 300KB대 — gzip 미적용 상태로 매 요청
     * 원문 그대로 전송되어 네트워크 비용의 대부분을 차지함(실측: 310KB→gzip 56KB, 약 82% 절감).
     * byCategory/entries는 분포 차트·클럽 랭킹 등 여러 화면이 전체 행을 그대로 소비하므로
     * 응답 자체를 줄이는 대신, 전송 단계에서만 압축한다(클라이언트 fetch()는 gzip을 자동 해제).
     */
    res.json = (payload) => {
      if (payload && typeof payload === "object" && payload.success && !payload.readBackend) {
        const fbReadLegacy = rankingReadConfig.safeIsFirebaseRankingReadAllowed();
        payload.readBackend = fbReadLegacy ? "firebase" : "supabase";
        payload.readSource = payload.readBackend;
      }
      if (payload && typeof payload === "object" && (payload.byCategory || payload.entries || payload.ranking)) {
        filterWithdrawnUsersFromRankingPayload(payload);
      }
      const acceptEncoding = String(req.headers["accept-encoding"] || "");
      if (acceptEncoding.indexOf("gzip") === -1) {
        return origJsonPeak(payload);
      }
      try {
        const jsonStr = JSON.stringify(payload);
        if (jsonStr.length < 2048) {
          return origJsonPeak(payload);
        }
        const gzipped = zlib.gzipSync(Buffer.from(jsonStr, "utf8"));
        res.set("Content-Type", "application/json; charset=utf-8");
        res.set("Content-Encoding", "gzip");
        res.set("Vary", "Accept-Encoding, Origin");
        return res.send(gzipped);
      } catch (eGzip) {
        console.warn("[getPeakPowerRanking] gzip 압축 실패, 원문 전송:", eGzip && eGzip.message);
        return origJsonPeak(payload);
      }
    };
    try {
    let period = req.query.period || "monthly";
    if (period === "yearly") period = "monthly";
    const durationType = req.query.duration || "5min";
    const gender = req.query.gender || "all";
    const uid = req.query.uid || null;
    const year = req.query.year ? parseInt(req.query.year, 10) : new Date().getFullYear();
    const month = req.query.month ? parseInt(req.query.month, 10) : new Date().getMonth() + 1;

    const db = admin.firestore();
    /** 집계/캐시 행은 스냅샷 시점의 is_private일 수 있음 → 응답 직전 users 기준 비공개·프로필 URL 보강 */
    const finalizeRankingProfileUrls = async (payload) => {
      if (!payload || !payload.byCategory) return;
      if (
        payload.readSource === "supabase" ||
        payload.readBackend === "supabase" ||
        payload.supabaseReadBlockedFirebaseFallback === true
      ) {
        // Supabase 읽기: Firestore→Supabase 비공개 동기화 지연/누락 대비.
        // 보드 전 행 조회(고비용) 대신 "비공개 사용자 집합"(소수·인메모리 캐시)만으로 비공개를 강제한다.
        // 프로필 이미지 URL은 Supabase 값을 신뢰(추가 조회 없음).
        await applyRankingBoardPrivacyOverlay(db, payload.byCategory, payload.entries);
        return;
      }
      // Firebase 읽기(폴백/레거시): 스냅샷 기반이라 users 기준으로 비공개·이름·프로필 URL을 보강.
      await hydrateRankingBoardPrivacyFromUsers(db, payload.byCategory, payload.entries);
      await hydrateRankingBoardProfileImages(db, payload.byCategory, payload.entries);
    };

    /* 비용 절감 4단계: 실시간 보드는 계산 전에 Supabase 변경 신호(live epoch)를 잡아 스냅샷 키로 쓴다 */
    const liveEpochPre = await rankingBoardSnapshots.captureLiveEpochForQuery(req.query || {});
    const rankingReadRoute = await rankingReadConfig.shouldReadRankingFromSupabase(admin, uid);
    const supabasePeakPayload =
      await rankingReadRouter.tryBuildPeakPowerRankingFromSupabase(
        admin,
        req.query || {},
        {
          db,
          getWeekRangeSeoul,
          getRolling28DaysRangeSeoul,
          getRolling90DaysRangeSeoul,
          getRolling30DaysRangeSeoul,
          getMinHeptagonSnapshotAsOfSeoulYmd,
          RANKING_HEPTAGON_REBUILD_META_DOC,
          buildMotivationMessage,
          applyGroupRankingParticipationForViewer,
          hydratePeakRankMovementOnPayload,
        }
      );
    if (supabasePeakPayload) {
      await finalizeRankingProfileUrls(supabasePeakPayload);
      if (req.query.parity !== "1" && req.query.parity !== "true") {
        delete supabasePeakPayload.rankingParity;
      }
      /* 비용 절감 3단계: 배치 구간당 1회 공용 스냅샷 저장 → 이후 앱은 Supabase 에서 직접 읽음 */
      await rankingBoardSnapshots.maybeWriteRankingBoardSnapshot(
        req.query || {},
        supabasePeakPayload,
        filterWithdrawnUsersFromRankingPayload,
        liveEpochPre
      );
      return res.status(200).json(supabasePeakPayload);
    }

    if (rankingReadRoute.route === "supabase") {
      console.warn("[getPeakPowerRanking] Supabase read-only — Firebase ranking path skipped", {
        durationType,
        gender,
      });
      const buildPending =
        typeof rankingReadRouter.buildSupabaseRankingPendingPayload === "function"
          ? rankingReadRouter.buildSupabaseRankingPendingPayload.bind(rankingReadRouter)
          : null;
      const pendingOnly = buildPending
        ? buildPending(durationType, gender, "router_null", {
            getWeekRangeSeoul,
            getRolling28DaysRangeSeoul,
            getRolling30DaysRangeSeoul,
          })
        : {
            success: true,
            byCategory: rankingReadRouter.emptyPeakRankingByCategory
              ? rankingReadRouter.emptyPeakRankingByCategory()
              : {
                  Supremo: [],
                  Assoluto: [],
                  Bianco: [],
                  Rosa: [],
                  Infinito: [],
                  Leggenda: [],
                },
            entries: [],
            durationType,
            gender,
            pendingAggregate: true,
            readBackend: "supabase",
            readSource: "supabase",
            message: "Supabase 랭킹 집계 준비 중입니다.",
          };
      return res.status(200).json(pendingOnly);
    }

    if (!rankingReadConfig.safeIsFirebaseRankingReadAllowed()) {
      console.error("[getPeakPowerRanking] Firebase ranking read/aggregate disabled (Supabase cutover)");
      return res.status(200).json(
        rankingReadRouter.buildSupabaseRankingPendingPayload(durationType, gender, "firebase_read_disabled", {
          getWeekRangeSeoul,
          getRolling28DaysRangeSeoul,
          getRolling90DaysRangeSeoul,
          getRolling30DaysRangeSeoul,
        })
      );
    }

    const forceRankMv = req.query.rankMv === "1" || req.query.rankMv === "true";

    /** 주간 TSS 랭킹 탭: getWeeklyRanking·TOP10과 동일 readWeeklyTssRankingPayloadForHttp 경로 */
    if (durationType === "tss") {
      const { startStr, endStr } = getWeekRangeSeoul();
      const cacheKey = `peakRanking_weekly_tss_v2_${gender}_${startStr}_${endStr}`;
      const cacheRef = db.collection("cache").doc(cacheKey);

      if (!forceRankMv) {
        const tssHit = await readWeeklyTssRankingPayloadForHttp(db, startStr, endStr, gender);
        const outFromHit = await buildPeakTssRankingResponseFromHttpHit(
          db,
          tssHit,
          startStr,
          endStr,
          gender,
          uid
        );
        if (outFromHit) {
          await finalizeRankingProfileUrls(outFromHit);
          return res.status(200).json(outFromHit);
        }
      }

      if (!(await tryAcquireRankingHttpLiveRebuildLock(db, cacheKey))) {
        const waitHit = await readWeeklyTssRankingPayloadForHttp(db, startStr, endStr, gender);
        const outWait = await buildPeakTssRankingResponseFromHttpHit(
          db,
          waitHit,
          startStr,
          endStr,
          gender,
          uid
        );
        if (outWait) {
          await finalizeRankingProfileUrls(outWait);
          return res.status(200).json(outWait);
        }
        return res.status(200).json({
          success: true,
          byCategory: emptyPeakRankingByCategory(),
          startStr,
          endStr,
          period: "weekly",
          durationType: "tss",
          gender,
          pendingAggregate: true,
          message: "랭킹 집계 준비 중입니다. 잠시 후 다시 시도해주세요.",
        });
      }

      const usersSnapTss = await db.collection("users").get();
      const { entries, byCategory } = await getWeeklyTssRankingBoardEntries(
        db,
        startStr,
        endStr,
        gender,
        usersSnapTss
      );
      await applyPeakRankChanges(db, byCategory, `peak_tss_weekly_${gender}`);
      await writeRankingAggregatePayload(db, cacheKey, { byCategory, entries, startStr, endStr });
      await hydrateRankingBoardProfileImages(db, byCategory, entries);
      await cacheRef.set({
        byCategory,
        entries,
        startStr,
        endStr,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      let out = { success: true, byCategory, startStr, endStr, period: "weekly", durationType: "tss", gender };
      if (uid) {
        let current = null; let nextUser = null;
        for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
          const arr = byCategory[c] || [];
          const idx = arr.findIndex((e) => e.userId === uid);
          if (idx >= 0) {
            current = arr[idx];
            nextUser = idx > 0 ? arr[idx - 1] : null;
            break;
          }
        }
        if (current) {
          out.currentUser = current;
          out.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      const tssEntries = Array.isArray(entries) ? entries : byCategory.Supremo || [];
      await hydratePeakRankMovementOnPayload(db, byCategory, tssEntries, `peak_tss_weekly_${gender}`);
      out.byCategory = byCategory;
      if (!out.entries && Array.isArray(byCategory.Supremo)) {
        out.entries = byCategory.Supremo.slice();
      }
      await finalizeRankingProfileUrls(out);
      return res.status(200).json(out);
    }

    /** 개인: 최근 30일(서울) 라이딩 거리(km) 랭킹 */
    if (durationType === "personal_dist") {
      const { startStr, endStr } = getRolling30DaysRangeSeoul();
      const cacheKey = `peakRanking_personal_dist_30d_${gender}_${startStr}_${endStr}`;
      const aggPd = forceRankMv
        ? null
        : await tryLivePersonalDistPayloadFromSupabase(db, cacheKey, startStr, endStr, gender);
      if (aggPd && aggPd.byCategory) {
        let out = {
          success: true,
          byCategory: aggPd.byCategory,
          entries: Array.isArray(aggPd.entries) ? aggPd.entries : [],
          startStr,
          endStr,
          period: "rolling30",
          durationType: "personal_dist",
          gender,
          precomputed: true,
        };
        if (uid) {
          const cat = aggPd.byCategory;
          let current = null; let nextUser = null;
          for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
            const arr = cat?.[c] || [];
            const idx = arr.findIndex((e) => e.userId === uid);
            if (idx >= 0) {
              current = arr[idx];
              nextUser = idx > 0 ? arr[idx - 1] : null;
              break;
            }
          }
          if (current) {
            out.currentUser = current;
            out.motivationMessage = buildMotivationMessage(current, nextUser);
          }
        }
        const pdAggEntries = Array.isArray(aggPd.entries) ? aggPd.entries : out.byCategory.Supremo;
        await hydratePeakRankMovementOnPayload(
          db,
          out.byCategory,
          pdAggEntries,
          `peak_personal_dist_rolling30_${gender}`
        );
        if (!out.entries && Array.isArray(out.byCategory.Supremo)) {
          out.entries = out.byCategory.Supremo.slice();
        }
        await finalizeRankingProfileUrls(out);
        return res.status(200).json(out);
      }
      const cacheRef = db.collection("cache").doc(cacheKey);
      const cacheSnap = forceRankMv ? null : await cacheRef.get();
      const nowMs = Date.now();
      if (cacheSnap && cacheSnap.exists) {
        const data = cacheSnap.data();
        const updatedAt = data.updatedAt && (data.updatedAt.toMillis ? data.updatedAt.toMillis() : data.updatedAt);
        if (updatedAt && nowMs - updatedAt < PEAK_RANKING_CACHE_TTL_MS) {
          const out = {
            success: true,
            byCategory: data.byCategory,
            entries: Array.isArray(data.entries) ? data.entries : [],
            startStr,
            endStr,
            period: "rolling30",
            durationType: "personal_dist",
            gender,
            cached: true,
          };
          if (uid) {
            let current = null; let nextUser = null;
            const cat = data.byCategory;
            for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
              const arr = cat?.[c] || [];
              const idx = arr.findIndex((e) => e.userId === uid);
              if (idx >= 0) {
                current = arr[idx];
                nextUser = idx > 0 ? arr[idx - 1] : null;
                break;
              }
            }
            if (current) {
              out.currentUser = current;
              out.motivationMessage = buildMotivationMessage(current, nextUser);
            }
          }
          const pdCacheEntries = out.entries.length ? out.entries : (out.byCategory.Supremo || []);
          await hydratePeakRankMovementOnPayload(
            db,
            out.byCategory,
            pdCacheEntries,
            `peak_personal_dist_rolling30_${gender}`
          );
          if (!out.entries.length && Array.isArray(out.byCategory.Supremo)) {
            out.entries = out.byCategory.Supremo.slice();
          }
          await finalizeRankingProfileUrls(out);
          return res.status(200).json(out);
        }
      }

      const distFallback = await tryPeakRankingHttpStaleOrPending(db, cacheKey);
      if (distFallback && distFallback.payload && rankingBoardPayloadHasRows(distFallback.payload)) {
        const { entries: distEnt, byCategory: distCat } = distFallback.payload;
        const outDist = {
          success: true,
          byCategory: distCat,
          entries: Array.isArray(distEnt) ? distEnt : [],
          startStr,
          endStr,
          period: "rolling30",
          durationType: "personal_dist",
          gender,
          precomputed: !!distFallback.precomputed,
          staleAggregate: !!distFallback.staleAggregate,
        };
        if (distFallback.dataThroughEndStr && distFallback.dataThroughEndStr !== endStr) {
          outDist.dataThroughEndStr = distFallback.dataThroughEndStr;
        }
        if (uid) {
          let current = null;
          let nextUser = null;
          for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
            const arr = distCat[c] || [];
            const idx = arr.findIndex((e) => e.userId === uid);
            if (idx >= 0) {
              current = arr[idx];
              nextUser = idx > 0 ? arr[idx - 1] : null;
              break;
            }
          }
          if (current) {
            outDist.currentUser = current;
            outDist.motivationMessage = buildMotivationMessage(current, nextUser);
          }
        }
        const pdFbEntries = outDist.entries.length ? outDist.entries : outDist.byCategory.Supremo;
        await hydratePeakRankMovementOnPayload(
          db,
          outDist.byCategory,
          pdFbEntries,
          `peak_personal_dist_rolling30_${gender}`
        );
        if (!outDist.entries.length && Array.isArray(outDist.byCategory.Supremo)) {
          outDist.entries = outDist.byCategory.Supremo.slice();
        }
        await finalizeRankingProfileUrls(outDist);
        return res.status(200).json(outDist);
      }

      const { entries, byCategory } = await getRolling30dDistanceRankingBoardEntries(db, startStr, endStr, gender);
      await applyPeakRankChanges(db, byCategory, `peak_personal_dist_rolling30_${gender}`);
      await writeRankingAggregatePayload(db, cacheKey, { byCategory, entries, startStr, endStr });
      await hydrateRankingBoardProfileImages(db, byCategory, entries);
      await cacheRef.set({
        byCategory,
        entries,
        startStr,
        endStr,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      const out = { success: true, byCategory, entries, startStr, endStr, period: "rolling30", durationType: "personal_dist", gender };
      if (uid) {
        let current = null; let nextUser = null;
        for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
          const arr = byCategory[c] || [];
          const idx = arr.findIndex((e) => e.userId === uid);
          if (idx >= 0) {
            current = arr[idx];
            nextUser = idx > 0 ? arr[idx - 1] : null;
            break;
          }
        }
        if (current) {
          out.currentUser = current;
          out.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      await finalizeRankingProfileUrls(out);
      return res.status(200).json(out);
    }

    /** 개인: 최근 90일 1시간 항속능력(km/h) 랭킹 */
    if (durationType === "personal_speed") {
      const { startStr, endStr } = getRolling90DaysRangeSeoul();
      const cacheKey = personalSpeedAggregateCacheKey(gender, startStr, endStr);

      async function buildPersonalSpeedOutFromPack(pack, meta) {
        const byCategory = pack.byCategory;
        const entries = Array.isArray(pack.entries) ? pack.entries : (byCategory.Supremo || []).slice();
        const outStart = pack.startStr || startStr;
        const outEnd = pack.endStr || endStr;
        let out = {
          success: true,
          byCategory,
          entries,
          startStr: outStart,
          endStr: outEnd,
          period: rankingDayRollup.PERSONAL_SPEED_PERIOD_ROLLING,
          durationType: "personal_speed",
          gender,
          personalSpeedLogicVersion: rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION,
          ...(meta || {}),
        };
        if (uid) {
          let current = null;
          let nextUser = null;
          for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
            const arr = byCategory?.[c] || [];
            const idx = arr.findIndex((e) => e.userId === uid);
            if (idx >= 0) {
              current = arr[idx];
              nextUser = idx > 0 ? arr[idx - 1] : null;
              break;
            }
          }
          if (current) {
            out.currentUser = current;
            out.motivationMessage = buildMotivationMessage(current, nextUser);
          }
        }
        const psEntries = entries.length ? entries : (byCategory.Supremo || []);
        const fastPrecomputed = meta && meta.fastPrecomputed === true;
        if (!forceRankMv && !fastPrecomputed) {
          await hydratePeakRankMovementOnPayload(
            db,
            out.byCategory,
            psEntries,
            personalSpeedRankHistoryKey(gender)
          );
        }
        if (!out.entries.length && Array.isArray(out.byCategory.Supremo)) {
          out.entries = out.byCategory.Supremo.slice();
        }
        if (uid && !forceRankMv && !fastPrecomputed) {
          await patchPersonalSpeedViewerFromDashboardRoute(db, out, uid, outStart, outEnd);
        }
        await finalizeRankingProfileUrls(out);
        return out;
      }

      const cacheRef = db.collection("cache").doc(cacheKey);

      if (!forceRankMv) {
        const aggVersionProbe = await readRankingAggregatePayloadAllowStale(
          db,
          cacheKey,
          PERSONAL_SPEED_STALE_AGG_MS
        );
        if (aggVersionProbe && !personalSpeedAggregateLogicOk(aggVersionProbe)) {
          console.warn(
            "[getPeakPowerRanking personal_speed] 구버전 집계 — HTTP에서 삭제·전체 재집계 생략(23:00 배치 대기)",
            cacheKey
          );
        }
      }

      /**
       * 사전집계 hit: 23:00·수동 집계 pack(dashboardLogRouteEnriched)은 즉시 반환.
       * 구버전·미검증 pack만 enrich(전원 로그 재산출).
       */
      const tryReturnPrecomputed = async (aggPayload, meta) => {
        if (!aggPayload || !aggPayload.byCategory) return null;
        const fastTrust = personalSpeedPrecomputedTrustworthy(aggPayload);
        let working = aggPayload;
        if (!fastTrust) {
          try {
            working = await enrichPersonalSpeedPackFromLogs(
              db,
              JSON.parse(JSON.stringify(aggPayload)),
              startStr,
              endStr
            );
          } catch (eEnrichPs) {
            console.warn("[getPeakPowerRanking personal_speed] enrich failed:", eEnrichPs && eEnrichPs.message);
            working = aggPayload;
          }
        }
        const logicOk = personalSpeedAggregateLogicOk(working);
        const sanitized = sanitizePersonalSpeedRankingPack(
          fastTrust ? JSON.parse(JSON.stringify(working)) : working
        );
        if (!(sanitized.entries || []).length && !(sanitized.byCategory.Supremo || []).length) {
          return null;
        }
        sanitized.peakDataSource =
          working.peakDataSource || rankingDayRollup.PERSONAL_SPEED_PEAK_DATA_SOURCE;
        sanitized.personalSpeedLogicVersion =
          working.personalSpeedLogicVersion != null
            ? working.personalSpeedLogicVersion
            : rankingDayRollup.PERSONAL_SPEED_ROLLUP_LOGIC_VERSION;
        sanitized.dashboardLogRouteEnriched =
          fastTrust || working.dashboardLogRouteEnriched === true;
        if (!fastTrust) {
          await hydrateRankingBoardProfileImages(db, sanitized.byCategory, sanitized.entries);
        }
        const outMeta = {
          precomputed: true,
          dashboardLogRouteEnriched: sanitized.dashboardLogRouteEnriched === true,
          fastPrecomputed: fastTrust,
          peakDataSource: sanitized.peakDataSource,
          ...(meta || {}),
        };
        if (!logicOk) {
          outMeta.staleAggregate = true;
        }
        return res.status(200).json(
          await buildPersonalSpeedOutFromPack({ ...sanitized, startStr, endStr }, outMeta)
        );
      };

      if (!forceRankMv) {
        const aggFresh = await readRankingAggregatePayloadIfFresh(db, cacheKey);
        const freshOut = await tryReturnPrecomputed(aggFresh, { source: "ranking_aggregates_fresh" });
        if (freshOut) return freshOut;

        const aggStale = await readRankingAggregatePayloadAllowStale(db, cacheKey, PERSONAL_SPEED_STALE_AGG_MS);
        const staleOut = await tryReturnPrecomputed(aggStale, {
          source: "ranking_aggregates_stale",
          staleAggregate: true,
        });
        if (staleOut) return staleOut;

        const cacheSnap = await cacheRef.get();
        if (cacheSnap && cacheSnap.exists) {
          const data = cacheSnap.data() || {};
          const cacheOut = await tryReturnPrecomputed(data, { source: "cache_doc" });
          if (cacheOut) return cacheOut;
        }
      }

      /** 2) 사전집계 miss: 전일 키·rollup CG·월간 60분 임시 → pending */
      async function tryPersonalSpeedHttpFallbackBoard() {
        const psFallback = await tryPeakRankingHttpStaleOrPending(db, cacheKey);
        if (psFallback && psFallback.payload) {
          const psStaleOut = await tryReturnPrecomputed(psFallback.payload, {
            source: "ranking_aggregates_stale_rollover",
            staleAggregate: true,
          });
          if (psStaleOut) return psStaleOut;
        }
        const psAnyStale = await readRankingAggregatePayloadAllowStale(
          db,
          cacheKey,
          PERSONAL_SPEED_STALE_AGG_MS
        );
        const psAnyOut = await tryReturnPrecomputed(psAnyStale, {
          source: "ranking_aggregates_any_stale",
          staleAggregate: true,
        });
        if (psAnyOut) return psAnyOut;

        const rollupLockKey = `http_ps_rollup_${cacheKey}`;
        if (await tryAcquireRankingHttpLiveRebuildLock(db, rollupLockKey)) {
          const boardFromRollup = await getPersonalSpeedRankingBoardFromRollupsCG(
            db,
            startStr,
            endStr,
            gender
          );
          if (boardFromRollup && rankingBoardPayloadHasRows(boardFromRollup)) {
            boardFromRollup.dashboardLogRouteEnriched = true;
            const psPayload = await persistPersonalSpeedRankingPack(
              db,
              cacheKey,
              boardFromRollup,
              startStr,
              endStr
            );
            const rollupOut = await tryReturnPrecomputed(psPayload, {
              precomputed: true,
              rebuiltOnDemand: true,
              fromUserRollups: true,
              source: "rollup_collection_group",
            });
            if (rollupOut) return rollupOut;
          }
        }
        return null;
      }

      if (!ALLOW_RANKING_HTTP_LIVE_REBUILD) {
        const fallbackOut = await tryPersonalSpeedHttpFallbackBoard();
        if (fallbackOut) return fallbackOut;

        const emptyBoard = emptyPeakRankingByCategory();
        return res.status(200).json(
          await buildPersonalSpeedOutFromPack(
            { byCategory: emptyBoard, entries: [], startStr, endStr },
            {
              pendingAggregate: true,
              message: "랭킹 집계 준비 중입니다. 잠시 후 다시 시도해주세요.",
            }
          )
        );
      }
      const fallbackBeforeLive = await tryPersonalSpeedHttpFallbackBoard();
      if (fallbackBeforeLive) return fallbackBeforeLive;
      const usersSnapPs = await db.collection("users").get();
      const boardLive = await getPersonalSpeedRankingBoardEntriesFromRollups(
        db,
        startStr,
        endStr,
        gender,
        usersSnapPs,
        {
          logBatchSize: 25,
          syncRollups: true,
        }
      );
      await applyPeakRankChanges(db, boardLive.byCategory, personalSpeedRankHistoryKey(gender));
      boardLive.dashboardLogRouteEnriched = true;
      const psPayload = await persistPersonalSpeedRankingPack(db, cacheKey, boardLive, startStr, endStr);
      const liveEnrichedOut = await tryReturnPrecomputed(psPayload, {
        rebuiltOnDemand: true,
        fromUserRollups: true,
        source: "live_rollup_build",
      });
      if (liveEnrichedOut) return liveEnrichedOut;
      const emptyBoard = emptyPeakRankingByCategory();
      return res.status(200).json(
        await buildPersonalSpeedOutFromPack(
          { byCategory: emptyBoard, entries: [], startStr, endStr },
          { pendingAggregate: true }
        )
      );
    }

    /** 그룹: 방장별 최근 30일 오픈 라이딩 합산(일정당 참가자 당일 라이딩 거리 합) */
    if (durationType === "group_dist") {
      const { startStr, endStr } = getRolling30DaysRangeSeoul();
      const fgGroup = gender === "M" || gender === "F" ? gender : "all";
      const cacheKey = `peakRanking_group_dist_30d_${fgGroup}_${startStr}_${endStr}`;
      const groupRankHistoryKey = `peak_group_dist_rolling30_${fgGroup}`;
      const aggG = forceRankMv ? null : await readRankingAggregatePayloadIfFresh(db, cacheKey);
      if (aggG && aggG.byCategory) {
        const byCategory = JSON.parse(JSON.stringify(aggG.byCategory));
        const entries = JSON.parse(JSON.stringify(Array.isArray(aggG.entries) ? aggG.entries : []));
        await applyGroupRankingParticipationForViewer(db, byCategory, entries, startStr, endStr, uid);
        const arrAll = byCategory?.Supremo || [];
        const out = {
          success: true,
          byCategory,
          entries,
          startStr,
          endStr,
          period: "rolling30",
          durationType: "group_dist",
          gender: fgGroup,
          precomputed: true,
        };
        if (uid) {
          const participated = arrAll.filter((e) => e.currentUserParticipated || e.userId === uid);
          let current = null;
          if (participated.length) {
            current = participated.reduce((best, e) => (!best || e.rank < best.rank ? e : best));
          }
          let nextUser = null;
          if (current && current.rank > 1) {
            nextUser = arrAll.find((e) => e.rank === current.rank - 1) || null;
          }
          if (current) {
            out.currentUser = current;
            out.motivationMessage = buildMotivationMessage(current, nextUser);
          }
        }
        const gdAggEntries = Array.isArray(out.entries) ? out.entries : out.byCategory.Supremo || [];
        await hydratePeakRankMovementOnPayload(db, out.byCategory, gdAggEntries, groupRankHistoryKey);
        if (!out.entries && Array.isArray(out.byCategory.Supremo)) {
          out.entries = out.byCategory.Supremo.slice();
        }
        await finalizeRankingProfileUrls(out);
        return res.status(200).json(out);
      }
      const cacheRef = db.collection("cache").doc(cacheKey);
      const cacheSnap = forceRankMv ? null : await cacheRef.get();
      const nowMs = Date.now();
      if (cacheSnap && cacheSnap.exists) {
        const data = cacheSnap.data();
        const updatedAt = data.updatedAt && (data.updatedAt.toMillis ? data.updatedAt.toMillis() : data.updatedAt);
        if (updatedAt && nowMs - updatedAt < PEAK_RANKING_CACHE_TTL_MS) {
          const byCategory = JSON.parse(JSON.stringify(data.byCategory || {}));
          const entries = JSON.parse(JSON.stringify(Array.isArray(data.entries) ? data.entries : []));
          await applyGroupRankingParticipationForViewer(db, byCategory, entries, startStr, endStr, uid);
          const arrAll = byCategory?.Supremo || [];
          const out = {
            success: true,
            byCategory,
            entries,
            startStr,
            endStr,
            period: "rolling30",
            durationType: "group_dist",
            gender: fgGroup,
            cached: true,
          };
          if (uid) {
            const participated = arrAll.filter((e) => e.currentUserParticipated || e.userId === uid);
            let current = null;
            if (participated.length) {
              current = participated.reduce((best, e) => (!best || e.rank < best.rank ? e : best));
            }
            let nextUser = null;
            if (current && current.rank > 1) {
              nextUser = arrAll.find((e) => e.rank === current.rank - 1) || null;
            }
            if (current) {
              out.currentUser = current;
              out.motivationMessage = buildMotivationMessage(current, nextUser);
            }
          }
          const gdCacheEntries = entries.length ? entries : out.byCategory.Supremo || [];
          await hydratePeakRankMovementOnPayload(db, out.byCategory, gdCacheEntries, groupRankHistoryKey);
          if (!out.entries.length && Array.isArray(out.byCategory.Supremo)) {
            out.entries = out.byCategory.Supremo.slice();
          }
          await finalizeRankingProfileUrls(out);
          return res.status(200).json(out);
        }
      }

      const { entries, byCategory } = await getRolling30dGroupDistanceByHostEntries(
        db,
        startStr,
        endStr,
        null,
        fgGroup
      );
      const byCategoryAgg = JSON.parse(JSON.stringify(byCategory));
      const entriesAgg = JSON.parse(JSON.stringify(entries));
      await applyGroupRankingParticipationForViewer(db, byCategoryAgg, entriesAgg, startStr, endStr, null);
      await writeRankingAggregatePayload(db, cacheKey, {
        byCategory: byCategoryAgg,
        entries: entriesAgg,
        startStr,
        endStr,
        gender: fgGroup,
      });
      await hydrateRankingBoardProfileImages(db, byCategory, entries);
      await cacheRef.set({
        byCategory,
        entries,
        startStr,
        endStr,
        gender: fgGroup,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      const byCatOut = JSON.parse(JSON.stringify(byCategory));
      const entriesOut = JSON.parse(JSON.stringify(entries));
      await applyGroupRankingParticipationForViewer(db, byCatOut, entriesOut, startStr, endStr, uid);
      await applyPeakRankChanges(db, byCatOut, groupRankHistoryKey);
      const out = {
        success: true,
        byCategory: byCatOut,
        entries: entriesOut,
        startStr,
        endStr,
        period: "rolling30",
        durationType: "group_dist",
        gender: fgGroup,
        precomputed: false,
      };
      if (uid) {
        const arrAll = byCatOut.Supremo || [];
        const participated = arrAll.filter((e) => e.currentUserParticipated || e.userId === uid);
        let current = null;
        if (participated.length) {
          current = participated.reduce((best, e) => (!best || e.rank < best.rank ? e : best));
        }
        let nextUser = null;
        if (current && current.rank > 1) {
          nextUser = arrAll.find((e) => e.rank === current.rank - 1) || null;
        }
        if (current) {
          out.currentUser = current;
          out.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      await finalizeRankingProfileUrls(out);
      return res.status(200).json(out);
    }

    /** GC: 헵타곤 7축 — `heptagon_cohort_ranks` 스냅샷(03:20 KST). 피크 보드는 02:50·23:00 TSS 마스터. */
    if (durationType === "gc") {
      const monthKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" }).slice(0, 7);
      const fg = gender === "M" || gender === "F" ? gender : "all";
      let byCategory;
      let entries;
      let snap;
      let heptagonMeta = null;
      try {
        const metaSnap = await db.collection("ranking_meta").doc(RANKING_HEPTAGON_REBUILD_META_DOC).get();
        if (metaSnap.exists) heptagonMeta = metaSnap.data() || null;
      } catch (_eHm) {}
      try {
        snap = await buildStelvioGcRankingPayload(db, monthKey, fg);
        byCategory = snap.byCategory;
        entries = snap.entries;
      } catch (eGc) {
        console.warn("[getPeakPowerRanking gc]", eGc && eGc.message ? eGc.message : eGc);
        return res.status(500).json({ success: false, error: "gc_ranking_failed" });
      }
      const rollingFallback = getRolling90DaysRangeSeoul();
      const minGcAsOf = getMinHeptagonSnapshotAsOfSeoulYmd();
      let gcAsOf = snap.snapshotAsOfSeoul ? String(snap.snapshotAsOfSeoul).trim().slice(0, 10) : "";
      let gcStaleVsMin = !!(gcAsOf && minGcAsOf && gcAsOf < minGcAsOf);
      if (!entries.length || gcStaleVsMin) {
        try {
          const live = await heptagonCohortRanks.buildLiveGcRankingPayload(db, fg, {
            getPeakPowerRankingEntries,
            getLeagueCategory,
            getRolling28DaysRangeSeoul: getRolling90DaysRangeSeoul,
            readRankingAggregatePayloadIfFresh,
            buildPeakPowerAllDurationsForRangeAllGendersOnePass,
          });
          if (live && live.byCategory) {
            if (entries.length) {
              const merged = heptagonCohortRanks.mergeGcRankingSnapshotWithLive(
                {
                  byCategory,
                  entries,
                  snapshotRangeStart: snap.snapshotRangeStart,
                  snapshotRangeEnd: snap.snapshotRangeEnd,
                  snapshotAsOfSeoul: gcAsOf,
                },
                live,
                fg
              );
              byCategory = merged.byCategory;
              entries = merged.entries;
            } else {
              byCategory = live.byCategory;
              entries = live.entries || (live.byCategory.Supremo || []).slice();
              if (live.startStr) snap.snapshotRangeStart = live.startStr;
              if (live.endStr) snap.snapshotRangeEnd = live.endStr;
            }
            gcAsOf = gcAsOf || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
            gcStaleVsMin = !!(gcAsOf && minGcAsOf && gcAsOf < minGcAsOf);
          }
        } catch (eLiveGc) {
          console.warn(
            "[getPeakPowerRanking gc] live fallback:",
            eLiveGc && eLiveGc.message ? eLiveGc.message : eLiveGc
          );
        }
      }
      const heptMetaDateKst =
        heptagonMeta && heptagonMeta.dateKst ? String(heptagonMeta.dateKst).trim().slice(0, 10) : "";
      const heptMetaComplete = heptagonMeta && String(heptagonMeta.status || "") === "complete";
      gcStaleVsMin = !!(gcAsOf && minGcAsOf && gcAsOf < minGcAsOf);
      /** 메타는 오늘 집계 완료인데 cohort asOf가 더 오래됨 → 배치 미반영·부분 실패 */
      const gcStaleVsMeta = !!(
        heptMetaComplete &&
        heptMetaDateKst &&
        gcAsOf &&
        heptMetaDateKst > gcAsOf
      );
      const out = {
        success: true,
        byCategory,
        entries,
        startStr: snap.snapshotRangeStart || rollingFallback.startStr,
        endStr: snap.snapshotRangeEnd || rollingFallback.endStr,
        period: "monthly",
        durationType: "gc",
        gender: fg,
        gcMonthKey: monthKey,
        gcSnapshotAsOf: gcAsOf || null,
        gcSnapshotDaily: true,
        gcMinSnapshotAsOf: minGcAsOf,
        gcSnapshotStale: gcStaleVsMin || gcStaleVsMeta,
        gcHeptagonRebuildDateKst: heptMetaDateKst || null,
        gcHeptagonRebuildStatus: heptagonMeta && heptagonMeta.status ? String(heptagonMeta.status) : null,
        gcHeptagonPeakSource: heptagonMeta && heptagonMeta.summary && heptagonMeta.summary.peakSource
          ? String(heptagonMeta.summary.peakSource)
          : null,
      };
      if (uid) {
        let current = null;
        let nextUser = null;
        for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
          const arr = byCategory[c] || [];
          const idx = arr.findIndex((e) => e && String(e.userId) === String(uid));
          if (idx >= 0) {
            current = arr[idx];
            nextUser = idx > 0 ? arr[idx - 1] : null;
            break;
          }
        }
        if (current) {
          out.currentUser = current;
          out.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      return res.status(200).json(out);
    }

    let startStr, endStr;
    if (period === "rolling28" || period === "rolling28d" || period === "rolling90" || period === "rolling90d" || period === "rolling6m" || period === "rolling183" || period === "rolling30" || period === "monthly") {
      const r = getRolling90DaysRangeSeoul();
      startStr = r.startStr;
      endStr = r.endStr;
    } else {
      const r = getMonthRangeSeoul(year, month);
      startStr = r.startStr;
      endStr = r.endStr;
    }

    const cacheKey = `peakRanking_v2_${period}_${durationType}_${gender}_${startStr}_${endStr}`;
    /**
     * Max·구간 피크 탭: 사전 집계/메모리 캐시 응답에도 `peak_rank_history` 기준 등락을 매 요청 보강.
     * (집계 문서가 옛날 포맷이거나 필드 누락이어도 GC 탭과 동일하게 UI에 반영되도록)
     */
    async function hydratePeakPowerRankMovementIfNeeded(payload) {
      if (!payload || !payload.byCategory || !DURATION_FIELDS[durationType]) return;
      await hydratePeakRankMovementOnPayload(
        db,
        payload.byCategory,
        payload.entries,
        `peak_${durationType}_${period}_${gender}`
      );
    }
    const aggPeak =
      forceRankMv ? null : await readRankingAggregatePayloadIfFresh(db, cacheKey);
    if (aggPeak && aggPeak.byCategory) {
      let out = {
        success: true,
        byCategory: aggPeak.byCategory,
        startStr,
        endStr,
        period,
        durationType,
        gender,
        precomputed: true,
      };
      if (aggPeak.cohortAvgHrBpm != null && !isNaN(Number(aggPeak.cohortAvgHrBpm))) {
        out.cohortAvgHrBpm = Number(aggPeak.cohortAvgHrBpm);
      }
      await hydratePeakPowerRankMovementIfNeeded(out);
      if (uid) {
        const cat = aggPeak.byCategory;
        let current = null, nextUser = null;
        for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
          const arr = cat?.[c] || [];
          const idx = arr.findIndex((e) => e.userId === uid);
          if (idx >= 0) {
            current = arr[idx];
            nextUser = idx > 0 ? arr[idx - 1] : null;
            break;
          }
        }
        if (current) {
          out.currentUser = current;
          out.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      await finalizeRankingProfileUrls(out);
      if (Array.isArray(out.byCategory.Supremo)) {
        out.entries = out.byCategory.Supremo.slice();
      }
      return res.status(200).json(out);
    }
    const cacheRef = db.collection("cache").doc(cacheKey);
    const cacheSnap = forceRankMv ? null : await cacheRef.get();
    const nowMs = Date.now();
    if (cacheSnap && cacheSnap.exists) {
      const data = cacheSnap.data();
      const updatedAt = data.updatedAt && (data.updatedAt.toMillis ? data.updatedAt.toMillis() : data.updatedAt);
      if (updatedAt && nowMs - updatedAt < PEAK_RANKING_CACHE_TTL_MS) {
        let out = { success: true, byCategory: data.byCategory, startStr, endStr, period, durationType, gender, cached: true };
        if (data.cohortAvgHrBpm != null && !isNaN(Number(data.cohortAvgHrBpm))) {
          out.cohortAvgHrBpm = Number(data.cohortAvgHrBpm);
        }
        await hydratePeakPowerRankMovementIfNeeded(out);
        if (uid) {
          const cat = data.byCategory;
          let current = null, nextUser = null;
          for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
            const arr = cat?.[c] || [];
            const idx = arr.findIndex((e) => e.userId === uid);
            if (idx >= 0) {
              current = arr[idx];
              nextUser = idx > 0 ? arr[idx - 1] : null;
              break;
            }
          }
          if (current) {
            out.currentUser = current;
            out.motivationMessage = buildMotivationMessage(current, nextUser);
          }
        }
        await finalizeRankingProfileUrls(out);
        if (Array.isArray(out.byCategory.Supremo)) {
          out.entries = out.byCategory.Supremo.slice();
        }
        return res.status(200).json(out);
      }
    }

    const peakFallback = await tryPeakRankingHttpStaleOrPending(db, cacheKey);
    if (peakFallback && peakFallback.payload && rankingBoardPayloadHasRows(peakFallback.payload)) {
      const { entries: peakEnt, byCategory: peakCat, cohortAvgHrBpm: peakCohortHr } = peakFallback.payload;
      let outPeak = {
        success: true,
        byCategory: peakCat,
        startStr,
        endStr,
        period,
        durationType,
        gender,
        precomputed: !!peakFallback.precomputed,
        staleAggregate: !!peakFallback.staleAggregate,
      };
      if (peakFallback.dataThroughEndStr && peakFallback.dataThroughEndStr !== endStr) {
        outPeak.dataThroughEndStr = peakFallback.dataThroughEndStr;
      }
      if (peakCohortHr != null && !isNaN(Number(peakCohortHr))) {
        outPeak.cohortAvgHrBpm = Number(peakCohortHr);
      }
      if (uid) {
        let current = null;
        let nextUser = null;
        for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
          const arr = peakCat[c] || [];
          const idx = arr.findIndex((e) => e.userId === uid);
          if (idx >= 0) {
            current = arr[idx];
            nextUser = idx > 0 ? arr[idx - 1] : null;
            break;
          }
        }
        if (current) {
          outPeak.currentUser = current;
          outPeak.motivationMessage = buildMotivationMessage(current, nextUser);
        }
      }
      await hydratePeakPowerRankMovementIfNeeded(outPeak);
      await finalizeRankingProfileUrls(outPeak);
      if (Array.isArray(outPeak.byCategory.Supremo)) {
        outPeak.entries = Array.isArray(peakEnt) ? peakEnt : outPeak.byCategory.Supremo.slice();
      }
      return res.status(200).json(outPeak);
    }

    if (!(await tryAcquireRankingHttpLiveRebuildLock(db, cacheKey))) {
      const retryFb = await tryPeakRankingHttpStaleOrPending(db, cacheKey);
      if (retryFb && retryFb.payload && rankingBoardPayloadHasRows(retryFb.payload)) {
        const { entries: peakEnt2, byCategory: peakCat2 } = retryFb.payload;
        let outRetry = {
          success: true,
          byCategory: peakCat2,
          startStr,
          endStr,
          period,
          durationType,
          gender,
          precomputed: true,
          staleAggregate: true,
        };
        if (Array.isArray(outRetry.byCategory.Supremo)) {
          outRetry.entries = Array.isArray(peakEnt2) ? peakEnt2 : outRetry.byCategory.Supremo.slice();
        }
        await finalizeRankingProfileUrls(outRetry);
        return res.status(200).json(outRetry);
      }
    }

    const { entries, byCategory } = await getPeakPowerRankingEntries(db, startStr, endStr, durationType, gender);
    await applyPeakRankChanges(db, byCategory, `peak_${durationType}_${period}_${gender}`);
    let cohortAvgHrBpm = null;
    if (
      (period === "rolling30" ||
        period === "monthly" ||
        period === "rolling28" ||
        period === "rolling28d" ||
        period === "rolling90" ||
        period === "rolling90d" ||
        period === "rolling6m" ||
        period === "rolling183") &&
      DURATION_HR_FIELDS[durationType]
    ) {
      cohortAvgHrBpm = await getCohortAvgPeakHrBpm(db, startStr, endStr, durationType, gender);
    }
    await writeRankingAggregatePayload(db, cacheKey, {
      byCategory,
      entries,
      startStr,
      endStr,
      cohortAvgHrBpm: cohortAvgHrBpm != null ? cohortAvgHrBpm : null,
    });
    await hydrateRankingBoardProfileImages(db, byCategory, entries);
    await cacheRef.set({
      byCategory,
      entries,
      startStr,
      endStr,
      cohortAvgHrBpm: cohortAvgHrBpm != null ? cohortAvgHrBpm : null,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    let out = { success: true, byCategory, startStr, endStr, period, durationType, gender, cohortAvgHrBpm };
    if (uid) {
      let current = null, nextUser = null;
      for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
        const arr = byCategory[c] || [];
        const idx = arr.findIndex((e) => e.userId === uid);
        if (idx >= 0) {
          current = arr[idx];
          nextUser = idx > 0 ? arr[idx - 1] : null;
          break;
        }
      }
      if (current) {
        out.currentUser = current;
        out.motivationMessage = buildMotivationMessage(current, nextUser);
      }
    }
    if (Array.isArray(byCategory.Supremo)) {
      out.entries = byCategory.Supremo.slice();
    }
    await finalizeRankingProfileUrls(out);
    res.status(200).json(out);
    } catch (errPeak) {
      console.error("[getPeakPowerRanking] unhandled", errPeak && errPeak.stack ? errPeak.stack : errPeak);
      res.set("Access-Control-Allow-Origin", "*");
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          error: "peak_ranking_internal",
          message: errPeak && errPeak.message ? String(errPeak.message) : String(errPeak),
        });
      }
    }
  }
);

const DURATION_LABELS = {
  "1min": "1분",
  "5min": "5분",
  "10min": "10분",
  "20min": "20분",
  "40min": "40분",
  "60min": "60분",
  max: "Max",
};

/** 추월하기 분석 API: 바로 앞 순위자와 TSS·W/kg 비교, 목표 파워(W) 향상치 산출 */
exports.getOvertakeAnalysis = onRequest(
  { cors: true, timeoutSeconds: 120 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const uid = req.query.uid || req.body?.uid || null;
    let period = req.query.period || req.body?.period || "monthly";
    if (period === "yearly") period = "monthly";
    const gender = req.query.gender || req.body?.gender || "all";

    if (!uid) {
      return res.status(400).json({ success: false, error: "uid 필수" });
    }

    const year = req.query.year ? parseInt(req.query.year, 10) : new Date().getFullYear();
    const month = req.query.month ? parseInt(req.query.month, 10) : new Date().getMonth() + 1;
    const r90 = getRolling90DaysRangeSeoul();
    const startStr = r90.startStr;
    const endStr = r90.endStr;

    const db = admin.firestore();
    const todayStr = req.query.today || req.body?.today || null;
    const { startStr: week5StartStr, endStr: week5EndStr } = getWeek5RangeSeoul(todayStr);

    const results = [];
    const overtakePeriodKey = "monthly";

    for (const durationType of Object.keys(DURATION_FIELDS)) {
      const cacheKey = `peakRanking_v2_${overtakePeriodKey}_${durationType}_${gender}_${startStr}_${endStr}`;
      const aggOvertake = await readRankingAggregatePayloadAllowStale(db, cacheKey, RANKING_HTTP_STALE_FALLBACK_MS);
      const byCategory =
        aggOvertake && aggOvertake.byCategory ? aggOvertake.byCategory : emptyPeakRankingByCategory();
      if (!aggOvertake || !aggOvertake.byCategory) {
        console.warn("[getOvertakeAnalysis] 집계 miss — 빈 부문 반환(전체 users 스캔 생략)", cacheKey);
      }
      let current = null;
      let rival = null;
      for (const c of PEAK_RANKING_USER_LOOKUP_ORDER) {
        const arr = byCategory[c] || [];
        const idx = arr.findIndex((e) => e.userId === uid);
        if (idx >= 0) {
          current = arr[idx];
          rival = idx > 0 ? arr[idx - 1] : null;
          break;
        }
      }

      if (!current) {
        results.push({
          category: durationType,
          categoryLabel: DURATION_LABELS[durationType] || durationType,
          hasRival: false,
          myPower: 0,
          rivalPower: 0,
          myWkg: 0,
          rivalWkg: 0,
          myTSS: 0,
          rivalTSS: 0,
          tssDiff: 0,
          targetPowerIncrease: 0,
        });
        continue;
      }

      const myWeeklyTss = Math.round(await getWeeklyTssForUser(db, uid, week5StartStr, week5EndStr));
      const rivalWeeklyTss = rival ? Math.round(await getWeeklyTssForUser(db, rival.userId, week5StartStr, week5EndStr)) : 0;

      const myData = { ...current, weeklyTss: myWeeklyTss };
      const rivalData = rival ? { ...rival, weeklyTss: rivalWeeklyTss } : null;

      let metrics;
      if (rivalData) {
        metrics = computeOvertakeMetrics(myData, rivalData, current.weightKg);
      } else {
        const myPower = current.watts || 0;
        const myWkg = current.wkg || 0;
        const myTSS = myWeeklyTss;
        const targetPower3Pct = Math.ceil(myPower * 0.03);
        const targetPower = myPower + targetPower3Pct;
        const targetWkg3Pct = Math.round(myWkg * 1.03 * 100) / 100;
        const targetTSS3Pct = Math.ceil(myTSS * 1.03);
        const tssIncrease3Pct = targetTSS3Pct - myTSS;
        metrics = {
          myPower,
          rivalPower: 0,
          myWkg,
          rivalWkg: 0,
          myTSS,
          rivalTSS: 0,
          tssDiff: 0,
          targetPowerIncrease: targetPower3Pct,
          selfImprovement3Pct: true,
          targetPower,
          targetWkg3Pct,
          targetTSS3Pct,
          tssIncrease3Pct,
        };
      }

      results.push({
        category: durationType,
        categoryLabel: DURATION_LABELS[durationType] || durationType,
        hasRival: !!rival,
        rivalName: rival ? rival.name : null,
        ...metrics,
      });
    }

    res.status(200).json({
      success: true,
      period,
      startStr,
      endStr,
      week5TssRange: { startStr: week5StartStr, endStr: week5EndStr },
      items: results,
    });
  }
);

/** Phase 4-1: onUserLogWritten 비활성화 (기본). 롤백: ON_USER_LOG_WRITTEN_ENABLED=true 재배포.
 *  onIndoorLogCreatedReward(Phase 5)는 별도 트리거로 유지. */
const onUserLogWrittenHandler = async (change, context) => {
    const userId = context.params.userId;
    const logId = context.params.logId;
    if (!userId || !logId) return;
    const db = admin.firestore();
    const userSnap = await db.collection("users").doc(userId).get();
    if (!userSnap.exists) return;
    const userData = userSnap.data();

    const affectsRanking = rankingDayRollup.userLogWriteAffectsRankingAggregates(change);

    let bypassFirebaseIncrementalRollup = false;
    if (affectsRanking) {
      bypassFirebaseIncrementalRollup =
        await rankingReadConfig.shouldBypassFirebaseIncrementalRankingRollup(admin, userId);
    }

    if (affectsRanking && !bypassFirebaseIncrementalRollup) {
      try {
        await rankingDayRollup.reconcileRankingDayTotalsOnLogWrite(db, userId, userData, change);
      } catch (e) {
        console.warn("[onUserLogWritten] ranking_day_totals 버킹 실패:", userId, logId, e.message);
      }
    }

    const snap = change.after;
    if (!snap || !snap.exists) return;
    const logData = snap.data();

    await supabaseDualWriteServer.refreshDualRunFromRemoteConfig(admin, false);
    const skipFirebaseLogSideEffects =
      supabaseDualWriteServer.shouldSkipFirebaseLogSideEffects(userId);

    if (affectsRanking && isCyclingForMmp(logData)) {
      try {
        await supabaseDualWriteServer.runSecondaryAfterLogSave(
          admin,
          userId,
          logId,
          logData,
          { force: true }
        );
      } catch (e) {
        console.warn("[onUserLogWritten] Supabase rides 동기화 실패:", userId, logId, e.message);
      }
      if (!bypassFirebaseIncrementalRollup) {
        const activityDateYmd = rankingDayRollup.normalizeLogDateToSeoulYmd(logData.date);
        if (activityDateYmd) {
          try {
            await supabaseDualWriteServer.syncRankingDayBucketsToSupabaseForUser(
              db,
              userId,
              activityDateYmd,
              activityDateYmd,
              true
            );
          } catch (bucketErr) {
            console.warn(
              "[onUserLogWritten] daily_summary bucket parity:",
              userId,
              activityDateYmd,
              bucketErr && bucketErr.message ? bucketErr.message : bucketErr
            );
          }
        }
      }
    }

    if (affectsRanking && !skipFirebaseLogSideEffects) {
      try {
        await upsertYearlyPeakFromLog(db, userId, userData, logData, logId);
      } catch (e) {
        console.warn("[onUserLogWritten] upsertYearlyPeakFromLog 실패:", userId, logId, e.message);
      }
    }

    if (
      !skipFirebaseLogSideEffects &&
      isOpenRidingParticipantStravaSyncEnabled() &&
      affectsRanking &&
      String(logData.source || "").toLowerCase() === "strava" &&
      isCyclingForMmp(logData)
    ) {
      try {
        await syncOpenRidingParticipantDistanceByLog(db, userId, logData);
      } catch (e) {
        console.warn("[onUserLogWritten] syncOpenRidingParticipantDistanceByLog 실패:", userId, logId, e.message);
      }
    }
};

if (supabaseDualWriteServer.isOnUserLogWrittenEnabled()) {
  // Gen2(Cloud Run)로 전환 — App Engine(Gen1) 인프라 비용 제거 + 인스턴스 동시성으로 인스턴스 수↓.
  // 기존 핸들러는 Gen1 시그니처(change, context)를 유지하고, Gen2 event를 동일 형태로 매핑해 넘긴다.
  // (event.data 는 Change<DocumentSnapshot> 으로 .before/.after 가 Gen1과 동일하게 동작)
  exports.onUserLogWritten = onDocumentWritten(
    {
      document: "users/{userId}/logs/{logId}",
      timeoutSeconds: 120,
      secrets: ["SUPABASE_SERVICE_ROLE_KEY"],
    },
    (event) => {
      if (!event || !event.data) return null;
      return onUserLogWrittenHandler(event.data, { params: event.params || {} });
    }
  );
} else {
  console.log(
    "[index] Phase 4: onUserLogWritten export skipped — rollback: ON_USER_LOG_WRITTEN_ENABLED=true"
  );
}

/** 기존 로그에 사용자 현재 몸무게(weight) 일괄 적용. weight 필드가 없거나 사용자 몸무게로 갱신 */
exports.backfillWeightToLogs = onRequest(
  { cors: true, timeoutSeconds: 540 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const db = admin.firestore();
    const usersSnap = await db.collection("users").get();
    let processedUsers = 0;
    let updatedLogs = 0;
    for (const userDoc of usersSnap.docs) {
      const userId = userDoc.id;
      const userData = userDoc.data();
      const userWeight = Number(userData.weight ?? userData.weightKg ?? 0);
      if (userWeight <= 0) continue;
      processedUsers++;
      const logsSnap = await db.collection("users").doc(userId).collection("logs").get();
      let batch = db.batch();
      let batchCount = 0;
      for (const logDoc of logsSnap.docs) {
        batch.update(logDoc.ref, { weight: userWeight });
        batchCount++;
        updatedLogs++;
        if (batchCount >= 500) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
      if (batchCount > 0) await batch.commit();
    }
    res.status(200).json({ success: true, processedUsers, updatedLogs });
  }
);

/** yearly_peaks 재계산 (Run/Swim/Walk/TrailRun 제외). 기존 데이터 삭제 후 사이클링 로그만으로 재계산
 *  ?year=2026&secret=INTERNAL_SYNC_SECRET (year 없으면 현재 연도)
 *  ?all=1&secret=... → 2020~현재 연도 전체 실행 */
exports.migrateYearlyPeaksExcludeRunSwimWalk = onRequest(
  { cors: true, timeoutSeconds: 540 },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    res.set("Access-Control-Allow-Origin", "*");
    const secret = req.query.secret || req.body?.secret || "";
    if (secret !== INTERNAL_SYNC_SECRET) {
      return res.status(403).json({ success: false, error: "인증 필요" });
    }
    const runAll = req.query.all === "1" || req.query.all === "true";
    const currentYear = new Date().getFullYear();
    const years = runAll
      ? Array.from({ length: currentYear - 2020 + 1 }, (_, i) => 2020 + i)
      : [req.query.year ? parseInt(req.query.year, 10) : currentYear];
    if (!runAll && (isNaN(years[0]) || years[0] < 2020 || years[0] > 2100)) {
      return res.status(400).json({ success: false, error: "year 파라미터 필요 (2020~2100)" });
    }
    const db = admin.firestore();
    const usersSnap = await db.collection("users").get();
    const results = {};
    for (const year of years) {
      const { startStr, endStr } = getYearRangeSeoul(year);
      let usersUpdated = 0;
      let usersDeleted = 0;
      for (const userDoc of usersSnap.docs) {
        const userId = userDoc.id;
        const userData = userDoc.data();
        const rawWeight = Number(userData.weight ?? userData.weightKg ?? 0);
        if (rawWeight <= 0) continue;
        const weightKg = Math.max(rawWeight, 45);
        const logsSnap = await db.collection("users").doc(userId).collection("logs")
          .where("date", ">=", startStr)
          .where("date", "<=", endStr)
          .get();
        const cyclingLogs = logsSnap.docs.filter((d) => isCyclingForMmp(d.data()));
        const maxByField = {};
        let maxHr = 0;
        let maxHrDate = null;
        let contributingActivityType = null;
        for (const logDoc of cyclingLogs) {
          const d = logDoc.data();
          const logWeight = Number(d.weight || userData.weight || userData.weightKg || 0);
          const w = logWeight > 0 ? Math.max(logWeight, 45) : weightKg;
          for (const [durationType, field] of Object.entries(DURATION_FIELDS)) {
            const watts = Number(d[field]) || 0;
            if (watts <= 0) continue;
            if (!validatePeakPowerRecord(durationType, watts, w)) continue;
            const prev = maxByField[field] || 0;
            if (watts > prev) {
              maxByField[field] = watts;
              contributingActivityType = d.activity_type ?? (String(d.source || "").toLowerCase() === "strava" ? "Unknown" : "Stelvio");
            }
          }
          const hr = Number(d.max_hr_5sec ?? d.max_hr ?? d.max_heartrate) || 0;
          if (hr > maxHr) {
            maxHr = hr;
            maxHrDate = (d.date && String(d.date).trim()) || null;
          }
        }
        const yearlyRef = db.collection("users").doc(userId).collection("yearly_peaks").doc(String(year));
        if (Object.keys(maxByField).length === 0 && maxHr <= 0) {
          await yearlyRef.delete();
          usersDeleted++;
          continue;
        }
        const merged = { year, weight_kg: weightKg, updated_at: admin.firestore.FieldValue.serverTimestamp(), activity_type: contributingActivityType ?? null };
        for (const [field, watts] of Object.entries(maxByField)) {
          merged[field] = watts;
          merged[field.replace("_watts", "_wkg")] = Math.round((watts / weightKg) * 100) / 100;
        }
        if (maxHr > 0) {
          merged.max_hr = maxHr;
          if (maxHrDate) merged.max_hr_date = maxHrDate;
        }
        await yearlyRef.set(merged, { merge: true });
        usersUpdated++;
      }
      results[year] = { usersUpdated, usersDeleted };
    }
    res.status(200).json({ success: true, years, results });
  }
);

/** 기존 로그 기반 연간 최고 기록 백필 (관리자 수동 호출).
 *  ?year=2026 - 대상 연도
 *  ?userId=xxx - 특정 사용자만 처리 (선택)
 *  ?rebuildMaxHr=1 - userId와 함께 사용 시, yearly_peaks의 max_hr를 로그 기반으로 재계산하여 덮어씀 (5초평균 우선, 날짜 포함)
 *  ?userLimit=30 - 요청당 처리 사용자 수 (기본 30, userId 없을 때만)
 *  ?startAfterUserId=xxx - 이전 응답의 lastUserId로 이어서 실행 (배치 연속 처리) */
exports.backfillYearlyPeaks = onRequest(
  { cors: true, timeoutSeconds: 540 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const year = req.query.year ? parseInt(req.query.year, 10) : new Date().getFullYear();
    if (isNaN(year) || year < 2020 || year > 2100) {
      return res.status(400).json({ success: false, error: "year 파라미터 필요 (2020~2100)" });
    }
    const userIdFilter = (req.query.userId || "").trim() || null;
    const rebuildMaxHr = req.query.rebuildMaxHr === "1" || req.query.rebuildMaxHr === "true";
    const userLimit = Math.min(100, Math.max(1, parseInt(req.query.userLimit || "30", 10) || 30));
    const startAfterUserId = (req.query.startAfterUserId || "").trim() || null;
    const { startStr, endStr } = getYearRangeSeoul(year);
    const db = admin.firestore();

    const doRebuildMaxHrForUser = async (uid) => {
      const logsSnap = await db.collection("users").doc(uid).collection("logs")
        .where("date", ">=", startStr)
        .where("date", "<=", endStr)
        .get();
      let bestMaxHr = 0;
      let bestDate = null;
      logsSnap.docs.forEach((doc) => {
        const d = doc.data();
        if (!isCyclingForMmp(d)) return;
        const hr = Number(d.max_hr_5sec ?? d.max_hr ?? d.max_heartrate) || 0;
        if (hr > bestMaxHr) {
          bestMaxHr = hr;
          bestDate = (d.date && String(d.date).trim()) || null;
        }
      });
      if (bestMaxHr > 0) {
        const yearlyRef = db.collection("users").doc(uid).collection("yearly_peaks").doc(String(year));
        await yearlyRef.set({
          max_hr: bestMaxHr,
          max_hr_date: bestDate || null,
          year: parseInt(String(year), 10),
          updated_at: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return { bestMaxHr, bestDate, logsScanned: logsSnap.size };
    };

    if (userIdFilter && rebuildMaxHr) {
      const result = await doRebuildMaxHrForUser(userIdFilter);
      return res.status(200).json({
        success: true,
        mode: "rebuildMaxHr",
        year,
        userId: userIdFilter,
        max_hr: result.bestMaxHr,
        max_hr_date: result.bestDate,
        logsScanned: result.logsScanned,
      });
    }

    let usersSnap;
    if (userIdFilter) {
      const userDoc = await db.collection("users").doc(userIdFilter).get();
      usersSnap = userDoc.exists ? { docs: [userDoc] } : { docs: [] };
    } else {
      let usersQuery = db.collection("users").orderBy(admin.firestore.FieldPath.documentId()).limit(userLimit);
      if (startAfterUserId) {
        const startDoc = await db.collection("users").doc(startAfterUserId).get();
        if (startDoc.exists) usersQuery = usersQuery.startAfter(startDoc);
      }
      usersSnap = await usersQuery.get();
    }
    let processed = 0;
    let updated = 0;
    let lastUserId = null;
    if (rebuildMaxHr && !userIdFilter) {
      for (const userDoc of usersSnap.docs) {
        lastUserId = userDoc.id;
        try {
          const r = await doRebuildMaxHrForUser(lastUserId);
          processed++;
          if (r.bestMaxHr > 0) updated++;
        } catch (e) {
          console.warn("[backfillYearlyPeaks] rebuildMaxHr", lastUserId, e.message);
        }
      }
    } else {
      for (const userDoc of usersSnap.docs) {
        lastUserId = userDoc.id;
        const userData = userDoc.data();
        const logsSnap = await db.collection("users").doc(lastUserId).collection("logs")
          .where("date", ">=", startStr)
          .where("date", "<=", endStr)
          .get();
        for (const logDoc of logsSnap.docs) {
          processed++;
          try {
            await upsertYearlyPeakFromLog(db, lastUserId, userData, logDoc.data(), logDoc.id);
            updated++;
          } catch (e) {
            console.warn("[backfillYearlyPeaks]", lastUserId, logDoc.id, e.message);
          }
        }
      }
    }
    const hasMore = usersSnap.docs.length >= userLimit;
    let nextUrl = null;
    if (hasMore && lastUserId) {
      nextUrl = `?year=${year}&userLimit=${userLimit}&startAfterUserId=${encodeURIComponent(lastUserId)}`;
      if (rebuildMaxHr && !userIdFilter) nextUrl += "&rebuildMaxHr=1";
    }
    res.status(200).json({
      success: true,
      ...(rebuildMaxHr && !userIdFilter && { mode: "rebuildMaxHr" }),
      year, startStr, endStr, processed, updated,
      lastUserId, hasMore,
      nextUrl,
    });
  }
);

/** 의심 기록(Pending) 승인 → yearly_peaks에 반영. recordId: suspicious_power_records 문서 ID */
exports.approveSuspiciousPowerRecord = onRequest(
  { cors: true, timeoutSeconds: 60 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const recordId = req.query.recordId || req.body?.recordId;
    if (!recordId) {
      return res.status(400).json({ success: false, error: "recordId 필요" });
    }
    const db = admin.firestore();
    const recRef = db.collection("suspicious_power_records").doc(recordId);
    const recSnap = await recRef.get();
    if (!recSnap.exists) {
      return res.status(404).json({ success: false, error: "기록 없음" });
    }
    const rec = recSnap.data();
    if (rec.status !== "pending") {
      return res.status(400).json({ success: false, error: "이미 처리됨" });
    }
    const { userId, year, durationType, watts, wkg, weightKg } = rec;
    const field = DURATION_FIELDS[durationType];
    if (!field) {
      return res.status(400).json({ success: false, error: "잘못된 durationType" });
    }
    const yearlyRef = db.collection("users").doc(userId).collection("yearly_peaks").doc(String(year));
    const yearlySnap = await yearlyRef.get();
    const current = yearlySnap.exists ? yearlySnap.data() : {};
    const prevWatts = Number(current[field]) || 0;
    if (watts <= prevWatts) {
      await recRef.update({ status: "rejected", updated_at: admin.firestore.FieldValue.serverTimestamp() });
      return res.status(200).json({ success: true, message: "기존 기록이 더 높아 반영하지 않음" });
    }
    await yearlyRef.set({
      [field]: watts,
      [field.replace("_watts", "_wkg")]: wkg,
      year,
      weight_kg: weightKg,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    await recRef.update({ status: "approved", updated_at: admin.firestore.FieldValue.serverTimestamp() });
    res.status(200).json({ success: true, message: "승인 완료" });
  }
);

/** 월간 랭킹 확정 (매월 말일 23:00 Asia/Seoul) - Cloud Scheduler는 L(말일) 미지원 → 매일 23시 실행 후 말일만 처리 */
const finalizeMonthlyPeakOptions = {
  schedule: "0 23 * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 540,
};
exports.finalizeMonthlyPeakRanking = onSchedule(
  finalizeMonthlyPeakOptions,
  async (event) => {
    const now = new Date();
    const seoulDate = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Seoul" }));
    const today = seoulDate.getDate();
    const lastDay = new Date(seoulDate.getFullYear(), seoulDate.getMonth() + 1, 0).getDate();
    if (today !== lastDay) {
      console.log("[finalizeMonthlyPeakRanking] 오늘은 말일이 아님, 스킵", { today, lastDay });
      return;
    }
    const db = admin.firestore();
    const { startStr, endStr } = getMonthRangeSeoul(seoulDate.getFullYear(), seoulDate.getMonth() + 1);
    const points = [100, 50, 30];
    for (const durationType of Object.keys(DURATION_FIELDS)) {
      for (const gender of ["all", "M", "F"]) {
        let byCategory;
        try {
          const sbPeak = await supabaseRankingReader.fetchPeakRewardRanking(
            admin,
            startStr,
            endStr,
            durationType,
            gender
          );
          byCategory = sbPeak && sbPeak.byCategory;
        } catch (eSbPeak) {
          console.error("[finalizeMonthlyPeakRanking] Supabase peak reward failed:", durationType, gender, eSbPeak && eSbPeak.message ? eSbPeak.message : eSbPeak);
          ({ byCategory } = await getPeakPowerRankingEntries(db, startStr, endStr, durationType, gender));
        }
        for (const cat of ["Assoluto", "Bianco", "Rosa", "Infinito", "Leggenda"]) {
          const arr = (byCategory && byCategory[cat]) || [];
          const top3 = arr.slice(0, 3);
          for (let i = 0; i < top3.length; i++) {
            const u = top3[i];
            const userRef = db.collection("users").doc(u.userId);
            const snap = await userRef.get();
            if (!snap.exists) continue;
            const data = snap.data();
            const add = points[i];
            const rem = Number(data.rem_points || 0) + add;
            const acc = Number(data.acc_points || 0) + add;
            await userRef.update({ rem_points: rem, acc_points: acc });
            console.log("[finalizeMonthlyPeakRanking]", durationType, gender, cat, (i + 1) + "등", u.name, "+" + add + "SP");
          }
        }
      }
    }
    console.log("[finalizeMonthlyPeakRanking] 완료", { startStr, endStr });
  }
);

/** 연간 랭킹 확정 (매년 12월 31일 23:00 Asia/Seoul) */
const finalizeYearlyPeakOptions = {
  schedule: "0 23 31 12 *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 540,
};
exports.finalizeYearlyPeakRanking = onSchedule(
  finalizeYearlyPeakOptions,
  async (event) => {
    const db = admin.firestore();
    const year = new Date().getFullYear();
    const { startStr, endStr } = getYearRangeSeoul(year);
    const points = [100, 50, 30];
    for (const durationType of Object.keys(DURATION_FIELDS)) {
      for (const gender of ["all", "M", "F"]) {
        let byCategory;
        try {
          const sbPeak = await supabaseRankingReader.fetchPeakRewardRanking(
            admin,
            startStr,
            endStr,
            durationType,
            gender
          );
          byCategory = sbPeak && sbPeak.byCategory;
        } catch (eSbPeak) {
          console.error("[finalizeYearlyPeakRanking] Supabase peak reward failed:", durationType, gender, eSbPeak && eSbPeak.message ? eSbPeak.message : eSbPeak);
          ({ byCategory } = await getPeakPowerRankingEntries(db, startStr, endStr, durationType, gender));
        }
        for (const cat of ["Assoluto", "Bianco", "Rosa", "Infinito", "Leggenda"]) {
          const arr = (byCategory && byCategory[cat]) || [];
          const top3 = arr.slice(0, 3);
          for (let i = 0; i < top3.length; i++) {
            const u = top3[i];
            const userRef = db.collection("users").doc(u.userId);
            const snap = await userRef.get();
            if (!snap.exists) continue;
            const data = snap.data();
            const add = points[i];
            const rem = Number(data.rem_points || 0) + add;
            const acc = Number(data.acc_points || 0) + add;
            await userRef.update({ rem_points: rem, acc_points: acc });
            console.log("[finalizeYearlyPeakRanking]", durationType, gender, cat, (i + 1) + "등", u.name, "+" + add + "SP");
          }
        }
      }
    }
    console.log("[finalizeYearlyPeakRanking] 완료", { startStr, endStr });
  }
);

// ---------- STELVIO AI 사용자 선택형 FTP 갱신: 제안 API (계산만, DB 미수정) ----------
/** Firebase ID 토큰 검증 헬퍼 */
async function getUidFromRequest(req, res) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: { code: "unauthenticated", message: "Authorization Bearer 토큰이 필요합니다." } });
    return null;
  }
  const idToken = authHeader.split("Bearer ")[1];
  try {
    const decoded = await admin.auth().verifyIdToken(idToken);
    return decoded.uid;
  } catch (e) {
    res.status(401).json({ error: { code: "unauthenticated", message: "유효하지 않거나 만료된 토큰입니다." } });
    return null;
  }
}

/** 최근 N일 날짜 문자열 (로컬 YYYY-MM-DD, Asia/Seoul 기준) */
function getDateStrDaysAgo(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 2026-11-19: STELVIO 라이딩 기록에 구간별 실제 평균 파워(segment_avg_watts)가 없을 때, 같은 날 Strava 활동의
 * 파워 스트림으로 구간별 평균을 계산해 돌려준다(읽기 전용 — DB 수정 없음).
 * 요청 body: { stravaActivityId, segments: [{ sec, targetW }] }
 *  - 시작 시각이 STELVIO 와 Strava 에서 다를 수 있어 0~900초 범위에서 목표 파워 프로파일과 상관이 가장 높은 오프셋을 고른다.
 */
const stravaSegmentAvgConfig = { cors: true, timeoutSeconds: 120, invoker: "public" };
if (STRAVA_CLIENT_SECRET) stravaSegmentAvgConfig.secrets = [STRAVA_CLIENT_SECRET];
exports.getStravaSegmentAvgWatts = onRequest(stravaSegmentAvgConfig, async (req, res) => {
  const origin = req.headers.origin;
  if (origin && CORS_ORIGINS.some((o) => (typeof o === "string" ? origin === o : o.test(origin)))) {
    res.set("Access-Control-Allow-Origin", origin);
  }
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") { res.status(204).send(""); return; }
  const uid = await getUidFromRequest(req, res);
  if (!uid) return;
  try {
    const body = req.body || {};
    const activityId = String(body.stravaActivityId || "").trim();
    const segs = Array.isArray(body.segments) ? body.segments : [];
    const durs = segs.map((x) => Math.max(0, Math.round(Number(x && x.sec) || 0)));
    const tgts = segs.map((x) => Math.max(0, Number(x && x.targetW) || 0));
    const totalSec = durs.reduce((a, b) => a + b, 0);
    if (!/^\d+$/.test(activityId) || !segs.length || totalSec <= 0 || segs.length > 200) {
      res.status(400).json({ error: { code: "invalid-argument", message: "stravaActivityId·segments 가 필요합니다." } });
      return;
    }
    const db = admin.firestore();
    const userSnap = await db.collection("users").doc(uid).get();
    if (!userSnap.exists) { res.status(404).json({ error: { code: "not-found", message: "사용자를 찾을 수 없습니다." } }); return; }
    const ud = userSnap.data() || {};
    let accessToken = ud.strava_access_token || "";
    const nowSec = Math.floor(Date.now() / 1000);
    if (!accessToken || Number(ud.strava_expires_at || 0) < nowSec + 300) {
      accessToken = (await refreshStravaTokenForUser(db, uid)).accessToken;
    }
    let sr = await fetchStravaStreams(accessToken, activityId);
    if (sr && sr.status === 401) {
      accessToken = (await refreshStravaTokenForUser(db, uid)).accessToken;
      sr = await fetchStravaStreams(accessToken, activityId);
    }
    if (!sr || !sr.success || !Array.isArray(sr.watts) || !sr.watts.length) {
      res.json({ success: false, reason: "no_power_stream" });
      return;
    }
    // 1Hz 파워 배열(스트림 time 기준, 빈 초는 0W)
    const tArr = Array.isArray(sr.time) && sr.time.length === sr.watts.length ? sr.time : sr.watts.map((_, i) => i);
    const n = Math.max(0, Math.floor(Number(tArr[tArr.length - 1]) || 0)) + 1;
    const w = new Array(n).fill(0);
    for (let i = 0; i < tArr.length; i++) { const k = Math.floor(Number(tArr[i]) || 0); if (k >= 0 && k < n) w[k] = Math.max(0, Number(sr.watts[i]) || 0); }
    // 목표 프로파일(초 단위)
    const prof = new Array(totalSec);
    let c = 0;
    durs.forEach((d, i) => { for (let k = 0; k < d; k++) prof[c++] = tgts[i]; });
    const hasTarget = tgts.some((x) => x > 0);
    let bestOff = 0;
    if (hasTarget) {
      const maxOff = Math.max(0, Math.min(900, n - totalSec));
      let pm = 0; for (let k = 0; k < totalSec; k++) pm += prof[k]; pm /= totalSec;
      let pv = 0; for (let k = 0; k < totalSec; k++) pv += (prof[k] - pm) * (prof[k] - pm);
      let bestCorr = -2;
      for (let off = 0; off <= maxOff; off++) {
        let wm = 0; for (let k = 0; k < totalSec; k++) wm += w[off + k]; wm /= totalSec;
        let cov = 0, wv = 0;
        for (let k = 0; k < totalSec; k++) { const a = w[off + k] - wm; cov += a * (prof[k] - pm); wv += a * a; }
        const corr = wv > 0 && pv > 0 ? cov / Math.sqrt(wv * pv) : -1;
        if (corr > bestCorr) { bestCorr = corr; bestOff = off; }
      }
    }
    const out = [];
    let cur = bestOff;
    durs.forEach((d) => {
      if (d <= 0) { out.push(null); return; }
      let sum = 0, cnt = 0;
      for (let k = cur; k < cur + d && k < n; k++) { sum += w[k]; cnt++; }
      out.push(cnt > 0 ? Math.round(sum / d) : null);
      cur += d;
    });
    res.json({ success: true, segmentAvgWatts: out, offsetSec: bestOff });
  } catch (e) {
    console.warn("[getStravaSegmentAvgWatts]", e && e.message ? e.message : e);
    res.status(500).json({ error: { code: "internal", message: "구간별 평균 계산 실패" } });
  }
});

/** FTP 제안 계산: 로그·CTL 기반. DB 수정 없음. */
exports.getFtpSuggestion = onRequest(
  { cors: true, timeoutSeconds: 60 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Origin", req.headers.origin || "*");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.set("Access-Control-Max-Age", "3600");
      res.status(204).send("");
      return;
    }
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.some((o) => (typeof o === "string" ? origin === o : o.test(origin)))) {
      res.set("Access-Control-Allow-Origin", origin);
    }
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    const db = admin.firestore();
    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      res.status(404).json({ error: { code: "not-found", message: "사용자를 찾을 수 없습니다." } });
      return;
    }
    const userData = userSnap.data() || {};
    const previousFtp = Math.round(Number(userData.ftp) || 200);
    const userName = (userData.name && String(userData.name).trim()) || "사용자";

    const todayStr = getDateStrDaysAgo(0);
    const start42Str = getDateStrDaysAgo(42);
    const start30Str = getDateStrDaysAgo(30);
    const start14Str = getDateStrDaysAgo(14);

    const logs = await fetchCyclingLogsInDateRangeRouted(db, uid, start42Str, todayStr);

    const byDate = {};
    logs.forEach((d) => {
      if (!isCyclingForMmp(d)) return; // Run 등 비사이클링 Strava 로그는 FTP 제안에서 제외
      const dateStr = normalizeLogDateToSeoulYmd(d.date);
      if (!dateStr) return;
      const tss = Number(d.tss) || 0;
      const np = Number(d.np) || Number(d.avg_power) || Number(d.weighted_watts) || 0;
      const durationMin = Number(d.duration_min) || Math.round(Number(d.duration_sec || 0) / 60) || 0;
      const max30minWatts = Number(d.max_30min_watts) || 0;
      const isStrava = String(d.source || "").toLowerCase() === "strava";
      if (!byDate[dateStr]) byDate[dateStr] = { tss: 0, np: 0, durationMin: 0, max_30min_watts: 0, isStrava: false };
      const row = byDate[dateStr];
      row.max_30min_watts = Math.max(row.max_30min_watts || 0, max30minWatts);
      if (isStrava && row.tss === 0) {
        row.tss = tss;
        row.np = np;
        row.durationMin = durationMin;
        row.isStrava = true;
      } else if (!row.isStrava) {
        row.tss = tss;
        row.np = np;
        row.durationMin = durationMin;
      }
    });

    const sortedDates = Object.keys(byDate).sort();
    let last7Tss = 0;
    let last14Tss = 0;
    let last30Tss = 0;
    let last42Tss = 0;
    let lastTrainingDateStr = null;
    let bestMmp30ForFtp = 0;
    let bestNpForFtp = 0;

    sortedDates.forEach((dateStr) => {
      const row = byDate[dateStr];
      const tss = row.tss || 0;
      if (dateStr >= start14Str) last14Tss += tss;
      if (dateStr >= start30Str) last30Tss += tss;
      last42Tss += tss;
      if (dateStr >= start42Str) {
        const daysAgo = Math.floor((new Date(todayStr) - new Date(dateStr)) / 86400000);
        if (daysAgo <= 7) last7Tss += tss;
      }
      if (tss > 0) lastTrainingDateStr = dateStr;
      if (dateStr >= start30Str) {
        const mmp30 = Number(row.max_30min_watts) || 0;
        if (mmp30 > bestMmp30ForFtp) bestMmp30ForFtp = mmp30;
      }
      if (row.durationMin >= 15 && row.np > 0 && dateStr >= start30Str) {
        const estimatedFtp = Math.round(row.np * 0.95);
        if (estimatedFtp > bestNpForFtp) bestNpForFtp = estimatedFtp;
      }
    });

    const candidateFtp = Math.round(Math.max(bestMmp30ForFtp, bestNpForFtp));
    const upgradeSource = bestMmp30ForFtp >= bestNpForFtp ? "MMP30" : "NP";

    const daysSinceLastTraining = lastTrainingDateStr
      ? Math.floor((new Date(todayStr) - new Date(lastTrainingDateStr)) / 86400000)
      : 999;

    let hasSuggestion = false;
    let suggestionType = null;
    let suggestedFtp = previousFtp;
    let message = "제안 없음";
    let upgradeSourceOut = undefined;

    if (candidateFtp >= previousFtp * 1.02 && candidateFtp > previousFtp) {
      hasSuggestion = true;
      suggestionType = "UPGRADE";
      suggestedFtp = Math.min(candidateFtp, previousFtp + 30);
      suggestedFtp = Math.round(suggestedFtp);
      upgradeSourceOut = upgradeSource;
      message = upgradeSource === "MMP30"
        ? "최근 고강도 훈련(30분 MMP 기반)으로 상승 제안"
        : "최근 고강도 훈련(NP 기반)으로 상승 제안";
    } else if (daysSinceLastTraining >= 14 || (last7Tss < 20 && last42Tss < 150)) {
      const decayed = Math.round(previousFtp * 0.9);
      if (decayed < previousFtp && decayed >= 100) {
        hasSuggestion = true;
        suggestionType = "DECAY";
        suggestedFtp = Math.round(decayed / 5) * 5;
        message = "휴식/저부하 기간으로 보수적 하락 제안";
      }
    }

    const json = {
      hasSuggestion: !!hasSuggestion,
      suggestionType: suggestionType || undefined,
      previousFtp,
      suggestedFtp,
      message,
      userName,
    };
    if (upgradeSourceOut) json.upgradeSource = upgradeSourceOut;
    res.status(200).json(json);
  }
);

/** 사용자 FTP 승인 반영 API (POST). '예' 선택 시에만 호출. current_ftp 및 ftp_updated_at 갱신 */
exports.confirmFtp = onRequest(
  { cors: true, timeoutSeconds: 30 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Origin", req.headers.origin || "*");
      res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.set("Access-Control-Max-Age", "3600");
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ error: { code: "method-not-allowed", message: "POST만 허용됩니다." } });
      return;
    }
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.some((o) => (typeof o === "string" ? origin === o : o.test(origin)))) {
      res.set("Access-Control-Allow-Origin", origin);
    }
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    let body = {};
    try {
      body = typeof req.body === "object" && req.body !== null ? req.body : {};
    } catch (e) {
      res.status(400).json({ error: { code: "invalid-argument", message: "요청 본문이 올바르지 않습니다." } });
      return;
    }
    const suggestedFtp = Math.round(Number(body.suggestedFtp) || 0);
    if (suggestedFtp < 100 || suggestedFtp > 500) {
      res.status(400).json({ error: { code: "invalid-argument", message: "suggestedFtp는 100~500 범위여야 합니다." } });
      return;
    }

    const db = admin.firestore();
    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      res.status(404).json({ error: { code: "not-found", message: "사용자를 찾을 수 없습니다." } });
      return;
    }

    await userRef.update({
      ftp: suggestedFtp,
      ftp_updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });

    res.status(200).json({ success: true, ftp: suggestedFtp });
  }
);

// ---------- Strava activity_type 마이그레이션 (기존 로그에 activity_type 채우기) ----------
/** Strava Rate Limit: 100 req/15min, 1000/day. 호출 간 1초 딜레이 */
const MIGRATION_API_DELAY_MS = 1000;
/** 배치당 로그 수. hasMore 시 자동으로 다음 배치 호출(체이닝) */
const MIGRATION_BATCH_SIZE = 30;

/** 기존 Strava 로그에 activity_type 필드 채우기.
 *  한 번 호출하면 hasMore일 때 자동으로 다음 배치를 호출해 전체 마이그레이션 완료.
 *  GET/POST ?secret=INTERNAL_SYNC_SECRET&userId=선택&noChain=1 (체이닝 비활성화) */
exports.migrateStravaActivityType = onRequest(
  { cors: true, timeoutSeconds: 120 },
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    res.set("Access-Control-Allow-Origin", "*");
    const secret = req.query.secret || req.body?.secret || "";
    if (secret !== INTERNAL_SYNC_SECRET) {
      return res.status(403).json({ success: false, error: "인증 필요" });
    }
    const targetUserId = (req.query.userId || req.body?.userId || "").trim() || null;
    const noChain = req.query.noChain === "1" || req.body?.noChain === "1";
    const limitParam = parseInt(req.query.limit || req.body?.limit || String(MIGRATION_BATCH_SIZE), 10);
    const limit = isNaN(limitParam) || limitParam < 1 ? MIGRATION_BATCH_SIZE : Math.min(limitParam, 100);

    const db = admin.firestore();
    let userDocs = [];
    if (targetUserId) {
      const snap = await db.collection("users").doc(targetUserId).get();
      if (snap.exists) userDocs = [snap];
    } else {
      userDocs = await stravaConnectionReader.fetchStravaConnectedUserDocSnaps(db);
    }

    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalErrors = 0;

    for (const userDoc of userDocs) {
      const userId = userDoc.id;
      const userData = userDoc.data();
      let accessToken = userData.strava_access_token || "";
      const expiresAt = Number(userData.strava_expires_at || 0);
      const now = Math.floor(Date.now() / 1000);
      if (!accessToken || expiresAt < now + 300) {
        try {
          const { accessToken: token } = await refreshStravaTokenForUser(db, userId);
          accessToken = token;
        } catch (e) {
          console.warn("[migrateStravaActivityType] 토큰 갱신 실패:", userId, e.message);
          totalErrors++;
          continue;
        }
      }

      const logsSnap = await db.collection("users").doc(userId).collection("logs")
        .where("source", "==", "strava")
        .get();

      const toUpdate = logsSnap.docs.filter((d) => {
        const t = String(d.data().activity_type || "").trim();
        return !t;
      });

      for (const logDoc of toUpdate) {
        if (totalUpdated >= limit) break; // limit 도달 시 조기 종료
        const data = logDoc.data();
        let activityId = data.activity_id ? String(data.activity_id) : null;
        if (!activityId) activityId = String(logDoc.id);
        if (!activityId) {
          totalSkipped++;
          continue;
        }
        if (totalUpdated + totalErrors > 0 && MIGRATION_API_DELAY_MS > 0) {
          await new Promise((r) => setTimeout(r, MIGRATION_API_DELAY_MS));
        }
        let result = await fetchStravaActivityDetail(accessToken, activityId);
        if (!result.success && data.activity_id !== logDoc.id && String(logDoc.id).match(/^\d+$/)) {
          result = await fetchStravaActivityDetail(accessToken, String(logDoc.id));
          if (result.success) activityId = String(logDoc.id);
        }
        let activityType;
        if (!result.success || !result.activity) {
          console.warn("[migrateStravaActivityType] API 실패:", userId, activityId, result.error);
          totalErrors++;
          activityType = "Unknown"; // 재시도 방지: 실패한 로그도 표시해 다음 실행에서 제외
        } else {
          activityType = String(result.activity.sport_type || result.activity.type || "").trim() || null;
        }
        await db.collection("users").doc(userId).collection("logs").doc(logDoc.id).update({
          activity_type: activityType,
        });
        totalUpdated++;
      }
      if (totalUpdated >= limit) break; // 사용자 루프도 종료
    }

    const hasMore = totalUpdated >= limit;
    const payload = {
      success: true,
      updated: totalUpdated,
      skipped: totalSkipped,
      errors: totalErrors,
      hasMore,
      chained: false,
    };

    // hasMore일 때 자동으로 다음 배치 호출 (체이닝)
    if (hasMore && !noChain) {
      try {
        const protocol = req.headers["x-forwarded-proto"] || "https";
        const host = req.headers.host || req.get?.("host");
        const path = (req.url && req.url.split("?")[0]) || "/migrateStravaActivityType";
        const params = new URLSearchParams({ secret, limit: String(limit) });
        if (targetUserId) params.set("userId", targetUserId);
        const nextUrl = `${protocol}://${host}${path}?${params.toString()}`;
        fetch(nextUrl).catch((e) => console.warn("[migrateStravaActivityType] 체이닝 호출 실패:", e.message));
        payload.chained = true;
      } catch (e) {
        console.warn("[migrateStravaActivityType] 체이닝 URL 생성 실패:", e.message);
      }
    }

    res.status(200).json(payload);
  }
);

/** 전체 사용자 로그에 activity_type 채우기 (Strava+Stelvio 통합).
 *  Strava: 토큰 있으면 API 조회, 없으면 Unknown. Stelvio: Stelvio.
 *  ?secret=INTERNAL_SYNC_SECRET (선택: userId, limit, noChain) */
exports.migrateAllLogsActivityType = onRequest(
  { cors: true, timeoutSeconds: 300 },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    res.set("Access-Control-Allow-Origin", "*");
    const secret = req.query.secret || req.body?.secret || "";
    if (secret !== INTERNAL_SYNC_SECRET) {
      return res.status(403).json({ success: false, error: "인증 필요" });
    }
    const targetUserId = (req.query.userId || req.body?.userId || "").trim() || null;
    const limitParam = parseInt(req.query.limit || req.body?.limit || "100", 10);
    const limit = isNaN(limitParam) || limitParam < 1 ? 100 : Math.min(limitParam, 500);
    const noChain = req.query.noChain === "1" || req.body?.noChain === "1";

    const db = admin.firestore();
    const usersSnap = targetUserId
      ? await db.collection("users").doc(targetUserId).get().then((s) => ({ docs: s.exists ? [s] : [] }))
      : await db.collection("users").get();

    let stravaUpdated = 0;
    let stelvioUpdated = 0;
    let stravaErrors = 0;

    for (const userDoc of usersSnap.docs) {
      const userId = userDoc.id;
      const userData = userDoc.data();
      const logsSnap = await db.collection("users").doc(userId).collection("logs").get();
      const toUpdate = logsSnap.docs.filter((d) => !String(d.data().activity_type || "").trim());
      if (toUpdate.length === 0) continue;

      const hasStravaToken = !!(userData.strava_refresh_token && String(userData.strava_refresh_token).trim());
      let accessToken = null;
      if (hasStravaToken) {
        try {
          const { accessToken: token } = await refreshStravaTokenForUser(db, userId);
          accessToken = token;
        } catch (e) {
          console.warn("[migrateAllLogsActivityType] 토큰 갱신 실패:", userId, e.message);
        }
      }

      for (const logDoc of toUpdate) {
        if (stravaUpdated + stelvioUpdated >= limit) break;
        const d = logDoc.data();
        const src = String(d.source || "").toLowerCase();
        let activityType;

        if (src === "strava") {
          let activityId = d.activity_id ? String(d.activity_id) : String(logDoc.id);
          if (accessToken && activityId) {
            if (stravaUpdated + stravaErrors > 0 && MIGRATION_API_DELAY_MS > 0) {
              await new Promise((r) => setTimeout(r, MIGRATION_API_DELAY_MS));
            }
            let result = await fetchStravaActivityDetail(accessToken, activityId);
            if (!result.success && d.activity_id !== logDoc.id && String(logDoc.id).match(/^\d+$/)) {
              result = await fetchStravaActivityDetail(accessToken, String(logDoc.id));
            }
            if (result.success && result.activity) {
              activityType = String(result.activity.sport_type || result.activity.type || "").trim() || null;
            }
            if (!activityType) {
              stravaErrors++;
              activityType = "Unknown";
            }
          } else {
            activityType = "Unknown";
          }
          await logDoc.ref.update({ activity_type: activityType });
          stravaUpdated++;
        } else {
          activityType = d.activity_type || "Stelvio";
          await logDoc.ref.update({ source: src || "stelvio", activity_type: activityType });
          stelvioUpdated++;
        }
      }
      if (stravaUpdated + stelvioUpdated >= limit) break;
    }

    const hasMore = stravaUpdated + stelvioUpdated >= limit;
    const payload = { success: true, stravaUpdated, stelvioUpdated, stravaErrors, hasMore, chained: false };

    if (hasMore && !noChain) {
      try {
        const protocol = req.headers["x-forwarded-proto"] || "https";
        const host = req.headers.host || req.get?.("host");
        const params = new URLSearchParams({ secret, limit: String(limit) });
        if (targetUserId) params.set("userId", targetUserId);
        const nextUrl = `${protocol}://${host}/?${params.toString()}`;
        fetch(nextUrl).catch((e) => console.warn("[migrateAllLogsActivityType] 체이닝 실패:", e.message));
        payload.chained = true;
      } catch (e) { /* ignore */ }
    }
    res.status(200).json(payload);
  }
);

/** 기존 Stelvio 로그에 source, activity_type 추가. ?secret=INTERNAL_SYNC_SECRET */
exports.migrateStelvioLogActivityType = onRequest(
  { cors: true, timeoutSeconds: 300 },
  async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    res.set("Access-Control-Allow-Origin", "*");
    const secret = req.query.secret || req.body?.secret || "";
    if (secret !== INTERNAL_SYNC_SECRET) {
      return res.status(403).json({ success: false, error: "인증 필요" });
    }
    const db = admin.firestore();
    const usersSnap = await db.collection("users").get();
    let updated = 0;
    let batch = db.batch();
    let batchCount = 0;
    for (const userDoc of usersSnap.docs) {
      const logsSnap = await db.collection("users").doc(userDoc.id).collection("logs").get();
      for (const logDoc of logsSnap.docs) {
        const d = logDoc.data();
        const src = String(d.source || "").toLowerCase();
        if (src === "strava") continue; // Strava는 migrateStravaActivityType에서 처리
        const hasType = String(d.activity_type || "").trim();
        if (hasType && src) continue; // 이미 있으면 스킵
        batch.update(logDoc.ref, {
          source: src || "stelvio",
          activity_type: d.activity_type || "Stelvio",
        });
        updated++;
        batchCount++;
        if (batchCount >= 500) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
    }
    if (batchCount > 0) await batch.commit();
    res.status(200).json({ success: true, updated });
  }
);

// ---------- Strava Webhook 비동기 처리 (processStravaActivity는 lib에서 호출) ----------
exports.processStravaActivity = processStravaActivity;
exports.processOneUserStravaSync = processOneUserStravaSync;
exports.runStravaSyncForRange = runStravaSyncForRange;
/** 러닝 Webhook 라우팅·processRunningActivity 전용 — 사이클 함수 본문 변경 없음 */
exports.refreshStravaTokenForUser = refreshStravaTokenForUser;
exports.fetchStravaActivityDetail = fetchStravaActivityDetail;

// ---------- VO₂max 연령·성별 Stelvio 실제 평균 집계 (샘플 기여 → 일별 롤링 통계) ----------
const {
  rebuildVo2StelvioRollingStats,
  upsertVo2DemographicSampleForUser,
  backfillVo2DemographicSamplesToSupabase,
} = require("./vo2DemographicStats");

/** 클라이언트 Secondary relay — Firestore vo2_demographic_samples 저장 후 Supabase upsert */
exports.ingestVo2DemographicSampleRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await upsertVo2DemographicSampleForUser(uid, {
        genderKey: body.genderKey,
        ageBracket: body.ageBracket,
        avgSixMonthVo2: body.avgSixMonthVo2,
      });
      if (!result.ok) {
        res.status(400).json({ success: false, ...result });
        return;
      }
      res.status(200).json({ success: true, ...result });
    } catch (e) {
      console.warn("[ingestVo2DemographicSampleRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * Firestore vo2_demographic_samples → Supabase 1회 백필
 * GET/POST ?secret=stelvio-internal-sync-v1 (또는 grade=1 Bearer)
 */
exports.backfillVo2DemographicSamplesHttp = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "512MiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET/POST만 지원" });
      return;
    }

    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    const db = admin.firestore();
    if (!authorized) {
      const callerUid = await getUidFromRequest(req, res);
      if (!callerUid) return;
      const grade = await getCachedCallerGrade(db, callerUid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    try {
      const r = await backfillVo2DemographicSamplesToSupabase(db);
      res.status(200).json({ success: true, ...r });
    } catch (e) {
      console.error("[backfillVo2DemographicSamplesHttp]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

exports.rebuildVo2StelvioRollingStats = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "0 4 * * *",
    timeZone: "Asia/Seoul",
    memory: "512MiB",
    timeoutSeconds: 540,
  }),
  async () => {
    const db = admin.firestore();
    try {
      const r = await rebuildVo2StelvioRollingStats(db);
      console.log("[rebuildVo2StelvioRollingStats] ok", r);
    } catch (e) {
      console.error("[rebuildVo2StelvioRollingStats]", e && e.message ? e.message : e);
      throw e;
    }
  }
);

// ---------- 훈련 트렌드 Fitness(Fitness) 전 사용자 평균 (샘플 → stats_fitness_stelvio_rolling) ----------
const {
  rebuildFitnessStelvioRollingStats,
  rebuildRunFitnessStelvioRollingStats,
  upsertFitnessDemographicSampleForUser,
  backfillFitnessDemographicSamplesToSupabase,
} = require("./fitnessDemographicStats");

/** 클라이언트 Secondary relay — Firestore fitness_demographic_samples 저장 후 Supabase upsert */
exports.ingestFitnessDemographicSampleRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await upsertFitnessDemographicSampleForUser(uid, {
        pmcModel: body.pmcModel,
        latestCtl: body.latestCtl,
        avgTrendCtl: body.avgTrendCtl,
        avgTrendFitness: body.avgTrendFitness,
      });
      if (!result.ok) {
        res.status(400).json({ success: false, ...result });
        return;
      }
      res.status(200).json({ success: true, ...result });
    } catch (e) {
      console.warn("[ingestFitnessDemographicSampleRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * Firestore fitness_demographic_samples → Supabase 1회 백필
 * GET/POST ?secret=stelvio-internal-sync-v1 (또는 grade=1 Bearer)
 */
exports.backfillFitnessDemographicSamplesHttp = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "512MiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET/POST만 지원" });
      return;
    }

    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    const db = admin.firestore();
    if (!authorized) {
      const callerUid = await getUidFromRequest(req, res);
      if (!callerUid) return;
      const grade = await getCachedCallerGrade(db, callerUid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    try {
      const r = await backfillFitnessDemographicSamplesToSupabase(db);
      res.status(200).json({ success: true, ...r });
    } catch (e) {
      console.error("[backfillFitnessDemographicSamplesHttp]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

exports.rebuildFitnessStelvioRollingStats = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "30 4 * * *",
    timeZone: "Asia/Seoul",
    memory: "512MiB",
    timeoutSeconds: 540,
  }),
  async () => {
    const db = admin.firestore();
    try {
      const r = await rebuildFitnessStelvioRollingStats(db);
      console.log("[rebuildFitnessStelvioRollingStats] ok", r);
      const rRun = await rebuildRunFitnessStelvioRollingStats(db);
      console.log("[rebuildRunFitnessStelvioRollingStats] ok", rRun);
    } catch (e) {
      console.error("[rebuildFitnessStelvioRollingStats]", e && e.message ? e.message : e);
      throw e;
    }
  }
);

// ---------- 주간 TSS(30주 창) 전 사용자 평균 (샘플 → stats_weekly_tss_stelvio_rolling) ----------
const {
  rebuildWeeklyTssStelvioRollingStats,
  upsertWeeklyTssDemographicSampleForUser,
  backfillWeeklyTssDemographicSamplesToSupabase,
} = require("./weeklyTssDemographicStats");

/** 클라이언트 Secondary relay — Firestore weekly_tss_demographic_samples 저장 후 Supabase upsert */
exports.ingestWeeklyTssDemographicSampleRelay = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30 }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원" });
      return;
    }
    try {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await upsertWeeklyTssDemographicSampleForUser(uid, {
        weekTssList: body.weekTssList,
        avgThirtyWeekWindowTss: body.avgThirtyWeekWindowTss,
      });
      if (!result.ok) {
        res.status(400).json({ success: false, ...result });
        return;
      }
      res.status(200).json({ success: true, ...result });
    } catch (e) {
      console.warn("[ingestWeeklyTssDemographicSampleRelay]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

/**
 * Firestore weekly_tss_demographic_samples → Supabase 1회 백필
 * GET/POST ?secret=stelvio-internal-sync-v1 (또는 grade=1 Bearer)
 */
exports.backfillWeeklyTssDemographicSamplesHttp = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "512MiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Internal-Secret");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.status(405).json({ success: false, error: "GET/POST만 지원" });
      return;
    }

    const rawSecret = req.query.secret || req.headers["x-internal-secret"] || req.headers["X-Internal-Secret"];
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    const db = admin.firestore();
    if (!authorized) {
      const callerUid = await getUidFromRequest(req, res);
      if (!callerUid) return;
      const grade = await getCachedCallerGrade(db, callerUid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    try {
      const r = await backfillWeeklyTssDemographicSamplesToSupabase(db);
      res.status(200).json({ success: true, ...r });
    } catch (e) {
      console.error("[backfillWeeklyTssDemographicSamplesHttp]", e.message || e);
      res.status(500).json({ success: false, error: e.message || String(e) });
    }
  }
);

exports.rebuildWeeklyTssStelvioRollingStats = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "45 4 * * *",
    timeZone: "Asia/Seoul",
    memory: "512MiB",
    timeoutSeconds: 540,
  }),
  async () => {
    const db = admin.firestore();
    try {
      const r = await rebuildWeeklyTssStelvioRollingStats(db);
      console.log("[rebuildWeeklyTssStelvioRollingStats] ok", r);
    } catch (e) {
      console.error("[rebuildWeeklyTssStelvioRollingStats]", e && e.message ? e.message : e);
      throw e;
    }
  }
);

// ---------- Strava TSS 일괄 재계산 (잘못 저장된 기간의 TSS 정정) ----------
/**
 * HTTP Callable: 특정 날짜 범위의 모든 사용자 Strava 로그 TSS 재계산·정정
 * 용도: 2026-05-09~05-12 기간 TSS 계산 버그(tssPerKJ 가드레일 미적용으로 4173·9927 등 과대값)
 *       로 저장된 데이터를 올바른 값으로 정정.
 *
 * 호출 파라미터 (HTTPS onCall):
 *   startDate: "YYYY-MM-DD"  (기본값: "2026-05-09")
 *   endDate:   "YYYY-MM-DD"  (기본값: "2026-05-12")
 *   dryRun:    boolean       (true이면 실제 쓰기 없이 리포트만 반환)
 *
 * 보안: Firebase Auth 어드민 토큰 필요 (customClaims.admin === true)
 */
exports.fixStravaTssBatch = functions
  .runWith({ timeoutSeconds: 540, memory: "1GB" })
  .https.onCall(async (data, context) => {
    // 어드민 권한 확인
    if (!context.auth || !context.auth.token || context.auth.token.admin !== true) {
      throw new functions.https.HttpsError("permission-denied", "어드민 권한이 필요합니다.");
    }

    const db = admin.firestore();
    const startDate = (data && data.startDate) || "2026-05-09";
    const endDate   = (data && data.endDate)   || "2026-05-12";
    const dryRun    = !!(data && data.dryRun);

    console.log(`[fixStravaTssBatch] 시작: ${startDate} ~ ${endDate}, dryRun=${dryRun}`);

    // 모든 사용자 목록
    const usersSnap = await db.collection("users").get();
    const results = { total: 0, updated: 0, skipped: 0, errors: 0, details: [] };

    for (const userDoc of usersSnap.docs) {
      const userId = userDoc.id;
      const userData = userDoc.data() || {};
      // 체중: 프로필에서 읽기 (없으면 기본값 70kg)
      const weightKg = (Number(userData.weight) > 0 ? Number(userData.weight)
        : (Number(userData.weightKg) > 0 ? Number(userData.weightKg) : STELVIO_RTSS_DEFAULT_WEIGHT_KG));

      let logsSnap;
      try {
        logsSnap = await db.collection("users").doc(userId).collection("logs")
          .where("source", "==", "strava")
          .where("date", ">=", startDate)
          .where("date", "<=", endDate)
          .get();
      } catch (e) {
        results.errors++;
        console.error(`[fixStravaTssBatch] 사용자 ${userId} 조회 오류:`, e.message);
        continue;
      }

      if (logsSnap.empty) continue;

      let batch = db.batch();
      let batchCount = 0;

      for (const logDoc of logsSnap.docs) {
        results.total++;
        const log = logDoc.data() || {};

        const durationSec = Number(log.duration_sec || log.time) || 0;
        const avgWatts    = log.avg_watts != null ? Number(log.avg_watts) : null;
        const weightedWatts = log.weighted_watts != null ? Number(log.weighted_watts) : null;
        const ftpAtTime   = Number(log.ftp_at_time) || 0;
        const oldTss      = Number(log.tss) || 0;

        // 재계산에 필요한 데이터가 없으면 건너뜀
        if (durationSec <= 0 || ftpAtTime <= 0) {
          results.skipped++;
          continue;
        }

        const np = weightedWatts != null ? weightedWatts : (avgWatts != null ? avgWatts : 0);
        const avgForTss = (avgWatts != null && avgWatts > 0) ? avgWatts : np;
        if (np <= 0 || avgForTss <= 0) {
          results.skipped++;
          continue;
        }

        const newTss = Math.max(0, calculateStelvioRevisedTSS(durationSec, avgForTss, np, ftpAtTime, weightKg));

        // TSS 값이 바뀐 경우만 업데이트
        if (Math.abs(newTss - oldTss) < 0.05) {
          results.skipped++;
          continue;
        }

        results.details.push({
          userId,
          logId: logDoc.id,
          date: log.date,
          oldTss,
          newTss,
          durationSec,
          np: Math.round(np),
          ftp: ftpAtTime,
        });

        if (!dryRun) {
          batch.update(logDoc.ref, { tss: newTss, tss_recalculated_at: new Date().toISOString() });
          batchCount++;
          if (batchCount >= 400) {
            await batch.commit();
            batch = db.batch();
            batchCount = 0;
          }
        }
        results.updated++;
      }

      if (!dryRun && batchCount > 0) {
        await batch.commit();
      }
    }

    console.log(`[fixStravaTssBatch] 완료: total=${results.total}, updated=${results.updated}, skipped=${results.skipped}, errors=${results.errors}`);
    return {
      success: true,
      dryRun,
      startDate,
      endDate,
      total: results.total,
      updated: results.updated,
      skipped: results.skipped,
      errors: results.errors,
      details: results.details.slice(0, 200), // 최대 200건 리포트
    };
  });

// ---------- Supabase Auth Bridge (Firebase ID Token → Custom JWT) ----------
const supabaseAuthBridge = require("./supabaseAuthBridge");
const supabaseUserProvision = require("./supabaseUserProvision");
const deleteUserAccount = require("./deleteUserAccount");

const mintSupabaseSessionConfig = {
  cors: CORS_ORIGINS,
  secrets: [supabaseAuthBridge.supabaseCustomPrivateKey],
};

exports.mintSupabaseSessionHttp = onRequest(
  mintSupabaseSessionConfig,
  async (req, res) => {
    await supabaseAuthBridge.handleMintSupabaseSession(
      req,
      res,
      admin,
      setCorsHeaders
    );
  }
);

const provisionSupabaseUserConfig = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: CORS_ORIGINS,
  timeoutSeconds: 30,
});

exports.provisionSupabaseUserAfterProfileHttp = onRequest(
  provisionSupabaseUserConfig,
  async (req, res) => {
    await supabaseUserProvision.handleProvisionSupabaseUserAfterProfile(
      req,
      res,
      admin,
      setCorsHeaders
    );
  }
);

/**
 * 관리자 전용 — Firestore users에는 있지만 Supabase public.users 미러에는 없는 계정을 특정
 * UID 목록으로 일괄 백필한다. provisionSupabaseUserAfterProfileHttp는 본인 셀프 프로비저닝만
 * 가능해 다른 사용자 UID는 처리할 수 없어서 별도로 둔다.
 * GET/POST ?secret=stelvio-internal-sync-v1 또는 관리자(grade=1), body: { uids: string[] }
 */
const adminBackfillMissingSupabaseUsersOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 540,
});
exports.adminBackfillMissingSupabaseUsers = onRequest(
  adminBackfillMissingSupabaseUsersOptions,
  async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const db = admin.firestore();
    const rawSecret =
      req.query.secret ||
      req.headers["x-internal-secret"] ||
      req.headers["X-Internal-Secret"] ||
      (req.body && req.body.secret);
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    if (!authorized) {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const grade = await getCachedCallerGrade(db, uid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    let uids = Array.isArray(req.query.uids)
      ? req.query.uids
      : Array.isArray(req.body && req.body.uids)
        ? req.body.uids
        : String(req.query.uids || (req.body && req.body.uids) || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);

    // all=1: uids 없이 Firestore users 컬렉션 전체(문서 ID만, listDocuments는 읽기 비용 없음)를
    // 대상으로 재동기화 — has_strava_connected/has_gemini_registered 같은 신규 컬럼을 기존
    // 사용자 전원에게 소급 반영할 때 클라이언트에서 674명 uid를 일일이 넘길 필요가 없게 한다.
    // offset/limit(선택)으로 나눠 호출하면 300초 타임아웃 안에서 여러 번에 나눠 처리 가능.
    const wantAll = req.query.all === "1" || (req.body && req.body.all === true);
    if (!uids.length && wantAll) {
      const allRefs = await db.collection("users").listDocuments();
      let allIds = allRefs.map((r) => r.id);
      const offset = parseInt(req.query.offset, 10) || 0;
      const limit = parseInt(req.query.limit, 10) || allIds.length;
      uids = allIds.slice(offset, offset + limit);
    }

    if (!uids.length) {
      res.status(400).json({ success: false, error: "uids 필요(배열 또는 콤마구분 문자열) 또는 all=1" });
      return;
    }

    const results = [];
    for (const uid of uids) {
      try {
        const r = await supabaseUserProvision.upsertSupabaseUserProfileFromFirestore(admin, uid, {
          requireNameContact: false,
        });
        results.push({ uid, success: true, supabaseUserId: r.supabaseUserId });
      } catch (e) {
        results.push({ uid, success: false, error: (e && e.message) || String(e) });
      }
    }
    res.status(200).json({
      success: true,
      processed: results.length,
      okCount: results.filter((r) => r.success).length,
      results,
    });
  }
);

/**
 * Supabase public.users 행 → 클라이언트(userManager.js)가 기대하는 Firestore 문서 필드 형태로 역매핑.
 * supabaseUserProvision.mapFirestoreUserToRow()의 역방향이며, 해당 함수가 다루는 필드만 채운다.
 * Supabase users 테이블은 랭킹/매칭용으로 선별된 필드만 미러링하므로 원본 Firestore 문서의
 * 그 외 상세 필드(예: 알림 토큰, 주소 등)는 이 응답에 포함되지 않는다 — "안전한 하이브리드" 설계상
 * 이 엔드포인트가 실패하면 호출부가 기존 Firestore 전체 스캔으로 폴백한다.
 */
function supabaseUserRowToAdminListItem(row) {
  if (!row || !row.firebase_uid) return null;
  const out = { id: row.firebase_uid };
  if (row.name != null) out.name = row.name;
  if (row.display_name != null) out.displayName = row.display_name;
  if (row.contact != null) out.contact = row.contact;
  if (row.phone != null) out.phone = row.phone;
  if (row.email != null) out.email = row.email;
  if (row.ftp != null) out.ftp = row.ftp;
  if (row.ftp_updated_at != null) out.ftp_updated_at = row.ftp_updated_at;
  if (row.weight_kg != null) out.weight = row.weight_kg;
  if (row.birth_year != null) {
    out.birth_year = row.birth_year;
    out.birthYear = row.birth_year;
  }
  // mapGender()가 Firestore의 '남'/'여'를 Supabase enum "male"/"female"/"unknown"으로
  // 변환해 저장하므로, 클라이언트(userData.gender === '남' 등 한글 비교)와 맞추려면 역변환 필요.
  if (row.gender === "male") out.gender = "남";
  else if (row.gender === "female") out.gender = "여";
  if (row.challenge != null) out.challenge = row.challenge;
  if (row.run_challenge != null) out.run_challenge = row.run_challenge;
  if (row.sport_category != null) {
    out.category = row.sport_category;
    out.sport_category = row.sport_category;
  }
  // mapGrade()가 Firestore의 '1'/'2'/'3'을 Supabase enum "admin"/"sub_admin"/"member"로
  // 변환해 저장하므로, isStelvioAdminGrade() 등 클라이언트 권한 판별이 문자열 '1'/'2'/'3'을
  // 기대하는 것과 맞추기 위해 역변환한다 — 이 매핑을 빠뜨리면 관리자 계정도 grade="admin"으로
  // 내려가 isStelvioAdminGrade가 false를 반환해 관리자 전용 화면이 조용히 깨진다(2026-08 확인).
  if (row.grade === "admin") out.grade = "1";
  else if (row.grade === "sub_admin") out.grade = "3";
  else if (row.grade != null) out.grade = "2";
  if (row.account_status != null) out.account_status = row.account_status;
  if (row.is_active != null) out.is_active = row.is_active;
  if (row.legacy_status != null) out.status = row.legacy_status;
  if (row.expiry_date != null) out.expiry_date = row.expiry_date;
  if (row.acc_points != null) out.acc_points = row.acc_points;
  if (row.rem_points != null) out.rem_points = row.rem_points;
  if (row.last_training_date != null) out.last_training_date = row.last_training_date;
  if (row.is_private != null) out.is_private = row.is_private;
  if (row.profile_image_url != null) out.profileImageUrl = row.profile_image_url;
  if (row.max_hr != null) out.maxHr = row.max_hr;
  // 원본 Strava 토큰·Gemini API 키는 Supabase에 저장하지 않으므로, 연결 여부 boolean만
  // 클라이언트의 userHasStravaConnected()/userHasGeminiApiRegistered()가 읽는 필드명으로 매핑
  if (row.has_strava_connected != null) out.strava_connected = row.has_strava_connected;
  if (row.has_gemini_registered != null) {
    out.API_sts = row.has_gemini_registered;
    out.gemini_api_registered = row.has_gemini_registered;
  }
  if (row.ranking_favorite_user_ids != null) out.ranking_favorite_user_ids = row.ranking_favorite_user_ids;
  if (row.created_at != null) out.created_at = row.created_at;
  return out;
}

/**
 * 관리자 전용 — Firestore users 전체 스캔(약 673건, 매 로그인 시 발생) 대신 Supabase
 * public.users 미러에서 목록을 읽어 Firebase 트래픽을 줄인다. 클라이언트(apiGetUsers)는
 * 이 엔드포인트 실패 시 기존 Firestore 전체 스캔으로 자동 폴백한다(Canary 패턴).
 * GET/POST, 관리자(grade=1) ID 토큰 필요.
 */
const getAllUsersForAdminReadOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 60,
  invoker: "public",
});
exports.getAllUsersForAdminRead = onRequest(
  getAllUsersForAdminReadOptions,
  async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const db = admin.firestore();
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    const grade = await getCachedCallerGrade(db, uid);
    if (String(grade).trim() !== "1") {
      res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
      return;
    }
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    try {
      const PAGE_SIZE = 1000;
      const items = [];
      for (let page = 0; page < 50; page += 1) {
        const from = page * PAGE_SIZE;
        /* eslint-disable no-await-in-loop */
        const { data, error } = await supabase
          .from("users")
          .select("*")
          .not("firebase_uid", "is", null)
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        /* eslint-enable no-await-in-loop */
        if (error) throw error;
        for (const row of data || []) {
          const item = supabaseUserRowToAdminListItem(row);
          if (item) items.push(item);
        }
        if (!data || data.length < PAGE_SIZE) break;
      }
      res.status(200).json({ success: true, items });
    } catch (e) {
      res.status(500).json({ success: false, error: (e && e.message) || String(e) });
    }
  }
);

const deleteUserAccountConfig = supabaseDualWriteServer.appendServiceRoleSecret({
  secrets: garmin.SECRETS,
  cors: CORS_ORIGINS,
  timeoutSeconds: 120,
  memory: "512MiB",
});

exports.deleteUserAccountHttp = onRequest(
  deleteUserAccountConfig,
  async (req, res) => {
    await deleteUserAccount.handleDeleteUserAccountHttp(req, res, admin, setCorsHeaders);
  }
);

const USER_PROFILE_SYNC_FIELDS = [
  "gender",
  "sex",
  "name",
  "displayName",
  "contact",
  "phone",
  "phoneNumber",
  "tel",
  "birth_year",
  "birthYear",
  "weight",
  "weightKg",
  "weight_kg",
  "ftp",
  "challenge",
  "grade",
  "email",
  "account_status",
  "is_active",
  "status",
  "expiry_date",
  "subscription_end_date",
  "is_private",
  "profileImageUrl",
  "profile_image_url",
  "rankingFavoriteUserIds",
  "starredUsers",
  "rankingFavoritesUpdatedAt",
  "rankingFavoritesSchemaVersion",
  "strava_refresh_token",
  "strava_access_token",
  "strava_connected",
  "has_strava",
  "strava_athlete_id",
  "API_sts",
  "gemini_api_registered",
  "gemini_api_key",
];

function userProfileFieldsChanged(before, after) {
  if (!before) return true;
  return USER_PROFILE_SYNC_FIELDS.some((key) => before[key] !== after[key]);
}

/** Firestore users/{userId} 프로필 변경 → Supabase public.users 동기화 (gender 포함) */
exports.onUserProfileWritten = functions
  .runWith({ timeoutSeconds: 60, secrets: ["SUPABASE_SERVICE_ROLE_KEY"] })
  .firestore.document("users/{userId}")
  .onWrite(async (change, context) => {
    const userId = context.params.userId;
    if (!userId || !change.after.exists) return;

    const before = change.before.exists ? change.before.data() : null;
    const after = change.after.data() || {};
    if (!userProfileFieldsChanged(before, after)) return;

    try {
      // ensureAuth:true — 클라이언트의 1회성 self-provisioning 호출(가입 직후 fire-and-forget,
      // 실패해도 콘솔 경고만 남기고 조용히 무시됨)이 레이스·네트워크 오류로 실패하면 auth.users
      // 행이 영원히 생성되지 않아 이후 모든 프로필 쓰기가 users_id_fkey 위반으로 계속 실패하는
      // 영구 고장 상태가 됐다(2026-08-25, 신규가입자 다수에서 재현 확인). ensureSupabaseAuthUser는
      // 존재 여부를 먼저 확인하는 멱등 함수라 매 쓰기마다 호출해도 안전 — 이 트리거 자체를
      // self-healing하게 만들어 근본 원인을 해결한다.
      await supabaseUserProvision.upsertSupabaseUserProfileFromFirestore(admin, userId, {
        ensureAuth: true,
        requireNameContact: false,
      });
    } catch (e) {
      console.warn("[onUserProfileWritten] Supabase profile sync failed:", userId, e.message || e);
    }

    // 비공개(is_private) 변경 시: (1) 랭킹 캐시 버전 상승(클라이언트 CDN 무효화) (2) 비공개 색인 샤드 증분 유지.
    try {
      const wasPrivate = before ? privacyFlagFromFirestoreDoc(before) : false;
      const nowPrivate = privacyFlagFromFirestoreDoc(after);
      if (!before || wasPrivate !== nowPrivate) {
        const db = admin.firestore();
        await db
          .collection("ranking_meta")
          .doc("run_privacy_version")
          .set(
            {
              version: admin.firestore.FieldValue.increment(1),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              lastUserId: userId,
            },
            { merge: true }
          );
        try {
          const rankingBuildMetaSupabase = require("./rankingBuildMetaSupabase");
          await rankingBuildMetaSupabase.touchRunPrivacyVersionMeta(userId);
        } catch (eVer) {
          console.warn(
            "[onUserProfileWritten] Supabase run_privacy_version touch failed:",
            userId,
            eVer.message || eVer
          );
        }
        // 비공개 사용자 집합 인메모리 캐시 무효화(이 인스턴스) — Supabase users.is_private은
        // 위 upsertSupabaseUserProfileFromFirestore에서 이미 갱신됨. 다른 인스턴스는 TTL 내 자연 반영.
        _privateUserIdSetCache = null;
        _privateUserIdSetCacheAt = 0;
      }
    } catch (e) {
      console.warn("[onUserProfileWritten] privacy version bump failed:", userId, e.message || e);
    }
  });

/**
 * Firestore appConfig/{configId} 변경 → Supabase public.app_config 미러(dual-write).
 * Firestore가 여전히 admin 쓰기 원본 — 기존 admin 저장 경로(persistRankingReadRouting 등)를
 * 하나도 수정하지 않고 이 트리거 하나로 전부 미러링해 읽기 경로만 Supabase로 옮긴다.
 */
exports.onAppConfigWritten = functions
  .runWith({ timeoutSeconds: 30, secrets: ["SUPABASE_SERVICE_ROLE_KEY"] })
  .firestore.document("appConfig/{configId}")
  .onWrite(async (change, context) => {
    const configId = context.params.configId;
    if (!configId || !change.after.exists) return;
    try {
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      const { error } = await supabase.from("app_config").upsert(
        {
          config_key: configId,
          data: change.after.data() || {},
          updated_at: new Date().toISOString(),
        },
        { onConflict: "config_key" }
      );
      if (error) throw error;
    } catch (e) {
      console.warn("[onAppConfigWritten] Supabase mirror failed:", configId, e.message || e);
    }
  });

/**
 * 비공개 사용자 집합 캐시 새로고침 — 매일 03:20(서울).
 * Supabase 조회 자체가 상시 원천이라 재구성이라기보다 "인메모리 캐시 강제 새로고침 + 헬스체크" 역할.
 * (과거 Firestore 샤드 색인 재구성 스케줄을 대체)
 */
exports.privateUserIdsRebuildSchedule = onSchedule(
  supabaseDualWriteServer.appendServiceRoleSecret({
    schedule: "20 3 * * *",
    timeZone: "Asia/Seoul",
    timeoutSeconds: 300,
    memory: "256MiB",
  }),
  async () => {
    _privateUserIdSetCache = null;
    _privateUserIdSetCacheAt = 0;
    const set = await getPrivateUserIdSetCached(admin.firestore());
    console.log("[privateUserIdsRebuild] 완료", { total: set ? set.size : 0 });

    // http_live_* 재집계 락 문서 정리 — 만료된(untilMs < now) 락은 재사용되지 않으므로 무한 증가 방지.
    // ranking_meta 자체가 소수 문서(빌드 메타 몇 개 + 누적 락)라 전체 스캔 1회/일 비용은 낮다.
    try {
      const db = admin.firestore();
      const nowMs = Date.now();
      const snap = await db.collection("ranking_meta").get();
      let deleted = 0;
      const batch = db.batch();
      snap.docs.forEach((doc) => {
        if (!doc.id.startsWith("http_live_")) return;
        const untilMs = Number((doc.data() || {}).untilMs) || 0;
        if (untilMs > 0 && untilMs < nowMs) {
          batch.delete(doc.ref);
          deleted += 1;
        }
      });
      if (deleted > 0) await batch.commit();
      console.log("[privateUserIdsRebuild] http_live_* 락 정리 완료", { deleted });
    } catch (eLock) {
      console.warn("[privateUserIdsRebuild] http_live_* 락 정리 실패:", eLock && eLock.message);
    }
  }
);

/**
 * 관리자/내부 시크릿: 비공개 사용자 집합 캐시 즉시 새로고침(수동 보정용).
 * 인증: X-Internal-Secret 헤더 또는 grade=1 관리자.
 */
const adminRebuildPrivateUserIdsOptions = { cors: true, timeoutSeconds: 300 };
exports.adminRebuildPrivateUserIds = onRequest(
  adminRebuildPrivateUserIdsOptions,
  async (req, res) => {
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    try {
      const db = admin.firestore();
      const rawSecret =
        req.headers["x-internal-secret"] ||
        req.headers["X-Internal-Secret"] ||
        req.query.secret;
      let authorized = rawSecret === INTERNAL_SYNC_SECRET;
      if (!authorized) {
        const uid = await getUidFromRequest(req, res);
        if (!uid) return;
        const grade = await getCachedCallerGrade(db, uid);
        if (grade !== "1") {
          res.status(403).json({
            success: false,
            error: "관리자(grade=1) 또는 X-Internal-Secret 헤더가 필요합니다.",
          });
          return;
        }
        authorized = true;
      }
      const result = await rebuildPrivateUserIdShards(db);
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      console.error("[adminRebuildPrivateUserIds]", err);
      res.status(500).json({
        success: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

/**
 * 관리자(grade=1): Firestore 랭킹 공개 프로필(gender/sex, is_private, 프로필 이미지)
 * → Supabase users 백필 (배치). 트리거 배포 이전에 비공개로 설정된 사용자를 정정한다.
 * body/query: startAfterUid, maxUsers (기본 500, 최대 5000), dryRun
 */
/**
 * 평속 랭킹 — 오늘(한국 날짜) 아웃도어 Strava 라이딩만 스트림을 다시 받아 피크 평속을 채움(2026-10-24, 관리자 전용).
 * 90일 백필은 하지 않음(사용자 결정). 한 번 호출에 최대 maxRides 건, 다음 호출은 응답의 nextAfterId 로 이어서.
 */
exports.adminBackfillSpeedPeaksToday = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 3600, memory: "512MiB", invoker: "public" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== "POST") { res.status(405).json({ success: false, error: "POST만 지원합니다." }); return; }
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const todayKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dateStr || "")) ? String(body.dateStr) : todayKst;
      const maxRides = Math.max(1, Math.min(400, Number(body.maxRides) || 200));
      const afterId = String(body.afterId || "");
      const force = body.force === true; // 기준 변경 후 오늘 기록 다시 계산
      const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
      let q = supabase.from("rides")
        .select("id, user_id, activity_id, activity_type, summary_polyline")
        .eq("ride_date", dateStr).eq("source", "strava")
        .not("activity_id", "like", "garmin-%")
        .in("activity_type", ["Ride", "MountainBikeRide", "GravelRide", "EBikeRide", "EMountainBikeRide", "Velomobile"])
        .order("id", { ascending: true }).limit(maxRides);
      if (!force) q = q.is("max_1min_speed_kmh", null);
      if (afterId) q = q.gt("id", afterId);
      const { data: rides, error: rErr } = await q;
      if (rErr) throw new Error(rErr.message);
      const sbIds = [...new Set((rides || []).map((r) => r.user_id))];
      const uidMap = {};
      if (sbIds.length) {
        const { data: us } = await supabase.from("users").select("id, firebase_uid").in("id", sbIds);
        (us || []).forEach((u) => { uidMap[u.id] = u.firebase_uid; });
      }
      const db = admin.firestore();
      const tokens = {};
      let updated = 0, noData = 0, lastId = "";
      const errors = [];
      for (const r of rides || []) {
        lastId = r.id;
        const fbUid = uidMap[r.user_id];
        if (!fbUid || !r.activity_id) { noData++; continue; }
        try {
          if (!(fbUid in tokens)) {
            const us = await db.collection("users").doc(fbUid).get();
            const ud = us.exists ? us.data() || {} : {};
            let tk = ud.strava_access_token || "";
            if (!tk || Number(ud.strava_expires_at || 0) < Math.floor(Date.now() / 1000) + 300) {
              try { tk = (await refreshStravaTokenForUser(db, fbUid)).accessToken; } catch (eTk) { tk = ""; }
            }
            tokens[fbUid] = tk;
          }
          if (!tokens[fbUid]) { noData++; continue; }
          if (updated + noData > 0) await new Promise((rs) => setTimeout(rs, STRAVA_CALL_DELAY_MS));
          const streamsRes = await fetchStravaStreams(tokens[fbUid], r.activity_id);
          const sp = computeSpeedPeaksFromStreams(streamsRes, r.activity_type, false, !!String(r.summary_polyline || "").trim());
          if (!Object.keys(sp).length) { noData++; continue; }
          // 기준 변경으로 빠진 값(예: 순위 제외)은 비워서 덮어씀
          for (const m of [1, 5, 10, 20, 40, 60]) {
            for (const k of [`max_${m}min_speed_kmh`, `rank_${m}min_speed_kmh`]) if (!(k in sp)) sp[k] = null;
          }
          const { error: uErr } = await supabase.from("rides").update(sp).eq("id", r.id);
          if (uErr) throw new Error(uErr.message);
          // Supabase rides 만 갱신(이후 재동기화에서 값이 없는 로그로 덮여도 매핑이 빈 값은 싣지 않아 유지됨)
          updated++;
        } catch (e) {
          errors.push(`${r.activity_id}: ${e && e.message ? e.message : String(e)}`);
        }
      }
      res.status(200).json({
        success: true, dateStr, scanned: (rides || []).length, updated, noData,
        nextAfterId: (rides || []).length >= maxRides ? lastId : null, errors: errors.slice(0, 20),
      });
    } catch (e) {
      console.warn("[adminBackfillSpeedPeaksToday]", e.message || e);
      res.status(e.status || 500).json({ success: false, error: e.message || String(e) });
    }
  }
);

exports.adminBackfillSupabaseUserGender = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 540, memory: "1GiB" }),
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 지원합니다." });
      return;
    }

    const uid = await getUidFromRequest(req, res);
    if (!uid) return;

    try {
      await rankingReadRoutingAdmin.assertAdminGrade1(admin, uid);
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const startAfterUid = String(body.startAfterUid || req.query.startAfterUid || "").trim();
      const maxUsers = Math.max(
        1,
        Math.min(5000, Number(body.maxUsers || req.query.maxUsers || 500) || 500)
      );
      const dryRun = String(body.dryRun ?? req.query.dryRun ?? "false").toLowerCase() === "true";
      const uids = Array.isArray(body.uids) ? body.uids : [];

      const stats = await supabaseUserProvision.backfillSupabaseUserGenderFromFirestore(admin, {
        startAfterUid,
        maxUsers,
        dryRun,
        uids,
      });

      res.status(200).json({
        success: true,
        message: dryRun
          ? "Firestore gender 소스 집계 (dry-run, Supabase 미갱신)"
          : "Supabase users 프로필(gender·is_private·프로필이미지) 백필 배치 완료",
        ...stats,
      });
    } catch (e) {
      const status = e.status || 500;
      console.warn("[adminBackfillSupabaseUserGender]", e.message || e);
      res.status(status).json({
        success: false,
        error: e.message || String(e),
      });
    }
  }
);

// ---------- 대회 선착순 대행 신청 (Upstash Redis 원자적 슬롯 제어 + 토스페이먼츠 가상계좌) ----------

const RACE_APPLICATIONS_COLLECTION = "race_applications";
const RACE_COMPETITIONS_COLLECTION = "competitions";
const RACE_WAITLIST_COLLECTION = "race_waitlist";
const TOSS_WEBHOOK_RETRIES_COLLECTION = "toss_webhook_retries";
/** 가상계좌 발급 은행 기본값 — 대회 문서에 bankAllowlist가 없을 때만 사용(운영 시 competitions.bankAllowlist[0] 권장) */
const DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE = "20"; // 우리은행 — Toss bank 코드는 실제 콘솔에서 재확인 필요
const DEFAULT_VIRTUAL_ACCOUNT_VALID_HOURS = 1;
/** 미입금 자동 취소 배치 1회 처리 상한(타임아웃 방지) */
const RACE_UNPAID_CLEANUP_BATCH_LIMIT = 200;
/** 마감 이후 취소로 자리가 나면 대기자 1순위에게 신청하기를 열어 두는 시간 — 응답 없으면 다음 순위로 승격 */
const RACE_WAITLIST_INVITE_VALID_HOURS = 24;

/** 참가 취소 환불 규정 — 프론트(competitionBottomSheet.js)의 동일 공식과 반드시 맞춰 유지 */
const COMPETITION_REFUND_FEE_KRW = 440;
const COMPETITION_REFUND_D30_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 참가 취소 환불 규정 계산.
 * - 100% 환불: 대회 접수 기간(~closesAt) 내 취소 — 수수료 440원 차감
 * - 부분 환불(50%): 접수 종료 이후 ~ 대회 개최 D-30일까지 — 50% 후 수수료 440원 차감
 * - 환불 불가: D-30일 이후 취소(대회 당일 불참 포함)
 * @param {number} amount 원래 결제 금액
 * @param {number|null} closesAtMs 접수 마감 시각(ms)
 * @param {number|null} raceDateMs 대회 개최 시각(ms)
 * @param {number} nowMs
 */
function computeCompetitionRefundPolicy(amount, closesAtMs, raceDateMs, nowMs) {
  const amt = Math.max(0, Number(amount) || 0);
  if (closesAtMs != null && nowMs <= closesAtMs) {
    return {
      tier: "FULL",
      refundAmount: Math.max(0, amt - COMPETITION_REFUND_FEE_KRW),
      label: "100% 환불(수수료 " + COMPETITION_REFUND_FEE_KRW + "원 차감)",
    };
  }
  if (raceDateMs != null && nowMs <= raceDateMs - COMPETITION_REFUND_D30_MS) {
    return {
      tier: "PARTIAL",
      refundAmount: Math.max(0, Math.floor(amt * 0.5) - COMPETITION_REFUND_FEE_KRW),
      label: "50% 환불(수수료 " + COMPETITION_REFUND_FEE_KRW + "원 차감)",
    };
  }
  return { tier: "NONE", refundAmount: 0, label: "환불 불가(대회 개최 30일 전 이후 취소)" };
}

function appendRaceSecrets(options) {
  const o = Object.assign({}, options);
  o.secrets = Array.isArray(o.secrets) ? o.secrets.slice() : [];
  [tossSecretKeySecret, upstashRedisRestUrlSecret, upstashRedisRestTokenSecret].forEach((s) => {
    if (!o.secrets.includes(s)) o.secrets.push(s);
  });
  return o;
}

function raceRedisConn() {
  return {
    restUrl: upstashRedisRestUrlSecret.value(),
    restToken: upstashRedisRestTokenSecret.value(),
  };
}

function raceTossSecretKey() {
  return tossSecretKeySecret.value();
}

/** 상태 변경 원장(감사 추적) — PointRewardService.processRidingReward와 동일 read-then-write-plus-ledger 패턴 */
function writeRaceLedgerEntry(db, applicationRef, payload) {
  return db.collection(RACE_APPLICATIONS_COLLECTION).doc(applicationRef.id).collection("history").add({
    ...payload,
    created_at: admin.firestore.FieldValue.serverTimestamp(),
  });
}

function writeTossWebhookRetry(db, payload) {
  return db.collection(TOSS_WEBHOOK_RETRIES_COLLECTION).add({
    ...payload,
    status_queue: "pending",
    created_at: admin.firestore.FieldValue.serverTimestamp(),
    processed_at: null,
  });
}

/** Authorization: Bearer <idToken> 검증 — 관리자 비밀번호 초기화 엔드포인트와 동일 패턴(index.js:592-606) */
async function verifyRaceRequestAuth(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    const err = new Error("로그인이 필요합니다.");
    err.status = 401;
    throw err;
  }
  const idToken = authHeader.split("Bearer ")[1];
  try {
    return await admin.auth().verifyIdToken(idToken);
  } catch (e) {
    const err = new Error("로그인이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.");
    err.status = 401;
    throw err;
  }
}

function raceOrderIdFor(competitionId, uid) {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `race_${competitionId}_${uid}_${ts}${rand}`.slice(0, 64);
}

const RACE_APPLICANT_GENDER = ["M", "F"];
const RACE_APPLICANT_NATIONALITY = ["DOMESTIC", "FOREIGN"];
const RACE_APPLICANT_DIVISION = {
  RUN: ["FULL", "HALF", "10K", "5K"],
  CYCLE: ["GRANFONDO", "MEDIOFONDO"],
};
const RACE_APPLICANT_SIZE = ["S", "M", "L", "XL", "XXL"];
const RACE_APPLICANT_START_GROUP = ["A", "B", "C", "D", "E"];
const RACE_APPLICANT_BLOOD_TYPE = [
  "RH+A", "RH+B", "RH+O", "RH+AB", "RH-A", "RH-B", "RH-O", "RH-AB",
];
const RACE_PHONE_RE = /^010-\d{4}-\d{4}$/;

/**
 * 신청서(competitionApplicationForm.js) 제출값 서버측 검증 — 클라이언트 검증을 우회해 직접 호출하는
 * 경우를 대비한 방어적 검증이므로 화이트리스트에 없는 값은 전부 거부하고, 통과한 필드만 저장한다.
 */
function validateRaceApplicant(applicant, category) {
  const a = applicant && typeof applicant === "object" ? applicant : {};
  const name = String(a.name || "").trim().slice(0, 50);
  const birth6 = String(a.birth6 || "").trim();
  const phone = String(a.phone || "").trim();
  const zipCode = String(a.zipCode || "").trim();
  const address1 = String(a.address1 || "").trim().slice(0, 200);
  const address2 = String(a.address2 || "").trim().slice(0, 200);
  const emergencyName = String(a.emergencyName || "").trim().slice(0, 50);
  const emergencyRelation = String(a.emergencyRelation || "").trim().slice(0, 30);
  const emergencyPhone = String(a.emergencyPhone || "").trim();
  const medicalNote = String(a.medicalNote || "").trim().slice(0, 500);
  const divisionWhitelist = category === "CYCLE" ? RACE_APPLICANT_DIVISION.CYCLE : RACE_APPLICANT_DIVISION.RUN;

  if (!name) return { error: "이름을 입력해 주세요." };
  if (!RACE_APPLICANT_GENDER.includes(a.gender)) return { error: "성별을 선택해 주세요." };
  if (!/^\d{6}$/.test(birth6)) return { error: "생년월일 6자리를 정확히 입력해 주세요." };
  if (!RACE_APPLICANT_NATIONALITY.includes(a.nationality)) return { error: "국적을 선택해 주세요." };
  if (!RACE_PHONE_RE.test(phone)) return { error: "휴대전화 번호를 정확히 입력해 주세요." };
  if (!zipCode || !address1) return { error: "배송지 주소를 입력해 주세요." };
  if (!address2) return { error: "상세 주소를 입력해 주세요." };
  if (!divisionWhitelist.includes(a.division)) return { error: "참가 부문을 선택해 주세요." };
  if (!RACE_APPLICANT_SIZE.includes(a.size)) return { error: "기념품 사이즈를 선택해 주세요." };
  if (!RACE_APPLICANT_START_GROUP.includes(a.startGroup)) return { error: "출발 그룹을 선택해 주세요." };
  if (!emergencyName) return { error: "비상 연락처 이름을 입력해 주세요." };
  if (!emergencyRelation) return { error: "참가자와의 관계를 입력해 주세요." };
  if (!RACE_PHONE_RE.test(emergencyPhone)) return { error: "비상 연락처 번호를 정확히 입력해 주세요." };
  if (emergencyPhone === phone) return { error: "비상 연락처는 본인의 연락처와 동일할 수 없습니다." };
  if (!RACE_APPLICANT_BLOOD_TYPE.includes(a.bloodType)) return { error: "혈액형을 선택해 주세요." };
  if (a.agreements && a.agreements.privacyCollect && a.agreements.privacyThirdParty && a.agreements.medicalWaiver) {
    // ok
  } else {
    return { error: "필수 약관에 모두 동의해 주세요." };
  }

  return {
    data: {
      name, gender: a.gender, birth6, nationality: a.nationality,
      phone, zipCode, address1, address2,
      division: a.division, size: a.size, startGroup: a.startGroup,
      emergencyName, emergencyRelation, emergencyPhone,
      bloodType: a.bloodType, medicalNote,
      agreements: { privacyCollect: true, privacyThirdParty: true, medicalWaiver: true },
    },
  };
}

/**
 * 마감(SOLD_OUT) 시 대기자 명단에 자동 등록 — 이미 대기중/초대된 건이 있으면 중복 등록하지 않는다.
 * competitionId+userId 등가 필터만 사용해 복합 인덱스 없이 조회(status는 클라이언트 측에서 필터).
 */
async function joinCompetitionWaitlistIfNotAlready(db, competitionId, uid) {
  const existingSnap = await db
    .collection(RACE_WAITLIST_COLLECTION)
    .where("competitionId", "==", competitionId)
    .where("userId", "==", uid)
    .get();
  const active = existingSnap.docs.find((d) => {
    const status = (d.data() || {}).status;
    return status === "WAITING" || status === "INVITED";
  });
  if (active) return active.id;

  const ref = await db.collection(RACE_WAITLIST_COLLECTION).add({
    competitionId,
    userId: uid,
    status: "WAITING",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    invitedAt: null,
    inviteExpiresAt: null,
    convertedApplicationId: null,
  });
  return ref.id;
}

/**
 * 접수 마감(closesAt 경과) 이후에 슬롯이 반환되면, 정상 선착순으로는 아무도 잡을 수 없으므로
 * 대기자 1순위(가장 먼저 등록한 WAITING 건)를 24시간 동안 신청 가능하도록 초대(INVITED)한다.
 * 접수가 아직 열려 있으면(마감 전) 그냥 반환 — 그 경우는 일반 선착순 재신청으로 충분하다.
 */
async function inviteNextWaitlistEntryIfClosed(db, competitionId) {
  const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(competitionId).get();
  if (!compSnap.exists) return;
  const comp = compSnap.data() || {};
  const closesAtMs = comp.closesAt && comp.closesAt.toMillis ? comp.closesAt.toMillis() : null;
  if (closesAtMs == null || Date.now() <= closesAtMs) return;

  const snap = await db
    .collection(RACE_WAITLIST_COLLECTION)
    .where("competitionId", "==", competitionId)
    .where("status", "==", "WAITING")
    .orderBy("createdAt", "asc")
    .limit(1)
    .get();
  if (snap.empty) return;

  const ref = snap.docs[0].ref;
  await db.runTransaction(async (tx) => {
    const fresh = await tx.get(ref);
    if (!fresh.exists || (fresh.data() || {}).status !== "WAITING") return; // 이미 처리됨(멱등)
    tx.update(ref, {
      status: "INVITED",
      invitedAt: admin.firestore.FieldValue.serverTimestamp(),
      inviteExpiresAt: admin.firestore.Timestamp.fromMillis(
        Date.now() + RACE_WAITLIST_INVITE_VALID_HOURS * 3600 * 1000
      ),
    });
  });
}

/**
 * 대회 잔여 인원 리컨실 — Redis INCR/DECR는 취소·롤백 시 releaseSlot 호출이 일시적으로 실패하면
 * (네트워크 오류 등) 재시도·복구 수단이 없어 "Firestore는 취소됐는데 Redis 카운트만 안 줄어드는"
 * 드리프트가 쌓일 수 있다. Firestore의 실제 유효 신청 건수(PAYMENT_WAITING·PAYMENT_COMPLETED)를
 * 신뢰 원본으로 삼아 Redis 카운트를 그 값으로 직접 맞춘다(scheduledReconcileCompetitionSlots·수동 트리거 공용).
 */
async function reconcileCompetitionSlotCount(db, competitionId, preloadedComp) {
  let comp = preloadedComp;
  if (!comp) {
    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(competitionId).get();
    if (!compSnap.exists) return null;
    comp = compSnap.data() || {};
  }
  const redisKey = comp.redisKey || `race:${competitionId}:count`;

  const appsSnap = await db
    .collection(RACE_APPLICATIONS_COLLECTION)
    .where("competitionId", "==", competitionId)
    .get();
  const actualCount = appsSnap.docs.filter((d) => {
    const status = (d.data() || {}).status;
    return status === "PAYMENT_WAITING" || status === "PAYMENT_COMPLETED";
  }).length;

  const conn = raceRedisConn();
  const before = await raceRedisClient.getSlotCount(conn, redisKey);
  await raceRedisClient.setSlotCount(conn, redisKey, actualCount);
  return { competitionId, redisKey, before, after: actualCount };
}

/**
 * 관리자 수동 트리거 — 특정 대회의 잔여 인원을 즉시 재계산해 Redis 카운트를 바로잡는다.
 * 매시 정각 스케줄(scheduledReconcileCompetitionSlots)을 기다리지 않고 바로 확인·수정할 때 사용.
 */
const reconcileCompetitionSlotsOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.reconcileCompetitionSlots = onRequest(reconcileCompetitionSlotsOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  const db = admin.firestore();
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const competitionId = String(body.competitionId || "").trim();
    if (!competitionId) {
      res.status(400).json({ success: false, error: "competitionId가 필요합니다." });
      return;
    }

    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(competitionId).get();
    if (!compSnap.exists) {
      res.status(404).json({ success: false, error: "존재하지 않는 대회입니다." });
      return;
    }
    const comp = compSnap.data() || {};

    const userSnap = await db.collection("users").doc(decoded.uid).get();
    const userData = userSnap.exists ? userSnap.data() || {} : {};
    // 관리자이거나 이 대회의 생성자 본인만 재계산할 수 있다(생성자 화면에서도 동일 버튼을 노출하므로).
    const isAdminUser = String(userData.grade) === "1";
    const isOwner = comp.createdBy === decoded.uid;
    if (!isAdminUser && !isOwner) {
      res.status(403).json({ success: false, error: "관리자 또는 대회 생성자만 사용할 수 있습니다." });
      return;
    }

    const result = await reconcileCompetitionSlotCount(db, competitionId, comp);
    if (!result) {
      res.status(404).json({ success: false, error: "존재하지 않는 대회입니다." });
      return;
    }
    res.status(200).json(Object.assign({ success: true }, result));
  } catch (e) {
    const status = e.status || 500;
    console.error("[reconcileCompetitionSlots]", e && e.message ? e.message : e);
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 대회 신청 접수 알림톡 전용 HTTPS 릴레이 (VPC + ALL_TRAFFIC egress).
 * openRidingMeetupAlimtalk.js·meetupInviteAlimtalkHttpsRelay와 동일한 이유로 분리한다: applyForCompetition은
 * VPC egress가 없어 알리고 kakaoapi 호출 시 IP 화이트리스트 미등록으로 code=-99가 날 수 있으므로,
 * 결제(가상계좌)·Firestore 기록까지 끝난 뒤 이 릴레이에만 알림톡 발송을 위임한다.
 * receiverPhone/displayName/subject/message는 호출측(applyForCompetition)이 이미 완성해서 넘긴다
 * (missionSubscriptionAlimtalkHttpsRelay와 동일한 "범용 단건 발송" 구조 — 대회 데이터를 릴레이가 다시 조회하지 않음).
 */
const competitionApplyAlimtalk = require("./competitionApplyAlimtalk");
const marketNegoAlimtalk = require("./marketNegoAlimtalk");
const aligoKakaoNatEgress = require("./lib/aligoKakaoNatEgress");
const { sendAlimtalkUnified } = require("./lib/aligoAlimtalkUnified");
const { scrubAligoCredential: scrubAligoCredentialForRace } = require("./lib/aligoCredentials");

exports.competitionApplyAlimtalkHttpsRelay = onRequest(
  {
    ...aligoKakaoNatEgress.ALIGO_KAKAO_CLOUD_FUNCTIONS_VPC_EGRESS_OPTS,
    timeoutSeconds: 60,
    memory: "256MiB",
    cors: false,
    secrets: [competitionAlimRelaySecret, aligoApiKeySecret, aligoUserIdSecret, aligoTokenSecret],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }
    let expectedRelay;
    try {
      expectedRelay = scrubAligoCredentialForRace(competitionAlimRelaySecret.value());
    } catch (e) {
      res.status(500).json({ ok: false, error: "COMPETITION_ALIM_RELAY_SECRET 없음" });
      return;
    }
    const gotRelay = String(req.headers["x-competition-alim-relay-secret"] || "").trim();
    if (!expectedRelay || gotRelay !== expectedRelay) {
      res.status(403).json({ ok: false, error: "Forbidden" });
      return;
    }

    // 알리고 인증 Secret을 process.env로 주입 (loadCompetitionAlimtalkConfig가 동일 패턴으로 읽음)
    try {
      process.env.ALIGO_API_KEY = scrubAligoCredentialForRace(aligoApiKeySecret.value()) || process.env.ALIGO_API_KEY;
      process.env.ALIGO_USER_ID = scrubAligoCredentialForRace(aligoUserIdSecret.value()) || process.env.ALIGO_USER_ID;
      process.env.ALIGO_TOKEN = scrubAligoCredentialForRace(aligoTokenSecret.value()) || process.env.ALIGO_TOKEN;
    } catch (eEnv) {
      // Secret 미설정 시 이후 loadCompetitionAlimtalkConfig에서 missing 필드로 명확히 실패
    }

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const receiverPhone = String(body.receiverPhone || "").trim();
    const displayName = String(body.displayName || "").trim();
    const subject = String(body.subject || "").trim();
    const message = String(body.message || "").trim();
    if (!receiverPhone || !subject || !message) {
      res.status(400).json({ ok: false, error: "MISSING_FIELDS" });
      return;
    }

    try {
      const db = admin.firestore();
      const cfg = await competitionApplyAlimtalk.loadCompetitionAlimtalkConfig(db);
      await sendAlimtalkUnified(cfg, {
        receiverPhone,
        displayName,
        subject,
        message,
        templateKind: "competition_signup",
        logTag: "[competitionApplyAlimtalk vpc-relay]",
      });
      res.status(200).json({ ok: true });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      console.error("[competitionApplyAlimtalkHttpsRelay]", msg);
      res.status(500).json({ ok: false, error: msg });
    }
  }
);

/**
 * 중고랜드 알림톡 릴레이(UK_6794) — competitionApplyAlimtalkHttpsRelay와 동일 구조·이유.
 * tossPaymentWebhook(입금 확인 웹훅)처럼 VPC egress를 붙이기엔 리스크가 큰(결제 웹훅, 다른
 * 목적의 외부 호출도 함께 함) 서버 쪽 트리거에서, receiverPhone/displayName/subject/message를
 * 이미 완성해서 넘기면 이 릴레이가 그대로 알리고에 전달한다(범용 단건 발송 — 대상 데이터를
 * 릴레이가 다시 조회하지 않음). notifyMarketNegoRequest/notifyMarketDirectDealRequest는 구매자의
 * Firebase ID 토큰으로 직접 인증되는 별개 경로라 이 릴레이를 쓰지 않는다(자체 VPC egress 보유).
 */
exports.marketAlimtalkHttpsRelay = onRequest(
  {
    ...aligoKakaoNatEgress.ALIGO_KAKAO_CLOUD_FUNCTIONS_VPC_EGRESS_OPTS,
    timeoutSeconds: 60,
    memory: "256MiB",
    cors: false,
    secrets: [marketAlimRelaySecret, aligoApiKeySecret, aligoUserIdSecret, aligoTokenSecret],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }
    let expectedRelay;
    try {
      expectedRelay = scrubAligoCredentialForRace(marketAlimRelaySecret.value());
    } catch (e) {
      res.status(500).json({ ok: false, error: "MARKET_ALIM_RELAY_SECRET 없음" });
      return;
    }
    const gotRelay = String(req.headers["x-market-alim-relay-secret"] || "").trim();
    if (!expectedRelay || gotRelay !== expectedRelay) {
      res.status(403).json({ ok: false, error: "Forbidden" });
      return;
    }

    try {
      process.env.ALIGO_API_KEY = scrubAligoCredentialForRace(aligoApiKeySecret.value()) || process.env.ALIGO_API_KEY;
      process.env.ALIGO_USER_ID = scrubAligoCredentialForRace(aligoUserIdSecret.value()) || process.env.ALIGO_USER_ID;
      process.env.ALIGO_TOKEN = scrubAligoCredentialForRace(aligoTokenSecret.value()) || process.env.ALIGO_TOKEN;
    } catch (eEnv) {
      // Secret 미설정 시 이후 loadMarketAlimtalkConfig에서 missing 필드로 명확히 실패
    }

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const receiverPhone = String(body.receiverPhone || "").trim();
    const displayName = String(body.displayName || "").trim();
    const subject = String(body.subject || "").trim();
    const message = String(body.message || "").trim();
    if (!receiverPhone || !subject || !message) {
      res.status(400).json({ ok: false, error: "MISSING_FIELDS" });
      return;
    }

    try {
      const db = admin.firestore();
      const cfg = await marketNegoAlimtalk.loadMarketAlimtalkConfig(db);
      await sendAlimtalkUnified(cfg, {
        receiverPhone,
        displayName,
        subject,
        message,
        templateKind: "market_progress",
        logTag: "[marketAlimtalkHttpsRelay]",
      });
      res.status(200).json({ ok: true });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      console.error("[marketAlimtalkHttpsRelay]", msg);
      res.status(500).json({ ok: false, error: msg });
    }
  }
);

/**
 * 대회 신청 — Redis 원자적 슬롯 예약 → 성공 시에만 토스 가상계좌 발급 → Firestore 기록.
 * 정원 초과는 에러가 아니라 { success:false, reason:'SOLD_OUT' } 정상 응답으로 처리한다(폭주 시 5xx 방지).
 * applicant(신청서 — competitionApplicationForm.js)는 서버에서도 화이트리스트 재검증 후 저장하며,
 * 신청 접수 알림톡(UJ_6279, competitionApplyAlimtalkHttpsRelay)을 신청 완료 직후 발송한다.
 * 마감(closesAt) 이후라도 대기자 1순위로 초대(INVITED)되어 있고 초대가 만료되지 않았다면 예외적으로
 * 신청을 허용한다(대기자 우선 구제) — 관리자가 명시적으로 닫은 대회(status!=='open')는 예외 없이 막는다.
 */
const applyForCompetitionOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 60 });
applyForCompetitionOptions.secrets.push(competitionAlimRelaySecret);
exports.applyForCompetition = onRequest(applyForCompetitionOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  const db = admin.firestore();
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const competitionId = String(body.competitionId || "").trim();
    if (!competitionId) {
      res.status(400).json({ success: false, error: "competitionId가 필요합니다." });
      return;
    }

    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(competitionId).get();
    if (!compSnap.exists) {
      res.status(404).json({ success: false, error: "존재하지 않는 대회입니다." });
      return;
    }
    const comp = compSnap.data() || {};
    const nowMs = Date.now();
    const opensAtMs = comp.opensAt && comp.opensAt.toMillis ? comp.opensAt.toMillis() : null;
    const closesAtMs = comp.closesAt && comp.closesAt.toMillis ? comp.closesAt.toMillis() : null;
    const isAdminClosed = comp.status !== "open";
    const isNotYetOpen = opensAtMs != null && nowMs < opensAtMs;
    const isPastDeadline = closesAtMs != null && nowMs > closesAtMs;

    // 마감 이후라도 본인이 대기자 1순위로 초대(INVITED)되어 있고 그 초대가 아직 유효하면 구제 신청을 허용한다.
    let waitlistInvite = null;
    if (isPastDeadline && !isAdminClosed && !isNotYetOpen) {
      const inviteSnap = await db
        .collection(RACE_WAITLIST_COLLECTION)
        .where("competitionId", "==", competitionId)
        .where("userId", "==", uid)
        .get();
      waitlistInvite =
        inviteSnap.docs
          .map((d) => Object.assign({ id: d.id }, d.data()))
          .find((w) => {
            if (w.status !== "INVITED") return false;
            const expiresMs = w.inviteExpiresAt && w.inviteExpiresAt.toMillis ? w.inviteExpiresAt.toMillis() : null;
            return expiresMs != null && expiresMs > nowMs;
          }) || null;
    }

    if (isAdminClosed || isNotYetOpen || (isPastDeadline && !waitlistInvite)) {
      res.status(200).json({ success: false, reason: "CLOSED", error: "접수 기간이 아닙니다." });
      return;
    }

    // 클럽 전용 제한(restrictedToGroupId) — 해당 클럽 멤버이면서 가입 기간(membership_expires_at)이
    // 유효한 경우에만 신청 허용. 클럽 자체는 Supabase riding_group_members가 정본(functions/ridingGroupSupabaseWrites.js 참고).
    if (comp.restrictedToGroupId) {
      let eligible = false;
      try {
        const groupUuid = supabaseGroupDualWrite.resolveRidingGroupUuid(String(comp.restrictedToGroupId));
        const userUuid = groupUuid ? supabaseGroupDualWrite.resolveUserUuid(uid) : null;
        if (groupUuid && userUuid) {
          const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
          const { data: memberRow } = await supabase
            .from("riding_group_members")
            .select("membership_expires_at")
            .eq("group_id", groupUuid)
            .eq("user_id", userUuid)
            .maybeSingle();
          if (memberRow) {
            const exp = memberRow.membership_expires_at;
            const todayYmd = new Date().toISOString().slice(0, 10);
            eligible = !exp || String(exp).slice(0, 10) >= todayYmd;
          }
        }
      } catch (eligErr) {
        console.warn("[applyForCompetition] 클럽 제한 확인 실패:", eligErr.message || eligErr);
      }
      if (!eligible) {
        res.status(200).json({
          success: false,
          reason: "NOT_ELIGIBLE",
          error: "이 대회는 클럽 회원(가입 기간 유효)만 신청할 수 있습니다.",
        });
        return;
      }
    }

    const applicantResult = validateRaceApplicant(body.applicant, comp.category === "CYCLE" ? "CYCLE" : "RUN");
    if (applicantResult.error) {
      res.status(400).json({ success: false, error: applicantResult.error });
      return;
    }
    const applicant = applicantResult.data;

    // 중복 신청 방지: 이미 대기중/완료된 신청이 있으면 그대로 반환(재시도로 인한 이중 결제 방지)
    const dupSnap = await db
      .collection(RACE_APPLICATIONS_COLLECTION)
      .where("userId", "==", uid)
      .where("competitionId", "==", competitionId)
      .where("status", "in", ["PAYMENT_WAITING", "PAYMENT_COMPLETED"])
      .limit(1)
      .get();
    if (!dupSnap.empty) {
      const existingDoc = dupSnap.docs[0];
      const existing = existingDoc.data() || {};
      const dueMs =
        existing.paymentDueAt && existing.paymentDueAt.toMillis ? existing.paymentDueAt.toMillis() : null;
      const isExpiredWaiting = existing.status === "PAYMENT_WAITING" && dueMs != null && dueMs <= nowMs;

      if (!isExpiredWaiting) {
        res.status(200).json({
          success: true,
          alreadyApplied: true,
          applicationId: existingDoc.id,
          status: existing.status,
          virtualAccount: existing.virtualAccount || null,
          amount: existing.amount,
        });
        return;
      }

      // 입금 기한이 지난 대기중 건 — cancelUnpaidCompetitionApplications(15분 주기) 처리 전에 재신청한 경우,
      // 만료된 옛 가상계좌를 그대로 돌려주지 않도록 즉시 취소 처리하고 슬롯을 반환한 뒤 아래에서 새로 발급한다.
      let releasedExpiredSlot = false;
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(existingDoc.ref);
        const fresh = freshSnap.data() || {};
        if (fresh.status !== "PAYMENT_WAITING") return; // 그 사이 입금 확인·취소됨(멱등)
        tx.update(existingDoc.ref, {
          status: "CANCELED_UNPAID",
          redisSlotConsumed: false,
          canceledAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        releasedExpiredSlot = fresh.redisSlotConsumed !== false;
      });
      await writeRaceLedgerEntry(db, existingDoc.ref, { event: "CANCELED_UNPAID", reason: "reapply_after_expiry" });
      if (releasedExpiredSlot) {
        const expiredRedisKey = existing.redisKey || `race:${competitionId}:count`;
        await raceRedisClient.releaseSlot(raceRedisConn(), expiredRedisKey).catch((releaseErr) => {
          console.error(
            "[applyForCompetition] 만료 건 slot release 실패(수동 확인 필요):",
            expiredRedisKey,
            releaseErr.message
          );
        });
      }
      // 반환하지 않고 아래 신규 신청 플로우(슬롯 재예약 + 신규 가상계좌 발급)로 계속 진행한다.
    }

    const redisKey = comp.redisKey || `race:${competitionId}:count`;
    const capacity = Number(comp.capacity) || 0;
    const conn = raceRedisConn();
    const reserved = await raceRedisClient.reserveSlot(conn, redisKey, capacity);
    if (reserved === raceRedisClient.SOLD_OUT) {
      await joinCompetitionWaitlistIfNotAlready(db, competitionId, uid).catch((waitlistErr) => {
        console.error("[applyForCompetition] 대기자 등록 실패(수동 확인 필요):", competitionId, waitlistErr.message);
      });
      res.status(200).json({ success: false, reason: "SOLD_OUT", error: "마감되었습니다.", waitlisted: true });
      return;
    }

    // Redis 슬롯 확보 이후에는 반드시 성공 응답을 주거나, 실패 시 slot을 반환(release)해야 한다.
    try {
      const userSnap = await db.collection("users").doc(uid).get();
      const userData = userSnap.exists ? userSnap.data() || {} : {};
      // 가상계좌 예금주 표시명은 실제 참가자 이름(신청서)을 우선한다 — 앱 프로필명(닉네임)과 다를 수 있음
      const customerName = String(applicant.name || userData.name || userData.displayName || "STELVIO 회원").slice(0, 100);
      const orderId = raceOrderIdFor(competitionId, uid);
      const amount = Number(comp.entryFee) || 0;
      const bank =
        (Array.isArray(comp.bankAllowlist) && comp.bankAllowlist[0]) ||
        DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE;
      const validHours = Number(comp.validHours) > 0 ? Number(comp.validHours) : DEFAULT_VIRTUAL_ACCOUNT_VALID_HOURS;

      const payment = await tossPaymentsClient.issueVirtualAccount(raceTossSecretKey(), {
        amount,
        orderId,
        orderName: String(comp.title || "대회 참가 신청").slice(0, 100),
        customerName,
        bank,
        validHours,
      });

      const va = payment.virtualAccount || {};
      // Toss virtualAccount 응답에는 은행 "이름" 필드가 없고 bankCode만 내려온다 — 직접 매핑해서 채운다
      // (그대로 두면 알림톡·앱 화면 모두 "입금 은행 : "이 빈 값으로 표시됨).
      const bankNameKo = competitionApplyAlimtalk.resolveBankNameKo(va.bankCode || bank);
      const paymentDueMs = va.dueDate ? new Date(va.dueDate).getTime() : nowMs + validHours * 3600 * 1000;

      const appRef = db.collection(RACE_APPLICATIONS_COLLECTION).doc();
      await appRef.set({
        userId: uid,
        competitionId,
        status: "PAYMENT_WAITING",
        redisSlotConsumed: true,
        redisKey,
        tossOrderId: orderId,
        tossPaymentKey: payment.paymentKey || null,
        /* secret은 virtualAccount 안이 아니라 Payment 객체 최상위 필드다(토스 공식 문서 확인,
           2026-08) — va.secret으로 읽으면 항상 undefined라 웹훅의 secret 검증이 매번
           실패하고, 입금이 실제로 확인돼도 PAYMENT_COMPLETED로 못 넘어가는 버그였다. */
        tossVirtualAccountSecret: payment.secret || null,
        virtualAccount: {
          bankCode: va.bankCode || bank,
          bankName: bankNameKo || null,
          accountNumber: va.accountNumber || null,
          dueDate: va.dueDate || null,
        },
        amount,
        applicant,
        refundAccount: null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        paymentDueAt: admin.firestore.Timestamp.fromMillis(paymentDueMs),
        paidAt: null,
        canceledAt: null,
      });
      await writeRaceLedgerEntry(db, appRef, { event: "APPLIED", orderId, amount });
      if (waitlistInvite) {
        await db
          .collection(RACE_WAITLIST_COLLECTION)
          .doc(waitlistInvite.id)
          .update({ status: "CONVERTED", convertedApplicationId: appRef.id })
          .catch((werr) => {
            console.error("[applyForCompetition] 대기자 전환 처리 실패(수동 확인 필요):", waitlistInvite.id, werr.message);
          });
      }

      // 신청 접수 알림톡 — 결제/Firestore 기록이 끝난 뒤에만 시도. 실패해도 신청 자체는 이미 성공했으므로
      // 아래 성공 응답을 막지 않고 appRef에 결과만 기록한다(라이딩 모임 meetupInviteAlimtalkSummary와 동일 관례).
      try {
        const userNameForAlim = String(userData.name || userData.displayName || applicant.name || "STELVIO 회원");
        const message = competitionApplyAlimtalk.buildCompetitionApplyAlimtalkMessage({
          userName: userNameForAlim,
          competitionName: comp.title || "대회",
          competitionDivision: competitionApplyAlimtalk.formatCompetitionDivisionKo(comp.category, applicant.division),
          applicantName: applicant.name,
          paymentAmount: amount,
          bankName: bankNameKo || "",
          accountNumber: va.accountNumber || "",
          accountHolderName: customerName,
          paymentDueDate: competitionApplyAlimtalk.formatPaymentDueDateKo(va.dueDate),
        });
        const relayUrl =
          process.env.COMPETITION_ALIM_RELAY_URL ||
          "https://asia-northeast3-stelvio-ai.cloudfunctions.net/competitionApplyAlimtalkHttpsRelay";
        const ac = new AbortController();
        const relayTimeout = setTimeout(() => ac.abort(), 10000);
        let relayResp;
        try {
          relayResp = await fetch(relayUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-competition-alim-relay-secret": competitionAlimRelaySecret.value(),
            },
            body: JSON.stringify({
              receiverPhone: applicant.phone,
              displayName: applicant.name,
              subject: competitionApplyAlimtalk.COMPETITION_APPLY_ALIM_SUBJECT_KO,
              message,
            }),
            signal: ac.signal,
          });
        } finally {
          clearTimeout(relayTimeout);
        }
        const relayJson = await relayResp.json().catch(() => ({}));
        await appRef.set(
          {
            alimtalk_sent: !!(relayResp.ok && relayJson && relayJson.ok),
            alimtalk_error: relayResp.ok && relayJson && relayJson.ok ? null : String((relayJson && relayJson.error) || relayResp.status),
            alimtalkAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      } catch (alimErr) {
        console.error("[applyForCompetition] 신청 접수 알림톡 발송 실패(수동 확인 필요):", appRef.id, alimErr.message);
        await appRef
          .set(
            {
              alimtalk_sent: false,
              alimtalk_error: alimErr.message || String(alimErr),
              alimtalkAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          )
          .catch(() => {});
      }

      res.status(200).json({
        success: true,
        applicationId: appRef.id,
        virtualAccount: {
          bankName: bankNameKo || null,
          accountNumber: va.accountNumber || null,
          dueDate: va.dueDate || null,
        },
        amount,
      });
    } catch (issueErr) {
      // 가상계좌 발급 실패 — 예약한 슬롯을 반드시 반환(마감 오탐 방지)
      await raceRedisClient.releaseSlot(conn, redisKey).catch((releaseErr) => {
        console.error("[applyForCompetition] slot release 실패(수동 확인 필요):", redisKey, releaseErr.message);
      });
      throw issueErr;
    }
  } catch (e) {
    const status = e.status || 500;
    console.error("[applyForCompetition]", e && e.message ? e.message : e);
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/** 대회 카드용 잔여 인원 표시 — Redis 카운트만 읽는 가벼운 GET, 부작용 없음 */
const getCompetitionStatusOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.getCompetitionStatus = onRequest(getCompetitionStatusOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  try {
    const competitionId = String((req.query && req.query.competitionId) || "").trim();
    if (!competitionId) {
      res.status(400).json({ success: false, error: "competitionId가 필요합니다." });
      return;
    }
    const db = admin.firestore();
    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(competitionId).get();
    if (!compSnap.exists) {
      res.status(404).json({ success: false, error: "존재하지 않는 대회입니다." });
      return;
    }
    const comp = compSnap.data() || {};
    const redisKey = comp.redisKey || `race:${competitionId}:count`;
    const capacity = Number(comp.capacity) || 0;
    const conn = raceRedisConn();
    const count = await raceRedisClient.getSlotCount(conn, redisKey);
    res.status(200).json({
      success: true,
      capacity,
      remaining: Math.max(0, capacity - count),
      isOpen: comp.status === "open" && capacity - count > 0,
    });
  } catch (e) {
    console.error("[getCompetitionStatus]", e && e.message ? e.message : e);
    res.status(500).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 토스페이먼츠 웹훅 — DEPOSIT_CALLBACK(가상계좌 입금)만 처리.
 * 서명 헤더가 없으므로 (1) 발급 시 저장해둔 payment.secret(Payment 객체 최상위 필드)과 웹훅 secret 대조,
 * (2) orderId로 결제를 재조회(authoritative)해 status==='DONE'일 때만 신뢰한다 — 웹훅 바디를 직접 믿지 않는다.
 */
const tossPaymentWebhookOptions = supabaseDualWriteServer.appendServiceRoleSecret(
  appendRaceSecrets({ region: "asia-northeast3", cors: false, timeoutSeconds: 60 })
);
tossPaymentWebhookOptions.secrets.push(marketAlimRelaySecret);
exports.tossPaymentWebhook = onRequest(tossPaymentWebhookOptions, async (req, res) => {
  if (req.method !== "POST") {
    res.status(200).send("OK");
    return;
  }
  const db = admin.firestore();
  const body = (typeof req.body === "object" && req.body !== null ? req.body : {});
  const eventType = String(body.eventType || "").trim();
  const flat = body.data && typeof body.data === "object" ? body.data : body;
  const orderId = String(flat.orderId || "").trim();

  try {
    if (eventType && eventType !== "DEPOSIT_CALLBACK") {
      res.status(200).send("OK");
      return;
    }
    if (!orderId) {
      res.status(200).send("OK");
      return;
    }
    // 중고랜드 주문(market_)은 대회 신청 조회 없이 바로 처리 — 토스 응답 시간 단축(10초 제한)
    if (orderId.startsWith("market_")) {
      await handleMarketOrderWebhook(orderId, flat);
      res.status(200).send("OK");
      return;
    }

    const appSnap = await db
      .collection(RACE_APPLICATIONS_COLLECTION)
      .where("tossOrderId", "==", orderId)
      .limit(1)
      .get();
    if (appSnap.empty) {
      if (orderId.startsWith("market_")) {
        await handleMarketOrderWebhook(orderId, flat);
        res.status(200).send("OK");
        return;
      }
      await writeTossWebhookRetry(db, { reason: "application_not_found", orderId, rawBody: body });
      res.status(200).send("OK");
      return;
    }
    const appDoc = appSnap.docs[0];
    const appData = appDoc.data() || {};

    const webhookSecret = String(flat.secret || "").trim();
    if (!webhookSecret || webhookSecret !== String(appData.tossVirtualAccountSecret || "")) {
      console.error("[tossPaymentWebhook] secret 불일치 — 위조 의심:", orderId);
      await writeTossWebhookRetry(db, { reason: "secret_mismatch", orderId, applicationId: appDoc.id });
      res.status(200).send("OK");
      return;
    }

    // authoritative 재조회 — 웹훅 바디의 status를 신뢰하지 않는다.
    const payment = await tossPaymentsClient.getPaymentByOrderId(raceTossSecretKey(), orderId);
    if (payment.status !== "DONE") {
      console.log("[tossPaymentWebhook] 입금 미완료 상태 — 무시:", orderId, payment.status);
      res.status(200).send("OK");
      return;
    }

    await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(appDoc.ref);
      const fresh = freshSnap.data() || {};
      if (fresh.status !== "PAYMENT_WAITING") return; // 이미 처리됨(멱등)
      tx.update(appDoc.ref, {
        status: "PAYMENT_COMPLETED",
        tossPaymentKey: payment.paymentKey || fresh.tossPaymentKey || null,
        paidAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
    await writeRaceLedgerEntry(db, appDoc.ref, { event: "PAYMENT_COMPLETED", orderId });

    res.status(200).send("OK");
  } catch (e) {
    console.error("[tossPaymentWebhook]", e && e.message ? e.message : e);
    await writeTossWebhookRetry(db, {
      reason: "processing_error",
      orderId,
      error: (e && e.message) || String(e),
      rawBody: body,
    }).catch(() => {});
    // 재시도 큐에 적재했으므로 Toss에는 200으로 응답(자체 재처리 스케줄에 위임)
    res.status(200).send("OK");
  }
});

/**
 * 결제 완료 신청 건 취소·환불 — 사용자가 입력한 본인 명의 환불 계좌로 토스 결제취소 API 호출.
 * status가 PAYMENT_WAITING(아직 입금 확인 전)이면 환불할 금액이 없으므로 거절 —
 * 이 경우 사용자는 입금을 하지 않으면 cancelUnpaidCompetitionApplications가 자동 취소·좌석 반환한다.
 */
const requestCompetitionRefundOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 60 });
exports.requestCompetitionRefund = onRequest(requestCompetitionRefundOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  const db = admin.firestore();
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;

    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const applicationId = String(body.applicationId || "").trim();
    const refundAccount = body.refundAccount || {};
    const bank = String(refundAccount.bank || "").trim();
    const accountNumber = String(refundAccount.accountNumber || "").trim();
    const holderName = String(refundAccount.holderName || "").trim();
    if (!applicationId || !bank || !accountNumber || !holderName) {
      res.status(400).json({ success: false, error: "applicationId·refundAccount(bank/accountNumber/holderName)가 필요합니다." });
      return;
    }

    const appRef = db.collection(RACE_APPLICATIONS_COLLECTION).doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists) {
      res.status(404).json({ success: false, error: "신청 내역을 찾을 수 없습니다." });
      return;
    }
    const appData = appSnap.data() || {};
    if (appData.userId !== uid) {
      res.status(403).json({ success: false, error: "본인 신청 건만 취소할 수 있습니다." });
      return;
    }
    if (appData.status !== "PAYMENT_COMPLETED") {
      res.status(400).json({
        success: false,
        error:
          appData.status === "PAYMENT_WAITING"
            ? "아직 입금이 확인되지 않았습니다. 입금하지 않으면 자동으로 취소됩니다."
            : "이미 취소되었거나 취소할 수 없는 상태입니다.",
      });
      return;
    }
    if (!appData.tossPaymentKey) {
      res.status(400).json({ success: false, error: "결제 정보가 없어 취소할 수 없습니다. 관리자에게 문의해 주세요." });
      return;
    }

    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(appData.competitionId).get();
    const comp = compSnap.exists ? compSnap.data() || {} : {};
    const closesAtMs = comp.closesAt && comp.closesAt.toMillis ? comp.closesAt.toMillis() : null;
    const raceDateMs = comp.raceDate && comp.raceDate.toMillis ? comp.raceDate.toMillis() : null;
    const policy = computeCompetitionRefundPolicy(appData.amount, closesAtMs, raceDateMs, Date.now());
    if (policy.tier === "NONE" || policy.refundAmount <= 0) {
      res.status(400).json({
        success: false,
        error: "대회 개최 30일 전이 지나 환불이 불가능한 기간입니다. 참가 취소는 대회 주최자(관리자)에게 문의해 주세요.",
      });
      return;
    }

    await tossPaymentsClient.cancelPayment(
      raceTossSecretKey(),
      appData.tossPaymentKey,
      {
        cancelReason: "사용자 요청 취소(" + policy.label + ")",
        cancelAmount: policy.refundAmount,
        refundReceiveAccount: { bank, accountNumber, holderName },
      },
      `${applicationId}-cancel`
    );

    await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(appRef);
      const fresh = freshSnap.data() || {};
      if (fresh.status !== "PAYMENT_COMPLETED") return; // 이미 처리됨(멱등)
      tx.update(appRef, {
        status: "CANCELED_REFUNDED",
        redisSlotConsumed: false,
        refundAccount: { bankCode: bank, accountNumber, holderName },
        refundAmount: policy.refundAmount,
        refundTier: policy.tier,
        canceledAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
    await writeRaceLedgerEntry(db, appRef, {
      event: "CANCELED_REFUNDED",
      applicationId,
      refundAmount: policy.refundAmount,
      refundTier: policy.tier,
    });

    if (appData.redisSlotConsumed !== false) {
      const redisKey = appData.redisKey || `race:${appData.competitionId}:count`;
      await raceRedisClient.releaseSlot(raceRedisConn(), redisKey).catch((releaseErr) => {
        console.error("[requestCompetitionRefund] slot release 실패(수동 확인 필요):", redisKey, releaseErr.message);
      });
      await inviteNextWaitlistEntryIfClosed(db, appData.competitionId).catch((waitlistErr) => {
        console.error("[requestCompetitionRefund] 대기자 초대 실패(수동 확인 필요):", appData.competitionId, waitlistErr.message);
      });
    }

    res.status(200).json({ success: true, refundAmount: policy.refundAmount, refundTier: policy.tier });
  } catch (e) {
    const status = e.status || 500;
    console.error("[requestCompetitionRefund]", e && e.message ? e.message : e);
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 중고랜드(Market Land) — 구매 요청 시 안전결제(가상계좌) 발급.
 * 결제 대금(상품가+수수료 1,000원 정액)은 STELVIO 정산 계좌로 입금된다. Toss Payments 가상계좌
 * API 자체에는 제3자 에스크로 개념이 없으므로, "에스크로"는 앱 레벨에서 구현한다 — 구매자가
 * [구매 확정]을 누르기 전까지 market_orders.escrow_status를 PAID로 유지하고 정산을 보류한다.
 */
const MARKET_ORDER_FEE_KRW = 1000;
const MARKET_ORDER_VALID_HOURS = 24;

/**
 * Toss orderId는 결제 시도마다 고유해야 하고 최대 64자 제한이 있다. 기존 구현은
 * `market_${itemId}_${uid}_${ts}${rand}`를 만든 뒤 64자로 잘랐는데, item_id(UUID, 36자)
 * +uid(Firebase, 보통 28자)만으로 이미 64자를 넘어(실측 87자) 유일성의 유일한 원천인
 * 타임스탬프+랜덤 접미사가 통째로 잘려나가는 버그가 있었다. 그 결과 같은 상품을 같은
 * 구매자가 재구매 시도할 때마다(과거 주문이 취소·환불된 뒤 새 가격으로 재시도 등) 완전히
 * 동일한 orderId가 생성되어, Toss가 "이미 사용된 주문번호"로 거부해 가상계좌 발급 자체가
 * 실패하는 사례가 실측 확인됨(2026-09). item_id/uid는 문자열 안에 없어도 되므로(조회는
 * 항상 DB의 toss_order_id 컬럼 정확 매칭이지 문자열 파싱이 아님) 식별용 짧은 접두사만
 * 남기고, 유일성 접미사(타임스탬프+2단 랜덤)가 항상 살아남도록 전체 길이를 여유 있게
 * 짧게(약 50자) 구성한다.
 */
function marketOrderIdFor(itemId, uid) {
  const itemShort = String(itemId || "").replace(/-/g, "").slice(0, 8);
  const uidShort = String(uid || "").slice(0, 8);
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return `market_${itemShort}_${uidShort}_${ts}${rand}`.slice(0, 64);
}

function appendMarketSecrets(options) {
  const o = supabaseDualWriteServer.appendServiceRoleSecret(options);
  o.secrets = Array.isArray(o.secrets) ? o.secrets.slice() : [];
  if (!o.secrets.includes(tossSecretKeySecret)) o.secrets.push(tossSecretKeySecret);
  return o;
}

function resolveMarketBuyerUuid(uid) {
  const uidNamespace = supabaseDualWriteServer.uidNamespaceParam.value();
  const uidMode = supabaseDualWriteServer.uidModeParam.value() === "literal" ? "literal" : "v5";
  return supabaseDualWriteServer.resolveUserUuid(uid, uidNamespace, uidMode);
}

/**
 * 중고랜드 "거래 진행 상황 안내" 판매자 알림톡(UK_6794) 공용 옵션 — 알리고 kakaoapi는 IP
 * 화이트리스트가 있어 이 함수들 자체에 VPC egress를 붙여 competitionApplyAlimtalkHttpsRelay 같은
 * 별도 릴레이 없이 바로 발송한다(단일 목적 함수라 relay용 공유 시크릿이 불필요 — Firebase ID
 * 토큰으로 이미 사용자 인증됨).
 */
function buildMarketAlimtalkFunctionOptions() {
  const o = Object.assign(
    supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 30, memory: "256MiB" }),
    aligoKakaoNatEgress.ALIGO_KAKAO_CLOUD_FUNCTIONS_VPC_EGRESS_OPTS
  );
  o.secrets = o.secrets.slice();
  [aligoApiKeySecret, aligoUserIdSecret, aligoTokenSecret].forEach((s) => {
    if (!o.secrets.includes(s)) o.secrets.push(s);
  });
  return o;
}

/**
 * 중고랜드 이벤트(가격 조정 요구/직거래 요청/가격 조정 수락·거절 등) 거래 진행 상황 알림톡 공용
 * 핸들러 — 구매자·판매자가 해당 요청을 성공시킨 직후 클라이언트에서 fire-and-forget으로 호출한다
 * (원 요청은 이미 성공했으므로, 여기서 실패해도 그 응답을 막지 않는다 — 클라이언트가 .catch()로 무시).
 * @param {{
 *   requireCallerRole: 'buyer'|'seller' — 이 알림톡을 트리거할 수 있는 사람(구매자 or 판매자),
 *   computeProgressContent: (item: object, body: object, callerUuid: string|null, supabase: object)
 *     => Promise<string | {progressContent: string, recipientUuid: string}> — #{진행내용} 조립.
 *     문자열만 반환하면 수신자는 기본값인 판매자(item.user_id)다. 수신자를 판매자가 아닌 다른 사람
 *     으로 바꿔야 하면(예: 가격 조정 수락/거절은 요청을 보낸 구매자에게 결과를 알려야 함)
 *     {progressContent, recipientUuid}를 반환한다. 유효성 문제가 있으면 status를 던지는 Error를
 *     throw한다(예: 400),
 *   logTag: string
 * }} opts
 */
async function handleMarketProgressAlimtalkNotify(req, res, opts) {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  const logTag = opts.logTag;
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const itemId = String(body.itemId || "").trim();
    if (!itemId) {
      res.status(400).json({ success: false, error: "itemId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }

    const callerUuid = resolveMarketBuyerUuid(uid);
    const { data: item, error: itemErr } = await supabase
      .from("market_items")
      .select("id, title, category, sub_category, deal_method, negotiable, price, status, user_id")
      .eq("id", itemId)
      .maybeSingle();
    if (itemErr || !item) {
      res.status(404).json({ success: false, error: "존재하지 않는 상품입니다." });
      return;
    }
    const isSeller = !!(callerUuid && item.user_id === callerUuid);
    if (opts.requireCallerRole === "buyer" && isSeller) {
      res.status(400).json({ success: false, error: "본인이 등록한 상품입니다." });
      return;
    }
    if (opts.requireCallerRole === "seller" && !isSeller) {
      res.status(403).json({ success: false, error: "본인 상품에 대한 요청만 처리할 수 있습니다." });
      return;
    }

    // computeProgressContent는 문자열(수신자=판매자, 기본값)이나 { progressContent, recipientUuid }
    // (수신자를 판매자가 아닌 다른 사람 — 예: 가격 조정 수락/거절은 요청을 보낸 구매자 — 로 바꿔야 할
    // 때)를 반환할 수 있다.
    const computed = await opts.computeProgressContent(item, body, callerUuid, supabase);
    const progressContent = typeof computed === "string" ? computed : computed.progressContent;
    const recipientUuid = (typeof computed === "object" && computed.recipientUuid) || item.user_id;

    const { data: recipient } = await supabase
      .from("users")
      .select("name, display_name, phone, contact")
      .eq("id", recipientUuid)
      .maybeSingle();
    const recipientPhone = String((recipient && (recipient.phone || recipient.contact)) || "").replace(/\D/g, "");
    if (!recipientPhone) {
      res.status(200).json({ success: true, skipped: true, reason: "recipient_phone_missing" });
      return;
    }
    const recipientName = String((recipient && (recipient.name || recipient.display_name)) || "회원").trim() || "회원";

    const message = marketNegoAlimtalk.buildMarketAlimtalkMessage({
      recipientName,
      itemName: item.title,
      category: item.category,
      subCategory: item.sub_category,
      dealMethod: item.deal_method,
      negotiable: item.negotiable,
      progressContent,
    });

    const db = admin.firestore();
    const cfg = await marketNegoAlimtalk.loadMarketAlimtalkConfig(db);
    await sendAlimtalkUnified(cfg, {
      receiverPhone: recipientPhone,
      displayName: recipientName,
      subject: marketNegoAlimtalk.MARKET_NEGO_ALIM_SUBJECT_KO,
      message,
      templateKind: "market_progress",
      logTag,
    });
    res.status(200).json({ success: true });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    console.error(`${logTag} 알림톡 발송 실패(수동 확인 필요):`, msg);
    res.status(e && e.status ? e.status : 500).json({ success: false, error: msg });
  }
}

/**
 * Strava 재연결 안내 알림톡(UO_3097) — 관리자 전용. 환경설정 > STRAVA 블록의 "발송하기" 팝업이 호출한다.
 * VPC egress(알리고 IP 화이트리스트) 포함. 인증: Firebase ID 토큰 + users/{uid}.grade == 1.
 * body.action: "list"(재연결 필요 사용자 목록) | "send"(body.userIds 에게 발송)
 */
const stravaReconnectAlimtalk = require("./stravaReconnectAlimtalk");
exports.stravaReconnectAlimtalkAdmin = onRequest(
  (() => {
    const o = Object.assign({ cors: true, timeoutSeconds: 120, memory: "256MiB" }, aligoKakaoNatEgress.ALIGO_KAKAO_CLOUD_FUNCTIONS_VPC_EGRESS_OPTS);
    o.secrets = [aligoApiKeySecret, aligoUserIdSecret, aligoTokenSecret];
    return o;
  })(),
  async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 허용됩니다." });
      return;
    }
    const logTag = "[stravaReconnectAlimtalkAdmin]";
    try {
      const decoded = await verifyRaceRequestAuth(req);
      const db = admin.firestore();
      const callerSnap = await db.collection("users").doc(decoded.uid).get();
      if (String((callerSnap.data() || {}).grade) !== "1") {
        res.status(403).json({ success: false, error: "관리자만 사용할 수 있습니다." });
        return;
      }
      const body = typeof req.body === "object" && req.body !== null ? req.body : {};
      const action = String(body.action || "list");

      if (action === "list") {
        const snap = await db.collection("users").where("strava_auth_invalid", "==", true).get();
        const users = [];
        snap.forEach((d) => {
          const u = d.data() || {};
          if (!stravaSyncRetry.isStravaAuthInvalidUserData(u)) return;
          users.push({
            id: d.id,
            name: String(u.name || u.displayName || u.display_name || "").trim(),
            contact: String(u.contact || u.phone || u.phoneNumber || "").trim(),
            invalidAt: u.strava_auth_invalid_at || "",
            lastSentAt: u.strava_reconnect_alimtalk_sent_at || "",
          });
        });
        users.sort((a, b) => String(b.invalidAt).localeCompare(String(a.invalidAt)));
        res.status(200).json({ success: true, users });
        return;
      }

      if (action === "send") {
        const ids = Array.isArray(body.userIds)
          ? Array.from(new Set(body.userIds.map((x) => String(x || "").trim()).filter(Boolean)))
          : [];
        const manual = (Array.isArray(body.manual) ? body.manual : [])
          .map((m) => ({
            name: String((m && m.name) || "").trim().slice(0, 40) || "회원",
            phone: String((m && m.contact) || "").replace(/\D/g, ""),
          }))
          .filter((m) => /^01\d{8,9}$/.test(m.phone));
        if (!ids.length && !manual.length) {
          res.status(400).json({ success: false, error: "발송 대상을 선택해 주세요." });
          return;
        }
        if (ids.length + manual.length > 300) {
          res.status(400).json({ success: false, error: "한 번에 최대 300명까지 발송할 수 있습니다." });
          return;
        }
        const cfg = await stravaReconnectAlimtalk.loadStravaReconnectAlimtalkConfig(db);
        const results = [];
        for (const id of ids) {
          /* eslint-disable no-await-in-loop */
          const r = { id, ok: false, error: "" };
          try {
            const ref = db.collection("users").doc(id);
            const snap = await ref.get();
            const u = snap.exists ? snap.data() || {} : {};
            if (!stravaSyncRetry.isStravaAuthInvalidUserData(u)) {
              r.error = "이미 재연결되었거나 대상이 아닙니다.";
            } else {
              const phone = String(u.contact || u.phone || u.phoneNumber || "").replace(/\D/g, "");
              const name = String(u.name || u.displayName || u.display_name || "").trim() || "회원";
              if (!phone) {
                r.error = "연락처 없음";
              } else {
                await sendAlimtalkUnified(cfg, {
                  receiverPhone: phone,
                  displayName: name,
                  subject: stravaReconnectAlimtalk.STRAVA_RECONNECT_ALIM_SUBJECT_KO,
                  message: stravaReconnectAlimtalk.buildStravaReconnectAlimtalkMessage(name),
                  templateKind: "strava_reconnect",
                  logTag,
                });
                r.ok = true;
                await ref.update({ strava_reconnect_alimtalk_sent_at: new Date().toISOString() });
              }
            }
          } catch (e) {
            r.error = e && e.message ? e.message : String(e);
            console.error(`${logTag} ${id} 발송 실패:`, r.error);
          }
          results.push(r);
          /* eslint-enable no-await-in-loop */
        }
        for (const m of manual) {
          /* eslint-disable no-await-in-loop */
          const r = { id: `manual:${m.phone}`, ok: false, error: "" };
          try {
            await sendAlimtalkUnified(cfg, {
              receiverPhone: m.phone,
              displayName: m.name,
              subject: stravaReconnectAlimtalk.STRAVA_RECONNECT_ALIM_SUBJECT_KO,
              message: stravaReconnectAlimtalk.buildStravaReconnectAlimtalkMessage(m.name),
              templateKind: "strava_reconnect",
              logTag,
            });
            r.ok = true;
          } catch (e) {
            r.error = e && e.message ? e.message : String(e);
            console.error(`${logTag} manual 발송 실패:`, r.error);
          }
          results.push(r);
          /* eslint-enable no-await-in-loop */
        }
        res.status(200).json({ success: true, sent: results.filter((r) => r.ok).length, results });
        return;
      }

      res.status(400).json({ success: false, error: "알 수 없는 action" });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      console.error(`${logTag}`, msg);
      res.status(e && e.status ? e.status : 500).json({ success: false, error: msg });
    }
  }
);

/** 인스타그램 에이전트 관리자 API — 환경설정 > 인스타그램 업로드 화면(비밀값 GitHub 등록·워크플로 실행·승인) */
const instagramAgentAdminModule = require("./instagramAgentAdmin");
exports.instagramAgentAdmin = onRequest(
  supabaseDualWriteServer.appendServiceRoleSecret({ cors: true, timeoutSeconds: 60, memory: "256MiB", invoker: "public" }),
  instagramAgentAdminModule.createHandler({
    admin,
    verifyAuth: verifyRaceRequestAuth,
    setCors: setCorsHeaders,
    // 서버가 이미 쓰는 Supabase 연결(URL 파라미터 + SUPABASE_SERVICE_ROLE_KEY Secret) — 인스타 영상 업로드용으로 GitHub 비밀값에 복사
    getSupabaseServer: () => ({
      url: supabaseDualWriteServer.supabaseUrlParam.value(),
      key: supabaseDualWriteServer.supabaseServiceRoleKey.value(),
    }),
  })
);

// Garmin Connect 연동 (2026-12-04) — garmin.js
exports.garminConnect = onRequest(
  { cors: true, secrets: garmin.SECRETS, invoker: "public" },
  (req, res) => garmin.handleConnect(req, res, { admin, verifyAuth: verifyRaceRequestAuth, setCors: setCorsHeaders })
);
exports.garminOAuthCallback = onRequest(
  { secrets: garmin.SECRETS, invoker: "public" },
  (req, res) => garmin.handleOAuthCallback(req, res, { admin })
);
exports.garminWebhook = onRequest(
  { secrets: garmin.SECRETS, invoker: "public", memory: "512MiB", timeoutSeconds: 60 },
  (req, res) => garmin.handleWebhook(req, res, { admin })
);
exports.garminInboxProcess = onDocumentCreated(
  supabaseDualWriteServer.appendServiceRoleSecret({ document: "garminInbox/{id}", retry: true, memory: "512MiB", timeoutSeconds: 300 }),
  (event) => garmin.processInboxDoc(event.data, {
    admin,
    supabaseDualWriteServer,
    processStravaActivity,
    processRunningActivity: require("./processRunningActivity").processRunningActivity,
  })
);

/** 가격 조정 요구(네고) — 구매자가 submitMarketNegoRequest(Supabase RPC) 성공 직후 호출 */
exports.notifyMarketNegoRequest = onRequest(buildMarketAlimtalkFunctionOptions(), async (req, res) => {
  await handleMarketProgressAlimtalkNotify(req, res, {
    requireCallerRole: "buyer",
    computeProgressContent: (item, body) => {
      const requestedPrice = Number(body.requestedPrice);
      if (!requestedPrice || requestedPrice <= 0) {
        const err = new Error("requestedPrice가 필요합니다.");
        err.status = 400;
        throw err;
      }
      return marketNegoAlimtalk.buildMarketNegoProgressLine(item.price, requestedPrice);
    },
    logTag: "[notifyMarketNegoRequest]",
  });
});

/** 직거래 요청 접수 — 구매자가 requestMarketDirectDeal 성공 직후 호출 */
exports.notifyMarketDirectDealRequest = onRequest(buildMarketAlimtalkFunctionOptions(), async (req, res) => {
  await handleMarketProgressAlimtalkNotify(req, res, {
    requireCallerRole: "buyer",
    computeProgressContent: () => marketNegoAlimtalk.MARKET_DIRECT_DEAL_PROGRESS_LINE,
    logTag: "[notifyMarketDirectDealRequest]",
  });
});

/** 가격 조정 요구 수락/거절 — 판매자가 decideMarketNegoRequest(Supabase RPC) 성공 직후 호출.
 * 이 알림톡을 트리거하는 사람(판매자, requireCallerRole:'seller')과 받는 사람(가격 조정을 요청한
 * 구매자)이 다르다 — recipientUuid를 buyer_id로 지정해 기본값(판매자) 대신 구매자에게 보낸다.
 * requestId로 실제 최종 상태(ACCEPTED/REJECTED)를 재조회해 사용한다(클라이언트가 보낸 accept 값을
 * 그대로 믿지 않음 — 웹훅 payment.status 재조회와 동일한 관례). */
exports.notifyMarketNegoDecision = onRequest(buildMarketAlimtalkFunctionOptions(), async (req, res) => {
  await handleMarketProgressAlimtalkNotify(req, res, {
    requireCallerRole: "seller",
    computeProgressContent: async (item, body, callerUuid, supabase) => {
      const requestId = String(body.requestId || "").trim();
      if (!requestId) {
        const err = new Error("requestId가 필요합니다.");
        err.status = 400;
        throw err;
      }
      const { data: negoReq } = await supabase
        .from("market_nego_requests")
        .select("status, item_id, buyer_id")
        .eq("id", requestId)
        .maybeSingle();
      if (!negoReq || negoReq.item_id !== item.id) {
        const err = new Error("가격 조정 요청을 찾을 수 없습니다.");
        err.status = 404;
        throw err;
      }
      if (negoReq.status !== "ACCEPTED" && negoReq.status !== "REJECTED") {
        const err = new Error("아직 처리되지 않은 요청입니다.");
        err.status = 409;
        throw err;
      }
      return {
        progressContent: marketNegoAlimtalk.buildMarketNegoDecisionProgressLine(negoReq.status === "ACCEPTED"),
        recipientUuid: negoReq.buyer_id,
      };
    },
    logTag: "[notifyMarketNegoDecision]",
  });
});

/**
 * tossPaymentWebhook에서 Firestore 대회 신청 컬렉션에 없는 orderId(market_ 접두)를 위임받아 처리 —
 * Toss 콘솔에 등록된 웹훅 URL 하나를 그대로 재사용하기 위해 별도 웹훅 엔드포인트를 새로 등록하지 않는다.
 */
/**
 * Firebase 인증 컨텍스트가 없는 서버 트리거(결제 웹훅, 배송완료 폴링 등)에서 중고랜드 거래 진행
 * 상황 알림톡(UK_6794)을 보낼 때 공용으로 쓰는 헬퍼 — item·수신자(users)를 조회해 메시지를 조립하고
 * marketAlimtalkHttpsRelay로 전달한다. 실패하면 그대로 throw한다(호출측이 로그만 남기고 무시하는
 * fire-and-forget 관례를 그대로 따르게 하기 위함 — 여기서 삼키지 않는다).
 * @returns {Promise<boolean>} 실제 발송했으면 true, 수신자 전화번호가 없어 건너뛰었으면 false.
 */
async function sendMarketProgressAlimtalkServerSide({ supabase, itemId, recipientUserId, progressContent }) {
  const { data: item } = await supabase
    .from("market_items")
    .select("title, category, sub_category, deal_method, negotiable")
    .eq("id", itemId)
    .maybeSingle();
  if (!item) return false;
  const { data: recipient } = await supabase
    .from("users")
    .select("name, display_name, phone, contact")
    .eq("id", recipientUserId)
    .maybeSingle();
  const recipientPhone = String((recipient && (recipient.phone || recipient.contact)) || "").replace(/\D/g, "");
  if (!recipientPhone) return false;
  const recipientName = String((recipient && (recipient.name || recipient.display_name)) || "회원").trim() || "회원";

  const message = marketNegoAlimtalk.buildMarketAlimtalkMessage({
    recipientName,
    itemName: item.title,
    category: item.category,
    subCategory: item.sub_category,
    dealMethod: item.deal_method,
    negotiable: item.negotiable,
    progressContent,
  });
  const relayUrl =
    process.env.MARKET_ALIM_RELAY_URL || "https://asia-northeast3-stelvio-ai.cloudfunctions.net/marketAlimtalkHttpsRelay";
  const ac = new AbortController();
  const relayTimeout = setTimeout(() => ac.abort(), 10000);
  try {
    await fetch(relayUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-market-alim-relay-secret": marketAlimRelaySecret.value() },
      body: JSON.stringify({ receiverPhone: recipientPhone, displayName: recipientName, subject: marketNegoAlimtalk.MARKET_NEGO_ALIM_SUBJECT_KO, message }),
      signal: ac.signal,
    });
  } finally {
    clearTimeout(relayTimeout);
  }
  return true;
}

async function handleMarketOrderWebhook(orderId, flat) {
  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  if (!supabase) return;
  const { data: order } = await supabase
    .from("market_orders")
    .select("*")
    .eq("toss_order_id", orderId)
    .maybeSingle();
  if (!order) {
    console.warn("[handleMarketOrderWebhook] 주문 없음:", orderId);
    return;
  }
  const webhookSecret = String(flat.secret || "").trim();
  if (!webhookSecret || webhookSecret !== String(order.toss_virtual_account_secret || "")) {
    console.error("[handleMarketOrderWebhook] secret 불일치 — 위조 의심:", orderId);
    return;
  }
  if (order.escrow_status !== "PENDING") {
    return; // 이미 처리됨(멱등)
  }

  // authoritative 재조회 — 웹훅 바디의 status를 신뢰하지 않는다.
  const payment = await tossPaymentsClient.getPaymentByOrderId(raceTossSecretKey(), orderId);
  if (payment.status !== "DONE") {
    console.log("[handleMarketOrderWebhook] 입금 미완료 상태 — 무시:", orderId, payment.status);
    return;
  }

  const nowIso = new Date().toISOString();
  const { data: updatedOrders } = await supabase
    .from("market_orders")
    .update({
      escrow_status: "PAID",
      toss_payment_key: payment.paymentKey || order.toss_payment_key,
      paid_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .eq("escrow_status", "PENDING")
    .select();
  if (!updatedOrders || !updatedOrders.length) return; // 동시 웹훅 재시도 등으로 이미 처리됨(멱등)

  // 입금완료 알림톡(UK_6794, 판매자 수신) — 토스 응답을 늦추지 않도록 대기열에 넣고
  // processMarketAlimtalkQueue(Firestore 트리거)가 따로 보낸다. 대기열 기록이 실패하면 예전처럼 바로 보낸다.
  try {
    await admin.firestore().collection(MARKET_ALIMTALK_QUEUE_COLLECTION).add({
      kind: "payment_confirmed",
      orderId: order.id,
      itemId: order.item_id,
      recipientUserId: order.seller_id,
      progressContent: marketNegoAlimtalk.MARKET_PAYMENT_CONFIRMED_PROGRESS_LINE,
      status: "pending",
      created_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    return;
  } catch (queueErr) {
    console.error("[handleMarketOrderWebhook] 알림톡 대기열 기록 실패 — 바로 발송:", order.id, queueErr && queueErr.message ? queueErr.message : queueErr);
  }
  try {
    await sendMarketProgressAlimtalkServerSide({
      supabase,
      itemId: order.item_id,
      recipientUserId: order.seller_id,
      progressContent: marketNegoAlimtalk.MARKET_PAYMENT_CONFIRMED_PROGRESS_LINE,
    });
  } catch (alimErr) {
    console.error("[handleMarketOrderWebhook] 입금완료 알림톡 발송 실패(수동 확인 필요):", order.id, alimErr && alimErr.message ? alimErr.message : alimErr);
  }
}

/**
 * 중고랜드 알림톡 대기열 처리 — tossPaymentWebhook이 넣은 문서를 받아 발송한다.
 * 중복 발송을 막으려고 자동 재시도는 하지 않고, 결과(sent/skipped/failed)를 문서에 남긴다.
 */
const processMarketAlimtalkQueueOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  document: MARKET_ALIMTALK_QUEUE_COLLECTION + "/{docId}",
  region: "asia-northeast3",
  timeoutSeconds: 60,
  retry: false,
});
processMarketAlimtalkQueueOptions.secrets.push(marketAlimRelaySecret);
exports.processMarketAlimtalkQueue = onDocumentCreated(processMarketAlimtalkQueueOptions, async (event) => {
  const snap = event && event.data;
  if (!snap) return;
  const job = snap.data() || {};
  if (job.status !== "pending") return;
  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  try {
    if (!supabase) throw new Error("Supabase 클라이언트 없음");
    const sent = await sendMarketProgressAlimtalkServerSide({
      supabase,
      itemId: job.itemId,
      recipientUserId: job.recipientUserId,
      progressContent: job.progressContent,
    });
    await snap.ref.update({ status: sent ? "sent" : "skipped", processed_at: admin.firestore.FieldValue.serverTimestamp() });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    console.error("[processMarketAlimtalkQueue] 알림톡 발송 실패(수동 확인 필요):", job.orderId, msg);
    await snap.ref.update({ status: "failed", error: msg, processed_at: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
  }
});

const createMarketOrderOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 60 });
exports.createMarketOrder = onRequest(createMarketOrderOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const itemId = String(body.itemId || "").trim();
    if (!itemId) {
      res.status(400).json({ success: false, error: "itemId가 필요합니다." });
      return;
    }
    const deliveryZipCode = String(body.zipCode || "").trim();
    const deliveryAddress1 = String(body.address1 || "").trim();
    const deliveryAddress2 = String(body.address2 || "").trim();
    if (!deliveryZipCode || !deliveryAddress1 || !deliveryAddress2) {
      res.status(400).json({ success: false, error: "배송받을 주소(우편번호·주소·상세주소)가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }

    const buyerId = resolveMarketBuyerUuid(uid);
    if (!buyerId) {
      res.status(400).json({ success: false, error: "구매자 식별에 실패했습니다." });
      return;
    }

    const { data: item, error: itemErr } = await supabase
      .from("market_items")
      .select("*")
      .eq("id", itemId)
      .maybeSingle();
    if (itemErr || !item) {
      res.status(404).json({ success: false, error: "존재하지 않는 상품입니다." });
      return;
    }
    if (item.user_id === buyerId) {
      res.status(400).json({ success: false, error: "본인이 등록한 상품은 구매할 수 없습니다." });
      return;
    }
    if (item.status !== "ON_SALE") {
      res.status(409).json({ success: false, error: "이미 예약되었거나 판매 완료된 상품입니다." });
      return;
    }
    if (!item.settlement_account_number || !item.settlement_holder_name) {
      res.status(409).json({
        success: false,
        error: "판매자가 정산 계좌를 등록하지 않은 상품입니다. 판매자에게 상품 정보 수정을 요청해 주세요.",
      });
      return;
    }

    // 멱등성: 동일 구매자가 이 상품에 대해 이미 요청한 결제 대기/완료 주문이 있으면 재사용(중복 결제 방지)
    const { data: existingOrders } = await supabase
      .from("market_orders")
      .select("*")
      .eq("item_id", itemId)
      .eq("buyer_id", buyerId)
      .in("escrow_status", ["PENDING", "PAID"])
      .order("created_at", { ascending: false })
      .limit(1);
    if (existingOrders && existingOrders.length) {
      const ex = existingOrders[0];
      if (ex.escrow_status === "PAID" || (ex.va_due_at && new Date(ex.va_due_at).getTime() > Date.now())) {
        res.status(200).json({
          success: true,
          alreadyRequested: true,
          orderId: ex.id,
          escrowStatus: ex.escrow_status,
          amount: ex.amount,
        });
        return;
      }
    }

    const db = admin.firestore();
    const userSnap = await db.collection("users").doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() || {} : {};
    const customerName = String(userData.name || userData.displayName || "STELVIO 회원").slice(0, 100);

    // 판매자가 이 구매자의 가격 조정 요청을 수락한 경우, 조정된 금액으로 결제한다.
    let effectiveItemPrice = Number(item.price);
    if (item.negotiable) {
      const { data: acceptedNego } = await supabase
        .from("market_nego_requests")
        .select("requested_price")
        .eq("item_id", itemId)
        .eq("buyer_id", buyerId)
        .eq("status", "ACCEPTED")
        .maybeSingle();
      if (acceptedNego && Number(acceptedNego.requested_price) > 0) {
        effectiveItemPrice = Number(acceptedNego.requested_price);
      }
    }

    const amount = effectiveItemPrice + MARKET_ORDER_FEE_KRW;
    const tossOrderId = marketOrderIdFor(itemId, uid);

    const payment = await tossPaymentsClient.issueVirtualAccount(raceTossSecretKey(), {
      amount,
      orderId: tossOrderId,
      orderName: String(item.title || "중고랜드 상품").slice(0, 100),
      customerName,
      bank: DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE,
      validHours: MARKET_ORDER_VALID_HOURS,
    });
    const va = payment.virtualAccount || {};
    const dueMs = va.dueDate
      ? new Date(va.dueDate).getTime()
      : Date.now() + MARKET_ORDER_VALID_HOURS * 3600 * 1000;
    const bankNameKo = competitionApplyAlimtalk.resolveBankNameKo(va.bankCode || DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE);
    // 판매자 정산 계좌는 주문 시점 스냅샷 — 이후 판매자가 상품을 수정해 계좌를 바꿔도 이미 진행 중인
    // 거래의 정산지는 바뀌지 않는다(관리자가 adminMarkMarketOrderSettled로 처리할 때 참조).
    const settlementAccount = {
      bank: item.settlement_bank || null,
      bankName: competitionApplyAlimtalk.resolveBankNameKo(item.settlement_bank || ""),
      accountNumber: item.settlement_account_number,
      holderName: item.settlement_holder_name,
    };

    const { data: orderRow, error: insertErr } = await supabase
      .from("market_orders")
      .insert({
        item_id: itemId,
        buyer_id: buyerId,
        seller_id: item.user_id,
        toss_order_id: tossOrderId,
        toss_payment_key: payment.paymentKey || null,
        toss_virtual_account_secret: payment.secret || null,
        item_price: effectiveItemPrice,
        fee: MARKET_ORDER_FEE_KRW,
        amount,
        escrow_status: "PENDING",
        va_due_at: new Date(dueMs).toISOString(),
        va_bank_code: va.bankCode || DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE,
        va_bank_name: bankNameKo,
        va_account_number: va.accountNumber || null,
        settlement_account: settlementAccount,
        delivery_address_zip: deliveryZipCode,
        delivery_address1: deliveryAddress1,
        delivery_address2: deliveryAddress2,
      })
      .select()
      .single();
    if (insertErr) throw insertErr;

    await supabase
      .from("market_items")
      .update({ status: "RESERVED", updated_at: new Date().toISOString() })
      .eq("id", itemId)
      .eq("status", "ON_SALE"); // 낙관적 잠금 — 동시 구매 요청 경쟁 방지

    res.status(200).json({
      success: true,
      orderId: orderRow.id,
      tossOrderId,
      amount,
      virtualAccount: {
        bankCode: va.bankCode || DEFAULT_VIRTUAL_ACCOUNT_BANK_CODE,
        bankName: bankNameKo,
        accountNumber: va.accountNumber || null,
        customerName,
        dueDate: va.dueDate || new Date(dueMs).toISOString(),
      },
    });
  } catch (e) {
    console.error("[createMarketOrder]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 직거래 요청 — 안전결제(Toss 가상계좌)를 거치지 않고 상품을 예약(escrow_status=RESERVED)한다.
 * 거래 방법에 "직거래"가 포함된 상품에서만 가능. 판매자 정산 계좌도 필요 없다(현장에서 직접
 * 주고받으므로). 이후 흐름은 안전결제와 동일한 화면·함수(구매 확정하기/구매 취소)를 공유한다 —
 * confirmMarketPurchase/cancelMarketOrder가 RESERVED 상태도 함께 처리하도록 되어 있다.
 */
const requestMarketDirectDealOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.requestMarketDirectDeal = onRequest(requestMarketDirectDealOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const itemId = String(body.itemId || "").trim();
    if (!itemId) {
      res.status(400).json({ success: false, error: "itemId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }

    const buyerId = resolveMarketBuyerUuid(uid);
    if (!buyerId) {
      res.status(400).json({ success: false, error: "구매자 식별에 실패했습니다." });
      return;
    }

    const { data: item, error: itemErr } = await supabase
      .from("market_items")
      .select("*")
      .eq("id", itemId)
      .maybeSingle();
    if (itemErr || !item) {
      res.status(404).json({ success: false, error: "존재하지 않는 상품입니다." });
      return;
    }
    if (item.user_id === buyerId) {
      res.status(400).json({ success: false, error: "본인이 등록한 상품은 예약할 수 없습니다." });
      return;
    }
    if (!Array.isArray(item.deal_method) || item.deal_method.indexOf("직거래") === -1) {
      res.status(400).json({ success: false, error: "직거래를 지원하지 않는 상품입니다." });
      return;
    }
    if (item.status !== "ON_SALE") {
      res.status(409).json({ success: false, error: "이미 예약되었거나 판매 완료된 상품입니다." });
      return;
    }

    // 멱등성: 동일 구매자가 이미 진행 중인 요청/주문이 있으면 재사용
    const { data: existingOrders } = await supabase
      .from("market_orders")
      .select("*")
      .eq("item_id", itemId)
      .eq("buyer_id", buyerId)
      .in("escrow_status", ["PENDING", "RESERVED", "PAID"])
      .order("created_at", { ascending: false })
      .limit(1);
    if (existingOrders && existingOrders.length) {
      const ex = existingOrders[0];
      res.status(200).json({ success: true, alreadyRequested: true, orderId: ex.id, escrowStatus: ex.escrow_status });
      return;
    }

    // 수락된 가격 조정이 있으면 반영(안전결제와 동일 로직)
    let effectiveItemPrice = Number(item.price);
    if (item.negotiable) {
      const { data: acceptedNego } = await supabase
        .from("market_nego_requests")
        .select("requested_price")
        .eq("item_id", itemId)
        .eq("buyer_id", buyerId)
        .eq("status", "ACCEPTED")
        .maybeSingle();
      if (acceptedNego && Number(acceptedNego.requested_price) > 0) {
        effectiveItemPrice = Number(acceptedNego.requested_price);
      }
    }

    // toss_order_id는 안전결제 전용 컬럼이지만 NOT NULL UNIQUE라 직거래도 고유값을 채워야 한다.
    const syntheticOrderId = "direct_" + itemId + "_" + buyerId + "_" + Date.now();

    const { data: orderRow, error: insertErr } = await supabase
      .from("market_orders")
      .insert({
        item_id: itemId,
        buyer_id: buyerId,
        seller_id: item.user_id,
        toss_order_id: syntheticOrderId,
        deal_type: "DIRECT_DEAL",
        item_price: effectiveItemPrice,
        fee: 0,
        amount: effectiveItemPrice,
        escrow_status: "RESERVED",
      })
      .select()
      .single();
    if (insertErr) throw insertErr;

    await supabase
      .from("market_items")
      .update({ status: "RESERVED", updated_at: new Date().toISOString() })
      .eq("id", itemId)
      .eq("status", "ON_SALE"); // 낙관적 잠금 — 동시 요청 경쟁 방지

    res.status(200).json({ success: true, orderId: orderRow.id });
  } catch (e) {
    console.error("[requestMarketDirectDeal]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 구매자가 물품 수령 후 [구매 확정]을 누르면 호출 — 입금 확인(PAID) 상태에서만 확정 가능.
 * 판매자 계좌로의 실제 이체는 Toss Payments API에 제3자 지급대행 기능이 없어 자동화할 수 없다.
 * 확정 시점에 정산 대기열(escrow_status=CONFIRMED, settlement_transferred_at=null)로 올라가고,
 * 관리자가 판매자 등록 계좌로 수동 이체한 뒤 adminMarkMarketOrderSettled로 마감 처리한다.
 */
const confirmMarketPurchaseOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.confirmMarketPurchase = onRequest(confirmMarketPurchaseOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "orderId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const buyerId = resolveMarketBuyerUuid(uid);

    const { data: order, error: orderErr } = await supabase
      .from("market_orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    // 직거래(RESERVED, 안전결제 없음)는 대면 현장에서 대금·물품을 주고받으므로 구매자뿐 아니라
    // 판매자도 "거래완료"로 확정할 수 있게 한다. 안전결제(PAID) 주문은 기존과 동일하게
    // 구매자만 확정할 수 있다(대금이 이미 Toss 에스크로에 있는 상태를 판매자가 임의로 끝낼 수 없음).
    const isSellerDirectDealConfirm = order.deal_type === "DIRECT_DEAL" && order.seller_id === buyerId;
    if (order.buyer_id !== buyerId && !isSellerDirectDealConfirm) {
      res.status(403).json({ success: false, error: "본인 주문만 확정할 수 있습니다." });
      return;
    }
    if (order.escrow_status !== "PAID" && order.escrow_status !== "RESERVED") {
      res.status(400).json({
        success: false,
        error: order.escrow_status === "CONFIRMED" ? "이미 구매 확정된 주문입니다." : "확정할 수 없는 상태입니다.",
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from("market_orders")
      .update({ escrow_status: "CONFIRMED", settled_at: nowIso, updated_at: nowIso })
      .eq("id", orderId)
      .in("escrow_status", ["PAID", "RESERVED"]) // 낙관적 잠금 — 동시 확정 방지
      .select();
    if (updErr) throw updErr;
    if (!updated || !updated.length) {
      res.status(409).json({ success: false, error: "이미 처리된 주문입니다." });
      return;
    }

    await supabase.from("market_items").update({ status: "SOLD", updated_at: nowIso }).eq("id", order.item_id);

    res.status(200).json({ success: true });
  } catch (e) {
    console.error("[confirmMarketPurchase]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 입금 전(PENDING) 주문 자기 취소 — Toss에 아직 결제 확정 건이 없으므로(가상계좌 발급만 된 상태)
 * 취소 API 호출 없이 DB 상태만 정리하면 된다. 만료 미입금 자동 정리(cancelUnpaidMarketOrdersSchedule)
 * 를 기다리지 않고 구매자가 스스로 즉시 취소해 상품을 다시 판매 가능 상태로 돌릴 수 있게 한다.
 */
const cancelMarketOrderOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.cancelMarketOrder = onRequest(cancelMarketOrderOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "orderId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const buyerId = resolveMarketBuyerUuid(uid);

    const { data: order, error: orderErr } = await supabase
      .from("market_orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    // 직거래 예약(RESERVED)은 판매자도 취소할 수 있게 한다 — 입금 대기(PENDING) 취소는
    // 안전결제 전용 상태라 기존과 동일하게 구매자만 취소할 수 있다.
    const isSellerDirectDealCancel = order.deal_type === "DIRECT_DEAL" && order.escrow_status === "RESERVED" && order.seller_id === buyerId;
    if (order.buyer_id !== buyerId && !isSellerDirectDealCancel) {
      res.status(403).json({ success: false, error: "본인 주문만 취소할 수 있습니다." });
      return;
    }
    if (order.escrow_status !== "PENDING" && order.escrow_status !== "RESERVED") {
      res.status(400).json({
        success: false,
        error: order.escrow_status === "PAID" ? "이미 입금된 주문은 환불 요청으로 취소해 주세요." : "취소할 수 없는 상태입니다.",
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from("market_orders")
      .update({ escrow_status: "CANCELLED", updated_at: nowIso })
      .eq("id", orderId)
      .in("escrow_status", ["PENDING", "RESERVED"])
      .select();
    if (updErr) throw updErr;
    if (!updated || !updated.length) {
      res.status(409).json({ success: false, error: "이미 처리된 주문입니다." });
      return;
    }

    await supabase
      .from("market_items")
      .update({ status: "ON_SALE", updated_at: nowIso })
      .eq("id", order.item_id)
      .eq("status", "RESERVED");

    res.status(200).json({ success: true });
  } catch (e) {
    console.error("[cancelMarketOrder]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 입금 완료(PAID, 구매확정 전) 주문의 자기 환불 요청 — requestCompetitionRefund와 동일 패턴:
 * 본인 명의 환불 계좌를 받아 Toss 결제취소 API로 실제 환불한다. 구매확정(CONFIRMED) 이후에는
 * 거래가 완결된 것으로 보고 이 경로로는 환불하지 않는다(관리자 개입 필요).
 * 플랫폼 수수료 1,000원은 안전거래 처리 비용으로 보고 환불 대상에서 제외 — 상품가만 환불한다
 * (대회 환불의 "100% 환불(수수료 440원 차감)" 정책과 동일한 설계 원칙).
 */
const requestMarketOrderRefundOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.requestMarketOrderRefund = onRequest(requestMarketOrderRefundOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    const refundAccount = body.refundAccount || {};
    const bank = String(refundAccount.bank || "").trim();
    const accountNumber = String(refundAccount.accountNumber || "").trim();
    const holderName = String(refundAccount.holderName || "").trim();
    if (!orderId || !bank || !accountNumber || !holderName) {
      res.status(400).json({ success: false, error: "orderId·refundAccount(bank/accountNumber/holderName)가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const buyerId = resolveMarketBuyerUuid(uid);

    const { data: order, error: orderErr } = await supabase
      .from("market_orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    if (order.buyer_id !== buyerId) {
      res.status(403).json({ success: false, error: "본인 주문만 환불 요청할 수 있습니다." });
      return;
    }
    if (order.escrow_status !== "PAID") {
      res.status(400).json({
        success: false,
        error:
          order.escrow_status === "PENDING"
            ? "아직 입금이 확인되지 않았습니다. 입금 전이면 바로 취소할 수 있습니다."
            : order.escrow_status === "CONFIRMED"
              ? "이미 구매 확정된 거래는 이 방법으로 환불할 수 없습니다. 고객센터로 문의해 주세요."
              : "환불할 수 없는 상태입니다.",
      });
      return;
    }
    if (!order.toss_payment_key) {
      res.status(409).json({ success: false, error: "결제 정보가 없어 환불할 수 없습니다. 관리자에게 문의해 주세요." });
      return;
    }

    // authoritative 재조회 — DB에 저장된 status를 신뢰하지 않고 Toss 결제 상태를 직접 확인
    const payment = await tossPaymentsClient.getPaymentByOrderId(raceTossSecretKey(), order.toss_order_id);
    if (payment.status !== "DONE") {
      res.status(409).json({ success: false, error: "Toss 결제 상태가 완료(DONE)가 아니어서 환불할 수 없습니다." });
      return;
    }

    const cancelAmount = Number(order.item_price) || 0;
    await tossPaymentsClient.cancelPayment(
      raceTossSecretKey(),
      order.toss_payment_key,
      {
        cancelReason: "중고랜드 구매자 환불 요청",
        cancelAmount,
        refundReceiveAccount: { bank, accountNumber, holderName },
      },
      "market-refund-" + order.id
    );

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from("market_orders")
      .update({
        escrow_status: "REFUNDED",
        settlement_transferred_at: null,
        updated_at: nowIso,
      })
      .eq("id", orderId)
      .eq("escrow_status", "PAID")
      .select();
    if (updErr) throw updErr;
    if (!updated || !updated.length) {
      // Toss 취소는 이미 성공했는데 DB 갱신만 실패한 경우 — 재시도 없이 관리자 확인 필요 로그만 남긴다.
      console.error("[requestMarketOrderRefund] Toss 취소 성공했지만 DB 상태 갱신 실패(수동 확인 필요):", orderId);
    }

    await supabase
      .from("market_items")
      .update({ status: "ON_SALE", updated_at: nowIso })
      .eq("id", order.item_id)
      .eq("status", "RESERVED");

    res.status(200).json({ success: true, refundAmount: cancelAmount });
  } catch (e) {
    console.error("[requestMarketOrderRefund]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 반품 처리 공통 헬퍼 — Toss 결제취소(cancelPayment)로 구매자에게 실제 환불하고 반품을 종료한다.
 * requestMarketOrderRefund와 동일한 Toss 취소 패턴을 재사용하되, 환불계좌는 반품 신청 시
 * 받아둔 return_refund_account를 사용한다. completeMarketReturn(판매자 수동), 합의완료
 * (양측 합의), 72시간 자동완료(cron) 세 경로 모두 이 헬퍼로 귀결된다.
 */
async function finalizeMarketReturn(supabase, order) {
  const account = order.return_refund_account || {};
  const bank = String(account.bank || "").trim();
  const accountNumber = String(account.accountNumber || "").trim();
  const holderName = String(account.holderName || "").trim();
  if (!bank || !accountNumber || !holderName) {
    const err = new Error("환불 계좌 정보가 없어 반품 환불을 처리할 수 없습니다.");
    err.status = 409;
    throw err;
  }
  if (!order.toss_payment_key) {
    const err = new Error("결제 정보가 없어 환불할 수 없습니다. 관리자에게 문의해 주세요.");
    err.status = 409;
    throw err;
  }

  const payment = await tossPaymentsClient.getPaymentByOrderId(raceTossSecretKey(), order.toss_order_id);
  if (payment.status !== "DONE") {
    const err = new Error("Toss 결제 상태가 완료(DONE)가 아니어서 환불할 수 없습니다.");
    err.status = 409;
    throw err;
  }

  const cancelAmount = Number(order.item_price) || 0;
  await tossPaymentsClient.cancelPayment(
    raceTossSecretKey(),
    order.toss_payment_key,
    {
      cancelReason: "중고랜드 반품 환불",
      cancelAmount,
      refundReceiveAccount: { bank, accountNumber, holderName },
    },
    "market-return-refund-" + order.id
  );

  const nowIso = new Date().toISOString();
  const { data: updated, error: updErr } = await supabase
    .from("market_orders")
    .update({
      escrow_status: "REFUNDED",
      return_status: "COMPLETED",
      return_completed_at: nowIso,
      settlement_transferred_at: null,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .eq("escrow_status", "PAID")
    .select();
  if (updErr) throw updErr;
  if (!updated || !updated.length) {
    console.error("[finalizeMarketReturn] Toss 취소 성공했지만 DB 상태 갱신 실패(수동 확인 필요):", order.id);
  }

  await supabase
    .from("market_items")
    .update({ status: "ON_SALE", updated_at: nowIso })
    .eq("id", order.item_id)
    .eq("status", "RESERVED");

  return cancelAmount;
}

/**
 * 판매자 — 반품 배송완료(return_status=DELIVERED) 상태에서 "반품완료" 클릭 시 즉시 환불 처리.
 */
const completeMarketReturnOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.completeMarketReturn = onRequest(completeMarketReturnOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const sellerId = resolveMarketBuyerUuid(decoded.uid);
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "orderId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const { data: order, error: orderErr } = await supabase.from("market_orders").select("*").eq("id", orderId).maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    if (order.seller_id !== sellerId) {
      res.status(403).json({ success: false, error: "본인 상품의 주문만 처리할 수 있습니다." });
      return;
    }
    if (order.return_status !== "DELIVERED") {
      res.status(400).json({ success: false, error: "반품 배송완료 상태의 주문만 반품완료 처리할 수 있습니다." });
      return;
    }

    const refundAmount = await finalizeMarketReturn(supabase, order);
    res.status(200).json({ success: true, refundAmount });
  } catch (e) {
    console.error("[completeMarketReturn]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 판매자 — 반품 배송완료 상태에서 "이의제기" 클릭 시 대금 지급을 정지하고 양측 합의 대기 상태로 전환.
 */
const disputeMarketReturnOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 30,
});
exports.disputeMarketReturn = onRequest(disputeMarketReturnOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const sellerId = resolveMarketBuyerUuid(decoded.uid);
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "orderId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const { data: order, error: orderErr } = await supabase.from("market_orders").select("*").eq("id", orderId).maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    if (order.seller_id !== sellerId) {
      res.status(403).json({ success: false, error: "본인 상품의 주문만 처리할 수 있습니다." });
      return;
    }
    if (order.return_status !== "DELIVERED") {
      res.status(400).json({ success: false, error: "반품 배송완료 상태의 주문만 이의제기할 수 있습니다." });
      return;
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from("market_orders")
      .update({
        return_status: "DISPUTED",
        return_dispute_requested_at: nowIso,
        return_dispute_agreed_by_buyer: false,
        return_dispute_agreed_by_seller: false,
        updated_at: nowIso,
      })
      .eq("id", orderId)
      .eq("return_status", "DELIVERED")
      .select()
      .single();
    if (updErr) throw updErr;
    res.status(200).json({ success: true, order: updated });
  } catch (e) {
    console.error("[disputeMarketReturn]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 구매자 또는 판매자 — 이의제기(DISPUTED) 상태에서 "합의완료" 클릭. 양측 모두 합의하면
 * 그 즉시 finalizeMarketReturn으로 환불·반품종료 처리한다.
 */
const agreeMarketReturnDisputeOptions = appendMarketSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.agreeMarketReturnDispute = onRequest(agreeMarketReturnDisputeOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const callerId = resolveMarketBuyerUuid(decoded.uid);
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const orderId = String(body.orderId || "").trim();
    if (!orderId) {
      res.status(400).json({ success: false, error: "orderId가 필요합니다." });
      return;
    }

    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const { data: order, error: orderErr } = await supabase.from("market_orders").select("*").eq("id", orderId).maybeSingle();
    if (orderErr || !order) {
      res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
      return;
    }
    const isBuyer = order.buyer_id === callerId;
    const isSeller = order.seller_id === callerId;
    if (!isBuyer && !isSeller) {
      res.status(403).json({ success: false, error: "본인 거래만 처리할 수 있습니다." });
      return;
    }
    if (order.return_status !== "DISPUTED") {
      res.status(400).json({ success: false, error: "이의제기 상태의 반품만 합의 처리할 수 있습니다." });
      return;
    }

    const nowIso = new Date().toISOString();
    const agreeField = isBuyer ? "return_dispute_agreed_by_buyer" : "return_dispute_agreed_by_seller";
    const { data: updated, error: updErr } = await supabase
      .from("market_orders")
      .update({ [agreeField]: true, updated_at: nowIso })
      .eq("id", orderId)
      .eq("return_status", "DISPUTED")
      .select()
      .single();
    if (updErr) throw updErr;

    const bothAgreed = isBuyer ? updated.return_dispute_agreed_by_seller : updated.return_dispute_agreed_by_buyer;
    if (bothAgreed) {
      const refundAmount = await finalizeMarketReturn(supabase, updated);
      res.status(200).json({ success: true, finalized: true, refundAmount });
      return;
    }
    res.status(200).json({ success: true, finalized: false, order: updated });
  } catch (e) {
    console.error("[agreeMarketReturnDispute]", e && e.message ? e.message : e);
    const status = e.status || 500;
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 반품 배송완료(return_status=DELIVERED) 후 판매자가 72시간 동안 반품완료/이의제기 아무 동작도
 * 하지 않으면 반품완료로 간주해 자동 환불 처리한다.
 */
const autoCompleteReturnedMarketOrdersOptions = appendMarketSecrets({
  schedule: "every 15 minutes",
  region: "asia-northeast3",
});
exports.autoCompleteReturnedMarketOrdersSchedule = onSchedule(autoCompleteReturnedMarketOrdersOptions, async () => {
  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  if (!supabase) return;
  const cutoffIso = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
  const { data: due, error } = await supabase
    .from("market_orders")
    .select("*")
    .eq("return_status", "DELIVERED")
    .lte("return_delivered_at", cutoffIso);
  if (error || !due || !due.length) return;
  for (const order of due) {
    /* eslint-disable no-await-in-loop */
    try {
      await finalizeMarketReturn(supabase, order);
    } catch (e) {
      console.error(
        "[autoCompleteReturnedMarketOrdersSchedule] 자동 반품완료 실패:",
        order.id,
        e && e.message ? e.message : e
      );
    }
    /* eslint-enable no-await-in-loop */
  }
  console.log("[autoCompleteReturnedMarketOrdersSchedule] 자동 반품완료 처리:", due.length);
});

/**
 * 택배 배송완료 실시간 알림 — Supabase Postgres 트리거(notify_market_order_delivered,
 * market_orders AFTER UPDATE, delivered_at NULL→NOT NULL 순간)가 net.http_post로 직접 호출한다.
 * delivered_at은 market-delivery-webhook(즉시 수신)·market-check-delivery-status(안전망 폴링)·
 * market-set-tracking(등록 시점 즉시확인) 세 Edge Function 중 어디서 UPDATE하든 같은 트리거가
 * 공통으로 감지하므로, 경로별로 따로 연동할 필요가 없다.
 * 인증은 x-market-delivery-trigger-secret 헤더(Supabase Vault의
 * market_delivery_notify_trigger_secret와 동일 값)로 검증한다 — 트리거는 orderId만 넘기고,
 * 이 함수가 authoritative하게 주문을 재조회한다(트리거 payload를 그대로 믿지 않음).
 */
const notifyMarketOrderDeliveredWebhookOptions = Object.assign(
  { region: "asia-northeast3", cors: false, timeoutSeconds: 30, memory: "256MiB" },
  supabaseDualWriteServer.appendServiceRoleSecret({})
);
notifyMarketOrderDeliveredWebhookOptions.secrets = notifyMarketOrderDeliveredWebhookOptions.secrets.slice();
[marketAlimRelaySecret, marketDeliveryTriggerSecret].forEach((s) => {
  if (!notifyMarketOrderDeliveredWebhookOptions.secrets.includes(s)) notifyMarketOrderDeliveredWebhookOptions.secrets.push(s);
});
exports.notifyMarketOrderDeliveredWebhook = onRequest(notifyMarketOrderDeliveredWebhookOptions, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }
  let expectedSecret;
  try {
    expectedSecret = scrubAligoCredentialForRace(marketDeliveryTriggerSecret.value());
  } catch (e) {
    res.status(500).json({ ok: false, error: "MARKET_DELIVERY_TRIGGER_SECRET 없음" });
    return;
  }
  const gotSecret = String(req.headers["x-market-delivery-trigger-secret"] || "").trim();
  if (!expectedSecret || gotSecret !== expectedSecret) {
    res.status(403).json({ ok: false, error: "Forbidden" });
    return;
  }

  const body = typeof req.body === "object" && req.body !== null ? req.body : {};
  const orderId = String(body.orderId || "").trim();
  if (!orderId) {
    res.status(400).json({ ok: false, error: "orderId가 필요합니다." });
    return;
  }

  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  if (!supabase) {
    res.status(503).json({ ok: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
    return;
  }

  try {
    // authoritative 재조회 — 트리거가 보낸 payload가 아니라 지금 시점의 실제 행 상태를 신뢰한다.
    const { data: order } = await supabase
      .from("market_orders")
      .select("id, item_id, buyer_id, delivery_status, escrow_status, delivered_at, delivery_notified_at")
      .eq("id", orderId)
      .maybeSingle();
    if (
      !order ||
      order.delivery_status !== "DELIVERED" ||
      order.escrow_status !== "PAID" ||
      !order.delivered_at ||
      order.delivery_notified_at
    ) {
      res.status(200).json({ ok: true, skipped: true }); // 이미 처리됐거나 조건 불충족 — 정상
      return;
    }
    const sent = await sendMarketProgressAlimtalkServerSide({
      supabase,
      itemId: order.item_id,
      recipientUserId: order.buyer_id,
      progressContent: marketNegoAlimtalk.MARKET_DELIVERY_COMPLETED_PROGRESS_LINE,
    });
    await supabase.from("market_orders").update({ delivery_notified_at: new Date().toISOString() }).eq("id", order.id);
    res.status(200).json({ ok: true, sent });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    console.error("[notifyMarketOrderDeliveredWebhook] 배송완료 알림톡 발송 실패:", orderId, msg);
    res.status(500).json({ ok: false, error: msg }); // notified 플래그를 세우지 않아 다음 하루 3회 안전망 폴링이 재시도한다
  }
});

/**
 * 택배 배송완료(delivery_status='DELIVERED') 시 구매자에게 구매확정 안내 알림톡(UK_6794)을 보낸다.
 * 위 notifyMarketOrderDeliveredWebhook(Postgres 트리거가 실시간으로 직접 호출)이 주 경로이고,
 * 이 스케줄은 그 실시간 경로가 어떤 이유로든 실패했을 때(트리거 오류·pg_net 장애·Firebase 일시
 * 장애 등)를 대비한 안전망으로 하루 3회(12·15·18시, KST) delivery_notified_at이 비어 있는
 * 배송완료 주문을 폴링해 정확히 한 번만 보낸다.
 */
const notifyMarketDeliveredOrdersOptions = Object.assign(
  { schedule: "0 12,15,18 * * *", timeZone: "Asia/Seoul", region: "asia-northeast3", memory: "256MiB" },
  supabaseDualWriteServer.appendServiceRoleSecret({})
);
notifyMarketDeliveredOrdersOptions.secrets = notifyMarketDeliveredOrdersOptions.secrets.slice();
if (!notifyMarketDeliveredOrdersOptions.secrets.includes(marketAlimRelaySecret)) {
  notifyMarketDeliveredOrdersOptions.secrets.push(marketAlimRelaySecret);
}
exports.notifyMarketDeliveredOrdersSchedule = onSchedule(notifyMarketDeliveredOrdersOptions, async () => {
  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  if (!supabase) return;
  const { data: due, error } = await supabase
    .from("market_orders")
    .select("id, item_id, buyer_id")
    .eq("delivery_status", "DELIVERED")
    .eq("escrow_status", "PAID")
    .not("delivered_at", "is", null)
    .is("delivery_notified_at", null);
  if (error || !due || !due.length) return;
  /* eslint-disable no-await-in-loop */
  for (const order of due) {
    let sent = false;
    try {
      sent = await sendMarketProgressAlimtalkServerSide({
        supabase,
        itemId: order.item_id,
        recipientUserId: order.buyer_id,
        progressContent: marketNegoAlimtalk.MARKET_DELIVERY_COMPLETED_PROGRESS_LINE,
      });
    } catch (e) {
      console.error(
        "[notifyMarketDeliveredOrdersSchedule] 배송완료 알림톡 발송 실패(다음 주기에 재시도):",
        order.id,
        e && e.message ? e.message : e
      );
      continue; // delivery_notified_at을 남기지 않아 다음 주기에 재시도
    }
    // sent===false(구매자 전화번호 없음 등)도 재시도해 봐야 계속 실패하므로 완료 처리한다.
    if (!sent) {
      console.warn("[notifyMarketDeliveredOrdersSchedule] 구매자 전화번호 없음 — 발송 생략:", order.id);
    }
    await supabase
      .from("market_orders")
      .update({ delivery_notified_at: new Date().toISOString() })
      .eq("id", order.id)
      .catch(() => {});
  }
  /* eslint-enable no-await-in-loop */
  console.log("[notifyMarketDeliveredOrdersSchedule] 배송완료 알림톡 처리:", due.length);
});

/**
 * 관리자 전용 — 구매확정(CONFIRMED)된 주문의 판매대금을 판매자 등록 계좌로 실제 이체한 뒤 마감 처리한다.
 * (이체 자체는 관리자가 은행 앱/인터넷뱅킹으로 직접 수행 — 이 엔드포인트는 그 사실을 기록만 한다.)
 * GET/POST ?secret=stelvio-internal-sync-v1 또는 관리자(grade=1), body: { orderId }
 */
const adminMarkMarketOrderSettledOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  cors: true,
  timeoutSeconds: 30,
});
exports.adminMarkMarketOrderSettled = onRequest(adminMarkMarketOrderSettledOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  const db = admin.firestore();
  const rawSecret =
    req.query.secret || req.headers["x-internal-secret"] || (req.body && req.body.secret);
  let authorized = rawSecret === INTERNAL_SYNC_SECRET;
  if (!authorized) {
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    const grade = await getCachedCallerGrade(db, uid);
    if (grade !== "1") {
      res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
      return;
    }
    authorized = true;
  }
  const orderId = String(req.query.orderId || (req.body && req.body.orderId) || "").trim();
  if (!orderId) {
    res.status(400).json({ success: false, error: "orderId가 필요합니다." });
    return;
  }

  const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
  if (!supabase) {
    res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
    return;
  }
  const { data: order } = await supabase.from("market_orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) {
    res.status(404).json({ success: false, error: "주문을 찾을 수 없습니다." });
    return;
  }
  if (order.escrow_status !== "CONFIRMED") {
    res.status(400).json({ success: false, error: "구매확정된 주문만 정산 완료 처리할 수 있습니다." });
    return;
  }
  // 관리자가 미니 달력에서 실제 이체일을 직접 골라 지정할 수 있다(YYYY-MM-DD) — 안 주면 지금
  // 시각으로 기록한다. 날짜만 주어지면 하루 중 어느 시각에 저장하든 한국 기준 날짜가 밀리지
  // 않도록 정오(KST)로 고정한다(다른 한글 달력 기능과 동일한 관례).
  const settlementDateRaw = String(req.query.settlementDate || (req.body && req.body.settlementDate) || "").trim();
  let settlementIso = new Date().toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(settlementDateRaw)) {
    settlementIso = new Date(settlementDateRaw + "T12:00:00+09:00").toISOString();
  }
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("market_orders")
    .update({ settlement_transferred_at: settlementIso, updated_at: nowIso })
    .eq("id", orderId);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(200).json({ success: true });
});

/* cancelUnpaidMarketOrdersSchedule 제거(2026-10-09) — Supabase pg_cron 'market-cancel-unpaid-orders'
   (public.cancel_unpaid_market_orders, 15분마다)로 이관. migration 20261009200000 참고. */

/**
 * 중고랜드 이미지 검색 — 상품 등록/수정 직후 첫 번째 이미지로 CLIP 임베딩을 계산해 저장한다.
 * 검색(조회) 자체는 브라우저에서 직접 계산한 임베딩으로 Supabase RPC(match_products_by_image)를
 * 호출하므로(marketScreen.js) 이 함수를 거치지 않는다 — 이 함수는 "색인"만 담당한다.
 * service role로 RLS를 우회해 쓰기 때문에, 호출자가 해당 상품의 실제 소유자인지 직접 검증한다.
 */
const indexMarketItemEmbeddingOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 60,
  memory: "1GiB",
});
exports.indexMarketItemEmbedding = onRequest(indexMarketItemEmbeddingOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const itemId = String(body.itemId || "").trim();
    if (!itemId) {
      res.status(400).json({ success: false, error: "itemId가 필요합니다." });
      return;
    }
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const { data: item, error: itemErr } = await supabase
      .from("market_items")
      .select("id, user_id, images")
      .eq("id", itemId)
      .maybeSingle();
    if (itemErr || !item) {
      res.status(404).json({ success: false, error: "상품을 찾을 수 없습니다." });
      return;
    }
    const ownerId = resolveMarketBuyerUuid(uid);
    if (!ownerId || item.user_id !== ownerId) {
      res.status(403).json({ success: false, error: "본인 상품만 색인할 수 있습니다." });
      return;
    }
    const imageUrl = Array.isArray(item.images) ? item.images[0] : null;
    if (!imageUrl) {
      res.status(400).json({ success: false, error: "색인할 이미지가 없습니다." });
      return;
    }
    const embedding = await marketImageSearch.computeMarketImageEmbeddingFromUrl(imageUrl);
    const { error: updateErr } = await supabase
      .from("market_items")
      .update({ embedding, embedding_updated_at: new Date().toISOString() })
      .eq("id", itemId);
    if (updateErr) {
      res.status(500).json({ success: false, error: updateErr.message || "임베딩 저장 실패" });
      return;
    }
    res.status(200).json({ success: true });
  } catch (e) {
    console.error("[indexMarketItemEmbedding]", e);
    res.status(e.status || 500).json({ success: false, error: e.message || String(e) });
  }
});

/**
 * 관리자 전용 — 임베딩이 없는 기존 상품들을 일괄 색인한다(이미지 검색 기능 최초 배포 시 1회
 * 실행 용도). 타임아웃 안에 끝내도록 호출당 최대 BACKFILL_BATCH_LIMIT건만 처리하고, 남은
 * 건수를 응답에 담아 알려준다 — remaining이 0이 될 때까지 같은 요청을 반복 호출하면 된다.
 */
const BACKFILL_BATCH_LIMIT = 20;
const backfillMarketItemEmbeddingsOptions = supabaseDualWriteServer.appendServiceRoleSecret({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 540,
  memory: "1GiB",
});
exports.backfillMarketItemEmbeddings = onRequest(backfillMarketItemEmbeddingsOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  try {
    const uid = await getUidFromRequest(req, res);
    if (!uid) return;
    const db = admin.firestore();
    const grade = await getCachedCallerGrade(db, uid);
    if (grade !== "1") {
      res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
      return;
    }
    const supabase = supabaseDualWriteServer.getSupabaseAdminClient();
    if (!supabase) {
      res.status(503).json({ success: false, error: "Supabase 클라이언트를 사용할 수 없습니다." });
      return;
    }
    const { data: rows, error: selectErr } = await supabase
      .from("market_items")
      .select("id, images")
      .is("embedding", null)
      .limit(BACKFILL_BATCH_LIMIT);
    if (selectErr) {
      res.status(500).json({ success: false, error: selectErr.message });
      return;
    }
    const results = { indexed: 0, skipped: 0, failed: 0 };
    for (const row of rows || []) {
      /* eslint-disable no-await-in-loop */
      const imageUrl = Array.isArray(row.images) ? row.images[0] : null;
      if (!imageUrl) {
        results.skipped++;
        continue;
      }
      try {
        const embedding = await marketImageSearch.computeMarketImageEmbeddingFromUrl(imageUrl);
        await supabase
          .from("market_items")
          .update({ embedding, embedding_updated_at: new Date().toISOString() })
          .eq("id", row.id);
        results.indexed++;
      } catch (e) {
        console.error("[backfillMarketItemEmbeddings] 실패:", row.id, e && e.message);
        results.failed++;
      }
      /* eslint-enable no-await-in-loop */
    }
    const { count: remaining } = await supabase
      .from("market_items")
      .select("id", { count: "exact", head: true })
      .is("embedding", null);
    res.status(200).json({ success: true, indexed: results.indexed, skipped: results.skipped, failed: results.failed, remaining: remaining || 0 });
  } catch (e) {
    console.error("[backfillMarketItemEmbeddings]", e);
    res.status(500).json({ success: false, error: e.message || String(e) });
  }
});

/**
 * 관리자 전용 — requestCompetitionRefund가 처리 못 하는 건(예: 웹훅 처리 누락으로 실제로는
 * 입금됐는데 status가 여전히 PAYMENT_WAITING인 건)을 강제로 환불·취소한다. requestCompetitionRefund
 * 에러 메시지의 "관리자에게 문의해 주세요" 안내가 실제로 처리할 수 있는 창구.
 * Toss 결제를 authoritative 재조회해 DONE인 경우에만 취소·환불한다(저장된 status를 신뢰하지 않음).
 * GET/POST ?secret=stelvio-internal-sync-v1 또는 관리자(grade=1)
 */
const adminForceRefundCompetitionApplicationOptions = appendRaceSecrets({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 60,
});
exports.adminForceRefundCompetitionApplication = onRequest(
  adminForceRefundCompetitionApplicationOptions,
  async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    const db = admin.firestore();
    const rawSecret =
      req.query.secret ||
      req.headers["x-internal-secret"] ||
      req.headers["X-Internal-Secret"] ||
      (req.body && req.body.secret);
    let authorized = rawSecret === INTERNAL_SYNC_SECRET;
    if (!authorized) {
      const uid = await getUidFromRequest(req, res);
      if (!uid) return;
      const grade = await getCachedCallerGrade(db, uid);
      if (grade !== "1") {
        res.status(403).json({ success: false, error: "관리자(grade=1) 권한이 필요합니다." });
        return;
      }
      authorized = true;
    }

    try {
      const applicationId = String(req.query.applicationId || (req.body && req.body.applicationId) || "").trim();
      const bank = String(req.query.bank || (req.body && req.body.bank) || "").trim();
      const accountNumber = String(req.query.accountNumber || (req.body && req.body.accountNumber) || "").trim();
      const holderName = String(req.query.holderName || (req.body && req.body.holderName) || "").trim();
      if (!applicationId || !bank || !accountNumber || !holderName) {
        res.status(400).json({ success: false, error: "applicationId·bank·accountNumber·holderName 필요" });
        return;
      }
      const appRef = db.collection(RACE_APPLICATIONS_COLLECTION).doc(applicationId);
      const appSnap = await appRef.get();
      if (!appSnap.exists) {
        res.status(404).json({ success: false, error: "not_found" });
        return;
      }
      const appData = appSnap.data() || {};
      if (appData.status === "CANCELED_REFUNDED" || appData.status === "CANCELED_UNPAID") {
        res.status(200).json({ success: true, alreadyDone: true, status: appData.status });
        return;
      }
      if (!appData.tossOrderId) {
        res.status(400).json({ success: false, error: "tossOrderId 없음" });
        return;
      }

      const payment = await tossPaymentsClient.getPaymentByOrderId(raceTossSecretKey(), appData.tossOrderId);
      if (payment.status !== "DONE") {
        res.status(400).json({ success: false, error: "결제가 완료(DONE) 상태가 아닙니다: " + payment.status });
        return;
      }

      await tossPaymentsClient.cancelPayment(
        raceTossSecretKey(),
        payment.paymentKey || appData.tossPaymentKey,
        {
          cancelReason: "관리자 수동 환불(웹훅 처리 누락 건)",
          refundReceiveAccount: { bank, accountNumber, holderName },
        },
        `${applicationId}-admin-refund`
      );

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(appRef);
        const fresh = freshSnap.data() || {};
        if (fresh.status === "CANCELED_REFUNDED") return; // 멱등
        tx.update(appRef, {
          status: "CANCELED_REFUNDED",
          redisSlotConsumed: false,
          tossPaymentKey: payment.paymentKey || fresh.tossPaymentKey || null,
          refundAccount: { bankCode: bank, accountNumber, holderName },
          canceledAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      await writeRaceLedgerEntry(db, appRef, { event: "ADMIN_CANCELED_REFUNDED", applicationId });

      if (appData.redisSlotConsumed !== false) {
        const redisKey = appData.redisKey || `race:${appData.competitionId}:count`;
        await raceRedisClient.releaseSlot(raceRedisConn(), redisKey).catch((releaseErr) => {
          console.error(
            "[adminForceRefundCompetitionApplication] slot release 실패(수동 확인 필요):",
            redisKey,
            releaseErr.message
          );
        });
        await inviteNextWaitlistEntryIfClosed(db, appData.competitionId).catch((waitlistErr) => {
          console.error(
            "[adminForceRefundCompetitionApplication] 대기자 초대 실패(수동 확인 필요):",
            appData.competitionId,
            waitlistErr.message
          );
        });
      }

      res.status(200).json({ success: true });
    } catch (e) {
      console.error("[adminForceRefundCompetitionApplication]", e && e.message ? e.message : e);
      res.status(500).json({ success: false, error: (e && e.message) || String(e) });
    }
  }
);

/**
 * 입금 전(PAYMENT_WAITING) 신청 취소 — 결제된 돈이 없으므로 환불 계좌 없이 바로 취소·슬롯 반환한다.
 * 이미 입금 완료(PAYMENT_COMPLETED)된 건은 requestCompetitionRefund(환불 계좌 필요)로 안내한다.
 */
const cancelCompetitionApplicationOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.cancelCompetitionApplication = onRequest(cancelCompetitionApplicationOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  const db = admin.firestore();
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const applicationId = String(body.applicationId || "").trim();
    if (!applicationId) {
      res.status(400).json({ success: false, error: "applicationId가 필요합니다." });
      return;
    }

    const appRef = db.collection(RACE_APPLICATIONS_COLLECTION).doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists) {
      res.status(404).json({ success: false, error: "신청 내역을 찾을 수 없습니다." });
      return;
    }
    const appData = appSnap.data() || {};
    if (appData.userId !== uid) {
      res.status(403).json({ success: false, error: "본인 신청 건만 취소할 수 있습니다." });
      return;
    }
    if (appData.status !== "PAYMENT_WAITING") {
      res.status(400).json({
        success: false,
        error:
          appData.status === "PAYMENT_COMPLETED"
            ? "이미 입금이 완료된 신청입니다. 취소 및 환불 절차를 이용해 주세요."
            : "이미 취소되었거나 취소할 수 없는 상태입니다.",
      });
      return;
    }

    let released = false;
    await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(appRef);
      const fresh = freshSnap.data() || {};
      if (fresh.status !== "PAYMENT_WAITING") return; // 이미 처리됨(멱등)
      tx.update(appRef, {
        status: "CANCELED_BY_USER",
        redisSlotConsumed: false,
        canceledAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      released = fresh.redisSlotConsumed !== false;
    });
    await writeRaceLedgerEntry(db, appRef, { event: "CANCELED_BY_USER" });
    if (released) {
      const redisKey = appData.redisKey || `race:${appData.competitionId}:count`;
      await raceRedisClient.releaseSlot(raceRedisConn(), redisKey).catch((releaseErr) => {
        console.error("[cancelCompetitionApplication] slot release 실패(수동 확인 필요):", redisKey, releaseErr.message);
      });
      await inviteNextWaitlistEntryIfClosed(db, appData.competitionId).catch((waitlistErr) => {
        console.error(
          "[cancelCompetitionApplication] 대기자 초대 실패(수동 확인 필요):",
          appData.competitionId,
          waitlistErr.message
        );
      });
    }

    res.status(200).json({ success: true });
  } catch (e) {
    const status = e.status || 500;
    console.error("[cancelCompetitionApplication]", e && e.message ? e.message : e);
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 신청서 내용 수정 — 가상계좌·결제·Redis 슬롯은 건드리지 않고 applicant 필드만 화이트리스트 재검증 후 갱신한다.
 * 취소된 신청은 수정할 수 없다.
 */
const updateCompetitionApplicationOptions = appendRaceSecrets({ region: "asia-northeast3", cors: true, timeoutSeconds: 30 });
exports.updateCompetitionApplication = onRequest(updateCompetitionApplicationOptions, async (req, res) => {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ success: false, error: "POST만 허용됩니다." });
    return;
  }

  const db = admin.firestore();
  try {
    const decoded = await verifyRaceRequestAuth(req);
    const uid = decoded.uid;
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const applicationId = String(body.applicationId || "").trim();
    if (!applicationId) {
      res.status(400).json({ success: false, error: "applicationId가 필요합니다." });
      return;
    }

    const appRef = db.collection(RACE_APPLICATIONS_COLLECTION).doc(applicationId);
    const appSnap = await appRef.get();
    if (!appSnap.exists) {
      res.status(404).json({ success: false, error: "신청 내역을 찾을 수 없습니다." });
      return;
    }
    const appData = appSnap.data() || {};
    if (appData.userId !== uid) {
      res.status(403).json({ success: false, error: "본인 신청 건만 수정할 수 있습니다." });
      return;
    }
    if (appData.status !== "PAYMENT_WAITING" && appData.status !== "PAYMENT_COMPLETED") {
      res.status(400).json({ success: false, error: "취소된 신청은 수정할 수 없습니다." });
      return;
    }

    const compSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).doc(appData.competitionId).get();
    const comp = compSnap.exists ? compSnap.data() || {} : {};
    const applicantResult = validateRaceApplicant(body.applicant, comp.category === "CYCLE" ? "CYCLE" : "RUN");
    if (applicantResult.error) {
      res.status(400).json({ success: false, error: applicantResult.error });
      return;
    }

    await appRef.update({
      applicant: applicantResult.data,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    await writeRaceLedgerEntry(db, appRef, { event: "APPLICANT_UPDATED" });

    res.status(200).json({ success: true });
  } catch (e) {
    const status = e.status || 500;
    console.error("[updateCompetitionApplication]", e && e.message ? e.message : e);
    res.status(status).json({ success: false, error: (e && e.message) || String(e) });
  }
});

/**
 * 미입금 자동 취소 — 15분마다(서울, 2026-09-28 트래픽 절감으로 5분→15분) paymentDueAt이 지난 PAYMENT_WAITING 건을 CANCELED_UNPAID로 전환하고
 * Redis 슬롯을 반환한다. 토스 가상계좌는 기한 후 자동 소멸하므로 별도 취소 API 호출은 하지 않는다.
 */
const cancelUnpaidCompetitionApplicationsOptions = appendRaceSecrets({
  schedule: "*/15 * * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 300,
  memory: "256MiB",
});
/**
 * 미입금 자동 취소 실제 처리 로직 — 스케줄(cancelUnpaidCompetitionApplications)과 관리자 수동 트리거
 * (manualCancelUnpaidCompetitionApplications) 양쪽에서 공유한다. status+paymentDueAt 복합 인덱스가
 * 없으면 이 조회 자체가 FAILED_PRECONDITION으로 실패해 스케줄이 매번 조용히 실패할 수 있으니 주의.
 */
async function runUnpaidCompetitionApplicationsCleanup(db, conn) {
  const nowTs = admin.firestore.Timestamp.now();
  let processed = 0;
  let released = 0;

  const snap = await db
    .collection(RACE_APPLICATIONS_COLLECTION)
    .where("status", "==", "PAYMENT_WAITING")
    .where("paymentDueAt", "<=", nowTs)
    .limit(RACE_UNPAID_CLEANUP_BATCH_LIMIT)
    .get();

  for (const doc of snap.docs) {
    /* eslint-disable no-await-in-loop */
    try {
      const data = doc.data() || {};
      let shouldRelease = false;
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(doc.ref);
        const fresh = freshSnap.data() || {};
        if (fresh.status !== "PAYMENT_WAITING") return; // 이미 입금 확인·취소됨(멱등)
        tx.update(doc.ref, {
          status: "CANCELED_UNPAID",
          redisSlotConsumed: false,
          canceledAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        shouldRelease = fresh.redisSlotConsumed !== false;
      });
      await writeRaceLedgerEntry(db, doc.ref, { event: "CANCELED_UNPAID" });
      processed += 1;
      if (shouldRelease) {
        const redisKey = data.redisKey || `race:${data.competitionId}:count`;
        // releaseSlot 실패(네트워크 오류 등)로 이 건이 다음 배치에서 되풀이 처리되지 않도록 여기서
        // 흡수한다 — Firestore 상태는 이미 CANCELED_UNPAID로 커밋됐으므로, 남는 드리프트는
        // scheduledReconcileCompetitionSlots(매시 정각)가 자동으로 바로잡는다.
        await raceRedisClient.releaseSlot(conn, redisKey)
          .then(() => {
            released += 1;
          })
          .catch((releaseErr) => {
            console.error(
              "[cancelUnpaidCompetitionApplications] slot release 실패(주기적 리컨실로 자동 보정됨):",
              redisKey,
              releaseErr.message
            );
          });
        await inviteNextWaitlistEntryIfClosed(db, data.competitionId).catch((waitlistErr) => {
          console.error(
            "[cancelUnpaidCompetitionApplications] 대기자 초대 실패(수동 확인 필요):",
            data.competitionId,
            waitlistErr.message
          );
        });
      }
    } catch (e) {
      console.error("[cancelUnpaidCompetitionApplications]", doc.id, e && e.message ? e.message : e);
    }
    /* eslint-enable no-await-in-loop */
  }

  return { processed, released };
}

exports.cancelUnpaidCompetitionApplications = onSchedule(
  cancelUnpaidCompetitionApplicationsOptions,
  async () => {
    const db = admin.firestore();
    const conn = raceRedisConn();
    const result = await runUnpaidCompetitionApplicationsCleanup(db, conn);
    console.log("[cancelUnpaidCompetitionApplications] 완료", result);
  }
);

/**
 * 관리자 수동 트리거 — status+paymentDueAt 복합 인덱스가 방금 생성되어 아직 스케줄이 돌지 않았거나,
 * 그동안 쌓인 미입금 만료 건을 기다리지 않고 바로 정리하고 싶을 때 사용.
 */
const manualCancelUnpaidCompetitionApplicationsOptions = appendRaceSecrets({
  region: "asia-northeast3",
  cors: true,
  timeoutSeconds: 300,
});
exports.manualCancelUnpaidCompetitionApplications = onRequest(
  manualCancelUnpaidCompetitionApplicationsOptions,
  async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.status(204).send("");
      return;
    }
    if (req.method !== "POST") {
      res.status(405).json({ success: false, error: "POST만 허용됩니다." });
      return;
    }

    const db = admin.firestore();
    try {
      const decoded = await verifyRaceRequestAuth(req);
      const userSnap = await db.collection("users").doc(decoded.uid).get();
      const userData = userSnap.exists ? userSnap.data() || {} : {};
      if (String(userData.grade) !== "1") {
        res.status(403).json({ success: false, error: "관리자만 사용할 수 있습니다." });
        return;
      }

      const result = await runUnpaidCompetitionApplicationsCleanup(db, raceRedisConn());
      res.status(200).json(Object.assign({ success: true }, result));
    } catch (e) {
      const status = e.status || 500;
      console.error("[manualCancelUnpaidCompetitionApplications]", e && e.message ? e.message : e);
      res.status(status).json({ success: false, error: (e && e.message) || String(e) });
    }
  }
);

/**
 * 대기자 초대 만료·순번 승격 — 15분마다(서울) inviteExpiresAt이 지난 INVITED 건을 EXPIRED로 전환하고,
 * 해당 대회에 다음 대기자가 있으면 새로 24시간 초대를 연다(inviteNextWaitlistEntryIfClosed와 동일 규칙).
 */
const expireCompetitionWaitlistInvitesOptions = appendRaceSecrets({
  schedule: "*/15 * * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 300,
  memory: "256MiB",
});
exports.expireCompetitionWaitlistInvites = onSchedule(
  expireCompetitionWaitlistInvitesOptions,
  async () => {
    const db = admin.firestore();
    const nowTs = admin.firestore.Timestamp.now();
    let expired = 0;

    const snap = await db
      .collection(RACE_WAITLIST_COLLECTION)
      .where("status", "==", "INVITED")
      .where("inviteExpiresAt", "<=", nowTs)
      .limit(RACE_UNPAID_CLEANUP_BATCH_LIMIT)
      .get();

    const competitionIdsToRecascade = new Set();
    for (const doc of snap.docs) {
      /* eslint-disable no-await-in-loop */
      try {
        const data = doc.data() || {};
        let didExpire = false;
        await db.runTransaction(async (tx) => {
          const fresh = await tx.get(doc.ref);
          if (!fresh.exists || (fresh.data() || {}).status !== "INVITED") return; // 이미 처리됨(멱등)
          tx.update(doc.ref, { status: "EXPIRED" });
          didExpire = true;
        });
        if (didExpire) {
          expired += 1;
          competitionIdsToRecascade.add(data.competitionId);
        }
      } catch (e) {
        console.error("[expireCompetitionWaitlistInvites]", doc.id, e && e.message ? e.message : e);
      }
      /* eslint-enable no-await-in-loop */
    }

    for (const competitionId of competitionIdsToRecascade) {
      /* eslint-disable no-await-in-loop */
      try {
        await inviteNextWaitlistEntryIfClosed(db, competitionId);
      } catch (e) {
        console.error("[expireCompetitionWaitlistInvites] cascade 실패:", competitionId, e && e.message ? e.message : e);
      }
      /* eslint-enable no-await-in-loop */
    }

    console.log("[expireCompetitionWaitlistInvites] 완료", { expired, recascaded: competitionIdsToRecascade.size });
  }
);

/**
 * 대회 잔여 인원 자동 리컨실 — 매시 정각(서울) 전체 대회를 순회하며 Redis 카운트를 Firestore
 * 실제 유효 신청 건수로 다시 맞춘다. releaseSlot 실패 등으로 생긴 드리프트가 최대 1시간 내 자동 해소된다.
 */
const scheduledReconcileCompetitionSlotsOptions = appendRaceSecrets({
  schedule: "0 * * * *",
  timeZone: "Asia/Seoul",
  timeoutSeconds: 300,
  memory: "256MiB",
});
/** 대회 종료(raceDate) 후 이 기간이 지나면 신청 변동이 더 없다고 보고 매시간 리컨실 대상에서 제외한다 */
const RECONCILE_SKIP_AFTER_RACE_MS = 7 * 24 * 3600 * 1000;

exports.scheduledReconcileCompetitionSlots = onSchedule(
  scheduledReconcileCompetitionSlotsOptions,
  async () => {
    const db = admin.firestore();
    const compsSnap = await db.collection(RACE_COMPETITIONS_COLLECTION).get();
    const nowMs = Date.now();
    let reconciled = 0;
    let skipped = 0;
    let drifted = 0;

    for (const doc of compsSnap.docs) {
      /* eslint-disable no-await-in-loop */
      try {
        const comp = doc.data() || {};
        const raceMs = comp.raceDate && comp.raceDate.toMillis ? comp.raceDate.toMillis() : null;
        if (raceMs != null && raceMs < nowMs - RECONCILE_SKIP_AFTER_RACE_MS) {
          // 대회가 끝난 지 오래돼 더 이상 신청서가 늘거나 취소될 일이 없는 대회는 매시간 전체 신청
          // 내역을 다시 읽지 않는다 — 대회 수가 쌓일수록 이 부분이 리컨실 비용의 대부분을 차지한다.
          skipped += 1;
          continue;
        }
        const result = await reconcileCompetitionSlotCount(db, doc.id, comp);
        if (result) {
          reconciled += 1;
          if (Number(result.before) !== result.after) {
            drifted += 1;
            console.log(
              "[scheduledReconcileCompetitionSlots] 드리프트 보정:",
              doc.id,
              result.before,
              "→",
              result.after
            );
          }
        }
      } catch (e) {
        console.error("[scheduledReconcileCompetitionSlots]", doc.id, e && e.message ? e.message : e);
      }
      /* eslint-enable no-await-in-loop */
    }

    console.log("[scheduledReconcileCompetitionSlots] 완료", { reconciled, skipped, drifted });
  }
);

// ---------- STELVIO AI 네이버 구독 자동화 (30분 스케줄, TypeScript 빌드 결과 사용) ----------
const path = require("path");
const fs = require("fs");
const libPath = path.join(__dirname, "lib", "index.js");
if (fs.existsSync(libPath)) {
  try {
    const naverSubscription = require("./lib/index.js");
    if (naverSubscription && naverSubscription.naverSubscriptionSyncSchedule) {
      exports.naverSubscriptionSyncSchedule = naverSubscription.naverSubscriptionSyncSchedule;
    }
    if (naverSubscription && naverSubscription.naverSubscriptionSyncTest) {
      exports.naverSubscriptionSyncTest = naverSubscription.naverSubscriptionSyncTest;
    }
    if (naverSubscription && naverSubscription.stravaWebhook) {
      exports.stravaWebhook = naverSubscription.stravaWebhook;
    }
    if (naverSubscription && naverSubscription.meetupInviteAlimtalkHttpsRelay) {
      exports.meetupInviteAlimtalkHttpsRelay = naverSubscription.meetupInviteAlimtalkHttpsRelay;
    }
    if (naverSubscription && naverSubscription.missionSubscriptionAlimtalkHttpsRelay) {
      exports.missionSubscriptionAlimtalkHttpsRelay = naverSubscription.missionSubscriptionAlimtalkHttpsRelay;
    }
    if (naverSubscription && naverSubscription.onRideCreatedMeetupInviteAlimtalk) {
      exports.onRideCreatedMeetupInviteAlimtalk = naverSubscription.onRideCreatedMeetupInviteAlimtalk;
    }
    if (naverSubscription && naverSubscription.onIndoorLogCreatedReward) {
      exports.onIndoorLogCreatedReward = naverSubscription.onIndoorLogCreatedReward;
    }
    if (naverSubscription && naverSubscription.verifyMeetingAttendance) {
      exports.verifyMeetingAttendance = naverSubscription.verifyMeetingAttendance;
    }
    if (naverSubscription && naverSubscription.scheduledRideAttendanceVerification) {
      exports.scheduledRideAttendanceVerification = naverSubscription.scheduledRideAttendanceVerification;
    }
    if (naverSubscription && naverSubscription.liveTrackInbound) {
      exports.liveTrackInbound = naverSubscription.liveTrackInbound;
    }
  } catch (e) {
    console.warn("[Functions] Naver 구독 모듈 로드 실패:", e.message);
  }
}
