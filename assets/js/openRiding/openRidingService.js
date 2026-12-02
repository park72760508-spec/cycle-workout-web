/**
 * 오픈 라이딩방 — Firestore + Storage 서비스 (모듈러 v9)
 * 참석/취소는 runTransaction 필수.
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  writeBatch,
  onSnapshot,
  Timestamp,
  serverTimestamp,
  deleteField
} from '/assets/js/vendor/firebasejs/10.14.1/firebase-firestore.js';
import {
  ref as storageRef,
  uploadBytes,
  getDownloadURL
} from '/assets/js/vendor/firebasejs/10.14.1/firebase-storage.js';
import {
  fetchRideByIdRouted,
  fetchRidesInDateRangeRouted,
  fetchTrainingLogsByDateRangeForReviewRouted,
  subscribeRideByIdRouted,
} from './openRidingReadClient.js?v=routing-ls-20260928';
import {
  scheduleOpenRideDualWriteFromFirestore,
  runSecondaryAfterOpenRideDelete,
} from '../openRidingDualWrite.js?v=sync-fix-20260803v2';

/** @param {unknown} v */
function asStringArray(v) {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

const HOST_CREATE_CHARGE_SP = 100;
const JOIN_CHARGE_SP = 10;
/** 포인트 보유 확인 면제 등급 — 사이트 관리자(grade=1)·부관리자(grade=3). 차감은 동일하게 적용 */
function isPointExemptGrade(userData) {
  const g = String((userData && userData.grade) != null ? userData.grade : '').trim();
  return g === '1' || g === '3';
}
/** 모임 참석 외상 한도 — 차감 후 누적 포인트가 이 값 이상이면 신청 가능 */
const JOIN_CREDIT_FLOOR_SP = -100;

/** @param {unknown} v @param {number} maxLen */
function trimPackText(v, maxLen) {
  const t = String(v != null ? v : '').trim();
  if (!t) return '';
  return t.length > maxLen ? t.slice(0, maxLen) : t;
}

/**
 * 팩 라이딩 룰(운영 방식) — 옵션 필드만 저장, 빈 값 허용
 * @param {unknown} input
 * @returns {{ rotation: string; nodrop: string; gear: { helmet: boolean; lights: boolean; puncture: boolean; water: boolean }; minorsAllowed: string; openSectionText: string; supplySectionText: string; feeText: string; cancelConditionText: string }}
 */
export function normalizePackRidingRules(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const gearIn = src.gear && typeof src.gear === 'object' && !Array.isArray(src.gear) ? src.gear : {};
  const rot = String(src.rotation || '');
  const cycleRot = rot === 'maalseon' || rot === 'rotation' ? rot : '';
  const runRot = rot === 'pacer_fixed' || rot === 'group_pack' || rot === 'free_run' ? rot : '';
  const rotation = cycleRot || runRot;
  const nd = String(src.nodrop || '');
  const nodrop = nd === 'together' || nd === 'ownpace' ? nd : '';
  const minors = String(src.minorsAllowed || '');
  const minorsAllowed = minors === 'yes' || minors === 'no' ? minors : '';
  return {
    rotation,
    nodrop,
    gear: {
      helmet: !!gearIn.helmet,
      lights: !!gearIn.lights,
      puncture: !!gearIn.puncture,
      water: !!gearIn.water,
      runningShoes: !!gearIn.runningShoes,
      nightSafety: !!gearIn.nightSafety,
      personalSupply: !!gearIn.personalSupply,
      capSunglasses: !!gearIn.capSunglasses,
      spareClothes: !!gearIn.spareClothes
    },
    minorsAllowed,
    openSectionText: trimPackText(src.openSectionText, 1000),
    supplySectionText: trimPackText(src.supplySectionText, 1000),
    feeText: trimPackText(src.feeText, 500),
    cancelConditionText: trimPackText(src.cancelConditionText, 1000)
  };
}

/** @param {unknown} raw */
export function normalizeOpenRideCategory(raw) {
  const c = raw != null ? String(raw).trim().toUpperCase() : '';
  return c === 'RUN' ? 'RUN' : 'CYCLE';
}

/** 전화번호 비교용 정규화 (숫자만, +82 → 0) */
export function normalizePhoneDigits(input) {
  let d = String(input || '').replace(/\D/g, '');
  if (d.startsWith('82') && d.length >= 10) d = `0${d.slice(2)}`;
  return d.slice(0, 15);
}

/**
 * 비공개·공개(초대 지정) 방 초대 목록과 사용자 연락처 일치 여부
 * 국가코드 등 표기 차이는 정규화 후 뒤 8자리 일치로 판별 (예: 8210… vs 010…)
 * @param {string} userPhone
 * @param {string[]} invitedList Firestore invited_list
 */
export function isUserPhoneInvitedToRide(userPhone, invitedList) {
  const u = normalizePhoneDigits(userPhone);
  if (!u || u.length < 8) return false;
  const list = Array.isArray(invitedList) ? invitedList : [];
  return list.some((inv) => {
    const n = normalizePhoneDigits(inv);
    if (!n || n.length < 8) return false;
    if (n === u) return true;
    return n.slice(-8) === u.slice(-8);
  });
}

/** @param {number} n */
function pad2Schedule(n) {
  return String(n).padStart(2, '0');
}

function getTodaySeoulYmdSchedule() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    let y = '';
    let m = '';
    let d = '';
    parts.forEach((p) => {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') m = p.value;
      if (p.type === 'day') d = p.value;
    });
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (e) {
    /* ignore */
  }
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/** @param {unknown} dateField */
function coerceRideDateToDateSchedule(dateField) {
  if (dateField == null) return null;
  if (dateField instanceof Date && !Number.isNaN(dateField.getTime())) return dateField;
  if (typeof dateField.toDate === 'function') {
    try {
      const t = dateField.toDate();
      if (t instanceof Date && !Number.isNaN(t.getTime())) return t;
    } catch (e) {
      /* ignore */
    }
  }
  const sec = dateField.seconds != null ? dateField.seconds : dateField._seconds;
  if (typeof sec === 'number' && Number.isFinite(sec)) return new Date(sec * 1000);
  return null;
}

/** @param {{ date?: unknown }} ride */
function getRideDateSeoulYmdFromData(ride) {
  if (!ride || ride.date == null) return null;
  const ts = coerceRideDateToDateSchedule(ride.date);
  if (!ts) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(ts);
    let y = '';
    let m = '';
    let d = '';
    parts.forEach((p) => {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') m = p.value;
      if (p.type === 'day') d = p.value;
    });
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (e) {
    /* ignore */
  }
  return null;
}

/** @param {unknown} ymd */
function normalizeYmdSchedule(ymd) {
  if (ymd == null) return '';
  const s = String(ymd).trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return s;
  return `${m[1]}-${pad2Schedule(parseInt(m[2], 10))}-${pad2Schedule(parseInt(m[3], 10))}`;
}

/** @param {unknown} a @param {unknown} b */
function ymdEqualSchedule(a, b) {
  return normalizeYmdSchedule(a) === normalizeYmdSchedule(b);
}

const HOST_REVIEW_DIST_TOLERANCE = 0.1;
const HOST_REVIEW_MIN_KM_IF_NO_PLANNED = 12;

/**
 * Whether hostPublicReviewSummary counts as completed group ride: same Seoul date as ride,
 * and logged distance within ±10% of ride.distance, or strictly longer than planned km (or min km if distance unset).
 * @param {{ distance?: unknown; date?: unknown }} rideData
 * @param {{ rideDateYmd?: unknown; summary?: unknown }} hostBlock
 */
export function openRidingHostSummaryQualifiesAsGroupRide(rideData, hostBlock) {
  if (!rideData || !hostBlock || typeof hostBlock !== 'object') return false;
  const s = hostBlock.summary;
  if (!s || typeof s !== 'object') return false;
  const rideYmd = getRideDateSeoulYmdFromData(rideData);
  if (!rideYmd || !ymdEqualSchedule(hostBlock.rideDateYmd, rideYmd)) return false;
  const logged = Number(s.distance_km != null ? s.distance_km : 0) || 0;
  if (!(logged > 0)) return false;
  const planned = Number(rideData.distance != null ? rideData.distance : 0) || 0;
  if (planned > 0) {
    const lo = planned * (1 - HOST_REVIEW_DIST_TOLERANCE);
    const hi = planned * (1 + HOST_REVIEW_DIST_TOLERANCE);
    const inToleranceBand = logged >= lo && logged <= hi;
    const longerThanPlanned = logged > planned;
    return inToleranceBand || longerThanPlanned;
  }
  return logged >= HOST_REVIEW_MIN_KM_IF_NO_PLANNED;
}

/**
 * 방장 공개 후기가 해당 일정일에 작성·동기화된 경우(참석·취소 잠금).
 * ±10% 거리 규칙(openRidingHostSummaryQualifiesAsGroupRide)과 별개로, 요약 거리만 있으면 후기 작성으로 본다.
 * @param {{ distance?: unknown; date?: unknown }} rideData
 * @param {{ rideDateYmd?: unknown; summary?: unknown }} hostBlock
 */
export function openRidingHostPublicReviewWritten(rideData, hostBlock) {
  if (!rideData || !hostBlock || typeof hostBlock !== 'object') return false;
  const s = hostBlock.summary;
  if (!s || typeof s !== 'object') return false;
  const rideYmd = getRideDateSeoulYmdFromData(rideData);
  if (!rideYmd || !ymdEqualSchedule(hostBlock.rideDateYmd, rideYmd)) return false;
  const logged = Number(s.distance_km != null ? s.distance_km : 0) || 0;
  return logged > 0;
}

/**
 * Ride is "ended" for join closure and ended-state UI (Seoul calendar date).
 * 1) Cancelled
 * 2) Ride date (Seoul YMD) is before today
 * 3) Ride date is today: hostPublicReviewSummary가 해당 일에 작성되고 거리 기록이 있음(방장 후기 = 라이딩 종료)
 * @param {{ rideStatus?: unknown; date?: unknown; distance?: unknown; hostPublicReviewSummary?: unknown }} rideData
 */
export function isOpenRidingScheduleEnded(rideData) {
  if (!rideData || typeof rideData !== 'object') return false;
  if (String(rideData.rideStatus || 'active') === 'cancelled') return true;
  const rideYmd = getRideDateSeoulYmdFromData(rideData);
  if (!rideYmd) return false;
  const today = getTodaySeoulYmdSchedule();
  if (rideYmd < today) return true;
  if (rideYmd > today) return false;
  const h = rideData.hostPublicReviewSummary;
  if (!h || typeof h !== 'object') return false;
  return openRidingHostPublicReviewWritten(rideData, h);
}

/** @deprecated use isOpenRidingScheduleEnded — join closed === schedule ended */
export function isRideJoinClosedBySchedule(rideData) {
  return isOpenRidingScheduleEnded(rideData);
}

/**
 * Strava 참석 검증 (Cloud Function verifyMeetingAttendance + 일정 경과 후 방장 상세 트리거).
 * Places API 미사용. 비활성화 시에만 false 로 변경.
 */
export const OPEN_RIDING_ATTENDANCE_VERIFICATION_ENABLED = true;

/**
 * Strava 참석 검증 자동 실행 조건: 라이딩 일정일(서울 달력)이 **오늘보다 이전**일 때만 true.
 * 당일 방장 후기 업로드와 무관 — 일정일이 지난 뒤(익일 0시 서울 이후)에만 검증되어, 당일 집 복귀 중인 참가자 활동 반영 시간을 확보한다.
 * 취소된 모임은 검증하지 않음.
 * @param {{ rideStatus?: unknown; date?: unknown }} rideData
 */
export function isRideScheduleDatePastSeoul(rideData) {
  if (!rideData || typeof rideData !== 'object') return false;
  if (String(rideData.rideStatus || 'active') === 'cancelled') return false;
  const rideYmd = getRideDateSeoulYmdFromData(rideData);
  if (!rideYmd) return false;
  const today = getTodaySeoulYmdSchedule();
  return rideYmd < today;
}

/**
 * 다음 서울 자정(00:00 KST)까지 남은 시간(ms). 최소 1초.
 * 당일 일정 상세를 연 채로 자정이 지나면 참석 검증 트리거에 사용.
 */
export function getMillisecondsUntilSeoulMidnight() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    var y = '';
    var mo = '';
    var d = '';
    parts.forEach(function (p) {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') mo = p.value;
      if (p.type === 'day') d = p.value;
    });
    if (!y || !mo || !d) return 60 * 1000;
    var yy = parseInt(y, 10);
    var mm = parseInt(mo, 10) - 1;
    var dd = parseInt(d, 10);
    var nextMidnightUtcMs = Date.UTC(yy, mm, dd + 1, -9, 0, 0, 0);
    var diff = nextMidnightUtcMs - Date.now();
    return Math.max(1000, diff);
  } catch (e) {
    return 60 * 1000;
  }
}

/** Firestore map: uid -> 표시 이름 */
function asParticipantDisplay(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  Object.keys(v).forEach((k) => {
    out[String(k)] = String(v[k] != null ? v[k] : '');
  });
  return out;
}

function omitParticipantDisplay(/** @type {unknown} */ pd, /** @type {string} */ uid) {
  const o = { ...asParticipantDisplay(pd) };
  delete o[String(uid)];
  return o;
}

/** Firestore map: uid -> 참가 신청 시 공개 연락처(방장만 목록에서 확인) */
function asParticipantContact(/** @type {unknown} */ v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  Object.keys(v).forEach((k) => {
    out[String(k)] = String(v[k] != null ? v[k] : '');
  });
  return out;
}

function omitParticipantContact(/** @type {unknown} */ pc, /** @type {string} */ uid) {
  const o = { ...asParticipantContact(pc) };
  delete o[String(uid)];
  return o;
}

/** uid -> 참석자 간 연락처 공개 여부(true면 전체 표시) */
function asParticipantContactPublic(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  Object.keys(v).forEach((k) => {
    out[String(k)] = !!v[k];
  });
  return out;
}

function omitParticipantContactPublic(/** @type {unknown} */ m, /** @type {string} */ uid) {
  const o = { ...asParticipantContactPublic(m) };
  delete o[String(uid)];
  return o;
}

/** 정규화된 전화 키 → 초대 시 방장이 지정한 표시 이름(상세 화면 전체 공개) */
function sanitizeInviteDisplayByPhone(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  Object.keys(v).forEach((k) => {
    const key = normalizePhoneDigits(k);
    const label = String(v[k] != null ? v[k] : '')
      .trim()
      .slice(0, 40);
    /** UI 자리표시어 '초대'는 저장하지 않음(상세에서 실명 조회가 막힘) */
    if (key.length >= 8 && label && label !== '초대') out[key] = label;
  });
  return out;
}

/**
 * 정규화 전화 키 → 참석 신청한 UID (비방장은 participantContact로 전화↔UID 매칭 불가 시 사용)
 */
function sanitizeInviteJoinedUidByPhone(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  Object.keys(v).forEach((k) => {
    const key = normalizePhoneDigits(k);
    const uid = String(v[k] != null ? v[k] : '')
      .trim()
      .slice(0, 128);
    if (key.length >= 8 && uid) out[key] = uid;
  });
  return out;
}

/** 초대 시 등록 친구 UID 맵 — sanitize 규칙은 inviteJoinedUidByPhone 과 동일 */
function sanitizeInviteFriendUidByPhone(v) {
  return sanitizeInviteJoinedUidByPhone(v);
}

/**
 * invitedList 에 실제 포함된 번호키에 한해 초대 친구 UID 맵 구축 (불일치 키·뒤 8자리 보정)
 * @param {string[]} invitedListNorm normalizePhoneDigits 적용된 초대 목록
 * @param {unknown} sourceMap 클라이언트 입력 또는 기존+신규 병합 맵
 */
function buildInviteFriendUidMapForInvitedPhones(invitedListNorm, sourceMap) {
  const src = sanitizeInviteFriendUidByPhone(sourceMap);
  /** @type {Record<string, string>} */
  const out = {};
  const list = Array.isArray(invitedListNorm) ? invitedListNorm : [];
  list.forEach((ph) => {
    const key = normalizePhoneDigits(ph);
    if (key.length < 8) return;
    let uid = src[key];
    if (!uid) {
      const w8 = key.slice(-8);
      Object.keys(src).some((fk) => {
        const nk = normalizePhoneDigits(fk);
        if (nk === key || (nk.length >= 8 && w8.length === 8 && nk.slice(-8) === w8)) {
          uid = src[fk];
          return true;
        }
        return false;
      });
    }
    if (uid) out[key] = uid;
  });
  return out;
}

function mergeInviteJoinedUidOnJoin(inviteUidMap, phoneRaw, userId) {
  const base = sanitizeInviteJoinedUidByPhone(inviteUidMap);
  const key = normalizePhoneDigits(phoneRaw);
  const uid = String(userId != null ? userId : '').trim();
  if (key.length < 8 || !uid) return base;
  return Object.assign({}, base, { [key]: uid });
}

function omitInviteJoinedUidByPhoneForPhone(inviteUidMap, phoneRaw) {
  const base = sanitizeInviteJoinedUidByPhone(inviteUidMap);
  const key = normalizePhoneDigits(phoneRaw);
  if (key.length < 8) return base;
  const o = { ...base };
  if (Object.prototype.hasOwnProperty.call(o, key)) {
    delete o[key];
    return o;
  }
  for (const k of Object.keys(o)) {
    const nk = normalizePhoneDigits(k);
    if (nk === key || (key.length >= 8 && nk.slice(-8) === key.slice(-8))) {
      delete o[k];
      break;
    }
  }
  return o;
}

/** 참석 신청 시: 초대 명단 공개 맵에 표시명 병합 (비방장도 읽기 가능한 필드) */
function mergeInviteDisplayOnJoin(inviteMap, phoneRaw, nameLabel) {
  const base = sanitizeInviteDisplayByPhone(inviteMap);
  const key = normalizePhoneDigits(phoneRaw);
  const nm = String(nameLabel != null ? nameLabel : '')
    .trim()
    .slice(0, 40);
  if (key.length < 8 || !nm || nm === '초대') return base;
  const prev = base[key];
  if (prev) {
    const prevS = String(prev).trim();
    const slash = prevS.indexOf('/');
    if (slash >= 0) {
      const fb = prevS.slice(slash + 1).trim();
      const loc = prevS.slice(0, slash).trim();
      if (nm === fb || nm === prevS || nm === loc) return base;
      return Object.assign({}, base, { [key]: `${loc}/${nm}`.slice(0, 40) });
    }
    if (prevS === nm) return base;
    return Object.assign({}, base, { [key]: `${prevS}/${nm}`.slice(0, 40) });
  }
  return Object.assign({}, base, { [key]: nm });
}

/** users.contact 등 쿼리용 전화 후보(오픈라이딩 상세 조회와 동일 규칙) */
function buildOpenRidingInvitePhoneQueryCandidates(normDigits) {
  const d = normalizePhoneDigits(normDigits);
  const candidates = [];
  const add = (x) => {
    const s = String(x || '').trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };
  if (d.length < 8) return candidates;
  add(d);
  if (d.length === 11 && d.startsWith('010')) {
    add(`${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7, 11)}`);
    add(`${d.slice(0, 3)} ${d.slice(3, 7)} ${d.slice(7, 11)}`);
    const rest11 = d.slice(3);
    add(`+82-10-${rest11.slice(0, 4)}-${rest11.slice(4, 8)}`);
    add(`+82 10-${rest11.slice(0, 4)}-${rest11.slice(4, 8)}`);
  }
  if (d.length === 11 && d.startsWith('011')) {
    add(`${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7, 11)}`);
  }
  if (d.length === 10 && d[0] === '0') {
    add(`${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6, 10)}`);
    add(`${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}`);
  }
  if (d.length >= 10 && d[0] === '0') {
    add(`82${d.slice(1)}`);
    add(`+82${d.slice(1)}`);
  }
  return candidates;
}

async function fetchUserDisplayNameByPhoneForOpenRiding(db, candidates) {
  if (!db || !candidates.length) return '';
  const col = collection(db, 'users');
  const fields = ['contact', 'phone', 'phoneNumber', 'tel'];
  for (const field of fields) {
    for (const c of candidates) {
      try {
        const q = query(col, where(field, '==', c), limit(1));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const row = snap.docs[0].data();
          const nm = String((row && row.name) || (row && row.displayName) || '').trim();
          if (nm) return nm;
        }
      } catch {
        /* 규칙·인덱스 등 */
      }
    }
  }
  return '';
}

function inviteDisplayAddressBookPart(stored) {
  const s = String(stored != null ? stored : '').trim();
  if (!s) return '';
  const i = s.indexOf('/');
  return (i >= 0 ? s.slice(0, i) : s).trim();
}

/**
 * 방장 전용: inviteDisplayByPhone 값을 users.name 과 병합 (주소록명/users이름, 미가입은 주소록만 유지)
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} hostUserId
 * @returns {Promise<{ updated: number }>}
 */
export async function enrichInviteDisplayByPhoneFromUsers(db, rideId, hostUserId) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  if (String(data.hostUserId || '').trim() !== String(hostUserId || '').trim()) throw new Error('FORBIDDEN');
  const idp = sanitizeInviteDisplayByPhone(data.inviteDisplayByPhone);
  const keys = Object.keys(idp);
  if (keys.length === 0) return { updated: 0 };
  const patch = {};
  for (const key of keys) {
    const stored = String(idp[key] != null ? idp[key] : '').trim();
    if (!stored) continue;
    const localOnly = inviteDisplayAddressBookPart(stored);
    if (!localOnly) continue;
    const candidates = buildOpenRidingInvitePhoneQueryCandidates(key);
    const fbName = await fetchUserDisplayNameByPhoneForOpenRiding(db, candidates);
    if (!fbName) continue;
    let next = stored;
    if (fbName !== localOnly) next = `${localOnly}/${fbName}`.slice(0, 40);
    else next = localOnly.slice(0, 40);
    if (next !== stored) patch[key] = next;
  }
  if (Object.keys(patch).length === 0) return { updated: 0 };
  await mergeInviteDisplayByPhoneForHost(db, rideId, hostUserId, patch);
  return { updated: Object.keys(patch).length };
}

function omitInviteDisplayByPhoneForPhone(inviteMap, phoneRaw) {
  const base = sanitizeInviteDisplayByPhone(inviteMap);
  const key = normalizePhoneDigits(phoneRaw);
  if (key.length < 8) return base;
  const o = { ...base };
  if (Object.prototype.hasOwnProperty.call(o, key)) {
    delete o[key];
    return o;
  }
  for (const k of Object.keys(o)) {
    const nk = normalizePhoneDigits(k);
    if (nk === key || (key.length >= 8 && nk.slice(-8) === key.slice(-8))) {
      delete o[k];
      break;
    }
  }
  return o;
}

/**
 * 사용자 선호 저장 (users 문서 merge)
 * CYCLE(라이딩 모임)은 기존 activeRegions/preferredLevels 필드를 그대로 쓰고(하위호환),
 * RUN(러닝 크루)은 별도 필드(runActiveRegions/runPreferredLevels)에 저장해 두 모임의
 * 맞춤 필터(관심 레벨·활동 지역) 체크값이 서로 섞이지 않고 개별로 관리되게 한다.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} userId
 * @param {{ activeRegions: string[], preferredLevels: string[] }} prefs
 * @param {string} [moimCategory] 'CYCLE' | 'RUN'
 */
export async function saveUserOpenRidingPreferences(db, userId, prefs, moimCategory) {
  const isRun = String(moimCategory || '').trim().toUpperCase() === 'RUN';
  const uref = doc(db, 'users', userId);
  await setDoc(
    uref,
    isRun
      ? {
          runActiveRegions: prefs.activeRegions || [],
          runPreferredLevels: prefs.preferredLevels || [],
          openRidingPrefsUpdatedAt: serverTimestamp()
        }
      : {
          activeRegions: prefs.activeRegions || [],
          preferredLevels: prefs.preferredLevels || [],
          openRidingPrefsUpdatedAt: serverTimestamp()
        },
    { merge: true }
  );
}

/**
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} userId
 * @param {string} [moimCategory] 'CYCLE' | 'RUN'
 */
export async function getUserOpenRidingPreferences(db, userId, moimCategory) {
  const isRun = String(moimCategory || '').trim().toUpperCase() === 'RUN';
  const snap = await getDoc(doc(db, 'users', userId));
  const d = snap.exists() ? snap.data() : {};
  return isRun
    ? {
        activeRegions: asStringArray(d.runActiveRegions),
        preferredLevels: asStringArray(d.runPreferredLevels)
      }
    : {
        activeRegions: asStringArray(d.activeRegions),
        preferredLevels: asStringArray(d.preferredLevels)
      };
}

/**
 * 라이딩 생성 (participants/waitlist 기본값)
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} hostUserId
 * @param {Record<string, unknown>} input
 */
export async function createRide(db, hostUserId, input) {
  /** Firestore·클라이언트 비교 일관성을 위해 방장 UID는 항상 trim 문자열 */
  const hostKey = String(hostUserId != null ? hostUserId : '').trim();
  const hostLabel = String(input.hostName || '').trim().slice(0, 80);
  const hostPhone = String(input.contactInfo || '').trim().slice(0, 80);
  const participantDisplay = {};
  if (hostKey && hostLabel) participantDisplay[hostKey] = hostLabel;
  /** 방장 기본값: 1번 참석 확정 + 참석자 간 연락처 공개(신청 시 공개와 동일 정책).
   * 단, 그룹세션(인도어 훈련 모임)은 생성자가 코치 등 훈련을 진행만 하고 본인은 참석하지
   * 않는 경우가 있어 기본 참석 확정을 적용하지 않는다 — 일반 참석자와 동일하게 "참석 신청"
   * 버튼으로 본인이 직접 신청해야 한다(2026-09). */
  let participants = asStringArray(input.participants).map((id) => String(id).trim()).filter(Boolean);
  if (hostKey && !input.isGroupSession) {
    participants = [hostKey, ...participants.filter((id) => id !== hostKey)];
  }
  const participantContact = {};
  const participantContactPublic = {};
  if (hostKey) {
    if (hostPhone) participantContact[hostKey] = hostPhone;
    /* 방장의 정원 목록 연락처 공개 여부는 생성 폼의 공개/비공개 토글(input.isContactPublic)을
       그대로 따라야 한다 — 예전엔 여기서 무조건 true로 고정해, 비공개로 생성해도 방장 본인의
       정원 목록 행에는 번호가 그대로 노출되던 버그였다(2026-08). */
    participantContactPublic[hostKey] = !!input.isContactPublic;
  }
  const isPrivate = !!input.isPrivate;
  const invitedRaw = Array.isArray(input.invitedList) ? input.invitedList : [];
  const invitedList = invitedRaw
    .map((x) => normalizePhoneDigits(typeof x === 'string' ? x : (x && x.phone) != null ? x.phone : x))
    .filter((d) => d.length >= 8);
  const inviteDisplayByPhone = sanitizeInviteDisplayByPhone(input.inviteDisplayByPhone);
  const inviteFriendUidByPhone = buildInviteFriendUidMapForInvitedPhones(invitedList, input.inviteFriendUidByPhone);
  const rideJoinPassword = isPrivate
    ? String(input.rideJoinPassword != null ? input.rideJoinPassword : '')
        .replace(/\D/g, '')
        .slice(0, 4)
    : '';

  const payload = {
    title: String(input.title || ''),
    date: input.date instanceof Timestamp ? input.date : Timestamp.fromDate(new Date(input.date)),
    departureTime: String(input.departureTime || ''),
    departureLocation: String(input.departureLocation || ''),
    distance: Number(input.distance) || 0,
    course: String(input.course || ''),
    level: String(input.level || '중급'),
    maxParticipants: Math.max(1, Number(input.maxParticipants) || 10),
    hostName: String(input.hostName || ''),
    contactInfo: String(input.contactInfo || ''),
    isContactPublic: !!input.isContactPublic,
    /* 클럽/크루 상세의 "모임 생성" 버튼으로 만든 경우에만 채워짐 — 그 그룹 상세의 캘린더가
       이 값으로 자신의 모임만 필터링해서 보여준다(2026-08). */
    groupId: String(input.groupId || '').trim(),
    gpxUrl: input.gpxUrl != null ? String(input.gpxUrl) : null,
    region: String(input.region || ''),
    isPrivate,
    invitedList,
    inviteDisplayByPhone,
    inviteFriendUidByPhone,
    rideJoinPassword: rideJoinPassword.length === 4 ? rideJoinPassword : '',
    participantContact,
    participantContactPublic,
    participants,
    waitlist: [],
    participantDisplay,
    hostUserId: hostKey || hostUserId,
    packRidingRules: normalizePackRidingRules(input.packRidingRules),
    category: normalizeOpenRideCategory(input.category),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    rideStatus: 'active',
    /* 그룹세션(인도어 훈련 모임)은 클럽 운영진이 만드는 훈련 일정이라 일반 라이딩 생성과 달리
       방장 SP 차감을 적용하지 않는다(2026-09). */
    hostPointChargeSp: input.isGroupSession ? 0 : HOST_CREATE_CHARGE_SP,
    hostPointCharged: !input.isGroupSession,
    hostPointRefunded: false,
    participantJoinChargeSp: JOIN_CHARGE_SP,
    isGroupSession: !!input.isGroupSession,
    isPersonalSession: !!input.isGroupSession && !!input.isPersonalSession,
    workoutId: input.workoutId != null ? String(input.workoutId) : null,
    workoutSource: input.workoutSource != null ? String(input.workoutSource) : null
  };
  const ridesCol = collection(db, 'rides');
  const rideRef = doc(ridesCol);
  const hostRef = doc(db, 'users', hostKey || String(hostUserId || '').trim());
  /* Firestore SDK 10.14.1 은 구독(onSnapshot) 중인 문서가 많은 상태에서 runTransaction 을 쓰면
     "INTERNAL ASSERTION FAILED: Unexpected state" 를 던지는 경우가 있다(SDK 내부 버그, 2026-11).
     이 경우 트랜잭션 대신 "읽기 → 검증 → 배치 쓰기"로 같은 작업을 수행한다. */
  const isFsInternalAssert = (e) => /INTERNAL ASSERTION FAILED|Unexpected state/i.test(String((e && e.message) || e || ''));
  const chargeCheck = (hostData) => {
    const hostAcc = Number(hostData.acc_points != null ? hostData.acc_points : 0) || 0;
    // 2026-10-02 관리자(grade=1)·부관리자(grade=3)는 포인트 보유와 관계없이 생성 가능(차감은 그대로 — 잔액 마이너스 허용)
    if (!isPointExemptGrade(hostData) && hostAcc < HOST_CREATE_CHARGE_SP) throw new Error('INSUFFICIENT_ACC_POINTS_HOST');
    return hostAcc;
  };
  const createViaTransaction = () => runTransaction(db, async (transaction) => {
    if (input.isGroupSession) {
      transaction.set(rideRef, payload);
      return;
    }
    const hostSnap = await transaction.get(hostRef);
    if (!hostSnap.exists()) throw new Error('HOST_USER_NOT_FOUND');
    const hostAcc = chargeCheck(hostSnap.data() || {});
    transaction.set(rideRef, payload);
    transaction.update(hostRef, {
      acc_points: hostAcc - HOST_CREATE_CHARGE_SP,
      openRidingPointUpdatedAt: serverTimestamp()
    });
  });
  const createViaBatch = async () => {
    if (input.isGroupSession) {
      await setDoc(rideRef, payload);
      return;
    }
    const hostSnap = await getDoc(hostRef);
    if (!hostSnap.exists()) throw new Error('HOST_USER_NOT_FOUND');
    const hostAcc = chargeCheck(hostSnap.data() || {});
    const batch = writeBatch(db);
    batch.set(rideRef, payload);
    batch.update(hostRef, {
      acc_points: hostAcc - HOST_CREATE_CHARGE_SP,
      openRidingPointUpdatedAt: serverTimestamp()
    });
    await batch.commit();
  };
  try {
    await createViaTransaction();
  } catch (txErr) {
    if (!isFsInternalAssert(txErr)) throw txErr;
    console.warn('[OpenRiding] runTransaction 내부 오류 → 배치 쓰기로 재시도:', txErr);
    await createViaBatch();
  }
  const createdRideId = rideRef.id;
  /* await: 생성 직후 바로 화면을 되돌아가 캘린더가 재조회할 때(Supabase 읽기 라우팅 시)
     Secondary에 아직 반영 안 된 새 모임이 안 보이던 버그(2026-08) 방지 — 실패해도 이 함수는
     내부에서 에러를 삼키므로 생성 자체는 그대로 성공 처리된다. */
  await scheduleOpenRideDualWriteFromFirestore(db, createdRideId, hostKey || hostUserId);
  return createdRideId;
}

/**
 * 방장 라이딩 수정 (참가자 명단 필드는 변경하지 않음)
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} hostUserId
 * @param {Record<string, unknown>} input
 */
export async function updateRideByHost(db, rideId, hostUserId, input) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  /* 2026-11-06: 사이트 관리자(grade=1)는 다른 사용자가 만든 모임도 수정 가능(firestore.rules 와 동일 조건).
     이 경우 방장 연락처 맵 키는 관리자가 아니라 실제 방장 UID 로 유지한다. */
  const isHostEditor = String(data.hostUserId || '').trim() === String(hostUserId || '').trim();
  const isAdminEditor = (function () {
    try {
      return typeof window !== 'undefined' && typeof window.isStelvioAdminGrade === 'function' &&
        typeof window.getLoginUserGrade === 'function' && window.isStelvioAdminGrade(window.getLoginUserGrade());
    } catch (e) { return false; }
  })();
  if (!isHostEditor && !isAdminEditor) throw new Error('FORBIDDEN');
  if (String(data.rideStatus || 'active') === 'cancelled') throw new Error('RIDE_CANCELLED');
  /* 그룹세션(인도어 훈련 모임) 수정 — 생성 화면과 같은 항목(세션명·날짜·시간·참가 인원·워크아웃)만 갱신한다.
     일반 모임용 필드(level·지역·초대 등)는 건드리지 않아 기존 값이 '중급' 등으로 덮이지 않는다. */
  if (data.isGroupSession === true) {
    const gsPatch = {
      title: String(input.title || ''),
      date: input.date instanceof Timestamp ? input.date : Timestamp.fromDate(new Date(input.date)),
      departureTime: String(input.departureTime || ''),
      maxParticipants: Math.max(1, Number(input.maxParticipants) || 10),
      hostName: String(input.hostName != null ? input.hostName : data.hostName || ''),
      contactInfo: String(input.contactInfo != null ? input.contactInfo : data.contactInfo || ''),
      workoutId: input.workoutId != null && String(input.workoutId) ? String(input.workoutId) : data.workoutId != null ? String(data.workoutId) : null,
      workoutSource: input.workoutSource ? String(input.workoutSource) : data.workoutSource != null ? String(data.workoutSource) : null,
      updatedAt: serverTimestamp()
    };
    await updateDoc(rideRef, gsPatch);
    await scheduleOpenRideDualWriteFromFirestore(db, rideId, hostUserId);
    return;
  }
  const isPrivate = !!input.isPrivate;
  const invitedRaw = Array.isArray(input.invitedList) ? input.invitedList : [];
  const invitedList = invitedRaw
    .map((x) => normalizePhoneDigits(typeof x === 'string' ? x : (x && x.phone) != null ? x.phone : x))
    .filter((d) => d.length >= 8);
  const existingIdp = sanitizeInviteDisplayByPhone(data.inviteDisplayByPhone);
  const fromForm = sanitizeInviteDisplayByPhone(input.inviteDisplayByPhone);
  const inviteDisplayByPhone = Object.assign({}, existingIdp, fromForm);
  const friendUidMerged = Object.assign(
    {},
    sanitizeInviteFriendUidByPhone(data.inviteFriendUidByPhone),
    sanitizeInviteFriendUidByPhone(input.inviteFriendUidByPhone)
  );
  const inviteFriendUidByPhone = buildInviteFriendUidMapForInvitedPhones(invitedList, friendUidMerged);
  const rideJoinPassword = isPrivate
    ? String(input.rideJoinPassword != null ? input.rideJoinPassword : '')
        .replace(/\D/g, '')
        .slice(0, 4)
    : '';

  const patch = {
    title: String(input.title || ''),
    date: input.date instanceof Timestamp ? input.date : Timestamp.fromDate(new Date(input.date)),
    departureTime: String(input.departureTime || ''),
    departureLocation: String(input.departureLocation || ''),
    distance: Number(input.distance) || 0,
    course: String(input.course || ''),
    level: String(input.level || '중급'),
    maxParticipants: Math.max(1, Number(input.maxParticipants) || 10),
    hostName: String(input.hostName || ''),
    contactInfo: String(input.contactInfo || ''),
    isContactPublic: !!input.isContactPublic,
    gpxUrl: input.gpxUrl != null ? String(input.gpxUrl) : data.gpxUrl != null ? String(data.gpxUrl) : null,
    region: String(input.region || ''),
    isPrivate,
    invitedList,
    inviteDisplayByPhone,
    inviteFriendUidByPhone,
    rideJoinPassword: isPrivate && rideJoinPassword.length === 4 ? rideJoinPassword : '',
    packRidingRules: normalizePackRidingRules(input.packRidingRules),
    category: normalizeOpenRideCategory(input.category != null ? input.category : data.category),
    updatedAt: serverTimestamp()
  };
  const hostKeyForContact = String(data.hostUserId != null ? data.hostUserId : '').trim();
  if (hostKeyForContact) {
    /* 정원 목록에 노출되는 방장 본인 행도 이 수정 폼의 공개/비공개 설정을 그대로 따르게
       한다 — createRide와 동일하게, 이 값을 안 맞춰주면 수정으로 비공개를 선택해도 정원
       목록에는 예전 공개 상태가 그대로 남아있게 된다(2026-08). */
    patch['participantContact.' + hostKeyForContact] = String(input.contactInfo || '').trim().slice(0, 80);
    patch['participantContactPublic.' + hostKeyForContact] = !!input.isContactPublic;
  }
  await updateDoc(rideRef, patch);
  await scheduleOpenRideDualWriteFromFirestore(db, rideId, hostUserId);
}

/**
 * 모임 정산(참가비 등 분담금) 등록·수정 — 방장 또는 정산 등록자만 가능.
 * 최초 등록(ride.settlement 없음)은 확정 참가자 누구나 등록자가 될 수 있고, 이후엔
 * 방장 또는 그 등록자만 수정 가능(firestore.rules의 조건과 반드시 맞춰 유지).
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} uid 요청자
 * @param {{ items: Array<{id?:string,label:string,amount:number|string,participantUids:string[]}>,
 *           bankAccount: {bank:string,accountNumber:string,holderName:string}, registeredByName?: string }} settlement
 */
export async function updateRideSettlement(db, rideId, uid, settlement) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  const isHost = String(data.hostUserId || '') === String(uid);
  const existing = data.settlement || null;
  const isRegistrant = !!existing && String(existing.registeredBy || '') === String(uid);
  if (!isHost && !isRegistrant) {
    const parts = Array.isArray(data.participants) ? data.participants.map(String) : [];
    if (existing || parts.indexOf(String(uid)) === -1) throw new Error('FORBIDDEN');
  }

  const items = Array.isArray(settlement && settlement.items)
    ? settlement.items
        .map((it) => ({
          id: String((it && it.id) || '').trim() || Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
          label: String((it && it.label) || '').trim().slice(0, 60),
          amount: Math.max(0, Math.round(Number(it && it.amount) || 0)),
          participantUids: Array.isArray(it && it.participantUids) ? it.participantUids.map(String) : []
        }))
        .filter((it) => it.label && it.amount > 0 && it.participantUids.length > 0)
    : [];
  const bankAccountInput = (settlement && settlement.bankAccount) || {};
  const bankAccount = {
    bank: String(bankAccountInput.bank || '').trim().slice(0, 30),
    accountNumber: String(bankAccountInput.accountNumber || '').replace(/\D/g, '').slice(0, 20),
    holderName: String(bankAccountInput.holderName || '').trim().slice(0, 40)
  };

  await updateDoc(rideRef, {
    settlement: {
      registeredBy: existing ? existing.registeredBy : uid,
      registeredByName: existing ? existing.registeredByName || '' : String((settlement && settlement.registeredByName) || '').slice(0, 40),
      items,
      bankAccount
    },
    updatedAt: serverTimestamp()
  });
  await scheduleOpenRideDualWriteFromFirestore(db, rideId, data.hostUserId);
}

/**
 * 정산 내역 전체 삭제 — 방장 또는 정산 등록자만 가능.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} uid 요청자
 */
export async function deleteRideSettlement(db, rideId, uid) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  const isHost = String(data.hostUserId || '') === String(uid);
  const existing = data.settlement || null;
  const isRegistrant = !!existing && String(existing.registeredBy || '') === String(uid);
  if (!isHost && !isRegistrant) throw new Error('FORBIDDEN');
  await updateDoc(rideRef, { settlement: null, updatedAt: serverTimestamp() });
  await scheduleOpenRideDualWriteFromFirestore(db, rideId, data.hostUserId);
}

/**
 * 정산 입금완료 자가 표시 — 확정 참가자 본인만 자신의 상태를 토글할 수 있다(firestore.rules와 동일 조건).
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} uid 요청자(본인)
 * @param {boolean} paid true면 입금완료로, false면 미입금으로
 */
export async function toggleMySettlementPaid(db, rideId, uid, paid) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  const existing = data.settlement || null;
  if (!existing) throw new Error('SETTLEMENT_NOT_FOUND');
  const parts = Array.isArray(data.participants) ? data.participants.map(String) : [];
  if (parts.indexOf(String(uid)) === -1) throw new Error('FORBIDDEN');

  const prevPaidUids = Array.isArray(existing.paidUids) ? existing.paidUids.map(String) : [];
  const uidStr = String(uid);
  const nextPaidUids = paid
    ? prevPaidUids.indexOf(uidStr) === -1
      ? prevPaidUids.concat([uidStr])
      : prevPaidUids
    : prevPaidUids.filter((u) => u !== uidStr);

  await updateDoc(rideRef, {
    settlement: Object.assign({}, existing, { paidUids: nextPaidUids }),
    updatedAt: serverTimestamp()
  });
  await scheduleOpenRideDualWriteFromFirestore(db, rideId, data.hostUserId);
}

/**
 * 방장 전용: inviteDisplayByPhone 부분 병합 (프로필 DB에서 조회한 실명을 저장해 초대받은 사용자도 동일 문서로 표시)
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} hostUserId
 * @param {Record<string, unknown>} partialMap 정규화 전화 키 → 표시 이름
 */
export async function mergeInviteDisplayByPhoneForHost(db, rideId, hostUserId, partialMap) {
  const rideRef = doc(db, 'rides', rideId);
  const snap = await getDoc(rideRef);
  if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
  const data = snap.data();
  if (String(data.hostUserId || '') !== String(hostUserId)) throw new Error('FORBIDDEN');
  const existing = sanitizeInviteDisplayByPhone(data.inviteDisplayByPhone);
  const incoming = sanitizeInviteDisplayByPhone(partialMap);
  const merged = Object.assign({}, existing, incoming);
  await updateDoc(rideRef, {
    inviteDisplayByPhone: merged,
    updatedAt: serverTimestamp()
  });
  scheduleOpenRideDualWriteFromFirestore(db, rideId, hostUserId);
}

/** @param {Record<string, unknown>} data */
function collectJoinRefundTargetUids(data) {
  const refundTargets = new Set();
  const hostUid = String(data.hostUserId || '').trim();
  asStringArray(data.participants).forEach((uidRaw) => {
    const uid = String(uidRaw != null ? uidRaw : '').trim();
    if (!uid || uid === hostUid) return;
    refundTargets.add(uid);
  });
  asStringArray(data.waitlist).forEach((uidRaw) => {
    const uid = String(uidRaw != null ? uidRaw : '').trim();
    if (!uid || uid === hostUid) return;
    refundTargets.add(uid);
  });
  return refundTargets;
}

/** @param {Record<string, unknown>} data */
function shouldRefundHostPointsOnCancel(data) {
  return (
    data.hostPointCharged === true &&
    data.hostPointRefunded !== true &&
    Number(data.hostPointChargeSp != null ? data.hostPointChargeSp : HOST_CREATE_CHARGE_SP) > 0
  );
}

/**
 * 트랜잭션 내 환불 대상 users 문서를 모두 읽은 뒤, 호출 측에서 write 단계로 진행.
 * @param {import('firebase/firestore').Transaction} transaction
 * @param {import('firebase/firestore').Firestore} db
 * @param {Record<string, unknown>} data
 * @param {string} hostUserId
 */
async function readRideHostRefundUserSnaps(transaction, db, data, hostUserId, rideId) {
  const joinRefundSp =
    Number(data.participantJoinChargeSp != null ? data.participantJoinChargeSp : JOIN_CHARGE_SP) || JOIN_CHARGE_SP;
  const shouldRefundHost = shouldRefundHostPointsOnCancel(data);
  /** @type {Array<{ ref: import('firebase/firestore').DocumentReference, acc: number }>} */
  const participantRefunds = [];

  if (joinRefundSp > 0) {
    for (const uid of collectJoinRefundTargetUids(data)) {
      const userRef = doc(db, 'users', uid);
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists()) continue;
      const userData = userSnap.data() || {};
      const userAcc = Number(userData.acc_points != null ? userData.acc_points : 0) || 0;
      // 멤버십 클럽 그룹세션 무료 참석(사용자 문서에 0 기록)은 환급 없음
      const log = userData.groupSessionJoinCharges && typeof userData.groupSessionJoinCharges === 'object'
        ? userData.groupSessionJoinCharges : {};
      const amount = rideId && Object.prototype.hasOwnProperty.call(log, String(rideId))
        ? Math.max(0, Number(log[String(rideId)]) || 0)
        : joinRefundSp;
      if (amount > 0) participantRefunds.push({ ref: userRef, acc: userAcc, amount });
    }
  }

  /** @type {{ ref: import('firebase/firestore').DocumentReference, acc: number, amount: number } | null} */
  let hostRefund = null;
  if (shouldRefundHost) {
    const hostRef = doc(db, 'users', String(hostUserId).trim());
    const hostSnap = await transaction.get(hostRef);
    if (hostSnap.exists()) {
      const hostData = hostSnap.data() || {};
      const hostAcc = Number(hostData.acc_points != null ? hostData.acc_points : 0) || 0;
      const refundSp = Number(data.hostPointChargeSp != null ? data.hostPointChargeSp : HOST_CREATE_CHARGE_SP) || 0;
      hostRefund = { ref: hostRef, acc: hostAcc, amount: refundSp };
    }
  }

  return { joinRefundSp, participantRefunds, hostRefund, shouldRefundHost };
}

/**
 * @param {import('firebase/firestore').Transaction} transaction
 * @param {number} joinRefundSp
 * @param {Array<{ ref: import('firebase/firestore').DocumentReference, acc: number }>} participantRefunds
 * @param {{ ref: import('firebase/firestore').DocumentReference, acc: number, amount: number } | null} hostRefund
 */
function applyRideHostRefundWrites(transaction, joinRefundSp, participantRefunds, hostRefund) {
  if (joinRefundSp > 0) {
    for (const { ref, acc, amount } of participantRefunds) {
      transaction.update(ref, {
        acc_points: acc + (amount != null ? amount : joinRefundSp),
        openRidingPointUpdatedAt: serverTimestamp()
      });
    }
  }
  if (hostRefund) {
    transaction.update(hostRefund.ref, {
      acc_points: hostRefund.acc + hostRefund.amount,
      openRidingPointUpdatedAt: serverTimestamp()
    });
  }
}

/**
 * 방장 폭파(취소) — 참가자 수와 무관하게 문서는 유지하고 rideStatus=cancelled로 표시.
 * 완전 삭제는 별도의 deleteRideByHost 전용 액션만 담당한다(2026-08 회귀 수정: 확정 참가자
 * 0명일 때 문서를 통째로 지우던 분기가 있었는데, 이 경우 폭파된 모임이 달력에서 아예
 * 사라져버리는 버그였다 — 폭파는 취소 표시이지 삭제가 아니다).
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} hostUserId
 * @returns {Promise<{ deleted: boolean }>}
 */
export async function cancelRideByHost(db, rideId, hostUserId) {
  const rideRef = doc(db, 'rides', rideId);
  try {
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(rideRef);
      if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
      const data = snap.data();
      if (String(data.hostUserId || '') !== String(hostUserId)) throw new Error('FORBIDDEN');

      const { joinRefundSp, participantRefunds, hostRefund, shouldRefundHost } = await readRideHostRefundUserSnaps(
        transaction,
        db,
        data,
        hostUserId,
        rideRef.id
      );
      applyRideHostRefundWrites(transaction, joinRefundSp, participantRefunds, hostRefund);

      transaction.update(rideRef, {
        rideStatus: 'cancelled',
        hostPointRefunded: shouldRefundHost ? true : data.hostPointRefunded === true,
        cancelledAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    });
  } catch (err) {
    if (err && err.message === 'RIDE_NOT_FOUND') {
      /* deleteRideByHost와 동일한 이유 — Firestore엔 없지만 Supabase엔 유령 행이 남은 경우 정리. */
      await runSecondaryAfterOpenRideDelete(hostUserId, rideId).catch(function () {});
    }
    throw err;
  }
  await scheduleOpenRideDualWriteFromFirestore(db, rideId, hostUserId);
  return { deleted: false };
}

/**
 * 방장 전용: 등록 라이딩 문서 영구 삭제 (참가자 수와 무관)
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} hostUserId
 * @returns {Promise<{ deleted: boolean }>}
 */
export async function deleteRideByHost(db, rideId, hostUserId) {
  const rideRef = doc(db, 'rides', rideId);
  try {
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(rideRef);
      if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
      const data = snap.data();
      if (String(data.hostUserId || '') !== String(hostUserId)) throw new Error('FORBIDDEN');

      const { joinRefundSp, participantRefunds, hostRefund } = await readRideHostRefundUserSnaps(
        transaction,
        db,
        data,
        hostUserId,
        rideRef.id
      );
      applyRideHostRefundWrites(transaction, joinRefundSp, participantRefunds, hostRefund);
      transaction.delete(rideRef);
    });
  } catch (err) {
    if (err && err.message === 'RIDE_NOT_FOUND') {
      /* Firestore엔 이미 없는데 Supabase(secondary)엔 유령 행이 남아 목록/캘린더에 계속
         보이는 경우(dual-write delete 실패 등) — 정리 relay를 태워 secondary도 지운다.
         이게 없으면 화면은 "삭제됨"으로 취급해 돌아가지만 목록엔 계속 남아있게 된다(2026-08). */
      await runSecondaryAfterOpenRideDelete(hostUserId, rideId).catch(function () {});
    }
    throw err;
  }
  /* await: 삭제 확인 후 캘린더로 돌아갈 때 Supabase 읽기 라우팅에서도 곧바로 사라지도록,
     화면 이동 전에 Secondary 삭제까지 끝내둔다(실패해도 onOpenRideWrittenDualWrite 트리거가
     비동기 백업으로 정리한다 — deleteOpenRideFromSupabase 참고). */
  await runSecondaryAfterOpenRideDelete(hostUserId, rideId);
  return { deleted: true };
}

/**
 * GPX 업로드 후 다운로드 URL
 * @param {import('firebase/storage').FirebaseStorage} storage
 * @param {File|Blob} file
 * @param {string} rideId 임시 폴더면 'draft/{uid}/{timestamp}'
 */
export async function uploadRideGpx(storage, file, rideId) {
  const safeSeg = String(rideId || 'draft').replace(/[/\\]/g, '_').slice(0, 180);
  const path = `open_riding_gpx/${safeSeg}/${Date.now()}.gpx`;
  const ref = storageRef(storage, path);
  const contentType =
    file && file.type && String(file.type).trim() ? String(file.type).trim() : 'application/gpx+xml';
  await uploadBytes(ref, file, { contentType });
  return getDownloadURL(ref);
}

/**
 * 기간 내 라이딩 목록 (날짜 오름차순)
 * @param {import('firebase/firestore').Firestore} db
 * @param {Date} from
 * @param {Date} to
 */
export async function fetchRidesInDateRange(db, from, to) {
  return fetchRidesInDateRangeRouted(db, from, to);
}

/**
 * 단일 라이딩
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 */
export async function fetchRideById(db, rideId) {
  return fetchRideByIdRouted(db, rideId);
}

/**
 * Ride detail: live subscription so hostPublicReviewSummary updates reach guests without reload.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {(data: (Record<string, unknown> & { id: string }) | null) => void} onNext
 * @param {(err: Error) => void} [onError]
 * @returns {() => void} unsubscribe
 */
export function subscribeRideById(db, rideId, onNext, onError) {
  return subscribeRideByIdRouted(db, rideId, onNext, onError);
}

/**
 * Persist host ride-review summary on the ride doc for guests (they cannot read users/{hostUid}/logs).
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} rideDateYmd Seoul calendar YYYY-MM-DD
 * @param {object} mergedLog from openRidingMergeLogsForReviewSummary
 */
export function sanitizeHostPublicReviewSummaryPayload(mergedLog) {
  if (!mergedLog || typeof mergedLog !== 'object') return null;
  try {
    const raw = {
      distance_km: mergedLog.distance_km,
      duration_sec: mergedLog.duration_sec,
      tss: mergedLog.tss,
      if: mergedLog.if,
      kilojoules: mergedLog.kilojoules,
      elevation_gain: mergedLog.elevation_gain,
      avg_speed_kmh: mergedLog.avg_speed_kmh,
      avg_cadence: mergedLog.avg_cadence,
      avg_hr: mergedLog.avg_hr,
      max_hr: mergedLog.max_hr,
      avg_watts: mergedLog.avg_watts,
      weighted_watts: mergedLog.weighted_watts,
      max_watts: mergedLog.max_watts,
      time_in_zones: mergedLog.time_in_zones,
      source: mergedLog.source != null ? String(mergedLog.source) : 'strava'
    };
    return JSON.parse(JSON.stringify(raw));
  } catch (e) {
    return null;
  }
}

export async function syncHostPublicReviewSummary(db, rideId, rideDateYmd, mergedLog, chartProfile) {
  const summary = sanitizeHostPublicReviewSummaryPayload(mergedLog);
  if (!db || !rideId || !rideDateYmd || !summary) return;
  const uidForPeak =
    chartProfile && typeof chartProfile === 'object'
      ? String(chartProfile.uid != null ? chartProfile.uid : chartProfile.id != null ? chartProfile.id : '').trim()
      : '';
  let resolvedPeakHr = null;
  if (uidForPeak && typeof globalThis !== 'undefined') {
    const rollFn = globalThis.fetchMaxHrRolling365Days || globalThis.getMaxHrFromLogsRolling365Days;
    if (typeof rollFn === 'function') {
      try {
        const res = await rollFn(uidForPeak);
        const hr = res && res.maxHr != null ? Number(res.maxHr) : NaN;
        if (hr > 0) resolvedPeakHr = hr;
      } catch (_e) {
        /* host-only; chartProfile fallback below */
      }
    }
  }
  if (resolvedPeakHr == null && chartProfile && Number(chartProfile.max_hr) > 0) {
    resolvedPeakHr = Number(chartProfile.max_hr);
  }
  if (resolvedPeakHr != null && resolvedPeakHr > 0) {
    summary.zone_ref_max_hr = resolvedPeakHr;
    summary.zone_ref_window = '365d';
  }
  const block = {
    rideDateYmd: String(rideDateYmd).trim(),
    summary: summary,
    updatedAt: serverTimestamp()
  };
  if (chartProfile && typeof chartProfile === 'object') {
    const uid = String(chartProfile.uid != null ? chartProfile.uid : chartProfile.id != null ? chartProfile.id : '')
      .trim();
    if (uid) {
      const maxHr =
        resolvedPeakHr != null && resolvedPeakHr > 0
          ? resolvedPeakHr
          : Number(chartProfile.max_hr) > 0
            ? Number(chartProfile.max_hr)
            : 190;
      block.chartProfile = {
        uid: uid,
        ftp: Number(chartProfile.ftp) > 0 ? Number(chartProfile.ftp) : 200,
        max_hr: maxHr
      };
    }
  }
  await updateDoc(doc(db, 'rides', rideId), {
    hostPublicReviewSummary: block
  });
  scheduleOpenRideDualWriteFromFirestore(db, rideId, null);
}

/** YYYY-M-D / YYYY-MM-DD 등을 YYYY-MM-DD로 맞춤 (합산·저장 시 일자 불일치 방지) */
function normalizeParticipantReviewYmd(ymd) {
  if (ymd == null) return '';
  const s = String(ymd).trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return s;
  const pad2 = (n) => String(Number(n)).padStart(2, '0');
  return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
}

/**
 * 라이딩 일정일과 맞는 방장 공개 후기 요약 거리(km). participantStravaReview에 방장 문서가 없을 때 합산에 사용.
 * @param {unknown} rideData rides 문서
 * @param {string} rideDateYmdNorm normalizeParticipantReviewYmd 결과
 */
function hostPublicReviewDistanceKmForRideSchedule(rideData, rideDateYmdNorm) {
  if (!rideDateYmdNorm || !rideData || typeof rideData !== 'object') return 0;
  const h = rideData.hostPublicReviewSummary;
  if (!h || typeof h !== 'object') return 0;
  const s = h.summary;
  if (!s || typeof s !== 'object') return 0;
  const dYmd = normalizeParticipantReviewYmd(String(h.rideDateYmd != null ? h.rideDateYmd : '').trim());
  if (!dYmd || dYmd !== rideDateYmdNorm) return 0;
  const dist = Number(s.distance_km != null ? s.distance_km : 0) || 0;
  return dist > 0 ? dist : 0;
}

/**
 * 참석자(방장 포함) STRAVA 일지 거리를 라이딩별로 저장 — 후기 화면 누적거리 합산용
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} userId
 * @param {string} rideDateYmd Seoul YYYY-MM-DD
 * @param {{ distance_km?: number, source?: string }} mergedLog openRidingMergeLogsForReviewSummary 결과
 */
export async function syncParticipantStravaReviewContribution(db, rideId, userId, rideDateYmd, mergedLog) {
  if (!db || !rideId || !userId || !rideDateYmd || !mergedLog || typeof mergedLog !== 'object') return;
  const src = String(mergedLog.source != null ? mergedLog.source : '').toLowerCase();
  if (src !== 'strava') return;
  const dist = Number(mergedLog.distance_km);
  if (!Number.isFinite(dist) || dist <= 0) return;
  const ref = doc(db, 'rides', String(rideId).trim(), 'participantStravaReview', String(userId).trim());
  const ymdStored = normalizeParticipantReviewYmd(rideDateYmd) || String(rideDateYmd).trim();
  await setDoc(
    ref,
    {
      rideDateYmd: ymdStored,
      distanceKm: dist,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
}

/**
 * 후기「함께 달린 거리」: 방장 공개 후기 거리(일정일 일치) + participantStravaReview 합계.
 * 방장 문서가 서브컬렉션에도 있으면 공개 후기 거리로 대체해 이중 합산하지 않음.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} rideDateYmd
 * @param {string} [hostUserId] 방장 uid (없으면 서브컬렉션 합만). 생략 시 (db, rideId, ymd, onNext, onError) 5인자 호환
 * @param {(sumKm: number) => void} onNext
 * @param {(err: Error) => void} [onError]
 * @returns {() => void} unsubscribe
 */
export function subscribeParticipantStravaReviewSumKm(db, rideId, rideDateYmd, hostUserId, onNext, onError) {
  const legacy5 = typeof hostUserId === 'function';
  let hostUid = '';
  let onCb = onNext;
  let errCb = onError;
  if (legacy5) {
    onCb = hostUserId;
    errCb = typeof onNext === 'function' ? onNext : undefined;
  } else {
    hostUid = String(hostUserId != null ? hostUserId : '').trim();
    onCb = onNext;
    errCb = onError;
  }
  if (!db || rideId == null || String(rideId).trim() === '' || !rideDateYmd || String(rideDateYmd).trim() === '') {
    if (typeof onCb === 'function') onCb(0);
    return function () {};
  }
  const ymdNorm = normalizeParticipantReviewYmd(rideDateYmd);
  const rideIdTrim = String(rideId).trim();
  const colRef = collection(db, 'rides', rideIdTrim, 'participantStravaReview');

  const errHandler =
    errCb ||
    function (err) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[openRiding] subscribeParticipantStravaReviewSumKm', err);
      }
      if (typeof onCb === 'function') onCb(0);
    };

  if (legacy5) {
    return onSnapshot(
      colRef,
      (snap) => {
        let sum = 0;
        snap.forEach((d) => {
          const data = d.data();
          const dYmdRaw = String(data.rideDateYmd != null ? data.rideDateYmd : '').trim();
          const dYmd = normalizeParticipantReviewYmd(dYmdRaw);
          const dist = Number(data.distanceKm != null ? data.distanceKm : 0) || 0;
          if (dist <= 0) return;
          if (!dYmdRaw || dYmd === ymdNorm) {
            sum += dist;
          }
        });
        if (typeof onCb === 'function') onCb(sum);
      },
      errHandler
    );
  }

  const rideRef = doc(db, 'rides', rideIdTrim);

  /** @type {import('firebase/firestore').QuerySnapshot | null} */
  let latestColSnap = null;
  /** @type {unknown} */
  let latestRideData = null;

  /** 참석 확정자만 합산(이탈·잔존 문서 혼선 방지). participants 필드가 없으면 필터 생략. */
  function participantsUidSetForStravaSum(rideData) {
    if (!rideData || typeof rideData !== 'object') return null;
    if (!Array.isArray(rideData.participants)) return null;
    const s = new Set();
    rideData.participants.forEach((x) => {
      const u = String(x != null ? x : '').trim();
      if (u) s.add(u);
    });
    return s;
  }

  function emitTogether() {
    if (latestColSnap == null) return;
    let sumAll = 0;
    let hostSubKm = 0;
    const allowedUids = participantsUidSetForStravaSum(latestRideData);
    const hostUidTrim = hostUid ? String(hostUid).trim() : '';
    latestColSnap.forEach((d) => {
      const docUid = String(d.id != null ? d.id : '').trim();
      if (allowedUids != null && docUid && !allowedUids.has(docUid)) return;
      const data = d.data();
      const dYmdRaw = String(data.rideDateYmd != null ? data.rideDateYmd : '').trim();
      const dYmd = normalizeParticipantReviewYmd(dYmdRaw);
      const dist = Number(data.distanceKm != null ? data.distanceKm : 0) || 0;
      if (dist <= 0) return;
      if (!dYmdRaw || dYmd === ymdNorm) {
        sumAll += dist;
        if (hostUidTrim && docUid === hostUidTrim) hostSubKm = dist;
      }
    });
    const hostSummaryKm = hostPublicReviewDistanceKmForRideSchedule(latestRideData, ymdNorm);
    const together = sumAll + Math.max(0, hostSummaryKm - hostSubKm);
    if (typeof onCb === 'function') onCb(together);
  }

  const unsubRide = onSnapshot(
    rideRef,
    (rideSnap) => {
      latestRideData = rideSnap.exists() ? rideSnap.data() : null;
      emitTogether();
    },
    errHandler
  );

  const unsubCol = onSnapshot(
    colRef,
    (snap) => {
      latestColSnap = snap;
      emitTogether();
    },
    errHandler
  );

  return function () {
    unsubCol();
    unsubRide();
  };
}

/**
 * 참석 신청: 정원이 차면 대기열 끝에 추가
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} userId
 * @param {string} [displayName] 참가자 목록 표시용 이름(프로필)
 * @param {string} [participantPhone] 방장에게만 공개되는 신청자 연락처
 * @param {{ contactPublicToParticipants?: boolean, joinPasswordAttempt?: string }} [joinOpts]
 * @returns {Promise<{ status: string, role?: string, position?: number }>}
 */
/** 참석 신청 시 사용자 문서 갱신 — 차감이 있으면 포인트 차감, 멤버십 그룹세션 무료 참석은 기록만 */
function joinUserUpdate(userAcc, chargeSp, freeClubSession, rideId) {
  const upd = {};
  if (chargeSp > 0) {
    upd.acc_points = userAcc - chargeSp;
    upd.openRidingPointUpdatedAt = serverTimestamp();
  }
  if (freeClubSession) upd[`groupSessionJoinCharges.${String(rideId)}`] = 0;
  if (!Object.keys(upd).length) upd.openRidingPointUpdatedAt = serverTimestamp();
  return upd;
}

/** 멤버십 클럽 회원 문서가 유효한지(존재 + 가입 기간 만료 전, KST 날짜 기준) */
function isActiveClubMemberDoc(mSnap) {
  if (!mSnap || !mSnap.exists()) return false;
  const m = mSnap.data() || {};
  let exp = m.membershipExpiresAt;
  if (exp && typeof exp.toDate === 'function') exp = exp.toDate();
  if (!exp) return true;
  let ymd = '';
  if (exp instanceof Date) {
    ymd = new Date(exp.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  } else {
    ymd = String(exp).slice(0, 10);
  }
  const todayKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  return !ymd || ymd >= todayKst;
}

export async function joinRideTransaction(db, rideId, userId, displayName, participantPhone, joinOpts) {
  const opt = joinOpts && typeof joinOpts === 'object' ? joinOpts : {};
  const contactPublicToParticipants =
    joinOpts === undefined || joinOpts === null ? true : !!opt.contactPublicToParticipants;
  const joinPasswordAttempt = String(opt.joinPasswordAttempt != null ? opt.joinPasswordAttempt : '')
    .replace(/\D/g, '')
    .slice(0, 4);
  const nameLabel = String(displayName != null ? displayName : '라이더').trim().slice(0, 80) || '라이더';
  const phoneLabel = String(participantPhone != null ? participantPhone : '').trim().slice(0, 80);
  const rideRef = doc(db, 'rides', rideId);
  const result = await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(rideRef);
    if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
    const data = snap.data();
    const userRef = doc(db, 'users', String(userId).trim());
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists()) throw new Error('USER_NOT_FOUND');
    const userData = userSnap.data() || {};
    const userAcc = Number(userData.acc_points != null ? userData.acc_points : 0) || 0;
    let chargeSp = Number(data.participantJoinChargeSp != null ? data.participantJoinChargeSp : JOIN_CHARGE_SP) || JOIN_CHARGE_SP;
    /*
     * 2026-09-30 멤버십 클럽 그룹세션: 클럽 회원(멤버십 유효)만 참석 가능하고 10SP 차감 없이 신청.
     * 일반 라이딩 모임·비멤버십 클럽 그룹세션은 기존대로(10SP 차감).
     */
    const sessionGid = data.isGroupSession ? String(data.groupId || '').trim() : '';
    let freeClubSession = false;
    if (sessionGid) {
      const gSnap = await transaction.get(doc(db, 'stelvio_riding_groups', sessionGid));
      if (gSnap.exists() && (gSnap.data() || {}).isPaid === true) {
        const mSnap = await transaction.get(doc(db, 'stelvio_riding_groups', sessionGid, 'members', String(userId).trim()));
        if (String(data.hostUserId || '') !== String(userId) && !isActiveClubMemberDoc(mSnap)) {
          throw new Error('MEMBERSHIP_REQUIRED');
        }
        chargeSp = 0;
        freeClubSession = true;
      }
    }
    // 2026-10-02 초기 활성화: 참석 포인트는 -100SP 까지 외상 허용(차감 후 잔액이 -100 미만이면 불가)
    // 관리자(grade=1)·부관리자(grade=3)는 포인트 보유와 관계없이 참석 가능(차감은 그대로)
    if (chargeSp > 0 && !isPointExemptGrade(userData) && userAcc - chargeSp < JOIN_CREDIT_FLOOR_SP) throw new Error('INSUFFICIENT_ACC_POINTS_JOIN');
    if (String(data.rideStatus || 'active') === 'cancelled') throw new Error('RIDE_CANCELLED');
    if (isOpenRidingScheduleEnded(data)) throw new Error('RIDE_JOIN_CLOSED');
    const isPrivate = !!data.isPrivate;
    const invitedList = asStringArray(data.invitedList);
    const hostUid = String(data.hostUserId || '');
    const pwdStored = String(data.rideJoinPassword != null ? data.rideJoinPassword : '')
      .replace(/\D/g, '')
      .slice(0, 4);
    if (isPrivate && hostUid !== String(userId)) {
      const invited = isUserPhoneInvitedToRide(phoneLabel, invitedList);
      const pwdOk = pwdStored.length === 4 && joinPasswordAttempt === pwdStored;
      if (!invited && !pwdOk) {
        throw new Error('INVITE_ONLY');
      }
    }
    let participants = asStringArray(data.participants);
    let waitlist = asStringArray(data.waitlist);
    let participantDisplay = { ...asParticipantDisplay(data.participantDisplay) };
    let participantContact = { ...asParticipantContact(data.participantContact) };
    let participantContactPublic = { ...asParticipantContactPublic(data.participantContactPublic) };
    const max = Math.max(1, Number(data.maxParticipants) || 1);

    if (participants.includes(userId)) {
      return { status: 'already', role: 'participant' };
    }
    const wIdx = waitlist.indexOf(userId);
    if (wIdx >= 0) {
      return { status: 'already', role: 'waitlist', position: wIdx + 1 };
    }

    participantDisplay = Object.assign({}, participantDisplay, { [String(userId)]: nameLabel });
    if (phoneLabel) participantContact[String(userId)] = phoneLabel;
    participantContactPublic[String(userId)] = contactPublicToParticipants;
    const inviteJoinedUidByPhone = mergeInviteJoinedUidOnJoin(data.inviteJoinedUidByPhone, phoneLabel, userId);
    const inviteDisplayByPhone = mergeInviteDisplayOnJoin(data.inviteDisplayByPhone, phoneLabel, nameLabel);

    if (participants.length < max) {
      participants = [...participants, userId];
      transaction.update(rideRef, {
        participants,
        participantDisplay,
        participantContact,
        participantContactPublic,
        inviteJoinedUidByPhone,
        inviteDisplayByPhone,
        updatedAt: serverTimestamp()
      });
      transaction.update(userRef, joinUserUpdate(userAcc, chargeSp, freeClubSession, rideId));
      return { status: 'joined', role: 'participant', chargedSp: chargeSp };
    }

    waitlist = [...waitlist, userId];
    transaction.update(rideRef, {
      waitlist,
      participantDisplay,
      participantContact,
      participantContactPublic,
      inviteJoinedUidByPhone,
      inviteDisplayByPhone,
      updatedAt: serverTimestamp()
    });
    transaction.update(userRef, joinUserUpdate(userAcc, chargeSp, freeClubSession, rideId));
    return { status: 'joined', role: 'waitlist', position: waitlist.length, chargedSp: chargeSp };
  });
  scheduleOpenRideDualWriteFromFirestore(db, rideId, userId);
  return result;
}

/**
 * 취소: 대기면 제거만. 참석확정이면 제거 후 대기1명 자동 승급.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {string} userId
 */
export async function leaveRideTransaction(db, rideId, userId) {
  const rideRef = doc(db, 'rides', rideId);
  const result = await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(rideRef);
    if (!snap.exists()) throw new Error('RIDE_NOT_FOUND');
    const data = snap.data();
    if (isOpenRidingScheduleEnded(data)) throw new Error('RIDE_JOIN_CLOSED');
    let participants = asStringArray(data.participants);
    let waitlist = asStringArray(data.waitlist);

    const userRef = doc(db, 'users', String(userId).trim());
    const userSnap = await transaction.get(userRef);
    if (!userSnap.exists()) throw new Error('USER_NOT_FOUND');
    const userData = userSnap.data() || {};
    const userAcc = Number(userData.acc_points != null ? userData.acc_points : 0) || 0;
    /*
     * 신청 때 실제 차감한 SP 만 환급 — 멤버십 클럽 그룹세션 무료 참석은 사용자 문서
     * groupSessionJoinCharges.{rideId} 에 0 으로 기록돼 환급 없음. 기록 없는 신청(일반 모임·이전 신청)은 기본값.
     */
    const chargeLog = userData.groupSessionJoinCharges && typeof userData.groupSessionJoinCharges === 'object'
      ? userData.groupSessionJoinCharges : {};
    const hasChargeLog = Object.prototype.hasOwnProperty.call(chargeLog, String(rideId));
    const refundSp = hasChargeLog
      ? Math.max(0, Number(chargeLog[String(rideId)]) || 0)
      : (Number(data.participantJoinChargeSp != null ? data.participantJoinChargeSp : JOIN_CHARGE_SP) || JOIN_CHARGE_SP);
    const shouldRefund = refundSp > 0;
    if (hasChargeLog && !shouldRefund) {
      transaction.update(userRef, { [`groupSessionJoinCharges.${String(rideId)}`]: deleteField() });
    }

    const inWait = waitlist.includes(userId);
    const inPart = participants.includes(userId);

    if (inWait) {
      const prevPc = asParticipantContact(data.participantContact);
      const leavingPhone = prevPc[String(userId)] || '';
      const inviteJoinedUidByPhone = omitInviteJoinedUidByPhoneForPhone(data.inviteJoinedUidByPhone, leavingPhone);
      const inviteDisplayByPhone = omitInviteDisplayByPhoneForPhone(data.inviteDisplayByPhone, leavingPhone);
      waitlist = waitlist.filter((id) => id !== userId);
      transaction.update(rideRef, {
        waitlist,
        participantDisplay: omitParticipantDisplay(data.participantDisplay, userId),
        participantContact: omitParticipantContact(data.participantContact, userId),
        participantContactPublic: omitParticipantContactPublic(data.participantContactPublic, userId),
        inviteJoinedUidByPhone,
        inviteDisplayByPhone,
        updatedAt: serverTimestamp()
      });
      if (shouldRefund) {
        transaction.update(userRef, {
          acc_points: userAcc + refundSp,
          openRidingPointUpdatedAt: serverTimestamp()
        });
      }
      return { status: 'left_waitlist', promotedUserId: null };
    }

    if (inPart) {
      const prevPc = asParticipantContact(data.participantContact);
      const leavingPhone = prevPc[String(userId)] || '';
      const inviteJoinedUidByPhone = omitInviteJoinedUidByPhoneForPhone(data.inviteJoinedUidByPhone, leavingPhone);
      const inviteDisplayByPhone = omitInviteDisplayByPhoneForPhone(data.inviteDisplayByPhone, leavingPhone);
      participants = participants.filter((id) => id !== userId);
      let participantDisplay = omitParticipantDisplay(data.participantDisplay, userId);
      let participantContact = omitParticipantContact(data.participantContact, userId);
      let participantContactPublic = omitParticipantContactPublic(data.participantContactPublic, userId);
      /** @type {string | null} */
      let promotedUserId = null;
      if (waitlist.length > 0) {
        promotedUserId = waitlist[0];
        waitlist = waitlist.slice(1);
        participants = [...participants, promotedUserId];
      }
      transaction.update(rideRef, {
        participants,
        waitlist,
        participantDisplay,
        participantContact,
        participantContactPublic,
        inviteJoinedUidByPhone,
        inviteDisplayByPhone,
        updatedAt: serverTimestamp()
      });
      if (shouldRefund) {
        transaction.update(userRef, {
          acc_points: userAcc + refundSp,
          openRidingPointUpdatedAt: serverTimestamp()
        });
      }
      return { status: 'left_participant', promotedUserId };
    }

    return { status: 'noop', promotedUserId: null };
  });
  scheduleOpenRideDualWriteFromFirestore(db, rideId, userId);
  return result;
}

/**
 * 달력용: 기간 내 라이딩 중 사용자 필터에 맞는 날짜 집합 (YYYY-MM-DD)
 * @param {Array<Record<string, unknown>>} rides fetchRidesInDateRange 결과
 * @param {{ activeRegions: string[], preferredLevels: string[] }} prefs
 */
export function computeMatchingRideDates(rides, prefs) {
  const regions = (prefs.activeRegions || []).map((r) => String(r).trim()).filter(Boolean);
  const levels = (prefs.preferredLevels || []).map((l) => String(l));
  const dates = new Set();

  rides.forEach((ride) => {
    // 선호 지역이 비어 있으면 전체 지역 허용; 있으면 정확 일치(권장: region 필드와 activeRegions 값 통일)
    const regionOk = regions.length === 0 || regions.includes(String(ride.region || '').trim());
    const levelOk = levels.length === 0 || levels.includes(String(ride.level || ''));
    if (!regionOk || !levelOk) return;

    const ts = ride.date;
    let d;
    if (ts && typeof ts.toDate === 'function') d = ts.toDate();
    else if (ts instanceof Date) d = ts;
    else return;
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    dates.add(key);
  });

  return dates;
}

/**
 * 달력용: 기간 내 내가 방장으로 올린 라이딩이 있는 날짜 (YYYY-MM-DD) — 맞춤 필터보다 우선 보라 표시
 * @param {Array<Record<string, unknown>>} rides
 * @param {string | null} userId
 */
export function computeHostRideDateKeys(rides, userId) {
  const uid = String(userId || '').trim();
  if (!uid) return new Set();
  const dates = new Set();
  rides.forEach((ride) => {
    if (String(ride.hostUserId || '').trim() !== uid) return;
    const ts = ride.date;
    let d;
    if (ts && typeof ts.toDate === 'function') d = ts.toDate();
    else if (ts instanceof Date) d = ts;
    else return;
    const key =
      d.getFullYear() +
      '-' +
      String(d.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(d.getDate()).padStart(2, '0');
    dates.add(key);
  });
  return dates;
}

/** 동일 rideId에 대해 방장 단말에서 Callable 중복 호출 방지(스냅샷 연속 갱신 대비) */
const _openRidingAttendanceHostLocks = new Set();
const _openRidingAttendanceHostSucceeded = new Set();

/**
 * 라이딩 일정일(서울)이 오늘보다 지난 뒤(isRideScheduleDatePastSeoul) 방장이 상세를 볼 때
 * 참석 검증 Cloud Function(verifyMeetingAttendance)을 1회 호출합니다.
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} rideId
 * @param {Record<string, unknown>} ride
 * @returns {Promise<{ skipped: boolean; reason?: string; result?: unknown; error?: string }>}
 */
export async function triggerVerifyMeetingAttendanceForEndedRideIfHost(db, rideId, ride) {
  if (!OPEN_RIDING_ATTENDANCE_VERIFICATION_ENABLED) return { skipped: true, reason: 'DISABLED' };
  if (!db || !rideId || !ride || typeof ride !== 'object') return { skipped: true, reason: 'BAD_ARGS' };
  if (!isRideScheduleDatePastSeoul(ride)) return { skipped: true, reason: 'SCHEDULE_DAY_NOT_PAST' };
  if (ride.attendanceVerificationRan === true) return { skipped: true, reason: 'ALREADY_RAN' };

  const lockKey = String(rideId).trim();
  if (_openRidingAttendanceHostSucceeded.has(lockKey)) return { skipped: true, reason: 'ALREADY_SUCCEEDED_SESSION' };

  var authU =
    typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser
      ? window.authV9.currentUser
      : typeof window !== 'undefined' && window.auth && window.auth.currentUser
        ? window.auth.currentUser
        : null;
  if (!authU || !authU.uid) return { skipped: true, reason: 'NOT_LOGGED_IN' };
  if (String(ride.hostUserId || '').trim() !== String(authU.uid).trim()) return { skipped: true, reason: 'NOT_HOST' };

  if (_openRidingAttendanceHostLocks.has(lockKey)) return { skipped: true, reason: 'IN_FLIGHT' };
  _openRidingAttendanceHostLocks.add(lockKey);

  try {
    var funcs =
      typeof window !== 'undefined' && window.functionsAsiaNortheast3V9
        ? window.functionsAsiaNortheast3V9
        : typeof window !== 'undefined' && window.functionsV9
          ? window.functionsV9
          : null;
    if (!funcs) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[openRiding] Functions 미초기화 — 참석 검증 생략');
      return { skipped: true, reason: 'NO_FUNCTIONS' };
    }
    var funcMod = await import('/assets/js/vendor/firebasejs/10.14.1/firebase-functions.js');
    var httpsCallable = funcMod.httpsCallable;
    if (typeof httpsCallable !== 'function') {
      return { skipped: true, reason: 'NO_HTTPS_CALLABLE' };
    }
    var callable = httpsCallable(funcs, 'verifyMeetingAttendance');
    var res = await callable({ meetingId: String(rideId).trim() });
    var payload = res && res.data != null ? res.data : res;

    await updateDoc(doc(db, 'rides', lockKey), {
      attendanceVerificationRan: true,
      attendanceVerificationAt: serverTimestamp(),
      attendanceVerificationSummary: {
        processedCount: payload && payload.processedCount != null ? payload.processedCount : null,
        attendedCount: payload && payload.attendedCount != null ? payload.attendedCount : null,
        missedCount: payload && payload.missedCount != null ? payload.missedCount : null,
        skippedCount: payload && payload.skippedCount != null ? payload.skippedCount : null
      }
    });
    _openRidingAttendanceHostSucceeded.add(lockKey);
    return { skipped: false, result: payload };
  } catch (err) {
    var msg = err && err.message ? String(err.message) : String(err);
    if (typeof console !== 'undefined' && console.warn) console.warn('[openRiding] 참석 검증 Callable 실패:', msg);
    return { skipped: true, reason: 'CALLABLE_ERROR', error: msg };
  } finally {
    _openRidingAttendanceHostLocks.delete(lockKey);
  }
}

if (typeof window !== 'undefined') {
  window.openRidingService = {
    saveUserOpenRidingPreferences,
    getUserOpenRidingPreferences,
    createRide,
    uploadRideGpx,
    fetchRidesInDateRange,
    fetchRideById,
    subscribeRideById,
    fetchTrainingLogsByDateRangeForReview: fetchTrainingLogsByDateRangeForReviewRouted,
    syncHostPublicReviewSummary,
    syncParticipantStravaReviewContribution,
    subscribeParticipantStravaReviewSumKm,
    sanitizeHostPublicReviewSummaryPayload,
    joinRideTransaction,
    leaveRideTransaction,
    updateRideByHost,
    updateRideSettlement,
    deleteRideSettlement,
    toggleMySettlementPaid,
    enrichInviteDisplayByPhoneFromUsers,
    mergeInviteDisplayByPhoneForHost,
    cancelRideByHost,
    deleteRideByHost,
    computeMatchingRideDates,
    computeHostRideDateKeys,
    normalizePhoneDigits,
    isUserPhoneInvitedToRide,
    normalizePackRidingRules,
    normalizeOpenRideCategory,
    isRideJoinClosedBySchedule,
    isOpenRidingScheduleEnded,
    isRideScheduleDatePastSeoul,
    getMillisecondsUntilSeoulMidnight,
    openRidingHostPublicReviewWritten,
    openRidingHostSummaryQualifiesAsGroupRide,
    OPEN_RIDING_ATTENDANCE_VERIFICATION_ENABLED,
    triggerVerifyMeetingAttendanceForEndedRideIfHost
  };
}
