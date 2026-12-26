/*
 * AI 분석 엔진 선택(Gemini 무료 | Claude 유료) + Claude 심층 분석 — 2026-12-06
 *  - 스위치: 컨디션 분석(CYCLE·RUN), AI Coach 인사이트. Claude 는 환경설정에 키를 저장한 사용자만.
 *  - 키 보관·API 호출은 claudeWorkoutRecommend.js(window.__claudeReco) 재사용.
 *  - Garmin 기록은 AI 입력에서 제외한다.
 */
(function (w) {
  'use strict';

  var MODEL = 'claude-sonnet-5-5'; // 컨디션·코치 분석: 주어진 수치 해석 위주라 Sonnet 으로 충분
  var STORE = 'stelvioAiEngine';
  var EVT = 'stelvio-ai-engine';
  var chosen = 'gemini';
  try { chosen = localStorage.getItem(STORE) || 'gemini'; } catch (e) {}

  function core() { return w.__claudeReco || null; }
  function hasKey() { return !!(core() && core().getKey()); }
  function get() { return chosen === 'claude' && hasKey() ? 'claude' : 'gemini'; }
  function notify() { try { w.dispatchEvent(new CustomEvent(EVT)); } catch (e) {} }
  function set(v) {
    chosen = v === 'claude' ? 'claude' : 'gemini';
    try { localStorage.setItem(STORE, chosen); } catch (e) {}
    notify();
  }
  if (core() && core().keyReady) core().keyReady.then(notify);

  /* ---------------- 엔진별 저장 결과 ---------------- */
  /** 결과가 어느 탭(기본/심층) 것인지 */
  function engineOf(d) { return (d && (d.engine_tab || d.analysis_engine)) === 'claude' ? 'claude' : 'gemini'; }
  /** 화면에 보일 결과: 그 탭의 저장 결과. 같은 탭의 방금 실패 안내는 유지, 다른 탭 결과는 남기지 않는다 */
  function pickShown(prev, saved, engine) {
    var same = !!prev && engineOf(prev) === engine;
    if (same && prev.error_reason) return prev;
    return saved || (same ? prev : null);
  }
  /** 선택된 엔진(바뀌면 다시 그림) */
  function useEngine() {
    var React = w.React, state = React.useState(get());
    React.useEffect(function () {
      function on() { state[1](get()); }
      on();
      w.addEventListener(EVT, on);
      w.addEventListener('stelvio-claude-apikey-changed', on);
      return function () { w.removeEventListener(EVT, on); w.removeEventListener('stelvio-claude-apikey-changed', on); };
    }, []);
    return state[0];
  }

  /* ---------------- 화면 ---------------- */
  /** 환경설정을 열고 Claude API 키 입력칸으로 이동 */
  function openKeySettings() {
    if (typeof w.openSettingsModal !== 'function') { alert('환경설정에서 Claude API 키를 등록해 주세요.'); return; }
    w.openSettingsModal();
    setTimeout(function () {
      var input = document.getElementById('settingsClaudeApiKey');
      if (!input) return;
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input.focus({ preventScroll: true });
    }, 300);
  }

  /** 탭을 바꾸면 결과 영역 높이가 바뀌어 화면이 위로 튀므로, 기준 요소의 화면상 위치를 잠시 고정한다 */
  function holdPosition(el) {
    if (!el || !el.getBoundingClientRect) return;
    var top = el.getBoundingClientRect().top, scroller = null, p = el.parentElement;
    for (; p && p !== document.body; p = p.parentElement) {
      var oy = w.getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) { scroller = p; break; }
    }
    var stop = false, until = Date.now() + 1500;
    function cancel() { stop = true; }
    w.addEventListener('wheel', cancel, { once: true, passive: true });
    w.addEventListener('touchstart', cancel, { once: true, passive: true });
    (function tick() {
      if (stop || Date.now() > until || !el.isConnected) return;
      var d = el.getBoundingClientRect().top - top;
      if (Math.abs(d) > 1) { if (scroller) scroller.scrollTop += d; else w.scrollBy(0, d); }
      w.requestAnimationFrame(tick);
    })();
  }

  function Switch(props) {
    var React = w.React, h = React.createElement;
    var tick = React.useState(0), bump = tick[1];
    var last = React.useRef(get());
    React.useEffect(function () {
      function on() {
        bump(function (n) { return n + 1; });
        var e = get();
        if (e !== last.current) { last.current = e; if (props.onChange) props.onChange(e); }
      }
      w.addEventListener(EVT, on);
      w.addEventListener('stelvio-claude-apikey-changed', on);
      return function () { w.removeEventListener(EVT, on); w.removeEventListener('stelvio-claude-apikey-changed', on); };
    }, []);
    var root = React.useRef(null);
    var engine = get(), key = hasKey();
    function option(id, label, icon, disabled) {
      var on = engine === id;
      return h('button', {
        key: id, type: 'button', role: 'radio', 'aria-checked': on, disabled: disabled,
        onClick: function (e) { e.preventDefault(); e.stopPropagation(); if (id !== engine) holdPosition(root.current); set(id); },
        style: {
          flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 40,
          border: 0, borderRadius: 999, fontSize: 13, fontWeight: on ? 700 : 500,
          background: on ? '#fff' : 'transparent', color: on ? (id === 'claude' ? '#9a3f1f' : '#1d4ed8') : '#6b7280',
          boxShadow: on ? '0 1px 4px rgba(15,23,42,.18)' : 'none',
          opacity: disabled ? 0.4 : 1, cursor: disabled ? 'not-allowed' : 'pointer'
        }
      }, h('img', { src: 'assets/img/' + icon + '?v=20261111', alt: '', style: { width: 18, height: 18, filter: disabled ? 'grayscale(1)' : 'none' } }), label);
    }
    return h('div', { ref: root, style: { width: '100%', maxWidth: 320, margin: '0 auto 12px' } },
      h('div', { role: 'radiogroup', 'aria-label': 'AI 분석 엔진', style: { display: 'flex', gap: 4, padding: 4, background: '#eef0f4', borderRadius: 999 } },
        option('gemini', '기본분석', 'gemini-icon.svg', false),
        option('claude', '심층분석', 'claude-icon.svg', !key)),
      h('div', { style: { fontSize: 11, color: '#6b7280', textAlign: 'center', marginTop: 6, lineHeight: 1.5, wordBreak: 'keep-all' } },
        '심층분석을 위해서는 유료 API 키 등록이 필요합니다. ',
        h('button', {
          type: 'button',
          onClick: function (e) { e.preventDefault(); e.stopPropagation(); openKeySettings(); },
          style: { border: 0, background: 'none', padding: '6px 2px', color: '#1d4ed8', fontSize: 11, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }
        }, '(API키 등록하기)')));
  }

  /* ---------------- 장기 데이터 요약(12주·1년) ---------------- */
  function dateStr(d) {
    if (d && typeof d.toDate === 'function') d = d.toDate();
    if (d instanceof Date) return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return String(d || '').slice(0, 10);
  }
  function daysAgo(n, now) { var d = new Date(now || Date.now()); d.setDate(d.getDate() - n); return dateStr(d); }

  /** 최근 12주 주간 합계(0 = 이번 7일). 평균 파워·심박은 시간 가중 */
  function weeklyTotals(logs, now) {
    var weeks = [];
    for (var i = 0; i < 12; i++) weeks.push({ weeks_ago: i, sessions: 0, minutes: 0, tss: 0, km: 0, p: 0, pm: 0, hr: 0, hm: 0, ep: 0, eh: 0, ek: 0, eb: 0 });
    var today = new Date(dateStr(new Date(now || Date.now())) + 'T00:00:00');
    (logs || []).forEach(function (l) {
      var ds = dateStr(l.date || l.completed_at);
      var age = Math.round((today - new Date(ds + 'T00:00:00')) / 86400000);
      if (!(age >= 0 && age < 84)) return;
      var wk = weeks[Math.floor(age / 7)];
      var min = (Number(l.duration_sec || l.time || l.duration) || 0) / 60;
      var np = Number(l.weighted_watts || l.np || l.avg_watts || l.avg_power) || 0;
      var hr = Number(l.avg_hr || l.hr_avg) || 0;
      wk.sessions++;
      wk.minutes += min;
      wk.tss += Number(l.tss) > 0 && Number(l.tss) < 1200 ? Number(l.tss) : 0;
      wk.km += Number(l.distance_km) || 0;
      if (np) { wk.p += np * min; wk.pm += min; }
      if (hr) { wk.hr += hr * min; wk.hm += min; }
      // 효율: 파워(거리)와 심박이 함께 있는 기록만
      if (np && hr) { wk.ep += np * min; wk.eh += hr * min; }
      if (Number(l.distance_km) > 0 && hr) { wk.ek += Number(l.distance_km) * 1000; wk.eb += hr * min; }
    });
    return weeks.map(function (x) {
      return {
        weeks_ago: x.weeks_ago, sessions: x.sessions, minutes: Math.round(x.minutes), tss: Math.round(x.tss),
        km: x.km ? Math.round(x.km * 10) / 10 : undefined,
        np_w: x.pm ? Math.round(x.p / x.pm) : undefined,
        hr: x.hm ? Math.round(x.hr / x.hm) : undefined,
        np_per_hr: x.eh ? Math.round((x.ep / x.eh) * 100) / 100 : undefined,
        m_per_beat: x.eb ? Math.round((x.ek / x.eb) * 100) / 100 : undefined
      };
    });
  }

  /** includeGarmin: 화면 그래프용(회원 본인에게만 표시). AI 로 보낼 때는 넣지 않는다 */
  async function history(userProfile, isRun, includeGarmin) {
    var out = { hasGarmin: false, data: {}, logs: [] };
    try {
      if (!userProfile || !userProfile.id || typeof w.getUserTrainingLogs !== 'function') return out;
      var raw = (await w.getUserTrainingLogs(userProfile.id, { limit: 400 })) || [];
      if (w.isGarminLog) {
        out.hasGarmin = raw.some(w.isGarminLog);
        if (!includeGarmin) raw = raw.filter(function (l) { return !w.isGarminLog(l); });
      }
      if (typeof w.isRunTrainingLog === 'function') raw = raw.filter(function (l) { return !!w.isRunTrainingLog(l) === isRun; });
      if (w.dedupeTrainingLogsByDateStravaFirst) raw = w.dedupeTrainingLogsByDateStravaFirst(raw);
      out.logs = raw;
      out.data.weekly_12 = weeklyTotals(raw);
      var today = daysAgo(0);
      if (!isRun && w.aggregateMMPFromLogs) {
        var m4 = w.aggregateMMPFromLogs(raw, daysAgo(28), today), m1y = w.aggregateMMPFromLogs(raw, daysAgo(365), today);
        out.data.peak_power_last_4_weeks = m4;
        out.data.peak_power_last_year = m1y;
        var weight = Number(userProfile.weight) || 0, ftp = Number(userProfile.ftp) || 0;
        if (weight > 0 && w.calculateRiderScores) {
          out.data.profile_scores_0to10_last_4_weeks = w.calculateRiderScores(weight, ftp, m4);
          out.data.profile_scores_0to10_last_year = w.calculateRiderScores(weight, ftp, m1y);
        }
      }
      if (w.aggregateTimeInZonesFromLogs) {
        out.data.time_in_zones_sec_last_4_weeks = w.aggregateTimeInZonesFromLogs(raw, daysAgo(27), today);
        out.data.time_in_zones_sec_previous_4_weeks = w.aggregateTimeInZonesFromLogs(raw, daysAgo(55), daysAgo(28));
      }
    } catch (e) { console.warn('[stelvioAI] 장기 기록 요약 실패', e); }
    return out;
  }

  /** 이름·연락처 등은 보내지 않는다 */
  function profileOf(u, challenge) {
    u = u || {};
    return {
      age: u.age, gender: u.gender, weight_kg: u.weight, ftp_w: u.ftp, goal: challenge || u.challenge,
      threshold_pace: u.threshold_pace, vo2max_estimate: u.vo2max_estimate
    };
  }

  /* ---------------- Claude 호출 ---------------- */
  async function ask(system, data, schema) {
    if (!hasKey()) throw new Error('Claude API 키가 없습니다. 환경설정에서 저장해 주세요.');
    var cfg = { effort: 'medium' };
    if (schema) cfg.format = { type: 'json_schema', schema: schema };
    var res = await core().callClaude(core().getKey(), {
      model: MODEL, max_tokens: 16000, output_config: cfg, system: system,
      messages: [{ role: 'user', content: JSON.stringify(data) }]
    }, 240000);
    if (res.stop_reason === 'refusal') throw new Error('Claude가 이 요청의 분석을 거절했습니다.');
    if (res.stop_reason === 'max_tokens') throw new Error('Claude 응답이 길어 잘렸습니다. 다시 시도해 주세요.');
    var text = (res.content || []).filter(function (c) { return c.type === 'text'; }).map(function (c) { return c.text; }).join('').trim();
    if (!text) throw new Error('Claude 응답이 비어 있습니다.');
    return schema ? JSON.parse(text) : text;
  }

  var EXPERT = '당신은 운동생리학 박사 학위를 가진 월드투어급 지구력 종목 퍼포먼스 코치이자 데이터 분석가입니다. ' +
    '제공된 데이터만 근거로 한국어(경어체)로 분석하고, 사용자는 "회원님"이라고 부릅니다.\n' +
    '분석 원칙:\n' +
    '- 주장마다 데이터의 실제 수치를 인용하고, 기간 비교(이번 주 대 이전 주, 최근 4주 대 이전 4주·1년)로 변화의 방향과 크기를 말합니다.\n' +
    '- 수치를 나열하지 말고 생리학적으로 무엇을 뜻하는지, 서로 어떻게 연결되는지, 그래서 무엇을 해야 하는지를 설명합니다.\n' +
    '- 처방은 강도(%FTP·파워·페이스·심박)·시간·반복·휴식·요일 간격까지 바로 실행할 수 있게 씁니다.\n' +
    '- 데이터에 없는 값(수면, HRV, 통증 등)은 지어내지 않고, 결론이 약해지면 그 사실을 말합니다. 의학적 진단은 하지 않습니다.\n' +
    '- 누구에게나 맞는 일반론과 빈 격려는 쓰지 않습니다. 마크다운 기호(#, *, 표)는 쓰지 않습니다.\n';

  var STR = { type: 'string' };
  function coachSchema(allowed) {
    return {
      type: 'object', additionalProperties: false,
      required: ['training_status', 'coach_comment', 'sections', 'plan', 'actions', 'recommended_workout'],
      properties: {
        training_status: { type: 'string', description: '현재 상태를 나타내는 짧은 말(12자 이내)' },
        coach_comment: { type: 'string', description: '가장 중요한 결론과 그 근거 3~5문장' },
        sections: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['key', 'title', 'body'],
            properties: { key: { type: 'string', enum: ['load', 'trend', 'intensity', 'efficiency', 'limiter', 'recovery', 'plan', 'run_program'] }, title: STR, body: STR }
          }
        },
        plan: {
          type: 'array', description: '오늘부터 7일, 하루 1개',
          items: {
            type: 'object', additionalProperties: false, required: ['day', 'intensity', 'zone', 'session'],
            properties: { day: { type: 'string', description: '요일 한 글자' }, intensity: { type: 'string', enum: ['rest', 'easy', 'moderate', 'hard'] }, zone: { type: 'string', enum: ['rest', 'Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'], description: '그날 주된 훈련 존(휴식은 rest)' }, session: { type: 'string', description: '훈련 내용(예: 스위트스팟 2x15분)' } }
          }
        },
        actions: { type: 'array', items: STR, description: '우선순위 순 실행 항목 3~5개' },
        recommended_workout: { type: 'string', enum: allowed }
      }
    };
  }

  /** callGeminiCoach 의 Claude 경로. 반환 형태는 같고 sections·actions 가 더해진다. */
  async function coach(ctx, recentLogs) {
    var isRun = ctx.sportCategory === 'run';
    var hist = await history(ctx.userProfile, isRun);
    var system = EXPERT +
      '이번 과제는 오늘의 컨디션 심층 분석입니다(' + (isRun ? '러닝' : '사이클') + ').\n' +
      'sections 는 다음 순서로 작성하고 항목마다 4~8문장: 부하와 피로(급성·만성 부하, 준비도) / 12주 훈련 추세 / 강도 분포 / ' +
      (isRun ? '심박 대비 페이스 효율' : '파워 프로필과 심박 효율') + ' / 한계 요인과 성장 기회 / 회복과 부상 위험 / 앞으로 7일 계획' +
      (isRun ? ' / 오늘의 러닝 프로그램(웜업·본운동·쿨다운을 단계별 시간과 페이스로)' : '') + '.\n' +
      'key 는 위 순서대로 load, trend, intensity, efficiency, limiter, recovery, plan' + (isRun ? ', run_program' : '') + ' 입니다. 화면에는 항목마다 그래프가 함께 표시됩니다. plan 배열에는 7일 계획을 하루씩 넣고, 하루마다 주된 훈련 존(zone)을 정확히 지정합니다.\n' +
      'recommended_workout 은 허용 목록 중 하나를 그대로 고릅니다. condition_score·VO2max 는 주어진 값을 그대로 인용합니다.';
    var r = await ask(system, {
      today: daysAgo(0),
      profile: profileOf(ctx.userProfile),
      condition_score_50to100: ctx.conditionScore,
      vo2max_estimate: ctx.calculatedVO2Max,
      load_last_7_days: ctx.last7DaysTSS,
      load_weekly_average: ctx.weeklyTSS,
      load_unit: isRun ? 'rTSS' : 'TSS',
      weekly_load_goal: ctx.weeklyRtssGoal || undefined,
      threshold_pace: isRun ? ctx.thresholdPace : undefined,
      rule_based_category: ctx.workoutDecision.category,
      rule_based_reason: ctx.workoutDecision.reason,
      allowed_workouts: ctx.workoutDecision.allowedWorkouts,
      daily_logs_last_30_days: recentLogs,
      long_term: hist.data
    }, coachSchema(ctx.workoutDecision.allowedWorkouts));
    return {
      condition_score: ctx.conditionScore,
      training_status: r.training_status,
      vo2max_estimate: ctx.calculatedVO2Max,
      coach_comment: r.coach_comment,
      recommended_workout: r.recommended_workout,
      sections: r.sections,
      plan: r.plan,
      actions: r.actions,
      analysis_engine: 'claude'
    };
  }

  var INSIGHT_FORMAT = '출력은 일반 텍스트입니다. 다음 소제목을 [ ]로 감싸고 소제목마다 3~5문장: ' +
    '[라이더·러너 유형] [강점] [한계 요인] [최근 변화] [8주 처방] (8주 처방은 핵심 세션 2~3가지를 구체적 수치로).';

  /** CYCLE AI 라이딩 인사이트. 점수는 Garmin 을 제외한 기록으로 다시 계산한다. */
  async function insightCycle(userProfile) {
    var hist = await history(userProfile, false);
    return ask(EXPERT + '이번 과제는 사이클 파워 프로필 인사이트입니다. 점수 항목: RSPT 로드 스프린트, TSPT 트랙 스프린트, PCH 펀처, CLMB 클라이머, TTST 타임트라이얼, ALLR 올라운더.\n' + INSIGHT_FORMAT,
      { today: daysAgo(0), profile: profileOf(userProfile), long_term: hist.data });
  }

  /** RUN AI 러닝 인사이트. Garmin 기록이 있으면 헥사곤(합산값)은 보내지 않는다. */
  async function insightRun(analysis, userProfile) {
    var hist = await history(userProfile, true);
    var a = hist.hasGarmin || !analysis ? undefined : {
      scores_0to100: analysis.scores, riegel_p: analysis.fatigueFactorP, runner_type: analysis.runnerType, axes: analysis.hexagonDataset
    };
    return ask(EXPERT + '이번 과제는 러닝 능력 프로필 인사이트입니다. Riegel p 는 1.06 이 균형, 낮을수록 지구력 우위입니다. 사이클 용어는 쓰지 않습니다.\n' + INSIGHT_FORMAT,
      { today: daysAgo(0), profile: profileOf(userProfile), hexagon: a, long_term: hist.data });
  }

  /** 분석 결과에서 바로 추천할 때의 조건. 목표·시간·대회일은 지난번 선택, 없으면 프로필 목표·90분 */
  function autoOptions(score, challenge, prefs, today) {
    score = Number(score) || 0;
    prefs = prefs || {};
    var goals = { GranFondo: 'granfondo', Racing: 'race', Elite: 'ftp', PRO: 'ftp' };
    return {
      cond: score >= 85 ? '최상' : score >= 75 ? '좋음' : score >= 60 || !score ? '보통' : '나쁨',
      goal: prefs.goal || goals[challenge] || 'fitness',
      time: Number(prefs.time) || 90,
      date: prefs.date && prefs.date > today ? prefs.date : ''
    };
  }

  /** CYCLE "추천 워크 아웃" → 몸상태 분석을 근거로 Claude 워크아웃 생성(저장·개인훈련 연결은 기존 기능) */
  function startWorkout(coachData) {
    var d = coachData || {};
    w.__claudeCoachBasis = d.condition_score != null && !d.error_reason ? {
      date: daysAgo(0),
      userId: w.currentUser && w.currentUser.id,
      condition_score: d.condition_score,
      training_status: d.training_status,
      recommended_workout: d.recommended_workout,
      summary: d.coach_comment,
      detail: d.sections,
      actions: d.actions
    } : null;
    if (typeof w.startClaudeFromAnalysis !== 'function') { alert('Claude 추천 기능을 불러오지 못했습니다. 새로고침해 주세요.'); return; }
    var prefs = {};
    try { prefs = JSON.parse(localStorage.getItem('claudeRecoPrefs') || '{}') || {}; } catch (e) {}
    w.startClaudeFromAnalysis(autoOptions(d.error_reason ? 0 : d.condition_score, w.currentUser && w.currentUser.challenge, prefs, daysAgo(0)));
  }

  w.stelvioAI = {
    get: get, set: set, hasKey: hasKey, Switch: Switch, history: history,
    engineOf: engineOf, pickShown: pickShown, useEngine: useEngine, coach: coach, insightCycle: insightCycle, insightRun: insightRun, startWorkout: startWorkout,
    weeklyTotals: weeklyTotals, autoOptions: autoOptions
  };
})(window);
