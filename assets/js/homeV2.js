/* 메인 홈 2 (새 디자인). 기존 홈(#sportCategoryScreen)은 그대로 두고, 켜져 있을 때만 홈 이동을 이 화면으로 돌린다.
 * 항상 켜짐(모든 기기·사용자). 로그인 후 베이스캠프로 가는 이동도 홈 2 로 돌린다. */
(function () {
  'use strict';
  // 모든 기기·모든 사용자 항상 홈 2 (예전 ?home=1 로 저장된 '끄기' 값은 무시하고 지운다)
  try { localStorage.removeItem('stelvio_home_v2'); } catch (e) {}
  function isAdmin() {
    try {
      var g = typeof getLoginUserGrade === 'function' ? String(getLoginUserGrade()) : (typeof getViewerGrade === 'function' ? String(getViewerGrade()) : '2');
      return typeof window.isStelvioAdminGrade === 'function' ? !!window.isStelvioAdminGrade(g) : g.trim() === '1';
    } catch (e) { return false; }
  }
  function on() { return true; }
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
    ana: 'M4 19h16M7 16V9M12 16V5M17 16v-4', comp: 'M5 21V4M5 4h11l-2 4 2 4H5', tag: 'M3 12V4h8l10 10-8 8zM7.5 8.5h.01',
    rank: 'M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0zM7 6H4a3 3 0 003 4M17 6h3a3 3 0 01-3 4', crew: 'M9 11a3 3 0 100-6 3 3 0 000 6zM3 20a6 6 0 0112 0M17 11a3 3 0 100-6M21 20a6 6 0 00-4-5.6',
    map: 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14', cart: 'M3 4h3l2.4 11h9.6l2-8H7M9 20a1 1 0 100-2 1 1 0 000 2zM17 20a1 1 0 100-2 1 1 0 000 2z', bell: 'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0', indoor: 'M3 6h18v11H3zM8 21h8M12 17v4'
  };

  var SPORT_ICO = {
    CYCLE: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="16" r="3.5"/><circle cx="18.5" cy="16" r="3.5"/><path d="M5.5 16l4-8h5l4 8M9.5 8L12 16M14 5h3"/></svg>',
    RUN: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="15" cy="4.5" r="2"/><path d="M12 9l-3 3 3 3-1 5M12 9l4 2 3-1M9 12l-4 1M12.5 15l3 2 .5 3"/></svg>'
  };
  var sport = (function () { try { return localStorage.getItem('stelvio_home_sport') === 'RUN' ? 'RUN' : 'CYCLE'; } catch (e) { return 'CYCLE'; } })();
  var CAT_AGE = { Assoluto: '선수부', Bianco: '30대 이하', Rosa: '40대', Infinito: '50대', Leggenda: '60대 이상' };
  var gc = null, gcAt = 0, gcRun = null, gcRunAt = 0;
  var PGS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">', PG_L = PGS + '<path d="M15 6l-6 6 6 6"/></svg>', PG_R = PGS + '<path d="M9 6l6 6-6 6"/></svg>';
  var mkItems = {}, mkReq = {};
  var dealsOpen = false, dealCat = '', dealPg = 0;
  var week = null, poll = null, news = null, newsQ = null, newsR = null, newsRpg = 0, newsRtotal = 0, newsRopen = 0, newsRcm = {}, newsSp = '', loaded = false, rank = null, deals = null;

  // 알림 종: 모임 초대·친구 요청·클럽 가입 승인(앱 배지 집계) + 중고랜드 거래·키워드 알림
  var mk = { deals: 0, alerts: 0 }, mkAt = 0;
  function notiItems() {
    var c = window.stelvioBasecampBadgeCounts || {}, l = [];
    var cy = (c.ridesCycle || 0) + (c.crewInviteCycle || 0), ru = (c.ridesRun || 0) + (c.crewInviteRun || 0);
    if (cy) l.push({ k: 'moim', t: '라이딩 모임 초대', n: cy });
    if (ru) l.push({ k: 'crew', t: '러닝 모임 초대', n: ru });
    if (c.friends) l.push({ k: sport === 'RUN' ? 'crew' : 'moim', t: '친구 요청', n: c.friends });
    if (c.groups) l.push({ k: 'club', t: '클럽 가입 승인 요청', n: c.groups });
    if (mk.deals) l.push({ k: 'ndeal', t: '중고랜드 구매·거래 요청', n: mk.deals });
    if (mk.alerts) l.push({ k: 'nalert', t: '중고랜드 키워드 알림', n: mk.alerts });
    if (mk.tracker) l.push({ k: 'ntrk', t: '중고랜드 배송조회 키 갱신 필요', n: mk.tracker });
    return l;
  }
  function bellHtml() {
    var n = notiItems().length;
    return '<button type="button" class="hv2__ibtn hv2__bell' + (n ? '' : ' is-off') + '" id="hv2Bell" data-hv="bell" aria-label="' + (n ? '새 알림 ' + n + '종류' : '알림 없음') + '">' +
      ic('M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0') + (n ? '<i class="hv2__dot" aria-hidden="true"></i>' : '') + '</button>';
  }
  function updateBell() { var b = $('hv2Bell'); if (b) b.outerHTML = bellHtml(); }
  function loadMarketNoti() {
    if (!loggedIn() || !window.stelvioMarketNotiCounts || Date.now() - mkAt < 180000) return;
    mkAt = Date.now();
    window.stelvioMarketNotiCounts().then(function (r) { mk = r; updateBell(); }).catch(function () {});
  }
  window.addEventListener('stelvio-badge-counts-updated', updateBell);

  // 홈 2 날씨 카드: 루트맵 날씨와 같은 로직(outdoorWeather.js)을 펼친 상태로
  var HW = null, wxLocAt = 0;
  function wxReverse(lat, lng) { return typeof window.stelvioReverseRegion === 'function' ? window.stelvioReverseRegion(lat, lng) : Promise.reject(new Error('no reverse')); }
  function wxUse(lat, lng) { HW.state.loc = ''; HW.update(lat, lng, wxReverse); HW.render(); }
  function wxLocate(force) {
    if (!loggedIn() || !window.createOutdoorWeather) return;
    if (!HW) HW = window.createOutdoorWeather({ home: true, el: function () { return $('hv2Weather'); } });
    HW.render();
    var now = Date.now();
    if (!force && now - wxLocAt < 60000) return;
    var c = null; try { c = JSON.parse(localStorage.getItem('stelvio_home_ll') || 'null'); } catch (e) {}
    if (c && now - c.t < 600000) wxUse(c.lat, c.lng);
    function ask() {
      wxLocAt = Date.now();
      if (!navigator.geolocation) { HW.state.loc = 'denied'; HW.render(); return; }
      navigator.geolocation.getCurrentPosition(function (p) {
        var lat = p.coords.latitude, lng = p.coords.longitude;
        try { localStorage.setItem('stelvio_home_ll', JSON.stringify({ lat: lat, lng: lng, t: Date.now() })); } catch (e) {}
        wxUse(lat, lng);
      }, function () { if (!HW.state.region) { HW.state.loc = 'denied'; HW.render(); } }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
    }
    if (force || !navigator.permissions || !navigator.permissions.query) { ask(); return; }
    navigator.permissions.query({ name: 'geolocation' }).then(function (st) {
      if (st.state === 'granted') ask();
      else if (st.state === 'denied') { if (!HW.state.region) { HW.state.loc = 'denied'; HW.render(); } }
      else ask(); // 'prompt': 클릭 없이 바로 위치 요청(루트맵과 같은 방식)
    }, ask);
  }

  // 이동해도 갱신되도록: 앱 복귀 시 + 홈2가 보이는 동안 3분마다 위치 재확인
  function wxRefresh() { var w = $('hv2Weather'); if (w && w.offsetParent) wxLocate(false); }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wxRefresh(); });
  window.addEventListener('pageshow', wxRefresh);
  setInterval(wxRefresh, 180000);

  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function loadWeek() {
    var now = new Date(), dow = (now.getDay() + 6) % 7; // 월요일 시작
    var mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow), lastMon = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() - 7), sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    return rpc('fn_my_ride_logs', { p_start: ymd(lastMon), p_end: ymd(sun), p_limit: 500, p_ascending: false }).then(function (r) {
      var rows = (r && r.rows) || [], m0 = ymd(mon);
      // 나의 기록과 같은 기준: 같은 날 같은 훈련이 STRAVA·Garmin·STELVIO 로 중복 저장돼도 한 출처만 반영
      // (STRAVA > Garmin > STELVIO). Garmin 로그도 source='strava' 로 저장되므로 activity_id 로 구분.
      function srcRank(x) {
        if (String(x.activity_id || '').indexOf('garmin-') === 0) return 1;
        return String(x.source || '').toLowerCase() === 'strava' ? 2 : 0;
      }
      function isRunRow(x) { var t = x.activity_type || ''; return /run/i.test(t) && !/virtual/i.test(t) ? true : /virtualrun|trailrun/i.test(t); }
      var best = {};
      rows.forEach(function (x) { var k = String(x.ride_date) + (isRunRow(x) ? 'R' : 'C'); best[k] = Math.max(best[k] || 0, srcRank(x) + 1); });
      rows = rows.filter(function (x) { return srcRank(x) + 1 === best[String(x.ride_date) + (isRunRow(x) ? 'R' : 'C')]; });
      function sum(isRun, thisWeek) {
        var o = { km: 0, sec: 0, tss: 0, n: 0, kcal: 0 };
        rows.forEach(function (x) {
          var run = /run/i.test(x.activity_type || '') && !/virtual/i.test(x.activity_type || '') ? true : /virtualrun|trailrun/i.test(x.activity_type || '');
          if (run !== isRun) return;
          if ((String(x.ride_date) >= m0) !== thisWeek) return;
          o.n++; o.km += Number(x.distance_km) || 0; o.sec += Number(x.duration_sec) || 0; o.tss += Number(x.tss) || 0;
          o.kcal += Number(x.calories) || Number(x.kilojoules) || 0; // 칼로리 미수집 기록은 일량(kJ≈kcal)으로 대체
        });
        return o;
      }
      week = { CYCLE: { now: sum(false, true), prev: sum(false, false) }, RUN: { now: sum(true, true), prev: sum(true, false) } };
    }).catch(function () { week = false; });
  }
  // 종합(GC) 순위: 랭킹보드 GC 탭과 같은 getPeakPowerRanking?duration=gc (공용 스냅샷 캐시를 탄다)
  function loadGc() {
    var uid = window.currentUser && window.currentUser.id;
    if (!uid || Date.now() - gcAt < 300000) return Promise.resolve();
    gcAt = Date.now();
    var u = 'https://us-central1-stelvio-ai.cloudfunctions.net/getPeakPowerRanking?gender=all&duration=gc&period=monthly&gfVer=7' +
      (typeof window.stelvioGetRankingReadSourceSync === 'function' ? '&readDb=' + encodeURIComponent(window.stelvioGetRankingReadSourceSync()) : '');
    return fetch(u).then(function (r) { return r.json(); }).then(function (d) {
      var all = (d && d.byCategory && d.byCategory.Supremo) || (d && d.entries) || [];
      var me = all.filter(function (x) { return String(x.userId) === String(uid); })[0];
      if (!me) { gc = false; return; }
      var cl = (d.byCategory && d.byCategory[me.ageCategory]) || [], cm = cl.filter(function (x) { return String(x.userId) === String(uid); })[0];
      gc = { rank: me.rank, chg: Number(me.rankChange) || 0, score: Number(me.gcScore) || 0, cat: me.ageCategory, catRank: cm ? cm.rank : null, catChg: cm ? Number(cm.rankChange) || 0 : 0 };
    }).catch(function () { gc = false; gcAt = 0; });
  }
  // RUN 종합(600점 만점) 순위: 러닝 랭킹보드와 같은 리더보드 데이터·같은 목록 로직
  function loadGcRun() {
    var A = window.runningRankingApi, D = window.runningRankingData;
    if (!A || !D || Date.now() - gcRunAt < 300000) return Promise.resolve();
    gcRunAt = Date.now();
    return A.fetchLeaderboard({}).then(function (res) {
      if (!res || !res.success) { gcRun = false; gcRunAt = 0; return; }
      var rows = res.rows || [], idn = D.getViewerIdentity(rows);
      function mine(cat) {
        var l = D.buildOverallTabRankedListWithMovement(rows, { gender: 'all', category: cat, rankMovementByKey: res.rankMovementByKey, rankMovementSource: res.rankMovementSource, leaderboardAsOfSeoul: res.leaderboardAsOfSeoul, rankMovementAsOfSeoul: res.rankMovementAsOfSeoul });
        return l.filter(function (x) { return D.listItemMatchesViewer(x, idn); })[0] || null;
      }
      var me = mine('Supremo');
      if (!me) { gcRun = false; return; }
      var cm = me.ageCategory ? mine(me.ageCategory) : null, chg = function (x) { return x && x.rankChange != null ? Math.round(Number(x.rankChange)) || 0 : 0; };
      gcRun = { rank: me.rank, chg: chg(me), score: Number(me.value) || 0, cat: me.ageCategory, catRank: cm ? cm.rank : null, catChg: chg(cm) };
    }).catch(function () { gcRun = false; gcRunAt = 0; });
  }
  function loadSide() {
    rpc('fn_community_poll_today', {}).then(function (r) { poll = (r && r.poll) || false; render(); }).catch(function () { poll = false; });
    rpc('fn_deal_list', {}).then(function (r) { deals = (r && r.success && r.items) || []; render(); }).catch(function () { deals = []; });
    loadNews();
  }
  // 라운지 새 소식: 자유·Q&A 최신 5개 + 후기 5개(종목별). 종목을 바꾸면 다시 불러온다
  function loadNews() {
    var sp = sport === 'RUN' ? 'run' : 'cycle';
    newsSp = sp; news = newsQ = newsR = null; newsRopen = 0; newsRcm = {}; newsRpg = 0; newsRtotal = 0;
    var ok = function () { return newsSp === sp; };
    ['talk', 'qna'].forEach(function (ty) {
      rpc('fn_community_thread_list', { p_type: ty, p_board: sp, p_sub: null, p_limit: 5, p_offset: 0 })
        .then(function (r) { return (r && r.items) || []; }).catch(function () { return []; })
        .then(function (l) { if (!ok()) return; if (ty === 'talk') news = l; else newsQ = l; render(); });
    });
    loadRev(sp, 0);
  }
  // 오늘 0시(한국 시간)의 epoch ms — 후기 목록은 오늘 올라온 기록만 보여 준다
  function todayStart() { var k = new Date(Date.now() + 9 * 3600000); return Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) - 9 * 3600000; }
  // 후기는 1페이지에 5개씩 — 페이지 이동은 서버 offset 으로 가져온다
  function loadRev(sp, pg) {
    var ok = function () { return newsSp === sp; };
    rpc('fn_community_review_list', { p_sport: sp, p_limit: 5, p_offset: pg * 5, p_today: true })
      .then(function (r) { if (!r || !r.success) throw new Error('x'); if (ok()) newsRtotal = Number(r.total) || 0; return r.items || []; })
      .catch(function () { return rpc('fn_community_feed', { p_sport: sp, p_days: 60, p_limit: 5 }).then(function (r) { if (ok()) newsRtotal = 0; return ((r && r.items) || []).filter(function (x) { return x.created_at && new Date(x.created_at).getTime() >= todayStart(); }).slice(0, 5); }); })
      .catch(function () { return []; })
      .then(function (l) { if (!ok()) return; newsR = l; newsRpg = pg; newsRopen = 0; render(); });
  }
  // 내 주간 순위: 기존 TOP10 모달과 같은 캐시/API(getWeeklyRanking)를 그대로 사용 — 새 서버 호출을 만들지 않는다
  function loadRank() {
    var uid = window.currentUser && window.currentUser.id;
    if (!uid || typeof window.stelvioLoadWeeklyTop10CacheEntryForTssSeed !== 'function') {
      // 로그인 직후엔 사용자 정보가 잠시 늦게 채워진다 — 최대 6초 기다렸다가 다시 시도
      if (loadRank.tries === undefined) loadRank.tries = 0;
      if (loadRank.tries++ < 20) return new Promise(function (r) { setTimeout(r, 300); }).then(loadRank);
      loadRank.tries = undefined; rank = false; return Promise.resolve();
    }
    loadRank.tries = undefined;
    var pre = typeof window.prefetchWeeklyTop10ToDeviceStorage === 'function' ? window.prefetchWeeklyTop10ToDeviceStorage(uid) : Promise.resolve();
    return Promise.resolve(pre).then(function () { return window.stelvioLoadWeeklyTop10CacheEntryForTssSeed(uid); }).then(function (d) {
      if (!d || !Array.isArray(d.ranking)) { rank = false; return; }
      var me = d.ranking.filter(function (x) { return String(x.userId) === String(uid); })[0] || d.myRank || null;
      rank = !me || !me.rank ? 'none' : { rank: me.rank, tss: Number(me.totalTss) || 0, chg: Number(me.rankChange) || 0, prev: !!(d._isPrevWeek || d.prevWeekFallback) };
    }).catch(function () { rank = false; });
  }
  function hm(sec) { var m = Math.round(sec / 60); return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'; }

  function authUser() { try { return typeof resolveAuthBarAuthUser === 'function' ? resolveAuthBarAuthUser() : null; } catch (e) { return null; } }
  function loggedIn() { try { return typeof isAuthBarLoggedIn === 'function' && !!isAuthBarLoggedIn(authUser()); } catch (e) { return false; } }
  function userName() { try { return loggedIn() && typeof resolveAuthBarUserName === 'function' ? String(resolveAuthBarUserName(authUser()) || '') : ''; } catch (e) { return ''; } }

  function avatarUrl() { var u = window.currentUser || {}; return u.profileImageUrl || u.profile_image_url || 'assets/img/profile-placeholder.svg'; }
  // 주간 목표 TSS: 대시보드와 같은 기준(훈련 등급별 target)
  function tssGoal() {
    var u = window.currentUser || {};
    var ch = typeof window.resolveChallengeForSport === 'function' ? window.resolveChallengeForSport(u, 'cycle') : u.challenge;
    var t = typeof window.getWeeklyTargetTSS === 'function' ? window.getWeeklyTargetTSS(ch || 'Fitness') : null;
    return (t && t.target) || 225;
  }
  // 흰 바탕 = 목표, 파랑 = 이번 주, 30% 연한 파랑 = 지난주. 큰 값을 먼저 깔고 작은 값을 덮어 둘 다 보이게 한다.
  // 목표를 넘기면 막대 전체를 최댓값 기준으로 늘리고 목표 위치에 눈금을 남긴다
  function goalBar(cv, pv, goal) {
    var max = Math.max(goal, cv, pv), num = function (v) { return Math.round(v).toLocaleString('ko-KR'); };
    var at = function (v) { return (Math.max(0, v) / max * 100).toFixed(1) + '%'; };
    var now = '<i class="is-now" style="width:' + at(cv) + '"></i>', prev = '<i class="is-prev" style="width:' + at(pv) + '"></i>';
    return '<div class="hv2__bar hv2__bar--goal" aria-hidden="true">' + (cv >= pv ? now + prev : prev + now) +
      (goal < max ? '<s class="is-goal" style="left:' + at(goal) + '"></s>' : '') + '</div>' +
      '<p class="hv2__goal"><span class="is-prev">지난주 <b>' + num(pv) + '</b></span><span class="is-now">이번 주 <b>' + num(cv) + '</b></span><em>목표 ' + num(goal) + ' TSS</em></p>';
  }
  function render() {
    var root = $('homeV2Body'); if (!root) return;
    var run = sport === 'RUN', li = loggedIn(), nm = userName();
    var d = new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
    var w = week && week[sport], cur = w && w.now, prv = w && w.prev;
    var statCard;
    if (week === null) statCard = '<p class="hv2__empty">이번 주 기록을 불러오는 중…</p>';
    else if (!w) statCard = '<p class="hv2__empty">기록을 불러오지 못했어요. 잠시 후 다시 열어 주세요.</p>';
    else {
      // 라이딩은 인도어(거리 없음)가 섞이므로 TSS 가 주 지표, 러닝은 거리가 주 지표
      var k = run ? 'km' : 'tss', unit = run ? 'km' : 'TSS', dec = run ? 1 : 0;
      var cv = cur[k], pv = prv[k], diff = cv - pv, pct = pv > 0 ? Math.min(100, Math.round(cv / pv * 100)) : (cv > 0 ? 100 : 0);
      var fmt = function (n) { return n.toFixed(dec); };
      var cmp = pv > 0 ? '지난주보다 ' + fmt(Math.abs(diff)) + unit + ' ' + (diff >= 0 ? '더 했어요' : '덜 했어요') : (cv > 0 ? '지난주 기록이 없어 비교할 수 없어요' : (prv.n ? '이번 주는 아직 기록이 없어요 · 지난주 ' + fmt(pv) + unit : '이번 주 첫 ' + (run ? '러닝' : '라이딩') + '을 시작해 보세요'));
      statCard = '<p class="hv2__big">' + fmt(cv) + '<small>' + unit + '</small></p><p class="hv2__cmp">' + esc(cmp) + '</p>' +
        (run ? '<div class="hv2__bar" role="img" aria-label="지난주의 ' + pct + '%"><i style="width:' + pct + '%"></i></div>' : goalBar(cv, pv, tssGoal())) +
        '<div class="hv2__stats"' + (run ? '' : ' style="grid-template-columns:repeat(4,minmax(0,1fr))"') + '><div><span>횟수</span><b>' + cur.n + '회</b></div><div><span>시간</span><b>' + (cur.sec ? hm(cur.sec) : '-') + '</b></div><div><span>' + (run ? '평균 페이스' : '거리') + '</span><b>' +
        (run ? (cur.km > 0 && cur.sec ? Math.floor(cur.sec / cur.km / 60) + "'" + String(Math.round(cur.sec / cur.km % 60)).padStart(2, '0') + '"' : '-') : (cur.km > 0 ? cur.km.toFixed(1) + 'km' : '-')) + '</b></div>' +
        (run ? '' : '<div><span>칼로리</span><b>' + (cur.kcal > 0 ? Math.round(cur.kcal).toLocaleString('ko-KR') + '<small style="font-size:11px;font-weight:600">cal</small>' : '-') + '</b></div>') + '</div>';
    }
    var rankCard = '<section class="hv2__card" aria-labelledby="hvRank"><div class="hv2__row"><h2 id="hvRank">주간 TOP10</h2></div>';
    if (run || rank === false) rankCard += '<button type="button" class="hv2__rank" data-hv="top10"><div><b>내 순위 확인하기</b><span>이번 주 순위표를 볼 수 있어요</span></div></button>';
    else if (rank === 'none') rankCard += '<button type="button" class="hv2__rank" data-hv="top10"><div><b>이번 주 순위가 아직 없어요</b><span>라이딩을 기록하면 내 순위가 생겨요. 눌러서 TOP10 보기</span></div></button>';
    else if (rank === null) rankCard += '<p class="hv2__empty">내 순위를 불러오는 중…</p>';
    else {
      var ch = rank.chg > 0 ? '<i class="up">▲' + rank.chg + '</i>' : rank.chg < 0 ? '<i class="down">▼' + (-rank.chg) + '</i>' : '';
      rankCard += '<button type="button" class="hv2__rank hv2__rank--me" data-hv="top10"><strong>' + rank.rank + '<small>위</small></strong>' + ch + '<div><b>내 ' + (rank.prev ? '지난주 ' : '이번 주 ') + 'TSS ' + (Math.round(rank.tss * 10) / 10) + '</b><span>눌러서 전체 순위 보기</span></div></button>';
    }
    var g = run ? gcRun : gc;
    if (run && gcRun === false) rankCard += '<h3 class="hv2__subh">종합 순위</h3><button type="button" class="hv2__rank" data-hv="ranking"><div><b>종합 순위가 아직 없어요</b><span>러닝 기록이 쌓이면 600점 만점 종합 점수와 순위가 표시돼요</span></div></button>';
    if (g) {
      var chi = function (n) { return n > 0 ? '<i class="up">▲' + n + '</i>' : n < 0 ? '<i class="down">▼' + (-n) + '</i>' : ''; };
      rankCard += '<h3 class="hv2__subh">종합 순위</h3><button type="button" class="hv2__rank hv2__rank--me" data-hv="ranking"><strong>' + g.rank + '<small>위</small></strong>' + chi(g.chg) +
        '<div><b>종합 점수 ' + (Math.round(g.score * 10) / 10) + ' / ' + (run ? 600 : 100) + '점</b>' + (g.catRank ? '<span>' + esc(g.cat ? g.cat + (CAT_AGE[g.cat] ? '(' + CAT_AGE[g.cat] + ')' : '') : '카테고리') + ' 부문 ' + g.catRank + '위 ' + chi(g.catChg) + '</span>' : '') + '</div></button>';
    }
    rankCard += '</section>';
    var courseCard = '<section class="hv2__card" aria-labelledby="hvCourse"><div class="hv2__row"><h2 id="hvCourse">' + (run ? 'RUN' : 'CYCLE') + ' 코스</h2><button type="button" class="hv2__more hv2__plus" data-hv="courses" aria-label="더보기">+</button></div><div class="ch-host" id="hv2Courses"></div></section>';
    var pollCard = '';
    if (poll && poll.question) {
      pollCard = '<section class="hv2__card hv2__poll" aria-labelledby="hvPoll"><h2 id="hvPoll">오늘의 질문</h2><q>' + esc(poll.question) + '</q><div class="hv2__opts">' +
        (poll.options || []).slice(0, 4).map(function (o) { return '<button type="button" data-hv="plaza">' + esc(o) + '</button>'; }).join('') + '</div></section>';
    }
    var dl = (deals || []).filter(function (x) { return x.sport === (run ? 'run' : 'cycle') && x.url && Number(x.discount_pct) >= 50; });
    var DCAT = { bike: '자전거', helmet: '헬멧', eyewear: '고글·선글라스', apparel: '의류', shoes: '신발', wheels: '휠·타이어', parts: '부품', tools: '공구·정비', accessory: '용품', electronics: '전자기기', other: '기타' };
    var dealRow = '';
    if (dealsOpen) {
      // 펼침: 라운지 '할인 정보' 와 같은 품목 탭 + 상품 상세(세로 목록). 접기로 1줄 요약 복귀
      var all = (deals || []).filter(function (x) { return x.sport === (run ? 'run' : 'cycle') && x.url; });
      var cnt = {}; all.forEach(function (d) { var k = DCAT[d.category] ? d.category : 'other'; cnt[k] = (cnt[k] || 0) + 1; });
      var keys = Object.keys(DCAT).filter(function (k) { return cnt[k]; });
      var cat = cnt[dealCat] ? dealCat : '';
      var list = cat ? all.filter(function (d) { return (DCAT[d.category] ? d.category : 'other') === cat; }) : all;
      var PER = 5, pages = Math.max(1, Math.ceil(list.length / PER)), pg = Math.min(dealPg, pages - 1);
      var pageList = list.slice(pg * PER, pg * PER + PER);
      var pager = pages < 2 ? '' : '<div class="hv2__dpager"><button type="button" data-hv="dealpg" data-d="-1"' + (pg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + PG_L + '</button><span><b>' + (pg + 1) + '</b> / ' + pages + '</span><button type="button" data-hv="dealpg" data-d="1"' + (pg >= pages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + PG_R + '</button></div>';
      var chip = function (k, label, n) { return '<button type="button" class="hv2__dchip" data-hv="dealcat" data-cat="' + k + '" aria-pressed="' + (cat === k) + '">' + label + ' ' + n + '</button>'; };
      dealRow = '<div class="hv2__dealwrap is-open"><div class="hv2__row"><em class="hv2__dealtag">할인 정보</em><button type="button" class="hv2__more hv2__plus" data-hv="dealsmore" aria-label="접기">−</button></div>' +
        (all.length ? (keys.length > 1 ? '<div class="hv2__dchips" role="group" aria-label="품목">' + chip('', '전체', all.length) + keys.map(function (k) { return chip(k, DCAT[k], cnt[k]); }).join('') + '</div>' : '') +
        '<ul class="hv2__dlist">' + pageList.map(function (x) {
          return '<li><button type="button" class="hv2__ditem" data-hv="deal" data-url="' + esc(x.url) + '"><span class="hv2__deal__pic"><img src="' + esc(x.image_url || 'assets/img/profile-placeholder.svg') + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'assets/img/profile-placeholder.svg\'"><em>' + x.discount_pct + '%</em></span>' +
            '<span class="hv2__ditem__t">' + (x.brand ? '<small>' + esc(x.brand) + '</small>' : '') + '<strong>' + esc(x.title || '') + '</strong><span class="hv2__ditem__p">' + (x.price ? Number(x.price).toLocaleString('ko-KR') + '원' : '') + (x.orig_price ? ' <s>' + Number(x.orig_price).toLocaleString('ko-KR') + '원</s>' : '') + '</span></span></button></li>';
        }).join('') + '</ul>' + pager : '<p class="hv2__empty">지금 진행 중인 할인 정보가 없어요.</p>') + '</div>';
    } else if (dl.length) {
      dealRow = '<div class="hv2__dealwrap"><div class="hv2__row"><em class="hv2__dealtag">할인 정보</em><button type="button" class="hv2__more hv2__plus" data-hv="dealsmore" aria-label="더보기">+</button></div><div class="hv2__deals" role="list" aria-label="할인 정보">' + dl.map(function (x) {
      return '<button type="button" class="hv2__deal" role="listitem" data-hv="deal" data-url="' + esc(x.url) + '" aria-label="' + esc((x.title || '') + ' ' + x.discount_pct + '% 할인') + '">' +
        '<span class="hv2__deal__pic"><img src="' + esc(x.image_url || 'assets/img/profile-placeholder.svg') + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'assets/img/profile-placeholder.svg\'"><em>' + x.discount_pct + '%</em></span>' +
        '<b>' + (x.price ? Number(x.price).toLocaleString('ko-KR') + '원' : '') + '</b></button>';
    }).join('') + '</div></div>';
    }
    var raceCard = '<section class="hv2__card" aria-labelledby="hvRace"><div class="hv2__row"><h2 id="hvRace">대회</h2><em class="hv2__dealtag hv2__racecnt" id="hv2RaceCnt" hidden></em><button type="button" class="hv2__more hv2__plus" data-hv="comp" aria-label="더보기">+</button></div><div id="hv2Races"></div></section>';
    var wkCard = run ? '' : '<section class="hv2__card" aria-labelledby="hvWk"><div class="hv2__row"><h2 id="hvWk">워크아웃</h2><button type="button" class="hv2__more hv2__plus" data-hv="train" aria-label="더보기">+</button></div><div id="hv2Workouts"></div></section>';
    var mcat = run ? 'RUN' : 'CYCLE', ml = mkItems[mcat];
    if (ml === undefined && !mkReq[mcat] && window.stelvioHomeMarket) {
      mkReq[mcat] = 1;
      window.stelvioHomeMarket(mcat).then(function (r) { mkItems[mcat] = r; }).catch(function () { mkItems[mcat] = []; }).then(function () { render(); });
    }
    var marketRow = !ml || !ml.length ? '' : '<div class="hv2__dealwrap"><div class="hv2__row"><em class="hv2__dealtag">중고랜드</em><button type="button" class="hv2__more hv2__plus" data-hv="market" aria-label="더보기">+</button></div><div class="hv2__deals" role="list" aria-label="중고랜드 미거래 상품">' + ml.map(function (x) {
      return '<button type="button" class="hv2__deal" role="listitem" data-hv="mitem" data-id="' + esc(x.id) + '" aria-label="' + esc(x.title || '') + '">' +
        '<span class="hv2__deal__pic"><img src="' + esc(x.img || 'assets/img/profile-placeholder.svg') + '"' + (x.full && x.full !== x.img ? ' data-full="' + esc(x.full) + '" onerror="this.onerror=null;this.src=this.dataset.full"' : ' onerror="this.onerror=null;this.src=\'assets/img/profile-placeholder.svg\'"') + ' alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>' +
        '<b>' + (x.price ? Number(x.price).toLocaleString('ko-KR') + '원' : '') + '</b></button>';
    }).join('') + '</div></div>';
    var boardRow = function (label, more, list, empty, rows) {
      return '<div class="hv2__dealwrap"><div class="hv2__row"><em class="hv2__dealtag">' + label + '</em><button type="button" class="hv2__more hv2__plus" data-hv="' + more + '" aria-label="더보기">+</button></div>' +
        (list === null ? '<p class="hv2__empty">불러오는 중…</p>' : list.length ? '<ul class="hv2__news">' + rows + '</ul>' : '<p class="hv2__empty">' + empty + '</p>') + '</div>';
    };
    var threadRows = function (l) { return (l || []).map(function (t) { return '<li><button type="button" data-hv="news" data-id="' + esc(t.id) + '"><span>' + esc(t.title || '') + '</span></button></li>'; }).join(''); };
    var cmHtml = function (id) {
      var c = newsRcm[id];
      return c && c.length ? '<ul class="hv2__cm">' + c.map(function (m) { return '<li><b>' + esc(m.owner_name || '') + '</b> ' + esc(m.body || '') + '</li>'; }).join('') + '</ul>' : '';
    };
    var revRows = (newsR || []).map(function (r) {
      var open = Number(newsRopen) === Number(r.id);
      var d = [r.distance_km ? Number(r.distance_km).toFixed(1) + 'km' : '', r.duration_sec ? Math.floor(r.duration_sec / 60) + '분' : '', r.avg_speed_kmh ? Number(r.avg_speed_kmh).toFixed(1) + 'km/h' : ''].filter(Boolean).join(' · ');
      var kst = function (t) { var d = new Date(new Date(t).getTime() + 9 * 3600000); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }, isNew = !!r.created_at && kst(r.created_at) === kst(Date.now());
      return '<li><button type="button" data-hv="newsrev" data-id="' + esc(r.id) + '" aria-expanded="' + open + '"><span class="hv2__rt">' + esc(r.title || '') + '</span>' + (isNew ? '<em class="hv2__new">new</em>' : '') + (r.owner_name ? '<small class="hv2__who">' + esc(r.owner_name) + '</small>' : '') + '</button>' +
        (open ? '<div class="hv2__rev">' + (typeof window.stelvioReviewCardHtml === 'function' ? window.stelvioReviewCardHtml(r) : '') +
          '<div class="hv2__rvact"><button type="button" class="hv2__clap" data-hv="revclap" data-id="' + esc(r.id) + '" aria-pressed="' + !!r.clapped + '"' + (r.is_mine ? ' disabled title="내 기록"' : '') + '>👏 <span>' + (Number(r.clap_count) || 0) + '</span></button></div>' +
          cmHtml(r.id) +
          '<div class="hv2__cmform"><input id="hv2Rc' + esc(r.id) + '" class="hv2__cminput" maxlength="300" placeholder="댓글 쓰기" autocomplete="off"><button type="button" class="hv2__cmsend" data-hv="revsend" data-id="' + esc(r.id) + '">등록</button></div></div>' : '') + '</li>';
    }).join('');
    var rPages = Math.max(1, Math.ceil(newsRtotal / 5));
    var revPager = rPages < 2 ? '' : '<div class="hv2__dpager"><button type="button" data-hv="revpg" data-d="-1"' + (newsRpg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + PG_L + '</button><span><b>' + (newsRpg + 1) + '</b> / ' + rPages + '</span><button type="button" data-hv="revpg" data-d="1"' + (newsRpg >= rPages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + PG_R + '</button></div>';
    var newsCard = '<section class="hv2__card" aria-labelledby="hvNews"><div class="hv2__row"><h2 id="hvNews">라운지 새 소식</h2></div>' +
      boardRow('후기', 'morerev', newsR, '아직 새 후기가 없어요.', revRows).replace(/<\/div>$/, revPager + '</div>') +
      boardRow('자유', 'morefree', news, '아직 새 글이 없어요.', threadRows(news)) +
      boardRow('Q&A', 'moreqna', newsQ, '아직 새 질문이 없어요.', threadRows(newsQ)) + dealRow + marketRow + '</section>';
    root.className = 'hv2__scroll' + (run ? ' hv2__run' : '');
    var tc = $('hv2TabClub');
    if (tc) { tc.dataset.hv = run ? 'crew' : 'club'; tc.lastChild.textContent = run ? '크루' : '클럽'; }
    root.innerHTML =
      '<header class="hv2__top">' +
      bellHtml() +
      '<div class="hv2__tabwrap"><div class="hv2__seg" role="tablist" aria-label="종목" data-s="' + sport + '"><i class="hv2__thumb" aria-hidden="true"></i>' +
      '<button type="button" role="tab" data-hv="sport" data-s="CYCLE" aria-selected="' + !run + '"><span>CYCLE</span></button>' +
      '<button type="button" role="tab" data-hv="sport" data-s="RUN" aria-selected="' + run + '"><span>RUN</span></button></div>' +
      '<button type="button" class="hv2__event" data-hv="event" aria-label="이벤트 안내 보기"><i aria-hidden="true"></i>이벤트</button></div>' +
      '<button type="button" class="hv2__avatar" data-hv="' + (li ? 'avatar' : 'login') + '" aria-label="' + (li ? '내 랭킹 정보' : '로그인') + '"><img src="' + esc(avatarUrl()) + '" alt="" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'assets/img/profile-placeholder.svg\'"></button></header>' +
      (li ? '' : '<div class="hv2__login"><button type="button" data-hv="login">로그인</button></div>') +
      '<section class="hv2__card hv2wx" id="hv2Weather" aria-label="오늘의 날씨"></section>' +
      '<section class="hv2__week" aria-label="이번 주"><h2>이번 주 ' + (run ? '러닝 거리' : '라이딩 TSS') + '</h2>' + statCard + '</section>' +
      '<div class="hv2__go"><button type="button" class="is-main" data-hv="outdoor"><svg width="24" height="24" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="' + P.play + '"/></svg>' + (run ? '러닝 시작' : '라이딩 시작') + '</button>' +
      (run ? '<button type="button" class="is-sub" data-hv="crew">' + ic(P.crew) + '러닝 크루</button>' : '<button type="button" class="is-sub" data-hv="indoor">' + ic(P.indoor) + '인도어 훈련</button>') + '</div>' +
      '<nav class="hv2__quick" aria-label="바로가기">' +
      [['rank', '랭킹보드', 'ranking'], ['crew', run ? '러닝 크루' : '라이딩 모임', run ? 'crew' : 'moim'], ['draw', '코스 그리기', 'draw'], ['cart', '중고랜드', 'market'],
        ['rec', '기록', 'rec'], ['ana', '분석', 'ana'], ['comp', '대회', 'comp'], ['tag', '제휴/할인', 'deals']].map(function (q) { return '<button type="button" data-hv="' + q[2] + '"><i>' + (q[0] === 'draw' ? '<span class="hv2__routeico"></span>' : ic(P[q[0]])) + '</i>' + q[1] + '</button>'; }).join('') + '</nav>' +
      rankCard + courseCard + wkCard + raceCard + pollCard + newsCard;
    if (window.stelvioHomeCourses) window.stelvioHomeCourses.mount($('hv2Courses'), sport);
    if (window.stelvioHomeWorkouts && $('hv2Workouts')) window.stelvioHomeWorkouts.mount($('hv2Workouts'));
    if (window.stelvioRaceMonths && $('hv2Races')) window.stelvioRaceMonths.mount($('hv2Races'), 'home', function () { return sport; }, { onStelvio: function () { actions.comp(); }, onCount: function (n) { var c = $('hv2RaceCnt'); if (c) { c.textContent = '수집 ' + n + '건'; c.hidden = !n; } } });
    wxLocate(false);
  }

  var MYICO = {
    train: 'M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11',
    plan: 'M5 5h14a1 1 0 011 1v14H4V6a1 1 0 011-1zM8 3v4M16 3v4M4 10h16',
    profile: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
    settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 01-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 010-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 014 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 010 4h-.1a1.7 1.7 0 00-1.5 1z',
    cafe: 'M4 8h13v6a5 5 0 01-5 5H9a5 5 0 01-5-5zM17 10h1.5a2.5 2.5 0 010 5H17M7 3v2M11 3v2',
    logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9',
    subscribe: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
    access: 'M4 19h16M7 16V9M12 16V5M17 16v-4'
  };
  var sheetItems = {
    start: ['시작하기', [['outdoor', '아웃도어 라이딩·러닝', 'M3 19l5-9 4 6 3-4 6 7z'], ['indoor', '인도어 훈련', P.indoor], ['outdoor', '루트맵 · 길찾기', P.map], ['transit', '실시간 대중교통 보기 (지하철·버스)', 'M6 3h12a2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2zM4 11h16M8 21l1-3M16 21l-1-3']]],
    transit: ['실시간 대중교통', [['tsub', '지하철 노선 · 실시간 열차', 'M6 3h12a2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V5a2 2 0 012-2zM4 11h16M8 21l1-3M16 21l-1-3'], ['tbus', '주변 버스 노선 · 실시간 위치', 'M5 4h14a1 1 0 011 1v11a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM4 10h16M7 20v-3M17 20v-3M8 14h.01M16 14h.01']]],
    me: ['MY', [['train', '워크아웃'], ['plan', '훈련계획'], ['profile', '마이 메뉴'], ['settings', '환경 설정'], ['cafe', 'STELVIO 카페'], ['logout', '로그아웃']]]
  };
  function openSheet(kind) {
    var s = sheetItems[kind], el = $('homeV2Sheet'); if (!s || !el) return;
    // 관리자에게만: 구독(워크아웃·계획 아래), 접속 통계
    if (kind === 'me' && isAdmin()) s = [s[0], s[1].slice(0, 2).concat([['subscribe', '구독 (관리자)']], s[1].slice(2, 3), [['access', '접속 통계 (관리자)']], s[1].slice(3))];
    el.innerHTML = '<div class="hv2__panel" role="dialog" aria-label="' + s[0] + '"><h2>' + s[0] + '</h2>' + s[1].map(function (i) { return '<button type="button" class="item" data-hv="' + i[0] + '">' + (i[2] || MYICO[i[0]] ? '<i class="hv2__sico">' + ic(i[2] || MYICO[i[0]]) + '</i>' : '') + esc(i[1]) + '</button>'; }).join('') + '<button type="button" class="close" data-hv="close">닫기</button></div>';
    el.classList.remove('is-closing'); clearTimeout(sheetTimer); el.classList.add('is-open');
  }
  function openIndoorSheet() {
    var el = $('homeV2Sheet'); if (!el) return;
    var T = [['indgroup', '그룹 훈련', P.crew], ['indsolo', '개인 훈련', P.me], ['indrace', '레이싱 경기', P.comp], ['inddev', '기기 설정', MYICO.settings]];
    el.innerHTML = '<div class="hv2__panel" role="dialog" aria-label="인도어 훈련"><h2>인도어 훈련</h2><nav class="hv2__quick hv2__quick--sheet" aria-label="인도어 훈련 메뉴">' +
      T.map(function (t) { return '<button type="button" data-hv="' + t[0] + '"><i>' + ic(t[2]) + '</i>' + t[1] + '</button>'; }).join('') +
      '</nav><button type="button" class="close" data-hv="close">닫기</button></div>';
    el.classList.remove('is-closing'); clearTimeout(sheetTimer); el.classList.add('is-open');
  }
  /** 하단 메뉴(클럽·라운지) 화면을 아래에서 밀어 올린다. 끝날 때까지만 뒤에 홈 2 를 남긴다. */
  function rise(id) {
    var el = $(id); if (!el) return;
    var done = function (e) {
      if (e && e.target !== el) return;
      clearTimeout(timer); el.removeEventListener('animationend', done);
      el.classList.remove('hv2-rise'); document.body.classList.remove('hv2-rising');
    };
    var timer = setTimeout(done, 1500); // 화면이 열리지 않아도 정리
    el.addEventListener('animationend', done);
    el.classList.add('hv2-rise'); document.body.classList.add('hv2-rising');
  }
  var sheetTimer = 0;
  /** animate=true 는 사용자가 닫을 때: 아래로 내려간 뒤 숨긴다. 다른 화면으로 넘어갈 때는 바로 숨김 */
  function closeSheet(animate) {
    var el = $('homeV2Sheet'); if (!el) return;
    clearTimeout(sheetTimer);
    var end = function () { el.classList.remove('is-open', 'is-closing'); };
    if (animate && el.classList.contains('is-open')) { el.classList.add('is-closing'); sheetTimer = setTimeout(end, 260); } else end();
  }

  /** 클럽·라운지에서 홈으로 갈 때: 화면을 먼저 아래로 내려보낸 뒤 이동한다(클럽 화면은 떠나는 순간 내용이 지워져 이동 후에는 못 내림). */
  var HOMES = { sportCategoryScreen: 1, basecampScreen: 1, runBasecampScreen: 1, homeV2Screen: 1 };
  var sinkStop = null, sinking = false; // 내려가는 중이면 취소 함수 / 내려간 뒤 실제 이동 중(겹겹이 감싼 showScreen 이 다시 내리지 않게)
  function sink(go) {
    var el = document.querySelector('#openRidingRoomScreen.active, #communityHubScreen.active'); if (!el) return false;
    var timer = setTimeout(function () { sinkStop(); sinking = true; try { go(); } finally { sinking = false; } }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300);
    sinkStop = function () {
      clearTimeout(timer); sinkStop = null;
      el.classList.remove('hv2-sink'); document.body.classList.remove('hv2-rising');
    };
    el.classList.add('hv2-sink'); document.body.classList.add('hv2-rising');
    return true;
  }

  /** 아웃도어 지도를 열고, 지도가 준비되면 지하철/버스 노선 목록을 띄운다 */
  function openTransit(fn) {
    if (typeof window.openOutdoorTransitOnly === 'function') { closeSheet(); window.openOutdoorTransitOnly(fn === 'toggleOutdoorBus' ? 'bus' : 'sub'); return; }
    if (typeof window.openOutdoorRide === 'function') window.openOutdoorRide({});
    setTimeout(function () { if (typeof window[fn] === 'function') window[fn](); }, 900);
  }

  var actions = {
    sport: function (b) { var n = b.dataset.s === 'RUN' ? 'RUN' : 'CYCLE'; if (n === sport) return; sport = n; loadNews(); try { localStorage.setItem('stelvio_home_sport', sport); } catch (e) {} var sg = document.querySelector('#homeV2Body .hv2__seg'); if (sg) sg.dataset.s = sport; setTimeout(render, 260); },
    event: function () { call('openLaunchNoticeModalNow'); },
    draw: function () { call('openCourseBuilder'); },
    transit: function () { openSheet('transit'); },
    tsub: function () { openTransit('toggleOutdoorSubway'); },
    tbus: function () { openTransit('toggleOutdoorBus'); },
    outdoor: function () { if (typeof window.openOutdoorRide === 'function') window.openOutdoorRide({}); },
    indoor: function () { closeSheet(); openIndoorSheet(); },
    // 인도어 훈련 오버레이: 기존 인도어 훈련 화면 버튼과 같은 동작. 선택 모달은 그대로 홈2 위에 뜨고 훈련 화면만 따로 열림
    indgroup: function () { closeSheet(); ovArmed = true; ovAt = Date.now(); if (typeof window.showRPEModalForIndoorTraining === 'function') window.showRPEModalForIndoorTraining(); else if (typeof window.showRPEModal === 'function') { window.rpeModalSource = 'indoor'; window.showRPEModal('indoor'); } },
    indsolo: function () { closeSheet(); soloArmed = true; window.stelvioHv2SoloArm(true); ovAt = Date.now(); if (typeof window.showRPEModalForSoloTraining === 'function') window.showRPEModalForSoloTraining(); else if (typeof window.showRPEModal === 'function') { window.rpeModalSource = 'solo'; window.showRPEModal('solo'); } },
    indrace: function () { closeSheet(); ovArmed = true; ovAt = Date.now(); call('showIndoorRacePcOnlyModal'); },
    inddev: function () { closeSheet(); ovArmed = true; ovAt = Date.now(); if (typeof window.openDeviceSettingScreenFrom === 'function') window.openDeviceSettingScreenFrom('sportCategoryScreen'); else call('showScreen', 'deviceSettingScreen'); },
    ranking: function () { var r = window.sportCategoryRoutes; if (r) r.setActiveSport(sport === 'RUN' ? 'run' : 'cycle'); call(sport === 'RUN' ? 'openRunningRankingBoard' : 'openStelvioRankingBoardModal'); },
    moim: function () { call('navigateToRidingMoimFromBasecamp'); },
    crew: function () { call('navigateToRunCrewFromBasecamp'); },
    club: function () { rise('openRidingRoomScreen'); call('navigateToClubHouseFromBasecamp'); },
    market: function () { window.__marketFromHub = false; call('navigateToMarketLand'); },
    train: function () { call('showScreen', 'workoutScreen'); setTimeout(function () { call('workoutViewInit'); }, 150); },
    plan: function () { call('showScreen', 'aiScheduleScreen'); setTimeout(function () { call('loadAIScheduleScreen'); }, 200); },
    subscribe: function () { call('openSubscribeOverlay'); },
    profile: function () { call('showScreen', 'profileScreen'); },
    // 아바타: 랭킹보드 아바타를 눌렀을 때 뜨는 랭킹 정보 팝업(내 정보). 팝업 함수가 없으면 예전처럼 프로필 화면
    avatar: function () {
      var u = window.currentUser || {};
      var bd = document.getElementById('stelvioRankAvatarZoomBackdrop');
      if (bd && bd.parentElement !== document.body) document.body.appendChild(bd); // 랭킹 화면(숨김) 안에 있어 홈에서는 안 보임 → body 로 이동
      if (typeof window.stelvioOpenRankAvatarZoom === 'function' && u.id) window.stelvioOpenRankAvatarZoom(avatarUrl(), { userId: String(u.id), overlayName: u.name || '', ageCategory: '' });
      else { call('showScreen', 'profileScreen'); return; }
      // 레벨(20분 W/kg) 조회가 처음엔 느리거나 실패할 수 있어, 팝업이 열려 있고 레벨이 비어 있으면 두 번 더 시도
      [3500, 8000].forEach(function (ms) {
        setTimeout(function () {
          var b = document.getElementById('stelvioRankAvatarZoomBackdrop'), slot = document.getElementById('stelvioRankAvatarZoomLevel');
          if (b && !b.classList.contains('hidden') && slot && slot.classList.contains('hidden') && window.stelvioLevel) {
            window.stelvioLevel.fillCyclePopup('stelvioRankAvatarZoomLevel', String(u.id), function () { return b.classList.contains('hidden'); });
          }
        }, ms);
      });
    },
    access: function () { call('showScreen', 'accessStatsScreen'); },
    settings: function () { call('openSettingsModal'); },
    top10: function () { call('fetchAndShowWeeklyTop10Modal', true); },
    bell: function () {
      var l = notiItems(); if (!l.length) return;
      if (l.length === 1) { actions[l[0].k](); return; }
      var el = $('homeV2Sheet'); if (!el) return;
      el.innerHTML = '<div class="hv2__panel" role="dialog" aria-label="알림"><h2>알림</h2>' + l.map(function (i) {
        return '<button type="button" class="item hv2__noti" data-hv="' + i.k + '"><span>' + esc(i.t) + '</span><b>' + i.n + '</b></button>';
      }).join('') + '<button type="button" class="close" data-hv="close">닫기</button></div>';
      el.classList.remove('is-closing'); clearTimeout(sheetTimer); el.classList.add('is-open');
    },
    ndeal: function () { call('navigateToMarketMyPage'); },
    ntrk: function () { call('navigateToMarketEnv'); },
    nalert: function () { call('marketAlertKeywordSettingsGoBack'); },
    plaza: function () { rise('communityHubScreen'); call('openCommunityHub', sport === 'RUN' ? 'run' : 'cycle'); },
    news: function (b) { var id = Number(b.dataset.id); if (id && typeof window.openCommunityThread === 'function') window.openCommunityThread(id, sport === 'RUN' ? 'run' : 'cycle'); else call('openCommunityHub', sport === 'RUN' ? 'run' : 'cycle'); },
    morefree: function () { call('openCommunityHub', 'free', sport === 'RUN' ? 'run' : 'cycle'); },
    moreqna: function () { call('openCommunityHub', 'qna', sport === 'RUN' ? 'run' : 'cycle'); },
    revpg: function (b) {
      var pg = Math.max(0, Math.min(Math.max(1, Math.ceil(newsRtotal / 5)) - 1, newsRpg + Number(b.dataset.d || 0)));
      if (pg !== newsRpg) loadRev(newsSp, pg);
    },
    morerev: function () { call('openCommunityHub', 'review', sport === 'RUN' ? 'run' : 'cycle'); },
    newsrev: function (b) {
      var id = Number(b.dataset.id); newsRopen = newsRopen === id ? 0 : id; render();
      if (newsRopen && newsRcm[id] === undefined) { newsRcm[id] = null; rpc('fn_community_post_comments', { p_post_id: id }).then(function (r) { newsRcm[id] = (r && r.success && r.comments) || []; if (newsRopen === id) render(); }).catch(function () { newsRcm[id] = []; }); }
    },
    revclap: function (b) {
      var id = Number(b.dataset.id), r = (newsR || []).filter(function (x) { return Number(x.id) === id; })[0]; if (!r || b.disabled) return;
      var on = !!r.clapped; r.clapped = !on; r.clap_count = Math.max(0, (Number(r.clap_count) || 0) + (on ? -1 : 1)); render(); // 낙관적 표시
      rpc('fn_community_clap_toggle', { p_post_id: id }).then(function (x) {
        if (!x || !x.success) throw new Error('x');
        r.clapped = !!x.clapped; r.clap_count = Number(x.count) || 0; render();
      }).catch(function () { r.clapped = on; r.clap_count = Math.max(0, (Number(r.clap_count) || 0) + (on ? 1 : -1)); render(); });
    },
    revsend: function (b) {
      var id = Number(b.dataset.id), inp = $('hv2Rc' + id), v = inp && inp.value.trim(); if (!v || b.disabled) return;
      b.disabled = true;
      rpc('fn_community_post_comment_add', { p_post_id: id, p_body: v }).then(function (x) {
        if (!x || !x.success) throw new Error((x && x.error) || 'x');
        newsRcm[id] = undefined;
        return rpc('fn_community_post_comments', { p_post_id: id }).then(function (r) { newsRcm[id] = (r && r.success && r.comments) || []; render(); });
      }).catch(function (e) { b.disabled = false; window.alert(e && e.message && e.message !== 'x' ? e.message : '댓글을 등록하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
    },
    wxloc: function () { wxLocate(true); },
    courses: function () { call('openCommunityHub', 'route'); },
    deals: function () { call('openCommunityHub', 'affiliate'); },
    mitem: function (b) { window.__marketFromHub = false; if (typeof window.openMarketItemDetail === 'function') window.openMarketItemDetail(b.dataset.id); else call('navigateToMarketLand'); },
    dealsmore: function () { dealsOpen = !dealsOpen; dealPg = 0; if (!dealsOpen) dealCat = ''; render(); var w = document.querySelector('#homeV2Screen .hv2__dealwrap'); if (w && w.scrollIntoView) w.scrollIntoView({ block: 'nearest' }); },
    dealcat: function (b) { dealCat = b.dataset.cat || ''; dealPg = 0; render(); },
    dealpg: function (b) { dealPg = Math.max(0, dealPg + Number(b.dataset.d || 0)); render(); },
    rec: function () { var r = window.sportCategoryRoutes; if (r) { r.setActiveSport(sport === 'RUN' ? 'run' : 'cycle'); r.openJournalForActiveSport(); } },
    ana: function () { var r = window.sportCategoryRoutes; if (!r) return; if (sport === 'RUN') r.openRunDashboardFromBasecamp(); else { r.setActiveSport('cycle'); call('showScreen', 'performanceDashboardScreen'); } },
    comp: function () { var r = window.sportCategoryRoutes; if (!r) return; paneArmed = true; ovAt = Date.now(); if (sport === 'RUN') r.openCompetitionFromRunBasecamp(); else r.openCompetitionFromCycleBasecamp(); },
    deal: function (b) { var u = b.dataset.url || ''; if (!/^https?:\/\//.test(u)) return; var rn = window.ReactNativeWebView; if (rn && typeof rn.postMessage === 'function') rn.postMessage(JSON.stringify({ type: 'OPEN_EXTERNAL_URL', url: u })); else if (!window.open(u, '_blank', 'noopener')) location.href = u; },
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
      if (k === 'tab-home') { if (document.querySelector('.screen.hv2-pane.active')) { window.showScreen('sportCategoryScreen'); return; } refreshHome(); var sc = $('homeV2Body'); if (sc) sc.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      closeSheet(k === 'close');
      if (actions[k]) actions[k](b);
    });
    $('homeV2Sheet').addEventListener('click', function (e) { if (e.target === this) closeSheet(true); });
  }

  // 하단 내비 '홈' 을 누르면 주간 TOP10·종합순위·후기·워크아웃·대회·코스·할인·중고랜드 등 화면 항목을 모두 새로 불러온다
  function refreshHome() {
    gcAt = 0; gcRunAt = 0; mkItems = {}; mkReq = {};
    if (window.stelvioRaceMonths && window.stelvioRaceMonths.reload) window.stelvioRaceMonths.reload();
    if (window.stelvioHomeWorkouts && window.stelvioHomeWorkouts.reload) window.stelvioHomeWorkouts.reload();
    loadWeek().then(render);
    rank = null; loadRank().then(render); loadGc().then(render); loadGcRun().then(render);
    loadSide(); loadMarketNoti(); render();
  }

  function onShow() {
    bind(); closeSheet(); render(); loadMarketNoti();
    if (!loaded || week === false) { loaded = true; week = null; loadWeek().then(render); loadSide(); } else loadWeek().then(render);
    rank = null; loadRank().then(render); loadGc().then(render); loadGcRun().then(render);
  }

  // 홈으로 가는 모든 이동을 켜져 있을 때만 홈 2 로 돌린다. 다른 스크립트가 showScreen 을 다시 대입해도 항상 감싸지도록 setter 로 가로챈다.
  var OVS = { trainingRoomScreen: 1, playerListScreen: 1, bluetoothPlayerListScreen: 1, deviceSettingScreen: 1, trainingReadyScreen: 1, workoutScreen: 1, competitionScreen: 1 }, paneArmed = false, ovArmed = false, ovId = '', ovAt = 0, soloArmed = false, ovSolo = false, ovSheet = false;
  // 훈련 준비 화면은 개인 훈련(워크아웃 선택·인도어 개인 훈련)으로 들어올 때만 홈 2 위 오버레이로 연다. sheet=true 면 닫을 때 인도어 시트로
  window.stelvioHv2SoloArm = function (sheet) { if (!on()) return; ovArmed = true; ovSolo = true; ovSheet = !!sheet; ovAt = Date.now(); };
  window.stelvioHv2OvOpen = function (id) { if (!on() || !(ovArmed || id === 'trainingReadyScreen') || !OVS[id] || typeof window.showScreen !== 'function') return false; window.showScreen(id); return true; };
  function ovOff(e) { e.classList.remove('hv2-ov', 'hv2-pane'); ['bottom', 'min-height', 'padding-bottom'].forEach(function (k) { e.style.removeProperty(k); }); }
  function ovClear() { if (ovId) { var e = $(ovId); if (e) ovOff(e); } paneArmed = false; ovId = ''; ovArmed = false; ovSolo = false; ovSheet = false; }
  function wrapFn(cur) {
    if (typeof cur !== 'function' || cur.__homeV2) return cur;
    var route = function (id, skip) {
      var backToSheet = false;
      if (on()) {
        // 인도어 훈련 종료·뒤로가기는 예전 인도어 화면 대신 홈 2 로
        if (id === 'indoorTrainingSubScreen') id = 'sportCategoryScreen';
        // 오버레이 창(방 목록·기기 설정)·개인훈련 준비 화면에서 뒤로 → 홈 2 의 인도어 훈련 시트
        var tre = $('trainingReadyScreen'), HOMEISH = { basecampScreen: 1, runBasecampScreen: 1, sportCategoryScreen: 1, homeV2Screen: 1 };
        if (soloArmed && Date.now() - ovAt > 600000) soloArmed = false;
        if (soloArmed && tre && tre.classList.contains('active')) {
          if (HOMEISH[id]) { id = 'sportCategoryScreen'; backToSheet = true; } else if (!OVS[id] || id === 'workoutScreen') soloArmed = false;
        } else if (ovId && id === 'sportCategoryScreen') backToSheet = ovId !== 'workoutScreen' && ovId !== 'competitionScreen' && (ovId !== 'trainingReadyScreen' || ovSheet);
        // 홈 2 인도어 시트에서 연 그룹 훈련 방 목록·세션·기기 설정은 홈 2 위 오버레이 창으로
        if (id !== 'competitionScreen') paneArmed = false;
        if (OVS[id] && (id === 'competitionScreen' ? paneArmed : (ovArmed || id === 'trainingReadyScreen' || id === 'workoutScreen'))) {
          var prevOv = ovId, rest = [].slice.call(arguments, 1), rr = cur.apply(this, [id].concat(rest));
          var pe = prevOv && prevOv !== id ? $(prevOv) : null; if (pe) ovOff(pe);
          var te = $(id), he = $('homeV2Screen');
          if (te && he) { if (he.compareDocumentPosition(te) & 4) he.before(te); /* '.screen.active' 로 현재 화면을 찾는 코드가 뒤의 홈 2 를 잡지 않게 */ te.classList.add(id === 'competitionScreen' ? 'hv2-pane' : 'hv2-ov'); ovId = id;
            if (id === 'competitionScreen') { var tb = he.querySelector('.hv2__tabs'); he.classList.add('active'); /* 기본 화면 규칙(style.css)이 bottom:0 !important 라서 인라인 important 로 하단 메뉴 높이만큼 띄운다 */ te.style.setProperty('bottom', (tb ? tb.offsetHeight : 70) + 'px', 'important'); te.style.setProperty('min-height', '0', 'important'); te.style.setProperty('padding-bottom', '16px', 'important'); } he.classList.add('active'); he.style.display = ''; he.style.opacity = '1'; he.style.visibility = 'visible'; }
          return rr;
        }
        if (ovArmed && Date.now() - ovAt > 180000) ovClear(); // 시트에서 연 뒤 3분 넘게 지난 대기는 무효
        // 오버레이가 아직 안 열렸으면(RPE 선택 중 홈 2 로의 전환 등) 대기 상태 유지, 열린 뒤 다른 화면으로 가면 해제
        if ((ovId || (ovArmed && id !== 'sportCategoryScreen' && id !== 'homeV2Screen')) ) ovClear();
      }
      if (id === 'basecampScreen' || id === 'runBasecampScreen') id = 'sportCategoryScreen'; // 로그인·복귀가 예전 베이스캠프로 보내도 홈 2 로
      if (id === 'sportCategoryScreen' && on()) {
        var r = cur.call(this, 'homeV2Screen', skip);
        try { onShow(); } catch (e) { console.error(e); }
        if (backToSheet) { soloArmed = false; openIndoorSheet(); }
        return r;
      }
      return cur.apply(this, arguments);
    };
    var w = function (id) {
      if (sinkStop) sinkStop(); // 내려가는 중에 다른 이동이 오면 그쪽이 우선
      var self = this, args = arguments;
      if (!sinking && on() && HOMES[id] && sink(function () { route.apply(self, args); })) return;
      return route.apply(this, args);
    };
    w.__homeV2 = true; return w;
  }
  // 팝업 바깥(흐린 배경)을 누르면 닫기 — 컨디션 보정 모달과 동일
  document.addEventListener('click', function (e) {
    var t = e.target; if (t && t.id === 'trainingReadyScreen' && t.classList.contains('hv2-ov')) { var bk = t.querySelector('.training-ready-back-btn'); if (bk) bk.click(); }
    if (t && t.id === 'workoutScreen' && t.classList.contains('hv2-ov')) window.showScreen('sportCategoryScreen');
  });
  var _show = wrapFn(window.showScreen);
  Object.defineProperty(window, 'showScreen', { configurable: true, get: function () { return _show; }, set: function (v) { _show = wrapFn(v); } });

  // 최초 진입·세션 복구는 showScreen 을 거치지 않고 DOM 으로 기존 홈을 켜기도 한다 → 켜지는 순간 홈 2 로 바꾼다
  var switching = false;
  function watchOldHome() {
    ['sportCategoryScreen', 'basecampScreen', 'runBasecampScreen'].forEach(function (oid) {
      var old = document.getElementById(oid); if (!old || old.__hv2Watch) return; old.__hv2Watch = true;
      var fix = function () {
        // 시간 잠금(예: 300ms)을 두면 안 된다: 시작 코드가 예전 홈을 짧은 간격으로 두 번 켜면 두 번째가 누락돼 예전 홈이 남는다
        if (on() && !switching && old.classList.contains('active')) {
          switching = true;
          try { window.showScreen('sportCategoryScreen', true); } finally { switching = false; }
        }
      };
      new MutationObserver(fix).observe(old, { attributes: true, attributeFilter: ['class'] });
      // 이 스크립트(defer)가 켜지기 전에 이미 예전 홈이 켜진 경우·전환이 무시된 경우를 위해 시작 직후 몇 초간 다시 확인
      fix();
      var n = 0, iv = setInterval(function () { fix(); if (++n > 40) clearInterval(iv); }, 500);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchOldHome); else watchOldHome();
})();
