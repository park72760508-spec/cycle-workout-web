/**
 * 커뮤니티 허브 1단계 — 라운지 이미지 버튼 + 공개 코스 + 최신 매물 (읽기 전용).
 * 설계: docs/superpowers/specs/2026-12-11-community-hub-design.md
 */
(function () {
  'use strict';

  var SERVICE_URL = '../market/marketService.js?v=20261023thumb'; // marketScreen.js와 같은 모듈(캐시 공유)
  var TABS = [
    { id: 'all', cls: '', label: '전체', sub: '오늘 올라온 것 모아보기', img: 'assets/img/community.png' },
    { id: 'cycle', cls: 'cycle', label: 'CYCLE', sub: '라이딩 · 업힐 · 장비', img: 'assets/img/cycling.png' },
    { id: 'run', cls: 'run', label: 'RUN', sub: '러닝 · 대회 · 신발', img: 'assets/img/running.png' },
    { id: 'route', cls: 'route', label: '루트맵', sub: '코스 · 내비 · 대중교통', mask: true },
    { id: 'market', cls: 'market', label: '중고랜드', sub: '사고 팔기', mask: true }
  ];
  var state = { tab: 'all', svc: null, cache: { courses: null, items: {} } };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function maskName(n) { n = String(n || '라이더').trim(); return n.charAt(0) + '**'; }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }

  function loadSvc() {
    if (state.svc) return Promise.resolve(state.svc);
    return import(SERVICE_URL).then(function (m) { state.svc = m; return m; });
  }

  function tileHtml(t) {
    var art = t.img
      ? '<img class="ch-tile__img" src="' + t.img + '" alt="" loading="lazy" decoding="async" />'
      : '<i class="ch-tile__mask" aria-hidden="true"></i>';
    return '<button type="button" class="ch-tile' + (t.cls ? ' ch-tile--' + t.cls : '') + '" data-tab="' + t.id +
      '" aria-pressed="' + (t.id === state.tab) + '">' + art + '<b>' + t.label + '</b><small>' + t.sub + '</small></button>';
  }

  function shell() {
    var el = $('communityHubScreen');
    if (!el || el.__chReady) return el;
    el.__chReady = true;
    el.innerHTML =
      '<div class="ch-wrap">' +
        '<div class="ch-top"><button type="button" class="ch-back" id="chBack" aria-label="뒤로 가기">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
          '<h1 class="ch-title">커뮤니티</h1></div>' +
        '<p class="ch-lede">라이더와 러너가 코스와 장비 이야기를 나누는 곳</p>' +
        '<div class="ch-lounge" id="chLounge"></div>' +
        '<div id="chBody"></div>' +
      '</div>';
    $('chBack').addEventListener('click', function () {
      if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen');
    });
    $('chLounge').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (!b) return;
      if (b.dataset.tab === 'market') { // 중고랜드는 기존 화면 그대로 연다
        if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
        else if (typeof window.showScreen === 'function') window.showScreen('marketHomeScreen');
        return;
      }
      state.tab = b.dataset.tab;
      renderLounge();
      renderBody();
    });
    $('chBody').addEventListener('click', function (e) {
      var a = e.target.closest('[data-act]');
      if (!a) return;
      if (a.dataset.act === 'market') {
        if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      } else if (a.dataset.act === 'route') {
        if (typeof window.openOutdoorRide === 'function') window.openOutdoorRide({});
      } else if (a.dataset.act === 'item') {
        if (typeof window.openMarketItemDetail === 'function') window.openMarketItemDetail(a.dataset.id);
        else if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      }
    });
    return el;
  }

  function renderLounge() {
    $('chLounge').innerHTML = TABS.map(tileHtml).join('');
  }

  function coursesHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) return '<div class="ch-empty">아직 공개된 코스가 없어요. 루트맵에서 첫 코스를 공유해 보세요.</div>';
    return list.slice(0, 5).map(function (c) {
      var km = (Number(c.distance_m) || 0) / 1000;
      return '<button type="button" class="ch-course" data-act="route"><span class="ch-course__ico"><i></i></span>' +
        '<span><strong>' + esc(c.title || '이름 없는 코스') + '</strong><small>' + esc(maskName(c.owner_name)) + '님이 공유</small></span>' +
        '<span class="ch-course__km">' + (km ? km.toFixed(1) : '-') + '<small>km</small></span></button>';
    }).join('');
  }

  function itemsHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) return '<div class="ch-empty">아직 올라온 매물이 없어요.</div>';
    return '<div class="ch-rail">' + list.map(function (it) {
      var full = (it.images && it.images[0]) || 'assets/img/profile-placeholder.svg';
      var img = state.svc && state.svc.marketThumbUrl ? state.svc.marketThumbUrl(full) : full;
      return '<button type="button" class="ch-item' + (it.status === 'SOLD' ? ' ch-item--sold' : '') + '" data-act="item" data-id="' + esc(it.id) + '">' +
        '<img class="ch-item__img" src="' + esc(img) + '"' + (img !== full ? ' data-full="' + esc(full) + '" onerror="this.onerror=null;this.src=this.dataset.full"' : '') + ' alt="" loading="lazy" decoding="async" />' +
        '<span class="ch-item__body"><strong>' + esc(it.title) + '</strong><span class="ch-item__price">' + won(it.price) + '</span></span></button>';
    }).join('') + '</div>';
  }

  function renderBody() {
    var tab = state.tab;
    var showCourse = tab !== 'market';
    var cat = tab === 'cycle' ? 'CYCLE' : tab === 'run' ? 'RUN' : '';
    var items = state.cache.items[cat];
    $('chBody').innerHTML =
      (showCourse ? '<section class="ch-sec"><div class="ch-sec__head"><h2>지금 뜨는 코스</h2><button type="button" data-act="route">루트맵에서 보기</button></div>' + coursesHtml(state.cache.courses) + '</section>' : '') +
      '<section class="ch-sec"><div class="ch-sec__head"><h2>방금 올라온 매물</h2><button type="button" data-act="market">중고랜드 전체</button></div>' + itemsHtml(items) + '</section>' +
      '<section class="ch-sec"><div class="ch-soon"><h3>곧 열려요</h3><p>주행 기록을 한 번에 자랑하고, 궁금한 걸 물어보는 공간을 준비하고 있어요.</p>' +
        '<span>기록 자랑</span><span>물어보기</span><span>이야기</span></div></section>';
    loadData(cat);
  }

  function loadData(cat) {
    var tabAtCall = state.tab;
    if (state.tab !== 'market' && state.cache.courses === null) {
      state.cache.courses = false; // 요청 중 표시(재요청 방지)
      var rpc = window.stelvioSupabaseRpc ? Promise.resolve(window.stelvioSupabaseRpc)
        : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
      rpc.then(function (fn) { return fn('fn_route_course_list', { p_scope: 'public' }); }).then(function (r) {
        state.cache.courses = (r && r.items) || [];
      }).catch(function () { state.cache.courses = []; }).then(function () { if (state.tab === tabAtCall) renderBody(); });
    }
    if (state.cache.items[cat] === undefined) {
      state.cache.items[cat] = null;
      loadSvc().then(function (s) { return s.listMarketItems({ category: cat || undefined, limit: 8 }); })
        .then(function (rows) { state.cache.items[cat] = rows || []; })
        .catch(function () { state.cache.items[cat] = []; })
        .then(function () { if (state.cache.items[cat] && state.tab === tabAtCall) renderBody(); });
    }
  }

  window.openCommunityHub = function () {
    shell();
    renderLounge();
    renderBody();
    if (typeof window.showScreen === 'function') window.showScreen('communityHubScreen');
    var el = $('communityHubScreen');
    if (el) el.scrollTop = 0;
  };
})();
