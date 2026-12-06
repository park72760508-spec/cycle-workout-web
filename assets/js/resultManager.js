/* ==========================================================
   훈련 결과 관리 모듈 (trainingResults.js / resultManager.js)
   - 훈련 완료 시 결과 저장
   - 사용자별 결과 조회 및 분석
   - CSV 내보내기 기능
   - ✅ 전역 GAS_URL 재선언 금지(전역 window.GAS_URL만 참조)
========================================================== */

(function () {
  'use strict';

  // ---------------------------
  // 내부 상태
  // ---------------------------
  const state = {
    currentTrainingSession: {
      userId: null,
      startTime: null,
      endTime: null,
      segmentResults: [],
      // 스트림 데이터 버퍼
      powerData: [],   // {t: ISOString, v: Number}
      hrData: [],      // {t: ISOString, v: Number}
      cadenceData: [], // {t: ISOString, v: Number}
      notes: ''
    }
  };

// (옵션) 남아있는 코드가 postJSONWithProxy를 호출해도 터지지 않도록 폴백
if (typeof postJSONWithProxy !== 'function') {
  function postJSONWithProxy(baseUrl, action, payload) {
    const target = `${baseUrl}?action=${encodeURIComponent(action)}`;
    return fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(payload)
    });
  }
}
   

   
  // ---------------------------
  // 유틸
  // ---------------------------
  function ensureBaseUrl() {
    const base = window.GAS_URL;
    if (!base) {
      throw new Error('GAS_URL is not set (전역에서 window.GAS_URL을 먼저 설정하세요)');
    }
    return base;
  }

  function toISO(d) {
    try {
      return (d instanceof Date ? d : new Date(d)).toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  function avg(arr) {
    if (!arr || arr.length === 0) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return Math.round((s / arr.length) * 10) / 10;
  }

  // ---------------------------
  // 세션 제어
  // ---------------------------
  function startSession(userId, notes = '') {
    try { archiveStaleCheckpoint(); } catch (e) {}
    state.currentTrainingSession = {
      userId: userId ?? null,
      startTime: new Date().toISOString(),
      endTime: null,
      segmentResults: [],
      powerData: [],
      hrData: [],
      cadenceData: [],
      notes
    };
  }

  function endSession() {
    state.currentTrainingSession.endTime = new Date().toISOString();
  }

  function appendStreamSample(type, value, time = new Date(), segIndex) {
    const keyMap = { power: 'powerData', heartRate: 'hrData', hr: 'hrData', cadence: 'cadenceData' };
    const key = keyMap[type] || `${type}Data`;
    if (!state.currentTrainingSession[key]) state.currentTrainingSession[key] = [];
    state.currentTrainingSession[key].push({ t: toISO(time), v: Number(value) || 0 });
    markSegmentStart(segIndex, time);
  }

  /**
   * 구간(세그먼트)이 실제로 바뀐 시각 기록(2026-11-17) — 구간별 평균 파워를 목표 구간 길이 누적이 아니라
   * 훈련 중 실제 경계로 계산하기 위함. segIndex 가 이전과 달라질 때마다 {i, t} 한 건 추가.
   */
  function markSegmentStart(segIndex, time) {
    try {
      const ss = state.currentTrainingSession;
      const idx = Number(segIndex);
      if (!ss || segIndex == null || !isFinite(idx) || idx < 0) return;
      if (!ss.segmentMarks) ss.segmentMarks = [];
      const last = ss.segmentMarks[ss.segmentMarks.length - 1];
      if (last && last.i === idx) return;
      ss.segmentMarks.push({ i: idx, t: toISO(time || new Date()) });
    } catch (e) {}
  }

  // ---------------------------
  // 세그먼트 결과 기록
  // ---------------------------
  function calculateSegmentAverage(dataType /* 'power' | 'hr'|'heartRate' | 'cadence' */, segmentIndex) {
    // 실제 구현에서는 segmentIndex로 세그먼트 시간 범위를 얻어 그 구간 데이터만 평균 계산할 수 있습니다.
    // (여기서는 안전 기본값: 세션의 전체 스트림 평균)
    const map = { power: 'powerData', hr: 'hrData', heartRate: 'hrData', cadence: 'cadenceData' };
    const key = map[dataType] || `${dataType}Data`;
    const data = state.currentTrainingSession[key] || [];
    if (!data.length) return 0;
    return avg(data.map(d => d.v));
  }

  function recordSegmentResult(segmentIndex, segmentData) {
    if (!state.currentTrainingSession.startTime) return;

    const segmentResult = {
      segmentIndex,
      label: segmentData?.label ?? `SEG-${segmentIndex}`,
      duration: Number(segmentData?.duration_sec) || 0,
      // 2026-11-10: 목표값 조절을 반영한 실제 목표(W) = FTP × 조절값 × 세그먼트 %(getSegmentTargetW) — 없으면 기존 값
      targetPower: (function () {
        try { if (typeof window.getSegmentTargetW === 'function') { var tw = Number(window.getSegmentTargetW(segmentIndex)); if (tw > 0) return tw; } } catch (e) {}
        return Number(segmentData?.target_value) || 0;
      })(),
      actualAvgPower: calculateSegmentAverage('power', segmentIndex),
      actualAvgHR: calculateSegmentAverage('hr', segmentIndex),        // ← heartRate → hr 매핑 처리
      actualAvgCadence: calculateSegmentAverage('cadence', segmentIndex),
      completedAt: new Date().toISOString()
    };

    state.currentTrainingSession.segmentResults.push(segmentResult);
    return segmentResult;
  }

  /**
   * 라이딩 기록 워크아웃 그래프의 "실제 세그먼트별 평균 파워" 오버레이용 세그먼트 조회.
   * window.currentWorkout.segments는 훈련 UI가 여러 종류(개인 블루투스/모바일 대시보드/그룹
   * 코치 등)라 세션 도중 리셋·미동기화될 수 있어(예: "workoutPlan 업데이트됨, 하지만
   * currentWorkout이 없음" 케이스) 저장 시점에 신뢰할 수 없다. workoutId 기준으로
   * 워크아웃 캐시 → API 순으로 재조회해 라이딩 기록의 워크아웃 그래프(journalWorkoutGraphUtils.js
   * loadWorkoutSegmentsForJournal)가 쓰는 것과 동일한 소스로 확정한다.
   */
  async function resolveWorkoutSegmentsForSave(workoutId, liveWorkout) {
    if (liveWorkout && liveWorkout.freeRide) return null; // 자유 훈련은 워크아웃 구간 없음
    if (
      liveWorkout &&
      Array.isArray(liveWorkout.segments) &&
      liveWorkout.segments.length &&
      (!workoutId || String(liveWorkout.id) === String(workoutId))
    ) {
      return liveWorkout.segments;
    }
    if (!workoutId) return null;
    try {
      if (typeof window.getWorkoutCache === 'function') {
        const cache = window.getWorkoutCache();
        const cached =
          cache && Array.isArray(cache.workouts)
            ? cache.workouts.find(function (w) {
                return w && (String(w.id) === String(workoutId) || String(w.workout_id) === String(workoutId));
              })
            : null;
        if (cached && Array.isArray(cached.segments) && cached.segments.length) return cached.segments;
      }
    } catch (eCache) {
      console.warn('[resolveWorkoutSegmentsForSave] 캐시 조회 실패:', eCache && eCache.message);
    }
    try {
      if (typeof window.apiGetWorkout === 'function') {
        const res = await window.apiGetWorkout(workoutId);
        const item = res && (res.item || res.workout || res);
        const segs = (item && item.segments) || (res && res.segments) || null;
        if (Array.isArray(segs) && segs.length) return segs;
      }
    } catch (eApi) {
      console.warn('[resolveWorkoutSegmentsForSave] API 조회 실패:', eApi && eApi.message);
    }
    return null;
  }

  // ---------------------------
  // 저장 / 조회
  // ---------------------------
   /* ===== 저장(프록시 대응 버전) — 교체 ===== */
async function saveTrainingResult(extra = {}) {
     console.log('[saveTrainingResult] 시작 - 강화된 오류 처리');
     
     if (!state.currentTrainingSession || !state.currentTrainingSession.startTime) {
       throw new Error('세션이 시작되지 않았습니다. startSession(userId) 먼저 호출하세요.');
     }
     if (!state.currentTrainingSession.endTime) {
       // 자동 종료 시간 보정
       endSession();
     }
   
     const trainingResult = {
       ...state.currentTrainingSession,
       ...extra,
       saveAttemptTime: new Date().toISOString(),
       clientInfo: {
         userAgent: navigator.userAgent,
         origin: window.location.origin
       }
     };

     // 현재 사용자 ID 가져오기 (id/uid 모두 확인 - yearly_peaks 조회 등에 필요)
     const currentUserId = trainingResult.userId || extra.userId || (window.currentUser && (window.currentUser.id || window.currentUser.uid)) || null;
     
     // 세션 통계 계산 (함수 시작 부분에서 정의)
     const stats = calculateSessionStats();
     window.__pendingTrainingPayload = null;

     // 1. 로컬 스토리지에 즉시 백업 (최우선)
     let localSaveSuccess = false;
     try {
       /* 2026-11-11 용량: 예전엔 훈련마다 새 키(초 단위 파워·심박·케이던스 배열 포함, 300~500KB)를 계속 쌓아 localStorage(5MB)가 가득 찼다
          (그 결과 다른 설정값(API 키 등) 저장이 'The quota has been exceeded' 로 실패). 읽는 곳이 없는 백업이므로 이전 백업을 지우고 최신 1건만 유지. */
       try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('training_result_') === 0) localStorage.removeItem(k); }); } catch (_cl) {}
       const localKey = `training_result_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
       /* 2026-11-19: 초 단위 스트림(수백 KB)은 localStorage 가 아니라 미전송 큐(IndexedDB)가 보관 → 백업은 요약본만 */
       let backupJson = JSON.stringify(Object.assign({}, trainingResult, { powerData: [], hrData: [], cadenceData: [] }));
       try {
         localStorage.setItem(localKey, backupJson);
         localStorage.setItem('latest_training_result', backupJson);
       } catch (_qe) {
         // 용량 부족: 초 단위 배열을 뺀 요약본으로 재시도
         try { localStorage.removeItem(localKey); } catch (_r) {}
         backupJson = JSON.stringify(Object.assign({}, trainingResult, { powerData: [], hrData: [], cadenceData: [] }));
         localStorage.setItem(localKey, backupJson);
         localStorage.setItem('latest_training_result', backupJson);
       }
       console.log('[saveTrainingResult] ✅ 로컬 백업 저장 완료:', localKey);
       localSaveSuccess = true;
     } catch (e) {
       console.error('[saveTrainingResult] ❌ 로컬 백업 저장 실패:', e);
     }

     // 2. Firebase Firestore 저장 시도 (TSS 계산 후에 실행되도록 나중에 처리)
     //    - 이 부분은 스케줄 결과 저장 후에 실행되도록 이동

     // 3. 스케줄 결과 저장 및 마일리지 업데이트를 위한 변수 선언 (try 블록 밖에서 선언)
     let totalSeconds = 0;
     let duration_min = 0;
     let tss = 0;
     let np = 0;
     
     // 3-1. 스케줄 결과 저장 (모든 훈련에 대해 SCHEDULE_RESULTS에 저장)
     //    - 스케줄 훈련: schedule_day_id는 window.currentScheduleDayId 사용
     //    - 일반 훈련: schedule_day_id는 null로 저장
     try {
       // 훈련 시간 계산 (초 단위)
       // 1순위: extra.elapsedTime 사용 (Firebase에서 받은 실제 경과 시간 - 세그먼트 그래프 상단 시간값)
       // 2순위: window.lastElapsedTime 사용 (전역 변수에 저장된 값)
       // 3순위: startTime과 endTime으로 계산
       
       if (extra.elapsedTime !== undefined && extra.elapsedTime !== null) {
         // Firebase에서 받은 elapsedTime 사용 (가장 정확)
         totalSeconds = Math.max(0, Math.floor(extra.elapsedTime));
         duration_min = Math.floor(totalSeconds / 60);
         console.log('[saveTrainingResult] elapsedTime 사용 (extra):', { elapsedTime: extra.elapsedTime, totalSeconds, duration_min });
       } else if (window.lastElapsedTime !== undefined && window.lastElapsedTime !== null) {
         // 전역 변수에 저장된 elapsedTime 사용
         totalSeconds = Math.max(0, Math.floor(window.lastElapsedTime));
         duration_min = Math.floor(totalSeconds / 60);
         console.log('[saveTrainingResult] elapsedTime 사용 (window.lastElapsedTime):', { lastElapsedTime: window.lastElapsedTime, totalSeconds, duration_min });
       } else {
         // 대체: startTime과 endTime으로 계산
         const startTime = trainingResult.startTime ? new Date(trainingResult.startTime) : null;
         const endTime = trainingResult.endTime ? new Date(trainingResult.endTime) : null;
         
         // startTime이 없으면 powerData의 첫 번째 시간 사용
         let actualStartTime = startTime;
         if (!actualStartTime && trainingResult.powerData && trainingResult.powerData.length > 0) {
           const firstPowerData = trainingResult.powerData[0];
           if (firstPowerData && firstPowerData.t) {
             actualStartTime = new Date(firstPowerData.t);
             console.log('[saveTrainingResult] startTime 복구 (powerData):', actualStartTime);
           }
         }
         
         // endTime이 없으면 현재 시간 사용
         const actualEndTime = endTime || new Date();
         
         // 훈련 시간 계산
         totalSeconds = actualStartTime ? Math.floor((actualEndTime - actualStartTime) / 1000) : 0;
         duration_min = Math.max(0, Math.floor(totalSeconds / 60));
         
         console.log('[saveTrainingResult] 훈련 시간 계산 (startTime/endTime):', {
           startTime: actualStartTime,
           endTime: actualEndTime,
           totalSeconds: totalSeconds,
           duration_min: duration_min,
           powerDataLength: trainingResult.powerData?.length || 0
         });
       }
       
       // TSS 계산 — rTSS (인도어·Strava와 동일)
       tss = trainingResult.tss || 0;
       np = trainingResult.normalizedPower || 0;
       const wKgRtssRm = (Number(window.currentUser && window.currentUser.weight) > 0)
         ? Number(window.currentUser.weight)
         : (window.STELVIO_RTSS_DEFAULT_WEIGHT_KG || 70);
       function tssFromRtssRm(elapsedSec, avgP, npVal, userFtp) {
         const ftpN = Number(userFtp) || 0;
         const dur = Number(elapsedSec) || 0;
         const npN = Number(npVal) || 0;
         const ap = (Number(avgP) > 0) ? Number(avgP) : npN;
         if (typeof window.calculateStelvioRevisedTSS === 'function' && ftpN > 0 && dur > 0 && npN > 0) {
           return window.calculateStelvioRevisedTSS(dur, ap, npN, ftpN, wKgRtssRm);
         }
         const IF = ftpN > 0 ? (npN / ftpN) : 0;
         return (dur / 3600) * (IF * IF) * 100;
       }
       
       // trainingMetrics에서 계산된 값이 있으면 사용 (가장 정확)
       if (window.trainingMetrics && window.trainingMetrics.elapsedSec > 0) {
         const elapsedSec = window.trainingMetrics.elapsedSec;
         const np4sum = window.trainingMetrics.np4sum || 0;
         const count = window.trainingMetrics.count || 1;
         
         if (count > 0 && np4sum > 0) {
           // Normalized Power 계산
           np = Math.pow(np4sum / count, 0.25);
           
           const userFtp = window.currentUser?.ftp || 200;
           const avgP = elapsedSec > 0 && window.trainingMetrics.joules
             ? (window.trainingMetrics.joules / elapsedSec)
             : (stats.avgPower || np);
           tss = tssFromRtssRm(elapsedSec, avgP, np, userFtp);
           console.log('[saveTrainingResult] TSS 계산 (trainingMetrics, rTSS):', { elapsedSec, np, tss, userFtp });
         }
       }
       
       // trainingMetrics가 없거나 값이 0인 경우 대체 계산
       if (!tss || tss === 0) {
         const userFtp = window.currentUser?.ftp || 200;
         
         // NP가 없으면 평균 파워 * 1.05로 근사 (일반적인 근사치)
         if (!np || np === 0) {
           np = Math.round(stats.avgPower * 1.05) || stats.avgPower || 0;
         }
         
         // totalSeconds가 계산된 값 사용 (elapsedTime 우선)
         const timeForTss = totalSeconds > 0 ? totalSeconds : (duration_min * 60);
         const avgP = (stats.avgPower != null && stats.avgPower > 0) ? stats.avgPower : np;
         tss = tssFromRtssRm(timeForTss, avgP, np, userFtp);
         console.log('[saveTrainingResult] TSS 계산 (대체, rTSS):', { 
           totalSeconds, 
           duration_min, 
           timeForTss, 
           np, 
           tss, 
           userFtp, 
           avgPower: stats.avgPower,
           powerDataCount: trainingResult.powerData?.length || 0
         });
       }
       
       // TSS가 여전히 0이면 경고
       if (tss === 0 && totalSeconds > 0) {
         console.warn('[saveTrainingResult] ⚠️ TSS가 0입니다. 계산값 확인 필요:', {
           totalSeconds,
           duration_min,
           np,
           avgPower: stats.avgPower,
           userFtp: window.currentUser?.ftp || 200
         });
       }
       
       // 값 반올림
       tss = Math.round(tss * 100) / 100;
       np = Math.round(np * 10) / 10;
       
       // 최소값 보장 (0보다 작으면 0)
       tss = Math.max(0, tss);
       np = Math.max(0, np);
       
       // ----- [임시 비활성화] 스케줄 결과 저장: Firestore 인덱스 적용 후 필요 시 아래 주석 해제 -----
       // schedule_day_id: 스케줄 훈련이면 window.currentScheduleDayId, 일반 훈련이면 null
       // const scheduleDayId = window.currentScheduleDayId || null;
       //
       // // actual_workout_id 우선순위: trainingResult.workoutId > extra.workoutId > window.currentWorkout?.id
       // const actualWorkoutId = trainingResult.workoutId || extra.workoutId || window.currentWorkout?.id || null;
       //
       // const scheduleResultData = {
       //   scheduleDayId: scheduleDayId,
       //   userId: currentUserId,
       //   actualWorkoutId: actualWorkoutId,
       //   status: 'completed',
       //   duration_min: duration_min,
       //   avg_power: stats.avgPower || 0,
       //   np: np,
       //   tss: tss,
       //   hr_avg: stats.avgHR || 0,
       //   rpe: 0 // RPE는 사용자 입력 필요
       // };
       //
       // console.log('[saveTrainingResult] 📅 스케줄 결과 저장 시도:', scheduleResultData);
       // console.log('[saveTrainingResult] actual_workout_id 확인:', {
       //   trainingResultWorkoutId: trainingResult.workoutId,
       //   extraWorkoutId: extra.workoutId,
       //   currentWorkoutId: window.currentWorkout?.id,
       //   finalActualWorkoutId: actualWorkoutId
       // });
       // console.log('[saveTrainingResult] 세션 데이터 확인:', {
       //   startTime: trainingResult.startTime,
       //   endTime: trainingResult.endTime,
       //   powerDataCount: trainingResult.powerData?.length || 0,
       //   hrDataCount: trainingResult.hrData?.length || 0,
       //   elapsedTime: extra.elapsedTime,
       //   lastElapsedTime: window.lastElapsedTime
       // });
       //
       // // Firebase로 스케줄 결과 저장
       // if (typeof window.saveScheduleResultToFirebase === 'function') {
       //   const scheduleResult = await window.saveScheduleResultToFirebase({
       //     scheduleDayId: scheduleDayId,
       //     userId: String(scheduleResultData.userId || ''),
       //     actualWorkoutId: String(scheduleResultData.actualWorkoutId || ''),
       //     status: scheduleResultData.status,
       //     duration_min: scheduleResultData.duration_min,
       //     avg_power: scheduleResultData.avg_power,
       //     np: scheduleResultData.np,
       //     tss: scheduleResultData.tss,
       //     hr_avg: scheduleResultData.hr_avg,
       //     rpe: scheduleResultData.rpe
       //   });
       //
       //   console.log('[saveTrainingResult] ✅ 스케줄 결과 저장 성공, ID:', scheduleResult.id);
       //   // 스케줄 결과 저장 후 currentScheduleDayId 초기화 (스케줄 훈련인 경우만)
       //   if (window.currentScheduleDayId) {
       //     window.currentScheduleDayId = null;
       //   }
       // } else {
       //   console.warn('[saveTrainingResult] ⚠️ saveScheduleResultToFirebase 함수가 없습니다. trainingResultsManager.js를 로드하세요.');
       // }
       } catch (scheduleError) {
         console.error('[saveTrainingResult] ❌ 스케줄 결과 저장 중 오류:', scheduleError);
         // 스케줄 결과 저장 실패해도 계속 진행
       }

    // 3-2. 마일리지 업데이트 (TSS 기반) - Firebase Firestore v9 버전 (users/{userId}/logs 저장)
    // 조건: userId와 duration이 있으면 실행 (np가 0이어도 저장은 시도)
    console.log('[saveTrainingResult] 🔍 3-2 섹션 진입 확인:', {
      currentUserId: !!currentUserId,
      totalSeconds: totalSeconds,
      np: np,
      tss: tss
    });

    let saveSessionSuccess = false;
    let firebaseError = null;
     
     if (currentUserId && totalSeconds > 0) {
      try {
        // 포인트는 TSS에만 반영: NP/평균파워가 모두 0이면 finalNP 0 유지 (기본값 100 사용 금지)
        const finalNP = np > 0 ? np : (stats.avgPower > 0 ? stats.avgPower : 0);
        const finalAvgWatts = stats.avgPower > 0 ? stats.avgPower : finalNP;
        
        console.log('[saveTrainingResult] 🎁 훈련 결과 저장 및 포인트 적립 시도:', { 
          userId: currentUserId, 
          duration: totalSeconds,
          weighted_watts: finalNP,
          avg_watts: finalAvgWatts,
          tss: tss,
          original_np: np,
          original_avgPower: stats.avgPower
        });
        
        // Firebase Firestore v9로 훈련 결과 저장 및 포인트 적립
        if (typeof window.saveTrainingSession === 'function') {
          // 훈련 세션 데이터 수집
          const session = window.trainingResults?.getCurrentSessionData?.() || state.currentTrainingSession;
          
          // 케이던스 데이터 계산
          const cadenceValues = session?.cadenceData?.map(d => d.v).filter(v => v > 0) || [];
          const avgCadence = cadenceValues.length ? Math.round(cadenceValues.reduce((a, b) => a + b, 0) / cadenceValues.length) : null;
          
          // 최대 심박수 계산
          const hrValues = session?.hrData?.map(d => d.v).filter(v => v > 0) || [];
          const maxHR = hrValues.length ? Math.max(...hrValues) : null;
          
          // 일량 계산 (kJ) - powerData 기반
          let kilojoules = null;
          if (session?.powerData && session.powerData.length > 0) {
            // 샘플 수 합계는 2~10배 부풀려지므로 평균×시간으로 근사(저장 시 trainingResultService 가 1Hz 기준으로 다시 계산)
            const pv = session.powerData.map(d => d.v || 0);
            kilojoules = Math.round((pv.reduce((a, b) => a + b, 0) / pv.length) * (totalSeconds || pv.length) / 1000);
          }
          
          // 워크아웃 정보
          const workoutTitle = window.currentWorkout?.title || window.currentWorkout?.name || extra.workoutName || null;
          const workoutId = window.currentWorkout?.id || trainingResult.workoutId || extra.workoutId || null;
          
          // 거리(km): 스마트로라·속도계 센서 연결 시 속도 적산 거리 (모바일/통합 블루투스/노트북)
          const rawDistance = extra.distance_km ?? window.mobileTrainingState?.distanceKm ?? window._indivDistanceKm ?? window.trainingMetrics?.distanceKm ?? null;
          const distanceKm = (rawDistance != null && !Number.isNaN(Number(rawDistance)) && Number(rawDistance) >= 0)
            ? Math.round(Number(rawDistance) * 100) / 100
            : null;
          
          // 실질 훈련 시간(초)·평균파워: 인도어에서 0W(일시정지) 구간 제외 누적값(trainingMetrics).
          // TSS 산출 시 유휴 시간이 반영되지 않도록 saveTrainingSession에 함께 전달한다.
          const tmActiveSec =
            (window.trainingMetrics && Number(window.trainingMetrics.elapsedSec) > 0)
              ? Number(window.trainingMetrics.elapsedSec)
              : null;
          const tmActiveAvgWatts =
            (tmActiveSec && Number(window.trainingMetrics.joules) > 0)
              ? (Number(window.trainingMetrics.joules) / tmActiveSec)
              : null;

          const resolvedSegments = await resolveWorkoutSegmentsForSave(workoutId, window.currentWorkout);

          // 세션 고유 키: 같은 훈련을 재전송해도 한 번만 저장(멱등)
          const __sessStart = state.currentTrainingSession && state.currentTrainingSession.startTime;
          const __saveKey = currentUserId + '_' + (__sessStart ? new Date(__sessStart).getTime() : Date.now());
          const trainingData = {
            save_key: __saveKey,
            training_date: (function () { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })(),
            // 구간별 평균 파워 계산용: 훈련 시작 시각 + 실제 구간 전환 시각(없으면 목표 길이 누적으로 폴백)
            session_start: (state.currentTrainingSession && state.currentTrainingSession.startTime) || null,
            segment_marks: (state.currentTrainingSession && state.currentTrainingSession.segmentMarks) || null,
            // 필수 필드
            duration: totalSeconds,
            weighted_watts: finalNP,
            avg_watts: finalAvgWatts,
            // 실질 훈련 시간(유휴 제외) — TSS 전용. 없으면 saveTrainingSession이 duration으로 폴백.
            active_sec: tmActiveSec != null ? tmActiveSec : undefined,
            active_avg_watts: tmActiveAvgWatts != null ? tmActiveAvgWatts : undefined,
            
            // 기본 정보
            workout_id: workoutId ? String(workoutId) : null,
            title: workoutTitle,
            // 라이딩 기록 워크아웃 그래프의 "실제 세그먼트별 평균 파워" 오버레이 계산용
            segments: resolvedSegments,
            distance_km: distanceKm,
            // 2026-11-15: STELVIO Race 모바일 — 평균/최고 속도(있을 때만)
            avg_speed_kmh: Number(extra.avg_speed_kmh) > 0 ? Math.round(Number(extra.avg_speed_kmh) * 100) / 100 : undefined,
            max_speed_kmh: Number(extra.max_speed_kmh) > 0 ? Math.round(Number(extra.max_speed_kmh) * 100) / 100 : undefined,
            race_speed_series: extra.race_speed_series && Array.isArray(extra.race_speed_series.x) ? extra.race_speed_series : undefined,
            elevation_gain: null, // GPS 데이터가 있으면 추가 가능
            
            // 파워 & 부하
            max_watts: stats.maxPower || null,
            kilojoules: kilojoules,
            
            // 심박 & 효율
            avg_hr: stats.avgHR || null,
            max_hr: maxHR,
            
            // 케이던스
            avg_cadence: avgCadence,
            
            // 구간별 평균 파워를 종료 시점에 미리 계산해 함께 보관(저장 지연·큐 보관 중 스트림이 잘려도 결과 유지)
            segment_avg_watts_pre: (function () {
              try {
                var pd = (session && session.powerData) || trainingResult.powerData;
                if (typeof window.__stelvioComputeSegmentAvgWatts === 'function' && Array.isArray(resolvedSegments) && resolvedSegments.length && pd && pd.length) {
                  return window.__stelvioComputeSegmentAvgWatts(pd, resolvedSegments, (state.currentTrainingSession && state.currentTrainingSession.startTime) || null, (state.currentTrainingSession && state.currentTrainingSession.segmentMarks) || null);
                }
              } catch (ePre) {}
              return null;
            })(),
            // 존 분포 계산용 (powerData, hrData 전달)
            powerData: session?.powerData || trainingResult.powerData || null,
            hrData: session?.hrData || trainingResult.hrData || null,
            
            // 주관적 느낌 (RPE) - 사용자 입력 필요 시 추가
            rpe: null // 향후 사용자 입력으로 추가 가능
          };
          
          console.log('[saveTrainingResult] 📤 saveTrainingSession 호출:', {
            ...trainingData,
            powerDataCount: trainingData.powerData?.length || 0
          });
          // Android 등 모바일에서 네트워크 불안정 시 재시도 (최대 3회, 1초 간격)
          window.__pendingTrainingPayload = { userId: currentUserId, trainingData: trainingData, queuedAt: Date.now() };
          var saveResult = null;
          var lastErr = null;
          for (var attempt = 1; attempt <= 3; attempt++) {
            try {
              saveResult = await window.saveTrainingSession(currentUserId, trainingData);
              if (saveResult && saveResult.success) break;
              lastErr = saveResult?.message || '저장 실패';
            } catch (e) {
              lastErr = e;
              console.warn('[saveTrainingResult] saveTrainingSession 시도 ' + attempt + '/3 실패:', e?.message || e);
              if (attempt < 3) {
                await new Promise(function(r) { setTimeout(r, 1000); });
              }
            }
          }
          console.log('[saveTrainingResult] 📥 saveTrainingSession 응답:', saveResult);
          
          if (saveResult && saveResult.success) {
            saveSessionSuccess = true;
            console.log('[saveTrainingResult] ✅ 훈련 결과 저장 및 포인트 적립 성공:', saveResult);
            
            // 마일리지 업데이트 결과를 전역 변수에 저장 (결과 화면 표시용)
            window.lastMileageUpdate = {
              success: true,
              acc_points: saveResult.newAccPoints,
              rem_points: saveResult.newRemPoints,
              expiry_date: saveResult.newExpiryDate,
              earned_points: saveResult.earnedPoints,
              add_days: saveResult.extendedDays || 0, // extendedDays를 add_days로 매핑 (일관성 유지)
              extended_days: saveResult.extendedDays || 0 // 하위 호환성 유지
            };
            
            // 사용자 정보도 업데이트
            if (window.currentUser) {
              window.currentUser.acc_points = saveResult.newAccPoints;
              window.currentUser.rem_points = saveResult.newRemPoints;
              window.currentUser.expiry_date = saveResult.newExpiryDate;
              // localStorage도 업데이트
              localStorage.setItem('currentUser', JSON.stringify(window.currentUser));
            }
          } else {
            console.warn('[saveTrainingResult] ⚠️ 훈련 결과 저장 실패:', saveResult);
          }
        } else {
          console.warn('[saveTrainingResult] ⚠️ saveTrainingSession 함수가 없습니다. trainingResultService.js를 로드하세요.');
          console.warn('[saveTrainingResult] window.saveTrainingSession 타입:', typeof window.saveTrainingSession);
          
          // 기존 updateUserMileage 함수로 폴백 (호환성 유지)
          if (typeof window.updateUserMileage === 'function') {
            console.log('[saveTrainingResult] 🔄 기존 updateUserMileage로 폴백');
            const mileageResult = await window.updateUserMileage(currentUserId, tss);
            if (mileageResult.success) {
              console.log('[saveTrainingResult] ✅ 마일리지 업데이트 성공 (폴백):', mileageResult);
              window.lastMileageUpdate = mileageResult;
              if (window.currentUser) {
                window.currentUser.acc_points = mileageResult.acc_points;
                window.currentUser.rem_points = mileageResult.rem_points;
                window.currentUser.expiry_date = mileageResult.expiry_date;
                window.currentUser.last_training_date = mileageResult.last_training_date;
                localStorage.setItem('currentUser', JSON.stringify(window.currentUser));
              }
            }
          }
        }
       } catch (saveError) {
         firebaseError = saveError;
         console.error('[saveTrainingResult] ❌ 훈련 결과 저장 중 오류:', saveError);
         console.error('[saveTrainingResult] 오류 상세:', {
           message: saveError.message,
           stack: saveError.stack,
           name: saveError.name
         });
         // 저장 실패해도 계속 진행
       }
     } else {
       console.warn('[saveTrainingResult] ⚠️ 훈련 결과 저장 스킵:', {
         hasUserId: !!currentUserId,
         hasDuration: totalSeconds > 0,
         currentUserId: currentUserId,
         totalSeconds: totalSeconds
       });
     }

     // 2-2. Firebase 성공 여부: users/{userId}/logs 저장(saveTrainingSession) 기준 (training_results 미사용)
     const firebaseSuccess = saveSessionSuccess;

     // 4. 결과 처리 및 반환
     if (firebaseSuccess) {
       try { clearActiveCheckpoint(); } catch (e) {}
       try { window.stelvioShowSaveStatus && window.stelvioShowSaveStatus('saved'); } catch (e) {}
       console.log('[saveTrainingResult] 🎉 Firebase 저장 성공 + 로컬 백업 완료');
       return { 
         success: true, 
         data: trainingResult, 
         source: 'firebase',
         localBackup: localSaveSuccess,
         tss: tss,
         mileageUpdate: window.lastMileageUpdate || null
       };
     } else if (localSaveSuccess) {
       try { clearActiveCheckpoint(); } catch (e) {}
       // 서버 저장 실패: 미전송 큐에 보관 → 로그인/앱 시작/네트워크 복구 시 자동 재전송
       try { if (window.__pendingTrainingPayload) { window.stelvioQueuePendingTraining(window.__pendingTrainingPayload); } } catch (e) {}
       try { window.stelvioShowSaveStatus && window.stelvioShowSaveStatus('pending'); } catch (e) {}
       console.log('[saveTrainingResult] 📱 Firebase 저장 실패, 로컬 데이터로 계속 진행');
       return { 
         success: true, 
         data: trainingResult, 
         source: 'local',
         firebaseError: firebaseError?.message || 'Unknown error',
         warning: 'Firebase 저장 실패, 로컬에만 저장됨'
       };
     } else {
       console.error('[saveTrainingResult] ❌ 모든 저장 방식 실패');
       throw new Error('로컬 및 Firebase 저장 모두 실패');
     }
   }

   // GAS 저장 시도 헬퍼 함수들
   async function attemptGasSave(baseUrl, data, method = 'POST') {
     const target = `${baseUrl}?action=saveTrainingResult&t=${Date.now()}`;
     
     const options = {
       method: method,
       headers: { 
         'Content-Type': 'text/plain',
         'Cache-Control': 'no-cache'
       },
       body: JSON.stringify(data),
       mode: 'cors',
       credentials: 'omit'
     };

     const response = await fetch(target, options);
     
     if (!response.ok) {
       throw new Error(`HTTP ${response.status}: ${response.statusText}`);
     }
     
     return await response.json().catch(() => ({ success: true }));
   }

   async function attemptGasSaveAsGet(baseUrl, data) {
     // 중요 데이터만 GET 파라미터로 전송
     const params = new URLSearchParams({
       action: 'saveTrainingResult',
       userId: data.userId || '',
       startTime: data.startTime || '',
       endTime: data.endTime || '',
       method: 'GET_FALLBACK',
       t: Date.now()
     });
     
     const target = `${baseUrl}?${params.toString()}`;
     const response = await fetch(target, { 
       method: 'GET',
       mode: 'cors',
       credentials: 'omit'
     });
     
     if (!response.ok) {
       throw new Error(`GET HTTP ${response.status}`);
     }
     
     return await response.json().catch(() => ({ success: true }));
   }

   async function attemptGasSaveAsJsonp(baseUrl, data) {
     return new Promise((resolve, reject) => {
       const callbackName = `gasCallback_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
       const script = document.createElement('script');
       
       // 타임아웃 설정
       const timeout = setTimeout(() => {
         cleanup();
         reject(new Error('JSONP timeout'));
       }, 10000);
       
       const cleanup = () => {
         clearTimeout(timeout);
         delete window[callbackName];
         if (script.parentNode) {
           script.parentNode.removeChild(script);
         }
       };
       
       window[callbackName] = (result) => {
         cleanup();
         resolve(result);
       };
       
       const params = new URLSearchParams({
         action: 'saveTrainingResult',
         callback: callbackName,
         userId: data.userId || '',
         startTime: data.startTime || '',
         endTime: data.endTime || '',
         method: 'JSONP_FALLBACK'
       });
       
       script.src = `${baseUrl}?${params.toString()}`;
       script.onerror = () => {
         cleanup();
         reject(new Error('JSONP script load failed'));
       };
       
       document.head.appendChild(script);
     });
   }



  async function getTrainingResults(userId, startDate, endDate) {
    // Firebase로 조회 시도
    if (typeof window.getTrainingResultsFromFirebase === 'function') {
      try {
        const result = await window.getTrainingResultsFromFirebase(userId, startDate, endDate);
        if (result.success) {
          return result;
        }
      } catch (error) {
        console.warn('[getTrainingResults] Firebase 조회 실패, GAS로 폴백:', error);
      }
    }
    
    // Firebase 실패 시 GAS로 폴백
    const base = ensureBaseUrl();
    const params = new URLSearchParams({
      action: 'getTrainingResults',
      userId: userId || '',
      startDate: startDate || '',
      endDate: endDate || ''
    });
    const res = await fetch(`${base}?${params.toString()}`);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`getTrainingResults 실패: ${res.status} ${text}`);
    }
    return res.json();
  }

  // ---------------------------
  // 결과 화면 초기화(사용자 목록 불러오기 등)
  // ---------------------------
  async function initializeResultScreen() {
    const base = ensureBaseUrl();
    // 사용자 셀렉트 채우기
    const userSelect = document.querySelector('#resultUserSelect');
    if (userSelect) {
      const result = await fetch(`${base}?action=listUsers`).then(r => r.json());
      if (result?.success && Array.isArray(result.items)) {
        userSelect.innerHTML = '<option value="">사용자 선택</option>';
        result.items.forEach(u => {
          const opt = document.createElement('option');
          opt.value = u.id;
          opt.textContent = `${u.name || '이름없음'} (${u.id})`;
          userSelect.appendChild(opt);
        });
      }
    }
  }

  // ---------------------------
  // CSV 내보내기
  // ---------------------------
  function exportSessionCsv(filename = 'training_result.csv') {
    const s = state.currentTrainingSession;
    const rows = [
      ['userId', s.userId ?? ''],
      ['startTime', s.startTime ?? ''],
      ['endTime', s.endTime ?? ''],
      ['notes', s.notes ?? '']
    ];

    rows.push([]);
    rows.push(['segmentIndex', 'label', 'duration', 'targetPower', 'actualAvgPower', 'actualAvgHR', 'actualAvgCadence', 'completedAt']);
    (s.segmentResults || []).forEach(r => {
      rows.push([
        r.segmentIndex ?? '',
        r.label ?? '',
        r.duration ?? '',
        r.targetPower ?? '',
        r.actualAvgPower ?? '',
        r.actualAvgHR ?? '',
        r.actualAvgCadence ?? '',
        r.completedAt ?? ''
      ]);
    });

    rows.push([]);
    rows.push(['powerData (t,v)']);
    (s.powerData || []).forEach(d => rows.push([d.t, d.v]));
    rows.push([]);
    rows.push(['hrData (t,v)']);
    (s.hrData || []).forEach(d => rows.push([d.t, d.v]));
    rows.push([]);
    rows.push(['cadenceData (t,v)']);
    (s.cadenceData || []).forEach(d => rows.push([d.t, d.v]));

    const csv = rows.map(row => row.map(cell => {
      const val = (cell ?? '').toString().replace(/"/g, '""');
      return /[",\n]/.test(val) ? `"${val}"` : val;
    }).join(',')).join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    URL.revokeObjectURL(url);
    a.remove();
  }

  /**
   * 세션 PDF 내보내기
   */
  function exportSessionPdf(filename = 'training_result.pdf') {
    const jsPdfFactory = window.jspdf?.jsPDF;
    if (typeof jsPdfFactory !== 'function') {
      window.showToast?.('PDF 생성 도구가 준비되지 않았습니다', 'error');
      console.warn('jsPDF not available on window.jspdf.jsPDF');
      return;
    }

    const session = state.currentTrainingSession || {};
    const stats = calculateSessionStats();
    const doc = new jsPdfFactory({ unit: 'mm', format: 'a4' });
    const margin = 15;
    let cursorY = margin;

    const addSectionTitle = (text) => {
      doc.setFontSize(16);
      doc.setFont('helvetica', 'bold');
      doc.text(text, margin, cursorY);
      cursorY += 8;
    };

    const addKeyValue = (label, value) => {
      doc.setFontSize(11);
      doc.setFont('helvetica', 'normal');
      doc.text(`${label}:`, margin, cursorY);
      doc.text(String(value ?? '-'), margin + 35, cursorY);
      cursorY += 6;
    };

    const addTableHeader = (headers) => {
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      let x = margin;
      headers.forEach(({ text, width }) => {
        doc.text(text, x, cursorY);
        x += width;
      });
      cursorY += 5;
      doc.setDrawColor(200);
      doc.line(margin, cursorY, margin + headers.reduce((s, h) => s + h.width, 0), cursorY);
      cursorY += 4;
    };

    const addTableRow = (cells) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      let x = margin;
      cells.forEach(({ text, width }) => {
        doc.text(String(text ?? '-'), x, cursorY);
        x += width;
      });
      cursorY += 5;
    };

    addSectionTitle('그룹 훈련 결과 요약');
    addKeyValue('사용자', session.userId ?? window.currentUser?.name ?? '-');
    addKeyValue('세션 시작', session.startTime ? new Date(session.startTime).toLocaleString() : '-');
    addKeyValue('세션 종료', session.endTime ? new Date(session.endTime).toLocaleString() : '-');
    addKeyValue('워크아웃', window.currentWorkout?.title || session.workoutName || '-');
    addKeyValue('평균 파워', `${stats.avgPower || 0} W`);
    addKeyValue('최대 파워', `${stats.maxPower || 0} W`);
    addKeyValue('평균 심박수', `${stats.avgHR || 0} bpm`);
    addKeyValue('칼로리', `${stats.calories || 0} kcal`);
    addKeyValue('달성도', `${stats.achievement || 0}%`);
    cursorY += 4;

    const segments = Array.isArray(session.segmentResults) ? session.segmentResults : [];
    if (segments.length) {
      addSectionTitle('세그먼트 상세');
      const headers = [
        { text: '세그먼트', width: 35 },
        { text: '목표(W)', width: 25 },
        { text: '평균(W)', width: 25 },
        { text: '평균HR', width: 25 },
        { text: '완료 시간', width: 40 }
      ];
      addTableHeader(headers);
      segments.forEach(seg => {
        if (cursorY > 270) {
          doc.addPage();
          cursorY = margin;
          addTableHeader(headers);
        }
        addTableRow([
          { text: `${seg.segmentIndex ?? 0} · ${seg.label || ''}`, width: 35 },
          { text: seg.targetPower ?? '-', width: 25 },
          { text: seg.actualAvgPower ?? '-', width: 25 },
          { text: seg.actualAvgHR ?? '-', width: 25 },
          { text: seg.completedAt ? new Date(seg.completedAt).toLocaleTimeString() : '-', width: 40 }
        ]);
      });
      cursorY += 4;
    }

    addSectionTitle('메모');
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    const notes = session.notes || '—';
    const wrapped = doc.splitTextToSize(notes, 180);
    wrapped.forEach(line => {
      if (cursorY > 280) {
        doc.addPage();
        cursorY = margin;
      }
      doc.text(line, margin, cursorY);
      cursorY += 5;
    });

    doc.save(filename);
    window.showToast?.('PDF 결과 보고서를 내려받았습니다', 'success');
  }


// ---------------------------
  // 외부 접근용 API 추가
  // ---------------------------
  // ---------------------------
  // 훈련 도중 임시 저장(체크포인트) — 앱 종료·오류로 훈련이 끊겨도 마지막 시점까지의 기록을 보존
  //  - 진행 중 세션을 30초마다 localStorage 에 저장(압축), 정상 저장 성공 시 삭제
  //  - 다음 앱 실행(로그인 후)에 남은 체크포인트를 자동으로 훈련 기록으로 저장(save_key 동일 → 중복 없음)
  // ---------------------------
  var CP_KEY = 'stelvio_training_checkpoint';
  var CP_OLD_KEY = 'stelvio_training_checkpoint_old';
  var CP_INTERVAL_MS = 30000;
  var CP_STALE_MS = 90000;      // 이 시간 이상 갱신이 없어야 "끊긴 세션"으로 간주(다른 탭 진행 중 오복구 방지)
  var CP_MIN_SEC = 120;         // 2분 미만 세션은 복구하지 않음

  function cpPack(arr) {
    var out = [];
    for (var i = 0; i < (arr || []).length; i++) {
      var d = arr[i];
      out.push([new Date(d.t).getTime(), d.v]);
    }
    return out;
  }
  function cpUnpack(arr) {
    return (arr || []).map(function (x) { return { t: new Date(x[0]).toISOString(), v: x[1] }; });
  }
  function cpRead(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }
  function cpWrite(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; }
  }

  // ---- IndexedDB 저장소(용량이 큼) — localStorage 는 보조 ----
  // 키: 'active'(진행 중) / 'old:<startTime>'(끊긴 세션 보관). API 키 등 다른 로컬 값은 절대 건드리지 않는다.
  var CP_DB = 'stelvio_checkpoint_db', CP_STORE = 'cp';
  var cpDbP = null;
  function cpDb() {
    if (!cpDbP) cpDbP = new Promise(function (res, rej) {
      try {
        var rq = indexedDB.open(CP_DB, 1);
        rq.onupgradeneeded = function () { rq.result.createObjectStore(CP_STORE, { keyPath: 'k' }); };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { cpDbP = null; rej(rq.error); };
      } catch (e) { cpDbP = null; rej(e); }
    });
    return cpDbP;
  }
  function cpTx(mode, fn) {
    return cpDb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(CP_STORE, mode), r = fn(tx.objectStore(CP_STORE));
        tx.oncomplete = function () { res(r && r.result); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  function idbPut(k, v) { return cpTx('readwrite', function (st) { return st.put({ k: k, v: v, savedAt: (v && v.savedAt) || Date.now() }); }); }
  function idbDel(k) { return cpTx('readwrite', function (st) { return st.delete(k); }).catch(function () {}); }
  function idbAll() { return cpTx('readonly', function (st) { return st.getAll(); }).then(function (a) { return a || []; }).catch(function () { return []; }); }
  // 공간 부족 시: 오늘(서울) 이전에 끊겨 보관된 임시 기록 중 오래된 것부터 제거 후 재시도. 현재 세션은 보존.
  function cpMakeRoom() {
    var kstDayStart = Math.floor((Date.now() + 9 * 3600000) / 86400000) * 86400000 - 9 * 3600000;
    return idbAll().then(function (rows) {
      var olds = rows.filter(function (r) { return r.k.indexOf('old:') === 0 && r.savedAt < kstDayStart; })
        .sort(function (a, b) { return a.savedAt - b.savedAt; });
      return Promise.all(olds.map(function (r) { return idbDel(r.k); }));
    });
  }
  function idbPutSafe(k, v) {
    return idbPut(k, v).catch(function () {
      return cpMakeRoom().then(function () { return idbPut(k, v); });
    });
  }

  function writeCheckpoint() {
    var ss = state.currentTrainingSession;
    if (!ss || !ss.startTime || ss.endTime) return;
    if (!ss.powerData || !ss.powerData.length) return;
    var last = ss.powerData[ss.powerData.length - 1];
    var dist = (window.mobileTrainingState && window.mobileTrainingState.distanceKm) ||
      window._indivDistanceKm || (window.trainingMetrics && window.trainingMetrics.distanceKm) || null;
    var cp = {
      v: 1,
      savedAt: Date.now(),
      userId: ss.userId,
      startTime: ss.startTime,
      lastSampleAt: new Date(last.t).getTime(),
      workoutId: (window.currentWorkout && window.currentWorkout.id) || '',
      workoutName: (window.currentWorkout && (window.currentWorkout.title || window.currentWorkout.name)) || '',
      distanceKm: dist,
      power: cpPack(ss.powerData),
      hr: cpPack(ss.hrData),
      cad: cpPack(ss.cadenceData)
    };
    // 1순위 IndexedDB(대용량). 성공하면 localStorage 의 중복 사본은 지워 공간을 비운다.
    idbPutSafe('active', cp).then(function () { try { localStorage.removeItem(CP_KEY); } catch (e) {} }).catch(function () {
      writeCheckpointLS(cp); // IndexedDB 불가(사생활 보호 모드 등) → 기존 localStorage 방식
    });
  }

  function writeCheckpointLS(cp) {
    if (!cpWrite(CP_KEY, cp)) {
      // 용량 초과 시 케이던스부터 덜어내고 재시도
      cp.cad = [];
      if (!cpWrite(CP_KEY, cp)) {
        // 그래도 실패하면 보관함(오래된 중단 기록)을 비우고 심박도 덜어내며 파워만이라도 보존
        try { localStorage.removeItem(CP_OLD_KEY); } catch (e) {}
        if (!cpWrite(CP_KEY, cp)) {
          cp.hr = [];
          if (!cpWrite(CP_KEY, cp)) console.warn('[checkpoint] 저장 공간 부족 — 중간 저장 실패');
        }
      }
    }
  }

  function clearActiveCheckpoint() {
    var ss = state.currentTrainingSession;
    var cp = cpRead(CP_KEY);
    if (cp && ss && cp.startTime === ss.startTime) localStorage.removeItem(CP_KEY);
    if (ss && ss.startTime) idbAll().then(function (rows) {
      rows.forEach(function (r) { if (r.v && r.v.startTime === ss.startTime) idbDel(r.k); });
    });
  }

  // 새 세션 시작 시, 이전에 끊긴 체크포인트가 있으면 보관함으로 이동(덮어써서 잃지 않도록)
  function archiveStaleCheckpoint() {
    idbAll().then(function (rows) {
      var act = rows.filter(function (r) { return r.k === 'active'; })[0];
      if (!act || !act.v) return;
      var ss = state.currentTrainingSession;
      if (ss && ss.startTime === act.v.startTime) return; // 방금 시작한 세션 자신
      return idbPutSafe('old:' + act.v.startTime, act.v).then(function () { return idbDel('active'); });
    }).catch(function () {});
    var cp = cpRead(CP_KEY);
    if (!cp) return;
    var old = cpRead(CP_OLD_KEY) || [];
    old = old.filter(function (o) { return o.startTime !== cp.startTime; });
    old.push(cp);
    while (old.length > 3) old.shift();
    // 공간 부족 시 가장 오래된 것부터 덜어내되, 방금 끊긴 기록(마지막)은 끝까지 보존
    while (!cpWrite(CP_OLD_KEY, old) && old.length > 1) old.shift();
    localStorage.removeItem(CP_KEY);
  }

  async function recoverInterruptedSessions() {
    var ss = state.currentTrainingSession;
    if (ss && ss.startTime && !ss.endTime) return 0; // 진행 중에는 복구하지 않음
    var uid = window.currentUser && (window.currentUser.id || window.currentUser.uid);
    if (!uid) return -1;
    if (typeof window.saveTrainingSession !== 'function') return -1;

    var list = (cpRead(CP_OLD_KEY) || []).slice();
    var cur = cpRead(CP_KEY);
    if (cur && Date.now() - cur.savedAt > CP_STALE_MS) list.push(cur);
    var idbRows = await idbAll();
    var idbPending = false;
    idbRows.forEach(function (r) {
      if (!r.v) return;
      if (r.k === 'active' && Date.now() - r.v.savedAt <= CP_STALE_MS) { idbPending = true; return; }
      if (!list.some(function (x) { return x.startTime === r.v.startTime; })) list.push(r.v);
      else list = list.map(function (x) { return x.startTime === r.v.startTime && (r.v.power || []).length > (x.power || []).length ? r.v : x; });
    });
    if (idbPending && !list.length) return -1;
    if (!list.length) return (cur ? -1 : 0); // 방금 갱신된 체크포인트만 있으면 잠시 후 다시 확인

    var recovered = 0;
    var keepOld = (cpRead(CP_OLD_KEY) || []);
    for (var i = 0; i < list.length; i++) {
      var cp = list[i];
      var done = false;
      if (cp.userId !== uid) continue; // 다른 사용자 기록은 건드리지 않음
      var sec = Math.floor(((cp.lastSampleAt || cp.savedAt) - new Date(cp.startTime).getTime()) / 1000);
      if (sec < CP_MIN_SEC || !cp.power || cp.power.length < 30) {
        done = true; // 너무 짧은 세션은 폐기
      } else {
        var prev = state.currentTrainingSession;
        try {
          state.currentTrainingSession = {
            userId: cp.userId,
            startTime: cp.startTime,
            endTime: new Date(cp.lastSampleAt || cp.savedAt).toISOString(),
            segmentResults: [],
            powerData: cpUnpack(cp.power),
            hrData: cpUnpack(cp.hr),
            cadenceData: cpUnpack(cp.cad),
            notes: 'recovered_from_checkpoint'
          };
          var prevElapsed = window.lastElapsedTime;
          window.lastElapsedTime = undefined;
          var res = await saveTrainingResult({
            userId: cp.userId,
            workoutId: cp.workoutId || '',
            workoutName: cp.workoutName || '',
            elapsedTime: sec,
            distance_km: cp.distanceKm,
            completionType: 'recovered',
            source: 'checkpoint_recovery'
          });
          window.lastElapsedTime = prevElapsed;
          // 서버 저장 성공 또는 미전송 큐 보관까지 끝났으면 체크포인트 제거
          done = !!(res && res.success);
          if (done && res.source === 'firebase') recovered++;
        } catch (e) {
          console.warn('[checkpoint] 복구 저장 실패(다음 실행에 재시도):', e && e.message ? e.message : e);
        } finally {
          state.currentTrainingSession = prev;
        }
      }
      if (done) {
        keepOld = keepOld.filter(function (o) { return o.startTime !== cp.startTime; });
        var curNow = cpRead(CP_KEY);
        if (curNow && curNow.startTime === cp.startTime) localStorage.removeItem(CP_KEY);
        idbRows.forEach(function (r) { if (r.v && r.v.startTime === cp.startTime) idbDel(r.k); });
      }
    }
    cpWrite(CP_OLD_KEY, keepOld);
    if (recovered && typeof window.showToast === 'function') {
      window.showToast('중단된 훈련 기록 ' + recovered + '건을 복구해 저장했습니다');
    }
    return recovered;
  }

  setInterval(function () { try { writeCheckpoint(); } catch (e) {} }, CP_INTERVAL_MS);
  window.addEventListener('pagehide', function () { try { writeCheckpoint(); } catch (e) {} });
  document.addEventListener('visibilitychange', function () { if (document.hidden) { try { writeCheckpoint(); } catch (e) {} } });
  (function () {
    var tries = 0;
    var t = setInterval(async function () {
      tries++;
      var r = -1;
      try { r = await recoverInterruptedSessions(); } catch (e) {}
      // 처리할 것이 없거나(0) 처리 완료(>0)면 종료, 로그인 대기(-1)면 최대 2분 재시도
      if (r >= 0 || tries > 24) clearInterval(t);
    }, 5000);
  })();

  function getCurrentSessionData() {
    return state.currentTrainingSession;
  }

  function calculateSessionStats() {
    const session = state.currentTrainingSession;
    
    // startTime과 endTime으로 시간 계산 (powerData가 없어도 가능)
    const startTime = session.startTime ? new Date(session.startTime) : null;
    const endTime = session.endTime ? new Date(session.endTime) : null;
    
    // powerData가 없으면 startTime의 첫 번째 데이터 시간 사용
    let actualStartTime = startTime;
    if (!actualStartTime && session.powerData && session.powerData.length > 0) {
      const firstPowerData = session.powerData[0];
      if (firstPowerData && firstPowerData.t) {
        actualStartTime = new Date(firstPowerData.t);
      }
    }
    
    const actualEndTime = endTime || new Date();
    const totalMinutes = actualStartTime ? (actualEndTime - actualStartTime) / (1000 * 60) : 0;
    
    // powerData가 없으면 기본값 반환 (하지만 시간은 계산)
    if (!session || !session.powerData || session.powerData.length === 0) {
      console.warn('[calculateSessionStats] powerData가 없습니다. 기본값 반환.');
      return {
        avgPower: 0,
        maxPower: 0,
        avgHR: 0,
        calories: 0,
        achievement: 0,
        totalTime: Math.max(0, Math.round(totalMinutes))
      };
    }

    const powerValues = session.powerData.map(d => d.v).filter(v => v > 0);
    const hrValues = session.hrData?.map(d => d.v).filter(v => v > 0) || [];
    
    const avgPower = powerValues.length ? Math.round(avg(powerValues)) : 0;
    const wattsForMax = session.powerData.map(function (d) { return Number(d.v) || 0; });
    let maxPower = 0;
    if (typeof window.calculateMaxWattsFromPowerStream === 'function' && wattsForMax.length > 0) {
      maxPower = window.calculateMaxWattsFromPowerStream(wattsForMax) || 0;
    } else if (powerValues.length) {
      maxPower = powerValues.length >= 5
        ? (function () {
            var sum = 0;
            var i;
            for (i = 0; i < 5; i++) sum += wattsForMax[i] || 0;
            var maxAvg = sum / 5;
            for (i = 5; i < wattsForMax.length; i++) {
              sum -= wattsForMax[i - 5] || 0;
              sum += wattsForMax[i] || 0;
              var a = sum / 5;
              if (a > maxAvg) maxAvg = a;
            }
            return Math.round(maxAvg);
          })()
        : Math.max.apply(null, powerValues);
    }
    const avgHR = hrValues.length ? Math.round(avg(hrValues)) : 0;
    
    // 칼로리 계산: 훈련화면과 동일한 로직 적용
    // 사이클링 운동 변환 (인체 효율 적용): 1 kJ (Work) ≈ 1 kcal (Burned)
    // powerData의 각 샘플은 1초마다 기록된 파워(W) 값
    // 총 일(Work) = 모든 파워 값의 합 (J = W * s)
    let totalJoules = 0;
    if (session.powerData && session.powerData.length > 0) {
      // 각 샘플은 1초 간격으로 기록되었다고 가정
      // 파워(W) * 시간(s) = 일(J)
      // 1초마다 기록되므로 각 샘플의 파워 값이 곧 1초 동안의 일(J)을 나타냄
      totalJoules = session.powerData.reduce((sum, data) => sum + (data.v || 0), 0);
    }
    
    // 1 kJ = 1000 J이므로, kJ로 변환 후 kcal로 환산
    const totalWorkKJ = totalJoules / 1000; // J → kJ 변환
    const calories = Math.round(totalWorkKJ); // 1 kJ (Work) ≈ 1 kcal (Burned)
    
    // 달성도 계산 (세그먼트별 목표 대비 실제 파워 비율의 평균)
    let totalAchievement = 0;
    if (session.segmentResults?.length) {
      const achievements = session.segmentResults.map(seg => {
        if (seg.targetPower > 0 && seg.actualAvgPower > 0) {
          return Math.min((seg.actualAvgPower / seg.targetPower) * 100, 150); // 최대 150%
        }
        return 0;
      });
      totalAchievement = achievements.length ? Math.round(avg(achievements)) : 0;
    }

    // TSS 계산 (rTSS)
    let tss = 0;
    const wKgSess = (Number(window.currentUser && window.currentUser.weight) > 0)
      ? Number(window.currentUser.weight)
      : (window.STELVIO_RTSS_DEFAULT_WEIGHT_KG || 70);
    if (window.trainingMetrics && window.trainingMetrics.elapsedSec > 0) {
      const elapsedSec = window.trainingMetrics.elapsedSec;
      const np4sum = window.trainingMetrics.np4sum || 0;
      const count = window.trainingMetrics.count || 1;
      
      if (count > 0 && np4sum > 0) {
        const np = Math.pow(np4sum / count, 0.25);
        const userFtp = window.currentUser?.ftp || 200;
        const ap = elapsedSec > 0 && window.trainingMetrics.joules
          ? (window.trainingMetrics.joules / elapsedSec)
          : avgPower;
        if (typeof window.calculateStelvioRevisedTSS === 'function' && userFtp > 0) {
          tss = window.calculateStelvioRevisedTSS(elapsedSec, ap > 0 ? ap : np, np, userFtp, wKgSess);
        } else {
          const IF = userFtp > 0 ? (np / userFtp) : 0;
          tss = (elapsedSec / 3600) * (IF * IF) * 100;
        }
      }
    } else {
      // 대체 계산: 평균 파워 기반
      const userFtp = window.currentUser?.ftp || 200;
      const np = Math.round(avgPower * 1.05); // NP 근사
      const ap = avgPower > 0 ? avgPower : np;
      const totalHours = totalMinutes / 60;
      const durSec = Math.max(0, totalMinutes * 60);
      if (typeof window.calculateStelvioRevisedTSS === 'function' && userFtp > 0 && durSec > 0) {
        tss = window.calculateStelvioRevisedTSS(durSec, ap, np, userFtp, wKgSess);
      } else {
        const IF = userFtp > 0 ? (np / userFtp) : 0;
        tss = totalHours * (IF * IF) * 100;
      }
    }
    tss = Math.max(0, Math.round(tss * 100) / 100);

    console.log('[calculateSessionStats] 계산 결과:', {
      avgPower,
      maxPower,
      avgHR,
      calories,
      achievement: totalAchievement,
      totalTime: Math.round(totalMinutes),
      tss,
      powerDataCount: session.powerData.length,
      hrDataCount: session.hrData?.length || 0
    });

    return {
      avgPower,
      maxPower,
      avgHR,
      calories,
      achievement: totalAchievement,
      totalTime: Math.max(0, Math.round(totalMinutes)),
      tss
    };
  }



   
  // ---------------------------
  // 호환용 래퍼 (기존 코드에서 trainingResults.*로 부를 수 있게)
  // ---------------------------
  const api = {
    // 세션
    startSession,
    endSession,
    appendStreamSample,
    markSegmentStart,
    // 세그먼트 기록
    recordSegmentResult,
    // 저장/조회
    saveTrainingResult,
    getTrainingResults,
    // UI 초기화
    initializeResultScreen,
    // CSV
    exportSessionCsv,
    exportSessionPdf,
    // 새로 추가된 API
    getCurrentSessionData,
    calculateSessionStats,
    recoverInterruptedSessions,
    writeCheckpoint,

    // 별칭(호환)
    save: saveTrainingResult,
    showSummary: function () {
      // 필요 시 요약 모달 구현 지점
      // 현재는 자리표시자
      console.info('[trainingResults.showSummary] 요약 모달은 아직 구현되지 않았습니다.');
    }
  };

  // 전역 네임스페이스
  window.trainingResults = Object.assign(window.trainingResults || {}, api);

})();

//결과 요약 즉시 바인딩용 최소 텍스트 출력

(function attachResultSummaryRenderer(){
  window.renderCurrentSessionSummary = function(){
    console.log('[renderCurrentSessionSummary] 시작');
    
    try {
      // 세션 데이터 가져오기
      const sessionData = window.trainingResults?.getCurrentSessionData?.();
      if (!sessionData) {
        console.warn('[renderCurrentSessionSummary] 세션 데이터를 찾을 수 없습니다.');
        return;
      }

      console.log('[renderCurrentSessionSummary] 세션 데이터:', sessionData);

      // 통계 계산
      const stats = window.trainingResults?.calculateSessionStats?.();
      console.log('[renderCurrentSessionSummary] 계산된 통계:', stats);

      // 결과 화면 엘리먼트들 업데이트
      updateResultElement('finalAchievement', `${stats?.achievement || 0}%`);
      updateResultElement('resultAvgPower', stats?.avgPower || '-');
      updateResultElement('resultMaxPower', stats?.maxPower || '-');
      updateResultElement('resultAvgHR', stats?.avgHR || '-');
      updateResultElement('resultCalories', stats?.calories || '-');
      
      // 마일리지 정보 표시 (주황색톤)
      const tss = stats?.tss || 0;
      
      // 훈련 전 포인트 값 가져오기 (훈련 종료 전 저장된 값)
      const beforePoints = window.beforeTrainingPoints || null;
      const beforeAccPoints = beforePoints ? beforePoints.acc_points : (window.currentUser?.acc_points || 0);
      const beforeRemPoints = beforePoints ? beforePoints.rem_points : (window.currentUser?.rem_points || 0);
      
      // 마일리지 업데이트 결과가 있으면 사용 (서버에서 업데이트된 최종 값)
      const mileageUpdate = window.lastMileageUpdate || null;
      if (mileageUpdate && mileageUpdate.success) {
        // 훈련 후 값 = 훈련 전 값 + TSS (획득 포인트)
        const afterAccPoints = beforeAccPoints + tss;
        const afterRemPoints = beforeRemPoints + tss;
        
        // 서버에서 업데이트된 최종 값 사용 (500 이상일 때 차감된 값)
        updateResultElement('resultAccPoints', Math.round(mileageUpdate.acc_points || afterAccPoints));
        updateResultElement('resultRemPoints', Math.round(mileageUpdate.rem_points || afterRemPoints));
        updateResultElement('resultEarnedPoints', Math.round(tss));
      } else {
        // 마일리지 업데이트가 아직 완료되지 않았거나 실패한 경우: 훈련 전 값 + TSS로 표시
        const afterAccPoints = beforeAccPoints + tss;
        const afterRemPoints = beforeRemPoints + tss;
        updateResultElement('resultAccPoints', Math.round(afterAccPoints));
        updateResultElement('resultRemPoints', Math.round(afterRemPoints));
        updateResultElement('resultEarnedPoints', Math.round(tss));
      }
      
      // 워크아웃 이름 표시
      if (window.currentWorkout?.title) {
        updateResultElement('workoutCompletedName', window.currentWorkout.title);
      }

      // resultSummary 박스가 있으면 업데이트
      const box = document.getElementById('resultSummary');
      if (box) {
        const segN = (sessionData.segmentResults||[]).length;
        box.innerHTML = `
          <div class="result-mini">
            <div>사용자: ${sessionData.userId ?? '-'}</div>
            <div>시작: ${sessionData.startTime ?? '-'}</div>
            <div>종료: ${sessionData.endTime ?? '-'}</div>
            <div>세그먼트 수: ${segN}</div>
            <div>평균 파워: ${stats?.avgPower || 0}W</div>
            <div>최대 파워: ${stats?.maxPower || 0}W</div>
            <div>달성도: ${stats?.achievement || 0}%</div>
          </div>`;
      }

      console.log('[renderCurrentSessionSummary] 결과 화면 업데이트 완료');
      
    } catch (error) {
      console.error('[renderCurrentSessionSummary] 오류:', error);
    }
  };

  function updateResultElement(id, value) {
    const element = document.getElementById(id);
    if (element) {
      element.textContent = value;
      console.log(`[renderCurrentSessionSummary] ${id} 업데이트: ${value}`);
    } else {
      console.warn(`[renderCurrentSessionSummary] 엘리먼트를 찾을 수 없습니다: ${id}`);
    }
  }
})();

document.addEventListener('DOMContentLoaded', () => {
  const shareBtn = document.getElementById('btnShareResult');
  if (shareBtn) {
    shareBtn.addEventListener('click', () => {
      window.trainingResults?.exportSessionPdf?.();
    });
  }

  const exportCsvBtn = document.getElementById('btnExportResultCsv');
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      window.trainingResults?.exportSessionCsv?.();
    });
  }
});

