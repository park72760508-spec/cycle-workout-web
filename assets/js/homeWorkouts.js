/* 홈 2 워크아웃 블럭 (2026-12-19): 유형 카드 7개(좌우 스크롤) → 누르면 아래로 일반(공개) 워크아웃 목록(3개씩 페이지).
 * 목록 카드는 '나의 훈련' 워크아웃 카드(.workout-card)와 같은 모양. 데이터·그래프는 workoutManager.js 전역을 쓴다. */
(function () {
  'use strict';
  var PER = 3, KEEP = { open: null, pg: 0, mid: null }, DATA = null, LOADING = null;
  var TYPES = [
    { k: 'rec', n: 'Recovery', cat: 'Active Recovery' },
    { k: 'end', n: 'Endurance', cat: 'Endurance' },
    { k: 'ss', n: 'Sweet Spot', cat: 'Sweet Spot' },
    { k: 'tmp', n: 'Tempo', cat: 'Tempo' },
    { k: 'thr', n: 'Threshold', cat: 'Threshold' },
    { k: 'vo2', n: 'VO2 Max', cat: 'VO2 Max' },
    { k: 'ou', n: 'Over-Under' },
    { k: 'etc', n: '기타', cat: '기타' } // 위 유형에 안 맞는 공개 워크아웃도 빠지지 않게(합계 = 공개 목록 수)
  ];
  var SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var L = SVG + '<path d="M15 6l-6 6 6 6"/></svg>', R = SVG + '<path d="M9 6l6 6-6 6"/></svg>';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function diffHtml(w) { return typeof window.stelvioWorkoutDifficultyHtml === 'function' ? window.stelvioWorkoutDifficultyHtml(w) : ''; } // 난이도: workoutDifficulty.js
  var OU = /over\s*[-/]?\s*under|오버\s*[-/]?\s*언더/i;

  function group(all) {
    var pub = all.filter(function (w) { return w && w.id && w.source !== 'club' && String(w.status || '보이기').trim() === '보이기'; });
    var g = {};
    TYPES.forEach(function (t) {
      g[t.k] = pub.filter(function (w) {
        if (t.k === 'ou') return OU.test(String(w.title || '') + ' ' + String(w.author || ''));
        return !OU.test(String(w.title || '')) && window.getWorkoutCategoryId(w) === t.cat;
      });
    });
    return g;
  }
  function load() {
    if (DATA) return Promise.resolve(DATA);
    if (LOADING) return LOADING;
    if (typeof window.apiGetWorkouts !== 'function') return Promise.resolve(null);
    LOADING = window.apiGetWorkouts().then(function (r) {
      var items = r && r.success && (r.items || r.data) || [];
      if (typeof window.normalizeWorkoutData === 'function') items = items.map(window.normalizeWorkoutData);
      DATA = group(items); LOADING = null;
      if (r && r.fromCache) refreshFromServer(items.length);
      return DATA;
    }, function () { LOADING = null; return null; });
    return LOADING;
  }
  /* 캐시로 먼저 그린 뒤 서버 최신 목록을 확인해, 다른 기기·다른 회원이 공개한 워크아웃도 홈 2 에 반영(60초에 1번) */
  var lastSync = 0;
  function refreshFromServer(cachedCount) {
    if (Date.now() - lastSync < 60000) return;
    lastSync = Date.now();
    window.apiGetWorkouts(true).then(function (r) {
      var items = r && r.success && (r.items || r.data) || [];
      if (!items.length) return;
      if (typeof window.normalizeWorkoutData === 'function') items = items.map(window.normalizeWorkoutData);
      var ids = function (a) { return a.map(function (w) { return w && w.id; }).sort().join(','); };
      var prev = DATA ? Object.keys(DATA).reduce(function (a, k) { return a.concat(DATA[k]); }, []) : [];
      var next = group(items), nextAll = Object.keys(next).reduce(function (a, k) { return a.concat(next[k]); }, []);
      if (ids(prev) === ids(nextAll)) return; // 달라진 게 없으면 다시 그리지 않음
      DATA = next;
      var el = document.getElementById('hv2Workouts'); if (el && el.isConnected) render(el);
    }, function () {});
  }

  /* 나의 훈련 목록(Claude 워크아웃)과 같은 막대 그래프: claudeWorkoutRecommend.js 의 barsHtml 재사용 */
  function bars(w) { return typeof window.stelvioWorkoutBarsHtml === 'function' ? window.stelvioWorkoutBarsHtml(w) : ''; }
  function drawGraphs(el, page) {
    page.forEach(function (w) {
      if (w.segments && w.segments.length || w.__segTried) return;
      w.__segTried = true;
      window.apiGetWorkoutSegments(w.id).then(function (s) {
        w.segments = Array.isArray(s) ? s : [];
        var g = el.querySelector('[data-wk-g="' + w.id + '"]');
        if (!g || !g.isConnected) return;
        g.innerHTML = bars(w);
        var f = el.querySelector('[data-wk-f="' + w.id + '"]'), m = el.querySelector('[data-wk-m="' + w.id + '"]');
        if (f && typeof window.buildWorkoutFlowSummary === 'function') f.textContent = window.buildWorkoutFlowSummary(w, 0);
        if (m) m.textContent = metaText(w);
        var d = el.querySelector('[data-wk-d="' + w.id + '"]'); if (d) d.innerHTML = diffHtml(w);
      }, function () {});
    });
  }
  function metaText(w) {
    var min = Math.round((w.total_seconds || w.totalSeconds || 0) / 60) || Number(w.totalMinutes) || Number(w.total_minutes) || 0;
    return window.getWorkoutCategoryId(w) + ' · ' + min + '분 · TSS ' + (Number(window.estimateWorkoutTSS(w)) || 0);
  }

  /* Mission: 내가 가입한 클럽의 진행 중 미션(fn_my_club_missions). 훈련 후 완료 반영을 위해 1분만 캐시 */
  var MIS = null, misAt = 0, misUid = '', misReq = null, SHOWN = {};
  function uid() { var u = window.currentUser || {}; return String(u.id || u.uid || ''); }
  function missionsStale() { return !misReq && (misUid !== uid() || Date.now() - misAt > 60000); }
  function loadMissions() {
    var who = uid();
    var fn = window.stelvioSupabaseRpc ? Promise.resolve(window.stelvioSupabaseRpc)
      : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
    misReq = fn.then(function (f) { return f('fn_my_club_missions', {}); }).then(function (r) {
      MIS = Array.isArray(r) ? r : [];
    }, function (e) {
      console.warn('[홈2 워크아웃] 미션 조회 실패', e);
      if (MIS === null || misUid !== who) MIS = false;
    }).then(function () { misAt = Date.now(); misUid = who; misReq = null; });
    return misReq;
  }
  function ymdDot(s) { var p = String(s || '').split('-'); return p.length === 3 ? p[0] + '.' + Number(p[1]) + '.' + Number(p[2]) : ''; }
  function nextOrd(m) {
    var done = (m.doneOrds || []).map(Number);
    return (m.steps || []).map(function (s) { return Number(s.ord); }).sort(function (a, b) { return a - b; }).filter(function (o) { return done.indexOf(o) < 0; })[0];
  }
  function missionWorkouts(m) {
    var done = (m.doneOrds || []).map(Number), next = nextOrd(m);
    return (m.steps || []).slice().sort(function (a, b) { return a.ord - b.ord; }).map(function (s) {
      var o = Number(s.ord);
      return { id: String(s.workoutId), title: s.title || o + '번 미션', segments: s.segments || [], total_seconds: Number(s.totalSeconds) || 0, ord: o, state: done.indexOf(o) >= 0 ? 'done' : o === next ? 'next' : '' };
    });
  }
  function missionList() {
    if (!MIS || !MIS.length) return '';
    return '<div class="wk__missions"><em class="hv2__dealtag">미션 목록</em>' + MIS.map(function (m) {
      var on = KEEP.mid === m.missionId;
      return '<button type="button" class="wk__mission" data-wk-mis="' + esc(m.missionId) + '" aria-expanded="' + on + '"><span><b>' + esc(m.title || '(제목 없음)') + '</b><small>' + esc(m.clubName || '') + ' · ' + ymdDot(m.startDate) + ' ~ ' + ymdDot(m.endDate) + '</small></span>' +
        '<em>' + (m.doneOrds || []).length + ' / ' + (m.steps || []).length + '</em>' + R +
        '<u aria-hidden="true"><s style="width:' + Math.min(100, Math.round((m.doneOrds || []).length / ((m.steps || []).length || 1) * 100)) + '%"></s></u></button>';
    }).join('') + '</div>';
  }

  /* 그래프 선택 → 컨디션별 강도 보정(RPE) 창 → 확인하면 훈련 준비 화면에 선택한 워크아웃이 올라간다(일정 시작과 같은 흐름) */
  var picking = false;
  async function pick(id) {
    if (picking) return;
    var w = SHOWN[id];
    if (!w || typeof window.selectWorkoutForTrainingReady !== 'function' || typeof window.showRPEModal !== 'function') { if (typeof window.selectWorkout === 'function') window.selectWorkout(id); return; }
    picking = true;
    if (typeof window.stelvioShowSpinner === 'function') window.stelvioShowSpinner('워크아웃을 불러오는 중...', 15000);
    try {
      if (!(w.segments && w.segments.length)) w.segments = await window.apiGetWorkoutSegments(w.id);
      if (!w.segments || !w.segments.length) { if (typeof window.showToast === 'function') window.showToast('워크아웃 구간 정보를 불러올 수 없습니다.'); return; }
      await window.selectWorkoutForTrainingReady(w, { skipToast: true });
      if (typeof window.stelvioHv2SoloArm === 'function') window.stelvioHv2SoloArm(false); // 훈련 준비 화면을 홈 2 위 오버레이로
      window.rpeModalSource = 'solo';
      window.showRPEModal('solo');
    } catch (e) {
      console.error('[홈2 워크아웃] 선택 실패', e);
      if (typeof window.showToast === 'function') window.showToast('워크아웃 선택 중 오류가 발생했습니다.');
    } finally {
      picking = false;
      if (typeof window.stelvioHideSpinner === 'function') window.stelvioHideSpinner(0);
    }
  }

  function cardHtml(w) {
    var flow = Array.isArray(w.segments) && typeof window.buildWorkoutFlowSummary === 'function' ? window.buildWorkoutFlowSummary(w, 0) : '';
    var badge = w.state === 'done' ? '<em class="wk__state is-done">완료</em>' : w.state === 'next' ? '<em class="wk__state is-next">수행할 미션</em>' : w.ord ? '<em class="wk__state is-locked">대기</em>' : '';
    // 미션은 완료·수행할 단계만 훈련 가능. 그 뒤 단계는 앞 번호를 마쳐야 열린다
    var locked = !!w.ord && !w.state;
    var use = locked ? ' title="앞 번호 미션을 먼저 완료해 주세요" aria-disabled="true"'
      : ' data-wk-use="' + esc(w.id) + '" role="button" tabindex="0" title="그래프를 누르면 이 워크아웃으로 훈련을 준비해요" aria-label="이 워크아웃으로 훈련 준비"';
    var meta = w.ord ? w.ord + '번 · ' + Math.round(w.total_seconds / 60) + '분 · TSS ' + (Number(window.estimateWorkoutTSS(w)) || 0) : metaText(w);
    return '<li style="border:1px solid #e5e7eb;border-radius:12px;padding:12px;margin-bottom:8px;text-align:left;">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;"><div style="min-width:0;"><div style="font-weight:700;color:#111827;">' + esc(w.title) + badge + '</div><div style="font-size:12px;color:#6b7280;" data-wk-m="' + esc(w.id) + '">' + esc(meta) + '</div></div><span data-wk-d="' + esc(w.id) + '" style="padding-top:3px;">' + diffHtml(w) + '</span></div>' +
      '<div data-wk-g="' + esc(w.id) + '"' + use + ' style="cursor:' + (locked ? 'default;opacity:.45;filter:grayscale(1)' : 'pointer') + ';display:flex;align-items:flex-end;gap:1px;height:36px;background:#f9fafb;border-radius:6px;padding:4px;margin:8px 0 6px;">' + bars(w) + '</div>' +
      '<div data-wk-f="' + esc(w.id) + '" style="font-size:11px;font-family:ui-monospace,Menlo,monospace;color:#4b5563;word-break:break-word;">' + esc(flow) + '</div></li>';
  }
  function listHtml(page, pg, pages) {
    return '<ul class="wk__list">' + page.map(cardHtml).join('') + '</ul>' + (pages < 2 ? '' : '<div class="pgr"><button type="button" data-wk-pg="-1"' + (pg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + L + '</button><span><b>' + (pg + 1) + '</b> / ' + pages + '</span><button type="button" data-wk-pg="1"' + (pg >= pages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + R + '</button></div>');
  }

  function render(el) {
    if (missionsStale()) loadMissions().then(function () { if (el.isConnected && DATA) render(el); });
    if (!DATA) {
      el.innerHTML = '<p class="rm__msg">워크아웃을 불러오는 중…</p>';
      load().then(function (d) { if (!el.isConnected) return; if (d) render(el); else el.innerHTML = '<p class="rm__msg">워크아웃을 불러오지 못했어요.</p>'; });
      return;
    }
    var cur = null;
    var strip = TYPES.map(function (t) {
      var n = DATA[t.k].length, on = KEEP.open === t.k && n > 0;
      if (on) cur = t;
      return '<button type="button" class="rm__card wk__card' + (n ? ' is-on' : ' is-off') + (on ? ' is-sel' : '') + '" data-wk-t="' + t.k + '"' + (n ? '' : ' disabled') + ' aria-expanded="' + on + '">' +
        '<i class="rm__band">' + t.n + '</i><b>' + (n ? n + '개' : '없음') + '</b></button>';
    }).join('');
    var list = '', page = [];
    if (cur) {
      var all = DATA[cur.k], pages = Math.max(1, Math.ceil(all.length / PER)), pg = Math.min(KEEP.pg, pages - 1); KEEP.pg = pg;
      page = all.slice(pg * PER, pg * PER + PER);
      list = listHtml(page, pg, pages);
    }
    var nm = MIS ? MIS.length : 0, misOn = KEEP.open === 'mission' && nm > 0;
    var misCard = '<button type="button" class="rm__card wk__card' + (nm ? ' is-on' : ' is-off') + (misOn ? ' is-sel' : '') + '" data-wk-t="mission"' + (nm ? '' : ' disabled') + ' aria-expanded="' + misOn + '">' +
      '<i class="rm__band">Mission</i><b>' + (nm ? nm + '개' : MIS === null ? '…' : MIS === false ? '-' : '없음') + '</b></button>';
    if (misOn) {
      list = missionList();
      var m = MIS.filter(function (x) { return x.missionId === KEEP.mid; })[0];
      if (m) {
        var ws = missionWorkouts(m), np = Math.max(1, Math.ceil(ws.length / PER));
        if (KEEP.pg < 0) { var ni = ws.map(function (w) { return w.state; }).indexOf('next'); KEEP.pg = ni < 0 ? 0 : Math.floor(ni / PER); }
        var mp = Math.min(KEEP.pg, np - 1); KEEP.pg = mp;
        page = ws.slice(mp * PER, mp * PER + PER);
        list += listHtml(page, mp, np);
      }
    }
    SHOWN = {};
    page.forEach(function (w) { SHOWN[w.id] = w; });
    var sx = el.querySelector('.rm__strip'), keep = sx ? sx.scrollLeft : 0;
    el.innerHTML = '<div class="rm__strip" role="list" aria-label="워크아웃 유형">' + misCard + strip + '</div>' + list;
    var nx = el.querySelector('.rm__strip'); if (nx && keep) nx.scrollLeft = keep;
    drawGraphs(el, page);
  }

  window.stelvioHomeWorkouts = {
    reload: function () { DATA = null; var el = document.getElementById('hv2Workouts'); if (el) render(el); },
    mount: function (el) {
      if (!el) return;
      el.className = 'rm wk';
      if (!el.__wkBound) {
        el.__wkBound = true;
        el.addEventListener('click', function (e) {
          var u = e.target.closest('[data-wk-use]');
          if (u) { pick(u.dataset.wkUse); return; }
          var t = e.target.closest('[data-wk-t]'), p = e.target.closest('[data-wk-pg]'), ms = e.target.closest('[data-wk-mis]');
          if (ms) { KEEP.mid = KEEP.mid === ms.dataset.wkMis ? null : ms.dataset.wkMis; KEEP.pg = -1; render(el); return; }
          if (t) { KEEP.open = KEEP.open === t.dataset.wkT ? null : t.dataset.wkT; KEEP.pg = 0; KEEP.mid = null; }
          else if (p) KEEP.pg = Math.max(0, KEEP.pg + Number(p.dataset.wkPg));
          else return;
          render(el);
        });
      }
      render(el);
    }
  };
})();
