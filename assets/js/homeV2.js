/* 메인 홈 2 (새 디자인). 기존 홈(#sportCategoryScreen)은 그대로 두고, 켜져 있을 때만 홈 이동을 이 화면으로 돌린다.
 * 기본: 관리자만 켜짐. 켜기: ?home=2 (이 기기에 기억) · 끄기: ?home=1 · 모두에게 켜려면 DEFAULT_ON 을 true 로. */
(function () {
  'use strict';
  var DEFAULT_ON = false, KEY = 'stelvio_home_v2';
  try {
    var q = new URLSearchParams(location.search).get('home');
    if (q === '2') localStorage.setItem(KEY, '1'); else if (q === '1') localStorage.setItem(KEY, '0');
  } catch (e) {}
  // 기본값: 관리자만 홈 2. ?home=2 / ?home=1 로 정한 기기별 선택이 있으면 그것이 우선
  function isAdmin() {
    try {
      var g = typeof getLoginUserGrade === 'function' ? String(getLoginUserGrade()) : (typeof getViewerGrade === 'function' ? String(getViewerGrade()) : '2');
      return typeof window.isStelvioAdminGrade === 'function' ? !!window.isStelvioAdminGrade(g) : g.trim() === '1';
    } catch (e) { return false; }
  }
  function on() { try { var v = localStorage.getItem(KEY); return v === null ? (DEFAULT_ON || isAdmin()) : v === '1'; } catch (e) { return DEFAULT_ON || isAdmin(); } }
  window.stelvioHomeV2On = on;

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function rpc(name, args) {
    var fn = window.stelvioSupabaseRpc ? Promise.resolve(window.stelvioSupabaseRpc)
      : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
    return fn.then(function (f) { return f(name, args); });
  }
  function call(name) { var a = [].slice.call(arguments, 1); if (typeof window[name] === 'function') return window[name].apply(window, a); if (typeof window.showToast === 'function') window.showToast('지금은 열 수 없어요'); }
  var ic = function (d) { return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>'; };
  var P = {
    home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', rec: 'M5 20V10M12 20V4M19 20v-7', play: 'M8 5.5v13l11-6.5z', plaza: 'M4 5h16v11H9l-5 4z', me: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
    rank: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0zM7 6H4a3 3 0 003 4M17 6h3a3 3 0 01-3 4', crew: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20a6 6 0 0112 0M17 11a3 3 0 100-6M21 20a6 6 0 00-4-5.6',
    map: 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14', chart: 'M4 19h16M6 15l4-5 3 3 5-7', bell: 'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0', indoor: 'M3 6h18v11H3zM8 21h8M12 17v4'
  };

  var sport = (function () { try { return localStorage.getItem('stelvio_home_sport') === 'RUN' ? 'RUN' : 'CYCLE'; } catch (e) { return 'CYCLE'; } })();
  var week = null, poll = null, news = null, loaded = false;

  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function loadWeek() {
    var now = new Date(), dow = (now.getDay() + 6) % 7; // 월요일 시작
    var mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow), lastMon = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - 7), sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    return rpc('fn_my_ride_logs', { p_start: ymd(lastMon), p_end: ymd(sun), p_limit: 500, p_ascending: false }).then(function (r) {
      var rows = (r && r.rows) || [], m0 = ymd(mon);
      function sum(isRun, thisWeek) {
        var o = { km: 0, sec: 0, tss: 0 };
        rows.forEach(function (x) {
          var run = /run/i.test(x.activity_type || '') && !/virtual/i.test(x.activity_type || '') ? true : /virtualrun|trailrun/i.test(x.activity_type || '');
          if (run !== isRun) return;
          if ((String(x.ride_date) >= m0) !== thisWeek) return;
          o.km += Number(x.distance_km) || 0; o.sec += Number(x.duration_sec) || 0; o.tss += Number(x.tss) || 0;
        });
        return o;
      }
      week = { CYCLE: { now: sum(false, true), prev: sum(false, false) }, RUN: { now: sum(true, true), prev: sum(true, false) } };
    }).catch(function () { week = false; });
  }
  function loadSide() {
    rpc('fn_community_poll_today', {}).then(function (r) { poll = (r && r.poll) || false; render(); }).catch(function () { poll = false; });
    rpc('fn_community_thread_list', { p_type: 'talk', p_board: null, p_sub: null, p_limit: 3, p_offset: 0 }).then(function (r) { news = (r && r.items) || []; render(); }).catch(function () { news = []; });
  }
  function hm(sec) { var m = Math.round(sec / 60); return m >= 60 ? Math.floor(m / 60) + '시간 ' + (m % 60) + '분' : m + '분'; }

  function authUser() { try { return typeof resolveAuthBarAuthUser === 'function' ? resolveAuthBarAuthUser() : null; } catch (e) { return null; } }
  function loggedIn() { try { return typeof isAuthBarLoggedIn === 'function' && !!isAuthBarLoggedIn(authUser()); } catch (e) { return false; } }
  function userName() { try { return loggedIn() && typeof resolveAuthBarUserName === 'function' ? String(resolveAuthBarUserName(authUser()) || '') : ''; } catch (e) { return ''; } }

  function render() {
    var root = $('homeV2Body'); if (!root) return;
    var run = sport === 'RUN', li = loggedIn(), nm = userName();
    var d = new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
    var w = week && week[sport], cur = w && w.now, prv = w && w.prev;
    var statCard;
    if (week === null) statCard = '<p class="hv2__empty">이번 주 기록을 불러오는 중…</p>';
    else if (!w) statCard = '<p class="hv2__empty">기록을 불러오지 못했어요. 잠시 후 다시 열어 주세요.</p>';
    else {
      var diff = cur.km - prv.km, pct = prv.km > 0 ? Math.min(100, Math.round(cur.km / prv.km * 100)) : (cur.km > 0 ? 100 : 0);
      var cmp = prv.km > 0 ? '지난주보다 ' + Math.abs(diff).toFixed(1) + 'km ' + (diff >= 0 ? '더 달렸어요' : '덜 달렸어요') : (cur.km > 0 ? '지난주 기록이 없어 비교할 수 없어요' : '이번 주 첫 ' + (run ? '러닝' : '라이딩') + '을 시작해 보세요');
      statCard = '<p class="hv2__big">' + cur.km.toFixed(1) + '<small>km</small></p><p class="hv2__cmp">' + esc(cmp) + '</p>' +
        '<div class="hv2__bar" role="img" aria-label="지난주 거리의 ' + pct + '%"><i style="width:' + pct + '%"></i></div>' +
        '<div class="hv2__stats"><div><span>시간</span><b>' + (cur.sec ? hm(cur.sec) : '-') + '</b></div><div><span>' + (run ? '평균 페이스' : 'TSS') + '</span><b>' +
        (run ? (cur.km > 0 && cur.sec ? Math.floor(cur.sec / cur.km / 60) + "'" + String(Math.round(cur.sec / cur.km % 60)).padStart(2, '0') + '"' : '-') : (cur.tss ? Math.round(cur.tss) : '-')) +
        '</b></div><div><span>지난주</span><b>' + prv.km.toFixed(1) + 'km</b></div></div>';
    }
    var pollCard = '';
    if (poll && poll.question) {
      pollCard = '<section class="hv2__card hv2__poll" aria-labelledby="hvPoll"><h2 id="hvPoll">오늘의 질문</h2><q>' + esc(poll.question) + '</q><div class="hv2__opts">' +
        (poll.options || []).slice(0, 4).map(function (o) { return '<button type="button" data-hv="plaza">' + esc(o) + '</button>'; }).join('') + '</div></section>';
    }
    var newsCard = '<section class="hv2__card" aria-labelledby="hvNews"><div class="hv2__row"><h2 id="hvNews">광장 새 소식</h2><button type="button" class="hv2__more" data-hv="plaza">광장 가기</button></div>' +
      (news === null ? '<p class="hv2__empty">불러오는 중…</p>' : news.length ? '<ul class="hv2__news">' + news.map(function (t) { return '<li><button type="button" data-hv="plaza"><em>이야기</em><span>' + esc(t.title || '') + '</span></button></li>'; }).join('') + '</ul>' : '<p class="hv2__empty">아직 새 이야기가 없어요.</p>') + '</section>';
    root.className = 'hv2__scroll' + (run ? ' hv2__run' : '');
    root.innerHTML =
      '<header class="hv2__head"><div class="hv2__who"><img class="hv2__logo" src="assets/img/stelvio.svg" alt="STELVIO AI" width="52" height="52"><div><p class="hv2__date">' + esc(d) + '</p><h1 class="hv2__name">' +
      (li ? '안녕하세요, ' + esc(nm || '라이더') + '님' : 'STELVIO에 오신 걸 환영해요') + '</h1></div></div></header>' +
      (li ? '' : '<div class="hv2__login"><button type="button" data-hv="login">로그인</button></div>') +
      '<div class="hv2__seg" role="tablist" aria-label="종목"><button type="button" role="tab" data-hv="sport" data-s="CYCLE" aria-selected="' + !run + '">CYCLE</button><button type="button" role="tab" data-hv="sport" data-s="RUN" aria-selected="' + run + '">RUN</button></div>' +
      '<section class="hv2__week" aria-label="이번 주"><h2>이번 주 ' + (run ? '러닝' : '라이딩') + ' 거리</h2>' + statCard + '</section>' +
      '<div class="hv2__go"><button type="button" class="is-main" data-hv="outdoor"><svg width="24" height="24" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="' + P.play + '"/></svg>' + (run ? '러닝 시작' : '라이딩 시작') + '</button>' +
      (run ? '<button type="button" class="is-sub" data-hv="crew">' + ic(P.crew) + '러닝 크루</button>' : '<button type="button" class="is-sub" data-hv="indoor">' + ic(P.indoor) + '인도어 훈련</button>') + '</div>' +
      '<nav class="hv2__quick" aria-label="바로가기">' +
      [['rank', '랭킹보드', 'ranking'], ['crew', run ? '러닝 크루' : '라이딩 모임', run ? 'crew' : 'moim'], ['map', '루트맵', 'outdoor'], ['chart', '분석', 'analysis']].map(function (q) { return '<button type="button" data-hv="' + q[2] + '"><i>' + ic(P[q[0]]) + '</i>' + q[1] + '</button>'; }).join('') + '</nav>' +
      '<section class="hv2__card" aria-labelledby="hvRank"><div class="hv2__row"><h2 id="hvRank">주간 TOP10</h2></div><button type="button" class="hv2__rank" data-hv="top10"><div><b>내 순위 확인하기</b><span>이번 주 마일리지 TOP10과 내 순위를 볼 수 있어요</span></div></button></section>' +
      pollCard + newsCard;
  }

  var sheetItems = {
    start: ['시작하기', [['outdoor', '아웃도어 라이딩·러닝'], ['indoor', '인도어 훈련'], ['outdoor', '루트맵 · 길찾기']]],
    me: ['MY', [['club', '클럽 하우스'], ['moim', '라이딩 모임'], ['crew', '러닝 크루'], ['manual', '사용 설명서'], ['cafe', 'STELVIO 카페'], ['logout', '로그아웃']]]
  };
  function openSheet(kind) {
    var s = sheetItems[kind], el = $('homeV2Sheet'); if (!s || !el) return;
    el.innerHTML = '<div class="hv2__panel" role="dialog" aria-label="' + s[0] + '"><h2>' + s[0] + '</h2>' + s[1].map(function (i) { return '<button type="button" class="item" data-hv="' + i[0] + '">' + esc(i[1]) + '</button>'; }).join('') + '<button type="button" class="close" data-hv="close">닫기</button></div>';
    el.classList.add('is-open');
  }
  function closeSheet() { var el = $('homeV2Sheet'); if (el) el.classList.remove('is-open'); }

  var actions = {
    sport: function (b) { sport = b.dataset.s === 'RUN' ? 'RUN' : 'CYCLE'; try { localStorage.setItem('stelvio_home_sport', sport); } catch (e) {} render(); },
    outdoor: function () { if (typeof window.openOutdoorRide === 'function') window.openOutdoorRide({}); },
    indoor: function () { call('showScreen', 'indoorTrainingSubScreen'); },
    ranking: function () { call('openStelvioRankingBoardModal'); },
    moim: function () { call('navigateToRidingMoimFromBasecamp'); },
    crew: function () { call('enterRunBasecamp'); },
    club: function () { call('navigateToClubHouseFromBasecamp'); },
    analysis: function () { call('showScreen', 'performanceDashboardScreen'); },
    top10: function () { call('fetchAndShowWeeklyTop10Modal', true); },
    plaza: function () { call('openCommunityHub'); },
    rec: function () { call('openCycleDashboardFromBasecamp'); },
    manual: function () { call('showScreen', 'userManualScreen'); },
    cafe: function () { var u = 'https://cafe.naver.com/stelvio'; if (typeof window.openStelvioExternalUrl === 'function') window.openStelvioExternalUrl(u); else window.open(u, '_blank', 'noopener'); },
    login: function () { call('handleLogin'); },
    logout: function () { var b = $('btnCategoryAuthLogout'); if (b) b.click(); },
    close: function () {}
  };

  function bind() {
    var scr = $('homeV2Screen'); if (!scr || scr.__bound) return; scr.__bound = true;
    scr.addEventListener('click', function (e) {
      var b = e.target.closest('[data-hv]'); if (!b) return;
      var k = b.dataset.hv;
      if (k === 'tab-start' || k === 'tab-me') { openSheet(k === 'tab-start' ? 'start' : 'me'); return; }
      if (k === 'tab-home') { var sc = $('homeV2Body'); if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      closeSheet();
      if (actions[k]) actions[k](b);
    });
    $('homeV2Sheet').addEventListener('click', function (e) { if (e.target === this) closeSheet(); });
  }

  function onShow() {
    bind(); closeSheet(); render();
    if (!loaded || week === false) { loaded = true; week = null; loadWeek().then(render); loadSide(); } else loadWeek().then(render);
  }

  // 홈으로 가는 모든 이동을 켜져 있을 때만 홈 2 로 돌린다. 다른 스크립트가 showScreen 을 다시 대입해도 항상 감싸지도록 setter 로 가로챈다.
  function wrapFn(cur) {
    if (typeof cur !== 'function' || cur.__homeV2) return cur;
    var w = function (id, skip) {
      if (id === 'sportCategoryScreen' && on()) {
        var r = cur.call(this, 'homeV2Screen', skip);
        try { onShow(); } catch (e) { console.error(e); }
        return r;
      }
      return cur.apply(this, arguments);
    };
    w.__homeV2 = true; return w;
  }
  var _show = wrapFn(window.showScreen);
  Object.defineProperty(window, 'showScreen', { configurable: true, get: function () { return _show; }, set: function (v) { _show = wrapFn(v); } });

  // 최초 진입·세션 복구는 showScreen 을 거치지 않고 DOM 으로 기존 홈을 켜기도 한다 → 켜지는 순간 홈 2 로 바꾼다
  function watchOldHome() {
    var old = document.getElementById('sportCategoryScreen'); if (!old || old.__hv2Watch) return; old.__hv2Watch = true;
    new MutationObserver(function () {
      if (on() && old.classList.contains('active') && !window.__hv2Switching) {
        window.__hv2Switching = true;
        try { window.showScreen('sportCategoryScreen', true); } finally { setTimeout(function () { window.__hv2Switching = false; }, 300); }
      }
    }).observe(old, { attributes: true, attributeFilter: ['class'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchOldHome); else watchOldHome();
})();
