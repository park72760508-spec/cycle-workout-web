/* 랭킹보드(사이클·런): 카카오톡식 헤더 — 스크롤한 만큼 제목·탭·필터가 같이 밀려 올라가고(내릴 때), 반대로 스크롤하면 그만큼 다시 내려온다.
 * 매끄러움: 스크롤 이벤트에서는 목표값(target)만 계산하고, 실제 이동은 requestAnimationFrame 에서 목표값으로 부드럽게 따라가게 한다
 * (이벤트가 띄엄띄엄 와도 뚝뚝 끊기지 않음). 레이아웃 측정은 캐시하고, 이동은 transform 만 직접 바꾼다(전체 하위 요소 스타일 재계산 방지). */
(function () {
  'use strict';
  var AREAS = { stelvioRankingScrollArea: 'stelvioRankingScreen', runningRankingScrollArea: 'runningRankingScreen' };
  var EASE = 0.38; // 프레임당 목표와의 거리 중 따라잡는 비율(클수록 즉각적, 작을수록 부드러움)
  var st = {};

  function state(sid) {
    var s = st[sid];
    if (!s) s = st[sid] = { last: 0, target: 0, cur: 0, H: 0, raf: 0, g: null, f: null };
    return s;
  }
  function els(sid, s) {
    var screen = document.getElementById(sid); if (!screen) return false;
    if (!s.g || !s.g.isConnected) s.g = screen.querySelector('.rk-hdr');
    if (!s.f || !s.f.isConnected) { s.f = screen.querySelector('.stelvio-ranking-sticky'); s.H = 0; } // 필터는 React 가 다시 그릴 수 있음
    return !!s.g;
  }
  function measureH(s) {
    var top = parseFloat(getComputedStyle(s.g).top) || 0; // 안전영역(상단 inset) 포함
    s.H = s.g.offsetHeight + top + (s.f ? s.f.offsetHeight : 0) + 8; // 완전히 화면 밖으로 나가는 거리
  }
  function paint(s) {
    var tf = 'translate3d(0,' + (-s.cur).toFixed(2) + 'px,0)';
    s.g.style.transform = tf;
    if (s.f) s.f.style.transform = tf;
  }
  function tick(sid) {
    var s = st[sid]; s.raf = 0;
    if (!els(sid, s)) return;
    var diff = s.target - s.cur;
    if (Math.abs(diff) < 0.3) s.cur = s.target; else s.cur += diff * EASE;
    paint(s);
    if (s.cur !== s.target) s.raf = requestAnimationFrame(function () { tick(sid); });
  }
  document.addEventListener('scroll', function (e) {
    var t = e.target, sid = t && AREAS[t.id]; if (!sid) return;
    var s = state(sid); if (!els(sid, s)) return;
    if (!s.H) measureH(s);
    var max = Math.max(0, t.scrollHeight - t.clientHeight);
    var y = Math.max(0, Math.min(max, t.scrollTop)); // 오버스크롤(바운스) 구간은 끝 값으로 고정
    var d = y - s.last; s.last = y;
    var o = Math.max(0, Math.min(s.H, s.target + d));
    s.target = Math.min(o, y); // 스크롤한 거리보다 더 숨기지 않음 → 맨 위에서는 항상 전부 보임
    if (!s.raf) s.raf = requestAnimationFrame(function () { tick(sid); });
  }, { capture: true, passive: true });

  function init() {
    Object.keys(AREAS).forEach(function (aid) {
      var sid = AREAS[aid], screen = document.getElementById(sid); if (!screen) return;
      var s = state(sid), g = screen.querySelector('.rk-hdr'); if (!g) return;
      function measure() {
        var h = g.offsetHeight;
        if (h > 0) { screen.style.setProperty('--rk-hdr-h', h + 'px'); s.H = 0; } // 화면이 숨겨진 동안(0)은 무시, 다음 스크롤에서 다시 측정
      }
      measure();
      if (window.ResizeObserver) new ResizeObserver(measure).observe(g);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
