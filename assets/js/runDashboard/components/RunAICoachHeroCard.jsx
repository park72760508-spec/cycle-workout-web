/**
 * RunAICoachHeroCard - AI 컨디션 분석 Hero 섹션
 * Strava/Garmin 수준의 프리미엄 디자인
 * - 점수 구간별 색상 Circular Progress
 * - 인용구 스타일 코멘트 박스
 * - Primary CTA 버튼
 */
/* global React, window */

(function() {
  'use strict';

  if (!window.React) {
    console.warn('[RunAICoachHeroCard] React not loaded');
    return;
  }

  var React = window.React;

  function getScoreColor(score) {
    if (score >= 85) return { fill: '#059669', bg: 'rgba(5, 150, 105, 0.12)', label: '최상' };
    if (score >= 75) return { fill: '#0891b2', bg: 'rgba(8, 145, 178, 0.12)', label: '양호' };
    if (score >= 65) return { fill: '#3b82f6', bg: 'rgba(59, 130, 246, 0.12)', label: '보통' };
    if (score >= 50) return { fill: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', label: '주의' };
    return { fill: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)', label: '회복 필요' };
  }

  function HeroCircularProgress(props) {
    var value = Math.min(100, Math.max(0, Number(props.value) || 0));
    var size = props.size || 140;
    var strokeWidth = props.strokeWidth || 10;
    var colors = getScoreColor(value);
    var radius = (size - strokeWidth) / 2;
    var circumference = 2 * Math.PI * radius;
    var offset = circumference - (value / 100) * circumference;

    return React.createElement(
      'div',
      { className: 'relative inline-flex items-center justify-center', style: { width: size, height: size } },
      React.createElement(
        'svg',
        { width: size, height: size, className: 'transform -rotate-90', style: { filter: 'drop-shadow(0 2px 8px rgba(0,0,0,0.06))' } },
        React.createElement('circle', {
          cx: size / 2,
          cy: size / 2,
          r: radius,
          stroke: '#e5e7eb',
          strokeWidth: strokeWidth,
          fill: 'none'
        }),
        React.createElement('circle', {
          cx: size / 2,
          cy: size / 2,
          r: radius,
          stroke: colors.fill,
          strokeWidth: strokeWidth,
          fill: 'none',
          strokeDasharray: circumference,
          strokeDashoffset: offset,
          strokeLinecap: 'round',
          className: 'transition-all duration-700 ease-out'
        })
      ),
      React.createElement(
        'div',
        { className: 'absolute inset-0 flex items-center justify-center flex-col' },
        React.createElement('span', {
          className: 'font-bold tabular-nums',
          style: { fontSize: size * 0.28, color: colors.fill, lineHeight: 1, letterSpacing: '-0.02em' }
        }, Math.round(value)),
        React.createElement('span', {
          className: 'text-xs font-medium mt-0.5',
          style: { color: colors.fill, opacity: 0.9 }
        }, colors.label)
      )
    );
  }

  function RunAICoachHeroCard(props) {
    var p = props || {};
    var coachData = p.coachData;
    var aiLoading = p.aiLoading;
    var streamingComment = p.streamingComment;
    var setRunConditionAnalysis = p.setRunConditionAnalysis;
    var setRetryCoach = p.setRetryCoach;
    var userProfile = p.userProfile || {};
    var stats = p.stats || {};
    var CircularProgress = p.CircularProgress;

    var vo2Display = (coachData && coachData.vo2max_estimate != null && coachData.vo2max_estimate > 0)
      ? coachData.vo2max_estimate
      : (stats.vo2maxEstimate != null && stats.vo2maxEstimate > 0 ? stats.vo2maxEstimate : null);

    var ai = window.stelvioAI;
    var engine = ai ? ai.get() : 'gemini';
    var engineState = React.useState(0); // 엔진 전환 시 다시 그리기

    function rerun() {
      try {
        var uid = String(userProfile.id || '');
        if (uid && typeof window.clearRunDashboardCoachCacheForUser === 'function') window.clearRunDashboardCoachCacheForUser(uid);
      } catch (e2) {}
      if (typeof setRetryCoach === 'function') setRetryCoach(function(prev) { return (prev || 0) + 1; });
      if (typeof setRunConditionAnalysis === 'function') setRunConditionAnalysis(true);
    }
    function engineSwitch(resultEngine) {
      return ai ? React.createElement(ai.Switch, {
        onChange: function() { engineState[1](function(n) { return n + 1; }); },
        resultEngine: resultEngine,
        onRerun: resultEngine ? rerun : null
      }) : null;
    }

    if (aiLoading) {
      return React.createElement(
        'div',
        { className: 'rounded-2xl p-8 shadow-lg border border-gray-100 overflow-hidden', style: { background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfeff 50%, #f0f9ff 100%)' } },
        React.createElement('div', { className: 'text-center py-10' },
          React.createElement('div', {
            className: 'w-20 h-20 mx-auto mb-4 rounded-full border-4 border-emerald-200 border-t-emerald-500 animate-spin'
          }),
          React.createElement('div', { className: 'text-base font-semibold text-gray-700' }, 'AI가 컨디션을 분석하고 있습니다'),
          React.createElement('div', { className: 'text-sm text-gray-500 mt-1' }, engine === 'claude' ? 'Claude 심층 분석은 1~3분 걸릴 수 있습니다' : '잠시만 기다려 주세요...'),
          vo2Display != null && React.createElement('div', { className: 'text-xs text-gray-500 mt-4' },
            'VO₂max 추정: ',
            React.createElement('span', { className: 'font-semibold text-gray-700 tabular-nums' }, vo2Display),
            React.createElement('span', { className: 'text-gray-400 ml-0.5' }, ' ml/kg/min')
          )
        )
      );
    }

    if (!coachData) {
      return React.createElement(
        'div',
        { className: 'rounded-2xl p-8 shadow-lg border border-gray-100', style: { background: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)' } },
        React.createElement('div', { className: 'text-center py-6' },
          React.createElement('div', { className: 'text-5xl mb-4' }, '🧠'),
          React.createElement('div', { className: 'text-lg font-semibold text-gray-800 mb-2' }, '컨디션 분석하기'),
          React.createElement('p', { className: 'text-sm text-gray-500 mb-6 max-w-xs mx-auto' }, '훈련 데이터를 분석해 오늘의 추천 워크아웃을 알려드립니다'),
          engineSwitch(),
          React.createElement('div', { className: 'flex justify-center' },
            React.createElement('button', {
              type: 'button',
              onClick: function(e) {
                if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof setRunConditionAnalysis === 'function') setRunConditionAnalysis(true);
              },
              className: 'stelvio-ranking-board-entry-btn'
            }, '컨디션 분석 하기')
          )
        )
      );
    }

    var score = Number(coachData.condition_score) || 50;
    var colors = getScoreColor(score);
    var commentText = streamingComment || coachData.coach_comment || '';
    var workoutType = coachData.recommended_workout || 'Recovery Jog (Z1)';
    if (typeof window.pickDeterministicRunRecommendedWorkout === 'function') {
      workoutType = window.pickDeterministicRunRecommendedWorkout({
        category: coachData.workout_category,
        primaryZone: coachData.training_zone,
        hexagonOverride: coachData.hexagon_override,
        recommendedWorkout: workoutType
      });
    }
    var isQuotaInfo =
      coachData.gemini_quota_exceeded === true || coachData.analysis_source === 'deterministic_quota';
    var hasError = !!(coachData.error_reason) && !isQuotaInfo;

    var CircularEl = CircularProgress && typeof CircularProgress === 'function'
      ? React.createElement(CircularProgress, { value: score, size: 140, strokeWidth: 10 })
      : React.createElement(HeroCircularProgress, { value: score, size: 140, strokeWidth: 10 });

    var ftpCardTone = {
      gradient: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
      shadow: '0 4px 16px rgba(102, 126, 234, 0.25), 0 1px 3px rgba(0,0,0,0.04)',
      border: '1px solid rgba(102, 126, 234, 0.2)',
      accentBg: 'rgba(102, 126, 234, 0.08)'
    };

    return React.createElement(
      'div',
      {
        className: 'rounded-2xl overflow-hidden shadow-lg border',
        style: {
          background: 'linear-gradient(160deg, ' + ftpCardTone.accentBg + ' 0%, rgba(255,255,255,0.98) 45%)',
          borderColor: ftpCardTone.border,
          boxShadow: ftpCardTone.shadow
        }
      },
      React.createElement('div', { className: 'p-6 sm:p-8' },
        engineSwitch(coachData.analysis_engine || 'gemini'),
        React.createElement('div', { className: 'flex flex-col items-center' },
          React.createElement('div', { className: 'mb-6' }, CircularEl),
          React.createElement('div', { className: 'text-center mb-1' },
            React.createElement('button', {
              type: 'button',
              title: '클릭하여 AI 컨디션 분석 다시 실행',
              onClick: function(e) {
                // 버블링 차단: PC 브라우저에서 상위 SPA 화면 전환 로직이 트리거되는 것 방지
                if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                try {
                  var uid = String((userProfile && userProfile.id) || '');
                  if (uid && typeof window.clearRunDashboardCoachCacheForUser === 'function') {
                    window.clearRunDashboardCoachCacheForUser(uid);
                  }
                } catch (e2) {}
                if (typeof setRetryCoach === 'function') setRetryCoach(function(prev) { return (prev || 0) + 1; });
                if (typeof setRunConditionAnalysis === 'function') setRunConditionAnalysis(true);
              },
              className: 'inline-flex items-center gap-1.5 text-sm font-semibold px-3 py-1 rounded-full border-none cursor-pointer transition-opacity hover:opacity-70 active:scale-95',
              style: { backgroundColor: colors.bg, color: colors.fill }
            },
              coachData.training_status || '기초 강화',
              React.createElement('svg', {
                xmlns: 'http://www.w3.org/2000/svg',
                viewBox: '0 0 16 16',
                fill: 'currentColor',
                style: { width: 11, height: 11, opacity: 0.7, flexShrink: 0 }
              },
                React.createElement('path', {
                  fillRule: 'evenodd',
                  d: 'M13.836 2.477a.75.75 0 0 1 .75.75v3.182a.75.75 0 0 1-.75.75h-3.182a.75.75 0 0 1 0-1.5h1.37l-.84-.841a4.5 4.5 0 0 0-7.08 1.01.75.75 0 0 1-1.3-.75 6 6 0 0 1 9.44-1.348l.842.841V3.227a.75.75 0 0 1 .75-.75Zm-.911 7.5A.75.75 0 0 1 13.199 11a6 6 0 0 1-9.44 1.348l-.842-.841v1.175a.75.75 0 0 1-1.5 0V9.5a.75.75 0 0 1 .75-.75h3.182a.75.75 0 0 1 0 1.5H4.013l.841.841a4.5 4.5 0 0 0 7.08-1.011.75.75 0 0 1 1.39.897Z',
                  clipRule: 'evenodd'
                })
              )
            )
          ),
          (vo2Display != null && vo2Display > 0) && React.createElement('div', { className: 'text-xs text-gray-500 mb-6' },
            'VO₂max 추정: ',
            React.createElement('span', { className: 'font-semibold text-gray-700 tabular-nums' }, vo2Display),
            React.createElement('span', { className: 'text-gray-400 ml-0.5' }, ' ml/kg/min')
          )
        ),
        React.createElement(
          'div',
          {
            className: 'relative rounded-2xl p-5 mb-6',
            style: {
              background: 'rgba(248, 250, 252, 0.9)',
              borderLeft: '4px solid #667eea',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.6)'
            }
          },
          React.createElement('div', { className: 'absolute top-4 left-4 text-2xl opacity-30', style: { color: '#667eea' } }, '"'),
          React.createElement('p', {
            className: 'text-sm text-gray-800 leading-relaxed pl-2 pr-2 whitespace-pre-wrap',
            style: { fontFamily: 'inherit', lineHeight: 1.7 }
          }, commentText, streamingComment && React.createElement('span', {
            className: 'inline-block w-2 h-4 ml-0.5 align-middle bg-blue-500 animate-pulse'
          }))
        ),
        ai && React.createElement(ai.Report, { data: coachData }),
        isQuotaInfo &&
          React.createElement(
            'div',
            {
              className: 'mb-4 p-4 rounded-xl border border-sky-200',
              style: { background: 'linear-gradient(135deg, #f0f9ff 0%, #eff6ff 100%)' },
              role: 'status',
              'aria-live': 'polite'
            },
            React.createElement(
              'p',
              { className: 'text-sm font-semibold text-sky-900 mb-2 flex items-center gap-2' },
              React.createElement('span', { 'aria-hidden': 'true' }, 'ℹ️'),
              coachData.quota_notice_title || 'AI 코멘트 안내 — 분석 오류가 아닙니다'
            ),
            React.createElement(
              'p',
              { className: 'text-xs text-sky-900 leading-relaxed mb-2' },
              coachData.quota_notice ||
                'Gemini API 무료 한도(일 20회)가 소진되어 AI 코멘트 대신 훈련 데이터 기반 안내를 표시합니다.'
            ),
            coachData.quota_notice_detail &&
              React.createElement('p', { className: 'text-xs text-sky-800 leading-relaxed' }, coachData.quota_notice_detail)
          ),
        hasError && React.createElement('div', {
          className: 'mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200'
        },
          React.createElement('p', { className: 'text-xs text-amber-800' }, '원인: ' + (coachData.error_reason || '')),
          String(coachData.error_reason || '').indexOf('Claude') === -1 && (String(coachData.error_reason || '').indexOf('API 키') !== -1 || String(coachData.error_reason || '').indexOf('geminiApiKey') !== -1) &&
          React.createElement('p', { className: 'text-xs text-gray-600 mt-1' }, '환경 설정에서 Gemini API 키를 입력한 뒤 "다시 분석"을 눌러 주세요.')
        ),
        React.createElement('div', { className: 'flex flex-col items-center gap-3' },
          React.createElement('div', { className: 'flex justify-center w-full' },
            React.createElement('button', {
              type: 'button',
              onClick: function(e) {
                if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof window.showRunWorkoutGuideModal === 'function') {
                  window.showRunWorkoutGuideModal(userProfile, coachData, p.stats || {});
                } else if (typeof window.runDashboardAIWorkoutRecommendation === 'function') {
                  window.runDashboardAIWorkoutRecommendation(userProfile, coachData);
                }
              },
              className: 'stelvio-ranking-board-entry-btn min-h-[52px]'
            },
              React.createElement('span', { className: 'flex flex-col items-center leading-tight text-center' },
                React.createElement('span', { className: 'text-sm' }, '추천 워크 아웃'),
                React.createElement('span', { className: 'text-base font-bold' }, workoutType)
              )
            )
          ),
          (hasError || isQuotaInfo) &&
            React.createElement('button', {
              type: 'button',
              onClick: function(e) {
                if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                try {
                  var uid = String(userProfile.id || '');
                  if (uid && typeof window.clearRunDashboardCoachCacheForUser === 'function') {
                    window.clearRunDashboardCoachCacheForUser(uid);
                  }
                } catch (e2) {}
                if (typeof setRetryCoach === 'function') setRetryCoach(function(prev) { return (prev || 0) + 1; });
                if (typeof setRunConditionAnalysis === 'function') setRunConditionAnalysis(true);
              },
              className:
                'py-3.5 px-5 rounded-2xl font-semibold active:scale-[0.98] min-h-[52px] ' +
                (isQuotaInfo && !hasError
                  ? 'bg-sky-100 text-sky-900 hover:bg-sky-200 border border-sky-200'
                  : 'bg-amber-100 text-amber-800 hover:bg-amber-200')
            },
              isQuotaInfo && !hasError ? 'AI 코멘트 다시 시도' : '다시 분석'
            )
        )
      )
    );
  }

  window.RunAICoachHeroCard = RunAICoachHeroCard;
})();
