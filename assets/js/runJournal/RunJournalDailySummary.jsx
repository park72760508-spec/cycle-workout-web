/**
 * RunJournalDailySummary — 선택일 RUN 요약
 */
/* global React */

(function () {
  'use strict';
  if (!window.React) return;

  var R = window.React;
  var useState = R.useState;
  var pr = function () { return window.runJournalPrUtils; };
  var PHOTO_ICON_SRC = 'assets/img/photo.svg';

  function formatDuration(sec) {
    var s = Math.floor(Number(sec) || 0);
    if (s <= 0) return '—';
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    if (h > 0) return h + '시간 ' + m + '분';
    return m + '분 ' + r + '초';
  }

  function mergeDay(logs) {
    if (!logs || !logs.length) return null;
    var totalSec = 0, totalDist = 0, totalTss = 0, sumHr = 0, maxHr = 0, sumElev = 0;
    logs.forEach(function (l) {
      var sec = Number(l.duration_sec != null ? l.duration_sec : l.time) || 0;
      totalSec += sec;
      totalDist += Number(l.distance_km) || 0;
      totalTss += Number(l.tss) || 0;
      sumHr += (Number(l.avg_hr) || 0) * sec;
      if (Number(l.max_hr) > maxHr) maxHr = Number(l.max_hr);
      sumElev += Number(l.elevation_gain) || 0;
    });
    var paceSec = totalDist > 0 && totalSec > 0 ? totalSec / totalDist : null;
    return {
      count: logs.length,
      durationSec: totalSec,
      distanceKm: totalDist,
      tss: Math.round(totalTss * 10) / 10,
      avgHr: totalSec > 0 ? Math.round(sumHr / totalSec) : null,
      maxHr: maxHr || null,
      elevationGain: sumElev > 0 ? sumElev : null,
      paceSec: paceSec,
    };
  }

  function formatDateHeading(dateKey, logs) {
    if (!dateKey) return '';
    var p = dateKey.split('-');
    var base = p[0] + '년 ' + parseInt(p[1], 10) + '월 ' + parseInt(p[2], 10) + '일 요약';
    var strip = window.stripGarminDevice;
    var titles = (logs || []).map(function (l) { return strip ? strip(l.title) : l.title; }).filter(Boolean);
    if (!titles.length) return base;
    return base + ' · ' + titles.join(' · ');
  }

  function mergeLogsForShare(logs, dailyRouteDoc, selectedDate) {
    if (!logs || !logs.length) return null;
    var totalSec = 0;
    var totalDist = 0;
    var sumElev = 0;
    logs.forEach(function (l) {
      totalSec += Number(l.duration_sec != null ? l.duration_sec : l.time) || 0;
      totalDist += Number(l.distance_km) || 0;
      sumElev += Number(l.elevation_gain) || 0;
    });
    var utils = window.stravaPolylineUtils;
    var routeMerged =
      utils && typeof utils.routeProfileFromLogs === 'function'
        ? utils.routeProfileFromLogs(logs, dailyRouteDoc || null)
        : null;
    return {
      date: selectedDate || logs[0].date,
      distance_km: totalDist,
      duration_sec: totalSec,
      elevation_gain: sumElev > 0 ? sumElev : null,
      avg_speed_kmh:
        totalDist > 0 && totalSec > 0
          ? Math.round((totalDist / (totalSec / 3600)) * 10) / 10
          : null,
      title:
        routeMerged && routeMerged.segmentCount > 1
          ? (selectedDate || logs[0].date || '') + ' RUN ' + routeMerged.segmentCount + '회'
          : (logs
              .map(function (l) {
                return l.title;
              })
              .filter(Boolean)
              .join(' · ') || logs[0].title),
      _routeProfileMerged: routeMerged,
      _logsForShare: logs,
      _dailyRouteDoc: dailyRouteDoc || null,
      _shareMode: 'run'
    };
  }

  function RunJournalDailySummary(props) {
    var selectedDate = props.selectedDate;
    var logs = props.logs || [];
    var onShowDetail = props.onShowDetail;
    var dailyRouteDoc = props.dailyRouteDoc || null;
    var CourseMap = window.JournalCourseMapPreview;
    var utils = window.stravaPolylineUtils;
    var summary = mergeDay(logs);

    var _shareBusy = useState(false);
    var shareBusy = _shareBusy[0];
    var setShareBusy = _shareBusy[1];

    if (!selectedDate) {
      return R.createElement('p', { className: 'journal-empty-hint' }, '달력에서 날짜를 선택하세요.');
    }
    if (!summary) {
      return R.createElement('p', { className: 'journal-empty-hint' }, '이 날짜에 RUN 기록이 없습니다.');
    }

    var routeProfile =
      utils && typeof utils.routeProfileFromLogs === 'function'
        ? utils.routeProfileFromLogs(logs, dailyRouteDoc)
        : { hasRoute: false, hasElevation: false, segmentCount: 0, activity_ids: [] };
    var mapKey =
      (selectedDate || '') +
      '-seg' +
      (routeProfile.segmentCount || 0) +
      '-' +
      ((routeProfile.activity_ids || []).join(',') || 'none');
    var paceLabel = summary.paceSec != null ? pr().formatPaceFromSpeed(1000 / summary.paceSec) : '—';

    var canShareTransparent =
      routeProfile.hasRoute &&
      window.journalTransparentShare &&
      (window.journalTransparentShare.openShareComposer ||
        window.journalTransparentShare.exportTransparentSharePng);
    /* mergeLogsForShare(폴리라인 재디코딩 포함)는 공유 버튼 클릭 시에만 필요 — 매 렌더마다 미리
       계산하지 않고 onClick에서 지연 계산한다(불필요한 재디코딩으로 인한 발열 방지) */

    return R.createElement('div', {
      className: 'card journal-daily-summary journal-daily-summary--with-route'
    },
      (window.garminAttribution && window.garminAttribution(logs)) ? R.createElement('div', { className: 'garmin-attribution' }, window.garminAttribution(logs)) : null,
      R.createElement('div', { className: 'journal-daily-summary-header' },
        R.createElement('h3', { className: 'journal-daily-summary-title' }, formatDateHeading(selectedDate, logs)),
        R.createElement('button', {
          type: 'button',
          className:
            'journal-daily-summary-photo-btn' + (canShareTransparent ? '' : ' is-disabled'),
          disabled: !canShareTransparent || shareBusy,
          'aria-label': canShareTransparent
            ? '투명 이미지 만들기'
            : '코스 지도 없음 — 투명 이미지 만들기 불가',
          onClick: function () {
            if (!canShareTransparent || shareBusy) return;
            var shareLog = mergeLogsForShare(logs, dailyRouteDoc, selectedDate);
            if (!shareLog) return;
            setShareBusy(true);
            var shareApi = window.journalTransparentShare;
            var p =
              shareApi && typeof shareApi.openShareComposer === 'function'
                ? shareApi.openShareComposer(shareLog, {
                    logs: logs,
                    dailyRouteDoc: dailyRouteDoc,
                    shareMode: 'run'
                  })
                : shareApi.exportTransparentSharePng(shareLog, {
                    logs: logs,
                    dailyRouteDoc: dailyRouteDoc,
                    shareMode: 'run'
                  });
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
          R.createElement('img', {
            src: PHOTO_ICON_SRC,
            alt: '',
            className: 'journal-daily-summary-photo-icon',
            draggable: false,
            'aria-hidden': true
          })
        )
      ),
      CourseMap && routeProfile.hasRoute
        ? R.createElement(CourseMap, {
            key: mapKey,
            logs: logs,
            dailyRouteDoc: dailyRouteDoc,
            routeProfile: routeProfile,
            dateKey: selectedDate,
            mapHeight: 200,
            className: 'journal-daily-summary-course-map'
          })
        : R.createElement('p', { className: 'journal-course-preview-empty' },
            '코스 지도 없음 — Strava RUN 로그 동기화 후 달력을 새로고침하세요.'
          ),
      R.createElement('div', { className: 'journal-daily-summary-grid' },
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, '거리'),
          R.createElement('span', { className: 'journal-summary-value' },
            summary.distanceKm > 0 ? (Math.round(summary.distanceKm * 100) / 100) + ' km' : '—')
        ),
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, '시간'),
          R.createElement('span', { className: 'journal-summary-value' }, formatDuration(summary.durationSec))
        ),
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, '평균 페이스'),
          R.createElement('span', { className: 'journal-summary-value' }, paceLabel)
        ),
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, '평균 심박'),
          R.createElement('span', { className: 'journal-summary-value' },
            summary.avgHr != null && summary.avgHr > 0 ? summary.avgHr + ' bpm' : '—')
        ),
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, 'TSS'),
          R.createElement('span', { className: 'journal-summary-value' },
            summary.tss != null && summary.tss > 0 ? summary.tss : '—')
        ),
        R.createElement('div', { className: 'journal-summary-item' },
          R.createElement('span', { className: 'journal-summary-label' }, '고도 상승'),
          R.createElement('span', { className: 'journal-summary-value' },
            summary.elevationGain != null && summary.elevationGain > 0
              ? Math.round(summary.elevationGain) + ' m'
              : '—')
        )
      ),
      R.createElement('div', { className: 'journal-daily-summary-actions' },
        R.createElement('button', {
          type: 'button',
          className: 'stelvio-ranking-board-entry-btn',
          onClick: onShowDetail
        }, '상세 기록 보기')
      )
    );
  }

  window.RunJournalDailySummary = RunJournalDailySummary;
})();
