/**
 * 아웃도어 라이딩 (2026-10-19) — #outdoorRideScreen
 *
 * - 휴대폰 GPS(navigator.geolocation.watchPosition)로 현재 속도·이동 거리·평균 속도·경과 시간·누적 고도 계산
 * - GPX 코스맵(라이딩 모임 코스 또는 내 코스 라이브러리)을 지도에 그리고 실시간 안내(가민 코스 안내와 비슷하게):
 *   진행 방향 회전 안내(○○m 후 좌/우회전), 코스 이탈 경고, 남은 거리
 * - 라이딩 시작/일시정지, 종료 시 훈련 일지 저장(saveStravaActivityToFirebase, source 'stelvio_outdoor' → Supabase rides
 *   'stelvio', 경로는 summary_polyline) + GPX 파일 받기
 * 진입: 라이딩 모임 상세 "이 코스로 아웃도어 라이딩" → window.openOutdoorRide({ gpxUrl, title, rideId })
 */
(function () {
  'use strict';

  var SCREEN_ID = 'outdoorRideScreen';
  var GAUGE_MAX_KMH = 60;
  var OFF_COURSE_M = 45; // 코스에서 이만큼 벗어나면 이탈 경고
  var TURN_MIN_DEG = 35; // 이 각도 이상 꺾이면 회전 안내
  var TURN_ANNOUNCE_M = 400; // 이 거리 안의 다음 회전만 안내
  var TURN_BIG_M = 150; // 이 거리 안이면 큰 회전 화살표 카드 + 지도 확대 + 회전 구간 강조
  var TURN_ZOOM = 18;

  var st = {
    status: 'idle', // idle | running | paused
    elapsedMs: 0,
    runSince: 0,
    startedAt: 0,
    distanceM: 0,
    elevGainM: 0,
    altBase: null,
    altEma: null,
    speedKmh: 0,
    displaySpeed: 0,
    lastFix: null, // { lat, lng, t, acc }
    lastFixAt: 0,
    lastTrackPt: null,
    track: [], // [lat, lng, ele|null, timeMs]
    watchId: null,
    map: null,
    meMarker: null,
    trail: null,
    course: null, // { title, latlngs, cum[], turns[], totalM }
    courseLayer: null,
    courseIdx: 0,
    follow: true,
    timer: null,
    rafId: null,
    prevScreen: '',
    gpsQuality: 0,
    lastNavText: '',
    turnBigIdx: null,
    turnBuzz: {},
    turnLayer: null,
    turnLayerIdx: null,
    turnZoomed: false,
    zoomBeforeTurn: 16,
    maxSpeedKmh: 0,
    movingMs: 0,
    headingUp: true,
    heading: null,
    appliedHeading: null,
    mapRotDeg: null,
    lastHeadPt: null
  };

  function $(id) { return document.getElementById(id); }
  function setText(id, v) {
    var el = $(id);
    if (el && el.textContent !== String(v)) el.textContent = String(v);
  }
  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type);
  }
  /* ---------- 소리 안내(2026-10-20): 알림음(Web Audio) + 한국어 음성(speechSynthesis) ----------
   * 모드: 'voice'(음성+알림음) → 'beep'(알림음만) → 'off'. 기기에 기억(localStorage).
   * 휴대폰은 사용자가 화면을 터치한 뒤에만 소리를 낼 수 있어 시작·메뉴·경로 선택 때 unlockAudio() 로 미리 깨운다. */
  var SOUND_LS = 'stelvioOutdoorSound';
  var soundMode = (function () { try { return localStorage.getItem(SOUND_LS) || 'voice'; } catch (e) { return 'voice'; } })();
  var audioCtx = null;
  /*
   * 2026-10-22: 안내음·음성이 나올 때 휴대폰에서 듣던 음악이 멈추지 않게.
   *  iPhone(Safari·앱 WebView)은 웹 소리가 나면 오디오를 '단독 재생'으로 잡아 다른 앱 음악을 끊는다 →
   *  Audio Session API(iOS 16.4+)로 'ambient'(다른 앱 소리와 섞어서 재생)로 둔다.
   *  알림음이 끝나면 AudioContext 를 suspend 해 오디오를 계속 붙잡고 있지 않게 한다(Android WebView 포함).
   */
  function mixWithOtherAudio() {
    try {
      if (navigator.audioSession && navigator.audioSession.type !== 'ambient') navigator.audioSession.type = 'ambient';
    } catch (e) {}
  }
  function releaseAudioSoon(ms) {
    clearTimeout(releaseAudioSoon.t);
    releaseAudioSoon.t = setTimeout(function () {
      try { if (audioCtx && audioCtx.state === 'running' && !arr.w) audioCtx.suspend(); } catch (e) {} // 도착 알림 중에는 유지
    }, ms);
  }
  function unlockAudio() {
    mixWithOtherAudio();
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      releaseAudioSoon(1500);
    } catch (e) {}
    // 음성 엔진도 첫 터치 때 빈 문장으로 깨움(iOS)
    try {
      if (!unlockAudio.spoke && window.speechSynthesis && window.SpeechSynthesisUtterance) {
        unlockAudio.spoke = true;
        var u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        window.speechSynthesis.speak(u);
      }
    } catch (e) {}
  }
  /** seq: [[주파수Hz, 길이ms, 시작지연ms], ...] — 짧은 사인파 음(부드러운 시작·끝) */
  function playTones(seq, vol) {
    if (soundMode === 'off' || !audioCtx) return;
    try {
      mixWithOtherAudio();
      clearTimeout(releaseAudioSoon.t);
      if (audioCtx.state === 'suspended') audioCtx.resume();
      // 앞 소리가 끝난 뒤 이어서(겹치지 않게)
      var t0 = Math.max(audioCtx.currentTime + 0.02, playTones.busyUntil || 0);
      var endMs = 0;
      seq.forEach(function (n) { endMs = Math.max(endMs, (n[2] || 0) + n[1]); });
      playTones.busyUntil = t0 + endMs / 1000 + 0.12;
      releaseAudioSoon(Math.max(0, playTones.busyUntil - audioCtx.currentTime) * 1000 + 600);
      seq.forEach(function (n) {
        var osc = audioCtx.createOscillator();
        var g = audioCtx.createGain();
        var start = t0 + (n[2] || 0) / 1000;
        var dur = n[1] / 1000;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n[0], start);
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(vol || 0.35, start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        osc.connect(g);
        g.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur + 0.02);
      });
    } catch (e) {}
  }
  /** priority: 재탐색·이탈·도착 안내 — 바로 뒤 회전 안내가 이 말을 끊지 않고 이어서 말한다 */
  function speak(text, priority) {
    if (soundMode !== 'voice' || !text) return;
    mixWithOtherAudio();
    try {
      var synth = window.speechSynthesis;
      var now = Date.now();
      var keep = !priority && speak.priorityUntil && now < speak.priorityUntil;
      if (!synth || !window.SpeechSynthesisUtterance) {
        // Android 앱(WebView)은 speechSynthesis 가 없다 — 1.0.7 이상 앱의 네이티브 TTS(AndroidBridge.speak) 사용
        var ab = window.AndroidBridge;
        if (ab && typeof ab.speak === 'function') {
          if (priority) speak.priorityUntil = now + 3500;
          setTimeout(function () { try { ab.speak(String(text), !keep); } catch (e) {} }, 380);
        }
        return;
      }
      if (!keep) synth.cancel();
      if (priority) speak.priorityUntil = now + 3500;
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR';
      u.rate = 1.05;
      u.volume = 1;
      var ko = (synth.getVoices() || []).filter(function (v) { return /^ko/i.test(v.lang); })[0];
      if (ko) u.voice = ko;
      // 알림음이 끝난 뒤 말하도록 살짝 늦춤
      setTimeout(function () { try { synth.speak(u); } catch (e) {} }, 380);
    } catch (e) {}
  }
  /** 안내 거리: 10m 단위(100m → 90m → 80m … → 10m), 최소 10m — 카드·안내줄·음성 공통 */
  function navDistM(dm) {
    return Math.max(10, Math.round(dm / 10) * 10);
  }
  function voiceDist(dm) {
    var m = navDistM(dm);
    return m >= 1000 ? (m / 1000).toFixed(1) + '킬로미터' : m + '미터';
  }
  /** 상황별 소리 */
  function cue(kind, text) {
    switch (kind) {
      case 'turnFar': playTones([[880, 140, 0], [1175, 200, 160]]); break; // 분기점 접근: 띵-띵
      case 'turnPre': playTones([[880, 160, 0]], 0.25); break; // 미리 알림(약 30초 전): 짧은 한 번
      case 'turnNear': playTones([[1319, 110, 0], [1319, 110, 150], [1568, 220, 300]], 0.4); break; // 바로 앞: 빠른 세 번
      case 'off': playTones([[440, 260, 0], [330, 360, 300]], 0.4); break; // 이탈: 낮은 경고음
      case 'reroute': playTones([[784, 120, 0], [988, 120, 140], [1319, 220, 280]]); break; // 재탐색 완료
      case 'arrive': playTones([[784, 160, 0], [988, 160, 180], [1175, 160, 360], [1568, 420, 540]]); break; // 도착
      default: break;
    }
    speak(text, kind === 'reroute' || kind === 'off' || kind === 'arrive');
  }
  function soundLabel() {
    return soundMode === 'voice' ? '소리 안내: 음성 + 알림음' : soundMode === 'beep' ? '소리 안내: 알림음만' : '소리 안내: 끔';
  }
  window.cycleOutdoorSound = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    unlockAudio();
    soundMode = soundMode === 'voice' ? 'beep' : soundMode === 'beep' ? 'off' : 'voice';
    try { localStorage.setItem(SOUND_LS, soundMode); } catch (err) {}
    setText('outdSoundLabel', soundLabel());
    if (soundMode !== 'off') cue('turnFar', soundMode === 'voice' ? '소리 안내를 켰습니다' : '');
  };

  function isActive() {
    var el = $(SCREEN_ID);
    return !!(el && el.classList.contains('active'));
  }

  /* ---------- 지리 계산 ---------- */
  function hav(lat1, lon1, lat2, lon2) {
    var R = 6371000;
    var toR = Math.PI / 180;
    var dLat = (lat2 - lat1) * toR;
    var dLon = (lon2 - lon1) * toR;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function bearing(lat1, lon1, lat2, lon2) {
    var toR = Math.PI / 180;
    var y = Math.sin((lon2 - lon1) * toR) * Math.cos(lat2 * toR);
    var x = Math.cos(lat1 * toR) * Math.sin(lat2 * toR) - Math.sin(lat1 * toR) * Math.cos(lat2 * toR) * Math.cos((lon2 - lon1) * toR);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function angleDiff(a, b) {
    var d = (b - a + 540) % 360 - 180;
    return d; // -180~180, + = 오른쪽
  }

  /* ---------- 표시 ---------- */
  function fmtHms(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
  }
  function elapsedNow() {
    return st.elapsedMs + (st.status === 'running' && st.runSince ? Date.now() - st.runSince : 0);
  }

  function buildGaugeScale() {
    var ticks = $('outd-gauge-ticks');
    var labels = $('outd-gauge-labels');
    if (!ticks || !labels || ticks.childNodes.length) return;
    var ns = 'http://www.w3.org/2000/svg';
    var cx = 100, cy = 140, r = 80;
    // 눈금: 모바일 개인훈련 속도계와 같은 디자인 — 총 25개(주눈금 7 + 보조 18), 흰색,
    // 주눈금(10 km/h마다) 길이 14·두께 2.5, 보조(2.5 km/h마다) 길이 7·두께 1.5, 안쪽 시작 반지름 70
    var innerR = r - 10;
    for (var i0 = 0; i0 <= 24; i0++) {
      var major = i0 % 4 === 0;
      var rad = Math.PI + (i0 / 24) * Math.PI;
      var len = major ? 14 : 7;
      var ln = document.createElementNS(ns, 'line');
      ln.setAttribute('x1', cx + innerR * Math.cos(rad));
      ln.setAttribute('y1', cy + innerR * Math.sin(rad));
      ln.setAttribute('x2', cx + (innerR + len) * Math.cos(rad));
      ln.setAttribute('y2', cy + (innerR + len) * Math.sin(rad));
      ln.setAttribute('stroke', '#ffffff');
      ln.setAttribute('stroke-width', major ? '2.5' : '1.5');
      ticks.appendChild(ln);
    }
    renderGaugeLabels();
  }
  /** 숫자: 0km/h, 10 … 60 (오토바이 경로 안내 중에는 ×3 → 0 … 180). 원 바깥, 다른 계기판과 같은 반지름 98 */
  function renderGaugeLabels() {
    var labels = $('outd-gauge-labels');
    if (!labels) return;
    var ns = 'http://www.w3.org/2000/svg';
    var cx = 100, cy = 140, step = GAUGE_MAX_KMH / 6;
    labels.textContent = '';
    for (var i = 0; i <= 6; i++) {
      var val = Math.round(i * step);
      var ang = Math.PI + (i / 6) * Math.PI;
      var t = document.createElementNS(ns, 'text');
      t.setAttribute('x', cx + 98 * Math.cos(ang));
      t.setAttribute('y', cy + 98 * Math.sin(ang));
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('dominant-baseline', 'middle');
      t.setAttribute('fill', i === 3 ? '#ef4444' : '#ffffff'); // 가운데 눈금(30 / 오토바이 90)은 빨간색
      t.setAttribute('font-size', '10');
      t.setAttribute('font-weight', '600');
      t.textContent = val === 0 ? '0km/h' : String(val);
      labels.appendChild(t);
    }
  }
  /*
   * 2026-10-30: 이동 수단에 맞춘 계기판 — 오토바이면 눈금 ×3(0~180km/h),
   * 이동 거리 'km' 위에 지금 이동 수단 아이콘(흰색: 오토바이·자전거·걷기).
   * 이동 수단 = 안내 중인 길찾기 경로의 수단, 경로가 없으면 길찾기에서 고른 탭.
   */
  /*
   * 속도계 안 아이콘은 순수 SVG(2026-10-30): foreignObject(HTML)는 휴대폰 WebView 에서 위치가 어긋나
   * ('20' 눈금 근처로 이동) — 자전거는 선, 오토바이·걷기는 이미지 + 흰색 필터(#outdWhiteFilter)
   */
  var GAUGE_SVG_ICONS = {
    bike: '<svg x="93.5" y="72.5" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17" r="3.5"/><circle cx="18.5" cy="17" r="3.5"/><path d="M5.5 17l4-8h6l3 8"/><path d="M9.5 9l3 8h2"/><path d="M14 6h2.5l1 3"/><path d="M8 6h3"/></svg>',
    moto: '<image x="92.5" y="71.5" width="15" height="15" href="assets/img/motorcycle.svg?v=20261022" preserveAspectRatio="xMidYMid meet" filter="url(#outdWhiteFilter)"/>',
    walk: '<image x="93.5" y="72.5" width="13" height="13" href="assets/img/walking.svg?v=20261024" preserveAspectRatio="xMidYMid meet" filter="url(#outdWhiteFilter)"/>'
  };
  var GAUGE_MODE_ICONS = {
    bike: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="17" r="3.5"/><circle cx="18.5" cy="17" r="3.5"/><path d="M5.5 17l4-8h6l3 8"/><path d="M9.5 9l3 8h2"/><path d="M14 6h2.5l1 3"/><path d="M8 6h3"/></svg>',
    moto: '<span class="outd-route__moto-ico" aria-hidden="true"></span>',
    walk: '<span class="outd-route__walk-ico" aria-hidden="true"></span>'
  };
  function gaugeTravel() {
    // 사용자가 고른 이동 수단(길찾기 탭·속도계 아이콘 팝업)이 우선, 아니면 안내 중인 경로의 수단
    if (travelModeUserSet && travelMode) return travelMode;
    var rm = st.course && st.course.isRoute && st.course.routeMode;
    if (rm) return /^moto/.test(rm) ? 'moto' : /^walk/.test(rm) ? 'walk' : 'bike';
    return travelMode || 'bike';
  }
  /*
   * 2026-10-30: 속도계 이동 수단 아이콘을 누르면 오토바이·자전거·걷기 선택 팝업.
   * 고르면 길찾기 탭도 같은 수단으로 바뀌고, 길찾기 경로를 안내 중이면 같은 목적지로 새 수단 경로 후보를 길찾기 화면에 보여 줌.
   */
  var GAUGE_MODE_LIST = [['moto', '오토바이'], ['bike', '자전거'], ['walk', '걷기']];
  window.openOutdoorTravelPicker = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var screen = $(SCREEN_ID);
    if (!screen) return;
    var el = $('outdTravelPick');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdTravelPick';
      el.className = 'outd-tpick';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', '이동 수단 선택');
      el.innerHTML = '<div class="outd-tpick__card"><div class="outd-tpick__head"><b>이동 수단 선택</b>' +
        '<button type="button" class="outd-dest__x" data-tpick-close aria-label="닫기">✕</button></div>' +
        '<div class="outd-tpick__list">' + GAUGE_MODE_LIST.map(function (x) {
          return '<button type="button" class="outd-tpick__btn" data-tpick="' + x[0] + '"><span class="outd-tpick__ico">' +
            GAUGE_MODE_ICONS[x[0]] + '</span><span class="outd-tpick__lbl">' + x[1] + '</span></button>';
        }).join('') + '</div><div class="outd-tpick__hint">길찾기 중이면 같은 목적지로 새 경로를 고를 수 있습니다</div></div>';
      screen.appendChild(el);
      el.addEventListener('click', function (ev) {
        if (ev.target === el || ev.target.closest('[data-tpick-close]')) { el.style.display = 'none'; return; }
        var b = ev.target.closest('[data-tpick]');
        if (!b) return;
        el.style.display = 'none';
        selectTravelFromGauge(b.getAttribute('data-tpick'));
      });
    }
    var cur = gaugeTravel();
    Array.prototype.forEach.call(el.querySelectorAll('[data-tpick]'), function (b) {
      var on = b.getAttribute('data-tpick') === cur;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    el.style.display = 'flex';
  };
  function selectTravelFromGauge(m) {
    var c = st.course;
    var routeTravel = c && c.isRoute && c.routeMode ? (/^moto/.test(c.routeMode) ? 'moto' : /^walk/.test(c.routeMode) ? 'walk' : 'bike') : null;
    travelMode = m;
    travelModeUserSet = true;
    renderTravelModes(); // 길찾기 탭 + 속도계 아이콘
    var dest = c && c.isRoute && c.dest ? c.dest : null;
    if (dest && routeTravel !== m) {
      // 안내 중인 경로가 있으면 같은 목적지로 새 이동 수단 경로 후보를 길찾기 화면에서 고르게
      window.openOutdoorRouteSearch({ noFocus: true });
      chooseDestination({ lat: dest.lat, lng: dest.lng, name: dest.name || '목적지', sub: dest.sub || '' });
    } else {
      toast('이동 수단: ' + ({ moto: '오토바이', bike: '자전거', walk: '걷기' }[m] || ''), 'info');
    }
  }
  function syncGaugeMode() {
    var m = gaugeTravel();
    // 2026-10-30: 눈금은 지금 이동 수단(속도계 아이콘·길찾기 탭에서 고른 수단, 없으면 안내 중 경로) 기준 — 오토바이 0~180, 자전거 0~60, 걷기 0~30
    var max = m === 'moto' ? 180 : m === 'walk' ? 30 : 60;
    if (max !== GAUGE_MAX_KMH) { GAUGE_MAX_KMH = max; renderGaugeLabels(); }
    var ico = $('outdGaugeModeIco');
    if (ico && ico.__mode !== m) {
      ico.__mode = m;
      ico.innerHTML = GAUGE_SVG_ICONS[m] || '';
      var hit = $('outdGaugeModeHit');
      if (hit) hit.setAttribute('aria-label', '이동 수단: ' + ({ moto: '오토바이', bike: '자전거', walk: '걷기' }[m] || '') + ' · 눌러서 바꾸기');
    }
  }

  /** 정수 부분은 가운데(text-anchor middle), 소수점 이하는 정수 오른쪽 끝에 작게 붙인다 */
  /** @param {boolean} [centerAll] true 면 정수+소수 전체를 가운데(x=100)에 — 현재 속도(양옆 시작·종료 버튼과 겹치지 않게, 2026-10-30) */
  function setSplitNumber(intId, decId, value, decimals, centerAll) {
    var intEl = $(intId);
    var decEl = $(decId);
    if (!intEl || !decEl) return;
    var v = Math.max(0, Number(value) || 0);
    var str = v.toFixed(decimals);
    var dot = str.indexOf('.');
    var ip = dot >= 0 ? str.slice(0, dot) : str;
    var dp = dot >= 0 ? str.slice(dot) : '';
    var changed = false;
    if (intEl.textContent !== ip) { intEl.textContent = ip; changed = true; }
    if (decEl.textContent !== dp) { decEl.textContent = dp; changed = true; }
    if (changed || !decEl.__placed) {
      /* 2026-10-24 발열: 글자 폭 재기(getComputedTextLength)는 값을 바꾼 직후라 매번 화면 강제 재계산을 일으켰다
         (속도 숫자가 바뀌는 프레임마다) → 숫자 문자열별로 한 번만 재고 기억 */
      var wc = intEl.__wCache || (intEl.__wCache = {});
      var w = wc[ip] || 0;
      if (!w) {
        try { w = intEl.getComputedTextLength(); } catch (e) {}
        if (w > 0) wc[ip] = w;
      }
      if (w > 0 && centerAll) {
        var dc = decEl.__wCache || (decEl.__wCache = {});
        var dw = dc[dp];
        if (dw == null) {
          dw = 0;
          try { dw = decEl.getComputedTextLength(); } catch (e2) {}
          if (dw > 0 || !dp) dc[dp] = dw;
        }
        var cx = intEl.__cx != null ? intEl.__cx : (intEl.__cx = Number(intEl.getAttribute('x')) || 100);
        var ix = cx - (w + 1 + dw) / 2 + w / 2; // 정수 가운데 x(text-anchor middle)
        intEl.setAttribute('x', ix.toFixed(1));
        decEl.setAttribute('x', (ix + w / 2 + 1).toFixed(1));
        decEl.__placed = dw > 0 || !dp; // 화면이 가려져 소수 폭을 못 쟀으면 다음에 다시
      } else if (w > 0) {
        decEl.setAttribute('x', (Number(intEl.getAttribute('x')) + w / 2 + 1).toFixed(1));
        decEl.__placed = true;
      }
    }
  }

  /** 평균 속도 = 거리 ÷ 이동 시간(멈춘 시간 제외, 스트라바·가민과 같은 기준). 이동 시간이 없으면 경과 시간 */
  function avgSpeedKmh() {
    var ms = st.movingMs > 0 ? st.movingMs : elapsedNow();
    var v = ms > 0 ? (st.distanceM / 1000) / (ms / 3600000) : 0;
    return isFinite(v) ? v : 0;
  }

  /*
   * 목적지 안내 카드(2026-10-31): 길찾기로 목적지를 고르면 아래 안내 카드에
   *  "○○ 경로로 안내합니다" + "도착 예정 시간 : 18시 20분"(지금 + 남은 거리 ÷ 평균 속도).
   *  아직 평균 속도가 없으면(기록 전·출발 직후) 이동 수단별 보통 속도로 계산.
   */
  var ETA_DEFAULT_KMH = { walk: 4.5, walkShort: 4.5, walkBack: 4.5, moto: 35, motoShort: 35, motoBack: 35 };
  function renderDestCard() {
    var empty = $('outdMapEmpty'), c = st.course;
    if (!empty || !(c && c.isRoute && c.dest)) return;
    var rem = st.remainM != null ? st.remainM : c.totalM;
    var avg = avgSpeedKmh();
    if (!(avg >= 1) || st.distanceM < 300) avg = ETA_DEFAULT_KMH[c.routeMode] || 18;
    var durMin = Math.max(1, Math.round((rem / 1000) / avg * 60));
    var eta = new Date(Date.now() + durMin * 60000);
    // 소요 시간: 60분 미만 '약 35분', 이상 '약 1시간 20분'
    var durTxt = durMin < 60 ? durMin + '분' : Math.floor(durMin / 60) + '시간' + (durMin % 60 ? ' ' + (durMin % 60) + '분' : '');
    var html = '<span class="outd-map-empty__dest"><b>' + escHtml(c.dest.name || '목적지') + '</b> 경로로 안내합니다</span>' +
      '<span class="outd-map-empty__eta">도착 예정 시간 : ' + eta.getHours() + '시 ' + String(eta.getMinutes()).padStart(2, '0') + '분(약 ' + durTxt + ')</span>';
    if (empty.__destHtml !== html) { empty.innerHTML = html; empty.__destHtml = html; }
    empty.classList.add('is-dest');
    if (empty.style.display === 'none') empty.style.display = '';
  }
  // 기록 전(1초 타이머가 없을 때)에도 시간이 흐르면 도착 예정 시간이 바뀌게
  setInterval(function () { if (st.course && st.course.isRoute && !st.timer) renderDestCard(); }, 20000);

  function renderStats() {
    syncGaugeMode(); // 이동 수단 아이콘·오토바이 눈금(경로 선택·해제 직후에도)
    renderDestCard();
    var el = elapsedNow();
    setText('outd-main-timer', fmtHms(el));
    setSplitNumber('outd-ui-distance', 'outd-ui-distance-dec', st.distanceM / 1000, 2);
    setText('outdExpDist', (st.distanceM / 1000).toFixed(2)); // 지도 크게 보기 위쪽 이동 거리
    var avg = avgSpeedKmh();
    setText('outd-ui-avg', (isFinite(avg) ? avg : 0).toFixed(1));
    setText('outd-ui-elev', Math.round(st.elevGainM));
    setText('outd-ui-dist3', (st.distanceM / 1000).toFixed(2)); // 하단 세 번째 칸을 '이동 거리'로 골랐을 때
    // 남은 거리: 코스맵(피니쉬)·길찾기(목적지)까지. 코스가 없으면(자유 라이딩) --
    if (!st.course) setText('outd-ui-remain', '--');
    // GPS 신호가 5초 넘게 끊기면 속도 0 으로
    if (Date.now() - st.lastFixAt > 5000 && st.speedKmh !== 0) {
      st.speedKmh = 0;
      if (st.spdF) { st.spdF.moving = false; st.spdF.v = 0; st.spdF.a = 0; }
      noteSpeed(0);
      kickLoop();
    }
    var prevShown = st.shownKmh;
    updateShown(); // 순간 0 이 1.2초 넘게 이어지면 0 으로
    if (prevShown !== st.shownKmh) kickLoop();
    deadReckon(); // GPS 끊김(터널 등) 추정 이동
  }

  /* 배터리·발열 최적화(2026-10-19): 바늘 애니메이션은 초당 최대 30번, 목표 속도에 도달하면 멈추고
     새 GPS 값이 오면(kickLoop) 다시 시작. 화면이 가려져 있으면(document.hidden) 그리지 않는다. */
  /*
   * 표시 속도(2026-10-29) — 파워의 '3초 평균 파워'처럼 최근 몇 초 평균을 현재 속도로 표시.
   *  - 창 길이: 10km/h 미만(걷기·달리기·저속) 3초, 그 이상(자전거) 2초 — 빠른 속도에서는 반응이 늦어 보이지 않게
   *  - 순간 0 은 평균에 넣지 않고 1.2초 넘게 이어질 때만 0(신호등 정지 등) — 걷는 중 0 깜빡임 방지
   *  - 멈췄다가 다시 출발하면 평균을 새로 시작(0 이 섞여 출발 속도가 늦게 오르지 않게)
   *  거리·이동 시간·최고 속도 계산은 그대로 원래 속도(st.speedKmh)를 쓴다. 화면 표시(바늘·숫자)만 이 값.
   */
  var SHOWN_ZERO_MS = 1200;
  function noteSpeed(kmh) {
    var now = Date.now(), h = st.spdWin || (st.spdWin = []);
    if (kmh > 0) {
      if (!st.shownKmh) h.length = 0; // 정지 → 출발: 새로 시작
      st.zeroSince = 0;
    } else if (!st.zeroSince) {
      st.zeroSince = now;
    }
    h.push([now, kmh]);
    while (h.length > 1 && now - h[1][0] > 4000) h.shift();
    updateShown(now);
  }
  /** 2026-10-31: 자전거·오토바이 표시 속도 — 속도 추정기가 계산(일정 주행 2초 평균, 가속·감속은 지연 없이). 걷기는 null */
  function vehicleShown(now) {
    var SF = window.OutdoorSpeedFilter;
    if (!SF || !SF.display || !st.spdF) return null;
    return SF.display(st.spdF, now || Date.now());
  }
  function updateShown(now) {
    now = now || Date.now();
    var vs = vehicleShown(now);
    if (vs != null) { st.shownKmh = vs; return; }
    var h = st.spdWin || [];
    if (!h.length || (st.zeroSince && now - st.zeroSince >= SHOWN_ZERO_MS)) { st.shownKmh = 0; if (h.length) h.length = 0; return; }
    var win = (st.shownKmh || 0) >= 10 ? 2000 : 3000, sum = 0, wsum = 0;
    for (var i = 0; i < h.length; i++) {
      if (!(h[i][1] > 0)) continue; // 확인 안 된 순간 0 은 빼고
      var t0 = Math.max(h[i][0], now - win), t1 = i + 1 < h.length ? h[i + 1][0] : now;
      if (i === h.length - 1) t1 = Math.max(t1, t0 + 1); // 방금 들어온 값도 반영
      if (t1 <= t0) continue;
      sum += h[i][1] * (t1 - t0); wsum += t1 - t0;
    }
    if (wsum > 0) st.shownKmh = sum / wsum;
  }
  function shownSpeed() {
    var vs = vehicleShown();
    if (vs != null) return (st.shownKmh = vs);
    return st.shownKmh != null ? st.shownKmh : st.speedKmh;
  }
  /** 가속·감속 중엔 다음 GPS 가 올 때까지(최대 1초) 표시 속도가 계속 변하므로 애니메이션을 멈추지 않음 */
  function shownRamping() {
    var f = st.spdF;
    return !!(f && f.mode !== 'walk' && f.moving && Math.abs(f.a || 0) >= 0.35 && Date.now() - (f.fixAt || 0) < 1000);
  }

  var FRAME_MS = 16; // 60fps 로 부드럽게(2026-11-10)
  /*
   * 2026-11-01 안드로이드 가로 화면(차량 거치·분할 화면 등)에서 속도계 바늘·현재 속도가 멈추던 문제:
   *  속도계는 브라우저 프레임 신호(requestAnimationFrame)로만 다시 그렸는데, 일부 안드로이드 WebView 는 화면이 보이는데도
   *  이 신호를 멈추거나 '숨김(document.hidden)'으로 알려 와 바늘·숫자만 갱신되지 않았다(지도·하단 값은 계속 갱신).
   *  → 프레임 신호가 0.4초 넘게 오지 않거나 숨김으로 알려 오면 GPS 가 들어올 때마다 직접 한 번 그린다.
   */
  function nowTs() { return window.performance && performance.now ? performance.now() : Date.now(); }
  /*
   * 2026-11-10 안드로이드 태블릿에서 숫자가 24 → 32 처럼 건너뛰던 문제:
   *  일부 안드로이드 WebView 는 프레임 신호(requestAnimationFrame)를 아주 드물게 주거나 멈춰, 그 사이엔 GPS(1초 간격)가 올 때만 다시 그려졌다.
   *  → 프레임 신호가 70ms 넘게 비면 33ms 타이머가 대신 스프링·숫자 카운트를 돌린다(프레임 신호가 정상이면 타이머는 아무것도 안 함).
   */
  function startTimerLoop() {
    if (st.tmr) return;
    st.tmr = setInterval(function () {
      if (!isActive() || st.saver) { clearInterval(st.tmr); st.tmr = null; return; }
      if (st.settled) { clearInterval(st.tmr); st.tmr = null; return; }
      if (Date.now() - (st.rafFrameAt || 0) < 70 && !document.hidden) return; // 프레임 신호 정상
      st.timerDraws = (st.timerDraws || 0) + 1;
      loop(nowTs(), true);
    }, 33);
  }
  function kickLoop() {
    if (st.saver) return; // 배터리 절약 화면 중에는 속도계 애니메이션 멈춤
    if (!isActive()) return;
    st.settled = false;
    startTimerLoop();
    if (document.hidden) { st.hiddenDraws = (st.hiddenDraws || 0) + 1; loop(nowTs(), true); return; } // 숨김으로 알려 와도 값은 갱신(실제로 숨겨졌으면 그리는 비용 거의 없음)
    if (st.rafId != null) {
      if (Date.now() - (st.rafReqAt || 0) < 400) return;
      try { cancelAnimationFrame(st.rafId); } catch (e) {} // 프레임 신호가 멈춤 → 직접 그림
      st.rafId = null;
      st.rafStall = (st.rafStall || 0) + 1;
      loop(nowTs(), true);
      return;
    }
    st.rafReqAt = Date.now();
    st.rafId = requestAnimationFrame(loop);
  }
  function loop(ts, direct) {
    st.rafId = null;
    if (!isActive() || (document.hidden && !direct)) return;
    if (!direct && st.lastFrameTs && ts - st.lastFrameTs < FRAME_MS) {
      st.rafReqAt = Date.now();
      st.rafId = requestAnimationFrame(loop);
      return;
    }
    st.lastFrameTs = ts;
    if (!direct) st.rafFrameAt = Date.now();
    var tgt = shownSpeed(); // 3초(자전거 2초) 평균 표시 속도
    // 잘못된 값(NaN 등)이 한 번 들어오면 바늘 회전값이 깨져 바늘이 사라지고 다시 돌아오지 않음 → 막음
    if (!isFinite(tgt) || tgt < 0) tgt = 0;
    if (!isFinite(st.displaySpeed)) st.displaySpeed = tgt;
    if (st.numSpeed != null && !isFinite(st.numSpeed)) st.numSpeed = tgt;
    /*
     * 2026-11-10 자동차 속도계처럼 끊김 없는 바늘·숫자:
     *  - 바늘: 시간 기반 임계감쇠 스프링(관성). 목표 속도가 5→9 처럼 갑자기 바뀌어도 속도(바늘 각속도)가 연속이라 뚝뚝 끊기지 않고,
     *    출렁임(오버슈트)도 없음. 프레임이 늦거나 직접 그릴 때도 값을 즉시 대입하지 않고 경과 시간만큼만 이동.
     *  - 숫자: 목표까지 사이 정수를 빠짐없이 지나가며(5,6,7,8) 시간당 속도 제한(차이가 클수록 빠르게)으로 1 프레임에 건너뛰지 않음.
     */
    var dtMs = st.prevFrameTs ? Math.min(100, Math.max(1, ts - st.prevFrameTs)) : FRAME_MS;
    st.prevFrameTs = ts;
    if (!isFinite(st.needleVel)) st.needleVel = 0;
    var om = tgt === 0 ? 9 : 6; // 클수록 빨리 따라감(임계감쇠)
    var rem = dtMs / 1000;
    while (rem > 0) {
      var h = Math.min(rem, 0.012);
      st.needleVel += (om * om * (tgt - st.displaySpeed) - 2 * om * st.needleVel) * h;
      st.displaySpeed += st.needleVel * h;
      rem -= h;
    }
    if (st.displaySpeed < 0) { st.displaySpeed = 0; if (st.needleVel < 0) st.needleVel = 0; }
    var needleSettled = Math.abs(tgt - st.displaySpeed) <= 0.05 && Math.abs(st.needleVel) <= 0.2;
    if (needleSettled) { st.displaySpeed = tgt; st.needleVel = 0; }
    if (st.numSpeed == null) st.numSpeed = tgt;
    var nd = tgt - st.numSpeed;
    var numSettled = Math.abs(nd) <= 0.05;
    if (numSettled) st.numSpeed = tgt;
    else {
      var nrate = Math.min(45, Math.max(7, Math.abs(nd) * 3.5)); // km/h per 초: 차이 3 → 약 10/초(5,6,7,8 이 0.3초에)
      var nstep = nrate * dtMs / 1000;
      st.numSpeed += Math.abs(nd) <= nstep ? nd : (nd > 0 ? nstep : -nstep);
    }
    var settled = needleSettled && numSettled && !shownRamping();
    st.settled = settled;
    syncGaugeMode();
    var ratio = Math.min(Math.max(st.displaySpeed / GAUGE_MAX_KMH, 0), 1);
    var needle = $('outd-gauge-needle');
    if (needle) needle.setAttribute('transform', 'translate(100, 140) rotate(' + (-90 + ratio * 180).toFixed(2) + ')');
    // 현재 속도까지 원호가 하늘색으로 차오름(벤츠 디지털 계기판 스윕)
    var sweep = $('outd-gauge-sweep');
    if (sweep) {
      if (ratio < 0.005) {
        if (sweep.style.display !== 'none') sweep.style.display = 'none';
      } else {
        var end = Math.PI + ratio * Math.PI;
        var ex = (100 + 80 * Math.cos(end)).toFixed(2);
        var ey = (140 + 80 * Math.sin(end)).toFixed(2);
        var dPath = 'M 20 140 A 80 80 0 0 1 ' + ex + ' ' + ey;
        sweep.setAttribute('d', dPath);
        if (sweep.style.display === 'none') sweep.style.display = '';
      }
      // 빛 번짐(블러 필터 대신 넓은 반투명 선 — 매 프레임 블러 재계산 없이 같은 느낌)
      var glow = $('outd-gauge-sweep-glow');
      if (glow) {
        if (sweep.style.display === 'none') { if (glow.style.display !== 'none') glow.style.display = 'none'; }
        else { glow.setAttribute('d', sweep.getAttribute('d')); if (glow.style.display === 'none') glow.style.display = ''; }
      }
    }
    setSplitNumber('outd-ui-speed', 'outd-ui-speed-dec', Math.max(0, st.numSpeed), 1); // 정수만 가운데(2026-10-30 사용자 요청으로 원래대로)
    if (st.expanded) setExpSpeed(st.numSpeed); // 지도 크게 보기 위쪽 속도
    if (!settled && !document.hidden) { st.rafReqAt = Date.now(); st.rafId = requestAnimationFrame(loop); }
  }

  function renderToggle() {
    var img = $('outdToggleImg');
    if (img) img.setAttribute('href', st.status === 'running' ? 'assets/img/pause0.png' : 'assets/img/play0.png');
    var pulse = $('outdStartPulseWrap');
    if (pulse) {
      pulse.classList.toggle('pulse-active', st.status !== 'running');
      pulse.classList.toggle('pulse-hidden', st.status === 'running');
    }
    var pulseHtml = $('outdStartPulseHtml');
    if (pulseHtml) pulseHtml.classList.toggle('is-on', st.status !== 'running');
    // 지도 크게 보기의 떠 있는 시작 버튼도 같은 상태(아이콘·녹색 펄스)
    var fimg = $('outdFloatToggleImg');
    if (fimg) fimg.setAttribute('src', st.status === 'running' ? 'assets/img/pause0.png' : 'assets/img/play0.png');
    var fctrl = $('outdFloatCtrl');
    if (fctrl) fctrl.classList.toggle('is-running', st.status === 'running');
    // 계기판 시작·종료 버튼(2026-10-25, 떠 있는 버튼과 같은 디자인)도 같은 상태
    var gimg = $('outdGaugeToggleImg');
    if (gimg) gimg.setAttribute('src', st.status === 'running' ? 'assets/img/pause0.png' : 'assets/img/play0.png');
    var gctrl = $('outdGaugeCtrl');
    if (gctrl) gctrl.classList.toggle('is-running', st.status === 'running');
    // 기록 중이면 시작 버튼의 흰 바탕을 빨간색으로(구동 중 표시), 멈추면 다시 흰색(2026-10-22)
    var tc = $('outdToggleCircle');
    if (tc) tc.setAttribute('fill', st.status === 'running' ? '#ef4444' : '#ffffff');
    // 자유 라이딩 안내("시작 버튼을 누르면 기록이 시작됩니다")는 기록을 시작하면 숨김
    var empty = $('outdMapEmpty');
    if (empty && !st.course && st.status === 'running') empty.style.display = 'none';
  }

  /**
   * 지도 크게 보기(2026-10-21): 속도계를 숨기고 지도를 하단 정보(평균 속도·남은 거리·누적 고도) 위 테두리까지 확장.
   * 시작·정지는 지도 위 떠 있는 버튼, 내 위치는 화면 아래쪽(따라가기 기준점 65% → 80%). 다시 누르면 원래 화면.
   */
  /* 경로 재탐색 버튼(2026-10-22): 현재 위치에서 설정된 목적지까지, 고른 이동 수단·경로 방식(자전거도로 우선/최단, 걷기 인도 우선/최단) 그대로 새로 찾음 */
  function updateRerouteBtn() {
    var b = $('outdRerouteBtn');
    var on = !!(st.course && st.course.isRoute && st.course.dest);
    if (b) b.style.display = on ? 'flex' : 'none';
    // 경로 삭제: 길찾기 경로 + 코스맵 선택 경로(2026-11-01) 모두
    var r = $('outdRouteResetBtn');
    var hasPath = !!(st.course && st.course.latlngs && st.course.latlngs.length > 1);
    if (r) {
      r.style.display = hasPath ? 'flex' : 'none';
      r.classList.toggle('is-solo', hasPath && !on);
      r.setAttribute('aria-label', st.course && st.course.isRoute ? '길찾기 경로 삭제' : '코스맵 경로 삭제');
    }
    // 전체 경로 보기: 길찾기 목적지·코스맵이 있을 때
    var ov = $('outdOverviewBtn');
    if (ov) ov.style.display = st.course && st.course.latlngs && st.course.latlngs.length > 1 ? 'flex' : 'none';
  }
  /*
   * 전체 경로 보기(2026-10-31): 북쪽 위로 돌리고 지도 칸 안에 경로 전체(내 위치 포함)가 들어오게.
   *  지도판(회전용)은 지도 칸보다 크므로 그 차이만큼 여백을 더한다. 내 위치 버튼·진행 버튼을 누르면 따라가기로 돌아가고,
   *  기록 중이면 손대지 않고 30초가 지나면 자동으로 돌아감(그때 진행 방향 회전도 원래대로).
   */
  window.overviewOutdoorRoute = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var c = st.course, map = st.map;
    if (!c || !map || !c.latlngs || c.latlngs.length < 2) return;
    var b = L.latLngBounds(c.latlngs);
    if (st.mePos) b.extend(st.mePos);
    else if (st.lastFix) b.extend([st.lastFix.lat, st.lastFix.lng]);
    st.follow = false;
    st.userPanAt = Date.now() + 20000;
    if (st.overviewHU == null) st.overviewHU = st.headingUp;
    st.headingUp = false;
    applyRotation();
    var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
    var size = map.getSize();
    var ww = wrap ? wrap.clientWidth : size.x, wh = wrap ? wrap.clientHeight : size.y;
    var dx = Math.max(0, (size.x - ww) / 2), dy = Math.max(0, (size.y - wh) / 2);
    var wx = $('outdWeather');
    var topPad = wx && wx.offsetHeight ? wx.offsetTop + wx.offsetHeight + 12 : 24;
    map.fitBounds(b, { paddingTopLeft: [dx + 56, dy + topPad], paddingBottomRight: [dx + 56, dy + 60], animate: true });
    toast('전체 경로를 보여줍니다 · 내 위치 버튼을 누르면 돌아갑니다', 'info');
  };
  /* 길찾기 초기화(2026-10-22): 입력한 검색어·결과·목적지와 지도 위 경로 안내 코스를 지운다(기록은 그대로) */
  window.resetOutdoorRoute = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (!st.course) return;
    var wasRoute = !!st.course.isRoute; // 2026-11-01: 코스맵 경로도 지움
    if (st.status === 'running' && !window.confirm((wasRoute ? '길찾기 경로 안내를' : '코스맵 경로 안내를') + ' 지울까요?\n(지금까지의 기록은 그대로 이어집니다)')) return;
    hideTurnBig();
    st.course = null;
    st.courseIdx = 0;
    resetMatch();
    syncGaugeMode();
    st.onRoute = false;
    st.offRouteSince = 0;
    st.offCued = false;
    if (st.courseLayer && st.map) { st.map.removeLayer(st.courseLayer); st.courseLayer = null; }
    var nav = $('outdNav');
    if (nav) nav.style.display = 'none';
    lastDest = null;
    searchSeq++;
    var input = $('outdRouteInput');
    if (input) input.value = '';
    var list = $('outdRouteList');
    if (list) list.innerHTML = '';
    var empty = $('outdMapEmpty');
    if (empty) {
      empty.innerHTML = '코스맵을 선택하면 경로를 안내합니다<br><small>☰ &gt; 코스맵 선택 · 길찾기</small>';
      empty.classList.remove('is-dest');
      empty.__destHtml = '';
      empty.style.display = st.status === 'running' ? 'none' : '';
    }
    updateRerouteBtn();
    renderStats();
    st.follow = true;
    if (st.lastFix) followUser(st.lastFix.lat, st.lastFix.lng, st.map ? st.map.getZoom() : 16);
    toast(wasRoute ? '길찾기를 초기화했습니다' : '코스맵 경로를 지웠습니다', 'info');
  };
  window.rerouteOutdoorNow = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var c = st.course;
    if (!c || !c.isRoute || !c.dest) { toast('길찾기로 설정된 목적지가 없습니다.', 'info'); return; }
    if (!st.lastFix) { toast('현재 위치(GPS)를 찾는 중입니다. 잠시 후 다시 눌러 주세요.', 'info'); return; }
    if (st.rerouting) return;
    unlockAudio();
    st.rerouting = true;
    var b = $('outdRerouteBtn');
    if (b) b.classList.add('is-busy');
    var mode = c.routeMode || 'bike';
    var walk = mode === 'walk' || mode === 'walkShort';
    outdBusy(true, '현재 위치에서 경로를 다시 찾는 중...');
    var from = { lat: st.lastFix.lat, lng: st.lastFix.lng };
    var heading = st.heading != null && st.speedKmh >= (walk ? 3 : 5) ? st.heading : null; // 지금 가는 방향으로 출발
    var dest = c.dest;
    fetchBikeRoute(from, dest, mode, { heading: heading }).then(function (rt) {
      useRouteAsCourse(rt, dest);
      st.offRouteSince = 0;
      st.offCued = false;
      st.rerouteCount = 0;
      cue('reroute', '경로를 다시 안내합니다');
      toast('경로를 다시 찾았습니다 · ' + rt.km.toFixed(1) + ' km (' + ({ moto: '오토바이 · 도로 추천', motoShort: '오토바이 · 최단 거리', motoBack: '오토바이 · 이면도로 우선', bike: '자전거도로 우선', short: '최단 거리', walk: '도보 · 인도 우선', walkShort: '도보 · 최단 거리' }[mode] || '') + ')', 'success');
    }).catch(function () {
      toast('경로를 다시 찾지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    }).then(function () {
      st.rerouting = false;
      outdBusy(false);
      if (b) b.classList.remove('is-busy');
    });
  };

  /* 상단 경로 안내 문구(2026-10-22): 기본 숨기기, 오른쪽 아래 버튼으로 표시/숨기기 — 선택은 기기에 기억 */
  var NAVTEXT_LS = 'stelvioOutdoorNavText';
  /*
   * 2026-10-22 수정: 예전에는 누를 때 localStorage 에 쓰고 다시 읽어 상태를 정했다 →
   *  휴대폰에서 저장이 실패하면(저장 공간 가득·개인정보 보호 모드·일부 WebView) 항상 '숨기기'로 고정됐다.
   *  이제 상태는 메모리(st.navTextOn)로 바로 바꾸고, 저장은 기억용으로만 시도한다.
   */
  function readNavTextPref() {
    try { return localStorage.getItem(NAVTEXT_LS) === '1'; } catch (e) { return false; }
  }
  function renderNavText(on) {
    st.navTextOn = !!on;
    var screen = $(SCREEN_ID);
    if (screen) screen.classList.toggle('outd-navtext-off', !on);
    // 2026-10-27: 표시/숨기기 상태는 ☰ 메뉴 '길안내 문구 표시' 스위치로
    var mi = $('outdNavTextItem');
    if (mi) mi.setAttribute('aria-checked', on ? 'true' : 'false');
  }
  function applyNavTextPref() {
    renderNavText(readNavTextPref());
  }
  window.toggleOutdoorNavText = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    // 휴대폰에서 한 번 탭이 클릭 두 번으로 들어오면 켰다가 바로 꺼져 '안 바뀌는' 것처럼 보임 → 0.4초 안 중복은 무시
    var now = Date.now();
    if (window.toggleOutdoorNavText.at && now - window.toggleOutdoorNavText.at < 400) return;
    window.toggleOutdoorNavText.at = now;
    var on = !st.navTextOn;
    renderNavText(on);
    try { localStorage.setItem(NAVTEXT_LS, on ? '1' : '0'); } catch (err) {}
    toast(on ? '경로 안내 문구를 표시합니다' : '경로 안내 문구를 숨깁니다', 'info');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyNavTextPref);
  else applyNavTextPref();

  /** 진단용(읽기 전용): 화면 표시 진행 거리·속도 — 시뮬레이션 검증(뒤로 감 여부 등)에 사용 */
  window.stelvioOutdoorDebug = function () {
    return { along: st.mo ? st.mo.along : null, v: st.mo ? st.mo.v : null, pos: st.mePos ? st.mePos.slice() : null, locked: !!st.navLocked, follow: !!st.follow, zooming: !!st.mapZooming, zoom: st.map ? st.map.getZoom() : null, turnZoomed: !!st.turnZoomed };
  };

  /*
   * 2026-10-31: 지도 크게 보기에서도 날씨 카드는 그대로(접힘/펼침 상태 유지),
   *  속도·이동 거리 표시는 날씨 카드 바로 아래. 카드 높이(접기·펼치기·두 줄)·위치(길안내 문구 아래)가 바뀌면 따라 내려감.
   */
  function placeExpStats() {
    var stats = $('outdExpStats');
    if (!stats) return;
    var wx = $('outdWeather');
    var top = wx && wx.offsetHeight ? Math.round(wx.offsetTop + wx.offsetHeight + 6) + 'px' : '';
    // 2026-10-31: 방향 안내 표지판도 같은 줄(날씨 카드 아래 왼쪽, 크게 보기에선 현재 속도 줄 왼쪽)
    var tb = $('outdTurnBig');
    if (tb) {
      if (top && tb.style.getPropertyValue('top') !== top) tb.style.setProperty('top', top, 'important');
      else if (!top) tb.style.removeProperty('top');
    }
    var zl = $('outdZoomLv');
    if (zl) {
      if (top && zl.style.top !== top) zl.style.top = top;
      zl.style.visibility = top ? '' : 'hidden';
    }
    if (!st.expanded || !top) { stats.style.removeProperty('top'); return; }
    if (stats.style.getPropertyValue('top') !== top) stats.style.setProperty('top', top, 'important');
  }
  window.__outdPlaceExpStats = placeExpStats;
  function updateZoomLv() {
    var n = $('outdZoomLvNum');
    if (!n || !st.map) return;
    var z = Math.round(st.map.getZoom());
    if (n.textContent !== String(z)) n.textContent = z;
  }
  // 길안내 문구 바가 나타나거나 사라지면 날씨 카드 위치가 바뀌므로 표지판 자리도 주기적으로 맞춤(화면이 보일 때만)
  setInterval(function () { if (!document.hidden && isActive()) placeExpStats(); }, 1500);
  function watchExpStats(on) {
    clearInterval(st.expStatsT);
    st.expStatsT = null;
    if (on) st.expStatsT = setInterval(placeExpStats, 1000); // 길안내 문구가 나타나거나 사라질 때(카드 위치 변경)
    var wx = $('outdWeather');
    if (on && wx && window.ResizeObserver && !st.expStatsRO) {
      st.expStatsRO = new ResizeObserver(function () { placeExpStats(); });
      st.expStatsRO.observe(wx);
    }
    placeExpStats();
  }

  /*
   * 하단 세 번째 칸(2026-10-31): 라벨 옆 ⌄ 를 누르면 [누적 고도 / 이동 거리] 목록 → 고른 항목을 표시(기기에 기억)
   */
  var STAT3_KEY = 'stelvio_outd_stat3';
  function applyStat3(v) {
    var box = $('outdStat3');
    if (!box) return;
    v = v === 'dist' ? 'dist' : 'elev';
    box.setAttribute('data-show', v);
    setText('outdStat3Label', v === 'dist' ? '이동 거리' : '누적 고도');
    setText('outdStat3Unit', v === 'dist' ? 'km' : 'm');
    Array.prototype.forEach.call(box.querySelectorAll('[data-stat3]'), function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-stat3') === v);
      b.setAttribute('aria-selected', b.getAttribute('data-stat3') === v ? 'true' : 'false');
    });
  }
  function closeStat3() {
    var pop = $('outdStat3Pop'), box = $('outdStat3');
    if (pop) pop.hidden = true;
    if (box) { box.classList.remove('is-open'); var b = box.querySelector('.outd-stat3__btn'); if (b) b.setAttribute('aria-expanded', 'false'); }
  }
  window.toggleOutdoorStat3 = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var pop = $('outdStat3Pop'), box = $('outdStat3');
    if (!pop || !box) return;
    if (!pop.hidden) { closeStat3(); return; }
    pop.hidden = false;
    box.classList.add('is-open');
    var b = box.querySelector('.outd-stat3__btn');
    if (b) b.setAttribute('aria-expanded', 'true');
  };
  window.setOutdoorStat3 = function (v, e) {
    if (e && e.stopPropagation) e.stopPropagation();
    applyStat3(v); // 2026-10-31: 저장하지 않음 — 크게 보기/원래 화면 전환 때 이동 거리/누적 고도로 다시 맞춤
    closeStat3();
  };
  document.addEventListener('click', function (e) {
    var box = $('outdStat3');
    if (box && box.classList.contains('is-open') && !box.contains(e.target)) closeStat3();
  });
  (function () {
    try { localStorage.removeItem(STAT3_KEY); } catch (e) {}
    var v = st.expanded ? 'dist' : 'elev';
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { applyStat3(v); });
    else applyStat3(v);
  })();

  /** 지도 크게 보기 현재 속도 — 속도계와 같은 형식(큰 정수 + 작은 소수 한 자리) */
  function setExpSpeed(v) {
    var p = Math.max(0, Number(v) || 0).toFixed(1).split('.');
    setText('outdExpSpeed', p[0]);
    setText('outdExpSpeedDec', '.' + p[1]);
  }
  /** 속도계 글자 배율(SVG 48 = 화면 몇 px) — 지도 위 속도 글자를 속도계와 같은 크기로(크게 보기에선 속도계가 숨겨져 미리 잼) */
  function measureGaugeScale() {
    var sp = $('outd-ui-speed'), screen = $(SCREEN_ID);
    if (!sp || !screen || !sp.getScreenCTM) return;
    var m = sp.getScreenCTM();
    if (m && m.a > 0.3) screen.style.setProperty('--outd-gs', String(Math.round(m.a * 1000) / 1000));
  }

  window.toggleOutdoorExpand = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (!st.expanded) measureGaugeScale();
    // 속도계 슬라이드 애니메이션(세로 화면): 속도계 영역 높이를 기억해 고정 → 영역이 접히며 내려가고 되돌릴 때 올라옴
    var scr0 = $(SCREEN_ID), mc0 = scr0 && scr0.querySelector('.mobile-main-content');
    if (mc0 && !st.expanded && mc0.offsetHeight > 40) st.gaugeH = mc0.offsetHeight;
    if (scr0 && mc0) {
      scr0.style.setProperty('--outd-gh', (st.gaugeH || Math.round(window.innerHeight * 0.4)) + 'px');
      scr0.classList.add('outd-anim');
      clearTimeout(st.animT);
      st.animT = setTimeout(function () { scr0.classList.remove('outd-anim'); fixMapSize(); }, 1100);
    }
    st.expanded = !st.expanded;
    if (scr0) {
      clearTimeout(st.powT);
      scr0.classList.remove('outd-poweron');
      if (!st.expanded) { void scr0.offsetWidth; scr0.classList.add('outd-poweron'); st.powT = setTimeout(function () { scr0.classList.remove('outd-poweron'); }, 2100); }
    }
    applyStat3(st.expanded ? 'dist' : 'elev'); // 2026-10-31: 크게 보기 = 이동 거리, 원래 화면 = 누적 고도
    watchExpStats(st.expanded);
    var screen = $(SCREEN_ID);
    if (screen) screen.classList.toggle('outd-expanded', st.expanded);
    var btn = $('outdExpand');
    if (btn) {
      btn.setAttribute('aria-pressed', st.expanded ? 'true' : 'false');
      btn.setAttribute('aria-label', st.expanded ? '속도계 보이기' : '속도계 숨기기');
      btn.title = st.expanded ? '속도계 보이기' : '속도계 숨기기';
    }
    renderToggle();
    setExpSpeed(st.numSpeed != null ? st.numSpeed : st.speedKmh);
    setText('outdExpDist', (st.distanceM / 1000).toFixed(2));
    // 지도 크기가 바뀌었으니 다시 계산하고 내 위치 기준으로 다시 맞춤
    [40, 320, 700, 1150].forEach(function (ms) {
      setTimeout(function () {
        fixMapSize();
        if (st.follow && st.map && (st.mePos || st.lastFix)) {
          var p = st.mePos || [st.lastFix.lat, st.lastFix.lng];
          followUser(p[0], p[1], null, false);
        }
      }, ms);
    });
  };

  /* 2026-11-20 속도계 손잡이 쓸어내리기/올리기 — 우측 '속도계 숨기기/보이기' 버튼과 같은 toggleOutdoorExpand(같은 애니메이션) 호출.
     (v2) 손잡이 요소에 직접 이벤트를 달면 위에 겹친 지도·버튼 층이 터치를 가로채거나 WebView 에서 포인터 이벤트가 끊겨 동작하지 않았다
     → 문서 전체에서 터치/마우스를 capture 단계로 먼저 받고, 시작 지점이 '손잡이 영역'(바 주변 넉넉한 범위)인지 좌표로 판단한다.
     위 손잡이(속도계 보임): 아래로 쓸어내리면 숨김 · 아래 손잡이(속도계 숨김): 위로 쓸어올리면 표시 · 바를 짧게 탭해도 동작 */
  (function bindGaugeSwipe() {
    if (window.__outdGaugeSwipeBound) return;
    window.__outdGaugeSwipeBound = true;
    var g = null; // { zone:'hide'|'show', x, y, t, moved }
    function visible(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'; }
    function rectOf(id) { var el = $(id); return visible(el) ? el.getBoundingClientRect() : null; }
    function inRect(x, y, r, padX, padTop, padBottom) {
      return r && x >= r.left - padX && x <= r.right + padX && y >= r.top - padTop && y <= r.bottom + padBottom;
    }
    /** 시작 지점이 어느 손잡이 영역인지: 'hide'(속도계 위 손잡이) · 'show'(하단 손잡이) · '' */
    function zoneAt(x, y, exact) {
      var scr = $(SCREEN_ID);
      if (!scr || scr.getClientRects().length === 0) return ''; // 화면이 보이지 않으면 무시
      if (window.innerWidth > window.innerHeight) return ''; // 가로 화면은 손잡이 없음
      var padX = exact ? 8 : 70, padV = exact ? 6 : 26;
      if (!st.expanded) {
        var rh = rectOf('outdGaugeHandle');
        if (inRect(x, y, rh, padX, padV, padV + (exact ? 0 : 16))) return 'hide';
      } else {
        var rs = rectOf('outdGaugeShowHandle');
        if (inRect(x, y, rs, padX, padV + (exact ? 0 : 20), padV)) return 'show';
      }
      return '';
    }
    function fire(zone) {
      var scr = $(SCREEN_ID);
      if (!scr || scr.classList.contains('outd-anim')) return; // 애니메이션 중에는 무시
      if (zone === 'hide' && !st.expanded) window.toggleOutdoorExpand();
      else if (zone === 'show' && st.expanded) window.toggleOutdoorExpand();
    }
    function start(x, y) {
      var z = zoneAt(x, y, false);
      g = z ? { zone: z, x: x, y: y, t: Date.now(), exact: !!zoneAt(x, y, true) } : null;
    }
    function move(x, y, ev) {
      if (!g) return;
      var dx = x - g.x, dy = y - g.y;
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) { g.moved = true; if (ev && ev.cancelable) ev.preventDefault(); } // 스크롤·새로고침 제스처 방지
    }
    function end(x, y) {
      if (!g) return;
      var zone = g.zone, dy = y - g.y, dx = x - g.x, tap = Math.abs(dy) < 10 && Math.abs(dx) < 10 && Date.now() - g.t < 450 && g.exact;
      g = null;
      var wantDown = zone === 'hide';
      var swiped = wantDown ? dy > 28 : dy < -28;
      if (swiped || tap) fire(zone);
    }
    // 터치(휴대폰) — capture 로 먼저 받아 위에 겹친 요소가 막아도 동작
    document.addEventListener('touchstart', function (e) { if (e.touches.length === 1) start(e.touches[0].clientX, e.touches[0].clientY); else g = null; }, { capture: true, passive: true });
    document.addEventListener('touchmove', function (e) { if (g && e.touches.length === 1) move(e.touches[0].clientX, e.touches[0].clientY, e); }, { capture: true, passive: false });
    document.addEventListener('touchend', function (e) { var t = e.changedTouches && e.changedTouches[0]; if (t) end(t.clientX, t.clientY); else g = null; }, { capture: true, passive: true });
    document.addEventListener('touchcancel', function () { g = null; }, { capture: true, passive: true });
    // 마우스(PC 확인용) — 터치 기기에서는 touch* 만 발생
    var mouseDown = false;
    document.addEventListener('mousedown', function (e) { if (e.button === 0) { mouseDown = true; start(e.clientX, e.clientY); } }, true);
    document.addEventListener('mousemove', function (e) { if (mouseDown) move(e.clientX, e.clientY, e); }, true);
    document.addEventListener('mouseup', function (e) { if (mouseDown) { mouseDown = false; end(e.clientX, e.clientY); } }, true);
    // 키보드 접근성
    document.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target && (e.target.id === 'outdGaugeHandle' || e.target.id === 'outdGaugeShowHandle')) {
        e.preventDefault(); fire(e.target.id === 'outdGaugeHandle' ? 'hide' : 'show');
      }
    }, true);
  })();

  function renderGps(acc) {
    var q = 0;
    if (acc != null && isFinite(acc)) q = acc <= 10 ? 4 : acc <= 20 ? 3 : acc <= 35 ? 2 : 1;
    st.gpsQuality = q;
    var dot = $('outdGpsDot');
    if (dot) {
      dot.classList.toggle('is-good', q >= 3);
      dot.classList.toggle('is-weak', q > 0 && q < 3);
    }
    var bars = $('outdGpsBars');
    if (bars) Array.prototype.forEach.call(bars.children, function (b, i) { b.classList.toggle('on', i < q); });
    setText('outdGpsText', q === 0 ? 'GPS 신호 없음' : 'GPS 연결됨 · 정확도 ±' + Math.round(acc) + 'm');
  }

  /* ---------- GPS ---------- */
  function onPosition(pos) {
    var c = pos && pos.coords;
    if (!c) return;
    var lat = c.latitude, lng = c.longitude, acc = c.accuracy;
    var t = pos.timestamp || Date.now();
    // 앱 백그라운드 위치(아래 stelvioNativeLocation)와 브라우저 GPS 가 겹쳐 들어와도 시간 순서대로 한 번만
    if (st.lastFix && t <= st.lastFix.t) return;
    renderGps(acc);
    st.lastFixAt = Date.now();
    if (acc != null && acc <= 35) updateHeading(c, lat, lng);
    maybeResumeFollow();
    ensureMap();

    var prev = st.lastFix;
    st.lastFix = { lat: lat, lng: lng, t: t, acc: acc };

    /*
     * 현재 속도(2026-10-27 개편) — assets/js/outdoorSpeedFilter.js
     *  GPS 도플러 속도 우선 + 위치 회귀(보조) + 칼만 필터 + 정지·출발 판정(히스테리시스).
     *  예전: 한 번 1.5km/h 아래로 잡히면 바로 0, 다시 표시까지 2~3번 확인 → 걷는 중에도 수시로 0 으로 떨어짐.
     *  모의 시험(1Hz GPS): 걷기 3~4km/h 이동 중 0 표시 33~75% → 2~6%, 멈추면 약 1.5초 안에 0, 속도 변화 폭 절반.
     */
    var accOk = acc != null && acc <= 35; // 위치 정확도가 나쁘면(실내·PC 네트워크 위치 등) 위치가 튀어 엉뚱한 속도가 나온다
    var d = prev ? hav(prev.lat, prev.lng, lat, lng) : 0;
    var dt = prev ? (t - prev.t) / 1000 : 0;
    var sh = st.spdHist || (st.spdHist = []);
    if (accOk) { sh.push([t, lat, lng, acc]); while (sh.length && t - sh[0][0] > 10000) sh.shift(); }
    // 실내 흔들림 판별(이동 시간·거리용): 6~10초 실제 이동 거리가 위치 오차보다 작으면 정지
    var still = false;
    if (accOk) {
      var sbase = null;
      for (var sj = 0; sj < sh.length; sj++) { if (t - sh[sj][0] >= 6000) { sbase = sh[sj]; break; } }
      if (sbase) {
        var accM = (acc + (sbase[3] != null ? sbase[3] : acc)) / 2;
        var noiseM = accM > 12 ? Math.min(30, accM * 0.85) : Math.max(5, accM * 0.5);
        still = hav(sbase[1], sbase[2], lat, lng) < noiseM;
      }
    }
    var SF = window.OutdoorSpeedFilter;
    if (SF) {
      if (!st.spdF) st.spdF = SF.create();
      var motion = window.OutdoorStepDetector ? window.OutdoorStepDetector.state() : null; // 걸음 감지(2026-10-27)
      // 앱 위치는 속도 정확도(speedAccuracy)가 함께 온다 — 오차가 초속 1.5m(5.4km/h)를 넘는 속도값은 믿지 않고 위치로 추정
      // 2026-10-31: 자전거·오토바이는 속도 정확도가 나빠도 버리지 않고 가중치만 낮춤(정지·출발 지연의 주원인이었음) — 걷기는 예전대로
      st.spdF.mode = navIsWalk() ? 'walk' : (travelMode === 'moto' ? 'moto' : 'bike');
      var vehicle = st.spdF.mode !== 'walk';
      var spdOk = c.speed != null && isFinite(c.speed) && c.speed >= 0 && (vehicle || !(c.speedAccuracy != null && c.speedAccuracy > 1.5));
      var kmh = SF.step(st.spdF, { lat: lat, lng: lng, acc: acc != null ? acc : 999, t: t,
        speed: spdOk ? c.speed : null, speedAcc: c.speedAccuracy != null ? c.speedAccuracy : null }, motion);
      st.speedKmh = Math.min(120, Math.max(0, kmh || 0));
      if (st.speedKmh < 0.5) st.speedKmh = 0;
      noteSpeed(st.speedKmh);
      gpsDebugRecord(c, t, motion, still);
    } else {
      // 추정기 파일을 못 읽은 경우(구버전 캐시 등) — 기기 속도만 간단히
      var spd0 = accOk && c.speed != null && isFinite(c.speed) && c.speed >= 0 ? c.speed * 3.6 : 0;
      st.speedKmh = still || spd0 < 1 ? 0 : Math.min(120, spd0);
      noteSpeed(st.speedKmh);
    }
    kickLoop();

    if (st.status === 'running') {
      /*
       * 이동 시간·거리(2026-10-21 수정 — 휴대폰 걷기 실측에서 이동 시간이 짧게·평균 속도가 5→7km/h 로 나오던 오류):
       *  예전: 기기 순간 속도 3km/h 이상일 때만 이동 시간에 넣어(걷기는 순간 속도가 3 밑으로 자주 떨어짐) 시간이 빠졌고,
       *        GPS 점마다 거리를 더해 좌우로 3~5m 씩 흔들리는 지그재그가 거리에 쌓였다 → 평균 = 거리÷시간이 크게 부풀음.
       *  지금: 움직임 = 최근 약 10초 동안 실제로 옮겨 간 거리(초속 0.6m=2.2km/h 이상) 또는 기기 속도 2.5km/h 이상,
       *        거리 = 마지막 기준점에서 10초가 지나거나 20m 이상 멀어졌을 때 그 직선 거리만 더함(GPS 흔들림이 쌓이지 않음).
       *  시뮬레이션: 5km/h 걷기 30분 — 평균 5.02~5.04km/h(실제 5.00), 자전거 커브 길 거리 오차 -1.7%
       */
      /*
       * 폴더블 폰을 접거나 화면이 꺼져 GPS 가 30초 넘게 끊겼다가 다시 들어온 경우(2026-10-28):
       *  끊긴 동안 평균 속도가 이동(초속 0.6m 이상·30m 미만)이면 그 시간은 이동 시간, 직선 거리는 거리에 넣는다.
       *  (실제 길보다 조금 짧게 잡힐 수 있음 — 앱 백그라운드 위치가 오면 이 보정 없이 정확히 기록됨)
       */
      if (accOk && prev && dt > 30) {
        var gapFrom = Math.max(prev.t, st.runSince || 0);
        var gapS = (t - gapFrom) / 1000;
        var gapAvg = gapS > 0 ? d / gapS : 0;
        if (gapS > 30 && gapAvg >= 0.6 && gapAvg < 30) {
          st.movingMs = Math.min(st.movingMs + (t - gapFrom), elapsedNow());
          var gan = st.distAnchor;
          st.distanceM += gan ? hav(gan[1], gan[2], lat, lng) : d;
          st.distAnchor = [t, lat, lng];
        } else if (gapS > 30) {
          st.distAnchor = [t, lat, lng]; // 멈춰 있었거나 위치가 튄 경우 — 거리 넣지 않음
        }
        st.mvHist = [];
      }
      if (accOk) {
        var hist = st.mvHist || (st.mvHist = []);
        hist.push([t, lat, lng]);
        while (hist.length && t - hist[0][0] > 12000) hist.shift();
        var base = null;
        for (var hi = 0; hi < hist.length; hi++) { if (t - hist[hi][0] >= 8000) base = hist[hi]; }
        var winS = base ? (t - base[0]) / 1000 : 0;
        // 속도 추정기가 '이동 중'이면 이동(느린 걷기도 이동 시간에 포함), 아니면 10초 실제 이동 거리로 판단
        st.isMoving = (st.spdF && st.spdF.moving && st.speedKmh > 0) || (!still && base && hav(base[1], base[2], lat, lng) / winS >= 0.6);
        if (prev && dt > 0 && dt <= 30 && st.isMoving) {
          // 시작(재개) 이전 구간은 빼고, 경과 시간을 넘지 않게
          var fromMs = Math.max(prev.t, st.runSince || 0);
          if (t > fromMs) st.movingMs = Math.min(st.movingMs + (t - fromMs), elapsedNow());
        }
        var an = st.distAnchor;
        if (!an) {
          st.distAnchor = [t, lat, lng];
        } else {
          var da = hav(an[1], an[2], lat, lng);
          if (!st.isMoving) {
            // 멈춰 있을 때 흔들림은 거리에 넣지 않음(10초 넘게 8m 안에 머무르면 기준점 갱신). 출발 직후 움직임은 버리지 않음
            if (t - an[0] >= 10000 && da < 8) st.distAnchor = [t, lat, lng];
          } else if ((t - an[0] >= 10000 || da >= 20) && da / Math.max(1, (t - an[0]) / 1000) < 30) {
            st.distanceM += da;
            st.distAnchor = [t, lat, lng];
          }
        }
      }
      if (accOk && st.speedKmh > st.maxSpeedKmh && st.speedKmh < 100) st.maxSpeedKmh = st.speedKmh;
      // 누적 고도: 고도값을 부드럽게(EMA) 한 뒤 기준점보다 3m 이상 오르면 더한다(GPS 고도 흔들림 제거)
      if (c.altitude != null && isFinite(c.altitude) && acc <= 35) {
        st.altEma = st.altEma == null ? c.altitude : st.altEma + (c.altitude - st.altEma) * 0.25;
        if (st.altBase == null) st.altBase = st.altEma;
        if (st.altEma - st.altBase >= 3) {
          st.elevGainM += st.altEma - st.altBase;
          st.altBase = st.altEma;
        } else if (st.altEma < st.altBase) {
          st.altBase = st.altEma;
        }
      }
      var lp = st.lastTrackPt;
      if (!lp || hav(lp[0], lp[1], lat, lng) >= 5) {
        var pt = [lat, lng, c.altitude != null && isFinite(c.altitude) ? Math.round(c.altitude * 10) / 10 : null, t];
        st.track.push(pt);
        st.lastTrackPt = pt;
        // 지나온 경로 선은 15m마다만 다시 그림(저장용 track 은 5m 간격 그대로)
        // 자유 라이딩 지나온 길은 화면 표시 위치(아바타와 같은 위치)로 updateMeOnMap 에서 그림
      }
    }
    if (st.batching) return; // 앱이 모아 둔 위치를 한꺼번에 넣는 중 — 기록만 하고 지도·안내는 마지막 위치에서
    // 오늘의 날씨 카드(2026-10-28): 지역이 바뀌거나 30분 지났을 때만 내부에서 다시 조회
    if (window.OutdoorWeather && acc != null && acc <= 1000) window.OutdoorWeather.update(lat, lng, reverseRegion);
    updateNavigation(lat, lng, t); // 맵매칭·길 방향(route-up) 먼저 정하고
    updateMeOnMap(lat, lng); // 그 방향 기준으로 지도 중심·내 위치 표시
  }

  /*
   * 앱 위치·움직임(2026-10-28, STELVIO 앱 안드로이드 1.0.8+ / 아이폰 새 버전)
   *  - 루트맵이 보이는 동안: 앱 위치(안드로이드 구글 융합 위치, 아이폰 내비게이션 정밀 모드) + 속도 정확도 + 걸음 센서·활동 인식
   *  - 기록 중: 폴더를 접거나 화면이 꺼져도 앱이 위치를 계속 모아 두고, 화면이 다시 켜지면 한꺼번에 반영
   *  안드로이드: AndroidBridge.getBackgroundLocations(마지막 시각)/getMotionState() 를 0.25초마다 가져옴
   *  아이폰: 앱이 window.stelvioNativeLocation / window.stelvioNativeMotion 으로 바로 넣어 줌
   *  앱 위치가 들어오는 동안 브라우저 GPS 는 쓰지 않음(같은 위치 두 번 방지). 앱이 아니면 브라우저 GPS 그대로.
   */
  function nativeBridge() {
    var ab = window.AndroidBridge;
    return ab && typeof ab.startBackgroundLocation === 'function' && typeof ab.getBackgroundLocations === 'function' ? ab : null;
  }
  function iosLocationBridge() {
    var w = window.webkit;
    if (w && w.messageHandlers && w.messageHandlers.stelvioLocation) return w.messageHandlers.stelvioLocation;
    // App Store 아이폰 앱(React Native) — 위치 모듈이 있는 버전이면 StelvioNativeLocationIOS 표시
    var rn = window.ReactNativeWebView;
    if (window.StelvioNativeLocationIOS && rn && rn.postMessage) {
      return { postMessage: function (m) { rn.postMessage(JSON.stringify({ type: 'STELVIO_LOCATION', cmd: m && m.cmd })); } };
    }
    return null;
  }
  /** 루트맵 화면이 보이는 동안 앱 위치 켜기/끄기 */
  function setNativePreview(on) {
    on = !!on;
    if (st.nativePreview === on) return;
    st.nativePreview = on;
    var ios = iosLocationBridge();
    if (ios) { try { ios.postMessage({ cmd: on ? 'preview-start' : 'preview-stop' }); } catch (e) {} return; }
    var ab = nativeBridge();
    if (!ab || typeof ab.startPreviewLocation !== 'function') return;
    try { if (on) ab.startPreviewLocation(); else ab.stopPreviewLocation(); } catch (e) {}
    syncNativePoll();
  }
  function syncNativeBgLocation() {
    var on = st.status === 'running';
    if (on === !!st.nativeBgOn) return;
    var ios = iosLocationBridge();
    if (ios) {
      try { ios.postMessage({ cmd: on ? 'start' : 'stop' }); st.nativeBgOn = on; } catch (e) {}
      return;
    }
    var ab = nativeBridge();
    if (!ab) return;
    try {
      if (on) {
        if (typeof ab.requestMotionPermission === 'function' && !st.motionPermAsked) { st.motionPermAsked = true; ab.requestMotionPermission(); }
        st.nativeBgOn = ab.startBackgroundLocation() !== false;
      } else {
        pollNativeLocations(); // 멈추기 직전까지 모인 위치 반영
        ab.stopBackgroundLocation();
        st.nativeBgOn = false;
      }
    } catch (e) {}
    syncNativePoll();
  }
  function syncNativePoll() {
    var want = !!nativeBridge() && (st.nativeBgOn || st.nativePreview);
    if (want && !st.nativePollT) st.nativePollT = setInterval(pollNativeLocations, 500);
    else if (!want && st.nativePollT) { clearInterval(st.nativePollT); st.nativePollT = null; }
  }
  function pollNativeLocations() {
    var ab = nativeBridge();
    if (!ab || !(st.nativeBgOn || st.nativePreview) || document.hidden) return;
    try {
      var since = st.lastFix ? st.lastFix.t : Date.now() - 5000;
      var raw = ab.getBackgroundLocations(String(since)) || '[]';
      if (raw.length > 2) { var arr = JSON.parse(raw); if (arr.length) window.stelvioNativeLocation(arr); } // 빈 목록 '[]' 은 파싱 생략
      if (typeof ab.getMotionState === 'function' && (!st.motionPolledAt || Date.now() - st.motionPolledAt >= 500)) {
        st.motionPolledAt = Date.now();
        window.stelvioNativeMotion(JSON.parse(ab.getMotionState() || '{}'));
      }
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && (st.nativeBgOn || st.nativePreview)) pollNativeLocations();
  });
  window.stelvioNativeLocation = function (data) {
    try {
      if (typeof data === 'string') data = JSON.parse(data);
      var arr = (Array.isArray(data) ? data : [data])
        .filter(function (f) { return f && isFinite(f.lat) && isFinite(f.lng); })
        .sort(function (a, b) { return (a.t || 0) - (b.t || 0); });
      // 한꺼번에 많이 들어오면(화면이 꺼져 있던 동안) 지도·안내는 마지막 위치에서만 그림
      st.batching = arr.length > 3;
      arr.forEach(function (f, k) {
        if (k === arr.length - 1) st.batching = false;
        st.nativeLastAt = Date.now();
        onPosition({ timestamp: f.t || Date.now(), coords: {
          latitude: +f.lat, longitude: +f.lng, accuracy: f.acc != null ? +f.acc : 20,
          speed: f.speed != null ? +f.speed : null, speedAccuracy: f.speedAcc != null ? +f.speedAcc : null,
          altitude: f.alt != null ? +f.alt : null, heading: f.heading != null ? +f.heading : null } });
      });
    } catch (e) {}
    st.batching = false;
  };
  /** 앱 걸음 센서·활동 인식 → 걸음 감지기(웹 가속도 계산보다 우선) */
  window.stelvioNativeMotion = function (m) {
    try {
      if (typeof m === 'string') m = JSON.parse(m);
      if (m && window.OutdoorStepDetector && window.OutdoorStepDetector.setNative) window.OutdoorStepDetector.setNative(m);
    } catch (e) {}
  };
  /** 브라우저 GPS — 앱 위치가 최근 3초 안에 들어오고 있으면 건너뜀 */
  function onBrowserPosition(pos) {
    if (st.nativeLastAt && Date.now() - st.nativeLastAt < 3000) return;
    onPosition(pos);
  }

  function onPositionError(err) {
    renderGps(null);
    if (err && err.code === 1) setText('outdGpsText', '위치 권한이 필요합니다');
  }

  /** 걸음 감지 시작 — 안드로이드는 권한 없이 바로, 아이폰은 기록 시작 버튼(터치) 안에서 권한 요청 */
  function startStepDetector(fromUserGesture) {
    var D = window.OutdoorStepDetector;
    if (!D || typeof window.DeviceMotionEvent === 'undefined') return;
    var needsPermission = typeof DeviceMotionEvent.requestPermission === 'function';
    if (needsPermission && !fromUserGesture) return;
    D.start().catch(function () {});
  }
  /** GPS 사이 0.3초마다: 걷다가 걸음이 끊기면 GPS 를 기다리지 않고 바로 속도 0 */
  function startMotionTick() {
    if (st.motionTimer) return;
    st.motionTimer = setInterval(function () {
      var SF = window.OutdoorSpeedFilter, D = window.OutdoorStepDetector;
      if (!SF || !D || !st.spdF || !SF.motionTick) return;
      if (SF.motionTick(st.spdF, D.state()) && st.speedKmh !== 0) { st.speedKmh = 0; noteSpeed(0); kickLoop(); }
    }, 300);
  }

  /* ---------- 원본 GPS 기록(관리자 전용, 2026-10-27) — 속도 로직을 실제 데이터로 맞추기 위함 ----------
   * 기록 중(running)인 관리자만. 1초마다 [시각, 위도, 경도, 정확도, 도플러속도, 고도, 방향, 표시속도, 이동중,
   * 걷는중, 분당걸음, 마지막걸음경과ms, 실내정지판정] 을 모아 1분마다·종료 시 fn_save_outdoor_gps_debug 로 올린다. */
  var DBG_FIELDS = ['t', 'lat', 'lng', 'acc', 'speed_ms', 'alt', 'heading', 'out_kmh', 'moving', 'walking', 'cadence', 'last_step_ago_ms', 'still', 'shown_kmh', 'speed_acc', 'src', 'motion_src', 'activity'];
  function gpsDebugRecord(c, t, motion, still) {
    var d = st.dbg;
    if (!d || st.status !== 'running') return;
    var r1 = function (v, k) { return v == null || !isFinite(v) ? null : Math.round(v * k) / k; };
    d.buf.push([t, r1(c.latitude, 1e7), r1(c.longitude, 1e7), r1(c.accuracy, 10), r1(c.speed, 100), r1(c.altitude, 10), r1(c.heading, 1),
      r1(st.speedKmh, 10), st.spdF && st.spdF.moving ? 1 : 0, motion && motion.walkingNow ? 1 : 0,
      motion && motion.cadence ? Math.round(motion.cadence) : 0,
      motion && isFinite(motion.lastStepAgo) ? Math.min(99999, Math.round(motion.lastStepAgo)) : null, still ? 1 : 0,
      r1(st.shownKmh, 10), r1(c.speedAccuracy, 100),
      // 위치 출처(앱/브라우저)·걸음 출처(앱 걸음 센서/웹 가속도)·앱 운동 인식 — 앱 적용 후 실측 조정용(2026-10-29)
      st.nativeLastAt && Date.now() - st.nativeLastAt < 3000 ? 'app' : 'web',
      motion ? (motion.native ? 'app' : 'web') : null, motion && motion.activity ? motion.activity : null]);
    if (d.buf.length >= 1500) gpsDebugFlush();
  }
  function gpsDebugFlush() {
    var d = st.dbg;
    if (!d || d.sending) return;
    var D = window.OutdoorStepDetector;
    var steps = D ? D.stepTimes().filter(function (x) { return x > d.lastStepSent; }) : [];
    if (!d.buf.length && !steps.length) return;
    var fixes = d.buf.splice(0, d.buf.length);
    if (steps.length) d.lastStepSent = steps[steps.length - 1];
    d.sending = true;
    favRpc('fn_save_outdoor_gps_debug', { p: {
      session_id: d.sid, started_at: new Date(d.started).toISOString(), device: (navigator.userAgent || '').slice(0, 200),
      fixes: fixes, steps: steps,
      meta: { fields: DBG_FIELDS, travelMode: travelMode, motionAvailable: !!(D && D.state().available), v: 1,
        // 2026-11-01: 속도계 프레임 신호 멈춤 진단(안드로이드 가로 화면 바늘 멈춤) — 멈춤 횟수·숨김 보고·화면 크기
        rafStall: st.rafStall || 0, hiddenDraws: st.hiddenDraws || 0, view: (window.innerWidth || 0) + 'x' + (window.innerHeight || 0) }
    } }).then(function (res) {
      d.sending = false;
      if (!res || res.success !== true) { d.buf = fixes.concat(d.buf); }
    }, function () { d.sending = false; d.buf = fixes.concat(d.buf); });
  }
  function gpsDebugStart() {
    if (st.dbg || !favIsAdmin()) return;
    st.dbg = { sid: 'dbg_' + Date.now(), started: Date.now(), buf: [], lastStepSent: 0, sending: false };
    st.dbgTimer = setInterval(gpsDebugFlush, 60000);
    toast('관리자: GPS 원본 기록 중(속도 로직 분석용)', 'info');
  }
  function gpsDebugEnd() {
    if (!st.dbg) return;
    gpsDebugFlush();
    if (st.dbgTimer) { clearInterval(st.dbgTimer); st.dbgTimer = null; }
    var d = st.dbg;
    // 마지막 전송이 끝난 뒤 정리
    setTimeout(function () { if (st.dbg === d && !d.buf.length) st.dbg = null; else if (st.dbg === d) { gpsDebugFlush(); st.dbg = null; } }, 4000);
  }

  function startGps() {
    if (st.watchId != null) return;
    st.spdF = null; // 속도 추정기 새로 시작(이전 세션 상태가 남지 않게)
    startStepDetector(false);
    startMotionTick();
    if (!navigator.geolocation) {
      setText('outdGpsText', '이 기기는 GPS를 지원하지 않습니다');
      return;
    }
    gpsPrimer(beginWatch);
  }
  function beginWatch() {
    if (st.watchId != null || !navigator.geolocation) return;
    st.watchId = navigator.geolocation.watchPosition(onBrowserPosition, onPositionError, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000
    });
  }
  /** 브라우저 위치 권한 창(영어·변경 불가)이 뜨기 전에 STELVIO 스타일 한글 안내를 먼저 보여준다(권한이 아직 묻기 전 상태일 때만) */
  function gpsPrimer(go) {
    try { if (Number(localStorage.getItem('outdGpsPrimerHideUntil')) > Date.now()) { go(); return; } } catch (e) {}
    function show() {
      if (document.getElementById('outdGpsPrimer')) return;
      var root = document.createElement('div');
      root.id = 'outdGpsPrimer'; root.className = 'outd-primer';
      root.innerHTML =
        '<div class="outd-primer__card" role="dialog" aria-modal="true" aria-label="위치 권한 안내">' +
          '<div class="outd-primer__ico">📍</div>' +
          '<div class="outd-primer__title">위치 권한이 필요해요</div>' +
          '<div class="outd-primer__msg">내 위치를 지도에 표시하고, 주변 날씨·대중교통·라이딩 기록을 위해<br>현재 위치를 사용합니다.<br><small>다음에 나오는 브라우저 창에서 <b>허용</b>을 눌러 주세요.</small></div>' +
          '<label class="outd-primer__skip"><input type="checkbox" id="outdGpsPrimerSkip"> 1주일 동안 보이지 않기</label>' +
          '<div class="outd-primer__btns"><button type="button" class="outd-primer__b outd-primer__b--ok">확인</button><button type="button" class="outd-primer__b outd-primer__b--no">나중에</button></div>' +
        '</div>';
      document.body.appendChild(root);
      var done = function (ok) {
        var skip = root.querySelector('#outdGpsPrimerSkip');
        root.remove();
        try {
          localStorage.setItem('outdGpsPrimerSeen', '1');
          if (skip && skip.checked) localStorage.setItem('outdGpsPrimerHideUntil', String(Date.now() + 7 * 86400000));
        } catch (e) {}
        if (ok) go(); else setText('outdGpsText', '위치 권한이 꺼져 있습니다');
      };
      root.querySelector('.outd-primer__b--ok').addEventListener('click', function () { done(true); });
      root.querySelector('.outd-primer__b--no').addEventListener('click', function () { done(false); });
    }
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'geolocation' }).then(function (r) {
          if (r.state === 'prompt') show(); else go();
        }, go);
        return;
      }
    } catch (e) { /* 아래로 */ }
    var seen = false;
    try { seen = localStorage.getItem('outdGpsPrimerSeen') === '1'; } catch (e) {}
    if (seen) go(); else show();
  }
  function stopGps() {
    if (st.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(st.watchId);
    st.watchId = null;
    if (st.motionTimer) { clearInterval(st.motionTimer); st.motionTimer = null; }
    if (window.OutdoorStepDetector) window.OutdoorStepDetector.stop();
    gpsDebugEnd();
  }

  /* ---------- 지도 ---------- */
  function ensureMap() {
    if (st.map || typeof window.L === 'undefined') return st.map;
    var L = window.L;
    sizeRotLayer();
    // 확대·축소는 항상 지도 가운데(=회전 중심) 기준 — 회전한 지도에서도 손가락 확대가 어긋나지 않게
    // 지도 위 표시(내 위치·즐겨찾기 핀 등)도 눌렀을 때 포커스를 받지 않게(포커스 → 지도 칸 스크롤 원인)
    if (L.Marker && L.Marker.mergeOptions) L.Marker.mergeOptions({ keyboard: false });
    st.map = L.map('outdMap', {
      zoomControl: false,
      attributionControl: false, // 출처 표시는 회전판 밖(.outd-attrib)에 고정
      fadeAnimation: false,
      // 2026-10-30: 키보드 조작 끔 — 지도를 누를 때 Leaflet 이 지도에 포커스를 주면, 지도 칸보다 큰 회전판 때문에
      // 브라우저가 지도 칸을 스크롤해 날씨 카드가 위로 사라지고 오른쪽·시작/종료 버튼이 위로 밀렸다
      keyboard: false,
      touchZoom: 'center',
      scrollWheelZoom: 'center',
      doubleClickZoom: 'center'
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 1,
      attribution: '&copy; OpenStreetMap'
    }).addTo(st.map);
    st.map.setView([37.5665, 126.978], 13);
    // 확대·축소 애니메이션 중에는 프레임 따라가기(followFrame)를 멈춤 — 서로 끊지 않게
    st.map.on('zoomstart', function () {
      st.mapZooming = true;
      // 확대 애니메이션이 중간에 끊겨 zoomend 가 안 오면 카메라가 멈춘 채로 남지 않게 1초 뒤 자동 해제
      clearTimeout(st.zoomGuard);
      st.zoomGuard = setTimeout(function () { if (st.mapZooming) { st.mapZooming = false; cameraFrame(); } }, 1000);
    });
    st.map.on('zoomend', function () { st.mapZooming = false; cameraFrame(); });
    // 2026-10-31: 날씨 카드 아래 지도 크기(줌 단계) 참고 표시
    st.map.on('zoomend', updateZoomLv);
    updateZoomLv();
    // 자유 라이딩 지나온 길(2026-10-21): 진한 녹색(속도계 원호 녹색 계열의 가장 진한 색), 코스 안내선과 같은 굵기(10). 코스·길찾기 중에는 그리지 않음
    st.trail = L.polyline([], { color: '#15803d', weight: 10, opacity: 0.95, lineCap: 'round', lineJoin: 'round', smoothFactor: 0.5, interactive: false }).addTo(st.map);
    st.trailTip = L.polyline([], { color: '#15803d', weight: 10, opacity: 0.95, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(st.map);
    st.trailRaw = [];
    st.trailDone = [];
    st.map.dragging.disable();
    bindRotatedDrag();
    initSubwayOverlay();
    if (window.OutdKakao) setTimeout(window.OutdKakao.restore, 0); // 마지막에 카카오맵을 골랐으면 다시 켠다
    return st.map;
  }

  /* ---------- 지하철 역 표시 (2026-11-02) ----------
   * 노선 선은 그리지 않고 역만 표시(사용자 요청). 역 점은 그 역에 서는 호선 색, 환승역은 호선 색을 나눠 칠한 큰 점.
   * 줌 13 이상: 역 점 + 환승역 이름 / 줌 14 이상: 모든 역 이름 — 지도 회전과 무관하게 똑바로
   * 데이터: assets/data/kr-subway.json (scripts/build-kr-subway.mjs 로 OSM 에서 생성, 약 50KB) — 줌 13 이상 처음 볼 때 한 번만 받음
   * 지도 오른쪽 지하철 버튼으로 켜고 끔(기억) */
  var SUBWAY_MIN_ZOOM = 12.5;   // 표시 숫자 13 이상
  var SUBWAY_LABEL_ZOOM = 13.5; // 표시 숫자 14 이상: 모든 역 이름
  var SUBWAY_PREF = 'stelvioOutdSubway';
  /** 역 아이콘 안의 흰 전철 그림(호선 색 바탕 위) */
  var SUBWAY_TRAIN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" d="M12 2c-4 0-7 .5-7 4v9.5A3.5 3.5 0 0 0 8.5 19L7 20.5v.5h2.2l2-2h1.6l2 2H17v-.5L15.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-3-4-7-4zM8.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm7 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM17 11H7V6h10v5z"/></svg>';
  var sub = { on: (function () { try { return localStorage.getItem(SUBWAY_PREF) !== '0'; } catch (e) { return true; } })(),
    data: null, loading: false, stLayer: null, stShown: '' };
  function initSubwayOverlay() {
    var map = st.map;
    if (!map || sub.inited) return;
    sub.inited = true;
    map.createPane('outdSubwayStPane');
    map.getPane('outdSubwayStPane').style.zIndex = 395; // 경로선(overlayPane 400) 아래, 지도 타일 위
    map.getPane('outdSubwayStPane').style.pointerEvents = 'none';
    map.on('zoomend moveend', refreshSubway);
    bindFavPickTap(); // 즐겨찾기 핀이 없어도 역 아이콘 탭을 받도록
    syncSubwayBtn();
    refreshSubway();
    initBusOverlay();
  }
  function loadSubwayData() {
    if (sub.data || sub.loading) return;
    sub.loading = true;
    fetch('assets/data/kr-subway.json?v=20261130auto').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      sub.loading = false;
      if (!d || !Array.isArray(d.stations)) return;
      sub.data = d;
      refreshSubway();
    }).catch(function () { sub.loading = false; });
  }
  /** 역 아이콘 바탕색: 1개 호선이면 그 색, 여러 호선이면 호선 색을 같은 비율로 나눔 */
  function subwayDotBg(lineIdx) {
    var cols = (lineIdx || []).map(function (i) { var ln = sub.data.lines[i]; return ln ? ln.c : '#64748b'; });
    if (!cols.length) return '#64748b';
    if (cols.length === 1) return cols[0];
    var step = 360 / cols.length;
    return 'conic-gradient(' + cols.map(function (c, k) { return c + ' ' + (k * step).toFixed(1) + 'deg ' + ((k + 1) * step).toFixed(1) + 'deg'; }).join(',') + ')';
  }
  function refreshSubway() {
    var map = st.map, L = window.L;
    if (!map) return;
    var z = map.getZoom();
    if (!(sub.on && z >= SUBWAY_MIN_ZOOM)) {
      if (sub.stLayer && map.hasLayer(sub.stLayer)) map.removeLayer(sub.stLayer);
      sub.stShown = ''; sub.drawnB = null;
      return;
    }
    if (!sub.data) { loadSubwayData(); return; }
    // 지금 화면(+여유) 안의 역만 그림
    /*
     * 2026-11-11 발열: 예전엔 화면 영역을 약 1km 단위로 반올림한 키가 바뀔 때마다(팬·따라가기 중 거의 매번) 역 마커를 전부 지우고 다시 만들었다.
     * → 마지막으로 그린 영역이 지금 화면(+20% 여유)을 아직 덮고 있고 줌·이름 표시 방식이 같으면 그대로 둔다(역은 화면 여유 20% 이상 앞서 그려져 있어 보이는 모습은 같음).
     */
    var vb = map.getBounds();
    var allNames = z >= SUBWAY_LABEL_ZOOM;
    var zk = Math.round(z) + '|' + (allNames ? 1 : 0);
    if (sub.drawnB && sub.drawnZ === zk && sub.stLayer && map.hasLayer(sub.stLayer) && sub.drawnB.contains(vb.pad(0.2))) return;
    var b = vb.pad(0.6);
    sub.drawnB = b; sub.drawnZ = zk;
    sub.stShown = zk;
    if (sub.stLayer) map.removeLayer(sub.stLayer);
    sub.stLayer = L.layerGroup();
    sub.data.stations.forEach(function (s2, si) {
      if (!b.contains(s2.p)) return;
      var multi = s2.l && s2.l.length > 1;
      var showName = allNames || multi;
      L.marker(s2.p, {
        pane: 'outdSubwayStPane', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'outd-subst' + (multi ? ' outd-subst--x' : ''), iconSize: [0, 0],
          html: '<span class="outd-subst__in"><i data-sub-st="' + si + '" style="background:' + subwayDotBg(s2.l) + '">' + SUBWAY_TRAIN_SVG + '</i>' +
            (showName ? '<b>' + escHtml(s2.n) + '</b>' : '') + '</span>' })
      }).addTo(sub.stLayer);
    });
    sub.stLayer.addTo(map);
    applyFavPinUnrotate(true);
  }
  /** 탭한 지점의 지하철역 아이콘(인덱스) — 2026-11-02: 아이콘(18px)만 정확히 눌러야 하던 것을
   *  화면상 거리 기준으로 확대(아이콘 중심 반경 28px 또는 역 이름 글자 영역, 여러 개면 가장 가까운 역) */
  function subwayStationAt(x, y) {
    if (!sub.data || !sub.stLayer) return null;
    var R = 28, best = null, bestD = R * R;
    var icons = document.querySelectorAll('#outdMap [data-sub-st]');
    for (var i = 0; i < icons.length; i++) {
      var r = icons[i].getBoundingClientRect();
      if (!r.width) continue;
      var dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2), d = dx * dx + dy * dy;
      var lb = icons[i].nextElementSibling;
      if (d > bestD && lb && lb.tagName === 'B') {
        var br = lb.getBoundingClientRect();
        if (x >= br.left - 4 && x <= br.right + 4 && y >= br.top - 4 && y <= br.bottom + 4) d = Math.min(d, bestD - 1);
      }
      if (d <= bestD) { bestD = d; best = Number(icons[i].getAttribute('data-sub-st')); }
    }
    return best;
  }
  /** 2026-11-02 지하철역 아이콘 → 목적지 안내 팝업(즐겨찾기 팝업과 같은 디자인·이동 수단 선택 → 길찾기) */
  function openSubwayPopup(idx) {
    var s2 = sub.data && sub.data.stations[idx];
    if (!s2) return;
    var el = $('outdSubPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdSubPop';
      el.className = 'outd-favpop outd-light';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (Date.now() - (el.__openedAt || 0) < 450) { e.preventDefault(); e.stopPropagation(); return; } // 탭 직후 중복 클릭 무시
        if (t === el || t.closest('[data-pop-close]')) { el.style.display = 'none'; return; }
        var srSet = t.closest('[data-sr-set]');
        if (srSet) {
          var o = {}; o[srSet.getAttribute('data-sr-set')] = el.__idx;
          el.style.display = 'none';
          openSubwayRoute(o);
          return;
        }
        var lnBtn = t.closest('[data-sub-ln]');
        if (lnBtn) { openSubwayLinePopup(Number(lnBtn.getAttribute('data-sub-ln')), el.__idx); return; }
        var modeBtn = t.closest('[data-pop-mode]');
        if (modeBtn) {
          if (modeBtn.classList.contains('is-disabled')) return;
          el.__mode = modeBtn.getAttribute('data-pop-mode');
          Array.prototype.forEach.call(el.querySelectorAll('[data-pop-mode]'), function (b2) {
            var on = b2.getAttribute('data-pop-mode') === el.__mode;
            b2.classList.toggle('is-on', on);
            b2.setAttribute('aria-checked', on ? 'true' : 'false');
          });
          return;
        }
        if (t.closest('[data-pop-go]')) {
          var cur = sub.data && sub.data.stations[el.__idx];
          if (!cur) return;
          // 팝업에서 고른 수단을 사용자 선택으로 확정(길찾기 화면이 기본 수단으로 되돌리지 않게)
          if (el.__mode) { travelMode = el.__mode; travelModeUserSet = true; renderTravelModes(); }
          el.style.display = 'none';
          var favSh = $('outdFavSheet');
          if (favSh) favSh.style.display = 'none';
          unlockAudio();
          window.openOutdoorRouteSearch({ noFocus: true });
          chooseDestination({ name: cur.n + '역', lat: cur.p[0], lng: cur.p[1], sub: subwayLineNames(cur).join(' · ') });
        }
      });
    }
    el.__idx = idx;
    var it = { lat: s2.p[0], lng: s2.p[1] };
    var rows = [];
    var dist = favDistText(it);
    if (dist) rows.push(['거리', '내 위치에서 ' + dist]);
    var chips = (s2.l || []).map(function (li) {
      var ln = sub.data.lines[li];
      return ln ? '<button type="button" class="outd-subpop__line is-tap" data-sub-ln="' + li + '" style="background:' + escHtml(ln.c) + '">' + escHtml(ln.n) + '</button>' : '';
    }).join('');
    el.innerHTML =
      '<div class="outd-favpop__card" role="dialog" aria-modal="true">' +
      '<div class="outd-favpop__head"><span class="outd-subpop__icon" style="background:' + subwayDotBg(s2.l) + '">' + SUBWAY_TRAIN_SVG + '</span>' +
      '<div class="outd-favpop__title"><div class="outd-favpop__namerow"><b>' + escHtml(s2.n) + '역</b></div>' +
      '<span>지하철역' + ((s2.l || []).length > 1 ? ' · 환승역' : '') + '</span></div>' +
      '<button type="button" class="coachm-picker__close" data-pop-close aria-label="닫기">✕</button></div>' +
      '<div class="outd-subpop__lines">' + chips + '</div>' +
      '<div class="outd-subpop__sr"><button type="button" data-sr-set="from">여기서 출발</button><button type="button" data-sr-set="to">여기로 도착</button></div>' +
      (rows.length ? '<dl class="outd-favpop__rows">' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + escHtml(r[1]) + '</dd></div>'; }).join('') + '</dl>' : '') +
      '<div class="outd-favpop__likerow"><span></span>' + favPopModesHtml(it, el) + '</div>' +
      '<div class="outd-favpop__btns"><button type="button" class="outd-fav__cancel" data-pop-close>닫기</button>' +
      '<button type="button" class="outd-fav__save" data-pop-go>목적지로 안내</button></div>' +
      '</div>';
    el.classList.remove('is-bottom');
    el.__openedAt = Date.now();
    el.style.display = 'flex';
  }
  /** 2026-11-03 호선 칩 탭 → 지하철 노선도 팝업(버스 노선 정류장 목록과 같은 형식, 지선 탭·환승 호선·현재 역 강조)
   *  데이터: assets/data/kr-subway-lines.json (scripts/build-kr-subway-lines.mjs) */
  var subLines = { data: null, loading: null };
  /* 지도 데이터(OSM)에 빠진 역 보강(2026-11-09 전수 점검: 실시간 열차가 이 역에 있을 때 표시되지 않던 곳) — [호선, 앞역, 뒤역, 새 역(없으면 만듦)]
   * 자동 갱신 데이터가 덮어써도 매번 로드 때 다시 적용되도록 데이터가 아니라 코드에 둠. */
  var SUB_PATCH = [
    ['2호선', '상왕십리', '동대문역사문화공원', { n: '신당', p: [37.56538, 127.01625] }],
    ['4호선', '산본', '대야미', { n: '수리산', p: [37.3453, 126.9267] }],
    ['4호선', '대야미', '상록수', { n: '반월', p: [37.3128, 126.8978] }],
    ['7호선', '신중동', '상동', { n: '부천시청', p: [37.5046, 126.7650] }],
    ['경강선', '판교', '이매', { n: '성남', p: [37.3996, 127.1203] }],
    ['경강선', '부발', '여주', { n: '세종대왕릉', p: [37.2790, 127.5740] }]
  ];
  function patchSubwayStations(ld) {
    var sd = sub.data;
    if (!ld || !sd || !sd.stations || ld.__patched) return;
    ld.__patched = true;
    var lnIdx = function (nm) { for (var i = 0; i < sd.lines.length; i++) if (sd.lines[i].n === nm) return i; return -1; };
    var nmOf = function (si) { return sd.stations[si] ? subLiveName(sd.stations[si].n) : ''; };
    SUB_PATCH.forEach(function (pt) {
      var li = lnIdx(pt[0]), seqs = ld.o && ld.o[li];
      if (li < 0 || !seqs) return;
      seqs.forEach(function (q) {
        for (var i = 0; i + 1 < q.length; i++) {
          var a = nmOf(q[i]), b = nmOf(q[i + 1]);
          if (!((a === pt[1] && b === pt[2]) || (a === pt[2] && b === pt[1]))) continue;
          var ni = -1;
          for (var j = 0; j < sd.stations.length; j++) {
            if (subLiveName(sd.stations[j].n) === pt[3].n && subStDistKm(j, q[i]) < 6) { ni = j; break; }
          }
          if (ni < 0) { sd.stations.push({ n: pt[3].n, p: pt[3].p, l: [li] }); ni = sd.stations.length - 1; }
          else if ((sd.stations[ni].l || []).indexOf(li) < 0) sd.stations[ni].l = (sd.stations[ni].l || []).concat([li]);
          q.splice(i + 1, 0, ni);
          return;
        }
      });
    });
  }
  function loadSubwayLines() {
    if (subLines.data) return Promise.resolve(subLines.data);
    if (!subLines.loading) {
      subLines.loading = fetch('assets/data/kr-subway-lines.json?v=20261130auto').then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { subLines.data = d; subLines.loading = null; try { patchSubwayStations(d); } catch (e) {} return d; }).catch(function () { subLines.loading = null; return null; });
    }
    return subLines.loading;
  }
  function openSubwayLinePopup(li, curIdx) {
    var ln = sub.data && sub.data.lines[li];
    if (!ln) return;
    var el = $('outdSubLnPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdSubLnPop';
      el.className = 'outd-favpop outd-light outd-busrt outd-subln';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (t === el || t.closest('[data-rt-close]')) { el.style.display = 'none'; liveStop(el); return; }
        var vbS = t.closest('.outd-busrt__veh.is-sub');
        if (vbS) { arrFromSub(el, vbS); return; }
        var tab = t.closest('[data-rt-dir]');
        if (tab) { el.__dir = Number(tab.getAttribute('data-rt-dir')); renderSubwayLinePopup(el); return; }
        // 방면 토글: 호선명 = 양방향, 위·아래 종착역 = 그 방면 열차만(목록 스크롤 유지)
        var df = t.closest('[data-rt-dirf]');
        if (df) { el.__dirf = Number(df.getAttribute('data-rt-dirf')); renderSubwayLinePopup(el, true); return; }
        // 환승 표시 탭 → 그 호선 노선도로 바꿔 보여 줌(그 역이 현재 역)
        var xl = t.closest('[data-xln]');
        if (xl) openSubwayLinePopup(Number(xl.getAttribute('data-xln')), Number(xl.getAttribute('data-xst')));
      });
    }
    liveStop(el); // 다른 호선으로 바꿀 때 이전 호선 실시간 응답이 목록을 다시 그리지 않게
    el.__li = li; el.__cur = curIdx; el.__dir = 0; el.__dirf = -1; el.__seqs = null; el.__structKey = null;
    el.style.setProperty('--ln', ln.c);
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true"><div class="outd-busrt__loading">노선도를 불러오는 중…</div></div>';
    el.style.display = 'flex';
    loadSubwayLines().then(function (d) {
      if (el.__li !== li || el.__cur !== curIdx) return;
      var seqs = (d && d.o && d.o[li]) || [];
      // 지금 역이 들어 있는 노선(본선·지선)을 먼저
      el.__seqs = seqs.slice().sort(function (a, b) { return (b.indexOf(curIdx) >= 0 ? 1 : 0) - (a.indexOf(curIdx) >= 0 ? 1 : 0); });
      renderSubwayLinePopup(el);
    });
  }
  function renderSubwayLinePopup(el, fromLive) {
    if (fromLive) { keepListScroll(el, function () { renderSubwayLinePopupInner(el, true); }); return; }
    renderSubwayLinePopupInner(el, false);
  }
  /* 급행 정차역(공식 안내 기준, 2026-11) — 급행이 운행되는 호선만. 역 이름은 괄호·'역' 제거한 형태 */
  var SUB_EXPRESS_STOPS = {
    '9호선': ['김포공항', '마곡나루', '가양', '염창', '당산', '여의도', '노량진', '동작', '고속터미널', '신논현', '선정릉', '봉은사', '종합운동장', '석촌', '올림픽공원', '중앙보훈병원'],
    '공항철도': ['서울', '인천공항1터미널', '인천공항2터미널'] // 직통열차(서울역·인천공항1·2터미널만 정차)
  };
  /* 실시간 API 와 지도 데이터의 역 이름이 다른 경우(2026-11-09 전수 점검) */
  var SUB_ALIAS = { '뚝섬유원지': '자양', '세종왕릉': '세종대왕릉', '지제': '평택지제' };
  function subLiveName(n) { return String(n || '').replace(/\(.*?\)/g, '').replace(/(역|종착)$/, '').replace(/\s+/g, ''); }
  /* 실시간 열차 위치 — 3포인트 단계 이동(2026-11-04 3차 개정, 발열 개선):
   * 연속 보간·1초 갱신·매초 DOM 재작성을 없애고, 역과 역 사이에 3개 고정 포인트만 둔다.
   *   P1(1/4) = 출발 직후(출발 기록 또는 뒷 열차가 그 역에 도착해 앞차가 출발한 것으로 보는 시점)
   *   P2(1/2) = 출발 1분 경과
   *   P3(4/5) = 도착 직전 대기 — 진입(도착 직전) 기록이 오거나 출발 2분이 지나면 이동해 도착 기록이 올 때까지 대기
   *   도착 기록 = 그 역에 위치(화면은 뒤로 물러나지 않음)
   * 단계가 바뀔 때만 한 번 위치를 갱신(5초 주기로 비교만 — 바뀌지 않으면 DOM·레이아웃 접근 없음).
   * 움직임은 transform(합성 전용)으로 0.8초만 전환 → 레이아웃·페인트 비용 없음.
   * 위치 = 노선 목록의 역 순번(소수 = 역 사이). down = 목록 아래쪽으로 가는 열차. */
  /* 구간별 실제 주행시간 학습(2026-11-05): 출발(또는 전역출발) 기록 시각 → 다음 역 도착 기록 시각의 차이를 지수이동평균으로 저장.
   * 기기에 저장해 다음 접속에서도 사용(공개 API에는 구간 소요시간이 없어, 지나간 열차의 실제 기록으로 대신 구함). */
  var SUB_LEARN = (function () { try { return JSON.parse(localStorage.getItem('stelvio_subseg_v1') || '{}') || {}; } catch (e) { return {}; } })();
  var subLearnTimer = null;
  function subSegKey(line, a, b) { return line + '|' + (a < b ? a + '>' + b : b + '>' + a); }
  function subLearnPut(line, a, b, sec) {
    if (!a || !b || !(sec > 25 && sec < 420)) return;
    var k = subSegKey(line, a, b), v = SUB_LEARN[k];
    if (v && sec > v[0] * 2.2) return; // 정차 지연·누락이 섞인 이상치는 무시
    SUB_LEARN[k] = v ? [Math.round((v[0] * 0.7 + sec * 0.3) * 10) / 10, Math.min(99, v[1] + 1)] : [sec, 1];
    if (!subLearnTimer) subLearnTimer = setTimeout(function () { subLearnTimer = null; try { localStorage.setItem('stelvio_subseg_v1', JSON.stringify(SUB_LEARN)); } catch (e) {} }, 5000);
  }
  var SUB_PASS_HOLD_MS = 1300; // 역으로 이동(0.8초 전환) + 0.5초 정차
  var SUB_P1 = 0.25, SUB_P2 = 0.5, SUB_P3 = 0.8, SUB_T2 = 60, SUB_T3 = 120, SUB_DWELL_SEC = 65; // 정차: 실측 도착→출발 기록 중앙 68초(2026-11-09)
  /** 처음 보는 구간의 출발→도착 기록 간격 어림(초). 2026-11-09 실측 102구간 회귀: 약 1 + 41×km(1km 미만 중앙 38초, 1~1.5km 47초, 1.5~2.5km 66초)
   *  — 예전 30 + 90×km 는 실제보다 약 3배 느려 도착 직전 표시가 평균 0.2~0.4역 뒤처졌음 */
  function subSegDefault(km) { return Math.max(28, Math.min(300, 6 + 40 * (km || 0))); }
  /* 순환선(2호선) 이음 구간(끝 역 ↔ 첫 역): 목록은 직선이라 끝 역 아래쪽(+0.2~0.4)·첫 역 위쪽(-0.16)의 여백에 표시(2026-11-09) */
  function subWrapP(dir, f, n) {
    var last = n - 1;
    if (dir === 1) return f <= 0.5 ? last + f * 0.8 : -(1 - f) * 0.8;
    return f <= 0.5 ? -f * 0.8 : last + (1 - f) * 0.8;
  }
  /** 종착역(to) 표시가 폴링마다 뒤집히는 노선은 상·하행 코드로 방향 고정(2026-11-09 실측: 우이신설선은 코드가 정확하고 to 가 신설동·북한산우이를 오감 →
   *  종착역 방식은 열차 방향이 6번 뒤집혔고 코드 방식은 1번). 값 = 목록 아래쪽으로 가는 상·하행 코드(노선 끝 역에서는 회차 직후 코드가 늦게 바뀌므로 종착역 표시를 따름). 다른 노선은 종착역 방식이 코드 방식과 정확도가 같아 그대로 */
  var SUB_UD_FIXED = { '우이신설선': '0' };
  var SUB_PASS_SEC = 25; // 급행 비정차역 진입 → 통과까지(초) — 실측: 진입→출발 기록 약 30초(도착 기록이 오는 경우 진입 후 약 19초)
  /** 급행 열차가 정차하지 않는 역인지(정차역 목록이 있는 호선만 — 현재 9호선) */
  function subExpressNonstop(el, t, i) {
    var xs = t && t.ex && SUB_EXPRESS_STOPS[el.__lnName];
    return !!(xs && el.__names && el.__names[i] && xs.indexOf(el.__names[i]) < 0);
  }
  function subTrainGoals(el, n, now) {
    var last = n - 1, loop = !!el.__loop;
    var isWrap = function (from, dir) { return from + dir < 0 || from + dir > last; };
    var segOf = function (from, dir) { return isWrap(from, dir) ? last : Math.min(from, from + dir); };
    var nonstop = function (t, i) { return subExpressNonstop(el, t, i); };
    var list = (el.__trains || []).map(function (t) {
      var dir = t.down ? 1 : -1;
      var g = { t: t, dir: dir, st: null, from: null, dep: 0, pre: false };
      if (t.s === '1') g.st = t.k;
      else if (t.s === '0' && nonstop(t, t.k) && t.at && now - t.at > SUB_PASS_SEC * 1000) { g.from = t.k; g.dep = t.at + SUB_PASS_SEC * 1000; } // 급행 비정차역: 진입 기록만 오고 도착 기록 없이 통과(실측) → 통과한 것으로 보고 계속
      else if (t.s === '0') { g.from = t.k - dir; g.pre = true; } // 진입 = 도착 직전
      else if (t.s === '2') { g.from = t.k; g.dep = t.at; }
      else if (t.s === '3') { g.from = t.k - dir; g.dep = t.at; }
      else g.st = t.k;
      if (loop && g.from != null) { if (g.from < 0) g.from = last; else if (g.from > last) g.from = 0; }
      else if (g.from != null && (g.from < 0 || g.from > last || g.from + dir < 0 || g.from + dir > last)) { g.st = Math.max(0, Math.min(last, t.k)); g.from = null; g.pre = false; }
      return g;
    });
    // 같은 방향 열차가 같은 역에 겹치면 앞차(기록이 오래된 쪽)는 뒤차 도착 시각에 출발한 것으로 보고 P1부터
    // 급행·일반은 따로(9호선 급행은 일반 열차를 추월 정차역에서 앞지름)
    [[1, 0], [1, 1], [-1, 0], [-1, 1]].forEach(function (dc) {
      var dir = dc[0];
      var q = list.filter(function (g) { return g.dir === dir && g.st != null && (g.t.ex ? 1 : 0) === dc[1]; });
      q.sort(function (a, b) { return (dir * a.st - dir * b.st) || ((b.t.at || 0) - (a.t.at || 0)); });
      for (var i = 1; i < q.length; i++) {
        var rear = q[i - 1], lead = q[i];
        if (lead.st !== rear.st || lead.t.term || (!loop && (lead.st + dir < 0 || lead.st + dir > last))) continue;
        lead.from = lead.st; lead.st = null; lead.dep = Math.max(lead.t.at || 0, rear.t.at || 0) || now;
      }
    });
    var stage = function (e, segI) {
      var T = el.__segT && el.__segT[segI], L = el.__segL && el.__segL[segI];
      // 구간 소요(학습값이면 정확, 어림값이면 25% 여유)의 1/3·2/3 지점에 단계 이동, 소요시간이 지나면 도착한 것으로 보고 역에 표시
      var t2 = T ? Math.min(SUB_T2 * (L ? 1.6 : 1), T * 0.33) : SUB_T2, t3 = T ? Math.min(SUB_T3 * (L ? 1.6 : 1), T * 0.66) : SUB_T3;
      if (T && e >= T * (L ? 1.0 : 1.25)) return 1; // 도착 추정(실제 도착 기록이 오면 바로 확정)
      return e >= t3 ? SUB_P3 : e >= t2 ? SUB_P2 : SUB_P1;
    };
    list.forEach(function (g) {
      if (g.st != null) {
        g.goal = g.st;
        var age = g.t.at ? (now - g.t.at) / 1000 : 0;
        // 정차 후 SUB_DWELL_SEC 지나도 출발 기록이 없으면(기록 누락 대비) 그 시각을 출발로 보고 같은 단계 시계 적용
        // 노선 끝 역(시·종착)에서는 회차 대기가 길어(실측 수 분) 출발 기록이 올 때까지 추정 출발하지 않음
        // 급행이 정차하지 않는 역(9호선 정차역 목록 밖)도 제공 기관은 도착·출발 기록을 남기며 통과 → 정차 5초로(실측: 예전엔 최대 1.2역 뒤처짐)
        var dwell = nonstop(g.t, g.st) ? 5 : SUB_DWELL_SEC;
        if (!g.t.term && age > dwell && age < 600 && (loop || (g.st > 0 && g.st < last))) {
          var fi = stage(age - dwell, segOf(g.st, g.dir));
          g.goal = isWrap(g.st, g.dir) ? subWrapP(g.dir, fi, n) : g.st + g.dir * fi;
          g.inferred = true;
        }
      } else {
        var e = g.dep ? Math.max(0, (now - g.dep) / 1000) : 0;
        if (e > 900) e = 0;
        var f = g.pre ? SUB_P3 : stage(e, segOf(g.from, g.dir));
        g.goal = isWrap(g.from, g.dir) ? subWrapP(g.dir, f, n) : g.from + g.dir * f;
      }
      // 기록이 오래 갱신되지 않은 열차 표시(구간 안 4분·역 정차 5분 이상)
      var ageAll = g.t.at ? (now - g.t.at) / 1000 : 0;
      g.stale = ageAll > (g.st != null ? 300 : 240);
    });
    return list;
  }
  /** 수신 기록 보정(열차번호별 이력): 오래된·뒤바뀐 기록 무시, 같은 역 상태 역행 무시, 변화 없는 기록은 유지.
   *  진행 척도 P(방향 기준): 전역출발 = 이전역+¼, 진입 = 역-⅕, 도착 = 역, 출발 = 역+¼ */
  function subProg(t) {
    var d = t.down ? 1 : -1;
    var pos = t.s === '3' ? t.k - d + 0.25 * d : t.s === '0' ? t.k - 0.2 * d : t.s === '2' ? t.k + 0.25 * d : t.k;
    return d * pos;
  }
  function subReconcile(el, trains) {
    var T = el.__trk || (el.__trk = {});
    var seen = {};
    trains.forEach(function (t) {
      var key = el.__li + '|' + (el.__dir || 0) + '|' + t.id; // 2026-11-09: 노선 목록(본선·지선)별 — 역 순번 k 가 목록마다 다름
      seen[key] = 1;
      var pv = T[key];
      var P = subProg(t);
      if (pv && pv.down === t.down && t.at && pv.at && t.at > pv.at && t.s === '1' && el.__names) {
        var dd = t.down ? 1 : -1, nmz = el.__names;
        if (pv.s === '2' && t.k === pv.k + dd) subLearnPut(el.__lnName, nmz[pv.k], nmz[t.k], (t.at - pv.at) / 1000);
        else if (pv.s === '3' && t.k === pv.k) subLearnPut(el.__lnName, nmz[pv.k - dd], nmz[t.k], (t.at - pv.at) / 1000);
      }
      if (pv && pv.down === t.down) {
        var older = t.at && pv.at && t.at < pv.at; // 더 옛 기록(순서 뒤바뀜)
        var back = P < pv.P - 0.05 && P > pv.P - 3; // 같은 운행 안에서 뒤로 간 기록(3역 이상은 새 운행으로 봄)
        if (older || back) { // 이전 기록 유지
          t.k = pv.k; t.s = pv.s; t.at = pv.at; t.stn = pv.stn; P = pv.P; t.kept = true;
        }
      }
      T[key] = { k: t.k, s: t.s, at: t.at, down: t.down, P: P, stn: t.stn, seenAt: Date.now(), t: t };
    });
    Object.keys(T).forEach(function (k) { if (!seen[k] && Date.now() - T[k].seenAt > 600000) delete T[k]; });
    /* 2026-11-09 잠시 빠진 열차 유지: 제공 기관 응답이 옛 기록·새 기록을 번갈아 보내 열차가 20~160초 빠졌다 돌아옴(실측)
     * → 깜빡이고, 돌아올 때 옛 상태로 뒤로 튐. SUB_HOLD_MS 동안은 마지막 기록으로 계속 표시(위치는 기록 시각부터 계속 추정) */
    var pre = el.__li + '|' + (el.__dir || 0) + '|', held = [], now = Date.now();
    Object.keys(T).forEach(function (k) {
      var r = T[k];
      if (seen[k] || k.indexOf(pre) !== 0 || !r.t || r.t.term || now - r.seenAt > SUB_HOLD_MS) return;
      var c = {}; for (var f in r.t) c[f] = r.t[f];
      c.k = r.k; c.s = r.s; c.at = r.at; c.stn = r.stn; c.held = true;
      held.push(c);
    });
    return held;
  }
  var SUB_HOLD_MS = 90000;
  var SUB_TERM_HIDE_MS = 150000; // 종착 도착 기록 후 이만큼 지나면 운행 종료로 보고 숨김(실측: 종착 열차가 최대 5분 남아 있음)
  /** 진행 방향 기준 좌표 u 에서 다음 격자점(역 · +¼ · +½ · +0.8) */
  function subNextGrid(u) {
    var j = Math.floor(u + 1e-9), F = [0, SUB_P1, SUB_P2, SUB_P3];
    for (var i = 0; i < F.length; i++) if (j + F[i] > u + 1e-6) return j + F[i];
    return j + 1;
  }
  /** 열차별 단계 위치(뒤로 물러나지 않음) + 선행·후행 보전:
   *  같은 방향 열차끼리는 추월하지 않는다. 선행 열차 기록이 누락돼 제자리인데 후행 열차가 그 위치까지 와서
   *  (같은 지점이거나 앞서거나, 같은 구간에서 선행 기록이 2분 넘게 갱신 없음) 경로에 진입하면
   *  선행 열차를 후행 열차 바로 앞 다음 단계로 강제 이동(연쇄 적용 — 밀린 선행이 그 앞 열차를 다시 밀 수 있음). 종점은 넘지 않음. */
  function subStages(el, n) {
    var now = Date.now();
    var key = el.__li + '|' + el.__dir;
    var D = el.__trDisp;
    if (!D || D.key !== key) D = el.__trDisp = { key: key, map: {}, hold: {}, ord: {}, last: {} };
    var next = {};
    subTrainGoals(el, n, now).forEach(function (g) {
      g.t.forced = false;
      var id = g.t.id, dir = g.dir, pv = D.map[id];
      if (!pv) { var ls = D.last[id]; if (ls && now - ls.at < 300000) pv = ls; } // 목록에서 빠졌다 돌아온 열차: 5분간 마지막 표시 위치 기억
      var p = g.goal;
      if (pv && pv.dir === dir) {
        var d = dir * (p - pv.p);
        if (d < 0 && d > -1) p = pv.p; // 같은 구간 안에서는 후퇴 없음
        // 진입(P3) 대기 중 도착 기록 없이 출발 기록이 와서 역을 건너뛰게 되면: 먼저 그 역으로 이동해 0.5초 머문 뒤 출발 지점으로
        var pu = dir * pv.p, gu = dir * p, cu = Math.ceil(pu - 1e-6);
        if (pu < cu - 1e-6 && gu > cu + 1e-6 && gu - cu <= 1 && cu >= 0 && cu <= n - 1 && !subExpressNonstop(el, g.t, dir * cu)) { // 급행 비정차역은 멈추지 않고 통과
          var hd = D.hold[id];
          if (!hd || hd.st !== cu) hd = D.hold[id] = { st: cu, at: now };
          if (now - hd.at < SUB_PASS_HOLD_MS) {
            p = dir * cu;
            if (!el.__passT) el.__passT = setTimeout(function () { el.__passT = null; placeSubTrains(el); }, SUB_PASS_HOLD_MS - (now - hd.at) + 60);
          }
        }
      }
      next[id] = { dir: dir, p: el.__loop ? Math.max(-0.5, Math.min(n - 0.5, p)) : Math.max(0, Math.min(n - 1, p)), g: g };
    });
    // 급행·일반은 서로 추월할 수 있으므로 같은 종류끼리만 선행·후행 순서를 보전
    [[1, 0], [1, 1], [-1, 0], [-1, 1]].forEach(function (dc) {
      var dir = dc[0], ok = dir + 'x' + dc[1];
      var cls = function (id) { return (next[id].g.t.ex ? 1 : 0) === dc[1]; };
      var ids = Object.keys(next).filter(function (id) { return next[id].dir === dir && cls(id); });
      var U = function (id) { return dir * next[id].p; };
      // 이전 순서(앞 → 뒤)를 유지하고, 새 열차는 위치에 맞게 끼워 넣음
      var ord = el.__loop ? [] : (D.ord[ok] || []).filter(function (id) { return next[id] && next[id].dir === dir && cls(id); });
      if (el.__loop) ids.sort(function (a, b) { return U(b) - U(a); }); // 순환선: 이음 구간을 넘나들므로 순서를 기억하지 않고 매번 위치순
      ids.forEach(function (id) {
        if (ord.indexOf(id) >= 0) return;
        var at = 0;
        while (at < ord.length && U(ord[at]) >= U(id)) at++;
        ord.splice(at, 0, id);
      });
      for (var i = ord.length - 1; i >= 1; i--) {
        var rear = next[ord[i]], lead = next[ord[i - 1]];
        var ur = dir * rear.p, ul = dir * lead.p;
        var sameSeg = Math.floor(ur + 1e-9) === Math.floor(ul + 1e-9);
        var leadAge = lead.g.t.at ? (now - lead.g.t.at) / 1000 : 0;
        if (!lead.g.t.term && (ur >= ul - 1e-6 || (sameSeg && leadAge > 120))) {
          var tu = Math.min(subNextGrid(ur), n - 1);
          if (tu > ul + 1e-6) { lead.p = dir * tu; lead.g.t.forced = true; }
        }
      }
      D.ord[ok] = ord;
    });
    D.map = next;
    Object.keys(next).forEach(function (id) { D.last[id] = { dir: next[id].dir, p: next[id].p, at: now }; });
    Object.keys(D.last).forEach(function (id) { if (now - D.last[id].at > 300000) delete D.last[id]; });
    return next;
  }
  function subAgeText(t, now) {
    // 예: "지축 출발 2분 3초 전", "삼송 진입 30초 전", "삼송 접근 40초 전"(전 역 출발)
    var ds = t.dispS || t.s, dst = t.dispStn || t.stn;
    var stt = { '0': '진입', '1': '도착', '2': '출발', '3': '접근' }[ds] || '운행';
    var head = (dst ? dst + ' ' : '') + stt;
    if (!t.at) return head;
    var sec = Math.max(0, Math.round((now - t.at) / 1000));
    return head + ' ' + (sec >= 60 ? Math.floor(sec / 60) + '분 ' + (sec % 60) + '초 전' : sec + '초 전');
  }
  /* 2026-11-20 순환선(2호선) 타원 노선도: 위·아래가 반원인 긴 타원 위에 역을 시계 방향(= 목록 순서 = 외선)으로 배치.
   * 열차 위치 p(역 순번, 소수 = 역 사이)를 타원 둘레 위의 좌표로 바꿈. 이음 구간(끝 역→첫 역)도 자연스럽게 이어짐. */
  function subOvalGeo(n, width) {
    /* 폭은 팝업 안쪽 폭에 맞춤(좌우 스크롤 없음), 역 간격은 직선 목록의 한 줄 높이(43px)와 같게 → 가운데가 좁은 긴 타원 */
    var lane = 0, padY = 56, gap = 43, R = 28, labelW = 140;
    var W = Math.max(width || 324, 2 * R + 2 * labelW); // 좁으면 좌우 스크롤(2026-11-20)
    var L = Math.max(110, (n * gap - 2 * Math.PI * R) / 2);
    return { W: W, R: R, L: L, lane: lane, P: 2 * Math.PI * R + 2 * L, cx: W / 2, cyT: padY + R, H: padY * 2 + 2 * R + L };
  }
  /** 타원 바깥쪽(역명·환승 배지보다 더 바깥) 좌·우 끝에 직선 화살표로 순환 방향 표시 — 외선(시계 방향): 오른쪽 ↓ · 왼쪽 ↑ / 내선: 오른쪽 ↑ · 왼쪽 ↓ */
  function subOvalLanes(G, ln) {
    var out = '', y0 = G.cyT + 20, y1 = G.cyT + G.L - 20, k, y;
    var cell = function (x, y, ch, lb, on) {
      return '<span class="outd-ov-dir' + (on ? ' is-out' : ' is-in') + '" style="left:' + x + 'px;top:' + y.toFixed(1) + 'px;color:' + (on ? escHtml(ln.c) : '#64748b') + '"><b>' + ch + '</b><small>' + lb + '</small></span>';
    };
    for (y = y0, k = 0; y <= y1; y += 150, k++) {
      out += cell(G.W - 27, y, '↓', '외선', true) + cell(G.W - 9, y, '↑', '내선', false) +
        cell(9, y, '↑', '외선', true) + cell(27, y, '↓', '내선', false);
    }
    return out;
  }
  function subOvalPt(G, p, n) {
    var f = (((p % n) + n) % n) / n, u = f * G.P, R = G.R, L = G.L, q = Math.PI * R / 2, x, y, nx, ny, t;
    if (u < q) { t = u / R; nx = Math.sin(t); ny = -Math.cos(t); x = G.cx + R * nx; y = G.cyT + R * ny; }
    else if (u < q + L) { nx = 1; ny = 0; x = G.cx + R; y = G.cyT + (u - q); }
    else if (u < q + L + Math.PI * R) { t = (u - q - L) / R; nx = Math.cos(t); ny = Math.sin(t); x = G.cx + R * nx; y = G.cyT + L + R * ny; }
    else if (u < q + 2 * L + Math.PI * R) { nx = -1; ny = 0; x = G.cx - R; y = G.cyT + L - (u - q - L - Math.PI * R); }
    else { t = (u - q - 2 * L - Math.PI * R) / R; nx = -Math.cos(t); ny = -Math.sin(t); x = G.cx + R * nx; y = G.cyT + R * ny; }
    /* 좌우 반전: 목록 순서(외선 방향)가 반시계가 되도록 — 서울 2호선은 내선 = 시계, 외선 = 반시계(우측통행) */
    return { x: 2 * G.cx - x, y: y, nx: -nx, ny: ny };
  }
  /** 타원 노선도 HTML — 역 점 + 바깥쪽으로 뻗는 역 이름(왼쪽 반은 뒤집어 글자가 눕지 않게) + 환승 배지, 안쪽에 호선 안내 */
  function subOvalHtml(el, seq, ln, st) {
    var n = seq.length, G = subOvalGeo(n, Math.min(360, el.clientWidth || window.innerWidth) - 36), H = Math.round(G.H);
    el.__ovGeo = G;
    var out = '<div class="outd-oval" style="width:' + G.W + 'px;height:' + H + 'px;--ln:' + escHtml(ln.c) + '">' +
      '<svg class="outd-ov-ring" width="' + G.W + '" height="' + H + '" viewBox="0 0 ' + G.W + ' ' + H + '" aria-hidden="true">' +
      '<rect x="' + (G.cx - G.R).toFixed(1) + '" y="' + (G.cyT - G.R).toFixed(1) + '" width="' + (2 * G.R).toFixed(1) + '" height="' + (2 * G.R + G.L).toFixed(1) + '" rx="' + G.R.toFixed(1) + '" ry="' + G.R.toFixed(1) + '" fill="none" stroke="' + escHtml(ln.c) + '" stroke-width="3" opacity=".35"/></svg>' +
      '';
    seq.forEach(function (si, i) {
      var s2 = st[si]; if (!s2) return;
      var pt = subOvalPt(G, i, n), th = Math.atan2(pt.ny, pt.nx) * 180 / Math.PI, left = pt.nx < -0.001;
      var vert = Math.abs(pt.nx) < 0.35; // 위·아래 끝 역(시청 등): 이름을 가로로, 원 위/아래에 표시
      var rot = vert ? 0 : left ? th - 180 : th;
      var xfer = (s2.l || []).filter(function (x) { return x !== el.__li; }).map(function (x) {
        var o = sub.data.lines[x];
        return o ? '<u class="is-tap" data-xln="' + x + '" data-xst="' + si + '" style="background:' + escHtml(o.c) + '" title="' + escHtml(o.n) + ' 노선도 보기">' + escHtml(o.n.replace(/호선$/, '')) + '</u>' : '';
      }).join('');
      var cur = si === el.__cur;
      out += '<div class="outd-ov-st' + (cur ? ' is-cur' : '') + (vert ? (pt.ny < 0 ? ' is-vt' : ' is-vb') : (left ? ' is-l' : '')) + '" style="left:' + pt.x.toFixed(1) + 'px;top:' + pt.y.toFixed(1) + 'px;--rot:' + rot.toFixed(1) + 'deg"><i></i>' +
        '<div class="outd-ov-lb"><span>' + escHtml(s2.n) + '</span>' + (xfer ? '<span class="outd-subln__xfer">' + xfer + '</span>' : '') + (cur ? '<em>현재 역</em>' : '') + '</div></div>';
    });
    return out + '<div class="outd-ov-tr"></div></div>';
  }
  function placeSubTrains(el, force) {
    var lst = el.querySelector('.outd-busrt__list.is-rail');
    var ovBox = lst && lst.querySelector('.outd-oval'); // 2026-11-20 순환선 타원 노선도
    var layer = lst && (ovBox ? ovBox.querySelector('.outd-ov-tr') : lst.querySelector('.outd-subtr'));
    if (!layer || el.style.display === 'none' || !document.body.contains(el)) {
      if (el.__trTimer) { clearInterval(el.__trTimer); el.__trTimer = null; }
      return;
    }
    // 단계 확인은 5초마다 비교만(화면이 가려져 있으면 건너뜀)
    if (!el.__trTimer) el.__trTimer = setInterval(function () { if (!document.hidden) placeSubTrains(el); }, 5000);
    if (document.hidden) return;
    var n = el.__trainN || 0;
    if (!n) return;
    var now = Date.now();
    var map = subStages(el, n);
    // 같은 지점(같은 역·같은 포인트)의 열차는 배지 1개로(↑·↓ 화살표 함께)
    var groups = {};
    Object.keys(map).forEach(function (id) {
      var x = map[id], t = x.g.t;
      var atSt = Math.abs(x.p - Math.round(x.p)) < 0.01;
      var gk = x.p.toFixed(2) + (atSt ? 's' : 'r');
      var g = groups[gk] || (groups[gk] = { p: x.p, atSt: atSt, ts: [], stale: true });
      g.ts.push(t);
      if (!x.g.stale) g.stale = false;
    });
    var keys = Object.keys(groups).sort();
    var sig = keys.map(function (k) {
      return k + (groups[k].stale ? '!' : '') + ':' + groups[k].ts.map(function (t) { return t.id + (t.down ? 'd' : 'u'); }).sort().join(',');
    }).join('|');
    if (!force && sig === el.__trSig) return; // 바뀐 것이 없으면 DOM·레이아웃 접근 없음
    el.__trSig = sig;
    // 행 위치는 다시 그릴 때만 읽음(캐시)
    var rows = ovBox ? ovBox.querySelectorAll('.outd-ov-st') : lst.querySelectorAll('li:not(.outd-subtr)');
    if (!rows.length) return;
    // 열차가 역 안에 들어와 있는(화면에 역 위치로 그려진) 행만 볼드
    var atRows = {};
    keys.forEach(function (k) { if (groups[k].atSt) atRows[Math.round(groups[k].p)] = true; });
    // 2026-11-11 발열: 레이아웃 읽기(offsetTop)를 클래스 쓰기보다 먼저 — 쓰기 뒤에 읽으면 매번 강제 재계산. 바뀐 행만 클래스 갱신.
    var cy = [];
    if (!ovBox) for (var i = 0; i < rows.length; i++) cy.push(rows[i].offsetTop + rows[i].offsetHeight / 2);
    for (var ri = 0; ri < rows.length; ri++) { var wantV = !!atRows[ri]; if (rows[ri].classList.contains('has-veh') !== wantV) rows[ri].classList.toggle('has-veh', wantV); }
    var yAt = function (p) {
      var L = cy.length - 1;
      if (p < 0) return cy[0] + (cy[Math.min(1, L)] - cy[0]) * p;
      if (p > L) return cy[L] + (cy[L] - cy[Math.max(0, L - 1)]) * (p - L);
      var a = Math.floor(p), b = Math.min(L, a + 1); return cy[a] + (cy[b] - cy[a]) * (p - a);
    };
    var ovG = ovBox && el.__ovGeo;
    var ovXY = function (p) { var q = subOvalPt(ovG, p, el.__trainN || rows.length); return q.x.toFixed(1) + 'px,' + q.y.toFixed(1) + 'px'; };
    var prevY = el.__trPrevY || {}, nextY = {};
    var have = {};
    Array.prototype.forEach.call(layer.children, function (c) { have[c.getAttribute('data-k')] = c; });
    var made = [];
    // 양방향(상행·하행 열차가 함께 있는 노선)일 때만 하행 열차를 회색톤 터널로, 단방향은 기본 검정 터널
    var hasUpAny = false, hasDnAny = false;
    keys.forEach(function (k) { groups[k].ts.forEach(function (t) { if (t.down) hasDnAny = true; else hasUpAny = true; }); });
    var biDir = hasUpAny && hasDnAny;
    keys.forEach(function (k) {
      var g = groups[k];
      var y = ovG ? ovXY(g.p) : yAt(g.p);
      var up = g.ts.filter(function (t) { return !t.down; }), dn = g.ts.filter(function (t) { return t.down; });
      var tip = g.ts.map(function (t) { return t.to + '행' + (t.ex ? '(급행)' : '') + ' · ' + subAgeText(t, now); }).join(', ') + (g.stale ? ' · 기록 지연' : '') + (g.ts.some(function (t) { return t.forced; }) ? ' · 후속 열차 기준 추정 위치' : '') + ' · 눌러서 도착 알림';
      var ek = g.ts.map(function (t) { return t.id; }).sort().join(',');
      var ovQ = ovG ? subOvalPt(ovG, g.p, el.__trainN || rows.length) : null, ovTh = ovQ ? Math.atan2(ovQ.ny, ovQ.nx) * 180 / Math.PI : 0;
      /* 화살표 위치: 내선=타원 안쪽 · 외선=타원 바깥쪽. 위·아래 끝(법선이 거의 수직, 예: 시청)은 원의 위/아래(외선: 역명 쪽) */
      var ovSide = function (outer) {
        if (Math.abs(ovQ.nx) < 0.35) { var top = ovQ.ny < 0; return (outer === top) ? 'st' : 'sb'; }
        return (outer === (ovQ.nx >= 0)) ? 'sr' : 'sl';
      };
      var arr = function (sgn) { var tx = ovQ.ny * sgn, ty = -ovQ.nx * sgn; return Math.abs(ty) >= Math.abs(tx) ? (ty > 0 ? '↓' : '↑') : (tx > 0 ? '→' : '←'); }; // 화면상 실제 진행 방향 글자
      var html = ovG ? ((up.length ? '<s class="up ' + ovSide(false) + (up.some(function (t) { return t.ex; }) ? ' ex' : '') + '">' + arr(-1) + '</s>' : '') + '<span class="ov-ic' + (up.length && !dn.length ? ' is-in' : '') + '">🚇</span>' + (dn.length ? '<s class="dn ' + ovSide(true) + (dn.some(function (t) { return t.ex; }) ? ' ex' : '') + '">' + arr(1) + '</s>' : '') + (up.length > 1 || dn.length > 1 ? '<small>' + Math.max(up.length, dn.length) + '</small>' : '')) : (up.length ? '<s class="up' + (up.some(function (t) { return t.ex; }) ? ' ex' : '') + '">↑</s>' : '') + '<span class="tn-ic' + (biDir && dn.length && !up.length ? ' is-gray' : '') + '">🚇</span>' + (dn.length ? '<s class="dn' + (dn.some(function (t) { return t.ex; }) ? ' ex' : '') + '">↓</s>' : '') +
        (up.length > 1 || dn.length > 1 ? '<small>' + Math.max(up.length, dn.length) + '</small>' : '');
      var cls = 'outd-busrt__veh is-sub' + (g.atSt ? '' : ' is-run') + (g.stale ? ' is-stale' : '');
      var node = have[ek];
      if (node) {
        delete have[ek];
        if (node.className !== cls) node.className = cls;
        if (node.__h !== html) { node.innerHTML = html; node.__h = html; }
        node.title = tip;
        node.style.transform = ovG ? 'translate(' + y + ')' : 'translateY(' + y.toFixed(1) + 'px)'; // 위치가 같으면 브라우저가 무시
      } else {
        node = document.createElement('b');
        node.setAttribute('data-k', ek);
        node.className = cls; node.innerHTML = html; node.__h = html; node.title = tip;
        var y0 = null;
        g.ts.forEach(function (t) { if (y0 == null && prevY[t.id] != null) y0 = prevY[t.id]; });
        node.style.transform = ovG ? 'translate(' + (y0 != null ? y0 : y) + ')' : 'translateY(' + (y0 != null ? y0 : y).toFixed(1) + 'px)';
        layer.appendChild(node);
        if (y0 != null && y0 !== y) made.push([node, y]);
      }
      g.ts.forEach(function (t) { nextY[t.id] = y; });
    });
    Object.keys(have).forEach(function (k) { if (have[k].parentNode) have[k].parentNode.removeChild(have[k]); });
    el.__trPrevY = nextY;
    if (made.length) { void layer.offsetHeight; made.forEach(function (m) { m[0].style.transform = ovG ? 'translate(' + m[1] + ')' : 'translateY(' + m[1].toFixed(1) + 'px)'; }); }
  }
  /** 2026-11-04 노선도 화면 상·하단에 종점역을 항상 떠 있게(스크롤해도 고정, 호선 색 · 흐린 큰 글자) */
  function placeSubTerminals(el, seq, ln, st) {
    var card = el.querySelector('.outd-busrt__card');
    var lst = el.querySelector('.outd-busrt__list');
    if (!card || !lst || !seq || !seq.length) return;
    var nm = function (i) { return st[seq[i]] ? st[seq[i]].n : ''; };
    var mk = function (cls, txt) {
      var d = document.createElement('div');
      d.className = 'outd-term ' + cls;
      d.setAttribute('aria-hidden', 'true');
      d.innerHTML = '<b>' + escHtml(txt) + '</b>';
      card.appendChild(d);
      return d;
    };
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
    var top = mk('outd-term--top', nm(0)), bot = mk('outd-term--bot', nm(seq.length - 1));
    top.style.top = (lst.offsetTop + 4) + 'px';
    bot.style.top = (lst.offsetTop + lst.clientHeight - bot.offsetHeight - 4) + 'px';
    top.style.color = bot.style.color = ln.c;
  }
  function renderSubwayLinePopupInner(el, fromLive) {
    var ln = sub.data.lines[el.__li], seqs = el.__seqs || [], st = sub.data.stations;
    var badge = '<span class="outd-busrt__no" style="background:' + escHtml(ln.c) + '">' + escHtml(ln.n) + '</span>';
    var card;
    if (!seqs.length) {
      el.__structKey = null;
      card = '<div class="outd-busrt__head">' + badge + '<div class="outd-busrt__ttl"><b>노선도 정보 없음</b></div>' +
        '<button type="button" class="coachm-picker__close" data-rt-close aria-label="닫기">✕</button></div>';
    } else {
      var seq = seqs[Math.min(el.__dir, seqs.length - 1)];
      // 실시간 열차 위치(수도권): 역 이름으로 맞추고, 종착역이 목록 아래쪽이면 ↓ 위쪽이면 ↑
      liveEnsure(el, { type: 'subway', line: ln.n }, renderSubwayLinePopup);
      var names = seq.map(function (si) { return st[si] ? subLiveName(st[si].n) : ''; });
      // 2026-11-04 열차 상태(진입·도착·출발·전역출발)별 위치 + 기록 시각부터 지난 시간만큼 다음 역 쪽으로 추정 이동(placeSubTrains)
      var isLoop = seq.length > 10 && subStDistKm(seq[0], seq[seq.length - 1]) < 2.5;
      if (!isLoop) el.__ovGeo = null;
      var trains = [], trainN = 0, ldS = el.__live && el.__live.data;
      // 2026-11-09 순환선(2호선) 지선: API 는 지선 열차를 '성수지선'·'신도림지선'(역·종착)으로 내려줌 → 접미사 '지선' 제거 후 매칭.
      // 본선/지선이 같은 역 이름(성수·신도림)을 공유하므로 열차를 본선·지선으로 나눠 해당 노선에만 표시. 지선의 상·하행 코드는 본선과 반대 아님: 0 = 목록 아래쪽(성수·까치산) 방향.
      var loopSeq = function (q) { return q.length > 10 && subStDistKm(q[0], q[q.length - 1]) < 2.5; };
      var hasLoop = seqs.some(loopSeq), brOnly = {};
      if (hasLoop) {
        var mainNm = {};
        seqs.forEach(function (q) { if (loopSeq(q)) q.forEach(function (si) { if (st[si]) mainNm[subLiveName(st[si].n)] = 1; }); });
        seqs.forEach(function (q) { if (!loopSeq(q)) q.forEach(function (si) { var z = st[si] && subLiveName(st[si].n); if (z && !mainNm[z]) brOnly[z] = 1; }); });
      }
      var nmS = function (x) {
        var z = subLiveName(x).replace(/지선$/, ''); z = SUB_ALIAS[z] || z;
        if (names.indexOf(z) < 0) { var pm = /\(([^)]*)\)/.exec(String(x)); if (pm) { var z2 = subLiveName(pm[1]); if (names.indexOf(z2) >= 0) return z2; } } // 예: 7호선 '총신대입구(이수)' → 이수
        return z;
      };
      var isBranchTrain = function (t) { return /지선/.test(t.st + t.to) || !!brOnly[nmS(t.to)] || !!brOnly[nmS(t.st)]; };
      /* 2026-11-09 갈라지는 호선(1호선 연천↔인천 / 광운대↔신창 등): 광운대~구로처럼 겹치는 역의 열차는 어느 노선 소속인지 모호해 양쪽에 모두 나왔음.
       * 소속 판정: ①그 역이 한 노선에만 있으면 확정 ②종착역이 한 노선에만 있으면 확정 ③종착역이 어느 노선에도 없으면(서동탄·광명 등) 좌표가 가장 가까운 노선
       * ④열차번호 이력(확정된 열차번호는 기억) ⑤열차번호 앞 2자리(같은 계열 열차는 같은 노선) 다수결 — 그래도 모르면 겹친 노선 모두에 표시 */
      var asgOf = null;
      if (!hasLoop && seqs.length > 1 && ldS && ldS.ok) {
        var A = el.__asg;
        if (!A || A.li !== el.__li) A = el.__asg = { li: el.__li, byNo: {}, votes: {} };
        var allNm = seqs.map(function (q) { return q.map(function (si) { return st[si] ? subLiveName(st[si].n) : ''; }); });
        var inSeq = function (i, nm) { return allNm[i].indexOf(nm) >= 0; };
        var stByName = el.__stByName;
        if (!stByName) { stByName = el.__stByName = {}; st.forEach(function (x, i) { if (x) stByName[subLiveName(x.n)] = i; }); }
        var nearSeq = function (c, nm) {
          var di = stByName[nm]; if (di == null) return c;
          var best = 1e9, bi = c;
          c.forEach(function (i) {
            var m = 1e9; seqs[i].forEach(function (si) { if (st[si]) m = Math.min(m, subStDistKm(di, si)); });
            if (m < best - 1e-6) { best = m; bi = [i]; } else if (Math.abs(m - best) <= 1e-6 && bi.indexOf(i) < 0) bi = bi.concat([i]);
          });
          return bi;
        };
        asgOf = {};
        var pend = [];
        ldS.items.forEach(function (t) {
          var sn = nmS(t.st), dn = nmS(t.to), no = String(t.no || ''), c = [];
          allNm.forEach(function (nm, i) { if (nm.indexOf(sn) >= 0) c.push(i); });
          if (c.length < 2) { if (c.length === 1 && no) { A.byNo[no] = c[0]; var pf = no.slice(0, 2); (A.votes[pf] = A.votes[pf] || {})[c[0]] = ((A.votes[pf] || {})[c[0]] || 0) + 1; } asgOf[no || (t.st + '>' + t.to)] = c; return; }
          var c2 = c.filter(function (i) { return inSeq(i, dn); });
          if (c2.length === 1) { A.byNo[no] = c2[0]; var pf2 = no.slice(0, 2); (A.votes[pf2] = A.votes[pf2] || {})[c2[0]] = ((A.votes[pf2] || {})[c2[0]] || 0) + 1; asgOf[no] = c2; return; }
          pend.push({ t: t, no: no, c: c2.length ? c2 : c, dn: dn, hasDest: c2.length > 0 });
        });
        pend.forEach(function (x) {
          var c = x.c;
          if (!x.hasDest) c = nearSeq(c, x.dn);
          if (c.length > 1 && x.no && A.byNo[x.no] != null && c.indexOf(A.byNo[x.no]) >= 0) c = [A.byNo[x.no]];
          if (c.length > 1) {
            var v = A.votes[x.no.slice(0, 2)] || {}, bi = -1, bn = 0, tie = false;
            c.forEach(function (i) { var n2 = v[i] || 0; if (n2 > bn) { bn = n2; bi = i; tie = false; } else if (n2 === bn && n2 > 0) tie = true; });
            if (bi >= 0 && !tie) c = [bi];
          }
          asgOf[x.no || (x.t.st + '>' + x.t.to)] = c;
        });
      }
      var meIdx = seqs.indexOf(seq);
      // 종착역이 이 노선 목록에 없는 열차(응암순환·지평·광명 등)의 방향: 같은 응답에서 종착역으로 방향이 확정된 열차들의 상·하행 코드 다수결로 판정(목록 방향이 호선마다 달라서)
      var udVote = { '0': 0, '1': 0 };
      if (ldS && ldS.ok && !isLoop) ldS.items.forEach(function (t) {
        var k0 = names.indexOf(nmS(t.st)), t0 = names.indexOf(nmS(t.to));
        if (k0 < 0 || t0 < 0 || t0 === k0 || (t.ud !== '0' && t.ud !== '1')) return;
        udVote[t.ud] += t0 > k0 ? 1 : -1;
      });
      var udDown = function (u) { var v = udVote[u], o = udVote[u === '0' ? '1' : '0']; return v - o > 0 ? true : v - o < 0 ? false : u === '1'; };
      if (ldS && ldS.ok) ldS.items.forEach(function (t) {
        if (asgOf) { var ac = asgOf[String(t.no || '') || (t.st + '>' + t.to)]; if (ac && ac.length && ac.indexOf(meIdx) < 0) return; }
        if (hasLoop && isBranchTrain(t) === isLoop) return;
        var k = names.indexOf(nmS(t.st));
        if (k < 0) return;
        var tk = names.indexOf(nmS(t.to));
        // 순환선(2호선 본선)은 종착역(예: 성수종착)이 방향을 알려주지 못함 → 상·하행 코드(0=내선=목록 위쪽, 1=외선=목록 아래쪽)로 판정(2026-11-09)
        var down = isLoop ? t.ud === '1' : SUB_UD_FIXED[ln.n] && !((k === 0 || k === seq.length - 1) && tk >= 0 && tk !== k) ? t.ud === SUB_UD_FIXED[ln.n] : tk >= 0 && tk !== k ? tk > k : tk === k && k === 0 ? false : tk === k && k === seq.length - 1 ? true : hasLoop ? t.ud === '0' : udDown(t.ud); // 종착역 도착(tk === k): 노선 끝 역이면 그 끝 쪽으로 들어온 것(실측: 회차 직후 상·하행 코드가 늦게 바뀌어 종착·출발 열차가 같은 방향으로 겹침)
        var at = t.dt ? Date.parse(String(t.dt).replace(' ', 'T') + '+09:00') : NaN;
        trains.push({ id: String(t.no || '') || (t.st + '>' + t.to + '#' + trainN), k: k, stn: st[seq[k]] ? st[seq[k]].n : '', down: down, to: String(t.to || '').replace(/종착$/, ''), s: String(t.s || ''), ex: t.ex, at: isFinite(at) ? at : 0, term: !isLoop && tk === k && String(t.s) === '1' });
        trainN++;
      });
      el.__names = names; el.__lnName = ln.n; el.__loop = isLoop;
      trains = trains.concat(subReconcile(el, trains));
      var nowR = Date.now();
      trains = trains.filter(function (t) { return !(t.term && t.at && nowR - t.at > SUB_TERM_HIDE_MS); });
      trainN = trains.length;
      var dirf = el.__dirf || 0;
      if (dirf) { trains = trains.filter(function (t) { return (t.down ? 1 : -1) === dirf; }); trainN = trains.length; }
      el.__segL = [];
      el.__segT = seq.slice(1).map(function (si, i) { // 구간 소요(초): 학습값 우선, 없으면 거리 어림
        var lv = SUB_LEARN[subSegKey(ln.n, names[i], names[i + 1])];
        el.__segL[i] = !!lv;
        return lv ? lv[0] : subSegDefault(subStDistKm(seq[i], si));
      });
      if (isLoop) { el.__segL[seq.length - 1] = false; el.__segT.push(subSegDefault(subStDistKm(seq[seq.length - 1], seq[0]))); } // 이음 구간(끝 역 → 첫 역)
      el.__trains = trains; el.__trainN = seq.length;
      /*
       * 2026-11-11 발열: 실시간 갱신(10초)마다 팝업 전체(역 40~100줄)를 innerHTML 로 다시 만들고 강제 레이아웃을 했다.
       * 목록(역·환승·방면 버튼)은 호선·방면·현재 역에만 의존하고 실시간 값은 열차 위치와 상태 줄뿐 → 구조가 같으면 상태 줄만 바꾸고 열차만 다시 배치한다.
       */
      var sk = el.__li + '|' + el.__dir + '|' + (el.__dirf || 0) + '|' + el.__cur + '|' + seqs.length;
      var lst0 = el.querySelector('.outd-busrt__list.is-rail');
      var lb0 = el.querySelector('.outd-busrt__live');
      if (fromLive && el.__structKey === sk && lst0 && lb0) {
        var tmp0 = document.createElement('div');
        tmp0.innerHTML = liveStatusHtml(el, '편성', trainN);
        if (tmp0.firstChild) {
          if (tmp0.firstChild.outerHTML !== lb0.outerHTML) lb0.replaceWith(tmp0.firstChild);
          placeSubTrains(el, true);
          return;
        }
      }
      el.__structKey = sk;
      var ends = function (q) { return (st[q[0]] ? st[q[0]].n : '') + ' ↔ ' + (st[q[q.length - 1]] ? st[q[q.length - 1]].n : ''); };
      var dirf2 = el.__dirf || 0;
      var nm0 = st[seq[0]] ? st[seq[0]].n : '', nm1 = st[seq[seq.length - 1]] ? st[seq[seq.length - 1]].n : '';
      var badgeBtn = '<button type="button" class="outd-busrt__no outd-dirf__ln' + (dirf2 === 0 ? ' is-on' : '') + '" data-rt-dirf="0" style="' + lineBadgeStyle(ln.c) + '" title="양방향 열차 모두 보기">' + escHtml(ln.n) + '</button>';
      card = '<div class="outd-busrt__head">' + badgeBtn +
        '<div class="outd-busrt__ttl outd-busrt__ttl--row"><b class="outd-dirf"><button type="button" class="outd-dirf__b' + (dirf2 === -1 ? ' is-on' : '') + '" data-rt-dirf="-1" title="' + escHtml(nm0) + ' 방면 열차만">' + escHtml(nm0) + '</button><i>↔</i><button type="button" class="outd-dirf__b' + (dirf2 === 1 ? ' is-on' : '') + '" data-rt-dirf="1" title="' + escHtml(nm1) + ' 방면 열차만">' + escHtml(nm1) + '</button></b><span>역 ' + seq.length + '개</span></div>' +
        '<button type="button" class="coachm-picker__close" data-rt-close aria-label="닫기">✕</button></div>' +
        (seqs.length > 1 ? '<div class="outd-busrt__dirs" role="tablist">' + seqs.map(function (q, i) {
          return '<button type="button" class="outd-busrt__dir' + (q === seq ? ' is-on' : '') + '" data-rt-dir="' + i + '" role="tab">' + escHtml(ends(q)) + '</button>';
        }).join('') + '</div>' : '') +
        '<ol class="outd-busrt__list">' + seq.map(function (si) {
          var s2 = st[si];
          if (!s2) return '';
          var xfer = (s2.l || []).filter(function (x) { return x !== el.__li; }).map(function (x) {
            var o = sub.data.lines[x];
            return o ? '<u class="is-tap" data-xln="' + x + '" data-xst="' + si + '" style="background:' + escHtml(o.c) + '" title="' + escHtml(o.n) + ' 노선도 보기">' + escHtml(o.n.replace(/호선$/, '')) + '</u>' : '';
          }).join('');
          var cur = si === el.__cur;
          var k2 = seq.indexOf(si);
          var tr = false; // 볼드(has-veh)는 화면에 그려진 열차 위치 기준으로 placeSubTrains 가 지정
          var xs = SUB_EXPRESS_STOPS[ln.n];
          var isX = xs && xs.indexOf(subLiveName(s2.n)) >= 0;
          return '<li class="' + (cur ? 'is-cur' : '') + (tr ? ' has-veh' : '') + (isX ? ' is-xs' : '') + '"><i></i><span>' + escHtml(s2.n) + '</span>' +
            (xfer ? '<span class="outd-subln__xfer">' + xfer + '</span>' : '') + (cur ? '<em>현재 역</em>' : '') + '</li>';
        }).join('') + '<li class="outd-subtr" aria-hidden="true"></li></ol>';
      card = card.replace('<ol class="outd-busrt__list">', liveStatusHtml(el, '편성', trainN) + '<ol class="outd-busrt__list is-rail">');
      if (isLoop) card = card.replace(/<ol class="outd-busrt__list is-rail">[\s\S]*<\/ol>/, function () { return '<div class="outd-busrt__list is-rail is-oval">' + subOvalHtml(el, seq, ln, st) + '</div>'; }); // 순환선: 직선 목록 대신 타원 노선도
    }
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true">' + card + '</div>';
    el.__trSig = null; // 목록을 새로 그렸으니 열차 레이어도 새로
    if (seqs.length && !el.__ovGeo) placeSubTerminals(el, seqs[Math.min(el.__dir, seqs.length - 1)], ln, st);
    placeSubTrains(el, true);
    if (fromLive) return;
    var curEl = el.querySelector('.outd-busrt__list .is-cur');
    var lst = el.querySelector('.outd-busrt__list');
    if (lst && lst.classList.contains('is-oval')) lst.scrollLeft = Math.max(0, (lst.scrollWidth - lst.clientWidth) / 2);
    if (curEl && lst) lst.scrollTop = Math.max(0, lst.scrollTop + curEl.getBoundingClientRect().top - lst.getBoundingClientRect().top - lst.clientHeight / 2 + curEl.offsetHeight / 2);
  }
  /* ---------- 지하철 경로 찾기 (2026-11-03) ----------
   * 길찾기 → [지하철 경로]: 출발역·도착역을 고르면 앱 안에서 바로 계산(서버·비용 없음).
   * 그래프: 호선별 역 순서(kr-subway-lines.json)의 이웃 역 연결(순환선은 양 끝도 연결), 역의 다른 호선으로 갈아타기.
   * 소요 시간(어림): 역마다 1분 + 역 사이 1km당 1.3분, 환승 7분(걷기·기다림). 최소 환승은 환승 1회 = 60분으로 무겁게 계산.
   * 결과: 호선 색 노선도 형식(구간별 방면·역 목록·환승), [출발역까지 길안내]로 바로 길찾기. */
  var subRoute = { from: null, to: null, mode: 'time', graph: null, kind: 'all' };
  function subStDistKm(a, b) {
    var A = sub.data.stations[a].p, B = sub.data.stations[b].p;
    return Math.hypot((A[0] - B[0]) * 111, (A[1] - B[1]) * 88);
  }
  function buildSubwayGraph(lines) {
    var adj = {}; // 'st|li' → [[st, li, 분]]
    var add = function (a, b, li, w) { var k = a + '|' + li; (adj[k] = adj[k] || []).push([b, li, w]); };
    var loops = {};
    (lines.o || []).forEach(function (seqs, li) {
      seqs.forEach(function (q) {
        for (var i = 1; i < q.length; i++) {
          var w = 1 + subStDistKm(q[i - 1], q[i]) * 1.3;
          add(q[i - 1], q[i], li, w); add(q[i], q[i - 1], li, w);
        }
        if (q.length > 10 && subStDistKm(q[0], q[q.length - 1]) < 2.5) { // 순환선(2호선 등)
          var w2 = 1 + subStDistKm(q[0], q[q.length - 1]) * 1.3;
          add(q[0], q[q.length - 1], li, w2); add(q[q.length - 1], q[0], li, w2);
          loops[li] = q;
        }
      });
    });
    // 같은 이름 역이 따로 저장된 경우(서울·대전·부산·동래 등) 1.5km 안이면 걸어서 갈아타기로 연결
    var S = sub.data.stations, byName = {};
    S.forEach(function (s2, i) { (byName[s2.n] = byName[s2.n] || []).push(i); });
    Object.keys(byName).forEach(function (n) {
      var a = byName[n];
      for (var i = 0; i < a.length; i++) for (var j = 0; j < a.length; j++) {
        if (i === j) continue;
        var km = subStDistKm(a[i], a[j]);
        if (km > 1.5) continue;
        var w = km < 0.3 ? 2 : 4 + km * 12;
        (S[a[i]].l || []).forEach(function (la) { (S[a[j]].l || []).forEach(function (lb) { add(a[i], a[j], la, w); var k = a[i] + '|' + la; adj[k][adj[k].length - 1][1] = lb; }); });
      }
    });
    return { adj: adj, loops: loops, o: lines.o };
  }
  function findSubwayRoute(from, to, mode) {
    var g = subRoute.graph, S = sub.data.stations;
    var XFER = mode === 'xfer' ? 60 : 7;
    var dist = {}, prev = {}, heap = [];
    var push = function (c, k) { heap.push([c, k]); var i = heap.length - 1; while (i > 0) { var p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } };
    var pop = function () { var top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } } return top; };
    (S[from].l || []).forEach(function (li) { var k = from + '|' + li; dist[k] = 0; push(0, k); });
    var best = null;
    while (heap.length) {
      var it = pop(), c = it[0], k = it[1];
      if (c > dist[k]) continue;
      var sp = k.split('|'), stn = Number(sp[0]), li = Number(sp[1]);
      if (stn === to) { best = k; break; }
      var nb = (g.adj[k] || []).map(function (x) { return [x[0] + '|' + x[1], x[2]]; });
      (S[stn].l || []).forEach(function (l2) { if (l2 !== li) nb.push([stn + '|' + l2, XFER]); });
      nb.forEach(function (x) { var nc = c + x[1]; if (dist[x[0]] == null || nc < dist[x[0]]) { dist[x[0]] = nc; prev[x[0]] = k; push(nc, x[0]); } });
    }
    if (!best) return null;
    var path = [];
    for (var kk = best; kk; kk = prev[kk]) path.unshift(kk.split('|').map(Number));
    // 구간(같은 호선 연속)으로 묶기 — 갈아타기만 있는 마디는 제거
    var legs = [];
    path.forEach(function (pt) {
      var leg = legs[legs.length - 1];
      if (!leg || leg.li !== pt[1]) { leg = { li: pt[1], st: [] }; legs.push(leg); }
      if (leg.st[leg.st.length - 1] !== pt[0]) leg.st.push(pt[0]);
    });
    legs = legs.filter(function (l) { return l.st.length >= 2; });
    var mins = 0, n = 0;
    legs.forEach(function (l) { for (var i = 1; i < l.st.length; i++) { mins += 1 + subStDistKm(l.st[i - 1], l.st[i]) * 1.3; n++; } });
    mins += Math.max(0, legs.length - 1) * 7;
    return { legs: legs, mins: Math.round(mins), hops: n, xfers: Math.max(0, legs.length - 1) };
  }
  /** 구간 방면: 그 호선 순서에서 진행 방향 끝 역(순환선은 다음 역) */
  function subLegDirection(leg) {
    var g = subRoute.graph, S = sub.data.stations, a = leg.st[0], b = leg.st[1];
    if (g.loops[leg.li]) return S[b].n + ' 방면';
    var seqs = g.o[leg.li] || [];
    for (var i = 0; i < seqs.length; i++) {
      var q = seqs[i], ia = q.indexOf(a), ib = q.indexOf(b);
      if (ia >= 0 && ib >= 0) return S[ib > ia ? q[q.length - 1] : q[0]].n + ' 방면';
    }
    return '';
  }
  /* ---------- 대중교통 경로(버스 + 지하철) (2026-11-03) ----------
   * 지하철 경로 화면을 확장: [버스+지하철] [지하철] [버스] — 출발·도착은 내 위치·지하철역·버스 정류장.
   * 버스: 권역 그래프 assets/data/kr-bus/graph/{권역}.json(공식 노선·경유 정류소 + OSM), 지하철: 호선별 역 순서.
   * 계산(앱 안, 다익스트라): 정류장 노드 + 노선 위치 노드. 타기(버스 6분·지하철 4분 기다림), 이동(버스 0.4분 + 1km당 2.4분,
   * 지하철 0.8분 + 1km당 1.3분), 내리기 0, 걷기(분당 75m, 정류장끼리 300m·지하철 끼면 400m), 출발·도착은 600m 안 정류장.
   * 최소 환승: 타기마다 50분을 더해 환승이 적은 경로 우선. 지하철만 탭은 기존 지하철 경로 계산 사용. */
  var TRANSIT_REGIONS = {
    jeju: [33.1, 126.1, 33.6, 127.0], jeonbuk: [35.3, 126.4, 36.2, 127.9], gwangju: [34.2, 125.9, 35.5, 127.9],
    busan: [34.7, 127.6, 35.95, 129.6], daejeon: [35.9, 126.1, 37.1, 128.1], gangwon: [37.0, 127.4, 38.6, 129.4],
    daegu: [35.5, 127.8, 37.2, 129.6], capital: [36.85, 126.3, 38.35, 127.95]
  };
  var transit = { rg: null, g: null, loading: null };
  function transitRegionFor(lat, lon) {
    var best = null, area = Infinity;
    Object.keys(TRANSIT_REGIONS).forEach(function (k) {
      var b = TRANSIT_REGIONS[k];
      if (lat < b[0] || lat > b[2] || lon < b[1] || lon > b[3]) return;
      var a2 = (b[2] - b[0]) * (b[3] - b[1]);
      if (k === 'capital') a2 *= 0.5; // 수도권 우선(겹치는 지역)
      if (a2 < area) { area = a2; best = k; }
    });
    return best;
  }
  function loadTransit(rg) {
    if (transit.rg === rg && transit.g) return Promise.resolve(transit.g);
    if (transit.loading && transit.loadingRg === rg) return transit.loading;
    transit.loadingRg = rg;
    transit.loading = Promise.all([
      fetchGzJson('assets/data/kr-bus/graph/' + rg + '.json.gz?v=' + BUS_DATA_V),
      loadSubwayLines()
    ]).then(function (res) {
      transit.loading = null;
      if (!res[0]) return null;
      transit.rg = rg;
      transit.g = buildTransitGraph(res[0], res[1]);
      return transit.g;
    }).catch(function () { transit.loading = null; return null; });
    return transit.loading;
  }
  function buildTransitGraph(d, lines) {
    var lat = [], lon = [], name = [], isSub = [];
    for (var i = 0; i < d.n.length; i++) { lat.push(d.s[2 * i] / 1e5); lon.push(d.s[2 * i + 1] / 1e5); name.push(d.n[i]); isSub.push(0); }
    var routes = d.r.map(function (r) { return { ref: r[0], name: r[1], q: r[2], sub: false }; });
    // 지하철: 권역 안 역을 정류장으로, 호선별 순서를 정·역방향 노선으로
    var bb = d.bb, stMap = {};
    if (sub.data && lines && lines.o) {
      sub.data.stations.forEach(function (s2, si) {
        if (s2.p[0] < bb[0] - 0.05 || s2.p[0] > bb[2] + 0.05 || s2.p[1] < bb[1] - 0.05 || s2.p[1] > bb[3] + 0.05) return;
        stMap[si] = name.length; lat.push(s2.p[0]); lon.push(s2.p[1]); name.push(s2.n + '역'); isSub.push(si + 1);
      });
      lines.o.forEach(function (seqs, li) {
        var ln = sub.data.lines[li];
        seqs.forEach(function (q) {
          var qq = q.filter(function (si) { return stMap[si] != null; }).map(function (si) { return stMap[si]; });
          if (qq.length < 2) return;
          var loop = q.length > 10 && subStDistKm(q[0], q[q.length - 1]) < 2.5;
          [qq, qq.slice().reverse()].forEach(function (x) {
            if (loop) x = x.concat([x[0]]);
            routes.push({ ref: ln.n, name: ln.n, q: x, sub: true, li: li, color: ln.c });
          });
        });
      });
    }
    var NS = name.length, off = [], tot = NS;
    routes.forEach(function (r) { off.push(tot); tot += r.q.length; });
    var occ = []; for (var k = 0; k < NS; k++) occ.push([]);
    routes.forEach(function (r, ri) { r.q.forEach(function (sidx, qi) { if (qi < r.q.length - 1) occ[sidx].push(ri, qi); }); });
    var grid = {};
    for (var s3 = 0; s3 < NS; s3++) { var gk = Math.floor(lat[s3] / 0.003) + ':' + Math.floor(lon[s3] / 0.003); (grid[gk] = grid[gk] || []).push(s3); }
    return { lat: lat, lon: lon, name: name, isSub: isSub, routes: routes, NS: NS, off: off, tot: tot, occ: occ, grid: grid, bb: bb, stMap: stMap };
  }
  function tgDistM(g, a, latB, lonB) { return Math.hypot((g.lat[a] - latB) * 111000, (g.lon[a] - lonB) * 88000); }
  function tgNear(g, la, lo, m) {
    var out = [], c = Math.ceil(m / 300) + 0;
    var i0 = Math.floor(la / 0.003), j0 = Math.floor(lo / 0.003);
    for (var di = -c; di <= c; di++) for (var dj = -c; dj <= c; dj++) {
      (g.grid[(i0 + di) + ':' + (j0 + dj)] || []).forEach(function (s4) { var dm = tgDistM(g, s4, la, lo); if (dm <= m) out.push([s4, dm]); });
    }
    return out;
  }
  function findTransitRoute(g, from, to, kind, mode) {
    var WALK = 75, BIG = mode === 'xfer' ? 50 : 0;
    var dist = new Float64Array(g.tot).fill(Infinity), prev = new Int32Array(g.tot).fill(-1);
    var hk = [], hv = [];
    var push = function (c, v) { hk.push(c); hv.push(v); var i = hk.length - 1; while (i > 0) { var p2 = (i - 1) >> 1; if (hk[p2] <= hk[i]) break; var t1 = hk[p2]; hk[p2] = hk[i]; hk[i] = t1; t1 = hv[p2]; hv[p2] = hv[i]; hv[i] = t1; i = p2; } };
    var pop = function () { var c = hk[0], v = hv[0], lc = hk.pop(), lv = hv.pop(); if (hk.length) { hk[0] = lc; hv[0] = lv; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < hk.length && hk[l] < hk[m]) m = l; if (r < hk.length && hk[r] < hk[m]) m = r; if (m === i) break; var t1 = hk[m]; hk[m] = hk[i]; hk[i] = t1; t1 = hv[m]; hv[m] = hv[i]; hv[i] = t1; i = m; } } return [c, v]; };
    var relax = function (v, c, from2) { if (c < dist[v]) { dist[v] = c; prev[v] = from2; push(c, v); } };
    tgNear(g, from.lat, from.lon, 600).forEach(function (x) { relax(x[0], x[1] / WALK, -2); });
    var targets = {}; tgNear(g, to.lat, to.lon, 600).forEach(function (x) { targets[x[0]] = x[1] / WALK; });
    var best = Infinity, bestS = -1, guard = 0;
    while (hk.length && guard++ < 3000000) {
      var it = pop(), c = it[0], v = it[1];
      if (c > dist[v]) continue;
      if (c >= best) break;
      if (v < g.NS) {
        if (targets[v] != null && c + targets[v] < best) { best = c + targets[v]; bestS = v; }
        var oc = g.occ[v];
        for (var k = 0; k < oc.length; k += 2) {
          var r = g.routes[oc[k]];
          if ((kind === 'bus' && r.sub) || (kind === 'subway' && !r.sub)) continue;
          relax(g.off[oc[k]] + oc[k + 1], c + (r.sub ? 4 : 6) + BIG, v);
        }
        var rad = g.isSub[v] ? 400 : 300;
        var nb = tgNear(g, g.lat[v], g.lon[v], rad);
        for (var n2 = 0; n2 < nb.length; n2++) {
          if (nb[n2][0] === v) continue;
          if (!g.isSub[v] && !g.isSub[nb[n2][0]] && nb[n2][1] > 300) continue;
          relax(nb[n2][0], c + nb[n2][1] / WALK + 1, v);
        }
      } else {
        // 노선 위치 노드 → 다음 정류장 / 내리기
        var ri = routeOfNode(g, v), r2 = g.routes[ri], qi = v - g.off[ri];
        var a1 = r2.q[qi], b1 = r2.q[qi + 1];
        if (b1 != null) {
          var km = Math.hypot((g.lat[a1] - g.lat[b1]) * 111, (g.lon[a1] - g.lon[b1]) * 88);
          relax(v + 1, c + (r2.sub ? 0.8 + km * 1.3 : 0.4 + km * 2.4), v);
        }
        if (qi > 0) relax(a1, c, v);
      }
    }
    if (bestS < 0) return null;
    var path = [];
    for (var x = bestS; x >= 0; x = prev[x]) path.unshift(x);
    // 구간으로 묶기
    var legs = [], walkM = 0, boards = 0;
    var firstStop = path[0];
    var w0 = tgDistM(g, firstStop, from.lat, from.lon);
    if (w0 > 30) legs.push({ walk: Math.round(w0) });
    walkM += w0;
    for (var p3 = 0; p3 < path.length; p3++) {
      var nd = path[p3];
      if (nd >= g.NS) {
        var rI = routeOfNode(g, nd), leg = legs[legs.length - 1];
        if (!leg || leg.walk != null || leg.r !== rI || leg.done) { leg = { r: rI, st: [] }; legs.push(leg); boards++; }
        var sx = g.routes[rI].q[nd - g.off[rI]];
        if (leg.st[leg.st.length - 1] !== sx) leg.st.push(sx);
      } else if (p3 > 0 && path[p3 - 1] < g.NS) {
        var wm = tgDistM(g, nd, g.lat[path[p3 - 1]], g.lon[path[p3 - 1]]);
        walkM += wm;
        legs.push({ walk: Math.round(wm) });
      } else if (p3 > 0) {
        var lg = legs[legs.length - 1];
        if (lg && lg.walk == null) { if (lg.st[lg.st.length - 1] !== nd) lg.st.push(nd); lg.done = true; }
      }
    }
    var wEnd = tgDistM(g, bestS, to.lat, to.lon);
    if (wEnd > 30) legs.push({ walk: Math.round(wEnd) });
    walkM += wEnd;
    legs = legs.filter(function (l) { return l.walk != null ? l.walk > 0 : l.st.length >= 2; });
    // 이어진 걷기 합치기
    var merged = [];
    legs.forEach(function (l) { var last = merged[merged.length - 1]; if (l.walk != null && last && last.walk != null) last.walk += l.walk; else merged.push(l); });
    var rides = merged.filter(function (l) { return l.walk == null; });
    var mins = Math.round(best - (BIG ? BIG * rides.length : 0));
    return { legs: merged, mins: mins, xfers: Math.max(0, rides.length - 1), walkMin: Math.round(walkM / WALK) };
  }
  function routeOfNode(g, v) {
    var lo = 0, hi = g.off.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (g.off[mid] <= v) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function nearestSubwayStation(lat, lng) {
    if (lat == null) { if (!st.lastFix) return null; lat = st.lastFix.lat; lng = st.lastFix.lng; }
    if (!sub.data) return null;
    var best = null, bd = 3000;
    sub.data.stations.forEach(function (s2, i) {
      var d = hav(lat, lng, s2.p[0], s2.p[1]);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  function stEp(si) { var s2 = sub.data.stations[si]; return s2 ? { t: 'st', i: si, name: s2.n + '역', lat: s2.p[0], lon: s2.p[1] } : null; }
  function hereEp() { return st.lastFix ? { t: 'here', name: '내 위치', lat: st.lastFix.lat, lon: st.lastFix.lng } : null; }
  function openSubwayRoute(opts) {
    var el = $('outdSubRoute');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdSubRoute';
      el.className = 'outd-favpop outd-light outd-busrt outd-subroute';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', onSubRouteClick);
      el.addEventListener('input', function (e) {
        var inp = e.target.closest('[data-sr-input]');
        if (inp) renderSubRouteSuggest(inp.getAttribute('data-sr-input'), inp.value);
      });
    }
    el.style.display = 'flex';
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card"><div class="outd-busrt__loading">대중교통 노선을 불러오는 중…</div></div>';
    var ready = sub.data ? Promise.resolve() : fetch('assets/data/kr-subway.json?v=20261102st').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { if (d && Array.isArray(d.stations)) sub.data = d; });
    ready.then(loadSubwayLines).then(function (lines) {
      if (!sub.data || !lines) { el.innerHTML = '<div class="outd-favpop__card outd-busrt__card"><div class="outd-busrt__loading">노선을 불러오지 못했습니다.</div></div>'; return; }
      if (!subRoute.graph) subRoute.graph = buildSubwayGraph(lines);
      if (opts && opts.from != null) subRoute.from = stEp(opts.from);
      if (opts && opts.to != null) subRoute.to = stEp(opts.to);
      if (!subRoute.kind) subRoute.kind = 'all';
      if (!subRoute.from) subRoute.from = subRoute.kind === 'subway' ? stEp(nearestSubwayStation()) : hereEp();
      ensureTransitThenRender();
    });
  }
  /** 버스가 들어가는 탭이면 출발(없으면 내 위치·지도 중심) 권역 그래프를 받은 뒤 그림 */
  function ensureTransitThenRender() {
    if (subRoute.kind === 'subway') { renderSubRoute(); return; }
    var p = subRoute.from || hereEp();
    var c = !p && st.map ? st.map.getCenter() : null;
    var rg = transitRegionFor(p ? p.lat : c.lat, p ? p.lon : c.lng);
    if (!rg) { subRoute.err = '이 지역은 버스 경로를 아직 지원하지 않습니다.'; renderSubRoute(); return; }
    if (transit.rg === rg && transit.g) { subRoute.err = ''; renderSubRoute(); return; }
    subRoute.loadingBus = true; renderSubRoute();
    loadTransit(rg).then(function (g) {
      subRoute.loadingBus = false;
      subRoute.err = g ? '' : '버스 노선을 불러오지 못했습니다.';
      renderSubRoute();
    });
  }
  function subStChips(si) {
    return (sub.data.stations[si].l || []).map(function (li) {
      var ln = sub.data.lines[li];
      return ln ? '<u style="background:' + escHtml(ln.c) + '">' + escHtml(ln.n.replace(/호선$/, '')) + '</u>' : '';
    }).join('');
  }
  function epChips(ep) {
    if (!ep) return '';
    if (ep.t === 'st') return subStChips(ep.i);
    if (ep.t === 'bs') return '<u style="background:#2563eb">버스</u>';
    return '';
  }
  function subRouteField(kind, label) {
    var ep = subRoute[kind];
    var ph = subRoute.kind === 'subway' ? label + '역 이름' : label + ' 역·정류장 이름';
    return '<div class="outd-subroute__field" data-sr-field="' + kind + '"><span class="outd-subroute__lbl">' + label + '</span>' +
      (ep
        ? '<button type="button" class="outd-subroute__chosen" data-sr-edit="' + kind + '"><b>' + escHtml(ep.name) + '</b><span class="outd-subln__xfer">' + epChips(ep) + '</span></button>'
        : '<input type="search" class="outd-subroute__input" data-sr-input="' + kind + '" placeholder="' + ph + '" autocomplete="off" enterkeyhint="search">' +
          (st.lastFix ? '<button type="button" class="outd-subroute__here" data-sr-here="' + kind + '">📍 내 위치</button>' : '')) +
      '</div><div class="outd-subroute__sug" data-sr-sug="' + kind + '"></div>';
  }
  function busBadge(r) {
    return r.sub
      ? '<span class="outd-busrt__no" style="background:' + escHtml(r.color) + '">' + escHtml(r.ref) + '</span>'
      : '<span class="outd-busrt__no outd-subroute__busno">' + escHtml(r.ref) + '</span>';
  }
  function renderSubRoute() {
    var el = $('outdSubRoute');
    if (!el) return;
    var K = subRoute.kind || 'all', F = subRoute.from, T = subRoute.to;
    var html = '<div class="outd-favpop__card outd-busrt__card outd-subroute__card" role="dialog" aria-modal="true">' +
      '<div class="outd-busrt__head"><span class="outd-busrt__no outd-subroute__ico">' + SUBWAY_TRAIN_SVG + '</span>' +
      '<div class="outd-busrt__ttl"><b>대중교통 경로</b><span>출발·도착을 고르면 바로 찾아 드려요</span></div>' +
      '<button type="button" class="coachm-picker__close" data-sr-close aria-label="닫기">✕</button></div>' +
      '<div class="outd-busrt__dirs outd-subroute__kinds" role="tablist">' +
      [['all', '버스+지하철'], ['subway', '지하철'], ['bus', '버스']].map(function (x) {
        return '<button type="button" class="outd-busrt__dir' + (K === x[0] ? ' is-on' : '') + '" data-sr-kind="' + x[0] + '" role="tab">' + x[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="outd-subroute__form">' + subRouteField('from', '출발') + subRouteField('to', '도착') +
      '<button type="button" class="outd-subroute__swap" data-sr-swap aria-label="출발·도착 바꾸기">⇅</button></div>' +
      '<div class="outd-busrt__dirs" role="tablist">' +
      '<button type="button" class="outd-busrt__dir' + (subRoute.mode === 'time' ? ' is-on' : '') + '" data-sr-mode="time" role="tab">최소 시간</button>' +
      '<button type="button" class="outd-busrt__dir' + (subRoute.mode === 'xfer' ? ' is-on' : '') + '" data-sr-mode="xfer" role="tab">최소 환승</button></div>';
    var go = null;
    if (subRoute.loadingBus) {
      html += '<div class="outd-busrt__loading">버스 노선을 불러오는 중…</div>';
    } else if (subRoute.err && K !== 'subway') {
      html += '<div class="outd-busrt__loading">' + escHtml(subRoute.err) + '</div>';
    } else if (F && T) {
      if (K === 'subway') {
        var a = F.t === 'st' ? F.i : nearestSubwayStation(F.lat, F.lon), b = T.t === 'st' ? T.i : nearestSubwayStation(T.lat, T.lon);
        var res = a != null && b != null && a !== b ? findSubwayRoute(a, b, subRoute.mode) : null;
        if (res) {
          var S = sub.data.stations;
          html += '<div class="outd-subroute__sum"><b>약 ' + res.mins + '분</b><span>환승 ' + res.xfers + '회 · ' + res.hops + '개 역 이동</span></div>' +
            '<ol class="outd-busrt__list outd-subroute__legs">' + res.legs.map(function (leg, k) {
              var ln = sub.data.lines[leg.li];
              var rows = leg.st.map(function (si, i) {
                var edge = i === 0 || i === leg.st.length - 1;
                var tag = k === 0 && i === 0 ? '<em>출발</em>' : (k === res.legs.length - 1 && i === leg.st.length - 1 ? '<em>도착</em>' : (edge ? '<em class="is-x">환승</em>' : ''));
                return '<li class="' + (edge ? 'is-cur' : '') + '" style="--ln:' + escHtml(ln.c) + '"><i></i><span>' + escHtml(S[si].n) + '</span>' + tag + '</li>';
              }).join('');
              return (k > 0 ? '<li class="outd-subroute__xfer">환승 · 약 7분</li>' : '') +
                '<li class="outd-subroute__leghd" style="--ln:' + escHtml(ln.c) + '"><span class="outd-busrt__no" style="background:' + escHtml(ln.c) + '">' + escHtml(ln.n) + '</span>' +
                '<span>' + escHtml(subLegDirection(leg)) + ' · ' + (leg.st.length - 1) + '개 역</span></li>' + rows;
            }).join('') + '</ol>';
          var s0 = S[res.legs[0].st[0]];
          go = { name: s0.n + '역', lat: s0.p[0], lng: s0.p[1] };
        } else {
          html += '<div class="outd-busrt__loading">' + (a === b && a != null ? '출발역과 도착역이 같습니다.' : '두 곳을 잇는 지하철 경로를 찾지 못했습니다(3km 안에 역이 없을 수 있어요).') + '</div>';
        }
      } else {
        var g = transit.g;
        var outB = g && (T.lat < g.bb[0] || T.lat > g.bb[2] || T.lon < g.bb[1] || T.lon > g.bb[3]);
        var r2 = g && !outB ? findTransitRoute(g, F, T, K, subRoute.mode) : null;
        if (r2) {
          var rides = r2.legs.filter(function (l) { return l.walk == null; });
          html += '<div class="outd-subroute__sum"><b>약 ' + r2.mins + '분</b><span>환승 ' + r2.xfers + '회 · 도보 약 ' + r2.walkMin + '분</span></div>' +
            '<ol class="outd-busrt__list outd-subroute__legs">' + r2.legs.map(function (leg, k) {
              if (leg.walk != null) return '<li class="outd-subroute__walk">🚶 도보 약 ' + Math.max(1, Math.round(leg.walk / 75)) + '분 · ' + leg.walk + 'm</li>';
              var rt = g.routes[leg.r], col = rt.sub ? rt.color : '#2563eb';
              var dir = rt.sub ? g.name[rt.q[rt.q.length - 1]].replace(/역$/, '') + ' 방면' : ((/\(([^)]*)\)\s*$/.exec(rt.name) || [])[1] || (g.name[rt.q[rt.q.length - 1]] + ' 방면'));
              var ri = rides.indexOf(leg);
              var rows = leg.st.map(function (sx, i) {
                var edge = i === 0 || i === leg.st.length - 1;
                var tag = edge ? (i === 0 ? (ri === 0 ? '<em>승차</em>' : '<em class="is-x">환승</em>') : (ri === rides.length - 1 ? '<em>하차</em>' : '<em class="is-x">하차</em>')) : '';
                return '<li class="' + (edge ? 'is-cur' : '') + '" style="--ln:' + escHtml(col) + '"><i></i><span>' + escHtml(g.name[sx]) + '</span>' + tag + '</li>';
              }).join('');
              return '<li class="outd-subroute__leghd" style="--ln:' + escHtml(col) + '">' + busBadge(rt) +
                '<span>' + escHtml(dir) + ' · ' + (leg.st.length - 1) + '개 ' + (rt.sub ? '역' : '정류장') + '</span></li>' + rows;
            }).join('') + '</ol>';
          if (rides.length) { var f0 = rides[0].st[0]; go = { name: g.name[f0], lat: g.lat[f0], lng: g.lon[f0] }; }
        } else {
          html += '<div class="outd-busrt__loading">' + (outB ? '출발과 도착이 같은 권역(수도권·부산경남 등) 안에 있어야 합니다.' : '경로를 찾지 못했습니다. 출발·도착 600m 안에 정류장이나 역이 없을 수 있어요.') + '</div>';
        }
      }
    }
    if (go) {
      subRoute.go = go;
      html += '<div class="outd-favpop__btns"><button type="button" class="outd-fav__cancel" data-sr-close>닫기</button>' +
        '<button type="button" class="outd-fav__save" data-sr-go>' + (K === 'subway' ? '출발역까지 길안내' : '승차 지점 길안내') + '</button></div>';
    }
    html += '</div>';
    el.innerHTML = html;
    var empty = el.querySelector('[data-sr-input]');
    if (empty) setTimeout(function () { try { empty.focus(); } catch (e) {} }, 50);
  }
  function renderSubRouteSuggest(kind, q) {
    var box = document.querySelector('#outdSubRoute [data-sr-sug="' + kind + '"]');
    if (!box) return;
    q = String(q || '').replace(/\s+/g, '').replace(/역$/, '');
    if (!q) { box.innerHTML = ''; return; }
    var S = sub.data.stations, hits = [];
    S.forEach(function (s2, i) { var n = s2.n.replace(/\s+/g, ''); var p = n.indexOf(q); if (p >= 0) hits.push([p === 0 ? 0 : 1, n.length, 'st', i]); });
    var g = transit.g;
    if (subRoute.kind !== 'subway' && g) {
      var seen = {};
      for (var i = 0; i < g.NS; i++) {
        if (g.isSub[i]) continue;
        var n = g.name[i].replace(/\s+/g, ''), p = n.indexOf(q);
        if (p < 0 || seen[n]) continue;
        seen[n] = 1; hits.push([p === 0 ? 0.5 : 1.5, n.length, 'bs', i]);
      }
    }
    hits.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    box.innerHTML = hits.slice(0, 10).map(function (h) {
      if (h[2] === 'st') return '<button type="button" class="outd-subroute__sugitem" data-sr-pick="' + kind + '" data-sr-st="' + h[3] + '"><b>' + escHtml(S[h[3]].n) + '역</b><span class="outd-subln__xfer">' + subStChips(h[3]) + '</span></button>';
      return '<button type="button" class="outd-subroute__sugitem" data-sr-pick="' + kind + '" data-sr-bs="' + h[3] + '"><b>' + escHtml(g.name[h[3]]) + '</b><span class="outd-subln__xfer"><u style="background:#2563eb">버스</u></span></button>';
    }).join('') || '<div class="outd-subroute__none">일치하는 역·정류장이 없습니다</div>';
  }
  function onSubRouteClick(e) {
    var el = $('outdSubRoute'), t = e.target;
    if (t === el || t.closest('[data-sr-close]')) { el.style.display = 'none'; return; }
    var pick = t.closest('[data-sr-pick]');
    if (pick) {
      var k = pick.getAttribute('data-sr-pick');
      if (pick.hasAttribute('data-sr-st')) subRoute[k] = stEp(Number(pick.getAttribute('data-sr-st')));
      else { var gi = Number(pick.getAttribute('data-sr-bs')), g = transit.g; subRoute[k] = { t: 'bs', name: g.name[gi], lat: g.lat[gi], lon: g.lon[gi] }; }
      if (k === 'from') ensureTransitThenRender(); else renderSubRoute();
      return;
    }
    var here = t.closest('[data-sr-here]');
    if (here) { subRoute[here.getAttribute('data-sr-here')] = hereEp(); ensureTransitThenRender(); return; }
    var ed = t.closest('[data-sr-edit]');
    if (ed) { subRoute[ed.getAttribute('data-sr-edit')] = null; renderSubRoute(); return; }
    if (t.closest('[data-sr-swap]')) { var f = subRoute.from; subRoute.from = subRoute.to; subRoute.to = f; ensureTransitThenRender(); return; }
    var kd = t.closest('[data-sr-kind]');
    if (kd) { subRoute.kind = kd.getAttribute('data-sr-kind'); ensureTransitThenRender(); return; }
    var md = t.closest('[data-sr-mode]');
    if (md) { subRoute.mode = md.getAttribute('data-sr-mode'); renderSubRoute(); return; }
    if (t.closest('[data-sr-go]') && subRoute.go) {
      el.style.display = 'none';
      unlockAudio();
      window.openOutdoorRouteSearch({ noFocus: true });
      chooseDestination({ name: subRoute.go.name, lat: subRoute.go.lat, lng: subRoute.go.lng });
    }
  }
  window.openOutdoorSubwayRoute = openSubwayRoute;
  function subwayLineNames(s2) {
    return (s2.l || []).map(function (li) { var ln = sub.data.lines[li]; return ln ? ln.n : ''; }).filter(Boolean);
  }
  function syncSubwayBtn() {
    var btn = $('outdSubwayBtn');
    if (btn) {
      btn.classList.toggle('is-on', !!sub.on);
      btn.setAttribute('aria-pressed', sub.on ? 'true' : 'false');
    }
  }
  /** 호선 색이 밝으면(노랑 등) 흰 글씨가 안 보이므로 회색 글씨로 */
  function lineBadgeStyle(c) {
    var NAMED = { yellow: '#ffff00', white: '#ffffff', gold: '#ffd700', lime: '#00ff00', cyan: '#00ffff', pink: '#ffc0cb', silver: '#c0c0c0' };
    var cc = NAMED[String(c || '').trim().toLowerCase()] || c;
    var m = /^#?([0-9a-f]{6})$/i.exec(String(cc || '').trim());
    var bg = 'background:' + escHtml(c);
    if (!m) return bg;
    var n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.8 ? bg + ';color:#4b5563' : bg;
  }
  /* 2026-11-05 지하철 버튼 = 노선 목록 화면(호선 선택 → 노선도). 지도의 역 표시는 항상 켜 둠 */
  window.toggleOutdoorSubway = function (e) {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    if (!sub.on) { sub.on = true; try { localStorage.setItem(SUBWAY_PREF, '1'); } catch (e2) {} syncSubwayBtn(); refreshSubway(); }
    openLineListPopup('sub');
  };
  function lineListEl() {
    var el = $('outdLineListPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdLineListPop';
      el.className = 'outd-favpop outd-light outd-busrt outd-lnls';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (t === el || t.closest('[data-ll-close]')) { el.style.display = 'none'; return; }
        var r = t.closest('[data-ll-sub]');
        if (r) { el.style.display = 'none'; openSubwayLinePopup(Number(r.getAttribute('data-ll-sub')), -1); return; }
        var b = t.closest('[data-ll-bus]');
        if (b) {
          var it = (el.__buses || [])[Number(b.getAttribute('data-ll-bus'))];
          if (!it) return;
          el.style.display = 'none';
          var c = st.map ? st.map.getCenter() : { lat: 0, lng: 0 };
          openBusRoutePopup(it.ref, it.ids, { p: [c.lat, c.lng], n: '' });
        }
      });
      el.addEventListener('input', function (e) {
        if (!e.target.matches('[data-ll-q]')) return;
        busListFilter(el);
      });
    }
    return el;
  }
  /** 버스 노선 목록 검색: 노선번호 또는 노선명(시작~중간~끝 정류장 이름 전체). 서버 색인(kr-bus/search/{타일}.json)을 이름 검색 때 한 번 받아 사용 */
  var busSearchCache = {};
  function loadBusSearchTile(k) {
    if (busSearchCache[k]) return busSearchCache[k];
    return (busSearchCache[k] = fetchGzJson('assets/data/kr-bus/search/' + k + '.json.gz?v=' + BUS_DATA_V));
  }
  function busListEnsureNames(el, list) {
    if (el.__namesState) return;
    el.__namesState = 'loading';
    var map = st.map, tiles = el.__tileKeys || [];
    Promise.all(tiles.map(function (k) { return loadBusSearchTile(k).then(function (d) { return [k, d]; }); })).then(function (res) {
      if (el.__buses !== list) return;
      var sets = {};
      res.forEach(function (kv) {
        var tile = bus.tiles[kv[0]], d = kv[1];
        if (!tile || tile === 'loading' || !d || !Array.isArray(d.n)) return;
        (tile.r || []).forEach(function (x, ri) {
          var ref = typeof x === 'string' ? x : x[0];
          if (!ref || !d.n[ri]) return;
          (sets[ref] = sets[ref] || {})[d.n[ri]] = 1;
        });
      });
      list.forEach(function (o) { o.names = Object.keys(sets[o.ref] || {}).join('|'); });
      el.__namesState = 'ready';
      busListFilter(el);
    });
  }
  function busListFilter(el) {
    var inp = el.querySelector('[data-ll-q]');
    var q = (inp ? inp.value : '').replace(/\s+/g, '').toLowerCase();
    var list = el.__buses || [];
    var byName = q && /[^0-9a-z\-]/.test(q);
    if (byName && !el.__namesState) busListEnsureNames(el, list);
    var vis = 0;
    Array.prototype.forEach.call(el.querySelectorAll('[data-ll-bus]'), function (n) {
      var o = list[Number(n.getAttribute('data-ll-bus'))];
      var key = o ? (o.ref + (o.ends || '')).replace(/\s+/g, '').toLowerCase() : '';
      var via = '';
      var ok = !q || key.indexOf(q) >= 0;
      if (!ok && byName && o && o.names) {
        var m = o.names.split('|').filter(function (nm) { return nm.toLowerCase().indexOf(q) >= 0; });
        if (m.length) { ok = true; via = '경유: ' + m.slice(0, 2).join(', ') + (m.length > 2 ? ' 외 ' + (m.length - 2) + '곳' : ''); }
      }
      n.style.display = ok ? '' : 'none';
      var v = n.querySelector('[data-ll-via]');
      if (v) v.textContent = via;
      if (ok) vis++;
    });
    var cnt = el.querySelector('[data-ll-cnt]');
    if (cnt) cnt.textContent = q ? '검색 결과 ' + vis + '개' + (byName && el.__namesState === 'loading' ? ' (정류장 이름 불러오는 중…)' : '') : '지도 중심 주변 ' + list.length + '개 노선 · 노선을 고르면 정류장 목록이 보입니다';
  }
  function busEndsLoad(el, list, all) {
    if (el.__endsBusy && !all) return;
    var limit = all ? list.length : Math.min(list.length, 120);
    if (all) el.__endsAllReq = true;
    if (el.__endsRunner) return;
    var idx = 0, active = 0, lastF = 0;
    el.__endsRunner = true;
    var pump = function () {
      if (el.style.display === 'none' || el.__buses !== list) { el.__endsRunner = false; return; }
      limit = el.__endsAllReq ? list.length : limit;
      while (active < 6 && idx < limit) {
        (function (k) {
          var o = list[k];
          if (o.ends != null) return;
          active++;
          loadBusRoute(o.ids[0]).then(function (d) {
            o.ends = d && d.s && d.s.length ? d.s[0][0] + ' ↔ ' + d.s[d.s.length - 1][0] : '';
            var n = el.querySelector('[data-ll-ends="' + k + '"]');
            if (n && o.ends) n.textContent = o.ends;
            active--;
            if (el.__endsAllReq && Date.now() - lastF > 400) { lastF = Date.now(); busListFilter(el); }
            pump();
          });
        })(idx++);
      }
      if (idx >= limit && active === 0) {
        el.__endsRunner = false;
        if (el.__endsAllReq) { el.__endsAll = true; busListFilter(el); }
      }
    };
    pump();
  }
  function openLineListPopup(kind) {
    var el = lineListEl();
    el.style.display = 'flex';
    if (kind === 'sub') {
      el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true"><div class="outd-busrt__loading">노선 목록을 불러오는 중…</div></div>';
      var ready = sub.data ? Promise.resolve() : fetch('assets/data/kr-subway.json?v=20261102st').then(function (r) { return r.ok ? r.json() : null; }).then(function (d0) { if (d0 && Array.isArray(d0.stations)) sub.data = d0; });
      ready.then(loadSubwayLines).then(function (d) {
        if (el.style.display === 'none') return;
        var lines = (sub.data && sub.data.lines) || [], st2 = sub.data && sub.data.stations || [];
        var rows = [];
        lines.forEach(function (ln, li) {
          var seqs = (d && d.o && d.o[li]) || [];
          if (!ln || !seqs.length) return;
          var q = seqs[0];
          var a = st2[q[0]], z = st2[q[q.length - 1]];
          rows.push({ li: li, n: ln.n, c: ln.c, ends: (a ? a.n : '') + ' ↔ ' + (z ? z.n : ''), cnt: q.length });
        });
        rows.sort(function (x, y) { return x.n.localeCompare(y.n, 'ko', { numeric: true }); });
        el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true">' +
          '<div class="outd-busrt__head"><div class="outd-busrt__ttl"><b>지하철 노선</b><span>호선을 고르면 노선도·실시간 열차가 보입니다</span></div>' +
          '<button type="button" class="coachm-picker__close" data-ll-close aria-label="닫기">✕</button></div>' +
          '<div class="outd-lnls__list">' + (rows.length ? rows.map(function (r) {
            return '<button type="button" class="outd-lnls__row" data-ll-sub="' + r.li + '"><span class="outd-busrt__no" style="' + lineBadgeStyle(r.c) + '">' + escHtml(r.n) + '</span>' +
              '<span class="outd-lnls__ends"><b>' + escHtml(r.ends) + '</b><small>역 ' + r.cnt + '개</small></span><em>›</em></button>';
          }).join('') : '<p class="outd-busrt__loading">노선 정보를 불러오지 못했습니다.</p>') + '</div></div>';
      });
      return;
    }
    // 버스: 지도 중심 주변 타일의 노선
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true"><div class="outd-busrt__loading">주변 버스 노선을 불러오는 중…</div></div>';
    var done = function () {
      if (el.style.display === 'none') return;
      var map = st.map, byRef = {};
      if (map && bus.index) {
        var b = map.getCenter(), cell = bus.index.cell;
        el.__tileKeys = [];
        var i0 = Math.floor((b.lat - 0.03) / cell), i1 = Math.floor((b.lat + 0.03) / cell), j0 = Math.floor((b.lng - 0.03) / cell), j1 = Math.floor((b.lng + 0.03) / cell);
        for (var i = i0; i <= i1; i++) for (var j = j0; j <= j1; j++) {
          var t = bus.tiles[i + '_' + j];
          if (!t || t === 'loading') continue;
          el.__tileKeys.push(i + '_' + j);
          (t.r || []).forEach(function (x) {
            var ref = typeof x === 'string' ? x : x[0], ids = typeof x === 'string' ? [] : (x[1] || []);
            if (!ref) return;
            var o = byRef[ref] || (byRef[ref] = { ref: ref, ids: [] });
            ids.forEach(function (id) { if (o.ids.indexOf(id) < 0) o.ids.push(id); });
          });
        }
      }
      var list = Object.keys(byRef).map(function (k) { return byRef[k]; }).filter(function (o) { return o.ids.length; });
      list.sort(function (x, y) { return x.ref.localeCompare(y.ref, 'ko', { numeric: true }); });
      el.__buses = list;
      el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true">' +
        '<div class="outd-busrt__head"><div class="outd-busrt__ttl"><b>버스 노선</b><span data-ll-cnt>지도 중심 주변 ' + list.length + '개 노선 · 노선을 고르면 정류장 목록이 보입니다</span></div>' +
        '<button type="button" class="coachm-picker__close" data-ll-close aria-label="닫기">✕</button></div>' +
        '<input type="search" class="outd-lnls__q" data-ll-q placeholder="노선번호 또는 노선명(정류장 이름) 검색" autocomplete="off">' +
        '<div class="outd-lnls__list">' + (list.length ? list.map(function (o, k) {
          return '<button type="button" class="outd-lnls__row" data-ll-bus="' + k + '" data-ll-key="' + escHtml(o.ref.replace(/\s+/g, '').toLowerCase()) + '"><span class="outd-busrt__no outd-lnls__bus">' + escHtml(o.ref) + '</span>' +
            '<span class="outd-lnls__ends"><b data-ll-ends="' + k + '">&nbsp;</b><small data-ll-via></small></span><em>›</em></button>';
        }).join('') : '<p class="outd-busrt__loading">주변에 버스 노선 정보가 없습니다.</p>') + '</div></div>';
      el.__endsRunner = false; el.__endsAll = false; el.__endsAllReq = false;
      el.__namesState = null;
      busEndsLoad(el, list, false);
    };
    if (!bus.on) { bus.on = true; try { localStorage.setItem(BUS_PREF, '1'); } catch (e2) {} syncBusBtn(); }
    var need = function () {
      var map = st.map;
      if (!map) return false;
      if (!bus.index) { loadBusIndex(); return true; }
      var b = map.getCenter(), cell = bus.index.cell, pend = false;
      for (var i = Math.floor((b.lat - 0.03) / cell); i <= Math.floor((b.lat + 0.03) / cell); i++) {
        for (var j = Math.floor((b.lng - 0.03) / cell); j <= Math.floor((b.lng + 0.03) / cell); j++) {
          var k = i + '_' + j;
          if (!bus.index.set[k]) continue;
          if (!bus.tiles[k]) loadBusTile(k);
          if (bus.tiles[k] === 'loading' || !bus.tiles[k]) pend = true;
        }
      }
      return pend;
    };
    var tries = 0;
    (function wait() {
      if (el.style.display === 'none') return;
      if (need() && tries++ < 40) { setTimeout(wait, 250); return; }
      done();
    })();
  }

  /* ---------- 버스 정류장 표시 (2026-11-02) ----------
   * 지하철과 같은 방식: 줌 16 이상에서 둥근 원 + 흰 버스 아이콘, 줌 18 이상 정류장 이름. 탭하면 노선번호 + 목적지 안내 팝업.
   * 데이터: assets/data/kr-bus/{i}_{j}.json (0.1° 타일, scripts/build-kr-bus.mjs 로 OSM 에서 생성) — 화면 근처 타일만 받음
   * 지도 오른쪽 버스 버튼으로 켜고 끔(기억) */
  var BUS_MIN_ZOOM = 15.5;   // 표시 숫자 16 이상
  var BUS_LABEL_ZOOM = 17.5; // 표시 숫자 18 이상: 정류장 이름
  var BUS_PREF = 'stelvioOutdBus';
  var BUS_DATA_V = '20261214auto';
  var BUS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" d="M6 2h12a3 3 0 0 1 3 3v11a2 2 0 0 1-1 1.73V20a1 1 0 0 1-1 1h-1.5a1 1 0 0 1-1-1v-1.5h-9V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2.27A2 2 0 0 1 3 16V5a3 3 0 0 1 3-3zm0 3.5V11h12V5.5H6zM7 15.75a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5zm10 0a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5z"/></svg>';
  var bus = { on: (function () { try { return localStorage.getItem(BUS_PREF) !== '0'; } catch (e) { return true; } })(),
    index: null, idxLoading: false, tiles: {}, layer: null, shown: '', stops: [] };
  function initBusOverlay() {
    var map = st.map;
    if (!map || bus.inited) return;
    bus.inited = true;
    map.createPane('outdBusPane');
    map.getPane('outdBusPane').style.zIndex = 394; // 지하철역(395) 바로 아래
    map.getPane('outdBusPane').style.pointerEvents = 'none';
    map.on('zoomend moveend', refreshBus);
    syncBusBtn();
    loadBusIndex(); // 데이터(타일 목록)가 있을 때만 버스 버튼 표시
  }
  function loadBusIndex() {
    if (bus.index || bus.idxLoading) return;
    bus.idxLoading = true;
    fetch('assets/data/kr-bus/index.json?v=' + BUS_DATA_V).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      bus.idxLoading = false;
      if (!d || !Array.isArray(d.t)) return;
      bus.index = { cell: d.cell || 0.1, set: {} };
      d.t.forEach(function (k) { bus.index.set[k] = 1; });
      var btn = $('outdBusBtn');
      if (btn) btn.style.display = '';
      refreshBus();
    }).catch(function () { bus.idxLoading = false; });
  }
  var busRefT = 0;
  function scheduleBusRefresh() {
    clearTimeout(busRefT);
    busRefT = setTimeout(function () { busRefT = 0; bus.shown = ''; bus.built = null; refreshBus(); }, 120);
  }
  function loadBusTile(k) {
    if (bus.tiles[k]) return;
    bus.tiles[k] = 'loading';
    fetch('assets/data/kr-bus/' + k + '.json?v=' + BUS_DATA_V).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      bus.tiles[k] = d && Array.isArray(d.s) ? d : { r: [], s: [] };
      scheduleBusRefresh(); // 타일 여러 개가 연달아 도착해도 120ms 안에 한 번만 다시 그림(2026-11-11 발열)
    }).catch(function () { delete bus.tiles[k]; });
  }
  function refreshBus() {
    var map = st.map, L = window.L;
    if (!map) return;
    var z = map.getZoom();
    if (!(bus.on && z >= BUS_MIN_ZOOM)) {
      if (bus.layer && map.hasLayer(bus.layer)) map.removeLayer(bus.layer);
      bus.shown = ''; bus.built = null;
      return;
    }
    if (!bus.index) { loadBusIndex(); return; }
    /*
     * 2026-11-11 발열: 예전엔 화면 영역을 약 100m 단위로 반올림한 키가 바뀔 때마다 정류장 마커를 전부 다시 만들었다(따라가기 중 거의 매번).
     * → 마지막으로 그린 영역이 지금 화면(+15% 여유)을 아직 덮고 있고 줌·이름 표시가 같으며 타일 로딩 대기가 없으면 그대로 둔다.
     */
    var vbB = map.getBounds();
    var zrB = Math.round(z), allNamesB = z >= BUS_LABEL_ZOOM;
    if (bus.built && bus.built.z === zrB && bus.built.nm === allNamesB && bus.layer && map.hasLayer(bus.layer) && bus.built.b.contains(vbB.pad(0.15))) return;
    var b = vbB.pad(0.4);
    var cell = bus.index.cell;
    var keys = [];
    for (var i = Math.floor(b.getSouth() / cell); i <= Math.floor(b.getNorth() / cell); i++) {
      for (var j = Math.floor(b.getWest() / cell); j <= Math.floor(b.getEast() / cell); j++) {
        var k = i + '_' + j;
        if (bus.index.set[k]) keys.push(k);
      }
    }
    var pending = false;
    keys.forEach(function (k) { if (!bus.tiles[k]) loadBusTile(k); if (bus.tiles[k] === 'loading') pending = true; });
    var allNames = z >= BUS_LABEL_ZOOM;
    bus.shown = zrB + '|' + (pending ? 'p' : '');
    if (bus.layer) map.removeLayer(bus.layer);
    bus.layer = L.layerGroup();
    bus.stops = [];
    keys.forEach(function (k) {
      var t = bus.tiles[k];
      if (!t || t === 'loading') return;
      t.s.forEach(function (s2) {
        if (!b.contains([s2[0], s2[1]])) return;
        var bi = bus.stops.length;
        // 타일 노선 목록: [노선번호, [노선(방향)별 정류장 목록 id…]]
        var rents = (s2[3] || []).map(function (ri) { return t.r[ri]; }).filter(Boolean);
        var rts = rents.map(function (x) { return typeof x === 'string' ? x : x[0]; });
        var rids = rents.map(function (x) { return typeof x === 'string' ? [] : (x[1] || []); });
        bus.stops.push({ p: [s2[0], s2[1]], n: s2[2] || '', r: rts, rid: rids, inf: s2[4] === 1 });
        L.marker([s2[0], s2[1]], {
          pane: 'outdBusPane', interactive: false, keyboard: false,
          // 노선번호 없는 정류장은 연한 파랑
          icon: L.divIcon({ className: 'outd-busst' + (rts.length ? '' : ' outd-busst--none'), iconSize: [0, 0],
            html: '<span class="outd-subst__in outd-busst__in"><i data-bus-st="' + bi + '">' + BUS_SVG + '</i>' +
              (allNames && s2[2] ? '<b>' + escHtml(s2[2]) + '</b>' : '') + '</span>' })
        }).addTo(bus.layer);
      });
    });
    bus.layer.addTo(map);
    bus.built = pending ? null : { z: zrB, nm: allNamesB, b: b }; // 타일 로딩 중이면 미완성이라 완료 때 다시 그림
    applyFavPinUnrotate(true);
  }
  /** 탭한 지점 근처(반경 28px)의 버스 정류장 → { idx, d2 } */
  function busStopAt(x, y) {
    if (!bus.layer || !st.map || !st.map.hasLayer(bus.layer)) return null;
    var R2 = 28 * 28, best = null;
    var icons = document.querySelectorAll('#outdMap [data-bus-st]');
    for (var i = 0; i < icons.length; i++) {
      var r = icons[i].getBoundingClientRect();
      if (!r.width) continue;
      var dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2), d = dx * dx + dy * dy;
      if (d <= R2 && (!best || d < best.d2)) best = { idx: Number(icons[i].getAttribute('data-bus-st')), d2: d };
    }
    return best;
  }
  function openBusPopup(idx) {
    var s2 = bus.stops[idx];
    if (!s2) return;
    var el = $('outdBusPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdBusPop';
      el.className = 'outd-favpop outd-light';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (Date.now() - (el.__openedAt || 0) < 450) { e.preventDefault(); e.stopPropagation(); return; }
        if (t === el || t.closest('[data-pop-close]')) { el.style.display = 'none'; return; }
        var rtBtn = t.closest('[data-bus-rt]');
        if (rtBtn) {
          var k = Number(rtBtn.getAttribute('data-bus-rt'));
          openBusRoutePopup(el.__stop.r[k], el.__stop.rid[k], el.__stop, { fromStop: true });
          return;
        }
        var modeBtn = t.closest('[data-pop-mode]');
        if (modeBtn) {
          if (modeBtn.classList.contains('is-disabled')) return;
          el.__mode = modeBtn.getAttribute('data-pop-mode');
          Array.prototype.forEach.call(el.querySelectorAll('[data-pop-mode]'), function (b2) {
            var on = b2.getAttribute('data-pop-mode') === el.__mode;
            b2.classList.toggle('is-on', on);
            b2.setAttribute('aria-checked', on ? 'true' : 'false');
          });
          return;
        }
        if (t.closest('[data-pop-go]')) {
          var cur = el.__stop;
          if (!cur) return;
          if (el.__mode) { travelMode = el.__mode; travelModeUserSet = true; renderTravelModes(); }
          el.style.display = 'none';
          var favSh = $('outdFavSheet');
          if (favSh) favSh.style.display = 'none';
          unlockAudio();
          window.openOutdoorRouteSearch({ noFocus: true });
          chooseDestination({ name: (cur.n || '버스 정류장') + ' 정류장', lat: cur.p[0], lng: cur.p[1], sub: cur.r.length ? cur.r.join(', ') + '번' : '버스 정류장' });
        }
      });
    }
    el.__stop = s2;
    var it = { lat: s2.p[0], lng: s2.p[1] };
    var rows = [];
    var dist = favDistText(it);
    if (dist) rows.push(['거리', '내 위치에서 ' + dist]);
    var chips = s2.r.length
      ? s2.r.map(function (r, k) {
        var has = s2.rid && s2.rid[k] && s2.rid[k].length;
        return has
          ? '<button type="button" class="outd-subpop__line outd-buspop__line is-tap" data-bus-rt="' + k + '">' + escHtml(r) + '</button>'
          : '<span class="outd-subpop__line outd-buspop__line">' + escHtml(r) + '</span>';
      }).join('')
      : '<span class="outd-buspop__none">노선 정보 없음</span>';
    el.innerHTML =
      '<div class="outd-favpop__card" role="dialog" aria-modal="true">' +
      '<div class="outd-favpop__head"><span class="outd-subpop__icon outd-buspop__icon">' + BUS_SVG + '</span>' +
      '<div class="outd-favpop__title"><div class="outd-favpop__namerow"><b>' + escHtml(s2.n || '버스 정류장') + '</b></div>' +
      '<span>버스 정류장' + (s2.r.length ? ' · ' + s2.r.length + '개 노선' + (s2.inf ? '(추정)' : '') : '') + '</span></div>' +
      '<button type="button" class="coachm-picker__close" data-pop-close aria-label="닫기">✕</button></div>' +
      '<div class="outd-subpop__lines outd-buspop__lines">' + chips + '</div>' +
      (s2.inf && s2.r.length ? '<p class="outd-buspop__inf">주변 버스 노선 경로로 추정한 노선번호입니다.</p>' : '') +
      (rows.length ? '<dl class="outd-favpop__rows">' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + escHtml(r[1]) + '</dd></div>'; }).join('') + '</dl>' : '') +
      '<div class="outd-favpop__likerow"><span></span>' + favPopModesHtml(it, el) + '</div>' +
      '<div class="outd-favpop__btns"><button type="button" class="outd-fav__cancel" data-pop-close>닫기</button>' +
      '<button type="button" class="outd-fav__save" data-pop-go>목적지로 안내</button></div>' +
      '</div>';
    el.classList.remove('is-bottom');
    el.__openedAt = Date.now();
    el.style.display = 'flex';
  }
  /** 2026-11-03 노선번호 탭 → 그 노선의 정류장 목록(운행 순서, 방향별 탭, 지금 정류장 강조) */
  /* 2026-11-07: 버스 데이터 큰 JSON(search·graph·routes 묶음)은 .json.gz 로 올려 배포 크기를 줄임.
   * 받은 바이트가 gzip(1f 8b)이면 DecompressionStream 으로 풀고, 이미 풀려서 왔거나 일반 JSON 이면 그대로 파싱(서버가 Content-Encoding 으로 풀어 보내는 경우 대비). */
  function fetchGzJson(url) {
    return fetch(url).then(function (r) { return r.ok ? r.arrayBuffer() : null; }).then(function (buf) {
      if (!buf) return null;
      var u = new Uint8Array(buf);
      if (u.length > 2 && u[0] === 0x1f && u[1] === 0x8b) {
        if (typeof DecompressionStream !== 'function') return null; // 아주 오래된 브라우저(iOS 16.3 이하 등)는 지원 안 함
        var ds = new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip')));
        return ds.json();
      }
      return JSON.parse(new TextDecoder().decode(u));
    }).catch(function () { return null; });
  }
  var busRouteCache = {};
  /* 2026-11-07: 노선 3만 7천 개를 낱개로 두면 Pages 배포가 시간 초과로 실패해 800개 묶음(routes/b{k}.json)으로 합침.
   * 묶음 번호 = 노선 id 의 FNV-1a 32비트 해시 % 800 (scripts/pack-kr-bus-routes.mjs 와 같아야 함). 받은 묶음은 통째로 캐시. */
  var BUS_BUNDLES = 800;
  function busBundleOf(id) {
    var h = 0x811c9dc5;
    for (var i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h % BUS_BUNDLES;
  }
  var busBundlePending = {};
  function loadBusRoute(id) {
    id = String(id);
    if (busRouteCache[id]) return Promise.resolve(busRouteCache[id]);
    var b = busBundleOf(id);
    var p = busBundlePending[b] || (busBundlePending[b] = fetchGzJson('assets/data/kr-bus/routes/b' + b + '.json.gz?v=' + BUS_DATA_V)
      .then(function (d) { if (d) for (var k in d) busRouteCache[k] = d[k]; else delete busBundlePending[b]; return d; })
      .catch(function () { delete busBundlePending[b]; return null; }));
    return p.then(function () { return busRouteCache[id] || null; });
  }
  /* ---------- 노선도 실시간 위치 (2026-11-03) ----------
   * 팝업이 열려 있는 동안 20초마다 Edge Function transit-live 호출(서버가 노선별 20초 저장·공유, 키는 서버에만).
   * 버스: TAGO(전국·경기)·서울 버스위치 → 정류장 원본 id 로 노선 목록에 🚌 표시 / 지하철: 서울 실시간 열차 위치 → 역 이름으로 🚇 표시 */
  var LIVE_URL = 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/transit-live';
  function liveEnsure(el, params, render) {
    var key = JSON.stringify(params);
    if (el.__liveKey === key && el.__liveTimer) return;
    liveStop(el);
    el.__liveKey = key;
    if (!el.__live || el.__live.key !== key) el.__live = { key: key, data: null };
    // 2026-11-04 절전: 팝업을 열어 둔 채 LIVE_IDLE_MS 동안 조작이 없으면 조회를 멈추고, 다시 터치하면 바로 조회(키 사용량 보호)
    el.__lastAct = Date.now();
    liveBindActivity(el);
    var tick = function () {
      if (el.style.display === 'none' || el.__liveKey !== key) { if (el.__liveKey === key) liveStop(el); return; }
      if (Date.now() - (el.__lastAct || 0) > LIVE_IDLE_MS) { liveSleep(el, params, render); return; }
      if (document.hidden) return; // 화면이 가려진 동안은 요청·그리기 생략(발열·데이터 절약)
      fetch(LIVE_URL + '?' + new URLSearchParams(params).toString(), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
        if (el.__liveKey !== key || el.style.display === 'none') return;
        // 열차·차량 목록이 지난번과 같으면 목록을 다시 그리지 않고 기준 시각 글자만 갱신(전체 다시 그리기가 발열 요인)
        var sig = j && j.ok ? JSON.stringify(j.items) : null;
        var same = sig && el.__liveSig === sig && el.__live && el.__live.data && el.__live.data.ok;
        el.__liveSig = sig;
        el.__live = { key: key, data: j };
        if (same) {
          var lb = el.querySelector('.outd-busrt__live');
          if (lb) {
            var tt = new Date(j.at || Date.now());
            var ts = ('0' + tt.getHours()).slice(-2) + ':' + ('0' + tt.getMinutes()).slice(-2) + ':' + ('0' + tt.getSeconds()).slice(-2);
            var lt = lb.querySelector('.outd-busrt__lt');
            if (lt) lt.textContent = ts;
          }
          return;
        }
        render(el, true);
      }).catch(function () {
        if (el.__liveKey !== key) return;
        el.__live = { key: key, data: { ok: false, error: '네트워크 오류' } };
        render(el, true);
      });
    };
    tick();
    el.__liveTimer = setInterval(tick, params && params.type === 'subway' ? 10000 : 20000); // 지하철 10초: 서버는 20초 캐시라 제공 기관 호출은 그대로, 새 기록이 오면 최대 10초 안에 반영
  }
  var LIVE_IDLE_MS = 120000; // 2분 무조작 → 실시간 조회 절전
  function liveBindActivity(el) {
    if (el.__actBound) return;
    el.__actBound = true;
    var act = function () {
      el.__lastAct = Date.now();
      var sl = el.__liveSleep;
      if (sl) { // 절전 중 터치 → 즉시 다시 조회
        el.__liveSleep = null;
        liveEnsure(el, sl.params, sl.render);
      }
    };
    ['pointerdown', 'touchstart', 'wheel', 'keydown'].forEach(function (ev) { el.addEventListener(ev, act, { passive: true, capture: true }); });
    el.addEventListener('scroll', function () { el.__lastAct = Date.now(); }, { passive: true, capture: true });
  }
  function liveSleep(el, params, render) {
    liveStop(el);
    if (el.__trTimer) { clearInterval(el.__trTimer); el.__trTimer = null; }
    el.__liveSleep = { params: params, render: render };
    var lb = el.querySelector('.outd-busrt__live');
    if (lb) { lb.className = 'outd-busrt__live is-off'; lb.textContent = '💤 절전 모드 — 화면을 터치하면 실시간 위치를 다시 조회합니다'; }
  }
  function liveStop(el) {
    el.__liveSleep = null;
    if (el.__liveTimer) clearInterval(el.__liveTimer);
    el.__liveTimer = null;
    el.__liveKey = null;
  }
  /* 버스 잔여좌석·혼잡도 표시(2026-11-09) — 버스 한 대 → {k, v}
   * 경기(GBIS, 태그리스 차량) seat = 정확한 잔여좌석(s)
   * 서울 도착정보 재차 구분(ldd, 샘플 369대로 확인): 1 = 빈자리 수(광역·정확) · 2 = 재차 인원(일반 시내 → 좌석 표본 − 재차 인원 = 약 N석) · 4 = 혼잡도 단계(3 여유·4 보통·5 혼잡·6 매우혼잡 → 어림 잔여좌석, BUS_CROWD) · 0 = 정보 없음
   * 서울 광역 위치정보 congetion ≥ 7 = 빈자리 수(도착정보가 없을 때 대체) */
  var BUS_SEATS = { '0': 29, '1': 25, '2': 33 }; // 서울 시내버스 좌석 표본: 일반 29 · 저상 25 · 굴절 33
  /* 혼잡도 단계 → 대략적인 잔여좌석(서울시 단계 정의: 여유 = 앉아서 갈 수 있음, 보통 = 좌석이 거의 참, 혼잡 = 입석 승객 있음, 매우혼잡 = 입석도 가득). 공식 좌석 수치는 없어 어림값 */
  var BUS_CROWD = { 3: '1석 이상 · 여유', 4: '1석 내외 · 보통', 5: '0석 · 혼잡', 6: '0석 · 매우혼잡' };
  function busSeatInfo(b) {
    if (b.seat != null) return { k: 's', v: String(b.seat) };
    if (b.ld != null && b.ld >= 0 && b.ldd) {
      if (b.ldd === '1') return { k: 's', v: String(b.ld) };
      if (b.ldd === '2') return { k: 's', v: '약 ' + Math.max(0, (BUS_SEATS[b.bt] || 29) - b.ld) };
      if (b.ldd === '4' && BUS_CROWD[b.ld]) return { k: 's', v: BUS_CROWD[b.ld] };
    }
    if (b.cg != null && b.cg > 6 && b.cg <= 60) return { k: 's', v: String(b.cg) };
    if (b.cg != null && BUS_CROWD[b.cg] && b.ld == null) return { k: 's', v: BUS_CROWD[b.cg] };
    return null;
  }
  /** 정류장 한 곳의 버스들 → '(잔여좌석 : 5, 12 · 혼잡도 : 여유)' */
  function busSeatLabel(list) {
    var s = list.filter(function (x) { return x.k === 's'; }).map(function (x) { return x.v; });
    var c = list.filter(function (x) { return x.k === 'c'; }).map(function (x) { return x.v; });
    var parts = [];
    if (s.length) parts.push('잔여좌석 : ' + s.join(', '));
    if (c.length) parts.push('혼잡도 : ' + c.join(', '));
    return parts.length ? '(' + parts.join(' · ') + ')' : '';
  }
  function liveStatusHtml(el, unit, n, note) {
    var d = el.__live && el.__live.data;
    if (!d) return '<p class="outd-busrt__live is-wait">실시간 위치 불러오는 중…</p>';
    if (!d.ok) return '<p class="outd-busrt__live is-off">실시간 위치를 불러올 수 없습니다' + (/503|HTTP 5/.test(d.error || '') ? '(제공 기관 서버 점검 중)' : '') + '</p>';
    var t = new Date(d.at || Date.now());
    return '<p class="outd-busrt__live"><i></i><span>실시간 ' + n + unit + ' 운행 중 · <span class="outd-busrt__lt">' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2) + '</span> 기준</span>' + (note ? '<b class="outd-busrt__nosr">' + note + '</b>' : '') + '</p>';
  }
  function keepListScroll(el, fn) {
    var lst = el.querySelector('.outd-busrt__list');
    var top = lst ? lst.scrollTop : null;
    fn();
    var l2 = el.querySelector('.outd-busrt__list');
    if (l2 && top != null) l2.scrollTop = top;
  }
  /* ---------- 도착 알림 (2026-12-07) ----------
   * 실시간 열차·버스 배지를 누르면 내릴 역·정류장을 골라 알림을 건다.
   * 팝업을 닫아도, 2분 무조작 절전이어도, 화면이 가려져도 이 모듈이 따로 조회하고(화면 꺼짐 방지 Wake Lock 유지),
   * 도착하면 큰 소리 반복 알람 + 음성 + 진동 + 전체 화면 안내. 소리 설정이 '끔'이어도 도착 알람은 울린다.
   * shortcut: 웹 한계 — 화면을 잠그거나 앱을 내리면 OS 가 타이머·소리를 멈출 수 있고(Wake Lock 은 화면이 켜진 동안만), 새로고침하면 알림이 사라진다. 앱(백그라운드 위치) 연동은 별도. */
  var arr = { w: null, timer: null, lock: null, ring: null, boxT: null };
  function arrSubNm(names, x) { // 실시간 응답의 역 이름 → 노선 목록의 역 이름(nmS 와 같은 규칙)
    var z = subLiveName(x).replace(/지선$/, ''); z = SUB_ALIAS[z] || z;
    if (names.indexOf(z) < 0) { var pm = /\(([^)]*)\)/.exec(String(x)); if (pm) { var z2 = subLiveName(pm[1]); if (names.indexOf(z2) >= 0) return z2; } }
    return z;
  }
  function arrStn(n) { return /역$/.test(n) ? n : n + '역'; }
  function arrSheet(spec) {
    var el = $('outdArrSheet');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdArrSheet';
      el.className = 'outd-favpop outd-light outd-busrt';
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (t === el || t.closest('[data-arr-x]')) { el.style.display = 'none'; return; }
        var sp = t.closest('[data-arr-stop]');
        if (sp) {
          el.__si = Number(sp.getAttribute('data-arr-stop'));
          Array.prototype.forEach.call(el.querySelectorAll('[data-arr-stop]'), function (b) { b.classList.toggle('is-on', b === sp); });
          el.querySelector('[data-arr-go]').disabled = false;
          return;
        }
        if (t.closest('[data-arr-go]') && el.__spec && el.__si != null) {
          var w = el.__spec.make(el.__vi, el.__si);
          el.style.display = 'none';
          if (w) arrStart(w);
        }
      });
    }
    $(SCREEN_ID).appendChild(el); // 열려 있는 노선 팝업보다 항상 위(나중에 그려진 것이 위)
    el.__spec = spec; el.__vi = 0; el.__si = null;
    var draw = function () {
      var stops = spec.stops(el.__vi);
      el.__si = null;
      el.querySelector('.outd-arr__list').innerHTML = stops.map(function (x, i) {
        return '<button type="button" class="outd-arr__stop" data-arr-stop="' + i + '"><span>' + escHtml(x.name) + '</span>' + (x.note ? '<small>' + escHtml(x.note) + '</small>' : '') + '</button>';
      }).join('') || '<p class="outd-arr__none">이 방향에는 내릴 곳이 더 없습니다.</p>';
      el.querySelector('[data-arr-go]').disabled = true;
    };
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card outd-arr__card" role="dialog" aria-modal="true">' +
      '<div class="outd-busrt__head"><div class="outd-busrt__ttl"><b>🔔 도착 알림</b><span>' + escHtml(spec.sub) + '</span></div>' +
      '<button type="button" class="coachm-picker__close" data-arr-x aria-label="닫기">✕</button></div>' +
      (spec.vehs.length > 1 ? '<select class="outd-arr__veh" data-arr-veh>' + spec.vehs.map(function (v, i) { return '<option value="' + i + '">' + escHtml(v) + '</option>'; }).join('') + '</select>' : '') +
      '<p class="outd-arr__lbl">내릴 곳을 고르세요</p><div class="outd-arr__list"></div>' +
      '<button type="button" class="outd-arr__go" data-arr-go disabled>알림 시작</button>' +
      '<p class="outd-arr__tip">알림을 켜면 화면이 꺼지지 않게 유지되고, 도착하면 큰 소리로 알려 드려요.</p></div>';
    var sel = el.querySelector('[data-arr-veh]');
    if (sel) sel.addEventListener('change', function () { el.__vi = Number(sel.value); draw(); });
    draw();
    el.style.display = 'flex';
  }
  function arrFromSub(el, vb) {
    var ids = String(vb.getAttribute('data-k') || '').split(',');
    var seq = el.__seqs && el.__seqs[Math.min(el.__dir, el.__seqs.length - 1)];
    var S = sub.data && sub.data.stations, ln = sub.data && sub.data.lines[el.__li];
    var raw = el.__live && el.__live.data && el.__live.data.ok ? el.__live.data.items : [];
    // 실제 열차번호가 있는 열차만(추정 위치 열차는 번호가 없어 따라갈 수 없음)
    var trains = (el.__trains || []).filter(function (t) { return ids.indexOf(t.id) >= 0 && raw.some(function (x) { return String(x.no || '') === t.id; }); });
    if (!seq || !S || !ln) return;
    if (!trains.length) { arrBox('알림을 걸 수 없어요', '위치가 추정된 열차라 번호를 알 수 없습니다. 다른 열차를 눌러 주세요.', 'info'); return; }
    var names = el.__names.slice(), n = seq.length, loop = !!el.__loop;
    arrSheet({
      sub: ln.n + ' · 열차를 타고 내릴 역을 고르세요',
      vehs: trains.map(function (t) { return t.to + '행' + (t.ex ? ' 급행' : '') + ' · 지금 ' + arrStn(t.stn); }),
      stops: function (vi) {
        var t = trains[vi], step = t.down ? 1 : -1, out = [];
        for (var q = 1; q < n; q++) {
          var k = t.k + step * q;
          if (loop) k = ((k % n) + n) % n; else if (k < 0 || k >= n) break;
          out.push({ name: arrStn(S[seq[k]].n), note: q + '정거장', k: k });
        }
        return out;
      },
      make: function (vi, si) {
        var t = trains[vi], x = this.stops(vi)[si];
        return x ? { kind: 'sub', params: { type: 'subway', line: ln.n }, no: t.id, names: names, n: n, loop: loop, step: t.down ? 1 : -1, destK: x.k, destName: x.name, label: ln.n + ' ' + t.to + '행' } : null;
      }
    });
  }
  function arrFromBus(el, vb) {
    var routes = el.__routes || [], d = routes[Math.min(el.__dir, routes.length - 1)];
    var i0 = Number(vb.getAttribute('data-i')), plates = String(vb.getAttribute('data-v') || '').split('|').filter(Boolean);
    if (!d || !d.lv || !d.lv.i || !plates.length || !(i0 >= 0)) return;
    if (i0 >= d.s.length - 1) { arrBox('종점이에요', '이 버스는 종점에 있어 도착 알림을 걸 곳이 없습니다.', 'info'); return; }
    arrSheet({
      sub: el.__ref + '번 · 버스를 타고 내릴 정류장을 고르세요',
      vehs: plates.length > 1 ? plates.map(function (p) { return '차량 ' + p; }) : [],
      stops: function () { return d.s.slice(i0 + 1).map(function (x, q) { return { name: x[0], note: (q + 1) + '정류장', i: i0 + 1 + q }; }); },
      make: function (vi, si) {
        var x = this.stops(vi)[si];
        return x ? { kind: 'bus', params: busLiveParams(d), plate: plates[vi], ids: d.lv.i.slice(), destIdx: x.i, destName: x.name, label: el.__ref + '번' } : null;
      }
    });
  }
  /** 앱(2026-12-07 이후 빌드)이면 조회·판정·알람을 앱 네이티브에 맡김 — 화면이 잠겨도 동작(Android 포그라운드 서비스 / iOS 백그라운드 위치+오디오) */
  function arrNative() {
    try { if (window.AndroidBridge && typeof window.AndroidBridge.hasTransitAlarm === 'function' && window.AndroidBridge.hasTransitAlarm()) return 'a'; } catch (e) {}
    if (window.StelvioTransitAlarmIOS && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) return 'i';
    return null;
  }
  function arrNativeSend(o) {
    var nv = arrNative();
    try {
      if (nv === 'a') { if (o.cmd === 'start') return !!window.AndroidBridge.startTransitAlarm(JSON.stringify(o)); window.AndroidBridge.stopTransitAlarm(); return true; }
      if (nv === 'i') { window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({ type: 'STELVIO_TRANSIT_ALARM' }, o))); return true; }
    } catch (e) {}
    return false;
  }
  /** 앱 네이티브가 보내는 상태 {state:'wait'|'near'|'arrived'|'lost'|'stopped'|'noloc', left, id} */
  window.stelvioTransitAlarmState = function (o) {
    var w = arr.w;
    if (!o || !w || !w.native || (o.id && o.id !== w.id)) return;
    if (o.left != null) w.left = o.left;
    w.fail = o.fail || 0;
    if (o.state === 'near' && !w.near) { w.near = true; arrBox('🔔 곧 도착해요', w.destName + '에 곧 도착합니다. 내릴 준비를 하세요.', 'info'); }
    else if (o.state === 'arrived' && !w.rang) { w.rang = true; if (st.saver) exitSaver(); arrBox('🔔 ' + w.destName + ' 도착!', w.label + '이(가) 도착했습니다.', 'ring'); }
    else if (o.state === 'lost') { arrStop(true); arrBox('알림을 해제했어요', w.label + ' 위치를 3분 넘게 찾지 못했습니다. 운행이 끝났거나 조회가 끊겼을 수 있어요.', 'info'); return; }
    else if (o.state === 'stopped') { arrStop(true); return; }
    else if (o.state === 'noloc') arrBox('위치 권한을 허용해 주세요', '위치 권한이 꺼져 있으면 화면을 잠갔을 때 알림이 멈출 수 있어요. 설정 > STELVIO > 위치에서 허용해 주세요.', 'info');
    arrChip();
  };
  function arrStart(w) {
    arrStop();
    arr.w = w; w.miss = 0; w.near = false; w.fail = 0; w.lastSteps = null; w.left = null;
    w.id = String(Date.now());
    if (arrNative()) {
      var ok = arrNativeSend({
        cmd: 'start', id: w.id, kind: w.kind, url: LIVE_URL + '?' + new URLSearchParams(w.params).toString(), every: w.kind === 'sub' ? 10 : 15,
        no: w.no, names: w.names, n: w.n, loop: w.loop, step: w.step, destK: w.destK, alias: SUB_ALIAS,
        plate: w.plate, ids: (w.ids || []).map(String), destIdx: w.destIdx, destName: w.destName, label: w.label
      });
      if (ok) { w.native = true; arrChip(); return; }
      arrBox('화면을 켜 두세요', '위치 권한이 없어 잠금 화면 알림을 쓸 수 없습니다. 화면이 켜져 있는 동안만 알려 드려요.', 'info');
    }
    unlockAudio();
    arrAudioUnlock();
    arrKeepAlive(true);
    clearTimeout(releaseAudioSoon.t); // 알람이 울릴 때까지 오디오를 깨워 둠(iOS 는 터치 없이 깨우지 못함)
    try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (e) {}
    arrLock();
    arr.timer = setInterval(arrTick, w.kind === 'sub' ? 10000 : 15000); // 서버가 20초 캐시 → 제공 기관 호출은 늘지 않음
    arrTick();
    arrChip();
  }
  function arrStop(fromNative) {
    if (arr.w && arr.w.native && fromNative !== true) arrNativeSend({ cmd: 'stop' });
    if (arr.timer) clearInterval(arr.timer);
    if (arr.ring) clearInterval(arr.ring);
    clearTimeout(arr.boxT);
    arr.timer = arr.ring = null;
    arr.w = null;
    try { if (arr.lock) arr.lock.release(); } catch (e) {}
    arr.lock = null;
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) {}
    try { if (arr.audio) arr.audio.pause(); } catch (e) {}
    arrKeepAlive(false);
    var b = document.getElementById('outdArrBox'); if (b) b.remove();
    arrChip();
    releaseAudioSoon(1000);
  }
  function arrLock() {
    try {
      if (!navigator.wakeLock || arr.lock) return;
      navigator.wakeLock.request('screen').then(function (l) {
        arr.lock = l;
        l.addEventListener('release', function () { if (arr.lock === l) arr.lock = null; });
      }).catch(function () {});
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () { // 화면이 다시 보이면 Wake Lock 복구 + 놓친 구간 즉시 확인
    if (document.hidden || !arr.w) return;
    if (arr.w.native) { // 앱: 화면이 꺼진 사이의 상태를 다시 받아 옴(Android)
      try { if (arrNative() === 'a') window.stelvioTransitAlarmState(JSON.parse(window.AndroidBridge.transitAlarmState())); } catch (e) {}
      return;
    }
    arrLock();
    if (arr.timer) arrTick();
  });
  function arrTick() {
    var w = arr.w;
    if (!w || w.busy) return;
    w.busy = true;
    fetch(LIVE_URL + '?' + new URLSearchParams(w.params).toString(), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      if (arr.w !== w) return;
      if (!j || !j.ok) { w.fail++; return; }
      w.fail = 0;
      arrApply(w, w.kind === 'sub' ? arrEvalSub(w, j.items || []) : arrEvalBus(w, j.items || []));
    }).catch(function () { if (arr.w === w) w.fail++; }).then(function () { w.busy = false; if (arr.w === w) arrChip(); });
  }
  /** 차량이 목록에서 사라졌을 때: 곧 도착 단계였다면 종점·도착으로 보고, 아니면 3분 뒤 추적 종료 */
  function arrMissing(w) {
    w.miss++;
    if (w.miss * (w.kind === 'sub' ? 10 : 15) < 180) return 'wait';
    return w.near ? 'arrived' : 'lost';
  }
  function arrEvalSub(w, items) {
    var it = null;
    items.forEach(function (x) { if (String(x.no || '') === w.no) it = x; });
    if (!it) return arrMissing(w);
    var k = w.names.indexOf(arrSubNm(w.names, it.st));
    if (k < 0) return arrMissing(w);
    w.miss = 0;
    var d = (w.destK - k) * w.step;
    var steps = w.loop ? ((d % w.n) + w.n) % w.n : d;
    var s = String(it.s);
    var wrapped = w.loop && w.lastSteps != null && w.lastSteps <= 2 && steps > w.n / 2; // 폴링 사이에 역을 지나친 경우
    w.lastSteps = steps; w.left = steps; w.at = it.st;
    if (steps < 0 || wrapped || (steps === 0 && s !== '3')) return 'arrived'; // 도착역 진입·도착(·이미 출발)
    if ((steps === 1 && s === '2') || (steps === 0 && s === '3')) return 'near'; // 전 역 출발 / 도착역 접근
    return 'wait';
  }
  function arrEvalBus(w, items) {
    var idx = -1;
    items.forEach(function (x) { if (x.v === w.plate) { var q = w.ids.indexOf(x.id); if (q >= 0) idx = q; } });
    if (idx < 0) return arrMissing(w);
    w.miss = 0; w.left = w.destIdx - idx;
    if (idx >= w.destIdx) return 'arrived';
    return idx === w.destIdx - 1 ? 'near' : 'wait';
  }
  function arrApply(w, r) {
    if (r === 'near' && !w.near) {
      w.near = true;
      arrBeep(1); arrSpeak('잠시 후 ' + w.destName + ' 도착입니다');
      try { if (navigator.vibrate) navigator.vibrate([300, 120, 300]); } catch (e) {}
      arrBox('🔔 곧 도착해요', w.destName + '에 곧 도착합니다. 내릴 준비를 하세요.', 'info');
    } else if (r === 'arrived') arrRing(w);
    else if (r === 'lost') {
      arrStop();
      arrBox('알림을 해제했어요', w.label + ' 위치를 3분 넘게 찾지 못했습니다. 운행이 끝났거나 조회가 끊겼을 수 있어요.', 'info');
    }
  }
  function arrRing(w) {
    if (arr.timer) clearInterval(arr.timer);
    arr.timer = null;
    if (st.saver) exitSaver(); // 배터리 절약 검정 화면이면 풀어서 안내가 보이게
    arrLock();
    var n = 0;
    var go = function () {
      arrBeep(2);
      try { if (navigator.vibrate) navigator.vibrate([500, 150, 500, 150, 500]); } catch (e) {}
      if (n % 3 === 0) arrSpeak(w.destName + ' 도착입니다. 내리세요');
      if (++n > 40) arrStop(); // 약 90초 뒤 자동 종료
    };
    go();
    arr.ring = setInterval(go, 2200);
    arrBox('🔔 ' + w.destName + ' 도착!', w.label + '이(가) 도착했습니다.', 'ring');
    try {
      if (window.Notification && Notification.permission === 'granted') new Notification(w.destName + ' 도착!', { body: w.label + ' 도착 — 내리세요', requireInteraction: true, tag: 'outd-arr', vibrate: [500, 150, 500] });
    } catch (e) {}
    arrChip();
  }
  /** 큰 사각파 5음 알람 WAV(약 1.5초) — <audio> 로 재생(시작 터치 때 한 번 풀어 두면 터치 없이도 재생됨) */
  function arrWav() {
    var sr = 22050, seq = [988, 1319, 1760, 1319, 1760], tone = 0.2, slot = 0.3, n = Math.round(sr * seq.length * slot);
    var v = new DataView(new ArrayBuffer(44 + n * 2));
    var ws = function (o, t) { for (var i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); ws(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) {
      var t = i / sr, k = Math.floor(t / slot), l = t - k * slot, x = 0;
      if (l < tone) x = ((t * seq[k]) % 1 < 0.5 ? 1 : -1) * 0.95 * Math.min(1, l / 0.01, (tone - l) / 0.01);
      v.setInt16(44 + i * 2, Math.round(x * 32000), true);
    }
    return URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' }));
  }
  /** 화면 잠금·앱 전환 중에도 타이머·조회가 멈추지 않게: 들리지 않는(±8/32768) 사인파를 반복 재생 + 잠금 화면 미디어 표시.
   * shortcut: 다른 앱 음악은 알림 중 멈출 수 있음(playback 세션). iOS 앱(WebView)은 Info.plist UIBackgroundModes 에 audio 가 없으면 잠금 시 멈출 수 있어 새 빌드가 필요. */
  function arrKeepAlive(on) {
    try {
      if (!on) { if (arr.keep) arr.keep.pause(); if (navigator.mediaSession) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; } return; }
      if (!arr.keep) {
        var sr = 8000, n = sr, v = new DataView(new ArrayBuffer(44 + n * 2));
        var ws = function (o, t) { for (var i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
        ws(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); ws(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, n * 2, true);
        for (var i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(8 * Math.sin(2 * Math.PI * 200 * i / sr)), true);
        arr.keep = new Audio(URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' })));
        arr.keep.loop = true;
      }
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      var pr = arr.keep.play();
      if (pr && pr.catch) pr.catch(function () {});
      if (navigator.mediaSession && window.MediaMetadata) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: '도착 알림 중', artist: arr.w ? arr.w.destName + ' · ' + arr.w.label : 'STELVIO' });
        navigator.mediaSession.playbackState = 'playing';
        try { navigator.mediaSession.setActionHandler('stop', arrStop); navigator.mediaSession.setActionHandler('pause', null); } catch (e) {}
      }
    } catch (e) {}
  }
  function arrAudioUnlock() {
    try {
      if (!arr.audio) { arr.audio = new Audio(arrWav()); arr.audio.preload = 'auto'; }
      var a = arr.audio;
      a.muted = true;
      var p = a.play();
      var done = function () { a.pause(); a.currentTime = 0; a.muted = false; };
      if (p && p.then) p.then(done, function () { a.muted = false; }); else done();
    } catch (e) {}
  }
  /** 소리 설정과 무관하게 울리는 큰 알람. lv 1 = 곧 도착(짧게), 2 = 도착(길고 크게) */
  function arrBeep(lv) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {} // iOS 무음 스위치에도 울리게
    try {
      var a = arr.audio;
      if (a) {
        a.muted = false; a.volume = 1; a.currentTime = 0;
        var p = a.play();
        if (p && p.catch) p.catch(function () { arrBeepCtx(lv); });
        return;
      }
    } catch (e) {}
    arrBeepCtx(lv);
  }
  function arrBeepCtx(lv) {
    try {
      if (!audioCtx) unlockAudio();
      if (!audioCtx) return;
      mixWithOtherAudio();
      clearTimeout(releaseAudioSoon.t);
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t0 = audioCtx.currentTime + 0.03;
      var seq = lv === 2 ? [[988, 0], [1319, 0.3], [1760, 0.6], [1319, 0.9], [1760, 1.2]] : [[1319, 0], [1760, 0.3]];
      seq.forEach(function (x) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain(), a = t0 + x[1];
        o.type = 'square';
        o.frequency.setValueAtTime(x[0], a);
        g.gain.setValueAtTime(0.0001, a);
        g.gain.exponentialRampToValueAtTime(lv === 2 ? 0.8 : 0.5, a + 0.012);
        g.gain.setValueAtTime(lv === 2 ? 0.8 : 0.5, a + 0.2);
        g.gain.exponentialRampToValueAtTime(0.0001, a + 0.26);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(a); o.stop(a + 0.28);
      });
    } catch (e) {}
  }
  function arrSpeak(text) {
    try {
      var sy = window.speechSynthesis;
      if (!sy || !window.SpeechSynthesisUtterance) return;
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'ko-KR'; u.volume = 1;
      sy.speak(u);
    } catch (e) {}
  }
  /** 전체 화면 안내. kind 'ring' = 도착 알람(누르면 알림 해제), 'info' = 일반 안내(8초 뒤 자동 닫힘) */
  function arrBox(title, msg, kind) {
    var b = document.getElementById('outdArrBox');
    if (b && b.classList.contains('is-ring') && kind !== 'ring') return; // 도착 알람 위에 다른 안내를 덮지 않음
    if (!b) { b = document.createElement('div'); b.id = 'outdArrBox'; document.body.appendChild(b); }
    clearTimeout(arr.boxT);
    b.className = 'outd-arrbox' + (kind === 'ring' ? ' is-ring' : '');
    b.innerHTML = '<div class="outd-arrbox__card" role="alertdialog" aria-modal="true"><b>' + escHtml(title) + '</b><p>' + escHtml(msg) + '</p><button type="button">' + (kind === 'ring' ? '알림 끄기' : '확인') + '</button></div>';
    b.querySelector('button').onclick = function () { if (kind === 'ring') arrStop(); else b.remove(); };
    if (kind !== 'ring') arr.boxT = setTimeout(function () { b.remove(); }, 8000);
  }
  /** 알림이 걸려 있는 동안 화면 위에 떠 있는 상태 칩(✕ 로 해제) */
  function arrChip() {
    var c = document.getElementById('outdArrChip'), w = arr.w;
    if (!w) { if (c) c.remove(); return; }
    if (!c) {
      c = document.createElement('div');
      c.id = 'outdArrChip';
      c.className = 'outd-arrchip';
      c.innerHTML = '<span></span><button type="button" aria-label="도착 알림 해제">✕</button>';
      c.querySelector('button').onclick = arrStop;
      document.body.appendChild(c);
    }
    var left = w.left != null && w.left > 0 ? ' · ' + w.left + (w.kind === 'sub' ? '정거장' : '정류장') + ' 남음' : '';
    c.firstChild.textContent = '🔔 ' + w.destName + ' 도착 알림' + left + (w.fail >= 3 ? ' · 조회 지연' : '');
  }
  /** 같은 노선번호의 노선 id 전부(지금 불러온 지도 타일 기준) — 정류장은 한쪽 방향 노선만 갖고 있어 반대 방향 노선을 찾는 데 사용 */
  function busAllIdsForRef(ref) {
    var seen = {}, out = [];
    Object.keys(bus.tiles || {}).forEach(function (k) {
      var t = bus.tiles[k];
      if (!t || t === 'loading' || !Array.isArray(t.r)) return;
      t.r.forEach(function (x) {
        if (!x || typeof x === 'string' || x[0] !== ref) return;
        (x[1] || []).forEach(function (id) { if (!seen[id]) { seen[id] = 1; out.push(id); } });
      });
    });
    return out;
  }
  function openBusRoutePopup(ref, ids, stop, opts) {
    var el = $('outdBusRtPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdBusRtPop';
      el.className = 'outd-favpop outd-light outd-busrt';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        if (t === el || t.closest('[data-rt-close]')) { el.style.display = 'none'; liveStop(el); return; }
        var vbB = t.closest('.outd-busrt__veh.is-bus');
        if (vbB) { arrFromBus(el, vbB); return; }
        var tab = t.closest('[data-rt-dir]');
        if (tab) { el.__dir = Number(tab.getAttribute('data-rt-dir')); renderBusRoutePopup(el); }
      });
    }
    el.__ref = ref; el.__stop = stop; el.__routes = null; el.__dir = 0;
    var fromStop = !!(opts && opts.fromStop);
    el.__fromStop = fromStop;
    el.__fwd = null;
    // 정류장에서 연 경우: 이 정류장을 지나는 방향(파랑) + 반대 방향(회색)을 함께 볼 수 있게 같은 노선번호의 노선 id 를 합침(최대 40개)
    var ownN = (ids || []).length;
    var ownSet = {};
    (ids || []).forEach(function (x) { ownSet[x] = 1; });
    if (fromStop) {
      var union = (ids || []).slice(), have = {};
      union.forEach(function (x) { have[x] = 1; });
      busAllIdsForRef(ref).forEach(function (x) { if (!have[x] && union.length < 40) { have[x] = 1; union.push(x); } });
      ids = union;
    }
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true"><div class="outd-busrt__loading">노선 정보를 불러오는 중…</div></div>';
    el.style.display = 'flex';
    Promise.all((ids || []).map(loadBusRoute)).then(function (list) {
      if (el.__ref !== ref || el.__stop !== stop) return;
      // 합쳐서 가져온 다른 노선(반대 방향)은 이 정류장에서 1km 안을 지나는 것만 — 같은 번호의 다른 지역 노선이 섞이지 않게
      el.__routes = list.filter(function (d, i) {
        if (!(d && d.s && d.s.length)) return false;
        if (!fromStop || i < ownN) return true;
        return d.s.some(function (x) { return busStopDistM(x, stop) < 1000; });
      });
      // 지금 정류장이 들어 있는 방향을 먼저
      var near = function (d) { return d.s.some(function (x) { return busStopDistM(x, stop) < 60; }); };
      if (fromStop) {
        // 정류장에서 연 경우 '이 정류장을 지나는 방향' = 이 정류장의 노선 id 목록에 있는 노선(반대편 정류장은 같은 길 맞은편이라 거리로는 구분 불가)
        var idMap = new Map();
        list.forEach(function (d, i) { if (d) idMap.set(d, ids[i]); });
        near = function (d) { return !!ownSet[idMap.get(d)]; };
      }
      // 2026-11-10: 제주 795 처럼 한 노선번호에 운행 유형(단축·회차·가지)별 노선 id 가 10개 넘게 와도 방향 버튼은 2개(상·하행)만
      el.__routes = busMergeDirections(el.__routes, near, fromStop);
      if (fromStop) {
        // 이 정류장을 지나는 방향이 앞(파랑), 반대 방향은 뒤(회색). 정류장을 지나는 방향을 못 찾으면 첫 방향을 파랑으로
        var fw = el.__routes.map(near);
        if (!fw.some(Boolean) && fw.length) fw[0] = true;
        var ord = el.__routes.map(function (r, i) { return i; }).sort(function (a, b) { return (fw[b] ? 1 : 0) - (fw[a] ? 1 : 0) || a - b; });
        el.__routes = ord.map(function (i) { return el.__routes[i]; });
        el.__fwd = ord.map(function (i) { return !!fw[i]; });
      }
      if (!fromStop) el.__routes.sort(function (a, b) { return (near(b) ? 1 : 0) - (near(a) ? 1 : 0); });
      renderBusRoutePopup(el);
    });
  }
  /** 노선(방향) 3개 이상 → 처음→끝 정류장 진행 방위로 두 방향으로 묶고, 방향마다 대표 1개(지금 정류장이 있는 것 우선, 그다음 정류장 많은 것). 순환형(처음≈끝)은 방위가 무의미해 건드리지 않음 */
  function busMergeDirections(routes, near, force) {
    if (routes.length <= (force ? 1 : 2)) return routes;
    var brg = function (d) {
      var a = d.s[0], z = d.s[d.s.length - 1];
      var dy = z[1] - a[1], dx = (z[2] - a[2]) * Math.cos(a[1] * Math.PI / 180);
      if (Math.hypot(dy, dx) * 111000 < 400) return null; // 처음과 끝이 가까운 순환형
      return Math.atan2(dx, dy);
    };
    var ang = function (x, y) { var t = Math.abs(x - y) % (2 * Math.PI); return t > Math.PI ? 2 * Math.PI - t : t; };
    var groups = [], loops = [];
    routes.forEach(function (d) {
      var g = brg(d);
      if (g == null) { loops.push(d); return; }
      var hit = null;
      groups.forEach(function (G) { if (!hit && ang(G.ref, g) < Math.PI / 2) hit = G; });
      if (hit) hit.list.push(d); else groups.push({ ref: g, list: [d] });
    });
    if (groups.length > 2) {
      // 방위가 셋 이상으로 갈리면 가장 큰 두 묶음만 방향으로 보고 나머지는 가까운 방위 묶음에 합침
      groups.sort(function (A, B) { return B.list.length - A.list.length; });
      groups.slice(2).forEach(function (G) {
        var t = ang(groups[0].ref, G.ref) <= ang(groups[1].ref, G.ref) ? groups[0] : groups[1];
        t.list = t.list.concat(G.list);
      });
      groups = groups.slice(0, 2);
    }
    var reps = groups.map(function (G) {
      return G.list.slice().sort(function (A, B) { return ((near(B) ? 1 : 0) - (near(A) ? 1 : 0)) || (B.s.length - A.s.length); })[0];
    });
    if (!reps.length) return routes;
    return reps.concat(loops.length && reps.length < 2 ? loops.slice(0, 2 - reps.length) : []);
  }
  function busStopDistM(x, stop) {
    return Math.hypot((x[1] - stop.p[0]) * 111000, (x[2] - stop.p[1]) * 88000);
  }
  function busRouteDirLabel(d, i) {
    var m = /\(([^)]*)\)\s*$/.exec(d.t || '');
    if (m) return m[1];
    var a = d.s[0][0], b = d.s[d.s.length - 1][0];
    return a + ' → ' + b;
  }
  function busLiveParams(d) {
    return d.lv.src === 'T' ? (/^31/.test(String(d.lv.c)) ? { type: 'bus', src: 'T', rid: d.lv.rid, c: d.lv.c, rn: d.n } : { type: 'bus', src: 'T', rid: d.lv.rid, c: d.lv.c }) : { type: 'bus', src: 'S', rid: d.lv.rid };
  }
  function renderBusRoutePopup(el, fromLive) {
    if (fromLive) { keepListScroll(el, function () { renderBusRoutePopupInner(el, true); }); return; }
    renderBusRoutePopupInner(el, false);
  }
  function renderBusRoutePopupInner(el, fromLive) {
    var routes = el.__routes || [], stop = el.__stop;
    var card;
    if (!routes.length) {
      card = '<div class="outd-busrt__head"><span class="outd-busrt__no">' + escHtml(el.__ref) + '</span><b>정류장 정보 없음</b>' +
        '<button type="button" class="coachm-picker__close" data-rt-close aria-label="닫기">✕</button></div>';
    } else {
      var d = routes[Math.min(el.__dir, routes.length - 1)];
      var curIdx = -1, best = 60;
      d.s.forEach(function (x, i) { var dm = busStopDistM(x, stop); if (dm < best) { best = dm; curIdx = i; } });
      // 실시간 버스 위치: 정류장 원본 id → 노선 목록 위치
      var liveAt = {}, liveSeat = {}, liveN = 0, liveSeatN = 0;
      if (d.lv && d.lv.i) {
        liveEnsure(el, busLiveParams(d), renderBusRoutePopup); // rn = 노선번호(경기 노선 잔여좌석 조회용 — 서울 노선은 서버가 위치정보에 실어 보냄)
        var ld = el.__live && el.__live.data;
        if (ld && ld.ok) ld.items.forEach(function (b) {
          var k = d.lv.i.indexOf(b.id);
          if (k >= 0) { (liveAt[k] = liveAt[k] || []).push(b.v); var sv = busSeatInfo(b); if (sv) { (liveSeat[k] = liveSeat[k] || []).push(sv); liveSeatN++; } liveN++; }
        });
      } else liveStop(el);
      card = '<div class="outd-busrt__head"><span class="outd-busrt__no">' + escHtml(el.__ref) + '</span>' +
        '<div class="outd-busrt__ttl"><b>' + escHtml(d.s[0][0]) + ' ↔ ' + escHtml(d.s[d.s.length - 1][0]) + '</b>' +
        '<span>정류장 ' + d.s.length + '개' + (d.e ? ' · 경로로 추정한 목록' : '') + '</span></div>' +
        '<button type="button" class="coachm-picker__close" data-rt-close aria-label="닫기">✕</button></div>' +
        (routes.length > 1 ? '<div class="outd-busrt__dirs' + (el.__fromStop ? ' is-stopmode' : '') + '" role="tablist">' + routes.map(function (r, i) {
          var side = el.__fromStop ? (el.__fwd && el.__fwd[i] ? ' is-fwd' : ' is-rev') : '';
          return '<button type="button" class="outd-busrt__dir' + side + (r === d ? ' is-on' : '') + '" data-rt-dir="' + i + '" role="tab" aria-selected="' + (r === d ? 'true' : 'false') + '">' + escHtml(busRouteDirLabel(r, i)) + '</button>';
        }).join('') + '</div>' : '') +
        '<ol class="outd-busrt__list">' + d.s.map(function (x, i) {
          // 현재 정류장: 다음 정류장 쪽(아래)으로 이동 방향 화살표
          var nextArrow = i === curIdx && i < d.s.length - 1 ? '<b class="outd-busrt__arrow" aria-label="다음 정류장 ' + escHtml(d.s[i + 1][0]) + ' 방향"></b>' : '';
          // 실시간 버스: 노선 선 위 정류장 원 자리에 둥근 배지(여러 대면 숫자)
          var lv = liveAt[i] ? '<b class="outd-busrt__veh is-bus" data-i="' + i + '" data-v="' + escHtml(liveAt[i].join('|')) + '" title="' + escHtml(liveAt[i].join(', ')) + ' · 눌러서 도착 알림">🚌' + (liveAt[i].length > 1 ? '<small>' + liveAt[i].length + '</small>' : '') + '</b>' : '';
          return '<li class="' + (i === curIdx ? 'is-cur' : '') + (liveAt[i] ? ' has-veh' : '') + '"><i></i>' + lv + nextArrow + '<span>' + escHtml(x[0]) + '</span>' + (liveSeat[i] ? '<b class="outd-busrt__seat">' + escHtml(busSeatLabel(liveSeat[i])) + '</b>' : '') + (i === curIdx ? '<em>현재 정류장</em>' : '') + '</li>';
        }).join('') + '</ol>';
      if (d.lv) card = card.replace('<ol class="outd-busrt__list">', liveStatusHtml(el, '대', liveN, liveN > 0 && !liveSeatN ? '좌석 정보 미제공 노선' : '') + '<ol class="outd-busrt__list">');
    }
    card += '<p class="outd-busrt__src">노선 정보: 서울특별시 · 국토교통부(TAGO) · OpenStreetMap</p>';
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true">' + card + '</div>';
    if (fromLive) return;
    var cur = el.querySelector('.outd-busrt__list .is-cur');
    var lst = el.querySelector('.outd-busrt__list');
    if (cur && lst) lst.scrollTop = Math.max(0, lst.scrollTop + cur.getBoundingClientRect().top - lst.getBoundingClientRect().top - lst.clientHeight / 2 + cur.offsetHeight / 2);
  }
  function syncBusBtn() {
    var btn = $('outdBusBtn');
    if (btn) {
      btn.classList.toggle('is-on', !!bus.on);
      btn.setAttribute('aria-pressed', bus.on ? 'true' : 'false');
    }
  }
  /* 2026-11-05 버스 버튼 = 주변 버스 노선 목록 화면(노선 선택 → 정류장 목록). 지도의 정류장 표시는 항상 켜 둠 */
  window.toggleOutdoorBus = function (e) {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    if (!bus.on) { bus.on = true; try { localStorage.setItem(BUS_PREF, '1'); } catch (e2) {} syncBusBtn(); refreshBus(); }
    openLineListPopup('bus');
  };

  /* ---------- 진행 방향 위(헤딩업) 지도 (2026-10-20) ----------
   * 자동차 내비처럼 진행 방향이 항상 화면 위쪽. 지도를 대각선 크기 정사각형 회전판에 올려 회전(모서리 빈틈 없음).
   * 진행 방향: GPS heading(3 km/h 이상) → 없으면 최근 8m 이상 이동한 방향, 부드럽게 보정, 3° 이상 바뀔 때만 회전.
   * 내 위치는 화면 아래쪽(약 65% 높이)에 두어 앞길이 더 보이게. 나침반 버튼으로 '북쪽 위' 전환(이때만 지도 끌기 가능). */
  function sizeRotLayer() {
    var rot = $('outdMapRot');
    var wrap = rot && rot.parentNode;
    if (!rot || !wrap) return;
    var w = wrap.clientWidth, h = wrap.clientHeight;
    if (!w || !h) return;
    // 카메라 이동(translate)·회전 때도 화면 모서리가 비지 않게 대각선 + 여유(아바타 기준점 이동량 + 재정렬 여유)
    var D = Math.ceil(Math.sqrt(w * w + h * h)) + 2 * (Math.ceil(h * 0.3) + 160);
    rot.style.width = D + 'px';
    rot.style.height = D + 'px';
    rot.style.left = Math.round((w - D) / 2) + 'px';
    rot.style.top = Math.round((h - D) / 2) + 'px';
    // 2026-10-24 발열: 카메라(cameraFrame)가 매 프레임 크기를 다시 읽지 않도록 기록(크기가 바뀔 때만 갱신)
    st.rotGeom = { D: D, left: Math.round((w - D) / 2), top: Math.round((h - D) / 2), ww: w, wh: h };
  }

  /*
   * 지도 회전(2026-10-21 개선): CSS 0.6초 회전 애니메이션은 화면 가운데를 축으로 도는 동안 지도 위치는 목표 방향 기준으로
   * 바로 맞춰져, 가운데보다 아래에 있는 내 위치 아바타가 방향이 바뀔 때마다 옆으로 휘었다 돌아왔다(좌우 흔들림).
   * → 회전 각도를 프레임마다 직접 부드럽게 바꾸고(st.dispRot), 같은 프레임에서 지도 위치도 "지금 보이는 각도"로 맞춤
   *   → 회전 중에도 아바타는 화면의 한 점에 고정되고 앞으로만 움직임.
   */
  function applyRotation() {
    var target = st.headingUp && st.heading != null ? -st.heading : 0;
    // 누적 각도로 회전(359°→1° 에서 한 바퀴 반대로 도는 것 방지)
    st.mapRotDeg = st.mapRotDeg == null ? target : st.mapRotDeg + angleDiff(st.mapRotDeg, target);
    if (st.dispRot == null || document.hidden) { st.dispRot = st.mapRotDeg; paintRotation(); }
    else kickRotation();
    setText('outdCompassMode', st.headingUp ? '진행' : '북쪽');
    // 지도 끌기는 Leaflet 기본 대신 회전 보정 핸들러(bindRotatedDrag)가 맡는다
    if (st.map && st.map.dragging) st.map.dragging.disable();
  }

  /*
   * 즐겨찾기 핀을 지도판 회전의 반대로 돌려 똑바로(2026-10-24 발열): 예전엔 지도판에 CSS 변수(--outd-unrot)를 매 프레임 바꿔
   * 지도 안 요소 전체(타일·마커)의 스타일을 다시 계산했다 → 핀 몇 개에만 직접 적용, 0.3° 이상 바뀔 때만.
   */
  /*
   * 2026-10-25: 지도 축소 단계별 즐겨찾기 핀 — 줌 14 미만이면 좋아요 배지 숨김,
   * 그보다 더 축소하면 핀 크기를 비율로 줄여 줌 10 이하에서 최소 1/2(핀 끝점 기준이라 위치는 그대로), 화면 크기 보정 곱함.
   */
  function favPinScaleForZoom(z) {
    if (!(z > 0)) return 1;
    return Math.max(0.5, Math.min(1, 1 - (14 - z) * 0.125)); // 2026-10-25: 최소 1/2(줌 10 이하)
  }
  /** 화면(지도 영역) 크기 보정: 짧은 변 350px(일반 휴대폰 세로) = 100%, 작은 화면 최소 85%·큰 화면(태블릿·PC) 최대 125% */
  function favPinScaleForScreen() {
    var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap') || $('outdMap');
    if (!wrap) return 1;
    var r = wrap.getBoundingClientRect();
    var m = Math.min(r.width, r.height);
    if (!(m > 0)) return 1;
    return Math.max(0.85, Math.min(1.25, m / 350));
  }
  function syncFavPinZoom() {
    var map = st.map, el = $('outdMap');
    if (!map || !el) return;
    var z = map.getZoom();
    el.classList.toggle('outd-favlabels', z >= 15);
    el.classList.toggle('outd-favnolikes', z < 14);
    // 최종 크기도 최소 1/2 아래로는 줄이지 않음
    var sc = Math.round(Math.max(0.5, favPinScaleForZoom(z) * favPinScaleForScreen()) * 1000) / 1000;
    if (sc !== st.__pinScale) { st.__pinScale = sc; applyFavPinUnrotate(true); }
    // 2026-10-31: 줌 13 이하(표시 숫자 기준)는 겹치는 핀을 대표 핀 1개로 묶음 — 줌마다 겹침이 달라지므로 다시 그림(14 이상으로 돌아올 때도 한 번)
    if (fav.layer && (z < FAV_CLUSTER_BELOW || fav.clustered)) renderFavMarkers();
  }
  var FAV_CLUSTER_BELOW = 13.5; // 줌 13 이하부터 겹침 표시(표시 숫자는 반올림값)
  /** 묶음 대표: 제휴사 > 좋아요 많은 순 > 내 장소 */
  function favRepScore(it) {
    return (Number(it.affiliate_discount) > 0 || it.affiliate_name ? 1e6 : 0) + (Number(it.like_count) || 0) * 10 + (it.is_mine ? 1 : 0);
  }
  /** 화면에서 핀끼리 겹치면(핀 지름 × 현재 핀 크기 이내) 한 묶음으로 — [[대표, ...나머지], ...] */
  function favClusterItems(items, map) {
    var sc = st.__pinScale != null ? st.__pinScale : 1;
    var gap = 40 * sc, gap2 = gap * gap;
    var pts = items.map(function (it) { return { it: it, p: map.latLngToLayerPoint([Number(it.lat), Number(it.lng)]) }; });
    pts.sort(function (a, b) { return favRepScore(b.it) - favRepScore(a.it); });
    var groups = [];
    pts.forEach(function (x) {
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i], dx = g.p.x - x.p.x, dy = g.p.y - x.p.y;
        if (dx * dx + dy * dy <= gap2) { g.items.push(x.it); return; }
      }
      groups.push({ p: x.p, items: [x.it] });
    });
    return groups.map(function (g) { return g.items; });
  }
  function applyFavPinUnrotate(force) {
    var d = st.dispRot || 0;
    if (!force && st.__pinRot != null && Math.abs(d - st.__pinRot) < 0.3) return;
    st.__pinRot = d;
    var sc = st.__pinScale != null ? st.__pinScale : 1;
    var tr = 'rotate(' + (-d).toFixed(1) + 'deg)' + (sc !== 1 ? ' scale(' + sc.toFixed(3) + ')' : '');
    var els = document.querySelectorAll('#outdMap .outd-favpin__in');
    for (var i = 0; i < els.length; i++) els[i].style.transform = tr;
    // 지하철 역 이름표도 똑바로(크기 조정 없음)
    var trS = 'rotate(' + (-d).toFixed(1) + 'deg)';
    var sts = document.querySelectorAll('#outdMap .outd-subst__in');
    for (var j = 0; j < sts.length; j++) sts[j].style.transform = trS;
  }
  /** 지금 화면에 보이는 회전 각도를 지도·나침반·내 위치 화살표에 적용 */
  function paintRotation() {
    var d = (st.dispRot || 0).toFixed(2);
    cameraFrame(); // 지도 판: 이동(translate) + 회전을 한 번에
    var needle = $('outdCompassNeedle');
    if (needle) needle.style.transform = 'rotate(' + d + 'deg)'; // 빨간 끝 = 북쪽
    updateMeArrow();
    // 즐겨찾기 핀은 지도판 회전의 반대로 돌려 항상 똑바로
    applyFavPinUnrotate(false);
  }
  /** 화면에 보이는 진행 방향(°) — 지도 위치 맞춤(followCenter)에 사용 */
  function dispHeading() {
    if (st.dispRot == null) return st.heading;
    return ((-st.dispRot % 360) + 360) % 360;
  }
  function kickRotation() {
    if (st.rotAnimId) return;
    var last = performance.now();
    function frame(now) {
      if (now - last < 32 && isActive() && !document.hidden) { st.rotAnimId = requestAnimationFrame(frame); return; } // 초당 약 30번
      var dt = Math.min(100, now - last);
      last = now;
      var diff = st.mapRotDeg - st.dispRot;
      if (Math.abs(diff) < 0.05 || !isActive() || document.hidden) {
        st.dispRot = st.mapRotDeg;
        paintRotation();
        st.rotAnimId = null;
        return;
      }
      st.dispRot += diff * (1 - Math.exp(-dt / 220)); // 약 0.5초에 걸쳐 부드럽게
      paintRotation(); // 같은 프레임에서 카메라도 지금 각도 기준(아바타 고정)
      st.rotAnimId = requestAnimationFrame(frame);
    }
    st.rotAnimId = requestAnimationFrame(frame);
  }

  /**
   * 흔들림 없는 지도 방향(2026-10-21, 길안내·자유 라이딩 공통):
   * 목표 방향을 k 비율로 천천히 따라가고(지수 평활), 2.5° 미만 변화는 무시,
   * 직전과 반대 방향으로 8° 미만 되돌아가는 변화도 무시(좌우 번갈아 흔들림 방지). 실제 회전(큰 변화)은 바로 따라감.
   */
  function steadyHeading(target, k) {
    st.steadyHd = st.steadyHd == null ? target : (st.steadyHd + angleDiff(st.steadyHd, target) * k + 360) % 360;
    if (st.heading == null) { st.lastTurnSign = 0; setMapHeading(st.steadyHd); return; }
    var d = angleDiff(st.heading, st.steadyHd);
    if (Math.abs(d) < 2.5) return;
    var sg = d > 0 ? 1 : -1;
    if (st.lastTurnSign && sg !== st.lastTurnSign && Math.abs(d) < 8) return;
    st.lastTurnSign = sg;
    setMapHeading(st.steadyHd);
  }

  /** 지도 방향 적용(3° 이상 바뀔 때만 회전) */
  function setMapHeading(h) {
    st.heading = h;
    if (st.appliedHeading == null || Math.abs(angleDiff(st.appliedHeading, h)) >= 1) {
      st.appliedHeading = h;
      applyRotation();
    }
  }

  /** 내 위치 화살표: 카카오내비처럼 항상 화면 위쪽(2026-10-20) — 지도 판이 돌아간 만큼 반대로 돌려 화면에서 똑바로 위.
   *  지도가 진행(길) 방향을 위로 맞추므로 위쪽 = 진행 방향. */
  function updateMeArrow() {
    if (!st.meMarker || !st.meMarker.getElement) return;
    var el = st.meMarker.getElement();
    var dir = el && el.querySelector('.outd-me__dir');
    if (!dir) return;
    var deg = -(st.dispRot != null ? st.dispRot : st.mapRotDeg || 0);
    if (dir.__deg === deg) return;
    dir.__deg = deg;
    dir.style.transform = 'rotate(' + deg.toFixed(1) + 'deg)';
  }

  function updateHeading(c, lat, lng) {
    // 실제 진행 방향(삼각형 표시용) — 코스 따라가는 중에도 계속 계산
    var mh = null;
    var sk = c.speed != null && isFinite(c.speed) ? c.speed * 3.6 : 0;
    if (c.heading != null && isFinite(c.heading) && sk >= 3) mh = c.heading;
    var mp = st.lastMovePt;
    if (mh == null && mp && hav(mp[0], mp[1], lat, lng) >= 8) mh = bearing(mp[0], mp[1], lat, lng);
    if (!mp || mh != null) st.lastMovePt = [lat, lng];
    if (mh != null) {
      st.moveHeading = st.moveHeading == null ? mh : (st.moveHeading + angleDiff(st.moveHeading, mh) * 0.5 + 360) % 360;
      updateMeArrow();
    }
    // 지도 방향: 코스·경로 위면 길 방향(route-up, updateNavigation), 자유 이동·이탈 중이면 위치 필터의 진행 방향(updateMeOnMap → freeHeading)
  }

  /** 위도·경도에서 방위각 brg 로 dist(m) 떨어진 지점 */
  function destPoint(lat, lng, brg, dist) {
    var R = 6371000, toR = Math.PI / 180;
    var d = dist / R, b = brg * toR, p1 = lat * toR, l1 = lng * toR;
    var p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    var l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [p2 / toR, l2 / toR];
  }

  /** 따라가기: 헤딩업이면 내 위치가 화면 아래쪽(65%)에 오도록 진행 방향 앞쪽을 지도 중심으로 */
  /** 내 위치 아바타가 놓일 화면 높이: 화면 가운데에서 아래로 몇 px(기본 65% 지점, 크게 보기는 80%보다 아바타 5개 높이 위) */
  function anchorShiftPx() {
    if (!st.headingUp) return 0;
    var hPx = st.rotGeom ? st.rotGeom.wh : 0;
    if (!hPx) {
      var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
      hPx = wrap ? wrap.clientHeight : 300;
    }
    return st.expanded ? Math.max(0, hPx * 0.30 - 27 * 5) : hPx * 0.15;
  }
  /** (호환) 따라가기 지도 중심 = 내 위치 — 화면 기준점 맞춤은 카메라(cameraFrame)가 함 */
  function followCenter(lat, lng) { return [lat, lng]; }
  function followUser(lat, lng, zoom) {
    var map = st.map;
    if (!map) return;
    var z = zoom != null ? zoom : map.getZoom();
    map.setView([lat, lng], z, { animate: false });
    cameraFrame();
  }

  /*
   * 카메라(2026-10-21, 티맵식 흔들림 없는 이동):
   * 예전에는 매 프레임 Leaflet setView 로 지도를 다시 맞췄는데, Leaflet 이 픽셀 위치를 정수로 반올림해
   * 매 프레임 ±0.5px 씩 지도가 떨렸다(회전된 화면에서는 좌우 미세 흔들림). 프레임마다 지도를 다시 그려 배터리도 소모.
   * → 지도는 가만히 두고, 지도 판 전체를 GPU 변환(translate 소수점 + rotate)으로 움직여 아바타를 화면의 기준점에 정확히 둔다.
   *   아바타가 판 가운데에서 120px 넘게 멀어질 때만 지도 중심을 다시 맞추고, 같은 프레임에서 변환을 다시 계산해 이음매 없음.
   */
  function cameraFrame() {
    var rot = $('outdMapRot');
    var map = st.map;
    if (!rot) return;
    var th = st.dispRot || 0;
    var G = st.rotGeom;
    if (map && st.follow && st.mePos && !st.mapZooming && (G ? G.D : rot.offsetWidth)) {
      var wrap = rot.parentNode;
      var D = G ? G.D : rot.offsetWidth, C = D / 2;
      var P = map.latLngToContainerPoint(st.mePos);
      if (Math.abs(P.x - C) > 120 || Math.abs(P.y - C) > 120) {
        map.setView(st.mePos, map.getZoom(), { animate: false });
        P = map.latLngToContainerPoint(st.mePos);
      }
      var ax = (G ? G.ww : wrap.clientWidth) / 2, ay = (G ? G.wh : wrap.clientHeight) / 2 + anchorShiftPx(); // 화면 기준점
      var r = th * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
      var vx = P.x - C, vy = P.y - C;
      var rx = vx * cs - vy * sn, ry = vx * sn + vy * cs; // CSS rotate(θ) (화면 y 아래 방향)
      st.camT = [ax - (G ? G.left : rot.offsetLeft) - C - rx, ay - (G ? G.top : rot.offsetTop) - C - ry];
    }
    var T = st.camT || [0, 0];
    rot.style.transform = 'translate(' + T[0].toFixed(2) + 'px,' + T[1].toFixed(2) + 'px) rotate(' + th.toFixed(2) + 'deg)';
  }
  /**
   * 확대·축소(회전 지점 확대·복귀, 속도 자동 확대) — 화면 가운데가 아니라 내 위치 아바타를 고정점으로(setZoomAround).
   * 가운데 기준이면 확대되는 0.2초 동안 아래쪽 아바타가 옆으로 밀렸다 돌아옴(실측 최대 35px) → 고정점 확대로 제거.
   * 따라가기 기준점(followCenter)은 화면 픽셀 거리라 확대 후에도 같은 자리.
   */
  function zoomKeepMe(z) {
    var map = st.map;
    if (!map) return;
    var p = st.mePos || (st.lastFix ? [st.lastFix.lat, st.lastFix.lng] : null);
    if (!p) { map.setZoom(z, { animate: true }); return; }
    if (map.getZoom() === z) return;
    if (st.follow) map.setZoomAround(window.L.latLng(p[0], p[1]), z, { animate: true });
    else map.setZoom(z, { animate: true });
  }

  /** 아이콘 이동 프레임마다 지도도 함께(헤딩업 따라가기) — 지도·아이콘이 따로 움직여 출렁이지 않게. 확대·축소 중엔 건너뜀 */
  function followFrame() {
    cameraFrame();
  }

  /* 회전된 지도 끌기(2026-10-20): Leaflet 기본 끌기는 회전된 지도에서 손가락과 다른 방향으로 움직여서,
     화면에서 움직인 양을 지도 회전만큼 되돌려(panBy) 손가락을 정확히 따라가게 한다. 한 손가락만(두 손가락은 확대·축소).
     끌면 따라가기 일시 해제 → 주행 중 10초 동안 손대지 않으면 자동으로 진행 방향 따라가기로 복귀(◎ 로 즉시 복귀). */
  var FOLLOW_RESUME_MS = 10000;
  function bindRotatedDrag() {
    var el = $('outdMap');
    if (!el || el.__rotDragBound) return;
    el.__rotDragBound = true;
    var pointers = {};
    var last = null;
    function count() { return Object.keys(pointers).length; }
    el.addEventListener('pointerdown', function (e) {
      pointers[e.pointerId] = true;
      if (count() === 1) {
        last = { x: e.clientX, y: e.clientY, id: e.pointerId };
        try { el.setPointerCapture(e.pointerId); } catch (err) {}
      } else {
        last = null; // 두 손가락 → 확대·축소(Leaflet touchZoom)
      }
    });
    el.addEventListener('pointermove', function (e) {
      if (!last || e.pointerId !== last.id || count() !== 1 || !st.map) return;
      var sx = e.clientX - last.x, sy = e.clientY - last.y;
      if (!sx && !sy) return;
      last.x = e.clientX;
      last.y = e.clientY;
      var th = ((st.dispRot != null ? st.dispRot : st.mapRotDeg || 0) * Math.PI) / 180;
      var mx = sx * Math.cos(th) + sy * Math.sin(th);
      var my = -sx * Math.sin(th) + sy * Math.cos(th);
      if (st.follow) st.follow = false;
      st.userPanAt = Date.now();
      st.map.panBy([-mx, -my], { animate: false });
    });
    function end(e) {
      delete pointers[e.pointerId];
      if (last && e.pointerId === last.id) last = null;
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  /** 끌어서 둘러본 뒤 주행 중 10초 손대지 않으면 따라가기 복귀 */
  function maybeResumeFollow() {
    if (st.follow || st.status !== 'running') return;
    if (Date.now() - (st.userPanAt || 0) < FOLLOW_RESUME_MS) return;
    st.follow = true;
    if (st.overviewHU != null) { st.headingUp = st.overviewHU; st.overviewHU = null; applyRotation(); }
  }

  window.toggleOutdoorHeadingUp = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (motionPermSilent()) startCompass(true);
    st.overviewHU = null;
    st.headingUp = !st.headingUp;
    st.follow = true;
    applyRotation();
    if (st.lastFix) followUser(st.lastFix.lat, st.lastFix.lng);
    toast(st.headingUp ? '진행 방향이 위로 오도록 지도를 회전합니다' : '북쪽이 위로 오도록 지도를 고정합니다', 'info');
  };

  /* ---------- 경로 맵매칭(2026-10-21) — 상용 내비(티맵·카카오) + 가민 코스 내비 방식을 자전거·걷기에 맞춤 ----------
   * 1) 투영: GPS 점에서 경로 선분에 수선을 내려 가장 가까운 "선분 위 점"과 진행 거리(along, m)를 연속 값으로 계산
   *    (꼭짓점 단위가 아니라서 긴 직선 구간에서도 남은 거리·회전까지 거리가 매끄럽게 줄어듦)
   * 2) 후보 점수(간이 HMM): (거리/GPS오차)² + 진행 방향 불일치 + 뒤로 가기·순간 점프 벌점
   *    → 왕복·순환 코스, 겹치는 구간, 나란한 길에서 반대편 경로로 튀지 않음(앞으로 나아가는 쪽 우선)
   * 3) 이동 수단별 기준(걷기는 더 좁게): 경로에 붙여 표시하는 범위, 이탈 판정 거리·지속 시간을 GPS 정확도에 맞춰 조정
   * 4) 경로를 잃으면(재탐색 직후·GPS 점프) 전체 경로에서 다시 찾음(3초에 한 번)
   */
  function clampN(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function navIsWalk() {
    var m = st.course && st.course.routeMode;
    if (m) return m === 'walk' || m === 'walkShort';
    return travelMode === 'walk';
  }
  function navParams() {
    var walk = navIsWalk();
    var acc = clampN((st.lastFix && st.lastFix.acc) || 10, 3, 60);
    return {
      walk: walk,
      sigma: clampN(acc, 5, 25), // 위치 오차 기준(m)
      snapM: LOCK_ACQUIRE_M, // 경로 고정 시작 거리(±15m) — 고정 후에는 이탈 확정 전까지 계속 경로 위 표시
      offM: (walk ? 25 : 35) + Math.min(20, acc * 0.5), // 이보다 멀면 이탈 후보
      offHoldMs: walk ? 5000 : 3000 // 이탈 후보가 이만큼 이어지면 이탈 확정
    };
  }
  /** 경로 선분 i(i-1 → i)에 수선을 내린 결과 */
  function projectOnSeg(c, i, lat, lng, kx, ky) {
    var a = c.latlngs[i - 1], b = c.latlngs[i];
    var ax = (a[1] - lng) * kx, ay = (a[0] - lat) * ky;
    var bx = (b[1] - lng) * kx, by = (b[0] - lat) * ky;
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 > 0 ? clampN(-(ax * dx + ay * dy) / len2, 0, 1) : 0;
    var px = ax + dx * t, py = ay + dy * t;
    return {
      seg: i,
      d: Math.sqrt(px * px + py * py),
      along: c.cum[i - 1] + (c.cum[i] - c.cum[i - 1]) * t,
      lat: lat + py / ky,
      lng: lng + px / kx,
      brg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360
    };
  }
  /** 진행 거리 D 가 들어 있는 선분 번호 */
  function segAt(D) {
    var cum = st.course.cum, lo = 1, hi = cum.length - 1;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (cum[mid] < D) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function resetMatch() {
    st.matchAlong = null;
    st.match = null;
    st.offSince = 0;
    st.lastOnRouteAlong = null;
    st.dispAlong = null;
    st.navAlong = null;
    st.navAlongAt = 0;
    st.navLocked = false;
  }
  /** @returns {{seg,d,along,lat,lng,brg}|null} */
  function matchCourse(lat, lng, t) {
    var c = st.course;
    if (!c || c.latlngs.length < 2) return null;
    var P = navParams();
    var kx = Math.cos(lat * Math.PI / 180) * 111320, ky = 110540;
    var v = Math.max(0, st.speedKmh / 3.6);
    var hd = v >= 1.5 && st.moveHeading != null ? st.moveHeading : null;
    var last = st.matchAlong;
    var dtSec = st.matchAt ? clampN((t - st.matchAt) / 1000, 0, 30) : 1;
    function score(p, useProgress) {
      var s = (p.d / P.sigma) * (p.d / P.sigma);
      if (hd != null) s += 3 * (1 - Math.cos(angleDiff(hd, p.brg) * Math.PI / 180)); // 반대 방향이면 +6
      if (useProgress && last != null) {
        var back = last - p.along;
        if (back > 8) s += (back / 15) * (back / 15); // 뒤로 가기
        var fwd = p.along - (last + v * dtSec * 1.5 + 40);
        if (fwd > 0) s += (fwd / 60) * (fwd / 60); // 갈 수 없는 거리만큼 앞으로 점프
      }
      return s;
    }
    var best = null, bestS = Infinity, i, p, s;
    if (last != null) {
      var i0 = segAt(Math.max(0, last - 60));
      var i1 = segAt(Math.min(c.totalM, last + Math.max(250, v * 20 + 100)));
      for (i = Math.max(1, i0); i <= Math.min(c.latlngs.length - 1, i1); i++) {
        p = projectOnSeg(c, i, lat, lng, kx, ky);
        s = score(p, true);
        if (s < bestS) { bestS = s; best = p; }
      }
    }
    // 처음·경로를 잃었을 때: 전체에서 다시 찾기(3초에 한 번)
    if ((!best || best.d > P.offM * 2) && (last == null || Date.now() - (st.lastFullScanAt || 0) > 3000)) {
      st.lastFullScanAt = Date.now();
      var gBest = null, gS = Infinity;
      for (i = 1; i < c.latlngs.length; i++) {
        p = projectOnSeg(c, i, lat, lng, kx, ky);
        s = score(p, false);
        if (s < gS) { gS = s; gBest = p; }
      }
      if (gBest && (!best || gBest.d < best.d - 5)) best = gBest;
    }
    st.matchAt = t;
    if (best && best.d <= P.offM * 1.5) st.matchAlong = best.along;
    return best;
  }

  /** 화면 표시용: 경로 가까이면 경로 위 점(맵매칭 결과), 아니면 실제 GPS 위치 */
  function snapToCourse(lat, lng) {
    if (!st.course || !st.navLocked || st.navAlong == null) return null;
    return pointAtDist(st.navAlong);
  }

  /* ---------- 내 위치 아이콘 부드러운 이동(2026-10-21) ----------
   * GPS 는 1초에 한 번이라 아이콘이 툭툭 끊겨 움직인다 → 직전 표시 위치에서 새 위치까지 GPS 간격 동안 이어서 이동.
   * 경로 위에 붙어 있으면 직선이 아니라 경로를 따라(진행 거리 보간) 곡선·교차로도 자연스럽게.
   * 터널·고가 아래 등 GPS 가 2~15초 끊기면 마지막 속도로 경로를 따라 계속 이동한 것으로 추정 표시(티맵 터널 모드). */
  /* 자유 라이딩 지나온 길 곡선(2026-10-21): GPS 점(5m 간격)을 [1,4,6,4,1]/16 가중 평균해 부드럽게.
     앞뒤 2점이 생긴 점부터 확정하고, 확정되지 않은 끝부분만 매번 다시 그림 → 긴 라이딩에서도 가볍게 */
  var TRAIL_K = [1, 4, 6, 4, 1];
  function trailSmoothAt(i) {
    var r = st.trailRaw, n = r.length, la = 0, lo = 0, w = 0;
    for (var k = -2; k <= 2; k++) {
      var j = clampN(i + k, 0, n - 1);
      la += r[j][0] * TRAIL_K[k + 2];
      lo += r[j][1] * TRAIL_K[k + 2];
      w += TRAIL_K[k + 2];
    }
    return [la / w, lo / w];
  }
  function trailAdd(p) {
    if (!st.trail || !st.trailRaw) return;
    var r = st.trailRaw;
    var last = r[r.length - 1];
    if (last && hav(last[0], last[1], p[0], p[1]) < 8) return; // 8m 간격(곡선은 충분히 매끄럽고 긴 라이딩도 가볍게)
    r.push(p);
    var done = st.trailDone;
    while (done.length < r.length - 2) done.push(trailSmoothAt(done.length));
    // 확정된 곡선 + 아직 확정 안 된 끝부분(임시 평균). 마지막 점~아바타는 trailTip(프레임마다 아바타를 따라감)
    var tail = [];
    for (var i = done.length; i < r.length; i++) tail.push(trailSmoothAt(i));
    st.trail.setLatLngs(done.concat(tail));
    st.trailEnd = tail.length ? tail[tail.length - 1] : done[done.length - 1];
    trailTipTo(st.mePos);
  }
  function trailTipTo(p) {
    if (!st.trailTip || !st.trailEnd || !p || st.course) return;
    st.trailTip.setLatLngs([st.trailEnd, p]);
  }
  function trailClear() {
    st.trailRaw = [];
    st.trailDone = [];
    st.trailEnd = null;
    if (st.trail) st.trail.setLatLngs([]);
    if (st.trailTip) st.trailTip.setLatLngs([]);
  }

  function placeMe(lat, lng) {
    st.mePos = [lat, lng];
    if (st.meMarker) st.meMarker.setLatLng([lat, lng]);
    if (!st.course && st.status === 'running') trailTipTo(st.mePos); // 녹색 선 끝이 아바타에 붙어 따라감
  }
  /*
   * 연속 이동(2026-10-21, 티맵식): GPS(1초)마다 구간별로 끊어 움직이면 멈췄다 가는 출렁임·뒤로 당겨짐이 생긴다.
   * → 아바타는 매 프레임 "예측 속도"로 앞으로 계속 이동하고, GPS 와의 차이는 속도로만 약 2초에 걸쳐 메움
   *   (앞서면 살짝 느리게·뒤처지면 살짝 빠르게, 뒤로는 절대 가지 않음). 옆(좌우) 차이는 약 2.5초에 걸쳐 아주 천천히.
   *   = 업데이트를 덜 예민하게 반영하면서도 지연 없이 실제 위치를 따라감. 멈추면 루프도 멈춰 배터리 절약.
   * 경로 위(경로 고정)에서는 경로 진행 거리(along)로 움직여 항상 코스선 중심 위.
   */
  var CATCHUP_S = 2.0, LATERAL_S = 2.5;
  function setMotionTarget(lat, lng, along) {
    var acc = (st.lastFix && st.lastFix.acc) || 10;
    var now = performance.now();
    var v = Math.max(0, st.speedKmh / 3.6);
    if (!st.mo) st.mo = { pos: [lat, lng], along: along, v: v };
    // 정확도 나쁜 값(25m 초과)은 위치 보정에 쓰지 않고 예측을 이어감
    if (acc > 25 && st.mt) { st.mt.v = v; kickMotion(); return; }
    st.mt = { lat: lat, lng: lng, along: along, t: now, v: v };
    kickMotion();
  }
  /** 표시 속도는 부드럽게: 목표로 1초 시정수로 다가가되 초당 최대 4m/s 변화(급가속·급감속처럼 보이지 않게) */
  function smoothSpeed(v, want, dt) {
    var dv = (want - v) * Math.min(1, dt * 1.5);
    dv = clampN(dv, -4 * dt, 4 * dt);
    return Math.max(0, v + dv);
  }
  function kickMotion() {
    if (st.moId || document.hidden || !isActive()) return;
    st.moLast = performance.now();
    st.moId = requestAnimationFrame(motionStep);
  }
  var MOTION_FRAME_MS = 32; // 2026-10-24 발열: 지도·아바타 이동은 초당 약 30번(속도계 바늘과 같은 기준, 예전 60번)
  function motionStep(now) {
    st.moId = null;
    var T = st.mt, M = st.mo;
    if (!T || !M) return;
    if (st.moPaintAt && now - st.moPaintAt < MOTION_FRAME_MS && isActive() && !document.hidden) {
      st.moId = requestAnimationFrame(motionStep);
      return;
    }
    st.moPaintAt = now;
    var dt = clampN((now - (st.moLast || now)) / 1000, 0, 0.1);
    st.moLast = now;
    var age = Math.min(15, (now - T.t) / 1000); // GPS 끊김(터널 등)도 15초까지 예측 이동
    var c = st.course, errAbs = 0, want;
    if (T.along != null && c && st.navLocked) {
      if (M.along == null) M.along = T.along;
      var tgt = Math.min(c.totalM, T.along + T.v * age);
      var e = tgt - M.along;
      if (Math.abs(e) > 60) { M.along = tgt; e = 0; }
      want = e < -15 ? 0 : Math.max(0, T.v + clampN(e / CATCHUP_S, -3, 3));
      M.v = smoothSpeed(M.v, want, dt);
      M.along = Math.min(c.totalM, M.along + M.v * dt);
      M.pos = pointAtDist(M.along);
      errAbs = Math.abs(e);
    } else {
      M.along = null;
      var kx = Math.cos(M.pos[0] * Math.PI / 180) * 111320, ky = 110540;
      var hd = st.steadyHd != null ? st.steadyHd : st.freeHd;
      var ux = 0, uy = 0;
      if (hd != null) { var hr = hd * Math.PI / 180; ux = Math.sin(hr); uy = Math.cos(hr); }
      // 예측 목표 = 마지막 표시 목표 + 진행 방향 × 속도 × 경과
      var tx = (T.lng - M.pos[1]) * kx + ux * T.v * age, ty = (T.lat - M.pos[0]) * ky + uy * T.v * age;
      var dist = Math.sqrt(tx * tx + ty * ty);
      if (dist > 60 || hd == null) {
        var k = dist > 60 ? 1 : Math.min(1, dt / 1.0);
        M.pos = [M.pos[0] + (ty * k) / ky, M.pos[1] + (tx * k) / kx];
        M.v = T.v;
      } else {
        var fwdErr = tx * ux + ty * uy;
        var latErr = tx * uy - ty * ux; // 오른쪽(+)
        want = fwdErr < -15 ? 0 : Math.max(0, T.v + clampN(fwdErr / CATCHUP_S, -3, 3));
        M.v = smoothSpeed(M.v, want, dt);
        var lk = Math.min(1, dt / LATERAL_S);
        var mx = ux * M.v * dt + uy * latErr * lk, my = uy * M.v * dt - ux * latErr * lk;
        M.pos = [M.pos[0] + my / ky, M.pos[1] + mx / kx];
      }
      errAbs = dist;
      if (!c && st.status === 'running') trailAdd(M.pos); // 지나온 길 = 아바타가 지나간 자리
    }
    placeMe(M.pos[0], M.pos[1]);
    cameraFrame();
    if (isActive() && !document.hidden && (M.v > 0.05 || errAbs > 0.3)) st.moId = requestAnimationFrame(motionStep);
  }
  /** GPS 끊김 추정 이동 — renderStats(1초)에서 호출 */
  function deadReckon() {
    var c = st.course, m = st.match;
    if (!c || !m || !st.onRoute || !st.meMarker || st.navAlong == null) return;
    var gap = Date.now() - st.lastFixAt;
    var v = st.drSpeed || 0; // m/s, 마지막 GPS 속도
    if (gap < 2000 || gap > 15000 || v < (navIsWalk() ? 0.8 : 2)) return;
    var along = Math.min(c.totalM, st.navAlong + Math.min(200, v * gap / 1000)); // 아바타는 연속 이동(motionStep)이 예측해 움직임
    kickMotion();
    setText('outdNavRemain', '남은 ' + (Math.max(0, c.totalM - along) / 1000).toFixed(1) + ' km · GPS 약함');
  }

  /**
   * 자유 이동 위치 필터(2026-10-21, 알파-베타 필터 — 위치·속도 예측 후 GPS 와 차이만큼만 보정):
   * 경로가 없을 때(자유 라이딩·이탈) GPS 흔들림으로 아이콘·지도가 출렁이지 않게. 멈춰 있을 때 오차 안의 흔들림은 무시(제자리 고정).
   * 40m 넘게 튀거나 5초 넘게 끊기면 측정값으로 다시 시작. 거리·기록은 원래 GPS 값 그대로.
   */
  function freeFilter(lat, lng, t, acc) {
    var f = st.ff;
    if (!f || t - f.t > 5000) {
      st.ff = { lat0: lat, lng0: lng, x: 0, y: 0, vx: 0, vy: 0, t: t };
      return [lat, lng];
    }
    var kx = Math.cos(f.lat0 * Math.PI / 180) * 111320, ky = 110540;
    var dt = clampN((t - f.t) / 1000, 0.2, 5);
    var mx = (lng - f.lng0) * kx, my = (lat - f.lat0) * ky;
    var px = f.x + f.vx * dt, py = f.y + f.vy * dt;
    var rx = mx - px, ry = my - py, rr = Math.sqrt(rx * rx + ry * ry);
    var v = st.speedKmh / 3.6;
    if (rr > 40) {
      f.x = mx; f.y = my; f.vx = 0; f.vy = 0;
    } else if (v < 0.6 && rr < Math.max(6, acc)) {
      f.vx *= 0.3; f.vy *= 0.3; // 정지: 제자리 유지
    } else {
      var a = acc > 20 ? 0.2 : 0.3, b = 0.08;
      f.x = px + a * rx; f.y = py + a * ry;
      f.vx += (b * rx) / dt; f.vy += (b * ry) / dt;
      // GPS 가 주는 속도·방향으로 속도를 맞춤(출발·회전 직후 반응 빠르게) — 2026-10-23: 걷기 속도(0.7m/s~)부터, 회전이면 더 많이
      if (v >= 0.7 && st.moveHeading != null) {
        var hr = st.moveHeading * Math.PI / 180;
        var sp = Math.sqrt(f.vx * f.vx + f.vy * f.vy);
        var turnMix = 0.3;
        if (sp > 0.3) {
          var vh = Math.atan2(f.vx, f.vy) * 180 / Math.PI;
          if (Math.abs(angleDiff(vh, st.moveHeading)) > 30) turnMix = 0.6;
        }
        f.vx = f.vx * (1 - turnMix) + Math.sin(hr) * v * turnMix;
        f.vy = f.vy * (1 - turnMix) + Math.cos(hr) * v * turnMix;
      }
    }
    f.t = t;
    return [f.lat0 + f.y / ky, f.lng0 + f.x / kx];
  }
  /**
   * 앞으로만 움직이는 표시(2026-10-21, 자유 이동): 필터 위치의 변화를 진행 방향 성분(앞)과 옆 성분으로 나눠
   * 앞은 그대로, 옆은 조금씩(12%)만 반영(6m 넘게 벗어나면 50%) → 좌우로 흔들리지 않고 앞으로 미끄러지듯 이동.
   * 실제로 길을 꺾으면 진행 방향(steadyHd)이 함께 돌아가 옆 성분이 앞 성분이 되므로 커브도 자연스럽게 따라감.
   */
  function forwardOnly(F) {
    var D = st.ffDisp;
    var hd = st.steadyHd != null ? st.steadyHd : st.freeHd;
    if (!D || hd == null) { st.ffDisp = F; return F; }
    var kx = Math.cos(D[0] * Math.PI / 180) * 111320, ky = 110540;
    var dx = (F[1] - D[1]) * kx, dy = (F[0] - D[0]) * ky;
    if (Math.sqrt(dx * dx + dy * dy) > 60) { st.ffDisp = F; return F; }
    var r = hd * Math.PI / 180, ux = Math.sin(r), uy = Math.cos(r);
    var fwd = dx * ux + dy * uy;
    var lat = dx * uy - dy * ux; // 오른쪽(+) 옆 성분
    if (st.speedKmh >= 3.6 && fwd < 0) fwd = 0; // 움직이는 중엔 뒤로 가지 않음
    var kl = Math.abs(lat) > 6 ? 0.5 : 0.12;
    var nx = dx === 0 && dy === 0 ? 0 : 1;
    var ex = ux * fwd + uy * lat * kl * nx, ey = uy * fwd - ux * lat * kl * nx;
    var out = [D[0] + ey / ky, D[1] + ex / kx];
    st.ffDisp = out;
    return out;
  }

  /**
   * 자유 이동 지도 방향(2026-10-23 고도화 — 코스 없이 걷다가 좌회전하면 약 100m 지나서야 지도가 돌던 문제):
   *  예전: 5km/h 미만(걷기)이면 방향 갱신 안 함 + 25m 전 지점 기준 방향을 20%씩만 따라감 → 회전 반영이 수십~100m 늦고,
   *        그동안 '앞으로만' 표시가 옆 성분을 12%씩만 반영해 아바타가 옆으로 미끄러져 보였다.
   *  지금: 걷기 1.5km/h부터 갱신, 기준 거리 걷기 12m·자전거 20m,
   *        회전 감지 — 최근 짧은 구간(걷기 6m·자전거 10m) 방향과 GPS 진행 방향이 함께 지금 지도 방향과 30° 넘게 다르면
   *        두 번 연속 확인 후 빠르게(70%) 돌리고, 예전 방향 기록은 버린다(긴 기준선이 옛 방향으로 끌지 않게).
   */
  function freeHeading(fp) {
    // 방향은 필터 전 GPS 위치로(필터는 직전 방향을 유지하려 해 회전이 늦게 꺾임)
    if (fp && st.lastFix) fp = [st.lastFix.lat, st.lastFix.lng];
    if (st.lastFix && st.lastFix.acc > 30) return; // 위치가 부정확할 땐 방향을 바꾸지 않음
    var hist = st.hdHist || (st.hdHist = []);
    if (fp) {
      var lastH = hist[hist.length - 1];
      if (!lastH || hav(lastH[0], lastH[1], fp[0], fp[1]) >= 2) hist.push(fp);
      if (hist.length > 60) hist.shift();
    }
    var walkish = st.speedKmh < 9;
    if (!fp || st.speedKmh < (walkish ? 1.5 : 4)) { st.turnVotes = 0; return; }
    var longM = walkish ? 12 : 20, shortM = walkish ? 6 : 10;
    var base = null, near = null;
    for (var i = hist.length - 1; i >= 0; i--) {
      var dd = hav(hist[i][0], hist[i][1], fp[0], fp[1]);
      if (!near && dd >= shortM) near = hist[i];
      if (dd >= longM) { base = hist[i]; break; }
    }
    var shortHd = near ? bearing(near[0], near[1], fp[0], fp[1]) : null;
    var gpsHd = st.speedKmh >= 2.5 ? st.moveHeading : null;
    var cur = st.heading;
    // 회전 감지
    if (cur != null && shortHd != null && Math.abs(angleDiff(cur, shortHd)) > 30 &&
      (gpsHd == null || Math.abs(angleDiff(cur, gpsHd)) > 25) &&
      (gpsHd == null || Math.abs(angleDiff(shortHd, gpsHd)) < 40)) {
      st.turnVotes = (st.turnVotes || 0) + 1;
      if (st.turnVotes >= 2) {
        var tgt = gpsHd != null ? (shortHd + angleDiff(shortHd, gpsHd) * 0.5 + 360) % 360 : shortHd;
        st.lastTurnSign = 0; // 큰 회전은 되돌림 방지 규칙에 막히지 않게
        steadyHeading(tgt, 0.7);
        st.hdHist = hist.slice(hist.length - 2); // 옛 방향 기록 버림
        return;
      }
    } else {
      st.turnVotes = 0;
    }
    if (!base) {
      if (cur == null && shortHd != null) steadyHeading(shortHd, 1);
      return;
    }
    var longHd = bearing(base[0], base[1], fp[0], fp[1]);
    // 평소: 긴 기준선 방향(흔들림 적음)에 GPS 방향을 조금 섞어 30%씩 따라감
    var target = gpsHd != null && Math.abs(angleDiff(longHd, gpsHd)) < 45 ? (longHd + angleDiff(longHd, gpsHd) * 0.3 + 360) % 360 : longHd;
    steadyHeading(target, 0.3);
  }

  /*
   * 나침반 방향(2026-10-28) — 멈춰 있거나 천천히 걸을 때도 내가 바라보는 방향으로 지도를 돌림(카카오맵 걷기처럼).
   *  움직이는 중(걷기 1.5km/h · 자전거 4km/h 이상)에는 지금처럼 GPS 진행 방향을 쓰고, 코스·경로 위에서는 길 방향.
   *  안드로이드: deviceorientationabsolute(북쪽 기준) / 아이폰: webkitCompassHeading(터치 안에서 권한 요청 필요)
   */
  function compassScreenAngle() {
    var o = window.screen && window.screen.orientation;
    if (o && typeof o.angle === 'number') return o.angle;
    return typeof window.orientation === 'number' ? window.orientation : 0;
  }
  function onCompass(e) {
    var hd = null;
    if (e.webkitCompassHeading != null && isFinite(e.webkitCompassHeading)) {
      if (e.webkitCompassAccuracy != null && (e.webkitCompassAccuracy < 0 || e.webkitCompassAccuracy > 40)) return; // 보정 필요 상태
      hd = e.webkitCompassHeading;
    } else if (e.absolute && e.alpha != null && isFinite(e.alpha)) {
      hd = (360 - e.alpha) % 360;
    }
    if (hd == null) return;
    hd = (hd + compassScreenAngle() + 360) % 360;
    var now = Date.now();
    st.compassHd = st.compassHd == null ? hd : (st.compassHd + angleDiff(st.compassHd, hd) * 0.2 + 360) % 360;
    st.compassAt = now;
    if (now - (st.compassAppliedAt || 0) < 200) return; // 초당 5번만 반영
    st.compassAppliedAt = now;
    applyCompassHeading();
  }
  function applyCompassHeading() {
    if (st.compassHd == null || !isActive() || document.hidden || !st.headingUp || !st.follow) return;
    if (st.course && st.onRoute) return;
    if (st.speedKmh >= (st.speedKmh < 9 ? 1.5 : 4)) return; // 움직이는 중에는 GPS 진행 방향(freeHeading)
    steadyHeading(st.compassHd, 0.35);
  }
  /**
   * 아이폰 '동작 및 방향' 권한 팝업 없이 켤 수 있는지(2026-10-29)
   *  안드로이드·데스크톱: 권한 요청 자체가 없음 / 새 아이폰 앱: 앱이 묻지 않고 허용(StelvioMotionAutoGrant)
   *  그 밖(사파리·이전 아이폰 앱)은 묻지 않는다 — 팝업을 띄우지 않고 걸음 감지·나침반 없이 동작.
   */
  function motionPermSilent() {
    var DOE = window.DeviceOrientationEvent;
    return !(DOE && typeof DOE.requestPermission === 'function') || !!window.StelvioMotionAutoGrant;
  }
  function startCompass(fromGesture) {
    if (st.compassOn || typeof window.DeviceOrientationEvent === 'undefined') return;
    var add = function () {
      if (st.compassOn) return;
      st.compassOn = true;
      window.addEventListener('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation', onCompass, { passive: true });
    };
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        if (!fromGesture) return;
        DeviceOrientationEvent.requestPermission().then(function (r) { if (r === 'granted') add(); }, function () {});
        return;
      }
    } catch (e) { return; }
    add();
  }

  function updateMeOnMap(lat, lng) {
    var snapped = snapToCourse(lat, lng);
    var along = null;
    if (snapped) {
      lat = snapped[0]; lng = snapped[1]; along = st.navAlong;
      st.ff = null; // 경로 위: 필터는 쉬고(경로 고정이 대신함), 벗어나면 그 자리에서 새로 시작
      st.ffDisp = null;
      st.hdHist = [];
    } else {
      var fp = freeFilter(lat, lng, Date.now(), (st.lastFix && st.lastFix.acc) || 10);
      if (!(st.course && st.onRoute)) freeHeading(fp);
      lat = fp[0]; lng = fp[1]; // 앞으로만·옆은 천천히 = 연속 이동(motionStep)이 처리, 지나온 길도 거기서
    }
    st.drSpeed = st.speedKmh / 3.6;
    var map = ensureMap();
    if (!map) return;
    var L = window.L;
    if (!st.meMarker) {
      st.meMarker = L.marker([lat, lng], {
        icon: L.divIcon({ className: '', html: '<div class="outd-me"><span class="outd-me__pulse"></span><span class="outd-me__pulse outd-me__pulse--2"></span><span class="outd-me__dot"></span><span class="outd-me__dir"><svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M10 2 L16.5 17 L10 12.6 L3.5 17 Z" fill="#ffffff" stroke="#ffffff" stroke-width="1" stroke-linejoin="round"/></svg></span></div>', iconSize: [27, 27], iconAnchor: [13.5, 13.5] }),
        interactive: false,
        zIndexOffset: 1000
      }).addTo(map);
      st.mePos = [lat, lng];
      st.mo = { pos: [lat, lng], along: along, v: 0 };
      updateMeArrow();
      followUser(lat, lng, Math.max(map.getZoom(), 16));
    } else if (document.hidden) {
      placeMe(lat, lng);
      if (st.mo) { st.mo.pos = [lat, lng]; st.mo.along = along; }
    }
    // 아바타·지도는 연속 이동 루프가 매 프레임 함께 움직임(카메라)
    setMotionTarget(lat, lng, along);
    st.prevMeFixAt = Date.now();
    if (st.follow && !st.turnZoomed && st.course) autoZoomBySpeed(map);
  }

  /**
   * 속도에 맞춘 자동 확대(가민·티맵 방식, 2026-10-21): 걷기 18 · 자전거 17 · 28km/h 이상 16.
   * 같은 단계가 4초 이어질 때만 바꿔 출렁임 없음. 사용자가 직접 확대·축소하면 '내 위치' 버튼을 누를 때까지 멈춤.
   */
  function autoZoomBySpeed(map) {
    var want = navIsWalk() ? 18 : st.speedKmh >= 28 ? 16 : 17;
    var cur = map.getZoom();
    if (st.autoZoomSet != null && cur !== st.autoZoomSet) return; // 사용자가 직접 바꿈
    if (want === cur) { st.autoZoomSet = cur; st.zoomWant = null; return; }
    if (st.zoomWant !== want) { st.zoomWant = want; st.zoomWantSince = Date.now(); return; }
    if (Date.now() - st.zoomWantSince < 4000) return;
    st.autoZoomSet = want;
    st.zoomWant = null;
    zoomKeepMe(want);
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) kickLoop();
  });

  window.recenterOutdoorMap = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (motionPermSilent()) startCompass(true);
    st.follow = true;
    st.autoZoomSet = null; // 속도 자동 확대 다시 켬
    st.overviewHU = null;
    st.headingUp = true;
    applyRotation();
    if (st.map && st.lastFix) followUser(st.lastFix.lat, st.lastFix.lng, Math.max(st.map.getZoom(), 16));
  };

  /* ---------- 코스 & 내비게이션 ---------- */
  function prepareCourse(title, latlngs) {
    var cum = [0];
    for (var i = 1; i < latlngs.length; i++) {
      cum.push(cum[i - 1] + hav(latlngs[i - 1][0], latlngs[i - 1][1], latlngs[i][0], latlngs[i][1]));
    }
    // 회전 지점: 앞뒤 약 25m 구간의 진행 방향이 TURN_MIN_DEG 이상 바뀌는 곳(40m 안의 연속 후보는 가장 크게 꺾이는 곳 하나)
    var turns = [];
    var j0 = 0, j1 = 0;
    for (var k = 1; k < latlngs.length - 1; k++) {
      while (j0 < k && cum[k] - cum[j0 + 1] >= 25) j0++;
      if (j1 < k) j1 = k;
      while (j1 < latlngs.length - 1 && cum[j1] - cum[k] < 25) j1++;
      if (cum[k] - cum[j0] < 15 || cum[j1] - cum[k] < 15) continue;
      var bin = bearing(latlngs[j0][0], latlngs[j0][1], latlngs[k][0], latlngs[k][1]);
      var bout = bearing(latlngs[k][0], latlngs[k][1], latlngs[j1][0], latlngs[j1][1]);
      var delta = angleDiff(bin, bout);
      if (Math.abs(delta) < TURN_MIN_DEG) continue;
      var last = turns[turns.length - 1];
      if (last && cum[k] - last.at < 40) {
        if (Math.abs(delta) > Math.abs(last.delta)) { last.at = cum[k]; last.delta = delta; last.idx = k; }
      } else {
        turns.push({ at: cum[k], delta: delta, idx: k });
      }
    }
    return { title: title, latlngs: latlngs, cum: cum, turns: turns, totalM: cum[cum.length - 1] };
  }

  function drawCourse() {
    var map = ensureMap();
    if (!map || !st.course) return;
    var L = window.L;
    if (st.courseLayer) map.removeLayer(st.courseLayer);
    st.courseLayer = L.layerGroup().addTo(map);
    trailClear(); // 코스·길찾기 안내 중에는 녹색 지나온 길 대신 회색 지나간 구간 표시
    var cl = st.course.latlngs;
    var lead = st.course.leadConnector || 0, tail = st.course.tailConnector || 0;
    L.polyline(cl.slice(lead, cl.length - tail), { color: '#7c3aed', weight: 10, opacity: 0.85, smoothFactor: 1.5, lineCap: 'round', lineJoin: 'round' }).addTo(st.courseLayer);
    // 내 위치 → 경로 시작, 경로 끝 → 목적지: 점선 연결선
    var dash = { color: '#7c3aed', weight: 9, opacity: 1, dashArray: '1 14', lineCap: 'round', interactive: false }; // 둥근 점선(잘 보이게)
    if (lead) L.polyline(cl.slice(0, lead + 1), dash).addTo(st.courseLayer);
    if (tail) L.polyline(cl.slice(cl.length - tail - 1), dash).addTo(st.courseLayer);
    // 지나간 구간(출발점 ~ 현재 위치)은 회색으로 덮음 — updatePassedLine 에서 갱신
    st.passedLine = L.polyline([], { color: '#9ca3af', weight: 10, opacity: 0.95, smoothFactor: 1.5, lineCap: 'round', lineJoin: 'round' }).addTo(st.courseLayer);
    st.passedAt = -1;
    var first = st.course.latlngs[0], lastP = st.course.latlngs[st.course.latlngs.length - 1];
    L.circleMarker(first, { radius: 6, color: '#fff', weight: 2, fillColor: '#22c55e', fillOpacity: 1 }).addTo(st.courseLayer);
    L.circleMarker(lastP, { radius: 6, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: 1 }).addTo(st.courseLayer);
    if (st.trail) st.trail.bringToFront();
    if (!st.lastFix) map.fitBounds(L.latLngBounds(st.course.latlngs), { padding: [16, 16] });
    var empty = $('outdMapEmpty');
    st.remainM = null;
    if (empty) {
      empty.style.display = 'none';
      empty.classList.remove('is-dest');
      empty.__destHtml = '';
    }
    renderDestCard(); // 길찾기 목적지면 '○○ 경로로 안내합니다 · 도착 예정 시간'
    var nav = $('outdNav');
    if (nav) nav.style.display = 'flex';
    setText('outdNavText', st.course.title ? st.course.title : '코스를 따라 이동하세요');
    setText('outdNavRemain', (st.course.totalM / 1000).toFixed(1) + ' km');
    setText('outd-ui-remain', (st.course.totalM / 1000).toFixed(st.course.totalM < 10000 ? 2 : 1));
    updateRerouteBtn();
  }

  /** (호환) 최근 맵매칭 결과를 { idx, dist } 로 — idx 는 선분 끝 꼭짓점 */
  function nearestCourseIdx() {
    var m = st.match;
    return m ? { idx: m.seg, dist: m.d } : { idx: -1, dist: Infinity };
  }

  /**
   * 회전 안내 거리(2026-10-21) — 고정 거리 대신 "회전까지 남은 시간" 기준(가민·티맵 방식), 걷기는 짧게
   *  pre: 미리 알림(음성만), card: 큰 회전 카드·지도 확대 + 알림, near: "곧 ○회전"
   */
  function turnDistances() {
    var v = Math.max(st.speedKmh / 3.6, navIsWalk() ? 1.3 : 4);
    if (navIsWalk()) return { show: 200, pre: 0, card: 60, near: 15 };
    return {
      show: 400,
      pre: clampN(v * 30, 200, 400), // 약 30초 전
      card: clampN(v * 15, 100, 250), // 약 15초 전
      near: clampN(v * 5, 25, 60) // 약 5초 전
    };
  }

  function turnWord(delta) {
    var a = Math.abs(delta);
    var side = delta > 0 ? '우' : '좌';
    if (a >= 135) return side + '측 유턴';
    if (a >= 60) return side + '회전';
    return side + '측 방향';
  }

  /* ---------- 회전 지점 확대 안내(2026-10-19) ----------
   * 다음 회전이 150m 안에 들어오면: 지도 위 큰 회전 화살표 카드(꺾이는 각도대로) + 남은 거리,
   * 지도에 회전 구간(앞뒤 40m) 노란 강조선·화살촉, 지도 확대(따라가기 중일 때), 150m·40m 진동 */
  function pointAtDist(D) {
    var c = st.course;
    var lo = 0, hi = c.cum.length - 1;
    D = Math.max(0, Math.min(c.totalM, D));
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (c.cum[mid] < D) lo = mid + 1; else hi = mid;
    }
    var i = Math.max(1, lo);
    var a = c.latlngs[i - 1], b = c.latlngs[i];
    var seg = c.cum[i] - c.cum[i - 1];
    var t = seg > 0 ? (D - c.cum[i - 1]) / seg : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /**
   * 회전 안내 카드 화살표(녹색·황색 카드 공통, 2026-10-21 티맵·카카오내비 방식)
   * - 교차로의 다른 길(직진·반대쪽)은 반투명 흰 도로로 깔아 교차로 모양을 보여 주고
   * - 진행할 길은 일정한 굵기 몸통이 둥글게 꺾여 각진 넓은 화살촉으로 이어짐(몸통·화살촉 이음매 없음)
   * - 위→아래 흰색 그라데이션 + 짙은 얇은 테두리 + 아래쪽 그림자 → 녹색·주황 배경 모두 또렷
   */
  function turnArrowSvg(delta) {
    var f = function (n) { return n.toFixed(1); };
    var BODY = 13; // 몸통 굵기
    var HEAD_LEN = 24, HEAD_HALF = 18; // 화살촉 길이·반폭
    var CTX = 'rgba(255,255,255,0.26)';
    var EDGE = 'rgba(0,0,0,0.30)'; // 테두리
    var SHADOW = 'rgba(0,0,0,0.22)';
    var FILL = 'url(#outdArrowFill)';
    function stroke(d, w, color, dy) {
      return '<path d="' + d + '"' + (dy ? ' transform="translate(0 ' + dy + ')"' : '') + ' fill="none" stroke="' + color +
        '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"/>';
    }
    function headPts(tx, ty, ux, uy) {
      var px = -uy, py = ux;
      var bx = tx - ux * HEAD_LEN, by = ty - uy * HEAD_LEN;
      return f(tx) + ',' + f(ty) + ' ' + f(bx + px * HEAD_HALF) + ',' + f(by + py * HEAD_HALF) + ' ' +
        f(bx + ux * 3) + ',' + f(by + uy * 3) + ' ' + // 밑변 가운데를 살짝 안쪽으로(티맵식 날렵한 화살촉)
        f(bx - px * HEAD_HALF) + ',' + f(by - py * HEAD_HALF);
    }
    function poly(pts, fill, strokeColor, sw, dy) {
      return '<polygon points="' + pts + '"' + (dy ? ' transform="translate(0 ' + dy + ')"' : '') + ' fill="' + fill +
        '" stroke="' + strokeColor + '" stroke-width="' + sw + '" stroke-linejoin="round"/>';
    }
    /** 그림자 → 테두리 → 흰 화살표 순서로 겹쳐 그림 */
    function arrow(body, hp) {
      return stroke(body, BODY + 4, SHADOW, 2.5) + poly(hp, SHADOW, SHADOW, 4, 2.5) +
        stroke(body, BODY + 3, EDGE) + poly(hp, EDGE, EDGE, 3.5) +
        stroke(body, BODY, FILL) + poly(hp, FILL, FILL, 1.2);
    }
    var svg = '<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true">' +
      '<defs><linearGradient id="outdArrowFill" x1="0" y1="0" x2="0" y2="100" gradientUnits="userSpaceOnUse">' +
      '<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e3eaf2"/></linearGradient></defs>';
    if (Math.abs(delta) >= 135) {
      // 유턴: 올라가서 반원으로 돌아 내려오는 U 화살표(좌유턴은 좌우 대칭)
      var right = delta > 0;
      var fx = function (x) { return right ? x : 100 - x; };
      var u = 'M ' + fx(30) + ' 94 L ' + fx(30) + ' 42 A 22 22 0 0 ' + (right ? 1 : 0) + ' ' + fx(74) + ' 42 L ' + fx(74) + ' 62';
      return svg + stroke('M ' + fx(30) + ' 50 L ' + fx(30) + ' 6', 12, CTX) +
        arrow(u, headPts(fx(74), 86, 0, 1)) + '</svg>';
    }
    var a = Math.max(-170, Math.min(170, delta)) * Math.PI / 180;
    var ux = Math.sin(a), uy = -Math.cos(a);
    var jx = 50, jy = 58; // 교차로 중심
    var reach = 42; // 교차로에서 화살촉 끝까지
    var tx = jx + ux * reach, ty = jy + uy * reach;
    var ex = tx - ux * (HEAD_LEN - 3), ey = ty - uy * (HEAD_LEN - 3); // 몸통 끝은 화살촉 안쪽까지(이음매 없음)
    var R = 16; // 꺾이는 곳 둥글기
    var body = 'M 50 96 L 50 ' + f(jy + R) + ' Q 50 ' + f(jy) + ' ' + f(jx + ux * R) + ' ' + f(jy + uy * R) + ' L ' + f(ex) + ' ' + f(ey);
    var ctx = '';
    if (Math.abs(delta) >= 20) ctx += stroke('M 50 ' + jy + ' L 50 6', 12, CTX); // 직진 길
    if (Math.abs(delta) >= 50) ctx += stroke('M 50 ' + jy + ' L ' + (delta > 0 ? 6 : 94) + ' ' + jy, 12, CTX); // 반대쪽 길
    return svg + ctx + arrow(body, headPts(tx, ty, ux, uy)) + '</svg>';
  }

  function turnBigEl() {
    var el = $('outdTurnBig');
    if (el) return el;
    var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
    if (!wrap) return null;
    el = document.createElement('div');
    el.id = 'outdTurnBig';
    el.className = 'outd-turn-big';
    el.innerHTML = '<div class="outd-turn-big__arrow"></div><div class="outd-turn-big__info"><b class="outd-turn-big__dist"></b><span class="outd-turn-big__word"></span></div>';
    wrap.appendChild(el);
    return el;
  }

  function showTurnBig(turn, dm, TD) {
    var nearM = TD && TD.near ? TD.near : 40;
    var el = turnBigEl();
    if (!el) return;
    if (st.turnBigIdx !== turn.idx) {
      st.turnBigIdx = turn.idx;
      el.querySelector('.outd-turn-big__arrow').innerHTML = turnArrowSvg(turn.delta);
      el.querySelector('.outd-turn-big__word').textContent = turnWord(turn.delta);
      st.turnBuzz = {};
    }
    var dist = navDistM(dm) + 'm';
    var distEl = el.querySelector('.outd-turn-big__dist');
    if (distEl.textContent !== dist) distEl.textContent = dist;
    el.classList.toggle('is-near', dm <= nearM);
    if (el.style.display !== 'flex') { el.style.display = 'flex'; placeExpStats(); }
    // 카드 진입 1회·바로 앞(속도 기준 약 5초 전, 걷기 15m) 1회: 진동 + 알림음 + 음성
    var word = turn.text || turnWord(turn.delta);
    if (!st.turnBuzz.far) {
      st.turnBuzz.far = true;
      try { if (navigator.vibrate) navigator.vibrate(150); } catch (e) {}
      cue('turnFar', voiceDist(dm) + ' 후 ' + word);
    }
    if (dm <= nearM && !st.turnBuzz.near) {
      st.turnBuzz.near = true;
      try { if (navigator.vibrate) navigator.vibrate([120, 80, 120]); } catch (e) {}
      cue('turnNear', '곧 ' + turnWord(turn.delta));
    }
    drawTurnOnMap(turn);
    if (st.follow && st.map && st.lastFix && st.map.getZoom() < TURN_ZOOM && !st.turnZoomed) {
      st.turnZoomed = true;
      st.zoomBeforeTurn = st.map.getZoom();
      zoomKeepMe(TURN_ZOOM);
    }
  }

  function hideTurnBig() {
    var el = $('outdTurnBig');
    if (el && el.style.display !== 'none') el.style.display = 'none';
    st.turnBigIdx = null;
    clearTurnOnMap();
    if (st.turnZoomed && st.map && st.follow) {
      zoomKeepMe(st.zoomBeforeTurn || 16);
    }
    st.turnZoomed = false;
  }

  /*
   * 분기점 화살표(2026-10-20) — 티맵·카카오내비 방식: 코스 위에 [그림자 → 짙은 남색 테두리 → 흰 몸통] 굵은 화살표,
   * 끝에 넓은 흰 화살촉(같은 남색 테두리). 화살촉은 화면 픽셀 크기로 그려 확대·축소(zoomend) 때 다시 계산.
   */
  var TURN_ARROW_BACK_M = 35, TURN_ARROW_FWD_M = 28;
  function drawTurnOnMap(turn) {
    if (!st.map || st.turnLayerIdx === turn.idx) return;
    clearTurnOnMap();
    st.turnLayerIdx = turn.idx;
    st.turnLayerTurn = turn;
    renderTurnArrow();
    if (!st.turnZoomBound) {
      st.turnZoomBound = true;
      st.map.on('zoomend', function () { if (st.turnLayerTurn) renderTurnArrow(); });
    }
  }

  function renderTurnArrow() {
    var turn = st.turnLayerTurn;
    if (!st.map || !turn) return;
    var L = window.L;
    var map = st.map;
    if (st.turnLayer) map.removeLayer(st.turnLayer);
    st.turnLayer = L.layerGroup().addTo(map);
    var pts = [];
    for (var dd = -TURN_ARROW_BACK_M; dd <= TURN_ARROW_FWD_M; dd += 4) pts.push(pointAtDist(turn.at + dd));
    // 화살촉 방향: 마지막 구간
    var e1 = map.latLngToLayerPoint(pts[pts.length - 2]);
    var e2 = map.latLngToLayerPoint(pts[pts.length - 1]);
    var vx = e2.x - e1.x, vy = e2.y - e1.y;
    var len = Math.sqrt(vx * vx + vy * vy) || 1;
    vx /= len; vy /= len;
    var px = -vy, py = vx; // 수직
    var headLen = 20, headHalf = 15;
    // 몸통은 화살촉 밑변까지만(겹침 없이 깔끔하게)
    var bodyEnd = map.layerPointToLatLng(L.point(e2.x - vx * 2, e2.y - vy * 2));
    var body = pts.slice(0, -1).concat([bodyEnd]);
    var tip = L.point(e2.x + vx * headLen, e2.y + vy * headLen);
    var bl = L.point(e2.x + px * headHalf, e2.y + py * headHalf);
    var br = L.point(e2.x - px * headHalf, e2.y - py * headHalf);
    var head = [map.layerPointToLatLng(tip), map.layerPointToLatLng(bl), map.layerPointToLatLng(br)];
    var opt = { lineCap: 'round', lineJoin: 'round', interactive: false };
    // 그림자
    L.polyline(body, Object.assign({ color: '#000000', weight: 19, opacity: 0.22 }, opt)).addTo(st.turnLayer);
    L.polygon(head, { color: '#000000', weight: 7, opacity: 0.22, fillColor: '#000000', fillOpacity: 0.22, lineJoin: 'round', interactive: false }).addTo(st.turnLayer);
    // 남색 테두리
    L.polyline(body, Object.assign({ color: '#1e3a8a', weight: 15, opacity: 1 }, opt)).addTo(st.turnLayer);
    L.polygon(head, { color: '#1e3a8a', weight: 5, opacity: 1, fillColor: '#1e3a8a', fillOpacity: 1, lineJoin: 'round', interactive: false }).addTo(st.turnLayer);
    // 흰 몸통·화살촉
    L.polyline(body, Object.assign({ color: '#ffffff', weight: 9, opacity: 1 }, opt)).addTo(st.turnLayer);
    L.polygon(head, { color: '#ffffff', weight: 1, opacity: 1, fillColor: '#ffffff', fillOpacity: 1, lineJoin: 'round', interactive: false }).addTo(st.turnLayer);
  }

  function clearTurnOnMap() {
    if (st.turnLayer && st.map) st.map.removeLayer(st.turnLayer);
    st.turnLayer = null;
    st.turnLayerIdx = null;
    st.turnLayerTurn = null;
  }

  /** 코스 위 진행 거리(here, m)까지를 회색으로 — 5m 이상 나아갔을 때만 다시 그림 */
  function updatePassedLine(here, lat, lng) {
    var c = st.course;
    if (!c || !st.passedLine) return;
    if (st.passedAt >= 0 && Math.abs(here - st.passedAt) < 5) return;
    st.passedAt = here;
    var pts = [];
    for (var i = 0; i < c.cum.length && c.cum[i] <= here; i++) pts.push(c.latlngs[i]);
    var tip = snapToCourse(lat, lng) || pointAtDist(here);
    pts.push(tip);
    st.passedLine.setLatLngs(pts.length >= 2 ? pts : []);
  }

  var LOCK_ACQUIRE_M = 15; // 이 거리 안에 들어오면 경로에 고정
  /**
   * 진행 거리 필터(2026-10-21): 직전 값 + 속도×시간으로 예측한 값과 GPS 맵매칭 값을 섞어(가중 0.45) 앞뒤 출렁임 제거,
   * 움직이는 중(1m/s 이상)에는 뒤로 밀리지 않게 유지. 예측과 30m 넘게 다르면(점프·재탐색) 측정값을 그대로 씀.
   */
  function filterAlong(meas, t) {
    var prev = st.navAlong, prevT = st.navAlongAt;
    var v = Math.max(0, st.speedKmh / 3.6);
    var out = meas;
    if (prev != null && prevT) {
      var dt = clampN((t - prevT) / 1000, 0, 5);
      var pred = prev + v * dt;
      if (Math.abs(meas - pred) < 30) out = pred + (meas - pred) * 0.45;
      if (v >= 1 && out < prev) out = prev;
    }
    out = clampN(out, 0, st.course.totalM);
    st.navAlong = out;
    st.navAlongAt = t;
    return out;
  }

  function updateNavigation(lat, lng, t) {
    if (!st.course || !st.course.latlngs.length) return;
    var c = st.course;
    var m = matchCourse(lat, lng, t || Date.now());
    st.match = m;
    if (!m) return;
    var P = navParams();
    var now = Date.now();
    var nav = $('outdNav');
    var arrow = $('outdNavArrow');
    // 이탈 판정: 기준 거리 밖이 일정 시간(자전거 3초·걷기 5초) 이어질 때만(순간 GPS 튐·교차로 회전은 이탈 아님).
    // 아주 멀면(기준 2배) 바로 이탈. GPS 정확도가 나쁘면(>50m) 판정 보류.
    var badFix = st.lastFix && st.lastFix.acc > 50;
    /*
     * 2026-10-30 잘못 꺾음 빠른 판정(티맵·카카오내비 방식): 경로선에서 조금(자전거 18m·걷기 12m) 벗어났는데
     * 실제 진행 방향이 경로 방향과 70° 넘게 다르고 충분히 빠르게 움직이면(자전거 8·걷기 3 km/h) 1.5초 만에 이탈 확정.
     * (맞게 꺾은 경우는 다음 구간에 바로 붙어 거리가 작으므로 해당 없음)
     */
    var wrongDir = false;
    // 진행 방향은 실제 GPS 이동 방향(st.moveHeading) — st.heading 은 지도 회전값이라 경로 위에서는 경로 방향과 같음
    if (!badFix && m.seg > 0 && st.moveHeading != null && st.speedKmh >= (P.walk ? 3 : 8) && m.d > (P.walk ? 12 : 18)) {
      var a0 = c.latlngs[m.seg - 1], a1 = c.latlngs[m.seg];
      if (a0 && a1) wrongDir = Math.abs(angleDiff(bearing(a0[0], a0[1], a1[0], a1[1]), st.moveHeading)) > 70;
    }
    if ((m.d > P.offM || wrongDir) && !badFix) {
      if (!st.offSince) st.offSince = now;
    } else if (m.d <= P.offM && !wrongDir) {
      st.offSince = 0;
    }
    var holdMs = wrongDir && m.d <= P.offM ? 1500 : P.offHoldMs;
    var offCourse = !!st.offSince && (now - st.offSince >= holdMs || m.d > P.offM * 2);
    // 경로 고정(Route Lock, 2026-10-21 티맵·카카오 방식): ±15m 안에 들어오면 고정하고, 이탈이 확정되기 전까지는
    // GPS 가 흔들려도 내 위치를 항상 코스선 중심(진행 거리 위 점)에 표시. 이탈 확정 시에만 실제 GPS 위치로.
    if (offCourse) st.navLocked = false;
    else if (m.d <= LOCK_ACQUIRE_M) st.navLocked = true;
    var here;
    if (offCourse) {
      here = st.lastOnRouteAlong != null ? st.lastOnRouteAlong : 0; // 아직 코스에 올라탄 적 없으면 출발점 기준(왕복 코스에서 도착점으로 오인 방지)
      st.navAlong = null;
    } else {
      here = filterAlong(m.along, t || now);
    }
    var remainM = Math.max(0, c.totalM - here);
    st.remainM = remainM;
    setText('outdNavRemain', '남은 ' + (remainM / 1000).toFixed(1) + ' km');
    setText('outd-ui-remain', (remainM / 1000).toFixed(remainM < 10000 ? 2 : 1));
    if (nav) nav.classList.toggle('is-off', offCourse);
    if (offCourse) {
      st.onRoute = false; // 이탈 중에는 진행 방향(GPS) 기준으로 지도 회전
      hideTurnBig();
      // 코스로 돌아가는 방향·거리(가민 Off Course 안내)
      var toCourse = bearing(lat, lng, m.lat, m.lng);
      // 길찾기 경로는 이탈 확정 2초 후 자동 재탐색 — 남은 초를 함께 보여 줌
      var rrLeft = c.isRoute && st.offRouteSince && !st.rerouting ? Math.ceil((REROUTE_DELAY_MS - (now - st.offRouteSince)) / 1000) : 0;
      if (!st.rerouting) setText('outdNavText', (c.isRoute ? '경로를 벗어났습니다 · ' : '코스를 벗어났습니다 · ') + navDistM(m.d) + 'm' + (rrLeft > 0 ? ' · ' + rrLeft + '초 후 재탐색' : ''));
      if (!st.offCued && st.speedKmh >= (P.walk ? 1.5 : 3)) { st.offCued = true; cue('off', c.isRoute ? '경로를 벗어났습니다' : '코스를 벗어났습니다'); }
      maybeReroute();
      if (arrow) arrow.style.transform = 'rotate(' + Math.round(toCourse) + 'deg)';
      return;
    }
    if (st.offCued) {
      st.offCued = false;
      cue('reroute', c.isRoute ? '경로로 돌아왔습니다' : '코스로 돌아왔습니다');
    }
    st.offRouteSince = 0;
    st.lastOnRouteAlong = here;
    st.lastOnRouteIdx = m.seg;
    // 길 방향이 항상 화면 위쪽(route-up): 내 위치에서 약 40m 앞 경로 방향 — 멈춰 있어도·출발 전에도 맞춰짐
    st.onRoute = true;
    updatePassedLine(here, lat, lng);
    if (here < c.totalM - 5) {
      // 길 방향: 50m 앞을 보고(작은 지그재그 무시) 천천히 따라가며, 좌우 번갈아 흔들리는 작은 변화는 무시(steadyHeading)
      var pa = pointAtDist(here), pb = pointAtDist(Math.min(c.totalM, here + 50));
      if (hav(pa[0], pa[1], pb[0], pb[1]) > 3) steadyHeading(bearing(pa[0], pa[1], pb[0], pb[1]), 0.35);
    }
    // 도착: 남은 거리 또는 목적지까지 직선거리(걷기 15m·자전거 25m)
    var arriveM = P.walk ? 15 : 25;
    var destPt = c.dest ? [c.dest.lat, c.dest.lng] : c.latlngs[c.latlngs.length - 1];
    if (remainM < arriveM || (remainM < 80 && hav(lat, lng, destPt[0], destPt[1]) < arriveM)) {
      hideTurnBig();
      setText('outdNavText', c.isRoute ? '목적지에 도착했습니다' : '도착 지점입니다');
      if (!c.arrivedCue) { c.arrivedCue = true; cue('arrive', c.isRoute ? '목적지에 도착했습니다' : '코스 도착 지점입니다'); }
      if (arrow) { arrow.textContent = '🏁'; arrow.style.transform = 'none'; }
      return;
    }
    if (arrow && arrow.textContent !== '↑') arrow.textContent = '↑';
    // 다음 회전: 회전 지점을 6m 지날 때까지 유지(지나기 전에 카드가 사라지지 않게)
    var next = null;
    for (var i = 0; i < c.turns.length; i++) {
      if (c.turns[i].at > here - 6) { next = c.turns[i]; break; }
    }
    var TD = turnDistances();
    if (next && next.at - here <= TD.show) {
      var dm = Math.max(0, next.at - here);
      var word = next.text || turnWord(next.delta);
      setText('outdNavText', dm < 10 ? '지금 ' + word : navDistM(dm) + 'm 후 ' + word);
      if (arrow) arrow.style.transform = 'rotate(' + Math.round(Math.max(-150, Math.min(150, next.delta))) + 'deg)';
      // 미리 알림(자전거, 약 30초 전 · 음성만 1회)
      if (TD.pre && dm <= TD.pre && dm > TD.card && st.preCuedTurn !== next.idx) {
        st.preCuedTurn = next.idx;
        cue('turnPre', voiceDist(dm) + ' 앞 ' + word);
      }
      if (dm <= TD.card) showTurnBig(next, dm, TD);
      else hideTurnBig();
    } else {
      hideTurnBig();
      setText('outdNavText', next ? '코스를 따라 직진 · ' + ((next.at - here) / 1000).toFixed(1) + ' km 후 회전' : '코스를 따라 직진');
      if (arrow) arrow.style.transform = 'none';
    }
  }

  /** GPX → [[lat,lng],...] — 내비게이션 정밀도를 위해 줄이지 않고(5m 이내 연속 점만 정리) 최대 30000점 */
  function parseCourseGpx(text) {
    var doc = new DOMParser().parseFromString(String(text || ''), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('GPX 형식이 올바르지 않습니다.');
    var nodes = doc.querySelectorAll('trkpt, rtept');
    var out = [];
    for (var i = 0; i < nodes.length && out.length < 30000; i++) {
      var lat = parseFloat(nodes[i].getAttribute('lat'));
      var lon = parseFloat(nodes[i].getAttribute('lon'));
      if (isNaN(lat) || isNaN(lon)) continue;
      var lp = out[out.length - 1];
      if (lp && hav(lp[0], lp[1], lat, lon) < 5) continue;
      out.push([lat, lon]);
    }
    return out;
  }

  function loadCourseFromUrl(url, title) {
    if (!url) return Promise.resolve();
    setText('outdNavText', '코스맵 불러오는 중...');
    return fetch(url, { cache: 'force-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (txt) { useCourseGpxText(txt, title); })
      .catch(function (e) {
        toast('코스맵을 불러오지 못했습니다: ' + ((e && e.message) || e), 'error');
      });
  }
  /** GPX 글자 → 코스로 등록(즐겨찾기 코스·기기 파일 공통) */
  function useCourseGpxText(txt, title) {
    var latlngs = parseCourseGpx(txt);
    if (latlngs.length < 2) throw new Error('코스 포인트가 없습니다.');
    hideTurnBig();
    st.course = prepareCourse(title || '', latlngs);
    st.courseIdx = 0;
    resetMatch();
    drawCourse();
    if (st.lastFix) updateNavigation(st.lastFix.lat, st.lastFix.lng);
  }

  /* ---------- 길찾기(2026-10-20): 목적지 검색 + 자전거 경로 안내 ----------
   * 검색: 카카오(상호·주소, 현재 위치 우선) → 실패·결과 없으면 Photon(OSM) → Nominatim(OSM).
   * 경로: Valhalla(FOSSGIS 공개 서버) 자전거 모드 — 자전거 통행 금지 도로(자동차 전용·bicycle=no) 자동 제외,
   *   [자전거도로 우선] use_roads 0.2(자전거 도로·한적한 길 선호) / [최단 거리] shortest. 한국어 회전 안내문 사용.
   * 안내: 기존 코스 안내(회전 카드·지도 강조·진동) 재사용, 경로 이탈 10초 이상이면 현재 위치에서 다시 탐색(30초에 1회). */
  var VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
  /** 길찾기 이동 수단: 'bike'(기본) | 'walk' | 'moto'(2026-10-22 오토바이) */
  var travelMode = 'bike';
  var travelModeUserSet = false; // 사용자가 이번에 직접 고른 이동 수단이면 기본값으로 덮지 않음
  /** 기본 이동 수단(2026-10-28): 사용자 카테고리 CYCLE → 자전거, RUN·CYCLE+RUN → 걷기 */
  function defaultTravelModeForUser() {
    try {
      var u = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null') || {};
      var cat = u.sport_category || u.category || '';
      var n = typeof window.normalizeUserSportCategory === 'function' ? window.normalizeUserSportCategory(cat) : String(cat || '').trim().toUpperCase();
      n = String(n || '').toUpperCase();
      if (n === 'RUN' || n === 'CYCLE+RUN' || n === 'CYCLE_RUN') return 'walk';
    } catch (e) {}
    return 'bike';
  }
  var lastDest = null;
  var ICON_STAR_SM = '<svg class="outd-star-ico" viewBox="0 0 24 24" width="16" height="16" fill="#facc15" stroke="#facc15" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.5 5.1 5.6.8-4.05 3.95.96 5.57L12 16.4l-5.01 2.62.96-5.57L3.9 9.5l5.6-.8z"/></svg>';
  var ICON_ALL_CAT = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>';
  var ICON_EDIT_SM = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
  var ICON_TRASH_SM = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/></svg>';
  var ICON_BIKE = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="17" r="3.5"/><circle cx="18.5" cy="17" r="3.5"/><path d="M5.5 17l4-8h6l3 8"/><path d="M9.5 9l3 8h2"/><path d="M14 6h2.5l1 3"/><path d="M8 6h3"/></svg>';
    // 2026-10-22: 사용자 제공 이미지(assets/img/motorcycle.svg, 검정 선 PNG)를 CSS mask 로 글자색(흰 선/회색 선)으로 칠한다
  var ICON_MOTO = '<span class="outd-route__moto-ico" aria-hidden="true"></span>';
  var ICON_WALK = '<span class="outd-route__walk-ico" aria-hidden="true"></span>';
  var PHOTON_URL = 'https://photon.komoot.io/api/';
  var NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

  function decodePolyline6(str) {
    var idx = 0, lat = 0, lng = 0, out = [];
    while (idx < str.length) {
      var b, shift = 0, res = 0;
      do { b = str.charCodeAt(idx++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += res & 1 ? ~(res >> 1) : res >> 1;
      shift = 0; res = 0;
      do { b = str.charCodeAt(idx++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += res & 1 ? ~(res >> 1) : res >> 1;
      out.push([lat / 1e6, lng / 1e6]);
    }
    return out;
  }

  /** Valhalla 회전 종류 → 화살표 각도(+ 오른쪽). 안내하지 않는 종류는 null */
  function maneuverDelta(type) {
    switch (type) {
      case 9: return 35; case 10: return 90; case 11: return 135; case 12: return 170;
      case 13: return -170; case 14: return -135; case 15: return -90; case 16: return -35;
      case 18: case 20: case 23: return 25; case 19: case 21: case 24: return -25;
      case 26: case 27: return 90; // 회전교차로
      default: return null;
    }
  }

  function fetchJson(url, opts) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, 15000);
    return fetch(url, Object.assign({ signal: ctrl ? ctrl.signal : undefined }, opts || {}))
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .finally(function () { clearTimeout(t); });
  }

  /* 카카오 장소·주소 검색(2026-10-20): 카카오맵 JS SDK services(키워드=상호·POI, 주소=지번·도로명).
   * 처음 검색할 때만 SDK 를 불러오고, 실패하거나 결과가 없으면 아래 OSM(Photon/Nominatim) 검색으로 넘어간다. */
  var kakaoMapsPromise = null;
  function loadKakaoMaps() {
    if (window.kakao && window.kakao.maps && window.kakao.maps.services) return Promise.resolve(window.kakao);
    var key = window.STELVIO_KAKAO_JS_KEY;
    if (!key) return Promise.reject(new Error('no kakao key'));
    if (kakaoMapsPromise) return kakaoMapsPromise;
    kakaoMapsPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      s.async = true;
      var t = setTimeout(function () { reject(new Error('kakao timeout')); }, 10000);
      s.onload = function () {
        try {
          window.kakao.maps.load(function () { clearTimeout(t); resolve(window.kakao); });
        } catch (e) { clearTimeout(t); reject(e); }
      };
      s.onerror = function () { clearTimeout(t); reject(new Error('kakao sdk load failed')); };
      document.head.appendChild(s);
    }).catch(function (e) {
      kakaoMapsPromise = null; // 다음 검색에서 다시 시도
      throw e;
    });
    return kakaoMapsPromise;
  }

  function searchKakao(q) {
    var here = st.lastFix;
    return loadKakaoMaps().then(function (kakao) {
      var svc = kakao.maps.services;
      var OK = svc.Status.OK;
      var places = new svc.Places();
      var opt = here ? { location: new kakao.maps.LatLng(here.lat, here.lng), size: 15 } : { size: 15 };
      function kw(page) {
        return new Promise(function (resolve) {
          places.keywordSearch(q, function (data, status) { resolve(status === OK ? data : []); }, Object.assign({ page: page }, opt));
        });
      }
      var addr = new Promise(function (resolve) {
        new svc.Geocoder().addressSearch(q, function (data, status) { resolve(status === OK ? data : []); });
      });
      return Promise.all([addr, kw(1), kw(2)]).then(function (r) {
        var out = [];
        var seen = {};
        function push(item) {
          var k = item.name + '|' + item.lat.toFixed(5) + '|' + item.lng.toFixed(5);
          if (seen[k]) return;
          seen[k] = 1;
          out.push(item);
        }
        r[0].slice(0, 3).forEach(function (a) {
          var road = a.road_address && a.road_address.address_name;
          var bld = a.road_address && a.road_address.building_name;
          push({ name: bld || road || a.address_name, sub: road && road !== a.address_name ? a.address_name : '주소', lat: Number(a.y), lng: Number(a.x) });
        });
        r[1].concat(r[2]).forEach(function (p) {
          var cat = p.category_group_name || String(p.category_name || '').split('>').pop().trim();
          var where = p.road_address_name || p.address_name || '';
          push({ name: p.place_name, sub: [cat, where].filter(Boolean).join(' · '), lat: Number(p.y), lng: Number(p.x) });
        });
        return out.filter(function (x) { return isFinite(x.lat) && isFinite(x.lng); });
      });
    });
  }

  /** @returns {Promise<{ name: string, sub: string, lat: number, lng: number }[]>} */
  function searchPlaces(q) {
    return searchKakao(q).then(function (list) {
      return list.length ? list : searchOsm(q);
    }, function () {
      return searchOsm(q);
    });
  }

  function searchOsm(q) {
    var here = st.lastFix;
    // lang=default: 기기 언어(영문 등)와 무관하게 현지(한글) 이름
    var url = PHOTON_URL + '?limit=8&lang=default&q=' + encodeURIComponent(q) + (here ? '&lat=' + here.lat.toFixed(5) + '&lon=' + here.lng.toFixed(5) : '');
    return fetchJson(url).then(function (d) {
      var list = (d && d.features || []).map(function (f) {
        var p = f.properties || {};
        var c = f.geometry && f.geometry.coordinates;
        if (!c) return null;
        var sub = [p.city || p.county || '', p.district || p.locality || '', p.street ? p.street + (p.housenumber ? ' ' + p.housenumber : '') : '']
          .filter(Boolean).join(' ');
        return { name: p.name || p.street || q, sub: sub, lat: c[1], lng: c[0] };
      }).filter(Boolean);
      if (list.length) return list;
      return fetchJson(NOMINATIM_URL + '?format=jsonv2&limit=8&countrycodes=kr&accept-language=ko&q=' + encodeURIComponent(q)).then(function (n) {
        return (n || []).map(function (x) {
          return { name: x.name || String(x.display_name || '').split(',')[0], sub: String(x.display_name || '').split(',').slice(1, 4).join(','), lat: Number(x.lat), lng: Number(x.lon) };
        });
      });
    });
  }

  /**
   * @param {'bike'|'short'} mode
   * @param {{ heading?: number, via?: {lat:number,lng:number} }} [opt]
   *   heading: 출발 시 진행 방향(°) — 지금 달리는 방향으로 출발하는 경로(바로 유턴 안내 방지)
   *   via: 경유(through) 지점 — 원래 경로 앞쪽에 다시 합류하는 재탐색 후보용
   */
  function fetchBikeRoute(from, to, mode, opt) {
    // 2026-10-24: 자전거·걷기는 카카오 경로 먼저(첫 검색·직접 다시 찾기). 경로 이탈 자동 재탐색(noKakao)·경유지(via)·실패·한도 초과는 기존 방식
    if (KAKAO_MODE[mode] && !(opt && (opt.noKakao || opt.via))) {
      return fetchKakaoRoute(from, to, mode).catch(function (err) {
        if (err && err.message) console.info('[kakao-route] 기본 경로로 전환:', err.message);
        return fetchBikeRouteBase(from, to, mode, opt);
      });
    }
    return fetchBikeRouteBase(from, to, mode, opt);
  }
  function fetchBikeRouteBase(from, to, mode, opt) {
    if (mode === 'walk' || mode === 'walkShort') return fetchWalkRoute(from, to, mode, opt);
    if (/^moto/.test(mode)) return fetchMotoRoute(from, to, mode, opt);
    return fetchValhallaRoute(from, to, mode, opt).then(function (base) {
      return improveBikeRouteSidePath(base, mode);
    });
  }

  /* ---------- 카카오 도보·자전거 경로(2026-10-24) ----------
   * Supabase Edge Function 'kakao-route' 가 카카오 REST(키는 서버 Vault)를 대신 불러 준다.
   * 하루 무료 1,000건(자전거·도보 각각)을 서버가 세고, 같은 출발지 근처 → 같은 목적지는 저장된 결과를 다시 쓴다.
   * 결과는 Valhalla 경로와 같은 모양({latlngs, maneuvers, km, min})으로 바꿔 나머지 화면·안내 로직을 그대로 쓴다.
   */
  var KAKAO_MODE = {
    bike: { api: 'bicycle', mode: 'BIKE_ONLY' },
    short: { api: 'bicycle', mode: 'SHORTEST' },
    walk: { api: 'walk', mode: 'BROAD_FIRST' },
    walkShort: { api: 'walk', mode: 'SHORTEST' },
    // 2026-10-30 오토바이: 카카오 자동차 길찾기(이륜차 + 자동차전용도로 회피) — 도로 추천 = 추천, 최단 거리 = 거리 우선.
    // '이면도로 우선'은 카카오에 같은 옵션이 없어 기존 방식(STELVIO L2)
    moto: { api: 'car', mode: 'RECOMMEND' },
    motoShort: { api: 'car', mode: 'DISTANCE' }
  };
  var kakaoUsage = null;
  var kakaoOff = { bicycle: '', walk: '', car: '' }; // 오늘 한도 초과·서버 없음 → 그날은 바로 기본 경로
  function kakaoDay() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
  function fetchKakaoRoute(from, to, mode) {
    var km = KAKAO_MODE[mode];
    if (kakaoOff[km.api] === kakaoDay()) return Promise.reject(new Error('오늘 카카오 사용 안 함'));
    return loadDualWriteModule().then(function (mod) {
      if (!mod || typeof mod.callSupabaseEdgeAsUser !== 'function') throw new Error('모듈 없음');
      return Promise.race([
        mod.callSupabaseEdgeAsUser('kakao-route', { api: km.api, mode: km.mode, sx: from.lng, sy: from.lat, ex: to.lng, ey: to.lat }),
        new Promise(function (_, rej) { setTimeout(function () { rej(new Error('카카오 응답 지연')); }, 15000); })
      ]);
    }).then(function (d) {
      if (d && d.usage) { kakaoUsage = d.usage; renderKakaoUsage(); }
      if (!d || !d.success || !d.route) {
        if (d && (d.code === 'QUOTA' || d.code === 'NOT_FOUND' || /not found|404/i.test(String(d.error || d.msg || '')))) kakaoOff[km.api] = kakaoDay();
        throw new Error((d && (d.error || d.msg)) || '카카오 경로 없음');
      }
      var rt = kakaoToRoute(d.route, mode, !!d.cached);
      // 오늘 저장된 같은 목적지 경로를 재사용: 출발지가 경로 시작점이 아니면 가장 가까운 경로 점까지 짧게 연결
      var ru = d.reuse;
      if (ru && (ru.idx > 0 || ru.dist > 25)) return spliceKakao(rt, ru.idx, from, mode, null);
      return rt;
    });
  }
  /** 카카오 안내 문구 → 회전 종류(Valhalla maneuver type 번호, maneuverDelta 와 같은 기준) */
  function kakaoTurnType(g) {
    var t = String(g || '');
    var head = t.split(' 후 ')[0];
    if (/유턴/.test(head)) return 13;
    if (/좌회전/.test(head)) return 15;
    if (/우회전/.test(head)) return 10;
    if (/(왼쪽|좌측)/.test(head)) return 16;
    if (/(오른쪽|우측)/.test(head)) return 9;
    return null;
  }
  function kakaoToRoute(r, mode, cached) {
    var maneuvers = [];
    (r.steps || []).forEach(function (s, k) {
      var type = k === 0 ? null : kakaoTurnType(s.g);
      if (type == null) return;
      maneuvers.push({ type: type, begin_shape_index: s.i, instruction: String(s.g).split(' 후 ')[0] });
    });
    var rt = {
      mode: mode,
      latlngs: r.pts,
      maneuvers: maneuvers,
      km: (r.dist || 0) / 1000,
      min: Math.max(1, Math.round((r.time || 0) / 60)),
      kakao: true,
      kakaoCached: cached
    };
    rt.kakaoBase = rt; // 경로 이탈 시 다시 붙을 원래 카카오 경로
    rt.baseStart = 0;
    rt.connLen = 0;
    return rt;
  }
  /**
   * 경로 이탈(카카오 경로): 카카오에 다시 묻지 않고, 지금 위치 → 원래 카카오 경로의 앞쪽 지점까지만 기본 방식(Valhalla)으로 잇고
   * 그 뒤는 원래 카카오 경로를 그대로 쓴다.
   */
  function kakaoRejoinRoute(c, from, rejoinAlong, heading) {
    var k = c.kakao;
    if (!k || !k.base) return Promise.resolve(null);
    var i = 0;
    while (i < c.cum.length - 1 && c.cum[i] < rejoinAlong) i++;
    var bi = i < k.connLen ? k.baseStart : k.baseStart + (i - k.connLen);
    return spliceKakao(k.base, bi, from, c.routeMode, heading);
  }
  /** 지금 위치(from) → 원래 카카오 경로 bi 번 점까지 기본 방식(Valhalla)으로 잇고, 그 뒤는 카카오 경로 그대로 */
  function spliceKakao(base, bi, from, routeMode, heading) {
    bi = Math.max(0, Math.min(base.latlngs.length - 2, bi));
    var to = { lat: base.latlngs[bi][0], lng: base.latlngs[bi][1] };
    var rawMode = routeMode === 'walk' || routeMode === 'walkShort' ? 'walkShort' : /^moto/.test(routeMode || '') ? 'motoShort' : 'short';
    var gap = hav(from.lat, from.lng, to.lat, to.lng);
    if (gap < 25) return Promise.resolve(joinKakao(base, bi, [[from.lat, from.lng], [to.lat, to.lng]], [], gap / 1000, routeMode));
    return fetchValhallaRouteRaw(from, to, rawMode, { heading: heading }).then(function (conn) {
      return joinKakao(base, bi, conn.latlngs.slice(), (conn.maneuvers || []).filter(function (m) { return maneuverDelta(m.type) != null; }), conn.km, routeMode);
    }, function () {
      // 연결 경로를 못 찾으면 지금 위치에서 곧장 경로 점으로(짧은 거리일 때 점선 연결과 같은 효과)
      return joinKakao(base, bi, [[from.lat, from.lng], [to.lat, to.lng]], [], hav(from.lat, from.lng, to.lat, to.lng) / 1000, routeMode);
    });
  }
  function joinKakao(base, bi, cl, mans, connKm, routeMode) {
    var tail = base.latlngs.slice(bi + 1);
    var off = cl.length - 1 - bi; // 원래 경로 번호 → 새 경로 번호
    base.maneuvers.forEach(function (m) {
      if (m.begin_shape_index > bi) mans.push({ type: m.type, begin_shape_index: m.begin_shape_index + off, instruction: m.instruction });
    });
    var tailM = 0;
    for (var j = bi; j < base.latlngs.length - 1; j++) tailM += hav(base.latlngs[j][0], base.latlngs[j][1], base.latlngs[j + 1][0], base.latlngs[j + 1][1]);
    var km = connKm + tailM / 1000;
    return {
      mode: routeMode,
      latlngs: cl.concat(tail),
      maneuvers: mans,
      km: km,
      min: Math.max(1, Math.round(base.min * (km / Math.max(0.01, base.km)))),
      kakao: true,
      kakaoCached: true,
      kakaoBase: base,
      baseStart: bi,
      connLen: cl.length - 1 // 연결 경로 마지막 점 = 원래 경로 bi 번 점
    };
  }
  /** 길찾기 화면 위: 오늘 카카오 무료 사용량 */
  function refreshKakaoUsage() {
    if (!favIsAdmin()) return; // 일반 사용자는 사용량 표시 안 함
    favRpc('fn_kakao_route_usage', {}).then(function (u) { kakaoUsage = u; renderKakaoUsage(); }, function () {});
  }
  function renderKakaoUsage() {
    var el = $('outdKakaoUsage');
    if (!el) return;
    if (!favIsAdmin()) { el.style.display = 'none'; return; } // 관리자 화면에서만 표시
    if (!kakaoUsage) return;
    var lim = Number(kakaoUsage.limit) || 1000;
    function part(label, api) {
      var n = Number(kakaoUsage[api]) || 0;
      var out = kakaoUsage[api + '_exhausted'] || n >= lim;
      // 2026-10-30: 한도는 1k 처럼 짧게(예: 오토바이 1/1k)
      var limTxt = lim >= 1000 && lim % 1000 === 0 ? (lim / 1000) + 'k' : lim.toLocaleString('ko-KR');
      return '<span class="outd-kusage__item' + (out ? ' is-out' : n >= lim * 0.8 ? ' is-warn' : '') + '">' + label + ' <b>' + n.toLocaleString('ko-KR') + '</b>/' + limTxt + '</span>';
    }
    el.innerHTML = '<span class="outd-kusage__title">카카오 경로 사용량</span>' + part('오토바이', 'car') + part('자전거', 'bicycle') + part('걷기', 'walk');
    el.style.display = '';
  }

  /** 오토바이 경로: 고속도로(motorway)가 조금이라도 포함되면 쓰지 않음(한국 오토바이 통행 금지) */
  function fetchMotoRoute(from, to, mode, opt) {
    return fetchValhallaRoute(from, to, mode, opt).then(function (rt) {
      var body = {
        encoded_polyline: rt.shape, shape_match: 'edge_walk', costing: mode === 'motoBack' ? 'motor_scooter' : 'motorcycle',
        filters: { attributes: ['edge.road_class', 'edge.length'], action: 'include' }
      };
      return fetchJson(VALHALLA_URL.replace(/\/route$/, '/trace_attributes') + '?json=' + encodeURIComponent(JSON.stringify(body)))
        .then(function (d) {
          var hw = 0;
          (d && d.edges || []).forEach(function (e) { if (e.road_class === 'motorway') hw += e.length || 0; });
          if (hw > 0.05) throw new Error('고속도로 포함 경로');
          return rt;
        }, function () { return rt; });
    });
  }

  /**
   * 자전거 경로 보완(2026-10-21): 최단 거리(shortest)는 도로 종류를 보지 않아 바로 옆 자전거도로를 두고 차도 중앙선을 따라가고,
   * 자전거도로 우선도 지도상 별도 자전거도로와 연결이 애매하면 차도로 그려진다.
   * → 차도 중앙선이 100m 넘게 남으면 경로를 좌우 16m 옮겨 자전거로 지도 매칭(trace_route) — 나란한 자전거도로가 있으면 그 길로.
   *   실측(최단): 잠실→석촌 중앙선 1.08→0.05km, 시청→광화문 0.66→0.09km, 송파→올림픽공원 1.06→0.11km (거리 +2~7%)
   */
  function improveBikeRouteSidePath(base, mode) {
    return measureBigRoadKm(base, 'bicycle').then(function (k) {
      base.bigRoadKm = k;
      if (k == null || k <= 0.1) return base;
      var limit = mode === 'short' ? 1.1 : 1.15;
      return Promise.all([sideSnapRoute(base, 1, 'bicycle'), sideSnapRoute(base, -1, 'bicycle')]).then(function (sides) {
        var best = base;
        sides.forEach(function (s) {
          if (!s || s.bigRoadKm == null || s.km > base.km * limit) return;
          if (s.bigRoadKm < best.bigRoadKm - 0.05) best = s;
        });
        if (best !== base) best.rawBase = base; // 보정 전 원래 경로(최단 거리 비교용)
        return best;
      });
    }, function () { return base; });
  }

  /* 걷기 경로 보완(2026-10-20): 국내 OSM 은 큰길 인도가 따로 그려지지 않은 곳이 많아 보행자 경로가 차도 중앙선 위에 그려진다.
   * 자전거도로 우선 경로(대부분 자전거·보행자 겸용도로)를 함께 받아, 보행자로 통행 가능한지 확인한 뒤
   * 큰길 중앙선 구간이 더 짧고 거리 차이가 허용 범위 안이면 그쪽을 쓴다. */
  var WALK_CYCLE_MAX_RATIO = { walk: 1.35, walkShort: 1.1 };
  var cycleWalkMemo = { key: '', at: 0, promise: null };

  function walkCycleCandidate(from, to, opt) {
    var key = [from.lat.toFixed(5), from.lng.toFixed(5), to.lat.toFixed(5), to.lng.toFixed(5),
      opt && opt.via ? opt.via.lat.toFixed(5) + ',' + opt.via.lng.toFixed(5) : ''].join('|');
    var now = Date.now();
    if (cycleWalkMemo.key !== key || now - cycleWalkMemo.at > 30000) {
      cycleWalkMemo = {
        key: key,
        at: now,
        promise: fetchValhallaRoute(from, to, 'walkCycle', opt).then(function (rt) {
          return measureBigRoadKm(rt).then(function (bigKm) {
            if (bigKm == null) return null; // 보행자로 매칭 안 되는 경로(보행 불가 구간 포함)는 버림
            rt.bigRoadKm = bigKm;
            return rt;
          });
        }).catch(function () { return null; })
      };
    }
    return cycleWalkMemo.promise;
  }

  /** 경로 중 큰길(간선·보조간선·집산도로) 차도 중앙선 길이(km). 보행자로 매칭 실패 시 null */
  function measureBigRoadKm(rt, costing) {
    var body = {
      encoded_polyline: rt.shape,
      shape_match: 'edge_walk',
      costing: costing || 'pedestrian',
      filters: { attributes: ['edge.use', 'edge.road_class', 'edge.length'], action: 'include' }
    };
    return fetchJson(VALHALLA_URL.replace(/\/route$/, '/trace_attributes') + '?json=' + encodeURIComponent(JSON.stringify(body)))
      .then(function (d) {
        var edges = d && d.edges;
        if (!edges || !edges.length) return null;
        var km = 0;
        edges.forEach(function (e) {
          if ((e.use === 'road' || e.use === 'turn_channel') &&
            ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].indexOf(e.road_class) >= 0) km += e.length || 0;
        });
        return km;
      })
      .catch(function () { return null; });
  }

  function fetchWalkRoute(from, to, mode, opt) {
    var ped = fetchValhallaRoute(from, to, mode, opt);
    return Promise.all([
      ped.then(function (rt) { return measureBigRoadKm(rt).then(function (k) { rt.bigRoadKm = k; return rt; }); }),
      walkCycleCandidate(from, to, opt)
    ]).then(function (r) {
      var p = r[0], c = r[1];
      if (p.bigRoadKm == null) return p;
      var ratio = WALK_CYCLE_MAX_RATIO[mode] || 1.2;
      var best = p;
      // (1) 자전거도로 우선 경로: 큰길 중앙선이 50m 이상 줄고 거리는 허용 범위 안일 때.
      // 인도 우선은 늘어난 거리가 줄어든 중앙선 길이 이하면 1.5배까지 허용(예: 송파→올림픽공원 중앙선 1.3km → 0)
      if (c) {
        var saved = p.bigRoadKm - c.bigRoadKm;
        var withinLen = c.km <= p.km * ratio ||
          (mode === 'walk' && c.km <= p.km * 1.5 && c.km - p.km <= saved);
        if (saved > 0.05 && withinLen) {
          best = {
            mode: mode,
            latlngs: c.latlngs,
            maneuvers: c.maneuvers,
            km: c.km,
            min: Math.round(c.km / 5.1 * 60), // 자전거 시간 대신 걷기 시간(5.1km/h)
            shape: c.shape,
            bigRoadKm: c.bigRoadKm,
            viaCycleway: true
          };
        }
      }
      // (2) 같은 경로를 옆 보행로·자전거도로로: 아직 차도 중앙선이 100m 넘게 남으면, 경로 모양을 오른쪽/왼쪽으로
      //     16m 옮겨 지도 매칭 → 나란한 자전거도로·인도가 있으면 그쪽에 붙는다(강남→선릉 실측 중앙선 2.04→0.12km, 거리 +2%)
      if (best.bigRoadKm == null || best.bigRoadKm <= 0.1) return best;
      return Promise.all([sideSnapRoute(p, 1), sideSnapRoute(p, -1)]).then(function (sides) {
        sides.forEach(function (s) {
          if (!s || s.bigRoadKm == null) return;
          if (s.km > p.km * (mode === 'walkShort' ? 1.1 : 1.2)) return;
          if (s.bigRoadKm < best.bigRoadKm - 0.05) best = s;
        });
        if (best !== p) best.rawBase = p; // 보정 전 원래 경로(최단 거리 비교용)
        return best;
      });
    }, function () { return ped; });
  }

  /** Google polyline(정밀도 1e6, Valhalla 형식) 인코딩 */
  function encodePolyline6(points) {
    var out = '', pLat = 0, pLng = 0;
    function enc(v) {
      v = v < 0 ? ~(v * 2) : v * 2;
      var s = '';
      while (v >= 0x20) { s += String.fromCharCode((0x20 | (v % 32)) + 63); v = Math.floor(v / 32); }
      return s + String.fromCharCode(v + 63);
    }
    points.forEach(function (pt) {
      var la = Math.round(pt[0] * 1e6), lo = Math.round(pt[1] * 1e6);
      out += enc(la - pLat) + enc(lo - pLng);
      pLat = la; pLng = lo;
    });
    return out;
  }

  /**
   * 경로 모양을 진행 방향 오른쪽(side=1)/왼쪽(-1)으로 16m 옮긴 뒤 지도 매칭(trace_route, costing: 걷기 pedestrian·자전거 bicycle).
   * 나란한 인도·자전거도로가 있으면 그 길로, 없으면 원래 도로로 붙는다. 실패·끊김이면 null.
   */
  function sideSnapRoute(base, side, costing) {
    costing = costing === 'bicycle' ? 'bicycle' : 'pedestrian';
    var src = base.latlngs || [];
    if (src.length < 2) return Promise.resolve(null);
    var total = 0, i;
    for (i = 1; i < src.length; i++) total += hav(src[i - 1][0], src[i - 1][1], src[i][0], src[i][1]);
    var step = Math.max(10, total / 1200); // 점 개수 상한(요청 주소 길이)
    var pts = [src[0]];
    for (i = 1; i < src.length; i++) {
      var a = src[i - 1], b = src[i];
      var n = Math.max(1, Math.floor(hav(a[0], a[1], b[0], b[1]) / step));
      for (var k = 1; k <= n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    var OFF = 16;
    // 출발·도착 30m 안은 옮기지 않음(출발점이 내 위치에서 옆으로 밀리지 않게), 그 사이는 서서히
    var cumP = [0];
    for (i = 1; i < pts.length; i++) cumP.push(cumP[i - 1] + hav(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    var totP = cumP[cumP.length - 1];
    var off = pts.map(function (pt, j) {
      var p0 = pts[Math.max(0, j - 1)], p1 = pts[Math.min(pts.length - 1, j + 1)];
      var cos = Math.cos(pt[0] * Math.PI / 180);
      var dy = (p1[0] - p0[0]) * 111320, dx = (p1[1] - p0[1]) * 111320 * cos;
      var L = Math.sqrt(dx * dx + dy * dy) || 1;
      var nx = (dy / L) * side, ny = (-dx / L) * side; // 진행 방향 기준 오른쪽(+)/왼쪽(-) 법선
      var taper = Math.max(0, Math.min(1, (cumP[j] - 30) / 30, (totP - cumP[j] - 30) / 30));
      return [pt[0] + (ny * OFF * taper) / 111320, pt[1] + (nx * OFF * taper) / (111320 * cos)];
    });
    var body = {
      encoded_polyline: encodePolyline6(off),
      costing: costing,
      shape_match: 'map_snap',
      trace_options: { search_radius: 18, gps_accuracy: 6 },
      costing_options: costing === 'bicycle'
        ? { bicycle: { bicycle_type: 'Hybrid', use_roads: 0.2 } }
        : { pedestrian: { walkway_factor: 0.5, sidewalk_factor: 0.5 } },
      language: 'ko-KR',
      units: 'kilometers'
    };
    return fetchJson(VALHALLA_URL.replace(/\/route$/, '/trace_route') + '?json=' + encodeURIComponent(JSON.stringify(body)))
      .then(function (d) {
        var trip = d && d.trip;
        if (!trip || !trip.legs || trip.legs.length !== 1) return null;
        var leg = trip.legs[0];
        var snapped = decodePolyline6(leg.shape);
        /*
         * 2026-10-24: 지도 맞춤(trace_route)이 중간에서 끊긴 경로를 '정상'으로 돌려주는 경우가 있다
         * (가락쌍용 → 크림베이글 광장본점 최단: 7.8km 경로가 1.28km 에서 끊김) → 앱이 더 짧다고 그쪽을 골라
         * 경로가 중간에 끝났다. 출발·도착점까지 이어지고 길이가 크게 줄지 않은 경우만 쓴다.
         */
        if (snapped.length < 2) return null;
        var b0 = src[0], b1 = src[src.length - 1], s0 = snapped[0], s1 = snapped[snapped.length - 1];
        if (hav(b0[0], b0[1], s0[0], s0[1]) > 80 || hav(b1[0], b1[1], s1[0], s1[1]) > 80) return null;
        if (base.km && trip.summary.length < base.km * 0.85) return null;
        var rt = {
          mode: base.mode,
          latlngs: snapped,
          maneuvers: leg.maneuvers || [],
          km: trip.summary.length,
          min: Math.round(trip.summary.time / 60),
          shape: leg.shape,
          viaSidePath: true
        };
        return measureBigRoadKm(rt, costing).then(function (k) { rt.bigRoadKm = k; return rt; });
      })
      .catch(function () { return null; });
  }

  /*
   * 신호 없는 큰길 직진 횡단 피하기(2026-10-22, 백만킬로사이클아카데미 → 천호역 자전거 경로에서 발견)
   *  원인: OSM 에 올림픽로(왕복 7차로, 실제 중앙분리대 있음)가 한 줄 양방향 도로로만 그려져 있고,
   *  양쪽 골목(올림픽로71길 ↔ 맞은편 이면도로)이 올림픽로 위 같은 점에서 만나 '사거리'로 연결돼 있다.
   *  경로 엔진은 분리대를 모르니 골목 → 큰길 가로질러 → 맞은편 골목을 지름길로 안내했다.
   *  → 경로가 지나는 교차점 중 [신호등 없음 · 큰길(간선·보조간선) 교차 · 차도 골목에서 차도 골목으로 큰길 반대편으로 건넘]을 찾아
   *    맞은편 골목 진입부를 제외(exclude_locations)하고 다시 찾는다(최대 2번, 거리 +40% 안).
   *    지도에 그려진 횡단보도·자전거 횡단도(자전거도로·보행로 연결)나 신호 교차로로 건너는 건 그대로 둔다.
   */
  var CROSS_BIG = ['motorway', 'trunk', 'primary', 'secondary'];
  var CROSS_MINOR = ['residential', 'service_other', 'unclassified'];
  var CROSS_ROADLIKE = ['road', 'living_street', 'service_road', 'alley', 'driveway', 'parking_aisle', 'turn_channel', 'track'];
  function findUnsafeCrossings(rt, costing) {
    var body = {
      encoded_polyline: rt.shape,
      shape_match: 'edge_walk',
      costing: costing,
      filters: {
        attributes: ['edge.use', 'edge.road_class', 'edge.begin_heading', 'edge.end_heading', 'edge.begin_shape_index',
          'node.traffic_signal', 'node.intersecting_edge.road_class', 'node.intersecting_edge.begin_heading', 'node.intersecting_edge.use'],
        action: 'include'
      }
    };
    return fetchJson(VALHALLA_URL.replace(/\/route$/, '/trace_attributes') + '?json=' + encodeURIComponent(JSON.stringify(body)))
      .then(function (d) {
        var E = (d && d.edges) || [];
        var pts = rt.latlngs || [];
        var out = [];
        for (var i = 0; i < E.length - 1; i++) {
          var e = E[i], n = E[i + 1], nd = e.end_node || {};
          if (nd.traffic_signal) continue;
          // 골목(주거·이면·소로) → 큰길 가로질러 → 골목만 본다. 집산도로 이상끼리 만나는 곳은 거의 신호 교차로인데
          // 국내 OSM 은 신호등을 교차점이 아닌 정지선 쪽에 그리는 경우가 많아 '신호 없음'으로 잘못 잡히므로 제외(광화문·가락로 실측)
          if (CROSS_MINOR.indexOf(e.road_class) < 0 || CROSS_MINOR.indexOf(n.road_class) < 0) continue;
          if (CROSS_ROADLIKE.indexOf(e.use) < 0 || CROSS_ROADLIKE.indexOf(n.use) < 0) continue; // 횡단보도·자전거도로로 건너는 건 정상
          var bigs = (nd.intersecting_edges || []).filter(function (x) {
            return CROSS_BIG.indexOf(x.road_class) >= 0 && (!x.use || x.use === 'road' || x.use === 'turn_channel');
          });
          if (!bigs.length || e.end_heading == null || n.begin_heading == null) continue;
          var hb = bigs[0].begin_heading;
          var side = function (a) { return Math.sin((a - hb) * Math.PI / 180); };
          var sb = side(e.end_heading + 180), so = side(n.begin_heading);
          if (!(sb * so < 0 && Math.abs(sb) > 0.26 && Math.abs(so) > 0.26)) continue; // 큰길 반대편으로 건너갈 때만
          // 제외 지점: 맞은편 골목으로 8m 들어간 곳(그 골목 구간만 빠지게)
          var k = n.begin_shape_index, node = pts[k];
          if (!node) continue;
          var p = null;
          for (var j = k + 1; j < pts.length; j++) {
            var dj = hav(node[0], node[1], pts[j][0], pts[j][1]);
            if (dj >= 8) { var f = 8 / dj; p = [node[0] + (pts[j][0] - node[0]) * f, node[1] + (pts[j][1] - node[1]) * f]; break; }
            p = pts[j];
          }
          if (p) out.push({ node: node, avoid: p });
        }
        return out;
      }, function () { return []; });
  }

  function fetchValhallaRoute(from, to, mode, opt) {
    if (/^moto/.test(mode)) return fetchValhallaRouteRaw(from, to, mode, opt);
    var costing = mode === 'walk' || mode === 'walkShort' ? 'pedestrian' : 'bicycle';
    var exclude = ((opt && opt.exclude) || []).slice();
    function attempt(rt, tries) {
      return findUnsafeCrossings(rt, costing).then(function (cx) {
        rt.unsafeCrossings = cx.length;
        if (!cx.length || tries >= 2) return rt;
        cx.forEach(function (c) { exclude.push(c.avoid); });
        var o2 = {};
        for (var key in (opt || {})) o2[key] = opt[key];
        o2.exclude = exclude;
        return fetchValhallaRouteRaw(from, to, mode, o2).then(function (rt2) {
          if (rt2.km > rt.km * 1.4 + 0.3) return rt; // 너무 돌아가면 원래 경로
          return attempt(rt2, tries + 1).then(function (r3) {
            return r3.unsafeCrossings <= rt.unsafeCrossings ? r3 : rt;
          });
        }, function () { return rt; });
      });
    }
    return fetchValhallaRouteRaw(from, to, mode, opt).then(function (rt) { return attempt(rt, 0); });
  }

  function fetchValhallaRouteRaw(from, to, mode, opt) {
    opt = opt || {};
    var start = { lat: from.lat, lon: from.lng };
    if (opt.heading != null && isFinite(opt.heading)) {
      start.heading = Math.round(opt.heading);
      start.heading_tolerance = 60;
    }
    var locs = [start];
    if (opt.via) locs.push({ lat: opt.via.lat, lon: opt.via.lng, type: 'through' });
    locs.push({ lat: to.lat, lon: to.lng });
    // 2026-10-20: 걷기(보행자) — 'walk' 인도·보행로 강하게 우선(별도 인도·보행로 0.25, 골목·진입로·주차장 통로 회피),
    // 'walkShort' 걷기 최단: shortest(순수 거리)는 차도 중앙선만 따라가서(서울 구간 실측 97~100%) 쓰지 않고,
    // 인도 가중치 0.5 로 거리 +0~10% 안에서 인도·보행로를 고른다.
    var walking = mode === 'walk' || mode === 'walkShort';
    /*
     * 2026-10-22 오토바이: 한국은 고속도로·자동차전용도로(올림픽대로 등) 오토바이 통행 금지 →
     *  'moto' 도로 추천 = motorcycle + use_highways 0(고속도로·자동차전용 간선 회피, 실측 잠실→여의도 올림픽대로 0km),
     *  'motoShort' 최단 거리 = motorcycle + shortest(고속도로 회피 유지),
     *  'motoBack' 이면도로 우선 = motor_scooter + 큰길 회피(use_primary 0.2) — 2차로·이면도로 위주
     */
    var moto = /^moto/.test(mode);
    var costingName = walking ? 'pedestrian' : moto ? (mode === 'motoBack' ? 'motor_scooter' : 'motorcycle') : 'bicycle';
    var costingOptions = moto
      ? (mode === 'moto'
          ? { motorcycle: { use_highways: 0, use_tolls: 0, use_ferry: 0 } }
          : mode === 'motoShort'
          ? { motorcycle: { use_highways: 0, use_tolls: 0, use_ferry: 0, shortest: true } }
          : { motor_scooter: { use_primary: 0.2, use_hills: 0.5, use_ferry: 0 } })
      : walking
      ? { pedestrian: mode === 'walkShort'
          // 2026-10-21: 걷기 최단은 순수 최단 거리로 찾고, 차도 중앙선 구간은 fetchWalkRoute 가 옆 보행로·자전거도로로 옮긴다
          ? { shortest: true, use_ferry: 0 }
          : { walkway_factor: 0.25, sidewalk_factor: 0.25, alley_factor: 2, driveway_factor: 5, service_factor: 1.5, step_penalty: 10, use_living_streets: 0.6, use_ferry: 0 } }
      : { bicycle: mode === 'short'
          ? { bicycle_type: 'Hybrid', shortest: true }
          : mode === 'walkCycle'
            // 걷기 보완 후보: 차도 대신 자전거도로를 최대한(use_roads 0)
            ? { bicycle_type: 'Hybrid', use_roads: 0, use_living_streets: 0.3, use_hills: 0.5, avoid_bad_surfaces: 0, use_ferry: 0 }
            : { bicycle_type: 'Hybrid', use_roads: 0.2, use_hills: 0.4, avoid_bad_surfaces: 0.3 } };
    var body = {
      locations: locs,
      costing: costingName,
      costing_options: costingOptions,
      language: 'ko-KR',
      units: 'kilometers'
    };
    if (opt.exclude && opt.exclude.length) {
      body.exclude_locations = opt.exclude.map(function (p) { return { lat: p[0], lon: p[1] }; });
    }
    return fetchJson(VALHALLA_URL + '?json=' + encodeURIComponent(JSON.stringify(body))).then(function (d) {
      var trip = d && d.trip;
      if (!trip || trip.status !== 0 || !trip.legs || !trip.legs.length) throw new Error('경로를 찾지 못했습니다.');
      var leg = trip.legs[0];
      return {
        mode: mode,
        latlngs: decodePolyline6(leg.shape),
        maneuvers: leg.maneuvers || [],
        km: trip.summary.length,
        min: Math.round(trip.summary.time / 60),
        shape: leg.shape
      };
    });
  }

  /** 경로를 코스로 등록(회전 안내는 Valhalla 안내문 기준) */
  function useRouteAsCourse(route, dest) {
    hideTurnBig();
    /*
     * 출발점 = 지금 내 위치(2026-10-22): 경로 엔진은 출발점을 가장 가까운 길 위로 옮겨 경로를 시작하므로
     * (공원·건물 앞·길에서 떨어진 곳이면) 경로가 내 위치에서 떨어진 곳부터 그려졌다.
     * → 내 위치 → 경로 시작점, 경로 끝 → 목적지를 점선 연결선으로 이어 출발·도착이 정확히 내 위치·목적지가 되게(티맵·카카오 방식)
     */
    var ll = route.latlngs.slice();
    var lead = 0, tail = 0;
    if (st.lastFix && ll.length) {
      var gs = hav(st.lastFix.lat, st.lastFix.lng, ll[0][0], ll[0][1]);
      if (gs > 3 && gs < 400) { ll.unshift([st.lastFix.lat, st.lastFix.lng]); lead = 1; }
    }
    if (dest && ll.length) {
      var lp = ll[ll.length - 1];
      var ge = hav(lp[0], lp[1], dest.lat, dest.lng);
      if (ge > 3 && ge < 400) { ll.push([dest.lat, dest.lng]); tail = 1; }
    }
    var course = prepareCourse(dest.name, ll);
    course.leadConnector = lead;
    course.tailConnector = tail;
    var turns = [];
    route.maneuvers.forEach(function (m) {
      var delta = maneuverDelta(m.type);
      var i = m.begin_shape_index != null ? m.begin_shape_index + lead : null;
      if (delta == null || i == null || i <= 0 || i >= course.cum.length) return;
      var text = String(m.instruction || '').replace(/\.$/, '');
      turns.push({ at: course.cum[i], delta: delta, idx: i, text: text });
    });
    if (turns.length) course.turns = turns;
    course.isRoute = true;
    course.dest = dest;
    course.routeMode = route.mode;
    course.kakao = route.kakaoBase ? { base: route.kakaoBase, baseStart: route.baseStart || 0, connLen: (route.connLen || 0) + lead } : null;
    st.course = course;
    st.courseIdx = 0;
    resetMatch();
    syncGaugeMode();
    st.offRouteSince = 0;
    st.lastOnRouteIdx = null;
    drawCourse();
    drawDestMarker(dest);
    if (st.lastFix) {
      updateNavigation(st.lastFix.lat, st.lastFix.lng);
      st.follow = true;
      followUser(st.lastFix.lat, st.lastFix.lng, Math.max(st.map ? st.map.getZoom() : 16, 16));
    }
  }

  function drawDestMarker(dest) {
    if (!st.map || !st.courseLayer) return;
    var L = window.L;
    L.marker([dest.lat, dest.lng], {
      icon: L.divIcon({ className: '', html: '<div class="outd-dest-pin">🏁</div>', iconSize: [28, 28], iconAnchor: [14, 26] }),
      interactive: false
    }).addTo(st.courseLayer);
  }

  /*
   * 경로 이탈 재탐색(2026-10-20, 2026-10-30 티맵·카카오내비 방식으로 빠르게)
   *  1) 판정(updateNavigation): GPS 정확도에 맞춘 허용 거리 밖이 자전거 3초·걷기 5초 이어지거나,
   *     잘못 꺾음(진행 방향이 경로와 70°↑ 차이)이면 1.5초, 아주 멀면(허용 거리 2배) 바로 이탈 확정.
   *  2) 이탈 확정 후 2초(REROUTE_DELAY_MS) 뒤 재탐색 — 그 사이 경로로 돌아오면 취소.
   *     멈춰 있으면(휴식·신호 대기) 재탐색 안 함. 경로 쪽으로 빠르게 되돌아오는 중(10m 이상 가까워짐)이면 기다림.
   *  3) 원래 선택한 방식 그대로, 현재 진행 방향으로 출발하는 경로(heading — 바로 유턴 안내 방지)
   *  4) 후보 두 개 비교: ① 원래 경로 앞쪽(자전거 200m·걷기 100m 앞)으로 합류 후 목적지 ② 목적지까지 새 경로
   *     → ①이 ②보다 15% 이내로 길면 ①(고른 경로 유지), 아니면 ②
   *  5) 연속 재탐색 간격: 첫 번째 바로, 2분 안에 반복되면 10초 → 20초(골목을 헤맬 때 재탐색이 쏟아지지 않게).
   *     목적지 150m 안에서는 재탐색 안 함. 결과가 오기 전에 경로로 돌아왔으면 새 경로를 쓰지 않음.
   */
  var REROUTE_DELAY_MS = 2000;
  var REROUTE_STEPS_MS = [0, 10000, 20000];
  /** GPS 가 뜸해도(1초 넘게 안 올 때) 2초가 지나면 재탐색되게 한 번 더 확인 */
  function scheduleRerouteCheck() {
    if (st.rerouteTimer) return;
    st.rerouteTimer = setTimeout(function () {
      st.rerouteTimer = null;
      if (st.offSince && st.course && st.course.isRoute) maybeReroute();
    }, REROUTE_DELAY_MS + 100);
  }
  function maybeReroute() {
    var c = st.course;
    if (!c || !c.isRoute || !st.lastFix || st.rerouting) return;
    var now = Date.now();
    var fix = st.lastFix;
    var r = nearestCourseIdx(fix.lat, fix.lng);
    var destDist = hav(fix.lat, fix.lng, c.dest.lat, c.dest.lng);
    if (destDist < 150) return;
    if (st.speedKmh < (navIsWalk() ? 1.5 : 3)) { st.offRouteSince = 0; return; } // 멈춰 있으면(휴식 등) 재탐색 안 함
    if (!st.offRouteSince) {
      st.offRouteSince = now;
      st.offRouteStartDist = r.dist;
      scheduleRerouteCheck();
      return;
    }
    if (now - st.offRouteSince < REROUTE_DELAY_MS) { scheduleRerouteCheck(); return; }
    // 경로 쪽으로 되돌아오는 중이면(이탈 시점보다 10m 넘게 가까워짐) 조금 더 지켜봄
    if (r.dist < (st.offRouteStartDist || 0) - 10) { st.offRouteStartDist = r.dist; return; }
    // 연속 재탐색 간격(2분 안에 반복되면 점점 길게)
    if (now - (st.lastRerouteAt || 0) > 120000) st.rerouteCount = 0;
    var wait = REROUTE_STEPS_MS[Math.min(st.rerouteCount || 0, REROUTE_STEPS_MS.length - 1)];
    if (now - (st.lastRerouteAt || 0) < wait) return;
    st.lastRerouteAt = now;
    st.rerouteCount = (st.rerouteCount || 0) + 1;
    st.rerouting = true;
    setText('outdNavText', '경로를 다시 찾는 중...');

    var mode = c.routeMode || 'bike';
    var from = { lat: fix.lat, lng: fix.lng };
    // 지금 실제로 가는 방향(GPS 이동 방향)으로 출발하는 경로 — 지도 회전값(st.heading)은 경로 방향일 수 있어 쓰지 않음
    var hd0 = st.moveHeading != null ? st.moveHeading : st.heading;
    var heading = hd0 != null && st.speedKmh >= 5 ? hd0 : null;
    // 합류 지점: 마지막으로 경로 위에 있던 곳에서 약 200m 앞(남은 경로가 짧으면 목적지)
    var baseAlong = st.lastOnRouteAlong != null ? st.lastOnRouteAlong : (r.idx > 0 ? c.cum[r.idx] : 0);
    var rejoinAt = baseAlong + (navIsWalk() ? 100 : 200);
    var via = rejoinAt < c.totalM - 150 ? (function () { var p = pointAtDist(rejoinAt); return { lat: p[0], lng: p[1] }; })() : null;

    // 2026-10-24: 카카오 경로는 카카오에 다시 묻지 않음 — 원래 카카오 경로로 다시 붙는 길(①) vs 기본 방식 새 경로(②)
    var fresh = fetchBikeRoute(from, c.dest, mode, { heading: heading, noKakao: true }).catch(function () { return null; });
    var rejoin = c.kakao && via
      ? kakaoRejoinRoute(c, from, rejoinAt, heading).catch(function () { return null; })
      : via ? fetchBikeRoute(from, c.dest, mode, { heading: heading, via: via }).catch(function () { return null; }) : Promise.resolve(null);
    Promise.all([rejoin, fresh]).then(function (res) {
      var rj = res[0], fr = res[1];
      var pick = null, how = '';
      if (rj && fr) {
        if (rj.km <= fr.km * 1.15) { pick = rj; how = '원래 경로로 합류'; } else { pick = fr; how = '새 경로'; }
      } else {
        pick = rj || fr;
        how = rj ? '원래 경로로 합류' : '새 경로';
      }
      if (!pick) throw new Error('no route');
      if (st.course !== c) return; // 그사이 경로를 지우거나 바꿈
      if (!st.offSince) { setText('outdNavText', '경로로 돌아왔습니다'); return; } // 결과가 오기 전에 경로로 돌아옴
      // 재탐색 안내를 먼저 말하고, 이어서 새 경로의 첫 회전 안내(useRouteAsCourse → showTurnBig)가 뒤따르게
      cue('reroute', '경로를 다시 안내합니다');
      useRouteAsCourse(pick, c.dest);
      st.offRouteSince = 0;
      try { if (navigator.vibrate) navigator.vibrate([80, 60, 80]); } catch (e) {}
      st.offCued = false;
      toast('경로를 다시 안내합니다 · ' + how + ' · ' + pick.km.toFixed(1) + ' km (' + ({ moto: '오토바이 · 도로 추천', motoShort: '오토바이 · 최단 거리', motoBack: '오토바이 · 이면도로 우선', bike: '자전거도로 우선', short: '최단 거리', walk: '도보 · 인도 우선', walkShort: '도보 · 최단 거리' }[mode] || '') + ')', 'info');
    }).catch(function () {
      setText('outdNavText', '경로를 다시 찾지 못했습니다 · 잠시 후 다시 시도합니다');
    }).then(function () {
      st.rerouting = false;
    });
  }

  function routeSheet() {
    var el = $('outdRouteSheet');
    if (el) return el;
    var screen = $(SCREEN_ID);
    el = document.createElement('div');
    el.id = 'outdRouteSheet';
    el.className = 'coachm-picker outd-route outd-light'; // 2026-10-28: 밝은 바탕(가독성)
    el.style.display = 'none';
    el.innerHTML =
      '<div class="coachm-picker__sheet outd-route__sheet">' +
      '<div class="coachm-picker__head"><span class="outd-route__title">길찾기' +
      '<span class="outd-route__modes" role="radiogroup" aria-label="이동 수단">' +
      '<button type="button" class="outd-route__mode" data-travel="moto" role="radio" aria-label="오토바이">' + ICON_MOTO + '</button>' +
      '<button type="button" class="outd-route__mode" data-travel="bike" role="radio" aria-label="자전거">' + ICON_BIKE + '</button>' +
      '<button type="button" class="outd-route__mode" data-travel="walk" role="radio" aria-label="걷기">' + ICON_WALK + '</button>' +
      '</span></span>' +
      '<button type="button" class="coachm-picker__close" data-route-close aria-label="닫기">✕</button></div>' +
      '<form class="outd-route__search" id="outdRouteForm" action="#" role="search"><input id="outdRouteInput" type="search" placeholder="목적지 검색 (장소·주소)" autocomplete="off" enterkeyhint="search">' +
      '<button type="submit" class="outd-route__go">검색</button></form>' +
      '<div class="outd-route__picks"><button type="button" class="outd-route__mappick" data-route-mappick>📍 지도에서 목적지 선택</button>' +
      '<button type="button" class="outd-route__mappick outd-route__subbtn" data-route-subway><span class="outd-route__subico">' + SUBWAY_TRAIN_SVG + '</span>대중교통 경로</button></div>' +
      '<div id="outdKakaoUsage" class="outd-kusage" style="display:none"></div>' +
      '<div id="outdRouteList" class="coachm-picker__list outd-route__list"></div>' +
      '<div class="outd-route__credit" style="display:none">경로: 카카오(오토바이·자전거·걷기) · Valhalla(OSM) · 검색: 카카오 · Photon(OSM)</div>' + // 관리자에게만(2026-10-28)
      '</div>';
    screen.appendChild(el);
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target.closest('[data-route-close]')) { el.style.display = 'none'; return; }
      if (e.target.closest('[data-route-mappick]')) { startDestPick(null); return; }
      if (e.target.closest('[data-route-subway]')) { openSubwayRoute(); return; }
      var mb = e.target.closest && e.target.closest('[data-travel]');
      if (mb) {
        var m = mb.getAttribute('data-travel');
        if (m === travelMode) return;
        travelMode = m;
        travelModeUserSet = true;
        renderTravelModes();
        // 경로 후보를 보고 있었다면 같은 목적지로 새 이동 수단 경로를 다시 찾음
        if (lastDest && $('outdRouteList').querySelector('.outd-route__opt')) chooseDestination(lastDest);
      }
    });
    // 2026-10-22: 입력 도중 자동 검색 없음 — [검색] 버튼 또는 키보드 검색(엔터)으로만 검색
    var input = el.querySelector('#outdRouteInput');
    el.querySelector('#outdRouteForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) { try { input.focus(); } catch (err) {} return; }
      try { input.blur(); } catch (err) {} // 휴대폰 키보드를 내려 결과가 보이게
      runSearch(q);
    });
    return el;
  }

  function renderTravelModes() {
    syncGaugeMode();
    var sheet = $('outdRouteSheet');
    if (!sheet) return;
    Array.prototype.forEach.call(sheet.querySelectorAll('[data-travel]'), function (b) {
      var on = b.getAttribute('data-travel') === travelMode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  var searchSeq = 0;
  /** 길찾기 검색·경로 계산 중 화면 앞 녹색 원 스피너(2026-10-21, 로그인 로딩과 같은 원) */
  function outdBusy(show, msg) {
    var el = $('outdBusyOverlay');
    if (!el && show) {
      el = document.createElement('div');
      el.id = 'outdBusyOverlay';
      el.className = 'phone-verify-overlay outd-busy hidden';
      el.setAttribute('aria-live', 'polite');
      el.innerHTML = '<div class="auth-transition-overlay__inner"><div class="auth-transition-spinner-stage" role="status">' +
        '<div class="auth-transition-spinner-glow" aria-hidden="true"></div>' +
        '<div class="auth-transition-spinner-ring auth-transition-spinner-ring--track" aria-hidden="true"></div>' +
        '<div class="auth-transition-spinner-ring auth-transition-spinner-ring--spin" aria-hidden="true"></div>' +
        '</div><p class="auth-transition-message"></p></div>';
      document.body.appendChild(el);
    }
    if (!el) return;
    if (show) el.querySelector('.auth-transition-message').textContent = msg || '검색 중...';
    el.classList.toggle('hidden', !show);
  }

  function runSearch(q) {
    var seq = ++searchSeq;
    $('outdRouteList').innerHTML = '<div class="coachm-picker__empty">검색 중...</div>';
    outdBusy(true, '장소를 검색하는 중...');
    var busyAt = Date.now();
    searchPlaces(q).then(function (list) {
      if (seq !== searchSeq) return;
      renderRouteList(list);
    }).catch(function () {
      if (seq !== searchSeq) return;
      $('outdRouteList').innerHTML = '<div class="coachm-picker__empty">검색에 실패했습니다. 잠시 후 다시 시도해 주세요.</div>';
    }).then(function () {
      // 너무 빨리 끝나도 0.5초는 보여 줌(깜빡임처럼 보이지 않게)
      setTimeout(function () { if (seq === searchSeq) outdBusy(false); }, Math.max(0, 500 - (Date.now() - busyAt)));
    });
  }

  function renderRouteList(list) {
    var box = $('outdRouteList');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="coachm-picker__empty">' + ($('outdRouteInput').value.trim().length >= 2 ? '검색 결과가 없습니다.' : '가고 싶은 장소나 주소를 입력하세요.') + '</div>';
      return;
    }
    box.innerHTML = '';
    list.forEach(function (p) {
      var item = document.createElement('div');
      item.className = 'coachm-picker__item outd-route__place';
      var d = st.lastFix ? hav(st.lastFix.lat, st.lastFix.lng, p.lat, p.lng) / 1000 : null;
      item.innerHTML = '<span class="outd-route__name"></span><span class="outd-route__sub"></span><span class="coachm-picker__item-min"></span>';
      item.children[0].textContent = p.name;
      item.children[1].textContent = p.sub || '';
      item.children[2].textContent = d != null ? (d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(1) + ' km') : '';
      // 2026-10-30: 검색 결과를 누르면 바로 경로 후보(카카오 경로) — '지도를 눌러 목적지 선택' 화면은 지도에서 직접 고를 때만
      item.addEventListener('click', function () { chooseDestination(p); });
      box.appendChild(item);
    });
  }

  function chooseDestination(dest) {
    var box = $('outdRouteList');
    if (!st.lastFix) {
      box.innerHTML = '<div class="coachm-picker__empty">현재 위치(GPS)를 찾는 중입니다. 잠시 후 다시 선택해 주세요.</div>';
      return;
    }
    lastDest = dest;
    var walk = travelMode === 'walk';
    var moto = travelMode === 'moto';
    var finding = walk ? '도보 경로를 찾는 중...' : moto ? '오토바이 경로를 찾는 중...' : '자전거 경로를 찾는 중...';
    box.innerHTML = '<div class="coachm-picker__empty">' + finding + '</div>';
    var from = { lat: st.lastFix.lat, lng: st.lastFix.lng };
    var hd = { heading: st.speedKmh >= 5 ? st.heading : null };
    var modes = walk ? ['walk', 'walkShort'] : moto ? ['moto', 'motoShort', 'motoBack'] : ['bike', 'short'];
    var reqMode = travelMode;
    outdBusy(true, finding);
    Promise.all(modes.map(function (m) {
      return fetchBikeRoute(from, dest, m, hd).catch(function () { return null; });
    })).then(function (routes) {
      outdBusy(false);
      if (reqMode !== travelMode) return; // 그사이 이동 수단을 바꿨으면 무시
      routes = routes.filter(Boolean);
      /*
       * '최단 거리'가 추천 경로보다 길게 나오지 않게(2026-10-24): 최단 경로도 큰길 구간을 옆 자전거도로·보행로로 옮기는 보정을
       * 하는데 거리가 최대 10% 늘 수 있어, 추천(자전거도로 우선 8.1km)보다 최단(8.2km)이 더 길게 나왔다.
       * → 최단이 추천보다 길면 보정 전 원래 최단 경로, 그것도 길면 추천 경로를 최단으로 함께 보여 준다.
       */
      (function keepShortestShortest() {
        var shortKey = { bike: 'short', walk: 'walkShort', moto: 'motoShort' };
        routes.forEach(function (reco, ri) {
          var sk = shortKey[reco.mode];
          if (!sk) return;
          var si = -1;
          routes.forEach(function (r, i) { if (r.mode === sk) si = i; });
          if (si < 0) return;
          var sh = routes[si];
          if (sh.km <= reco.km + 0.005) return;
          var pick = sh.rawBase && sh.rawBase.km < sh.km ? sh.rawBase : sh;
          if (pick.km > reco.km + 0.005) {
            pick = {};
            for (var key in reco) pick[key] = reco[key];
            pick.sameAsReco = true;
          }
          pick.mode = sk;
          routes[si] = pick;
        });
      })();
      if (!routes.length) {
        box.innerHTML = '<div class="coachm-picker__empty">' + (walk ? '걸어서 갈 수 있는 경로를 찾지 못했습니다.' : moto ? '오토바이로 갈 수 있는(고속도로 제외) 경로를 찾지 못했습니다.' : '자전거로 갈 수 있는 경로를 찾지 못했습니다.') + '</div>';
        return;
      }
      box.innerHTML = '<div class="outd-route__dest">🏁 ' + escHtml(dest.name) + '</div>';
      routes.forEach(function (rt) {
        var item = document.createElement('div');
        var reco = rt.mode === 'bike' || rt.mode === 'walk' || rt.mode === 'moto';
        var optName = rt.mode === 'bike' ? '🚲 자전거도로 우선 <em>추천</em>'
          : rt.mode === 'walk' ? '🚶 인도 우선 <em>추천</em>'
          : rt.mode === 'moto' ? '도로 추천 <em>추천</em>'
          : rt.mode === 'motoShort' ? '최단 거리'
          : rt.mode === 'motoBack' ? '이면도로 우선'
          : '📏 최단 거리';
        item.className = 'coachm-picker__item outd-route__opt' + (reco ? ' is-reco' : '');
        item.setAttribute('data-km', String(Math.round(rt.km * 1000) / 1000)); // 정확한 거리(확인용)
        item.innerHTML =
          '<span class="outd-route__optname">' + optName + '</span>' +
          '<span class="outd-route__optinfo">' + rt.km.toFixed(1) + ' km · 약 ' + rt.min + '분' +
          // 2026-10-28: 경로 출처 표시 — 카카오 경로 = STELVIO L1, 그 외(STELVIO 자체 경로 계산) = STELVIO L2
          (rt.kakao ? ' · STELVIO L1' : ' · STELVIO L2') +
          (rt.sameAsReco ? ' · 추천 경로와 같음' : rt.viaCycleway ? ' · 자전거도로(겸용) 경유' : rt.viaSidePath ? (rt.mode === 'bike' || rt.mode === 'short' ? ' · 길옆 자전거도로' : ' · 길옆 보행로·자전거도로') : '') + '</span>';
        item.addEventListener('click', function () {
          unlockAudio();
          $('outdRouteSheet').style.display = 'none';
          useRouteAsCourse(rt, dest);
          toast('길안내를 시작합니다 · ' + rt.km.toFixed(1) + ' km', 'success');
        });
        box.appendChild(item);
      });
    });
  }

  function escHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  window.openOutdoorRouteSearch = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    if (!travelModeUserSet) travelMode = defaultTravelModeForUser();
    var el = routeSheet();
    var credit = el.querySelector('.outd-route__credit');
    if (credit) credit.style.display = favIsAdmin() ? '' : 'none'; // 경로·검색 출처 줄은 관리자에게만
    renderTravelModes();
    el.style.display = 'flex';
    renderKakaoUsage();
    refreshKakaoUsage();
    var input = $('outdRouteInput');
    renderRouteList([]);
    if (!(e && e.noFocus)) setTimeout(function () { try { input.focus(); } catch (err) {} }, 50);
  };

  /* ---------- ROUTE 즐겨찾기(2026-10-23) ----------
   * 오른쪽 아래 별 버튼 → 팝업(내 즐겨찾기 / 공개 장소 목록 + 등록하기).
   * 등록하기 → 지도를 눌러 깃발 → 카카오 좌표→행정구역 변환으로 시도·구군을 채운 등록 창(카테고리·장소명·공개 여부).
   * 목록을 누르면 그 위치로 바로 길찾기(경로 선택). 저장은 Supabase RPC(fn_route_fav_*, 본인 확인) — 공개 장소는 좋아요 수 집계.
   */
  var FAV_CATS = [
    // 2026-10-23: 맛집 = 빨간 원 + 흰 포크·나이프(지도 핀·목록·팝업·등록 창 공통)
    { k: 'food', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#ef4444"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#b91c1c" stroke-width="0.8"/><path d="M7.6 5.2v3.6a1.6 1.6 0 0 0 3.2 0V5.2M9.2 5.2v3.4M9.2 10.4v8.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.4 5.2c-1.7.9-2.4 3-2.4 5.6h2.4v8" fill="#fff" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>', l: '맛집' },
    // 2026-10-23: 카페 추가(맛집 오른쪽), 회사 제거 · 2026-10-28: 이모지 대신 같은 형식(갈색 원 + 흰 커피잔)
    { k: 'cafe', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#9a5b2c"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#6f3f1c" stroke-width="0.8"/><path d="M6.8 9.6h8.6v3.4a3.6 3.6 0 0 1-3.6 3.6h-1.4a3.6 3.6 0 0 1-3.6-3.6z" fill="#fff"/><path d="M15.4 10.7h1a1.85 1.85 0 0 1 0 3.7h-1" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M6 18.2h11.8" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/><path d="M9.6 5.2c-.7.8.7 1.4 0 2.3M12.6 5.2c-.7.8.7 1.4 0 2.3" fill="none" stroke="#fff" stroke-width="1.2" stroke-linecap="round"/></svg>', l: '카페' },
    // 2026-10-28: 이모지 대신 매장·맛집과 같은 형식(초록 원 + 흰 카메라)
    { k: 'spot', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#16a34a"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#166534" stroke-width="0.8"/><path d="M9.4 8.2l1.1-1.9h3l1.1 1.9z" fill="#fff"/><rect x="5.4" y="8" width="13.2" height="9.6" rx="1.9" fill="#fff"/><circle cx="12" cy="12.8" r="2.7" fill="none" stroke="#16a34a" stroke-width="1.6"/><circle cx="16.3" cy="10" r="0.7" fill="#16a34a"/></svg>', l: '명소' },
    // 2026-10-27: 매장 추가(명소 오른쪽) · 2026-10-28: 이모지 대신 맛집과 같은 형식(파란 원 + 흰 차양·가게 문)
    { k: 'store', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#2563eb"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#1e40af" stroke-width="0.8"/><path d="M6.8 11.6v6.2h10.4v-6.2" fill="none" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/><rect x="10.5" y="14" width="3" height="3.8" fill="#fff"/><path d="M6 6.4h12l1.2 3.4a1.9 1.9 0 0 1-3.6.6 2 2 0 0 1-3.6 0 2 2 0 0 1-3.6 0 1.9 1.9 0 0 1-3.6-.6z" fill="#fff"/></svg>', l: '매장' },
    // 2026-10-28: 이모지 대신 같은 형식(회청색 원 + 흰 책갈피). 📍는 등록할 때 지도 위치 표시로 사용
    { k: 'etc', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#475569"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#334155" stroke-width="0.8"/><path d="M8.4 5.8h7.2a.9.9 0 0 1 .9.9v11.6l-4.5-3-4.5 3V6.7a.9.9 0 0 1 .9-.9z" fill="#fff"/></svg>', l: '기타' },
    // 2026-10-28: 이모지 대신 같은 형식(보라 원 + 흰 집)
    { k: 'home', e: '<svg class="outd-food-ico" viewBox="0 0 24 24" width="1.2em" height="1.2em" aria-hidden="true"><circle cx="12" cy="12" r="11.2" fill="#7c3aed"/><circle cx="12" cy="12" r="11.2" fill="none" stroke="#5b21b6" stroke-width="0.8"/><path d="M7.3 10.6L12 6.8l4.7 3.8v7.3H7.3z" fill="#fff"/><path d="M5.4 11.6L12 6.1l6.6 5.5" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="10.7" y="13.2" width="2.6" height="4.7" rx="0.4" fill="#7c3aed"/></svg>', l: '집' }
  ]; // 순서 = 등록 창 카테고리 순서(맛집·카페·명소·매장·기타·집)
  function favCat(k) {
    for (var i = 0; i < FAV_CATS.length; i++) if (FAV_CATS[i].k === k) return FAV_CATS[i];
    for (var j = 0; j < FAV_CATS.length; j++) if (FAV_CATS[j].k === 'etc') return FAV_CATS[j]; // 모르는 값(예: 예전 '회사')은 기타로 표시
    return FAV_CATS[0];
  }
  var fav = { filter: { sido: '', sigungu: '', cat: '' }, tab: 'public', items: { mine: null, public: null }, picking: false, flag: null, pickLL: null, region: null, form: null, seq: 0 };

  /** 관리자(grade 1) — 즐겨찾기에 제휴사 지정 가능(서버도 fn_is_admin 으로 재확인) */
  function favIsAdmin() {
    try {
      var g = window.currentUser && window.currentUser.grade;
      if (typeof window.isStelvioAdminGrade === 'function') return window.isStelvioAdminGrade(g);
      return String(g).trim() === '1';
    } catch (e) { return false; }
  }
  /** 제휴사 목록(Firestore affiliates) — 관리자 수정 화면에서만, 한 번만 읽음 */
  /*
   * 2026-10-24: 맥북 Chrome(관리자)에서 Firestore 가 내부 오류 상태("INTERNAL ASSERTION FAILED: Unexpected state")면
   * getDocs 가 즉시 예외를 던져 등록 창을 띄우기 전에 멈췄다(검색 결과를 눌러도 '목록만 사라짐').
   * → 예외·실패 모두 잡고, 실패하면 Firestore REST(ID 토큰)로 다시 읽는다. 끝내 실패하면 빈 목록(등록 창은 정상).
   */
  function parseFavAffiliates(rows) {
    var out = [];
    rows.forEach(function (r) {
      var disc = parseInt(r.discount, 10);
      out.push({ id: r.id, name: String(r.name || '').trim() || '(이름 없음)', discount: !isNaN(disc) && disc > 0 ? disc : null });
    });
    out.sort(function (a, b) { return a.name.localeCompare(b.name, 'ko'); });
    return out;
  }
  function loadFavAffiliatesRest() {
    var cfg = window.__FIREBASE_CONFIG__ || {};
    var u = (window.authV9 && window.authV9.currentUser) || (window.auth && window.auth.currentUser);
    if (!cfg.projectId || !u || typeof u.getIdToken !== 'function') return Promise.resolve([]);
    return u.getIdToken(false).then(function (tok) {
      return fetch('https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(cfg.projectId) +
        '/databases/(default)/documents/affiliates?pageSize=300', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
    }).then(function (r) { return r.ok ? r.json() : { documents: [] }; }).then(function (j) {
      return parseFavAffiliates((j.documents || []).map(function (d) {
        var f = d.fields || {};
        var disc = f.discount ? (f.discount.integerValue || f.discount.doubleValue || f.discount.stringValue) : null;
        return { id: String(d.name || '').split('/').pop(), name: f.name && f.name.stringValue, discount: disc };
      }));
    }).catch(function () { return []; });
  }
  function loadFavAffiliates() {
    if (fav.affPromise) return fav.affPromise;
    fav.affPromise = new Promise(function (resolve) {
      var fns = window._firebaseFirestoreFns, db = window.firestoreV9;
      try {
        if (!fns || !db || typeof fns.getDocs !== 'function' || typeof fns.collection !== 'function') throw new Error('no firestore');
        fns.getDocs(fns.collection(db, 'affiliates')).then(function (snap) {
          var rows = [];
          snap.forEach(function (d) { var x = d.data() || {}; rows.push({ id: d.id, name: x.name, discount: x.discount }); });
          resolve(parseFavAffiliates(rows));
        }, function (err) {
          console.warn('[favAffiliates] Firestore 실패 → REST:', err && err.message);
          loadFavAffiliatesRest().then(resolve);
        });
      } catch (eSync) {
        console.warn('[favAffiliates] Firestore 예외 → REST:', eSync && eSync.message);
        loadFavAffiliatesRest().then(resolve);
      }
    }).then(function (list) {
      if (!list.length) fav.affPromise = null; // 비어 있으면 다음에 다시 시도
      return list;
    });
    return fav.affPromise;
  }
  /** 제휴사 할인율 배지(빨간 톱니 인장 + N% / OFF) — 제휴 할인 화면 배지와 같은 모양 */
  function favDiscountBadge(d, size) {
    d = parseInt(d, 10);
    if (isNaN(d) || d <= 0) return '';
    if (!favDiscountBadge.path) {
      var pts = [], n = 12;
      for (var i = 0; i < n * 2; i++) {
        var r = i % 2 === 0 ? 49 : 39, a = (Math.PI * i) / n - Math.PI / 2;
        pts.push((50 + r * Math.cos(a)).toFixed(2) + ' ' + (50 + r * Math.sin(a)).toFixed(2));
      }
      favDiscountBadge.path = 'M' + pts.join(' L') + ' Z';
    }
    size = size || 30;
    return '<span class="outd-aff-badge" style="width:' + size + 'px;height:' + size + 'px" aria-label="' + d + '% 할인">' +
      '<svg viewBox="0 0 100 100" aria-hidden="true"><path d="' + favDiscountBadge.path + '" fill="#dc2626"/></svg>' +
      '<b style="font-size:' + Math.round(size * 0.29) + 'px">' + d + '%</b><i style="font-size:' + Math.round(size * 0.2) + 'px">OFF</i></span>';
  }

  /**
   * 좋아요 수 표시(2026-10-24): 1,000 미만은 그대로, 1,000 이상은 k(백 단위까지·버림) — 1020 → 1k, 1307 → 1.3k,
   * 1,000,000 이상은 같은 방식으로 M.
   */
  function favLikeText(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    if (n < 1000) return String(n);
    var unit = n >= 1000000 ? 1000000 : 1000;
    var v = Math.floor(n / (unit / 10)) / 10; // 소수 첫째 자리까지 버림
    return (v % 1 === 0 ? String(v) : v.toFixed(1)) + (unit === 1000000 ? 'M' : 'k');
  }

  function favRpc(name, args) {
    return loadDualWriteModule().then(function (mod) {
      if (!mod || typeof mod.callSupabaseRpcAsUser !== 'function') throw new Error('저장 모듈을 불러오지 못했습니다.');
      return mod.callSupabaseRpcAsUser(name, args);
    });
  }

  function favSheet() {
    var el = $('outdFavSheet');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'outdFavSheet';
    el.className = 'coachm-picker outd-route outd-fav outd-light'; // 2026-10-28: 밝은 바탕
    el.style.display = 'none';
    el.innerHTML =
      '<div class="coachm-picker__sheet outd-route__sheet">' +
      '<div class="coachm-picker__head"><span class="outd-route__title">' + ICON_STAR_SM + ' 즐겨찾기</span>' +
      // 2026-10-23: 지역(시도·구군) 선택 — 기본은 전체
      // 2026-10-24: 시도·구군 — 브라우저 기본 목록 대신 STELVIO 어두운 펼침 목록
      '<span class="outd-fav__filters">' +
      '<button type="button" class="outd-fav__dd" data-fav-dd="sido" aria-haspopup="listbox"><span class="outd-fav__dd-label">시도 전체</span><i aria-hidden="true"></i></button>' +
      '<button type="button" class="outd-fav__dd" data-fav-dd="sigungu" aria-haspopup="listbox" disabled><span class="outd-fav__dd-label">구군 전체</span><i aria-hidden="true"></i></button></span>' +
      '<button type="button" class="coachm-picker__close" data-fav-close aria-label="닫기">✕</button></div>' +
      // 2026-10-24: 카테고리 원형 탭(중고랜드와 같은 형식) — 전체·맛집·카페·명소·기타·집
      '<div class="outd-fav__cats" role="tablist" aria-label="카테고리">' +
      [['', ICON_ALL_CAT, '전체'], ['food'], ['cafe'], ['spot'], ['store'], ['etc'], ['home']].map(function (x) {
        var c = x[0] ? favCat(x[0]) : null;
        return '<button type="button" class="outd-fav__cat-tab" data-fav-cat="' + x[0] + '" role="tab">' +
          '<span class="outd-fav__cat-ico">' + (c ? c.e : x[1]) + '</span><span class="outd-fav__cat-label">' + (c ? c.l : x[2]) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="outd-fav__tabs" role="tablist">' +
      '<button type="button" class="outd-fav__tab" data-fav-tab="public" role="tab">공개 장소</button>' +
      '<button type="button" class="outd-fav__tab" data-fav-tab="mine" role="tab">내 즐겨찾기</button>' +
      '</div>' +
      '<div id="outdFavList" class="coachm-picker__list outd-route__list"></div>' +
      '<div class="outd-fav__foot"><button type="button" class="outd-fav__add" data-fav-add>＋ 등록하기</button></div>' +
      '</div>';
    $(SCREEN_ID).appendChild(el);
    el.addEventListener('click', function (e) {
      var t = e.target;
      var ddItem = t.closest('[data-fav-dd-v]');
      if (ddItem) {
        var kind = ddItem.getAttribute('data-fav-dd-kind'), v = ddItem.getAttribute('data-fav-dd-v');
        if (kind === 'sido') { fav.filter.sido = v; fav.filter.sigungu = ''; } else fav.filter.sigungu = v;
        closeFavDd();
        renderFavList();
        return;
      }
      var ddBtn = t.closest('[data-fav-dd]');
      if (ddBtn) { if (!ddBtn.disabled) toggleFavDd(ddBtn.getAttribute('data-fav-dd'), ddBtn); return; }
      if (!t.closest('.outd-fav__ddpop')) closeFavDd();
      if (t === el || t.closest('[data-fav-close]')) { el.style.display = 'none'; return; }
      var catTab = t.closest('[data-fav-cat]');
      if (catTab) { fav.filter.cat = catTab.getAttribute('data-fav-cat'); renderFavList(); return; }
      var tab = t.closest('[data-fav-tab]');
      if (tab) { fav.tab = tab.getAttribute('data-fav-tab'); renderFavTabs(); loadFavList(false); return; }
      if (t.closest('[data-fav-add]')) { el.style.display = 'none'; startFavPick(); return; }
      var hideBtn = t.closest('[data-fav-hide]');
      if (hideBtn) { e.stopPropagation(); toggleFavAdminHidden(hideBtn.getAttribute('data-fav-hide'), hideBtn); return; }
      var appr = t.closest('[data-fav-approve]');
      if (appr) { e.stopPropagation(); approveFavPublic(appr.getAttribute('data-fav-approve'), appr); return; }
      var like = t.closest('[data-fav-like]');
      if (like) { e.stopPropagation(); toggleFavLike(like.getAttribute('data-fav-like'), like); return; }
      var pubBtn = t.closest('[data-fav-pub]');
      if (pubBtn) { e.stopPropagation(); toggleFavPublic(pubBtn.getAttribute('data-fav-pub'), pubBtn); return; }
      var ed = t.closest('[data-fav-edit]');
      if (ed) { e.stopPropagation(); startFavEdit(ed.getAttribute('data-fav-edit')); return; }
      var del = t.closest('[data-fav-del]');
      if (del) { e.stopPropagation(); deleteFav(del.getAttribute('data-fav-del')); return; }
      var item = t.closest('[data-fav-id]');
      if (item) focusFav(item.getAttribute('data-fav-id'));
    });
    return el;
  }
  function renderFavTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('#outdFavSheet [data-fav-tab]'), function (b) {
      var on = b.getAttribute('data-fav-tab') === fav.tab;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  window.openOutdoorFavorites = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    if (fav.picking) cancelFavPick();
    var el = favSheet();
    closeFavDd();
    renderFavTabs();
    el.style.display = 'flex';
    loadFavList(true);
  };

  function favDistText(it) {
    if (!st.lastFix) return '';
    var d = hav(st.lastFix.lat, st.lastFix.lng, it.lat, it.lng) / 1000;
    return d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(1) + ' km';
  }
  function loadFavList(useCache) {
    var box = $('outdFavList');
    if (!box) return;
    var scope = fav.tab;
    if (useCache && fav.items[scope]) renderFavList();
    else box.innerHTML = '<div class="coachm-picker__empty">불러오는 중...</div>';
    var seq = ++fav.seq;
    favRpc('fn_route_fav_list', { p_scope: scope }).then(function (res) {
      if (seq !== fav.seq) return;
      fav.items[scope] = (res && res.items) || [];
      if (scope === fav.tab) renderFavList();
    }).catch(function (err) {
      if (seq !== fav.seq || scope !== fav.tab) return;
      if (!fav.items[scope]) box.innerHTML = '<div class="coachm-picker__empty">목록을 불러오지 못했습니다.<br><small>' + escHtml(err && err.message ? err.message : '') + '</small></div>';
    });
  }
  /** 시도·구군 선택 상자 — 등록된 즐겨찾기(내 것+공개 장소)에 있는 지역만, 구군은 고른 시도 안에서 */
  function renderFavFilterOptions() {
    var b1 = document.querySelector('#outdFavSheet [data-fav-dd=sido]');
    var b2 = document.querySelector('#outdFavSheet [data-fav-dd=sigungu]');
    if (!b1 || !b2) return;
    var all = favAllItems();
    var sidos = {}, sggs = {};
    all.forEach(function (it) {
      if (it.sido) sidos[it.sido] = 1;
      if (it.sido && it.sido === fav.filter.sido && it.sigungu) sggs[it.sigungu] = 1;
    });
    if (fav.filter.sido) sidos[fav.filter.sido] = 1;
    if (fav.filter.sigungu) sggs[fav.filter.sigungu] = 1;
    fav.ddOpts = { sido: Object.keys(sidos).sort(), sigungu: Object.keys(sggs).sort() };
    b1.querySelector('.outd-fav__dd-label').textContent = fav.filter.sido || '시도 전체';
    b2.querySelector('.outd-fav__dd-label').textContent = fav.filter.sigungu || '구군 전체';
    b1.classList.toggle('is-set', !!fav.filter.sido);
    b2.classList.toggle('is-set', !!fav.filter.sigungu);
    b2.disabled = !fav.filter.sido;
  }
  /** 시도·구군 펼침 목록(STELVIO 어두운 테마) — 버튼 바로 아래, 고른 항목 노랑 ✓, 바깥 누르면 닫힘 */
  function closeFavDd() {
    var pop = document.querySelector('#outdFavSheet .outd-fav__ddpop');
    if (pop) pop.remove();
    Array.prototype.forEach.call(document.querySelectorAll('#outdFavSheet [data-fav-dd]'), function (b) { b.classList.remove('is-open'); });
  }
  function toggleFavDd(kind, btn) {
    var sheet = document.querySelector('#outdFavSheet .outd-route__sheet');
    var open = document.querySelector('#outdFavSheet .outd-fav__ddpop');
    var wasSame = open && open.getAttribute('data-kind') === kind;
    closeFavDd();
    if (wasSame || !sheet) return;
    var opts = (fav.ddOpts && fav.ddOpts[kind]) || [];
    var cur = kind === 'sido' ? fav.filter.sido : fav.filter.sigungu;
    var pop = document.createElement('div');
    pop.className = 'outd-fav__ddpop';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('data-kind', kind);
    pop.innerHTML = [''].concat(opts).map(function (v) {
      var label = v || (kind === 'sido' ? '시도 전체' : '구군 전체');
      return '<button type="button" class="outd-fav__dditem' + (v === (cur || '') ? ' is-on' : '') + '" role="option" data-fav-dd-kind="' + kind + '" data-fav-dd-v="' + escHtml(v) + '">' +
        '<span>' + escHtml(label) + '</span><b aria-hidden="true">✓</b></button>';
    }).join('');
    sheet.appendChild(pop);
    var sr = sheet.getBoundingClientRect(), br = btn.getBoundingClientRect();
    pop.style.top = (br.bottom - sr.top + 6) + 'px';
    var w = Math.max(br.width, 150);
    var left = Math.min(br.left - sr.left, sr.width - w - 8);
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.minWidth = w + 'px';
    btn.classList.add('is-open');
  }
  function favMatchesFilter(it) {
    if (fav.filter.cat && (it.category || 'etc') !== fav.filter.cat) return false;
    if (fav.filter.sido && it.sido !== fav.filter.sido) return false;
    if (fav.filter.sigungu && it.sigungu !== fav.filter.sigungu) return false;
    return true;
  }
  /** 시도 이름 비교용 정규화(서울특별시·서울 → 서울, 경상북도·경북 → 경북 등) */
  function favSidoKey(v) {
    var t = String(v || '').replace(/\s+/g, '');
    if (!t) return '';
    var m = { '경상북': '경북', '경상남': '경남', '전라북': '전북', '전북특별자치': '전북', '전라남': '전남', '충청북': '충북', '충청남': '충남' };
    var base = t.replace(/(특별자치도|특별자치시|특별시|광역시|자치도|도)$/, '');
    if (m[base]) return m[base];
    return base.slice(0, 2);
  }
  function ensureFavMySido() {
    var fx = st.lastFix;
    if (!fx || fav.mySidoBusy) return;
    var c = fav.mySido;
    if (c && hav(c.lat, c.lng, fx.lat, fx.lng) < 2000) return;
    fav.mySidoBusy = true;
    var lat = fx.lat, lng = fx.lng;
    reverseRegion(lat, lng).then(function (r) {
      var prev = fav.mySido && fav.mySido.sido;
      fav.mySido = { sido: (r && r.sido) || '', lat: lat, lng: lng };
      if (fav.mySido.sido !== prev && $('outdFavSheet') && $('outdFavSheet').style.display === 'flex') renderFavList();
    }, function () {}).then(function () { fav.mySidoBusy = false; });
  }
  function renderFavList() {
    var box = $('outdFavList');
    renderFavFilterOptions();
    Array.prototype.forEach.call(document.querySelectorAll('#outdFavSheet [data-fav-cat]'), function (b) {
      var on = b.getAttribute('data-fav-cat') === (fav.filter.cat || '');
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var full = fav.items[fav.tab] || [];
    /* 2026-10-25 정렬: ① 내 위치가 속한 시도 → 장소명 가나다, ② 나머지 시도 가나다 → 장소명 가나다.
       시도가 없는 장소는 맨 뒤. 내 시도는 현재 위치를 행정구역으로 바꿔 알아냄(2km 이상 이동 시에만 다시 조회) */
    ensureFavMySido();
    var mySido = favSidoKey(fav.mySido && fav.mySido.sido);
    var list = full.filter(favMatchesFilter).slice().sort(function (a, b) {
      var sa = String(a.sido || ''), sb = String(b.sido || '');
      if (!sa !== !sb) return sa ? -1 : 1;
      if (mySido) {
        var ma = favSidoKey(sa) === mySido, mb = favSidoKey(sb) === mySido;
        if (ma !== mb) return ma ? -1 : 1;
      }
      var c = sa.localeCompare(sb, 'ko');
      if (c) return c;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
    if (full.length && !list.length) {
      box.innerHTML = '<div class="coachm-picker__empty">선택한 조건(' + escHtml([fav.filter.sido, fav.filter.sigungu, fav.filter.cat ? favCat(fav.filter.cat).l : ''].filter(Boolean).join(' · ')) + ')에 ' +
        (fav.tab === 'mine' ? '내 즐겨찾기가' : '공개 장소가') + ' 없습니다.<br><small>지역·카테고리를 \'전체\'로 바꾸면 모든 목록이 보입니다.</small></div>';
      return;
    }
    if (!list.length) {
      box.innerHTML = fav.tab === 'mine'
        ? '<div class="coachm-picker__empty">아직 등록한 즐겨찾기가 없습니다.<br><small>아래 [＋ 등록하기]를 눌러 지도에서 위치를 선택하세요.</small></div>'
        : '<div class="coachm-picker__empty">아직 공개된 장소가 없습니다.<br><small>즐겨찾기를 공개로 저장하면 여기에 보입니다.</small></div>';
      return;
    }
    box.innerHTML = list.map(function (it) {
      var c = favCat(it.category);
      var region = [it.sido, it.sigungu].filter(Boolean).join(' ');
      // 2026-10-27: 등록자 이름은 관리자에게만 표시
      var sub = [c.l, region, fav.tab === 'public' && it.owner_name && favIsAdmin() ? it.owner_name : '', favDistText(it)].filter(Boolean).join(' · ');
      var right;
      if (fav.tab === 'public') {
        // 2026-10-25: 공개 대기 장소(관리자=전체, 요청자=본인 것) — 좋아요 배지 바로 왼쪽에 '공개 대기 중', 관리자는 수동 공개 버튼
        var pend = it.public_status === 'pending';
        // 관리자: '공개 대기 중' 배지를 누르면 바로 공개(별도 버튼 없음)
        right = (pend
          ? (favIsAdmin()
            ? '<button type="button" class="outd-fav__pending is-btn" data-fav-approve="' + it.id + '" aria-label="공개로 전환">⏳ 공개 대기 중</button>'
            : '<span class="outd-fav__pending">⏳ 공개 대기 중</span>')
          : '') +
          '<button type="button" class="outd-fav__like' + (it.liked ? ' is-on' : '') + (it.is_mine ? ' is-mine' : '') + '" data-fav-like="' + it.id + '" aria-label="좋아요">' +
          '<span class="outd-fav__heart">' + (it.liked ? '♥' : '♡') + '</span><b>' + favLikeText(it.like_count) + '</b></button>';
      } else {
        right = (it.is_public ? '<span class="outd-fav__likecnt">♥ ' + favLikeText(it.like_count) + '</span>' : '') +
          '<button type="button" class="outd-fav__pub' + (it.is_public ? ' is-on' : '') + (fav.pubBusy && fav.pubBusy[it.id] ? ' is-busy' : '') + '" data-fav-pub="' + it.id + '" aria-label="공개 여부 바꾸기"' + (fav.pubBusy && fav.pubBusy[it.id] ? ' aria-busy="true"' : '') + '>' + (it.is_public
            ? (it.public_status === 'pending' || it.public_status === 'hidden'
              ? '⏳ 공개 대기 중'
              : '<img class="outd-stv-logo" src="assets/img/stelvio_w.png" alt=""> 공개') // 2026-10-25: 흰색 STELVIO 로고
            : '🔒 비공개') + '</button>' +
          '<button type="button" class="outd-fav__del" data-fav-edit="' + it.id + '" aria-label="수정">' + ICON_EDIT_SM + '</button>';
      }
      // 관리자(공개 장소 탭): 카테고리 아이콘을 누르면 숨김/다시 공개 토글 — 숨긴 장소는 연하게
      var adminHideBtn = fav.tab === 'public' && favIsAdmin();
      var hiddenRow = adminHideBtn && it.admin_hidden;
      return '<div class="coachm-picker__item outd-fav__item' + (hiddenRow ? ' is-admin-hidden' : '') + '" data-fav-id="' + it.id + '">' +
        (adminHideBtn
          ? '<button type="button" class="outd-fav__cat is-btn" data-fav-hide="' + it.id + '" aria-label="' + (it.admin_hidden ? '다시 공개' : '공개 장소에서 숨기기') + '" title="' + (it.admin_hidden ? '숨김 · 눌러서 다시 공개' : '공개 중 · 눌러서 숨기기') + '">' + c.e + '</button>'
          : '<span class="outd-fav__cat" aria-hidden="true">' + c.e + '</span>') +
        '<span class="outd-fav__txt"><span class="outd-fav__namerow"><span class="outd-route__name">' + escHtml(it.name) + '</span>' +
        (Number(it.affiliate_discount) > 0 ? favDiscountBadge(it.affiliate_discount, 36) : '') + '</span>' +
        '<span class="outd-route__sub">' + escHtml(sub) + '</span>' +
        (it.memo ? '<span class="outd-route__sub outd-fav__memo">' + escHtml(it.memo) + '</span>' : '') + '</span>' +
        '<span class="outd-fav__right">' + right + '</span></div>';
    }).join('');
  }
  function findFav(id) {
    var all = favAllItems();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  /** 내 즐겨찾기 공개 ↔ 비공개 (라벨을 눌러 바로 전환) */
  /* 2026-10-25 공개 규칙: 관리자 공개 = 바로 공개 장소, 일반 사용자 공개 = 같은 장소를 즐겨찾기한 사람이 3명 이상일 때 공개(서버 fn_route_fav_list) */
  var FAV_ENDORSE_MIN = 3;
  var FAV_PUBLIC_PENDING_MSG = '공개 장소 표시 조건에 충족시 표시됩니다';
  /** 처리 중인 목록 줄 위에 같은 위치·높이로 녹색 원 스피너 오버레이(2026-10-25, 관리자 공개 전환·숨김) */
  function favRowBusy(id, on) {
    var row = document.querySelector('#outdFavList [data-fav-id="' + id + '"]');
    if (!row) return;
    var ov = row.querySelector('.outd-fav__rowbusy');
    if (!on) { if (ov) ov.parentNode.removeChild(ov); row.classList.remove('is-busy'); return; }
    if (ov) return;
    var size = Math.max(28, Math.min(44, Math.round(row.getBoundingClientRect().height * 0.62)));
    ov = document.createElement('div');
    ov.className = 'outd-fav__rowbusy';
    ov.setAttribute('role', 'status');
    ov.setAttribute('aria-label', '처리 중');
    ov.innerHTML = '<div class="auth-transition-spinner-stage" style="width:' + size + 'px;height:' + size + 'px;margin:0">' +
      '<div class="auth-transition-spinner-glow" aria-hidden="true"></div>' +
      '<div class="auth-transition-spinner-ring auth-transition-spinner-ring--track" aria-hidden="true"></div>' +
      '<div class="auth-transition-spinner-ring auth-transition-spinner-ring--spin" aria-hidden="true"></div></div>';
    row.classList.add('is-busy');
    row.appendChild(ov);
  }
  /** 관리자: 공개 장소 숨김/다시 공개(카테고리 아이콘 토글) */
  function toggleFavAdminHidden(id, btn) {
    if (!favIsAdmin() || btn.__busy) return;
    var it = null;
    (fav.items.public || []).forEach(function (x) { if (x.id === id) it = x; });
    if (!it) return;
    var next = !it.admin_hidden;
    btn.__busy = true;
    favRowBusy(id, true);
    favRpc('fn_route_fav_admin_hide', { p_id: id, p_hidden: next }).then(function () {
      toast(next ? '공개 장소에서 숨겼습니다 · 아이콘을 다시 누르면 공개됩니다' : '다시 공개했습니다', 'info');
      fav.items.public = null;
      return refreshFavMarkers();
    }).catch(function (err) {
      toast(err && err.message ? err.message : '처리하지 못했습니다.', 'error');
    }).then(function () { btn.__busy = false; favRowBusy(id, false); });
  }
  /** 관리자: 조건(등록자 수) 미충족 공개 대기 장소를 수동으로 공개 전환 */
  function approveFavPublic(id, btn) {
    if (!favIsAdmin() || btn.__busy) return;
    btn.__busy = true;
    btn.disabled = true;
    favRowBusy(id, true);
    favRpc('fn_route_fav_admin_approve', { p_id: id, p_on: true }).then(function () {
      toast('공개 장소로 전환했습니다', 'success');
      fav.items.public = null;
      return refreshFavMarkers();
    }).catch(function (err) {
      toast(err && err.message ? err.message : '공개 전환하지 못했습니다.', 'error');
      btn.disabled = false;
    }).then(function () { btn.__busy = false; favRowBusy(id, false); });
  }
  /* 2026-11-01: 공개/비공개 전환 중에는 그 버튼에 녹색 원 스피너 — 버튼마다 따로(여러 개 동시 가능).
   * 목록이 다시 그려져도 유지되도록 상태는 id 기준 fav.pubBusy 에 둔다. */
  function setFavPubBusy(id, on) {
    fav.pubBusy = fav.pubBusy || {};
    if (on) fav.pubBusy[id] = true; else delete fav.pubBusy[id];
    var b = document.querySelector('#outdFavList [data-fav-pub="' + id + '"]');
    if (!b) return;
    b.classList.toggle('is-busy', !!on);
    if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
  }
  function toggleFavPublic(id, btn) {
    var it = null;
    (fav.items.mine || []).forEach(function (x) { if (x.id === id) it = x; });
    if (!it || (fav.pubBusy && fav.pubBusy[id])) return;
    setFavPubBusy(id, true);
    var next = !it.is_public;
    favRpc('fn_route_fav_save', { p: {
      id: it.id, category: it.category, name: it.name, sido: it.sido || '', sigungu: it.sigungu || '',
      address: it.address || '', lat: Number(it.lat), lng: Number(it.lng), is_public: next
    } }).then(function () {
      it.is_public = next;
      if (!next) it.public_status = null;
      else if (favIsAdmin()) it.public_status = 'admin';
      else if (!it.public_status) it.public_status = 'pending';
      setFavPubBusy(id, false);
      fav.items.public = null; // 공개 장소 목록은 다시 불러옴(두 탭에 함께 보이게)
      renderFavList();
      refreshFavMarkers(); // 공개 상태(관리자 즉시·일반 대기)도 다시 받아 표시
      toast(!next ? '비공개로 바꿨습니다 · 내 즐겨찾기에만 보입니다'
        : favIsAdmin() ? '공개로 바꿨습니다 · 공개 장소 목록에도 보입니다'
          : FAV_PUBLIC_PENDING_MSG, 'info');
    }).catch(function (err) {
      setFavPubBusy(id, false);
      toast(err && err.message ? err.message : '바꾸지 못했습니다.', 'error');
    });
  }

  /* --- 지도 위 즐겨찾기 핀(2026-10-23): 내 즐겨찾기(금색) + 다른 사용자 공개 장소(분홍) ---
   * 지도판이 진행 방향으로 회전해도 핀은 똑바로 서 있게 --outd-unrot(회전 반대값)으로 되돌린다.
   * 지도 끌기 핸들러가 포인터를 잡고 있어 핀 자체 클릭은 오지 않음 → 짧게 누른 위치의 핀을 찾아 팝업. */
  function favAllItems() {
    var map = {};
    (fav.items.public || []).forEach(function (x) { map[x.id] = x; });
    (fav.items.mine || []).forEach(function (x) { map[x.id] = x; }); // 내 항목(비공개 포함) 우선
    return Object.keys(map).map(function (k) { return map[k]; });
  }
  function refreshFavMarkers() {
    return Promise.all([
      favRpc('fn_route_fav_list', { p_scope: 'mine' }).then(function (r) { fav.items.mine = (r && r.items) || []; }),
      favRpc('fn_route_fav_list', { p_scope: 'public' }).then(function (r) { fav.items.public = (r && r.items) || []; })
    ]).then(function () {
      renderFavMarkers();
      if ($('outdFavSheet') && $('outdFavSheet').style.display === 'flex') renderFavList();
    }, function () {});
  }
  /**
   * 루트맵 화면이 다시 보일 때마다 즐겨찾기를 새로 읽음(2026-10-27) — 루트맵 버튼 진입, 다른 경로로 화면 전환,
   * 앱을 백그라운드에 두었다가 돌아온 경우 모두. 같은 순간 여러 신호가 겹쳐도 3초에 한 번만 조회.
   */
  var favRefreshAt = 0;
  function scheduleFavRefresh() {
    if (Date.now() - favRefreshAt < 3000) return;
    favRefreshAt = Date.now();
    refreshFavMarkers();
  }
  function renderFavMarkers() {
    var map = st.map, L = window.L;
    if (!map || !L) return;
    if (!fav.layer) {
      fav.layer = L.layerGroup().addTo(map);
      map.on('zoomend', syncFavPinZoom);
      syncFavPinZoom();
      bindFavPickTap();
    }
    fav.layer.clearLayers();
    var all = favAllItems();
    fav.clustered = map.getZoom() < FAV_CLUSTER_BELOW;
    var groups = fav.clustered ? favClusterItems(all, map) : all.map(function (it) { return [it]; });
    fav.groups = {};
    groups.forEach(function (g) {
      var it = g[0];
      if (g.length > 1) fav.groups[it.id] = g.map(function (x) { return x.id; });
      var c = favCat(it.category);
      var kind = it.is_mine ? 'mine' : 'pub';
      var html = '<div class="outd-favpin outd-favpin--' + kind + (it.admin_hidden ? ' is-admin-hidden' : '') + '" data-fav-pin="' + it.id + '"><div class="outd-favpin__in">' +
        '<div class="outd-favpin__body"><span class="outd-favpin__dot">' + c.e + '</span>' +
        (Number(it.affiliate_discount) > 0
          ? '<i class="outd-favpin__affbadge">' + favDiscountBadge(it.affiliate_discount, 24) + '</i>'
          : '') + '</div>' + // 2026-10-24: 공개 장소 STELVIO 로고 배지 제거(제휴 할인율 배지만)
        (g.length > 1 ? '<i class="outd-favpin__cnt">' + g.length + '</i>' : '') +
        // 2026-11-02: 좋아요 배지를 장소명 이름표 안(이름 오른쪽)에 함께 표시
        '<span class="outd-favpin__name"><em class="outd-favpin__nm">' + escHtml(it.name) + (g.length > 1 ? ' 외 ' + (g.length - 1) : '') + '</em>' +
        (it.is_public ? '<span class="outd-favpin__likes' + (it.liked ? ' is-on' : '') + '">♥ ' + favLikeText(it.like_count) + '</span>' : '') +
        '</span></div></div>';
      L.marker([Number(it.lat), Number(it.lng)], {
        icon: L.divIcon({ className: 'outd-favpin-wrap', html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 500
      }).addTo(fav.layer);
    });
    applyFavPinUnrotate(true);
  }
  /** 지도에서 짧게 누른 곳의 즐겨찾기 핀(없으면 null) */
  function favPinAt(x, y) {
    var els = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    for (var i = 0; i < els.length; i++) {
      var pin = els[i].closest && els[i].closest('[data-fav-pin]');
      if (pin) return pin.getAttribute('data-fav-pin');
    }
    return null;
  }
  /*
   * 핀 팝업 이동 수단 원형 탭(2026-10-24): 오토바이·자전거·걷기 — 고를 수 있으면 흰색, 너무 멀면 연한 회색(2026-10-28: 걷기 43km 이상만 불가, 자전거 제한 없음),
   * 고른 수단은 오렌지. 처음엔 길찾기에서 마지막으로 쓴 수단(없거나 못 고르면 가능한 첫 수단).
   */
  var FAV_POP_MODES = [
    { k: 'moto', l: '오토바이', maxKm: Infinity },
    { k: 'bike', l: '자전거', maxKm: Infinity },
    { k: 'walk', l: '걷기', maxKm: 43 } // 43km 미만만(풀코스 마라톤 거리 기준)
  ];
  function favPopModesHtml(it, el) {
    var km = st.lastFix ? hav(st.lastFix.lat, st.lastFix.lng, Number(it.lat), Number(it.lng)) / 1000 : null;
    var ok = {};
    FAV_POP_MODES.forEach(function (m) { ok[m.k] = km == null || km < m.maxKm; });
    var sel = ok[travelMode] ? travelMode : (FAV_POP_MODES.filter(function (m) { return ok[m.k]; })[0] || {}).k || travelMode;
    el.__mode = sel;
    var icon = { moto: ICON_MOTO, bike: ICON_BIKE, walk: ICON_WALK };
    // 2026-10-24: 길찾기 화면 위쪽 이동 수단 탭과 같은 모양(어두운 칸 + 아이콘 버튼) — 선택=흰색, 가능=회색, 불가=흐린 회색
    return '<span class="outd-route__modes outd-favpop__modes" role="radiogroup" aria-label="이동 수단">' + FAV_POP_MODES.map(function (m) {
      var cls = 'outd-route__mode' + (m.k === sel ? ' is-on' : '') + (ok[m.k] ? '' : ' is-disabled');
      return '<button type="button" class="' + cls + '" data-pop-mode="' + m.k + '" role="radio" aria-checked="' + (m.k === sel) + '"' +
        ' aria-label="' + m.l + (ok[m.k] ? '' : ' (거리가 멀어 선택 불가)') + '"' + (ok[m.k] ? '' : ' aria-disabled="true"') + '>' + icon[m.k] + '</button>';
    }).join('') + '</span>';
  }
  function openFavPopup(id, groupIds) {
    var it = null;
    favAllItems().forEach(function (x) { if (x.id === id) it = x; });
    if (!it) return;
    var c = favCat(it.category);
    var el = $('outdFavPop');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdFavPop';
      el.className = 'outd-favpop outd-light'; // 2026-10-28: 밝은 바탕
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (e) {
        var t = e.target;
        /* 2026-10-24: 휴대폰은 핀을 탭한 직후 같은 자리에 '클릭'을 한 번 더 보내는데, 그때 이미 떠 있는 팝업의
           바깥(배경)·버튼이 눌린 것으로 처리돼 팝업이 바로 닫히거나 엉뚱하게 동작했다 → 뜬 직후 0.45초 클릭 무시 */
        if (Date.now() - (el.__openedAt || 0) < 450) { e.preventDefault(); e.stopPropagation(); return; }
        if (t === el || t.closest('[data-pop-close]')) { el.style.display = 'none'; return; }
        var modeBtn = t.closest('[data-pop-mode]');
        if (modeBtn) {
          if (modeBtn.classList.contains('is-disabled')) return;
          el.__mode = modeBtn.getAttribute('data-pop-mode');
          Array.prototype.forEach.call(el.querySelectorAll('[data-pop-mode]'), function (b) {
            var on = b.getAttribute('data-pop-mode') === el.__mode;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
          });
          return;
        }
        var go = t.closest('[data-pop-go]');
        if (go) {
          // 고른 이동 수단으로 길찾기(경로 선택 화면 위 수단 버튼도 같은 수단으로 표시)
          // 팝업에서 고른 수단을 사용자 선택으로 확정(길찾기 화면이 기본 수단으로 되돌리지 않게)
          if (el.__mode) { travelMode = el.__mode; travelModeUserSet = true; renderTravelModes(); }
          el.style.display = 'none';
          goFav(go.getAttribute('data-pop-go'));
          return;
        }
        var lk = t.closest('[data-pop-like]');
        if (lk) {
          var fid = lk.getAttribute('data-pop-like');
          toggleFavLike(fid, lk, function () { openFavPopup(fid, el.__group); });
          return;
        }
        // 2026-10-31: 겹친 핀 목록에서 라디오로 고르면 아래 정보·목적지가 그 장소로
        var pick = t.closest('[data-pop-pick]');
        if (pick) {
          var pid = pick.getAttribute('data-pop-pick');
          if (pid !== el.__id) openFavPopup(pid, el.__group);
        }
      });
    }
    var prevList = el.querySelector('.outd-favpop__group');
    var keepScroll = prevList && el.__group === groupIds ? prevList.scrollTop : 0;
    el.__group = groupIds && groupIds.length > 1 ? groupIds : null;
    el.__id = id;
    var groupHtml = '';
    if (el.__group) {
      groupHtml = '<div class="outd-favpop__grouphd">이 위치의 즐겨찾기 ' + el.__group.length + '곳</div>' +
        '<div class="outd-favpop__group" role="radiogroup" aria-label="겹친 즐겨찾기">' + el.__group.map(function (gid) {
          var g = findFav(gid);
          if (!g) return '';
          var on = gid === id;
          return '<label class="outd-favpop__gi' + (on ? ' is-on' : '') + '" data-pop-pick="' + gid + '">' +
            '<input type="radio" name="outdFavPopPick"' + (on ? ' checked' : '') + '>' +
            '<span class="outd-favpop__gicat">' + favCat(g.category).e + '</span>' +
            '<span class="outd-favpop__giname">' + escHtml(g.name) + '</span>' +
            (g.is_public ? '<em>♥ ' + favLikeText(g.like_count) + '</em>' : '') + '</label>';
        }).join('') + '</div>';
    }
    var region = [it.sido, it.sigungu].filter(Boolean).join(' ');
    var rows = [];
    if (region) rows.push(['지역', region]);
    if (it.address) rows.push(['주소', it.address]);
    if (!it.is_mine && it.owner_name && favIsAdmin()) rows.push(['등록', it.owner_name]); // 등록자: 관리자에게만(2026-10-27)
    var dist = favDistText(it);
    if (dist) rows.push(['거리', '내 위치에서 ' + dist]);
    if (it.memo) rows.push(['메모', it.memo]);
    var likeHtml = it.is_public
      ? (it.is_mine
        ? '<span class="outd-favpop__likes">♥ ' + favLikeText(it.like_count) + '</span>'
        : '<button type="button" class="outd-fav__like' + (it.liked ? ' is-on' : '') + '" data-pop-like="' + it.id + '"><span class="outd-fav__heart">' + (it.liked ? '♥' : '♡') + '</span><b>' + favLikeText(it.like_count) + '</b></button>')
      : '';
    el.innerHTML =
      '<div class="outd-favpop__card" role="dialog" aria-modal="true">' +
      '<div class="outd-favpop__head"><span class="outd-favpop__cat outd-favpop__cat--' + (it.is_mine ? 'mine' : 'pub') + '">' + c.e + '</span>' +
      '<div class="outd-favpop__title"><div class="outd-favpop__namerow"><b>' + escHtml(it.name) + '</b>' +
      (Number(it.affiliate_discount) > 0 ? favDiscountBadge(it.affiliate_discount, 36) : '') + '</div>' +
      (it.affiliate_name ? '<span class="outd-favpop__aff">제휴 · ' + escHtml(it.affiliate_name) + '</span>' : '') +
      '<span>' + c.l + ' · ' + (it.is_mine ? (it.is_public ? (it.public_status === 'pending' || it.public_status === 'hidden' ? '내 장소 · 공개 대기중' : '내 장소 · 공개') : '내 장소 · 비공개') : '공개 장소') + '</span></div>' +
      '<button type="button" class="coachm-picker__close" data-pop-close aria-label="닫기">✕</button></div>' +
      groupHtml +
      '<dl class="outd-favpop__rows">' + rows.map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + escHtml(r[1]) + '</dd></div>'; }).join('') + '</dl>' +
      '<div class="outd-favpop__likerow">' + (likeHtml || '<span></span>') + favPopModesHtml(it, el) + '</div>' +
      '<div class="outd-favpop__btns"><button type="button" class="outd-fav__cancel" data-pop-close>닫기</button>' +
      '<button type="button" class="outd-fav__save" data-pop-go="' + it.id + '">목적지로 안내</button></div>' +
      '</div>';
    var gl = el.querySelector('.outd-favpop__group');
    if (gl && keepScroll) gl.scrollTop = keepScroll;
    if (el.style.display === 'flex' && keepScroll !== undefined && prevList && el.__group) return; // 목록에서 바꿔 고른 경우: 위치·열림 시각 유지
    el.classList.remove('is-bottom');
    el.__openedAt = Date.now();
    el.style.display = 'flex';
  }

  /** 2026-10-24: 즐겨찾기 목록 항목 → 지도에서 그 핀 위치로 이동 + 핀 팝업(길찾기는 팝업의 '목적지로 안내'로) */
  function focusFav(id) {
    var it = findFav(id);
    if (!it) return;
    var favSh = $('outdFavSheet');
    if (favSh) favSh.style.display = 'none';
    var map = st.map || ensureMap();
    var lat = Number(it.lat), lng = Number(it.lng);
    st.follow = false;
    st.userPanAt = Date.now() + 20000; // 주행 중이어도 팝업을 보는 동안 내 위치로 끌려가지 않게(20초 뒤 평소대로)
    try {
      if (map) {
        if (!fav.layer) renderFavMarkers();
        map.setView([lat, lng], Math.max(map.getZoom() || 0, 16), { animate: false });
        panLatLngToMapCenter(lat, lng, 0.3); // 아래쪽 팝업에 가리지 않게 지도 위쪽에
        applyFavPinUnrotate(true);
      }
    } catch (eMove) {
      console.warn('[focusFav] 지도 이동 실패:', eMove && eMove.message);
    }
    openFavPopup(id);
    var pop = $('outdFavPop');
    if (pop) pop.classList.add('is-bottom'); // 핀이 보이게 팝업은 화면 아래쪽에
  }
  /** 즐겨찾기 → 길찾기(경로 선택 화면으로) */
  function goFav(id) {
    var it = findFav(id);
    if (!it) return;
    // 2026-10-24: 지도 핀 팝업에서 바로 누르면 즐겨찾기 목록 창이 아직 없을 수 있음 → 없으면 건너뜀(예전엔 여기서 오류로 멈춤)
    var favSh = $('outdFavSheet');
    if (favSh) favSh.style.display = 'none';
    unlockAudio();
    window.openOutdoorRouteSearch({ noFocus: true });
    chooseDestination({ name: it.name, lat: Number(it.lat), lng: Number(it.lng), sub: [it.sido, it.sigungu].filter(Boolean).join(' ') });
  }
  function toggleFavLike(id, btn, done) {
    var it = findFav(id);
    if (!it) return;
    if (it.is_mine) { toast('내가 공개한 장소에는 좋아요를 누를 수 없습니다.', 'info'); return; }
    if (btn.__busy) return;
    btn.__busy = true;
    favRpc('fn_route_fav_toggle_like', { p_id: id }).then(function (res) {
      it.liked = !!res.liked;
      it.like_count = res.like_count;
      if ($('outdFavList')) renderFavList();
      renderFavMarkers(); // 지도 핀의 ♥ 숫자도 갱신
      if (done) done();
    }).catch(function (err) {
      toast(err && err.message ? err.message : '좋아요를 처리하지 못했습니다.', 'error');
    }).then(function () { btn.__busy = false; });
  }
  function deleteFav(id) {
    var it = findFav(id);
    if (!it || !window.confirm('"' + it.name + '" 즐겨찾기를 삭제할까요?')) return;
    favRpc('fn_route_fav_delete', { p_id: id }).then(function () {
      fav.items.mine = (fav.items.mine || []).filter(function (x) { return x.id !== id; });
      fav.items.public = (fav.items.public || []).filter(function (x) { return x.id !== id; });
      renderFavList();
      renderFavMarkers();
      toast('즐겨찾기를 삭제했습니다.', 'info');
    }).catch(function (err) {
      toast(err && err.message ? err.message : '삭제하지 못했습니다.', 'error');
    });
  }

  /* --- 등록: 지도에서 위치 선택 --- */
  /** 화면 좌표 → 지도 좌표(회전된 지도에서도 정확하게: 회전판 중심 기준으로 회전을 되돌림) */
  function clientToLatLng(cx, cy) {
    var el = $('outdMap');
    if (!el || !st.map) return null;
    var r = el.getBoundingClientRect();
    var mx = r.left + r.width / 2, my = r.top + r.height / 2;
    var th = -((st.dispRot != null ? st.dispRot : st.mapRotDeg || 0) * Math.PI) / 180;
    var dx = cx - mx, dy = cy - my;
    var ux = dx * Math.cos(th) - dy * Math.sin(th);
    var uy = dx * Math.sin(th) + dy * Math.cos(th);
    return st.map.containerPointToLatLng([el.offsetWidth / 2 + ux, el.offsetHeight / 2 + uy]);
  }
  function bindFavPickTap() {
    var el = $('outdMap');
    if (!el || el.__favTapBound) return;
    el.__favTapBound = true;
    var down = null;
    el.addEventListener('pointerdown', function (e) { down = { x: e.clientX, y: e.clientY, t: Date.now(), n: (down && Date.now() - down.t < 400) ? 2 : 1 }; });
    el.addEventListener('pointerup', function (e) {
      if (!down) return;
      var moved = Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y);
      if (moved > 10 || Date.now() - down.t > 600) return; // 끌기·길게 누르기는 지도 이동
      if (dest.picking) {
        var dll = clientToLatLng(e.clientX, e.clientY);
        if (dll) placeDestFlag(dll.lat, dll.lng, null);
        return;
      }
      if (!fav.picking) {
        var pid = favPinAt(e.clientX, e.clientY);
        if (pid) { openFavPopup(pid, fav.groups && fav.groups[pid]); return; }
        // 지하철역·버스 정류장 중 탭한 곳에 더 가까운 쪽(지하철은 아이콘·이름 영역이면 우선)
        var sidx = subwayStationAt(e.clientX, e.clientY);
        var bst = busStopAt(e.clientX, e.clientY);
        if (sidx != null && bst) {
          var sic = document.querySelector('#outdMap [data-sub-st="' + sidx + '"]');
          var sr = sic && sic.getBoundingClientRect();
          var sd = sr ? Math.pow(e.clientX - (sr.left + sr.width / 2), 2) + Math.pow(e.clientY - (sr.top + sr.height / 2), 2) : 0;
          if (bst.d2 < sd) sidx = null;
        }
        if (sidx != null) openSubwayPopup(sidx);
        else if (bst) openBusPopup(bst.idx);
        return;
      }
      var ll = clientToLatLng(e.clientX, e.clientY);
      if (ll) placeFavFlag(ll.lat, ll.lng);
    });
  }
  function favPickBanner(show) {
    var b = $('outdFavPickBar');
    if (!b && show) {
      b = document.createElement('div');
      b.id = 'outdFavPickBar';
      b.className = 'outd-fav__pickbar outd-light'; // 2026-10-28: 밝은 바탕
      /* 2026-10-23: 지도에서 누르기 + 목적지 검색(장소·주소)으로도 위치 선택 */
      b.innerHTML =
        '<div class="outd-fav__pickrow"><span>' + ICON_STAR_SM + ' 지도를 눌러 즐겨찾기 위치를 선택하세요</span><button type="button" class="outd-dest__x" data-fav-pick-cancel aria-label="닫기">✕</button></div>' +
        '<form class="outd-fav__picksearch" action="#" role="search"><input type="search" placeholder="또는 장소·주소 검색" autocomplete="off" enterkeyhint="search">' +
        '<button type="submit">검색</button></form>' +
        '<div class="outd-fav__pickresults" style="display:none"></div>';
      b.querySelector('[data-fav-pick-cancel]').addEventListener('click', function (e) { e.stopPropagation(); cancelFavPick(); });
      var form = b.querySelector('form');
      var input = form.querySelector('input');
      var box = b.querySelector('.outd-fav__pickresults');
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var q = input.value.trim();
        if (!q) { try { input.focus(); } catch (err) {} return; }
        try { input.blur(); } catch (err) {}
        var seq = (fav.pickSeq = (fav.pickSeq || 0) + 1);
        box.style.display = 'block';
        box.innerHTML = '<div class="outd-fav__pickempty">검색 중...</div>';
        searchPlaces(q).then(function (list) {
          if (seq !== fav.pickSeq) return;
          if (!list || !list.length) { box.innerHTML = '<div class="outd-fav__pickempty">검색 결과가 없습니다.</div>'; return; }
          box.innerHTML = '';
          list.slice(0, 15).forEach(function (pl) {
            var it = document.createElement('button');
            it.type = 'button';
            it.className = 'outd-fav__pickitem';
            var d = st.lastFix ? hav(st.lastFix.lat, st.lastFix.lng, pl.lat, pl.lng) / 1000 : null;
            it.innerHTML = '<b></b><span></span><em></em>';
            it.children[0].textContent = pl.name;
            it.children[1].textContent = pl.sub || '';
            it.children[2].textContent = d != null ? (d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(1) + ' km') : '';
            it.addEventListener('click', function (ev) {
              ev.stopPropagation();
              box.style.display = 'none';
              favPickPlace(pl);
            });
            box.appendChild(it);
          });
        }).catch(function () {
          if (seq === fav.pickSeq) box.innerHTML = '<div class="outd-fav__pickempty">검색에 실패했습니다. 잠시 후 다시 시도해 주세요.</div>';
        });
      });
      // 바 안의 터치가 지도(끌기·깃발 꽂기)로 전달되지 않게
      ['pointerdown', 'pointerup', 'click', 'wheel'].forEach(function (ev) { b.addEventListener(ev, function (e) { e.stopPropagation(); }); });
      var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
      (wrap || $(SCREEN_ID)).appendChild(b);
    }
    if (b) {
      b.style.display = show ? 'flex' : 'none';
      if (show) {
        var inp = b.querySelector('input');
        if (inp) inp.value = '';
        var rbox = b.querySelector('.outd-fav__pickresults');
        if (rbox) { rbox.style.display = 'none'; rbox.innerHTML = ''; }
      }
    }
  }
  /** 화면(지도 칸) 가운데로 이 위치를 옮김 — 회전된 지도에서도 정확히(회전을 되돌려 이동량 계산) */
  function panLatLngToMapCenter(lat, lng, yRatio) {
    var map = st.map, el = $('outdMap'), wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
    if (!map || !el || !wrap) return;
    var P = map.latLngToContainerPoint([lat, lng]);
    var r = el.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
    var th = ((st.dispRot != null ? st.dispRot : st.mapRotDeg || 0) * Math.PI) / 180;
    var vx = P.x - el.offsetWidth / 2, vy = P.y - el.offsetHeight / 2;
    var sx = r.left + r.width / 2 + vx * Math.cos(th) - vy * Math.sin(th);
    var sy = r.top + r.height / 2 + vx * Math.sin(th) + vy * Math.cos(th);
    var dx = (wr.left + wr.width / 2) - sx, dy = (wr.top + wr.height * (yRatio || 0.4)) - sy; // 아래 등록 창에 가리지 않게 조금 위쪽
    var mx = dx * Math.cos(th) + dy * Math.sin(th);
    var my = -dx * Math.sin(th) + dy * Math.cos(th);
    map.panBy([-mx, -my], { animate: false });
  }
  /** 검색 결과로 위치 선택 → 지도 이동 + 깃발 + 등록 창(장소명 미리 채움) */
  function favPickPlace(pl) {
    var map = st.map || ensureMap();
    var lat = Number(pl.lat), lng = Number(pl.lng);
    st.follow = false;
    st.userPanAt = Date.now() + 3600 * 1000;
    /* 2026-10-24: PC(Windows Chrome)에서 결과를 누르면 목록만 닫히고 등록 창이 안 뜨는 사례 — 지도 이동 단계에서
       오류가 나면 그 뒤(깃발·등록 창)가 실행되지 않았다 → 지도 이동은 실패해도 깃발·등록 창은 반드시 띄움 */
    try {
      if (map) {
        map.setView([lat, lng], Math.max(map.getZoom() || 0, 17), { animate: false });
        panLatLngToMapCenter(lat, lng);
      }
    } catch (eMove) {
      console.warn('[favPickPlace] 지도 이동 실패(등록 창은 계속):', eMove && eMove.message);
    }
    try {
      placeFavFlag(lat, lng);
    } catch (eFlag) {
      console.warn('[favPickPlace] 깃발 표시 실패(등록 창은 계속):', eFlag && eFlag.message);
      fav.pickLL = { lat: lat, lng: lng };
      favPickBanner(false);
      openFavForm();
    }
    var f = $('outdFavForm');
    var nm = f && f.querySelector('[name=name]');
    if (nm && !nm.value) nm.value = String(pl.name || '').slice(0, 40);
  }
  function startFavPick() {
    var map = ensureMap();
    if (!map) { toast('지도를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.', 'info'); return; }
    fav.picking = true;
    fav.pickLL = null;
    fav.region = null;
    st.follow = false; // 위치를 고르는 동안 지도가 내 위치로 끌려가지 않게
    st.userPanAt = Date.now() + 3600 * 1000;
    bindFavPickTap();
    favPickBanner(true);
    loadKakaoMaps().catch(function () {}); // 행정구역 변환 미리 준비
  }
  /* ---------- 길찾기 목적지 지도 선택(2026-10-28) — 즐겨찾기 등록 위치 고르기와 같은 방식 ----------
   * 검색 결과를 누르거나 지도를 누르면 그 자리에 📍, 아래 바에 장소명·주소 + [여기로 길찾기]. 다른 곳을 누르면 📍 이동. */
  var dest = { picking: false, flag: null, ll: null, name: '', sub: '', seq: 0 };
  function destBar() {
    var b = $('outdDestBar');
    if (b) return b;
    b = document.createElement('div');
    b.id = 'outdDestBar';
    b.className = 'outd-fav__pickbar outd-dest outd-light';
    b.style.display = 'none';
    b.innerHTML =
      '<div class="outd-fav__pickrow"><span>📍 지도를 눌러 목적지를 선택하세요</span><button type="button" class="outd-dest__x" data-dest-cancel aria-label="닫기">✕</button></div>' +
      '<form class="outd-fav__picksearch" action="#" role="search"><input type="search" placeholder="또는 장소·주소 검색" autocomplete="off" enterkeyhint="search">' +
      '<button type="submit">검색</button></form>' +
      '<div class="outd-fav__pickresults" style="display:none"></div>' +
      '<div class="outd-dest__confirm" style="display:none"><div class="outd-dest__info"><b></b><span></span></div>' +
      '<button type="button" class="outd-dest__go" data-dest-go>여기로 길찾기</button></div>';
    var form = b.querySelector('form'), input = form.querySelector('input'), box = b.querySelector('.outd-fav__pickresults');
    b.querySelector('[data-dest-cancel]').addEventListener('click', function (e) { e.stopPropagation(); cancelDestPick(true); });
    b.querySelector('[data-dest-go]').addEventListener('click', function (e) { e.stopPropagation(); confirmDestPick(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = input.value.trim();
      if (!q) { try { input.focus(); } catch (err) {} return; }
      try { input.blur(); } catch (err) {}
      var seq = ++dest.seq;
      box.style.display = 'block';
      box.innerHTML = '<div class="outd-fav__pickempty">검색 중...</div>';
      searchPlaces(q).then(function (list) {
        if (seq !== dest.seq) return;
        if (!list || !list.length) { box.innerHTML = '<div class="outd-fav__pickempty">검색 결과가 없습니다.</div>'; return; }
        box.innerHTML = '';
        list.slice(0, 15).forEach(function (pl) {
          var it = document.createElement('button');
          it.type = 'button';
          it.className = 'outd-fav__pickitem';
          var d = st.lastFix ? hav(st.lastFix.lat, st.lastFix.lng, pl.lat, pl.lng) / 1000 : null;
          it.innerHTML = '<b></b><span></span><em></em>';
          it.children[0].textContent = pl.name;
          it.children[1].textContent = pl.sub || '';
          it.children[2].textContent = d != null ? (d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(1) + ' km') : '';
          it.addEventListener('click', function (ev) { ev.stopPropagation(); box.style.display = 'none'; destPickPlace(pl); });
          box.appendChild(it);
        });
      }).catch(function () {
        if (seq === dest.seq) box.innerHTML = '<div class="outd-fav__pickempty">검색에 실패했습니다. 잠시 후 다시 시도해 주세요.</div>';
      });
    });
    // 바 안의 터치가 지도(끌기·📍 옮기기)로 전달되지 않게
    ['pointerdown', 'pointerup', 'click', 'wheel'].forEach(function (ev) { b.addEventListener(ev, function (e) { e.stopPropagation(); }); });
    var wrap = document.querySelector('#' + SCREEN_ID + ' .outd-map-wrap');
    (wrap || $(SCREEN_ID)).appendChild(b);
    return b;
  }
  /** 목적지 고르기 시작. place(검색 결과)가 있으면 그 자리에 바로 📍 */
  function startDestPick(place) {
    var map = ensureMap();
    if (!map) { toast('지도를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.', 'info'); return; }
    if (fav.picking) cancelFavPick();
    var sheet = $('outdRouteSheet');
    if (sheet) sheet.style.display = 'none';
    dest.picking = true;
    st.follow = false;
    st.userPanAt = Date.now() + 3600 * 1000;
    bindFavPickTap();
    var b = destBar();
    b.style.display = 'flex';
    b.querySelector('input').value = '';
    var rb = b.querySelector('.outd-fav__pickresults');
    rb.style.display = 'none'; rb.innerHTML = '';
    b.querySelector('.outd-dest__confirm').style.display = 'none';
    loadKakaoMaps().catch(function () {});
    if (place) destPickPlace(place);
  }
  function destPickPlace(pl) {
    var map = st.map || ensureMap();
    var lat = Number(pl.lat), lng = Number(pl.lng);
    try {
      if (map) { map.setView([lat, lng], Math.max(map.getZoom() || 0, 16), { animate: false }); panLatLngToMapCenter(lat, lng, 0.7); } // 위쪽 바에 가리지 않게
    } catch (eMove) {}
    placeDestFlag(lat, lng, pl);
  }
  function placeDestFlag(lat, lng, pl) {
    var L = window.L;
    dest.ll = { lat: lat, lng: lng };
    dest.name = pl && pl.name ? String(pl.name) : '';
    dest.sub = pl && pl.sub ? String(pl.sub) : '';
    if (st.map && L) {
      if (!dest.flag) {
        dest.flag = L.marker([lat, lng], {
          icon: L.divIcon({ className: '', html: '<div class="outd-fav__flag">📍</div>', iconSize: [34, 34], iconAnchor: [17, 32] }),
          interactive: false,
          zIndexOffset: 1200
        }).addTo(st.map);
      } else {
        dest.flag.setLatLng([lat, lng]);
      }
    }
    renderDestConfirm();
    if (!dest.name) {
      // 지도를 눌러 고른 곳 — 주소로 이름 채움
      var my = dest.seq = dest.seq + 1;
      reverseRegion(lat, lng).then(function (rg) {
        if (my !== dest.seq || !dest.ll || dest.ll.lat !== lat || dest.ll.lng !== lng) return;
        dest.sub = (rg && rg.address) || [rg && rg.sido, rg && rg.sigungu].filter(Boolean).join(' ');
        renderDestConfirm();
      });
    }
  }
  function renderDestConfirm() {
    var b = $('outdDestBar');
    if (!b) return;
    var c = b.querySelector('.outd-dest__confirm');
    c.style.display = dest.ll ? 'flex' : 'none';
    c.querySelector('b').textContent = dest.name || '선택한 위치';
    c.querySelector('span').textContent = dest.sub || (dest.name ? '' : '주소를 찾는 중...');
  }
  function cancelDestPick(backToSheet) {
    dest.picking = false;
    dest.ll = null;
    var b = $('outdDestBar');
    if (b) b.style.display = 'none';
    if (dest.flag && st.map) { st.map.removeLayer(dest.flag); dest.flag = null; }
    st.userPanAt = Date.now();
    if (backToSheet) { var sh = $('outdRouteSheet'); if (sh) sh.style.display = 'flex'; }
  }
  function confirmDestPick() {
    if (!dest.ll) return;
    var target = { name: dest.name || dest.sub || '선택한 위치', sub: dest.sub || '', lat: dest.ll.lat, lng: dest.ll.lng };
    cancelDestPick(true);
    renderTravelModes();
    chooseDestination(target);
  }

  function cancelFavPick() {
    fav.picking = false;
    fav.editId = null;
    favPickBanner(false);
    var f = $('outdFavForm');
    if (f) f.style.display = 'none';
    if (fav.flag && st.map) { st.map.removeLayer(fav.flag); fav.flag = null; }
    st.userPanAt = Date.now();
  }
  function placeFavFlag(lat, lng) {
    var L = window.L;
    fav.pickLL = { lat: lat, lng: lng };
    if (!st.map || !L) {
      // 지도가 없으면 깃발만 생략(아래 등록 창은 그대로)
    } else if (!fav.flag) {
      fav.flag = L.marker([lat, lng], {
        icon: L.divIcon({ className: '', html: '<div class="outd-fav__flag">📍</div>', iconSize: [34, 34], iconAnchor: [17, 32] }), // 2026-10-28: 🚩 → 📍(끝점이 위치)
        interactive: false,
        zIndexOffset: 1200
      }).addTo(st.map);
    } else {
      fav.flag.setLatLng([lat, lng]);
    }
    favPickBanner(false);
    openFavForm();
    reverseRegion(lat, lng).then(function (rg) {
      if (!fav.pickLL || fav.pickLL.lat !== lat || fav.pickLL.lng !== lng) return; // 그사이 다른 곳을 눌렀으면 무시
      fav.region = rg;
      var f = $('outdFavForm');
      if (!f) return;
      f.querySelector('[name=sido]').value = rg.sido || '';
      f.querySelector('[name=sigungu]').value = rg.sigungu || '';
      f.querySelector('.outd-fav__addr').textContent = rg.address || '';
    });
  }
  /** 좌표 → 시도·구군·주소(카카오 → 실패 시 OSM Nominatim) — 날씨 카드도 사용 */
  function reverseRegion(lat, lng) {
    return loadKakaoMaps().then(function (kakao) {
      return new Promise(function (resolve, reject) {
        var gc = new kakao.maps.services.Geocoder();
        gc.coord2RegionCode(lng, lat, function (res, status) {
          if (status !== kakao.maps.services.Status.OK || !res || !res.length) { reject(new Error('no region')); return; }
          var b = res.filter(function (r) { return r.region_type === 'B'; })[0] || res[0];
          var out = { sido: b.region_1depth_name || '', sigungu: b.region_2depth_name || '', address: '' };
          gc.coord2Address(lng, lat, function (ad, st2) {
            if (st2 === kakao.maps.services.Status.OK && ad && ad[0]) {
              out.address = (ad[0].road_address && ad[0].road_address.address_name) || (ad[0].address && ad[0].address.address_name) || '';
            }
            resolve(out);
          });
        });
      });
    }).catch(function () {
      return fetchJson('https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ko&zoom=16&lat=' + lat + '&lon=' + lng)
        .then(function (d) {
          var a = (d && d.address) || {};
          return { sido: a.state || a.province || a.city || '', sigungu: a.borough || a.county || a.city_district || (a.state ? a.city : '') || a.town || '', address: d && d.display_name ? String(d.display_name).split(',').slice(0, 4).join(',') : '' };
        })
        .catch(function () { return { sido: '', sigungu: '', address: '' }; });
    });
  }
  window.stelvioReverseRegion = reverseRegion; // 홈 2 날씨 카드도 같은 지역 변환을 쓴다
  /**
   * 지도에서 찍은 점의 대표 이름(2026-12-08, 코스맵 그리기). 가까운 지하철역 → 관광명소·문화시설·공원 → 도로명/동·리 순.
   * 카카오 장소(반경 안에서 가장 가까운 것), 안 되면 OSM. 못 찾으면 '' 를 돌려준다(오류 없음).
   */
  function placeNameAt(lat, lng) {
    var clean = function (n) { // '국수역 경의중앙선' → '국수역'
      n = String(n || '').trim();
      var m = /^(\S+역)(\s|$)/.exec(n);
      return m ? m[1] : n;
    };
    return loadKakaoMaps().then(function (kakao) {
      var svc = kakao.maps.services, OK = svc.Status.OK, ps = new svc.Places();
      var loc = new kakao.maps.LatLng(lat, lng);
      var near = function (code, radius) {
        return new Promise(function (resolve) {
          ps.categorySearch(code, function (data, status) { resolve(status === OK ? data : []); },
            { location: loc, radius: radius, sort: svc.SortBy.DISTANCE, size: 5 });
        });
      };
      return Promise.all([near('SW8', 500), near('AT4', 300), near('CT1', 250)]).then(function (r) {
        var all = r[0].concat(r[1], r[2]).filter(function (d) { return d && d.place_name; });
        all.sort(function (a, b) { return Number(a.distance) - Number(b.distance); });
        if (all.length) return clean(all[0].place_name);
        return new Promise(function (resolve) {
          new svc.Geocoder().coord2Address(lng, lat, function (ad, status) {
            if (status !== OK || !ad || !ad[0]) { resolve(''); return; }
            var road = ad[0].road_address && ad[0].road_address.road_name;
            var a = ad[0].address || {};
            resolve(road || [a.region_3depth_name, a.main_address_no].filter(Boolean).join(' ') || '');
          });
        });
      });
    }).catch(function () {
      return fetchJson('https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ko&zoom=17&lat=' + lat + '&lon=' + lng)
        .then(function (d) { var a = (d && d.address) || {}; return (d && d.name) || a.road || a.suburb || a.village || a.neighbourhood || ''; })
        .catch(function () { return ''; });
    });
  }
  function openFavForm(prefill) {
    var f = $('outdFavForm');
    if (!f) {
      f = document.createElement('div');
      f.id = 'outdFavForm';
      f.className = 'outd-fav__form';
      f.innerHTML =
        '<div class="outd-fav__formhead"><b>' + ICON_STAR_SM + ' <span data-form-title>즐겨찾기 등록</span></b><button type="button" class="coachm-picker__close" data-fav-form-close aria-label="닫기">✕</button></div>' +
        '<p class="outd-fav__hint">다른 곳을 누르면 📍 위치가 바뀝니다.</p>' +
        '<div class="outd-fav__row2"><label>시도<input name="sido" type="text" maxlength="30" placeholder="시도"></label>' +
        '<label>구군<input name="sigungu" type="text" maxlength="30" placeholder="구군"></label></div>' +
        '<div class="outd-fav__addr"></div>' +
        '<div class="outd-fav__label">카테고리</div>' +
        // 2026-10-27: 즐겨찾기 화면 카테고리 탭과 같은 모양(원형 아이콘 + 아래 라벨), 선택 표시는 녹색 테두리 유지
        '<div class="outd-fav__cats outd-fav__cats--form" data-chips="category">' + FAV_CATS.map(function (c) {
          return '<button type="button" class="outd-fav__cat-tab" data-v="' + c.k + '">' +
            '<span class="outd-fav__cat-ico">' + c.e + '</span><span class="outd-fav__cat-label">' + c.l + '</span></button>';
        }).join('') + '</div>' +
        '<label class="outd-fav__label">장소명<input name="name" type="text" maxlength="40" placeholder="예: 버거킹 하남" enterkeyhint="done"></label>' +
        '<label class="outd-fav__label">메모<input name="memo" type="text" maxlength="30" placeholder="30자 이내 (선택)" enterkeyhint="done"></label>' +
        '<div class="outd-fav__label">공개 여부</div>' +
        '<div class="outd-fav__chips" data-chips="pub"><button type="button" data-v="0">🔒 비공개</button><button type="button" data-v="1"><img class="outd-stv-logo" src="assets/img/stelvio_w.png" alt=""> 공개</button></div>' +
        '<p class="outd-fav__hint" data-pub-hint></p>' +
        // 2026-10-24: 관리자 전용 — 제휴사를 고르면 지도 핀·팝업에 제휴사 할인율 배지
        '<div class="outd-fav__affwrap" data-aff-wrap style="display:none"><div class="outd-fav__label">제휴사 선택 (관리자)</div>' +
        '<div class="outd-fav__affrow"><select name="affiliate"><option value="">제휴사 없음</option></select><span data-aff-badge></span></div></div>' +
        '<div class="outd-fav__btns"><button type="button" class="outd-fav__delbtn" data-fav-form-del style="display:none">삭제</button>' +
        '<button type="button" class="outd-fav__cancel" data-fav-form-close>취소</button><button type="button" class="outd-fav__save" data-fav-save>저장</button></div>';
      $(SCREEN_ID).appendChild(f);
      f.addEventListener('click', function (e) {
        var t = e.target;
        if (t.closest('[data-fav-form-close]')) { cancelFavPick(); return; }
        var chip = t.closest('[data-chips] button');
        if (chip) {
          var g = chip.parentNode.getAttribute('data-chips');
          fav.form[g] = chip.getAttribute('data-v');
          renderFavForm();
          return;
        }
        if (t.closest('[data-fav-save]')) saveFavForm();
        if (t.closest('[data-fav-form-del]')) deleteFavFromForm();
      });
      f.querySelector('[name=affiliate]').addEventListener('change', function () {
        var opt = this.options[this.selectedIndex];
        fav.form.aff = this.value ? { id: this.value, name: opt.getAttribute('data-name') || '', discount: parseInt(opt.getAttribute('data-disc'), 10) || null } : null;
        renderFavForm();
      });
      f.querySelector('[name=name]').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.blur(); } });
      f.querySelector('[name=memo]').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.blur(); } });
    }
    if (!fav.form) fav.form = { category: 'food', pub: '0', aff: null };
    if (prefill) {
      // 수정: 저장된 값으로 채움
      fav.form = { category: prefill.category, pub: prefill.is_public ? '1' : '0',
        aff: prefill.affiliate_id ? { id: prefill.affiliate_id, name: prefill.affiliate_name || '', discount: prefill.affiliate_discount || null } : null };
      f.querySelector('[name=name]').value = prefill.name || '';
      f.querySelector('[name=memo]').value = prefill.memo || '';
      f.querySelector('[name=sido]').value = prefill.sido || '';
      f.querySelector('[name=sigungu]').value = prefill.sigungu || '';
      f.querySelector('.outd-fav__addr').textContent = prefill.address || '';
    } else {
      if (f.style.display !== 'flex' && !fav.editId) {
        fav.form = { category: 'food', pub: '0', aff: null };
        f.querySelector('[name=name]').value = '';
        f.querySelector('[name=memo]').value = '';
      }
      f.querySelector('[name=sido]').value = '';
      f.querySelector('[name=sigungu]').value = '';
      f.querySelector('.outd-fav__addr').textContent = '주소를 찾는 중...';
    }
    f.querySelector('[data-form-title]').textContent = fav.editId ? '즐겨찾기 수정' : '즐겨찾기 등록';
    f.querySelector('[data-fav-form-del]').style.display = fav.editId ? '' : 'none';
    var affWrap = f.querySelector('[data-aff-wrap]');
    if (favIsAdmin()) {
      affWrap.style.display = '';
      var sel = f.querySelector('[name=affiliate]');
      // 등록 창을 먼저 띄우고 제휴사 목록은 나중에 채움(목록 읽기 실패가 창 표시를 막지 않게)
      Promise.resolve().then(loadFavAffiliates).then(function (list) {
        var cur = fav.form && fav.form.aff;
        var html = '<option value="">제휴사 없음</option>' + list.map(function (a) {
          return '<option value="' + escHtml(a.id) + '" data-name="' + escHtml(a.name) + '" data-disc="' + (a.discount || '') + '">' +
            escHtml(a.name) + (a.discount ? ' (' + a.discount + '%)' : '') + '</option>';
        }).join('');
        // 목록에 없는(삭제된) 제휴사가 연결돼 있으면 그대로 보여 줌
        if (cur && cur.id && !list.some(function (a) { return a.id === cur.id; })) {
          html += '<option value="' + escHtml(cur.id) + '" data-name="' + escHtml(cur.name) + '" data-disc="' + (cur.discount || '') + '">' + escHtml(cur.name || cur.id) + '</option>';
        }
        sel.innerHTML = html;
        sel.value = cur && cur.id ? cur.id : '';
        renderFavForm();
      });
    } else {
      affWrap.style.display = 'none';
    }
    renderFavForm();
    f.style.display = 'flex';
  }
  function renderFavForm() {
    var f = $('outdFavForm');
    if (!f) return;
    Array.prototype.forEach.call(f.querySelectorAll('[data-chips]'), function (g) {
      var key = g.getAttribute('data-chips');
      Array.prototype.forEach.call(g.querySelectorAll('button'), function (b) {
        b.classList.toggle('is-on', b.getAttribute('data-v') === fav.form[key]);
      });
    });
    var ab = f.querySelector('[data-aff-badge]');
    if (ab) ab.innerHTML = fav.form.aff && fav.form.aff.discount ? favDiscountBadge(fav.form.aff.discount, 34) : '';
    f.querySelector('[data-pub-hint]').textContent = fav.form.pub === '1'
      ? '공개 장소 목록에 보이고, 다른 사용자가 좋아요를 누를 수 있습니다.'
      : '나의 즐겨찾기 목록에만 보입니다.';
  }
  /** 내 즐겨찾기 수정(2026-10-24) — 저장된 위치에 깃발, 값 채운 수정 창. 지도를 누르면 위치도 바꿀 수 있음 */
  function startFavEdit(id) {
    var it = null;
    (fav.items.mine || []).forEach(function (x) { if (x.id === id) it = x; });
    if (!it) return;
    var map = ensureMap();
    if (!map) return;
    var sh = $('outdFavSheet');
    if (sh) sh.style.display = 'none';
    fav.editId = it.id;
    fav.picking = true;
    st.follow = false;
    st.userPanAt = Date.now() + 3600 * 1000;
    bindFavPickTap();
    favPickBanner(false);
    var lat = Number(it.lat), lng = Number(it.lng), L = window.L;
    fav.pickLL = { lat: lat, lng: lng };
    fav.region = { sido: it.sido || '', sigungu: it.sigungu || '', address: it.address || '' };
    if (!fav.flag) {
      fav.flag = L.marker([lat, lng], {
        icon: L.divIcon({ className: '', html: '<div class="outd-fav__flag">📍</div>', iconSize: [34, 34], iconAnchor: [17, 32] }), // 2026-10-28: 🚩 → 📍(끝점이 위치)
        interactive: false,
        zIndexOffset: 1200
      }).addTo(map);
    } else {
      fav.flag.setLatLng([lat, lng]);
    }
    map.setView([lat, lng], Math.max(map.getZoom(), 16), { animate: false });
    panLatLngToMapCenter(lat, lng);
    var f = $('outdFavForm');
    if (f) f.style.display = 'none';
    openFavForm(it);
  }
  function deleteFavFromForm() {
    var id = fav.editId;
    if (!id) return;
    var it = null;
    (fav.items.mine || []).forEach(function (x) { if (x.id === id) it = x; });
    if (!window.confirm('"' + (it ? it.name : '') + '" 즐겨찾기를 삭제할까요?')) return;
    favRpc('fn_route_fav_delete', { p_id: id }).then(function () {
      toast('즐겨찾기를 삭제했습니다.', 'info');
      cancelFavPick();
      fav.items.mine = null;
      fav.items.public = null;
      fav.tab = 'mine';
      window.openOutdoorFavorites();
      refreshFavMarkers();
    }).catch(function (err) {
      toast(err && err.message ? err.message : '삭제하지 못했습니다.', 'error');
    });
  }
  function saveFavForm() {
    var f = $('outdFavForm');
    if (!fav.pickLL) { toast('지도를 눌러 위치를 먼저 선택해 주세요.', 'info'); return; }
    var name = f.querySelector('[name=name]').value.trim();
    if (!name) { toast('장소명을 입력해 주세요.', 'info'); f.querySelector('[name=name]').focus(); return; }
    var btn = f.querySelector('[data-fav-save]');
    if (btn.disabled) return;
    btn.disabled = true;
    var payload = {
      category: fav.form.category,
      name: name,
      sido: f.querySelector('[name=sido]').value.trim(),
      sigungu: f.querySelector('[name=sigungu]').value.trim(),
      address: (fav.region && fav.region.address) || '',
      lat: Math.round(fav.pickLL.lat * 1e7) / 1e7,
      lng: Math.round(fav.pickLL.lng * 1e7) / 1e7,
      is_public: fav.form.pub === '1',
      memo: f.querySelector('[name=memo]').value.trim().slice(0, 30)
    };
    var editing = !!fav.editId;
    if (editing) payload.id = fav.editId;
    if (favIsAdmin()) {
      var aff = fav.form.aff;
      payload.affiliate_id = aff && aff.id ? aff.id : '';
      payload.affiliate_name = aff && aff.id ? aff.name : '';
      payload.affiliate_discount = aff && aff.id && aff.discount ? aff.discount : '';
    }
    favRpc('fn_route_fav_save', { p: payload }).then(function () {
      toast((editing ? '즐겨찾기를 수정했습니다 · ' : '즐겨찾기에 저장했습니다 · ') + name, 'success');
      if (payload.is_public && !favIsAdmin()) setTimeout(function () { toast(FAV_PUBLIC_PENDING_MSG, 'info'); }, 1800);
      cancelFavPick();
      fav.items.mine = null;
      if (payload.is_public) fav.items.public = null;
      fav.tab = 'mine';
      window.openOutdoorFavorites();
      refreshFavMarkers();
    }).catch(function (err) {
      toast(err && err.message ? err.message : '저장하지 못했습니다.', 'error');
    }).then(function () { btn.disabled = false; });
  }

  /* ---------- 메뉴 · 코스 선택 ---------- */
  window.toggleOutdoorRideMenu = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    unlockAudio();
    setText('outdSoundLabel', soundLabel());
    var ak = $('outdApiKeyItem');
    if (ak) ak.style.display = favIsAdmin() ? '' : 'none'; // 관리자만
    var m = $('outdMenu');
    if (m) m.classList.toggle('show');
  };

  /* ---------- 외부 API 인증키 갱신 (관리자, 2026-11-03) ----------
   * 교통카드 빅데이터(STCIS)·공공데이터포털 키를 넣고 [저장]하면 서버 금고(Supabase Vault)에 교체 저장.
   * 키 원문은 다시 보여주지 않음(앞뒤 4자리만), 만료일을 넣으면 남은 날짜 표시. RPC: fn_admin_api_keys_status / fn_admin_set_api_key */
  window.openOutdoorApiKeys = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    if (!favIsAdmin()) return;
    var el = $('outdApiKeys');
    if (!el) {
      el = document.createElement('div');
      el.id = 'outdApiKeys';
      el.className = 'outd-favpop outd-light outd-busrt outd-apikeys';
      $(SCREEN_ID).appendChild(el);
      el.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t === el || t.closest('[data-ak-close]')) { el.style.display = 'none'; return; }
        var sv = t.closest('[data-ak-save]');
        if (sv) saveApiKey(sv.getAttribute('data-ak-save'), sv);
      });
    }
    el.style.display = 'flex';
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card"><div class="outd-busrt__loading">불러오는 중…</div></div>';
    favRpc('fn_admin_api_keys_status', {}).then(function (rows) { renderApiKeys(el, rows || []); }, function (err) {
      el.innerHTML = '<div class="outd-favpop__card outd-busrt__card"><div class="outd-busrt__loading">불러오지 못했습니다: ' + escHtml((err && err.message) || '') + '</div>' +
        '<div class="outd-favpop__btns"><button type="button" class="outd-fav__cancel" data-ak-close>닫기</button></div></div>';
    });
  };
  function apiKeyDday(d) {
    if (!d) return '';
    var days = Math.ceil((new Date(d + 'T23:59:59+09:00') - Date.now()) / 86400000);
    return days < 0 ? '만료됨' : 'D-' + days;
  }
  function renderApiKeys(el, rows) {
    el.innerHTML = '<div class="outd-favpop__card outd-busrt__card" role="dialog" aria-modal="true">' +
      '<div class="outd-busrt__head"><div class="outd-busrt__ttl"><b>API 인증키</b><span>새 키를 넣고 저장하면 바로 교체됩니다(관리자 전용)</span></div>' +
      '<button type="button" class="coachm-picker__close" data-ak-close aria-label="닫기">✕</button></div>' +
      rows.map(function (r) {
        var dd = apiKeyDday(r.expires_on);
        var status = r.configured
          ? '등록됨 · ' + escHtml(r.key_hint || '') + (r.registered_at ? ' · ' + new Date(r.registered_at).toLocaleDateString('ko-KR') + ' 저장' : '') +
            (r.expires_on ? ' · 만료 ' + escHtml(r.expires_on) + ' <b class="' + (dd === '만료됨' || /^D-([0-9]|1[0-4])$/.test(dd) ? 'is-warn' : '') + '">' + dd + '</b>' : '')
          : '<b class="is-warn">미등록</b>';
        return '<div class="outd-apikeys__item" data-ak-row="' + escHtml(r.name) + '">' +
          '<div class="outd-apikeys__name">' + escHtml(r.label) + '</div>' +
          '<div class="outd-apikeys__status">' + status + '</div>' +
          '<input type="password" class="outd-apikeys__input" data-ak-key placeholder="새 인증키 붙여넣기" autocomplete="off" spellcheck="false">' +
          '<label class="outd-apikeys__exp">만료일(선택) <input type="date" data-ak-exp value="' + escHtml(r.expires_on || '') + '"></label>' +
          '<button type="button" class="outd-fav__save outd-apikeys__save" data-ak-save="' + escHtml(r.name) + '">저장</button>' +
          '</div>';
      }).join('') +
      '</div>';
  }
  function saveApiKey(name, btn) {
    var row = btn.closest('[data-ak-row]');
    var key = (row.querySelector('[data-ak-key]').value || '').trim();
    var exp = row.querySelector('[data-ak-exp]').value || null;
    if (key.length < 8) { if (typeof window.showToast === 'function') window.showToast('인증키를 붙여넣어 주세요.'); return; }
    btn.disabled = true; btn.textContent = '저장 중…';
    favRpc('fn_admin_set_api_key', { p_name: name, p_key: key, p_expires_on: exp }).then(function () {
      if (typeof window.showToast === 'function') window.showToast('인증키를 저장했습니다.');
      return favRpc('fn_admin_api_keys_status', {}).then(function (rows) { renderApiKeys($('outdApiKeys'), rows || []); });
    }, function (err) {
      btn.disabled = false; btn.textContent = '저장';
      if (typeof window.showToast === 'function') window.showToast('저장하지 못했습니다: ' + ((err && err.message) || ''));
    });
  }
  function closeMenu() {
    var m = $('outdMenu');
    if (m) m.classList.remove('show');
    [['outdRecordsSub', 'outdRecordsItem'], ['outdCourseSub', 'outdCourseItem']].forEach(function (ids) { // '기록 보기'·'코스맵 선택' 펼침도 접기
      var sub = $(ids[0]), it = $(ids[1]);
      if (sub) sub.style.display = 'none';
      if (it) it.setAttribute('aria-expanded', 'false');
    });
  }
  document.addEventListener('click', function (e) {
    var m = $('outdMenu');
    if (m && m.classList.contains('show') && !e.target.closest('#outdMenu') && !e.target.closest('#outdMenuBtn')) closeMenu();
  });

  function currentUid() {
    try {
      if (window.authV9 && window.authV9.currentUser) return window.authV9.currentUser.uid;
    } catch (e) {}
    return (window.currentUser && window.currentUser.id) || '';
  }

  /*
   * 코스맵 선택(2026-10-21): 라이딩 생성 화면의 "GPX 파일(선택) > 파일 선택"과 같은 방식
   *  GPX 파일 선택 팝업 → [📁 코스 폴더에서 선택] 기기의 GPX 파일 / [⭐ 즐겨찾기 코스에서 선택] 내가 만든 모임의 코스
   */
  window.openOutdoorCoursePicker = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    var old = $('outdGpxSource');
    if (old) old.remove();
    var m = document.createElement('div');
    m.id = 'outdGpxSource';
    m.className = 'outd-gpx-src';
    m.innerHTML =
      '<div class="outd-gpx-src__card" role="dialog" aria-modal="true" aria-label="GPX 파일 선택">' +
      '<p class="outd-gpx-src__title">GPX 파일 선택</p>' +
      '<button type="button" class="outd-gpx-src__btn" data-src="folder"><span class="outd-gpx-src__ico">📁</span>' +
      '<span><b>코스 폴더에서 선택</b><small>내 기기에서 GPX 파일을 직접 선택합니다</small></span></button>' +
      '<button type="button" class="outd-gpx-src__btn" data-src="fav"><span class="outd-gpx-src__ico">⭐</span>' +
      '<span><b>즐겨찾기 코스에서 선택</b><small>공개 코스 또는 내가 만든 모임의 코스 GPX를 사용합니다</small></span></button>' +
      '<button type="button" class="outd-gpx-src__btn" data-src="draw"><span class="outd-gpx-src__ico">✏️</span>' +
      '<span><b>코스맵 그리기</b><small>출발·경유·도착을 찍어 새 코스를 만들고 GPX로 저장합니다</small></span></button>' +
      '<button type="button" class="outd-gpx-src__cancel" data-src="cancel">취소</button>' +
      '<input type="file" accept=".gpx,application/gpx+xml" class="outd-gpx-src__file" hidden>' +
      '</div>';
    document.body.appendChild(m);
    var fileIn = m.querySelector('.outd-gpx-src__file');
    fileIn.addEventListener('change', function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      if (!/\.gpx$/i.test(f.name || '')) { toast('GPX 파일(.gpx)을 선택해 주세요.', 'error'); return; }
      var rd = new FileReader();
      rd.onload = function () {
        try {
          useCourseGpxText(String(rd.result || ''), String(f.name || '').replace(/\.gpx$/i, ''));
          m.remove();
          toast('코스를 불러왔습니다 · ' + (st.course.totalM / 1000).toFixed(1) + ' km', 'success');
        } catch (err) {
          toast('GPX 파일을 읽지 못했습니다: ' + ((err && err.message) || err), 'error');
        }
      };
      rd.onerror = function () { toast('GPX 파일을 읽지 못했습니다.', 'error'); };
      rd.readAsText(f);
    });
    m.addEventListener('click', function (ev) {
      var b = ev.target.closest && ev.target.closest('[data-src]');
      if (ev.target === m || (b && b.getAttribute('data-src') === 'cancel')) { m.remove(); return; }
      if (!b) return;
      if (b.getAttribute('data-src') === 'folder') { fileIn.value = ''; fileIn.click(); return; }
      m.remove();
      if (b.getAttribute('data-src') === 'draw') {
        if (typeof window.openCourseBuilder === 'function') window.openCourseBuilder();
        else toast('코스맵 그리기를 불러오지 못했습니다. 새로고침해 주세요.', 'error');
        return;
      }
      openFavoriteCourses();
    });
  };
  /*
   * 즐겨찾기 코스(2026-10-31): [공개 코스] 다른 사용자가 공개한 코스 · [내 즐겨찾기] 내가 만든 모임의 GPX 코스
   *  제목을 누르면 아래에 미리보기 코스맵 → 미리보기를 누르면 그 코스로 안내.
   *  내 즐겨찾기: 공개/비공개 배지(누르면 바뀜) · 수정(제목·경로 설명). 저장은 Supabase RPC fn_route_course_*.
   *  공개 중복 방지: 서버가 GPX 경로 모양(균등 50점)·총거리·시작/끝점으로 이미 공개된 코스와 비교해 막는다.
   */
  var crs = { tab: 'public', mine: null, pub: null, shares: {}, open: null, edit: null, gpx: {}, prevMap: null, seq: 0, bound: false,
    filter: { sido: '', sigungu: '' }, region: null, regionBusy: {} };

  /*
   * 출발지 지역(2026-10-31): 코스 첫 점 → 시도·구군(reverseRegion). 한 번 알아낸 값은 기기에 저장(GPX 주소별)해
   *  다음부터는 GPX를 다시 받지 않음. 공개 코스는 서버에 저장된 출발지 지역을 우선 사용.
   */
  var CRS_REGION_KEY = 'stelvio_course_start_region_v1';
  function crsRegionStore() {
    if (crs.region) return crs.region;
    try { crs.region = JSON.parse(localStorage.getItem(CRS_REGION_KEY) || '{}') || {}; } catch (e) { crs.region = {}; }
    return crs.region;
  }
  function crsRegionOf(url, sido, sigungu) {
    if (sido) return { sido: sido, sigungu: sigungu || '' };
    return crsRegionStore()[url] || null;
  }
  var crsRegionT = null;
  function crsEnsureRegions(items) {
    var store = crsRegionStore();
    var todo = items.filter(function (it) { return !it.region && !store[it.url] && !crs.regionBusy[it.url]; });
    var i = 0;
    function next() {
      if (i >= todo.length) return Promise.resolve();
      var it = todo[i++];
      crs.regionBusy[it.url] = 1;
      return crsGpx(it.url).then(function (g) {
        return reverseRegion(g.ll[0][0], g.ll[0][1]);
      }).then(function (rg) {
        if (rg && rg.sido) {
          store[it.url] = { sido: rg.sido, sigungu: rg.sigungu || '' };
          try { localStorage.setItem(CRS_REGION_KEY, JSON.stringify(store)); } catch (e) {}
          clearTimeout(crsRegionT);
          crsRegionT = setTimeout(function () {
            var pk = $('outdCoursePicker');
            if (pk && pk.style.display === 'flex' && !crs.edit) renderCourseList(); else renderCourseFilters();
          }, 250);
        }
      }, function () {}).then(next);
    }
    next(); next(); // 동시에 2개씩
  }
  function crsMatchFilter(it) {
    if (!crs.filter.sido) return true;
    if (!it.region || it.region.sido !== crs.filter.sido) return false;
    return !crs.filter.sigungu || it.region.sigungu === crs.filter.sigungu;
  }
  /** 시도·구군 선택 상자 — 두 탭의 코스 출발지에 있는 지역만, 구군은 고른 시도 안에서 */
  function renderCourseFilters() {
    var b1 = document.querySelector('#outdCoursePicker [data-crs-dd=sido]');
    var b2 = document.querySelector('#outdCoursePicker [data-crs-dd=sigungu]');
    if (!b1 || !b2) return;
    var sidos = {}, sggs = {};
    crsMineItems().concat(crsPubItems()).forEach(function (it) {
      if (!it.region) return;
      sidos[it.region.sido] = 1;
      if (it.region.sido === crs.filter.sido && it.region.sigungu) sggs[it.region.sigungu] = 1;
    });
    if (crs.filter.sido) sidos[crs.filter.sido] = 1;
    if (crs.filter.sigungu) sggs[crs.filter.sigungu] = 1;
    crs.ddOpts = { sido: Object.keys(sidos).sort(), sigungu: Object.keys(sggs).sort() };
    b1.querySelector('.outd-fav__dd-label').textContent = crs.filter.sido || '시도 전체';
    b2.querySelector('.outd-fav__dd-label').textContent = crs.filter.sigungu || '구군 전체';
    b1.classList.toggle('is-set', !!crs.filter.sido);
    b2.classList.toggle('is-set', !!crs.filter.sigungu);
    b2.disabled = !crs.filter.sido;
  }
  function closeCourseDd() {
    var pop = document.querySelector('#outdCoursePicker .outd-fav__ddpop');
    if (pop) pop.remove();
    Array.prototype.forEach.call(document.querySelectorAll('#outdCoursePicker [data-crs-dd]'), function (b) { b.classList.remove('is-open'); });
  }
  function toggleCourseDd(kind, btn) {
    var sheet = document.querySelector('#outdCoursePicker .coachm-picker__sheet');
    var open = document.querySelector('#outdCoursePicker .outd-fav__ddpop');
    var wasSame = open && open.getAttribute('data-kind') === kind;
    closeCourseDd();
    if (wasSame || !sheet) return;
    var opts = (crs.ddOpts && crs.ddOpts[kind]) || [];
    var cur = kind === 'sido' ? crs.filter.sido : crs.filter.sigungu;
    var pop = document.createElement('div');
    pop.className = 'outd-fav__ddpop';
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('data-kind', kind);
    pop.innerHTML = [''].concat(opts).map(function (v) {
      var label = v || (kind === 'sido' ? '시도 전체' : '구군 전체');
      return '<button type="button" class="outd-fav__dditem' + (v === (cur || '') ? ' is-on' : '') + '" role="option" data-crs-dd-kind="' + kind + '" data-crs-dd-v="' + escHtml(v) + '">' +
        '<span>' + escHtml(label) + '</span><b aria-hidden="true">✓</b></button>';
    }).join('');
    sheet.appendChild(pop);
    var sr = sheet.getBoundingClientRect(), br = btn.getBoundingClientRect();
    pop.style.top = (br.bottom - sr.top + 6) + 'px';
    var w = Math.max(br.width, 150);
    pop.style.left = Math.max(8, Math.min(br.left - sr.left, sr.width - w - 8)) + 'px';
    pop.style.minWidth = w + 'px';
    btn.classList.add('is-open');
  }

  function crsKm(m) { return m > 0 ? (m / 1000).toFixed(1) + ' km' : ''; }
  /** GPX 글자 받기(같은 주소는 한 번만) */
  function crsGpx(url) {
    if (crs.gpx[url]) return crs.gpx[url];
    crs.gpx[url] = fetch(url, { cache: 'force-cache' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }).then(function (txt) {
      var ll = parseCourseGpx(txt);
      if (ll.length < 2) throw new Error('코스 포인트가 없습니다.');
      return { txt: txt, ll: ll };
    });
    crs.gpx[url].catch(function () { delete crs.gpx[url]; });
    return crs.gpx[url];
  }
  /** 경로 모양 비교용 — 누적거리 기준 균등 50점 [lat,lng] + 총거리(m) */
  function crsSig(ll) {
    var cum = [0], i;
    for (i = 1; i < ll.length; i++) cum.push(cum[i - 1] + hav(ll[i - 1][0], ll[i - 1][1], ll[i][0], ll[i][1]));
    var total = cum[cum.length - 1], out = [], j = 0;
    for (var k = 0; k < 50; k++) {
      var target = total * k / 49;
      while (j < cum.length - 2 && cum[j + 1] < target) j++;
      var seg = cum[j + 1] - cum[j], t = seg > 0 ? Math.min(1, Math.max(0, (target - cum[j]) / seg)) : 0;
      var a = ll[j], b = ll[Math.min(j + 1, ll.length - 1)];
      out.push([Math.round((a[0] + (b[0] - a[0]) * t) * 1e6) / 1e6, Math.round((a[1] + (b[1] - a[1]) * t) * 1e6) / 1e6]);
    }
    return { sig: out, distance_m: Math.round(total) };
  }
  /** 내 즐겨찾기 목록 = 내 모임 GPX 코스 + 내가 붙인 제목·설명·공개 */
  function crsMineItems() {
    return (crs.mine || []).filter(function (c) { var h = crs.shares[c.gpxUrl]; return !(h && h.hidden); }).map(function (c) {
      var s = crs.shares[c.gpxUrl] || null;
      return {
        key: 'm:' + c.gpxUrl, url: c.gpxUrl, rideId: c.id || '', mine: true,
        title: (s && s.title) || c.title || c.name || '코스',
        desc: (s && s.description) || '',
        pub: !!(s && s.is_public),
        km: Number(c.distanceKm || c.distance_km || 0) * 1000 || (s && s.distance_m) || 0,
        region: crsRegionOf(c.gpxUrl, s && s.start_sido, s && s.start_sigungu)
      };
    });
  }
  function crsPubItems() {
    return (crs.pub || []).map(function (s) {
      return { key: 'p:' + s.id, id: s.id, rideId: s.ride_id || '', url: s.gpx_url, mine: !!s.is_mine, title: s.title, desc: s.description || '', pub: true, km: s.distance_m || 0, owner: s.owner_name || '',
        region: crsRegionOf(s.gpx_url, s.start_sido, s.start_sigungu) };
    });
  }
  function crsFind(key) {
    var all = crsMineItems().concat(crsPubItems());
    for (var i = 0; i < all.length; i++) if (all[i].key === key) return all[i];
    return null;
  }
  function crsDropPreview() {
    if (crs.prevMap) { try { crs.prevMap.remove(); } catch (e) {} crs.prevMap = null; }
  }
  function renderCourseList() {
    var list = $('outdCoursePickerList');
    if (!list) return;
    crsDropPreview();
    document.querySelectorAll('#outdCoursePicker [data-crs-tab]').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-crs-tab') === crs.tab);
    });
    closeCourseDd();
    renderCourseFilters();
    var items = crs.tab === 'mine' ? (crs.mine ? crsMineItems() : null) : (crs.pub ? crsPubItems() : null);
    if (!items) { list.innerHTML = '<div class="coachm-picker__empty">코스맵을 불러오는 중...</div>'; return; }
    crsEnsureRegions(items);
    var total = items.length;
    items = items.filter(crsMatchFilter);
    if (total && !items.length) {
      list.innerHTML = '<div class="coachm-picker__empty">' + escHtml([crs.filter.sido, crs.filter.sigungu].filter(Boolean).join(' ')) +
        '에서 출발하는 코스가 없습니다.' + (crs.tab === 'mine' && Object.keys(crs.regionBusy).length ? '<br><small>출발지 지역을 확인하는 중...</small>' : '') + '</div>';
      return;
    }
    if (!items.length) {
      list.innerHTML = crs.tab === 'mine'
        ? '<div class="coachm-picker__empty">저장된 코스맵이 없습니다.<br>라이딩 모임에서 GPX 코스를 등록하면 여기에 표시됩니다.</div>'
        : '<div class="coachm-picker__empty">공개된 코스가 없습니다.<br>내 즐겨찾기에서 코스를 공개로 바꾸면 여기에 표시됩니다.</div>';
      return;
    }
    list.innerHTML = items.map(function (it) {
      var k = escHtml(it.key), open = crs.open === it.key, edit = crs.edit === it.key;
      var side = '<span class="outd-crs__km">' + escHtml(crsKm(it.km)) + '</span>';
      var ic = {
        pen: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        globe: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        lock: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'
      };
      var bar = '';
      if (crs.tab === 'mine') {
        bar = '<div class="outd-crs__bar">' +
          '<button type="button" class="outd-crs__pub' + (it.pub ? ' is-on' : '') + '" data-crs-pub="' + k + '" aria-pressed="' + it.pub + '">' + (it.pub ? ic.globe + '공개 중' : ic.lock + '비공개') + '</button>' +
          '<span class="outd-crs__sp"></span>' +
          '<button type="button" class="outd-crs__edit" data-crs-edit="' + k + '">' + ic.pen + '수정</button>' +
          '<button type="button" class="outd-crs__del" data-crs-del="' + k + '">' + ic.trash + '삭제</button></div>';
      } else if (favIsAdmin()) {
        bar = '<div class="outd-crs__bar is-admin"><span class="outd-crs__adm">관리자</span><span class="outd-crs__sp"></span>' +
          '<button type="button" class="outd-crs__edit" data-crs-edit="' + k + '">' + ic.pen + '수정</button>' +
          '<button type="button" class="outd-crs__del" data-crs-del="' + k + '">' + ic.trash + '삭제</button></div>';
      }
      var metaParts = [];
      if (it.region) metaParts.push('출발 ' + [it.region.sido, it.region.sigungu].filter(Boolean).join(' '));
      if (crs.tab === 'public' && it.owner) metaParts.push(it.owner + (it.mine ? ' · 내 코스' : ''));
      var meta = metaParts.length ? '<span class="outd-crs__owner">' + escHtml(metaParts.join(' · ')) + '</span>' : '';
      var html = '<div class="outd-crs__item' + (open ? ' is-open' : '') + '" data-crs-key="' + k + '">' +
        '<div class="outd-crs__row"><button type="button" class="outd-crs__title" data-crs-open="' + k + '">' +
        '<b>' + escHtml(it.title) + '</b>' + (it.desc ? '<small class="outd-crs__desc">' + escHtml(it.desc) + '</small>' : '') + meta +
        '</button>' + side + '</div>' + bar;
      if (edit) {
        html += '<div class="outd-crs__form">' +
          '<label>제목<input type="text" maxlength="40" data-crs-in="title" value="' + escHtml(it.title) + '"></label>' +
          '<label>경로 설명<textarea maxlength="300" rows="3" data-crs-in="desc" placeholder="예: 한강 자전거길 따라 반포→잠실 왕복, 중간 편의점 2곳">' + escHtml(it.desc) + '</textarea></label>' +
          '<div class="outd-crs__formbtns"><button type="button" class="outd-crs__cancel" data-crs-cancel>취소</button>' +
          '<button type="button" class="outd-crs__save" data-crs-save="' + k + '">저장</button></div></div>';
      }
      if (open) {
        html += '<button type="button" class="outd-crs__prev" data-crs-use="' + k + '" aria-label="이 코스로 안내">' +
          '<div class="outd-crs__prevmap"></div><span class="outd-crs__prevhint">코스맵을 누르면 이 코스로 안내합니다</span></button>' +
          '<div class="outd-crs__acts"><button type="button" class="outd-crs__garmin" data-crs-garmin="' + k + '">⌚ 가민 속도계로 보내기</button></div>';
      }
      return html + '</div>';
    }).join('');
    if (crs.open) {
      var it = crsFind(crs.open);
      var box = list.querySelector('.outd-crs__item.is-open .outd-crs__prevmap');
      if (it && box) crsDrawPreview(box, it);
    }
  }
  /** 코스 미리보기 지도: 카카오맵(2026-12-09) — 움직이지 않는 그림. 불러오지 못하면 OpenStreetMap 으로 */
  function crsKakaoPreview(box, g) {
    return loadKakaoMaps().then(function (kk) {
      var M = kk.maps;
      if (!M.Map) throw new Error('no maps');
      var ll = g.ll, step = Math.max(1, Math.ceil(ll.length / 1500)), pts = [];
      for (var i = 0; i < ll.length; i += step) pts.push(ll[i]);
      if (pts[pts.length - 1] !== ll[ll.length - 1]) pts.push(ll[ll.length - 1]);
      var P = function (a) { return new M.LatLng(a[0], a[1]); };
      box.innerHTML = '';
      var m = new M.Map(box, { center: P(pts[0]), level: 5, draggable: false, scrollwheel: false, disableDoubleClick: true, disableDoubleClickZoom: true, keyboardShortcuts: false });
      new M.Polyline({ map: m, path: pts.map(P), strokeWeight: 4, strokeColor: '#e11d48', strokeOpacity: 0.9, zIndex: 2 });
      [[ll[0], '#00b894'], [ll[ll.length - 1], '#111827']].forEach(function (d) {
        var dot = document.createElement('i');
        dot.style.cssText = 'display:block;width:12px;height:12px;box-sizing:border-box;border-radius:50%;border:2px solid #fff;background:' + d[1] + ';box-shadow:0 1px 3px rgba(0,0,0,.4)';
        new M.CustomOverlay({ map: m, position: P(d[0]), content: dot, xAnchor: 0.5, yAnchor: 0.5, zIndex: 3 });
      });
      var bd = new M.LatLngBounds();
      pts.forEach(function (q) { bd.extend(P(q)); });
      m.setBounds(bd, 14, 14, 14, 14);
      return { remove: function () { box.innerHTML = ''; } };
    });
  }
  function crsLeafletPreview(box, g) {
    if (typeof L === 'undefined') throw new Error('no map');
    box.innerHTML = '';
    var m = L.map(box, { zoomControl: false, attributionControl: false, dragging: false, touchZoom: false, scrollWheelZoom: false,
      doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(m);
    var line = L.polyline(g.ll, { color: '#e11d48', weight: 4, opacity: 0.9, interactive: false }).addTo(m);
    L.circleMarker(g.ll[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#00b894', fillOpacity: 1, interactive: false }).addTo(m);
    L.circleMarker(g.ll[g.ll.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#111827', fillOpacity: 1, interactive: false }).addTo(m);
    m.fitBounds(line.getBounds(), { padding: [14, 14] });
    return m;
  }
  function crsDrawPreview(box, it) {
    box.innerHTML = '<div class="outd-crs__prevmsg">코스맵을 불러오는 중...</div>';
    var key = it.key;
    crsGpx(it.url).then(function (g) {
      if (crs.open !== key || !box.isConnected) return;
      crsDropPreview();
      return crsKakaoPreview(box, g).catch(function () {
        if (crs.open !== key || !box.isConnected) return null;
        return crsLeafletPreview(box, g);
      }).then(function (m) {
        if (!m) return;
        if (crs.open !== key || !box.isConnected) { try { m.remove(); } catch (e) {} return; }
        crs.prevMap = m;
      });
    }).catch(function (e) {
      if (box.isConnected) box.innerHTML = '<div class="outd-crs__prevmsg">코스맵을 불러오지 못했습니다' + (e && e.message ? '<br><small>' + escHtml(e.message) + '</small>' : '') + '</div>';
    });
  }
  /**
   * 가민 속도계로 보내기(2026-10-31): 앱(WebView)은 파일 공유가 안 되므로 garmin-course.html 을 휴대폰 기본 브라우저로 열어
   *  공유 창(가민 커넥트 선택) 또는 GPX 저장. 일반 브라우저는 새 탭으로 같은 페이지.
   */
  function crsSendToGarmin(it) {
    var base = /^https?:$/.test(location.protocol) ? location.origin : 'https://stelvio.ai.kr';
    var url = base + '/garmin-course.html?u=' + encodeURIComponent(it.url) + '&n=' + encodeURIComponent(it.title || '');
    var rn = window.ReactNativeWebView;
    if (rn && typeof rn.postMessage === 'function') {
      try { rn.postMessage(JSON.stringify({ type: 'OPEN_EXTERNAL_URL', url: url })); } catch (e) {}
      toast('브라우저에서 가민 커넥트로 보내기 화면을 엽니다', 'info');
      return;
    }
    var w = window.open(url, '_blank', 'noopener');
    if (!w) location.href = url;
  }
  function crsSave(it, fields) {
    var body = { gpx_url: it.url, ride_id: it.rideId || '', title: fields.title, description: fields.desc, is_public: fields.pub };
    if (it.region) { body.start_sido = it.region.sido; body.start_sigungu = it.region.sigungu || ''; }
    var need = fields.pub ? crsGpx(it.url).then(function (g) { var s = crsSig(g.ll); body.sig = s.sig; body.distance_m = s.distance_m; }) : Promise.resolve();
    return need.then(function () { return favRpc('fn_route_course_save', { p: body }); }).then(function (r) {
      if (!r || !r.success) throw new Error((r && r.error) || '저장하지 못했습니다.');
      crs.shares[it.url] = Object.assign({}, crs.shares[it.url] || {}, { gpx_url: it.url, title: fields.title, description: fields.desc, is_public: fields.pub,
        start_sido: it.region ? it.region.sido : null, start_sigungu: it.region ? it.region.sigungu : null });
      crs.pub = null;
      loadCoursePublic();
      return r;
    });
  }
  function loadCoursePublic() {
    var seq = crs.seq;
    return favRpc('fn_route_course_list', { p_scope: 'public' }).then(function (r) {
      if (seq !== crs.seq) return;
      crs.pub = (r && r.items) || [];
      if (crs.tab === 'public') renderCourseList();
    }).catch(function () {
      if (seq !== crs.seq) return;
      crs.pub = crs.pub || [];
      if (crs.tab === 'public') renderCourseList();
    });
  }
  function loadCourseMine(uid) {
    var seq = crs.seq;
    var ready = window.openRidingReadClient && typeof window.openRidingReadClient.fetchMyGpxCoursesRouted === 'function'
      ? Promise.resolve(window.openRidingReadClient)
      : import('/assets/js/openRiding/openRidingReadClient.js?v=routing-ls-20260928').then(function () { return window.openRidingReadClient; });
    var courses = ready.then(function (client) {
      if (!client || typeof client.fetchMyGpxCoursesRouted !== 'function') throw new Error('no client');
      return client.fetchMyGpxCoursesRouted(uid, 'CYCLE');
    });
    var shares = favRpc('fn_route_course_list', { p_scope: 'mine' }).then(function (r) { return (r && r.items) || []; }, function () { return []; });
    return Promise.all([courses, shares]).then(function (res) {
      if (seq !== crs.seq) return;
      crs.shares = {};
      res[1].forEach(function (s) { crs.shares[s.gpx_url] = s; });
      crs.mine = Array.isArray(res[0]) ? res[0].filter(function (c) { return c && c.gpxUrl; }) : [];
      // 코스맵 그리기로 만든 코스(모임 없음, ride_id 빈 값)도 내 즐겨찾기에
      var have = {};
      crs.mine.forEach(function (c) { have[c.gpxUrl] = 1; });
      res[1].forEach(function (s) { if (s && s.gpx_url && !s.ride_id && !have[s.gpx_url]) crs.mine.push({ gpxUrl: s.gpx_url, id: '', title: s.title }); });
      if (crs.tab === 'mine') renderCourseList();
    }).catch(function () {
      if (seq !== crs.seq) return;
      crs.mine = crs.mine || [];
      if (crs.tab === 'mine') {
        var list = $('outdCoursePickerList');
        if (list) list.innerHTML = '<div class="coachm-picker__empty">코스맵 목록을 불러오지 못했습니다.</div>';
      }
    });
  }
  function bindCoursePicker(picker) {
    if (crs.bound) return;
    crs.bound = true;
    picker.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var b;
      if ((b = t.closest('[data-crs-dd-v]'))) {
        var kind = b.getAttribute('data-crs-dd-kind'), v = b.getAttribute('data-crs-dd-v');
        if (kind === 'sido') { crs.filter.sido = v; crs.filter.sigungu = ''; } else crs.filter.sigungu = v;
        crs.open = null; crs.edit = null;
        renderCourseList(); return;
      }
      if ((b = t.closest('[data-crs-dd]'))) { if (!b.disabled) toggleCourseDd(b.getAttribute('data-crs-dd'), b); return; }
      if (!t.closest('.outd-fav__ddpop')) closeCourseDd();
      if ((b = t.closest('[data-crs-tab]'))) {
        crs.tab = b.getAttribute('data-crs-tab'); crs.open = null; crs.edit = null; renderCourseList(); return;
      }
      if ((b = t.closest('[data-crs-open]'))) {
        var k = b.getAttribute('data-crs-open');
        crs.open = crs.open === k ? null : k;
        renderCourseList(); return;
      }
      if ((b = t.closest('[data-crs-use]'))) {
        var u = crsFind(b.getAttribute('data-crs-use'));
        if (!u) return;
        crsGpx(u.url).then(function (g) {
          useCourseGpxText(g.txt, u.title);
          window.closeOutdoorCoursePicker();
          toast('코스를 불러왔습니다 · ' + (st.course.totalM / 1000).toFixed(1) + ' km', 'success');
        }).catch(function (e) { toast('코스맵을 불러오지 못했습니다: ' + ((e && e.message) || e), 'error'); });
        return;
      }
      if ((b = t.closest('[data-crs-garmin]'))) {
        var gi = crsFind(b.getAttribute('data-crs-garmin'));
        if (gi) crsSendToGarmin(gi);
        return;
      }
      if ((b = t.closest('[data-crs-pub]'))) {
        var p = crsFind(b.getAttribute('data-crs-pub'));
        if (!p || b.disabled) return;
        b.disabled = true;
        b.textContent = '...';
        crsSave(p, { title: p.title, desc: p.desc, pub: !p.pub }).then(function () {
          toast(p.pub ? '비공개로 바꿨습니다' : '공개 코스로 등록했습니다 · 다른 사용자도 이 코스를 사용할 수 있습니다', 'success');
        }, function (e) {
          toast((e && e.message) || '저장하지 못했습니다.', 'error');
        }).then(renderCourseList);
        return;
      }
      if ((b = t.closest('[data-crs-edit]'))) {
        var ek = b.getAttribute('data-crs-edit');
        crs.edit = crs.edit === ek ? null : ek;
        renderCourseList();
        var inp = picker.querySelector('[data-crs-in=title]');
        if (inp) inp.focus();
        return;
      }
      if ((b = t.closest('[data-crs-del]'))) { crsConfirmDelete(crsFind(b.getAttribute('data-crs-del'))); return; }
      if (t.closest('[data-crs-cancel]')) { crs.edit = null; renderCourseList(); return; }
      if ((b = t.closest('[data-crs-save]'))) {
        var s = crsFind(b.getAttribute('data-crs-save'));
        var form = b.closest('.outd-crs__form');
        if (!s || !form || b.disabled) return;
        var title = String(form.querySelector('[data-crs-in=title]').value || '').trim();
        var desc = String(form.querySelector('[data-crs-in=desc]').value || '').trim();
        if (!title) { toast('제목을 입력해 주세요.', 'error'); return; }
        b.disabled = true;
        b.textContent = '저장 중...';
        var saving = crs.tab === 'public' && favIsAdmin()
          ? favRpc('fn_route_course_admin_update', { p: { id: s.id, title: title, description: desc } }).then(function (r) {
              if (!r || !r.success) throw new Error((r && r.error) || '저장하지 못했습니다.');
              (crs.pub || []).forEach(function (x) { if (x.id === s.id) { x.title = title; x.description = desc; } });
            })
          : crsSave(s, { title: title, desc: desc, pub: s.pub });
        saving.then(function () {
          crs.edit = null;
          toast('코스 정보를 저장했습니다', 'success');
          renderCourseList();
        }, function (e) {
          b.disabled = false;
          b.textContent = '저장';
          toast((e && e.message) || '저장하지 못했습니다.', 'error');
        });
      }
    });
  }
  /** 코스 삭제 확인 창 → 삭제. 내 즐겨찾기에서 지우면 공개 코스에 올려 둔 것도 같이 지워진다. 공개 코스 탭의 삭제는 관리자만 */
  function crsConfirmDelete(it) {
    var picker = $('outdCoursePicker');
    if (!it || !picker) return;
    var admin = crs.tab === 'public';
    if (admin && !favIsAdmin()) return;
    var old = picker.querySelector('.outd-crs__ask'); if (old) old.remove();
    var note = admin
      ? '공개 코스에서 삭제됩니다.<br>작성자가 직접 그린 코스는 작성자의 내 즐겨찾기에서도 함께 사라져요.'
      : (it.pub ? '공개 코스에 올려 둔 코스예요.<br><b>내 즐겨찾기와 공개 코스 두 곳에서 모두</b> 삭제됩니다.' : '내 즐겨찾기에서 삭제됩니다.') +
        (it.rideId ? '<br>모임에 등록된 GPX 파일은 그대로 남아요.' : '');
    var box = document.createElement('div');
    box.className = 'outd-crs__ask';
    box.innerHTML = '<div class="outd-crs__askcard" role="alertdialog" aria-modal="true" aria-labelledby="crsAskT">' +
      '<span class="outd-crs__askic" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></span>' +
      '<h3 id="crsAskT">정말 삭제하시겠습니까?</h3>' +
      '<p class="outd-crs__askname">' + escHtml(it.title) + '</p>' +
      '<p class="outd-crs__asknote">' + note + '<br>삭제한 코스는 되돌릴 수 없어요.</p>' +
      '<div class="outd-crs__askbtns"><button type="button" data-ask="no">취소</button><button type="button" class="is-danger" data-ask="yes">삭제</button></div></div>';
    picker.appendChild(box);
    var no = box.querySelector('[data-ask="no"]'); if (no) no.focus();
    box.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-ask]');
      if (e.target === box || (b && b.getAttribute('data-ask') === 'no')) { box.remove(); return; }
      if (!b) return;
      b.disabled = true; b.textContent = '삭제 중...';
      var call = admin
        ? favRpc('fn_route_course_admin_delete', { p_id: it.id })
        : favRpc('fn_route_course_delete', { p: { gpx_url: it.url, ride_id: it.rideId || '', title: it.title } });
      call.then(function (r) {
        if (!r || !r.success) throw new Error((r && r.error) || '삭제하지 못했습니다.');
        if (r.mode === 'deleted') crsDropGpxFile(it.url);
        box.remove();
        if (admin) {
          crs.pub = (crs.pub || []).filter(function (x) { return x.id !== it.id; });
          if (crs.mine) loadCourseMine(currentUid());
        } else {
          crs.mine = (crs.mine || []).filter(function (c) { return c.gpxUrl !== it.url; });
          delete crs.shares[it.url];
          crs.pub = (crs.pub || []).filter(function (x) { return !(x.is_mine && x.gpx_url === it.url); });
          loadCoursePublic();
        }
        crs.open = null; crs.edit = null;
        renderCourseList();
        toast(admin ? '공개 코스에서 삭제했습니다' : (it.pub ? '내 즐겨찾기와 공개 코스에서 삭제했습니다' : '삭제했습니다'), 'success');
      }).catch(function (err) {
        b.disabled = false; b.textContent = '삭제';
        toast((err && err.message) || '삭제하지 못했습니다.', 'error');
      });
    });
  }
  /* 그린 코스(drawn_)의 Storage GPX 삭제 — 실패해도 코스 삭제는 이미 끝났으니 조용히 넘긴다 */
  function crsDropGpxFile(url) {
    var st = window.firebaseStorageV9, f = window._firebaseStorageFns || {};
    if (!st || !f.ref || !f.deleteObject || !/open_riding_gpx(%2F|\/)drawn_/.test(String(url || ''))) return;
    try { f.deleteObject(f.ref(st, url)).catch(function () {}); } catch (e) {}
  }
  function openFavoriteCourses() {
    var picker = $('outdCoursePicker');
    var list = $('outdCoursePickerList');
    if (!picker || !list) return;
    bindCoursePicker(picker);
    picker.style.display = 'flex';
    var uid = currentUid();
    if (!uid) {
      list.innerHTML = '<div class="coachm-picker__empty">로그인 후 이용할 수 있습니다.</div>';
      return;
    }
    crs.seq++;
    crs.open = null;
    crs.edit = null;
    renderCourseList();
    loadCoursePublic();
    loadCourseMine(uid);
  }
  /** 자유 라이딩: 코스맵 없이 현재 위치 기준으로 기록(코스 안내·회전 안내 끄기) */
  /*
   * 배터리 절약 모드(2026-10-28) — 휴대폰을 주머니에 넣고 달리기·걷기할 때.
   *  화면만 완전한 검정(OLED 는 검정 화소가 전력을 거의 안 씀)으로 덮고, GPS·기록·음성 안내는 그대로.
   *  속도계 애니메이션은 멈춤. 해제: 화면을 1.5초 길게 누르기, 또는 전원 버튼으로 껐다 켜기(화면이 다시 보이면 자동 해제).
   *  주머니 속 가벼운 터치로는 해제되지 않음. 웹은 볼륨 버튼 입력을 받을 수 없어 볼륨 버튼 해제는 불가.
   */
  function saverOverlay() {
    var ov = document.getElementById('outdSaver');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'outdSaver';
    ov.className = 'outd-saver';
    // 2026-10-28: 안내는 흰색 메시지 팝업 — 확인을 누르면 닫히고 완전한 검정 화면만 남음
    ov.innerHTML = '<div class="outd-saver__hint" role="dialog" aria-label="배터리 절약 모드 안내">' +
      '<div class="outd-saver__title">🔋 배터리 절약 모드</div>' +
      '<div class="outd-saver__desc">화면만 꺼진 것처럼 검게 유지하고<br><b>GPS 기록·음성 안내는 계속됩니다.</b></div>' +
      '<div class="outd-saver__how"><div class="outd-saver__howtit">돌아오는 방법</div>' +
      '<div>화면을 <b>1.5초 길게 누르기</b></div>' +
      '<div>화면을 <b>두 번 빠르게 누르기</b></div></div>' +
      '<button type="button" class="outd-saver__ok" data-saver-ok>확인</button></div>' +
      '<div class="outd-saver__hold"><i></i><span>계속 누르고 있으면 화면이 켜집니다</span></div>';
    document.body.appendChild(ov);
    var timer = null;
    var cancel = function () { if (timer) { clearTimeout(timer); timer = null; } ov.classList.remove('is-holding'); };
    var hint = ov.querySelector('.outd-saver__hint');
    // 팝업 안 터치는 길게 누르기(복귀)로 세지 않음
    hint.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    ov.querySelector('[data-saver-ok]').addEventListener('click', function (e) {
      e.stopPropagation();
      clearTimeout(st.saverDimT);
      ov.classList.add('is-dim');
    });
    /*
     * 2026-10-30: 더블터치로도 돌아오기 — 0.35초 안에 거의 같은 자리(40px 안)를 두 번 눌렀을 때만.
     *  주머니 속에서 옷감에 우연히 닿는 터치로 풀리지 않게 시간·거리 조건을 좁게 둔다.
     */
    var lastDown = null;
    ov.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      var now = Date.now();
      if (lastDown && now - lastDown.t <= 350 && Math.abs(e.clientX - lastDown.x) <= 40 && Math.abs(e.clientY - lastDown.y) <= 40) {
        lastDown = null;
        cancel();
        exitSaver();
        return;
      }
      lastDown = { t: now, x: e.clientX, y: e.clientY };
      cancel();
      ov.classList.add('is-holding');
      timer = setTimeout(function () { timer = null; exitSaver(); }, 1500);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { ov.addEventListener(ev, cancel); });
    ov.addEventListener('touchmove', function (e) { e.preventDefault(); }, { passive: false });
    ov.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    return ov;
  }
  window.enterOutdoorSaver = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (st.saver) return;
    closeMenu();
    st.saver = true;
    st.saverWasHidden = false;
    if (st.rafId != null) { cancelAnimationFrame(st.rafId); st.rafId = null; }
    var ov = saverOverlay();
    ov.classList.remove('is-holding', 'is-dim');
    ov.style.display = 'block';
    clearTimeout(st.saverDimT);
    // 확인을 누르지 않고 주머니에 넣어도 흰 팝업이 계속 켜져 있지 않게 20초 뒤 자동으로 닫음
    st.saverDimT = setTimeout(function () { ov.classList.add('is-dim'); }, 20000);
  };
  function exitSaver() {
    if (!st.saver) return;
    st.saver = false;
    clearTimeout(st.saverDimT);
    var ov = document.getElementById('outdSaver');
    if (ov) { ov.style.display = 'none'; ov.classList.remove('is-holding', 'is-dim'); }
    renderStats();
    kickLoop();
    setTimeout(fixMapSize, 50);
  }
  window.exitOutdoorSaver = exitSaver;
  // 전원 버튼으로 화면을 껐다 켜면(페이지가 숨겨졌다 다시 보이면) 절약 화면 해제
  document.addEventListener('visibilitychange', function () {
    if (!st.saver) return;
    if (document.hidden) st.saverWasHidden = true;
    else if (st.saverWasHidden) exitSaver();
  });

  /** ☰ 메뉴 '기록 보기' 펼치기/접기(2026-10-28) */
  window.toggleOutdoorRecordsMenu = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var sub = $('outdRecordsSub'), it = $('outdRecordsItem');
    if (!sub) return;
    var open = sub.style.display === 'none';
    sub.style.display = open ? '' : 'none';
    if (it) it.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  /** ☰ 메뉴 '코스맵 선택' 펼치기/접기(2026-12-07) — 코스맵 불러오기 / 코스맵 그리기 */
  window.toggleOutdoorCourseMenu = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var sub = $('outdCourseSub'), it = $('outdCourseItem');
    if (!sub) return;
    var open = sub.style.display === 'none';
    sub.style.display = open ? '' : 'none';
    if (it) it.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  /** ☰ 메뉴 > 코스맵 선택 > 코스맵 그리기 */
  window.openOutdoorCourseDraw = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    if (typeof window.openCourseBuilder === 'function') window.openCourseBuilder();
    else toast('코스맵 그리기를 불러오지 못했습니다. 새로고침해 주세요.', 'error');
  };
  /** 기록 보기 → CYCLE 나의 기록(라이딩) / RUN 나의 기록(러닝·걷기). 기록 중이어도 루트맵 기록은 그대로 이어짐 */
  window.openOutdoorJournal = function (e, sport) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    var run = sport === 'run';
    try {
      if (window.sportCategoryRoutes && typeof window.sportCategoryRoutes.setActiveSport === 'function') window.sportCategoryRoutes.setActiveSport(run ? 'run' : 'cycle');
    } catch (eS) {}
    if (typeof window.showScreen === 'function') window.showScreen(run ? 'runTrainingJournalScreen' : 'trainingJournalScreen');
  };

  window.startOutdoorFreeRide = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    closeMenu();
    hideTurnBig();
    st.course = null;
    st.courseIdx = 0;
    resetMatch();
    syncGaugeMode();
    st.onRoute = false;
    updateRerouteBtn();
    if (st.courseLayer && st.map) { st.map.removeLayer(st.courseLayer); st.courseLayer = null; }
    var nav = $('outdNav');
    if (nav) nav.style.display = 'none';
    var empty = $('outdMapEmpty');
    if (empty) {
      empty.innerHTML = '라이딩 기록 · 현재 위치 기준으로 기록합니다<br><small>시작 버튼을 누르면 기록이 시작됩니다</small>';
      empty.classList.remove('is-dest');
      empty.__destHtml = '';
      empty.style.display = '';
    }
    st.follow = true;
    if (st.lastFix) followUser(st.lastFix.lat, st.lastFix.lng, Math.max(st.map ? st.map.getZoom() : 16, 16));
    toast('라이딩 기록 · 코스 없이 현재 위치 기준으로 기록합니다', 'info');
  };

  window.closeOutdoorCoursePicker = function () {
    var picker = $('outdCoursePicker');
    if (picker) picker.style.display = 'none';
    crsDropPreview();
  };

  /* ---------- 시작 · 일시정지 · 종료 ---------- */
  function startTimer() {
    if (st.timer) return;
    st.timer = setInterval(renderStats, 1000);
  }

  window.toggleOutdoorRide = function () {
    unlockAudio();
    if (st.status === 'running') {
      st.elapsedMs += Date.now() - st.runSince;
      st.runSince = 0;
      st.status = 'paused';
      syncNativeBgLocation();
      toast('라이딩 일시정지', 'info');
    } else {
      if (!st.lastFix) toast('GPS 신호를 찾는 중입니다. 신호가 잡히면 거리가 기록됩니다.', 'info');
      if (!st.startedAt) st.startedAt = Date.now();
      st.runSince = Date.now();
      st.status = 'running';
      syncNativeBgLocation();
      // 2026-10-29: '동작 및 방향' 권한 팝업은 어디서도 띄우지 않음 — 묻지 않고 켤 수 있을 때만(안드로이드·새 아이폰 앱).
      //  사파리·이전 아이폰 앱은 걸음 감지·나침반 없이 GPS 만으로 기록(새 아이폰 앱은 앱 걸음 센서도 따로 들어옴)
      var silent = motionPermSilent();
      startStepDetector(silent);
      if (silent) startCompass(true);
      gpsDebugStart();
      // 일시정지 동안 이동한 거리는 넣지 않도록 기준 위치를 지금으로
      st.lastTrackPt = st.lastFix ? [st.lastFix.lat, st.lastFix.lng, null, Date.now()] : st.lastTrackPt;
      // 일시정지 중 이동은 이동 시간·거리에 넣지 않음
      st.mvHist = [];
      st.distAnchor = st.lastFix ? [Date.now(), st.lastFix.lat, st.lastFix.lng] : null;
    }
    renderToggle();
    renderStats();
  };

  function hasRideData() {
    return st.distanceM >= 50 || elapsedNow() >= 60000;
  }

  /** Google encoded polyline (훈련 일지 지도용 summary_polyline) */
  function encodePolyline(points) {
    var out = '';
    var pLat = 0, pLng = 0;
    function enc(v) {
      v = v < 0 ? ~(v << 1) : v << 1;
      var s = '';
      while (v >= 0x20) {
        s += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      return s + String.fromCharCode(v + 63);
    }
    points.forEach(function (p) {
      var lat = Math.round(p[0] * 1e5), lng = Math.round(p[1] * 1e5);
      out += enc(lat - pLat) + enc(lng - pLng);
      pLat = lat; pLng = lng;
    });
    return out;
  }
  function thin(points, maxN) {
    if (points.length <= maxN) return points;
    var step = (points.length - 1) / (maxN - 1);
    var out = [];
    for (var i = 0; i < maxN; i++) out.push(points[Math.round(i * step)]);
    return out;
  }

  function buildGpx() {
    var title = '아웃도어 라이딩' + (st.course && st.course.title ? ' · ' + st.course.title : '');
    var esc = function (s) { return String(s).replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; }); };
    var pts = st.track.map(function (p) {
      return '      <trkpt lat="' + p[0].toFixed(6) + '" lon="' + p[1].toFixed(6) + '">' +
        (p[2] != null ? '<ele>' + p[2] + '</ele>' : '') +
        '<time>' + new Date(p[3]).toISOString() + '</time></trkpt>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="STELVIO" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <metadata><name>' + esc(title) + '</name><time>' + new Date(st.startedAt || Date.now()).toISOString() + '</time></metadata>\n' +
      '  <trk><name>' + esc(title) + '</name><type>cycling</type><trkseg>\n' + pts + '\n  </trkseg></trk>\n</gpx>\n';
  }

  function downloadGpx() {
    if (st.track.length < 2) {
      toast('GPX로 저장할 경로가 없습니다.', 'error');
      return;
    }
    var d = new Date(st.startedAt || Date.now());
    var name = 'STELVIO_ride_' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
      '_' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + '.gpx';
    var blob = new Blob([buildGpx()], { type: 'application/gpx+xml' });
    // 휴대폰(앱 포함)에서는 공유 시트로 파일 저장·전송, 안 되면 다운로드 링크
    try {
      var file = new File([blob], name, { type: 'application/gpx+xml' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        navigator.share({ files: [file], title: name }).catch(function () {});
        return;
      }
    } catch (e) {}
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  /** 훈련 일지 고도 그래프용: 경로를 따라 고도값 최대 200개(고도 없는 점 제외) */
  function elevationProfile() {
    var elev = st.track.filter(function (p) { return p[2] != null && isFinite(p[2]); }).map(function (p) { return p[2]; });
    if (elev.length < 2) return null;
    return thin(elev.map(function (v) { return [v]; }), 200).map(function (a) { return Math.round(a[0] * 10) / 10; });
  }

  /* ---------- 종목 판별·러닝 지표(2026-10-21) ----------
   * GPS 트랙(5m 간격 점 + 시각)으로 라이딩 / 러닝 / 걷기를 판별하고, 러닝·걷기는 1km 구간 기록(splits)·
   * 구간 최고 속도(1k~42k, RUN 랭킹·대시보드 피크 페이스)를 계산해 RUN 기록(activities)에 저장한다. */
  var MAX_GAP_SEC = 10; // 이보다 긴 점 사이 간격(일시정지·신호 끊김)은 이동 시간에 넣지 않음

  /** 이동 시간축 기준 누적 거리(m)·시간(s) 배열 */
  /*
   * 평속 랭킹(2026-10-24, 서버 functions computeSpeedPeaksFromStreams 와 같은 기준):
   *  max_*  = 기록 그대로의 최고 평속, rank_* = 순위용(평균 경사 -1.5%보다 내리막 구간·비현실 속도 제외)
   */
  var SPEED_PEAK_WINDOWS = [[1, 60, 70], [5, 300, 70], [10, 600, 70], [20, 1200, 70], [40, 2400, 70], [60, 3600, 70]]; // 구간별 순위 상한 모두 70 km/h(2026-10-25)
  function computeSpeedPeaksFromTrack(tr) {
    var out = {}, detail = {};
    if (!tr || tr.length < 2) return out;
    var t = [], d = [0], a = [];
    for (var i = 0; i < tr.length; i++) {
      t.push(Number(tr[i][3]) / 1000);
      a.push(tr[i][2]);
      if (i > 0) d.push(d[i - 1] + hav(tr[i - 1][0], tr[i - 1][1], tr[i][0], tr[i][1]));
    }
    var n = t.length;
    var totalSec = t[n - 1] - t[0];
    var rankable = !(totalSec > 0 && d[n - 1] / totalSec * 3.6 > 60); // 기록 전체 평균 60 km/h 초과 → 차량 이동 등으로 보고 순위 제외(2026-10-25: 45 → 60, 시합 평속 허용)
    SPEED_PEAK_WINDOWS.forEach(function (w) {
      var best = 0, bestRank = 0, j = 0, bestKm = 0, bestSec = 0;
      for (var i = 0; i < n; i++) {
        if (j < i) j = i;
        while (j < n && t[j] - t[i] < w[1]) j++;
        if (j >= n) break;
        var span = t[j] - t[i];
        if (!(span > 0) || span > w[1] * 1.5) continue;
        var dist = d[j] - d[i];
        if (!(dist > 0)) continue;
        var kmh = dist / span * 3.6;
        if (kmh > 100) continue;
        if (kmh > best) { best = kmh; bestKm = dist / 1000; bestSec = span; }
        if (!rankable || kmh > w[2] || kmh <= bestRank) continue;
        if (a[i] != null && a[j] != null && (a[j] - a[i]) / dist < -0.015) continue;
        bestRank = kmh;
      }
      if (best > 0) { out['max_' + w[0] + 'min_speed_kmh'] = Math.round(best * 10) / 10; detail[w[0]] = { kmh: Math.round(best * 10) / 10, km: Math.round(bestKm * 100) / 100, sec: Math.round(bestSec) }; }
      if (bestRank > 0) out['rank_' + w[0] + 'min_speed_kmh'] = Math.round(bestRank * 10) / 10;
    });
    // 단조 규칙: 1분 ≥ 5분 ≥ … ≥ 60분(긴 구간이 크면 앞 구간 값으로, 앞 구간이 없으면 긴 구간도 비움)
    Object.defineProperty(out, '__detail', { value: detail, enumerable: false });
    ['max', 'rank'].forEach(function (pre) {
      var prev = null;
      SPEED_PEAK_WINDOWS.forEach(function (w, idx) {
        var k = pre + '_' + w[0] + 'min_speed_kmh';
        var v = Number(out[k]) || 0;
        if (idx === 0) { prev = v > 0 ? v : null; return; }
        if (prev == null || !(v > 0)) { delete out[k]; if (pre === 'max') delete detail[w[0]]; prev = null; return; }
        if (v > prev) { out[k] = prev; if (pre === 'max' && detail[w[0]]) detail[w[0]].kmh = prev; }
        prev = out[k];
      });
    });
    return out;
  }

  /*
   * 라이딩 TSS·IF 추정(2026-10-26): 파워미터가 없는 휴대폰 GPS 기록 — 1초 간격으로 속도·경사·가속을 구해
   * 주행 저항 모델로 파워를 추정(공기저항 CdA 0.32·구름저항 0.005·자전거 9kg·구동 효율 97%),
   * 30초 이동평균의 4제곱 평균으로 NP(정규화 파워) → IF = NP÷FTP, TSS = 이동시간×NP×IF÷(FTP×3600)×100.
   * 추정 파워 값은 저장하지 않음(TSS·IF·FTP 만) — 파워 랭킹·피크 파워에는 반영 안 됨.
   */
  function estimateRideLoadFromTrack(tr, weightKg, ftp) {
    if (!tr || tr.length < 10 || !(ftp > 0)) return null;
    var n = tr.length, T = [], D = [0], A = [];
    for (var i = 0; i < n; i++) {
      T.push(Number(tr[i][3]) / 1000);
      A.push(tr[i][2] != null && isFinite(tr[i][2]) ? Number(tr[i][2]) : null);
      if (i > 0) D.push(D[i - 1] + hav(tr[i - 1][0], tr[i - 1][1], tr[i][0], tr[i][1]));
    }
    var t0 = T[0], t1 = T[n - 1];
    if (!(t1 - t0 > 60)) return null;
    // 1초 간격 재표본(직선 보간) — 기록 공백 10초 이상은 정지로 봄
    var secs = Math.floor(t1 - t0), dist = [], alt = [], gap = [], j = 0;
    for (var s = 0; s <= secs; s++) {
      var t = t0 + s;
      while (j < n - 2 && T[j + 1] < t) j++;
      var dt = T[j + 1] - T[j], f = dt > 0 ? Math.min(1, Math.max(0, (t - T[j]) / dt)) : 0;
      dist.push(D[j] + (D[j + 1] - D[j]) * f);
      alt.push(A[j] != null && A[j + 1] != null ? A[j] + (A[j + 1] - A[j]) * f : null);
      gap.push(dt > 10);
    }
    var m = Math.max(45, Number(weightKg) || 70) + 9, g = 9.81, N = dist.length;
    var P = new Array(N), vPrev = 0, moving = 0;
    for (var k = 0; k < N; k++) {
      var a0 = Math.max(0, k - 2), a1 = Math.min(N - 1, k + 2);
      var v = (dist[a1] - dist[a0]) / Math.max(1, a1 - a0); // 5초 평균 속도(m/s)
      if (gap[k] || v < 1) { P[k] = 0; vPrev = v; continue; }
      moving++;
      var b0 = Math.max(0, k - 10), b1 = Math.min(N - 1, k + 10), dd = dist[b1] - dist[b0], grade = 0;
      if (dd > 20 && alt[b0] != null && alt[b1] != null) grade = Math.max(-0.15, Math.min(0.15, (alt[b1] - alt[b0]) / dd));
      var acc = v - vPrev;
      vPrev = v;
      var pw = (0.5 * 1.2 * 0.32 * v * v * v + 0.005 * m * g * v + m * g * v * grade + m * Math.max(0, acc) * v) / 0.97;
      P[k] = Math.max(0, Math.min(1500, pw));
    }
    if (moving < 60) return null;
    // NP: 30초 이동평균의 4제곱 평균의 4제곱근(정지 구간 제외)
    var sum = 0, q = [], acc4 = 0, cnt = 0;
    for (var k2 = 0; k2 < N; k2++) {
      q.push(P[k2]); sum += P[k2];
      if (q.length > 30) sum -= q.shift();
      if (q.length === 30 && !gap[k2]) { var r = sum / 30; acc4 += r * r * r * r; cnt++; }
    }
    if (!cnt) return null;
    var np = Math.pow(acc4 / cnt, 0.25);
    var IF = np / ftp;
    var tss = (moving * np * IF) / (ftp * 3600) * 100;
    if (!(IF > 0) || IF > 1.5 || !(tss >= 0) || tss > 500) return null;
    return { tss: Math.round(tss * 10) / 10, intensity_factor: Math.round(IF * 1000) / 1000, ftp_at_time: Math.round(ftp) };
  }

  function trackSeries() {
    var tr = st.track;
    var dist = [0], time = [0];
    for (var i = 1; i < tr.length; i++) {
      var d = hav(tr[i - 1][0], tr[i - 1][1], tr[i][0], tr[i][1]);
      var dt = (tr[i][3] - tr[i - 1][3]) / 1000;
      if (!(dt > 0)) dt = 0;
      if (dt > MAX_GAP_SEC) dt = Math.min(dt, Math.max(1, d / 2)); // 멈춘 시간 제외(2m/s 로 이동했다고 보고 보정)
      dist.push(dist[i - 1] + d);
      time.push(time[i - 1] + dt);
    }
    return { dist: dist, time: time };
  }

  /** 시간 창(windowSec) 이동 평균 속도(km/h) 목록 — 순간 GPS 튐을 걸러낸 "지속 속도" */
  function windowSpeeds(s, windowSec) {
    var out = [];
    var j = 0;
    for (var i = 1; i < s.time.length; i++) {
      while (j < i && s.time[i] - s.time[j] > windowSec) j++;
      var k = Math.max(0, j - 1);
      var dt = s.time[i] - s.time[k];
      if (dt >= windowSec * 0.8) out.push(((s.dist[i] - s.dist[k]) / dt) * 3.6);
    }
    return out;
  }

  function percentile(arr, p) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[Math.min(a.length - 1, Math.floor(a.length * p))];
  }

  /**
   * 라이딩/러닝/걷기 판별.
   * - 사람이 달려서 낼 수 없는 지속 속도(60초 평균 24km/h↑ 또는 30초 구간 상위 10% 22km/h↑) → 라이딩
   * - 이동 평균 17km/h↑(1km 3분32초보다 빠른 페이스를 계속 유지) → 라이딩
   * - 이동 평균 7km/h 미만이고 빠른 구간도 9km/h 미만 → 걷기
   * - 그 밖 → 러닝
   */
  function classifyActivity() {
    var s = trackSeries();
    var movingSec = s.time[s.time.length - 1] || st.movingMs / 1000 || 0;
    var totalM = s.dist[s.dist.length - 1] || st.distanceM;
    var avg = movingSec > 0 ? (totalM / movingSec) * 3.6 : avgSpeedKmh();
    var w30 = windowSpeeds(s, 30);
    var w60 = windowSpeeds(s, 60);
    var p90 = percentile(w30, 0.9);
    var max60 = w60.length ? Math.max.apply(null, w60) : 0;
    var r = { avgKmh: avg, p90Kmh: p90, max60Kmh: max60 };
    if (st.track.length < 5 || totalM < 100) {
      r.kind = travelMode === 'walk' ? 'walk' : 'ride';
      r.reason = '기록이 짧아 ' + (travelMode === 'walk' ? '길찾기 이동 수단(걷기)' : '기본값(라이딩)') + '으로 판단';
    } else if (max60 >= 24 || p90 >= 22) {
      r.kind = 'ride';
      r.reason = '달리기로 낼 수 없는 지속 속도(최고 1분 평균 ' + max60.toFixed(1) + 'km/h)';
    } else if (avg >= 17) {
      r.kind = 'ride';
      r.reason = '이동 평균 ' + avg.toFixed(1) + 'km/h — 달리기 범위를 넘는 속도';
    } else if (avg >= 12 && max60 >= 19) {
      // 평균 4~5분/km 대에서 1분 이상 3분09초/km(19km/h)보다 빠른 구간 — 동호인 러닝으론 드문 패턴(내리막 자전거 등)
      r.kind = 'ride';
      r.reason = '이동 평균 ' + avg.toFixed(1) + 'km/h에 1분 이상 ' + max60.toFixed(1) + 'km/h 구간 — 자전거 패턴';
    } else if (avg >= 10 && st.course && st.course.isRoute && (st.course.routeMode === 'bike' || st.course.routeMode === 'short')) {
      // 애매한 속도대(10~17km/h)는 길찾기에서 고른 이동 수단(자전거)을 따른다
      r.kind = 'ride';
      r.reason = '이동 평균 ' + avg.toFixed(1) + 'km/h(달리기·자전거 겹치는 속도) — 자전거 길찾기로 이동';
    } else if (avg < 7 && p90 < 9) {
      r.kind = 'walk';
      r.reason = '이동 평균 ' + avg.toFixed(1) + 'km/h — 걷기 속도';
    } else {
      r.kind = 'run';
      r.reason = '이동 평균 ' + avg.toFixed(1) + 'km/h · 빠른 구간 ' + p90.toFixed(1) + 'km/h — 달리기 속도';
    }
    return r;
  }

  /** 누적 거리 target(m)을 지나는 시각(s) — 선형 보간 */
  function timeAtDist(s, target) {
    var d = s.dist, t = s.time;
    if (target <= 0) return 0;
    for (var i = 1; i < d.length; i++) {
      if (d[i] >= target) {
        var seg = d[i] - d[i - 1];
        return seg > 0 ? t[i - 1] + (t[i] - t[i - 1]) * (target - d[i - 1]) / seg : t[i];
      }
    }
    return null;
  }

  /** 1km 구간 기록(Strava splits_metric 경량 형식: distance m · elapsed_time s · average_speed m/s) */
  function computeSplits(s) {
    var total = s.dist[s.dist.length - 1];
    var out = [];
    var prevT = 0;
    for (var k = 1000; k <= total + 1e-6; k += 1000) {
      var tk = timeAtDist(s, k);
      if (tk == null) break;
      var el = Math.max(1, Math.round(tk - prevT));
      out.push({ split: out.length + 1, distance: 1000, elapsed_time: el, average_speed: Math.round((1000 / el) * 1000) / 1000, average_heartrate: null, max_heartrate: null });
      prevT = tk;
    }
    var rest = total - out.length * 1000;
    if (rest >= 50) {
      var el2 = Math.max(1, Math.round(s.time[s.time.length - 1] - prevT));
      out.push({ split: out.length + 1, distance: Math.round(rest), elapsed_time: el2, average_speed: Math.round((rest / el2) * 1000) / 1000, average_heartrate: null, max_heartrate: null });
    }
    return out;
  }

  /** 거리별 최고 기록(가장 빠른 연속 구간) 속도 m/s — 서버 calculateAndSaveRunEfforts 와 같은 슬라이딩 윈도우 */
  function computeEfforts(s) {
    var targets = { '1k': 1000, '3k': 3000, '5k': 5000, '7k': 7000, '10k': 10000, '20k': 20000, '42k': 42000 };
    var out = {};
    var d = s.dist, t = s.time, n = d.length;
    Object.keys(targets).forEach(function (label) {
      var L = targets[label];
      var best = null;
      if (n >= 2 && d[n - 1] >= L) {
        var j = 0;
        for (var i = 0; i < n; i++) {
          // 시작점 d[i] 에서 L 만큼 간 지점의 시각
          while (j < n - 1 && d[j] < d[i] + L) j++;
          if (d[j] < d[i] + L) break;
          var seg = d[j] - d[j - 1];
          var tEnd = seg > 0 ? t[j - 1] + (t[j] - t[j - 1]) * (d[i] + L - d[j - 1]) / seg : t[j];
          var el = tEnd - t[i];
          if (el > 0 && (best == null || el < best)) best = el;
        }
      }
      out['speed_' + label] = best ? Math.round((L / best) * 10000) / 10000 : null;
    });
    return out;
  }

  function fmtPace(secPerKm) {
    if (!(secPerKm > 0) || !isFinite(secPerKm)) return '--';
    var m = Math.floor(secPerKm / 60), sec = Math.round(secPerKm % 60);
    if (sec === 60) { m += 1; sec = 0; }
    return m + "'" + String(sec).padStart(2, '0') + '"';
  }

  function loadDualWriteModule() {
    return import('/assets/js/supabaseDualWrite.js');
  }

  /** @param {'ride'|'run'|'walk'} kind */
  function saveRide(kind) {
    var uid = currentUid();
    if (!uid) return Promise.reject(new Error('로그인 후 저장할 수 있습니다.'));
    kind = kind === 'run' || kind === 'walk' ? kind : 'ride';
    var el = elapsedNow();
    var d = new Date(st.startedAt || Date.now());
    var dateStr = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    var km = Math.round(st.distanceM / 10) / 100;
    var avg = Math.round(avgSpeedKmh() * 10) / 10;
    var weight = Number((window.currentUser && (window.currentUser.weight || window.currentUser.weightKg)) || 0);
    var courseTitle = st.course && st.course.title ? st.course.title : '';
    var titleBase = { ride: courseTitle ? '아웃도어 라이딩' : '자유 라이딩', run: '아웃도어 러닝', walk: '아웃도어 걷기' }[kind];
    var payload = {
      kind: kind,
      activity_id: 'outdoor_' + uid.slice(0, 8) + '_' + (st.startedAt || Date.now()),
      date: dateStr,
      start_time: new Date(st.startedAt || Date.now()).toISOString(),
      title: courseTitle ? titleBase + ' · ' + courseTitle : titleBase,
      distance_km: km,
      duration_sec: Math.round(el / 1000),
      moving_time_sec: st.movingMs > 0 ? Math.round(st.movingMs / 1000) : null,
      elevation_gain_m: Math.round(st.elevGainM),
      avg_speed_kmh: avg > 0 ? avg : null,
      max_speed_kmh: st.maxSpeedKmh > 0 ? Math.round(st.maxSpeedKmh * 10) / 10 : null,
      weight: weight > 0 ? weight : null,
      summary_polyline: st.track.length >= 2 ? encodePolyline(thin(st.track, 1500)) : null,
      elevation_profile: elevationProfile()
    };
    var speedPeaks = {};
    try { if (kind === 'ride') speedPeaks = computeSpeedPeaksFromTrack(st.track); } catch (eSpk) {}
    if (kind === 'ride') {
      // 자전거 기록은 속도·이동거리 기반(파워 제외) 구간 기록을 기록 저장과 같은 호출로 함께 보낸다
      payload.speed_peaks = speedPeaks;
      var det = (speedPeaks && speedPeaks.__detail) || {};
      if (st.maxSpeedKmh > 0) det.max = { kmh: Math.round(st.maxSpeedKmh * 10) / 10 };
      payload.speed_detail = det;
    }
    // 라이딩 TSS·IF 추정(GPS 속도·경사·체중, FTP 기준) — 주간 TSS·분석에 반영
    if (kind === 'ride') {
      try {
        var ftpNow = Number((window.currentUser && window.currentUser.ftp) || 0);
        var load = estimateRideLoadFromTrack(st.track, weight, ftpNow);
        if (load) { payload.tss = load.tss; payload.intensity_factor = load.intensity_factor; payload.ftp_at_time = load.ftp_at_time; }
      } catch (eLoad) {}
    }
    if (kind !== 'ride') {
      var s = trackSeries();
      var splits = computeSplits(s);
      var movingSec = payload.moving_time_sec || payload.duration_sec;
      payload.splits_metric = splits;
      payload.performance_metrics = {
        avg_pace_sec_per_km: km > 0 ? Math.round(movingSec / km) : null,
        best_split_pace_sec_per_km: splits.filter(function (x) { return x.distance === 1000; })
          .reduce(function (b, x) { return b == null || x.elapsed_time < b ? x.elapsed_time : b; }, null),
        classification: st.lastClassify || null
      };
      // 걷기도 러닝과 같이 구간 페이스(1k~42k) 저장 — 러닝 랭킹·대시보드는 Walk 를 제외해 영향 없음
      {
        var eff = computeEfforts(s);
        // 1km 미만 등 기록할 구간이 하나도 없으면 빈 행을 만들지 않음
        if (Object.keys(eff).some(function (k) { return eff[k] != null; })) payload.efforts = eff;
      }
    }
    return loadDualWriteModule().then(function (mod) {
      if (!mod || typeof mod.callSupabaseRpcAsUser !== 'function') throw new Error('저장 모듈을 불러오지 못했습니다.');
      return mod.callSupabaseRpcAsUser('fn_save_outdoor_activity', { p: payload });
    }).then(function (res) {
      if (kind === 'ride') {
        // 평속 랭킹(2026-10-24): 1·5·10·20·40·60분 피크 평속 저장(실패해도 기록 저장에는 영향 없음)
        try {
          var sp = speedPeaks;
          if (Object.keys(sp).length) {
            var saveSpeed = function () {
              return loadDualWriteModule().then(function (mod) {
                return mod.callSupabaseRpcAsUser('fn_set_ride_speed_peaks', { p_activity_id: payload.activity_id, p: sp });
              });
            };
            // 평속 랭킹 반영(가민 등 속도계 없는 휴대폰 GPS 기록도 포함) — 실패하면 3초 뒤 한 번 더
            saveSpeed().catch(function () {
              return new Promise(function (r) { setTimeout(r, 3000); }).then(saveSpeed);
            }).catch(function (e2) { console.warn('[outdoor] 평속 저장 실패:', e2 && e2.message); });
          }
        } catch (eSp) {}
        // 주간 TSS·랭킹 등 실시간 보드 갱신 신호(실내 훈련 저장과 동일)
        try {
          if (typeof window.stelvioHandleRankingMetricsLiveUpdate === 'function') {
            window.stelvioHandleRankingMetricsLiveUpdate({ source: 'ride_write' }).catch(function () {});
          }
        } catch (e) {}
      }
      return res;
    });
  }

  function resetRide() {
    gpsDebugEnd(); // 관리자 원본 기록: 이번 기록 묶음 마무리(다음 기록은 새 묶음)
    st.status = 'idle';
    syncNativeBgLocation();
    st.elapsedMs = 0;
    st.runSince = 0;
    st.startedAt = 0;
    st.distanceM = 0;
    st.elevGainM = 0;
    st.maxSpeedKmh = 0;
    st.movingMs = 0;
    st.mvHist = [];
    st.distAnchor = null;
    st.altBase = null;
    st.altEma = null;
    st.track = [];
    st.lastTrackPt = null;
    st.lastClassify = null;
    trailClear();
    st.lastTrailPt = null;
    renderToggle();
    renderStats();
  }

  /** 종료: 요약 + [저장하고 종료] [GPX 받기] [계속 라이딩] */
  /** 종료 시 마지막 구간(기준점 → 마지막 위치) 거리도 더함 */
  function flushDistance() {
    var an = st.distAnchor, f = st.lastFix;
    if (!an || !f || !st.isMoving) return;
    var da = hav(an[1], an[2], f.lat, f.lng);
    if (da >= 3 && da / Math.max(1, (f.t - an[0]) / 1000) < 30) {
      st.distanceM += da;
      st.distAnchor = [f.t, f.lat, f.lng];
    }
  }
  window.finishOutdoorRide = function () {
    if (st.status === 'idle' && !hasRideData()) {
      toast('라이딩을 시작하지 않았습니다.', 'info');
      return;
    }
    gpsDebugFlush();
    if (st.status === 'running') {
      flushDistance();
      st.elapsedMs += Date.now() - st.runSince;
      st.runSince = 0;
      st.status = 'paused';
      syncNativeBgLocation();
      renderToggle();
    }
    var el = elapsedNow();
    var avg = avgSpeedKmh();
    var cls = classifyActivity();
    st.lastClassify = { kind: cls.kind, reason: cls.reason, avg_kmh: Math.round(cls.avgKmh * 10) / 10, p90_kmh: Math.round(cls.p90Kmh * 10) / 10, max60_kmh: Math.round(cls.max60Kmh * 10) / 10 };
    var chosen = cls.kind;
    var KIND_LABEL = { ride: '🚴 라이딩', run: '🏃 러닝', walk: '🚶 걷기' };
    var isMotoTrip = !!(st.course && st.course.isRoute && /^moto/.test(st.course.routeMode || ''));
    var old = $('outdFinishModal');
    if (old) old.remove();
    var m = document.createElement('div');
    m.id = 'outdFinishModal';
    m.className = 'outd-finish';
    var movingSec = (st.movingMs || el) / 1000;
    var km = st.distanceM / 1000;
    var splits = computeSplits(trackSeries());
    function statsHtml() {
      var foot = chosen !== 'ride';
      return '<div><dt>거리</dt><dd>' + km.toFixed(2) + ' km</dd></div>' +
        '<div><dt>시간</dt><dd>' + fmtHms(el) + '</dd></div>' +
        (foot
          ? '<div><dt>평균 페이스</dt><dd>' + fmtPace(km > 0 ? movingSec / km : 0) + ' /km</dd></div>'
          : '<div><dt>평균 속도</dt><dd>' + (isFinite(avg) ? avg : 0).toFixed(1) + ' km/h</dd></div>') +
        '<div><dt>누적 고도</dt><dd>' + Math.round(st.elevGainM) + ' m</dd></div>' +
        '<div><dt>이동 시간</dt><dd>' + fmtHms(st.movingMs) + '</dd></div>' +
        (foot
          ? '<div><dt>평균 속도</dt><dd>' + (isFinite(avg) ? avg : 0).toFixed(1) + ' km/h</dd></div>'
          : '<div><dt>최고 속도</dt><dd>' + st.maxSpeedKmh.toFixed(1) + ' km/h</dd></div>');
    }
    function splitsHtml() {
      if (chosen === 'ride' || !splits.length) return '';
      return '<div class="outd-finish__splits"><div class="outd-finish__splits-h">구간 페이스</div>' +
        splits.map(function (x) {
          var pace = x.distance > 0 ? x.elapsed_time / (x.distance / 1000) : 0;
          return '<div><span>' + (x.distance === 1000 ? x.split + ' km' : (x.distance / 1000).toFixed(2) + ' km') + '</span><b>' + fmtPace(pace) + '</b></div>';
        }).join('') + '</div>';
    }
    function render() {
      m.innerHTML =
        '<div class="outd-finish__card" role="dialog" aria-modal="true">' +
        '<h3>운동 종료</h3>' +
        '<div class="outd-finish__kind" role="radiogroup" aria-label="운동 종류">' +
        ['ride', 'run', 'walk'].map(function (k) {
          return '<button type="button" data-kind="' + k + '" class="outd-finish__kindbtn' + (k === chosen ? ' is-on' : '') + '" aria-checked="' + (k === chosen) + '" role="radio">' + KIND_LABEL[k] + '</button>';
        }).join('') +
        '</div>' +
        '<p class="outd-finish__why">자동 판별: ' + KIND_LABEL[cls.kind] + ' · ' + cls.reason + '</p>' +
        '<dl class="outd-finish__stats">' + statsHtml() + '</dl>' +
        (chosen === 'ride' && (km < 0.05 || movingSec < 60) ? '<p class="outd-finish__why" style="color:#f59e0b">이동거리가 거의 없거나 이동 시간이 1분 미만이라 구간(1·5·10·20·40·60분) 평속·거리 기록은 만들어지지 않습니다. 기록 자체는 저장됩니다.</p>' : '') +
        (isMotoTrip ? '<p class="outd-finish__why" style="color:#ef4444">오토바이 길찾기로 이동한 기록입니다 — 운동 기록(훈련 일지·랭킹)에 저장하지 않는 것을 권장합니다.</p>' : '') +
        splitsHtml() +
        '<div class="outd-finish__btns">' +
        '<button type="button" class="outd-finish__btn outd-finish__btn--primary" data-act="save">' +
        (chosen === 'ride' ? '라이딩 훈련 일지에 저장하고 종료' : '러닝 기록에 저장하고 종료' + (chosen === 'walk' ? ' (걷기)' : '')) + '</button>' +
        '<button type="button" class="outd-finish__btn" data-act="gpx">GPX 파일 받기</button>' +
        '<button type="button" class="outd-finish__btn" data-act="discard">저장하지 않고 종료</button>' +
        '<button type="button" class="outd-finish__btn outd-finish__btn--ghost" data-act="resume">계속하기</button>' +
        '</div></div>';
    }
    render();
    document.body.appendChild(m);
    m.addEventListener('click', function (e) {
      var kb = e.target.closest && e.target.closest('[data-kind]');
      if (kb) {
        chosen = kb.getAttribute('data-kind');
        render();
        return;
      }
      var btn = e.target.closest && e.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'resume') {
        m.remove();
        window.toggleOutdoorRide();
      } else if (act === 'gpx') {
        downloadGpx();
      } else if (act === 'discard') {
        if (!window.confirm('이번 기록을 저장하지 않고 종료할까요?')) return;
        m.remove();
        resetRide();
        toast('기록을 저장하지 않고 종료했습니다.', 'info');
      } else if (act === 'save') {
        // 저장 종목은 화면에서 선택돼 보이는 버튼 기준(표시와 저장이 어긋나지 않게)
        var onBtn = m.querySelector('.outd-finish__kindbtn.is-on');
        var savedKind = onBtn ? onBtn.getAttribute('data-kind') : chosen;
        if (savedKind !== 'ride' && savedKind !== 'run' && savedKind !== 'walk') savedKind = chosen;
        var label = btn.textContent;
        btn.disabled = true;
        btn.textContent = '저장 중...';
        saveRide(savedKind).then(function () {
          m.remove();
          resetRide();
          toast(savedKind === 'ride' ? '라이딩 훈련 일지에 저장했습니다.' : (savedKind === 'run' ? '러닝' : '걷기') + ' 기록으로 저장했습니다.', 'success');
        }).catch(function (err) {
          btn.disabled = false;
          btn.textContent = label;
          toast('저장에 실패했습니다: ' + ((err && err.message) || err), 'error');
        });
      }
    });
  };

  /* 지도는 화면이 실제로 보인 뒤 크기를 다시 계산해야 타일이 전체에 그려진다 — 화면 활성화·회전·크기 변경 때 재계산 */
  /*
   * 시작 버튼 녹색 펄스 위치(2026-10-24): 속도계 칸이 그림 비율(220:202)과 다르면(Z Flip3 세로처럼 길쭉한 화면)
   * 그림이 칸 안에서 위아래 여백을 두고 가운데 정렬돼, 비율(%)로 놓은 펄스가 버튼보다 아래로 치우쳤다.
   * → 버튼 원의 실제 화면 위치·크기를 재서 펄스를 그 중심에 맞춤(화면 크기가 바뀔 때만).
   */
  function placeStartPulse() {
    var pulse = $('outdStartPulseHtml');
    var circle = document.querySelector('#' + SCREEN_ID + ' .svg-btn-group .svg-neon-circle');
    var box = pulse && pulse.parentNode;
    if (!pulse || !circle || !box) return;
    var c = circle.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (!c.width || !b.width) return;
    pulse.style.left = (c.left + c.width / 2 - b.left) + 'px';
    pulse.style.top = (c.top + c.height / 2 - b.top) + 'px';
    pulse.style.width = c.width + 'px';
  }
  /*
   * 계기판 시작·종료 버튼(2026-10-25): 계기판 그림 속 원래 버튼(보이지 않게 둔 SVG 원) 중심에 HTML 버튼을 올림.
   * 크기는 떠 있는 버튼과 같은 56px, 두 버튼 간격이 좁은 화면이면 간격에 맞춰 줄임(최소 40px).
   */
  function placeGaugeCtrl() {
    var ctrl = $('outdGaugeCtrl');
    var circles = document.querySelectorAll('#' + SCREEN_ID + ' .mobile-gauge-container .svg-btn-group .svg-neon-circle');
    if (!ctrl || circles.length < 2) return;
    var box = ctrl.parentNode.getBoundingClientRect();
    var a = circles[0].getBoundingClientRect(), b = circles[1].getBoundingClientRect();
    if (!box.width || !a.width || !b.width) return;
    var ax = a.left + a.width / 2 - box.left, ay = a.top + a.height / 2 - box.top;
    var bx = b.left + b.width / 2 - box.left, by = b.top + b.height / 2 - box.top;
    // 계기판 칸 아래로 잘리지 않게(버튼 중심~칸 아래 끝 거리 × 2) — 그래도 위로 넘치면 아래 끝에 맞춰 조금 올림
    var room = (Math.min(box.height - ay, box.height - by)) * 2 - 6;
    var size = Math.max(40, Math.min(56, Math.abs(bx - ax) - 10, room));
    var maxTop = box.height - size - 3;
    ay = Math.min(ay, maxTop + size / 2);
    by = Math.min(by, maxTop + size / 2);
    var btns = [$('outdGaugeStartBtn'), $('outdGaugeStopBtn')];
    [[ax, ay], [bx, by]].forEach(function (p, i) {
      var el = btns[i];
      if (!el) return;
      el.style.width = el.style.height = size + 'px';
      el.style.left = (p[0] - size / 2) + 'px';
      el.style.top = (p[1] - size / 2) + 'px';
    });
    ctrl.classList.add('is-placed');
  }
  /*
   * 2026-10-30: 루트맵 칸은 스크롤되면 안 됨(overflow:hidden 이어도 포커스·입력창 때문에 브라우저가 몰래 스크롤함).
   * 스크롤되면 날씨 카드가 위로 사라지고 오른쪽 버튼·시작/종료 버튼이 위로 밀려 보임 → 스크롤되는 즉시 제자리로.
   */
  var NO_SCROLL_SEL = '#' + SCREEN_ID + ', #' + SCREEN_ID + ' .outd-map-section, #' + SCREEN_ID + ' .outd-map-wrap, #' +
    SCREEN_ID + ' .mobile-main-content, #' + SCREEN_ID + ' .mobile-gauge-segment-wrap, #' + SCREEN_ID + ' .mobile-gauge-container';
  function resetLayoutScroll(el) {
    if (el && (el.scrollTop || el.scrollLeft)) { el.scrollTop = 0; el.scrollLeft = 0; }
  }
  function resetAllLayoutScroll() {
    var list = document.querySelectorAll(NO_SCROLL_SEL);
    for (var i = 0; i < list.length; i++) resetLayoutScroll(list[i]);
  }
  function watchLayoutScroll() {
    var screen = $(SCREEN_ID);
    if (!screen || screen.__outdNoScroll) return;
    screen.__outdNoScroll = true;
    screen.addEventListener('scroll', function (e) {
      var t = e.target;
      if (t && t.nodeType === 1 && t.matches && t.matches(NO_SCROLL_SEL)) resetLayoutScroll(t);
    }, true);
  }
  /* 글꼴(Barlow)이 늦게 로드되면 글자 폭 캐시가 대체 글꼴 기준이라 소수 자리 위치가 어긋남 → 로드 후 캐시를 비우고 다시 배치 */
  try {
    if (document.fonts && document.fonts.load) {
      document.fonts.load('italic 800 48px "Barlow Semi Condensed"').then(function () {
        ['outd-ui-speed', 'outd-ui-distance'].forEach(function (id) {
          var e = $(id); if (e) e.__wCache = null;
          var d = $(id + '-dec'); if (d) { d.__wCache = null; d.__placed = false; }
        });
        if (isActive()) fixMapSize();
      }, function () {});
    }
  } catch (e) {}
  function fixMapSize() {
    if (!isActive()) return;
    resetAllLayoutScroll();
    // 현재 속도 소수 자리 위치 다시(화면이 가려진 동안엔 글자 폭을 잴 수 없음) — 정수는 가운데(x=100)
    var spdDec = $('outd-ui-speed-dec');
    if (spdDec) spdDec.__placed = false;
    setSplitNumber('outd-ui-speed', 'outd-ui-speed-dec', Math.max(0, st.numSpeed || 0), 1);
    placeStartPulse();
    placeGaugeCtrl();
    syncFavPinZoom(); // 화면 크기·방향이 바뀌면 즐겨찾기 핀 크기도 다시
    // 가로 화면(좌우 분할)에서는 '지도 크게 보기'를 쓰지 않음 — 켜진 채로 돌리면 해제
    if (st.expanded && window.matchMedia && window.matchMedia('(orientation: landscape)').matches) {
      try { window.toggleOutdoorExpand(); } catch (e) {}
    }
    sizeRotLayer();
    if (st.map) st.map.invalidateSize();
    cameraFrame();
  }
  /* 2026-10-23: 이 스크립트가 화면 HTML(#outdoorRideScreen)보다 먼저 실행돼 예전엔 요소를 못 찾고 감시 등록을 건너뛰었다
   * (화면 회전·창 크기 변경 때 지도 회전판 크기가 처음 크기로 남아 가장자리가 비었음) → 크기 변경 감지는 바로, 화면 감시는 문서 준비 후. */
  window.addEventListener('resize', function () { setTimeout(fixMapSize, 100); setTimeout(fixMapSize, 500); });
  window.addEventListener('orientationchange', function () { setTimeout(fixMapSize, 300); setTimeout(fixMapSize, 800); });
  function watchScreen() {
    var el = $(SCREEN_ID);
    if (!el || typeof MutationObserver !== 'function' || el.__outdWatch) return;
    el.__outdWatch = true;
    watchLayoutScroll();
    var wasActive = isActive();
    if (wasActive) setNativePreview(true);
    new MutationObserver(function () {
      var nowActive = isActive();
      setNativePreview(nowActive); // 루트맵이 보이는 동안만 앱 위치(기록 중이면 화면을 떠나도 기록은 계속)
      if (nowActive) {
        // 날씨 카드: 화면이 가려져 있을 때 그려졌으면 폭을 못 재므로 보일 때 다시 맞춤(좁은 기종 둘째 줄)
        setTimeout(function () { if (window.OutdoorWeather && window.OutdoorWeather.fit) window.OutdoorWeather.fit(); }, 60);
        setTimeout(fixMapSize, 50);
        setTimeout(fixMapSize, 400);
        // 다른 화면에서 루트맵으로 돌아온 순간 — 즐겨찾기 새로 읽기(지도가 준비된 뒤)
        if (!wasActive) setTimeout(function () { if (isActive() && st.map) scheduleFavRefresh(); }, 300);
      }
      wasActive = nowActive;
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  }
  // 휴대폰 홈 화면 등으로 나갔다가 앱으로 돌아왔을 때 루트맵이 보이고 있으면 새로 읽기
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && isActive() && st.map) scheduleFavRefresh();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchScreen);
  else watchScreen();

  /* ---------- 진입 · 나가기 ---------- */
  function activeScreenId() {
    var el = document.querySelector('.screen.active');
    return el && el.id !== SCREEN_ID ? el.id : '';
  }

  /**
   * @param {{ gpxUrl?: string, title?: string, rideId?: string }} [opts]
   */
  window.openOutdoorRide = function (opts) {
    // 안드로이드는 권한 없이 바로, 새 아이폰 앱은 팝업 없이 허용됨(이전 아이폰 앱·사파리는 기록 시작 때)
    startCompass(!!window.StelvioMotionAutoGrant);
    if (window.StelvioMotionAutoGrant) startStepDetector(true);
    travelModeUserSet = false; // 길찾기 이동 수단은 다시 사용자 카테고리 기본값부터
    renderNavText(st.navTextOn); // 경로 안내 문구 표시 설정(기본 숨기기, 이번 사용 중 바꾼 값 유지)
    opts = opts || {};
    st.prevScreen = activeScreenId() || st.prevScreen;
    if (typeof window.showScreen === 'function') window.showScreen(SCREEN_ID);
    var me = window.currentUser || {};
    setText('outd-user-name', me.name || '라이더');
    buildGaugeScale();
    renderToggle();
    renderStats();
    startTimer();
    // 지도는 화면이 보인 뒤 크기를 다시 계산해야 타일이 제대로 그려진다
    if (window.OutdoorWeather) {
      if (window.OutdoorWeather.resetView) window.OutdoorWeather.resetView(); else window.OutdoorWeather.render();
      if (st.lastFix) window.OutdoorWeather.update(st.lastFix.lat, st.lastFix.lng, reverseRegion);
    }
    setTimeout(function () {
      ensureMap();
      fixMapSize();
      applyRotation();
      if (opts.gpxUrl) loadCourseFromUrl(opts.gpxUrl, opts.title || '');
      scheduleFavRefresh(); // 지도 위 즐겨찾기 핀·목록 새로 읽기
    }, 80);
    setTimeout(fixMapSize, 600);
    startGps();
    kickLoop();
  };

  /* 2026-12-16 홈 2 > 실시간 대중교통: 루트맵 화면은 띄우지 않고(보이지 않게 두고) 노선 목록 팝업만 현재 화면 위에 오버레이.
   * 지도는 주변 노선·역을 찾는 데만 쓴다. 팝업이 모두 닫히면 정리한다. */
  window.openOutdoorTransitOnly = function (kind) {
    var scr = $(SCREEN_ID);
    if (!scr) return;
    scr.classList.add('outd-transit-only');
    var finish = function () {
      scr.classList.remove('outd-transit-only');
      scr.removeEventListener('click', onClick, true);
      if (st.status === 'idle') stopGps();
    };
    var onClick = function () {
      setTimeout(function () {
        var open = Array.prototype.some.call(scr.querySelectorAll('.outd-favpop'), function (p) { return p.style.display === 'flex'; });
        if (!open) finish();
      }, 150);
    };
    scr.addEventListener('click', onClick, true);
    startGps();
    setTimeout(function () {
      ensureMap(); fixMapSize();
      if (kind === 'bus') window.toggleOutdoorBus(); else window.toggleOutdoorSubway();
    }, 120);
  };

  window.exitOutdoorRide = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    exitSaver();
    closeMenu();
    if (st.status !== 'idle' && hasRideData()) {
      window.finishOutdoorRide();
      return;
    }
    resetRide();
    stopGps();
    if (st.timer) { clearInterval(st.timer); st.timer = null; }
    var back = st.prevScreen || 'basecampScreen';
    if (typeof window.showScreen === 'function') window.showScreen(back);
  };

  /* 2026-12-07 코스맵 그리기(assets/js/courseBuilder.js)가 쓰는 기존 기능 — 이름 그대로 노출 */
  window.stelvioRouteApi = {
    loadKakao: loadKakaoMaps,
    /** 루트맵 카카오맵 보기(assets/js/outdoorKakaoMap.js)가 쓰는 내부 상태 */
    outdHost: function () { return { st: st, applyRotation: applyRotation }; },
    fetchKakaoRoute: fetchKakaoRoute,
    searchPlaces: searchPlaces,
    useCourseGpxText: useCourseGpxText,
    toast: toast,
    favRpc: favRpc,
    sendGpxUrlToGarmin: crsSendToGarmin,
    reloadCourses: function () { crs.pub = null; crs.mine = null; },
    crsSig: crsSig,
    /** 코스맵 그리기: 내 즐겨찾기 목록 [{url,title,km(m),pub}] / GPX 글자 */
    myCourses: function () {
      var uid = currentUid();
      if (!uid) return Promise.reject(new Error('로그인 후 내 즐겨찾기를 열 수 있어요'));
      return (crs.mine ? Promise.resolve() : loadCourseMine(uid)).then(function () {
        return crsMineItems().map(function (it) { return { url: it.url, title: it.title, km: it.km, pub: it.pub }; });
      });
    },
    /** 코스맵 그리기: 공개 코스 목록 [{url,title,km(m),owner,region}] — 루트맵 코스맵 불러오기 > 공개 코스와 같은 목록 */
    publicCourses: function () {
      return (crs.pub ? Promise.resolve() : loadCoursePublic()).then(function () {
        return crsPubItems().map(function (it) { return { url: it.url, title: it.title, km: it.km, owner: it.owner, sido: it.region ? it.region.sido : '', sigungu: it.region ? (it.region.sigungu || '') : '', region: it.region ? [it.region.sido, it.region.sigungu].filter(Boolean).join(' ') : '' }; });
      });
    },
    /** 코스맵 그리기: 코스 미리보기 지도(루트맵 코스맵 불러오기와 같은 그림) */
    drawCoursePreview: function (box, url) { crs.open = 'cb:' + url; crsDrawPreview(box, { key: crs.open, url: url }); },
    gpxText: function (url) { return crsGpx(url).then(function (g) { return g.txt; }); },
    placeNameAt: placeNameAt,
    mapCenter: function () { if (!st.map) return null; var c = st.map.getCenter(); return { lat: c.lat, lng: c.lng }; }
  };
})();
