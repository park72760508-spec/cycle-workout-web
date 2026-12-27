/* 중고랜드: 랭킹보드와 같은 카카오톡식 헤더 — 스크롤한 만큼 제목·탭이 같이 밀려 올라가고, 반대로 스크롤하면 그만큼 다시 내려온다.
 * 각 .market-screen 의 스크롤 영역 앞 요소(제목·검색·탭)를 .mk-hdr 로 감싸 절대 배치하고, 스크롤 영역에 그 높이만큼 padding-top 을 준다.
 * 이동은 rAF 로 목표값을 따라가며 transform 만 바꾼다(rankingHeaderAutoHide.js 와 동일 방식). */
(function () {
  'use strict';
  var EASE = 0.38, st = new WeakMap();

  function setup(screen) {
    var s = st.get(screen);
    if (s) return s;
    var area = Array.prototype.find.call(screen.children, function (c) { return c.classList.contains('market-scroll-area'); });
    if (!area) return null;
    var g = document.createElement('div');
    g.className = 'mk-hdr';
    while (screen.firstChild && screen.firstChild !== area) g.appendChild(screen.firstChild);
    screen.insertBefore(g, area);
    s = { area: area, g: g, last: 0, target: 0, cur: 0, H: 0, raf: 0 };
    st.set(screen, s);
    function measure() {
      var h = g.offsetHeight;
      if (h > 0) { area.style.paddingTop = h + 'px'; s.H = h + 16; }
    }
    measure();
    if (window.ResizeObserver) new ResizeObserver(measure).observe(g);
    return s;
  }
  function tick(s) {
    s.raf = 0;
    var d = s.target - s.cur;
    if (Math.abs(d) < 0.3) s.cur = s.target; else s.cur += d * EASE;
    s.g.style.transform = 'translate3d(0,' + (-s.cur).toFixed(2) + 'px,0)';
    if (s.cur !== s.target) s.raf = requestAnimationFrame(function () { tick(s); });
  }
  document.addEventListener('scroll', function (e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains('market-scroll-area')) return;
    var screen = t.parentElement;
    if (!screen || !screen.classList.contains('market-screen')) return;
    var s = setup(screen); if (!s) return;
    if (!s.H) s.H = s.g.offsetHeight + 16;
    var max = Math.max(0, t.scrollHeight - t.clientHeight);
    var y = Math.max(0, Math.min(max, t.scrollTop));
    var d = y - s.last; s.last = y;
    var o = Math.max(0, Math.min(s.H, s.target + d));
    s.target = Math.min(o, y); // 맨 위에서는 항상 전부 보임
    if (!s.raf) s.raf = requestAnimationFrame(function () { tick(s); });
  }, { capture: true, passive: true });

  function init() { Array.prototype.forEach.call(document.querySelectorAll('.market-screen'), setup); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
