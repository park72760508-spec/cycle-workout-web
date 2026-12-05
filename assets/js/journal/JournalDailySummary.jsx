/**
 * JournalDailySummary - 선택된 날짜의 핵심 지표 요약 카드
 * 모달 대신 달력 하단에 인라인 표시, "상세 기록 보기" → Bottom Sheet 트리거
 */
/* global React */

(function() {
  'use strict';

  if (!window.React) {
    console.warn('[JournalDailySummary] React not loaded');
    return;
  }

  var ReactObj = window.React;
  var useState = ReactObj.useState;
  var PHOTO_ICON_SRC = 'assets/img/photo.svg';

  function formatDuration(sec) {
    if (sec == null || sec === '' || Number.isNaN(Number(sec))) return '-';
    var s = Math.floor(Number(sec));
    var m = Math.floor(s / 60);
    var h = Math.floor(m / 60);
    s = s % 60;
    m = m % 60;
    if (h > 0) return h + '시간 ' + m + '분';
    return m + '분 ' + s + '초';
  }

  function avgSpeedKmhFromDistanceTime(distanceKm, durationSec) {
    var d = Number(distanceKm) || 0;
    var t = Number(durationSec) || 0;
    if (d <= 0 || t <= 0) return null;
    return Math.round((d / (t / 3600)) * 100) / 100;
  }

  /*
   * IF(강도 지수) 산정(2026-10-26): 저장값 → 정규화 파워(NP)÷FTP → TSS·시간 역산(TSS = 시간(초)×IF²÷36).
   * 하루 여러 건은 시간 가중(√(Σ IF²×시간 ÷ Σ 시간)) — TSS 합산과 같은 기준.
   */
  function journalLogDurationSec(l) {
    return Number(l.duration_sec != null ? l.duration_sec : (l.time != null ? l.time : l.duration)) || 0;
  }
  function journalResolveIf(l, ftpFallback) {
    if (!l) return null;
    var v = Number(l.if != null ? l.if : l.intensity_factor);
    if (v > 0 && v < 3) return v;
    var np = Number(l.weighted_watts || l.avg_watts || 0);
    var ftp = Number(l.ftp_at_time || ftpFallback || 0);
    if (np > 0 && ftp > 0) {
      var r = np / ftp;
      if (r > 0 && r < 3) return Math.round(r * 100) / 100;
    }
    var tss = Number(l.tss || 0), sec = journalLogDurationSec(l);
    if (tss > 0 && sec > 0) {
      var r2 = Math.sqrt((36 * tss) / sec);
      if (r2 > 0 && r2 < 3) return Math.round(r2 * 100) / 100;
    }
    return null;
  }
  function journalCombinedIf(logs, ftpFallback) {
    var num = 0, den = 0;
    (logs || []).forEach(function (l) {
      var v = journalResolveIf(l, ftpFallback), s = journalLogDurationSec(l);
      if (v > 0 && s > 0) { num += v * v * s; den += s; }
    });
    return den > 0 ? Math.round(Math.sqrt(num / den) * 100) / 100 : null;
  }
  function journalUserFtp() {
    try {
      var cu = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null');
      return cu ? Number(cu.ftp || 0) : 0;
    } catch (e) { return 0; }
  }
  function mergeLogsForSummary(logs, userProfile) {
    if (!logs || logs.length === 0) return null;
    if (logs.length === 1) {
      var log = logs[0];
      var sec = Number(log.duration_sec != null ? log.duration_sec : (log.time != null ? log.time : log.duration)) || 0;
      var dist = log.distance_km != null ? Number(log.distance_km) : 0;
      var speedStored = log.avg_speed_kmh != null ? Number(log.avg_speed_kmh) : null;
      var speed = speedStored != null && speedStored > 0 ? speedStored : avgSpeedKmhFromDistanceTime(dist, sec);
      var elev = log.elevation_gain != null ? Number(log.elevation_gain) : null;
      var cad = log.avg_cadence != null ? Number(log.avg_cadence) : null;
      return {
        distance: dist,
        durationSec: sec,
        tss: getEffectiveTss(log, userProfile),
        if: journalResolveIf(log, (userProfile && userProfile.ftp) || journalUserFtp()),
        kj: log.kilojoules != null ? Number(log.kilojoules) : 0,
        avgWatts: log.avg_watts != null ? Number(log.avg_watts) : null,
        np: log.weighted_watts != null ? Number(log.weighted_watts) : (log.avg_watts != null ? Number(log.avg_watts) : null),
        avgHr: log.avg_hr != null ? Number(log.avg_hr) : null,
        maxHr: log.max_hr != null ? Number(log.max_hr) : null,
        avgSpeedKmh: speed,
        avgCadence: cad != null && cad > 0 ? cad : null,
        elevationGain: elev != null && elev > 0 ? elev : null
      };
    }
    var totalSec = 0, totalTSS = 0, totalDist = 0, totalKj = 0;
    var sumNpSec = 0, sumApSec = 0, sumHrSec = 0;
    var sumCadSec = 0, cadDur = 0;
    var sumElev = 0;
    var maxHr = 0;
    for (var i = 0; i < logs.length; i++) {
      var l = logs[i];
      var s = Number(l.duration_sec != null ? l.duration_sec : (l.time != null ? l.time : l.duration)) || 0;
      totalSec += s;
      totalTSS += getEffectiveTss(l, userProfile);
      totalDist += Number(l.distance_km || 0);
      totalKj += Number(l.kilojoules || 0);
      sumElev += Number(l.elevation_gain || 0);
      var np = l.weighted_watts != null ? Number(l.weighted_watts) : (l.avg_watts != null ? Number(l.avg_watts) : 0);
      var ap = l.avg_watts != null ? Number(l.avg_watts) : 0;
      var hr = l.avg_hr != null ? Number(l.avg_hr) : 0;
      sumNpSec += np * s;
      sumApSec += ap * s;
      sumHrSec += hr * s;
      var c = l.avg_cadence != null ? Number(l.avg_cadence) : 0;
      if (c > 0 && s > 0) {
        sumCadSec += c * s;
        cadDur += s;
      }
      if (l.max_hr != null && Number(l.max_hr) > maxHr) maxHr = Number(l.max_hr);
    }
    return {
      distance: totalDist,
      durationSec: totalSec,
      tss: totalTSS,
      if: journalCombinedIf(logs, (userProfile && userProfile.ftp) || journalUserFtp()),
      kj: totalKj,
      avgWatts: totalSec > 0 ? sumApSec / totalSec : null,
      np: totalSec > 0 ? sumNpSec / totalSec : null,
      avgHr: totalSec > 0 ? sumHrSec / totalSec : null,
      maxHr: maxHr || null,
      avgSpeedKmh: avgSpeedKmhFromDistanceTime(totalDist, totalSec),
      avgCadence: cadDur > 0 ? sumCadSec / cadDur : null,
      elevationGain: sumElev > 0 ? sumElev : null
    };
  }

  /**
   * 저장된 TSS가 유효 범위(0 < tss <= 500)면 그대로 사용.
   * 구버전 계산 버그로 인해 500 초과 값이 저장된 경우 calculateStelvioRevisedTSS로 재계산.
   * 재계산 불가 시 _saniTss(< 1200)로 폴백.
   */
  function getEffectiveTss(log, userProfile) {
    var rawTss = log.tss != null ? Number(log.tss) : 0;
    if (rawTss > 0 && rawTss <= 500) return rawTss;

    // 500 초과: 구버전 버그값 → calculateStelvioRevisedTSS로 재계산 시도
    if (typeof window.calculateStelvioRevisedTSS === 'function') {
      var prof = userProfile;
      if (!prof) {
        var cu = window.currentUser || (function() {
          try { return JSON.parse(localStorage.getItem('currentUser') || 'null'); } catch(e) { return null; }
        })();
        if (cu) prof = { ftp: Number(cu.ftp || 0), weight: Number(cu.weight || cu.weightKg || 0) };
      }
      var ftp    = prof ? Number(prof.ftp    || 0) : 0;
      var weight = prof ? Number(prof.weight || 0) : 0;
      var sec    = Number(log.duration_sec != null ? log.duration_sec : (log.time != null ? log.time : log.duration)) || 0;
      var ap     = Number(log.avg_watts    || 0);
      var np     = Number(log.weighted_watts || log.avg_watts || 0);
      if (ftp > 0 && weight > 0 && sec > 0 && ap > 0) {
        return window.calculateStelvioRevisedTSS(sec, ap, np, ftp, weight);
      }
    }

    // 재계산 불가: 월간 로직(_saniTss)과 동일하게 0 < tss < 1200 범위만 허용
    return (rawTss > 0 && rawTss < 1200) ? rawTss : 0;
  }

  function formatDateKey(key) {
    if (!key || key.length < 10) return key;
    var parts = key.split('-');
    if (parts.length >= 3) return parts[0] + '년 ' + parseInt(parts[1], 10) + '월 ' + parseInt(parts[2], 10) + '일';
    return key;
  }

  function logSortKeyForTitle(log) {
    if (!log) return 0;
    var t = log.start_time || log.start_date_local || log.start_date;
    if (t) {
      var ms = Date.parse(String(t));
      if (!isNaN(ms)) return ms;
    }
    var aid = Number(log.activity_id || 0);
    return isFinite(aid) ? aid : 0;
  }

  /** Strava 활동 title — 시작 시각 순, 중복 제거 후 " · " 연결 */
  function stravaRideTitlesFromLogs(logs) {
    if (!logs || !logs.length) return '';
    var sorted = logs.slice().sort(function (a, b) {
      return logSortKeyForTitle(a) - logSortKeyForTitle(b);
    });
    var seen = {};
    var parts = [];
    var i, title;
    for (i = 0; i < sorted.length; i++) {
      title = sorted[i].title != null ? String(sorted[i].title).trim() : '';
      if (!title || seen[title]) continue;
      seen[title] = true;
      parts.push(title);
    }
    return parts.join(' · ');
  }

  function formatDailySummaryHeading(selectedDate, logs) {
    var base = formatDateKey(selectedDate) + ' 요약';
    var strip = window.stripGarminDevice;
    var titles = stravaRideTitlesFromLogs(strip ? (logs || []).map(function (l) {
      return Object.assign({}, l, { title: strip(l.title) });
    }) : logs);
    return titles ? base + ' · ' + titles : base;
  }

  function mergeLogsForShare(logs, dailyRouteDoc, selectedDate, userProfile) {
    if (!logs || !logs.length) return null;
    var totalSec = 0;
    var totalDist = 0;
    var sumElev = 0;
    var sumApSec = 0;
    var sumHrSec = 0;
    var totalTss = 0;
    var i;
    for (i = 0; i < logs.length; i++) {
      var l = logs[i];
      var s = Number(l.duration_sec != null ? l.duration_sec : (l.time != null ? l.time : l.duration)) || 0;
      totalSec += s;
      totalDist += Number(l.distance_km || 0);
      sumElev += Number(l.elevation_gain || 0);
      sumApSec += (Number(l.avg_watts) || 0) * s;
      sumHrSec += (Number(l.avg_hr) || 0) * s;
      totalTss += getEffectiveTss(l, userProfile);
    }
    var utils = window.stravaPolylineUtils;
    var routeMerged =
      utils && typeof utils.routeProfileFromLogs === 'function'
        ? utils.routeProfileFromLogs(logs, dailyRouteDoc || null)
        : null;
    var graphUtils = window.journalWorkoutGraphUtils;
    var logsExpanded =
      graphUtils && typeof graphUtils.expandLogsWithStelvioCompanions === 'function'
        ? graphUtils.expandLogsWithStelvioCompanions(logs)
        : logs;
    var workoutId =
      graphUtils && typeof graphUtils.resolveWorkoutIdFromLogs === 'function'
        ? graphUtils.resolveWorkoutIdFromLogs(null, logsExpanded)
        : '';
    var hasRoute = !!(routeMerged && routeMerged.hasRoute);
    return {
      date: selectedDate || logs[0].date,
      distance_km: totalDist,
      duration_sec: totalSec,
      elevation_gain: sumElev > 0 ? sumElev : null,
      avg_speed_kmh: avgSpeedKmhFromDistanceTime(totalDist, totalSec),
      avg_watts: totalSec > 0 ? sumApSec / totalSec : null,
      avg_hr: totalSec > 0 ? sumHrSec / totalSec : null,
      tss: totalTss > 0 ? totalTss : null,
      title:
        routeMerged && routeMerged.segmentCount > 1
          ? (selectedDate || logs[0].date || '') + ' 라이딩 ' + routeMerged.segmentCount + '회'
          : stravaRideTitlesFromLogs(logs) || logs[0].title,
      _routeProfileMerged: routeMerged,
      _logsForShare: logs,
      _dailyRouteDoc: dailyRouteDoc || null,
      _shareWorkoutId: workoutId || null,
      _shareVisualKind: hasRoute ? 'route' : workoutId ? 'workout' : 'route'
    };
  }

  function JournalDailySummary(props) {
    var selectedDate = props.selectedDate;
    var logs = props.logs || [];
    var onShowDetail = props.onShowDetail;
    var userProfile = props.userProfile || null;

    var _shareBusy = useState(false);
    var shareBusy = _shareBusy[0];
    var setShareBusy = _shareBusy[1];

    if (!selectedDate || logs.length === 0) {
      return null;
    }

    var summary = mergeLogsForSummary(logs, userProfile);

    var CourseMap = window.JournalCourseMapPreview;
    var WorkoutGraph = window.JournalWorkoutGraphPreview;
    var graphUtils = window.journalWorkoutGraphUtils;
    var utils = window.stravaPolylineUtils;
    var dailyRouteDoc = props.dailyRouteDoc || null;
    var routeProfile =
      utils && typeof utils.routeProfileFromLogs === 'function'
        ? utils.routeProfileFromLogs(logs, dailyRouteDoc)
        : { hasRoute: false, hasElevation: false, segmentCount: 0 };
    var logsExpanded =
      graphUtils && typeof graphUtils.expandLogsWithStelvioCompanions === 'function'
        ? graphUtils.expandLogsWithStelvioCompanions(logs || [])
        : logs || [];
    var workoutId =
      graphUtils && typeof graphUtils.resolveWorkoutIdFromLogs === 'function'
        ? graphUtils.resolveWorkoutIdFromLogs(null, logsExpanded)
        : '';
    var showWorkoutGraph = !routeProfile.hasRoute && !!workoutId && WorkoutGraph;
    var actualPowerLog =
      graphUtils && typeof graphUtils.resolveStelvioLogWithActualPower === 'function'
        ? graphUtils.resolveStelvioLogWithActualPower(null, logsExpanded)
        : null;
    var raceSeriesDay = !routeProfile.hasRoute && !workoutId && typeof window.resolveRaceSpeedSeries === 'function'
      ? window.resolveRaceSpeedSeries(null, logs)
      : null;
    var mapKey =
      (selectedDate || '') +
      '-seg' +
      (routeProfile.segmentCount || 0) +
      '-' +
      ((routeProfile.activity_ids || []).join(',') || 'none');

    var canShareTransparent =
      (routeProfile.hasRoute || showWorkoutGraph) &&
      window.journalTransparentShare &&
      (window.journalTransparentShare.openShareComposer ||
        window.journalTransparentShare.exportTransparentSharePng);
    /* mergeLogsForShare(폴리라인 디코딩 포함)는 공유 버튼 클릭 시에만 필요 — 매 렌더마다 미리
       계산하지 않고 onClick에서 지연 계산한다(불필요한 재디코딩으로 인한 발열 방지) */

    return React.createElement('div', {
      className:
        'card journal-daily-summary journal-daily-summary--with-route' +
        (showWorkoutGraph ? ' journal-daily-summary--with-workout-graph' : '')
    },
      (window.garminAttribution && window.garminAttribution(logs)) ? React.createElement('div', { className: 'garmin-attribution' }, window.garminAttribution(logs)) : null,
      React.createElement('div', { className: 'journal-daily-summary-header' },
        React.createElement('h3', { className: 'journal-daily-summary-title' },
          formatDailySummaryHeading(selectedDate, logs)
        ),
        React.createElement('button', {
          type: 'button',
          className:
            'journal-daily-summary-photo-btn' + (canShareTransparent ? '' : ' is-disabled'),
          disabled: !canShareTransparent || shareBusy,
          'aria-label': canShareTransparent
            ? '투명 이미지 만들기'
            : '코스 지도·워크아웃 그래프 없음 — 투명 이미지 만들기 불가',
          onClick: function () {
            if (!canShareTransparent || shareBusy) return;
            var shareLog = mergeLogsForShare(logs, dailyRouteDoc, selectedDate, userProfile);
            if (!shareLog) return;
            setShareBusy(true);
            var shareApi = window.journalTransparentShare;
            var shareOpts = {
              logs: logs,
              dailyRouteDoc: dailyRouteDoc,
              workoutId: showWorkoutGraph ? workoutId : '',
              shareVisualKind: showWorkoutGraph ? 'workout' : 'route'
            };
            var p =
              shareApi && typeof shareApi.openShareComposer === 'function'
                ? shareApi.openShareComposer(shareLog, shareOpts)
                : shareApi.exportTransparentSharePng(shareLog, shareOpts);
            Promise.resolve(p)
              .catch(function (e) {
                if (e && e.name === 'AbortError') return;
                var msg = e && e.message ? e.message : '저장 실패';
                if (typeof window.showToast === 'function') window.showToast(msg, 'error');
                else if (typeof alert === 'function') alert(msg);
              })
              .finally(function () {
                setShareBusy(false);
              });
          }
        },
          React.createElement('img', {
            src: PHOTO_ICON_SRC,
            alt: '',
            className: 'journal-daily-summary-photo-icon',
            draggable: false,
            'aria-hidden': true
          })
        )
      ),
      CourseMap && routeProfile.hasRoute
        ? React.createElement(CourseMap, {
            key: mapKey,
            logs: logs,
            dailyRouteDoc: dailyRouteDoc,
            routeProfile: routeProfile,
            dateKey: selectedDate,
            mapHeight: 200,
            className: 'journal-daily-summary-course-map'
          })
        : (!showWorkoutGraph && raceSeriesDay && window.JournalRaceSpeedGraph)
          ? React.createElement(window.JournalRaceSpeedGraph, { key: 'race-' + (selectedDate || ''), series: raceSeriesDay })
        : showWorkoutGraph
          ? React.createElement(WorkoutGraph, {
              key: 'wo-' + workoutId + '-' + (selectedDate || ''),
              workoutId: workoutId,
              maxHeight: 200,
              className: 'journal-daily-summary-workout-graph',
              actualSegmentAvgWatts: actualPowerLog ? actualPowerLog.segment_avg_watts : null,
              actualFtp: actualPowerLog ? actualPowerLog.ftp_at_time : null,
              stravaFallbackId: !actualPowerLog && graphUtils && typeof graphUtils.resolveStravaFallbackActivityId === 'function' ? graphUtils.resolveStravaFallbackActivityId(null, logsExpanded) : ''
            })
          : React.createElement('p', { className: 'journal-course-preview-empty' },
              '코스 지도 없음 — Strava 「MMP 포함」 동기화 후 달력을 새로고침하세요.'
            ),
      React.createElement('div', { className: 'journal-daily-summary-grid' },
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '거리'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.distance != null && summary.distance > 0 ? summary.distance.toFixed(1) + ' km' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '시간'),
          React.createElement('span', { className: 'journal-summary-value' }, formatDuration(summary.durationSec))
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '평균 속도'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.avgSpeedKmh != null && summary.avgSpeedKmh > 0 ? summary.avgSpeedKmh.toFixed(1) + ' km/h' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '평균 케이던스'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.avgCadence != null && summary.avgCadence > 0 ? Math.round(summary.avgCadence) + ' rpm' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item journal-summary-item-full' },
          React.createElement('span', { className: 'journal-summary-label' }, '상승고도'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.elevationGain != null && summary.elevationGain > 0 ? Math.round(summary.elevationGain) + ' m' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '평균 파워'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.avgWatts != null && summary.avgWatts > 0 ? Math.round(summary.avgWatts) + ' W' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, '평균 심박'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.avgHr != null && summary.avgHr > 0 ? Math.round(summary.avgHr) + ' bpm' : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, 'TSS'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.tss != null && summary.tss > 0 ? Math.round(summary.tss) : '-')
        ),
        React.createElement('div', { className: 'journal-summary-item' },
          React.createElement('span', { className: 'journal-summary-label' }, 'IF'),
          React.createElement('span', { className: 'journal-summary-value' }, summary.if != null && summary.if > 0 ? summary.if.toFixed(2) : '-')
        )
      ),
      React.createElement('div', { className: 'journal-daily-summary-actions' },
        React.createElement('button', {
          type: 'button',
          className: 'stelvio-ranking-board-entry-btn',
          onClick: onShowDetail,
          'aria-label': '상세 기록 보기'
        }, '상세 기록 보기')
      )
    );
  }

  window.JournalDailySummary = JournalDailySummary;
})();
