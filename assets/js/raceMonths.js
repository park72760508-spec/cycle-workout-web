/* 월별 대회 카드 (홈 2 · 대회 화면 공용, 2026-12-17)
 * 12개월 카드(좌우 스크롤) → 누르면 아래로 그 달 대회 목록(5개씩 페이지) → 누르면 접수 사이트.
 * 데이터는 communityHub.js 의 window.stelvioRaceData(sport) 를 쓴다. CYCLE·RUN 모두 파랑 톤.
 * mount(el, key, getSport, opts): key 별로 펼친 달·페이지를 기억해 화면이 다시 그려져도 유지. */
(function () {
  'use strict';
  var KEEP = {}, CACHE = {}, PER = 5;
  var DAY = '일월화수목금토';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var L = SVG + '<path d="M15 6l-6 6 6 6"/></svg>', R = SVG + '<path d="M9 6l6 6-6 6"/></svg>';

  function load(sport) {
    var c = CACHE[sport];
    if (c && c.data && Date.now() - c.at < 300000) return Promise.resolve(c.data);
    if (c && c.p) return c.p;
    if (typeof window.stelvioRaceData !== 'function') return Promise.resolve(null);
    var p = window.stelvioRaceData(sport).then(function (d) { CACHE[sport] = { data: d, at: Date.now() }; return d; }, function () { CACHE[sport] = null; return null; });
    CACHE[sport] = { p: p, at: 0 };
    return p;
  }

  function render(el, key, getSport, opts) {
    var sport = getSport() === 'RUN' ? 'RUN' : 'CYCLE';
    var st = KEEP[key] = KEEP[key] || { open: null, pg: 0, sport: sport };
    if (st.sport !== sport) { st.sport = sport; st.open = null; st.pg = 0; }
    var c = CACHE[sport], d = c && c.data;
    el.className = 'rm rm--' + (sport === 'RUN' ? 'run' : 'cycle');
    if (!d) {
      el.innerHTML = '<p class="rm__msg">대회 일정을 불러오는 중…</p>';
      load(sport).then(function (r) { if (r && el.isConnected) render(el, key, getSport, opts); else if (!r) el.innerHTML = '<p class="rm__msg">대회 일정을 불러오지 못했어요.</p>'; });
      return;
    }
    var cur = null;
    if (opts && opts.onCount) opts.onCount(d.reduce(function (t, m) { return t + m.list.length; }, 0));
    var strip = d.map(function (m) {
      var n = m.list.length, on = st.open === m.key && n > 0;
      if (on) cur = m;
      return '<button type="button" class="rm__card' + (n ? ' is-on' : ' is-off') + (on ? ' is-sel' : '') + '" data-rm-m="' + m.key + '"' + (n ? '' : ' disabled') + ' aria-expanded="' + on + '" title="' + m.y + '년 ' + m.m + '월">' +
        '<i class="rm__band">' + m.m + '월</i><b>' + (n ? n + '건' : '없음') + '</b></button>';
    }).join('');
    var list = '';
    if (cur) {
      var pages = Math.max(1, Math.ceil(cur.list.length / PER)), pg = Math.min(st.pg, pages - 1); st.pg = pg;
      list = '<ul class="rm__list">' + cur.list.slice(pg * PER, pg * PER + PER).map(function (x, i) {
        var dt = new Date(x.ms);
        return '<li><button type="button" class="rm__item" data-rm-i="' + (pg * PER + i) + '"><span class="rm__day"><b>' + dt.getDate() + '</b><small>' + DAY[dt.getDay()] + '</small></span>' +
          '<span class="rm__t"><strong>' + esc(x.title) + '</strong><small>' + (x.k === 'st' ? 'STELVIO 접수 · ' : '') + esc(x.place) + '</small></span><span class="rm__st">' + esc(x.st) + '</span></button></li>';
      }).join('') + '</ul>' + (pages < 2 ? '' : '<div class="pgr"><button type="button" data-rm-pg="-1"' + (pg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + L + '</button><span><b>' + (pg + 1) + '</b> / ' + pages + '</span><button type="button" data-rm-pg="1"' + (pg >= pages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + R + '</button></div>');
    }
    el.__rm = { cur: cur };
    var sx = el.querySelector('.rm__strip'), keep = sx ? sx.scrollLeft : 0;
    el.innerHTML = '<div class="rm__strip" role="list" aria-label="월별 대회">' + strip + '</div>' + list;
    var nx = el.querySelector('.rm__strip'); if (nx && keep) nx.scrollLeft = keep;
  }

  window.stelvioRaceMonths = {
    reload: function () { CACHE = {}; }, // 다음에 그릴 때 대회 일정을 서버에서 다시 받는다
    mount: function (el, key, getSport, opts) {
      if (!el) return;
      opts = opts || {};
      if (!el.__rmBound) {
        el.__rmBound = true;
        el.addEventListener('click', function (e) {
          var st = KEEP[key] || (KEEP[key] = { open: null, pg: 0 });
          var m = e.target.closest('[data-rm-m]'), pgb = e.target.closest('[data-rm-pg]'), it = e.target.closest('[data-rm-i]');
          if (m) { st.open = st.open === m.dataset.rmM ? null : m.dataset.rmM; st.pg = 0; }
          else if (pgb) { st.pg = Math.max(0, st.pg + Number(pgb.dataset.rmPg)); }
          else if (it) {
            var cur = el.__rm && el.__rm.cur, x = cur && cur.list[Number(it.dataset.rmI)];
            if (!x) return;
            if (x.k === 'ext') { if (typeof window.stelvioOpenUrl === 'function') window.stelvioOpenUrl(x.url); }
            else if (opts.onStelvio) opts.onStelvio(x);
            return;
          } else return;
          render(el, key, getSport, opts);
        });
      }
      render(el, key, getSport, opts);
    }
  };
})();
