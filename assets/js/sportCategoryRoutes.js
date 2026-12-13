/**
 * 스포츠 카테고리(CYCLE/RUN) → 베이스캠프 라우팅
 */
(function () {
  'use strict';

  var SPORT_KEY = 'stelvioActiveSport';

  function getActiveSport() {
    if (window.__stelvioActiveSport === 'run' || window.__stelvioActiveSport === 'cycle') {
      return window.__stelvioActiveSport;
    }
    try {
      var s = sessionStorage.getItem(SPORT_KEY);
      if (s === 'run' || s === 'cycle') return s;
    } catch (e) {}
    return 'cycle';
  }

  function setActiveSport(sport) {
    var s = sport === 'run' ? 'run' : 'cycle';
    window.__stelvioActiveSport = s;
    try {
      sessionStorage.setItem(SPORT_KEY, s);
    } catch (e2) {}
  }

  function isCycleSportActive() {
    return getActiveSport() === 'cycle';
  }

  /** CYCLE 주간 마일리지 TOP10 — RUN 베이스캠프·카테고리 화면에서는 자동 표시하지 않음 */
  function shouldAutoShowCycleWeeklyTop10Modal() {
    return isCycleSportActive();
  }

  function showSportCategoryScreen() {
    if (typeof showScreen === 'function') showScreen('sportCategoryScreen');
  }

  function enterCycleBasecamp() {
    window.__compFromHub = false;
    setActiveSport('cycle');
    if (typeof showScreen === 'function') showScreen('basecampScreen');
  }

  /** 홈 > CYCLE: 베이스캠프를 거치지 않고 '분석 / 인도어 훈련' 2택 오버레이로 바로 연결(베이스캠프 화면은 숨김 상태로 유지) */
  var CYCLE_PICKS = [
    { go: 'performanceDashboardScreen', img: 'assets/img/analysis-btn.svg', label: '분석' },
    { go: 'indoorTrainingSubScreen', img: 'assets/img/m(03).svg', label: '인도어 훈련' }
  ];
  function closeCycleChooser() {
    var o = document.getElementById('cycleChooser');
    if (o) o.remove();
    document.removeEventListener('keydown', onChooserKey, true);
  }
  function onChooserKey(e) { if (e.key === 'Escape') closeCycleChooser(); }
  function openCycleChooser() {
    window.__compFromHub = false;
    setActiveSport('cycle');
    closeCycleChooser();
    var o = document.createElement('div');
    o.id = 'cycleChooser';
    o.setAttribute('role', 'dialog');
    o.setAttribute('aria-modal', 'true');
    o.setAttribute('aria-label', 'CYCLE 메뉴 선택');
    o.innerHTML = '<div class="cc-row">' + CYCLE_PICKS.map(function (c, i) {
      return '<button type="button" class="cc-item" data-go="' + c.go + '" style="--i:' + i + '" aria-label="' + c.label + '">' +
        '<span class="cc-glow" aria-hidden="true"></span><img src="' + encodeURI(c.img) + '" alt="" decoding="async" draggable="false" /></button>';
    }).join('') + '</div>' +
      '<button type="button" class="cc-close" data-cc-close="1" aria-label="닫기"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    o.addEventListener('click', function (e) {
      var b = e.target.closest('.cc-item');
      if (!b) { if (!e.target.closest('.cc-row') || e.target.closest('[data-cc-close]')) closeCycleChooser(); return; }
      if (o.classList.contains('is-picked')) return;
      o.classList.add('is-picked'); b.classList.add('is-chosen');
      setTimeout(function () { closeCycleChooser(); if (typeof showScreen === 'function') showScreen(b.dataset.go); }, 340);
    });
    document.addEventListener('keydown', onChooserKey, true);
    document.body.appendChild(o);
    var f = o.querySelector('.cc-item'); if (f) f.focus({ preventScroll: true });
  }

  function showRunServiceComingSoonModal() {
    var modal = document.getElementById('runServiceComingSoonModal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }
  }

  function closeRunServiceComingSoonModal() {
    var modal = document.getElementById('runServiceComingSoonModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
    document.body.style.overflow = '';
  }

  function enterRunBasecamp() {
    window.__compFromHub = false;
    setActiveSport('run');
    try {
      // RUN 주간 TOP10은 독립 플래그(__runWeeklyTop10AutoShownSession)로 표시된다.
      // 공유 플래그 __basecampShownAfterAuth 는 CYCLE 주간 TOP10 게이트가 사용하므로
      // RUN 진입 시 지우지 않는다(지우면 RUN 방문 후 CYCLE 팝업이 뜨지 않음).
      window.__deferWeeklyTop10UntilIntegratedDismiss = false;
    } catch (eRunTop) {}
    if (typeof showScreen === 'function') showScreen('runBasecampScreen');
  }

  /** 하단 네비 홈 — 선택한 스포츠 베이스캠프 */
  function goHomeBasecamp() {
    if (getActiveSport() === 'run') enterRunBasecamp();
    else enterCycleBasecamp();
  }

  /** 인증 완료·앱 셸 진입 시 카테고리 화면 */
  function routeAfterAuth() {
    showSportCategoryScreen();
  }

  function getHomeScreenId() {
    return getActiveSport() === 'run' ? 'runBasecampScreen' : 'basecampScreen';
  }

  /** CYCLE: 라이딩 기록 / RUN: Run 기록 */
  function openJournalForActiveSport() {
    if (getActiveSport() === 'run') {
      if (typeof showScreen === 'function') showScreen('runTrainingJournalScreen');
    } else if (typeof showScreen === 'function') {
      showScreen('trainingJournalScreen');
    }
  }

  /** 오픈 라이딩·러닝 크루 — 베이스캠프 진입 카테고리 (세션 유지) */
  function setOpenRidingMoimCategory(category) {
    var c = String(category || '').trim().toUpperCase() === 'RUN' ? 'RUN' : 'CYCLE';
    window.__openRidingMoimCategory = c;
    if (c === 'RUN') setActiveSport('run');
    else setActiveSport('cycle');
    return c;
  }

  function resolveOpenRidingMoimCategory() {
    try {
      var pinned = String(window.__openRidingMoimCategory || '').trim().toUpperCase();
      if (pinned === 'RUN' || pinned === 'CYCLE') return pinned;
    } catch (ePin) {}
    return getActiveSport() === 'run' ? 'RUN' : 'CYCLE';
  }

  /** CYCLE 베이스캠프 → 라이딩 모임 */
  function navigateToRidingMoimFromBasecamp() {
    setOpenRidingMoimCategory('CYCLE');
    try {
      window.__rideMoimIntroFromBasecampPending = true;
    } catch (eIntro) {}
    if (typeof showScreen === 'function') showScreen('openRidingRoomScreen');
  }

  /** RUN 베이스캠프 → 러닝 크루 (동일 화면, RUN UI) */
  function navigateToRunCrewFromBasecamp() {
    setOpenRidingMoimCategory('RUN');
    if (typeof showScreen === 'function') showScreen('openRidingRoomScreen');
  }

  /** RUN 베이스캠프 → 대시보드(분석) */
  /** RUN 베이스캠프 '나의 기록' → RUN 기록(훈련 일지) 화면 (2026-10-24, 예전엔 분석 대시보드로 연결) */
  function openRunJournalFromBasecamp() {
    setActiveSport('run');
    if (typeof showScreen === 'function') showScreen('runTrainingJournalScreen');
  }

  function openRunDashboardFromBasecamp() {
    setActiveSport('run');
    if (typeof showScreen === 'function') showScreen('runDashboardScreen');
  }

  /**
   * RUN 베이스캠프 → 대회. competitionScreen.js의 getActiveCompetitionCategory()가
   * getActiveSport()로 RUN/CYCLE 대회를 필터링하므로, 진입 전 반드시 setActiveSport('run')로
   * 재확인해야 한다(하단 네비 '대회' 탭과 동일한 hubNavGoCompetition 로직 재사용).
   */
  function openCompetitionFromRunBasecamp() {
    setActiveSport('run');
    if (typeof showScreen === 'function') {
      showScreen('competitionScreen');
      if (typeof window.competitionScreenInit === 'function') setTimeout(window.competitionScreenInit, 150);
    }
  }

  /** CYCLE 베이스캠프 → 대회 (RUN과 동일 화면, CYCLE 카테고리로 필터) */
  function openCompetitionFromCycleBasecamp() {
    setActiveSport('cycle');
    if (typeof showScreen === 'function') {
      showScreen('competitionScreen');
      if (typeof window.competitionScreenInit === 'function') setTimeout(window.competitionScreenInit, 150);
    }
  }

  /** CYCLE 베이스캠프 → 나의 기록(라이딩 기록) */
  function openCycleDashboardFromBasecamp() {
    setActiveSport('cycle');
    if (typeof showScreen === 'function') showScreen('trainingJournalScreen');
  }

  /** 모임 화면 홈 버튼 — 진입 카테고리 기준 베이스캠프 */
  function goOpenRidingMoimHomeBasecamp() {
    if (resolveOpenRidingMoimCategory() === 'RUN') enterRunBasecamp();
    else enterCycleBasecamp();
  }

  /** CYCLE·RUN 공통: 환경설정 상단에 로그인 본인 프로필 카드 표시 (관리자·일반 회원 공통) */
  function shouldShowSettingsProfileCard() {
    return true;
  }

  window.sportCategoryRoutes = {
    getActiveSport: getActiveSport,
    setActiveSport: setActiveSport,
    isCycleSportActive: isCycleSportActive,
    shouldAutoShowCycleWeeklyTop10Modal: shouldAutoShowCycleWeeklyTop10Modal,
    showSportCategoryScreen: showSportCategoryScreen,
    enterCycleBasecamp: enterCycleBasecamp,
    openCycleChooser: openCycleChooser,
    enterRunBasecamp: enterRunBasecamp,
    goHomeBasecamp: goHomeBasecamp,
    routeAfterAuth: routeAfterAuth,
    getHomeScreenId: getHomeScreenId,
    openJournalForActiveSport: openJournalForActiveSport,
    setOpenRidingMoimCategory: setOpenRidingMoimCategory,
    resolveOpenRidingMoimCategory: resolveOpenRidingMoimCategory,
    navigateToRidingMoimFromBasecamp: navigateToRidingMoimFromBasecamp,
    navigateToRunCrewFromBasecamp: navigateToRunCrewFromBasecamp,
    openRunDashboardFromBasecamp: openRunDashboardFromBasecamp,
    openCompetitionFromRunBasecamp: openCompetitionFromRunBasecamp,
    openCompetitionFromCycleBasecamp: openCompetitionFromCycleBasecamp,
    openCycleDashboardFromBasecamp: openCycleDashboardFromBasecamp,
    goOpenRidingMoimHomeBasecamp: goOpenRidingMoimHomeBasecamp,
    shouldShowSettingsProfileCard: shouldShowSettingsProfileCard
  };

  window.enterCycleBasecamp = enterCycleBasecamp;
  window.openCycleChooser = openCycleChooser;
  window.enterRunBasecamp = enterRunBasecamp;
  window.showSportCategoryScreen = showSportCategoryScreen;
  window.stelvioShouldAutoShowCycleWeeklyTop10Modal = shouldAutoShowCycleWeeklyTop10Modal;
  window.routeAfterAuth = routeAfterAuth;
  window.goHomeBasecamp = goHomeBasecamp;
  window.openJournalForActiveSport = openJournalForActiveSport;
  window.setOpenRidingMoimCategory = setOpenRidingMoimCategory;
  window.resolveOpenRidingMoimCategory = resolveOpenRidingMoimCategory;
  window.navigateToRidingMoimFromBasecamp = navigateToRidingMoimFromBasecamp;
  window.navigateToRunCrewFromBasecamp = navigateToRunCrewFromBasecamp;
  window.openRunDashboardFromBasecamp = openRunDashboardFromBasecamp;
  window.openRunJournalFromBasecamp = openRunJournalFromBasecamp;
  window.openCompetitionFromRunBasecamp = openCompetitionFromRunBasecamp;
  window.openCompetitionFromCycleBasecamp = openCompetitionFromCycleBasecamp;
  window.openCycleDashboardFromBasecamp = openCycleDashboardFromBasecamp;
  window.goOpenRidingMoimHomeBasecamp = goOpenRidingMoimHomeBasecamp;
  window.shouldShowSettingsProfileCard = shouldShowSettingsProfileCard;
  window.showRunServiceComingSoonModal = showRunServiceComingSoonModal;
  window.closeRunServiceComingSoonModal = closeRunServiceComingSoonModal;
})();
