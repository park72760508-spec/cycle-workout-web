/* 홈 2 워크아웃 블럭 (2026-12-19): 유형 카드 7개(좌우 스크롤) → 누르면 아래로 일반(공개) 워크아웃 목록(3개씩 페이지).
 * 목록 카드는 '나의 훈련' 워크아웃 카드(.workout-card)와 같은 모양. 데이터·그래프는 workoutManager.js 전역을 쓴다. */
(function () {
  'use strict';
  var PER = 3, KEEP = { open: null, pg: 0 }, DATA = null, LOADING = null;
  var TYPES = [
    { k: 'rec', n: 'Recovery', cat: 'Active Recovery' },
    { k: 'end', n: 'Endurance', cat: 'Endurance' },
    { k: 'ss', n: 'Sweet Spot', cat: 'Sweet Spot' },
    { k: 'tmp', n: 'Tempo', cat: 'Tempo' },
    { k: 'thr', n: 'Threshold', cat: 'Threshold' },
    { k: 'vo2', n: 'VO2 Max', cat: 'VO2 Max' },
    { k: 'ou', n: 'Over-Under' }
  ];
  var SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var L = SVG + '<path d="M15 6l-6 6 6 6"/></svg>', R = SVG + '<path d="M9 6l6 6-6 6"/></svg>';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  /* 난이도(별 1~5): 사이클 2.0~4.5 W/kg 라이더를 기준으로 부하(TSS)와 강도(IF)를 합쳐 5단계. 1=2.0 W/kg 급 입문 ~ 5=4.5 W/kg 급 상급.
   * shortcut: 임계값은 아래 상수 한 곳 — 실제 완수 데이터가 쌓이면 보정 */
  var DCOL = ['#59b98b', '#9ccb5a', '#f2c23c', '#f08c3c', '#e5574b'], DLAB = ['입문', '초급', '중급', '상급', '최상급'];
  var STAR = 'M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.7L12 16.5l-5.1 2.8L8 13.6l-4.3-4 5.8-.7z';
  function level(w) {
    var tss = Number(window.estimateWorkoutTSS(w)) || 0, hr = (Number(w.total_seconds || w.totalSeconds) || (Number(w.totalMinutes || w.total_minutes) || 0) * 60) / 3600;
    var IF = hr > 0 ? Math.sqrt(tss / (100 * hr)) : 0, c = function (x) { return Math.max(0, Math.min(1, x)); };
    return 1 + Math.round(4 * (0.5 * c((tss - 30) / 100) + 0.5 * c((IF - 0.6) / 0.5)));
  }
  function diffHtml(w) {
    var n = level(w), col = DCOL[n - 1];
    return '<span role="img" aria-label="난이도 ' + DLAB[n - 1] + ' (5단계 중 ' + n + ')" title="난이도 ' + DLAB[n - 1] + '" style="display:inline-flex;gap:1px;flex:none;">' + [1, 2, 3, 4, 5].map(function (i) {
      return '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="' + STAR + '" fill="' + (i <= n ? col : 'none') + '" stroke="' + (i <= n ? col : '#cfd6e0') + '" stroke-width="1.9" stroke-linejoin="round"/></svg>';
    }).join('') + '</span>';
  }
  window.stelvioWorkoutDifficultyHtml = diffHtml;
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
      DATA = group(items); LOADING = null; return DATA;
    }, function () { LOADING = null; return null; });
    return LOADING;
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

  /* 그래프 선택 → 컨디션별 강도 보정(RPE) 창 → 확인하면 훈련 준비 화면에 선택한 워크아웃이 올라간다(일정 시작과 같은 흐름) */
  var picking = false;
  async function pick(id) {
    if (picking || !DATA) return;
    var w = null;
    Object.keys(DATA).some(function (k) { w = DATA[k].find(function (x) { return String(x.id) === String(id); }) || null; return w; });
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

  function render(el) {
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
      list = '<ul class="wk__list">' + page.map(function (w) {
        var flow = Array.isArray(w.segments) && typeof window.buildWorkoutFlowSummary === 'function' ? window.buildWorkoutFlowSummary(w, 0) : '';
        return '<li style="border:1px solid #e5e7eb;border-radius:12px;padding:12px;margin-bottom:8px;text-align:left;">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;"><div style="min-width:0;"><div style="font-weight:700;color:#111827;">' + esc(w.title) + '</div><div style="font-size:12px;color:#6b7280;" data-wk-m="' + esc(w.id) + '">' + esc(metaText(w)) + '</div></div><span data-wk-d="' + esc(w.id) + '" style="padding-top:3px;">' + diffHtml(w) + '</span></div>' +
          '<div data-wk-g="' + esc(w.id) + '" data-wk-use="' + esc(w.id) + '" role="button" tabindex="0" title="그래프를 누르면 이 워크아웃으로 훈련을 준비해요" aria-label="이 워크아웃으로 훈련 준비" style="cursor:pointer;display:flex;align-items:flex-end;gap:1px;height:36px;background:#f9fafb;border-radius:6px;padding:4px;margin:8px 0 6px;">' + bars(w) + '</div>' +
          '<div data-wk-f="' + esc(w.id) + '" style="font-size:11px;font-family:ui-monospace,Menlo,monospace;color:#4b5563;word-break:break-word;">' + esc(flow) + '</div></li>';
      }).join('') + '</ul>' + (pages < 2 ? '' : '<div class="pgr"><button type="button" data-wk-pg="-1"' + (pg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + L + '</button><span><b>' + (pg + 1) + '</b> / ' + pages + '</span><button type="button" data-wk-pg="1"' + (pg >= pages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + R + '</button></div>');
    }
    var sx = el.querySelector('.rm__strip'), keep = sx ? sx.scrollLeft : 0;
    el.innerHTML = '<div class="rm__strip" role="list" aria-label="워크아웃 유형">' + strip + '</div>' + list;
    var nx = el.querySelector('.rm__strip'); if (nx && keep) nx.scrollLeft = keep;
    drawGraphs(el, page);
  }

  window.stelvioHomeWorkouts = {
    mount: function (el) {
      if (!el) return;
      el.className = 'rm wk';
      if (!el.__wkBound) {
        el.__wkBound = true;
        el.addEventListener('click', function (e) {
          var u = e.target.closest('[data-wk-use]');
          if (u) { pick(u.dataset.wkUse); return; }
          var t = e.target.closest('[data-wk-t]'), p = e.target.closest('[data-wk-pg]');
          if (t) { KEEP.open = KEEP.open === t.dataset.wkT ? null : t.dataset.wkT; KEEP.pg = 0; }
          else if (p) KEEP.pg = Math.max(0, KEEP.pg + Number(p.dataset.wkPg));
          else return;
          render(el);
        });
      }
      render(el);
    }
  };
})();
