/* 랭킹보드(사이클·런): 카카오톡식 헤더 — 스크롤한 만큼 제목·탭·필터가 같이 밀려 올라가고(내릴 때), 반대로 스크롤하면 그만큼 다시 내려온다.
 * 숨김 정도(--rk-off, px)는 스크롤 이동량(delta)을 그대로 더하고 빼서 [0, 헤더+필터 높이] 로 제한한다(애니메이션 없이 손가락/스크롤과 1:1). */
(function () {
  'use strict';
  var AREAS = { stelvioRankingScrollArea: 'stelvioRankingScreen', runningRankingScrollArea: 'runningRankingScreen' };
  var last = {}, off = {};

  function measure(screen) {
    var g = screen.querySelector('.rk-hdr'); if (!g) return;
    var h = Math.round(g.getBoundingClientRect().height);
    if (h > 0) screen.style.setProperty('--rk-hdr-h', h + 'px'); // 화면이 숨겨진 동안(0)은 무시
  }
  document.addEventListener('scroll', function (e) {
    var t = e.target, sid = t && AREAS[t.id]; if (!sid) return;
    var screen = document.getElementById(sid); if (!screen) return;
    var max = Math.max(0, t.scrollHeight - t.clientHeight);
    var y = Math.max(0, Math.min(max, t.scrollTop)); // 오버스크롤(바운스) 구간은 끝 값으로 고정
    var d = y - (last[sid] || 0); last[sid] = y;
    var g = screen.querySelector('.rk-hdr'), f = screen.querySelector('.stelvio-ranking-sticky');
    var H = (g ? g.getBoundingClientRect().height + (parseFloat(getComputedStyle(g).top) || 0) : 0) + (f ? f.offsetHeight : 0) + 8; // 안전영역(상단 inset) 포함 // 완전히 화면 밖으로 나가는 거리
    var o = Math.max(0, Math.min(H, (off[sid] || 0) + d));
    o = Math.min(o, y); // 스크롤한 거리보다 더 숨기지 않음 → 맨 위에서는 항상 전부 보임
    off[sid] = o;
    screen.style.setProperty('--rk-off', o.toFixed(1));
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
