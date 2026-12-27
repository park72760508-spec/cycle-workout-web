/* 랭킹보드(사이클·런): 카카오톡식 헤더 — 아래로 스크롤하면 제목·탭·필터가 위로 사라지고, 위로 스크롤하면 다시 나타남 */
(function () {
  'use strict';
  var AREAS = { stelvioRankingScrollArea: 'stelvioRankingScreen', runningRankingScrollArea: 'runningRankingScreen' };
  var last = {}, acc = {};
  var SHOW_EPS = 8, HIDE_EPS = 12;

  function measure(screen) {
    var g = screen.querySelector('.rk-hdr'); if (!g) return;
    var h = Math.round(g.getBoundingClientRect().height);
    if (h > 0) screen.style.setProperty('--rk-hdr-h', h + 'px'); // 화면이 숨겨진 동안(0)은 무시
  }
  function setHidden(screen, hide) {
    if (screen.classList.contains('rk-hdr-off') !== hide) screen.classList.toggle('rk-hdr-off', hide);
  }
  document.addEventListener('scroll', function (e) {
    var t = e.target, sid = t && AREAS[t.id]; if (!sid) return;
    var screen = document.getElementById(sid); if (!screen) return;
    var y = t.scrollTop, d = y - (last[sid] || 0); last[sid] = y;
    var hh = parseInt(screen.style.getPropertyValue('--rk-hdr-h'), 10) || 0;
    if (y <= SHOW_EPS) { acc[sid] = 0; setHidden(screen, false); return; }
    if (y < 0 || y + t.clientHeight >= t.scrollHeight - 1) return; // 오버스크롤(바운스)·맨 끝 반동은 무시
    acc[sid] = (acc[sid] && (acc[sid] > 0) === (d > 0)) ? acc[sid] + d : d; // 방향이 바뀌면 누적 초기화
    if (acc[sid] > HIDE_EPS && y > hh) setHidden(screen, true);
    else if (acc[sid] < -SHOW_EPS) setHidden(screen, false);
  }, true);

  function init() {
    Object.keys(AREAS).forEach(function (aid) {
      var screen = document.getElementById(AREAS[aid]); if (!screen) return;
      measure(screen);
      if (window.ResizeObserver) { var g = screen.querySelector('.rk-hdr'); if (g) new ResizeObserver(function () { measure(screen); }).observe(g); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
