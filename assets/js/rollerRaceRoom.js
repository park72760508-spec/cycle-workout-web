/*
 * Live Racing Rooms — PC 레이스 대시보드 ↔ 참가자 휴대폰(STELVIO Race) 연동 (2026-11-30)
 *
 * RTDB (그룹훈련과 같은 sessions/{방 id}, 방은 training_rooms 의 roomType:'race')
 *   sessions/{id}/users/{트랙}/rr = 휴대폰 → PC  { spd, dist, hr, pw, st, seq, wheel }   (1초 주기, st: wait|run|done|left)
 *   sessions/{id}/race            = PC → 휴대폰  { state, startAt, mode, target, seq }   (state: idle|countdown|running|paused|finished)
 * 거리: 휴대폰이 "레이스 시작 시점부터의 누적 거리(회전수×둘레)"를 보내고, PC 는 증가분만 기존 거리 누적 규칙(목표 거리 고정 등)에 넣는다.
 * 시각: startAt 은 RTDB 서버 시각 기준(.info/serverTimeOffset 으로 각자 보정) → PC·휴대폰 출발 순간이 맞는다.
 * 우선순위: 같은 트랙에 ANT+ 속도계가 있어도 휴대폰 신호가 살아 있으면(5초 이내) 휴대폰 값 사용.
 */
(function (w) {
  'use strict';

  var PC_SCREEN = 'rollerRaceDashboardScreen', PH_SCREEN = 'rrMobileScreen';
  var STALE_MS = 5000, START_DELAY_MS = 5500;   // PC 카운트다운 5초 + Go 0.5초
  var offset = 0, offsetReady = false;

  function rest(method, path, body) { return w.stelvioRtdbRest(method, path, body, 8000); }
  function sNow() { return Date.now() + offset; }
  function toast(m, t) { if (typeof w.showToast === 'function') w.showToast(m, t || 'info'); }

  function loadOffset() {
    if (offsetReady) return;
    try {
      if (w.db && w.db.ref) w.db.ref('.info/serverTimeOffset').once('value', function (s) { var v = Number(s && s.val()); if (isFinite(v)) { offset = v; offsetReady = true; } });
    } catch (e) {}
  }

  /** 구독: SDK on('value') 우선, 5초 안에 응답이 없으면 REST 폴링(1.2초) — 휴대폰 WebView 에서 SDK 가 멈추는 경우 대비 */
  function watch(path, cb) {
    var got = false, ref = null, h = null, poll = null, dead = false, last = '';
    function deliver(v) { var k; try { k = JSON.stringify(v); } catch (e) { k = String(Math.random()); } if (k === last) return; last = k; try { cb(v); } catch (e) { console.warn('[RaceRoom] 구독 처리 오류', e); } }
    try {
      if (w.db && w.db.ref) { ref = w.db.ref(path); h = ref.on('value', function (s) { got = true; deliver(s ? s.val() : null); }, function () {}); }
    } catch (e) {}
    var t = setTimeout(function () {
      if (got || dead) return;
      var busy = false;
      poll = setInterval(function () { if (busy || dead) return; busy = true; rest('GET', path).then(function (v) { got = true; deliver(v); }).catch(function () {}).then(function () { busy = false; }); }, 1200);
    }, 5000);
    return function () { dead = true; clearTimeout(t); if (poll) clearInterval(poll); try { if (ref && h) ref.off('value', h); } catch (e) {} };
  }

  /* =============================== PC =============================== */
  var pc = { roomId: null, offUsers: null, offRace: null, seen: {}, timer: null, seq: 0, published: false };

  function speedo(id) { var rs = w.rollerRaceState; return rs && rs.speedometers ? rs.speedometers.find(function (s) { return Number(s.id) === Number(id); }) : null; }

  function setTrackName(sp, name) {
    try {
      var av = document.getElementById('track-avatar-' + sp.id), item = av ? av.closest('.speedometer-list-item') : null;
      if (!item) return;
      var idEl = item.querySelector('.list-item-id'); if (idEl) idEl.textContent = 'ID: ' + (sp.__phoneLive ? '휴대폰' : (sp.deviceId || '미설정'));
      var nm = item.querySelector('.track-name-text'); if (nm) nm.textContent = name || '';
      av.setAttribute('data-name', name || '');
      if (typeof w.rrSetAvatar === 'function') w.rrSetAvatar(av, name || '', sp.id);
      if (typeof w.updateSpeedometerPairingName === 'function') w.updateSpeedometerPairingName(sp.id, name || '');
    } catch (e) {}
  }

  /** ANT+ 수신(processSpeedCadenceData)의 거리 누적 규칙과 동일(목표 거리 고정·단체·통합) — 증가분 addKm 만 반영 */
  function addDistance(sp, addKm) {
    var rs = w.rollerRaceState, cfg = rs.raceSettings || {};
    var tgt = cfg.endByDistance && cfg.targetDistance > 0 ? Number(cfg.targetDistance) : 0;
    if (!tgt) { sp.totalDistance += addKm; return; }
    if (cfg.distanceMode === 'individual') {
      if (!sp.distFrozen) { sp.totalDistance += addKm; if (sp.totalDistance >= tgt - 1e-9) { sp.totalDistance = tgt; sp.distFrozen = true; } }
    } else if (cfg.distanceMode === 'group') {
      var gno = typeof w.rrGroupOfTrackMap === 'function' ? w.rrGroupOfTrackMap()[sp.id] : null;
      var gst = gno && typeof w.rrGroupStats === 'function' ? w.rrGroupStats().find(function (g) { return g.no === gno; }) : null;
      if (!gst) sp.totalDistance += addKm;
      else if (!sp.distFrozen) {
        var remain = tgt - gst.dist;
        if (remain <= 1e-9) sp.distFrozen = true;
        else if (addKm >= remain - 1e-9) { sp.totalDistance += remain; rs.speedometers.forEach(function (o) { if (gst.tracks.indexOf(Number(o.id)) >= 0) o.distFrozen = true; }); }
        else sp.totalDistance += addKm;
      }
    } else {
      var sumAll = rs.speedometers.filter(function (o) { return (o.deviceId || o.__phoneLive) && o.connected; }).reduce(function (a, o) { return a + (Number(o.totalDistance) || 0); }, 0);
      var rem = tgt - sumAll; if (rem > 1e-9) sp.totalDistance += Math.min(addKm, rem);
    }
  }

  function onPhone(sp, rr, userName, now) {
    var firstTime = !sp.__phoneLive;
    sp.__phoneLive = true; sp.__phoneAt = now; sp.lastPacketTime = now; sp.connected = true;
    if (firstTime) {
      sp.__prevName = sp.pairingName; sp.__lastPhoneDist = 0;
      if (typeof w.updateSpeedometerConnectionStatus === 'function') w.updateSpeedometerConnectionStatus(sp.id, true, 'connected');
      if (typeof w.rrConnIdleRefresh === 'function') w.rrConnIdleRefresh();   // 비활성 표시 해제
    }
    if (userName && sp.pairingName !== userName) { sp.pairingName = userName; }
    if (firstTime || sp.__shownName !== sp.pairingName) { sp.__shownName = sp.pairingName; setTrackName(sp, sp.pairingName); }
    var spd = Math.max(0, Number(rr.spd) || 0), dist = Math.max(0, Number(rr.dist) || 0);
    var running = w.rollerRaceState.raceState === 'running';
    if (running) { var add = dist - (sp.__lastPhoneDist || 0); if (add > 0 && add < 1) addDistance(sp, add); }
    sp.__lastPhoneDist = dist;
    if (rr.st === 'done') { /* 휴대폰이 목표 도달·종료: 거리 고정 */ }
    sp.lastEventUpdate = now;
    w.updateSpeedometerData(sp.id, spd, sp.totalDistance);
  }

  function dropPhone(sp, why) {
    if (!sp.__phoneLive) return;
    sp.__phoneLive = false; sp.__lastPhoneDist = 0;
    sp.connected = false;
    if (typeof w.updateSpeedometerConnectionStatus === 'function') w.updateSpeedometerConnectionStatus(sp.id, false, why === 'left' ? 'disconnected' : 'timeout');
    w.updateSpeedometerData(sp.id, 0, sp.totalDistance);
    if (typeof w.rrConnIdleRefresh === 'function') w.rrConnIdleRefresh();
    if (why === 'left') { sp.pairingName = sp.__prevName || null; sp.__shownName = null; setTrackName(sp, sp.pairingName); }
  }

  function onUsers(users) {
    var now = Date.now();
    users = users || {};
    if (!pc.seeded) {   // 입장 시점에 남아 있던 이전 신호는 반영하지 않고 기준만 기록
      pc.seeded = true;
      Object.keys(users).forEach(function (k) { var rr0 = users[k] && users[k].rr; if (rr0) pc.seen[k] = String(rr0.seq); });
      return;
    }
    Object.keys(users).forEach(function (k) {
      var u = users[k]; if (!u || typeof u !== 'object') return;
      var sp = speedo(k); if (!sp || !(Number(k) >= 1 && Number(k) <= 10)) return;
      var rr = u.rr; if (!rr || typeof rr !== 'object') return;
      var key = String(rr.seq);
      if (pc.seen[k] !== key) {
        pc.seen[k] = key; pc.seenAt = pc.seenAt || {}; pc.seenAt[k] = now;
        if (rr.st === 'left') dropPhone(sp, 'left'); else onPhone(sp, rr, u.userName, now);
      }
    });
  }

  function staleCheck() {
    var now = Date.now(), rs = w.rollerRaceState; if (!rs || !rs.speedometers) return;
    rs.speedometers.forEach(function (sp) {
      if (sp.__phoneLive && now - sp.__phoneAt >= STALE_MS) dropPhone(sp, 'timeout');
    });
  }

  function settingsForPhone() {
    var c = (w.rollerRaceState && w.rollerRaceState.raceSettings) || {};
    if (c.endByDistance && c.targetDistance > 0) return { mode: 'distance', target: Number(c.targetDistance) };
    if (c.endByTime && c.targetTime > 0) return { mode: 'time', target: Math.max(1, Math.round(c.targetTime / 60)) };
    return { mode: 'time', target: 600 };
  }
  function publish(state, startAt) {
    if (!pc.roomId) return;
    var o = { state: state, seq: ++pc.seq, at: sNow() };
    if (startAt) o.startAt = startAt;
    var st = settingsForPhone(); o.mode = st.mode; o.target = st.target;
    rest('PATCH', 'sessions/' + pc.roomId + '/race', o).catch(function (e) { console.warn('[RaceRoom] 상태 전송 실패', e && e.message); });
  }

  w.rrRoomPcStart = function (roomId) {
    w.rrRoomPcStop();
    loadOffset();
    pc.roomId = String(roomId); pc.seen = {}; pc.seeded = false; pc.seq = Date.now() % 1000000000;
    pc.offUsers = watch('sessions/' + pc.roomId + '/users', onUsers);
    pc.timer = setInterval(staleCheck, 1000);
    publish('idle');
    toast('Racing Room ' + pc.roomId + ' — 휴대폰 참가자를 기다립니다. 참가 트랙은 자동으로 연결됩니다.');
  };
  w.rrRoomPcStop = function () {
    if (pc.offUsers) pc.offUsers(); pc.offUsers = null;
    if (pc.timer) clearInterval(pc.timer); pc.timer = null;
    var rs = w.rollerRaceState; if (rs && rs.speedometers) rs.speedometers.forEach(function (sp) { if (sp.__phoneLive) dropPhone(sp, 'left'); });
    pc.roomId = null;
  };

  // 시작·일시정지·종료를 휴대폰에 알림 (래퍼: 원본 동작은 그대로)
  function wrapPc() {
    if (w.__rrRoomWrapped || typeof w.startRaceWithCountdown !== 'function' || typeof w.startRace !== 'function' || typeof w.stopRace !== 'function') return false;
    w.__rrRoomWrapped = true;
    var oCd = w.startRaceWithCountdown, oStart = w.startRace, oStop = w.stopRace;
    w.startRaceWithCountdown = function () {
      var st = w.rollerRaceState && w.rollerRaceState.raceState;
      if (pc.roomId && st !== 'running' && st !== 'paused') { pc.cdAt = Date.now(); publish('countdown', sNow() + START_DELAY_MS); }
      return oCd.apply(this, arguments);
    };
    w.startRace = function () {
      var before = w.rollerRaceState && w.rollerRaceState.raceState;
      var r = oStart.apply(this, arguments);
      if (pc.roomId && before !== 'running') {
        if (before === 'paused') publish('running');
        else {
          // 새 경기: 거리 기준 초기화. 카운트다운 없이 직접 시작한 경우엔 지금 시각으로 출발 알림
          if (!pc.cdAt || Date.now() - pc.cdAt > 8000) publish('countdown', sNow() + 1500);
          if (w.rollerRaceState.speedometers) w.rollerRaceState.speedometers.forEach(function (sp) { sp.__lastPhoneDist = 0; });
          pc.cdAt = 0;
        }
      }
      return r;
    };
    w.stopRace = function () {
      var before = w.rollerRaceState && w.rollerRaceState.raceState;
      var r = oStop.apply(this, arguments);
      if (pc.roomId && before !== 'finished' && before !== 'idle') publish('finished');
      return r;
    };
    var oPause = w.pauseRace;
    if (typeof oPause === 'function') w.pauseRace = function () { var r = oPause.apply(this, arguments); if (pc.roomId) publish('paused'); return r; };
    return true;
  }
  (function tryWrap() { if (!wrapPc()) setTimeout(tryWrap, 500); })();

  // PC 화면을 떠나면 구독 해제
  (function watchPcScreen() {
    var el = document.getElementById(PC_SCREEN);
    if (!el) { setTimeout(watchPcScreen, 500); return; }
    new MutationObserver(function () { if (!el.classList.contains('active') && pc.roomId) w.rrRoomPcStop(); }).observe(el, { attributes: true, attributeFilter: ['class'] });
  })();

  /* ============================= 휴대폰 ============================= */
  var ph = { on: false, room: null, track: null, offRace: null, timer: null, seq: 0, inflight: false, lastSeq: -1, startT: null, cdT: null, seeded: false };

  function R() { return w.__rrm; }

  function sendOnce(st) {
    var m = R(); if (!m || !ph.room || !ph.track) return;
    var S = m.S;
    var live = w.liveData || {};
    var o = {
      spd: S.stopped ? 0 : Math.round((S.rawKmh || 0) * 10) / 10,
      dist: Math.round((S.status === 'running' || S.status === 'done' ? S.dist : 0) * 10000) / 10000,
      hr: Number(live.heartRate) || 0, pw: Number(live.power) || 0,
      st: st || (S.status === 'running' ? 'run' : S.status === 'done' ? 'done' : 'wait'),
      wheel: S.wheel, seq: ++ph.seq, t: sNow()
    };
    ph.inflight = true;
    rest('PATCH', 'sessions/' + ph.room + '/users/' + ph.track + '/rr', o).catch(function () {}).then(function () { ph.inflight = false; });
  }

  function onRace(v) {
    if (!v || typeof v !== 'object') return;
    var m = R(); if (!m) return;
    var S = m.S, seq = Number(v.seq) || 0;
    if (!ph.seeded) { ph.seeded = true; ph.lastSeq = seq; return; }     // 입장 시점의 과거 상태는 무시(이미 진행 중인 레이스에 중간 참가하지 않음)
    if (seq === ph.lastSeq) return;
    ph.lastSeq = seq;
    if (v.state === 'countdown' && v.startAt) {
      if (S.status === 'running' || S.status === 'countdown') return;
      if (S.status === 'done') m.resetRace();
      if (v.mode === 'time' || v.mode === 'distance') { S.mode = v.mode; if (v.mode === 'time') S.targetMin = Math.min(600, Math.max(1, Number(v.target) || 10)); else S.targetKm = Math.min(500, Math.max(0.1, Number(v.target) || 5)); }
      startAligned(Number(v.startAt));
    } else if (v.state === 'finished') {
      cancelStart();
      if (S.status === 'running') m.finishRace(false);                 // 훈련 종료와 동일하게 결과 저장
    }
  }

  function cancelStart() {
    if (ph.cdT) { clearInterval(ph.cdT); ph.cdT = null; }
    if (ph.startT) { clearTimeout(ph.startT); ph.startT = null; }
    var ov = document.getElementById('rrmCountdown'); if (ov) ov.classList.add('hidden');
    var m = R(); if (m && m.S.status === 'countdown') m.S.status = 'idle';
  }

  function startAligned(serverStartAt) {
    var m = R(); if (!m) return;
    var wait = serverStartAt - sNow();
    if (wait < -2500) return;                                           // 이미 지난 출발 — 중간 참가 안 함
    cancelStart();
    m.S.status = 'countdown';
    var ov = document.getElementById('rrmCountdown'), num = document.getElementById('rrmCountdownNum');
    if (ov) ov.classList.remove('hidden');
    function show() {
      var left = Math.ceil((serverStartAt - sNow()) / 1000);
      if (num) num.textContent = left > 0 ? String(left) : 'GO';
    }
    show();
    ph.cdT = setInterval(show, 250);
    ph.startT = setTimeout(function () {
      cancelStart();
      if (m.S.status === 'idle' || m.S.status === 'countdown') m.beginRace();
    }, Math.max(0, wait));
  }

  function phoneOn() {
    var rm = w.__rrRoom;
    if (ph.on || !rm || rm.pc || !rm.track || !rm.roomId) return;
    ph.on = true; ph.room = String(rm.roomId); ph.track = String(rm.track); ph.seeded = false; ph.lastSeq = -1;
    loadOffset();
    ph.offRace = watch('sessions/' + ph.room + '/race', onRace);
    ph.timer = setInterval(function () { if (!ph.inflight) sendOnce(); }, 1000);
    var b = document.getElementById('rrmStartBtn'); void b;
    toast('트랙 ' + ph.track + ' 연결됨 — PC에서 레이스를 시작하면 자동으로 시작됩니다.');
  }
  function phoneOff() {
    if (!ph.on) return;
    ph.on = false;
    if (ph.offRace) ph.offRace(); ph.offRace = null;
    if (ph.timer) clearInterval(ph.timer); ph.timer = null;
    cancelStart();
    sendOnce('left');
  }

  // 휴대폰 화면 활성/비활성 감지
  (function watchPhScreen() {
    var el = document.getElementById(PH_SCREEN);
    if (!el) { setTimeout(watchPhScreen, 500); return; }
    function apply() { if (el.classList.contains('active')) phoneOn(); else phoneOff(); }
    new MutationObserver(apply).observe(el, { attributes: true, attributeFilter: ['class'] });
    apply();
  })();

  // 방에 들어와 있는 동안은 직접 시작을 막고 PC 시작 신호를 따른다
  (function guardStart() {
    function tryG() {
      if (w.__rrGuard || typeof w.rrmStart !== 'function') { if (!w.__rrGuard) setTimeout(tryG, 500); return; }
      w.__rrGuard = true;
      var o = w.rrmStart;
      w.rrmStart = function () {
        if (ph.on) { toast('Racing Room 참가 중입니다. PC에서 레이스를 시작하면 자동으로 시작됩니다.', 'info'); return; }
        return o.apply(this, arguments);
      };
    }
    tryG();
  })();

  w.__rrRoomApi = { pc: pc, ph: ph };
})(window);
