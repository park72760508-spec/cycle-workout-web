/**
 * STELVIO Live (2026-12-09) — 라이딩 모임·러닝 크루 당일 참석자 실시간 위치 공유 + 카카오맵 코스 위 표시
 *
 *  공유(내 위치 ON): 참석자 목록의 스위치 → 1분마다 내 위치를 RTDB openRidingLive/{rideId}/{uid} 에 저장.
 *    - 앱(안드로이드·아이폰)에서는 앱 백그라운드 위치(포그라운드 서비스)를 같이 켜 화면이 꺼져 있어도 위치를 모아 두고,
 *      1분 타이머·화면 복귀 때 가장 최근 위치를 저장한다. 웹 브라우저는 화면이 꺼지면 OS 가 멈춘다.
 *    - 모임 날짜(서울)가 지나면 자동 종료하고 내 위치 기록도 지운다.
 *  보기: StelvioLive.open(ctx) — 카카오맵에 코스 + 위치 공유 중인 참석자를 15초마다 갱신해서 표시.
 *  RTDB 는 REST(+ID 토큰)로 읽고 쓴다(폰 SDK 멈춤 이슈 회피 — project_live_room_rtdb_rest).
 */
(function () {
  'use strict';
  var DB = 'https://stelvio-ai-default-rtdb.firebaseio.com';
  var LS = 'stelvio_live_share_v1';
  var PUSH_MS = 60000, POLL_MS = 15000, STALE_MS = 5 * 60000, GONE_MS = 20 * 60000;
  var COLORS = ['#ff4b2b', '#2f6bff', '#00a88f', '#d6338a', '#f5a000', '#6a4cff', '#2e9e4f', '#e8590c'];

  function today() {
    try {
      var p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
      return p.year + '-' + p.month + '-' + p.day;
    } catch (e) { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(m, t) { try { if (window.stelvioRouteApi && window.stelvioRouteApi.toast) return window.stelvioRouteApi.toast(m, t || 'info'); } catch (e) {} try { alert(m); } catch (e2) {} }
  function me() { return window.authV9 && window.authV9.currentUser ? window.authV9.currentUser : null; }
  function token() { var u = me(); return u ? u.getIdToken() : Promise.reject(new Error('로그인이 필요해요')); }
  function node(rideId, uid) { return DB + '/openRidingLive/' + encodeURIComponent(rideId) + (uid ? '/' + encodeURIComponent(uid) : '') + '.json'; }
  function emit() { try { window.dispatchEvent(new CustomEvent('stelvio-live-share')); } catch (e) {} }
  function hav(a, b, c, d) {
    var R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
    var h = Math.sin(x / 2) * Math.sin(x / 2) + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) * Math.sin(y / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function ago(ms) {
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 45) return '방금'; var m = Math.round(s / 60);
    return m < 60 ? m + '분 전' : Math.floor(m / 60) + '시간 전';
  }

  /* ================= 내 위치 공유(보내기) ================= */
  var sh = { timer: null, watch: null, last: null, ctx: null, since: 0, nativeOn: false };
  function read() { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } }
  function nativeAb() { var ab = window.AndroidBridge; return ab && typeof ab.startBackgroundLocation === 'function' && typeof ab.getBackgroundLocations === 'function' ? ab : null; }
  function iosBridge() {
    var w = window.webkit; if (w && w.messageHandlers && w.messageHandlers.stelvioLocation) return w.messageHandlers.stelvioLocation;
    var rn = window.ReactNativeWebView;
    if (window.StelvioNativeLocationIOS && rn && rn.postMessage) return { postMessage: function (m) { rn.postMessage(JSON.stringify({ type: 'STELVIO_LOCATION', cmd: m && m.cmd })); } };
    return null;
  }
  function takeFix(f) {
    if (!f || !isFinite(f.lat) || !isFinite(f.lng)) return;
    var t = f.t || f.timestamp || Date.now();
    if (!sh.last || t >= sh.last.t) sh.last = { lat: +f.lat, lng: +f.lng, acc: f.acc != null ? +f.acc : null, spd: f.speed != null ? +f.speed : null, t: t };
  }
  /* 아이폰 앱이 밀어 주는 위치도 같이 받는다(루트맵이 쓰는 함수를 감싸서 원래 동작은 그대로) */
  (function () {
    var orig = window.stelvioNativeLocation;
    var wrap = function (data) {
      try { var d = typeof data === 'string' ? JSON.parse(data) : data; (Array.isArray(d) ? d : [d]).forEach(function (f) { if (sh.ctx) takeFix(f); }); } catch (e) {}
      if (typeof orig === 'function') return orig.apply(this, arguments);
    };
    wrap.__live = true;
    Object.defineProperty(window, 'stelvioNativeLocation', {
      configurable: true,
      get: function () { return wrap; },
      set: function (fn) { if (fn && !fn.__live) orig = fn; }
    });
  })();
  /* 앱 네이티브 위치 공유(2026-12-10): 화면이 잠기면 웹이 멈추므로 앱이 직접 1분마다 RTDB 에 저장(아이폰·안드로이드 새 빌드부터) */
  function liveNative() {
    var ab = window.AndroidBridge;
    if (ab && typeof ab.hasLiveShare === 'function' && typeof ab.startLiveShare === 'function') {
      return { start: function (o) { return ab.startLiveShare(JSON.stringify(o)) !== false; }, stop: function (rm) { try { ab.stopLiveShare(!!rm); } catch (e) {} } };
    }
    var rn = window.ReactNativeWebView;
    if (window.StelvioLiveShareIOS && rn && rn.postMessage) {
      var post = function (o) { rn.postMessage(JSON.stringify(Object.assign({ type: 'STELVIO_LIVE_SHARE' }, o))); };
      return { start: function (o) { post(Object.assign({ cmd: 'start' }, o)); return true; }, stop: function (rm) { post({ cmd: 'stop', remove: !!rm }); } };
    }
    return null;
  }
  function liveNativeStart(c) {
    var n = liveNative(), u = me();
    if (!n || !u || !u.refreshToken) return false;
    var key = '';
    try { key = (window.authV9 && window.authV9.app && window.authV9.app.options.apiKey) || ''; } catch (e) {}
    if (!key) return false;
    try { return n.start({ rideId: c.rideId, uid: c.uid, ymd: c.ymd, name: String(c.name || '').slice(0, 20), refreshToken: u.refreshToken, apiKey: key, db: DB }); } catch (e) { return false; }
  }
  function nativeStart() {
    if (sh.liveNative) return; // 앱이 직접 저장 중이면 루트맵용 백그라운드 위치는 켜지 않음
    var ios = iosBridge(), ab = nativeAb();
    try {
      if (ios) { ios.postMessage({ cmd: 'start' }); sh.nativeOn = true; }
      else if (ab) { sh.nativeOn = ab.startBackgroundLocation() !== false; sh.since = Date.now() - 60000; }
    } catch (e) {}
  }
  function nativeStop() {
    if (!sh.nativeOn) return; sh.nativeOn = false;
    try { var ios = iosBridge(), ab = nativeAb(); if (ios) ios.postMessage({ cmd: 'stop' }); else if (ab) ab.stopBackgroundLocation(); } catch (e) {}
  }
  function pullNative() {
    var ab = nativeAb(); if (!ab || !sh.nativeOn) return;
    try {
      var raw = ab.getBackgroundLocations(String(sh.since)) || '[]';
      if (raw.length > 2) { var arr = JSON.parse(raw); arr.forEach(takeFix); if (arr.length) sh.since = Math.max(sh.since, arr[arr.length - 1].t || Date.now()); }
    } catch (e) {}
  }
  function freshFix() {
    pullNative();
    if (sh.last && Date.now() - sh.last.t < 150000) return Promise.resolve(sh.last);
    return new Promise(function (res) {
      if (!navigator.geolocation) return res(sh.last);
      navigator.geolocation.getCurrentPosition(function (p) {
        takeFix({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, t: p.timestamp }); res(sh.last);
      }, function () { res(sh.last); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });
  }
  function push() {
    var c = sh.ctx; if (!c) return Promise.resolve();
    if (today() !== c.ymd) { stopShare(true); toast('모임 날짜가 지나 Live 루트맵 위치 공유를 종료했어요'); return Promise.resolve(); }
    return Promise.all([freshFix(), token()]).then(function (r) {
      var f = r[0]; if (!f) return;
      var body = { lat: +f.lat.toFixed(6), lng: +f.lng.toFixed(6), ts: Date.now(), n: String(c.name || '').slice(0, 20), y: c.ymd };
      if (f.acc != null) body.acc = Math.round(f.acc);
      if (f.spd != null && f.spd >= 0) body.spd = +(f.spd * 3.6).toFixed(1);
      return fetch(node(c.rideId, c.uid) + '?auth=' + encodeURIComponent(r[1]), { method: 'PUT', body: JSON.stringify(body), keepalive: true });
    }).catch(function () {});
  }
  function beginShare(ctx) {
    sh.ctx = ctx; sh.last = null;
    sh.liveNative = liveNativeStart(ctx);
    nativeStart();
    if (navigator.geolocation && !sh.watch) {
      sh.watch = navigator.geolocation.watchPosition(function (p) {
        takeFix({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, t: p.timestamp });
      }, function () {}, { enableHighAccuracy: true, maximumAge: 20000, timeout: 30000 });
    }
    clearInterval(sh.timer); sh.timer = setInterval(push, PUSH_MS);
    push();
  }
  function stopShare(removeRemote) {
    var c = sh.ctx || read();
    clearInterval(sh.timer); sh.timer = null;
    if (sh.watch != null && navigator.geolocation) { try { navigator.geolocation.clearWatch(sh.watch); } catch (e) {} }
    sh.watch = null; nativeStop(); sh.ctx = null; sh.last = null;
    if (sh.liveNative || liveNative()) { var n = liveNative(); if (n) n.stop(removeRemote !== false); }
    sh.liveNative = false;
    try { localStorage.removeItem(LS); } catch (e) {}
    if (removeRemote !== false && c && c.rideId && c.uid) {
      token().then(function (t) { return fetch(node(c.rideId, c.uid) + '?auth=' + encodeURIComponent(t), { method: 'DELETE', keepalive: true }); }).catch(function () {});
    }
    emit();
  }
  /** 위치 ON. ctx = { rideId, ymd, name } — 위치 권한을 먼저 확인한다. */
  function startShare(ctx) {
    var u = me();
    if (!u) return Promise.reject(new Error('로그인 후 사용할 수 있어요'));
    if (!ctx || !ctx.rideId || !ctx.ymd) return Promise.reject(new Error('모임 정보를 찾지 못했어요'));
    if (today() !== ctx.ymd) return Promise.reject(new Error('모임 당일에만 위치를 켤 수 있어요'));
    var c = { rideId: String(ctx.rideId), ymd: ctx.ymd, name: ctx.name || '', uid: u.uid };
    return new Promise(function (res, rej) {
      if (!navigator.geolocation) return rej(new Error('이 기기에서는 위치를 쓸 수 없어요'));
      navigator.geolocation.getCurrentPosition(function (p) {
        takeFix({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, t: p.timestamp }); res();
      }, function (e) { rej(new Error(e && e.code === 1 ? '위치 권한을 허용해 주세요(설정 > STELVIO > 위치)' : '현재 위치를 확인하지 못했어요')); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    }).then(function () {
      if (read() && read().rideId !== c.rideId) stopShare(true);
      try { localStorage.setItem(LS, JSON.stringify(c)); } catch (e) {}
      beginShare(c); emit();
    });
  }
  function isSharing(rideId) { var c = sh.ctx || read(); return !!(c && c.rideId === String(rideId) && c.ymd === today()); }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !sh.ctx) return;
    nativeStart(); push();
  });
  /* 앱을 다시 열었을 때 같은 날이면 공유 이어가기, 날짜가 지났으면 정리 */
  function resume() {
    var c = read(); if (!c || sh.ctx) return;
    if (c.ymd !== today()) { stopShare(true); return; }
    var u = me(); if (!u || u.uid !== c.uid) return;
    beginShare(c); emit();
  }
  var tries = 0, rt = setInterval(function () { tries++; if (me()) { clearInterval(rt); resume(); } else if (tries > 40) clearInterval(rt); }, 1500);

  /* ================= STELVIO Live 화면(보기) ================= */
  var V = null; // 열린 화면 상태

  function ensureKakao() {
    var api = window.stelvioRouteApi;
    return api && api.loadKakao ? api.loadKakao() : Promise.reject(new Error('카카오맵을 불러오지 못했어요'));
  }
  function loadCourse(url) {
    var f = window.openRidingLoadGpxText, g = window.openRidingGpx;
    if (!url || !f || !g) return Promise.resolve(null);
    return f(url, null, function () { return false; }).then(function (txt) { return txt ? g.parseGpxToTrack(txt) : null; }).catch(function () { return null; });
  }
  /* 코스 맵매칭(12-11, 루트맵 길안내 snapToCourse 방식): 코스 선분에 수선을 내려 가장 가까운 점에 아바타를 올린다.
   * 직전 진행 거리 근처(뒤 300m~앞 4km, 1분 간격 기준)를 먼저 찾고 → 못 찾으면 전체에서 다시 찾음(교차·왕복 코스에서 엉뚱한 구간 방지).
   * 코스에서 snapM 보다 멀면(코스 이탈) 실제 GPS 위치 그대로 표시. */
  function projSeg(c, i, lat, lng, kx, ky) {
    var a = c.latlngs[i - 1], b = c.latlngs[i];
    var ax = (a[1] - lng) * kx, ay = (a[0] - lat) * ky, bx = (b[1] - lng) * kx, by = (b[0] - lat) * ky;
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    var t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    var px = ax + dx * t, py = ay + dy * t, k0 = c.distancesKm[i - 1] || 0, k1 = c.distancesKm[i] || k0;
    return { d: Math.sqrt(px * px + py * py), lat: a[0] + (b[0] - a[0]) * t, lng: a[1] + (b[1] - a[1]) * t, km: k0 + (k1 - k0) * t };
  }
  function matchCourse(c, lat, lng, lastKm, acc) {
    if (!c || !c.latlngs || c.latlngs.length < 2) return null;
    var ky = 111320, kx = 111320 * Math.cos(lat * Math.PI / 180), n = c.latlngs.length, best = null, i, p;
    var snapM = Math.max(40, Math.min(90, (acc || 15) * 1.5 + 30));
    if (lastKm != null) {
      for (i = 1; i < n; i++) {
        if ((c.distancesKm[i] || 0) < lastKm - 0.3 || (c.distancesKm[i - 1] || 0) > lastKm + 4) continue;
        p = projSeg(c, i, lat, lng, kx, ky); if (!best || p.d < best.d) best = p;
      }
    }
    if (!best || best.d > snapM) {
      var g = null, all = [];
      for (i = 1; i < n; i++) { p = projSeg(c, i, lat, lng, kx, ky); all.push(p); if (!g || p.d < g.d) g = p; }
      // 처음 코스에 들어온 때(직전 진행 거리 없음)는 비슷하게 가까운 점 중 '가장 앞(출발에 가까운)' 점 — 출발·도착이 같은 순환 코스에서 출발점에 서 있어도 도착으로 잡히지 않게
      if (g && lastKm == null) { var lim = g.d + 20; for (i = 0; i < all.length; i++) if (all[i].d <= lim) { g = all[i]; break; } }
      if (g && (!best || g.d < best.d - 5)) best = g;
    }
    if (!best) return null;
    best.on = best.d <= snapM;
    return best;
  }
  /** 코스 위 진행 거리(km) → 좌표 */
  function pointAtKm(c, km) {
    var d = c.distancesKm, lo = 1, hi = d.length - 1;
    if (km <= 0) return c.latlngs[0];
    if (km >= d[hi]) return c.latlngs[hi];
    while (lo < hi) { var m = (lo + hi) >> 1; if (d[m] < km) lo = m + 1; else hi = m; }
    var a = c.latlngs[lo - 1], b = c.latlngs[lo], s = d[lo] - d[lo - 1], t = s > 0 ? (km - d[lo - 1]) / s : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  function bibHtml(r) {
    return '<div class="sl-bib' + (r.me ? ' is-me' : '') + ' is-' + r.state + '" style="--c:' + r.color + '">' +
      '<i class="sl-bib__ring"></i><b class="sl-bib__dot"></b>' +
      '<span class="sl-bib__tag">' + esc(r.name) + '</span></div>';
  }
  function shell() {
    var d = document.createElement('div');
    d.id = 'stelvioLiveScreen'; d.className = 'sl';
    d.innerHTML =
      '<div class="sl__map" id="slMap"></div>' +
      '<header class="sl__top">' +
        '<button type="button" class="sl__back" data-sl="close" aria-label="닫기"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>' +
        '<div class="sl__ttl"><span class="sl__live"><i></i>LIVE</span><strong id="slTitle"></strong></div>' +
        '<span class="sl__clock" id="slClock"></span>' +
      '</header>' +
      '<div class="sl__fab"><button type="button" data-sl="fit" aria-label="전체 보기"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>' +
      '<section class="sl__sheet" id="slSheet"><button type="button" class="sl__grab" data-sl="sheet" aria-label="목록 접기·펼치기"><i></i></button><div id="slBoard"></div></section>';
    return d;
  }
  function render() {
    if (!V) return;
    var now = Date.now(), list = V.riders.slice().sort(function (a, b) { return (b.km == null ? -1 : b.km) - (a.km == null ? -1 : a.km); });
    var live = list.filter(function (r) { return r.state === 'live'; }).length;
    var board = document.getElementById('slBoard'); if (!board) return;
    var total = V.course ? V.course.distancesKm[V.course.distancesKm.length - 1] : 0;
    var meSharing = isSharing(V.ctx.rideId);
    var h = '<div class="sl__sum"><div><b class="sl__n">' + live + '</b><span>명 실시간</span></div><div class="sl__sw"><span>내 위치</span>' +
      '<button type="button" class="sl__switch' + (meSharing ? ' is-on' : '') + '" role="switch" aria-checked="' + meSharing + '" data-sl="me"><i></i></button></div></div>';
    if (!list.length) {
      h += '<div class="sl__empty"><b>아직 위치를 켠 참석자가 없어요</b><span>참석자 목록에서 ‘위치 ON’을 켜면 1분마다 이 지도에 나타나요.</span></div>';
    } else {
      h += '<ol class="sl__rows">' + list.map(function (r) {
        var pct = total && r.km != null ? Math.max(0, Math.min(100, r.km / total * 100)) : null;
        var sep = '<u></u>';
        return '<li class="sl__row is-' + r.state + (r.me ? ' is-me' : '') + '" data-sl="go" data-uid="' + esc(r.uid) + '" style="--c:' + r.color + (pct != null ? ';--p:' + pct.toFixed(1) + '%' : '') + '">' +
          '<span class="sl-bib is-' + r.state + '"><i class="sl-bib__ring"></i><b class="sl-bib__dot"></b></span>' +
          '<div class="sl__who"><div class="sl__l1"><strong>' + esc(r.name) + (r.me ? ' <em>나</em>' : '') + '</strong>' + sep +
          '<span class="sl__st">' + (r.state === 'live' ? '실시간' : '신호 약함') + '</span>' + sep + '<span>' + ago(r.ts) + '</span>' +
          (r.km != null ? '<b>' + r.km.toFixed(1) + 'km</b>' : '') + '</div>' +
          (pct != null ? '<span class="sl__track"><i style="left:' + pct.toFixed(1) + '%"></i></span>' : '<span class="sl__track"></span>') + '</div></li>';
      }).join('') + '</ol>';
    }
    board.innerHTML = h;
    var ck = document.getElementById('slClock'); if (ck) ck.textContent = V.updated ? new Date(V.updated).toTimeString().slice(0, 5) + ' 갱신' : '불러오는 중';
  }
  function drawMarkers() {
    if (!V || !V.map) return;
    var K = window.kakao.maps;
    V.riders.forEach(function (r) {
      var ov = V.ovs[r.uid], pos = new K.LatLng(r.lat, r.lng);
      var html = bibHtml(r);
      if (!ov) {
        var el = document.createElement('div'); el.innerHTML = html; el.className = 'sl-ov';
        el.addEventListener('click', function () { if (ov.cur) V.map.panTo(new K.LatLng(ov.cur[0], ov.cur[1])); });
        ov = V.ovs[r.uid] = { o: new K.CustomOverlay({ position: pos, content: el, xAnchor: 0.5, yAnchor: 0.5, zIndex: r.me ? 20 : 10 }), el: el, cur: [r.lat, r.lng], km: r.onCourse ? r.km : null };
        ov.o.setMap(V.map);
      } else { if (ov.html !== html) ov.el.innerHTML = html; glide(ov, r); }
      ov.html = html;
    });
    Object.keys(V.ovs).forEach(function (u) {
      if (!V.riders.some(function (r) { return r.uid === u; })) { if (V.ovs[u].raf) cancelAnimationFrame(V.ovs[u].raf); V.ovs[u].o.setMap(null); delete V.ovs[u]; }
    });
  }
  /** 이전 표시 위치 → 새 위치로 1.2초 동안 이동. 둘 다 코스 위면 직선이 아니라 코스 선을 따라(진행 거리 보간) 이동 */
  function glide(ov, r) {
    var K = window.kakao.maps, c = V.course, from = ov.cur, k0 = ov.km, k1 = r.onCourse ? r.km : null;
    var along = c && k0 != null && k1 != null && k1 >= k0 - 0.05 && k1 - k0 < 6;
    ov.km = k1;
    if (ov.raf) cancelAnimationFrame(ov.raf);
    if (!from || (from[0] === r.lat && from[1] === r.lng)) { ov.cur = [r.lat, r.lng]; ov.o.setPosition(new K.LatLng(r.lat, r.lng)); return; }
    var t0 = performance.now(), D = 1200;
    var step = function (now) {
      var t = Math.min(1, (now - t0) / D), e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      var p = along ? pointAtKm(c, k0 + (k1 - k0) * e) : [from[0] + (r.lat - from[0]) * e, from[1] + (r.lng - from[1]) * e];
      ov.cur = p; ov.o.setPosition(new K.LatLng(p[0], p[1]));
      ov.raf = t < 1 ? requestAnimationFrame(step) : 0;
    };
    ov.raf = requestAnimationFrame(step);
  }
  function fit() {
    if (!V || !V.map) return;
    var K = window.kakao.maps, b = new K.LatLngBounds(), n = 0;
    if (V.course) V.course.latlngs.forEach(function (p, i) { if (i % 4 === 0) { b.extend(new K.LatLng(p[0], p[1])); n++; } });
    V.riders.forEach(function (r) { b.extend(new K.LatLng(r.lat, r.lng)); n++; });
    if (n) V.map.setBounds(b, 90, 40, 260, 40);
  }
  function applyData(obj) {
    var now = Date.now(), my = me() ? me().uid : '', allow = V.ctx.participants && V.ctx.participants.length ? V.ctx.participants.map(String) : null;
    var names = V.ctx.names || {}, out = [], i = 0;
    Object.keys(obj || {}).sort().forEach(function (uid) {
      var v = obj[uid]; i++;
      if (!v || !isFinite(v.lat) || !isFinite(v.lng) || !v.ts) return;
      if (allow && allow.indexOf(uid) < 0) return;
      if (v.y && v.y !== V.ctx.ymd) return;
      var age = now - v.ts; if (age > GONE_MS) return;
      var prev = V.km[uid], pr = matchCourse(V.course, +v.lat, +v.lng, prev, v.acc != null ? +v.acc : null);
      var on = !!(pr && pr.on);
      if (on) V.km[uid] = pr.km; else delete V.km[uid];
      out.push({ uid: uid, name: names[uid] || v.n || '참가자', lat: on ? pr.lat : +v.lat, lng: on ? pr.lng : +v.lng, onCourse: on, ts: v.ts, spd: v.spd != null ? +v.spd : null,
        km: on ? pr.km : null, // 코스에 들어오지 않았으면 진행 거리 없음(막대 비움)
        me: uid === my, state: age > STALE_MS ? 'weak' : 'live', color: COLORS[(V.colorIdx[uid] = V.colorIdx[uid] != null ? V.colorIdx[uid] : Object.keys(V.colorIdx).length) % COLORS.length] });
    });
    V.riders = out; V.updated = now; drawMarkers(); render();
    if (!V.fitted && (out.length || V.course)) { V.fitted = true; fit(); }
  }
  function poll() {
    if (!V) return;
    if (today() !== V.ctx.ymd) { close(); toast('Live 루트맵이 종료됐어요(모임 날짜 경과)'); return; }
    token().then(function (t) { return fetch(node(V.ctx.rideId) + '?auth=' + encodeURIComponent(t), { cache: 'no-store' }); })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (V) applyData(j || {}); }).catch(function () {});
  }
  function close() {
    if (!V) return;
    clearInterval(V.pt); clearInterval(V.rt);
    var el = V.el; V = null; if (el && el.parentNode) el.parentNode.removeChild(el);
    document.body.classList.remove('sl-open');
  }
  /** ctx = { rideId, ymd, title, gpxUrl, participants:[uid], names:{uid:이름}, myName } */
  function open(ctx) {
    if (!ctx || !ctx.rideId) return;
    if (today() !== ctx.ymd) { toast('Live 루트맵은 모임 당일에만 열려요'); return; }
    if (!me()) { toast('로그인 후 사용할 수 있어요'); return; }
    if (!(ctx.participants || []).map(String).includes(me().uid)) { toast('Live 루트맵은 참석 확정자만 볼 수 있어요'); return; }
    close();
    var el = shell(); document.body.appendChild(el); document.body.classList.add('sl-open');
    V = { ctx: ctx, el: el, map: null, course: null, riders: [], ovs: {}, km: {}, colorIdx: {}, updated: 0, fitted: false };
    document.getElementById('slTitle').textContent = ctx.title || 'Live 루트맵';
    render();
    el.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-sl]'); if (!b || !V) return;
      var a = b.getAttribute('data-sl');
      if (a === 'close') close();
      else if (a === 'fit') fit();
      else if (a === 'sheet') document.getElementById('slSheet').classList.toggle('is-min');
      else if (a === 'go') { var r = V.riders.filter(function (x) { return x.uid === b.getAttribute('data-uid'); })[0]; if (r && V.map) { V.map.setLevel(Math.min(V.map.getLevel(), 4)); V.map.panTo(new window.kakao.maps.LatLng(r.lat, r.lng)); } }
      else if (a === 'me') {
        var on = isSharing(V.ctx.rideId), done = function () { render(); poll(); };
        if (on) { stopShare(true); done(); }
        else startShare({ rideId: V.ctx.rideId, ymd: V.ctx.ymd, name: V.ctx.myName || '' }).then(done).catch(function (er) { toast(er.message || '위치를 켜지 못했어요', 'error'); });
      }
    });
    Promise.all([ensureKakao(), loadCourse(ctx.gpxUrl)]).then(function (r) {
      if (!V || V.el !== el) return;
      var K = window.kakao.maps; V.course = r[1];
      V.map = new K.Map(document.getElementById('slMap'), { center: new K.LatLng(37.5665, 126.978), level: 7 });
      V.map.addControl(new K.ZoomControl(), K.ControlPosition.RIGHT);
      if (V.course) {
        var path = V.course.latlngs.map(function (p) { return new K.LatLng(p[0], p[1]); });
        new K.Polyline({ map: V.map, path: path, strokeWeight: 9, strokeColor: '#ffffff', strokeOpacity: 0.95, zIndex: 1 });
        new K.Polyline({ map: V.map, path: path, strokeWeight: 5, strokeColor: '#7c3aed', strokeOpacity: 0.95, zIndex: 2 });
        var flag = function (p, cls, t) { var d = document.createElement('div'); d.className = 'sl-flag ' + cls; d.textContent = t; new K.CustomOverlay({ map: V.map, position: p, content: d, yAnchor: 1.15, zIndex: 5 }); };
        flag(path[0], 'is-s', '출발'); flag(path[path.length - 1], 'is-f', '도착');
      }
      fit(); poll();
    }).catch(function () { toast('지도를 불러오지 못했어요. 잠시 후 다시 열어 주세요', 'error'); });
    V.pt = setInterval(poll, POLL_MS);
    V.rt = setInterval(render, 20000);
  }

  window.StelvioLive = { open: open, close: close, startShare: startShare, stopShare: stopShare, isSharing: isSharing, today: today };
})();
