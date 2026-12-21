/**
 * 화면 상단 '<' 뒤로 가기: 화면 이동 기록을 스스로 쌓아 두고(showScreen 체인과 무관하게 .screen 의 표시 변화를 관찰),
 * window.stelvioScreenBack() 이 직전 화면으로 돌려보낸다. 이미 지나온 화면으로 다시 가면 그 뒤 기록은 버린다(탭 왕복 방지).
 */
(function () {
  var stack = [], cur = null, backing = false, raf = 0;
  var BTN_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';

  function activeId() {
    var a = document.querySelector('.screen.active');
    return a && a.id ? a.id : null;
  }
  function check() {
    raf = 0;
    var id = activeId();
    if (!id || id === cur) return;
    if (cur && !backing) {
      var i = stack.lastIndexOf(id);
      if (i >= 0) stack.length = i; else { stack.push(cur); if (stack.length > 30) stack.shift(); }
    }
    backing = false;
    cur = id;
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(check); }

  window.stelvioScreenBack = function () {
    var ov = document.querySelector('.screen.hv2-ov, .screen.hv2-pane'); // 홈 2 위 오버레이(훈련 준비 등)는 닫으면 홈 2
    if (ov && typeof window.showScreen === 'function') { window.showScreen('sportCategoryScreen'); return; }
    var prev = stack.length ? stack[stack.length - 1] : null;
    if (prev && prev !== cur) {
      stack.pop(); backing = true;
      if (typeof window.showScreen === 'function') window.showScreen(prev);
      return;
    }
    var run = window.sportCategoryRoutes && window.sportCategoryRoutes.getActiveSport && window.sportCategoryRoutes.getActiveSport() === 'run';
    var fn = run ? window.enterRunBasecamp : window.enterCycleBasecamp;
    if (typeof fn === 'function') fn(); else if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen');
  };
  window.stelvioScreenBackBtnHtml = BTN_SVG;

  function init() {
    var mo = new MutationObserver(schedule);
    document.querySelectorAll('.screen').forEach(function (s) { mo.observe(s, { attributes: true, attributeFilter: ['class', 'style'] }); });
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-screen-back]')) { e.preventDefault(); window.stelvioScreenBack(); }
    });
    check();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
