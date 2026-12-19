/* 홈 2 워크아웃 블럭 (2026-12-19): 유형 카드 7개(좌우 스크롤) → 누르면 아래로 일반(공개) 워크아웃 목록(5개씩 페이지).
 * 목록 카드는 '나의 훈련' 워크아웃 카드(.workout-card)와 같은 모양. 데이터·그래프는 workoutManager.js 전역을 쓴다. */
(function () {
  'use strict';
  var PER = 5, KEEP = { open: null, pg: 0 }, DATA = null, LOADING = null;
  var TYPES = [
    { k: 'rec', n: 'Recovery', c: '#2fa86b', bg: '#e6f6ee', cat: 'Active Recovery' },
    { k: 'end', n: 'Endurance', c: '#1f6bff', bg: '#eaf1ff', cat: 'Endurance' },
    { k: 'ss', n: 'Sweet Spot', c: '#c99a00', bg: '#fff6d6', cat: 'Sweet Spot' },
    { k: 'tmp', n: 'Tempo', c: '#e8890c', bg: '#fff0dd', cat: 'Tempo' },
    { k: 'thr', n: 'Threshold', c: '#e5483b', bg: '#ffe9e6', cat: 'Threshold' },
    { k: 'vo2', n: 'VO2 Max', c: '#b23bd6', bg: '#f6e8fc', cat: 'VO2 Max' },
    { k: 'ou', n: 'Over-Under', c: '#0f8a9d', bg: '#e1f5f8' }
  ];
  var SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var L = SVG + '<path d="M15 6l-6 6 6 6"/></svg>', R = SVG + '<path d="M9 6l6 6-6 6"/></svg>';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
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

  function drawGraphs(el, page) {
    page.forEach(function (w) {
      var g = el.querySelector('[data-wk-g="' + w.id + '"]');
      if (!g) return;
      var paint = function () { if (g.isConnected) window.renderSegmentedWorkoutGraph(g, w.segments, { maxHeight: 100 }); };
      if (Array.isArray(w.segments) && w.segments.length) return paint();
      g.innerHTML = '<div class="segmented-workout-graph-empty">그래프 불러오는 중…</div>';
      window.apiGetWorkoutSegments(w.id).then(function (s) {
        w.segments = Array.isArray(s) ? s : [];
        if (!w.segments.length) { if (g.isConnected) g.innerHTML = '<div class="segmented-workout-graph-empty">세그먼트 없음</div>'; return; }
        paint();
        var f = g.parentNode.querySelector('[data-wk-f]'), m = g.parentNode.querySelector('[data-wk-tss]');
        if (f && typeof window.buildWorkoutFlowSummary === 'function') f.textContent = window.buildWorkoutFlowSummary(w, 0);
        if (m) m.textContent = 'TSS ' + (Number(window.estimateWorkoutTSS(w)) || 0);
      }, function () { if (g.isConnected) g.innerHTML = '<div class="segmented-workout-graph-empty">그래프를 불러오지 못했어요</div>'; });
    });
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
      return '<button type="button" class="rm__card wk__card' + (n ? ' is-on' : ' is-off') + (on ? ' is-sel' : '') + '" data-wk-t="' + t.k + '"' + (n ? ' style="--rm-c:' + t.c + ';--rm-bg:' + t.bg + ';--rm-ink:' + t.c + '"' : ' disabled') + ' aria-expanded="' + on + '">' +
        '<i class="rm__band">' + t.n + '</i><b>' + (n ? n + '개' : '없음') + '</b></button>';
    }).join('');
    var list = '', page = [];
    if (cur) {
      var all = DATA[cur.k], pages = Math.max(1, Math.ceil(all.length / PER)), pg = Math.min(KEEP.pg, pages - 1); KEEP.pg = pg;
      page = all.slice(pg * PER, pg * PER + PER);
      list = '<ul class="wk__list">' + page.map(function (w) {
        var min = Math.round((w.total_seconds || w.totalSeconds || 0) / 60) || Number(w.totalMinutes) || Number(w.total_minutes) || 0;
        var tss = Number(window.estimateWorkoutTSS(w)) || 0;
        var flow = Array.isArray(w.segments) && typeof window.buildWorkoutFlowSummary === 'function' ? window.buildWorkoutFlowSummary(w, 0) : '';
        return '<li><div class="workout-card"><div class="workout-card__header"><h3 class="workout-card__title"><span class="workout-card__title-text">' + esc(w.title) + '</span></h3></div>' +
          '<div class="workout-card__graph" data-wk-g="' + esc(w.id) + '"></div>' +
          '<div class="workout-card__footer"><span class="workout-card__meta"><span class="workout-card__meta-icon">⏱</span> ' + min + '분</span><span class="workout-card__meta" data-wk-tss>TSS ' + tss + '</span></div>' +
          '<div class="workout-card__flow"><p class="workout-card__flow-text" data-wk-f>' + esc(flow) + '</p></div></div></li>';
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
