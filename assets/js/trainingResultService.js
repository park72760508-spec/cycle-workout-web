/**
 * 훈련 결과 저장 및 보상 처리 서비스
 * Firebase Firestore v9 SDK (Modular) 사용
 * Google Sheets에서 Firebase Firestore로 마이그레이션
 * 
 * @module trainingResultService
 */

import { 
  getFirestore, 
  doc, 
  getDoc, 
  updateDoc, 
  collection, 
  addDoc,
  runTransaction,
  Timestamp,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocs
} from '/assets/js/vendor/firebasejs/10.14.1/firebase-firestore.js';

/**
 * TSS (rTSS) 계산 — STELVIO 글로벌 개정 TSS. window.calculateStelvioRevisedTSS(stelvioRtss.js) 사용.
 *
 * @param {number} durationSec - 훈련 시간(초)
 * @param {number} weightedWatts - Normalized Power (NP)
 * @param {number} ftp - Functional Threshold Power
 * @param {number} [weightKg] - 체중(kg), 없으면 STELVIO_RTSS_DEFAULT_WEIGHT_KG
 * @param {number} [avgPowerW] - 평균 파워(W), 없으면 NP와 동일 취급
 * @returns {number} rTSS (소수 첫째 자리, 스크립트 미로드 시 레거시 정수에 준하는 값)
 */
function calculateTSS(durationSec, weightedWatts, ftp, weightKg, avgPowerW) {
  var dur = Number(durationSec) || 0;
  var np = Number(weightedWatts);
  var ftpN = Number(ftp);
  var defW = (typeof window !== 'undefined' && window.STELVIO_RTSS_DEFAULT_WEIGHT_KG) || 70;
  var w = (weightKg != null && Number(weightKg) > 0) ? Number(weightKg) : defW;
  var avg = (avgPowerW != null && Number(avgPowerW) > 0) ? Number(avgPowerW) : np;

  var rtssFn = typeof window !== 'undefined' && window.calculateStelvioRevisedTSS;
  if (typeof rtssFn === 'function') {
    return rtssFn(dur, avg, np, ftpN, w);
  }

  if (!ftpN || ftpN <= 0) {
    console.warn('[calculateTSS] FTP가 없거나 0입니다. 기본값 200 사용');
    ftpN = 200;
  }
  if (dur <= 0 || !np || np <= 0) return 0;
  var intensityFactor = np / ftpN;
  var tss = (dur * np * intensityFactor) / (ftpN * 3600) * 100;
  return Math.round(tss * 10) / 10;
}

/** Asia/Seoul 달력 기준 YYYY-MM-DD (toISOString UTC·로컬 혼용으로 before/after가 겹치는 오류 방지) */
function formatYmdSeoul(d) {
  if (!d || !(d instanceof Date) || isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(d);
}

function ymdTodaySeoul() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}

function ymdCompare(a, b) {
  if (!a || !b) return 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * users.expiry_date / Timestamp / Date → KST YYYY-MM-DD
 * - 문자열만 있을 땐 T12:00:00+09:00으로 파싱(일자 안정)
 */
function expiryToYmdSeoul(raw) {
  if (raw == null) return null;
  if (typeof raw === "string") {
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[0];
  }
  const d = raw && typeof raw.toDate === "function" ? raw.toDate() : raw instanceof Date ? raw : null;
  if (!d || isNaN(d.getTime())) return null;
  return formatYmdSeoul(d);
}

function addOneCalendarDayYmdSeoul(ymd) {
  if (!ymd || !/^(\d{4})-(\d{2})-(\d{2})$/.test(ymd)) return ymd;
  const t = new Date(ymd + "T00:00:00+09:00");
  if (isNaN(t.getTime())) return ymd;
  t.setTime(t.getTime() + 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(t);
}

/** max_watts: 5초 롤링 평균 최대 (필드명 max_watts 유지) */
const MAX_WATTS_WINDOW_SEC = 5;

/** 노이즈 필터 상수 */
const POWER_SPIKE_THRESHOLD_W = 2000;
const POWER_SPIKE_JUMP_W = 1000;
const HR_MAX_BPM = 220;
/** 심박 스파이크: 1초 만에 25bpm 이상 튀는 값 → 인접 평균으로 대체 */
const HR_SPIKE_JUMP_BPM = 25;
const DEFAULT_FTP_W = 150;
const DEFAULT_MAX_HR = 190;

/**
 * 결과 버퍼는 BLE/UI 갱신마다 append되어 초당 여러 샘플이 쌓일 수 있음.
 * 존 시간·MMP·HR 피크는 1Hz를 가정하므로, timestamp가 있으면 초 단위로 병합한다.
 * 각 정수 초에는 해당 구간의 마지막 샘플을 쓰고, 샘플이 없는 초는 직전 값을 유지한다.
 *
 * @param {Array<{t: string|Date, v: number}|number>} samples
 * @param {number} durationSec - 훈련 기록 duration(초). 0이면 샘플 시계열 범위만큼만 생성
 * @returns {number[]}
 */
/** 저장 진단: 샘플 수·측정된 초·최대 공백(초)·커버율 — 유실 원인 추적용 */
function computePowerDiag(samples, durationSec) {
  try {
    if (!Array.isArray(samples) || !samples.length) return { n: 0, covered_sec: 0, max_gap_sec: null, coverage: 0 };
    const secs = new Set();
    let t0 = null;
    for (const d of samples) {
      const ms = d && d.t != null ? new Date(d.t).getTime() : NaN;
      if (isNaN(ms)) continue;
      if (t0 == null) t0 = ms;
      secs.add(Math.floor((ms - t0) / 1000));
    }
    const sorted = Array.from(secs).filter((x) => x >= 0).sort((a, b) => a - b);
    let maxGap = 0;
    for (let i = 1; i < sorted.length; i++) maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1] - 1);
    const dur = Math.max(1, Math.floor(Number(durationSec) || 0));
    return { n: samples.length, covered_sec: sorted.length, max_gap_sec: sorted.length ? maxGap : null, coverage: Math.round((sorted.length / dur) * 100) / 100 };
  } catch (e) { return null; }
}

/**
 * Firestore 는 값이 undefined 인 필드를 거부한다("Unsupported field value: undefined").
 * 한 필드만 undefined 여도 훈련 저장 트랜잭션 전체가 실패하므로, 쓰기 직전에 재귀적으로 제거한다.
 * (Date·Timestamp 등 일반 객체가 아닌 값은 그대로 둔다)
 */
function stripUndefined(v) {
  if (Array.isArray(v)) return v.map(function (x) { return x === undefined ? null : stripUndefined(x); });
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const out = {};
    Object.keys(v).forEach(function (k) { if (v[k] !== undefined) out[k] = stripUndefined(v[k]); });
    return out;
  }
  return v;
}

function streamSamplesToOneHzSeconds(samples, durationSec) {
  if (!samples || samples.length === 0) return [];
  const dur = Math.max(0, Math.floor(Number(durationSec) || 0));
  const pickV = (d) => Number(typeof d === 'object' && d != null && d.v !== undefined ? d.v : d) || 0;
  const first = samples[0];
  const hasTime = first && typeof first === 'object' && first !== null && first.t != null;

  if (!hasTime) {
    const vals = samples.map(pickV);
    if (dur > 0 && vals.length > Math.ceil(dur * 1.2)) {
      const out = [];
      const n = vals.length;
      for (let sec = 0; sec < dur; sec++) {
        const idx = dur <= 1 ? 0 : Math.min(n - 1, Math.round((sec * (n - 1)) / (dur - 1)));
        out.push(vals[idx]);
      }
      return out;
    }
    return vals;
  }

  const t0 = new Date(first.t).getTime();
  if (Number.isNaN(t0)) return samples.map(pickV);

  const lastInSec = new Map();
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!s || s.t == null) continue;
    const ms = new Date(s.t).getTime();
    if (Number.isNaN(ms)) continue;
    const secIdx = Math.floor((ms - t0) / 1000);
    if (secIdx < 0) continue;
    lastInSec.set(secIdx, Number(s.v) || 0);
  }

  let limit = dur;
  if (limit <= 0) {
    const keys = Array.from(lastInSec.keys());
    limit = keys.length ? Math.max(...keys) + 1 : 0;
  }
  if (limit <= 0) return [];

  const out = [];
  let hold = 0;
  for (let i = 0; i < limit; i++) {
    if (lastInSec.has(i)) hold = lastInSec.get(i);
    out.push(hold);
  }
  return out;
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
 * 파워 스트림에서 존별 누적 시간(초) 계산. 노이즈 필터 적용.
 * @param {number[]} wattsArray - 1초당 1개 파워 값 배열 (노이즈 필터 적용됨)
 * @param {number} ftp - Functional Threshold Power
 * @returns {Object} { z0, z1, z2, z3, z4, z5, z6, z7 }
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
 * @param {Array} hrData - [{t, v}, ...] 또는 number[]
 * @param {number} maxHr - 최대 심박수
 * @returns {Object} { z1, z2, z3, z4, z5 }
 */
function calculateTimeInHRZones(hrData, maxHr) {
  const zones = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 };
  if (!hrData || hrData.length === 0 || !maxHr || maxHr <= 0) return zones;
  const arr = Array.isArray(hrData) && typeof hrData[0] === 'object' && hrData[0]?.v != null
    ? hrData.map((d) => Number(d.v) || 0)
    : hrData.map((v) => Number(v) || 0);
  arr.forEach((hr) => {
    if (hr <= 0 || hr > HR_MAX_BPM) return;
    const idx = getHRZoneIndex(hr, maxHr);
    if (idx != null) zones[`z${idx}`] = (zones[`z${idx}`] || 0) + 1;
  });
  return zones;
}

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
 * 슬라이딩 윈도우로 최대 평균 파워(MMP) 계산
 * @param {Array} wattsArray - 1초당 1개 파워 값 배열
 * @param {number} seconds - 구간(초)
 * @returns {number} 최대 평균 파워 (정수)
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

/** 1Hz 파워 스트림 → max_watts (5초 롤링 평균 최대) */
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

/**
 * 심박 스트림 배열에서 구간별 최대 평균 심박 계산 (저장 시 1회만 실행, 훈련 루프 영향 없음)
 * STELVIO: max_hr = 5초 롤링 평균의 최대 (스파이크 제거 후, 신뢰도 향상)
 * @param {number[]} heartrateArray - 1초당 1개 심박 값 배열
 * @returns {Object|null} { max_hr_5sec, max_hr_1min, ..., max_hr } 또는 null
 */
function calculateMaxHeartRatePeaks(heartrateArray) {
  if (!heartrateArray || heartrateArray.length === 0) return null;
  const raw = heartrateArray.map((v) => Number(v) || 0);
  const arr = smoothHeartRateSpikes(raw);
  const maxHr5sec = arr.length >= 5 ? Math.round(calculateMaxAveragePower(arr, 5)) : 0;
  const maxHrInstant = arr.length > 0 ? Math.max(...arr.filter((v) => v > 0), 0) : 0;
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
    max_hr: maxHr
  };
}

/**
 * 워크아웃 세그먼트별 실제 평균 파워 — 라이딩 기록 워크아웃 그래프의 실제 결과 오버레이용.
 * oneHzWatts는 이미 1Hz로 정규화·스파이크 보간된 배열(smoothedForFtp)을 그대로 재사용한다.
 * 세그먼트 순서대로 누적 초를 이동하며 각 구간의 평균을 구하고, 유효 샘플이 없는 구간은 null.
 *
 * @param {number[]} oneHzWatts
 * @param {Array<{duration_sec?: number, duration?: number}>} segments
 * @returns {number[]|null}
 */
function computeSegmentAvgWatts(oneHzWatts, segments) {
  if (!oneHzWatts || !oneHzWatts.length || !segments || !segments.length) return null;
  const result = [];
  let cursor = 0;
  let hasAny = false;
  for (let i = 0; i < segments.length; i++) {
    const dur = Math.round(Number(segments[i].duration_sec || segments[i].duration || 0));
    if (dur <= 0) {
      result.push(null);
      continue;
    }
    const start = cursor;
    const end = Math.min(oneHzWatts.length, cursor + dur);
    cursor += dur;
    if (end <= start) {
      result.push(null);
      continue;
    }
    let sum = 0;
    let count = 0;
    for (let s = start; s < end; s++) {
      const w = Number(oneHzWatts[s]);
      if (isFinite(w) && w >= 0) {
        sum += w;
        count++;
      }
    }
    if (count > 0) {
      result.push(Math.round(sum / count));
      hasAny = true;
    } else {
      result.push(null);
    }
  }
  return hasAny ? result : null;
}

/**
 * 시간 스탬프가 있는 파워 샘플로 구간별 실제 평균 파워 계산(2026-11-17).
 * - 기준 시각: 훈련 시작(sessionStart) — 첫 샘플 시각이 아님(시작 지연으로 전 구간이 밀리는 것 방지)
 * - 샘플이 없는 초는 0W(코스팅·정지)로 본다. 기록은 파워>0 일 때만 남으므로 빈 초를 직전 값으로 채우면
 *   휴식 구간이 앞 인터벌 값으로 부풀고 훈련 종료 후 값이 계속 이어진다(기존 오류).
 * - 구간 경계: 훈련 중 기록한 실제 전환 시각(marks)이 있으면 그것을, 없는 구간은 목표 길이 누적을 사용.
 * @returns {number[]|null}
 */
function computeSegmentAvgWattsFromSamples(samples, segments, sessionStart, marks) {
  if (!samples || !samples.length || !segments || !segments.length) return null;
  const firstT = samples[0] && samples[0].t != null ? new Date(samples[0].t).getTime() : NaN;
  if (Number.isNaN(firstT)) return null;
  let t0 = sessionStart ? new Date(sessionStart).getTime() : firstT;
  if (Number.isNaN(t0) || t0 > firstT) t0 = firstT;
  const perSec = new Map();
  for (let i = 0; i < samples.length; i++) {
    const smp = samples[i];
    if (!smp || smp.t == null) continue;
    const ms = new Date(smp.t).getTime();
    if (Number.isNaN(ms)) continue;
    const sec = Math.floor((ms - t0) / 1000);
    if (sec < 0) continue;
    perSec.set(sec, Number(smp.v) || 0);
  }
  const durs = segments.map((sg) => Math.max(0, Math.round(Number((sg && (sg.duration_sec || sg.duration)) || 0))));
  const markSec = {};
  (Array.isArray(marks) ? marks : []).forEach((m) => {
    const idx = Number(m && m.i);
    const ms = m && m.t != null ? new Date(m.t).getTime() : NaN;
    if (isFinite(idx) && !Number.isNaN(ms) && markSec[idx] === undefined) markSec[idx] = Math.max(0, (ms - t0) / 1000);
  });
  // 구간 시작(초): 실제 전환 시각 우선, 없으면 이전 구간 시작 + 목표 길이
  const starts = [];
  for (let i = 0; i < segments.length; i++) {
    if (markSec[i] !== undefined) starts.push(markSec[i]);
    else starts.push(i === 0 ? 0 : starts[i - 1] + durs[i - 1]);
  }
  let lastSample = 0;
  perSec.forEach((_, k) => { if (k > lastSample) lastSample = k; });
  const result = [];
  let hasAny = false;
  for (let i = 0; i < segments.length; i++) {
    if (durs[i] <= 0) { result.push(null); continue; }
    const a = Math.round(starts[i]);
    const b = i + 1 < segments.length && markSec[i + 1] !== undefined ? Math.round(starts[i + 1]) : a + durs[i];
    if (b <= a || a > lastSample + 5) { result.push(null); continue; }
    // 60초 이상 연속으로 샘플이 없는 구간은 코스팅이 아니라 센서·앱 끊김(2026-12-30: 19분 공백이 0W 로 평균을 깎음)으로 보고 평균에서 뺀다
    let sum = 0, cnt = 0, run = 0;
    for (let s = a; s < b; s++) {
      if (perSec.has(s)) { sum += perSec.get(s); cnt++; run = 0; continue; }
      let e = s; while (e < b && !perSec.has(e)) e++;
      if (e - s < 60) { cnt += e - s; } // 짧은 공백은 0W(코스팅·정지)
      s = e - 1;
    }
    if (cnt <= 0) { result.push(null); continue; }
    result.push(Math.round(sum / cnt));
    hasAny = true;
  }
  return hasAny ? result : null;
}

try { if (typeof window !== 'undefined') window.__stelvioComputeSegmentAvgWatts = computeSegmentAvgWattsFromSamples; } catch (e) {}

/**
 * 훈련 세션 저장 및 보상 처리
 * Firestore Transaction을 사용하여 데이터 무결성 보장
 *
 * @param {string} userId - 사용자 UID
 * @param {Object} trainingData - 훈련 데이터
 * @param {number} trainingData.duration - 훈련 시간(초)
 * @param {number} trainingData.weighted_watts - Normalized Power (NP)
 * @param {number} [trainingData.avg_watts] - 평균 파워 (선택사항)
 * @param {number} [trainingData.max_watts] - 최대 파워
 * @param {number} [trainingData.avg_hr] - 평균 심박수
 * @param {number} [trainingData.max_hr] - 최대 심박수
 * @param {number} [trainingData.avg_cadence] - 평균 케이던스
 * @param {number} [trainingData.kilojoules] - 일량 (kJ)
 * @param {string} [trainingData.workout_id] - 워크아웃 ID
 * @param {string} [trainingData.title] - 훈련 제목
 * @param {number} [trainingData.distance_km] - 거리 (km)
 * @param {number} [trainingData.elevation_gain] - 획득 고도 (m)
 * @param {number} [trainingData.rpe] - 주관적 운동 강도 (90-110%)
 * @param {Array} [trainingData.powerData] - 파워 데이터 배열 (존 분포 계산용)
 * @param {Array} [trainingData.segments] - 워크아웃 세그먼트 배열(있으면 세그먼트별 실제 평균 파워 저장)
 * @param {Object} [firestoreInstance] - Firestore 인스턴스 (선택사항, 없으면 window.firestoreV9 사용)
 * @returns {Promise<Object>} 저장 결과
 */
/** 클럽 미션 상세 > START 시 저장되는 대기 정보 키 (OpenRidingScreens.jsx 와 동일) */
const CLUB_MISSION_PENDING_KEY = 'stelvio_club_mission_pending';
const CLUB_MISSION_PENDING_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * 훈련 저장 직후 — 대기 중인 클럽 미션 단계가 이 훈련의 워크아웃과 같으면 완료 요청.
 * 저장 흐름을 막지 않도록 비동기로만 실행하고 실패는 토스트로만 알린다.
 */
function completePendingClubMissionAfterSave(trainingData, trainingLogId) {
  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem(CLUB_MISSION_PENDING_KEY) || 'null');
  } catch (e) {
    pending = null;
  }
  if (!trainingLogId) return;
  const workoutId = String((trainingData && trainingData.workout_id) || '');
  const toast = (msg, type) => {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(msg, type);
  };
  let target = null;
  if (pending) {
    const fresh = Date.now() - (Number(pending.setAt) || 0) <= CLUB_MISSION_PENDING_MAX_AGE_MS;
    if (!fresh) {
      try { localStorage.removeItem(CLUB_MISSION_PENDING_KEY); } catch (e) {}
    } else if (String(pending.workoutId || '') === workoutId) {
      try { localStorage.removeItem(CLUB_MISSION_PENDING_KEY); } catch (e) {}
      target = { groupId: pending.groupId, missionId: pending.missionId, stepOrd: pending.stepOrd };
    }
  }
  /*
   * 2026-09-29: START 대기 정보가 없어도(다른 기기에서 START, 저장소 정리, 워크아웃 화면에서 직접 선택 등)
   * 이 워크아웃이 내 클럽 진행 중 미션의 "다음 단계"면 완료 요청 — fn_my_mission_step_for_workout.
   * 최종 검증(순서·기간·시간·워크아웃 일치)과 달성 점수 산출은 서버 completeClubMissionStep 이 수행.
   */
  const targetsP = target
    ? Promise.resolve([target])
    : !workoutId
      ? Promise.resolve([])
      : (typeof window !== 'undefined' && typeof window.stelvioSupabaseRpc === 'function'
          ? Promise.resolve(window.stelvioSupabaseRpc)
          : import('./supabaseDualWrite.js').then((m) => m.callSupabaseRpcAsUser))
          .then((rpc) => rpc('fn_my_mission_step_for_workout', { p_workout_id: workoutId }))
          .then((res) => (res && res.success && Array.isArray(res.matches) ? res.matches : []))
          .catch(() => []);
  targetsP.then((targets) => {
    if (!targets.length) return;
    return import('./openRiding/openRidingGroupService.js').then((mod) =>
      Promise.all(targets.map((t) =>
        mod.completeClubMissionStep({
          groupId: t.groupId,
          missionId: t.missionId,
          stepOrd: t.stepOrd,
          trainingLogId: String(trainingLogId)
        })
          .then((res) => {
            if (res && res.retry) {
              // 90점 미만 미달성 — 같은 단계를 다시 수행해야 한다
              const sc = res.result && res.result.score != null ? Math.floor(res.result.score) + '점' : '';
              toast(t.stepOrd + '번 미션 미달성(' + sc + ') — ' + (res.passScore || 90) + '점 이상이어야 통과합니다. 다시 도전해 주세요.', 'error');
            } else if (res && res.completed) {
              const sc = res.result && res.result.score != null ? ' 달성 점수 ' + Math.floor(res.result.score) + '점' : '';
              toast(t.stepOrd + '번 미션을 완료했습니다!' + sc, 'success');
            }
            else if (res && res.reason === 'insufficient_data') toast('구간 기록이 부족합니다. 센서(파워미터·로라) 수신이 거의 없어 ' + t.stepOrd + '번 미션 완료로 올리지 않았습니다. 센서 연결을 확인하고 다시 도전해 주세요.', 'error');
            else if (res && res.reason === 'too_short') toast('훈련 시간이 짧아 미션 완료로 인정되지 않았습니다.', 'error');
          })
          .catch((err) => {
            console.warn('[ClubMission] 완료 처리 실패:', err && err.message ? err.message : err);
            toast('미션 완료 처리에 실패했습니다: ' + (err && err.message ? err.message : ''), 'error');
          })
      ))
    );
  });
}

/** 클럽 개인레슨 상세 > START 시 저장되는 대기 정보 키 (OpenRidingScreens.jsx 와 동일) */
const CLUB_PT_PENDING_KEY = 'stelvio_club_pt_pending';

/**
 * 훈련 저장 직후 — 대기 중인 개인레슨이 이 훈련의 워크아웃과 같으면 레슨 완료 + 쿠폰 1개 차감
 * (Supabase RPC fn_complete_club_pt_lesson: 본인 레슨만, 워크아웃 시간의 50% 미만이면 미인정).
 */
function completePendingClubPtLessonAfterSave(trainingData, trainingLogId) {
  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem(CLUB_PT_PENDING_KEY) || 'null');
  } catch (e) {
    pending = null;
  }
  if (!pending || !pending.lessonId || !trainingLogId) return;
  const fresh = Date.now() - (Number(pending.setAt) || 0) <= CLUB_MISSION_PENDING_MAX_AGE_MS;
  const sameWorkout = String(pending.workoutId || '') === String((trainingData && trainingData.workout_id) || '');
  if (!fresh) {
    try { localStorage.removeItem(CLUB_PT_PENDING_KEY); } catch (e) {}
    return;
  }
  if (!sameWorkout) return;
  try { localStorage.removeItem(CLUB_PT_PENDING_KEY); } catch (e) {}
  const toast = (msg, type) => {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast(msg, type);
  };
  const rpcP = typeof window !== 'undefined' && typeof window.stelvioSupabaseRpc === 'function'
    ? Promise.resolve(window.stelvioSupabaseRpc)
    : import('./supabaseDualWrite.js').then((m) => m.callSupabaseRpcAsUser);
  rpcP
    .then((rpc) =>
      rpc('fn_complete_club_pt_lesson', {
        p_lesson_id: String(pending.lessonId),
        p_training_log_id: String(trainingLogId),
        p_duration_sec: Math.round(Number(trainingData && trainingData.duration) || 0)
      })
    )
    .then((res) => {
      if (res && res.completed) toast('개인레슨을 완료했습니다! (남은 PT 쿠폰 ' + (res.couponsLeft != null ? res.couponsLeft : '-') + '개)', 'success');
      else if (res && res.reason === 'too_short') toast('훈련 시간이 짧아 개인레슨 완료로 인정되지 않았습니다.', 'error');
    })
    .catch((err) => {
      console.warn('[ClubPT] 완료 처리 실패:', err && err.message ? err.message : err);
      toast('개인레슨 완료 처리에 실패했습니다.', 'error');
    });
}

export async function saveTrainingSession(userId, trainingData, firestoreInstance = null) {
  if (!userId) {
    throw new Error('userId는 필수입니다.');
  }
  
  if (!trainingData || !trainingData.duration) {
    throw new Error('trainingData에 duration이 필요합니다.');
  }
  
  // Firestore 인스턴스 확인
  const db = firestoreInstance || window.firestoreV9;
  if (!db) {
    throw new Error('Firestore 인스턴스가 없습니다. window.firestoreV9를 확인하세요.');
  }
  
  var td = trainingData || {};
  var duration = td.duration;
  var weighted_watts = td.weighted_watts;
  var avg_watts = td.avg_watts;
  const durationSec = Number(duration);
  // weighted_watts 0 허용 → TSS 0, earned_points 0으로 저장 (워크아웃만 구동된 경우)
  const np = trainingData.weighted_watts != null ? Number(trainingData.weighted_watts) : 0;
  const avgWatts = avg_watts ? Number(avg_watts) : np; // avg_watts가 없으면 NP 사용

  // 실질 훈련 시간(초): 인도어에서 0W(일시정지) 구간을 제외한 활성 시간.
  // 있으면 TSS 산출의 시간·평균파워에 사용해 유휴 시간이 TSS에 반영되지 않도록 한다.
  // (저장되는 duration/avg_watts는 기존대로 전체 기준을 유지 — TSS만 실질 훈련 시간 기준)
  const activeSec = Number(td.active_sec) > 0 ? Number(td.active_sec) : durationSec;
  const tssDurationSec = activeSec > 0 ? activeSec : durationSec;
  const tssAvgWatts = Number(td.active_avg_watts) > 0 ? Number(td.active_avg_watts) : avgWatts;
  
  console.log('[saveTrainingSession] 시작:', {
    userId,
    durationSec,
    np,
    avgWatts,
    inputData: trainingData
  });
  
  // 입력값 검증 및 경고
  if (durationSec <= 0) {
    console.warn('[saveTrainingSession] ⚠️ duration이 0 이하입니다:', durationSec);
  }
  if (np <= 0) {
    console.warn('[saveTrainingSession] ⚠️ weighted_watts(NP)가 0 이하입니다:', np);
  }
  
  let rollingHrBeforeTx = null;
  if (
    userId &&
    typeof window !== 'undefined' &&
    typeof window.getMaxHrFromLogsRolling365Days === 'function'
  ) {
    try {
      rollingHrBeforeTx = await window.getMaxHrFromLogsRolling365Days(userId);
    } catch (eRoll) {
      console.warn('[saveTrainingSession] rolling 365d max HR 조회 실패:', eRoll && eRoll.message);
    }
  }

  try {
    // Transaction 실행
    const result = await runTransaction(db, async (transaction) => {
      // 1. 사용자 정보 가져오기 (Transaction 내에서)
      const userRef = doc(db, 'users', userId);
      const userDoc = await transaction.get(userRef);
      
      if (!userDoc.exists()) {
        throw new Error(`사용자를 찾을 수 없습니다: ${userId}`);
      }
      
      var rawUserData = userDoc.data() || {};
      const userData = rawUserData;

      // 중복 저장 방지(멱등): 같은 세션(save_key)이 이미 저장돼 있으면 포인트·로그를 다시 쓰지 않고 성공으로 반환
      // → 재시도/미전송 기록 자동 재전송 시 이중 적립·중복 로그가 생기지 않는다.
      const __saveKey = trainingData.save_key ? String(trainingData.save_key).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) : null;
      const __fixedLogRef = __saveKey ? doc(collection(db, 'users', userId, 'logs'), 'tr_' + __saveKey) : null;
      if (__fixedLogRef) {
        const __ex = await transaction.get(__fixedLogRef);
        if (__ex.exists()) {
          return {
            success: true,
            duplicate: true,
            userUpdateData: {
              acc_points: Number(userData.acc_points || 0),
              rem_points: Number(userData.rem_points || 0),
              expiry_date: userData.expiry_date
            },
            earnedPoints: 0,
            extendedDays: 0,
            trainingLogId: __ex.id
          };
        }
      }
      
      // 현재 값 가져오기 (기본값 설정)
      const currentFTP = userData.ftp || 200;
      const currentRemPoints = Number(userData.rem_points || 0);
      const currentAccPoints = Number(userData.acc_points || 0);
      const currentExpiryDate = userData.expiry_date;
      
      // FTP Fallback: 프로필에 없으면 20분 MMP의 95% 또는 150W (TSS/존 계산에 사용)
      // powerData는 BLE/UI마다 여러 번 append될 수 있음 → duration_sec 길이로 1Hz 정규화
      const rawWattsForFtp = trainingData.powerData && trainingData.powerData.length > 0
        ? streamSamplesToOneHzSeconds(trainingData.powerData, durationSec)
        : [];
      const smoothedForFtp = rawWattsForFtp.length > 0 ? smoothPowerSpikes(rawWattsForFtp) : [];
      const effectiveFTP = currentFTP > 0 ? currentFTP : (
        smoothedForFtp.length >= 1200
          ? Math.round(calculateMaxAveragePower(smoothedForFtp, 1200) * 0.95)
          : DEFAULT_FTP_W
      );
      
      console.log('[saveTrainingSession] 사용자 현재 상태:', {
        ftp: effectiveFTP,
        rem_points: currentRemPoints,
        acc_points: currentAccPoints,
        expiry_date: currentExpiryDate?.toDate?.() || currentExpiryDate
      });
      
      const weightForRtss = (Number(userData.weight ?? userData.weightKg) > 0)
        ? Number(userData.weight ?? userData.weightKg)
        : ((typeof window !== 'undefined' && window.STELVIO_RTSS_DEFAULT_WEIGHT_KG) || 70);

      // 2. TSS 계산 (effectiveFTP + rTSS) — 유휴(0W 지속) 제외한 실질 훈련 시간·평균파워 기준
      const tss = calculateTSS(tssDurationSec, np, effectiveFTP, weightForRtss, tssAvgWatts);
      const earnedPoints = Math.round(tss);
      
      console.log('[saveTrainingSession] TSS 계산 결과:', {
        tss,
        earnedPoints,
        durationSec,
        np,
        effectiveFTP,
        intensityFactor: np / effectiveFTP,
        formula: `(${durationSec} * ${np} * ${np / effectiveFTP}) / (${effectiveFTP} * 3600) * 100`,
        calculatedValue: (durationSec * np * (np / effectiveFTP)) / (effectiveFTP * 3600) * 100
      });
      
      if (tss === 0) {
        console.warn('[saveTrainingSession] ⚠️ TSS가 0으로 계산되었습니다. 원인 확인:', {
          durationSec,
          np,
          effectiveFTP,
          reason: durationSec <= 0 ? 'duration이 0 이하' : (np <= 0 ? 'NP가 0 이하' : '알 수 없음')
        });
      }
      
      // 3. 포인트 적립 및 보상 로직
      // 총 누적 포인트: 기존 값 + earned_points
      const newAccPoints = currentAccPoints + earnedPoints;
      
      // 잔여 포인트: 기존 값 + earned_points
      let newRemPoints = currentRemPoints + earnedPoints;
      
      // 4. 구독 연장 처리 — 만료/연장일은 Asia/Seoul 달력(YYYY-MM-DD)만 사용 (toISOString UTC + 로컬 Date 혼용 시 before=after 꼬임 방지)
      let extendedDays = 0;
      let baseYmd = expiryToYmdSeoul(currentExpiryDate);
      if (!baseYmd) {
        const future = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
        baseYmd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(future);
      }
      const todayYmd = ymdTodaySeoul();
      if (ymdCompare(baseYmd, todayYmd) < 0) {
        baseYmd = todayYmd;
      }
      // 500SP 연장 루프 직전 만료 캘린더(알림톡·로그: subscription_expiry_date_before)
      const subscriptionExpiryDateBefore = baseYmd;
      let expiryYmd = baseYmd;
      while (newRemPoints >= 500) {
        extendedDays += 1;
        newRemPoints -= 500;
        expiryYmd = addOneCalendarDayYmdSeoul(expiryYmd);
      }
      const newExpiryDate = expiryYmd;
      
      console.log('[saveTrainingSession] 포인트 및 구독 연장:', {
        earnedPoints,
        newAccPoints,
        newRemPoints,
        extendedDays,
        newExpiryDate: newExpiryDate
      });
      
      // 5. 사용자 정보 업데이트 (Transaction 내에서)
      const userUpdateData = {
        acc_points: newAccPoints,
        rem_points: newRemPoints,
        expiry_date: newExpiryDate
      };
      
      transaction.update(userRef, userUpdateData);
      
      // 6. 훈련 로그 데이터 준비 및 트랜잭션 내에서 로그 저장 (권한 오류 시 포인트 중복 적립 방지)
      // 로그 쓰기가 실패하면 트랜잭션 전체 롤백 → 재시도 시 포인트 이중 적립 없음
      
      // Intensity Factor 계산 (effectiveFTP 사용)
      const intensityFactor = np / effectiveFTP;
      
      // Efficiency Factor 계산 (NP / Avg HR)
      const efficiencyFactor = trainingData.avg_hr && trainingData.avg_hr > 0 
        ? (np / trainingData.avg_hr) 
        : null;
      
      // Max HR: local today, max HR from logs in last 365 days; current session stream can raise it
      const now = new Date();
      // 훈련이 끝난 날짜(재전송으로 늦게 저장돼도 훈련한 날짜로 기록). 없으면 저장 시점 날짜
      const dateStrForLog = /^\d{4}-\d{2}-\d{2}$/.test(String(trainingData.training_date || ''))
        ? String(trainingData.training_date)
        : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      let maxHr = DEFAULT_MAX_HR;
      const rollingMax =
        rollingHrBeforeTx && Number(rollingHrBeforeTx.maxHr) > 0 ? Number(rollingHrBeforeTx.maxHr) : 0;
      if (rollingMax > 0) {
        maxHr = rollingMax;
      }
      const hrOneHz = trainingData.hrData && trainingData.hrData.length > 0
        ? streamSamplesToOneHzSeconds(trainingData.hrData, durationSec)
        : [];

      if (hrOneHz.length > 0) {
        const fromStream = Math.max(...hrOneHz.filter((v) => v > 0 && v <= HR_MAX_BPM));
        if (fromStream > maxHr) maxHr = fromStream;
      }

      // Zone time: power z0~z7, HR z1~z5
      const powerZones = { z0: 0, z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 };
      const hrZones = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 };
      if (rawWattsForFtp.length > 0) {
        Object.assign(powerZones, calculateTimeInPowerZones(smoothedForFtp, effectiveFTP));
      }
      if (hrOneHz.length > 0) {
        Object.assign(hrZones, calculateTimeInHRZones(hrOneHz, maxHr));
      }
      const timeInZones = { power: powerZones, hr: hrZones };

      // MMP 계산 (powerData가 있으면 1/5/10/20/30/40/60분 피크 파워, 스파이크 보간 적용)
      const wattsArray = smoothedForFtp.length > 0 ? smoothedForFtp : null;
      const max1minWatts = wattsArray && wattsArray.length >= 60 ? calculateMaxAveragePower(wattsArray, 60) : null;
      const max5minWatts = wattsArray && wattsArray.length >= 300 ? calculateMaxAveragePower(wattsArray, 300) : null;
      const max10minWatts = wattsArray && wattsArray.length >= 600 ? calculateMaxAveragePower(wattsArray, 600) : null;
      const max20minWatts = wattsArray && wattsArray.length >= 1200 ? calculateMaxAveragePower(wattsArray, 1200) : null;
      const max30minWatts = wattsArray && wattsArray.length >= 1800 ? calculateMaxAveragePower(wattsArray, 1800) : null;
      const max40minWatts = wattsArray && wattsArray.length >= 2400 ? calculateMaxAveragePower(wattsArray, 2400) : null;
      const max60minWatts = wattsArray && wattsArray.length >= 3600 ? calculateMaxAveragePower(wattsArray, 3600) : null;

      // 세그먼트별 실제 평균 파워 (라이딩 기록 워크아웃 그래프 오버레이용) — 인도어 구조화 워크아웃에서만 존재
      // 2026-11-17: 타임스탬프 샘플 + 훈련 시작/실제 구간 전환 시각 기준(빈 초는 0W). 계산 불가 시 기존 방식으로 폴백.
      // 2026-11-19: 훈련 종료 시점에 미리 계산해 둔 값(segment_avg_watts_pre)이 있으면 스트림이 없어도(저장 지연·큐 보관 중
      // 기기 용량 부족으로 초 단위 스트림이 잘린 경우 등) 구간별 결과를 잃지 않도록 폴백으로 사용한다.
      const segmentAvgWatts =
        (Array.isArray(trainingData.segments) && trainingData.segments.length
          ? (computeSegmentAvgWattsFromSamples(trainingData.powerData, trainingData.segments, trainingData.session_start, trainingData.segment_marks)
              || computeSegmentAvgWatts(smoothedForFtp, trainingData.segments))
          : null)
        || (Array.isArray(trainingData.segment_avg_watts_pre) && trainingData.segment_avg_watts_pre.length ? trainingData.segment_avg_watts_pre : null);

      let maxWattsResolved =
        trainingData.max_watts != null && Number(trainingData.max_watts) > 0
          ? Math.round(Number(trainingData.max_watts))
          : null;
      if (wattsArray && wattsArray.length > 0) {
        const fromStream = calculateMaxWattsFromPowerStream(wattsArray);
        if (fromStream != null) maxWattsResolved = fromStream;
      }

      // 심박 피크 계산 (저장 시 1회만, 훈련 루프 영향 없음) — 1Hz 시계열 기준
      const hrPeaks = hrOneHz.length > 0 ? calculateMaxHeartRatePeaks(hrOneHz) : null;

      const userWeight = (Number(userData.weight ?? userData.weightKg ?? 0) > 0)
        ? Number(userData.weight ?? userData.weightKg)
        : null;
      const trainingLogData = {
        // 기본 정보
        userId: userId, // 쿼리 편의성을 위해 유지
        source: "stelvio",
        activity_type: "Stelvio", // 실내 사이클링, MMP/로그분석 시 구분용
        date: dateStrForLog,
        earned_points: earnedPoints,
        workout_id: trainingData.workout_id || null,
        title: trainingData.title || null,
        
        // 기본 정보 (Context)
        duration_sec: durationSec,
        distance_km: trainingData.distance_km || null,
        ...(Number(trainingData.avg_speed_kmh) > 0 && { avg_speed_kmh: Number(trainingData.avg_speed_kmh) }),
        ...(Number(trainingData.max_speed_kmh) > 0 && { max_speed_kmh: Number(trainingData.max_speed_kmh) }),
        ...(trainingData.race_speed_series && Array.isArray(trainingData.race_speed_series.x) && { race_speed_series: trainingData.race_speed_series }),
        ...(/^claude-ai-/.test(String(trainingData.workout_id || '')) && Array.isArray(trainingData.segments) && trainingData.segments.length && { workout_segments: trainingData.segments.map(function (s) { return { segment_type: s.segment_type, duration_sec: s.duration_sec != null ? s.duration_sec : s.duration, target_type: s.target_type, target_value: s.target_value, ramp: s.ramp, ramp_to_value: s.ramp_to_value }; }) }),
        elevation_gain: trainingData.elevation_gain || null,
        weight: userWeight,
        
        // 파워 & 부하 (Power & Load)
        ftp_at_time: effectiveFTP, // 훈련 당시의 FTP (Fallback: 20분 MMP 95% 또는 150W)
        avg_watts: avgWatts,
        weighted_watts: np, // NP (Normalized Power)
        max_watts: maxWattsResolved,
        tss: tss,
        if: Math.round(intensityFactor * 100) / 100, // Intensity Factor (소수점 2자리)
        // 2026-11-28: 1Hz 정규화 배열 기준(훈련 화면 값은 샘플 수 합계라 2~10배 부풀려져 있었음)
        kilojoules: (wattsArray && wattsArray.length ? Math.round(wattsArray.reduce((a, b) => a + (Number(b) || 0), 0) / 1000) : (trainingData.kilojoules || null)),
        power_diag: computePowerDiag(trainingData.powerData, durationSec),
        
        // 심박 & 효율 (Heart Rate & Efficiency)
        avg_hr: trainingData.avg_hr || null,
        max_hr: trainingData.max_hr || (hrPeaks ? hrPeaks.max_hr : null),
        efficiency_factor: efficiencyFactor ? Math.round(efficiencyFactor * 100) / 100 : null,
        // 심박 피크 (5초, 1분, 5분, 10분, 20분, 40분, 60분)
        ...(hrPeaks && hrPeaks.max_hr_5sec != null && { max_hr_5sec: hrPeaks.max_hr_5sec }),
        ...(hrPeaks && hrPeaks.max_hr_1min != null && { max_hr_1min: hrPeaks.max_hr_1min }),
        ...(hrPeaks && hrPeaks.max_hr_5min != null && { max_hr_5min: hrPeaks.max_hr_5min }),
        ...(hrPeaks && hrPeaks.max_hr_10min != null && { max_hr_10min: hrPeaks.max_hr_10min }),
        ...(hrPeaks && hrPeaks.max_hr_20min != null && { max_hr_20min: hrPeaks.max_hr_20min }),
        ...(hrPeaks && hrPeaks.max_hr_40min != null && { max_hr_40min: hrPeaks.max_hr_40min }),
        ...(hrPeaks && hrPeaks.max_hr_60min != null && { max_hr_60min: hrPeaks.max_hr_60min }),
        
        // 케이던스 (Technique)
        avg_cadence: trainingData.avg_cadence || null,
        
        // 세그먼트별 실제 평균 파워 (라이딩 기록 워크아웃 그래프의 target 막대 위 오버레이용)
        ...(segmentAvgWatts != null && { segment_avg_watts: segmentAvgWatts }),

        // MMP (피크 파워)
        ...(max1minWatts != null && { max_1min_watts: max1minWatts }),
        ...(max5minWatts != null && { max_5min_watts: max5minWatts }),
        ...(max10minWatts != null && { max_10min_watts: max10minWatts }),
        ...(max20minWatts != null && { max_20min_watts: max20minWatts }),
        ...(max30minWatts != null && { max_30min_watts: max30minWatts }),
        ...(max40minWatts != null && { max_40min_watts: max40minWatts }),
        ...(max60minWatts != null && { max_60min_watts: max60minWatts }),
        
        // 존 분포 (Zone Distribution)
        time_in_zones: timeInZones,
        
        // 주관적 느낌 (RPE)
        rpe: trainingData.rpe || null, // 90% ~ 110% 몸상태
        
        // Cloud Function(onIndoorLogCreatedReward) 알림톡: 구독 연장 1일 이상 시 발송
        subscription_extended_days: extendedDays,
        subscription_expiry_date_before: subscriptionExpiryDateBefore,
        subscription_expiry_date_after: newExpiryDate
      };
      
      // 7. 트랜잭션 내에서 로그 문서 저장 (실패 시 user 업데이트도 롤백 → 재시도 시 포인트 중복 없음)
      const userLogsRef = collection(db, 'users', userId, 'logs');
      const logRef = __fixedLogRef || doc(userLogsRef);
      transaction.set(logRef, stripUndefined(trainingLogData));
      
      return {
        success: true,
        userUpdateData,
        trainingLogData,
        extendedDays,
        earnedPoints,
        trainingLogId: logRef.id
      };
    });
    
    if (result.duplicate) {
      console.log('[saveTrainingSession] ℹ️ 이미 저장된 세션(중복 방지):', result.trainingLogId);
      return {
        success: true,
        duplicate: true,
        earnedPoints: 0,
        extendedDays: 0,
        newRemPoints: result.userUpdateData.rem_points,
        newAccPoints: result.userUpdateData.acc_points,
        newExpiryDate: result.userUpdateData.expiry_date,
        trainingLogId: result.trainingLogId
      };
    }

    console.log('[saveTrainingSession] ✅ 저장 완료:', {
      userId,
      earnedPoints: result.earnedPoints,
      extendedDays: result.extendedDays,
      newRemPoints: result.userUpdateData.rem_points,
      newAccPoints: result.userUpdateData.acc_points,
      newExpiryDate: result.userUpdateData.expiry_date,
      trainingLogId: result.trainingLogId
    });

    // 클럽 챌린지 미션: 미션 상세에서 START한 워크아웃이면 단계 완료 처리(서버가 로그로 검증)
    completePendingClubMissionAfterSave(trainingData, result.trainingLogId);
    completePendingClubPtLessonAfterSave(trainingData, result.trainingLogId);
    // 워크아웃 목록 완수 체크 아이콘 즉시 반영
    if (trainingData && trainingData.workout_id && typeof window !== 'undefined' && typeof window.markWorkoutCompletedByMe === 'function') {
      try { window.markWorkoutCompletedByMe(trainingData.workout_id); } catch (e) {}
    }

    try {
      const dualMod = await import('./supabaseDualWrite.js');
      await dualMod.refreshIndoorWriteFromRemoteConfig(true);
      const indoorPrimary = dualMod.evaluateIndoorPrimaryWrite(userId).usePrimary;
      if (indoorPrimary) {
        await dualMod.runPrimaryIndoorTrainingSave(userId, trainingData, result);
      } else {
        await dualMod.runSecondaryAfterTrainingSave(userId, trainingData, result);
      }
    } catch (dualErr) {
      console.warn(
        '[saveTrainingSession] Supabase indoor write:',
        dualErr && dualErr.message ? dualErr.message : dualErr
      );
    }
    
    return {
      success: true,
      earnedPoints: result.earnedPoints,
      extendedDays: result.extendedDays,
      newRemPoints: result.userUpdateData.rem_points,
      newAccPoints: result.userUpdateData.acc_points,
      newExpiryDate: result.userUpdateData.expiry_date,
      trainingLogId: result.trainingLogId
    };
    
  } catch (error) {
    console.error('[saveTrainingSession] ❌ 저장 실패:', error);
    console.error('[saveTrainingSession] 오류 상세:', {
      message: error.message,
      stack: error.stack,
      userId,
      trainingData
    });
    throw error;
  }
}

/**
 * 사용자의 훈련 로그 조회 (Subcollection 구조)
 * 
 * @param {string} userId - 사용자 UID
 * @param {Object} [options] - 조회 옵션
 * @param {number} [options.limit] - 최대 조회 개수 (기본값: 50)
 * @param {Object} [options.startAfter] - 페이지네이션용 시작 문서
 * @param {Object} [firestoreInstance] - Firestore 인스턴스 (선택사항)
 * @returns {Promise<Array>} 훈련 로그 배열
 */
/**
 * 사용자의 훈련 로그 조회 (Subcollection 구조)
 * 
 * @param {string} userId - 사용자 UID
 * @param {Object} [options] - 조회 옵션
 * @param {number} [options.limit] - 최대 조회 개수 (기본값: 50)
 * @param {Object} [options.startAfter] - 페이지네이션용 시작 문서
 * @param {Object} [firestoreInstance] - Firestore 인스턴스 (선택사항)
 * @returns {Promise<Array>} 훈련 로그 배열
 */
/** Strava 비라이딩 활동 타입 제외 목록 (Cloud Function EXCLUDED_ACTIVITY_TYPES와 동일) */
const STRAVA_EXCLUDED_ACTIVITY_TYPES = new Set(['run', 'swim', 'walk', 'trailrun', 'weighttraining']);

function parseLogDateStrForTiz(date) {
  if (!date) return null;
  if (date.toDate && typeof date.toDate === 'function') return date.toDate().toISOString().slice(0, 10);
  if (typeof date === 'string') return date.slice(0, 10);
  if (date instanceof Date) return date.toISOString().slice(0, 10);
  return null;
}

function logNeedsTimeInZones(log) {
  var tiz = log && log.time_in_zones;
  if (!tiz || typeof tiz !== 'object') return true;
  var p = tiz.power;
  var h = tiz.hr;
  var hasPower = p && typeof p === 'object' && ['z0', 'z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7'].some(function(k) {
    return Number(p[k]) > 0;
  });
  var hasHr = h && typeof h === 'object' && ['z1', 'z2', 'z3', 'z4', 'z5'].some(function(k) {
    return Number(h[k]) > 0;
  });
  return !hasPower && !hasHr;
}

/**
 * Supabase Read 시 time_in_zones 미포함 로그를 Firestore에서 보강 (기존 데이터·마이그레이션 전 호환).
 * segment_avg_watts는 rides.segment_avg_watts_json 컬럼으로 Supabase에 직접 dual-write되므로
 * (mapTrainingLogToRideRow) 이 Firestore 보강 대상에 포함하지 않는다 — Firestore 트래픽 추가 없음.
 */
/** 세션 내 time_in_zones 보강 시도 날짜 (userId별) — 반복 조회 방지 */
var __tizTriedDates = {};

async function enrichLogsWithTimeInZonesFromFirestore(userId, logs, db) {
  if (!logs || !logs.length) return logs;
  if (!logs.some(logNeedsTimeInZones)) return logs;
  if (!db) return logs;
  try {
    // 2026-10-10: 보강이 필요한 로그의 날짜만(최근 30일치, Firestore 'in' 최대 30) 조회 — 기존에는 하나라도 비면
    // logs 500건을 통째로 읽었고, 원본에도 time_in_zones가 없는 로그(파워·심박 없음)는 영영 채워지지 않아
    // 앱을 열 때마다 500건 읽기가 반복됐다(감사 로그 최대 핫스팟). 같은 세션에서 이미 시도한 날짜는 다시 읽지 않는다.
    var triedKey = 'tiz:' + String(userId);
    var tried = __tizTriedDates[triedKey] || (__tizTriedDates[triedKey] = {});
    var needDates = [];
    logs.forEach(function(log) {
      if (!logNeedsTimeInZones(log)) return;
      var ds0 = parseLogDateStrForTiz(log.date) || (typeof log.date === 'string' ? log.date.slice(0, 10) : '');
      if (ds0 && !tried[ds0] && needDates.indexOf(ds0) === -1) needDates.push(ds0);
    });
    needDates.sort().reverse();
    needDates = needDates.slice(0, 30);
    if (!needDates.length) return logs;
    needDates.forEach(function(ds1) { tried[ds1] = true; });
    var userLogsRef = collection(db, 'users', userId, 'logs');
    var q = query(userLogsRef, where('date', 'in', needDates));
    var snap = await getDocs(q);
    var byActivityId = new Map();
    var byDate = new Map();
    snap.forEach(function(docSnap) {
      var d = docSnap.data() || {};
      var tiz = d.time_in_zones;
      if (!tiz || typeof tiz !== 'object') return;
      var aid = d.activity_id ? String(d.activity_id) : String(docSnap.id);
      var ds = parseLogDateStrForTiz(d.date);
      byActivityId.set(aid, tiz);
      if (ds) byDate.set(ds, tiz);
    });
    return logs.map(function(log) {
      if (!logNeedsTimeInZones(log)) return log;
      var aid = log.activity_id ? String(log.activity_id) : (log.id ? String(log.id) : '');
      var ds = parseLogDateStrForTiz(log.date) || (typeof log.date === 'string' ? log.date.slice(0, 10) : '');
      var tiz = (aid && byActivityId.get(aid)) || (ds && byDate.get(ds)) || null;
      return tiz ? Object.assign({}, log, { time_in_zones: tiz }) : log;
    });
  } catch (e) {
    console.warn('[getUserTrainingLogs] Firestore time_in_zones 보강 실패:', e && e.message);
    return logs;
  }
}

/** Strava 로그가 라이딩 기록에 반영해야 하는 대상인지 판별 */
function isRidingLog(logData) {
  var src = String(logData.source || '').toLowerCase();
  if (src !== 'strava') return true; // Stelvio 앱 기록: 항상 포함
  var actType = String(logData.activity_type || '').trim().toLowerCase();
  if (!actType) return true; // activity_type 미설정(레거시): 포함
  return !STRAVA_EXCLUDED_ACTIVITY_TYPES.has(actType);
}

/** Supabase·Firestore 병합 시 동일 로그 식별 키 */
function logReadMergeKey(log) {
  if (!log) return '';
  var aid = log.activity_id != null ? String(log.activity_id).trim() : '';
  if (aid) return 'a:' + aid;
  var ds = parseLogDateStrForTiz(log.date) || '';
  return 'd:' + ds + ':' + String(log.source || '') + ':' + String(log.id || log.title || '');
}

function compareLogsByDateDesc(a, b) {
  var da = parseLogDateStrForTiz(a && a.date) || '';
  var db = parseLogDateStrForTiz(b && b.date) || '';
  if (da !== db) return db.localeCompare(da);
  return String(b && b.id || '').localeCompare(String(a && a.id || ''));
}

/**
 * Dual-Write 지연·로컬 수집 등으로 Supabase rides에 아직 없는 Firestore shadow 로그를 Read에 병합.
 */
async function mergeSupabaseLogsWithFirestoreShadow(userId, supabaseLogs, options, db) {
  var primary = Array.isArray(supabaseLogs) ? supabaseLogs.slice() : [];
  if (!db || !userId) return primary;

  var shadowDays = Math.max(7, Math.min(60, Number(options && options.shadowDays) || 30));
  var start = new Date();
  start.setDate(start.getDate() - shadowDays);
  var startStr = start.toISOString().slice(0, 10);
  var endStr = options && options.endYmd ? String(options.endYmd).slice(0, 10) : null;
  var startYmd = options && options.startYmd ? String(options.startYmd).slice(0, 10) : startStr;

  try {
    var userLogsRef = collection(db, 'users', userId, 'logs');
    var q = query(
      userLogsRef,
      where('date', '>=', startYmd),
      orderBy('date', 'desc'),
      limit(Math.max(50, Number(options && options.shadowLimit) || 120))
    );
    var snap = await getDocs(q);
    var keys = new Set(primary.map(logReadMergeKey));
    var added = 0;
    snap.forEach(function(docSnap) {
      var dd = docSnap.data() || {};
      if (!isRidingLog(dd)) return;
      var ds = parseLogDateStrForTiz(dd.date) || '';
      if (endStr && ds && ds > endStr) return;
      var o = { id: docSnap.id, readBackend: 'firestore_shadow' };
      if (dd && typeof dd === 'object') {
        for (var k in dd) {
          if (dd.hasOwnProperty(k)) o[k] = dd[k];
        }
      }
      // Stelvio(비-Strava) 로그는 Firestore 문서에 activity_id가 없다. 서버가 Supabase rides에
      // 저장할 때 쓰는 것과 동일한 규칙("stelvio:"+logDocId, functions/supabaseDualWriteServer.js
      // mapTrainingLogToRideRow)으로 여기서도 합성해야 logReadMergeKey가 Supabase 쪽 사본과
      // 같은 키로 매칭된다. 안 그러면 동일 로그가 두 사본(Supabase 정본 + Firestore shadow)으로
      // 중복 유지되어 하루 합산(mergeLogsForSummary 등)에서 TSS가 2배로 집계된다.
      if (!o.activity_id) {
        o.activity_id = String(o.source || '').toLowerCase() === 'strava'
          ? docSnap.id
          : ('stelvio:' + docSnap.id);
      }
      var mk = logReadMergeKey(o);
      if (keys.has(mk)) return;
      keys.add(mk);
      primary.push(o);
      added += 1;
    });
    if (added > 0) {
      console.log('[getUserTrainingLogs] Firestore shadow 병합:', { userId, added, since: startYmd });
    }
  } catch (e) {
    console.warn('[getUserTrainingLogs] Firestore shadow 병합 실패(무시):', e && e.message ? e.message : e);
  }

  primary.sort(compareLogsByDateDesc);
  var limitValue = options && options.limit != null ? Number(options.limit) : 0;
  if (limitValue > 0 && primary.length > limitValue) {
    primary = primary.slice(0, limitValue);
  }
  return primary;
}

export async function getUserTrainingLogs(userId, options = {}, firestoreInstance = null) {
  if (!userId) {
    throw new Error('userId는 필수입니다.');
  }

  var routerMod = null;
  var useSupabase = false;
  var allowFirestoreBulkFallback = true;
  try {
    routerMod = await import('./logsReadRouter.js');
    useSupabase = await routerMod.shouldReadTrainingLogsFromSupabase();
    allowFirestoreBulkFallback =
      typeof routerMod.shouldAllowFirestoreTrainingLogsBulkFallbackSync === 'function'
        ? routerMod.shouldAllowFirestoreTrainingLogsBulkFallbackSync()
        : !useSupabase;
    if (useSupabase) {
      const sbMod = await import('./supabaseRidesReadClient.js');
      var sbLogs = await sbMod.getUserTrainingLogsFromSupabase(userId, options);
      var dbForTiz = firestoreInstance || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var mergedLogs = await mergeSupabaseLogsWithFirestoreShadow(userId, sbLogs, options, dbForTiz);
      return await enrichLogsWithTimeInZonesFromFirestore(userId, mergedLogs, dbForTiz);
    }
  } catch (sbErr) {
    console.warn('[getUserTrainingLogs] Supabase Read 실패:', sbErr && sbErr.message);
    if (useSupabase && !allowFirestoreBulkFallback) {
      return [];
    }
    console.warn('[getUserTrainingLogs] Firestore 폴백 시도');
  }

  if (useSupabase && !allowFirestoreBulkFallback) {
    return [];
  }

  const db = firestoreInstance || window.firestoreV9;
  if (!db) {
    throw new Error('Firestore 인스턴스가 없습니다. window.firestoreV9를 확인하세요.');
  }
  
  try {
    var opt = options || {};
    var limitValue = opt.limit != null ? opt.limit : 50;
    var startAfterDoc = opt.startAfter != null ? opt.startAfter : null;
    
    // users/{userId}/logs 서브컬렉션 참조
    const userLogsRef = collection(db, 'users', userId, 'logs');
    
    // 쿼리 빌더 생성 (날짜 내림차순 정렬)
    let q = query(userLogsRef, orderBy('date', 'desc'), limit(limitValue));
    
    // 페이지네이션 지원
    if (startAfterDoc) {
      q = query(q, startAfter(startAfterDoc));
    }
    
    const querySnapshot = await getDocs(q);
    const logs = [];
    
    querySnapshot.forEach((doc) => {
      var dd = doc.data() || {};
      // Run/Swim/Walk/TrailRun/WeightTraining 등 비라이딩 Strava 활동은 라이딩 기록에서 제외
      if (!isRidingLog(dd)) return;
      var o = { id: doc.id };
      if (dd && typeof dd === 'object') { for (var k in dd) { if (dd.hasOwnProperty(k)) o[k] = dd[k]; } }
      logs.push(o);
    });
    
    console.log(`[getUserTrainingLogs] ${logs.length}개의 로그 조회 완료 (userId: ${userId})`);
    
    return logs;
  } catch (error) {
    console.error('[getUserTrainingLogs] ❌ 조회 실패:', error);
    throw error;
  }
}

/**
 * 특정 연·월의 훈련 로그 조회 (훈련일지 달력 월별 표시용)
 * date 필드가 Firestore Timestamp 또는 문자열 "YYYY-MM-DD" 모두 지원
 *
 * @param {string} userId - 사용자 UID
 * @param {number} year - 연도 (예: 2025)
 * @param {number} month - 월 (0-11, 1월=0)
 * @param {Object} [firestoreInstance] - Firestore 인스턴스 (선택)
 * @returns {Promise<Array>} 해당 월의 훈련 로그 배열
 */
export async function getTrainingLogsByDateRange(userId, year, month, firestoreInstance = null) {
  if (!userId) {
    throw new Error('userId는 필수입니다.');
  }

  var useSupabaseMonth = false;
  var allowFirestoreBulkFallbackMonth = true;
  try {
    const routerMod = await import('./logsReadRouter.js');
    useSupabaseMonth = await routerMod.shouldReadTrainingLogsFromSupabase();
    allowFirestoreBulkFallbackMonth =
      typeof routerMod.shouldAllowFirestoreTrainingLogsBulkFallbackSync === 'function'
        ? routerMod.shouldAllowFirestoreTrainingLogsBulkFallbackSync()
        : !useSupabaseMonth;
    if (useSupabaseMonth) {
      const sbMod = await import('./supabaseRidesReadClient.js');
      var sbMonthLogs = await sbMod.getTrainingLogsByDateRangeFromSupabase(userId, year, month);
      var dbMonth = firestoreInstance || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var sbEndDate = new Date(year, month + 1, 0);
      var monthStartStr = year + '-' + String(month + 1).padStart(2, '0') + '-01';
      var monthEndStr = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(sbEndDate.getDate()).padStart(2, '0');
      var mergedMonthLogs = await mergeSupabaseLogsWithFirestoreShadow(userId, sbMonthLogs, {
        startYmd: monthStartStr,
        endYmd: monthEndStr,
        shadowDays: 0,
        shadowLimit: 80,
      }, dbMonth);
      return await enrichLogsWithTimeInZonesFromFirestore(userId, mergedMonthLogs, dbMonth);
    }
  } catch (sbErr) {
    console.warn('[getTrainingLogsByDateRange] Supabase Read 실패:', sbErr && sbErr.message);
    if (useSupabaseMonth && !allowFirestoreBulkFallbackMonth) {
      return [];
    }
    console.warn('[getTrainingLogsByDateRange] Firestore 폴백 시도');
  }

  if (useSupabaseMonth && !allowFirestoreBulkFallbackMonth) {
    return [];
  }

  const db = firestoreInstance || window.firestoreV9;
  if (!db) {
    throw new Error('Firestore 인스턴스가 없습니다.');
  }

  // 해당 월의 첫 날 00:00:00과 마지막 날 23:59:59
  const startDate = new Date(year, month, 1, 0, 0, 0, 0);
  const endDate = new Date(year, month + 1, 0, 23, 59, 59, 999);
  
  // 문자열 형식: YYYY-MM-DD (로컬 시간 기준)
  const startStr = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const endStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`;

  console.log(`[getTrainingLogsByDateRange] 조회 시작: ${year}년 ${month + 1}월`, {
    userId,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    startStr,
    endStr
  });

  const userLogsRef = collection(db, 'users', userId, 'logs');
  const seen = new Set();
  const logs = [];

  try {
    // 1) date가 Timestamp로 저장된 문서 조회
    const startTs = Timestamp.fromDate(startDate);
    const endTs = Timestamp.fromDate(endDate);
    const qTimestamp = query(
      userLogsRef,
      where('date', '>=', startTs),
      where('date', '<=', endTs)
    );
    const snapTs = await getDocs(qTimestamp);
    console.log(`[getTrainingLogsByDateRange] Timestamp 쿼리 결과: ${snapTs.size}건`);
    snapTs.forEach((docSnap) => {
      seen.add(docSnap.id);
      var data = docSnap.data() || {};
      var o = { id: docSnap.id };
      if (data && typeof data === 'object') { for (var k in data) { if (data.hasOwnProperty(k)) o[k] = data[k]; } }
      logs.push(o);
    });
  } catch (e) {
    console.warn('[getTrainingLogsByDateRange] Timestamp 범위 쿼리 실패 (무시):', e.message, e.code);
  }

  try {
    // 2) date가 문자열 "YYYY-MM-DD"로 저장된 문서 조회
    const qStr = query(
      userLogsRef,
      where('date', '>=', startStr),
      where('date', '<=', endStr)
    );
    const snapStr = await getDocs(qStr);
    console.log(`[getTrainingLogsByDateRange] 문자열 쿼리 결과: ${snapStr.size}건`);
    snapStr.forEach((docSnap) => {
      if (seen.has(docSnap.id)) return;
      seen.add(docSnap.id);
      var data = docSnap.data() || {};
      var o = { id: docSnap.id };
      if (data && typeof data === 'object') { for (var k in data) { if (data.hasOwnProperty(k)) o[k] = data[k]; } }
      logs.push(o);
    });
  } catch (e) {
    console.warn('[getTrainingLogsByDateRange] 문자열 date 범위 쿼리 실패 (무시):', e.message, e.code);
  }

  console.log(`[getTrainingLogsByDateRange] ${year}년 ${month + 1}월: 총 ${logs.length}건 조회 완료 (userId: ${userId})`, {
    sampleDates: logs.slice(0, 5).map(log => ({
      id: log.id,
      date: log.date,
      dateType: typeof log.date,
      hasToDate: log.date && typeof log.date.toDate === 'function',
      title: log.title || '제목 없음'
    }))
  });
  
  return logs;
}

/**
 * 라이딩 모임 상세 "레벨"(나의 평지 항속 능력) — 랭킹보드 독주 탭과 동일 산출 로직으로 이미
 * 계산·저장된 값(user_ranking_metrics)을 단건 조회. 실패 시 null을 반환하므로, 호출부는
 * null이거나 speedKmh가 0이면(=90일 내 기록 없음) 기존 로그 재계산 경로로 폴백해야 한다.
 * @param {string} userId Firebase UID
 * @returns {Promise<{speedKmh:number, peak60Watts:number, peak60Date:string|null, windowStart:string|null, windowEnd:string|null, updatedAt:string|null}|null>}
 */
export async function getUserSoloSpeedMetrics(userId) {
  if (!userId) return null;
  try {
    const sbMod = await import('./supabaseRidesReadClient.js');
    return await sbMod.fetchUserSoloSpeedFromSupabase(userId);
  } catch (e) {
    console.warn('[getUserSoloSpeedMetrics] 조회 실패:', e && e.message);
    return null;
  }
}

/**
 * TSS 계산 함수를 전역으로 노출 (디버깅/테스트용)
 */
if (typeof window !== 'undefined') {
  window.getUserSoloSpeedMetrics = getUserSoloSpeedMetrics;
  window.calculateTSS = calculateTSS;
  window.calculateMaxAveragePower = calculateMaxAveragePower;
  window.calculateMaxWattsFromPowerStream = calculateMaxWattsFromPowerStream;
  window.getUserTrainingLogs = getUserTrainingLogs;
  window.getTrainingLogsByDateRange = getTrainingLogsByDateRange;
}
