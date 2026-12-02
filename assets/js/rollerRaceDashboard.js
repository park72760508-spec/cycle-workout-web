/**
 * 실내 평로라 대회 대시보드
 * ANT+ 1:N 연결로 최대 15개 속도계 센서 관리
 */

// 바퀴 규격 데이터 (로드바이크 700C 휠셋)
const WHEEL_SPECS = {
  '23-622': {
    etrto: '23-622',
    size: '700 x 23C',
    circumference: 2096, // mm
    description: '구형 로드, 트랙'
  },
  '25-622': {
    etrto: '25-622',
    size: '700 x 25C',
    circumference: 2105, // mm
    description: '로드 표준'
  },
  '28-622': {
    etrto: '28-622',
    size: '700 x 28C',
    circumference: 2136, // mm
    description: '엔듀런스, 최신 로드'
  },
  '32-622': {
    etrto: '32-622',
    size: '700 x 32C',
    circumference: 2155, // mm
    description: '그래블, 하이브리드'
  }
};

// 전역 상태
window.rollerRaceState = {
  speedometers: [], // 속도계 목록
  connectedDevices: {}, // 연결된 ANT+ 디바이스 (deviceId -> device)
  raceState: 'idle', // idle, running, paused, finished
  startTime: null,
  pausedTime: 0,
  totalElapsedTime: 0,
  raceSettings: {
    endByDistance: true,
    targetDistance: 10, // km
    distanceMode: 'total', // 'individual' | 'total' | 'group' (개인 거리 / 통합 거리 / 단체=조별 합산)
    groupCount: 2, // 단체 모드: 조 수(1~10)
    groups: [], // 단체 모드: 조별 트랙 번호 [[1,2],[3,4],…]
    endByTime: false,
    targetTime: 0, // seconds (HH:MM:SS 형식으로 저장)
    wheelSize: '25-622' // 기본값: 700 x 25C
  },
  wakeLock: null, // 화면 잠금 해제용
  rankings: [], // 순위 정보
  rankDisplayStartIndex: 0, // 전광판 순위 표시 시작 인덱스
  rankDisplayTimer: null, // 순위 표시 순환 타이머
  raceDataHistory: [], // 경기 중 데이터 히스토리 (주기적 저장)
  dataSaveTimer: null, // 데이터 저장 타이머
  connectionStatusCheckTimer: null, // 연결 상태 체크 타이머
  needleAngles: {} // 각 속도계의 이전 바늘 각도 (속도계 ID -> 각도)
};

// ANT+ 통신 관련 전역 상태
window.antState = {
  usbDevice: null, // Web USB 디바이스
  inEndpoint: null, // 입력 엔드포인트
  outEndpoint: null, // 출력 엔드포인트
  isScanning: false, // 스캔 중 여부
  scanChannel: null, // 스캔 채널 번호
  foundDevices: [], // 검색된 디바이스 목록
  connectedChannels: {}, // 연결된 채널 (deviceId -> channelNumber)
  messageBuffer: [] // 메시지 버퍼 (여러 패킷으로 나뉜 메시지 처리용)
};

// ANT+ 채널 설정
const ANT_CHANNEL_CONFIG = {
  MAX_CHANNELS: 8, // USB ANT+ 수신기의 실제 최대 채널 수 (채널 0-7 또는 1-8)
  SCAN_CHANNEL: 0, // 스캔용 채널 번호 (스캔 모드에서는 채널 0번 하나만 사용)
  MIN_CHANNEL: 1, // 사용 가능한 최소 채널 번호
  MAX_CHANNEL: 7, // 사용 가능한 최대 채널 번호 (USB 수신기는 8개 채널만 지원)
  // 참고: 스캔 모드를 사용하므로 실제로는 채널 제한 없이 여러 디바이스 수신 가능
  // 하지만 하드웨어 제한을 고려하여 MAX_CHANNELS를 8로 설정
};

// 속도계 데이터 구조
/* ===== 2026-11-07: ANT+ 수신 핫패스 로그 게이트 + 트랙별 수신률 진단 =====
 * 센서 10대면 초당 40패킷 이상이 들어오므로 패킷마다 console.log 를 찍으면 브라우저가 느려진다.
 * 평소엔 로그를 끄고, 필요할 때만 localStorage.rrAntDiag='1' 또는 Shift+Alt+D 로 켠다(로그 + 트랙별 수신률 표시). */
function rrAntDiagOn() { try { return window.RR_ANT_DEBUG === true || localStorage.getItem('rrAntDiag') === '1'; } catch (e) { return !!window.RR_ANT_DEBUG; } }
/** 같은 종류의 경고는 10초에 한 번만(장시간 경기에서 콘솔이 쌓여 느려지는 것 방지) */
function rrWarnThrottled(key, msg, err) {
  const w = window.__rrWarnAt || (window.__rrWarnAt = {});
  const t = Date.now();
  if (w[key] && t - w[key] < 10000) return;
  w[key] = t;
  console.warn(msg, err && (err.message || err));
}
/** 2026-11-22 패킷 단위 상세 로그는 경기 진행·일시정지 중에는 끈다(진단을 켜 둔 채여도). 초당 수십~수백 줄 콘솔 출력이 메인 스레드를 막아
 *  USB 읽기가 밀리면 일부 스틱이 멈춘다. 수신률 표시(트랙별 /s)는 그대로 동작. 꼭 필요하면 window.RR_ANT_VERBOSE = true */
function rrAntVerbose() {
  if (window.RR_ANT_VERBOSE === true) return rrAntDiagOn();
  const rs = window.rollerRaceState && window.rollerRaceState.raceState;
  return rrAntDiagOn() && !(rs === 'running' || rs === 'paused');
}
function rrAntLog() { if (rrAntVerbose()) console.log.apply(console, arguments); }
/** 2026-11-22 ANT+ 블랙박스: 수신 끊김의 원인을 다음 발생 때 확정할 수 있도록 핵심 사건(USB 스톨·오류·수신 공백·복구 단계·화면 복귀)만 최근 150건 기록.
 *  새로고침 후에도 localStorage('rrAntBlackBox')에 남고, 콘솔에서 rrAntDump() 로 표/텍스트 확인. 패킷 단위 기록은 하지 않아 부하 없음. */
function rrBB(ev, info) {
  try {
    const q = window.__rrBB || (window.__rrBB = []);
    const a = window.antState || {};
    const rs = window.rollerRaceState && window.rollerRaceState.raceState;
    q.push({ t: new Date().toTimeString().slice(0, 8), ev: ev, info: info == null ? '' : String(info).slice(0, 140), race: rs || '', rxAgoSec: a.lastRxDataAt ? Math.round((Date.now() - a.lastRxDataAt) / 1000) : -1, vis: document.visibilityState });
    if (q.length > 150) q.shift();
    clearTimeout(window.__rrBBT);
    window.__rrBBT = setTimeout(function () { try { localStorage.setItem('rrAntBlackBox', JSON.stringify(window.__rrBB)); } catch (e) {} }, 500);
  } catch (e) {}
}
window.rrAntDump = function () {
  let q = window.__rrBB;
  if (!q || !q.length) { try { q = JSON.parse(localStorage.getItem('rrAntBlackBox') || '[]'); } catch (e) { q = []; } }
  try { console.table(q); } catch (e) {}
  return q.map(function (r) { return r.t + ' ' + r.ev + ' ' + r.info + ' [race=' + r.race + ' rxAgo=' + r.rxAgoSec + 's ' + r.vis + ']'; }).join('\n');
};
/** 스틱 생존 확인: ANT 버전 요청(0x4D, 채널0, 0x3E)을 보내고 timeoutMs 안에 USB 로 아무 응답이 오면 true.
 *  센서가 조용한 것(라이더 정지·센서 절전)과 스틱/USB 가 멈춘 것을 구분해, 멀쩡한 스틱을 닫았다 여는(전 트랙 동시 끊김) 복구를 피한다. */
async function rrProbeStick(timeoutMs) {
  const a = window.antState;
  if (!a || !a.usbDevice || !a.usbDevice.opened) return false;
  if (!window.antMessageListenerActive) { a.isScanning = true; window.antMessageListenerActive = true; startANTMessageListener(); }
  const t0 = Date.now();
  await sendANTMessage(0x4D, [0x00, 0x3E]);
  const end = t0 + (timeoutMs || 1200);
  while (Date.now() < end) {
    if ((a.lastRxDataAt || 0) >= t0) return true;
    await new Promise(function (r) { setTimeout(r, 100); });
  }
  return false;
}
/** 2026-11-22 USB 작업(close/reset/open)이 멈춘 스틱에서 영원히 끝나지 않을 수 있어(macOS 에서 대기 중 전송이 남아 있으면 특히) 제한 시간을 둔다 */
function rrWithTimeout(promise, ms, label) {
  return Promise.race([promise, new Promise(function (_, rej) { setTimeout(function () { rej(new Error(label + ' 시간 초과')); }, ms); })]);
}
window.rrAntDiagToggle = function (on) {
  try { localStorage.setItem('rrAntDiag', on ? '1' : '0'); } catch (e) {}
  window.RR_ANT_DEBUG = !!on;
  rrAntDiagRender();
};
document.addEventListener('keydown', function (e) {
  if (e.shiftKey && e.altKey && (e.key === 'D' || e.key === 'd' || e.code === 'KeyD')) {
    window.rrAntDiagToggle(!rrAntDiagOn());
    if (typeof showToast === 'function') showToast('ANT+ 수신률 진단 ' + (rrAntDiagOn() ? 'ON' : 'OFF'));
  }
});
// 트랙별 최근 5초 수신 패킷 수 → 초당 패킷(속도 센서 정상 약 4.0/s)과 예상 유실률
function rrAntDiagRender() {
  const on = rrAntDiagOn();
  const now = Date.now();
  const sp = (window.rollerRaceState && window.rollerRaceState.speedometers) || [];
  sp.forEach(s => {
    const el = document.getElementById('pps-' + s.id);
    if (!el) return;
    if (!on || !s.deviceId) { if (el.textContent) el.textContent = ''; return; }
    const ts = s.pktTimes || [];
    let n = 0;
    for (let i = ts.length - 1; i >= 0 && now - ts[i] <= 5000; i--) n++;
    const rate = n / 5;
    const loss = Math.max(0, 1 - rate / 4.03);
    el.textContent = rate.toFixed(1) + '/s' + (rate > 0 ? ' · 유실≈' + Math.round(loss * 100) + '%' : '');
    el.style.color = rate === 0 ? '#ff3b3b' : (loss > 0.1 ? '#ff8c00' : '#a3e635');
  });
}
setInterval(function () { if (rrScrOn()) rrAntDiagRender(); }, 1000);

/* ===== 진단하기 패널 (2026-11-07): Shift+Alt+D 와 같은 진단을 켜고, 트랙별 수신률을 실시간으로 보여준다 ===== */
const RR_DIAG_MIN = 3.5, RR_DIAG_MAX = 4.1;
function rrDiagRates() {
  const now = Date.now();
  return ((window.rollerRaceState && window.rollerRaceState.speedometers) || [])
    .filter(s => s.id >= 1 && s.id <= 10 && s.deviceId)
    .map(s => {
      const ts = s.pktTimes || [];
      let n = 0;
      for (let i = ts.length - 1; i >= 0 && now - ts[i] <= 5000; i--) n++;
      const rate = n / 5;
      let st = 'ok', label = '정상';
      if (rate === 0) { st = 'none'; label = '수신 없음'; }
      else if (rate < RR_DIAG_MIN) { st = 'low'; label = '낮음'; }
      else if (rate > RR_DIAG_MAX) { st = 'high'; label = '높음'; }
      return { id: s.id, name: s.pairingName || '', deviceId: s.deviceId, rate, st, label };
    });
}
function rrRenderAntDiag() {
  const box = document.getElementById('rrDiagRows');
  if (!box) return;
  const rows = rrDiagRates();
  if (!rows.length) { box.innerHTML = '<div class="rr-diag-empty">센서가 지정된 트랙이 없습니다. 속도계 목록에서 센서 ID를 먼저 지정해 주세요.</div>'; return; }
  box.innerHTML = rows.map(r => {
    const pct = Math.min(100, r.rate / 5 * 100);
    return `<div class="rr-diag-row rr-diag-${r.st}">
      <span class="rr-diag-trk">트랙${r.id}</span>
      <span class="rr-diag-nm">${(r.name || ('ID ' + r.deviceId)).replace(/</g, '&lt;')}</span>
      <span class="rr-diag-bar"><i style="width:${pct}%"></i><b style="left:${RR_DIAG_MIN / 5 * 100}%"></b><b style="left:${RR_DIAG_MAX / 5 * 100}%"></b></span>
      <span class="rr-diag-val">${r.rate.toFixed(1)}<small>/s</small></span>
      <span class="rr-diag-chip">${r.label}</span>
    </div>`;
  }).join('');
}
function rrCloseAntDiag() {
  const m = document.getElementById('rrDiagModal');
  if (m) m.remove();
  if (window.__rrDiagTimer) { clearInterval(window.__rrDiagTimer); window.__rrDiagTimer = null; }
}
function rrOpenAntDiag() {
  window.rrAntDiagToggle(true); // Shift+Alt+D 와 같은 진단 ON (로그 + 트랙별 수신률 표시)
  rrCloseAntDiag();
  const m = document.createElement('div');
  m.id = 'rrDiagModal';
  m.className = 'rr-diag-modal';
  m.innerHTML = `<div class="rr-diag-panel" role="dialog" aria-label="ANT+ 수신 진단">
    <div class="rr-diag-head"><span>ANT+ 수신 진단</span><button type="button" class="rr-diag-x" aria-label="닫기">✕</button></div>
    <div class="rr-diag-guide">트랙별 수신률이 <b>3.5~4.1/s</b>이면 정상입니다.</div>
    <div class="rr-diag-sub">참가 선수가 페달링하는 상태에서 확인하세요. 최근 5초 평균이며 센서 정상값은 약 4.03/s 입니다.</div>
    <div id="rrDiagRows" class="rr-diag-rows"></div>
    <div class="rr-diag-foot"><button type="button" class="rr-diag-off">진단 끄기</button><button type="button" class="rr-diag-ok">닫기</button></div>
  </div>`;
  document.body.appendChild(m);
  m.addEventListener('click', e => { if (e.target === m) rrCloseAntDiag(); });
  m.querySelector('.rr-diag-x').onclick = rrCloseAntDiag;
  m.querySelector('.rr-diag-ok').onclick = rrCloseAntDiag;
  m.querySelector('.rr-diag-off').onclick = () => { window.rrAntDiagToggle(false); rrCloseAntDiag(); if (typeof showToast === 'function') showToast('ANT+ 수신률 진단 OFF'); };
  rrRenderAntDiag();
  window.__rrDiagTimer = setInterval(rrRenderAntDiag, 1000);
}
window.rrOpenAntDiag = rrOpenAntDiag;

/** 트랙별 바퀴 규격 스펙(둘레 mm). 트랙에 설정이 없으면 기본 25-622 */
function rrWheelSpecFor(sp) {
  const key = sp && sp.wheelSize;
  return WHEEL_SPECS[key] || WHEEL_SPECS['25-622'];
}

class SpeedometerData {
  constructor(id, name, deviceId = null) {
    this.id = id;
    this.name = name;
    this.deviceId = deviceId;
    this.pairingName = null; // 페어링 시 설정되는 이름 (트랙명과 별도)
    this.wheelSize = '25-622'; // 트랙별 바퀴 규격 (속도·거리 계산에 사용)
    this.connected = false;
    this.currentSpeed = 0; // km/h
    this.maxSpeed = 0; // km/h
    this.averageSpeed = 0; // km/h
    this.totalDistance = 0; // km
    this.totalRevolutions = 0; // 총 회전수
    this.lastUpdateTime = null;
    this.lastRevolutions = 0; // 마지막 회전수 (CSC 센서에서)
    this.lastEventTime = 0; // 마지막 이벤트 시간 (1/1024초 단위)
    this.lastPacketTime = 0; // 마지막 패킷 수신 시간 (ms)
    this.speedHistory = []; // 최근 속도 기록 (그래프용)
    this.speedSum = 0; // 평균 속도 계산용
    this.speedCount = 0; // 평균 속도 계산용
    this.filteredSpeed = 0; // [가민 스타일] 필터링 속도
    this.lastDecelerationCheck = Date.now(); // [가민 스타일] 감속 체크 시간
    this.previousSpeed = 0; // [가민 스타일] 이전 속도 (궤적선 동기화용)
    
    // 가민 스타일: 고급 속도 계산 및 바늘 애니메이션
    this.speedHistorySmoothed = []; // 스무딩된 속도 히스토리 (최근 5개)
    this.lastSpeedUpdateTime = null; // 마지막 속도 업데이트 시간
    this.acceleration = 0; // 가속도 (km/h/s)
    this.lastAcceleration = 0; // 이전 가속도
    this.needleTargetAngle = null; // 바늘 목표 각도
    this.needleCurrentAngle = null; // 바늘 현재 각도
    this.needleVelocity = 0; // 바늘 각속도 (도/초)
    this.lastNeedleUpdateTime = null; // 마지막 바늘 업데이트 시간
  }
}

/**
 * 대시보드 초기화
 */
/**
 * 대시보드 초기화
 * 센서 연결 즉시 정지 감지가 작동하도록 타이머 로직을 전면에 배치했습니다.
 */
function initRollerRaceDashboard() {
  console.log('[평로라 대회] 대시보드 초기화');
  
  // 저장된 데이터 및 설정 로드
  loadSpeedometerList();
  createSpeedometerGrid();
  updateSpeedometerListUI();
  loadRaceSettings();
  loadTargetSettings();
  
  // 수신기 및 UI 상태 초기화
  updateReceiverButtonStatus();
  window.rollerRaceTimer = null;
  
  // 전광판 초기값 설정
  const scoreboardTimeEl = document.getElementById('scoreboardTime');
  const scoreboardDistanceEl = document.getElementById('scoreboardDistance');
  const scoreboardRidersEl = document.getElementById('scoreboardRiders');
  if (scoreboardTimeEl) scoreboardTimeEl.textContent = '00:00:00';
  if (scoreboardDistanceEl) scoreboardDistanceEl.innerHTML = '0<span class="rr-frac">.00</span>';
  if (scoreboardRidersEl) scoreboardRidersEl.textContent = '0';
  
  // 순위 표시 초기화 및 타겟 설정 업데이트
  window.rollerRaceState.rankDisplayStartIndex = 0;
  stopRankDisplayRotation();
  updateTargetSettingsDisplay();
  
  // 버튼 초기 상태 설정
  const btnStart = document.getElementById('btnStartRace');
  const btnPause = document.getElementById('btnPauseRace');
  const btnStop = document.getElementById('btnStopRace');
  const btnBack = document.getElementById('btnBackFromRollerRace');
  
  if (btnStart) btnStart.disabled = false;
  if (btnPause) btnPause.disabled = true;
  if (btnStop) btnStop.disabled = true;
  if (btnBack) btnBack.disabled = false;

  // [핵심 수정] 경기 시작 전이라도 센서가 인식되면 정지를 감지할 수 있도록 타이머 즉시 시작
  startConnectionStatusCheck(); 

  // 화면 잠금 활성화 및 리사이즈 이벤트 등록
  activateWakeLock();
  let resizeTimeout;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => { normalizeTrackWidths(); }, 150);
  });
}

/**
 * 속도계 그리드 생성 (10개, 5개씩 2줄)
 */
function createSpeedometerGrid() {
  const grid = document.getElementById('speedometerGrid');
  if (!grid) return;
  
  grid.innerHTML = '';
  
  // 10개 속도계 생성
  for (let i = 0; i < 10; i++) {
    const speedometer = window.rollerRaceState.speedometers[i] || new SpeedometerData(i + 1, `트랙${i + 1}`);
    if (!window.rollerRaceState.speedometers[i]) {
      window.rollerRaceState.speedometers[i] = speedometer;
    }
    
    const speedometerEl = createSpeedometerElement(speedometer);
    grid.appendChild(speedometerEl);
    
    // 페어링 이름 업데이트
    if (speedometer.pairingName) {
      updateSpeedometerPairingName(speedometer.id, speedometer.pairingName);
    }
    
    // 연결 상태 업데이트
    // deviceId가 없으면 미연결, deviceId가 있으면 준비됨 또는 연결됨 상태로 표시
    if (speedometer.__phoneLive) {
      updateSpeedometerConnectionStatus(speedometer.id, true, 'connected');
    } else if (!speedometer.deviceId) {
      updateSpeedometerConnectionStatus(speedometer.id, false, 'disconnected');
    } else if (speedometer.connected) {
      // 센서 데이터를 받고 있으면 연결됨
      updateSpeedometerConnectionStatus(speedometer.id, true, 'connected');
    } else {
      // deviceId가 있지만 센서 데이터를 받지 않고 있으면 준비됨
      updateSpeedometerConnectionStatus(speedometer.id, false, 'ready');
    }
  }
  rrApplySplitViewBox();
  setTimeout(rrPlaceRankBadges, 50);
}

/**
 * 속도계 요소 생성
 */
// 디지털 숫자 표시: 정수는 크게, 소수점 이하는 작게
/** 발열 경감(2026-12-02): Race 화면이 보일 때만 표시 전용 interval 이 일하도록 */
function rrScrOn() { const s = document.getElementById('rollerRaceDashboardScreen'); return !!s && s.classList.contains('active') && !document.hidden; }
function rrSetDigital(el, str) {
  if (el.__s === str && el.firstChild) return; // 값이 같으면 DOM 재작성 생략
  el.__s = str;
  const i = String(str).indexOf('.');
  if (el.classList.contains('speed-value')) {
    /* 이동거리(가운데): 일의 자리 숫자가 칸 정중앙, 윗자리는 왼쪽·소수점은 오른쪽 */
    const ip = i < 0 ? String(str) : str.slice(0, i);
    el.innerHTML = '<span class="rr-int"><span class="rr-head">' + ip.slice(0, -1) + '</span><span class="rr-one">' + ip.slice(-1) + '</span></span>' +
      (i < 0 ? '' : '<span class="rr-decw"><small class="rr-dec">' + str.slice(i) + '</small></span>');
    return;
  }
  el.innerHTML = i < 0 ? `<span class="rr-int">${str}</span>`
    : `<span class="rr-int">${str.slice(0, i)}</span><small class="rr-dec">${str.slice(i)}</small>`;
}

// 창분할 보기: 속도계 원이 카드 좌우를 꽉 채우도록 viewBox 크롭
/* 2026-11-20 속도계 표시 방식: 설정 메뉴 버튼으로만 바뀜. ON(기본)=전체 화면 표시 유지, OFF=분할 화면 표시(rr-gs 클래스) */
function rrGaugeFullOn() { try { return localStorage.getItem('rrGaugeFull') !== '0'; } catch (e) { return true; } }
function rrApplyGaugeStyle() {
  const scr = document.getElementById('rollerRaceDashboardScreen');
  const on = rrGaugeFullOn();
  if (scr) scr.classList.toggle('rr-gs', !on);
  const b = document.getElementById('btnRaceGaugeStyle');
  if (b) { b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  try { rrApplySplitViewBox(); } catch (e) {}
}
window.rrToggleGaugeStyle = function () {
  try { localStorage.setItem('rrGaugeFull', rrGaugeFullOn() ? '0' : '1'); } catch (e) {}
  rrApplyGaugeStyle();
  try { normalizeTrackWidths(); rrAlignGridToTrack(); } catch (e) {}
  setTimeout(() => { try { rrFillSplitHeight(); rrPlaceRankBadges(); } catch (e) {} }, 60);
  try { window.dispatchEvent(new Event('resize')); } catch (e) {}
};
function rrApplySplitViewBox() {
  const split = document.getElementById('rollerRaceDashboardScreen')?.classList.contains('rr-gs'); /* 속도계 표시 방식(분할 화면 표시 = OFF) */
  document.querySelectorAll('#speedometerGrid .speedometer-svg').forEach(svg => {
    /* 눈금 숫자는 궤적선 위에 그림(이미 그려진 카드도 순서 보정) */
    const lb = svg.querySelector('.speedometer-labels'), np = svg.querySelector('.speedometer-needle-path');
    if (lb && np && (np.compareDocumentPosition(lb) & Node.DOCUMENT_POSITION_PRECEDING)) np.parentNode.insertBefore(lb, np.nextSibling);
    // 창분할 보기: 눈금 숫자는 호 바깥(기존 위치), 창분할 아님: 눈금 호가 검은 바탕 좌우 끝까지 닿도록 확대 + 숫자는 호 안쪽
    svg.setAttribute('viewBox', split ? '-12 33 224 130' : '14 52 172 116');
    const r = split ? 98 : 55;
    svg.querySelectorAll('.speedometer-labels text').forEach((t, i) => {
      const rad = ((180 - (i * 20 / 120) * 180 + 180) * Math.PI) / 180;
      t.setAttribute('x', 100 + r * Math.cos(rad));
      t.setAttribute('y', 140 + r * Math.sin(rad));
      t.setAttribute('font-size', split ? 15 : 10.5); // 일반 보기: 안쪽 눈금 숫자 30% 축소
    });
  });
}

function createSpeedometerElement(speedometer) {
  const container = document.createElement('div');
  container.className = 'speedometer-container';
  container.id = `speedometer-${speedometer.id}`;
  container.dataset.speedometerId = speedometer.id;
  
  container.innerHTML = `
    <div class="speedometer-header" style="display: flex !important; justify-content: space-between !important; align-items: center !important; width: 100% !important; position: relative !important;">
      <span class="speedometer-pairing-name" id="pairing-name-${speedometer.id}">${speedometer.pairingName || ''}</span>
      <span class="speedometer-name" style="--rr-c:${getMascotColor(speedometer.id)}">트랙${speedometer.id}</span>
      <div class="connection-status-center" id="status-${speedometer.id}" style="position: static !important; left: auto !important; transform: none !important; flex: 0 0 auto !important; text-align: right !important; margin-left: auto !important; order: 3 !important; justify-content: flex-end !important;">
        <span class="status-dot disconnected"></span>
        <span class="status-text">미연결</span>
      </div>
    </div>
    <span class="rr-group-badge" id="rr-group-badge-${speedometer.id}" style="display:none;"></span>
    <div class="speedometer-dial">
      <svg class="speedometer-svg" viewBox="0 0 200 200">
        <!-- 아래쪽 반원 배경 (원지름의 1/4만큼 아래로 이동) -->
        <path class="speedometer-arc-bg" d="M 20 140 A 80 80 0 0 1 180 140" 
              fill="none" stroke="rgba(255, 255, 255, 0.15)" stroke-width="1.5"/>
        
        <!-- 속도 눈금 (0~120km/h) -->
        <g class="speedometer-ticks">
          ${generateSpeedometerTicks()}
        </g>
        
        <!-- 바늘 행적선 (바늘 밑에 위치) -->
        <g id="needle-path-${speedometer.id}" class="speedometer-needle-path" transform="translate(100, 140)">
        </g>

        <!-- 속도 숫자 (반원 바깥쪽, 20단위만) — 2026-11-20 궤적선 위에 그려 숫자가 가려지지 않게 -->
        <g class="speedometer-labels">
          ${generateSpeedometerLabels()}
        </g>
        
        <!-- 바늘 (원의 중심에 위치, 원지름의 1/4만큼 아래로 이동, 초기 위치: 270도) -->
        <!-- 바늘은 원의 위쪽 가장자리에서 시작하여 원 안에 보이지 않게 함 -->
        <g class="speedometer-needle" transform="translate(100, 140)">
          <line id="needle-${speedometer.id}" 
                x1="0" y1="-7" 
                x2="0" y2="-80" 
                stroke="#ff0000" 
                stroke-width="3" 
                stroke-linecap="round"
                transform="rotate(-90)"/>
        </g>
        
        <!-- 바늘 중심 원: 바늘 위에 그려 바늘 시작부가 원 테두리 밖/안으로 비치지 않게 함 -->
        <circle cx="100" cy="140" r="7" fill="#000000" stroke="#ff0000" stroke-width="2"/>
        
        <!-- km/h 라벨 (바늘 중심 아래, 바늘에 붙지 않게 간격 유지, 문자 높이의 1/2만큼 아래로 이동) -->
        <text x="100" y="155" 
              text-anchor="middle" 
              dominant-baseline="middle"
              fill="#ffffff" 
              font-size="10" 
              font-weight="500">km/h</text>
      </svg>
      <!-- 순위 표시 (속도계 검은 바탕 하단 중앙) -->
      <div class="rank-display-bottom">
        <img class="rank-value-bottom" id="rank-value-${speedometer.id}" src="" alt="" style="display: none;" />
        <span class="rr-sp-badge" id="rr-sp-badge-${speedometer.id}" style="display:none;"></span>
      </div>
    </div>
    <div class="speedometer-info disconnected">
      <!-- 좌측: 최대속도, 평균속도 (2줄) -->
      <div class="speed-display-left">
        <div class="speed-stat-row speed-stat-max">
          <span class="speed-stat-value" id="max-speed-value-${speedometer.id}"><span class="rr-int">0</span><small class="rr-dec">.0</small></span>
          <div class="speed-stat-label-wrapper">
            <span class="speed-stat-label">최대</span>
            <span class="speed-unit-bottom">km/h</span>
          </div>
        </div>
        <div class="speed-stat-row speed-stat-avg">
          <span class="speed-stat-value" id="avg-speed-value-${speedometer.id}"><span class="rr-int">0</span><small class="rr-dec">.0</small></span>
          <div class="speed-stat-label-wrapper">
            <span class="speed-stat-label">평속</span>
            <span class="speed-unit-bottom">km/h</span>
          </div>
        </div>
      </div>
      <!-- 중앙: 거리 (단위는 하단에 표시) -->
      <div class="speed-display-center">
        <div class="speed-value-wrapper">
          <span class="speed-value" id="distance-value-${speedometer.id}"><span class="rr-int"><span class="rr-head"></span><span class="rr-one">0</span></span><span class="rr-decw"><small class="rr-dec">.0</small></span></span>
          <div class="speed-unit-bottom">km</div>
        </div>
      </div>
      <!-- 우측: 현재속도 -->
      <div class="distance-display-right">
        <div class="speed-value-wrapper">
          <span class="distance-value" id="speed-value-${speedometer.id}"><span class="rr-int">0</span><small class="rr-dec">.0</small></span>
          <div class="speed-unit-bottom">km/h</div>
        </div>
      </div>
    </div>
  `;
  
  return container;
}

/**
 * 속도계 눈금 생성 (0~120km/h, 자동차 속도계 스타일)
 * 모든 눈금 표시 (5km/h 간격), 20단위는 긴 눈금, 나머지는 짧은 눈금
 * 원 중심으로 180도 회전
 * 하단 왼쪽(180도) = 0km/h, 위쪽(90도) = 60km/h, 하단 오른쪽(0도) = 120km/h
 * 원지름의 1/4만큼 아래로 이동
 */
function generateSpeedometerTicks() {
  let ticks = '';
  const centerX = 100;
  const centerY = 140; // 원의 중심 (원지름의 1/4만큼 아래로 이동: 100 + 40 = 140)
  const radius = 80;
  const maxSpeed = 120;
  
  // 0~120km/h, 5km/h 간격으로 모든 눈금 표시
  // 하단 왼쪽(180도, 0km/h)에서 시작해서 위쪽(90도, 60km/h)를 거쳐 하단 오른쪽(0도, 120km/h)까지
  for (let speed = 0; speed <= maxSpeed; speed += 5) {
    // 각도 계산: 180도에서 시작해서 90도를 거쳐 0도로, 그 다음 180도 회전
    // speed = 0 → 180도 (하단 왼쪽), speed = 60 → 90도 (위쪽), speed = 120 → 0도 (하단 오른쪽)
    // 180도 회전: 각도에 180도 추가
    let angle = 180 - (speed / maxSpeed) * 180;
    angle = angle + 180; // 원 중심으로 180도 회전
    
    const rad = (angle * Math.PI) / 180;
    
    // 반원의 곡선 부분에 눈금 표시 (자동차 속도계 스타일)
    // 눈금은 반원의 곡선을 따라 안쪽에서 바깥쪽으로
    const innerRadius = radius - 10; // 안쪽 시작점
    const x1 = centerX + innerRadius * Math.cos(rad);
    const y1 = centerY + innerRadius * Math.sin(rad);
    
    // 주요 눈금 (20km/h 간격)은 길게, 나머지는 짧게
    const isMajor = speed % 20 === 0;
    const tickLength = isMajor ? 14 : 7;
    const x2 = centerX + (innerRadius + tickLength) * Math.cos(rad);
    const y2 = centerY + (innerRadius + tickLength) * Math.sin(rad);
    
    // 흰색 눈금 (자동차 속도계 스타일)
    ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" 
                    stroke="#ffffff" 
                    stroke-width="${isMajor ? 2.5 : 1.5}"/>`;
  }
  
  return ticks;
}

/**
 * 속도계 라벨 생성 (0~120km/h, 20단위만 표시, 자동차 속도계 스타일)
 * 원 중심으로 180도 회전
 * 반원의 둘레에 숫자가 닿지 않도록 약간의 간격 유지
 * 하단 왼쪽(180도) = 0km/h, 위쪽(90도) = 60km/h, 하단 오른쪽(0도) = 120km/h
 * 원지름의 1/4만큼 아래로 이동
 */
function generateSpeedometerLabels() {
  let labels = '';
  const centerX = 100;
  const centerY = 140; // 원의 중심 (원지름의 1/4만큼 아래로 이동: 100 + 40 = 140)
  const radius = 80;
  const maxSpeed = 120;
  
  // 주요 속도 표시 (0, 20, 40, 60, 80, 100, 120) - 20단위만
  const speeds = [0, 20, 40, 60, 80, 100, 120];
  
  speeds.forEach(speed => {
    // 각도 계산: 180도에서 시작해서 90도를 거쳐 0도로, 그 다음 180도 회전
    // speed = 0 → 180도 (하단 왼쪽), speed = 60 → 90도 (위쪽), speed = 120 → 0도 (하단 오른쪽)
    // 180도 회전: 각도에 180도 추가
    let angle = 180 - (speed / maxSpeed) * 180;
    angle = angle + 180; // 원 중심으로 180도 회전
    
    const rad = (angle * Math.PI) / 180;
    
    // 반원 바깥쪽에 배치, 숫자가 닿지 않도록 간격 유지 (자동차 속도계 스타일)
    const labelRadius = radius + 18;
    const x = centerX + labelRadius * Math.cos(rad);
    const y = centerY + labelRadius * Math.sin(rad);
    
    // 숫자 역순 표시: 120 → 0, 100 → 20, 80 → 40, 60 → 60, 40 → 80, 20 → 100, 0 → 120
    const displayValue = maxSpeed - speed;
    
    // 흰색 숫자 (자동차 속도계 스타일)
    labels += `<text x="${x}" y="${y}" 
                     text-anchor="middle" 
                     dominant-baseline="middle"
                     fill="#ffffff" 
                     font-size="15" 
                     font-weight="700">${displayValue}</text>`;
  });
  
  return labels;
}

/**
 * 속도계 바늘 업데이트 (애니메이션 포함, 0~120km/h)
 * 바늘 각도 계산: 270도 + 180도*(속도/120)
 * 속도 0 → 270도 (초기 위치), 속도 60 → 360도(0도), 속도 120 → 450도(90도)
 * 바늘 중심: 원의 중심 (100, 140) - 원지름의 1/4만큼 아래로 이동
 * 60km/h 경계를 넘어갈 때 반대로 돌아가지 않도록 연속적인 각도 추적

 */








/**
 * 속도계 바늘 업데이트 — 모바일 훈련 화면의 파워 게이지 로직과 동일하게 동작
 * (파워값 대신 속도값 사용): 목표값을 저장하고, 매 프레임 표시값이 목표를 0.15 비율로 따라가며(보간)
 * 각도 = -90 + (표시값/120) * 180 로 바늘을 직접 회전(transition 없음). 0km/h → 왼쪽(0 눈금) 시작.
 */
function updateSpeedometerNeedle(speedometerId, speed) {
  const sp = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  if (!sp) return;
  /*
   * 2026-11-14 STELVIO Race 속도 표시 고도화: 센서에서 온 속도(speed)는 '표시 원본'(dispRawSpeed)으로만 기록하고,
   * 화면(속도 숫자·바늘·눈금 궤적·직선 트랙 속도)은 프레임 루프에서 [3초 시간가중 평균 → 스프링(바늘)/순차 카운트(숫자)]를 거쳐 그린다.
   * 계산용 값(currentSpeed·최대/평균 속도·거리·순위)은 건드리지 않는다.
   */
  sp.dispRawSpeed = Math.max(0, Number(speed) || 0);
  if (sp.dispRawSpeed > 0 && sp.dispStopped) { sp.dispStopped = false; sp.__sp3 = []; } // 다시 구르기 시작: 정지 해제, 3초 평균을 새로 시작
  sp.needleTargetSpeed = sp.dispRawSpeed;
  if (sp.needleDisplaySpeed === undefined) sp.needleDisplaySpeed = 0;
  rrStartNeedleLoop();
}

/** 속도 표시 상태 초기화(경기 시작·트랙 초기화) — 0 으로 즉시 되돌림 */
function rrResetSpeedDisplay(sp) {
  if (!sp) return;
  sp.dispRawSpeed = 0; sp.needleTargetSpeed = 0; sp.needleDisplaySpeed = 0; sp.needleTrailStep = undefined; sp.needleDrawn = false;
  sp.__gs = null; sp.__sp3 = []; sp.__txt = ''; sp.__els = null; sp.__ang = null;
  sp.dispStopped = false; sp.__stopApplied = false; sp.lastEvtIntervalMs = 0; sp.postStopFirst = false;
  const v = document.getElementById(`speed-value-${sp.id}`); if (v) rrSetDigital(v, '0.0');
  const t = document.getElementById(`straight-speed-text-${sp.id}`); if (t) t.textContent = '0.0';
}

let rrNeedleRaf = null;
let rrNeedleBeat = 0;
/** 한 프레임: 모든 트랙의 표시 속도 갱신. 아직 움직이는 중이면 true */
function rrDisplayFrame() {
  const scr = document.getElementById('rollerRaceDashboardScreen');
  if (!scr || !scr.classList.contains('active') || document.hidden) return false; // 화면이 숨겨지면 중지
  const SG = window.StelvioGaugeSpring;
  const now = (window.performance && performance.now) ? performance.now() : Date.now();
  let moving = false;
  window.rollerRaceState.speedometers.forEach(sp => {
    if (!sp) return;
    try {
      const raw = sp.dispRawSpeed || 0;
      let x, num, tgt = raw;
      if (SG && SG.avgHold && SG.step) {
        const buf = sp.__sp3 || (sp.__sp3 = []);
        const gs = sp.__gs || (sp.__gs = SG.create(sp.needleDisplaySpeed || 0));
        let stepOpt = { omega: 6, omegaZero: 9, eps: 0.05, minRate: 7, k: 3.5, maxRate: 45 };
        if (sp.dispStopped) {
          // 정지 확정(3초 이상 새 휠 이벤트 없음): 평균을 건너뛰고 목표 0, 빠른 스프링·카운터(0 아래로 내려가지 않음). 정지 때만 작동.
          if (!sp.__stopApplied) { sp.__stopApplied = true; buf.length = 0; buf.push({ t: now, p: 0 }); }
          tgt = 0; stepOpt = { omega: 16, omegaZero: 16, eps: 0.3, minRate: 50, k: 8, maxRate: 300 };
        } else {
          sp.__stopApplied = false;
          tgt = SG.avgHold(buf, raw, now, 3000, false);            // 3초 시간가중 평균(기존 그대로)
        }
        SG.step(gs, tgt, now, stepOpt);
        x = gs.x; num = gs.n;
        if (Math.abs(tgt - gs.x) > 0.05 || Math.abs(gs.n - tgt) > 0.05 || Math.abs(gs.v) > 0.2 || buf.length > 1) moving = true;
      } else {                                                      // 스프링 모듈이 없으면 기존 방식
        const cur = sp.needleDisplaySpeed || 0, diff = raw - cur;
        if (Math.abs(diff) > 0.1) { x = cur + diff * 0.15; moving = true; } else { x = raw; }
        num = raw;
      }
      sp.needleDisplaySpeed = x;
      const E = (sp.__els && sp.__els.needle && sp.__els.needle.isConnected) ? sp.__els : (sp.__els = {
        needle: document.getElementById(`needle-${sp.id}`),
        val: document.getElementById(`speed-value-${sp.id}`),
        straight: document.getElementById(`straight-speed-text-${sp.id}`)
      });
      // 바늘
      const ang = calculateNeedleAngle(x);
      if (E.needle && (sp.__ang == null || Math.abs(ang - sp.__ang) >= 0.02)) {
        sp.__ang = ang;
        E.needle.style.transition = 'none';
        E.needle.setAttribute('transform', `rotate(${ang.toFixed(2)})`);
        window.rollerRaceState.needleAngles[sp.id] = ang;
      }
      sp.needleDrawn = true;
      // 궤적선: 2.5km/h 단계가 바뀔 때만 갱신
      const step = Math.floor(x / 2.5);
      if (step !== sp.needleTrailStep) { sp.needleTrailStep = step; updateSpeedometerNeedlePath(sp.id, x); }
      // 속도 숫자(중간 값을 빠짐없이 지나가는 카운트): 바뀔 때만 DOM 갱신
      const txt = (Math.max(0, num)).toFixed(1);
      if (txt !== sp.__txt) {
        sp.__txt = txt;
        if (E.val) rrSetDigital(E.val, txt);
        if (E.straight) E.straight.textContent = txt;
      }
    } catch (eSp) { rrWarnThrottled('needle', '[Race] 속도 표시 오류(트랙 ' + (sp && sp.id) + ', 계속):', eSp); }
  });
  return moving;
}
function rrStartNeedleLoop() {
  // 안드로이드 WebView 가 프레임 신호를 늦게/안 줄 때 33ms 타이머가 대신 구동(움직임이 끝나면 스스로 멈춤, 새 데이터가 오면 다시 켬)
  const ensureFallback = () => { if (window.StelvioGaugeSpring && window.StelvioGaugeSpring.fallback) window.StelvioGaugeSpring.fallback('race', rrDisplayFrame, () => rrNeedleBeat); };
  ensureFallback();
  // 2026-11-10 장시간 경기 안정화: 루프가 예외로 죽었는데 id 만 남으면 '이미 실행 중'으로 막혀 모든 바늘이 멈췄다 → 1초 넘게 프레임이 없으면 다시 시작
  if (rrNeedleRaf !== null) {
    if (Date.now() - rrNeedleBeat < 1000) return;
    try { cancelAnimationFrame(rrNeedleRaf); } catch (e) {}
    rrNeedleRaf = null;
  }
  const loop = () => {
    rrNeedleBeat = Date.now();
    let moving = false;
    try { moving = rrDisplayFrame(); }
    catch (eLoop) { rrWarnThrottled('needleLoop', '[Race] 바늘 루프 오류(계속):', eLoop); moving = true; }
    rrNeedleRaf = moving ? requestAnimationFrame(loop) : null;
  };
  rrNeedleRaf = requestAnimationFrame(loop);
}

/**
 * 속도에 따른 바늘 각도 계산 (공통 함수)
 * 수정: 60km/h 경계에서 연속성을 보장하기 위해 단일 공식 사용
 * 속도계 범위: 0~120km/h → 360도(0도, 0km/h) ~ 180도(120km/h)
 * 눈금 생성 로직과 일치: angle = 180 - (speed / maxSpeed) * 180 + 180
 * 단일 공식: angle = 360 - (speed / maxSpeed) * 180
 * - speed = 0 → angle = 360도 = 0도 (하단 왼쪽)
 * - speed = 60 → angle = 360 - 90 = 270도 (위쪽)
 * - speed = 120 → angle = 360 - 180 = 180도 (하단 오른쪽)
 */
function calculateNeedleAngle(speed) {
  // 모바일 훈련 화면 파워 게이지와 동일: 비율(0~1)로 -90°(왼쪽, 0km/h) ~ +90°(오른쪽, 120km/h)
  const ratio = Math.min(Math.max((Number(speed) || 0) / 120, 0), 1);
  return -90 + ratio * 180;
}

/**
 * 바늘 각도에서 속도로 역변환 (궤적선 동기화용)
 * 각도 → 속도 변환
 * 
 * calculateNeedleAngle의 역함수:
 * angle = 360 - (speed / 120) * 180
 * → speed = (360 - angle) * 120 / 180 = (360 - angle) * 2/3
 * 
 * - angle = 360(0도) → speed = 0
 * - angle = 270도 → speed = 60
 * - angle = 180도 → speed = 120
 */
function calculateSpeedFromAngle(angle) {
  const ratio = Math.min(Math.max((angle + 90) / 180, 0), 1);
  return ratio * 120;
}

/**
 * 속도계 바늘 행적선 업데이트
 * 눈금 위치(5km/h 간격)에서만 반지름 실선을 그림
 * 속도가 감소하면 현재 속도보다 높은 지점의 선은 삭제
 */
/**
 * 속도계 바늘 행적선 업데이트 (수정본)
 * 바늘의 각도 계산 공식과 Math.cos/sin 좌표계를 정확히 일치시킴
 */
function updateSpeedometerNeedlePath(speedometerId, speed) {
  const pathGroup = document.getElementById(`needle-path-${speedometerId}`);
  if (!pathGroup) return;
  
  const maxSpeed = 120;
  const centerX = 0; // transform(100, 140)으로 이미 이동됨
  const centerY = 0; 
  const radius = 80; 
  const innerRadius = radius - 10; 
  const tickLengthShort = 7; 
  const tickLengthLong = 14; 
  const centerCircleRadius = 7; 
  
  // 현재 속도까지의 2.5km/h 단위 눈금 계산 (기존 5km/h의 1/2 간격)
  const tickInterval = 2.5;
  const currentTickSpeed = Math.floor(speed / tickInterval) * tickInterval;
  const maxTickSpeed = Math.min(currentTickSpeed, maxSpeed);
  
  // 모든 기존 궤적 삭제 (감속 시 바늘이 지나간 부분 제거)
  pathGroup.innerHTML = '';
  
  // 현재 속도까지만 궤적 표시 (바늘이 지나간 부분은 자동으로 제거됨)
  for (let tickSpeed = 0; tickSpeed <= maxTickSpeed; tickSpeed += tickInterval) {
    // 1. 바늘과 동일한 각도 계산
    let needleAngle = calculateNeedleAngle(tickSpeed);
    
    // 2. 좌표계 보정 (핵심 수정 부분)
    // SVG rotate(0)은 '위쪽'을 가리키지만, Math.cos(0)은 '오른쪽'을 가리킵니다.
    // 바늘 각도에서 90도를 빼야 Math 좌표계와 일치하게 됩니다.
    let mathAngle = needleAngle - 90; 
    
    const rad = (mathAngle * Math.PI) / 180;
    
    // 3. 선의 길이 결정 (10km 단위는 길게, 2.5km/h 간격에 맞춤)
    const isMajor = tickSpeed % 10 === 0;
    const tickLength = isMajor ? tickLengthLong : tickLengthShort;
    const outerRadius = innerRadius + tickLength;
    
    // 4. 좌표 계산
    const startRadius = centerCircleRadius + 1;
    const x1 = centerX + startRadius * Math.cos(rad);
    const y1 = centerY + startRadius * Math.sin(rad);
    const x2 = centerX + outerRadius * Math.cos(rad);
    const y2 = centerY + outerRadius * Math.sin(rad);
    
    // 5. SVG Line 생성 및 추가
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', x1);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x2);
    line.setAttribute('y2', y2);
    line.setAttribute('stroke', 'rgba(148, 163, 184, 0.7)'); // 2026-11-24: 속도계 '준비됨(미연결 포함)' 정보 띠 색 슬레이트 그레이 #94a3b8 (style.css `.speedometer-info:not(.connected){--st}`) 반투명
    line.setAttribute('stroke-width', '1.2');
    line.setAttribute('stroke-linecap', 'round');
    
    pathGroup.appendChild(line);
  }
}


/**
 * 속도계 데이터 업데이트
 */
function updateSpeedometerData(speedometerId, speed, distance) {
  const speedometer = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  if (!speedometer) return;
  
  // 속도 값을 즉시 반영 (0이어도 반영)
  speedometer.currentSpeed = speed;
  speedometer.totalDistance = distance;
  speedometer.lastUpdateTime = Date.now();
  
  // 최대속도 업데이트 (속도가 0이 아닐 때만)
  if (speed > speedometer.maxSpeed) {
    speedometer.maxSpeed = speed;
  }
  
  // 평균속도 계산 (누적 평균, 속도가 0보다 클 때만)
  if (speed > 0) {
    speedometer.speedSum += speed;
    speedometer.speedCount += 1;
    speedometer.averageSpeed = speedometer.speedSum / speedometer.speedCount;
  }
  
  // UI 업데이트 (속도가 0이어도 즉시 반영)
  // 중앙: 거리, 우측: 속도로 변경됨
  const speedValueEl = document.getElementById(`speed-value-${speedometerId}`); // 우측에 표시
  const maxSpeedValueEl = document.getElementById(`max-speed-value-${speedometerId}`);
  const avgSpeedValueEl = document.getElementById(`avg-speed-value-${speedometerId}`);
  const distanceValueEl = document.getElementById(`distance-value-${speedometerId}`); // 중앙에 표시
  
  if (speedValueEl && !window.StelvioGaugeSpring) {
    // 우측에 속도 표시 (속도가 0이어도 즉시 "0.0"으로 표시) — 스프링 모듈이 있으면 rrDisplayFrame 이 3초 평균·순차 카운트로 그림
    rrSetDigital(speedValueEl, speed.toFixed(1));
  }
  if (maxSpeedValueEl) rrSetDigital(maxSpeedValueEl, speedometer.maxSpeed.toFixed(1));
  if (avgSpeedValueEl) rrSetDigital(avgSpeedValueEl, speedometer.averageSpeed.toFixed(1));
  if (distanceValueEl) {
    // 중앙에 거리 표시
    rrSetDigital(distanceValueEl, distance.toFixed(2));
  }
  
  // 직선 트랙 내 속도 및 거리 표시 업데이트
  updateStraightTrackStats(speedometerId, speed, distance);
  
  // 바늘 업데이트 (속도가 0이어도 즉시 반영)
  updateSpeedometerNeedle(speedometerId, speed);
  
  // 순위 업데이트
  updateRankings();
  
  // 전체 통계 업데이트
  updateDashboardStats();
  
  // 직선 트랙 마스코트 위치 업데이트 (경기 진행 중일 때만)
  if (window.rollerRaceState.raceState === 'running') {
    updateAllStraightTrackMascots();
  }
}


// 속도계 순위 라벨(전광판 스타일): 1ST/2ND/3RD/4TH, 순위 변동 시 번쩍임
function rrSetSpeedoRankBadge(speedometerId, rank) {
  const el = document.getElementById(`rr-sp-badge-${speedometerId}`);
  if (!el) return;
  if (!rank || rank < 1) { el.style.display = 'none'; el.dataset.rank = ''; return; }
  const suf = rank === 1 ? 'ST' : rank === 2 ? 'ND' : rank === 3 ? 'RD' : 'TH';
  const prev = Number(el.dataset.rank) || 0;
  if (String(rank) !== el.dataset.rank) {
    el.innerHTML = `<b>${rank}</b><i>${suf}</i>`;
    el.dataset.rank = String(rank);
    el.dataset.pos = rank <= 3 ? rank : 'n';
    if (prev) {
      el.classList.remove('rr-up', 'rr-down');
      void el.offsetWidth;
      el.classList.add(rank < prev ? 'rr-up' : 'rr-down');
    }
  }
  el.style.display = 'inline-flex';
}

/**
 * 순위 업데이트
 */
function updateRankings() {
  // 누적거리 기준으로 정렬
  const sorted = [...window.rollerRaceState.speedometers]
    .filter(s => s.connected && s.totalDistance > 0)
    .sort((a, b) => b.totalDistance - a.totalDistance);
  
  // 최대 거리 계산 (진행률 계산용)
  const maxDistance = sorted.length > 0 ? sorted[0].totalDistance : 1;
  
  // 순위 UI 업데이트 및 마스코트 위치 업데이트
  sorted.forEach((speedometer, index) => {
    const rank = index + 1;
    
    // 순위 이미지 업데이트
    const rankEl = document.getElementById(`rank-value-${speedometer.id}`);
    if (rankEl) {
      if (rank >= 1 && rank <= 10) {
        if (rankEl.__rk !== rank) rankEl.src = `assets/img/${rank}.png`;
        rankEl.__rk = rank;
        rankEl.alt = `${rank}위`;
        rankEl.style.display = 'inline-block';
      } else {
        rankEl.style.display = 'none';
      }
    }
    rrSetSpeedoRankBadge(speedometer.id, rank);
    
    // 직선 트랙 순위 업데이트
    updateStraightTrackRank(speedometer.id, rank);
    
    // 거리 격차 계산 및 업데이트 (앞 순위와의 거리 차이)
    if (index > 0) {
      // 앞 순위(더 앞에 있는 선수)와의 거리 차이 계산
      const aheadRank = index; // 앞 순위 (0-based index이므로 rank-1)
      const aheadDistance = sorted[index - 1].totalDistance; // km
      const currentDistance = speedometer.totalDistance; // km
      const gapKm = aheadDistance - currentDistance; // km
      const gapMeters = gapKm * 1000; // m로 변환
      updateStraightTrackGap(speedometer.id, aheadRank, gapMeters);
    } else {
      // 1등은 격차 표시 안 함
      updateStraightTrackGap(speedometer.id, null, null);
    }
  });
  
  // 연결되지 않았거나 거리가 0인 속도계는 순위 표시 안 함
  window.rollerRaceState.speedometers.forEach(speedometer => {
    if (!speedometer.connected || speedometer.totalDistance === 0) {
      const rankEl = document.getElementById(`rank-value-${speedometer.id}`);
      if (rankEl) {
        rankEl.style.display = 'none';
      }
      rrSetSpeedoRankBadge(speedometer.id, null);
      // 직선 트랙 순위 숨김
      updateStraightTrackRank(speedometer.id, null);
      // 거리 격차 숨김
      updateStraightTrackGap(speedometer.id, null, null);
      // 마스코트를 시작 위치로
      updateStraightTrackMascot(speedometer.id, 0);
    }
  });
  
  // 전광판 순위 목록 데이터 업데이트 (표시는 별도로 처리)
  updateScoreboardRankings(sorted, false);
}







// ===== 레이스 전광판(타이밍 타워) 행 렌더링 =====
/* ===== 2026-11-08: 트랙·LIVE 순위 아바타 — 입력한 이름과 같은 STELVIO 회원의 프로필 사진(없으면 이름 첫 글자 원형) =====
   회원 목록은 이미 로드된 window.users(관리자) 또는 apiGetUsers(30초 캐시)만 사용 — 추가 조회 없음. */
var rrAvatarMap = null; // name(소문자) -> url
var rrAvatarLoading = false;
function rrAvatarBuildMap(list) {
  var m = {};
  (list || []).forEach(function (u) {
    if (!u) return;
    var n = String(u.name || '').trim().toLowerCase();
    var url = u.profileImageUrl || u.profile_image_url;
    if (n && url && !m[n]) m[n] = String(url);
  });
  return m;
}
function rrAvatarEnsureMap() {
  if (rrAvatarMap) return;
  try {
    if (Array.isArray(window.users) && window.users.length) { rrAvatarMap = rrAvatarBuildMap(window.users); return; }
  } catch (e) {}
  if (rrAvatarLoading || typeof window.apiGetUsers !== 'function') return;
  rrAvatarLoading = true;
  window.apiGetUsers().then(function (r) {
    var items = r && r.items;
    if (Array.isArray(items) && items.length) {
      rrAvatarMap = rrAvatarBuildMap(items);
      rrAvatarRefreshAll();
    }
  }).catch(function () {}).then(function () { rrAvatarLoading = false; });
}
/** 수동 업로드(동명이인 대비): 트랙 번호별로 저장 — 이 기기에 보관, 회원 자동 매칭보다 우선 */
function rrAvatarOverrides() {
  try { return JSON.parse(localStorage.getItem('rrTrackAvatars') || '{}') || {}; } catch (e) { return {}; }
}
function rrAvatarSetOverride(tid, dataUrl) {
  var o = rrAvatarOverrides();
  if (dataUrl) o[String(tid)] = dataUrl; else delete o[String(tid)];
  try { localStorage.setItem('rrTrackAvatars', JSON.stringify(o)); return true; } catch (e) { return false; }
}
function rrAvatarUrl(name, tid) {
  if (tid != null) { var ov = rrAvatarOverrides()[String(tid)]; if (ov) return ov; }
  rrAvatarEnsureMap();
  return (rrAvatarMap && rrAvatarMap[String(name || '').trim().toLowerCase()]) || '';
}
/** el(.rr-av) 에 이름 기준 아바타 표시 */
function rrSetAvatar(el, name, tid) {
  if (!el) return;
  var nm = String(name || '').trim();
  el.dataset.name = nm;
  if (tid != null) el.dataset.tid = String(tid);
  else tid = el.dataset.tid != null && el.dataset.tid !== '' ? el.dataset.tid : null;
  var hasOv = tid != null && !!rrAvatarOverrides()[String(tid)];
  if (!nm && !hasOv && el.classList.contains('rr-av--track')) {
    // 이름이 없는 트랙도 클릭해서 사진을 지정할 수 있도록 '+' 자리표시자 표시
    el.style.display = ''; el.dataset.k = 'plus'; el.textContent = '+';
    return;
  }
  if (!nm && !hasOv) { el.style.display = 'none'; el.innerHTML = ''; el.dataset.k = ''; return; }
  var url = rrAvatarUrl(nm, tid);
  var want = url ? 'i:' + url.length + url.slice(-24) : 't:' + nm.charAt(0);
  el.style.display = '';
  if (el.dataset.k === want) return;
  el.dataset.k = want;
  el.textContent = '';
  if (url) {
    var img = document.createElement('img');
    img.alt = ''; img.decoding = 'async'; img.src = url;
    img.onerror = function () { el.dataset.k = ''; el.textContent = (nm || '?').charAt(0).toUpperCase(); };
    el.appendChild(img);
  } else {
    el.textContent = (nm || '?').charAt(0).toUpperCase();
  }
}
function rrAvatarRefreshAll() {
  document.querySelectorAll('#rollerRaceDashboardScreen .rr-av[data-name]').forEach(function (el) { rrSetAvatar(el, el.dataset.name); });
}
/** 이미지 파일 → 중앙 정사각 크롭 160px JPEG dataURL */
function rrAvatarFromFile(file) {
  return new Promise(function (resolve, reject) {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('이미지 파일만 선택할 수 있습니다.'));
    var fr = new FileReader();
    fr.onerror = function () { reject(new Error('파일을 읽지 못했습니다.')); };
    fr.onload = function () {
      var img = new Image();
      img.onerror = function () { reject(new Error('이미지를 열지 못했습니다.')); };
      img.onload = function () {
        var N = 160, c = document.createElement('canvas'); c.width = N; c.height = N;
        var side = Math.min(img.width, img.height), sx = (img.width - side) / 2, sy = (img.height - side) / 2;
        var g = c.getContext('2d'); g.drawImage(img, sx, sy, side, side, 0, 0, N, N);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
function rrAvatarModalRefresh() {
  var tid = window.currentTargetSpeedometerId;
  var box = document.getElementById('rrAvatarPreview');
  var del = document.getElementById('rrAvatarDelBtn');
  if (!box) return;
  var ov = tid != null ? rrAvatarOverrides()[String(tid)] : '';
  var nm = (document.getElementById('speedometerName') || {}).value || '';
  box.dataset.tid = tid != null ? String(tid) : '';
  rrSetAvatar(box, nm || '?', tid);
  box.style.display = 'inline-flex';
  if (del) del.style.display = ov ? '' : 'none';
  var adj = document.getElementById('rrAvatarAdjBtn');
  if (adj) adj.style.display = ov && tid != null && rrAvatarSources()[String(tid)] ? '' : 'none';
}
/** 이미지 파일 → 원본(긴 변 640px 이하) dataURL — 위치 조정 편집기의 원본으로 사용 */
function rrAvatarSourceFromFile(file) {
  return new Promise(function (resolve, reject) {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('이미지 파일만 선택할 수 있습니다.'));
    var fr = new FileReader();
    fr.onerror = function () { reject(new Error('파일을 읽지 못했습니다.')); };
    fr.onload = function () {
      var img = new Image();
      img.onerror = function () { reject(new Error('이미지를 열지 못했습니다.')); };
      img.onload = function () {
        var k = Math.min(1, 640 / Math.max(img.width, img.height));
        var c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
function rrAvatarSources() {
  try { return JSON.parse(localStorage.getItem('rrTrackAvatarSrc') || '{}') || {}; } catch (e) { return {}; }
}
function rrAvatarSetSource(tid, dataUrl) {
  var o = rrAvatarSources();
  if (dataUrl) o[String(tid)] = dataUrl; else delete o[String(tid)];
  try { localStorage.setItem('rrTrackAvatarSrc', JSON.stringify(o)); } catch (e) { /* 원본 저장 실패 시 재조정만 불가 */ }
}
/** 위치 조정 편집기: 드래그로 이동, 슬라이더/휠로 확대 → 원형 프레임 그대로 아바타에 적용 */
function rrAvatarEditOpen(srcUrl, tid) {
  var old = document.getElementById('rrCrop'); if (old) old.remove();
  var F = 240;
  var root = document.createElement('div');
  root.id = 'rrCrop'; root.className = 'rrcrop';
  root.innerHTML =
    '<div class="rrcrop__card" role="dialog" aria-modal="true" aria-label="사진 위치 조정">' +
      '<div class="rrcrop__title">사진 위치 조정</div>' +
      '<div class="rrcrop__frame"><img alt="" draggable="false"></div>' +
      '<div class="rrcrop__hint">사진을 드래그해 위치를 맞추고, 슬라이더로 크기를 조정하세요</div>' +
      '<label class="rrcrop__zoom">작게 <input type="range" min="100" max="400" value="100"> 크게</label>' +
      '<div class="rrcrop__btns"><button type="button" class="rrcrop__b rrcrop__b--ok">적용</button><button type="button" class="rrcrop__b rrcrop__b--cancel">취소</button></div>' +
    '</div>';
  document.body.appendChild(root);
  var frame = root.querySelector('.rrcrop__frame'), im = root.querySelector('img'), zr = root.querySelector('input');
  var st = { w: 0, h: 0, base: 1, z: 1, ox: 0, oy: 0 };
  function clamp() {
    var dw = st.w * st.base * st.z, dh = st.h * st.base * st.z;
    st.ox = Math.min(0, Math.max(F - dw, st.ox));
    st.oy = Math.min(0, Math.max(F - dh, st.oy));
  }
  function paint() {
    clamp();
    var s = st.base * st.z;
    im.style.width = st.w * s + 'px'; im.style.height = st.h * s + 'px';
    im.style.transform = 'translate(' + st.ox + 'px,' + st.oy + 'px)';
  }
  function setZoom(z) {
    var cx = F / 2, cy = F / 2, s0 = st.base * st.z;
    var ix = (cx - st.ox) / s0, iy = (cy - st.oy) / s0;
    st.z = Math.min(4, Math.max(1, z));
    var s1 = st.base * st.z;
    st.ox = cx - ix * s1; st.oy = cy - iy * s1;
    zr.value = String(Math.round(st.z * 100));
    paint();
  }
  im.onload = function () {
    st.w = im.naturalWidth; st.h = im.naturalHeight;
    st.base = F / Math.min(st.w, st.h);
    st.ox = (F - st.w * st.base) / 2; st.oy = (F - st.h * st.base) / 2;
    paint();
  };
  im.src = srcUrl;
  var drag = null;
  frame.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy }; frame.setPointerCapture(e.pointerId); e.preventDefault(); });
  frame.addEventListener('pointermove', function (e) { if (!drag) return; st.ox = drag.ox + (e.clientX - drag.x); st.oy = drag.oy + (e.clientY - drag.y); paint(); });
  var end = function () { drag = null; };
  frame.addEventListener('pointerup', end); frame.addEventListener('pointercancel', end);
  frame.addEventListener('wheel', function (e) { e.preventDefault(); setZoom(st.z * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); }, { passive: false });
  zr.addEventListener('input', function () { setZoom(Number(zr.value) / 100); });
  function close() { root.remove(); document.removeEventListener('keydown', onKey, true); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  document.addEventListener('keydown', onKey, true);
  root.querySelector('.rrcrop__b--cancel').addEventListener('click', close);
  root.addEventListener('pointerdown', function (e) { if (e.target === root) close(); });
  root.querySelector('.rrcrop__b--ok').addEventListener('click', function () {
    var N = 200, c = document.createElement('canvas'); c.width = N; c.height = N;
    var s = st.base * st.z, k = N / F;
    var g = c.getContext('2d'); g.fillStyle = '#1b2338'; g.fillRect(0, 0, N, N);
    g.drawImage(im, 0, 0, st.w, st.h, st.ox * k, st.oy * k, st.w * s * k, st.h * s * k);
    var url = c.toDataURL('image/jpeg', 0.88);
    if (!rrAvatarSetOverride(tid, url)) { if (typeof showToast === 'function') showToast('사진을 저장하지 못했습니다(저장 공간 부족).', 'error'); return; }
    rrAvatarSetSource(tid, srcUrl);
    close();
    rrAvatarModalRefresh();
    updateSpeedometerListUI();
    var rp = document.getElementById('rrProfile'); if (rp && !rp.hidden) { rp.querySelector('.rrp__photo').dataset.k = ''; rrProfileRender(); }
    if (typeof showToast === 'function') showToast('아바타 사진이 적용되었습니다.');
  });
}
window.rrAvatarPick = function (input, tidArg) {
  var f = input && input.files && input.files[0];
  var tid = tidArg != null ? tidArg : window.currentTargetSpeedometerId;
  if (!f || tid == null) return;
  rrAvatarSourceFromFile(f).then(function (src) { rrAvatarEditOpen(src, tid); })
    .catch(function (e) { if (typeof showToast === 'function') showToast(e.message || '사진 처리 실패', 'error'); });
  input.value = '';
};
/** 저장된 원본으로 위치만 다시 조정 */
window.rrAvatarReadjust = function (tidArg) {
  var tid = tidArg != null ? tidArg : window.currentTargetSpeedometerId;
  if (tid == null) return;
  var src = rrAvatarSources()[String(tid)];
  if (!src) { if (typeof showToast === 'function') showToast('원본이 없습니다. 사진을 다시 선택해 주세요.', 'error'); return; }
  rrAvatarEditOpen(src, tid);
};
/** 트랙의 아바타를 클릭 → 파일 선택 → 해당 트랙 사진 교체 */
window.rrAvatarPickForTrack = function (tid, ev) {
  if (ev) { ev.stopPropagation(); ev.preventDefault(); }
  var inp = document.getElementById('rrTrackAvatarFile');
  if (!inp) {
    inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.id = 'rrTrackAvatarFile'; inp.style.display = 'none';
    inp.addEventListener('change', function () { window.rrAvatarPick(inp, Number(inp.dataset.tid)); });
    document.body.appendChild(inp);
  }
  inp.dataset.tid = String(tid);
  inp.value = '';
  inp.click();
};
window.rrAvatarRemove = function () {
  var tid = window.currentTargetSpeedometerId;
  if (tid == null) return;
  rrAvatarSetOverride(tid, null);
  rrAvatarSetSource(tid, null);
  rrAvatarModalRefresh();
  updateSpeedometerListUI();
};

const RR_RANK_ITEM_HTML = `
  <div class="rank-item-content">
    <span class="rr-pos">-</span>
    <span class="rr-bar"></span>
    <span class="rr-av" style="display:none"></span>
    <span class="rank-name">-</span>
    <span class="rr-chg"></span>
    <span class="rank-distance"><b class="rr-val">0.00</b><small class="rr-unit">km</small></span>
  </div>`;

function rrFormatGap(gapKm) {
  if (gapKm < 0.0005) return '+0m';
  if (gapKm < 1) return '+' + Math.round(gapKm * 1000) + 'm';
  return '+' + gapKm.toFixed(2) + 'km';
}

// item: .rank-item, sp: 속도계, rank: 1부터, leaderDist: 1위 누적거리(km)
function rrFillRankItem(item, sp, rank, leaderDist) {
  const posEl = item.querySelector('.rr-pos');
  const barEl = item.querySelector('.rr-bar');
  const nameEl = item.querySelector('.rank-name');
  const chgEl = item.querySelector('.rr-chg');
  const valEl = item.querySelector('.rr-val');
  const unitEl = item.querySelector('.rr-unit');
  if (!sp) {
    if (posEl) posEl.textContent = '-';
    if (nameEl) nameEl.textContent = '-';
    rrSetAvatar(item.querySelector('.rr-av'), '', -1);
    if (valEl) valEl.textContent = '0.00';
    if (unitEl) unitEl.textContent = 'km';
    if (chgEl) chgEl.textContent = '';
    item.dataset.pos = '';
    item.style.removeProperty('--rr-c');
    item.classList.remove('rr-leader', 'rr-up', 'rr-down');
    return;
  }
  const gap = Math.max(0, leaderDist - sp.totalDistance);
  if (posEl) posEl.textContent = rank;
  if (barEl) barEl.style.background = getMascotColor(sp.id);
  item.style.setProperty('--rr-c', getMascotColor(sp.id));
  if (nameEl) nameEl.textContent = sp.pairingName || sp.name || '-';
  rrSetAvatar(item.querySelector('.rr-av'), sp.pairingName || '', sp.id);
  try { const __a = item.querySelector('.rr-av'); if (__a) __a.classList.toggle('rr-av--live', (sp.currentSpeed || 0) > 0); } catch (e) {}
  if (rank === 1) {
    if (valEl) valEl.textContent = sp.totalDistance.toFixed(2);
    if (unitEl) unitEl.textContent = 'km';
  } else {
    const g = rrFormatGap(gap);
    if (valEl) valEl.textContent = g.replace(/(m|km)$/, '');
    if (unitEl) unitEl.textContent = /km$/.test(g) ? 'km' : 'm';
  }
  item.dataset.pos = rank <= 3 ? rank : 'n';
  item.classList.toggle('rr-leader', rank === 1);
  // 순위 변동 표시 (▲ 상승 / ▼ 하락) — 같은 선수의 직전 순위와 비교
  const st = window.rollerRaceState;
  st.rrLastRank = st.rrLastRank || {};
  const prev = st.rrLastRank[sp.id];
  if (prev !== undefined && prev !== rank) {
    const up = rank < prev;
    if (chgEl) chgEl.textContent = up ? '▲' : '▼';
    item.classList.remove('rr-up', 'rr-down');
    void item.offsetWidth;
    item.classList.add(up ? 'rr-up' : 'rr-down');
    clearTimeout(item.__rrChgT);
    item.__rrChgT = setTimeout(() => { item.classList.remove('rr-up', 'rr-down'); if (chgEl) chgEl.textContent = ''; }, 3000);
  }
  st.rrLastRank[sp.id] = rank;
}

/**
 * 전광판 순위 목록 생성 및 업데이트
 * @param {Array} sorted - 정렬된 속도계 목록
 * @param {boolean} updateDisplay - 표시 업데이트 여부 (기본값: false)
 */
function updateScoreboardRankings(sorted, updateDisplay = false) {
  const ranksContainer = document.getElementById('scoreboardRanks');
  if (!ranksContainer) return;
  
  const existingItems = ranksContainer.querySelectorAll('.rank-item');
  const currentStartIndex = window.rollerRaceState.rankDisplayStartIndex;
  const displayCount = Math.min(3, sorted.length);
  
  // 항상 3개의 고정된 상자 유지
  if (existingItems.length === 0) {
    // 초기 생성: 3개의 고정된 상자 생성
    for (let i = 0; i < 3; i++) {
      const rankItem = document.createElement('div');
      rankItem.className = 'rank-item';
      rankItem.dataset.slotIndex = i;
      rankItem.innerHTML = RR_RANK_ITEM_HTML;
      ranksContainer.appendChild(rankItem);
    }
  }
  
  // 데이터만 업데이트 (텍스트 내용만 변경, 상자는 고정)
  const visibleItems = ranksContainer.querySelectorAll('.rank-item');
  for (let i = 0; i < Math.min(3, visibleItems.length); i++) {
    const targetIndex = (currentStartIndex + i) % sorted.length;
    const item = visibleItems[i];
    if (item) {
      const leaderDist = sorted.length ? sorted[0].totalDistance : 0;
      if (sorted.length > 0 && sorted[targetIndex]) {
        rrFillRankItem(item, sorted[targetIndex], targetIndex + 1, leaderDist);
      } else {
        rrFillRankItem(item, null, 0, 0);
      }
      item.classList.add('rank-item-visible');
    }
  }
  
  // 나머지 항목 숨기기
  for (let i = displayCount; i < visibleItems.length; i++) {
    visibleItems[i].classList.remove('rank-item-visible');
  }
  
  // 표시 업데이트가 요청된 경우에만 호출 (애니메이션과 함께)
  if (updateDisplay) {
    updateRankDisplay(true);
  }
}

/**
 * 전광판 순위 표시 범위 업데이트 (순환 표시)
 * @param {boolean} withAnimation - 애니메이션 적용 여부 (기본값: true)
 */
function updateRankDisplay(withAnimation = true) {
  const ranksContainer = document.getElementById('scoreboardRanks');
  if (!ranksContainer) return;
  
  // 정렬된 순위 데이터 가져오기
  const sorted = [...window.rollerRaceState.speedometers]
    .filter(s => s.connected && s.totalDistance > 0)
    .sort((a, b) => b.totalDistance - a.totalDistance);
  
  const totalRanks = sorted.length;
  
  // 항상 3개 고정 표시 (순위가 1개만 있어도 3개 표시)
  // 시작 인덱스는 항상 0 (순위가 3개 이하일 때는 순환하지 않음)
  let startIndex = 0;
  if (totalRanks > 3) {
    startIndex = window.rollerRaceState.rankDisplayStartIndex;
  } else {
    window.rollerRaceState.rankDisplayStartIndex = 0;
  }
  
  const rankItems = ranksContainer.querySelectorAll('.rank-item');
  
  // 항상 3개 고정 표시 (순위가 1개만 있어도 3개 표시)
  for (let i = 0; i < 3; i++) {
    const item = rankItems[i];
    if (!item) continue;
    
    // 순환 인덱스 계산: startIndex + i가 totalRanks를 넘어가면 빈 상태로 표시
    let targetIndex = startIndex + i;
    
    if (totalRanks > 0 && targetIndex < totalRanks) {
      rrFillRankItem(item, sorted[targetIndex], targetIndex + 1, sorted[0].totalDistance);
      item.classList.add('rank-item-visible');
    } else {
      rrFillRankItem(item, null, 0, 0);
      item.classList.add('rank-item-visible'); // 항상 표시
    }
  }
  
  // 애니메이션 적용 (2초마다만)
  if (withAnimation) {
    ranksContainer.classList.remove('rank-scroll-animation');
    // 강제 리플로우
    void ranksContainer.offsetWidth;
    ranksContainer.classList.add('rank-scroll-animation');
  }
}

/**
 * 전광판 순위 순환 타이머 시작
 */
function startRankDisplayRotation() {
  // 기존 타이머 정리
  if (window.rollerRaceState.rankDisplayTimer) {
    clearInterval(window.rollerRaceState.rankDisplayTimer);
    window.rollerRaceState.rankDisplayTimer = null;
  }
  
  // 시작 인덱스 초기화 (1~3위부터 시작)
  window.rollerRaceState.rankDisplayStartIndex = 0;
  
  // 초기 표시 (애니메이션 없이)
  updateRankDisplay(false);
  
  // 2초마다 순환 (애니메이션과 함께)
  window.rollerRaceState.rankDisplayTimer = setInterval(() => {
    // 정렬된 순위 데이터 가져오기
    const sorted = [...window.rollerRaceState.speedometers]
      .filter(s => s.connected && s.totalDistance > 0)
      .sort((a, b) => b.totalDistance - a.totalDistance);
    
    const totalRanks = sorted.length;
    
    if (totalRanks === 0) {
      // 순위가 없으면 업데이트하지 않음
      return;
    }
    
    // 다음 시작 인덱스로 이동 (무한 순환)
    if (totalRanks > 3) {
      // 순위가 3개 초과일 때: 1씩 증가, totalRanks를 넘어가면 0부터 다시 시작
      // 예: 1~3위 → 2~4위 → ... → 마지막-2~마지막 → 마지막-1, 마지막, 1위 → 마지막, 1~2위 → 1~3위 → ...
      window.rollerRaceState.rankDisplayStartIndex += 1;
      // totalRanks를 넘어가면 0부터 다시 시작 (무한 순환)
      if (window.rollerRaceState.rankDisplayStartIndex >= totalRanks) {
        window.rollerRaceState.rankDisplayStartIndex = 0;
      }
    } else {
      // 순위가 3개 이하일 때: 순환하지 않고 항상 처음부터 표시
      // (1~2위 또는 1~3위만 표시)
      window.rollerRaceState.rankDisplayStartIndex = 0;
    }
    
    // 애니메이션과 함께 업데이트
    updateRankDisplay(true);
  }, 5000); // 5초
}

/**
 * 전광판 순위 순환 타이머 정지
 */
function stopRankDisplayRotation() {
  if (window.rollerRaceState.rankDisplayTimer) {
    clearInterval(window.rollerRaceState.rankDisplayTimer);
    window.rollerRaceState.rankDisplayTimer = null;
  }
}

/**
 * 대시보드 통계 업데이트
 */
function updateDashboardStats() {
  const totalDistance = window.rollerRaceState.speedometers
    .reduce((sum, s) => sum + s.totalDistance, 0);
  
  // 전광판 업데이트
  const scoreboardDistanceEl = document.getElementById('scoreboardDistance');
  if (scoreboardDistanceEl) {
    const __t = totalDistance.toFixed(2), __i = __t.indexOf('.');
    scoreboardDistanceEl.innerHTML = __i < 0 ? __t : __t.slice(0, __i) + '<span class="rr-frac">' + __t.slice(__i) + '</span>';
  }
  try { if (rrGroupIsOn()) rrGroupRefresh(); } catch (e) {} // 꺼짐 분기는 1초 interval 이 처리
  
  // 경기 종료 조건 확인 (거리 체크)
  if (window.rollerRaceState.raceState === 'running') {
    checkRaceEndConditions();
  }
}

/**
 * 경과시간 업데이트
 */
function updateElapsedTime() {
  // raceState 확인
  if (!window.rollerRaceState || window.rollerRaceState.raceState !== 'running') {
    return;
  }
  
  // startTime이 없으면 초기화
  if (!window.rollerRaceState.startTime) {
    window.rollerRaceState.startTime = Date.now();
    window.rollerRaceState.pausedTime = 0;
  }
  
  const now = Date.now();
  const elapsed = Math.floor((now - window.rollerRaceState.startTime - (window.rollerRaceState.pausedTime || 0)) / 1000);
  
  window.rollerRaceState.totalElapsedTime = elapsed;
  
  // 시간 형식: HH:MM:SS
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  const seconds = elapsed % 60;
  const timeString = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  
  const elapsedTimeEl = document.getElementById('elapsedTime');
  if (elapsedTimeEl) elapsedTimeEl.textContent = timeString;
  
  // 전광판 경과시간 업데이트
  rrRenderScoreboardTime();
  
  // 경기 종료 조건 확인 (시간 체크)
  checkRaceEndConditions();
}

/**
 * 타겟 설정 토글 함수
 */
function toggleTargetDistance() {
  const enabled = document.getElementById('targetDistanceEnabled');
  const controls = document.getElementById('targetDistanceControls');
  if (enabled && controls) {
    if (enabled.checked) {
      controls.style.opacity = '1';
      controls.style.pointerEvents = 'auto';
      controls.querySelectorAll('input, select').forEach(el => el.disabled = false);
    } else {
      controls.style.opacity = '0.4';
      controls.style.pointerEvents = 'none';
      controls.querySelectorAll('input, select').forEach(el => el.disabled = true);
    }
  }
}

function toggleTargetTime() {
  const enabled = document.getElementById('targetTimeEnabled');
  const controls = document.getElementById('targetTimeControls');
  if (enabled && controls) {
    if (enabled.checked) {
      controls.style.opacity = '1';
      controls.style.pointerEvents = 'auto';
      controls.querySelectorAll('input').forEach(el => el.disabled = false);
    } else {
      controls.style.opacity = '0.4';
      controls.style.pointerEvents = 'none';
      controls.querySelectorAll('input').forEach(el => el.disabled = true);
    }
  }
}

/**
 * 타겟 설정 저장
 */
/** 바퀴 규격 변경: 즉시 저장·적용(속도·이동거리는 설정된 바퀴 둘레로 계산) */
function rrSetWheelSize(v) {
  if (!WHEEL_SPECS[v]) return;
  window.rollerRaceState.raceSettings.wheelSize = v;
  try { localStorage.setItem('rollerRaceSettings', JSON.stringify(window.rollerRaceState.raceSettings)); } catch (e) {}
  const m = document.getElementById('wheelSize'); if (m) m.value = v;
  if (typeof showToast === 'function') showToast('바퀴 규격이 ' + WHEEL_SPECS[v].size + ' (' + WHEEL_SPECS[v].circumference + 'mm)로 적용되었습니다.');
}
window.rrSetWheelSize = rrSetWheelSize;

function saveTargetSettings() {
  const distanceEnabled = document.getElementById('targetDistanceEnabled');
  const distanceValue = document.getElementById('targetDistanceValue');
  const distanceMode = document.getElementById('targetDistanceMode');
  const timeEnabled = document.getElementById('targetTimeEnabled');
  const timeValue = document.getElementById('targetTimeValue');
  
  if (!distanceEnabled || !timeEnabled) return;
  
  const settings = window.rollerRaceState.raceSettings;
  
  // 거리 설정
  settings.endByDistance = distanceEnabled.checked;
  if (distanceEnabled.checked && distanceValue) {
    settings.targetDistance = parseFloat(distanceValue.value) || 0;
  }
  if (distanceMode) {
    settings.distanceMode = distanceMode.value || 'total';
  }
  
  // 시간 설정
  settings.endByTime = timeEnabled.checked;
  if (timeEnabled.checked && timeValue) {
    const timeStr = timeValue.value.trim();
    if (timeStr.match(/^(\d{2}):(\d{2}):(\d{2})$/)) {
      const [hours, minutes, seconds] = timeStr.split(':').map(Number);
      settings.targetTime = hours * 3600 + minutes * 60 + seconds;
    } else {
      settings.targetTime = 0;
    }
  }
  

  // 저장
  try {
    localStorage.setItem('rollerRaceSettings', JSON.stringify(settings));
  } catch (error) {
    console.error('[타겟 설정 저장 오류]', error);
  }
  
  if (typeof showToast === 'function') {
    showToast('타겟 설정이 저장되었습니다.');
  }
  
  console.log('[타겟 설정 저장]', settings);
  
  // 타겟 설정 표시 업데이트
  updateTargetSettingsDisplay();
}

/**
 * 타겟 설정 표시 업데이트 (속도계 목록 옆에 표시)
 */
function updateTargetSettingsDisplay() {
  try { updateTrackDistanceMarkers(); } catch (e) {}
  const settings = window.rollerRaceState.raceSettings;
  const targetDisplayEl = document.getElementById('targetSettingsDisplay');
  
  if (!targetDisplayEl) return;
  
  let displayText = '';
  
  if (settings.endByDistance && settings.targetDistance > 0) {
    const modeText = settings.distanceMode === 'total' ? '통합' : settings.distanceMode === 'group' ? '단체' : '개인';
    displayText += `${modeText} 거리: ${settings.targetDistance}km`;
  }
  
  if (settings.endByTime && settings.targetTime > 0) {
    if (displayText) displayText += ' / ';
    const hours = Math.floor(settings.targetTime / 3600);
    const minutes = Math.floor((settings.targetTime % 3600) / 60);
    const seconds = settings.targetTime % 60;
    displayText += `시간: ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  
  if (!displayText) {
    displayText = '타겟 미설정';
  }
  
  targetDisplayEl.textContent = displayText;
  targetDisplayEl.style.display = displayText ? 'inline-block' : 'none';
}

/**
 * 타겟 설정 로드
 */
function loadTargetSettings() {
  const settings = window.rollerRaceState.raceSettings;
  
  const distanceEnabled = document.getElementById('targetDistanceEnabled');
  const distanceValue = document.getElementById('targetDistanceValue');
  const distanceMode = document.getElementById('targetDistanceMode');
  const timeEnabled = document.getElementById('targetTimeEnabled');
  const timeValue = document.getElementById('targetTimeValue');
  
  const wheelSelL = document.getElementById('targetWheelSize');
  if (wheelSelL) wheelSelL.value = WHEEL_SPECS[settings.wheelSize] ? settings.wheelSize : '25-622';

  if (distanceEnabled) distanceEnabled.checked = settings.endByDistance || false;
  if (distanceValue) distanceValue.value = settings.targetDistance || 10;
  if (distanceMode) distanceMode.value = settings.distanceMode || 'total';
  if (timeEnabled) timeEnabled.checked = settings.endByTime || false;
  
  if (timeValue && settings.targetTime) {
    const hours = Math.floor(settings.targetTime / 3600);
    const minutes = Math.floor((settings.targetTime % 3600) / 60);
    const seconds = settings.targetTime % 60;
    timeValue.value = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  } else if (timeValue) {
    timeValue.value = '00:00:00';
  }
  
  // 토글 상태 적용
  toggleTargetDistance();
  toggleTargetTime();
  
  // 타겟 설정 표시 업데이트
  updateTargetSettingsDisplay();
}

/**
 * 시간 입력 자동 포맷팅 (HH:MM:SS)
 */
function formatTimeInput(input) {
  let value = input.value.replace(/[^0-9]/g, ''); // 숫자만 추출
  
  if (value.length > 6) {
    value = value.substring(0, 6); // 최대 6자리
  }
  
  // HH:MM:SS 형식으로 변환
  let formatted = '';
  if (value.length > 0) {
    formatted = value.substring(0, 2);
    if (value.length > 2) {
      formatted += ':' + value.substring(2, 4);
      if (value.length > 4) {
        formatted += ':' + value.substring(4, 6);
      }
    }
  }
  
  input.value = formatted;
}

/**
 * 경기 종료 조건 확인
 */
function checkRaceEndConditions() {
  if (window.rollerRaceState.raceState !== 'running') {
    return;
  }
  
  const settings = window.rollerRaceState.raceSettings;
  let shouldEnd = false;
  let endReason = '';
  
  // 거리 조건 체크
  if (settings.endByDistance && settings.targetDistance > 0) {
    if (settings.distanceMode === 'total') {
      // 통합 거리: 모든 속도계의 총 거리 합계
      const totalDistance = window.rollerRaceState.speedometers
        .filter(s => s.deviceId && s.connected)
        .reduce((sum, s) => sum + s.totalDistance, 0);
      
      if (totalDistance >= settings.targetDistance - 1e-6) {
        const elapsed = window.rollerRaceState.totalElapsedTime || 0;
        
        // 통합 거리 달성 시 1등 선수의 finishTime 저장 (1등이 결승선 통과)
        const sortedByDistance = window.rollerRaceState.speedometers
          .filter(s => s.deviceId && s.connected)
          .sort((a, b) => b.totalDistance - a.totalDistance);
        
        if (sortedByDistance.length > 0) {
          const firstPlace = sortedByDistance[0];
          if (firstPlace.finishTime === null) {
            firstPlace.finishTime = elapsed;
            console.log(`[결승점 도달] 1등 트랙${firstPlace.id} (${firstPlace.pairingName || firstPlace.name}): ${elapsed}초`);
          }
        }
        
        shouldEnd = true;
        endReason = `통합 거리 달성: ${totalDistance.toFixed(2)}km >= ${settings.targetDistance}km`;
        console.log(`[경기 종료] ${endReason}`);
      }
    } else if (settings.distanceMode === 'group') {
      // 단체: 조별 합산 거리가 목표에 도달한 순서대로 순위 — 모든 조(참가 트랙이 있는 조)가 도착하면 종료
      const gs = rrGroupStats();
      const active = gs.filter(g => g.active);
      if (active.length > 0) {
        const elapsed = window.rollerRaceState.totalElapsedTime || 0;
        const gf = (window.rollerRaceState.groupFinish = window.rollerRaceState.groupFinish || {});
        active.forEach(g => {
          if (g.dist >= settings.targetDistance - 1e-6 && gf[g.no] == null) {
            // 2026-11-24 첫 조가 목표 거리에 도달한 시점의 전체 선수 이동거리·평속 스냅샷 — 개인 전체 순위 기준(이후 기록은 순위 무관)
            if (!window.rollerRaceState.groupSnapshot) {
              const byId = {};
              (window.rollerRaceState.speedometers || []).forEach(sp => { byId[sp.id] = { dist: Number(sp.totalDistance) || 0, avg: Number(sp.averageSpeed) || 0 }; });
              window.rollerRaceState.groupSnapshot = { time: elapsed, groupNo: g.no, byId: byId };
            }
            gf[g.no] = { time: elapsed, order: Object.keys(gf).length + 1 };
            console.log(`[결승점 도달] ${g.no}조: ${elapsed}초 (${gf[g.no].order}위)`);
          }
        });
        if (active.every(g => gf[g.no] != null)) {
          shouldEnd = true;
          endReason = '모든 조 목표 거리 도달';
          console.log(`[경기 종료] ${endReason}`);
        }
      }
    } else if (settings.distanceMode === 'individual') {
      // 개인 거리: 모든 선수가 목표 거리에 도달했는지 확인
      const connectedSpeedometers = window.rollerRaceState.speedometers
        .filter(s => s.deviceId && s.connected);
      
      if (connectedSpeedometers.length > 0) {
        const elapsed = window.rollerRaceState.totalElapsedTime || 0;
        
        // 각 속도계가 목표 거리에 도달했을 때 finishTime 저장
        connectedSpeedometers.forEach(s => {
          if (s.totalDistance >= settings.targetDistance - 1e-6 && s.finishTime === null) {
            s.finishTime = elapsed;
            console.log(`[결승점 도달] 트랙${s.id} (${s.pairingName || s.name}): ${elapsed}초`);
          }
        });
        
        // 모든 연결된 속도계가 목표 거리에 도달했는지 확인
        const allReached = connectedSpeedometers.every(s => s.totalDistance >= settings.targetDistance - 1e-6);
        
        if (allReached) {
          shouldEnd = true;
          const lastReached = connectedSpeedometers
            .filter(s => s.totalDistance >= settings.targetDistance)
            .sort((a, b) => b.totalDistance - a.totalDistance)[0];
          endReason = `모든 선수 목표 거리 달성 (마지막 주자: ${lastReached.pairingName || lastReached.name}, ${lastReached.totalDistance.toFixed(2)}km)`;
          console.log(`[경기 종료] ${endReason}`);
        }
      }
    }
  }
  
  // 시간 조건 체크
  if (!shouldEnd && settings.endByTime && settings.targetTime > 0) {
    const elapsed = window.rollerRaceState.totalElapsedTime || 0;
    if (elapsed >= settings.targetTime) {
      shouldEnd = true;
      const hours = Math.floor(settings.targetTime / 3600);
      const minutes = Math.floor((settings.targetTime % 3600) / 60);
      const seconds = settings.targetTime % 60;
      const targetTimeStr = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
      endReason = `목표 시간 도달: ${targetTimeStr}`;
      console.log(`[경기 종료] ${endReason}`);
    }
  }
  
  if (shouldEnd) {
    stopRace();
    if (typeof showToast === 'function') {
      showToast(endReason || '경기가 종료되었습니다!');
    }
  }
}

/**
 * 경기 시작 카운트다운
 */
function startRaceWithCountdown() {
  if (window.rollerRaceState.raceState === 'running') return;
  
  // 일시정지 상태에서 재개하는 경우는 카운트다운 없이 바로 시작
  if (window.rollerRaceState.raceState === 'paused') {
    startRace();
    return;
  }
  
  console.log('[경기 시작 카운트다운]');
  
  const overlay = document.getElementById('countdownOverlay');
  const numberEl = document.getElementById('countdownNumber');
  
  if (!overlay || !numberEl) {
    console.warn('카운트다운 오버레이를 찾을 수 없습니다. 바로 시작합니다.');
    startRace();
    return;
  }
  
  // 오버레이 표시
  overlay.classList.remove('hidden');
  overlay.style.display = 'flex';
  
  let countdown = 5;
  numberEl.textContent = countdown;
  numberEl.style.fontSize = '66vh'; // 화면 높이의 2/3 (멀리서도 시인성)
  numberEl.style.lineHeight = '1';
  numberEl.style.color = '#ffffff';
  numberEl.style.textShadow = '0 0 40px rgba(255,255,255,0.45), 0 0 10px #000';
  
  // 첫 번째 비프음
  if (typeof playBeep === 'function') {
    playBeep(880, 120, 0.25);
  }
  
  const countdownTimer = setInterval(() => {
    countdown -= 1;
    
    if (countdown > 0) {
      numberEl.textContent = countdown;
      // 비프음 재생
      if (typeof playBeep === 'function') {
        playBeep(880, 120, 0.25);
      }
    } else {
      // "Go!" 표시
      numberEl.textContent = 'Go!';
      numberEl.style.fontSize = 'min(45vh, 38vw)';
      numberEl.style.color = '#00ff88';
      numberEl.style.textShadow = '0 0 20px rgba(0, 255, 136, 0.8), 0 0 40px rgba(0, 255, 136, 0.6)';
      
      // Go! 효과음 (더 긴 소리)
      if (typeof playBeep === 'function') {
        playBeep(1500, 700, 0.4, 'square');
      }
      
      clearInterval(countdownTimer);
      
      // 0.5초 후 오버레이 숨기고 경기 시작
      setTimeout(() => {
        overlay.classList.add('hidden');
        overlay.style.display = 'none';
        // 공통 오버레이이므로 Race 전용 스타일 해제
        numberEl.style.fontSize = ''; numberEl.style.lineHeight = ''; numberEl.style.color = ''; numberEl.style.textShadow = '';
        startRace();
      }, 500);
    }
  }, 1000);
}

/**
 * 화면 잠금 활성화 (절전 모드 방지)
 */
async function activateWakeLock() {
  if (!('wakeLock' in navigator)) {
    console.warn('[WakeLock] Wake Lock API not supported in this browser.');
    return;
  }
  try {
    // 이미 있으면 재요청하지 않음
    if (window.rollerRaceState.wakeLock) return;
    window.rollerRaceState.wakeLock = await navigator.wakeLock.request('screen');
    console.log('[WakeLock] Screen wake lock acquired');

    // 시스템이 임의로 해제했을 때 플래그 정리
    window.rollerRaceState.wakeLock.addEventListener('release', () => {
      console.log('[WakeLock] Screen wake lock released by system');
      window.rollerRaceState.wakeLock = null;
    });
  } catch (err) {
    console.warn('[WakeLock] Failed to acquire wake lock:', err);
    window.rollerRaceState.wakeLock = null;
  }
}

// 2026-11-10: 경기 중(진행·일시정지) 화면이 다시 보이면 / 30초마다 화면 꺼짐 방지 다시 요청(시스템이 해제하면 예전에는 다시 걸지 않아 장시간 경기 중 화면·PC 절전 위험)
function rrWakeLockKeep() {
  try {
    const rs = window.rollerRaceState && window.rollerRaceState.raceState;
    if ((rs === 'running' || rs === 'paused') && !document.hidden && !window.rollerRaceState.wakeLock) activateWakeLock();
  } catch (e) {}
}
document.addEventListener('visibilitychange', rrWakeLockKeep);
setInterval(rrWakeLockKeep, 30000);

/**
 * 화면 잠금 해제
 */
async function releaseWakeLock() {
  try {
    if (window.rollerRaceState.wakeLock) {
      await window.rollerRaceState.wakeLock.release();
      console.log('[WakeLock] Screen wake lock released by app');
    }
  } catch (err) {
    console.warn('[WakeLock] Failed to release wake lock:', err);
  } finally {
    window.rollerRaceState.wakeLock = null;
  }
}

/**
 * 경기 시작
 */
function startRace() {
  if (window.rollerRaceState.raceState === 'running') return;
  try { rrWelcomePopupHide(); } catch (e) {} // 경기 시작 시 환영 팝업 자동 닫힘
  
  console.log('[경기 시작]');
  
  if (window.rollerRaceState.raceState === 'paused') {
    const now = Date.now();
    window.rollerRaceState.pausedTime += now - window.rollerRaceState.pauseStartTime;
    window.rollerRaceState.raceState = 'running';
    startRaceDataSaving();
    startConnectionStatusCheck();
  } else {
    // 새 경기 시작
    window.rollerRaceState.startTime = Date.now();
    window.rollerRaceState.pausedTime = 0;
    window.rollerRaceState.raceState = 'running';
    window.rollerRaceState.totalElapsedTime = 0;
    
    window.rollerRaceState.speedometers.forEach(s => {
      s.finishTime = null;
      s.distFrozen = false;
    });
    window.rollerRaceState.groupFinish = {};
    window.rollerRaceState.groupSnapshot = null;
    
    window.rollerRaceState.needleAngles = {};
    window.rollerRaceState.speedometers.forEach(s => {
      window.rollerRaceState.needleAngles[s.id] = -90;
      rrResetSpeedDisplay(s); // 속도 숫자·바늘·3초 평균 버퍼 초기화
      const needle = document.getElementById(`needle-${s.id}`);
      if (needle) {
        needle.style.transition = 'none';
        needle.setAttribute('transform', 'rotate(-90)');
      }
      const pathGroup = document.getElementById(`needle-path-${s.id}`);
      if (pathGroup) pathGroup.innerHTML = '';
    });
    
    // 데이터 초기화 및 동기화 플래그 설정
    window.rollerRaceState.speedometers.forEach(s => {
      s.totalDistance = 0;
      s.totalRevolutions = 0;
      s.currentSpeed = 0;
      s.maxSpeed = 0;
      s.averageSpeed = 0;
      s.speedSum = 0;
      s.speedCount = 0;
      
      // [수정 핵심] lastRevolutions를 0으로 리셋하지 않고 동기화 플래그 부여
      // 이렇게 해야 센서의 현재 누적값을 경기 시작점으로 인식합니다.
      s.needsSync = true; 
      s.lastEventTime = 0; 
      
      updateStraightTrackStats(s.id, 0, 0);
    });
    
    window.rollerRaceState.mascotPositions = {};
    const elapsedTimeEl = document.getElementById('elapsedTime');
    const scoreboardTimeEl = document.getElementById('scoreboardTime');
    if (elapsedTimeEl) elapsedTimeEl.textContent = '00:00:00';
    if (scoreboardTimeEl) scoreboardTimeEl.textContent = '00:00:00';
    
    updateAllStraightTrackMascots();
  }
  
  if (window.rollerRaceTimer) {
    clearInterval(window.rollerRaceTimer);
    window.rollerRaceTimer = null;
  }
  
  updateElapsedTime();
  window.rollerRaceTimer = setInterval(() => { updateElapsedTime(); }, 1000);
  
  startRaceDataSaving();
  startConnectionStatusCheck();
  
  const btnStart = document.getElementById('btnStartRace');
  const btnPause = document.getElementById('btnPauseRace');
  const btnStop = document.getElementById('btnStopRace');
  const btnBack = document.getElementById('btnBackFromRollerRace');

  if (btnStart) btnStart.disabled = true;
  if (btnPause) btnPause.disabled = false;
  if (btnStop) btnStop.disabled = false;
  if (btnBack) btnBack.disabled = true;

  if (window.antState.usbDevice) {
    if (typeof startContinuousScan === 'function') startContinuousScan();
  }
  
  startRankDisplayRotation();
  activateWakeLock();

  if (typeof showToast === 'function') showToast('경기가 시작되었습니다!');
}

/**
 * 경기 일시정지
 */
function pauseRace() {
  if (window.rollerRaceState.raceState !== 'running') return;
    
    window.rollerRaceState.raceState = 'paused';
    window.rollerRaceState.pauseStartTime = Date.now();
    
    if (window.rollerRaceTimer) {
      clearInterval(window.rollerRaceTimer);
      window.rollerRaceTimer = null;
    }
  
  // 데이터 저장 일시정지 (데이터는 유지)
  stopRaceDataSaving();
  
  // 연결 상태 체크는 일시정지 중에도 유지: 이 타이머가 '정지(속도 0) 판정·감속·타임아웃'을 담당하므로 멈추면
  // 일시정지 중 바퀴가 멈춰도 마지막 속도가 그대로 남는다(2026-11-30).
  
  // 버튼 상태 업데이트
  const btnStart = document.getElementById('btnStartRace');
  const btnPause = document.getElementById('btnPauseRace');
  const btnStop = document.getElementById('btnStopRace');
  const btnBack = document.getElementById('btnBackFromRollerRace');

  if (btnStart) btnStart.disabled = false;
  if (btnPause) btnPause.disabled = true;
  if (btnStop) btnStop.disabled = false; // 종료 버튼은 일시정지 중에도 활성화
  // 뒤로가기 버튼은 경기 진행 중이므로 비활성화 유지

  // 전광판 순위 순환 정지
  stopRankDisplayRotation();

  if (typeof showToast === 'function') {
    showToast('경기가 일시정지되었습니다.');
  }
}

/**
 * 경기 종료
 */
/**
 * 경기 종료
 * 종료 후에도 바퀴 정지 감지가 작동하도록 상태 체크 정지 로직을 제거했습니다.
 */
function stopRace() {
  console.log('[경기 종료]');
  
  // 경기가 이미 종료되었거나 시작되지 않았으면 무시
  if (window.rollerRaceState.raceState === 'finished' || window.rollerRaceState.raceState === 'idle') {
    console.warn('[경기 종료] 경기가 이미 종료되었거나 시작되지 않았습니다. 현재 상태:', window.rollerRaceState.raceState);
    return;
  }
  
  window.rollerRaceState.raceState = 'finished';
  
  // 경기 타이머(경과 시간) 정지
  if (window.rollerRaceTimer) {
    clearInterval(window.rollerRaceTimer);
    window.rollerRaceTimer = null;
  }
  
  // 데이터 저장 정지
  stopRaceDataSaving();
  
  // [핵심 수정] 아래 코드를 삭제하거나 주석 처리하여 종료 후에도 정지 감지가 작동하게 합니다.
  // stopConnectionStatusCheck(); 
  
  // 화면 잠금 해제
  releaseWakeLock();
  
  // 버튼 상태 업데이트
  const btnStart = document.getElementById('btnStartRace');
  const btnPause = document.getElementById('btnPauseRace');
  const btnStop = document.getElementById('btnStopRace');
  const btnBack = document.getElementById('btnBackFromRollerRace');

  if (btnStart) btnStart.disabled = false;
  if (btnPause) btnPause.disabled = true;
  if (btnStop) btnStop.disabled = true;
  if (btnBack) btnBack.disabled = false; // 경기 종료 시 뒤로가기 활성화

  // 최종 순위 및 마스코트 위치 업데이트
  updateRankings();
  updateAllStraightTrackMascots();
  
  // 전광판 순위 순환 정지 및 초기화
  stopRankDisplayRotation();
  window.rollerRaceState.rankDisplayStartIndex = 0;
  updateRankDisplay(false);
  
  // 경기 종료 리포트 생성
  generateRaceReportPDF();

  if (typeof showToast === 'function') {
    showToast('경기가 종료되었습니다. 리포트가 생성되었습니다.');
  }
}

/**
 * 속도계 페어링
 */
/**
 * [수정됨] 속도계 페어링
 * 하드웨어 채널을 열지 않고, ID만 등록하여 스캔 데이터가 매칭되도록 함
 */
async function pairSpeedometer(speedometerId) {
  const speedometer = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  if (!speedometer) return;
  
  // 페어링 모달 띄우기 (기존 함수 활용)
  // 전역 변수에 타겟 ID 저장하여 모달에서 저장 시 활용
  window.currentTargetSpeedometerId = speedometerId;
  
  // 모달 UI 설정
  const modal = document.getElementById('addSpeedometerModal');
  const nameInput = document.getElementById('speedometerName');
  const deviceIdInput = document.getElementById('speedometerDeviceId');
  const modalTitle = modal ? modal.querySelector('.modal-header h3') : null;
  
  if (modal) {
    // 트랙명 생성 (트랙1~10 형식)
    const trackName = `트랙${speedometerId}`;
    
    // 모달 제목에 트랙명 표시
    if (modalTitle) {
      modalTitle.textContent = `${trackName} 페어링`;
    }
    
    // 트랙명 표시 영역 추가/업데이트
    let trackNameDisplay = modal.querySelector('.track-name-display');
    if (!trackNameDisplay) {
      trackNameDisplay = document.createElement('div');
      trackNameDisplay.className = 'track-name-display';
      trackNameDisplay.style.cssText = 'padding: 12px; background: #f0f0f0; border-radius: 4px; margin-bottom: 16px; font-weight: 600; color: #333;';
      const modalBody = modal.querySelector('.modal-body');
      if (modalBody) {
        modalBody.insertBefore(trackNameDisplay, modalBody.firstChild);
      }
    }
    trackNameDisplay.innerHTML = `<span style="color: #2e74e8; font-size: 1.1em; font-weight: 600;">${trackName}</span>`;
    
    // 이름 입력 필드 레이블 변경 및 값 설정
    if (nameInput) {
      const nameLabel = nameInput.previousElementSibling;
      if (nameLabel && nameLabel.tagName === 'LABEL') {
        nameLabel.innerHTML = `이름 <span style="color: #666; font-size: 0.9em;">(팀명 및 선수명)</span>`;
      }
      // 페어링 이름이 있으면 표시, 없으면 빈 값
      nameInput.value = speedometer.pairingName || '';
      try { rrAvatarModalRefresh(); } catch (e) {}
    }
    if (deviceIdInput) deviceIdInput.value = speedometer.deviceId || '';
    const wheelInput = document.getElementById('speedometerWheelSize');
    if (wheelInput) wheelInput.value = WHEEL_SPECS[speedometer.wheelSize] ? speedometer.wheelSize : '25-622';
    // 기존 showAddSpeedometerModal 함수 호출 (자동 활성화 비활성화)
    showAddSpeedometerModal(false); 
    const delBtn = document.getElementById('rrPairDeleteBtn');
    if (delBtn) delBtn.style.display = '';
  }
}

// [추가] 모달에서 '저장' 버튼 클릭 시 실행될 함수 (addSpeedometer 함수 대체 또는 수정 필요)
// 기존 addSpeedometer 함수 내에 아래 로직을 통합하거나 교체하세요.
function saveSpeedometerPairing() {
    const nameInput = document.getElementById('speedometerName');
    const deviceIdInput = document.getElementById('speedometerDeviceId');
    const targetId = window.currentTargetSpeedometerId;
    
    if (!targetId) return addSpeedometer(); // 타겟이 없으면 신규 추가 로직으로

    const speedometer = window.rollerRaceState.speedometers.find(s => s.id === targetId);
    if (speedometer && nameInput) {
        // 트랙명은 유지하고, 이름만 저장 (별도 필드로 관리하거나 deviceId 옆에 표시)
        const pairingName = nameInput.value.trim();
        const newDeviceId = deviceIdInput.value.trim();
        
        // 중복 체크: 다른 트랙에 이미 지정된 디바이스인지 확인 (트랙1~10만 체크)
        if (newDeviceId) {
            const existingSpeedometer = window.rollerRaceState.speedometers.find(
                s => s.id !== targetId && s.id >= 1 && s.id <= 10 && s.deviceId === newDeviceId && s.deviceId
            );
            
            if (existingSpeedometer) {
                // 이미 다른 트랙에 지정된 경우
                const existingTrackName = `트랙${existingSpeedometer.id}`;
                const currentTrackName = `트랙${targetId}`;
                if (typeof showToast === 'function') {
                    showToast(`이미 ${existingTrackName}에 지정된 센서입니다. 기존 트랙에서 삭제 후 다시 시도해주세요.`, 'error');
                }
                return;
            }
        }
        
        // 기존에 다른 디바이스가 지정되어 있었다면 해당 디바이스 해제
        const oldDeviceId = speedometer.deviceId;
        if (oldDeviceId && oldDeviceId !== newDeviceId) {
            // 기존 디바이스 연결 해제
            speedometer.connected = false;
            updateSpeedometerConnectionStatus(targetId, false);
        }
        
        // 페어링 이름을 별도로 저장 (deviceId 옆에 표시용)
        // 빈 문자열이어도 저장 (사용자가 의도적으로 빈 값으로 설정할 수 있음)
        speedometer.pairingName = pairingName || null;
        const wheelInputSave = document.getElementById('speedometerWheelSize');
        if (wheelInputSave && WHEEL_SPECS[wheelInputSave.value]) speedometer.wheelSize = wheelInputSave.value;
        
        console.log('[페어링 저장]', {
            speedometerId: targetId,
            pairingName: pairingName,
            savedPairingName: speedometer.pairingName,
            deviceId: newDeviceId
        });
        
        // ID 변경 시 (센서 교체 시)
        if (speedometer.deviceId != newDeviceId) {
            // 경기 중인 경우: 기존 데이터 유지 (거리, 속도 등은 트랙에 연결되므로 유지)
            if (window.rollerRaceState.raceState === 'running' || window.rollerRaceState.raceState === 'paused') {
                // 기존 데이터는 유지하고 deviceId만 변경
                speedometer.deviceId = newDeviceId;
                speedometer.connected = false; 
                updateSpeedometerConnectionStatus(targetId, false);
                // 센서 교체: 누적 거리(totalDistance)는 그대로 두고, 이전 센서의 회전수·시간 기준점만 폐기
                // → 새 센서의 첫 패킷을 기준점으로 삼아 그 이후 증가분만 이어서 누적(회전수 불일치로 인한 거리 튐 방지)
                speedometer.needsSync = true;
                speedometer.lastRevolutions = 0;
                speedometer.lastEventTime = 0;
                speedometer.lastEventUpdate = 0;
                speedometer.lastPacketTime = 0;
                speedometer.filteredSpeed = 0;
                speedometer.previousSpeed = 0;
                speedometer.currentSpeed = 0;
                speedometer.speedHistorySmoothed = [];
                speedometer.pktTimes = [];
                speedometer.sensorSwaps = (speedometer.sensorSwaps || 0) + 1;
                console.log(`[경기 중 센서 교체] 트랙${targetId}: 기존 데이터 유지, 새 센서 ID: ${newDeviceId}`);
            } else {
                // 경기 중이 아닌 경우: deviceId만 변경
                speedometer.deviceId = newDeviceId;
                speedometer.needsSync = true;
                speedometer.lastEventTime = 0;
            }
        } else if (!speedometer.deviceId && newDeviceId) {
            // deviceId가 없었는데 새로 설정하는 경우
            speedometer.deviceId = newDeviceId;
        }
        
        // deviceId가 설정되어 있으면 준비 상태로 표시 (경기 시작 전)
        if (speedometer.deviceId && (window.rollerRaceState.raceState === 'idle' || !window.rollerRaceState.raceState)) {
            // 경기 시작 전 준비 상태로 연결 상태 업데이트
            // 실제 센서 데이터를 받기 전까지는 준비됨 상태
            speedometer.connected = false;
            updateSpeedometerConnectionStatus(targetId, false, 'ready');
            console.log(`[페어링 완료] 트랙${targetId}: 준비 상태로 설정, deviceId: ${speedometer.deviceId}`);
        }
        
        // 저장 및 UI 갱신
        saveSpeedometerList();
        
        // UI 업데이트 전에 pairingName이 제대로 저장되었는지 확인
        console.log('[UI 업데이트 전]', {
            speedometerId: targetId,
            pairingName: speedometer.pairingName,
            speedometer: speedometer
        });
        
        const __inRace = (window.rollerRaceState.raceState === 'running' || window.rollerRaceState.raceState === 'paused');
        if (__inRace) {
            // 경기 중: 전체 화면을 다시 그리지 않고 해당 트랙의 이름·ID·아바타만 갱신 (다른 트랙·경기 진행은 그대로)
            try {
                const av = document.getElementById(`track-avatar-${targetId}`);
                const item = av ? av.closest('.speedometer-list-item') : null;
                if (item) {
                    const idEl = item.querySelector('.list-item-id');
                    if (idEl) idEl.textContent = `ID: ${speedometer.deviceId || '미설정'}`;
                    const whEl = item.querySelector('.list-item-wheel');
                    if (whEl) whEl.textContent = rrWheelSpecFor(speedometer).size.replace(/ /g, '');
                    const nm = item.querySelector('.track-name-text');
                    if (nm) nm.textContent = speedometer.pairingName || '';
                    av.setAttribute('data-name', speedometer.pairingName || '');
                    rrSetAvatar(av, speedometer.pairingName || '', targetId);
                }
            } catch (e) { console.warn('[센서 교체 부분 갱신]', e); }
        } else {
            // 속도계 목록 UI 업데이트
            updateSpeedometerListUI();
            // 속도계 그리드 재생성 (이름이 포함되도록)
            createSpeedometerGrid();
        }
        
        // 페어링 이름 업데이트 (그리드 생성 후)
        updateSpeedometerPairingName(targetId, speedometer.pairingName || '');

        // 경기 중 센서 교체 안내 (경기는 그대로 진행, 누적 거리 유지)
        if (__inRace) {
            if (typeof showToast === 'function') showToast(`트랙${targetId} 센서 교체 완료 — 누적 거리 ${(speedometer.totalDistance || 0).toFixed(2)}km 유지, 새 센서 신호 수신 대기 중`);
        }
        
        // 연결 상태 업데이트 (그리드 생성 후)
        if (speedometer.deviceId && (window.rollerRaceState.raceState === 'idle' || !window.rollerRaceState.raceState)) {
            updateSpeedometerConnectionStatus(targetId, true, 'ready');
        }
        
        // 수신기 활성화 버튼 상태 업데이트 (페어링 완료 시)
        updateReceiverButtonStatus();
        
        // 약간의 지연 후 다시 한 번 이름 및 연결 상태 업데이트 (DOM 업데이트 보장)
        setTimeout(() => {
            updateSpeedometerPairingName(targetId, speedometer.pairingName || '');
            // 연결 상태도 다시 업데이트
            if (speedometer.deviceId && (window.rollerRaceState.raceState === 'idle' || !window.rollerRaceState.raceState)) {
                updateSpeedometerConnectionStatus(targetId, true, 'ready');
            }
            // 속도계 목록도 다시 업데이트 (경기 중에는 트랙 화면을 다시 그리지 않음)
            if (!__inRace) updateSpeedometerListUI();
        }, 100);
        
        closeAddSpeedometerModal();
        
        // 토스트 메시지 표시
        if (typeof showToast === 'function') {
            const trackName = `트랙${targetId}`;
            if (speedometer.pairingName) {
                showToast(`${trackName}에 ${speedometer.pairingName}이(가) 페어링되었습니다.`);
            } else {
                showToast(`${trackName}에 페어링되었습니다.`);
            }
        }
        
        // USB가 연결되어 있다면 바로 스캔 시작하여 연결 확인
        if (window.antState.usbDevice && !__inRace) {
            startContinuousScan(); 
        }
    }
}


/**
 * 2026-11-22 Reset(0x4A) 없이 스캔 모드를 다시 설정(경기 중 복구용): 채널 0 닫기 → 네트워크 키·채널·주파수·LibConfig → Rx Scan Mode(0x5B).
 * Reset 을 쓰지 않아 스틱이 멈춘 상태가 아니면 수신이 거의 끊기지 않는다.
 */
async function rrRearmScanNoReset() {
  const a = window.antState;
  if (!a || !a.usbDevice || window.__rrRearmBusy) return;
  window.__rrRearmBusy = true;
  try {
    a.isScanning = true;
    await sendANTMessage(0x4C, [0x00]);                   // Close Channel 0 (이미 닫혀 있어도 무해)
    await new Promise(r => setTimeout(r, 200));
    await sendANTMessage(0x46, [0x00, 0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45]);
    await new Promise(r => setTimeout(r, 100));
    await sendANTMessage(0x42, [0x00, 0x00, 0x00]);
    await new Promise(r => setTimeout(r, 100));
    await sendANTMessage(0x51, [0x00, 0x00, 0x00, 0x00, 0x00]);
    await new Promise(r => setTimeout(r, 100));
    await sendANTMessage(0x45, [0x00, 57]);
    await new Promise(r => setTimeout(r, 100));
    await sendANTMessage(0x6E, [0x00, 0xE0]);
    await new Promise(r => setTimeout(r, 100));
    await sendANTMessage(0x5B, [0x00]);
    a.isScanningActive = true;
    if (!window.antMessageListenerActive) { window.antMessageListenerActive = true; startANTMessageListener(); }
  } catch (e) {
    rrWarnThrottled('rearm', '[ANT+] 스캔 모드 재설정 오류:', e);
  } finally {
    window.__rrRearmBusy = false;
  }
}

/**
 * [신규] 연속 스캔 모드 시작 (경기 중 데이터 수신용)
 */
/**
 * [핵심] 연속 스캔 모드 시작 (15개 이상 동시 수신)
 * Reset(0x4A) 명령을 제거하여 연결 끊김 방지
 */
/**
 * [수정됨] 스캔 모드 진입 (안전한 초기화)
 */
/**
 * [수정] 스캔 모드 대신 일반 채널 열기 테스트
 */
// =========================================================
// [수정 3] 연속 스캔 모드 진입 (안정성 강화)
// =========================================================

/**
 * [수정됨] 스캔 모드 설정 (호환성 모드)
 */
/**
 * [수정됨] Tacx T2028 전용 연속 스캔 모드 설정
 */
/**
 * [재확인] 안정적인 스캔 모드 설정
 */
/**
 * [수정됨] Tacx T2028 전용 스캔 설정 (파라미터 수정)
 * 0x42(Assign Channel) 명령의 파라미터 갯수 오류 수정
 */
async function startContinuousScan() {
  if (!window.antState.usbDevice) return;

  // 경기 진행/일시정지 중 이미 스캔이 켜져 있으면 Reset(0x4A)으로 스틱을 재시작하지 않음
  // (재시작하면 모든 트랙의 센서 수신이 끊겨 경기가 중단됨 — 센서 교체는 경기 흐름을 방해하지 않아야 함)
  {
    const rs = window.rollerRaceState && window.rollerRaceState.raceState;
    if (rs === 'running' || rs === 'paused') {
      if (window.antState.isScanningActive) {
        console.log('[ANT+] 경기 중 — 이미 스캔 중이므로 수신기 재초기화 생략');
        return;
      }
      // 2026-11-22 경기 중에는 USB 재오픈 복구(rrScheduleUsbRecovery)만 Reset(0x4A)을 허용한다.
      // 그 밖의 호출(경기 시작·모달·워치독 등)은 모든 센서 수신을 끊는 Reset 대신 Reset 없는 재설정으로 대체.
      if (!window.__rrAllowReset) {
        console.log('[ANT+] 경기 중 — Reset 없이 스캔 모드만 다시 설정');
        await rrRearmScanNoReset();
        return;
      }
    }
  }
  
  // [수정] 중복 실행 방지 (이미 초기화 중이면 차단) — 2026-11-22 20초 넘게 안 풀린 잠금은 멈춘 것으로 보고 무시
  if (window.antState.isInitializing && Date.now() - (window.antState.initStartedAt || 0) > 20000) {
    console.warn('[ANT+] 초기화 잠금이 20초 넘게 유지됨 → 해제하고 진행');
    window.antState.isInitializing = false;
  }
  if (window.antState.isInitializing) {
    console.log('[ANT+] 이미 초기화가 진행 중입니다. 중복 실행을 차단합니다.');
    return;
  }
  
  window.antState.isInitializing = true;
  window.antState.initStartedAt = Date.now();
  window.antState.isScanning = true;

  console.log('[ANT+] Tacx T2028 스캔 가동 (안정성 강화 모드)...');

  try {
    // 1. Reset (충분한 대기)
    await sendANTMessage(0x4A, [0x00]);
    await new Promise(r => setTimeout(r, 800));

    // 2. Network Key
    await sendANTMessage(0x46, [0x00, 0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45]);
    await new Promise(r => setTimeout(r, 300));

    // 3. [핵심 수정] Assign Channel 0 (반드시 3바이트 전달)
    // 파라미터: 채널 0, 타입 0x00(Slave Receive), 네트워크 0
    await sendANTMessage(0x42, [0x00, 0x00, 0x00]); 
    await new Promise(r => setTimeout(r, 300));

    // 4. Channel ID (Wildcard)
    await sendANTMessage(0x51, [0x00, 0x00, 0x00, 0x00, 0x00]);
    await new Promise(r => setTimeout(r, 300));

    // 5. Frequency 57 (ANT+ 표준 주파수)
    await sendANTMessage(0x45, [0x00, 57]);
    await new Promise(r => setTimeout(r, 300));

    // 6. LibConfig (Extended Data 활성화)
    await sendANTMessage(0x6E, [0x00, 0xE0]); 
    await new Promise(r => setTimeout(r, 300));

    // 7. Open Rx Scan Mode (0x5B)
    console.log('[ANT+] Rx Scan Mode(0x5B) 명령 전송');
    await sendANTMessage(0x5B, [0x00]); 
    
    if (!window.antMessageListenerActive) {
        window.antMessageListenerActive = true;
        startANTMessageListener();
    }
    
    window.antState.isScanningActive = true;

  } catch (e) {
    console.error('[ANT+] 스캔 설정 오류:', e);
  } finally {
    // 초기화 잠금 해제
    window.antState.isInitializing = false;
  }
}




/**
 * 속도계 연결 해제
 */
async function unpairSpeedometer(speedometerId) {
  const speedometer = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  if (!speedometer || !speedometer.connected) return;
  
  try {
    // 연결된 채널 찾기
    const channelEntry = Object.entries(window.antState.connectedChannels).find(
      ([channel, info]) => info.deviceId === speedometer.deviceId
    );
    
    if (channelEntry) {
      const [channelNumber, channelInfo] = channelEntry;
      
      // 데이터 수신 중지
      if (channelInfo.receiving) {
        channelInfo.receiving = false;
      }
      
      // 채널 닫기
      if (window.antState.usbDevice) {
        await sendANTMessage(0x4C, [parseInt(channelNumber)]); // Close Channel
      }
      
      // 연결된 채널에서 제거
      delete window.antState.connectedChannels[channelNumber];
    }
    
    // 속도계 상태 업데이트
    speedometer.connected = false;
    delete window.rollerRaceState.connectedDevices[speedometer.deviceId];
    updateSpeedometerConnectionStatus(speedometerId, false);
    
    if (typeof showToast === 'function') {
      showToast(`${speedometer.name} 연결 해제됨`);
    }
  } catch (error) {
    console.error('[속도계 연결 해제 오류]', error);
    // 오류가 발생해도 상태는 업데이트
    speedometer.connected = false;
    updateSpeedometerConnectionStatus(speedometerId, false);
  }
}

/**
 * ANT+ 속도계 연결
 */
async function connectANTSpeedometer(deviceId) {
  if (!window.antState.usbDevice) {
    throw new Error('ANT+ USB 스틱이 연결되어 있지 않습니다.');
  }
  
  const deviceNumber = parseInt(deviceId, 10);
  if (isNaN(deviceNumber)) {
    throw new Error('유효하지 않은 디바이스 ID입니다.');
  }
  
  // 사용 가능한 채널 찾기 (1-7, 스캔 채널 0번 제외)
  // 참고: 현재는 스캔 모드를 사용하므로 이 함수는 실제로 호출되지 않지만,
  // 향후 개별 채널 연결 방식으로 변경 시를 대비하여 유지
  let channelNumber = ANT_CHANNEL_CONFIG.MIN_CHANNEL;
  while (channelNumber <= ANT_CHANNEL_CONFIG.MAX_CHANNEL && window.antState.connectedChannels[channelNumber]) {
    channelNumber++;
  }
  
  if (channelNumber > ANT_CHANNEL_CONFIG.MAX_CHANNEL) {
    throw new Error(`사용 가능한 채널이 없습니다. (최대 ${ANT_CHANNEL_CONFIG.MAX_CHANNELS}개 채널 사용 가능)`);
  }
  
  // 채널 할당
  await sendANTMessage(0x42, [channelNumber, 0x00]); // Assign Channel (Receive Mode)
  
  // 채널 ID 설정 (Speed/Cadence 센서)
  const deviceType = 0x79; // Speed and Cadence Sensor
  const transmissionType = 0x05; // ANT+ 표준 전송 타입
  await sendANTMessage(0x51, [
    channelNumber,
    deviceNumber & 0xFF,
    (deviceNumber >> 8) & 0xFF,
    deviceType,
    transmissionType,
    0x00 // Device Number (MSB)
  ]);
  
  // 채널 주기 설정 (4096 * 1/32768 초 = 125ms)
  await sendANTMessage(0x60, [channelNumber, 0x00, 0x10]); // Set Channel Period
  
  // 채널 RF 주파수 설정 (ANT+ 공개 주파수: 57)
  await sendANTMessage(0x45, [channelNumber, 0x39]); // Set Channel RF Frequency
  
  // 채널 열기
  await sendANTMessage(0x4B, [channelNumber]); // Open Channel
  
  // 연결된 채널 저장
  window.antState.connectedChannels[channelNumber] = {
    deviceId: deviceId,
    deviceNumber: deviceNumber,
    speedometerId: null // 나중에 설정
  };
  
  // 속도계 데이터 수신 시작
  startSpeedometerDataReceiver(channelNumber, deviceId);
  
  console.log(`[ANT+] 속도계 연결 완료: 디바이스 ${deviceId}, 채널 ${channelNumber}`);
  
  return {
    id: deviceId,
    name: `ANT+ Speed Sensor ${deviceId}`,
    channelNumber: channelNumber,
    deviceNumber: deviceNumber
  };
}

/**
 * 속도계 데이터 수신 시작
 */
function startSpeedometerDataReceiver(channelNumber, deviceId) {
  // 이미 수신 중인 경우 무시
  if (window.antState.connectedChannels[channelNumber]?.receiving) {
    return;
  }
  
  window.antState.connectedChannels[channelNumber].receiving = true;
  
  const receiveData = async () => {
    const channelInfo = window.antState.connectedChannels[channelNumber];
    if (!channelInfo || !channelInfo.receiving) {
      return;
    }
    
    try {
      const message = await receiveANTMessage();
      if (message) {
        // 브로드캐스트 데이터 처리
        if (message.messageId === 0x4E) {
          const data = message.data;
          const msgChannel = data[0];
          
          if (msgChannel === channelNumber) {
            // Speed/Cadence 데이터 파싱
            // ANT+ 브로드캐스트 메시지 구조: [Channel, Data...]
            // Speed/Cadence 데이터는 8바이트
            const speedData = data.slice(1, 9);
            if (speedData.length >= 6) {
              processSpeedCadenceData(deviceId, speedData);
            }
          }
        }
      }
    } catch (error) {
      // 연결이 끊어진 경우 오류 무시
      if (error.message && error.message.includes('연결')) {
        console.log(`[ANT+ 채널 ${channelNumber}] 연결 해제됨`);
        return;
      }
      console.error(`[ANT+ 채널 ${channelNumber}] 데이터 수신 오류:`, error);
    }
    
    // 다음 데이터 대기
    setTimeout(receiveData, 10);
  };
  
  receiveData();
}




/**
 * 속도계 페어링 이름 업데이트
 */
function updateSpeedometerPairingName(speedometerId, pairingName) {
  const pairingNameEl = document.getElementById(`pairing-name-${speedometerId}`);
  if (pairingNameEl) {
    const displayName = pairingName || '';
    pairingNameEl.textContent = displayName;
    pairingNameEl.style.color = displayName ? '#ffffff' : '#999';
    pairingNameEl.style.fontWeight = displayName ? '500' : 'normal';
    
    console.log('[페어링 이름 업데이트]', {
      speedometerId: speedometerId,
      pairingName: pairingName,
      displayName: displayName,
      elementFound: true
    });
  } else {
    console.warn('[페어링 이름 업데이트 실패]', {
      speedometerId: speedometerId,
      pairingName: pairingName,
      elementNotFound: `pairing-name-${speedometerId}`
    });
  }
}

/**
 * 속도계 연결 상태 UI 업데이트
 * @param {number} speedometerId - 속도계 ID
 * @param {boolean} connected - 연결 여부
 * @param {string} status - 상태 ('ready': 준비됨, 'connected': 연결됨, 'disconnected': 미연결)
 */
function updateSpeedometerConnectionStatus(speedometerId, connected, status = null) {
  const statusEl = document.getElementById(`status-${speedometerId}`);
  if (!statusEl) return;
  
  const dot = statusEl.querySelector('.status-dot');
  const text = statusEl.querySelector('.status-text');
  
  // 속도계 정보 블록 찾기
  const container = document.getElementById(`speedometer-${speedometerId}`);
  const infoBlock = container ? container.querySelector('.speedometer-info') : null;
  
  // 속도계 객체 가져오기
  const speedometer = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  
  // 상태 결정 로직:
  // 1. deviceId가 없으면: 미연결 (주황, 미연결)
  // 2. deviceId가 있고 센서 데이터를 받지 않으면: 준비됨 (주황, 준비됨)
  // 3. deviceId가 있고 센서 데이터를 받고 있으면: 연결됨 (초록, 연결됨)
  // 4. deviceId가 있고 30초 이상 데이터 미수신: 타임아웃 (주황, 준비됨)
  
  let finalStatus = 'disconnected';
  let statusText = '미연결';
  let isConnected = false;
  
  if (speedometer && speedometer.__phoneLive) {
    // Live Racing Room: 휴대폰이 연결된 트랙은 센서 등록 없이도 '연결됨'
    finalStatus = 'connected';
    statusText = '연결됨';
    isConnected = true;
  } else if (!speedometer || !speedometer.deviceId) {
    // 디바이스 미설정
    finalStatus = 'disconnected';
    statusText = '미연결';
    isConnected = false;
  } else if (status === 'timeout') {
    // 30초 이상 데이터 미수신
    finalStatus = 'timeout';
    statusText = '준비됨';
    isConnected = false;
  } else if (status === 'connected' || (connected && status !== 'ready')) {
    // deviceId 있음 + 센서 데이터 수신 중
    finalStatus = 'connected';
    statusText = '연결됨';
    isConnected = true;
  } else {
    // deviceId 있음 + 센서 데이터 미수신 (30초 미만)
    finalStatus = 'ready';
    statusText = '준비됨';
    isConnected = false;
  }
  
  // 상태 표시 업데이트
  if (finalStatus === 'connected') {
    dot.classList.remove('disconnected', 'ready');
    dot.classList.add('connected');
    if (text) text.textContent = statusText;
    
    // 연결됨: 초록색 배경
    if (infoBlock) {
      infoBlock.classList.add('connected');
      infoBlock.classList.remove('disconnected');
    }
  } else {
    // 준비됨, 타임아웃 또는 미연결: 주황색 배경
    if (finalStatus === 'ready' || finalStatus === 'timeout') {
      // 준비됨: 페어링 버튼 색(시안)의 표시등 — .status-dot.ready (style.css)
      dot.classList.remove('disconnected', 'connected');
      dot.classList.add('ready');
    } else {
      dot.classList.remove('connected', 'ready');
      dot.classList.add('disconnected');
    }
    if (text) text.textContent = statusText;
    
    if (infoBlock) {
      infoBlock.classList.remove('connected');
      infoBlock.classList.add('disconnected');
    }
  }
  
  // speedometer 객체의 connected 상태도 업데이트
  if (speedometer) {
    speedometer.connected = isConnected;
  }
}

/**
 * 회전수 기반 거리 계산
 * 이동 거리(km) = 총 회전수 × L(mm) / 1,000,000
 */
function calculateDistanceFromRevolutions(revolutions, wheelCircumference) {
  return (revolutions * wheelCircumference) / 1000000; // km
}

/**
 * 속도로부터 1초당 회전수 계산
 * 속도(km/h) = 회전수(rpm) × 둘레(mm) / 1,000,000 × 60
 * 1초당 회전수 = 속도(km/h) × 1,000,000 / (둘레(mm) × 3600)
 */
function calculateRevolutionsPerSecond(speed, wheelCircumference) {
  return (speed * 1000000) / (wheelCircumference * 3600);
}

/**
 * 속도계 시뮬레이션 함수 제거됨
 * 실제 ANT+ 하드웨어 연결 사용
 */

/**
 * 속도계 목록 UI 업데이트
 */
function updateSpeedometerListUI() {
  const listEl = document.getElementById('speedometerList');
  if (!listEl) return;
  
  listEl.innerHTML = '';
  
  // 트랙1~10 순서대로 정렬하여 표시
  for (let i = 0; i < 10; i++) {
    const speedometer = window.rollerRaceState.speedometers[i];
    if (!speedometer) continue;
    
    const item = document.createElement('div');
    item.className = 'speedometer-list-item';
    const trackName = `트랙${speedometer.id}`;
    const pairingName = speedometer.pairingName || '';
    item.innerHTML = `
      <!-- 트랙번호 -->
      <div class="list-item-track-number">
        <span class="list-item-name" style="--rr-c:${getMascotColor(speedometer.id)}">${trackName}</span>
      </div>
      <!-- ID -->
      <div class="list-item-id-section">
        <span class="list-item-id">ID: ${speedometer.deviceId || '미설정'}</span>
        <span class="list-item-wheel" id="track-wheel-${speedometer.id}">${rrWheelSpecFor(speedometer).size.replace(/ /g, '')}</span>
      </div>
      <div class="straight-track-container" id="straight-track-${speedometer.id}" style="--rr-c:${getMascotColor(speedometer.id)}">
        <!-- 아바타 (트랙 왼쪽 끝) -->
        <span class="rr-av rr-av--track" id="track-avatar-${speedometer.id}" role="button" tabindex="0" title="선수 프로필 보기" data-name="${String(pairingName).replace(/"/g, '&quot;')}" onclick="rrOpenProfile(${speedometer.id}, event)" onkeydown="if(event.key==='Enter'||event.key===' ')rrOpenProfile(${speedometer.id}, event)"></span>
        <!-- 이름 표시 (주황색 블럭 안 왼쪽) -->
        <div class="track-name-inside">
          <span class="track-name-text">${pairingName || ''}</span>
          <span class="track-rank-badge" id="track-rank-badge-${speedometer.id}" data-pos="" aria-hidden="true"></span>
        </div>
        <!-- 속도 및 이동거리 표시 (주황색 블럭 안 오른쪽 끝) -->
        <div class="track-stats-inside">
          <div class="track-stats-item">
            <span class="track-stat-value" id="straight-distance-text-${speedometer.id}">0.00</span>
            <span class="track-stat-unit">km</span>
          </div>
        </div>
        <svg class="straight-track-svg" viewBox="0 0 900 40" preserveAspectRatio="xMidYMid meet">
          <defs>
            <linearGradient id="trk-asphalt-${speedometer.id}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#3b4350"/><stop offset="0.5" stop-color="#2a303a"/><stop offset="1" stop-color="#3b4350"/>
            </linearGradient>
            <linearGradient id="trk-grass-${speedometer.id}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#2f6b1f"/><stop offset="1" stop-color="#1d4a12"/>
            </linearGradient>
            <pattern id="trk-curb-${speedometer.id}" width="12" height="4" patternUnits="userSpaceOnUse">
              <rect width="6" height="4" fill="#e11d2e"/><rect x="6" width="6" height="4" fill="#ffffff"/>
            </pattern>
            <pattern id="trk-check-${speedometer.id}" width="4" height="4" patternUnits="userSpaceOnUse">
              <rect width="4" height="4" fill="#fff"/><rect width="2" height="2" fill="#111"/><rect x="2" y="2" width="2" height="2" fill="#111"/>
            </pattern>
            <linearGradient id="trk-done-${speedometer.id}" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#22d3ee"/>
            </linearGradient>
            <linearGradient id="trk-gloss-${speedometer.id}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#fff" stop-opacity="0.18"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <!-- 외곽 잔디 -->
          <rect x="0" y="0" width="900" height="40" fill="url(#trk-grass-${speedometer.id})"/>
          <!-- 아스팔트 주로 -->
          <rect x="35" y="4" width="865" height="32" fill="url(#trk-asphalt-${speedometer.id})"/>
          <!-- 상·하단 차분한 흰색 테두리선 -->
          <rect x="35" y="3" width="865" height="1.2" fill="#ffffff" opacity="0.35"/>
          <rect x="35" y="35.8" width="865" height="1.2" fill="#ffffff" opacity="0.35"/>
          <!-- 중앙 점선 -->
          <line x1="45" y1="20" x2="890" y2="20" stroke="#fde68a" stroke-width="1" stroke-dasharray="10,8" opacity="0.275"/>
          <!-- 거리 눈금 (10% 단위) -->
          ${[1,2,3,4,5,6,7,8,9].map(k => { const x = 35 + 865 * k / 10; return `<line x1="${x}" y1="4" x2="${x}" y2="8" stroke="#fff" stroke-width="0.8" opacity="0.45"/><line x1="${x}" y1="32" x2="${x}" y2="36" stroke="#fff" stroke-width="0.8" opacity="0.45"/>`; }).join('')}
          <!-- 완주 구간 채움: 출발선~아바타 위치, 흰색 → 페어링 버튼색 그라데이션 -->
          <rect class="track-done-fill" id="track-done-${speedometer.id}" x="35" y="4" width="0" height="32" fill="url(#trk-done-${speedometer.id})" opacity="0.85"/>
          <!-- 광택 -->
          <rect x="35" y="4" width="865" height="32" fill="url(#trk-gloss-${speedometer.id})"/>
          <!-- 대회 거리 표시(도로 바닥) -->
          <g class="track-km-marks" id="track-km-marks-${speedometer.id}"></g>
          <!-- 출발선 (흰색 + 그리드 박스) -->
          <rect x="33" y="4" width="4" height="32" fill="#ffffff" opacity="0.95"/>
          <rect x="44" y="9" width="10" height="0.8" fill="#fff" opacity="0.5"/><rect x="44" y="30.2" width="10" height="0.8" fill="#fff" opacity="0.5"/>
          <!-- 결승선 (체커 플래그) -->
          <rect x="890" y="4" width="8" height="32" fill="url(#trk-check-${speedometer.id})"/>
          <line x1="900" y1="0" x2="900" y2="40" stroke="#ff0000" stroke-width="2" opacity="0.9"/>
          
          
          <!-- 마스코트 위치 (자전거 타는 모습) -->
          <g class="straight-race-mascot" id="straight-mascot-${speedometer.id}" transform="translate(35, 20)" style="--rr-c:${getMascotColor(speedometer.id)}">
            <!-- 펄스 효과용 빨간색 원 (깜빡임 끝에 퍼지는 효과) -->
            <g class="mascot-pulse-ring" id="mascot-pulse-ring-${speedometer.id}">
              <ellipse class="rear-pulse rp1" cx="-16.5" cy="0" rx="4.2" ry="2.2" fill="${getMascotColor(speedometer.id)}" fill-opacity="0.7" stroke="${getMascotColor(speedometer.id)}" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0"/>
              <ellipse class="rear-pulse rp2" cx="-16.5" cy="0" rx="4.2" ry="2.2" fill="${getMascotColor(speedometer.id)}" fill-opacity="0.7" stroke="${getMascotColor(speedometer.id)}" stroke-width="1" vector-effect="non-scaling-stroke" opacity="0"/>
            </g>
            <!-- 탑뷰(하늘에서 내려다본) 사이클 선수 아바타: 진행 방향 → -->
            <ellipse cx="0.8" cy="1.2" rx="12" ry="4.6" fill="#000" opacity="0.28"/>
            <ellipse cx="-8" cy="0" rx="4.3" ry="1.3" fill="#111" stroke="#e5e7eb" stroke-width="1"/>
            <ellipse cx="8" cy="0" rx="4.3" ry="1.3" fill="#111" stroke="#e5e7eb" stroke-width="1"/>
            <line x1="-8" y1="0" x2="8" y2="0" stroke="#cbd5e1" stroke-width="1.1" stroke-linecap="round"/>
            <line x1="5.2" y1="-3.8" x2="5.2" y2="3.8" stroke="#e5e7eb" stroke-width="1" stroke-linecap="round"/>
            <ellipse cx="-3.4" cy="-1.7" rx="2.3" ry="0.9" fill="#1f2937"/>
            <ellipse cx="-3.4" cy="1.7" rx="2.3" ry="0.9" fill="#1f2937"/>
            <g class="mascot-color-ring" id="mascot-color-ring-${speedometer.id}" opacity="0.95">
              <line x1="2.2" y1="-1.9" x2="5.2" y2="-3.6" stroke="${getMascotColor(speedometer.id)}" stroke-width="1.3" stroke-linecap="round"/>
              <line x1="2.2" y1="1.9" x2="5.2" y2="3.6" stroke="${getMascotColor(speedometer.id)}" stroke-width="1.3" stroke-linecap="round"/>
              <ellipse cx="-0.6" cy="0" rx="5.4" ry="2.9" fill="${getMascotColor(speedometer.id)}" stroke="#ffffff" stroke-width="1.5" paint-order="stroke"/>
            </g>
            <ellipse cx="3.4" cy="0" rx="2.3" ry="1.9" fill="#ffffff" stroke="#111827" stroke-width="1.1"/>
            <line x1="2.4" y1="0" x2="4.4" y2="0" stroke="#9ca3af" stroke-width="0.5"/>
          </g>
          
          <!-- 순위 표시 (출발선 왼쪽 녹색 바탕) -->
          <g id="straight-rank-group-${speedometer.id}" opacity="0">
            <polygon id="straight-rank-poly-${speedometer.id}" points="9,8 33,8 26,32 2,32" fill="#3a4560" stroke="rgba(255,255,255,0.55)" stroke-width="1"/>
            <text x="16" y="21" text-anchor="middle" fill="#ffffff" font-size="12" font-weight="900" font-style="italic" id="straight-rank-text-${speedometer.id}" dominant-baseline="middle">-</text>
          </g>
        </svg>
      </div>
      <!-- 페어링 버튼 -->
      <div class="list-item-actions">
        <!-- 2026-11-20 앞 순위와의 격차 배찌(예전 페어링 버튼 자리) · 페어링 버튼은 예전 삭제 버튼 자리 · 삭제는 페어링 창으로 이동 -->
        <span class="rr-gap-badge" id="rr-gap-badge-${speedometer.id}" aria-hidden="true"></span>
        <button class="btn btn-sm btn-primary" onclick="pairSpeedometer(${speedometer.id})">
          페어링
        </button>
      </div>
    `;
    listEl.appendChild(item);
    rrSetAvatar(item.querySelector('.rr-av--track'), pairingName, speedometer.id);
    
    // 초기 속도 및 거리 표시 설정
    updateStraightTrackStats(speedometer.id, speedometer.currentSpeed || 0, speedometer.totalDistance || 0);
  }
  
  // 초기 마스코트 위치 설정
  updateAllStraightTrackMascots();
  updateTrackDistanceMarkers();
  
  // 모든 경기장 트랙의 너비를 동일하게 맞춤 (가장 작은 넓이 기준)
  // DOM 렌더링 완료 후 실행
  setTimeout(() => {
    normalizeTrackWidths();
    rrAlignGridToTrack();
  }, 100);
}

/**
 * 모든 경기장 트랙의 너비를 동일하게 맞춤 (가장 작은 넓이 기준)
 * 각 항목의 사용 가능한 공간을 측정하여 경기장 트랙이 차지할 수 있는 최대 공간 계산
 * 가장 짧은 트랙의 오른쪽 끝에 맞춰 모든 트랙을 정렬
 */
function normalizeTrackWidths() {
  const listItems = document.querySelectorAll('.speedometer-list-item');
  if (listItems.length === 0) return;
  
  let minTrackWidth = Infinity;
  let minTrackIndex = -1;
  const trackContainers = [];
  const itemData = []; // 각 항목의 정보 저장
  
  // 1단계: 각 항목의 사용 가능한 트랙 너비 계산 및 데이터 수집
  listItems.forEach((item, index) => {
    const trackNumberEl = item.querySelector('.list-item-track-number');
    const idSectionEl = item.querySelector('.list-item-id-section');
    const actionsEl = item.querySelector('.list-item-actions');
    const trackEl = item.querySelector('.straight-track-container');
    
    if (!trackNumberEl || !idSectionEl || !actionsEl || !trackEl) return;
    
    // 현재 트랙 스타일 저장
    const originalTrackWidth = trackEl.style.width;
    const originalTrackFlex = trackEl.style.flex;
    const originalTrackDisplay = trackEl.style.display;
    
    // 트랙을 임시로 숨겨서 다른 요소들의 실제 너비 측정
    trackEl.style.display = 'none';
    
    // 강제로 리플로우 발생
    void item.offsetWidth;
    
    // 트랙번호 영역 너비 측정
    const trackNumberWidth = trackNumberEl.offsetWidth;
    
    // ID 영역 너비 측정
    const idSectionWidth = idSectionEl.offsetWidth;
    
    // 버튼 영역 너비 측정
    const actionsWidth = actionsEl.offsetWidth;
    
    // 항목의 전체 너비와 패딩, 간격 계산
    const itemWidth = item.offsetWidth;
    const itemStyle = getComputedStyle(item);
    const itemPaddingLeft = parseFloat(itemStyle.paddingLeft);
    const itemPaddingRight = parseFloat(itemStyle.paddingRight);
    const itemGap = parseFloat(itemStyle.gap) || 12;
    
    // 트랙번호 + ID + 버튼 영역 + 간격들을 제외한 트랙이 사용할 수 있는 공간
    // (간격: trackNumber와 idSection 사이, idSection와 track 사이, track과 actions 사이)
    const availableWidth = itemWidth - itemPaddingLeft - itemPaddingRight - trackNumberWidth - idSectionWidth - actionsWidth - (itemGap * 3);
    
    // 가장 짧은 트랙 찾기
    if (availableWidth < minTrackWidth && availableWidth > 0) {
      minTrackWidth = availableWidth;
      minTrackIndex = index;
    }
    
    // 항목 데이터 저장
    itemData[index] = {
      item,
      trackNumberEl,
      idSectionEl,
      actionsEl,
      trackEl,
      trackNumberWidth,
      idSectionWidth,
      actionsWidth,
      itemWidth,
      itemPaddingLeft,
      itemPaddingRight,
      itemGap,
      availableWidth,
      originalTrackWidth,
      originalTrackFlex,
      originalTrackDisplay
    };
    
    trackContainers[index] = trackEl;
    
    // 원래 스타일 복원
    trackEl.style.width = originalTrackWidth;
    trackEl.style.flex = originalTrackFlex;
    trackEl.style.display = originalTrackDisplay || '';
  });
  
  // 2단계: 모든 트랙을 가장 작은 너비로 설정하고 오른쪽 끝 정렬
  if (minTrackWidth !== Infinity && minTrackWidth > 0 && minTrackIndex >= 0) {
    // 최소 너비에서 약간의 여유 공간 제거 (여백 최소화)
    const finalWidth = Math.max(minTrackWidth - 2, 100); // 최소 100px 보장
    
    // 가장 짧은 트랙이 있는 항목의 데이터
    const minItemData = itemData[minTrackIndex];
    
    // 부모 컨테이너 찾기
    const parentContainer = listItems[0]?.parentElement;
    if (!parentContainer) return;
    
    const parentRect = parentContainer.getBoundingClientRect();
    
    // 가장 짧은 트랙이 있는 항목의 트랙 오른쪽 끝 위치 계산 (부모 컨테이너 기준)
    const minItemRect = minItemData.item.getBoundingClientRect();
    const minItemRightEdge = minItemRect.right - parentRect.left; // 부모 컨테이너 기준 상대 위치
    const referenceTrackRightEdge = minItemRightEdge - minItemData.itemPaddingRight - minItemData.actionsWidth - minItemData.itemGap;
    
    // 3단계: 모든 트랙을 동일한 너비로 설정하고 오른쪽 끝 정렬
    listItems.forEach((item, index) => {
      const data = itemData[index];
      if (!data || !data.trackEl) return;
      
      // 각 항목의 오른쪽 끝 위치 (부모 컨테이너 기준)
      const itemRect = item.getBoundingClientRect();
      const itemRightEdge = itemRect.right - parentRect.left;
      
      // 트랙의 오른쪽 끝 위치는 기준 위치로 고정
      const trackRightEdge = referenceTrackRightEdge;
      
      // 트랙의 왼쪽 시작 위치 = 트랙 오른쪽 끝 - 트랙 너비
      const trackLeftEdge = trackRightEdge - finalWidth;
      
      // 항목의 왼쪽 끝 위치 (부모 컨테이너 기준)
      const itemLeftEdge = itemRect.left - parentRect.left;
      
      // 트랙번호 + ID 영역의 오른쪽 끝 위치 (부모 컨테이너 기준)
      const infoRightEdge = itemLeftEdge + data.itemPaddingLeft + data.trackNumberWidth + data.itemGap + data.idSectionWidth + data.itemGap;
      
      // 트랙의 왼쪽 시작 위치가 정보 영역 오른쪽 끝보다 왼쪽에 있으면 조정
      const actualTrackLeft = Math.max(trackLeftEdge, infoRightEdge);
      const actualTrackWidth = Math.min(finalWidth, trackRightEdge - actualTrackLeft);
      
      // marginLeft 계산 (정보 영역 오른쪽 끝에서 트랙 왼쪽 시작까지의 거리)
      const marginLeft = actualTrackLeft - infoRightEdge;
      
      // 트랙 스타일 적용
      data.trackEl.style.width = actualTrackWidth + 'px';
      data.trackEl.style.marginLeft = marginLeft + 'px';
      data.trackEl.style.marginRight = '0';
      data.trackEl.style.flexShrink = '0';
      data.trackEl.style.flexGrow = '0';
      data.trackEl.style.display = '';
    });
    
    console.log('[경기장 트랙] 모든 트랙 너비 통일:', finalWidth + 'px', '(사용 가능 공간:', minTrackWidth + 'px)', '기준 항목:', minTrackIndex + 1, '오른쪽 끝 위치:', referenceTrackRightEdge + 'px');
  }
}

/**
 * 트랙 번호에 따른 마스코트 색상 반환
 * 옵션1: 밝고 채도 높은 색상 (어두운 녹색 배경에서 잘 보임)
 */
function getMascotColor(trackNumber) {
  const colors = {
    1: '#FF4444',  // 빨강
    2: '#4A90E2',  // 파랑
    3: '#FFD700',  // 노랑
    4: '#9B59B6',  // 보라
    5: '#FF8C00',  // 주황
    6: '#00CED1',  // 청록
    7: '#FF69B4',  // 분홍
    8: '#7FFF00',  // 연두
    9: '#D2691E',  // 갈색
    10: '#00BFFF'  // 하늘색
  };
  return colors[trackNumber] || '#FF4444'; // 기본값: 빨강
}

/**
 * 트랙 레인 생성 (10개 레인)
 */
function generateTrackLanes() {
  let lanes = '';
  const laneWidth = 40 / 10; // 총 높이 40을 10개 레인으로 나눔 (50% 축소)
  
  for (let i = 0; i < 10; i++) {
    const y = i * laneWidth;
    // 레인 구분선 (좌측 시작 35, 우측 끝 900까지)
    lanes += `<line x1="35" y1="${y}" x2="900" y2="${y}" stroke="#ffffff" stroke-width="0.8" stroke-dasharray="7,3" opacity="0.4"/>`;
  }
  
  return lanes;
}

/**
 * 모든 직선 트랙 마스코트 위치 업데이트
 * 경기 타입에 따라 다른 로직 적용
 */
/**
 * 모든 직선 트랙 마스코트 위치 업데이트
 * 통합 거리 모드 시 1등 팀이 결승선(Progress 1.0)에 정확히 도달하도록 로직 개선
 */
function updateAllStraightTrackMascots() {
  const settings = window.rollerRaceState.raceSettings;
  const connectedSpeedometers = window.rollerRaceState.speedometers
    .filter(s => s.connected && s.totalDistance > 0);

  // 1. 데이터 부재 시 처리
  if (connectedSpeedometers.length === 0) {
    if (window.rollerRaceState.raceState === 'idle') {
      for (let i = 1; i <= 10; i++) updateStraightTrackMascot(i, 0);
    } else {
      window.rollerRaceState.speedometers.forEach(s => updateStraightTrackMascot(s.id, 0));
    }
    return;
  }

  // 2. 누적거리 기준 정렬 및 1등 거리 산출
  const sorted = [...connectedSpeedometers].sort((a, b) => b.totalDistance - a.totalDistance);
  const firstPlaceDistance = sorted[0].totalDistance;
  const isFinished = window.rollerRaceState.raceState === 'finished';

  // 3. 경기 모드별 진행 위치 계산
  const timeOnlyKm = rrTimeOnlyKm();
  if (timeOnlyKm > 0) {
    /* 2026-11-23 시간만 설정된 경기: 트랙 길이 = 시속 60km/h 로 설정 시간 동안 달린 거리 — 마스코트 위치 = 누적거리 ÷ 트랙 길이 */
    window.rollerRaceState.speedometers.forEach(speedometer => {
      if (!speedometer.connected || speedometer.totalDistance === 0) {
        updateStraightTrackMascot(speedometer.id, 0, isFinished);
        return;
      }
      updateStraightTrackMascot(speedometer.id, Math.min(speedometer.totalDistance / timeOnlyKm, 1.0), isFinished);
    });
  } else if (settings.distanceMode === 'total') {
    /**
     * [통합 경기 방식 개선 로직]
     * 목표: 모든 팀의 합산 거리가 Target에 도달할 때 1등 마스코트가 결승선에 도착
     */
    const totalDistance = window.rollerRaceState.speedometers.reduce((sum, s) => sum + s.totalDistance, 0);
    const targetDistance = settings.targetDistance || 1500; // 기본값 1500km
    
    // 전체 경기 진행률 (0.0 ~ 1.0)
    const gameProgress = Math.min(totalDistance / targetDistance, 1.0);
    
    // 1등 팀의 거리 (0 나누기 방지용 안전장치)
    const leaderDist = Math.max(firstPlaceDistance, 0.0001);

    window.rollerRaceState.speedometers.forEach(speedometer => {
      if (!speedometer.connected || speedometer.totalDistance === 0) {
        updateStraightTrackMascot(speedometer.id, 0, isFinished);
        return;
      }
      
      // 상대적 성과 비율 (해당 팀 거리 / 1등 팀 거리)
      const relativePerformance = speedometer.totalDistance / leaderDist;
      
      // 최종 위치 계산: 전체 진행률 * 상대 성과
      let progress = gameProgress * relativePerformance;

      // [시각적 보정] 99% 이상 도달 시 1등 팀은 결승선에 강제 수렴 (Garmin 스타일)
      if (gameProgress > 0.99 && speedometer.totalDistance === firstPlaceDistance) {
        progress = gameProgress; 
      }

      // 마스코트 업데이트 (종료 상태라면 즉시 이동)
      updateStraightTrackMascot(speedometer.id, Math.min(progress, 1.0), isFinished);
    });

  } else if (settings.distanceMode === 'group' && settings.endByDistance && settings.targetDistance > 0) {
    // 단체: 각 트랙의 기여 기준 = 목표거리 ÷ 조 인원 — 조원이 모두 같은 거리를 타면 조 합산이 목표에 닿을 때 결승선
    const gmap = rrGroupOfTrackMap();
    const gsz = {};
    Object.keys(gmap).forEach(k => { gsz[gmap[k]] = (gsz[gmap[k]] || 0) + 1; });
    window.rollerRaceState.speedometers.forEach(speedometer => {
      if (!speedometer.connected || speedometer.totalDistance === 0) {
        updateStraightTrackMascot(speedometer.id, 0, isFinished);
        return;
      }
      updateStraightTrackMascot(speedometer.id, Math.min(speedometer.totalDistance / rrGroupTrackKm(speedometer.id), 1.0), isFinished);
    });
  } else if (settings.distanceMode === 'individual') {
    // 4. 개인 경기 방식 (기존 로직 유지)
    if (settings.endByDistance && settings.targetDistance > 0) {
      const targetDistance = settings.targetDistance;
      window.rollerRaceState.speedometers.forEach(speedometer => {
        if (!speedometer.connected || speedometer.totalDistance === 0) {
          updateStraightTrackMascot(speedometer.id, 0, isFinished);
          return;
        }
        const progress = Math.min(speedometer.totalDistance / targetDistance, 1.0);
        updateStraightTrackMascot(speedometer.id, progress, isFinished);
      });

    } else if (settings.endByTime && settings.targetTime > 0) {
      const targetTime = settings.targetTime;
      const elapsedTime = window.rollerRaceState.totalElapsedTime || 0;
      const firstPlaceProgress = Math.min(elapsedTime / targetTime, 1.0);
      const leaderDist = Math.max(firstPlaceDistance, 0.0001);

      window.rollerRaceState.speedometers.forEach(speedometer => {
        if (!speedometer.connected || speedometer.totalDistance === 0) {
          updateStraightTrackMascot(speedometer.id, 0, isFinished);
          return;
        }
        const relativeProgress = speedometer.totalDistance / leaderDist;
        const progress = Math.min(firstPlaceProgress * relativeProgress, 1.0);
        updateStraightTrackMascot(speedometer.id, progress, isFinished);
      });
    }
  } else {
    // 5. 기본값 (100m 기준 순환 표시)
    window.rollerRaceState.speedometers.forEach(speedometer => {
      if (!speedometer.connected || speedometer.totalDistance === 0) {
        updateStraightTrackMascot(speedometer.id, 0, isFinished);
      } else {
        const progress = Math.min((speedometer.totalDistance / 0.1) % 1.0, 1.0);
        updateStraightTrackMascot(speedometer.id, progress, isFinished);
      }
    });
  }
}

/**
 * 직선 트랙 마스코트 위치 업데이트
 * Lerp(선형 보간)를 사용하여 부드러운 이동 구현
 * @param {number} speedometerId - 속도계 ID
 * @param {number} targetProgress - 목표 진행률 (0.0 ~ 1.0)
 * @param {boolean} forceImmediate - 강제 즉시 이동 (경기 종료 시 사용)
 */
function updateStraightTrackMascot(speedometerId, targetProgress, forceImmediate = false) {
  // targetProgress: 0.0 ~ 1.0 (목표 진행률)
  const mascotEl = document.getElementById(`straight-mascot-${speedometerId}`);
  if (!mascotEl) return;
  
  // 현재 위치 저장 (첫 호출 시 초기화)
  if (!window.rollerRaceState.mascotPositions) {
    window.rollerRaceState.mascotPositions = {};
  }
  
  // 현재 위치 가져오기 (없으면 목표 위치로 초기화)
  let currentProgress = window.rollerRaceState.mascotPositions[speedometerId];
  if (currentProgress === undefined) {
    currentProgress = targetProgress;
  }
  
  // 강제 즉시 이동 (경기 종료 시에만)
  if (forceImmediate) {
    currentProgress = targetProgress;
  } else {
    // Lerp(선형 보간): 부드러운 이동을 위해 현재 위치에서 목표 위치로 점진적으로 이동
    // 목표에 가까울수록 더 빠르게 반응하도록 동적 factor 사용
    const distance = Math.abs(targetProgress - currentProgress);
    
    // 거리 차이에 따라 동적으로 Lerp factor 조정
    // 목표에 가까울수록 더 빠르게 반응하여 정확한 위치 추적
    let lerpFactor;
    if (targetProgress >= 0.95) {
      // 목표에 매우 가까울 때: 매우 빠르게 반응 (0.7 ~ 0.9)
      lerpFactor = 0.7 + (targetProgress - 0.95) * 4; // 0.95일 때 0.7, 1.0일 때 0.9
    } else if (targetProgress >= 0.8) {
      // 목표에 가까울 때: 빠르게 반응 (0.6 ~ 0.7)
      lerpFactor = 0.6 + (targetProgress - 0.8) * 0.5; // 0.8일 때 0.6, 0.95일 때 0.675
    } else if (distance > 0.05) {
      // 거리 차이가 클 때: 빠르게 이동 (0.5)
      lerpFactor = 0.5;
    } else {
      // 거리 차이가 작을 때: 빠르게 이동 (0.4) - 부드럽지만 빠르게
      lerpFactor = 0.4;
    }
    
    // Lerp(current, target, factor) = current + (target - current) * factor
    currentProgress = currentProgress + (targetProgress - currentProgress) * lerpFactor;
    
    // 목표에 매우 가까우면(0.01 이하 차이) 즉시 목표 위치로 (더 빠른 수렴)
    if (Math.abs(targetProgress - currentProgress) < 0.01) {
      currentProgress = targetProgress;
    }
  }
  
  // 위치 저장
  window.rollerRaceState.mascotPositions[speedometerId] = currentProgress;
  
  // 직선 트랙: 시작선(35)에서 종료선(900)까지 (viewBox 전체 너비)
  const startX = 35;
  const endX = 900; // viewBox의 끝 (0 0 900 40)
  const trackLength = endX - startX; // 900 - 35 = 865
  const x = startX + (trackLength * currentProgress);
  const y = 20; // 트랙 중앙 (높이 50% 축소: 40 → 20)
  
  if (!mascotEl.__mv) { mascotEl.classList.add('moving'); mascotEl.__mv = 1; }
  mascotEl.setAttribute('transform', `translate(${x}, ${y})`);
  const doneEl = document.getElementById(`track-done-${speedometerId}`);
  if (doneEl) doneEl.setAttribute('width', Math.max(0, Math.min(trackLength, x - startX)).toFixed(1));
  
  // 애니메이션 완료 후 클래스 제거
  clearTimeout(mascotEl.__mvT);
  mascotEl.__mvT = setTimeout(() => { mascotEl.classList.remove('moving'); mascotEl.__mv = 0; }, 500);
}

/**
 * 직선 트랙 내 속도 및 거리 표시 업데이트
 */
function updateStraightTrackStats(speedometerId, speed, distance) {
  const speedTextEl = document.getElementById(`straight-speed-text-${speedometerId}`);
  const distanceTextEl = document.getElementById(`straight-distance-text-${speedometerId}`);
  
  if (speedTextEl && !window.StelvioGaugeSpring) {
    // 현재 속도 표시 (숫자만, 단위는 별도 span) — 스프링 모듈이 있으면 rrDisplayFrame 이 3초 평균·순차 카운트로 그림
    speedTextEl.textContent = speed.toFixed(1);
  }
  
  if (distanceTextEl) {
    // 트랙 우측 끝: 선수가 이동한 거리(누적거리) — 소수점 이하는 정수의 30% 크기
    var __txt = (Number(distance) || 0).toFixed(2), __di = __txt.indexOf('.');
    distanceTextEl.innerHTML = __di < 0 ? __txt : __txt.slice(0, __di) + '<span class="rr-frac">' + __txt.slice(__di) + '</span>';
    var __unit = distanceTextEl.parentNode && distanceTextEl.parentNode.querySelector('.track-stat-unit');
    if (__unit) __unit.textContent = 'km';
  }
  
  // 속도값이 인지되면 마스코트 색깔띠 원에 깜빡임 효과 및 펄스 효과 적용
  const mascotRingEl = document.getElementById(`mascot-color-ring-${speedometerId}`);
  const mascotPulseEl = document.getElementById(`mascot-pulse-ring-${speedometerId}`);
  const mascotEl = document.getElementById(`straight-mascot-${speedometerId}`);
  if (mascotRingEl) {
    mascotRingEl.classList.toggle('blinking', speed > 0);
  }
  // 속도>0: 트랙을 달리는 선수 아바타(마스코트)에 네온 점멸
  if (mascotEl) mascotEl.classList.toggle('rr-neon', speed > 0);
}

/**
 * 직선 트랙 순위 업데이트
 */
function updateStraightTrackRank(speedometerId, rank) {
  const rankGroupEl = document.getElementById(`straight-rank-group-${speedometerId}`);
  const rankTextEl = document.getElementById(`straight-rank-text-${speedometerId}`);
  const polyEl = document.getElementById(`straight-rank-poly-${speedometerId}`);
  const badgeEl = document.getElementById(`track-rank-badge-${speedometerId}`);
  if (badgeEl) {
    // 이름 우측 상단 배지: 순위 표시(1ST/2ND/3RD/nTH), 1~3위는 금·은·동
    if (rank && rank > 0) {
      const bsuf = rank === 1 ? 'ST' : rank === 2 ? 'ND' : rank === 3 ? 'RD' : 'TH';
      const btxt = `${rank}${bsuf}`;
      if (badgeEl.textContent !== btxt) badgeEl.textContent = btxt;
      badgeEl.setAttribute('data-pos', rank <= 3 ? String(rank) : 'n');
      badgeEl.style.display = 'inline-block';
    } else {
      badgeEl.style.display = 'none';
    }
  }
  if (!rankGroupEl || !rankTextEl) return;
  
  if (rank && rank > 0) {
    const suf = rank === 1 ? 'ST' : rank === 2 ? 'ND' : rank === 3 ? 'RD' : 'TH';
    rankTextEl.textContent = `${rank}${suf}`;
    rankGroupEl.style.opacity = '1';
    // 전광판과 같은 순위 색: 1위 금, 2위 은, 3위 동, 이후 짙은 회색
    const fill = rank === 1 ? '#f5b50f' : rank === 2 ? '#c4cdd9' : rank === 3 ? '#c9732b' : '#3a4560';
    const txt = rank <= 3 ? '#14100a' : '#ffffff';
    if (polyEl) polyEl.setAttribute('fill', fill);
    rankTextEl.style.fill = txt;
    rankTextEl.setAttribute('fill', txt);
    rankGroupEl.classList.toggle('rr-rank-leader', rank === 1);
  } else {
    rankGroupEl.style.opacity = '0';
  }
}

/**
 * 직선 트랙 거리 격차 업데이트 (앞 순위와의 거리 차이)
 */
function updateStraightTrackGap(speedometerId, aheadRank, gapMeters) {
  const gapGroupEl = document.getElementById(`straight-gap-group-${speedometerId}`);
  const gapRankEl = document.getElementById(`straight-gap-rank-${speedometerId}`);
  const gapValueEl = document.getElementById(`straight-gap-value-${speedometerId}`);
  
  const badge = document.getElementById(`rr-gap-badge-${speedometerId}`);
  if (badge) {
    if (aheadRank !== null && aheadRank !== undefined && gapMeters !== null && gapMeters !== undefined && gapMeters > 0) {
      const m = Math.round(gapMeters);
      badge.textContent = aheadRank + '위와 ' + (m >= 1000 ? (m / 1000).toFixed(2) + 'km' : m + 'm');
      badge.classList.add('on');
    } else {
      badge.classList.remove('on');
    }
  }
  if (!gapGroupEl || !gapRankEl || !gapValueEl) return;
  
  if (aheadRank !== null && aheadRank !== undefined && gapMeters !== null && gapMeters !== undefined && gapMeters > 0) {
    // 앞 순위 표시
    gapRankEl.textContent = aheadRank;
    // 미터 단위로 표시 (소수점 없이 정수로)
    gapValueEl.textContent = Math.round(gapMeters);
    gapGroupEl.style.opacity = '1';
  } else {
    // 1등이거나 격차가 없으면 숨김
    gapGroupEl.style.opacity = '0';
  }
}

/**
 * USB 수신기 활성화 모달 표시
 */
async function showUSBReceiverActivationModal() {
  const modal = document.getElementById('usbReceiverActivationModal');
  if (modal) {
    modal.classList.remove('hidden');
  }
  
  // 상태 메시지 초기화
  const messageEl = document.getElementById('usbActivationMessage');
  if (messageEl) {
    messageEl.textContent = 'USB 수신기 상태를 확인 중입니다...';
    messageEl.style.background = '#e7f3ff';
    messageEl.style.color = '#0056b3';
  }
  
  // USB 상태 확인
  await checkUSBActivationStatus();
  
  // 주기적으로 상태 확인 (5초마다)
  if (window.usbActivationStatusInterval) {
    clearInterval(window.usbActivationStatusInterval);
  }
  window.usbActivationStatusInterval = setInterval(() => {
    checkUSBActivationStatus();
  }, 5000);
}

/**
 * USB 수신기 활성화 모달 닫기
 */
function closeUSBReceiverActivationModal() {
  const modal = document.getElementById('usbReceiverActivationModal');
  if (modal) {
    modal.classList.add('hidden');
  }
  
  // 주기적 상태 확인 중지
  if (window.usbActivationStatusInterval) {
    clearInterval(window.usbActivationStatusInterval);
    window.usbActivationStatusInterval = null;
  }
}

/**
 * USB 수신기 강제 비활성화
 */
async function deactivateUSBReceiver() {
  const deactivateButton = document.getElementById('btnUSBActivationDeactivate');
  const messageEl = document.getElementById('usbActivationMessage');
  const statusIcon = document.getElementById('usbActivationStatusIcon');
  const statusText = document.getElementById('usbActivationStatusText');
  
  if (deactivateButton) deactivateButton.disabled = true;
  
  if (messageEl) {
    messageEl.textContent = 'USB 수신기 비활성화 중...';
    messageEl.style.background = '#fff3cd';
    messageEl.style.color = '#856404';
  }
  
  try {
    // USB 수신기 연결 해제
    if (window.antState && window.antState.usbDevice) {
      try {
        if (window.antState.usbDevice.opened) {
          await window.antState.usbDevice.close();
        }
      } catch (error) {
        console.warn('USB 수신기 닫기 오류:', error);
      }
      window.antState.usbDevice = null;
    }
    
    // 상태 업데이트
    if (statusIcon) {
      statusIcon.style.background = '#999';
    }
    if (statusText) {
      statusText.textContent = 'USB 수신기 비활성화됨';
    }
    if (messageEl) {
      messageEl.textContent = 'USB 수신기가 비활성화되었습니다.';
      messageEl.style.background = '#d4edda';
      messageEl.style.color = '#155724';
    }
    
    // 강제 비활성화 버튼 숨김
    if (deactivateButton) {
      deactivateButton.style.display = 'none';
    }
    
    // 수신기 활성화 버튼 상태 업데이트
    updateReceiverButtonStatus();
    
    // USB 상태 확인 함수가 있으면 호출
    if (typeof checkUSBActivationStatus === 'function') {
      await checkUSBActivationStatus();
    }
    
  } catch (error) {
    console.error('USB 수신기 비활성화 오류:', error);
    if (messageEl) {
      messageEl.textContent = `비활성화 실패: ${error.message}`;
      messageEl.style.background = '#f8d7da';
      messageEl.style.color = '#721c24';
    }
  } finally {
    if (deactivateButton) deactivateButton.disabled = false;
  }
}

/**
 * USB 수신기 활성화 모달에서 활성화 버튼 클릭
 */
async function activateUSBReceiverFromModal() {
  const activateBtn = document.getElementById('btnUSBActivationActivate');
  const messageEl = document.getElementById('usbActivationMessage');
  
  if(activateBtn) activateBtn.disabled = true;
  
  if(messageEl) {
    messageEl.textContent = 'USB 수신기 연결 중...';
    messageEl.style.background = '#fff3cd';
    messageEl.style.color = '#856404';
  }

  // USB가 없으면 연결 시도
  if (!window.antState.usbDevice) {
    try {
      const device = await requestANTUSBDevice();
      await connectANTUSBStickWithDevice(Promise.resolve(device));
      if(messageEl) {
        messageEl.textContent = 'USB 수신기 연결 완료! 스캔 모드를 활성화합니다...';
        messageEl.style.background = '#d4edda';
        messageEl.style.color = '#155724';
      }
      
      // 스캔 모드 활성화
      await startContinuousScan();
      
      if(messageEl) {
        messageEl.textContent = 'USB 수신기 활성화 완료!';
        messageEl.style.background = '#d4edda';
        messageEl.style.color = '#155724';
      }
    } catch(e) {
      if(messageEl) {
        messageEl.textContent = `USB 연결 실패: ${e.message}`;
        messageEl.style.background = '#f8d7da';
        messageEl.style.color = '#721c24';
      }
      if(activateBtn) activateBtn.disabled = false;
      return;
    }
  } else {
    // 이미 연결되어 있다면 스캔 모드 확실히 켜기
    await startContinuousScan();
    if(messageEl) {
      messageEl.textContent = 'USB 수신기 활성화 완료!';
      messageEl.style.background = '#d4edda';
      messageEl.style.color = '#155724';
    }
  }
  
  // USB 상태 업데이트
  await checkUSBActivationStatus();
  
  // 수신기 활성화 버튼 상태 업데이트
  updateReceiverButtonStatus();
  
  if(activateBtn) activateBtn.disabled = false;
  
  // 활성화 완료 후 모달 닫기 (선택 목록 화면은 표시하지 않음)
  closeUSBReceiverActivationModal();
}

/* 2026-11-20 'USB 수신기 연결' 버튼: 미연결=회색(누르면 연결), 연결됨=연두색(표시 전용) — 연결 전에 연두색이라 이미 연결된 것처럼 보이던 오해 방지 */
function rrUsbConnectBtnState(btn, connected) {
  if (!btn) return;
  btn.style.display = 'inline-block';
  btn.style.background = connected ? '#28a745' : '#6c757d';
  btn.textContent = connected ? 'USB 수신기 연결됨' : 'USB 수신기 연결';
  btn.disabled = !!connected;
  btn.style.cursor = connected ? 'default' : 'pointer';
}

/**
 * USB 수신기 활성화 모달용 USB 상태 확인
 */
async function checkUSBActivationStatus() {
  const statusIcon = document.getElementById('usbActivationStatusIcon');
  const statusText = document.getElementById('usbActivationStatusText');
  const activateButton = document.getElementById('btnUSBActivationActivate');
  const connectButton = document.getElementById('btnUSBActivationConnect');
  const deactivateButton = document.getElementById('btnUSBActivationDeactivate');
  
  if (!statusIcon || !statusText) return;
  
  if (activateButton) activateButton.disabled = true;
  if (connectButton) connectButton.disabled = true;
  
  try {
    if (window.antState.usbDevice) {
      try {
        if (window.antState.usbDevice.opened) {
          const deviceInfo = {
            vendorId: '0x' + window.antState.usbDevice.vendorId.toString(16).toUpperCase(),
            productId: '0x' + window.antState.usbDevice.productId.toString(16).toUpperCase(),
            manufacturerName: window.antState.usbDevice.manufacturerName || '알 수 없음',
            productName: window.antState.usbDevice.productName || 'ANT+ USB 수신기'
          };
          statusIcon.style.background = '#28a745';
          statusText.textContent = 'USB 수신기 연결됨';
          if (activateButton) activateButton.disabled = false;
          rrUsbConnectBtnState(connectButton, true);
          // 강제 비활성화 버튼 표시
          if (deactivateButton) {
            deactivateButton.style.display = 'inline-block';
          }
          return;
        }
      } catch (error) {
        window.antState.usbDevice = null;
      }
    }
    
    // USB 수신기가 연결되지 않은 경우 강제 비활성화 버튼 숨김
    if (deactivateButton) {
      deactivateButton.style.display = 'none';
    }
    
    if (!navigator.usb) {
      statusIcon.style.background = '#dc3545';
      statusText.textContent = 'Web USB API를 지원하지 않습니다 (Chrome/Edge 필요)';
      if (connectButton) connectButton.style.display = 'none';
      return;
    }
    
    if (typeof navigator.usb.getDevices === 'function') {
      const devices = await navigator.usb.getDevices();
      const antDevices = devices.filter(device => {
        const vid = device.vendorId;
        return vid === 0x0FCF || vid === 0x1004;
      });
      
      if (antDevices.length > 0) {
        const device = antDevices[0];
        let isOpened = false;
        try {
          isOpened = device.opened;
        } catch (e) {
          isOpened = false;
        }
        
        if (isOpened) {
          window.antState.usbDevice = device;
          statusIcon.style.background = '#28a745';
          statusText.textContent = `${device.productName || 'ANT+ USB 수신기'} 연결됨`;
          if (activateButton) activateButton.disabled = false;
          rrUsbConnectBtnState(connectButton, true);
          // 강제 비활성화 버튼 표시
          if (deactivateButton) {
            deactivateButton.style.display = 'inline-block';
          }
          return;
        }
      }
    }
    
    statusIcon.style.background = '#ffc107';
    statusText.textContent = 'Ant USBStick2 수신기를 연결해주세요';
    rrUsbConnectBtnState(connectButton, false);
    if (activateButton) activateButton.disabled = false;
  } catch (error) {
    console.error('[ANT+ USB 상태 확인 오류]', error);
    statusIcon.style.background = '#dc3545';
    statusText.textContent = '상태 확인 중 오류 발생';
    if (activateButton) activateButton.disabled = false;
    // 오류 발생 시에도 강제 비활성화 버튼 숨김
    if (deactivateButton) {
      deactivateButton.style.display = 'none';
    }
  }
}

/**
 * 수신기 선택 모달 표시
 * @param {boolean} skipActivation - true이면 활성화 시도를 건너뜀 (이미 활성화된 경우)
 */
async function showReceiverSelectionModal(skipActivation = false) {
  const modal = document.getElementById('receiverSelectionModal');
  if (modal) {
    modal.classList.remove('hidden');
  }
  
  // 디바이스 목록 초기화
  const deviceList = document.getElementById('receiverSelectionDeviceList');
  if (deviceList) {
    deviceList.innerHTML = '<div style="padding: 20px; text-align: center; color: #666;">USB 수신기 연결 중...</div>';
  }
  
  // USB 상태 확인
  await checkANTUSBStatusForSelection();
  
  // 모달을 열면서 바로 수신기 활성화 시도 (skipActivation이 false인 경우만)
  if (!skipActivation) {
    await activateReceiverFromSelection();
  }
  
  // 주기적으로 상태 확인 (5초마다)
  if (window.antUSBStatusInterval) {
    clearInterval(window.antUSBStatusInterval);
  }
  window.antUSBStatusInterval = setInterval(() => {
    checkANTUSBStatusForSelection();
  }, 5000);
}

/**
 * 수신기 선택 모달 닫기
 */
function closeReceiverSelectionModal() {
  const modal = document.getElementById('receiverSelectionModal');
  if (modal) {
    modal.classList.add('hidden');
  }
  
  // 주기적 상태 확인 중지
  if (window.antUSBStatusInterval) {
    clearInterval(window.antUSBStatusInterval);
    window.antUSBStatusInterval = null;
  }
}

/**
 * 수신기 선택 화면에서 수신기 활성화
 */
async function activateReceiverFromSelection() {
  const activateBtn = document.getElementById('btnReceiverSelectionActivate');
  if(activateBtn) activateBtn.disabled = true;
  
  const listEl = document.getElementById('receiverSelectionDeviceList');
  if(listEl) {
    listEl.innerHTML = '<div style="padding:20px;text-align:center">USB 수신기 연결 중...</div>';
  }

  // USB가 없으면 연결 시도
  if (!window.antState.usbDevice) {
    try {
      const device = await requestANTUSBDevice();
      await connectANTUSBStickWithDevice(Promise.resolve(device));
      if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:green;font-weight:bold">USB 수신기 연결 완료!<br><small>디바이스 검색 버튼을 클릭하세요.</small></div>';
    } catch(e) {
      if(listEl) listEl.innerHTML = `<div style="color:red;padding:10px">USB 연결 실패: ${e.message}</div>`;
      if(activateBtn) activateBtn.disabled = false;
      return;
    }
  } else {
    // 이미 연결되어 있다면 스캔 모드 확실히 켜기
    await startContinuousScan();
    if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:green;font-weight:bold">USB 수신기 활성화 완료!<br><small>디바이스 검색 버튼을 클릭하세요.</small></div>';
  }
  
  // USB 상태 업데이트
  await checkANTUSBStatusForSelection();
  
  // 수신기 활성화 버튼 상태 업데이트
  updateReceiverButtonStatus();
  
  if(activateBtn) activateBtn.disabled = false;
}

/**
 * 수신기 선택 화면에서 디바이스 검색
 */
async function searchSpeedometerDevicesForSelection() {
  const btn = document.getElementById('btnReceiverSelectionSearch');
  if(btn) btn.disabled = true;
  
  const listEl = document.getElementById('receiverSelectionDeviceList');
  if(listEl) {
    listEl.classList.remove('hidden');
  }

  // USB 수신기가 연결되어 있는지 확인
  if (!window.antState.usbDevice || !window.antState.usbDevice.opened) {
    if(listEl) listEl.innerHTML = '<div style="color:red;padding:10px">USB 수신기를 먼저 활성화해주세요.<br><small>위의 "활성화" 버튼을 클릭하세요.</small></div>';
    if(btn) btn.disabled = false;
    return;
  }

  // 스캔 모드 확실히 켜기
  await startContinuousScan();

  if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:blue;font-weight:bold">속도계 센서 검색 중...<br>바퀴를 굴려주세요!</div>';
  window.antState.foundDevices = []; // 목록 초기화
  
  // 검색 버튼 텍스트 변경
  const searchButtonText = document.getElementById('receiverSelectionSearchButtonText');
  if(searchButtonText) searchButtonText.textContent = '검색 중...';
  
  // 10초 후 검색 중지
  setTimeout(() => {
    if(btn) btn.disabled = false;
    if(searchButtonText) searchButtonText.textContent = '디바이스 검색';
    
    if(window.antState.foundDevices.length === 0) {
      if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:#666">검색된 디바이스가 없습니다.<br><small>바퀴를 굴려주시고 다시 검색해주세요.</small></div>';
    } else {
      // 검색된 디바이스 목록 표시
      displayANTDevicesForSelection(window.antState.foundDevices);
    }
  }, 10000);
}

/**
 * 수신기 선택 화면에 디바이스 목록 표시
 */
function displayANTDevicesForSelection(devices) {
  const list = document.getElementById('receiverSelectionDeviceList');
  if (!list) return;

  if (devices.length === 0) {
    list.innerHTML = '<div style="padding: 20px; text-align: center; color: #666;">검색된 디바이스가 없습니다.</div>';
    return;
  }
  
  let html = '<div style="display:flex;flex-direction:column;gap:8px;">';
  devices.forEach(d => {
    // 이미 다른 트랙에 지정된 디바이스인지 확인 (트랙1~10만 체크)
    const existingSpeedometer = window.rollerRaceState.speedometers.find(
      s => s.id >= 1 && s.id <= 10 && s.deviceId == d.deviceNumber && s.deviceId
    );
    
    const isAssigned = !!existingSpeedometer;
    const assignedTrack = existingSpeedometer ? `트랙${existingSpeedometer.id}` : '';
    
    html += `
      <div style="padding:12px; border:1px solid ${isAssigned ? '#ccc' : '#007bff'}; background:${isAssigned ? '#f5f5f5' : '#eef6fc'}; border-radius:5px; cursor:${isAssigned ? 'not-allowed' : 'pointer'}; display:flex; justify-content:space-between; align-items:center; opacity:${isAssigned ? '0.6' : '1'};"
           onclick="${isAssigned ? '' : `selectReceiverDevice('${d.deviceNumber}', '${d.name}')`}">
        <div style="flex: 1;">
            <div style="font-weight:bold; color:${isAssigned ? '#999' : '#0056b3'}; margin-bottom: 4px;">
              ${d.name}
              ${isAssigned ? ` <span style="color:#dc3545; font-size:11px;">(이미 ${assignedTrack}에 지정됨)</span>` : ''}
            </div>
            <div style="font-size:12px; color:${isAssigned ? '#999' : '#555'};">ID: ${d.deviceNumber}</div>
        </div>
        <button style="background:${isAssigned ? '#ccc' : '#007bff'}; color:white; border:none; padding:6px 12px; border-radius:3px; cursor:${isAssigned ? 'not-allowed' : 'pointer'}; font-size:12px;" ${isAssigned ? 'disabled' : ''}>${isAssigned ? '사용중' : '선택'}</button>
      </div>
    `;
  });
  html += '</div>';
  list.innerHTML = html;
}

/**
 * 수신기 선택 화면에서 디바이스 선택
 */
window.selectReceiverDevice = function(deviceId, deviceName) {
  // 선택한 디바이스를 전역 변수에 저장
  window.selectedReceiverDevice = {
    deviceId: deviceId,
    deviceName: deviceName
  };
  
  // 모달 닫기
  closeReceiverSelectionModal();
  
  // 토스트 메시지 표시
  if (typeof showToast === 'function') {
    showToast(`수신기 선택 완료: ${deviceName} (ID: ${deviceId})`);
  }
  
  // 수신기 활성화 버튼 상태 업데이트
  updateReceiverButtonStatus();
  
  console.log('[수신기 선택]', { deviceId, deviceName });
};

/**
 * 수신기 선택 화면용 USB 상태 확인
 */
async function checkANTUSBStatusForSelection() {
  const statusIcon = document.getElementById('receiverSelectionUSBStatusIcon');
  const statusText = document.getElementById('receiverSelectionUSBStatusText');
  const activateButton = document.getElementById('btnReceiverSelectionActivate');
  const connectButton = document.getElementById('btnReceiverSelectionConnectUSB');
  
  if (!statusIcon || !statusText) return;
  
  if (activateButton) activateButton.disabled = true;
  if (connectButton) connectButton.disabled = true;
  
  try {
    if (window.antState.usbDevice) {
      try {
        if (window.antState.usbDevice.opened) {
          const deviceInfo = {
            vendorId: '0x' + window.antState.usbDevice.vendorId.toString(16).toUpperCase(),
            productId: '0x' + window.antState.usbDevice.productId.toString(16).toUpperCase(),
            manufacturerName: window.antState.usbDevice.manufacturerName || '알 수 없음',
            productName: window.antState.usbDevice.productName || 'ANT+ USB 수신기'
          };
          statusIcon.style.background = '#28a745';
          statusText.textContent = 'USB 수신기 연결됨';
          if (activateButton) activateButton.disabled = false;
          if (connectButton) connectButton.style.display = 'none';
          return;
        }
      } catch (error) {
        window.antState.usbDevice = null;
      }
    }
    
    if (!navigator.usb) {
      statusIcon.style.background = '#dc3545';
      statusText.textContent = 'Web USB API를 지원하지 않습니다 (Chrome/Edge 필요)';
      if (connectButton) connectButton.style.display = 'none';
      return;
    }
    
    if (typeof navigator.usb.getDevices === 'function') {
      const devices = await navigator.usb.getDevices();
      const antDevices = devices.filter(device => {
        const vid = device.vendorId;
        return vid === 0x0FCF || vid === 0x1004;
      });
      
      if (antDevices.length > 0) {
        const device = antDevices[0];
        let isOpened = false;
        try {
          isOpened = device.opened;
        } catch (e) {
          isOpened = false;
        }
        
        if (isOpened) {
          window.antState.usbDevice = device;
          statusIcon.style.background = '#28a745';
          statusText.textContent = `${device.productName || 'ANT+ USB 수신기'} 연결됨`;
          if (activateButton) activateButton.disabled = false;
          if (connectButton) connectButton.style.display = 'none';
          return;
        }
      }
    }
    
    statusIcon.style.background = '#ffc107';
    statusText.textContent = 'Ant USBStick2 수신기를 연결해주세요';
    if (connectButton) connectButton.style.display = 'inline-block';
    if (activateButton) activateButton.disabled = false;
  } catch (error) {
    console.error('[ANT+ USB 상태 확인 오류]', error);
    statusIcon.style.background = '#dc3545';
    statusText.textContent = '상태 확인 중 오류 발생';
    if (activateButton) activateButton.disabled = false;
  }
}

/**
 * 속도계 추가 모달 표시 (기존 함수 유지 - 페어링 화면용)
 */
async function showAddSpeedometerModal(autoActivate = true) {
  const modal = document.getElementById('addSpeedometerModal');
  if (modal) {
    modal.classList.remove('hidden');
  }
  
  // 디바이스 목록 초기화 및 표시
  const deviceList = document.getElementById('antDeviceList');
  if (deviceList) {
    deviceList.classList.remove('hidden'); // 목록 영역 표시
    if (autoActivate) {
      deviceList.innerHTML = '<div style="padding: 16px; text-align: center; color: #666;">USB 수신기 연결 중...</div>';
    } else {
      deviceList.innerHTML = '<div style="padding: 16px; text-align: center; color: #666;">디바이스 검색 버튼을 클릭하여 수신기를 검색하세요.</div>';
    }
  }
  
  // autoActivate가 true일 때만 자동으로 수신기 활성화 시도
  if (autoActivate) {
    // 모달을 열면서 바로 수신기 활성화 시도
    await activateANTReceiver();
    
    // 주기적으로 상태 확인 (5초마다)
    if (window.antUSBStatusInterval) {
      clearInterval(window.antUSBStatusInterval);
    }
    window.antUSBStatusInterval = setInterval(() => {
      checkANTUSBStatus();
    }, 5000);
  } else {
    // 페어링 모드에서는 주기적 상태 확인만 수행
    if (window.antUSBStatusInterval) {
      clearInterval(window.antUSBStatusInterval);
    }
    window.antUSBStatusInterval = setInterval(() => {
      checkANTUSBStatus();
    }, 5000);
  }
}

/**
 * ANT+ 수신기 활성화 (USB 수신기 연결)
 */
async function activateANTReceiver() {
  const refreshBtn = document.getElementById('btnRefreshUSBStatus');
  if(refreshBtn) refreshBtn.disabled = true;
  
  const listEl = document.getElementById('antDeviceList');
  if(listEl) {
    listEl.classList.remove('hidden');
    listEl.innerHTML = '<div style="padding:20px;text-align:center">USB 수신기 연결 중...</div>';
  }

  // USB가 없으면 연결 시도
  if (!window.antState.usbDevice) {
    try {
      // 사용자 액션(클릭) 내에서 실행되어야 함
      const device = await requestANTUSBDevice();
      await connectANTUSBStickWithDevice(Promise.resolve(device));
      if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:green;font-weight:bold">USB 수신기 연결 완료!</div>';
    } catch(e) {
      if(listEl) listEl.innerHTML = `<div style="color:red;padding:10px">USB 연결 실패: ${e.message}</div>`;
      if(refreshBtn) refreshBtn.disabled = false;
      return;
    }
  } else {
    // 이미 연결되어 있다면 스캔 모드 확실히 켜기
    await startContinuousScan();
    if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:green;font-weight:bold">USB 수신기 활성화 완료!</div>';
  }
  
  // USB 상태 업데이트
  await checkANTUSBStatus();
  
  // 수신기 활성화 버튼 상태 업데이트
  updateReceiverButtonStatus();
  
  if(refreshBtn) refreshBtn.disabled = false;
}

/**
 * 속도계 디바이스 검색 (USB 수신기가 이미 활성화되어 있어야 함)
 */
async function searchSpeedometerDevices() {
  const btn = document.getElementById('btnSearchANTDevices');
  if(btn) btn.disabled = true;
  
  const listEl = document.getElementById('antDeviceList');
  if(listEl) {
    listEl.classList.remove('hidden');
  }

  // USB 수신기가 연결되어 있는지 확인
  if (!window.antState.usbDevice || !window.antState.usbDevice.opened) {
    if(listEl) listEl.innerHTML = '<div style="color:red;padding:10px">USB 수신기를 먼저 활성화해주세요.<br><small>위의 "활성화" 버튼을 클릭하세요.</small></div>';
    if(btn) btn.disabled = false;
    return;
  }

  // 스캔 모드 확실히 켜기
  await startContinuousScan();

  if(listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:blue;font-weight:bold">속도계 센서 검색 중...<br>바퀴를 굴려주세요!</div>';
  window.antState.foundDevices = []; // 목록 초기화
  
  if(btn) btn.disabled = false;
}

/**
 * ANT+ 디바이스 검색 (기존 함수 - 호환성 유지)
 * @deprecated searchSpeedometerDevices() 사용 권장
 */
async function searchANTDevices() {
  return searchSpeedometerDevices();
}

/**
 * 사용자 제스처 컨텍스트에서 즉시 USB 디바이스 요청
 * 이 함수는 동기적으로 호출되어야 함
 */
/**
 * USB 장치 요청 (필터 완화)
 */
function requestANTUSBDevice() {
  // Tacx T2028(0x1008) 및 최신 스틱(0x1009) 모두 포함
  // 필터를 빈 배열로 주면 브라우저가 모든 USB 장치를 보여주므로 호환성이 가장 좋음
  return navigator.usb.requestDevice({ filters: [] });
}

/**
 * 요청된 USB 디바이스로 연결 설정
 */
/**
 * [수정됨] 요청된 USB 디바이스로 연결 설정
 */
/**
 * USB 연결 설정 (엔드포인트 탐색 강화)
 */
/**
 * [수정됨] USB 연결 및 즉시 수신 시작
 */
async function connectANTUSBStickWithDevice(devicePromise) {
  try {
    const device = await devicePromise;
    await device.open();
    await device.selectConfiguration(1);
    await device.claimInterface(0);

    const endpoints = device.configuration.interfaces[0].alternate.endpoints;
    
    // Tacx T2028 최적화: IN(Interrupt/Bulk), OUT(Bulk/Interrupt)
    let inEndpoint = endpoints.find(e => e.direction === 'in' && e.type === 'interrupt') 
                  || endpoints.find(e => e.direction === 'in' && e.type === 'bulk');
    let outEndpoint = endpoints.find(e => e.direction === 'out' && e.type === 'bulk')
                   || endpoints.find(e => e.direction === 'out' && e.type === 'interrupt');

    if (!inEndpoint || !outEndpoint) throw new Error('ANT+ 엔드포인트를 찾을 수 없습니다.');

    window.antState.usbDevice = device;
    window.antState.inEndpoint = inEndpoint.endpointNumber;
    window.antState.outEndpoint = outEndpoint.endpointNumber;
    
    console.log(`[ANT+] USB 연결 성공 (IN:${inEndpoint.endpointNumber} OUT:${outEndpoint.endpointNumber})`);
    
    // [핵심 변경] 명령 보내기 전에 '듣기'부터 시작 (응답 누락 방지)
    window.antState.isScanning = true; // 리스너 동작 허용
    startANTMessageListener(); 
    
    // 잠시 대기 후 스캔 모드 진입
    setTimeout(() => startContinuousScan(), 500);
    
    checkANTUSBStatus();
    return device;
  } catch (error) {
    console.error('[ANT+ 연결 실패]', error);
    if(typeof showToast === 'function') showToast('USB 연결 실패: ' + error.message);
    throw error;
  }
}

/**
 * ANT+ USB 스틱 연결 (Web USB API)
 * 이 함수는 requestANTUSBDevice()로 얻은 Promise를 사용합니다.
 */
async function connectANTUSBStick() {
  // 이미 연결된 디바이스가 있으면 재사용
  if (window.antState.usbDevice && window.antState.usbDevice.opened) {
    console.log('[ANT+ USB 스틱] 이미 연결된 디바이스 재사용');
    return window.antState.usbDevice;
  }
  
  // 사용자 제스처 컨텍스트에서 즉시 requestDevice 호출
  const devicePromise = requestANTUSBDevice();
  return await connectANTUSBStickWithDevice(devicePromise);
}

/**
 * ANT+ 초기화
 */
async function initializeANT() {
  // [중요] Reset(0x4A) 명령 제거 - 연결 끊김 방지
  // Reset은 startContinuousScan에서 처리하지 않음
  
  // 네트워크 키 설정 (ANT+ 공개 네트워크 키)
  const networkKey = [0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45];
  await sendANTMessage(0x46, [0x00, ...networkKey]); // Set Network Key
  await new Promise(resolve => setTimeout(resolve, 50));
  
  // 채널 주기 설정
  await sendANTMessage(0x60, [0x00, 0x00, 0x00]); // Set Channel Period (기본값)
  await new Promise(resolve => setTimeout(resolve, 50));
  
  console.log('[ANT+] 초기화 완료 (Reset 제외)');
}

/**
 * ANT+ 메시지 전송
 */
/**
 * [수정됨] ANT+ 메시지 전송 (Tacx 호환성 패치: 패딩 제거)
 */
/**
 * [수정됨] ANT+ 메시지 전송 (Tacx T2028 호환성: 64바이트 패딩 적용)
 * 짧은 패킷(5바이트 등)이 거부되는 문제를 해결하기 위해 0으로 채워서 보냅니다.
 */
async function sendANTMessage(messageId, data) {
  if (!window.antState.usbDevice) return;
  // 2026-11-22 직전 쓰기가 시간 초과(스틱이 쓰기를 받지 않음)였으면 복구가 끝날 때까지 쓰기를 쌓지 않는다.
  // macOS 로그에서 멈춘 스틱 OUT 엔드포인트에 요청이 3~6개씩 쌓인 뒤 스톨 → 'hardware connection lost' 로 이어진 것이 확인됨.
  if (window.__rrTxDeadAt && Date.now() - window.__rrTxDeadAt < 15000) return;
  
  const length = data.length + 1; // MsgID 포함 길이
  let checksum = 0xA4 ^ length ^ messageId;
  for (let b of data) checksum ^= b;
  
  // 실제 보낼 ANT+ 메시지
  const message = [0xA4, length, messageId, ...data, checksum];
  
  // [핵심 변경] Tacx T2028은 짧은 패킷을 싫어하므로 64바이트로 패딩
  // (USB 엔드포인트의 최대 패킷 크기에 맞춤)
  const paddedPacket = new Uint8Array(64); 
  paddedPacket.set(message, 0); // 앞부분에 메시지 복사, 나머지는 0
  
  try {
    // console.log('[TX]', Array.from(message).map(b=>b.toString(16).padStart(2,'0')).join(' '));
    // 2026-11-22 USB 쓰기가 에러 없이 멈추면(스틱·허브 정지) 초기화 잠금이 영구히 남아 모든 복구가 막힌다 → 3초 제한
    await Promise.race([
      window.antState.usbDevice.transferOut(window.antState.outEndpoint, paddedPacket),
      new Promise((_, rej) => setTimeout(() => rej(new Error('TX_TIMEOUT')), 3000))
    ]);
    window.__rrTxTimeoutN = 0;
  } catch (e) {
    console.warn('[ANT+] 전송 실패:', e);
    if (e && e.message === 'TX_TIMEOUT') {
      // 쓰기가 연속 2회 멈추면 스틱 정지로 확정 → 즉시 USB 리셋 복구(워치독 사다리를 기다리지 않음)
      window.__rrTxTimeoutN = (window.__rrTxTimeoutN || 0) + 1;
      rrBB('tx-timeout', '연속 ' + window.__rrTxTimeoutN + '회 (메시지 0x' + messageId.toString(16) + ')');
      if (window.__rrTxTimeoutN >= 2) {
        window.__rrTxDeadAt = Date.now();
        window.__rrWedge = true;
        window.__rrTxTimeoutN = 0;
        const a = window.antState;
        a.isScanning = false; a.isScanningActive = false; window.antMessageListenerActive = false;
        rrScheduleUsbRecovery();
      }
    }
  }
}

/**
 * ANT+ 체크섬 계산
 */
function calculateChecksum(data) {
  let checksum = 0;
  for (let byte of data) {
    checksum ^= byte;
  }
  return checksum;
}

/**
 * ANT+ 메시지 수신
 */
async function receiveANTMessage() {
  if (!window.antState.usbDevice || !window.antState.inEndpoint) {
    throw new Error('ANT+ USB 스틱이 연결되어 있지 않습니다.');
  }
  
  try {
    const result = await window.antState.usbDevice.transferIn(window.antState.inEndpoint, 8);
    const data = new Uint8Array(result.data.buffer);
    
    // 버퍼에 데이터 추가
    window.antState.messageBuffer.push(...Array.from(data));
    
    // 동기화 바이트(0xA4) 찾기
    let syncIndex = -1;
    for (let i = 0; i < window.antState.messageBuffer.length; i++) {
      if (window.antState.messageBuffer[i] === 0xA4) {
        syncIndex = i;
        break;
      }
    }
    
    // 동기화 바이트가 없으면 버퍼 초기화
    if (syncIndex === -1) {
      // 버퍼가 너무 크면 초기화 (동기화 바이트를 찾지 못한 경우)
      if (window.antState.messageBuffer.length > 64) {
        window.antState.messageBuffer = [];
      }
      return null;
    }
    
    // 동기화 바이트 이전 데이터 제거
    if (syncIndex > 0) {
      // 동기화 바이트 이전의 잘못된 데이터 제거
      rrAntLog(`[ANT+] 동기화 바이트 이전 ${syncIndex}바이트 제거`);
      window.antState.messageBuffer = window.antState.messageBuffer.slice(syncIndex);
    }
    
    // 최소 메시지 길이 확인 (Sync + Length + MessageID + Checksum = 4바이트)
    if (window.antState.messageBuffer.length < 4) {
      return null; // 더 많은 데이터 필요
    }
    
    // 동기화 바이트 확인 (버퍼의 첫 번째 바이트가 0xA4여야 함)
    if (window.antState.messageBuffer[0] !== 0xA4) {
      console.warn('[ANT+] 동기화 바이트 오류:', '0x' + window.antState.messageBuffer[0].toString(16).toUpperCase());
      window.antState.messageBuffer = [];
      return null;
    }
    
    const length = window.antState.messageBuffer[1];
    
    // Length 필드 유효성 검사
    // 일반적으로 1-8 사이지만, 일부 확장 메시지는 더 클 수 있음
    // 9 이상이면 버퍼에 여러 메시지가 섞여있을 가능성이 높음
    if (length < 1) {
      console.warn('[ANT+] 잘못된 Length 필드:', length, '버퍼 초기화');
      window.antState.messageBuffer = [];
      return null;
    }
    
    // Length가 8보다 크면 버퍼에 문제가 있을 수 있음
    // 하지만 일부 특수 메시지는 더 클 수 있으므로, 최대 길이를 더 크게 설정
    if (length > 16) {
      console.warn('[ANT+] 비정상적으로 큰 Length 필드:', length, '버퍼 초기화');
      window.antState.messageBuffer = [];
      return null;
    }
    
    // Length가 9 이상이면 로그만 출력하고 계속 진행 (확장 메시지일 수 있음)
    if (length > 8) {
      rrAntLog('[ANT+] 확장 메시지 감지 (Length > 8):', length);
    }
    
    // 메시지 전체 길이 확인 (Sync + Length + MessageID + Data + Checksum)
    // Length는 MessageID(1바이트) + Data 바이트 수를 나타냄
    // 따라서 전체 길이 = Sync(1) + Length(1) + Length바이트 + Checksum(1) = 2 + length + 1
    const totalLength = 2 + length + 1;
    
    // 메시지가 완전히 수신되지 않았으면 대기
    if (window.antState.messageBuffer.length < totalLength) {
      return null; // 더 많은 데이터 필요
    }
    
    // 메시지 추출
    const messageBytes = window.antState.messageBuffer.slice(0, totalLength);
    window.antState.messageBuffer = window.antState.messageBuffer.slice(totalLength);
    
    // 메시지 파싱
    // ANT+ 메시지 구조: [Sync(0xA4), Length, MessageID, Data..., Checksum]
    // Length 필드는 MessageID(1바이트) + Data 바이트 수를 나타냄
    // 예: Length=3이면 MessageID(1) + Data(2) = 3바이트
    const messageId = messageBytes[2];
    const dataLength = length - 1; // Length에서 MessageID(1바이트) 제외
    const messageData = messageBytes.slice(3, 3 + dataLength);
    const checksum = messageBytes[2 + length]; // Sync(1) + Length(1) + MessageID(1) + Data(length-1) = 2 + length
    
    // 디버깅: 원시 메시지 로그 (중요한 메시지만)
    if (messageId === 0x51 || messageId === 0x4E || messageId === 0x43) {
      rrAntLog('[ANT+] 메시지 파싱:', {
        messageId: '0x' + messageId.toString(16).toUpperCase(),
        length: length,
        dataLength: dataLength,
        rawMessage: Array.from(messageBytes).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
        parsedData: Array.from(messageData).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' ')
      });
    }
    
    // 디버깅: 특정 메시지 타입에 대한 상세 로그
    const isImportantMessage = messageId === 0x43 || messageId === 0x4E || messageId === 0x4D || 
                                messageId === 0x51 || messageId === 0x46 || messageId === 0x47 || 
                                messageId === 0xAE;
    
    // 체크섬 검증 (MessageID부터 Data까지)
    const calculatedChecksum = calculateChecksum([messageId, ...messageData]);
    if (checksum !== calculatedChecksum) {
      // 디버깅 정보
      const debugInfo = {
        messageId: '0x' + messageId.toString(16).toUpperCase(),
        received: '0x' + checksum.toString(16).toUpperCase(),
        calculated: '0x' + calculatedChecksum.toString(16).toUpperCase(),
        dataLength: messageData.length,
        length: length,
        rawMessage: Array.from(messageBytes).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
        parsedData: Array.from(messageData).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' ')
      };
      
      // 중요한 메시지들은 체크섬 오류가 있어도 처리
      if (messageId === 0x51) {
        // Channel ID Response는 매우 중요하므로 체크섬 오류가 있어도 처리
        rrAntLog('[ANT+] Channel ID Response (체크섬 오류 무시)', debugInfo);
        return { messageId, data: messageData };
      }
      
      if (messageId === 0x43 || messageId === 0x4E || messageId === 0x4D || 
          messageId === 0x46 || messageId === 0x47) {
        // Channel Event, Broadcast Data, Acknowledged Data, 
        // Burst Data, Extended Broadcast Data는 처리
        rrAntLog('[ANT+] 중요 메시지 (체크섬 오류 무시)', debugInfo);
        return { messageId, data: messageData };
      }
      
      // 0xAE (Capabilities) 메시지는 체크섬 오류가 있어도 처리하되 로그는 최소화
      if (messageId === 0xAE) {
        // Capabilities 메시지는 너무 자주 오므로 로그 최소화
        if (!window.antState.lastCapabilitiesLog || Date.now() - window.antState.lastCapabilitiesLog > 5000) {
          rrAntLog('[ANT+] Capabilities 메시지 (체크섬 오류 무시)', debugInfo);
          window.antState.lastCapabilitiesLog = Date.now();
        }
        return { messageId, data: messageData };
      }
      
      // 체크섬 오류가 발생한 경우 경고만 표시하고 무시
      if (isImportantMessage) {
        console.warn('[ANT+] 체크섬 오류 (메시지 무시)', debugInfo);
      }
      return null;
    }
    
    return { messageId, data: messageData };
  } catch (error) {
    // USB 전송 오류 시 버퍼 초기화
    if (error.name === 'NetworkError' || error.name === 'NotFoundError') {
      window.antState.messageBuffer = [];
    }
    throw error;
  }
}

/**
 * ANT+ 디바이스 스캔
 */
/**
 * [수정됨] ANT+ 디바이스 스캔 (Continuous Scanning Mode 적용)
 * 상용 표준 방식으로 변경: 채널 0번을 '연속 스캔 모드'로 열어 모든 패킷을 수신합니다.
 */
async function scanANTDevices() {
  if (!window.antState.usbDevice) {
    throw new Error('ANT+ USB 스틱이 연결되어 있지 않습니다.');
  }
  
  rrAntLog('[ANT+ 스캔] Continuous Scanning Mode 진입 시작...');
  
  // 기존 검색 결과 초기화
  window.antState.foundDevices = [];
  window.antState.isScanning = true;
  window.antState.broadcastDevices = window.antState.broadcastDevices || new Map();
  window.antState.broadcastDevices.clear();
  
  // 스캔은 항상 0번 채널 사용
  const channelNumber = 0;
  window.antState.scanChannel = channelNumber;
  
  try {
    // 1. ANT+ 리셋
    await sendANTMessage(0x4A, [0x00]); 
    await new Promise(r => setTimeout(r, 500)); // 리셋 대기 필수
    
    // 2. 네트워크 키 설정 (공개 키)
    const networkKey = [0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45];
    await sendANTMessage(0x46, [0x00, ...networkKey]);
    await new Promise(r => setTimeout(r, 100));

    // 3. 채널 할당 (중요: 0x00 = 일반 양방향 수신 모드로 할당)
    // *기존 코드의 0x20(Background) 대신 0x00 사용*
    await sendANTMessage(0x42, [channelNumber, 0x00]); 
    await new Promise(r => setTimeout(r, 100));

    // 4. 채널 ID 설정 (Wildcard: 0, 0, 0 -> 모든 디바이스 수신)
    await sendANTMessage(0x51, [channelNumber, 0x00, 0x00, 0x00, 0x00, 0x00]);
    await new Promise(r => setTimeout(r, 100));

    rrAntLog('[ANT+ 스캔] LibConfig 설정 (Device ID 포함 요청)');
    await sendANTMessage(0x6E, [0x00, 0xE0]); // Channel 0, Enable ID, RSSI, Timestamp
    await new Promise(r => setTimeout(r, 100));
    
    // 5. RF 주파수 설정 (57 = 2457MHz)
    await sendANTMessage(0x45, [channelNumber, 57]);
    await new Promise(r => setTimeout(r, 100));

    // 6. [핵심] Open Rx Scan Mode (0x5B)
    // 이 명령어가 '채널 열기(0x4B)'를 대체하며, 스틱을 '고성능 스캔 모드'로 만듭니다.
    // 데이터 패킷 1: [0x00] (채널 0번을 스캔 모드로)
    // 주의: 일부 구형 스틱은 0x4B를 써야하지만, 다중 연결을 위해선 0x5B가 필수입니다.
    rrAntLog('[ANT+ 스캔] Open Rx Scan Mode (0x5B) 명령 전송');
    // 메시지 구조: [Sync, Len, 0x5B, ChannelNum, Sync]
    await sendANTMessage(0x5B, [0x00]); 
    await new Promise(r => setTimeout(r, 100));
    
    rrAntLog('[ANT+ 스캔] 메시지 리스너 시작');
    startANTMessageListener();

    // 7. 검색 루프 (30초)
    // Rx Scan Mode에서는 별도의 요청 없이도 브로드캐스트 패킷이 쏟아져 들어옵니다.
    for (let i = 0; i < 30; i++) {
      if (!window.antState.isScanning) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (i % 5 === 0) rrAntLog(`[ANT+ 스캔] 진행 중... ${i}/30초`);
    }

  } catch (error) {
    console.error('[ANT+ 스캔] 오류:', error);
    throw error;
  } finally {
    // 스캔 종료 시 채널 닫기 대신 리셋 권장 (Rx Scan Mode는 닫기가 잘 안될 수 있음)
    // 하지만 여기서는 채널 닫기 시도
    if (window.antState.isScanning) {
        await sendANTMessage(0x4C, [channelNumber]); 
    }
    window.antState.isScanning = false;
  }
  
  return window.antState.foundDevices;
}

/**
 * ANT+ 메시지 리스너 시작
 */
/**
 * 메시지 수신 루프 (고속 데이터 처리용 개선)
 */
/**
 * [수정됨] 메시지 수신부 (Raw 데이터 디버깅 추가)
 */
async function startANTMessageListener(chainToken) {
  // 2026-11-10: 수신 체인은 항상 1개(새로 시작하면 이전 체인은 진행 중인 읽기 한 번만 처리하고 종료)
  if (chainToken === undefined) chainToken = window.__rrRxChain = (window.__rrRxChain || 0) + 1;
  else if (chainToken !== window.__rrRxChain) return;
  if (!window.antState.usbDevice || !window.antState.isScanning) { window.antMessageListenerActive = false; return; }
  let rxErr = false;

  try {
    // 64바이트 읽기 시도
    const result = await window.antState.usbDevice.transferIn(window.antState.inEndpoint, 64);
    window.antState.lastRxLoopAt = Date.now();
    // 2026-11-22 WebUSB 는 IN 전송의 엔드포인트 스톨/오버런을 예외가 아니라 result.status('stall'/'babble')로 알린다.
    // 예전 코드는 이 값을 보지 않아, 스톨이 나면 데이터 없이 즉시 재읽기만 반복(clearHalt 없음 → 영구 무수신, 오류도 없어 복구 미작동)했다.
    if (result.status && result.status !== 'ok') {
      const se = new Error('USB 읽기 상태 ' + result.status); se.name = 'RxStatusError'; se.status = result.status; throw se;
    }
    window.__rrNetErrN = 0; // 읽기 성공 → 연속 USB 오류 카운터 초기화
    window.__rrOtherErrN = 0;
    window.__rrBadN = 0;
    
    if (result.data && result.data.byteLength > 0) {
      const data = new Uint8Array(result.data.buffer);
      { const g = window.antState.lastRxDataAt ? window.antState.lastRxLoopAt - window.antState.lastRxDataAt : 0; if (g >= 3000) rrBB('rx-gap', Math.round(g / 100) / 10 + '초 만에 수신 재개'); }
      window.antState.lastRxDataAt = window.antState.lastRxLoopAt;
      
      // [디버깅용] 들어오는 모든 데이터를 콘솔에 출력(진단 켰을 때만 문자열 생성 — 패킷마다 만들면 장시간 경기에서 CPU·메모리 낭비)
      if (rrAntVerbose()) rrAntLog('[RX Raw]', Array.from(data).map(b => b.toString(16).padStart(2,'0').toUpperCase()).join(' '));
      
      // 현재 화면 확인 (Race 모드와 Training 모드 분리)
      const currentScreen = document.querySelector('.screen.active');
      // 2026-11-22 경기가 진행·일시정지 중이면 활성 화면이 잠시 다른 화면(프로필·결과·팝업 화면 등)이어도 수신 데이터를 버리지 않는다
      // (예전엔 활성 화면이 레이스 화면이 아니면 모든 패킷을 무시해 전 트랙이 5초 뒤 동시에 '끊김'으로 보였다)
      const __rsNow = window.rollerRaceState && window.rollerRaceState.raceState;
      const __raceLive = __rsNow === 'running' || __rsNow === 'paused';
      const isRaceScreen = (currentScreen && currentScreen.id === 'rollerRaceDashboardScreen') ||
        (__raceLive && !(currentScreen && currentScreen.id === 'indoorTrainingDashboardScreen'));
      const isTrainingScreen = currentScreen && currentScreen.id === 'indoorTrainingDashboardScreen';
      
      // Training 화면일 때는 Training의 processBuffer 사용 (Race와 독립적으로 구동)
      if (isTrainingScreen && typeof window.processBuffer === 'function') {
        rrAntLog('[Training] window.processBuffer 함수 호출, data.length=', data.length);
        try {
          window.processBuffer(data);
        } catch (e) {
          console.error('[Training] window.processBuffer 함수 호출 에러:', e);
        }
        // Training 모드에서는 Race 처리를 하지 않고 바로 다음 읽기
        if (window.antState.isScanning) Promise.resolve().then(() => startANTMessageListener(chainToken));
        else window.antMessageListenerActive = false;
        return;
      }
      
      // Race 화면일 때는 Race의 processMasterBuffer 사용
      if (isRaceScreen) {
        rrAntLog('[Race] startANTMessageListener: 함수 확인 시작');
        rrAntLog('[Race] typeof processBuffer:', typeof processBuffer);
        rrAntLog('[Race] typeof processIncomingData:', typeof processIncomingData);
        rrAntLog('[Race] typeof processMasterBuffer:', typeof processMasterBuffer);
        rrAntLog('[Race] typeof window.processBuffer:', typeof window.processBuffer);
        rrAntLog('[Race] typeof window.processMasterBuffer:', typeof window.processMasterBuffer);
        
        // processMasterBuffer를 우선적으로 호출 (routeANTMessage를 직접 호출)
        if (typeof processMasterBuffer === 'function') {
          rrAntLog('[Race] processMasterBuffer 함수 호출 시도, data.length=', data.length);
          try {
            processMasterBuffer(data);
            rrAntLog('[Race] processMasterBuffer 함수 호출 완료');
          } catch (e) {
            console.error('[Race] processMasterBuffer 함수 호출 에러:', e);
          }
        } else if (typeof processBuffer === 'function') {
          rrAntLog('[Race] processBuffer 함수 호출 시도, data.length=', data.length);
          try {
            processBuffer(data);
            rrAntLog('[Race] processBuffer 함수 호출 완료');
          } catch (e) {
            console.error('[Race] processBuffer 함수 호출 에러:', e);
          }
        } else if (typeof processIncomingData === 'function') {
          rrAntLog('[Race] processIncomingData 함수 호출 시도');
          try {
            processIncomingData(data);
          } catch (e) {
            console.error('[Race] processIncomingData 함수 호출 에러:', e);
          }
        } else if (typeof window.processMasterBuffer === 'function') {
          rrAntLog('[Race] window.processMasterBuffer 함수 호출 시도');
          window.processMasterBuffer(data);
        } else {
          console.error('[Race] processBuffer, processIncomingData, processMasterBuffer 함수를 모두 찾을 수 없습니다!');
          // 직접 패킷 처리 시도
          rrAntLog('[Race] 직접 패킷 처리 시도');
          if (data.length >= 4 && data[0] === 0xA4) {
            const msgId = data[2];
            if (msgId === 0x4E) {
              const payload = data.slice(3, data.length - 1);
              rrAntLog('[Race] 직접 handleBroadcastData 호출 시도, payload.length=', payload.length);
              if (typeof handleBroadcastData === 'function') {
                handleBroadcastData(payload);
              } else {
                console.error('[Race] handleBroadcastData 함수도 찾을 수 없습니다!');
              }
            }
          }
        }
      }
      
      // window.antDevice.onMessage도 호출 (이중 처리 방지를 위해 조건부)
      if (window.antDevice && typeof window.antDevice.onMessage === 'function') {
        // processMasterBuffer가 이미 처리하므로 여기서는 호출하지 않음
        // 대신 processMasterBuffer 내부에서 routeANTMessage가 호출됨
      }
    }
  } catch (error) {
    // 2026-11-22 이미 새 수신 체인으로 교체된(낡은) 체인의 오류는 전역 상태를 건드리지 않고 조용히 종료
    if (chainToken !== window.__rrRxChain) return;
    // 타임아웃이나 장치 분리 에러가 아니면 로그 출력
    if (error.name === 'RxStatusError') {
      // 스톨은 clearHalt 로 풀고 짧게 쉬며 재시도, 30회(약 3초) 연속이면 스틱이 멈춘 것으로 보고 USB 재오픈 복구로 넘긴다
      window.__rrBadN = (window.__rrBadN || 0) + 1;
      if (window.__rrBadN <= 2 || window.__rrBadN % 10 === 0) rrBB('rx-' + error.status, '연속 ' + window.__rrBadN + '회');
      if (error.status === 'stall') { try { await window.antState.usbDevice.clearHalt('in', window.antState.inEndpoint); } catch (eHalt) {} }
      if (window.__rrBadN >= 30) {
        window.__rrBadN = 0;
        console.error('[ANT+] USB 읽기 ' + error.status + ' 지속 → USB 복구로 전환');
        window.antState.isScanning = false;
        window.antState.isScanningActive = false;
        window.antMessageListenerActive = false;
        updateANTUSBStatusUI('error', 'USB 읽기 오류 — 자동 복구 시도 중', null);
        rrScheduleUsbRecovery();
        return;
      }
      window.__rrRxRetryMs = 100;
    } else if (error.name !== 'NetworkError' && error.name !== 'NotFoundError') {
        // 알 수 없는 오류(InvalidStateError 등)가 계속되거나 스틱이 닫혔으면 영구 무수신이 되므로 USB 복구로 넘긴다
        window.__rrOtherErrN = (window.__rrOtherErrN || 0) + 1;
        const closed = !window.antState.usbDevice || !window.antState.usbDevice.opened;
        if (closed || window.__rrOtherErrN >= 20) {
          console.error('[ANT+] 수신 오류 지속 → USB 복구로 전환', error && error.name); rrBB('rx-other-err', (error && error.name) + ' ' + (error && error.message));
          window.__rrOtherErrN = 0;
          window.antState.isScanning = false;
          window.antState.isScanningActive = false;
          window.antMessageListenerActive = false;
          updateANTUSBStatusUI('error', 'USB 수신 오류 — 자동 복구 시도 중', null);
          rrScheduleUsbRecovery();
          return;
        }
    } else if (error.name === 'NetworkError' && window.antState.usbDevice && window.antState.usbDevice.opened &&
               (window.__rrNetErrN = (window.__rrNetErrN || 0) + 1) <= 40) {
        // 2026-11-22 NetworkError 는 스틱이 뽑힌 경우만이 아니라 USB 일시 전송 오류(스톨·절전 복귀)도 포함한다.
        // 예전에는 이 한 번으로 수신 루프를 영구 종료해 모든 속도계가 5초 뒤 동시에 '끊김'이 됐다 → 스톨 해제 후 재시도(최대 약 6초)
        try { await window.antState.usbDevice.clearHalt('in', window.antState.inEndpoint); } catch (eHalt) {}
        if (window.__rrNetErrN === 1) { console.warn('[ANT+] USB 전송 오류 — 복구 재시도 중'); rrBB('rx-neterr', error && error.message); }
        rxErr = true;
        window.__rrRxRetryMs = 150;
    } else {
        console.error('[ANT+] USB 끊김 감지', error && error.name); rrBB('usb-lost', (error && error.name) + ' ' + (error && error.message));
        window.antState.isScanning = false;
        // 다시 꽂았을 때 스캔 모드를 처음부터 다시 설정하도록 상태 정리(예전에는 '이미 스캔 중'으로 남아 재설정이 생략돼 센서가 안 들어옴)
        window.antState.isScanningActive = false;
        window.antMessageListenerActive = false;
        updateANTUSBStatusUI('error', 'USB 연결 끊김 — 자동 복구 시도 중', null);
        rrScheduleUsbRecovery();
        return;
    }
    rxErr = true;
  }
  
  // 끊기지 않고 계속 대기 — 정상: 바로 다음 읽기(마이크로태스크, 탭이 가려져도 타이머 지연 없음) / 오류: 30ms 쉬고(연속 오류 시 CPU 과열 방지)
  if (window.antState.isScanning) {
     if (rxErr) { const ms = window.__rrRxRetryMs || 30; window.__rrRxRetryMs = 0; setTimeout(() => startANTMessageListener(chainToken), ms); }
     else Promise.resolve().then(() => startANTMessageListener(chainToken));
  } else {
     window.antMessageListenerActive = false;
  }
}


/**
 * 2026-11-22 USB 수신기 자동 복구: 수신 루프가 USB 오류로 멈춘 뒤 3초마다(최대 10분) 스틱을 닫았다 다시 열고
 * ANT+ 초기화·연속 스캔·수신 루프를 되살린다(스틱을 뽑았다 꽂거나 절전에서 복귀해도 경기 중 사람이 만지지 않게).
 * 사용자가 수신기를 직접 해제(usbDevice=null)하면 중단.
 */
function rrScheduleUsbRecovery() {
  if (window.__rrUsbRecoverTimer) return;
  const t0 = Date.now();
  let busy = false;
  rrBB('usb-recovery-start', '');
  window.__rrUsbRecoverTimer = setInterval(async () => {
    if (busy) return;
    const a = window.antState;
    const __rs = window.rollerRaceState && window.rollerRaceState.raceState;
    const __live = __rs === 'running' || __rs === 'paused';
    if (!a || !a.usbDevice || (!__live && Date.now() - t0 > 600000) || (a.isScanning && Date.now() - (a.lastRxDataAt || 0) < 5000)) {
      clearInterval(window.__rrUsbRecoverTimer); window.__rrUsbRecoverTimer = null; return;
    }
    busy = true;
    try {
      let dev = a.usbDevice;
      if (navigator.usb && typeof navigator.usb.getDevices === 'function') {
        const list = await navigator.usb.getDevices();
        const same = list.find(d => d.vendorId === dev.vendorId && d.productId === dev.productId);
        if (!same) { busy = false; return; } // 아직 뽑혀 있음 — 다시 꽂을 때까지 대기
        dev = same;
      }
      // 멈춘 스틱은 close 가 끝나지 않을 수 있어 제한 시간을 둔다. 정지(wedge)가 확인된 경우 USB 포트 리셋(reset)으로 스틱을 깨운다.
      if (window.__rrWedge && dev.opened) {
        try { await rrWithTimeout(dev.reset(), 5000, 'USB reset'); rrBB('usb-reset', '정지 복구용 USB 리셋'); } catch (eR) { rrBB('usb-reset-fail', eR && eR.message); }
      }
      try { if (dev.opened) await rrWithTimeout(dev.close(), 4000, 'USB close'); } catch (eC) { rrBB('usb-close-fail', eC && eC.message); }
      window.__rrTxDeadAt = 0;
      const ok = await rrWithTimeout(autoConnectANTUSBStick(dev), 12000, 'USB 열기');
      if (ok) {
        window.__rrWedge = false;
        window.__rrNetErrN = 0;
        a.isScanningActive = false;
        window.antMessageListenerActive = false;
        a.isScanning = true;
        startANTMessageListener();
        window.antMessageListenerActive = true;
        window.__rrAllowReset = true; // USB 재오픈 직후의 전체 초기화(Reset)는 여기서만 허용
        try { if (typeof startContinuousScan === 'function') await startContinuousScan(); } finally { window.__rrAllowReset = false; }
        console.warn('[ANT+] USB 수신기 자동 복구 완료'); rrBB('usb-recovery-done', '');
        clearInterval(window.__rrUsbRecoverTimer); window.__rrUsbRecoverTimer = null;
      }
    } catch (e) {
      rrWarnThrottled('usbrec', '[ANT+] USB 자동 복구 재시도:', e);
      rrBB('usb-recovery-retry', (e && e.name) + ' ' + (e && e.message));
    }
    busy = false;
  }, 3000);
}

/**
 * 2026-11-10 수신기 워치독(3~4시간 연속 경기 대비): 수신기가 열려 있고 최근 2분 안에 센서 신호가 있었는데
 * 15초 동안 ANT+ 데이터가 전혀 안 들어오면(USB 읽기 멈춤·스틱 스캔 모드 해제 등) 스캔 모드를 다시 설정하고 수신 루프를 새로 시작.
 * 45초에 한 번까지만 시도.
 */
/** 수신 통계 스냅샷 문자열(카운터는 초기화) — 4E=전체 브로드캐스트, spd=속도계 형식, short=확장정보 없음, other=기타 메시지 ID별 개수 */
function rrStatSnap() {
  const st = window.__rrMsgStat; if (!st) return 'no-stat';
  const o = Object.keys(st.other).map(function (k) { return (isNaN(k) ? k : '0x' + Number(k).toString(16)) + '×' + st.other[k]; }).join(' ');
  const txt = '4E=' + st.n + ' spd=' + st.spd + ' short=' + st.shortN + (o ? ' other[' + o + ']' : '');
  window.__rrMsgStat = { n: 0, spd: 0, shortN: 0, other: {} };
  return txt;
}
setInterval(function () {
  const rs = window.rollerRaceState && window.rollerRaceState.raceState;
  if (rs === 'running' || rs === 'paused') rrBB('health/min', rrStatSnap());
}, 60000);

function rrReceiverWatchdog() {
  try {
    const a = window.antState;
    if (!a || !a.usbDevice || a.isInitializing || window.__rrRearmBusy) return;
    const now = Date.now();
    const rs = window.rollerRaceState && window.rollerRaceState.raceState;
    const live = rs === 'running' || rs === 'paused';
    const sps = (window.rollerRaceState && window.rollerRaceState.speedometers) || [];
    const regs = sps.filter(s => s && s.deviceId);
    const lastSensor = regs.reduce((m, s) => Math.max(m, s.lastPacketTime || 0), 0);
    const lastRx = a.lastRxDataAt || 0;
    // 멈춤 판정: (1) USB 로 아무 바이트도 15초 이상 안 옴(센서 신호가 최근 2분 안에 있었을 때), 또는
    //            (2) 경기 중 등록된 모든 속도계 패킷이 12초 이상 없음(USB 에는 다른 바이트가 들어와도 센서만 사라진 경우 포함)
    const usbStall = a.usbDevice.opened && lastRx && now - lastRx >= 15000 && lastSensor && now - lastSensor < 120000;
    const sensorStall = live && regs.length > 0 && lastSensor && now - lastSensor >= 12000;
    const W = window.__rrWd || (window.__rrWd = { t0: 0, r1: 0, r2: 0, r3: 0 });
    if (!usbStall && !sensorStall) { W.t0 = 0; return; }
    if (!W.t0) { W.t0 = now; W.r1 = W.r2 = W.r3 = 0; }
    const age = now - W.t0;
    if (!a.usbDevice.opened) { rrScheduleUsbRecovery(); return; }
    // 복구 사다리 — 경기 중에는 Reset(0x4A) 을 쓰지 않는다(모든 트랙이 동시에 끊기므로). 단계는 시간이 지날수록 강해지며 무기한 반복(백오프).
    //  1단계(즉시): 수신 루프 재시작 + Rx 스캔 모드 재명령
    //  2단계(20초~): Reset 없이 스캔 모드 전체 재설정
    //  3단계(50초~, 5분에 1회): USB 닫았다 다시 열기(rrScheduleUsbRecovery)
    if (!W.r1) {
      W.r1 = now;
      console.warn('[ANT+] 수신 멈춤 감지 → 1단계 복구(수신 루프 재시작·스캔 재명령)'); rrBB('wd-stage1', (usbStall ? 'USB 무수신 ' : '센서만 무수신 ') + rrStatSnap() + ' buf=' + (typeof masterRxBuffer !== 'undefined' ? masterRxBuffer.length : '?') + ' scr=' + ((document.querySelector('.screen.active') || {}).id || '?'));
      try { masterRxBuffer = new Uint8Array(0); packetBuffer = new Uint8Array(0); } catch (eBuf) {} // 파서 동기 틀어짐 가능성 제거
      a.isScanning = true; window.antMessageListenerActive = true;
      startANTMessageListener();
      sendANTMessage(0x5B, [0x00]).catch(function () {});
      return;
    }
    if (age >= 20000 && now - W.r2 >= 60000) {
      W.r2 = now;
      console.warn('[ANT+] 수신 멈춤 지속(' + Math.round(age / 1000) + '초) → 2단계 복구(Reset 없이 스캔 모드 재설정)');
      rrBB('wd-stage2', (usbStall ? 'USB 무수신 ' : '센서만 무수신 ') + rrStatSnap());
      rrRearmScanNoReset();
      return;
    }
    if (age >= 50000 && now - W.r3 >= 300000) {
      W.r3 = now;
      // 3단계는 '스틱이 응답하지 않을 때만' USB 재오픈(전 트랙이 몇 초간 동시에 끊김). 스틱이 응답하면 센서가 조용한 것(라이더 정지·센서 절전)이므로 Reset 없이 재설정만.
      rrProbeStick(1500).then(function (alive) {
        if (alive) {
          // 스틱은 응답하는데 센서가 계속 안 들어온다 = 스틱 내부 스캔 상태가 틀어진 것. 이미 모든 속도계가 조용하므로 Reset 으로 잃을 것이 없다 → Reset 재초기화
          rrBB('wd-stage3-reset', '스틱 응답·센서 무수신 지속 → USB 유지한 채 Reset 재초기화 ' + rrStatSnap());
          a.isScanningActive = false;
          window.__rrAllowReset = true;
          Promise.resolve(startContinuousScan()).catch(function () {}).then(function () { window.__rrAllowReset = false; });
          return;
        }
        console.warn('[ANT+] 수신 멈춤 지속(' + Math.round(age / 1000) + '초) + 스틱 무응답 → 3단계 복구(USB 재오픈)');
        rrBB('wd-stage3', '스틱 무응답 → USB 재오픈');
        a.isScanning = false; a.isScanningActive = false; window.antMessageListenerActive = false;
        rrScheduleUsbRecovery();
      });
    }
  } catch (e) { rrWarnThrottled('rxwd', '[ANT+] 수신기 워치독 오류:', e); }
}
setInterval(rrReceiverWatchdog, 3000);

/**
 * 2026-11-22 화면 꺼짐·절전·창 가림 뒤 다시 보이거나 네트워크가 돌아오면 즉시 점검: 백그라운드에서는 브라우저가 타이머를 늦춰
 * (워치독 3초 → 수십 초) 복구가 늦고, 절전에서 깨면 USB 스틱이 멈춘 채일 수 있다. 수신이 5초 넘게 끊겨 있으면 기다리지 않고 USB 재오픈 복구로 직행.
 */
function rrCheckAfterResume(why) {
  try {
    const a = window.antState;
    if (!a || !a.usbDevice) return;
    const now = Date.now();
    if (a.lastRxDataAt && now - a.lastRxDataAt < 5000) return;
    const rs = window.rollerRaceState && window.rollerRaceState.raceState;
    if (!(rs === 'running' || rs === 'paused') && !(a.lastRxDataAt && now - a.lastRxDataAt < 120000)) return;
    rrBB('resume-check', why + ' · 수신 ' + Math.round((now - (a.lastRxDataAt || now)) / 1000) + '초 공백');
    // 스틱이 응답하면(센서만 조용) USB 를 닫지 않는다 — 창 전환·화면 복귀마다 전 트랙이 끊기는 것을 방지
    rrProbeStick(1500).then(function (alive) {
      if (alive) { rrBB('resume-alive', '스틱 응답함 → 재오픈 생략'); if (now - (a.lastRxDataAt || 0) >= 15000) rrRearmScanNoReset(); return; }
      console.warn('[ANT+] ' + why + ' 후 스틱 무응답 → 즉시 USB 복구');
      rrBB('resume-recover', why);
      a.isScanning = false; a.isScanningActive = false; window.antMessageListenerActive = false;
      rrScheduleUsbRecovery();
    });
  } catch (e) {}
}
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') setTimeout(function () { rrCheckAfterResume('화면 복귀'); }, 1500); });
window.addEventListener('focus', function () { setTimeout(function () { rrCheckAfterResume('창 포커스'); }, 1500); });
window.addEventListener('online', function () { setTimeout(function () { rrCheckAfterResume('네트워크 복구'); }, 1500); });

/** 2026-11-22 USB 스틱이 뽑히거나 재열거되면 오류를 기다리지 않고 즉시 복구 예약(경기 중 사람이 만지지 않게) */
try {
  if (navigator.usb && navigator.usb.addEventListener) {
    navigator.usb.addEventListener('disconnect', function (ev) {
      const a = window.antState; if (!a || !a.usbDevice) return;
      if (ev.device && (ev.device === a.usbDevice || (ev.device.vendorId === a.usbDevice.vendorId && ev.device.productId === a.usbDevice.productId))) {
        console.warn('[ANT+] USB 분리 이벤트 → 복구 대기'); rrBB('usb-disconnect-event', '');
        a.isScanning = false; a.isScanningActive = false; window.antMessageListenerActive = false;
        updateANTUSBStatusUI('error', 'USB 연결 끊김 — 다시 꽂으면 자동 복구', null);
        rrScheduleUsbRecovery();
      }
    });
    navigator.usb.addEventListener('connect', function (ev) {
      const a = window.antState; if (!a || !a.usbDevice) return;
      if (ev.device && ev.device.vendorId === a.usbDevice.vendorId) { console.warn('[ANT+] USB 연결 이벤트 → 자동 복구'); rrScheduleUsbRecovery(); }
    });
  }
} catch (e) {}


/**
 * 수신 데이터 파싱 (버퍼링 처리)
 */
// =========================================================
// [수정 1] 데이터 버퍼링 및 파싱 로직 (Tacx 호환성 강화)
// =========================================================


/**
 * USB로부터 들어온 Raw 데이터를 처리하는 함수
 */
// [수정됨] 수신 데이터 처리기
let packetBuffer = new Uint8Array(0);

function processIncomingData(newData) {
  rrAntLog(`[Race] processIncomingData 호출: newData.length=${newData?.length}, packetBuffer.length=${packetBuffer?.length}`);
  
  const combined = new Uint8Array(packetBuffer.length + newData.length);
  combined.set(packetBuffer);
  combined.set(newData, packetBuffer.length);
  packetBuffer = combined;

  while (packetBuffer.length >= 4) {
    const syncIndex = packetBuffer.indexOf(0xA4);
    if (syncIndex === -1) { 
        // Sync 없으면 버림 (단, 데이터가 끊겨 올 수 있으므로 너무 빨리 버리지 않도록 주의)
        if(packetBuffer.length > 64) packetBuffer = new Uint8Array(0);
        break; 
    }
    
    if (syncIndex > 0) {
      packetBuffer = packetBuffer.slice(syncIndex);
      continue;
    }

    const length = packetBuffer[1];
    const totalLen = length + 4;

    if (packetBuffer.length < totalLen) break;

    const packet = packetBuffer.slice(0, totalLen);
    packetBuffer = packetBuffer.slice(totalLen);

    // [핵심] Tacx Wrapper (0xAE) 처리
    // 구조: [A4][09][AE][Status][InnerSync]...
    if (packet[2] === 0xAE) {
        const status = packet[3]; // 0x02면 에러/Echo 가능성
        const innerSyncIndex = 4; // 보통 5번째 바이트가 내부 패킷 시작
        
        if (status !== 0x00) {
            // console.warn('[ANT+] Tacx 상태 코드:', status.toString(16));
        }

        if (packet.length > innerSyncIndex && packet[innerSyncIndex] === 0xA4) {
            // 포장지 뜯고 내부 데이터만 다시 처리
            rrAntLog('[ANT+] Tacx 포장지 해제 -> 재처리');
            const innerData = packet.slice(innerSyncIndex); // 0xA4부터 끝까지
            
            // 재귀 호출로 내부 패킷 처리
            processIncomingData(innerData);
            continue; 
        }
    }

    // 일반 메시지 처리
    // 패킷을 Uint8Array 형태로 전달하여 handleANTMessage에서 일관되게 처리
    handleANTMessage(packet);
  }
}

/**
 * 추출된 단일 패킷을 분석하고 처리하는 함수
 */
function parseAndHandlePacket(packet) {
  const msgId = packet[2];
  const payload = packet.slice(3, packet.length - 1); // MsgID 다음부터 Checksum 전까지

  // [핵심] Tacx T2028 Wrapper (0xAE) 해제 로직
  // 구조: [A4][Len][AE][02][A4(InnerSync)]...
  if (msgId === 0xAE) {
    // Tacx 패킷은 payload[0]이 0x02이고, payload[1]이 내부 패킷의 Sync(0xA4)임
    if (payload.length > 1 && payload[1] === 0xA4) {
      // console.log('[ANT+] Tacx 포장지(0xAE) 해제 -> 내부 데이터 처리');
      
      // 포장지(헤더 2바이트)를 벗겨내고 내부 데이터를 다시 버퍼 처리기에 넣음
      // payload.slice(1)은 InnerSync(0xA4)부터 시작하는 진짜 데이터
      const innerData = payload.slice(1);
      
      // 재귀적으로 처리하지 않고, 별도 함수로 내부 패킷만 즉시 파싱 시도 (버퍼 꼬임 방지)
      // 여기서는 간단히 processIncomingData를 재호출하여 큐에 넣는 방식 사용
      processIncomingData(innerData);
      return;
    }
  }

  // 일반 메시지 처리
  // 패킷을 Uint8Array 형태로 전달하여 handleANTMessage에서 일관되게 처리
  // 원본 패킷이 필요하므로 packet을 그대로 전달
  if (packet instanceof Uint8Array || Array.isArray(packet)) {
    handleANTMessage(packet);
  } else {
    // 객체 형태인 경우 Uint8Array로 변환 불가능하므로 원래 방식 사용
    handleANTMessage({ messageId: msgId, data: payload });
  }
}

/**
 * 채널 이벤트 처리
 */
function handleChannelEvent(data) {
  if (!window.antState.isScanning) {
    return;
  }
  
  const channelNumber = data[0];
  const messageId = data[1];
  const messageCode = data[2];
  
  // 스캔 채널의 이벤트만 처리
  if (channelNumber !== ANT_CHANNEL_CONFIG.SCAN_CHANNEL) {
    return;
  }
  
  rrAntLog('[ANT+] Channel Event:', {
    channel: channelNumber,
    messageId: '0x' + messageId.toString(16).toUpperCase(),
    eventCode: '0x' + messageCode.toString(16).toUpperCase(),
    eventName: getChannelEventName(messageCode)
  });
  
  switch (messageCode) {
    case 0x01: // RX_SEARCH_TIMEOUT
      // 검색 타임아웃 - 정상적인 이벤트
      break;
    case 0x03: // RX_FAIL
      // 수신 실패
      break;
    case 0x06: // TRANSFER_RX_FAILED
      // 전송 수신 실패
      break;
    case 0x07: // TRANSFER_TX_COMPLETED
      // 전송 완료
      break;
    case 0x08: // TRANSFER_TX_FAILED
      // 전송 실패
      break;
    case 0x09: // CHANNEL_CLOSED
      // 채널 닫힘
      break;
    case 0x0F: // RX_EXT_MESSAGE
      // 확장 메시지 수신
      break;
    default:
      break;
  }
}

/**
 * Channel Event 코드 이름 반환
 */
function getChannelEventName(code) {
  const eventNames = {
    0x01: 'RX_SEARCH_TIMEOUT',
    0x02: 'RX_SEARCH_TIMEOUT',
    0x03: 'RX_FAIL',
    0x04: 'TX',
    0x05: 'TRANSFER_RX_FAILED',
    0x06: 'TRANSFER_TX_COMPLETED',
    0x07: 'TRANSFER_TX_FAILED',
    0x08: 'CHANNEL_CLOSED',
    0x09: 'RX_FAIL_GO_TO_SEARCH',
    0x0A: 'CHANNEL_COLLISION',
    0x0B: 'TRANSFER_TX_START',
    0x0C: 'TRANSFER_NEXT_DATA_BLOCK',
    0x0D: 'RX_EXT_MESSAGE',
    0x0E: 'RX_EXT_MESSAGE'
  };
  return eventNames[code] || 'UNKNOWN';
}



// ==========================================
// [수정됨] 패킷 버퍼 처리 및 래퍼(Wrapper) 해제 로직
// ==========================================

let rxBuf = new Uint8Array(0);

function processBuffer(newData) {
  try {
    if (!newData || !(newData instanceof Uint8Array)) {
      console.error('[Race] processBuffer: 유효하지 않은 데이터:', newData);
      return;
    }
    
    rrAntLog(`[Race] processBuffer 호출: newData.length=${newData.length}, rxBuf.length=${rxBuf?.length || 0}`);
    
    // 1. 기존 버퍼에 새 데이터 추가
    const tmp = new Uint8Array((rxBuf?.length || 0) + newData.length);
    if (rxBuf && rxBuf.length > 0) {
      tmp.set(rxBuf);
    }
    tmp.set(newData, rxBuf?.length || 0);
    rxBuf = tmp;

  let processedCount = 0;
  // 2. 패킷 파싱 루프
  while (rxBuf.length >= 4) {
    // Sync Byte (0xA4) 찾기
    const syncIndex = rxBuf.indexOf(0xA4);
    if (syncIndex === -1) {
      if (rxBuf.length > 256) {
        console.warn('[Race] processBuffer: Sync 바이트를 찾을 수 없어 버퍼 초기화');
        rxBuf = new Uint8Array(0); // Sync 없으면 버림
      }
      break;
    }
    
    // Sync 이전의 쓰레기 데이터 제거
    if (syncIndex > 0) {
      rrAntLog(`[Race] processBuffer: Sync 바이트 앞부분 ${syncIndex}바이트 제거`);
      rxBuf = rxBuf.slice(syncIndex);
      continue;
    }

    const len = rxBuf[1];
    const totalLen = len + 4; // Sync(1)+Len(1)+MsgID(1)+Payload(Len)+Chk(1)
    
    if (rxBuf.length < totalLen) {
        // console.log(`[Race] processBuffer: 패킷 대기 중: 현재=${rxBuf.length}, 필요=${totalLen}`);
        break; // 데이터가 다 안 옴 -> 대기
    }

    // 패킷 추출
    const pkt = rxBuf.slice(0, totalLen);
    rxBuf = rxBuf.slice(totalLen);
    
    processedCount++;
    const msgId = pkt[2];
    rrAntLog(`[Race] processBuffer: 패킷 추출 (${processedCount}번째), msgId=0x${msgId?.toString(16)}, packet.length=${pkt.length}`);
    
    // [중요] 추출한 패킷 처리 핸들러 호출
    if (typeof handleANTMessage === 'function') {
      handleANTMessage(pkt);
    } else {
      console.error('[Race] processBuffer: handleANTMessage 함수가 정의되지 않았습니다!');
    }
  }
  
    if (processedCount > 0) {
      rrAntLog(`[Race] processBuffer 완료: ${processedCount}개 패킷 처리, 남은 버퍼=${rxBuf.length}바이트`);
    }
  } catch (error) {
    console.error('[Race] processBuffer 에러:', error);
    console.error('[Race] processBuffer 에러 스택:', error.stack);
  }
}

/**
 * [신규] ANT+ 메시지 처리기 (Wrapper 해제 기능 포함)
 */
// =========================================================
// [수정 2] 메시지 분배 및 로그 최적화
// =========================================================

/**
 * [최종 통합본] ANT+ 메시지 처리기
 * Tacx T2028 Wrapper 해제 로직 + 표준 메시지 처리 통합
 */
/**
 * [최종 통합] ANT+ 메시지 처리기
 * 기존의 모든 handleANTMessage 및 routeANTMessage를 이 하나로 대체하세요.
 */
/**
 * [최종 통합본] ANT+ 메시지 처리기
 * Tacx Wrapper 해제 및 표준 메시지 분배를 하나로 관리
 */
function handleANTMessage(packet) {
  rrAntLog('[Race] handleANTMessage 호출됨, packet.length=', packet?.length);
  
  // 패킷 형태 확인 및 messageId 추출
  let messageId, data;
  if (packet instanceof Uint8Array || Array.isArray(packet)) {
    if (packet.length < 3) {
      console.warn('[Race] handleANTMessage: 패킷이 너무 짧음', packet.length);
      return;
    }
    messageId = packet[2];
    data = packet.slice(3, packet.length - 1);
  } else {
    messageId = packet.messageId;
    data = packet.data;
  }
  
  rrAntLog(`[Race] handleANTMessage: messageId=0x${messageId?.toString(16)}, data.length=${data?.length}`);

  // 1. Tacx T2028 전용 포장지(0xAE) 처리
  if (messageId === 0xAE && data && data.length > 1 && data[1] === 0xA4) {
      rrAntLog('[Race] Tacx Wrapper 감지, 내부 데이터 재처리');
      // 포장지를 벗기고 내부의 진짜 ANT+ 데이터를 다시 처리 루프에 넣음
      if (typeof processBuffer === 'function') {
          processBuffer(data.slice(1)); 
      } else if (typeof processMasterBuffer === 'function') {
          processMasterBuffer(data.slice(1));
      }
      return;
  }

  // 2. Broadcast Data (0x4E) 처리 - routeANTMessage로 전달
  if (messageId === 0x4E) {
    rrAntLog('[Race] Broadcast Data (0x4E) 감지, routeANTMessage 호출');
    if (typeof routeANTMessage === 'function') {
      routeANTMessage(packet);
    } else {
      console.error('[Race] routeANTMessage 함수가 정의되지 않았습니다!');
      // fallback: handleBroadcastData 직접 호출
      if (typeof handleBroadcastData === 'function') {
        rrAntLog('[Race] fallback: handleBroadcastData 직접 호출');
        handleBroadcastData(data);
      }
    }
    return;
  }

  // 3. 기타 메시지 처리
  switch (messageId) {
    case 0x51: // Channel ID Response (센서 발견 정보)
      if (typeof handleChannelIDResponse === 'function') {
          handleChannelIDResponse(data);
      }
      break;
      
    case 0x40: // 명령 응답 (Command Response)
      if (data && data[2] !== 0x00) {
        // 0x01(검색 타임아웃) 등 무의미한 응답은 제외하고 실제 오류만 출력
        if (data[2] !== 0x01) {
            console.warn(`[ANT+] 명령(${data[1].toString(16)}) 실패 코드: ${data[2].toString(16)}`);
        }
      }
      break;
      
    default:
      rrAntLog(`[Race] handleANTMessage: 처리되지 않은 메시지 ID: 0x${messageId?.toString(16)}`);
      break;
  }
}






/**
 * Channel ID Response 처리 (스캔 중 발견된 디바이스 정보)
 * 이 메시지에서 실제 디바이스 타입과 번호를 얻을 수 있음
 */
function handleChannelIDResponse(data) {
  if (!window.antState.isScanning) {
    return;
  }
  
  // Channel ID Response 메시지 구조 확인
  // ANT+ Channel ID Response 구조: [Channel, DeviceNumber(LSB), DeviceNumber(MSB), DeviceType, TransmissionType]
  console.log('[ANT+] Channel ID Response 수신 (원시 데이터):', {
    dataLength: data.length,
    rawData: Array.from(data).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
    decimal: Array.from(data).join(', ')
  });
  
  // 데이터 길이에 따라 다른 구조로 파싱 시도
  let channelNumber, deviceNumber, deviceType, transmissionType;
  
  if (data.length >= 5) {
    // 구조 1: [Channel, DeviceNumber(LSB), DeviceNumber(MSB), DeviceType, TransmissionType]
    channelNumber = data[0];
    deviceNumber = (data[2] << 8) | data[1]; // LSB, MSB 순서
    deviceType = data[3];
    transmissionType = data[4];
    
    console.log('[ANT+] Channel ID Response 파싱 (구조 1):', {
      channel: channelNumber,
      deviceNumberLSB: '0x' + data[1].toString(16).toUpperCase(),
      deviceNumberMSB: '0x' + data[2].toString(16).toUpperCase(),
      deviceNumber: deviceNumber,
      deviceType: '0x' + deviceType.toString(16).toUpperCase(),
      transmissionType: transmissionType
    });
  } else if (data.length >= 4) {
    // 구조 2: [DeviceNumber(LSB), DeviceNumber(MSB), DeviceType, TransmissionType] (Channel 없음)
    channelNumber = ANT_CHANNEL_CONFIG.SCAN_CHANNEL; // 스캔 채널로 가정
    deviceNumber = (data[1] << 8) | data[0]; // LSB, MSB 순서
    deviceType = data[2];
    transmissionType = data[3];
    
    console.log('[ANT+] Channel ID Response 파싱 (구조 2):', {
      channel: channelNumber,
      deviceNumberLSB: '0x' + data[0].toString(16).toUpperCase(),
      deviceNumberMSB: '0x' + data[1].toString(16).toUpperCase(),
      deviceNumber: deviceNumber,
      deviceType: '0x' + deviceType.toString(16).toUpperCase(),
      transmissionType: transmissionType
    });
  } else {
    console.warn('[ANT+] Channel ID Response 데이터 길이 부족:', data.length, '데이터:', Array.from(data).map(b => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(' '));
    return;
  }
  
  // 스캔 채널의 응답만 처리 (또는 Channel 필드가 없는 경우 모두 처리)
  if (data.length >= 5 && channelNumber !== ANT_CHANNEL_CONFIG.SCAN_CHANNEL) {
    console.log('[ANT+] Channel ID Response가 스캔 채널이 아님:', channelNumber, 'vs', ANT_CHANNEL_CONFIG.SCAN_CHANNEL);
    return;
  }
  
  // ANT+ 디바이스 타입 정의
  // 0x78: Cadence Sensor (Separate) - 케이던스만
  // 0x79: Speed and Cadence Sensor (Combined) - 속도와 케이던스 모두
  // 0x7A: Speed Sensor (Separate) - 속도만
  // 0x7B: Power Meter
  // 0x7C: Fitness Equipment
  // 0x7D: Heart Rate Monitor - 심박계
  // 0x7E: Multi-Sport Speed and Distance
  // 0x7F: Control
  
  // 지원하는 디바이스 타입 확인
  let deviceName = '';
  let deviceCategory = '';
  
  if (deviceType === 0x79) {
    deviceName = `ANT+ Speed/Cadence Sensor ${deviceNumber}`;
    deviceCategory = 'Speed/Cadence (Combined)';
  } else if (deviceType === 0x7A) {
    deviceName = `ANT+ Speed Sensor ${deviceNumber}`;
    deviceCategory = 'Speed Sensor';
  } else if (deviceType === 0x78) {
    deviceName = `ANT+ Cadence Sensor ${deviceNumber}`;
    deviceCategory = 'Cadence Sensor';
  } else if (deviceType === 0x7D) {
    deviceName = `ANT+ Heart Rate Monitor ${deviceNumber}`;
    deviceCategory = 'Heart Rate Monitor';
  } else if (deviceType === 0x7B) {
    deviceName = `ANT+ Power Meter ${deviceNumber}`;
    deviceCategory = 'Power Meter';
  } else if (deviceType === 0x7C) {
    deviceName = `ANT+ Fitness Equipment ${deviceNumber}`;
    deviceCategory = 'Fitness Equipment';
  } else {
    // 알 수 없는 타입도 표시 (디버깅용)
    deviceName = `ANT+ Device ${deviceNumber} (Type: 0x${deviceType.toString(16).toUpperCase()})`;
    deviceCategory = `Unknown (0x${deviceType.toString(16).toUpperCase()})`;
    console.log('[ANT+] 알 수 없는 디바이스 타입 발견:', {
      deviceNumber,
      deviceType: '0x' + deviceType.toString(16).toUpperCase(),
      transmissionType
    });
  }
  
  // 이미 발견된 디바이스인지 확인
  const existingDevice = window.antState.foundDevices.find(
    d => d.deviceNumber === deviceNumber && d.deviceType === deviceType
  );
  
  if (!existingDevice) {
    // 새 디바이스 추가
    const device = {
      id: deviceNumber.toString(),
      name: deviceName,
      type: deviceCategory,
      deviceNumber: deviceNumber,
      deviceType: deviceType,
      transmissionType: transmissionType
    };
    
    window.antState.foundDevices.push(device);
    console.log('[ANT+] 디바이스 발견:', device);
    
    // UI 업데이트
    displayANTDevices(window.antState.foundDevices);
  }
}

/**
 * Channel ID 요청 주기적 전송 (스캔 중 디바이스 정보 얻기)
 */
function startChannelIDRequest(channelNumber) {
  if (window.antChannelIDRequestInterval) {
    clearInterval(window.antChannelIDRequestInterval);
  }
  
  console.log('[ANT+ 스캔] Channel ID 요청 시작 (500ms 간격)');
  
  let requestCount = 0;
  
  // 500ms마다 Channel ID 요청 전송 (더 자주 요청하여 디바이스 발견 확률 증가)
  window.antChannelIDRequestInterval = setInterval(async () => {
    if (!window.antState.isScanning || !window.antState.usbDevice) {
      clearInterval(window.antChannelIDRequestInterval);
      window.antChannelIDRequestInterval = null;
      return;
    }
    
    try {
      requestCount++;
      // Channel ID 요청은 Request Message (0x4D)를 사용
      // Request Message 구조: [Channel, Requested Message ID]
      // 0x51은 Channel ID Response 메시지 ID이므로, 이를 요청
      await sendANTMessage(0x4D, [channelNumber, 0x51]); // Request Channel ID
      
      // 10번마다 로그 출력 (너무 많은 로그 방지)
      if (requestCount % 10 === 0) {
        console.log(`[ANT+ 스캔] Channel ID 요청 전송 (${requestCount}회, 발견된 디바이스: ${window.antState.foundDevices.length}개)`);
      }
    } catch (error) {
      // 오류는 조용히 처리 (너무 많은 오류 로그 방지)
      if (requestCount % 20 === 0) {
        console.error('[ANT+] Channel ID 요청 오류:', error);
      }
    }
  }, 500); // 500ms 간격으로 요청 (더 빠른 디바이스 발견)
}

/**
 * 확인된 데이터 처리
 */
function handleAcknowledgedData(data) {
  // 확인된 데이터 처리 (필요시 구현)
}




/**
 * 속도계 추가 모달 닫기
 */
/* 페어링 창의 '트랙 삭제' — 목록의 삭제 버튼 기능을 이쪽으로 이동(2026-11-20) */
function rrPairDeleteTrack() {
  const id = window.currentTargetSpeedometerId;
  if (!id) return;
  const sp = window.rollerRaceState.speedometers.find(x => x.id === id);
  if (!sp) return;
  if (!confirm(`${sp.name || ('트랙' + id)} 속도계를 삭제하시겠습니까?`)) return;
  closeAddSpeedometerModal();
  rrRemoveSpeedometerNoConfirm(id);
}
window.rrPairDeleteTrack = rrPairDeleteTrack;
function closeAddSpeedometerModal() {
  { const d = document.getElementById('rrPairDeleteBtn'); if (d) d.style.display = 'none'; }
  const modal = document.getElementById('addSpeedometerModal');
  if (modal) {
    modal.classList.add('hidden');
  }
  
  // 입력 필드 초기화
  const nameInput = document.getElementById('speedometerName');
  const deviceIdInput = document.getElementById('speedometerDeviceId');
  const deviceList = document.getElementById('antDeviceList');
  const searchButton = document.getElementById('btnSearchANTDevices');
  const searchButtonText = document.getElementById('searchButtonText');
  
  if (nameInput) nameInput.value = '';
  if (deviceIdInput) deviceIdInput.value = '';
  if (deviceList) {
    deviceList.classList.add('hidden');
    deviceList.innerHTML = '';
  }
  if (searchButton) searchButton.disabled = false;
  if (searchButtonText) searchButtonText.textContent = '디바이스 검색';
  
  // 검색 중지
  if (window.antDeviceSearchInterval) {
    clearInterval(window.antDeviceSearchInterval);
    window.antDeviceSearchInterval = null;
  }
}

/**
 * 속도계 추가
 */
function addSpeedometer() {
  const nameInput = document.getElementById('speedometerName');
  const deviceIdInput = document.getElementById('speedometerDeviceId');
  
  if (!nameInput || !nameInput.value.trim()) {
    if (typeof showToast === 'function') {
      showToast('속도계 이름을 입력해주세요.');
    }
    return;
  }
  
  const name = nameInput.value.trim();
  const deviceId = deviceIdInput ? deviceIdInput.value.trim() : null;
  
  // 빈 슬롯 찾기 또는 새로 추가
  let speedometer;
  const emptySlot = window.rollerRaceState.speedometers.findIndex(s => !s.name || s.name.startsWith('트랙') && !s.deviceId);
  
  if (emptySlot >= 0 && emptySlot < 10) {
    speedometer = window.rollerRaceState.speedometers[emptySlot];
    // 트랙명은 유지하고, 입력된 이름은 pairingName으로 저장
    speedometer.pairingName = name;
    speedometer.deviceId = deviceId;
  } else {
    // 10개 초과 시 목록에만 추가 (화면에는 표시 안 됨)
    const newId = window.rollerRaceState.speedometers.length + 1;
    speedometer = new SpeedometerData(newId, name, deviceId);
    window.rollerRaceState.speedometers.push(speedometer);
  }
  
  // 저장
  saveSpeedometerList();
  
  // UI 업데이트
  updateSpeedometerListUI();
  createSpeedometerGrid();
  
  // 페어링 이름 업데이트
  if (speedometer.pairingName) {
    updateSpeedometerPairingName(speedometer.id, speedometer.pairingName);
  }
  
  closeAddSpeedometerModal();
  
  if (typeof showToast === 'function') {
    showToast(`${speedometer.name}에 ${speedometer.pairingName || '이름 없음'}이 추가되었습니다.`);
  }
}

/**
 * 속도계 삭제
 */
function rrRemoveSpeedometerNoConfirm(id) { removeSpeedometer(id, true); }
function removeSpeedometer(speedometerId, skipConfirm) {
  const speedometer = window.rollerRaceState.speedometers.find(s => s.id === speedometerId);
  if (!speedometer) return;
  
  if (skipConfirm === true || confirm(`${speedometer.name} 속도계를 삭제하시겠습니까?`)) {
    // 연결 해제
    if (speedometer.connected) {
      speedometer.connected = false;
      if (speedometer.simulationInterval) {
        clearInterval(speedometer.simulationInterval);
      }
    }
    
    // 기본값으로 리셋
    speedometer.name = `트랙${speedometerId}`;
    speedometer.deviceId = null;
    speedometer.pairingName = null;
    speedometer.wheelSize = '25-622';
    speedometer.currentSpeed = 0;
    speedometer.maxSpeed = 0;
    speedometer.averageSpeed = 0;
    speedometer.speedSum = 0;
    speedometer.speedCount = 0;
    speedometer.totalDistance = 0;
    speedometer.totalRevolutions = 0;
    speedometer.lastRevolutions = 0;
    rrResetSpeedDisplay(speedometer);
    
    // 저장
    saveSpeedometerList();
    
    // UI 업데이트
    updateSpeedometerListUI();
    createSpeedometerGrid();
    
    // 페어링 이름 초기화
    updateSpeedometerPairingName(speedometerId, '');
    
    if (typeof showToast === 'function') {
      showToast('속도계가 삭제되었습니다.');
    }
  }
}

/**
 * 속도계 목록 저장
 */
function saveSpeedometerList() {
  try {
    const data = window.rollerRaceState.speedometers.map(s => ({
      id: s.id,
      name: s.name,
      deviceId: s.deviceId,
      pairingName: s.pairingName || null,
      wheelSize: WHEEL_SPECS[s.wheelSize] ? s.wheelSize : '25-622'
    }));
    localStorage.setItem('rollerRaceSpeedometers', JSON.stringify(data));
    // 바퀴 규격은 별도 키에도 이중 저장(트랙 목록이 초기화돼도 PC에 저장된 값을 복원)
    const wmap = {}; data.forEach(d => { wmap[d.id] = d.wheelSize; });
    localStorage.setItem('rollerRaceWheelSizes', JSON.stringify(wmap));
  } catch (error) {
    console.error('[속도계 목록 저장 오류]', error);
  }
}

/**
 * 속도계 목록 로드
 */
function loadSpeedometerList() {
  try {
    const data = localStorage.getItem('rollerRaceSpeedometers');
    if (data) {
      const list = JSON.parse(data);
      list.forEach(item => {
        const speedometer = new SpeedometerData(item.id, item.name, item.deviceId);
        if (item.pairingName) {
          speedometer.pairingName = item.pairingName;
        }
        if (WHEEL_SPECS[item.wheelSize]) speedometer.wheelSize = item.wheelSize;
        window.rollerRaceState.speedometers[item.id - 1] = speedometer;
      });
    }
  } catch (error) {
    console.error('[속도계 목록 로드 오류]', error);
  }
  
  // 10개 미만이면 기본값으로 채우기
  for (let i = 0; i < 10; i++) {
    if (!window.rollerRaceState.speedometers[i]) {
      window.rollerRaceState.speedometers[i] = new SpeedometerData(i + 1, `트랙${i + 1}`);
    }
  }
  // PC(localStorage)에 저장된 트랙별 바퀴 규격 적용
  try {
    const wmap = JSON.parse(localStorage.getItem('rollerRaceWheelSizes') || '{}');
    window.rollerRaceState.speedometers.forEach(sp => { if (sp && WHEEL_SPECS[wmap[sp.id]]) sp.wheelSize = wmap[sp.id]; });
  } catch (e) {}
}

/**
 * 경기 설정 저장
 */
function saveRaceSettings() {
  const endByDistance = document.getElementById('endByDistance');
  const targetDistance = document.getElementById('targetDistance');
  const endByTime = document.getElementById('endByTime');
  const targetTime = document.getElementById('targetTime');
  const wheelSize = document.getElementById('wheelSize');
  
  if (endByDistance) window.rollerRaceState.raceSettings.endByDistance = endByDistance.checked;
  if (targetDistance) window.rollerRaceState.raceSettings.targetDistance = parseFloat(targetDistance.value) || 10;
  if (endByTime) window.rollerRaceState.raceSettings.endByTime = endByTime.checked;
  if (targetTime) window.rollerRaceState.raceSettings.targetTime = parseInt(targetTime.value) || 60;
  if (wheelSize) window.rollerRaceState.raceSettings.wheelSize = wheelSize.value || '25-622';
  
  try {
    localStorage.setItem('rollerRaceSettings', JSON.stringify(window.rollerRaceState.raceSettings));
  } catch (error) {
    console.error('[경기 설정 저장 오류]', error);
  }
  
  closeRaceSettingsModal();
  
  if (typeof showToast === 'function') {
    showToast('경기 설정이 저장되었습니다.');
  }
}

/**
 * 경기 설정 로드
 */
function loadRaceSettings() {
  try {
    const data = localStorage.getItem('rollerRaceSettings');
    if (data) {
      window.rollerRaceState.raceSettings = { ...window.rollerRaceState.raceSettings, ...JSON.parse(data) };
    }
    // UI 업데이트
    updateRaceSettingsUI();
  } catch (error) {
    console.error('[경기 설정 로드 오류]', error);
  }
}

/**
 * 경기 설정 UI 업데이트
 */
function updateRaceSettingsUI() {
  const settings = window.rollerRaceState.raceSettings;
  
  const endByDistance = document.getElementById('endByDistance');
  const targetDistance = document.getElementById('targetDistance');
  const endByTime = document.getElementById('endByTime');
  const targetTime = document.getElementById('targetTime');
  const wheelSize = document.getElementById('wheelSize');
  
  if (endByDistance) endByDistance.checked = settings.endByDistance;
  if (targetDistance) targetDistance.value = settings.targetDistance || 10;
  if (endByTime) endByTime.checked = settings.endByTime;
  if (targetTime) targetTime.value = settings.targetTime || 60;
  if (wheelSize) wheelSize.value = settings.wheelSize || '25-622';
  const wheelSel2 = document.getElementById('targetWheelSize'); if (wheelSel2) wheelSel2.value = WHEEL_SPECS[settings.wheelSize] ? settings.wheelSize : '25-622';
}

/**
 * 경기 설정 모달 열기
 */
function openRaceSettingsModal() {
  const modal = document.getElementById('raceSettingsModal');
  if (modal) {
    updateRaceSettingsUI();
    modal.classList.remove('hidden');
  }
}

/**
 * 경기 설정 모달 닫기
 */
function closeRaceSettingsModal() {
  const modal = document.getElementById('raceSettingsModal');
  if (modal) {
    modal.classList.add('hidden');
  }
}

/**
 * ANT+ USB 수신기 연결 상태 확인
 */
async function checkANTUSBStatus() {
  const statusIcon = document.getElementById('antUSBStatusIcon');
  const statusText = document.getElementById('antUSBStatusText');
  const refreshButton = document.getElementById('btnRefreshUSBStatus');
  const connectButton = document.getElementById('btnConnectUSBStick');
  
  if (!statusIcon || !statusText) return;
  
  // 새로고침 버튼 비활성화
  if (refreshButton) refreshButton.disabled = true;
  if (connectButton) connectButton.disabled = true;
  
  try {
    // 이미 연결된 디바이스 확인
    if (window.antState.usbDevice) {
      try {
        // 디바이스가 여전히 열려있는지 확인
        if (window.antState.usbDevice.opened) {
          const deviceInfo = {
            vendorId: '0x' + window.antState.usbDevice.vendorId.toString(16).toUpperCase(),
            productId: '0x' + window.antState.usbDevice.productId.toString(16).toUpperCase(),
            manufacturerName: window.antState.usbDevice.manufacturerName || '알 수 없음',
            productName: window.antState.usbDevice.productName || 'ANT+ USB 수신기'
          };
          updateANTUSBStatusUI('connected', 'USB 수신기 연결됨', deviceInfo);
          if (refreshButton) refreshButton.disabled = false;
          if (connectButton) connectButton.style.display = 'none';
          updateReceiverButtonStatus(); // 수신기 활성화 버튼 상태 업데이트
          return;
        }
      } catch (error) {
        // 디바이스가 연결 해제된 경우
        window.antState.usbDevice = null;
      }
    }
    
    // Web USB API 지원 확인
    if (!navigator.usb) {
      updateANTUSBStatusUI('not_supported', 'Web USB API를 지원하지 않습니다 (Chrome/Edge 필요)', null);
      if (connectButton) connectButton.style.display = 'none';
      return;
    }
    
    // Web USB API로 이미 권한이 부여된 디바이스 목록 확인
    if (typeof navigator.usb.getDevices === 'function') {
      console.log('[ANT+ USB 상태 확인] 권한이 부여된 디바이스 목록 확인 중...');
      const devices = await navigator.usb.getDevices();
      console.log('[ANT+ USB 상태 확인] 발견된 디바이스 수:', devices.length);
      
      // ANT+ USB 스틱 찾기 (Vendor ID로 필터링)
      const antDevices = devices.filter(device => {
        const vendorId = device.vendorId;
        const isANTDevice = vendorId === 0x0fcf || vendorId === 0x04d8 || vendorId === 0x0483;
        if (isANTDevice) {
          console.log('[ANT+ USB 상태 확인] ANT+ 디바이스 발견:', {
            vendorId: '0x' + vendorId.toString(16).toUpperCase(),
            productId: '0x' + device.productId.toString(16).toUpperCase(),
            productName: device.productName || '알 수 없음'
          });
        }
        return isANTDevice;
      });
      
      if (antDevices.length > 0) {
        const device = antDevices[0];
        const deviceInfo = {
          vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
          productId: '0x' + device.productId.toString(16).toUpperCase(),
          manufacturerName: device.manufacturerName || '알 수 없음',
          productName: device.productName || 'ANT+ USB 수신기'
        };
        
        console.log('[ANT+ USB 상태 확인] 디바이스 정보:', deviceInfo);
        
        // 디바이스가 열려있는지 확인
        let isOpened = false;
        try {
          isOpened = device.opened;
          console.log('[ANT+ USB 상태 확인] 디바이스 열림 상태:', isOpened);
        } catch (e) {
          console.log('[ANT+ USB 상태 확인] 디바이스 열림 상태 확인 실패:', e);
          isOpened = false;
        }
        
        if (isOpened) {
          // 이미 열려있으면 전역 상태에 저장하고 연결됨 상태로 표시
          window.antState.usbDevice = device;
          updateANTUSBStatusUI('connected', `${deviceInfo.productName} 연결됨`, deviceInfo);
          if (connectButton) connectButton.style.display = 'none';
          if (refreshButton) refreshButton.disabled = false;
          console.log('[ANT+ USB 상태 확인] 이미 연결된 디바이스 확인됨');
        } else {
          updateANTUSBStatusUI('available', `${deviceInfo.productName} 감지됨 (자동 연결 중...)`, deviceInfo);
          if (connectButton) connectButton.style.display = 'inline-block';
          
          // 자동 연결 시도 (이미 권한이 부여된 디바이스는 자동으로 열 수 있음)
          console.log('[ANT+ USB 상태 확인] 자동 연결 시작...');
          try {
            const connectedDevice = await autoConnectANTUSBStick(device);
            
            // 연결 성공 확인
            if (connectedDevice) {
              console.log('[ANT+ USB 상태 확인] 자동 연결 성공');
              // 연결 성공 시 상태 다시 확인
              const connectedDeviceInfo = {
                vendorId: '0x' + connectedDevice.vendorId.toString(16).toUpperCase(),
                productId: '0x' + connectedDevice.productId.toString(16).toUpperCase(),
                manufacturerName: connectedDevice.manufacturerName || '알 수 없음',
                productName: connectedDevice.productName || 'ANT+ USB 수신기'
              };
              updateANTUSBStatusUI('connected', `${connectedDeviceInfo.productName} 연결됨`, connectedDeviceInfo);
              if (connectButton) connectButton.style.display = 'none';
              if (refreshButton) refreshButton.disabled = false;
              updateReceiverButtonStatus(); // 수신기 활성화 버튼 상태 업데이트
              return; // 성공적으로 연결되었으므로 종료
            } else {
              console.warn('[ANT+ USB 상태 확인] 자동 연결 실패: connectedDevice가 null');
              updateANTUSBStatusUI('available', `${deviceInfo.productName} 감지됨 (연결 필요)`, deviceInfo);
            }
          } catch (error) {
            console.error('[ANT+] 자동 연결 실패:', error);
            console.error('[ANT+] 자동 연결 실패 상세:', {
              name: error.name,
              message: error.message,
              stack: error.stack
            });
            updateANTUSBStatusUI('available', `${deviceInfo.productName} 감지됨 (연결 필요)`, deviceInfo);
          }
        }
      } else {
        // 권한이 부여된 디바이스가 없는 경우
        console.log('[ANT+ USB 상태 확인] 권한이 부여된 ANT+ 디바이스 없음');
        // USB 수신기가 연결되어 있지만 권한이 없는 상태
        updateANTUSBStatusUI('not_found', 'USB 수신기 권한이 필요합니다. "USB 수신기 연결" 버튼을 클릭하세요', null);
        if (connectButton) connectButton.style.display = 'inline-block';
      }
    } else {
      updateANTUSBStatusUI('not_supported', 'Web USB API를 지원하지 않습니다', null);
      if (connectButton) connectButton.style.display = 'none';
    }
  } catch (error) {
    console.error('[ANT+ USB 상태 확인 오류]', error);
    updateANTUSBStatusUI('error', '상태 확인 실패: ' + (error.message || '알 수 없는 오류'), null);
    if (connectButton) connectButton.style.display = 'inline-block';
  } finally {
    if (refreshButton) refreshButton.disabled = false;
    if (connectButton) connectButton.disabled = false;
  }
}

/**
 * USB 수신기 자동 연결 (이미 권한이 부여된 디바이스)
 */
async function autoConnectANTUSBStick(device) {
  console.log('[ANT+ USB 자동 연결] 시작', {
    vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
    productId: '0x' + device.productId.toString(16).toUpperCase()
  });
  
  try {
    // 이미 열려있는 디바이스인지 확인
    let isOpened = false;
    try {
      isOpened = device.opened;
      console.log('[ANT+ USB 자동 연결] 디바이스 열림 상태:', isOpened);
    } catch (e) {
      console.log('[ANT+ USB 자동 연결] 디바이스 열림 상태 확인 실패:', e);
      isOpened = false;
    }
    
    // 이미 열려있고 연결된 상태면 재사용
    if (isOpened && window.antState.usbDevice === device) {
      console.log('[ANT+ USB 스틱] 이미 연결된 디바이스 재사용');
      const deviceInfo = {
        vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
        productId: '0x' + device.productId.toString(16).toUpperCase(),
        manufacturerName: device.manufacturerName || '알 수 없음',
        productName: device.productName || 'ANT+ USB 수신기'
      };
      updateANTUSBStatusUI('connected', `${deviceInfo.productName} 연결됨`, deviceInfo);
      return device;
    }
    
    // 디바이스 열기 (이미 열려있으면 오류 발생할 수 있으므로 try-catch)
    console.log('[ANT+ USB 자동 연결] 디바이스 열기 시도...');
    try {
      if (!isOpened) {
        await device.open();
        console.log('[ANT+ USB 자동 연결] 디바이스 열기 성공');
      } else {
        console.log('[ANT+ USB 자동 연결] 디바이스가 이미 열려있음');
      }
    } catch (openError) {
      // 이미 열려있는 경우 무시
      const errorMsg = openError.message || openError.toString();
      if (errorMsg.includes('already') || errorMsg.includes('열려') || errorMsg.includes('open')) {
        console.log('[ANT+] 디바이스가 이미 열려있음 (오류 무시)');
        // 열림 상태 다시 확인
        try {
          isOpened = device.opened;
          if (isOpened) {
            console.log('[ANT+] 디바이스 열림 상태 확인됨');
          }
        } catch (e) {
          console.warn('[ANT+] 디바이스 열림 상태 확인 실패:', e);
        }
      } else {
        console.error('[ANT+ USB 자동 연결] 디바이스 열기 실패:', openError);
        throw openError;
      }
    }
    
    // 디바이스 구성 확인 및 선택
    console.log('[ANT+ USB 자동 연결] 디바이스 구성 확인 중...');
    const configurations = device.configurations;
    if (configurations.length === 0) {
      throw new Error('디바이스 구성이 없습니다.');
    }
    console.log('[ANT+ USB 자동 연결] 발견된 구성 수:', configurations.length);
    
    // 첫 번째 구성 선택
    const configNumber = configurations[0].configurationValue || 1;
    console.log('[ANT+ USB 자동 연결] 구성 선택 시도 (번호:', configNumber, ')');
    try {
      await device.selectConfiguration(configNumber);
      console.log('[ANT+ USB 자동 연결] 구성 선택 성공');
    } catch (configError) {
      // 이미 선택된 구성이면 무시
      const errorMsg = configError.message || configError.toString();
      if (errorMsg.includes('already') || errorMsg.includes('선택') || errorMsg.includes('selected')) {
        console.log('[ANT+ USB 자동 연결] 구성이 이미 선택됨 (오류 무시)');
      } else {
        console.error('[ANT+ USB 자동 연결] 구성 선택 오류:', configError);
        throw configError;
      }
    }
    
    // 인터페이스 찾기
    console.log('[ANT+ USB 자동 연결] 인터페이스 찾기 중...');
    const interfaces = configurations[0].interfaces;
    console.log('[ANT+ USB 자동 연결] 발견된 인터페이스 수:', interfaces.length);
    let targetInterface = null;
    
    for (let i = 0; i < interfaces.length; i++) {
      const intf = interfaces[i];
      const alt = intf.alternates.find(alt => 
        alt.endpoints.some(ep => (ep.type === 'interrupt' || ep.type === 'bulk'))
      );
      if (alt) {
        targetInterface = { interfaceNumber: intf.interfaceNumber, alternate: alt };
        console.log('[ANT+ USB 자동 연결] 인터페이스 발견:', intf.interfaceNumber);
        break;
      }
    }
    
    if (!targetInterface) {
      targetInterface = interfaces.find(i => i.interfaceNumber === 0);
      if (!targetInterface) {
        throw new Error('ANT+ 인터페이스를 찾을 수 없습니다.');
      }
      targetInterface = {
        interfaceNumber: targetInterface.interfaceNumber,
        alternate: targetInterface.alternates[0]
      };
      console.log('[ANT+ USB 자동 연결] 기본 인터페이스 사용:', targetInterface.interfaceNumber);
    }
    
    // 인터페이스 클레임 (이미 클레임된 경우 오류 발생할 수 있음)
    console.log('[ANT+ USB 자동 연결] 인터페이스 클레임 시도 (번호:', targetInterface.interfaceNumber, ')');
    try {
      await device.claimInterface(targetInterface.interfaceNumber);
      console.log('[ANT+ USB 자동 연결] 인터페이스 클레임 성공');
    } catch (claimError) {
      // 이미 클레임된 경우 무시
      const errorMsg = claimError.message || claimError.toString();
      if (errorMsg.includes('already') || errorMsg.includes('클레임') || errorMsg.includes('claimed')) {
        console.log('[ANT+ USB 자동 연결] 인터페이스가 이미 클레임됨 (오류 무시)');
      } else {
        console.error('[ANT+ USB 자동 연결] 인터페이스 클레임 오류:', claimError);
        throw claimError;
      }
    }
    
    // 엔드포인트 찾기
    console.log('[ANT+ USB 자동 연결] 엔드포인트 찾기 중...');
    const inEndpoint = targetInterface.alternate.endpoints.find(
      e => e.direction === 'in' && (e.type === 'interrupt' || e.type === 'bulk')
    );
    const outEndpoint = targetInterface.alternate.endpoints.find(
      e => e.direction === 'out' && (e.type === 'interrupt' || e.type === 'bulk')
    );
    
    if (!inEndpoint || !outEndpoint) {
      console.error('[ANT+ USB 자동 연결] 엔드포인트 찾기 실패:', {
        inEndpoint: inEndpoint ? inEndpoint.endpointNumber : null,
        outEndpoint: outEndpoint ? outEndpoint.endpointNumber : null,
        availableEndpoints: targetInterface.alternate.endpoints.map(e => ({
          number: e.endpointNumber,
          direction: e.direction,
          type: e.type
        }))
      });
      throw new Error('ANT+ 엔드포인트를 찾을 수 없습니다.');
    }
    console.log('[ANT+ USB 자동 연결] 엔드포인트 발견:', {
      in: inEndpoint.endpointNumber,
      out: outEndpoint.endpointNumber
    });
    
    // 전역 상태에 저장
    console.log('[ANT+ USB 자동 연결] 전역 상태에 저장 중...');
    window.antState.usbDevice = device;
    window.antState.inEndpoint = inEndpoint.endpointNumber;
    window.antState.outEndpoint = outEndpoint.endpointNumber;
    window.antState.interfaceNumber = targetInterface.interfaceNumber;
    
    // ANT+ 초기화 메시지 전송
    console.log('[ANT+ USB 자동 연결] ANT+ 초기화 시작...');
    try {
      await initializeANT();
      console.log('[ANT+ USB 자동 연결] ANT+ 초기화 성공');
    } catch (initError) {
      console.warn('[ANT+ USB 자동 연결] 초기화 오류 (무시하고 계속):', initError);
      // 초기화 오류는 무시하고 계속 진행
    }
    
    console.log('[ANT+ USB 스틱] 자동 연결 성공', {
      vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
      productId: '0x' + device.productId.toString(16).toUpperCase(),
      interface: targetInterface.interfaceNumber,
      inEndpoint: inEndpoint.endpointNumber,
      outEndpoint: outEndpoint.endpointNumber
    });
    
    // 연결 상태 최종 확인
    console.log('[ANT+ USB 자동 연결] 연결 상태 최종 확인 중...');
    let finalOpened = false;
    try {
      finalOpened = device.opened;
      console.log('[ANT+ USB 자동 연결] 최종 열림 상태:', finalOpened);
    } catch (e) {
      console.warn('[ANT+ USB 자동 연결] 최종 열림 상태 확인 실패:', e);
      finalOpened = false;
    }
    
    if (!finalOpened) {
      console.error('[ANT+ USB 자동 연결] 디바이스가 열리지 않았습니다.');
      throw new Error('디바이스가 열리지 않았습니다.');
    }
    
    // 상태 업데이트
    const deviceInfo = {
      vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
      productId: '0x' + device.productId.toString(16).toUpperCase(),
      manufacturerName: device.manufacturerName || '알 수 없음',
      productName: device.productName || 'ANT+ USB 수신기'
    };
    updateANTUSBStatusUI('connected', `${deviceInfo.productName} 연결됨`, deviceInfo);
    
    console.log('[ANT+ USB 스틱] 자동 연결 완료 및 상태 업데이트됨');
    
    return device;
  } catch (error) {
    console.error('[ANT+ USB 스틱 자동 연결 오류]', error);
    console.error('[ANT+ USB 스틱 자동 연결 오류 상세]', {
      name: error.name,
      message: error.message,
      stack: error.stack,
      vendorId: device ? '0x' + device.vendorId.toString(16).toUpperCase() : 'N/A',
      productId: device ? '0x' + device.productId.toString(16).toUpperCase() : 'N/A'
    });
    throw error;
  }
}

/**
 * USB 수신기 직접 연결 (권한 요청)
 */
async function connectUSBStickDirectly() {
  const statusText = document.getElementById('antUSBStatusText');
  const connectButton = document.getElementById('btnConnectUSBStick');
  
  if (connectButton) connectButton.disabled = true;
  if (statusText) statusText.textContent = 'USB 수신기 연결 중...';
  
  try {
    // 사용자 제스처 컨텍스트에서 즉시 requestDevice 호출
    const devicePromise = requestANTUSBDevice();
    await connectANTUSBStickWithDevice(devicePromise);
    
    // 연결 성공 시 상태 업데이트
    await checkANTUSBStatus();
    
    if (typeof showToast === 'function') {
      showToast('USB 수신기 연결 완료');
    }
  } catch (error) {
    console.error('[USB 수신기 연결 오류]', error);
    
    if (error.name === 'SecurityError' || error.message.includes('접근 권한')) {
      if (statusText) {
        statusText.textContent = '권한 오류: 버튼을 다시 클릭해주세요';
      }
    } else if (error.name === 'NotFoundError') {
      if (statusText) {
        statusText.textContent = 'USB 수신기를 찾을 수 없습니다. USB 포트를 확인하세요';
      }
    } else {
      if (statusText) {
        statusText.textContent = '연결 실패: ' + (error.message || '알 수 없는 오류');
      }
    }
    
    // 상태 다시 확인
    await checkANTUSBStatus();
    
    if (typeof showToast === 'function') {
      showToast('USB 수신기 연결 실패: ' + (error.message || '알 수 없는 오류'));
    }
  } finally {
    if (connectButton) connectButton.disabled = false;
  }
}

/**
 * ANT+ USB 상태 UI 업데이트
 */
function updateANTUSBStatusUI(status, message, deviceInfo) {
  const statusIcon = document.getElementById('antUSBStatusIcon');
  const statusText = document.getElementById('antUSBStatusText');
  const statusContainer = document.getElementById('antUSBStatus');
  
  if (!statusIcon || !statusText) return;
  
  // 상태에 따른 아이콘 색상 및 배경색 설정
  switch (status) {
    case 'connected':
      statusIcon.style.background = '#28a745';
      statusIcon.style.boxShadow = '0 0 8px rgba(40, 167, 69, 0.6)';
      if (statusContainer) {
        statusContainer.style.background = '#d4edda';
        statusContainer.style.border = '1px solid #c3e6cb';
      }
      statusText.style.color = '#155724';
      break;
    case 'available':
      statusIcon.style.background = '#ffc107';
      statusIcon.style.boxShadow = '0 0 8px rgba(255, 193, 7, 0.6)';
      if (statusContainer) {
        statusContainer.style.background = '#fff3cd';
        statusContainer.style.border = '1px solid #ffeaa7';
      }
      statusText.style.color = '#856404';
      break;
    case 'not_found':
      statusIcon.style.background = '#dc3545';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f8d7da';
        statusContainer.style.border = '1px solid #f5c6cb';
      }
      statusText.style.color = '#721c24';
      break;
    case 'not_supported':
      statusIcon.style.background = '#6c757d';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#e2e3e5';
        statusContainer.style.border = '1px solid #d6d8db';
      }
      statusText.style.color = '#383d41';
      break;
    case 'error':
      statusIcon.style.background = '#dc3545';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f8d7da';
        statusContainer.style.border = '1px solid #f5c6cb';
      }
      statusText.style.color = '#721c24';
      break;
    default:
      statusIcon.style.background = '#999';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f0f0f0';
        statusContainer.style.border = '1px solid #ddd';
      }
      statusText.style.color = '#666';
  }
  
  // 메시지 업데이트
  let displayMessage = message;
  if (deviceInfo && deviceInfo.productName) {
    displayMessage = message;
  }
  statusText.textContent = displayMessage;
  
  // 디바이스 정보가 있으면 툴팁에 표시
  if (deviceInfo) {
    statusText.title = `제조사: ${deviceInfo.manufacturerName}\n제품: ${deviceInfo.productName}\nVendor ID: ${deviceInfo.vendorId}\nProduct ID: ${deviceInfo.productId}`;
  } else {
    statusText.title = '';
  }
}

/**
 * ANT+ USB 수신기 연결 상태 확인
 */
async function checkANTUSBStatus() {
  const statusIcon = document.getElementById('antUSBStatusIcon');
  const statusText = document.getElementById('antUSBStatusText');
  const refreshButton = document.getElementById('btnRefreshUSBStatus');
  
  if (!statusIcon || !statusText) return;
  
  // 새로고침 버튼 비활성화
  if (refreshButton) refreshButton.disabled = true;
  
  try {
    // 이미 연결된 디바이스 확인
    if (window.antState.usbDevice) {
      try {
        // 디바이스가 여전히 열려있는지 확인
        if (window.antState.usbDevice.opened) {
          const deviceInfo = {
            vendorId: '0x' + window.antState.usbDevice.vendorId.toString(16).toUpperCase(),
            productId: '0x' + window.antState.usbDevice.productId.toString(16).toUpperCase(),
            manufacturerName: window.antState.usbDevice.manufacturerName || '알 수 없음',
            productName: window.antState.usbDevice.productName || 'ANT+ USB 수신기'
          };
          updateANTUSBStatusUI('connected', 'USB 수신기 연결됨', deviceInfo);
          if (refreshButton) refreshButton.disabled = false;
          return;
        }
      } catch (error) {
        // 디바이스가 연결 해제된 경우
        window.antState.usbDevice = null;
      }
    }
    
    // Web USB API로 이미 권한이 부여된 디바이스 목록 확인
    if (navigator.usb && typeof navigator.usb.getDevices === 'function') {
      const devices = await navigator.usb.getDevices();
      
      // ANT+ USB 스틱 찾기 (Vendor ID로 필터링)
      const antDevices = devices.filter(device => {
        const vendorId = device.vendorId;
        return vendorId === 0x0fcf || vendorId === 0x04d8 || vendorId === 0x0483;
      });
      
      if (antDevices.length > 0) {
        const device = antDevices[0];
        const deviceInfo = {
          vendorId: '0x' + device.vendorId.toString(16).toUpperCase(),
          productId: '0x' + device.productId.toString(16).toUpperCase(),
          manufacturerName: device.manufacturerName || '알 수 없음',
          productName: device.productName || 'ANT+ USB 수신기'
        };
        
        // 디바이스가 열려있는지 확인
        let isOpened = false;
        try {
          isOpened = device.opened;
        } catch (e) {
          isOpened = false;
        }
        
        if (isOpened) {
          updateANTUSBStatusUI('connected', `${deviceInfo.productName} 연결됨`, deviceInfo);
        } else {
          updateANTUSBStatusUI('available', `${deviceInfo.productName} 감지됨 (연결 필요)`, deviceInfo);
        }
      } else {
        updateANTUSBStatusUI('not_found', 'USB 수신기를 찾을 수 없습니다', null);
      }
    } else {
      updateANTUSBStatusUI('not_supported', 'Web USB API를 지원하지 않습니다', null);
    }
  } catch (error) {
    console.error('[ANT+ USB 상태 확인 오류]', error);
    updateANTUSBStatusUI('error', '상태 확인 실패: ' + (error.message || '알 수 없는 오류'), null);
  } finally {
    if (refreshButton) refreshButton.disabled = false;
  }
}

/**
 * ANT+ USB 상태 UI 업데이트
 */
function updateANTUSBStatusUI(status, message, deviceInfo) {
  const statusIcon = document.getElementById('antUSBStatusIcon');
  const statusText = document.getElementById('antUSBStatusText');
  const statusContainer = document.getElementById('antUSBStatus');
  
  if (!statusIcon || !statusText) return;
  
  // 상태에 따른 아이콘 색상 및 배경색 설정
  switch (status) {
    case 'connected':
      statusIcon.style.background = '#28a745';
      statusIcon.style.boxShadow = '0 0 8px rgba(40, 167, 69, 0.6)';
      if (statusContainer) {
        statusContainer.style.background = '#d4edda';
        statusContainer.style.border = '1px solid #c3e6cb';
      }
      statusText.style.color = '#155724';
      break;
    case 'available':
      statusIcon.style.background = '#ffc107';
      statusIcon.style.boxShadow = '0 0 8px rgba(255, 193, 7, 0.6)';
      if (statusContainer) {
        statusContainer.style.background = '#fff3cd';
        statusContainer.style.border = '1px solid #ffeaa7';
      }
      statusText.style.color = '#856404';
      break;
    case 'not_found':
      statusIcon.style.background = '#dc3545';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f8d7da';
        statusContainer.style.border = '1px solid #f5c6cb';
      }
      statusText.style.color = '#721c24';
      break;
    case 'not_supported':
      statusIcon.style.background = '#6c757d';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#e2e3e5';
        statusContainer.style.border = '1px solid #d6d8db';
      }
      statusText.style.color = '#383d41';
      break;
    case 'error':
      statusIcon.style.background = '#dc3545';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f8d7da';
        statusContainer.style.border = '1px solid #f5c6cb';
      }
      statusText.style.color = '#721c24';
      break;
    default:
      statusIcon.style.background = '#999';
      statusIcon.style.boxShadow = 'none';
      if (statusContainer) {
        statusContainer.style.background = '#f0f0f0';
        statusContainer.style.border = '1px solid #ddd';
      }
      statusText.style.color = '#666';
  }
  
  // 메시지 업데이트
  let displayMessage = message;
  if (deviceInfo && deviceInfo.productName) {
    displayMessage = message;
  }
  statusText.textContent = displayMessage;
  
  // 디바이스 정보가 있으면 툴팁에 표시
  if (deviceInfo) {
    statusText.title = `제조사: ${deviceInfo.manufacturerName}\n제품: ${deviceInfo.productName}\nVendor ID: ${deviceInfo.vendorId}\nProduct ID: ${deviceInfo.productId}`;
  } else {
    statusText.title = '';
  }
}

// 화면 전환 시 초기화
if (typeof window.showScreen === 'function') {
  const originalShowScreen = window.showScreen;
  window.showScreen = function(id, skipHistory) {
    originalShowScreen(id, skipHistory);
    
    if (id === 'rollerRaceDashboardScreen') {
      setTimeout(() => {
        initRollerRaceDashboard();
      }, 100);
    }
  };
}





// =========================================================================
// [최종 강제 표시 패치] 조건 검사 없이 무조건 화면에 센서 표시
// =========================================================================



// 4. 선택 함수 (입력창 연동)
function selectANTDevice(deviceId, deviceName) {
  const currentTargetId = window.currentTargetSpeedometerId;
  
  // 중복 체크: 다른 트랙에 이미 지정된 디바이스인지 확인 (트랙1~10만 체크)
  const existingSpeedometer = window.rollerRaceState.speedometers.find(
    s => s.id >= 1 && s.id <= 10 && s.deviceId == deviceId && s.deviceId && s.id !== currentTargetId
  );
  
  if (existingSpeedometer) {
    // 이미 다른 트랙에 지정된 경우
    const existingTrackName = `트랙${existingSpeedometer.id}`;
    if (typeof showToast === 'function') {
      showToast(`이미 ${existingTrackName}에 지정된 센서입니다. 기존 트랙에서 삭제 후 다시 시도해주세요.`, 'error');
    }
    return;
  }
  
  const input = document.getElementById('speedometerDeviceId');
  if (input) {
      input.value = deviceId;
      input.style.backgroundColor = '#d4edda'; // 녹색 깜빡임
      setTimeout(() => input.style.backgroundColor = '', 300);
      
      // 토스트 알림
      if (typeof showToast === 'function') showToast(`${deviceId} 선택됨`);
  }
}




// =========================================================================
// [최종 마스터 패치] 센서 데이터 강제 처리 및 화면 표시 통합 모듈
// (이 코드가 파일의 맨 마지막에 위치해야 합니다)
// =========================================================================

// 1. 데이터 수신 버퍼 처리 (함수 이름 혼동 방지를 위해 두 가지 이름 모두 정의)
let masterRxBuffer = new Uint8Array(0);

// 기존 코드에서 어떤 이름을 쓰든 이 로직이 실행되도록 연결
window.processBuffer = processMasterBuffer;
window.processIncomingData = processMasterBuffer;

function processMasterBuffer(newData) {
  if (!newData || newData.length === 0) return;
  
  rrAntLog(`[Race] processMasterBuffer 호출: newData.length=${newData.length}, masterRxBuffer.length=${masterRxBuffer.length}`);
  
  // 버퍼 병합
  const combined = new Uint8Array(masterRxBuffer.length + newData.length);
  combined.set(masterRxBuffer);
  combined.set(newData, masterRxBuffer.length);
  masterRxBuffer = combined;

  let processedCount = 0;
  while (masterRxBuffer.length >= 4) {
    const syncIndex = masterRxBuffer.indexOf(0xA4);
    if (syncIndex === -1) {
      if (masterRxBuffer.length > 256) {
        console.warn('[Race] Sync 바이트를 찾을 수 없어 버퍼 초기화');
        masterRxBuffer = new Uint8Array(0); // 너무 쌓이면 비움
      }
      break;
    }
    if (syncIndex > 0) {
      rrAntLog(`[Race] Sync 바이트 앞부분 ${syncIndex}바이트 제거`);
      masterRxBuffer = masterRxBuffer.slice(syncIndex); // Sync 앞부분 제거
      continue;
    }

    const length = masterRxBuffer[1];
    const totalLen = length + 4; // ANT+ 패킷 길이 계산

    if (masterRxBuffer.length < totalLen) {
      // console.log(`[Race] 패킷 대기 중: 현재=${masterRxBuffer.length}, 필요=${totalLen}`);
      break; // 데이터 대기
    }

    // 패킷 추출
    const packet = masterRxBuffer.slice(0, totalLen);
    masterRxBuffer = masterRxBuffer.slice(totalLen);
    
    processedCount++;
    rrAntLog(`[Race] 패킷 추출: msgId=0x${packet[2]?.toString(16)}, packet.length=${packet.length}, 처리된 패킷 수=${processedCount}`);

    // [핵심] 메시지 처리기로 전달
    routeANTMessage(packet);
  }
  
  if (processedCount > 0) {
    rrAntLog(`[Race] processMasterBuffer 완료: ${processedCount}개 패킷 처리, 남은 버퍼=${masterRxBuffer.length}바이트`);
  }
}

// 2. 메시지 라우팅 (Wrapper 해제 및 데이터 분배)
function routeANTMessage(packet) {
  if (!packet || packet.length < 4) {
    console.warn('[Race] routeANTMessage: 패킷이 너무 짧음', packet?.length);
    return;
  }
  
  const msgId = packet[2];
  const payload = packet.slice(3, packet.length - 1);
  
  rrAntLog(`[Race] routeANTMessage: msgId=0x${msgId.toString(16)}, payload.length=${payload.length}, packet.length=${packet.length}`);

  // Tacx Wrapper (0xAE) 해제
  if (msgId === 0xAE && payload.length > 1 && payload[1] === 0xA4) {
      rrAntLog('[Race] Wrapper 해제');
      processMasterBuffer(payload.slice(1)); // 내부 데이터 재처리
      return;
  }

  // 2026-11-22 수신 통계(가벼운 카운터): 분 단위로 블랙박스에 남겨 '센서만 사라졌는지/형식이 바뀌었는지/스틱이 리셋됐는지' 구분
  const __st = window.__rrMsgStat || (window.__rrMsgStat = { n: 0, spd: 0, shortN: 0, other: {} });
  if (msgId === 0x4E) __st.n++;
  else {
    __st.other[msgId] = (__st.other[msgId] || 0) + 1;
    // 스틱이 스스로 리셋되면 시작 메시지(0x6F)가 온다 → 스캔 설정이 사라진 것이므로 즉시 기록하고 재설정
    if (msgId === 0x6F) { rrBB('stick-reset-msg', '스틱 시작 메시지(0x6F) 수신 payload=' + Array.from(payload).join(',')); window.__rrStickReset = Date.now();
      // 우리가 보낸 Reset(초기화 중)이 아닌데 스틱이 스스로 리셋됐다면(전원 순간 저하·펌웨어 재시작) 스캔 설정이 사라졌으므로 바로 다시 설정
      if (!window.antState.isInitializing && !window.__rrRearmBusy) setTimeout(function () { if (!window.antState.isInitializing) rrRearmScanNoReset(); }, 600);
    }
    else if (msgId === 0x40 && payload.length >= 3 && payload[2] !== 0x00 && (__st.other['e' + payload[2]] = (__st.other['e' + payload[2]] || 0) + 1) <= 2) rrBB('ant-event', 'ch' + payload[0] + ' msg0x' + payload[1].toString(16) + ' code0x' + payload[2].toString(16));
  }
  // 센서 데이터 (0x4E) 처리
  if (msgId === 0x4E) {
      rrAntLog(`[Race] Broadcast Data (0x4E) 처리: payload.length=${payload.length}`);
      
      // 현재 화면 확인 (Training 화면이면 Training의 parseIndoorSensorPayload 호출)
      const currentScreen = document.querySelector('.screen.active');
      const isTrainingScreen = currentScreen && currentScreen.id === 'indoorTrainingDashboardScreen';
      if (isTrainingScreen && typeof window.parseIndoorSensorPayload === 'function') {
        // Training 화면에서는 Training의 parseIndoorSensorPayload 호출 (Race와 독립적으로 구동)
        window.parseIndoorSensorPayload(payload);
      } else {
        // Race 화면에서는 Race의 handleBroadcastData 호출
        handleBroadcastData(payload);
      }
  } else {
      rrAntLog(`[Race] 알 수 없는 메시지 ID: 0x${msgId.toString(16)}`);
  }
}

// 3. 데이터 해석 및 ID 추출 (구형 센서 0x78 완벽 지원)
// OLD 버전과 동일하게 processSpeedCadenceData를 통해 가민 필터 적용
// Training 모드의 심박계 데이터는 처리하지 않도록 Race 모드에서만 동작
function handleBroadcastData(payload) {
  if (payload.length < 9) return;
  if (payload.length < 13 && window.__rrMsgStat) window.__rrMsgStat.shortN++; // 확장 정보(기기 ID)가 없는 형식 — 속도계로 인식되지 않음
  
  // 현재 화면 확인 (Training 화면이면 처리하지 않음)
  const currentScreen = document.querySelector('.screen.active');
  const isTrainingScreen = currentScreen && currentScreen.id === 'indoorTrainingDashboardScreen';
  if (isTrainingScreen) {
    // Training 화면에서는 Training의 parseIndoorSensorPayload가 처리하도록 함
    return;
  }
  
  const antData = payload.slice(1, 9); 
  
  // Extended Data (ID 정보) 확인
  if (payload.length >= 13) {
    const flag = payload[9];
    
    // 0x80 비트가 있거나, 길이가 충분하면 ID가 있다고 가정
    if ((flag & 0x80) || payload.length > 12) { 
      const idLow = payload[10];
      const idHigh = payload[11];
      const deviceType = payload[12]; // 0x78(구형속도), 0x7B(신형속도), 0x7D(심박계) 등
      const transType = payload[13];
      
      // ID 계산
      const extendedId = ((transType & 0xF0) << 12) | (idHigh << 8) | idLow;
      
      // Race 모드에서만 속도계(0x79, 0x7A, 0x7B, 0x78) 처리
      // 심박계(0x7D)는 Training 모드에서만 처리
      if (deviceType === 0x79 || deviceType === 0x7A || deviceType === 0x7B || deviceType === 0x78) {
        // 목록 추가 및 데이터 업데이트 (processSpeedCadenceData를 통해 가민 필터 적용)
        if (window.__rrMsgStat) window.__rrMsgStat.spd++;
        addFoundDeviceToUI(extendedId, deviceType);
        updateSpeedometerDataInternal(extendedId, antData);
      }
    }
  }
}

// 4. 화면 목록에 강제 추가 (필터 완화)
function addFoundDeviceToUI(deviceId, deviceType) {
  // 0x78 (Bike Speed Sensor) 필수 포함
  const validTypes = [0x79, 0x7A, 0x7B, 0x78, 0x0B]; 
  
  // 타입이 리스트에 없어도 일단 로그 남기고 추가 시도 (강제 표시)
  if (!validTypes.includes(deviceType)) {
      console.log(`[UI] 새로운 타입 센서 발견: ${deviceId} (Type: 0x${deviceType.toString(16)})`);
  }

  // 중복 방지
  const existing = window.antState.foundDevices.find(d => d.deviceNumber === deviceId);
  if (existing) return;

  console.log(`[UI] 목록 추가 성공: ${deviceId}`);

  let typeName = '알 수 없음';
  if (deviceType === 0x79) typeName = '콤보 센서';
  else if (deviceType === 0x7B) typeName = '속도 센서 (New)';
  else if (deviceType === 0x78) typeName = '속도 센서 (Old)'; // 사용자님 센서
  else if (deviceType === 0x7A) typeName = '케이던스';
  
  const device = {
    deviceNumber: deviceId,
    name: `ANT+ ${typeName}`,
    id: deviceId,
    type: typeName
  };
  
  window.antState.foundDevices.push(device);
  displayANTDevices(window.antState.foundDevices);
}

// 5. 화면 그리기 (DOM 강제 주입)
function displayANTDevices(devices) {
  const list = document.getElementById('antDeviceList');
  if (!list) return;

  // 숨겨진 목록 강제 표시
  if (list.parentElement && list.parentElement.classList.contains('hidden')) {
      list.parentElement.classList.remove('hidden');
  }

  if (devices.length === 0) return;
  
  // 현재 페어링 중인 트랙 ID 가져오기
  const currentTargetId = window.currentTargetSpeedometerId;
  
  let html = '<div style="display:flex;flex-direction:column;gap:5px; max-height:200px; overflow-y:auto;">';
  devices.forEach(d => {
    // 이미 다른 트랙에 지정된 디바이스인지 확인 (트랙1~10만 체크)
    const existingSpeedometer = window.rollerRaceState.speedometers.find(
      s => s.id >= 1 && s.id <= 10 && s.deviceId == d.deviceNumber && s.deviceId && s.id !== currentTargetId
    );
    
    const isAssigned = !!existingSpeedometer;
    const assignedTrack = existingSpeedometer ? `트랙${existingSpeedometer.id}` : '';
    const isCurrentDevice = currentTargetId && window.rollerRaceState.speedometers.find(
      s => s.id >= 1 && s.id <= 10 && s.id === currentTargetId && s.deviceId == d.deviceNumber
    );
    
    // 현재 트랙에 이미 지정된 디바이스이거나 사용 가능한 경우만 활성화
    const isEnabled = isCurrentDevice || !isAssigned;
    
    html += `
      <div style="padding:10px; border:1px solid ${isEnabled ? '#007bff' : '#ccc'}; background:${isEnabled ? '#eef6fc' : '#f5f5f5'}; border-radius:5px; cursor:${isEnabled ? 'pointer' : 'not-allowed'}; display:flex; justify-content:space-between; align-items:center; opacity:${isEnabled ? '1' : '0.6'};"
           onclick="${isEnabled ? `selectANTDevice('${d.deviceNumber}', '${d.name}')` : ''}">
        <div>
            <div style="font-weight:bold; color:${isEnabled ? '#0056b3' : '#999'};">
              ${d.name}
              ${isAssigned && !isCurrentDevice ? ` <span style="color:#dc3545; font-size:11px;">(이미 ${assignedTrack}에 지정됨)</span>` : ''}
              ${isCurrentDevice ? ` <span style="color:#28a745; font-size:11px;">(현재 트랙)</span>` : ''}
            </div>
            <div style="font-size:12px; color:${isEnabled ? '#555' : '#999'};">ID: ${d.deviceNumber}</div>
        </div>
        <button style="background:${isEnabled ? '#007bff' : '#ccc'}; color:white; border:none; padding:5px 10px; border-radius:3px; cursor:${isEnabled ? 'pointer' : 'not-allowed'};" ${isEnabled ? '' : 'disabled'}>${isEnabled ? '선택' : '사용중'}</button>
      </div>
    `;
  });
  html += '</div>';
  list.innerHTML = html;
}

// 6. 내부 데이터 업데이트 헬퍼
function updateSpeedometerDataInternal(deviceId, antData) {
  const speedometer = window.rollerRaceState.speedometers.find(s => s.deviceId == deviceId);
  if (speedometer) {
    // 센서 데이터를 받으면 연결됨 상태로 업데이트 (초록색)
    speedometer.lastPacketTime = Date.now();
    // 수신률 진단용: 최근 10초 패킷 시각 (가벼운 배열, 트랙당 약 40개)
    const __pt = speedometer.pktTimes || (speedometer.pktTimes = []);
    __pt.push(speedometer.lastPacketTime);
    while (__pt.length && speedometer.lastPacketTime - __pt[0] > 10000) __pt.shift();
    speedometer.connected = true;
    if(typeof updateSpeedometerConnectionStatus === 'function') {
      updateSpeedometerConnectionStatus(speedometer.id, true, 'connected');
    }
    if(typeof processSpeedCadenceData === 'function') processSpeedCadenceData(speedometer.deviceId, antData);
  }
}

// 7. 선택 함수 (입력창 연동)
window.selectANTDevice = function(deviceId, deviceName) {
  const currentTargetId = window.currentTargetSpeedometerId;
  
  // 중복 체크: 다른 트랙에 이미 지정된 디바이스인지 확인 (트랙1~10만 체크)
  const existingSpeedometer = window.rollerRaceState.speedometers.find(
    s => s.id >= 1 && s.id <= 10 && s.deviceId == deviceId && s.deviceId && s.id !== currentTargetId
  );
  
  if (existingSpeedometer) {
    // 이미 다른 트랙에 지정된 경우
    const existingTrackName = `트랙${existingSpeedometer.id}`;
    if (typeof showToast === 'function') {
      showToast(`이미 ${existingTrackName}에 지정된 센서입니다. 기존 트랙에서 삭제 후 다시 시도해주세요.`, 'error');
    }
    return;
  }
  
  const input = document.getElementById('speedometerDeviceId');
  if (input) {
      input.value = deviceId;
      input.style.backgroundColor = '#d4edda';
      setTimeout(() => input.style.backgroundColor = '', 300);
  }
  if (typeof showToast === 'function') showToast(`${deviceId} 선택됨`);
};

/**
 * 경기 데이터 저장 시작 (5초마다 저장)
 */
function startRaceDataSaving() {
  // 기존 타이머가 있으면 정리
  if (window.rollerRaceState.dataSaveTimer) {
    clearInterval(window.rollerRaceState.dataSaveTimer);
    window.rollerRaceState.dataSaveTimer = null;
  }
  
  // 즉시 한 번 저장
  saveRaceDataSnapshot();
  
  // 5초마다 저장
  window.rollerRaceState.dataSaveTimer = setInterval(() => {
    if (window.rollerRaceState.raceState === 'running') {
      saveRaceDataSnapshot();
    }
  }, 5000);
}

/**
 * 경기 데이터 저장 정지
 */
function stopRaceDataSaving() {
  if (window.rollerRaceState.dataSaveTimer) {
    clearInterval(window.rollerRaceState.dataSaveTimer);
    window.rollerRaceState.dataSaveTimer = null;
  }
}

/**
 * 센서 연결 상태 주기적 체크 시작 (1초마다)
 */
/**
 * 센서 연결 및 주행 상태 주기적 체크 (정지 감지 강화)
 */
/**
 * 센서 연결 및 정지 상태 주기적 체크 (대기 중 정지 감지 포함)
 */
function startConnectionStatusCheck() {
  if (window.rollerRaceState.connectionStatusCheckTimer) {
    clearInterval(window.rollerRaceState.connectionStatusCheckTimer);
  }
  
  // 주기를 1000ms -> 200ms로 변경 (반응성 강화)
  window.rollerRaceState.connectionStatusCheckTimer = setInterval(() => {
    const now = Date.now();
    
    // 수신기 연결 상태 체크 및 업데이트
    const isReceiverActive = window.antState.usbDevice && window.antState.usbDevice.opened;
    const previousStatus = window.rollerRaceState.lastReceiverStatus;
    const currentStatus = isReceiverActive 
      ? (window.rollerRaceState.speedometers.some(s => s.id >= 1 && s.id <= 10 && s.deviceId && s.deviceId.trim() !== '') ? 'active-paired' : 'active') 
      : 'inactive';
    
    // 수신기 연결 상태가 변경되었으면 버튼 상태 업데이트
    if (previousStatus !== currentStatus) {
      updateReceiverButtonStatus();
    }
    
    window.rollerRaceState.speedometers.forEach(speedometer => {
      if (!speedometer || !speedometer.deviceId) return;
      if (speedometer.__phoneLive && now - speedometer.__phoneAt < 5000) return; // 휴대폰 우선 트랙은 rollerRaceRoom.js 가 관리
      try {

      // 1. 패킷 단절 체크 (5초간 무응답 시)
      const timeSinceLastPacket = now - (speedometer.lastPacketTime || 0);
      if (timeSinceLastPacket > 5000) {
        // 끊김 처리는 2초에 한 번만(매 200ms 전체 재그리기 방지)
        if (!speedometer.__toRun || now - speedometer.__toRun >= 2000) {
          speedometer.__toRun = now;
          updateSpeedometerConnectionStatus(speedometer.id, false, 'timeout');
          updateSpeedometerData(speedometer.id, 0, speedometer.totalDistance);
        }
        return;
      }

      // 2-a. 정지 확정 규칙 (2026-11-14): 새 휠 이벤트가 3초 이상 없으면(저속은 직전 이벤트 간격의 3배, 최대 5초) '바퀴 멈춤'으로 판단.
      //      3초는 ANT+ 패킷 유실·지터(수백 ms)보다 훨씬 길어 오탐이 없고, 휠 1회전이 3초 넘게 걸리는 2.5km/h 미만(표시가 거의 0)에서만 영향이 있다.
      //      정지 때만 작동 — 주행·감속 중의 표시 경로와 아래 기존 감속 로직은 변경하지 않았다.
      //      기존 감속이 currentSpeed 를 먼저 0 으로 만든 경우에도 표시 정지 신호는 켠다(표시 전용 플래그).
      if (speedometer.lastEventUpdate > 0) {
        const sinceEvt = now - speedometer.lastEventUpdate;
        const evtI = speedometer.lastEvtIntervalMs > 0 ? speedometer.lastEvtIntervalMs : 0; // 간격 기록이 없으면 고정 3초
        const stopThr = Math.min(5000, Math.max(3000, 3.0 * evtI)); // 저속(8km/h 미만)은 이벤트 간격의 3배(최대 5초)로 유실 여유 확대
        if (sinceEvt >= stopThr) {
          if (!speedometer.dispStopped || speedometer.currentSpeed > 0) {
            speedometer.dispStopped = true;           // 표시 전용: 3초 평균을 건너뛰고 빠르게 0 으로 (rrDisplayFrame)
            if (speedometer.currentSpeed > 0) {
              speedometer.filteredSpeed = 0;          // 재출발 첫 이벤트가 낡은 필터 값에 끌려 튀지 않도록 초기화
              speedometer.speedHistorySmoothed = [];
              speedometer.previousSpeed = 0;
              speedometer.acceleration = 0;
              speedometer.postStopFirst = true;       // 정지 후 첫 유효 이벤트는 변화율 제한기를 건너뜀(끊김 복귀 시 절반으로 표시되는 것 방지)
              updateSpeedometerData(speedometer.id, 0, speedometer.totalDistance);
              speedometer.lastDecelerationCheck = now;
            } else {
              speedometer.postStopFirst = true;
              updateSpeedometerNeedle(speedometer.id, 0); // 계산값은 이미 0 — 표시 루프만 깨워 정지 처리
            }
          }
          return;
        }
      }

      // 2. [솔루션 1 적용] 가변 감속 예측 로직
      if (speedometer.currentSpeed > 0) {
        const wheelSpec = rrWheelSpecFor(speedometer);
        const circumferenceM = wheelSpec.circumference / 1000;
        
        // 현재 속도에서 1회전에 걸려야 할 예상 시간
        const expectedInterval = (circumferenceM / (speedometer.currentSpeed / 3.6)) * 1000;
        const timeSinceLastEvent = now - (speedometer.lastEventUpdate || 0);

        // 예상 시간보다 1.5배 지연되면 즉시 감속 시작
        // [보완] 지수적 감쇠 처리 (바늘이 스르륵 멈추도록)
        // [수정] 센서 이벤트 지터(패킷 지연)로 인한 순간 0 급락 방지: 임계값 상향(예상 간격 2배, 최소 1.2초)
        if (timeSinceLastEvent > Math.max(expectedInterval * 2.0, 1200)) {
            // 경과 시간에 따른 자연스러운 감속. 직전 체크 이후 시간(dt)을 상한(400ms)으로 제한해
            // 오래된 기준점(lastDecelerationCheck) 때문에 한 번에 0으로 떨어지는 문제 제거
            const dt = Math.min(Math.max(now - (speedometer.lastDecelerationCheck || now), 0), 400);
            const decayFactor = Math.pow(0.5, (dt || 200) / 400); // 400ms마다 반감
            let predictedSpeed = speedometer.currentSpeed * decayFactor;
            
            if (predictedSpeed < 1.0) predictedSpeed = 0;
            
            updateSpeedometerData(speedometer.id, predictedSpeed, speedometer.totalDistance);
            speedometer.lastDecelerationCheck = now; // 시간 기준점 갱신
        }
      }
      } catch (eChk) { rrWarnThrottled('chk' + speedometer.id, '[Race] 트랙 ' + speedometer.id + ' 상태 체크 오류(계속):', eChk); }
    });
  }, 200); // 0.2초마다 정밀 감시
}

/* 안전망: 정지 판정 타이머가 어떤 경로로든 꺼져 있으면(화면이 보이는 동안) 되살린다 → 속도 0 판별이 멈추지 않음 */
setInterval(function () {
  try {
    const st = window.rollerRaceState, scr = document.getElementById('rollerRaceDashboardScreen');
    if (st && !st.connectionStatusCheckTimer && scr && scr.classList.contains('active')) startConnectionStatusCheck();
  } catch (e) {}
}, 2000);

/**
 * 센서 연결 상태 주기적 체크 정지
 */
function stopConnectionStatusCheck() {
  if (window.rollerRaceState.connectionStatusCheckTimer) {
    clearInterval(window.rollerRaceState.connectionStatusCheckTimer);
    window.rollerRaceState.connectionStatusCheckTimer = null;
  }
}

/**
 * 경기 데이터 스냅샷 저장
 */
function saveRaceDataSnapshot() {
  const timestamp = Date.now();
  const elapsedTime = window.rollerRaceState.totalElapsedTime || 0;
  
  const snapshot = {
    timestamp: timestamp,
    elapsedTime: elapsedTime,
    speedometers: window.rollerRaceState.speedometers.map(s => ({
      id: s.id,
      name: s.name,
      pairingName: s.pairingName,
      deviceId: s.deviceId,
      connected: s.connected,
      totalDistance: s.totalDistance,
      currentSpeed: s.currentSpeed,
      maxSpeed: s.maxSpeed,
      averageSpeed: s.averageSpeed,
      totalRevolutions: s.totalRevolutions
    }))
  };
  
  window.rollerRaceState.raceDataHistory.push(snapshot);
  
  // localStorage에 저장 (최근 100개만 유지)
  if (window.rollerRaceState.raceDataHistory.length > 100) {
    window.rollerRaceState.raceDataHistory.shift();
  }
  
  try {
    localStorage.setItem('rollerRaceDataHistory', JSON.stringify(window.rollerRaceState.raceDataHistory));
  } catch (error) {
    console.error('[경기 데이터 저장 오류]', error);
  }
}

/**
 * 2026-11-24 결과표 순위 비교기 (표시 정밀도 기준: 거리 0.01km·시간 1초 — 리포트에 같은 값으로 보이면 동률)
 *  - 거리 설정 레이스: 목표 거리 도달 경과시간(finishTime)이 작은 선수 우선(도달 선수가 미도달보다 우선),
 *    동일 시간이면 이동거리가 긴 선수, 그래도 같으면 평속이 높은 선수
 *  - 시간 설정 레이스: 이동거리가 긴 선수 우선, 동률이면 평속이 높은 선수
 *  - 그 외(설정 없음): 이동거리 → 평속
 */
function rrReportRankCmp(settings) {
  const st = settings || {};
  const distMode = !!st.endByDistance;
  const d2 = (v) => Math.round((Number(v) || 0) * 100);
  const t1 = (v) => (v === null || v === undefined || isNaN(Number(v))) ? Infinity : Math.round(Number(v));
  return (a, b) => {
    if (distMode) {
      const ta = t1(a.finishTime), tb = t1(b.finishTime);
      if (ta !== tb) return ta === Infinity ? 1 : tb === Infinity ? -1 : ta - tb;
    }
    const dd = d2(b.totalDistance) - d2(a.totalDistance);
    if (dd) return dd;
    const sd = (Number(b.averageSpeed) || 0) - (Number(a.averageSpeed) || 0);
    if (Math.abs(sd) > 1e-9) return sd;
    return Number(a.id) - Number(b.id);
  };
}

/**
 * 2026-11-20 단체(조별) 경기 결과 리포트 HTML — 조 순위(목표 거리 도착 순서, 미도착 조는 합산거리 순) 순으로
 * 조별 참가자 경기결과 리스트 + 조별 소합계. 조 안에서는 이동거리 큰 순.
 */
function rrBuildGroupReportHTML(settings) {
  const state = window.rollerRaceState;
  const total = state.totalElapsedTime || 0;
  const gf = state.groupFinish || {};
  const sps = state.speedometers || [];
  const fmt = (n, d) => (Number(n) > 0 ? Number(n).toFixed(d) : (0).toFixed(d));
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const groups = rrGroupStats().map((g) => {
    const members = g.tracks.map((id) => sps.find((s) => Number(s.id) === Number(id)))
      .filter((sp) => sp && (sp.deviceId || sp.pairingName || Number(sp.totalDistance) > 0));
    const f = gf[g.no];
    return { no: g.no, dist: g.dist, members: members, finish: f || null, don: rrDonTotal(g) };
  }).filter((g) => g.members.length > 0);
  // 2026-11-24: 전체 참가자 순위 — 첫 조가 목표 거리에 도달한 시점의 전체 선수 이동거리(스냅샷) 기준.
  //  같은 시점 거리가 같으면(0.01km) 그 시점 평속, 그래도 같으면 트랙 번호. 이후 다른 조의 남은 시간 기록은 순위에 영향 없음.
  //  스냅샷이 없으면(목표 미도달로 종료 등) 현재 이동거리·평속으로 대체.
  const snap = state.groupSnapshot && state.groupSnapshot.byId ? state.groupSnapshot : null;
  const snapOf = (sp) => (snap && snap.byId[sp.id]) ? snap.byId[sp.id] : { dist: Number(sp.totalDistance) || 0, avg: Number(sp.averageSpeed) || 0 };
  const overallRank = {};
  const all = groups.reduce((a, g) => a.concat(g.members), []);
  all.sort((a, b) => {
    const sa = snapOf(a), sb = snapOf(b);
    const dd = Math.round(sb.dist * 100) - Math.round(sa.dist * 100);
    if (dd) return dd;
    if (Math.abs(sb.avg - sa.avg) > 1e-9) return sb.avg - sa.avg;
    return Number(a.id) - Number(b.id);
  }).forEach((sp, i) => { overallRank[sp.id] = i + 1; });
  groups.forEach((g) => { g.members.sort((a, b) => overallRank[a.id] - overallRank[b.id]); });
  // 조 순위: 도착한 조는 도착 순서, 미도착 조는 합산 거리 큰 순으로 뒤에
  groups.sort((a, b) => {
    if (a.finish && b.finish) return a.finish.order - b.finish.order;
    if (a.finish) return -1;
    if (b.finish) return 1;
    return b.dist - a.dist;
  });
  const dOn = rrDonOn();
  const donMember = (sp) => { const c = rrWheelSpecFor(sp).circumference / 1000; return c > 0 ? Math.floor(((Number(sp.totalDistance) || 0) * 1000 / c) * rrDonPer()) : 0; };
  const won = (n) => Math.floor(n).toLocaleString('ko-KR');
  const totalDon = groups.reduce((a, g) => a + g.don, 0);
  const th = 'padding: 8px; text-align: center; border: 1px solid #ddd;';
  const tdc = 'padding: 7px; text-align: center; border: 1px solid #ddd;';
  const tdr = 'padding: 7px; text-align: right; border: 1px solid #ddd;';
  const sections = groups.map((g, gi) => {
    const color = rrGroupColor(g.no);
    const gTime = g.finish ? formatTime(g.finish.time) : formatTime(total);
    const rows = g.members.map((sp, i) => `
        <tr style="background: ${i % 2 === 0 ? '#f9f9f9' : 'white'};">
          <td style="${tdc}">${overallRank[sp.id]}</td>
          <td style="${tdc}">트랙${sp.id}</td>
          <td style="${tdc}">${esc(sp.pairingName || '-')}</td>
          <td style="${tdr}">${fmt(sp.totalDistance, 2)}</td>
          <td style="${tdr}">${fmt(snapOf(sp).dist, 2)}</td>
          <td style="${tdr}">${fmt(sp.averageSpeed, 1)}</td>
          <td style="${tdr}">${fmt(sp.maxSpeed, 1)}</td>
          <td style="${tdc}">${rrWheelSpecFor(sp).circumference}</td>
          <td style="${tdc}">${gTime}</td>${dOn ? `
          <td style="${tdr}">${won(donMember(sp))}</td>` : ''}
        </tr>`).join('');
    const withAvg = g.members.filter((sp) => Number(sp.averageSpeed) > 0);
    const avgSpd = withAvg.length ? withAvg.reduce((a, sp) => a + Number(sp.averageSpeed), 0) / withAvg.length : 0;
    const maxSpd = g.members.reduce((m, sp) => Math.max(m, Number(sp.maxSpeed) || 0), 0);
    const sumDist = g.members.reduce((a, sp) => a + (Number(sp.totalDistance) || 0), 0);
    return `
      <div style="margin-bottom: 22px; page-break-inside: avoid;">
        <div style="background: ${color}; color: white; padding: 8px 12px; font-size: 15px; font-weight: 800; border-radius: 6px 6px 0 0;">
          ${gi + 1}위 · ${g.no}조 <span style="font-weight: 600; font-size: 12px; opacity: .9;">(${g.finish ? '목표 거리 도착 ' + gTime : '목표 거리 미도착'})</span>${dOn ? ` <span style="float: right; font-size: 13px;">기부금 ${won(g.don)}원</span>` : ''}
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
          <thead>
            <tr style="background: #f1f5f9; color: #334155;">
              <th style="${th}">전체 순위</th><th style="${th}">트랙</th><th style="${th}">이름</th>
              <th style="${th}">이동거리(km)</th><th style="${th}">순위기준 거리(km)</th><th style="${th}">평균속도(km/h)</th><th style="${th}">최고속도(km/h)</th>
              <th style="${th}">바퀴(mm)</th><th style="${th}">Total Time</th>${dOn ? `<th style="${th}">기부금(원)</th>` : ''}
            </tr>
          </thead>
          <tbody>${rows}
            <tr style="background: #e2e8f0; font-weight: 800;">
              <td style="${tdc}" colspan="3">${g.no}조 소합계 (${g.members.length}명)</td>
              <td style="${tdr}">${fmt(sumDist, 2)}</td>
              <td style="${tdr}">${fmt(g.members.reduce((a, sp) => a + snapOf(sp).dist, 0), 2)}</td>
              <td style="${tdr}">${fmt(avgSpd, 1)}</td>
              <td style="${tdr}">${fmt(maxSpd, 1)}</td>
              <td style="${tdc}">-</td>
              <td style="${tdc}">${gTime}</td>${dOn ? `
              <td style="${tdr}">${won(g.don)}</td>` : ''}
            </tr>
          </tbody>
        </table>
      </div>`;
  }).join('');
  return `
      <div style="font-family: 'Pretendard', 'Noto Sans KR', sans-serif; padding: 20px; background: white; color: #333;">
        <h1 style="text-align: center; font-size: 24px; margin-bottom: 20px; color: #2563eb;">
          Stelvio AI Indoor Race - 경기 결과 리포트
        </h1>
        <div style="margin-bottom: 20px; font-size: 14px;">
          <p><strong>경기 일시:</strong> ${new Date().toLocaleString('ko-KR')}</p>
          <p><strong>경기 시간:</strong> ${formatTime(total)}</p>${dOn ? `
          <p><strong>총 기부금:</strong> ${won(totalDon)}원 <span style="color:#64748b;">(바퀴당 ${rrDonPer()}원 적립)</span></p>` : ''}
          <p><strong>경기 방식:</strong> 단체(조별) · 목표 ${Number(settings.targetDistance) > 0 ? Number(settings.targetDistance) + 'km' : '-'}</p>
          <p style="color:#64748b;font-size:12px;">${snap ? '개인 전체 순위: ' + snap.groupNo + '조가 목표 거리에 도달한 시점(' + formatTime(snap.time) + ')의 전체 선수 이동거리 기준 — 이후 기록은 순위에 반영하지 않음' : '개인 전체 순위: 이동거리 기준'}</p>
        </div>
        ${sections || '<p style="text-align:center;color:#64748b;">참가한 조가 없습니다.</p>'}
      </div>
    `;
}

/**
 * 경기 종료 리포트 PDF 생성
 */
function generateRaceReportPDF() {
  try {
    // jsPDF와 html2canvas가 로드되어 있는지 확인
    if (typeof window.jspdf === 'undefined' && typeof jsPDF === 'undefined') {
      console.error('[PDF 생성] jsPDF가 로드되지 않았습니다.');
      if (typeof showToast === 'function') {
        showToast('PDF 생성 라이브러리를 불러올 수 없습니다.', 'error');
      }
      return;
    }
    
    if (typeof html2canvas === 'undefined') {
      console.error('[PDF 생성] html2canvas가 로드되지 않았습니다.');
      if (typeof showToast === 'function') {
        showToast('PDF 생성에 필요한 라이브러리를 불러올 수 없습니다.', 'error');
      }
      return;
    }
    
    const jspdfMod = window.jspdf || window;
    const jsPDF = jspdfMod && jspdfMod.jsPDF;
    
    // 순위별 데이터 정렬
    const settings = window.rollerRaceState.raceSettings || {};
    // 2026-11-24 순위 산출: rrReportRankCmp (거리=도달시간→이동거리→평속, 시간=이동거리→평속)
    const sorted = [...window.rollerRaceState.speedometers]
      .filter(s => s.totalDistance > 0)
      .sort(rrReportRankCmp(settings));
    
    // HTML 테이블 생성 (한글 폰트 문제 해결을 위해 HTML로 생성 후 이미지 변환)
    const reportHTML = (settings.distanceMode === 'group' && typeof rrGroupStats === 'function') ? rrBuildGroupReportHTML(settings) : `
      <div style="font-family: 'Pretendard', 'Noto Sans KR', sans-serif; padding: 20px; background: white; color: #333;">
        <h1 style="text-align: center; font-size: 24px; margin-bottom: 20px; color: #2563eb;">
          Stelvio AI Indoor Race - 경기 결과 리포트
        </h1>
        
        <div style="margin-bottom: 20px; font-size: 14px;">
          <p><strong>경기 일시:</strong> ${new Date().toLocaleString('ko-KR')}</p>
          <p><strong>경기 시간:</strong> ${formatTime(window.rollerRaceState.totalElapsedTime || 0)}</p>${(typeof rrDonOn === 'function' && rrDonOn()) ? `
          <p><strong>총 기부금:</strong> ${Math.floor(rrDonTotalAll()).toLocaleString('ko-KR')}원 <span style="color:#64748b;">(바퀴당 ${rrDonPer()}원 적립)</span></p>` : ''}
        </div>
        
        <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
          <thead>
            <tr style="background: #2563eb; color: white;">
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">순위</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">트랙</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">이름</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">이동거리(km)</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">평균속도(km/h)</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">최고속도(km/h)</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">바퀴(mm)</th>
              <th style="padding: 10px; text-align: center; border: 1px solid #ddd;">Total Time</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.slice(0, 10).map((speedometer, index) => {
              const rank = index + 1;
              const trackName = `트랙${speedometer.id}`;
              const name = speedometer.pairingName || '-';
              const distance = speedometer.totalDistance.toFixed(2);
              const avgSpeed = speedometer.averageSpeed > 0 ? speedometer.averageSpeed.toFixed(1) : '0.0';
              const maxSpeed = speedometer.maxSpeed > 0 ? speedometer.maxSpeed.toFixed(1) : '0.0';
              
              // 거리 경기 시: 결승점 도달 시간 사용, 없으면 전체 경과 시간 사용
              // 시간 경기 시: 전체 경과 시간 사용
              let elapsedTime;
              if (settings.endByDistance && speedometer.finishTime !== null && speedometer.finishTime !== undefined) {
                // 거리 경기이고 결승점 도달 시간이 있으면 사용
                elapsedTime = formatTime(speedometer.finishTime);
              } else {
                // 시간 경기이거나 결승점 도달 시간이 없으면 전체 경과 시간 사용
                elapsedTime = formatTime(window.rollerRaceState.totalElapsedTime || 0);
              }
              
              return `
                <tr style="background: ${index % 2 === 0 ? '#f9f9f9' : 'white'};">
                  <td style="padding: 8px; text-align: center; border: 1px solid #ddd;">${rank}</td>
                  <td style="padding: 8px; text-align: center; border: 1px solid #ddd;">${trackName}</td>
                  <td style="padding: 8px; text-align: center; border: 1px solid #ddd;">${name}</td>
                  <td style="padding: 8px; text-align: right; border: 1px solid #ddd;">${distance}</td>
                  <td style="padding: 8px; text-align: right; border: 1px solid #ddd;">${avgSpeed}</td>
                  <td style="padding: 8px; text-align: right; border: 1px solid #ddd;">${maxSpeed}</td>
                  <td style="padding: 8px; text-align: center; border: 1px solid #ddd;">${rrWheelSpecFor(speedometer).circumference}</td>
                  <td style="padding: 8px; text-align: center; border: 1px solid #ddd;">${elapsedTime}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
    
    // 임시 div 생성
    const tempDiv = document.createElement('div');
    tempDiv.style.position = 'absolute';
    tempDiv.style.left = '-9999px';
    tempDiv.style.width = '800px';
    tempDiv.innerHTML = reportHTML;
    document.body.appendChild(tempDiv);
    
    // html2canvas로 이미지 변환
    html2canvas(tempDiv, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff'
    }).then(canvas => {
      // 임시 div 제거
      document.body.removeChild(tempDiv);
      
      const imgData = canvas.toDataURL('image/png');
      const imgWidth = 210; // A4 width in mm
      const pageHeight = 297; // A4 height in mm
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      let heightLeft = imgHeight;
      
      const doc = new jsPDF('p', 'mm', 'a4');
      let position = 0;
      
      // 첫 페이지 추가
      doc.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
      
      // 여러 페이지가 필요한 경우
      while (heightLeft > 0) {
        position = heightLeft - imgHeight;
        doc.addPage();
        doc.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }
      
      // 파일명 생성
      const fileName = `경기결과_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${Date.now()}.pdf`;
      
      // PDF 저장
      doc.save(fileName);
      
      console.log('[PDF 리포트] 생성 완료:', fileName);
      
      if (typeof showToast === 'function') {
        showToast('PDF 리포트가 생성되었습니다.');
      }
    }).catch(error => {
      document.body.removeChild(tempDiv);
      console.error('[PDF 리포트 생성 오류]', error);
      if (typeof showToast === 'function') {
        showToast('PDF 리포트 생성 중 오류가 발생했습니다.', 'error');
      }
    });
    
  } catch (error) {
    console.error('[PDF 리포트 생성 오류]', error);
    if (typeof showToast === 'function') {
      showToast('PDF 리포트 생성 중 오류가 발생했습니다.', 'error');
    }
  }
}

/**
 * 시간 포맷팅 헬퍼 함수
 */
function formatTime(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 수신기 활성화 버튼 상태 업데이트
 * - 활성화 전: 빨강색 원
 * - 활성화만 됨: 연두색 원 (체크마크 없음)
 * - 페어링 완료: 연두색 원 + 체크마크
 * - 연결 끊김: 빨강색 원 (LED 효과)
 */
// 이전 수신기 연결 상태 저장 (상태 변화 감지용)
window.rollerRaceState.lastReceiverStatus = null;

function updateReceiverButtonStatus() {
  // Indoor Race 화면의 표시등
  const indicator = document.getElementById('receiverStatusIndicator');
  // Indoor Training 화면의 표시등
  const indicatorTraining = document.getElementById('receiverStatusIndicatorTraining');
  
  // USB 수신기가 활성화되어 있는지 확인
  const isReceiverActive = window.antState.usbDevice && window.antState.usbDevice.opened;
  
  // Indoor Race 화면 업데이트
  if (indicator) {
    // USB 수신기가 활성화되어 있고, 페어링된 속도계가 있는지 확인
    const hasPairedSpeedometer = window.rollerRaceState && window.rollerRaceState.speedometers && window.rollerRaceState.speedometers.some(
      s => s.id >= 1 && s.id <= 10 && s.deviceId && s.deviceId.trim() !== ''
    );
    
    // 현재 상태를 문자열로 표현 (상태 변화 감지용)
    const currentStatus = isReceiverActive 
      ? (hasPairedSpeedometer ? 'active-paired' : 'active') 
      : 'inactive';
    
    // 상태가 변경되었는지 확인
    const statusChanged = window.rollerRaceState && window.rollerRaceState.lastReceiverStatus !== currentStatus;
    if (window.rollerRaceState) {
      window.rollerRaceState.lastReceiverStatus = currentStatus;
    }
    
    if (isReceiverActive && hasPairedSpeedometer) {
      // 페어링 완료: 연두색 원 + 체크마크
      indicator.style.background = 'radial-gradient(circle at 30% 30%, rgba(255, 255, 255, 0.5), #28a745 60%)';
      indicator.innerHTML = '✓';
      indicator.style.color = 'white';
      indicator.style.fontSize = '10px';
      indicator.style.lineHeight = '12px';
      indicator.style.textAlign = 'center';
      indicator.style.fontWeight = 'bold';
      indicator.classList.add('led-active');
      indicator.classList.remove('led-inactive');
    } else if (isReceiverActive) {
      // 활성화됨: 초록색 표시등
      indicator.style.background = '#28a745';
      indicator.innerHTML = '';
      indicator.classList.add('led-active');
      indicator.classList.remove('led-inactive');
    } else {
      // 비활성화: 빨간색 표시등
      indicator.style.background = '#dc3545';
      indicator.innerHTML = '';
      indicator.classList.add('led-inactive');
      indicator.classList.remove('led-active');
    }
    
    // 상태 변화 로그 (디버깅용)
    if (statusChanged) {
      console.log('[수신기 상태 변경]', currentStatus, {
        isReceiverActive,
        hasPairedSpeedometer,
        usbDevice: window.antState.usbDevice ? '존재' : '없음',
        opened: window.antState.usbDevice?.opened || false
      });
    }
  }
  
  // Indoor Training 화면 업데이트
  if (indicatorTraining) {
    if (isReceiverActive) {
      // 활성화됨: 초록색 표시등
      indicatorTraining.style.background = '#28a745';
      indicatorTraining.innerHTML = '';
      indicatorTraining.classList.add('led-active');
      indicatorTraining.classList.remove('led-inactive');
    } else {
      // 비활성화: 빨간색 표시등
      indicatorTraining.style.background = '#dc3545';
      indicatorTraining.innerHTML = '';
      indicatorTraining.classList.add('led-inactive');
      indicatorTraining.classList.remove('led-active');
    }
  }
}


/**
 * [수정본] Speed/Cadence 데이터 처리
 * 중복 데이터 리셋 버그 수정 및 데이터 페이지 필터링 추가
 */
/**
 * 개선된 Speed/Cadence 데이터 처리 로직
 * 고속 회전 및 급격한 가속 시에도 즉각적인 반응성을 보장합니다.
 */
/**
 * [통합 개선본] Speed/Cadence 데이터 처리 모듈
 * 고속 주행 대응, 경기 시작 동기화, 정지 감지 로직이 모두 포함되었습니다.
 */
/**
 * 통합 Speed/Cadence 데이터 처리 모듈
 * 고속 주행 인식 + 경기 시작 동기화 + 정지 시 즉시 0 리셋 로직 통합
 */
/**
 * 가민 스타일: ANT+ 속도/케이던스 데이터 처리 (최고 수준 최적화)
 * - 정밀한 시간 기반 속도 계산
 * - 적응형 스무딩 알고리즘
 * - 가속도 기반 필터링
 * - 데이터 유효성 검사 강화
 */
function processSpeedCadenceData(deviceId, data) {
  if (data.length < 8) return;

  // 데이터 추출 (이벤트 시간 및 누적 회전수)
  const eventTime = (data[5] << 8) | data[4];
  const revolutions = (data[7] << 8) | data[6];

  const speedometer = window.rollerRaceState.speedometers.find(s => s.deviceId == deviceId);
  if (!speedometer) return;
  // Live Racing Room: 휴대폰 속도계가 살아 있으면 같은 트랙의 ANT+ 값은 무시(휴대폰 우선)
  if (speedometer.__phoneLive && Date.now() - speedometer.__phoneAt < 5000) return;

  const now = Date.now();
  speedometer.lastPacketTime = now;

  // 1. 초기 동기화 (가민 스타일: 더 엄격한 검증)
  if (speedometer.needsSync || speedometer.lastEventTime === 0 || speedometer.lastEventTime === undefined) {
    speedometer.lastRevolutions = revolutions;
    speedometer.lastEventTime = eventTime;
    speedometer.lastEventUpdate = now;
    speedometer.lastSpeedUpdateTime = now;
    speedometer.needsSync = false;
    speedometer.filteredSpeed = 0;
    speedometer.speedHistorySmoothed = [];
    return;
  }

  // 2. 바퀴 회전 여부 판별 (가민 스타일: 동일 이벤트 시간 무시)
  if (speedometer.lastEventTime === eventTime) return;

  // 3. 변화량 계산 (16비트 롤오버 대응, 가민 스타일)
  let revDiff = revolutions - speedometer.lastRevolutions;
  if (revDiff < 0) revDiff += 65536;

  let timeDiff = eventTime - speedometer.lastEventTime;
  if (timeDiff < 0) timeDiff += 65536;
  
  // 가민 스타일: timeSinceLastUpdate 변수를 함수 상단에서 선언 (스코프 문제 해결)
  let timeSinceLastUpdate = (now - (speedometer.lastSpeedUpdateTime || now)) / 1000.0; // 초 단위
  if (timeSinceLastUpdate <= 0 || timeSinceLastUpdate >= 2.0) {
    timeSinceLastUpdate = 0.25; // 기본값 0.25초
  }

  // 가민 스타일: 최소 시간 간격 검증 (너무 짧은 간격은 노이즈로 간주)
  const minTimeDiff = 16; // 약 15.6ms (1/1024초 단위)
  if (timeDiff < minTimeDiff) {
    // 너무 짧은 간격이면 이전 값 유지
    return;
  }

  // 4. 속도 계산 및 필터 적용 (가민 스타일: 정밀 계산)
  if (timeDiff > 0 && revDiff > 0) {
    const wheelSpec = rrWheelSpecFor(speedometer);
    const distM = (revDiff * wheelSpec.circumference) / 1000;
    const timeS = timeDiff / 1024;
    
    // 원본 속도 계산 (rawSpeed, 가민 스타일: 정밀도 향상)
    const rawSpeed = (distM / timeS) * 3.6;

    // 가민 스타일: 비정상적인 고속 데이터 처리 (150km/h 초과)
    if (rawSpeed > 150) {
      console.warn(`[트랙${speedometer.id}] 과속 감지 (${rawSpeed.toFixed(1)}km/h). 기준점 리셋.`);
      speedometer.lastRevolutions = revolutions;
      speedometer.lastEventTime = eventTime;
      speedometer.filteredSpeed = 0;
      speedometer.speedHistorySmoothed = [];
      return; 
    }

    // 가민 스타일: 최소 속도 검증 (0.1km/h 미만은 0으로 처리)
    const validatedSpeed = rawSpeed < 0.1 ? 0 : rawSpeed;

    // 5. 가민 스타일: 적응형 스무딩 알고리즘 (가속도 기반)
    // timeSinceLastUpdate는 이미 함수 상단에서 선언됨
    let finalSpeed = validatedSpeed;
    
    if (speedometer.filteredSpeed === undefined || speedometer.filteredSpeed === 0) {
      // 초기값 설정
      speedometer.filteredSpeed = validatedSpeed;
      finalSpeed = validatedSpeed;
    } else {
      // 가민 스타일: 가속도 계산
      if (timeSinceLastUpdate > 0 && timeSinceLastUpdate < 2.0) {
        const speedDiff = validatedSpeed - speedometer.filteredSpeed;
        speedometer.acceleration = speedDiff / timeSinceLastUpdate; // km/h/s
      } else {
        speedometer.acceleration = 0;
      }
      
      // 가민 스타일: 가속도 기반 적응형 알파
      let adaptiveAlpha;
      const absAcceleration = Math.abs(speedometer.acceleration);
      
      if (validatedSpeed > speedometer.filteredSpeed) {
        // 가속 중: 가속도가 클수록 더 빠른 반응
        if (absAcceleration > 20) {
          adaptiveAlpha = 0.95; // 급가속: 매우 빠른 반응
        } else if (absAcceleration > 10) {
          adaptiveAlpha = 0.85; // 중가속: 빠른 반응
        } else {
          adaptiveAlpha = 0.75; // 완만한 가속: 보통 반응
        }
      } else if (validatedSpeed < speedometer.filteredSpeed) {
        // 감속 중: 부드러운 감속
        if (absAcceleration > 20) {
          adaptiveAlpha = 0.6; // 급감속: 빠른 반응
        } else if (absAcceleration > 10) {
          adaptiveAlpha = 0.5; // 중감속: 보통 반응
        } else {
          adaptiveAlpha = 0.4; // 완만한 감속: 부드러운 반응
        }
      } else {
        // 속도 유지: 부드러운 유지
        adaptiveAlpha = 0.3;
      }
      
      // 가민 스타일: 지수 이동 평균 (EMA) 필터
      speedometer.filteredSpeed = (adaptiveAlpha * validatedSpeed) + ((1 - adaptiveAlpha) * speedometer.filteredSpeed);
      finalSpeed = speedometer.filteredSpeed;
      
      // 가민 스타일: 스무딩 히스토리 업데이트 (최근 5개 값 평균)
      speedometer.speedHistorySmoothed.push(finalSpeed);
      if (speedometer.speedHistorySmoothed.length > 5) {
        speedometer.speedHistorySmoothed.shift();
      }
      
      // 최종 속도는 히스토리 평균 사용 (더 부드러운 표시)
      if (speedometer.speedHistorySmoothed.length >= 3) {
        const sum = speedometer.speedHistorySmoothed.reduce((a, b) => a + b, 0);
        finalSpeed = sum / speedometer.speedHistorySmoothed.length;
      }
    }

    // 가민 스타일: 속도 변화율 제한 (급격한 변화 방지)
    const maxSpeedChange = 30; // km/h/s
    const speedChange = Math.abs(finalSpeed - speedometer.previousSpeed);
    const timeDiffSeconds = timeSinceLastUpdate; // 이미 초기화된 변수 사용
    if (!speedometer.postStopFirst && speedChange / timeDiffSeconds > maxSpeedChange) {
      // 급격한 변화는 이전 값과의 중간값 사용
      finalSpeed = (finalSpeed + speedometer.previousSpeed) / 2;
    }
    speedometer.postStopFirst = false; // 정지 후 첫 유효 이벤트에만 적용되는 예외(평소 주행은 영향 없음)

    // 경기 중일 때 거리 누적
    if (window.rollerRaceState.raceState === 'running') {
      // 2026-11-16 개인 거리 모드: 목표 거리에 도달한 선수는 그 지점에서 거리 고정(마지막 주자를 기다리는 동안 계속 누적돼
      // 휴대폰 기록(목표 도달 즉시 종료)보다 PC 거리가 커지던 문제 수정)
      const rsCfg = window.rollerRaceState.raceSettings || {};
      const tgt = rsCfg.endByDistance && rsCfg.targetDistance > 0 ? Number(rsCfg.targetDistance) : 0;
      const addKm = distM / 1000;
      if (!tgt) {
        speedometer.totalDistance += addKm;
      } else if (rsCfg.distanceMode === 'individual') {
        // 개인: 본인이 목표 거리에 도달하면 그 지점에서 고정
        if (!speedometer.distFrozen) {
          speedometer.totalDistance += addKm;
          if (speedometer.totalDistance >= tgt - 1e-9) { speedometer.totalDistance = tgt; speedometer.distFrozen = true; }
        }
      } else if (rsCfg.distanceMode === 'group') {
        // 단체: 조 합산이 목표 거리에 도달하면 그 조의 모든 트랙 거리 고정(합산이 목표를 넘지 않게 마지막 구간은 남은 거리만 반영)
        const gno = rrGroupOfTrackMap()[speedometer.id];
        const gst = gno ? rrGroupStats().find(g => g.no === gno) : null;
        if (!gst) { speedometer.totalDistance += addKm; }
        else if (!speedometer.distFrozen) {
          const remain = tgt - gst.dist;
          if (remain <= 1e-9) { speedometer.distFrozen = true; }
          else if (addKm >= remain - 1e-9) {
            speedometer.totalDistance += remain;
            window.rollerRaceState.speedometers.forEach(o => { if (gst.tracks.indexOf(Number(o.id)) >= 0) o.distFrozen = true; });
          } else { speedometer.totalDistance += addKm; }
        }
      } else {
        // 통합: 전체 합산이 목표 거리에 도달하면 더 이상 누적하지 않음
        const sumAll = window.rollerRaceState.speedometers.filter(o => o.deviceId && o.connected).reduce((a, o) => a + (Number(o.totalDistance) || 0), 0);
        const remain = tgt - sumAll;
        if (remain > 1e-9) speedometer.totalDistance += Math.min(addKm, remain);
      }
    }

    updateSpeedometerData(speedometer.id, finalSpeed, speedometer.totalDistance);
    
    // 기준점 업데이트
    speedometer.lastRevolutions = revolutions;
    speedometer.lastEventTime = eventTime;
    speedometer.lastEventUpdate = now;
    speedometer.lastEvtIntervalMs = (timeDiff / 1024 * 1000) / Math.max(1, revDiff); // 정지 판정용: 직전 휠 이벤트 간격(회전 1회당 ms)
    speedometer.lastDecelerationCheck = now; // 새 이벤트 수신 시 감속 기준점 초기화
    speedometer.lastSpeedUpdateTime = now;
    speedometer.lastAcceleration = speedometer.acceleration;
    speedometer.previousSpeed = finalSpeed;
    speedometer.connected = true;
  } else if (timeDiff > 0 && revDiff === 0) {
    // 가민 스타일: 정지 상태 감지 (회전 없음, 시간만 경과)
    const timeS = timeDiff / 1024;
    if (timeS > 2.0) { // 2초 이상 회전 없음
      // 점진적 감속
      const decayFactor = Math.pow(0.5, timeS / 1.0); // 1초마다 반감
      const decayedSpeed = speedometer.filteredSpeed * decayFactor;
      if (decayedSpeed < 0.5) {
        speedometer.filteredSpeed = 0;
        updateSpeedometerData(speedometer.id, 0, speedometer.totalDistance);
      } else {
        speedometer.filteredSpeed = decayedSpeed;
        updateSpeedometerData(speedometer.id, decayedSpeed, speedometer.totalDistance);
      }
      speedometer.lastEventTime = eventTime;
      speedometer.lastEventUpdate = now;
    }
  }
}

/**
 * 대시보드 전환 시 모든 바늘을 강제로 0위치에 렌더링
 */
window.initializeGauges = function() {
    // 레이스 바늘 초기화
    for (let i = 0; i < 4; i++) {
        const n = document.getElementById(`needle-${i}`);
        if (n) n.setAttribute('transform', 'rotate(180, 100, 140)');
    }
    // 트레이닝 바늘 초기화
    if (window.indoorTrainingState?.powerMeters) {
        window.indoorTrainingState.powerMeters.forEach(pm => {
            const n = document.getElementById(`needle-${pm.id}`);
            if (n) n.setAttribute('transform', 'rotate(180, 100, 140)');
        });
    }
};

// 페이지 로드 시 및 대시보드 버튼 클릭 시 실행되도록 연결
window.addEventListener('load', window.initializeGauges);





/**
 * [신규 추가] 속도계 바늘 회전 및 텍스트 업데이트 로직
 * trackId: 0, 1, 2, 3 (트랙 번호)
 * speed: 계산된 속도값
 */





/**
 * [최종 통합] 레이스용 데이터 처리 엔진
 * OLD 버전의 검증된 속도 계산 로직을 유지하면서 67536 ID를 지원합니다.
 */
/**
 * [통합 개선본] ANT+ 데이터 엔진 (Race & Training 독립 구동 최적화)
 * 분석 결과 반영: ID 67536을 정확히 인식하고 트랙 2(백만킬로)에 매핑합니다.
 */

// 1. 외부(Training)에서 호출할 수 있도록 함수명 표준화
/**
 * [최종 정밀 수정] ANT+ 속도 데이터 엔진 (24바이트 확장 패킷 대응)
 * 로그 분석 결과: ID 67536(0x107D0) 및 속도 데이터를 정확한 바이트 주소에서 추출합니다.
 */
window.processRaceData = function(payload) {
    // 24바이트 확장 패킷임을 확인 (A4 14... 형식이므로 최소 18바이트 이상 필요)
    if (!payload || payload.length < 18) return;

    // 1. 장치 ID 정밀 추출 (사용자 로그 바이트 주소: D0:13, 07:14, 10:17)
    const idLow = payload[13];
    const idHigh = payload[14];
    const transType = payload[17]; 
    const deviceType = payload[15]; // 0x7B (속도/케이던스 통합)

    // ANT+ 3바이트 확장 ID 계산 공식 (정확히 67536 생성)
    const deviceId = ((transType & 0xF0) << 12) | (idHigh << 8) | idLow;

    // 2. 장치 필터링 및 트랙 매핑
    if (deviceType === 0x79 || deviceType === 0x7B) {
        let trackIndex = -1;

        // 현재 설정된 트랙 정보에서 해당 장치 ID 찾기
        if (window.raceState && window.raceState.tracks) {
            trackIndex = window.raceState.tracks.findIndex(t => String(t.deviceId) === String(deviceId));
        }

        // [트랙 2 강제 매핑] 로그 확인 결과 ID 67536은 트랙 2(Index 1) 전용임
        if (deviceId === 67536) {
            trackIndex = 1; 
        }

        if (trackIndex === -1) return; // 미등록 장치 무시

        // 3. 속도 계산 데이터 정밀 추출 (로그 주소: Time:8-9, Rev:10-11)
        const currentEventTime = payload[8] | (payload[9] << 8);  // CE 56 -> 22222
        const currentRevCount = payload[10] | (payload[11] << 8); // 82 D2 -> 53890

        if (!window.lastAntData) window.lastAntData = {};
        const key = `track_${trackIndex}`;

        if (!window.lastAntData[key]) {
            window.lastAntData[key] = { time: currentEventTime, rev: currentRevCount };
            updateSpeedometer(trackIndex, 0);
            return;
        }

        const prevData = window.lastAntData[key];
        let revDiff = currentRevCount - prevData.rev;
        let timeDiff = currentEventTime - prevData.time;

        // 16비트 롤오버 처리
        if (revDiff < 0) revDiff += 65536;
        if (timeDiff < 0) timeDiff += 65536;

        if (timeDiff > 0 && revDiff > 0) {
            const wheelCircumference = rrWheelSpecFor(window.rollerRaceState.speedometers[trackIndex]).circumference / 1000; // 설정된 바퀴 둘레(m)
            const speed = (revDiff * wheelCircumference * 1024 * 3.6) / timeDiff;
            
            // 실제 UI 업데이트 실행
            updateSpeedometer(trackIndex, Math.min(speed, 100));
        }
        
        window.lastAntData[key] = { time: currentEventTime, rev: currentRevCount };
    }
};

/**
 * [가시성 개선] 속도계 UI 업데이트 (숫자 + 바늘)
 */
function updateSpeedometer(trackId, speed) {
    // 1. 숫자 텍스트 (ID: speed-text-0, speed-text-1 ...)
    const speedText = document.getElementById(`speed-text-${trackId}`);
    if (speedText) {
        speedText.textContent = speed.toFixed(1);
        speedText.style.fill = "#ffffff"; // 흰색 강제
        speedText.style.visibility = "visible";
    }

    // 2. 바늘 회전 (이미 잘 반영된 좌표계 사용)
    const needle = document.getElementById(`needle-${trackId}`);
    if (needle) {
        const maxSpeed = 60;
        const ratio = Math.min(Math.max(speed / maxSpeed, 0), 1);
        const angle = -90 + (ratio * 180); // -90도 ~ 90도
        
        // 중심점(100, 140)을 속성으로 강제 부여하여 CSS 간섭 차단
        needle.setAttribute('transform', `rotate(${angle}, 100, 140)`);
        needle.style.stroke = "#ff4757";
        needle.style.visibility = "visible";
    }
}

// ---------------------------------------------------------
// ANT+ 수신 이벤트 최종 통합
// ---------------------------------------------------------
if (window.antDevice) {
    window.antDevice.onMessage = function(packet) {
        // packet은 객체 {messageId, data} 형태일 수도 있고 Uint8Array일 수도 있음
        let msgId, payload;
        
        if (packet.messageId) {
             msgId = packet.messageId;
             payload = packet.data;
        } else if (packet instanceof Uint8Array || Array.isArray(packet)) {
             msgId = packet[2];
             payload = packet.slice(3, packet.length - 1);
        }

        // 0x4E (Broadcast Data) 처리
        if (msgId === 0x4E) {
            if (typeof window.parseIndoorSensorPayload === 'function') {
                // 트레이닝 대시보드가 있으면 그쪽으로 먼저 보냄 (통합 처리)
                window.parseIndoorSensorPayload(payload);
            } else {
                // 없으면 레이스 대시보드에서 직접 처리
                handleBroadcastData(payload);
            }
        }
    };
}

// 초기 로딩 시 바늘 0점 정렬
window.addEventListener('load', () => {
    setTimeout(() => {
        const needles = document.querySelectorAll('line[id^="needle-"]');
        needles.forEach(n => {
            n.setAttribute('transform', 'rotate(-90, 100, 140)');
        });
    }, 1500);
});






// 창분할 보기 토글: 속도계 첫 줄 + 트랙1~5만 표시 / 다시 누르면 원래 화면
window.toggleRaceSplitView = function () {
  const scr = document.getElementById('rollerRaceDashboardScreen');
  const btn = document.getElementById('btnSplitViewRace');
  if (!scr) return;
  const on = scr.classList.toggle('rr-split');
  if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  rrApplySplitViewBox();
  rrPlaceRankBadges();
  // 창분할/미분할 모두 동일한 트랙 너비 계산 로직 적용 (레이아웃 변경 후 재측정)
  try { normalizeTrackWidths(); } catch (e) {}
  rrAlignGridToTrack();
  setTimeout(() => { try { normalizeTrackWidths(); rrAlignGridToTrack(); } catch (e) {} }, 60);
  setTimeout(rrFillSplitHeight, 50);
  setTimeout(rrPlaceRankBadges, 120);
  try { window.dispatchEvent(new Event('resize')); } catch (e) {}
};


/**
 * 대회 거리(목표 거리) 설정 시 도로 바닥에 원 안에 숫자(km)로 거리 표시(진행 방향 기준 가독)
 */
/* 단체: 트랙 길이 = (목표거리 ÷ 조 인원)을 10km 단위로 올림 (예: 100km·3명 → 33.3 → 40km). 단체가 아니면 목표거리 그대로 */
function rrGroupTrackKm(trackId) {
  const st = window.rollerRaceState && window.rollerRaceState.raceSettings;
  const tgt = st && st.endByDistance ? Number(st.targetDistance) : 0;
  if (!(tgt > 0)) return 0;
  if (st.distanceMode !== 'group') return tgt;
  const gmap = rrGroupOfTrackMap();
  const g = gmap[trackId];
  let n = 0;
  Object.keys(gmap).forEach(k => { if (gmap[k] === g) n++; });
  return Math.max(10, Math.ceil(tgt / Math.max(1, n) / 10 - 1e-9) * 10);
}

function updateTrackDistanceMarkers() {
  const st = window.rollerRaceState && window.rollerRaceState.raceSettings;
  const baseTarget = st && st.endByDistance ? Number(st.targetDistance) : 0;
  const timeKm = rrTimeOnlyKm();
  document.querySelectorAll('.track-km-marks').forEach(g => {
    const tid = String(g.id || '').replace('track-km-marks-', '');
    const target = timeKm > 0 ? timeKm : (baseTarget > 0 && st.distanceMode === 'group' ? rrGroupTrackKm(Number(tid)) : baseTarget);
    g.innerHTML = rrTrackMarksHtml(target);
  });
}

function rrTrackMarksHtml(target) {
  let marks = '';
  if (target > 0) {
    const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    const step = steps.find(v => target / v <= 9) || steps[steps.length - 1];
    const fmt = v => (Math.round(v * 100) / 100).toString();
    for (let d = step; d < target - step * 0.2; d += step) {
      const x = 35 + 865 * (d / target);
      marks += `<circle cx="${x}" cy="20" r="10" fill="#343b47" stroke="#fff" stroke-opacity="0.32" stroke-width="1"/>` +
        `<text x="${x}" y="20.5" text-anchor="middle" dominant-baseline="middle" fill="#fff" fill-opacity="0.45" font-size="${fmt(d).length > 3 ? 7 : 9}" font-weight="800">${fmt(d)}</text>`;
    }
  }
  return marks;
}


// 뒷바퀴 타원 펄스: 경기 시작(진행 중) 상태이고 트랙에 이름이 입력된 경우 동작
function rrSyncRearPulses() {
  const st = window.rollerRaceState;
  if (!st || !st.speedometers) return;
  const running = st.raceState === 'running';
  st.speedometers.forEach(sp => {
    if (!sp) return;
    const el = document.getElementById(`mascot-pulse-ring-${sp.id}`);
    if (!el) return;
    const named = !!(sp.pairingName && String(sp.pairingName).trim());
    el.classList.toggle('blinking', running && named);
  });
}
setInterval(function () { if (rrScrOn()) rrSyncRearPulses(); }, 800);


// 일반 보기: 속도계 블럭 그리드의 우측 끝을 트랙 줄(삭제 버튼 테두리 블럭) 우측 끝에 맞춤
function rrAlignGridToTrack() {
  const grid = document.getElementById('speedometerGrid');
  if (!grid) return;
  grid.style.marginRight = '';
  const scr = document.getElementById('rollerRaceDashboardScreen');
  if (!scr || scr.classList.contains('rr-split')) return;
  const tc = document.querySelector('#speedometerList .speedometer-list-item'); // 삭제 버튼을 감싼 테두리 블럭 끝에 맞춤
  if (!tc) return;
  const t = tc.getBoundingClientRect();
  const g = grid.getBoundingClientRect();
  if (!t.width || !g.width) return;
  const diff = g.right - t.right;
  if (diff > 0.5) grid.style.marginRight = diff + 'px';
}
window.addEventListener('resize', () => { clearTimeout(window.__rrAlignT); window.__rrAlignT = setTimeout(rrAlignGridToTrack, 120); });
setInterval(function () { if (rrScrOn()) rrAlignGridToTrack(); }, 1500);


// 창분할 보기: 하단 설정 메뉴 줄 아래 남는 여백만큼 경과시간(전광판) 블럭 높이를 늘려 메뉴 줄이 화면 맨 아래에 붙게 하고,
// 블럭 크기에 맞춰 누적거리·경과시간 숫자를 최대한 확대
function rrFillSplitHeight() {
  const scr = document.getElementById('rollerRaceDashboardScreen');
  const sb = document.querySelector('#rollerRaceDashboardScreen .scoreboard-display');
  if (!scr || !sb) return;
  /* 2026-11-25 기부 라이딩(통합·개인) + 창분할: 1.5초마다 글자 크기를 처음부터 다시 맞추면 전광판 크기가 매번 달라져 흔들림 →
     화면 크기·표시 개수 등 입력이 같으면 다시 계산하지 않고 마지막 결과 고정 */
  let fitKey = null;
  if (sb.classList.contains('rr-sb-don') && scr.classList.contains('rr-split')) {
    fitKey = [scr.clientWidth, scr.clientHeight, rrSplitN(), document.querySelectorAll('#speedometerGrid .speedometer-container').length,
      (document.getElementById('speedometerList') || {}).childElementCount, sb.clientWidth].join('|');
    if (window.__rrFillKey === fitKey) return;
  } else window.__rrFillKey = null;
  const vals = sb.querySelectorAll('.scoreboard-value');
  const units = sb.querySelectorAll('.scoreboard-unit');
  const setFs = fs => {
    vals.forEach(v => { v.style.fontSize = fs ? fs + 'px' : ''; v.style.lineHeight = fs ? '1' : ''; });
    units.forEach(u => { u.style.fontSize = fs ? (fs * 0.5) + 'px' : ''; });
    try { rrGroupRefresh(); } catch (e) {} /* 조별 누적거리 박스 크기를 누적거리 글자 크기에 맞춰 즉시 재계산(이전 큰 크기가 높이 측정을 부풀리지 않게) */
  };
  sb.style.minHeight = '';
  setFs(0);
  if (!scr.classList.contains('rr-split')) return;
  const bar = document.querySelector('#rollerRaceDashboardScreen .speedometer-list-section > .list-header');
  if (!bar || !bar.offsetParent) return;
  /* 6개 등 표시 개수가 많아 한 화면에 안 들어가면: 전광판을 최소 크기(글자 16px)로 두고 모자란 높이만큼 속도계 원 높이를 줄여 한 화면에 맞춤 */
  scr.style.removeProperty('--rr-dial-h');
  setFs(16);
  /* 하단 메뉴 줄은 sticky 라 넘칠 때 화면 맨 아래에 붙어 있어 bottom 비교로는 넘침을 알 수 없음 → 트랙 목록 끝 + 메뉴 줄 높이를 '실제 필요한 하단'으로 계산 */
  const lst = document.getElementById('speedometerList');
  const needBottom = () => (lst ? lst.getBoundingClientRect().bottom : bar.getBoundingClientRect().top) + 4 + bar.getBoundingClientRect().height;
  let free = scr.getBoundingClientRect().bottom - needBottom();
  let base = sb.getBoundingClientRect().height;
  if (free < 0) {
    const dial = document.querySelector('#speedometerGrid .speedometer-dial');
    const dh = dial ? dial.getBoundingClientRect().height : 0;
    if (dh > 0) {
      scr.style.setProperty('--rr-dial-h', Math.max(60, Math.floor(dh + free - 2)) + 'px');
      void scr.offsetHeight;
      try { rrPlaceRankBadges(); } catch (e) {}
      free = scr.getBoundingClientRect().bottom - needBottom();
      base = sb.getBoundingClientRect().height;
    }
  }
  const T = free > 1 ? base + free : base;
  if (free > 1) sb.style.minHeight = T + 'px';
  // 높이 기준 최대 글자 크기: 블럭 높이 - (패딩 + 라벨 영역)
  const label = sb.querySelector('.scoreboard-label');
  const labelH = label ? label.getBoundingClientRect().height + 2 : 16;
  const padV = parseFloat(getComputedStyle(sb).paddingTop) + parseFloat(getComputedStyle(sb).paddingBottom);
  let fsH = (T - padV - labelH) / 1.05;
  // 폭 기준 최대 글자 크기: 경과시간(가장 긴 문자열)이 항목 폭 안에 들어가도록
  const timeEl = sb.querySelector('#scoreboardTime');
  let fsW = Infinity;
  if (timeEl) {
    const item = timeEl.closest('.scoreboard-item');
    const w28 = timeEl.getBoundingClientRect().width / 16;
    if (item && w28 > 0) fsW = (item.getBoundingClientRect().width * 0.94) / w28;
  }
  let fs = Math.max(14, Math.min(fsH, fsW, 260));
  setFs(Math.floor(fs));
  // 실제 내용 높이가 목표 높이(T)를 넘으면 비율로 줄여 맞춤 — sb 는 min-height 라 scrollHeight 비교로는 넘침을 알 수 없어 실제 높이로 비교
  for (let i = 0; i < 10; i++) {
    const h = sb.getBoundingClientRect().height;
    let wOver = sb.scrollWidth > sb.clientWidth + 1 ? sb.clientWidth / sb.scrollWidth : 1;
    const dRow = document.querySelector('#rollerRaceDashboardScreen .rr-sb-distrow'), dItem = dRow && dRow.closest('.scoreboard-item');
    if (dRow && dItem && dRow.scrollWidth > dItem.clientWidth + 1) wOver = Math.min(wOver, dItem.clientWidth / dRow.scrollWidth);
    if (h <= T + 0.5 && wOver === 1) break;
    fs = Math.max(12, Math.floor(fs * Math.min(T / h, wOver) * 0.97));
    setFs(fs);
  }
  if (fitKey) window.__rrFillKey = fitKey;
}
window.addEventListener('resize', () => { clearTimeout(window.__rrFillT); window.__rrFillT = setTimeout(rrFillSplitHeight, 150); });
setInterval(function () { if (rrScrOn()) rrFillSplitHeight(); }, 1500);


// 순위 배지: 60km/h 방향(위쪽) 눈금 시작점과 바늘 중심원 사이의 중간 지점에 배치
function rrPlaceRankBadges() {
  document.querySelectorAll('#speedometerGrid .speedometer-dial').forEach(dial => {
    const svg = dial.querySelector('.speedometer-svg');
    const badge = dial.querySelector('.rank-display-bottom');
    if (!svg || !badge) return;
    const vb = (svg.getAttribute('viewBox') || '0 0 200 200').split(/\s+/).map(Number);
    const d = dial.getBoundingClientRect(), r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const scale = Math.min(r.width / vb[2], r.height / vb[3]);
    const offX = (r.width - vb[2] * scale) / 2, offY = (r.height - vb[3] * scale) / 2;
    // 중심원 상단(y=133)과 60 눈금 시작(y=70)의 중간 = 약 y=101.5, x=100
    const x = (r.left - d.left) + offX + (100 - vb[0]) * scale;
    const y = (r.top - d.top) + offY + (101.5 - vb[1]) * scale;
    const css = `position:absolute;left:${x}px;top:${y}px;bottom:auto;transform:translate(-50%,-50%);z-index:10;`;
    if (badge.__css !== css) { badge.__css = css; badge.style.cssText = css; }
  });
}
window.addEventListener('resize', () => { clearTimeout(window.__rrBadgeT); window.__rrBadgeT = setTimeout(rrPlaceRankBadges, 150); });
setInterval(function () { if (rrScrOn()) rrPlaceRankBadges(); }, 1500);


/* ===== 2026-11-08: 화면 상단 왼쪽 환영 문구 (메뉴의 '환영 문구' 입력란에서 수정, 이 기기에 저장) ===== */
var RR_WELCOME_DEFAULT = '이종혁과 함께하는 유난스런 자덕생활';
function rrWelcomeGet() {
  try { var v = localStorage.getItem('rrWelcomeText'); return v === null ? RR_WELCOME_DEFAULT : v; } catch (e) { return RR_WELCOME_DEFAULT; }
}
/** 환영 문구 글꼴 목록(STELVIO Race 테마: 레이싱·스포츠·붓글씨) */
var RR_WELCOME_FONTS = [
  { id: 'brush', name: '동해 붓글씨 (기본)', css: "'East Sea Dokdo', 'Nanum Brush Script', cursive", scale: 1 },
  { id: 'dokdo', name: '독도 손글씨', css: "'Dokdo', 'East Sea Dokdo', cursive", scale: 0.9 },
  { id: 'blackhan', name: '블랙한산스 (굵은 스포츠)', css: "'Black Han Sans', 'Noto Sans KR', sans-serif", scale: 0.8 },
  { id: 'gasoek', name: '가속 원 (강한 헤드라인)', css: "'Gasoek One', 'Black Han Sans', sans-serif", scale: 0.8 },
  { id: 'dohyeon', name: '도현 (각진 레이싱)', css: "'Do Hyeon', 'Noto Sans KR', sans-serif", scale: 0.85 },
  { id: 'gugi', name: '구기 (게임 스타일)', css: "'Gugi', 'Do Hyeon', sans-serif", scale: 0.8 },
  { id: 'jua', name: '주아 (둥근 캐주얼)', css: "'Jua', 'Noto Sans KR', sans-serif", scale: 0.85 },
  { id: 'barlow', name: 'Barlow 이탤릭 (레이스 타이틀)', css: "'Barlow Semi Condensed', 'Do Hyeon', sans-serif; font-style: italic; font-weight: 800", scale: 0.85 },
  { id: 'bebas', name: 'Bebas Neue (영문 헤비)', css: "'Bebas Neue', 'Do Hyeon', sans-serif", scale: 0.95 },
  { id: 'orbitron', name: 'Orbitron (미래형 전광판)', css: "'Orbitron', 'Do Hyeon', sans-serif", scale: 0.7 },
  { id: 'russo', name: 'Russo One (모터스포츠)', css: "'Russo One', 'Do Hyeon', sans-serif", scale: 0.8 },
  { id: 'blackops', name: 'Black Ops One (스텐실)', css: "'Black Ops One', 'Do Hyeon', sans-serif", scale: 0.75 }
];
function rrWelcomeFontGet() {
  var id = 'brush';
  try { id = localStorage.getItem('rrWelcomeFont') || 'brush'; } catch (e) {}
  return RR_WELCOME_FONTS.find(function (f) { return f.id === id; }) || RR_WELCOME_FONTS[0];
}
function rrWelcomeFontApply() {
  var f = rrWelcomeFontGet();
  var el = document.getElementById('rrWelcomeText');
  if (el) {
    var parts = f.css.split(';');
    el.style.fontFamily = parts[0];
    el.style.fontStyle = /italic/.test(f.css) ? 'italic' : '';
    el.style.fontWeight = /font-weight:\s*(\d+)/.test(f.css) ? RegExp.$1 : '';
    el.style.fontSize = f.scale === 1 ? '' : 'calc(' + (window.innerWidth <= 900 ? 28 : 38) + 'px * ' + f.scale + ')';
  }
  var pv = document.getElementById('rrWelcomeFontPrev');
  if (pv) {
    pv.style.fontFamily = f.css.split(';')[0];
    pv.style.fontStyle = /italic/.test(f.css) ? 'italic' : '';
    pv.style.fontWeight = /font-weight:\s*(\d+)/.test(f.css) ? RegExp.$1 : '';
  }
}
function rrWelcomeFontInit() {
  var sel = document.getElementById('rrWelcomeFont');
  if (!sel || sel.dataset.bound) { rrWelcomeFontApply(); return; }
  sel.dataset.bound = '1';
  RR_WELCOME_FONTS.forEach(function (f) {
    var o = document.createElement('option');
    o.value = f.id; o.textContent = f.name;
    sel.appendChild(o);
  });
  sel.value = rrWelcomeFontGet().id;
  sel.addEventListener('change', function () {
    try { localStorage.setItem('rrWelcomeFont', sel.value); } catch (e) {}
    rrWelcomeFontApply();
    rrWelcomeReplay();
  });
  rrWelcomeFontApply();
}
function rrWelcomeApply() {
  var t = rrWelcomeGet().trim();
  var box = document.getElementById('rrWelcome'), el = document.getElementById('rrWelcomeText');
  if (!box || !el) return;
  rrWelcomeFontInit();
  rrWelcomeBuild(el, t);
  box.style.display = t ? '' : 'none';
}
/** 글자 한 자씩 굴러 들어오며 채워지는 애니메이션: 글자별 span + 순차 지연(CSS 애니메이션) */
function rrWelcomeBuild(el, t) {
  el.textContent = '';
  el.setAttribute('aria-label', t);
  var i = 0;
  Array.from(t).forEach(function (ch) {
    var sp = document.createElement('span');
    sp.className = 'rr-ch' + (ch === ' ' ? ' rr-ch--sp' : '');
    sp.setAttribute('aria-hidden', 'true');
    sp.textContent = ch === ' ' ? '\u00a0' : ch;
    sp.style.setProperty('--i', String(i++));
    el.appendChild(sp);
  });
}
/** 화면이 다시 보일 때마다 처음부터 다시 굴러 들어오도록 재생 */
function rrWelcomeReplay() {
  var el = document.getElementById('rrWelcomeText');
  if (!el) return;
  el.classList.remove('rr-welcome--play');
  void el.offsetWidth;
  el.classList.add('rr-welcome--play');
}
(function rrWelcomeInit() {
  function init() {
    var inp = document.getElementById('rrWelcomeInput');
    rrWelcomeApply();
    if (!inp || inp.dataset.bound) return;
    inp.dataset.bound = '1';
    inp.value = rrWelcomeGet();
    var save = function () {
      try { localStorage.setItem('rrWelcomeText', inp.value.trim()); } catch (e) {}
      rrWelcomeApply();
    };
    inp.addEventListener('input', save);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('change', rrWelcomeReplay);
    var box = document.getElementById('rrWelcome');
    if (box && typeof IntersectionObserver !== 'undefined') {
      new IntersectionObserver(function (en) { if (en[0] && en[0].isIntersecting) rrWelcomeReplay(); }).observe(box);
    } else rrWelcomeReplay();
    // 30초마다 글자 입장 애니메이션 재생(화면에 보일 때만)
    setInterval(function () {
      var b = document.getElementById('rrWelcome');
      if (b && b.offsetParent !== null && !document.hidden) rrWelcomeReplay();
    }, 30000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();


/* ===== 2026-11-08: 선수 프로필 오버레이 — 트랙 아바타 클릭 시 가운데에 크게(사진·순위·속도·거리 실시간) ===== */
var rrProfileTimer = null;
function rrProfileSorted() {
  return [...window.rollerRaceState.speedometers].filter(function (x) { return x.connected && x.totalDistance > 0; })
    .sort(function (a, b) { return b.totalDistance - a.totalDistance; });
}
function rrProfileFmt(n, d) { n = Number(n); return isFinite(n) ? n.toFixed(d) : (0).toFixed(d); }
function rrProfileRender() {
  var root = document.getElementById('rrProfile');
  if (!root || root.hidden) return;
  var tid = Number(root.dataset.tid);
  var sp = window.rollerRaceState.speedometers.find(function (x) { return x.id === tid; });
  if (!sp) return;
  var sorted = rrProfileSorted();
  var idx = sorted.findIndex(function (x) { return x.id === tid; });
  var rank = idx >= 0 ? idx + 1 : 0;
  var name = (sp.pairingName || '').trim();
  var color = getMascotColor(tid);
  root.style.setProperty('--rr-c', color);
  root.dataset.pos = rank || '';
  var q = function (sel) { return root.querySelector(sel); };
  q('.rrp__name').textContent = name || ('트랙' + tid);
  q('.rrp__track').textContent = 'TRACK ' + tid;
  var suf = rank === 1 ? 'ST' : rank === 2 ? 'ND' : rank === 3 ? 'RD' : 'TH';
  q('.rrp__rank-num').textContent = rank || '-';
  q('.rrp__rank-suf').textContent = rank ? suf : '';
  q('.rrp__rank-of').textContent = rank ? ('/ ' + sorted.length) : (sp.connected ? '출발 대기' : '미연결');
  q('[data-f="speed"]').textContent = sp.connected ? rrProfileFmt(sp.currentSpeed, 1) : '-';
  q('[data-f="avg"]').textContent = rrProfileFmt(sp.averageSpeed, 1);
  q('[data-f="max"]').textContent = rrProfileFmt(sp.maxSpeed, 1);
  q('[data-f="dist"]').textContent = rrProfileFmt(sp.totalDistance, 2);
  var gap = '-';
  if (rank > 1) { var g = rrFormatGap(Math.max(0, sorted[0].totalDistance - sp.totalDistance)); gap = g; }
  else if (rank === 1) gap = 'LEADER';
  q('[data-f="gap"]').textContent = gap;
  // 우측(사진·순위 오른쪽): 화면에 보이는 해당 트랙 속도계의 원호(다이얼)만 복제 — 헤더·정보 블럭·순위 배지는 제외(0.5초마다 갱신)
  var gz = q('.rrp__gauge');
  if (gz) {
    var srcCard = document.getElementById('speedometer-' + tid);
    var srcDial = srcCard && srcCard.querySelector('.speedometer-dial');
    if (srcDial) {
      var wrap = document.createElement('div');
      wrap.className = 'speedometer-container rrp__gauge-card' + (srcCard.classList.contains('rr-grouped') ? ' rr-grouped' : '') + (srcCard.classList.contains('rr-idle') ? ' rr-idle' : '');
      var gc = srcCard.style.getPropertyValue('--rr-gc'); if (gc) wrap.style.setProperty('--rr-gc', gc);
      var dc = srcDial.cloneNode(true);
      dc.querySelectorAll('.rank-display-bottom, .rr-sp-badge').forEach(function (n) { n.remove(); });
      wrap.appendChild(dc);
      /* 속도계 카드만 교체 — 아래 STELVIO 로고(.rrp__logo)는 유지해 깜박임 방지 */
      var oldCard = gz.querySelector('.rrp__gauge-card');
      if (oldCard) oldCard.replaceWith(wrap); else gz.insertBefore(wrap, gz.firstChild);
    } else { var oc = gz.querySelector('.rrp__gauge-card'); if (oc) oc.remove(); }
  }
  // 사진(크게)
  var av = q('.rrp__photo');
  var url = rrAvatarUrl(name, tid);
  var adjB = q('.rrp__adjust'); if (adjB) adjB.hidden = !(rrAvatarOverrides()[String(tid)] && rrAvatarSources()[String(tid)]);
  var want = url ? 'i:' + url.length + url.slice(-24) : 't:' + name.charAt(0);
  if (av.dataset.k !== want) {
    av.dataset.k = want; av.textContent = '';
    if (url) { var img = document.createElement('img'); img.alt = ''; img.src = url; av.appendChild(img); }
    else { var sp2 = document.createElement('span'); sp2.textContent = (name || String(tid)).charAt(0).toUpperCase(); av.appendChild(sp2); }
  }
}
/** 이전/다음 트랙으로 채널 변경 — 기기·선수명이 등록된 트랙 우선(2개 미만이면 전체 트랙) */
function rrProfileStep(dir) {
  var root = document.getElementById('rrProfile');
  if (!root) return;
  var all = (window.rollerRaceState.speedometers || []).slice().sort(function (a, b) { return a.id - b.id; });
  var reg = all.filter(function (x) { return x.deviceId || (x.pairingName || '').trim(); });
  var list = reg.length >= 2 ? reg : all;
  if (list.length < 2) return;
  var cur = Number(root.dataset.tid);
  var i = list.findIndex(function (x) { return x.id === cur; });
  if (i < 0) { i = dir > 0 ? -1 : 0; }
  var nx = list[(i + (dir > 0 ? 1 : -1) + list.length) % list.length];
  root.dataset.tid = String(nx.id);
  root.querySelector('.rrp__photo').dataset.k = '';
  rrProfileRender();
}
window.rrProfileStep = rrProfileStep;
function rrCloseProfile() {
  var root = document.getElementById('rrProfile');
  if (root) { root.classList.remove('rrp--open'); setTimeout(function () { if (!root.classList.contains('rrp--open')) root.hidden = true; }, 260); }
  if (rrProfileTimer) { clearInterval(rrProfileTimer); rrProfileTimer = null; }
  document.removeEventListener('keydown', rrProfileKey, true);
}
function rrProfileKey(e) {
  if (e.key === 'Escape') { e.stopPropagation(); rrCloseProfile(); }
  else if (e.key === 'ArrowLeft') { e.stopPropagation(); rrProfileStep(-1); }
  else if (e.key === 'ArrowRight') { e.stopPropagation(); rrProfileStep(1); }
}
window.rrCloseProfile = rrCloseProfile;
window.rrOpenProfile = function (tid, ev) {
  if (ev) { ev.stopPropagation(); ev.preventDefault(); }
  var host = document.getElementById('rollerRaceDashboardScreen') || document.body;
  var root = document.getElementById('rrProfile');
  if (!root) {
    root = document.createElement('div');
    root.id = 'rrProfile'; root.className = 'rrp'; root.hidden = true;
    root.innerHTML =
      '<div class="rrp__card" role="dialog" aria-modal="true" aria-label="선수 프로필">' +
        '<button type="button" class="rrp__close" aria-label="닫기">✕</button>' +
        '<div class="rrp__top"><button type="button" class="rrp__nav" data-nav="-1" aria-label="이전 트랙">‹ 이전</button><span class="rrp__track"></span><button type="button" class="rrp__nav" data-nav="1" aria-label="다음 트랙">다음 ›</button><span class="rrp__live">LIVE</span></div>' +
        '<div class="rrp__hero">' +
          '<div class="rrp__photo-wrap"><div class="rrp__photo"></div>' +
            '<button type="button" class="rrp__change">사진 변경</button>' +
            '<button type="button" class="rrp__change rrp__adjust" hidden>위치 조정</button></div>' +
          '<div class="rrp__id"><div class="rrp__name"></div>' +
            '<div class="rrp__rank"><span class="rrp__rank-num">-</span><span class="rrp__rank-suf"></span><span class="rrp__rank-of"></span></div></div>' +
          '<div class="rrp__gauge" aria-label="속도계"><img class="rrp__logo" src="assets/img/stelvio_w.png" alt="STELVIO" draggable="false"></div>' +
        '</div>' +
        '<div class="rrp__stats">' +
          '<div class="rrp__stat rrp__stat--speed"><label>SPEED</label><b data-f="speed">-</b><small>km/h</small></div>' +
          '<div class="rrp__stat rrp__stat--dist"><label>DISTANCE</label><b data-f="dist">0.00</b><small>km</small></div>' +
          '<div class="rrp__stat"><label>AVG</label><b data-f="avg">0.0</b><small>km/h</small></div>' +
          '<div class="rrp__stat"><label>MAX</label><b data-f="max">0.0</b><small>km/h</small></div>' +
          '<div class="rrp__stat rrp__stat--gap"><label>GAP</label><b data-f="gap">-</b><small>to leader</small></div>' +
        '</div>' +
      '</div>';
    host.appendChild(root);
    root.addEventListener('click', function (e) { if (e.target === root) rrCloseProfile(); });
    root.querySelector('.rrp__close').addEventListener('click', rrCloseProfile);
    root.querySelectorAll('.rrp__nav').forEach(function (b) { b.addEventListener('click', function () { rrProfileStep(Number(b.dataset.nav)); }); });
    root.querySelector('.rrp__change:not(.rrp__adjust)').addEventListener('click', function () { window.rrAvatarPickForTrack(Number(root.dataset.tid)); });
    root.querySelector('.rrp__adjust').addEventListener('click', function () { window.rrAvatarReadjust(Number(root.dataset.tid)); });
  }
  root.dataset.tid = String(tid);
  root.querySelector('.rrp__photo').dataset.k = '';
  root.hidden = false;
  rrProfileRender();
  requestAnimationFrame(function () { root.classList.add('rrp--open'); });
  if (rrProfileTimer) clearInterval(rrProfileTimer);
  rrProfileTimer = setInterval(rrProfileRender, 500);
  document.addEventListener('keydown', rrProfileKey, true);
};


/* ===== 2026-11-08: 환영 팝업 — 경기 시작 전 화면 가운데에 환영 이미지를 크게 게시 ===== */
var RR_WP_KEY = 'rrWelcomePopupImg';
function rrWpGet() { try { return localStorage.getItem(RR_WP_KEY) || ''; } catch (e) { return ''; } }
function rrWpRefreshMenu() {
  var has = !!rrWpGet();
  var pub = document.getElementById('rrWpPublish');
  var del = document.getElementById('rrWpDelete');
  var shown = !!document.getElementById('rrWelcomePopup');
  if (pub) { pub.textContent = shown ? '내리기' : '게시'; pub.disabled = !has; pub.classList.toggle('is-on', shown); }
  if (del) del.hidden = !has;
  var th = document.getElementById('rrWpThumb');
  if (th) {
    th.innerHTML = '';
    if (has) { var im = document.createElement('img'); im.alt = '환영팝업 미리보기'; im.src = rrWpGet(); th.appendChild(im); }
    else { var sp = document.createElement('span'); sp.textContent = '등록된 이미지 없음'; th.appendChild(sp); }
  }
}
function rrWelcomePopupHide() {
  var el = document.getElementById('rrWelcomePopup');
  if (el) { el.remove(); }
  document.removeEventListener('keydown', rrWpKey, true);
  rrWpRefreshMenu();
}
function rrWpKey(e) { if (e.key === 'Escape') rrWelcomePopupHide(); }
function rrWelcomePopupShow() {
  var src = rrWpGet();
  if (!src) { if (typeof showToast === 'function') showToast('먼저 환영팝업 이미지를 등록해 주세요', 'warning'); return; }
  rrWelcomePopupHide();
  var el = document.createElement('div');
  el.id = 'rrWelcomePopup';
  el.className = 'rrwp';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', '환영 이미지');
  el.innerHTML = '<div class="rrwp__box"><img class="rrwp__img" alt="환영 이미지"><div class="rrwp__brand"><img class="rrwp__logo" src="assets/img/stelvio-logo-cut.png?v=1" alt="STELVIO AI" draggable="false"><div class="rrwp__spons rrwp__spons--l"><div class="rrwp__spons-row"><img src="assets/img/100man.jpg?v=1" alt="백만킬로 사이클 아카데미" draggable="false"></div><span class="rrwp__spons-url">백만킬로 사이클 아카데미</span></div></div></div><button type="button" class="rrwp__x" aria-label="닫기">✕</button>';
  el.querySelector('.rrwp__img').src = src;
  el.querySelector('.rrwp__img').addEventListener('click', rrWelcomePopupHide);
  el.addEventListener('click', function (e) { if (e.target === el) rrWelcomePopupHide(); });
  el.querySelector('.rrwp__x').addEventListener('click', rrWelcomePopupHide);
  try { rrWsClose(); } catch (e) {}
  document.body.appendChild(el);
  document.addEventListener('keydown', rrWpKey, true);
  rrWpRefreshMenu();
}
function rrWelcomePopupToggle() {
  if (document.getElementById('rrWelcomePopup')) rrWelcomePopupHide(); else rrWelcomePopupShow();
}
function rrWelcomePopupDelete() {
  rrWelcomePopupHide();
  try { localStorage.removeItem(RR_WP_KEY); } catch (e) {}
  rrWpRefreshMenu();
  if (typeof showToast === 'function') showToast('환영팝업 이미지를 삭제했습니다');
}
/* 배경 제거(가장자리에서 시작해 배경색과 비슷한 영역을 투명 처리 + 경계 부드럽게) */
function rrWpOpt() {
  var def = { bg: true, tol: 40, tint: true, color: '#ffc58a', alpha: 35 };
  try { var o = JSON.parse(localStorage.getItem('rrWelcomePopupOpt') || 'null'); if (o) return { bg: o.bg !== false, tol: Number(o.tol) || 40, tint: o.tint !== false, color: o.color || def.color, alpha: o.alpha != null ? Number(o.alpha) : def.alpha }; } catch (e) {}
  return def;
}
function rrWpSetOpt(o) { try { localStorage.setItem('rrWelcomePopupOpt', JSON.stringify(o)); } catch (e) {} }
function rrWpRemoveBg(canvas, tol) {
  var w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
  var im = ctx.getImageData(0, 0, w, h), d = im.data, n = w * h;
  // 이미 투명 배경이면(모서리 알파가 낮으면) 그대로 사용
  var corners = [0, w - 1, (h - 1) * w, n - 1];
  var transCnt = 0; corners.forEach(function (i) { if (d[i * 4 + 3] < 200) transCnt++; });
  if (transCnt >= 3) return;
  // 배경색: 테두리 픽셀 평균(모서리 주변 가중)
  var sr = 0, sg = 0, sb = 0, c = 0;
  function acc(x, y) { var i = (y * w + x) * 4; sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; c++; }
  for (var x = 0; x < w; x += 2) { acc(x, 0); acc(x, h - 1); }
  for (var y = 0; y < h; y += 2) { acc(0, y); acc(w - 1, y); }
  var br = sr / c, bgc = sg / c, bb = sb / c;
  function dist(i) { var dr = d[i * 4] - br, dg = d[i * 4 + 1] - bgc, db = d[i * 4 + 2] - bb; return Math.sqrt(dr * dr + dg * dg + db * db); }
  var removed = new Uint8Array(n), stack = [];
  function push(i) { if (!removed[i] && dist(i) <= tol) { removed[i] = 1; stack.push(i); } }
  for (var x2 = 0; x2 < w; x2++) { push(x2); push((h - 1) * w + x2); }
  for (var y2 = 0; y2 < h; y2++) { push(y2 * w); push(y2 * w + w - 1); }
  while (stack.length) {
    var i = stack.pop(), px = i % w, py = (i / w) | 0;
    if (px > 0) push(i - 1);
    if (px < w - 1) push(i + 1);
    if (py > 0) push(i - w);
    if (py < h - 1) push(i + w);
  }
  var feather = Math.max(8, tol * 0.6);
  for (var k = 0; k < n; k++) {
    if (removed[k]) { d[k * 4 + 3] = 0; continue; }
    var px2 = k % w, py2 = (k / w) | 0;
    var near = (px2 > 0 && removed[k - 1]) || (px2 < w - 1 && removed[k + 1]) || (py2 > 0 && removed[k - w]) || (py2 < h - 1 && removed[k + w]);
    if (near) {
      var a2 = Math.min(1, Math.max(0, (dist(k) - tol) / feather));
      d[k * 4 + 3] = Math.round(d[k * 4 + 3] * Math.max(a2, 0.15));
    }
  }
  ctx.putImageData(im, 0, 0);
}
function rrWpProcess(srcData, done) {
  var img = new Image();
  img.onload = function () {
    var max = 1000, w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, max / Math.max(w, h));
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    var o = rrWpOpt();
    if (o.bg) { try { rrWpRemoveBg(c, o.tol); } catch (e) { console.warn('[환영팝업] 배경 제거 실패', e); } }
    // 제거된(투명) 영역에 선택한 색을 설정한 강도(불투명도)로 채움
    if (o.tint && o.alpha > 0) {
      var c2 = document.createElement('canvas'); c2.width = c.width; c2.height = c.height;
      var x2 = c2.getContext('2d');
      x2.globalAlpha = Math.min(1, Math.max(0, o.alpha / 100));
      x2.fillStyle = o.color; x2.fillRect(0, 0, c2.width, c2.height);
      x2.globalAlpha = 1; x2.drawImage(c, 0, 0);
      c = c2;
    }
    var out = c.toDataURL('image/webp', 0.92);
    if (out.indexOf('data:image/webp') !== 0) out = c.toDataURL('image/png');
    done(out);
  };
  img.src = srcData;
}
function rrWpStore(processed) {
  try { localStorage.setItem(RR_WP_KEY, processed); return true; } catch (e) { return false; }
}
function rrWpFromFile(file) {
  if (!file || !/^image\//.test(file.type)) return;
  var fr = new FileReader();
  fr.onload = function () {
    // 원본은 재조정(허용치 변경)용으로 줄여서 보관
    var im0 = new Image();
    im0.onload = function () {
      var k0 = Math.min(1, 1000 / Math.max(im0.naturalWidth, im0.naturalHeight));
      var c0 = document.createElement('canvas');
      c0.width = Math.max(1, Math.round(im0.naturalWidth * k0)); c0.height = Math.max(1, Math.round(im0.naturalHeight * k0));
      c0.getContext('2d').drawImage(im0, 0, 0, c0.width, c0.height);
      var src = /png|webp|gif/.test(file.type) ? c0.toDataURL('image/webp', 0.9) : c0.toDataURL('image/jpeg', 0.9);
      if (src.indexOf('data:image/webp') !== 0 && /png|webp|gif/.test(file.type)) src = c0.toDataURL('image/png');
      rrWpProcess(src, function (out) {
        try { localStorage.setItem('rrWelcomePopupSrc', src); } catch (e) { try { localStorage.removeItem('rrWelcomePopupSrc'); } catch (e2) {} }
        if (rrWpStore(out)) {
          if (typeof showToast === 'function') showToast('환영팝업 이미지를 등록했습니다 — "게시"를 누르면 화면에 표시됩니다');
        } else if (typeof showToast === 'function') showToast('이미지가 너무 커서 저장하지 못했습니다. 더 작은 이미지를 사용해 주세요', 'error');
        rrWpRefreshMenu();
      });
    };
    im0.src = fr.result;
  };
  fr.readAsDataURL(file);
}
/** 배경 제거 옵션(체크·허용치) 변경 시 원본으로 다시 처리 */
function rrWpReprocess() {
  var src = null; try { src = localStorage.getItem('rrWelcomePopupSrc'); } catch (e) {}
  if (!src) return;
  rrWpProcess(src, function (out) { rrWpStore(out); rrWpRefreshMenu(); });
}
/* 과거에 PNG 로 저장된 대용량 원본(수 MB)을 webp 로 1회 재압축 — localStorage 점유 축소 */
(function rrWpShrinkLegacySrc() {
  try {
    var v = localStorage.getItem('rrWelcomePopupSrc');
    if (!v || v.length < 500000) return;
    var im = new Image();
    im.onload = function () {
      try {
        var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        c.getContext('2d').drawImage(im, 0, 0);
        var out = c.toDataURL('image/webp', 0.88);
        if (out.indexOf('data:image/webp') === 0 && out.length < v.length) localStorage.setItem('rrWelcomePopupSrc', out);
      } catch (e) {}
    };
    im.onerror = function () {};
    im.src = v;
  } catch (e) {}
})();
(function rrWpInit() {
  function init() {
    var f = document.getElementById('rrWpFile');
    if (f && !f.dataset.bound) {
      f.dataset.bound = '1';
      f.addEventListener('change', function () { rrWpFromFile(f.files && f.files[0]); f.value = ''; });
    }
    var cb = document.getElementById('rrWpAutoBg'), rg = document.getElementById('rrWpTol');
    var tb = document.getElementById('rrWpTint'), tc = document.getElementById('rrWpTintColor'), ta = document.getElementById('rrWpTintAlpha');
    if (cb && !cb.dataset.bound) {
      cb.dataset.bound = '1';
      var o = rrWpOpt(); cb.checked = o.bg; if (rg) rg.value = o.tol;
      if (tb) tb.checked = o.tint; if (tc) tc.value = o.color; if (ta) ta.value = o.alpha;
      var t = null;
      var apply = function () {
        rrWpSetOpt({ bg: cb.checked, tol: rg ? Number(rg.value) : 40, tint: tb ? tb.checked : false, color: tc ? tc.value : '#ffc58a', alpha: ta ? Number(ta.value) : 35 });
        if (rg) rg.disabled = !cb.checked;
        if (tc) tc.disabled = !(tb && tb.checked); if (ta) ta.disabled = !(tb && tb.checked);
        clearTimeout(t); t = setTimeout(rrWpReprocess, 200);
      };
      [cb, rg, tb, tc, ta].forEach(function (el) { if (el) el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', apply); });
      if (rg) rg.disabled = !cb.checked;
      if (tc) tc.disabled = !(tb && tb.checked); if (ta) ta.disabled = !(tb && tb.checked);
    }
    rrWpRefreshMenu();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
window.rrWelcomePopupToggle = rrWelcomePopupToggle;
window.rrWelcomePopupDelete = rrWelcomePopupDelete;
window.rrWelcomePopupHide = rrWelcomePopupHide;

/* 환영 전광판 설정 창 */
function rrWsOpen() {
  var m = document.getElementById('rrWelcomeSettings');
  if (!m) return;
  var inp = document.getElementById('rrWelcomeInput');
  if (inp) inp.value = rrWelcomeGet();
  rrWpRefreshMenu();
  m.classList.remove('hidden');
}
function rrWsClose() {
  var m = document.getElementById('rrWelcomeSettings');
  if (m) m.classList.add('hidden');
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && !document.getElementById('rrWelcomePopup')) rrWsClose();
});
window.rrWsOpen = rrWsOpen;
window.rrWsClose = rrWsClose;


/* ===== STELVIO Race PC 화면 모드(다크/화이트) ===== */
function rrThemeGet() {
  try { return localStorage.getItem('rrRaceTheme') === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
}
function rrThemeApply(mode) {
  const scr = document.getElementById('rollerRaceDashboardScreen');
  if (scr) scr.classList.toggle('rr-theme-light', mode === 'light');
  document.querySelectorAll('input[name="rrThemeMode"]').forEach(function (r) { r.checked = (r.value === mode); });
  const tb = document.getElementById('btnRaceThemeToggle'); if (tb) tb.textContent = mode === 'light' ? '다크 모드' : '화이트 모드';
}
function rrThemeSet(mode) {
  mode = mode === 'light' ? 'light' : 'dark';
  try { localStorage.setItem('rrRaceTheme', mode); } catch (e) {}
  rrThemeApply(mode);
}
window.rrThemeSet = rrThemeSet;
window.rrThemeToggle = function () { rrThemeSet(rrThemeGet() === 'light' ? 'dark' : 'light'); };
(function () {
  function init() { rrThemeApply(rrThemeGet()); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();


/* =====================================================================
 * 2026-11-18 단체(조별) 모드 + 창분할 표시 개수 지정
 *  - 거리 모드 '단체': 조 수(1~10) 지정 → 조별 트랙 선택(앞 조가 고른 트랙은 비활성)
 *  - 조별 합산 누적거리를 누적거리 우측에 표시, 목표 거리 도달 순서가 순위, 모든 조 도착 시 종료
 *  - 속도계 카드 우측 상단(헤더 아래)에 조 표시
 *  - 창분할(축소) 보기 하단의 숫자로 한 줄 속도계·트랙 표시 개수 지정(기본 5)
 * ===================================================================== */
function rrGroupSettings() {
  const st = window.rollerRaceState.raceSettings;
  if (!Array.isArray(st.groups)) st.groups = [];
  return st;
}
/** [{no, tracks, dist, active}] — 합산 거리(km)는 조에 속한 모든 트랙의 누적거리 합 */
function rrGroupStats() {
  const st = rrGroupSettings();
  const n = Math.max(1, Math.min(10, Number(st.groupCount) || 1));
  const sps = window.rollerRaceState.speedometers || [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const tracks = (st.groups[i] || []).map(Number);
    let dist = 0, active = false;
    tracks.forEach(id => {
      const sp = sps.find(s => Number(s.id) === id);
      if (!sp) return;
      dist += Number(sp.totalDistance) || 0;
      if (sp.deviceId && sp.connected) active = true;
    });
    out.push({ no: i + 1, tracks: tracks, dist: dist, active: active });
  }
  return out;
}
/** {트랙번호: 조번호} */
function rrGroupOfTrackMap() {
  const m = {};
  rrGroupStats().forEach(g => g.tracks.forEach(t => { m[t] = g.no; }));
  return m;
}
/** 조별 구분 색상(1조~10조) */
var RR_GROUP_COLORS = ['#ef4444', '#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#64748b'];
function rrGroupColor(no) { return RR_GROUP_COLORS[(Number(no) - 1) % RR_GROUP_COLORS.length]; }
function rrGroupIsOn() {
  const st = window.rollerRaceState && window.rollerRaceState.raceSettings;
  return !!st && st.distanceMode === 'group';
}
/** 전광판 조별 합산 거리 + 속도계 조 배지 갱신 */
function rrGroupRefresh() {
  const scrEl = document.getElementById('rollerRaceDashboardScreen');
  const sbEl = document.querySelector('#rollerRaceDashboardScreen .scoreboard-display');
  const splitNow = !!(scrEl && scrEl.classList.contains('rr-split'));
  const on = rrGroupIsOn();
  const boxL = document.getElementById('scoreboardGroupDist');
  const boxR = document.getElementById('scoreboardGroupDistR');
  /* 전광판 누적거리 단위(km) 크기 = 소수점 이하와 동일(정수 글자의 30%) — 통합/개인 전용(단체는 누적거리를 숨김) */
  if (!on) {
    try {
      const dEl0 = document.getElementById('scoreboardDistance');
      const uEl0 = dEl0 && dEl0.parentNode && dEl0.parentNode.querySelector('.scoreboard-unit');
      if (!splitNow) { const v1 = dEl0 && dEl0.closest('.scoreboard-value'); if (v1) v1.style.fontSize = ''; }
      if (dEl0 && uEl0) uEl0.style.setProperty('font-size', ((parseFloat(getComputedStyle(dEl0).fontSize) || 28) * 0.3).toFixed(1) + 'px', 'important');
    } catch (e) {}
  }
  if (sbEl) sbEl.classList.toggle('rr-sb-grp', on);
  if (sbEl && !on) sbEl.classList.remove('rr-act-l', 'rr-act-r');
  if (sbEl && !on) { sbEl.style.removeProperty('--rr-sbl'); sbEl.style.removeProperty('--rr-sbr'); sbEl.style.removeProperty('--rr-sbl1'); sbEl.style.removeProperty('--rr-sbr1'); sbEl.style.removeProperty('--rr-sbl-bg'); sbEl.style.removeProperty('--rr-sbr-bg'); ['l','r'].forEach(function (k) { ['-f','-g','-b','-b2','-h'].forEach(function (x) { sbEl.style.removeProperty('--rr-sb' + k + x); }); }); }
  if (!on) {
    /* 통합/개인 모드: 단체 적용 전 화면 그대로 — 조별 표시·인라인 스타일 모두 제거 */
    [boxL, boxR].forEach(bx => { if (bx) { bx.style.display = 'none'; bx.innerHTML = ''; bx.removeAttribute('style'); bx.style.display = 'none'; } });
    const r0 = boxL && boxL.parentNode; if (r0) { r0.style.flexDirection = ''; r0.style.alignItems = ''; }
    try { rrDonSbRefresh(); } catch (e) {}
  } else if (boxL && boxR) {
    try { rrDonSbRefresh(); } catch (e) {}
    /* 단체: 통합 누적거리·개인 랭킹 숨김. 2개조 = 좌 1조 / 가운데 경과시간 / 우 2조, 3개조 이상 = 좌 1·2조 / 우 3·4조… (CSS .rr-sb-grp) */
    const gs = rrGroupStats();
    const gf = window.rollerRaceState.groupFinish || {};
    /* 진행바 기준(2026-11-23): 거리 체크 → 목표 거리 / 시간만 체크 → 설정 시간 대비 경과 / 둘 다 체크 → 거리 */
    const tgt = (rrGroupSettings().endByDistance && Number(rrGroupSettings().targetDistance) > 0) ? Number(rrGroupSettings().targetDistance) : 0;
    const tmode = !tgt && rrTimeModeOn();
    const tpct = tmode ? Math.max(0, Math.min(100, ((window.rollerRaceState.raceState === 'idle' ? 0 : (window.rollerRaceState.totalElapsedTime || 0)) / Number(rrGroupSettings().targetTime)) * 100)) : 0;
    const n = gs.length;
    const nl = Math.ceil(n / 2);
    const parts = [gs.slice(0, nl), gs.slice(nl)];
    /* 전광판 테두리 띠: 좌 절반 = 좌측 조 색(여러 조면 그라데이션), 우 절반 = 우측 조 색 (CSS .rr-sb-grp) */
    if (sbEl) {
      const stops = function (arr) {
        const cs = arr.map(g => rrGroupColor(g.no));
        if (!cs.length) return 'transparent, transparent';
        return cs.length === 1 ? cs[0] + ', ' + cs[0] : cs.join(', ');
      };
      /* 선수 연결 현황: 좌/우 쪽 조들의 선수(트랙) 중 연결된(센서 데이터 수신) 비율만큼 램프를 아래에서부터 점등 — 전원 연결 시 전체 점등 */
      const spsAll = window.rollerRaceState.speedometers || [];
      const litFrac = function (arr) {
        let tot = 0, con = 0;
        arr.forEach(g => g.tracks.forEach(t => { tot++; const sp = spsAll.find(x => Number(x.id) === Number(t)); if (sp && sp.connected) con++; }));
        return tot ? con / tot : 0;
      };
      /* 램프는 전구 8개 — 연결 비율을 8단계로 올림(1명이라도 연결되면 최소 1개, 전원 연결 시 8개) */
      const q10 = function (f) { return f >= 1 ? 1 : f > 0 ? Math.max(1, Math.round(f * 8)) / 8 : 0; };
      const fL = q10(litFrac(parts[0])), fR = q10(litFrac(parts[1]));
      /* 좌/우 쪽 조 선수 중 속도계가 동작(연결 + 현재 속도 > 0)하는 선수가 있으면 해당 쪽 램프 느린 점멸 (.rr-act-l / .rr-act-r) */
      const actOf = function (arr) {
        return arr.some(g => g.tracks.some(t => { const sp = spsAll.find(x => Number(x.id) === Number(t)); return !!(sp && sp.connected && (Number(sp.currentSpeed) || 0) > 0); }));
      };
      /* 2026-11-23 우세 조가 있는 쪽 전등만 점멸 유지(동작 중일 때), 열세 쪽은 점멸 없이 점등 상태 — 우세 조가 아직 없으면(모두 0) 기존처럼 동작 여부로 */
      let ld0 = 0, ldD0 = 0;
      gs.forEach(g => { if (!gf[g.no] && g.dist > ldD0 + 1e-9) { ldD0 = g.dist; ld0 = g.no; } });
      const leadL = ld0 > 0 && parts[0].some(g => g.no === ld0), leadR = ld0 > 0 && parts[1].some(g => g.no === ld0);
      sbEl.classList.toggle('rr-act-l', ld0 > 0 ? (leadL && actOf(parts[0])) : actOf(parts[0]));
      sbEl.classList.toggle('rr-act-r', ld0 > 0 ? (leadR && actOf(parts[1])) : actOf(parts[1]));
      const prevLit = sbEl.__rrLit || { l: 0, r: 0 };
      sbEl.__rrLit = { l: fL, r: fR };
      [['l', fL, parts[0]], ['r', fR, parts[1]]].forEach(function (a) {
        const f = a[1], k = '--rr-sb' + a[0];
        /* 새로 점등(연결 증가)될 때 한 번 번쩍이는 점화 효과 */
        if (f > (prevLit[a[0]] || 0) + 0.004) {
          const cn = 'rr-ign-' + a[0];
          sbEl.classList.remove(cn); void sbEl.offsetWidth; sbEl.classList.add(cn);
          clearTimeout(sbEl['__ign' + a[0]]);
          sbEl['__ign' + a[0]] = setTimeout(function () { sbEl.classList.remove(cn); }, 1200);
        }
        sbEl.style.setProperty(k, f > 0 ? stops(a[2]) : 'transparent, transparent');
        sbEl.style.setProperty(k + '-f', String(f));
        sbEl.style.setProperty(k + '-g', (f * 85).toFixed(1) + '%');
        sbEl.style.setProperty(k + '-b', (f * 46).toFixed(1) + '%');
        sbEl.style.setProperty(k + '-b2', (f * 14).toFixed(1) + '%');
        sbEl.style.setProperty(k + '-h', (f * 34).toFixed(1) + '%');
      });
      /* 램프 글로우용 단색: 좌 = 좌측 첫 조, 우 = 우측 마지막 조 */
      const lastC = function (arr, i) { return arr.length ? rrGroupColor(arr[i < 0 ? arr.length - 1 : i].no) : 'transparent'; };
      sbEl.style.setProperty('--rr-sbl1', lastC(parts[0], 0));
      sbEl.style.setProperty('--rr-sbr1', lastC(parts[1], -1));
      /* 전광판 바탕: 어두운 바탕에 좌/우 전등(조 색)이 비추는 빛 — 조(줄) 높이만큼 칸마다 가장자리에서 안쪽으로 번지며 사라짐.
         빛 세기는 램프가 켜진 정도(연결 비율)를 따르고, 아무도 연결되지 않아도 조 색이 은은히 보이도록 바닥 18% 유지 */
      const bandBg = function (arr, edge, f) {
        const n = arr.length;
        if (!n) return 'linear-gradient(transparent, transparent)';
        const k = 0.18 + 0.82 * f;
        const a1 = (74 * k).toFixed(1), a2 = (32 * k).toFixed(1), a3 = (10 * k).toFixed(1);
        const dir = edge === 'l' ? 90 : 270, x = edge === 'l' ? '0' : '100%', h = (100 / n).toFixed(2);
        return arr.map(function (g, i) {
          const c = rrGroupColor(g.no), y = n > 1 ? (i * 100 / (n - 1)).toFixed(2) : '0';
          return 'linear-gradient(' + dir + 'deg, color-mix(in srgb, ' + c + ' ' + a1 + '%, transparent) 0%, color-mix(in srgb, ' + c + ' ' + a2 + '%, transparent) 38%, color-mix(in srgb, ' + c + ' ' + a3 + '%, transparent) 72%, transparent 100%) ' + x + ' ' + y + '% / 50% ' + h + '% no-repeat';
        }).join(', ');
      };
      sbEl.style.setProperty('--rr-sbl-bg', bandBg(parts[0], 'l', fL));
      sbEl.style.setProperty('--rr-sbr-bg', bandBg(parts[1], 'r', fR));
    }
    /* 선두 조(아직 도착 전 중 누적거리 최대, 0 초과) */
    let leadNo = 0, leadD = 0;
    gs.forEach(g => { if (!gf[g.no] && g.dist > leadD + 1e-9) { leadD = g.dist; leadNo = g.no; } });
    const timeEl = document.getElementById('scoreboardTime');
    const basePx = timeEl ? parseFloat(getComputedStyle(timeEl).fontSize) || 28 : 28;
    const rows = Math.max(parts[0].length, parts[1].length, 1);
    /* 전광판 높이를 최대로 활용: 한 줄(조)당 높이 ÷ 1.9 = 누적거리 글자 크기 (2줄 구성: 거리 / 달성 바) */
    const sbH = sbEl ? sbEl.clientHeight : 0;
    const fillRatio = rows === 1 ? 0.67 : 0.88; /* 한쪽에 조가 1개면 전광판 높이의 약 2/3를 채워 크게 */
    const perRowH = (sbH > 60 ? sbH : basePx * 1.9) * fillRatio / rows;
    const Fpx = Math.max(11, Math.min(basePx * 2.6, perRowH / 1.9));
    [[boxL, parts[0], 'start'], [boxR, parts[1], 'end']].forEach(function (pr) {
      const bx = pr[0], list = pr[1], side = pr[2];
      if (!list.length) { bx.style.display = 'none'; bx.innerHTML = ''; return; }
      bx.style.display = '';
      bx.classList.toggle('rr-one', list.length === 1);
      bx.style.gridTemplateColumns = '1fr';
      bx.style.gridAutoFlow = 'row';
      bx.style.marginLeft = '0'; bx.style.marginTop = '';
      bx.style.rowGap = (basePx * 0.04).toFixed(1) + 'px';
      bx.style.textAlign = side === 'end' ? 'right' : 'left';
      bx.style.justifyItems = side === 'end' ? 'end' : 'start';
      bx.style.fontSize = Fpx.toFixed(1) + 'px';
      bx.style.alignSelf = 'stretch'; bx.style.gridTemplateRows = 'repeat(' + list.length + ', minmax(0, 1fr))';
      bx.innerHTML = list.map(g => {
        const f = gf[g.no];
        const d0 = (tgt > 0 && f ? Math.max(g.dist, tgt) : g.dist).toFixed(2), di = d0.indexOf('.');
        const d = di < 0 ? d0 : d0.slice(0, di) + '<span class="rr-frac">' + d0.slice(di) + '</span>';
        const col = rrGroupColor(g.no);
        const dv = tgt > 0 && f ? Math.max(g.dist, tgt) : g.dist;
        const pct = tgt > 0 ? Math.max(0, Math.min(100, dv / tgt * 100)) : tpct;
        const lead = (g.no === leadNo && !f) ? ' rr-lead' : '';
        /* 한 줄 = [조 태그] 누적거리 / 목표 · 달성 바(머리 불빛) · 달성율 · 결과 */
        return '<div class="rr-group-dist__row' + (g.active ? '' : ' rr-off') + (f ? ' rr-done' : '') + lead + '" style="--gc:' + col + ';--gb:' + rrGroupBandColor(g.no) + '">' +
          '<div class="rr-gd-l1"><span class="rr-group-pill" style="background:' + col + '">' + g.no + '조</span><span class="rr-gd-d">' + (rrDonOn() ? rrDonHtml(g) : d + (tgt > 0 ? '<span class="rr-frac rr-gd-tg">&nbsp;/&nbsp;' + (tgt % 1 ? tgt.toFixed(1) : tgt) + '&nbsp;km</span>' : '<span class="rr-frac rr-gd-tg">&nbsp;km</span>')) + '</span>' + (f ? (f.order === 1 ? ' <i class="rr-winner"><svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M7 3h10v2h3a1 1 0 0 1 1 1v1a5 5 0 0 1-4.3 4.95A5.01 5.01 0 0 1 13 14.9V17h3v2h1v2H7v-2h1v-2h3v-2.1a5.01 5.01 0 0 1-3.7-2.95A5 5 0 0 1 3 7V6a1 1 0 0 1 1-1h3V3Zm-2 4a3 3 0 0 0 2.2 2.9A8 8 0 0 1 7 7H5Zm14 0h-2a8 8 0 0 1-.2 2.9A3 3 0 0 0 19 7Z"/></svg> Winner</i>' : ' <i>' + f.order + '위</i>') : '') + '</div>' +
          ((tgt > 0 || tmode || rrDonOn()) ? '<div class="rr-gd-l2">' + ((tgt > 0 || tmode) ? '<span class="rr-gd-bar" aria-hidden="true"><i style="width:' + pct.toFixed(1) + '%"></i></span><span class="rr-gd-pct">' + Math.floor(pct) + '%</span>' : '') + (rrDonOn() ? rrDonKmHtml(dv) : '') + '</div>' : '') +
          '</div>';
      }).join('');
      /* 폭 초과 시 줄임: 5% 단위 + 히스테리시스(흔들림 방지) */
      const itemEl = bx.closest('.scoreboard-item');
      let q = 1;
      if (itemEl) {
        const avail = itemEl.clientWidth * 0.96;
        if (avail > 40 && bx.scrollWidth > avail) q = Math.max(0.3, avail / bx.scrollWidth * 0.97);
      }
      q = Math.floor(q * 20) / 20;
      const prev = bx.__rrSc;
      if (prev && q > prev && q < prev * 1.1) q = prev;
      bx.__rrSc = q;
      if (q < 0.999) bx.style.fontSize = (Fpx * q).toFixed(1) + 'px';
    });
  }
  const map = on ? rrGroupOfTrackMap() : {};
  document.querySelectorAll('#speedometerGrid .speedometer-container').forEach(c => {
    const g = map[Number(c.dataset.speedometerId)];
    /* 2026-11-23 단체 속도계도 개인·통합과 같은 디자인(카드 색조·테두리 없음) — 조는 정보 표시 띠 색(연결 시)으로만 구분 */
    c.classList.remove('rr-grouped');
    if (on && g) { c.dataset.rrGrp = String(g); c.style.setProperty('--rr-gc', rrGroupColor(g)); }
    else { delete c.dataset.rrGrp; c.style.removeProperty('--rr-gc'); }
  });
  /* 트랙 경기장 줄(맨 왼쪽 띠): 단체면 조 색상, 아니면 원래 색 */
  document.querySelectorAll('#speedometerList .speedometer-list-item').forEach((it, idx) => {
    const nm = it.querySelector('.list-item-track-number .list-item-name');
    const mm = nm && /(\d+)/.exec(nm.textContent || '');
    const tid = mm ? Number(mm[1]) : idx + 1;
    const g = map[tid];
    if (on && g) { it.classList.add('rr-grouped'); it.style.setProperty('--rr-gc', rrGroupColor(g)); }
    else { it.classList.remove('rr-grouped'); it.style.removeProperty('--rr-gc'); }
    /* 선수 기기 연결 시 트랙 줄 왼쪽 램프 점등(연결 전에는 소등) */
    const spT = (window.rollerRaceState.speedometers || []).find(x => Number(x.id) === tid);
    it.classList.toggle('rr-lit', !!(on && g && spT && spT.connected));
  });
  document.querySelectorAll('.rr-group-badge').forEach(el => {
    const id = Number(String(el.id).replace('rr-group-badge-', ''));
    const g = map[id];
    el.style.display = 'none'; /* 단체 속도계의 조 표시 라벨 제거(2026-11-23) */
  });
}
setInterval(function () { if (!rrScrOn()) return; try { rrGroupRefresh(); } catch (e) {} }, 1000);

/* 속도계: 기기 미등록(미연결)만 비활성('준비됨'은 활성) / 트랙 경기장 줄: 연결됨 전까지 비활성 — Coach PC 모니터의 빈 슬롯(.coach-slot--idle)과 같은 디자인 */
function rrConnIdleRefresh() {
  const sps = (window.rollerRaceState && window.rollerRaceState.speedometers) || [];
  /* 활성 = 기기가 등록된 상태(준비됨·연결됨). 기기 미등록(미연결)만 비활성 */
  const connOf = id => { const sp = sps.find(x => Number(x.id) === Number(id)); return !!(sp && (sp.deviceId || sp.__phoneLive)); };
  document.querySelectorAll('#speedometerGrid .speedometer-container').forEach(c => {
    c.classList.toggle('rr-idle', !connOf(c.dataset.speedometerId));
  });
  document.querySelectorAll('#speedometerList .speedometer-list-item').forEach((it, idx) => {
    const w = it.querySelector('[id^="track-wheel-"]');
    const tid = w ? Number(String(w.id).replace('track-wheel-', '')) : idx + 1;
    /* 트랙 경기장은 '연결됨'(센서 데이터 수신)이 될 때까지 비활성 — 준비됨도 비활성 */
    const spT2 = sps.find(x => Number(x.id) === Number(tid));
    it.classList.toggle('rr-idle', !(spT2 && spT2.connected));
  });
}
setInterval(function () { if (!rrScrOn()) return; try { rrConnIdleRefresh(); } catch (e) {} }, 1000);

function rrGroupPersist() {
  try { localStorage.setItem('rollerRaceSettings', JSON.stringify(window.rollerRaceState.raceSettings)); } catch (e) {}
}
/** 단체 설정 모달 열기 */
function rrGroupOpen() {
  const st = rrGroupSettings();
  let m = document.getElementById('rrGroupModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'rrGroupModal';
    m.className = 'rrgm';
    m.innerHTML = '<div class="rrgm__card" role="dialog" aria-modal="true" aria-label="단체 설정">' +
      '<div class="rrgm__head"><b>단체 설정</b><button type="button" class="rrgm__x" aria-label="닫기">✕</button></div>' +
      '<div class="rrgm__cnt"><label for="rrGroupCount">조 구분</label><input type="number" id="rrGroupCount" min="1" max="10" step="1" inputmode="numeric"><span>(1~10)</span></div>' +
      '<div class="rrgm__cnt rrgm__don"><label class="rrgm__donl"><input type="checkbox" id="rrDonOn"> 기부 라이딩</label><label for="rrDonPer">바퀴당</label><input type="number" id="rrDonPer" min="1" max="1000" step="1" inputmode="numeric" value="10"><span>원 적립</span></div>' +
      '<div class="rrgm__rows" id="rrGroupRows"></div>' +
      '<div class="rrgm__foot"><button type="button" class="rrgm__ok">확인</button></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m) rrGroupClose(); });
    m.querySelector('.rrgm__x').onclick = rrGroupClose;
    m.querySelector('.rrgm__ok').onclick = rrGroupClose;
    m.querySelector('#rrGroupCount').addEventListener('input', function () {
      let v = parseInt(this.value, 10);
      if (!(v >= 1)) return;
      v = Math.min(10, v);
      const s2 = rrGroupSettings();
      s2.groupCount = v;
      s2.groups = (s2.groups || []).slice(0, v);
      rrGroupPersist(); rrGroupRenderRows(); rrGroupRefresh();
    });
  }
  m.querySelector('#rrGroupCount').value = Math.max(1, Math.min(10, Number(st.groupCount) || 2));
  { const dOn = m.querySelector('#rrDonOn'), dPer = m.querySelector('#rrDonPer');
    dOn.checked = !!st.donOn; dPer.value = rrDonPer();
    if (!dOn.__bound) {
      dOn.__bound = true;
      dOn.addEventListener('change', function () { rrGroupSettings().donOn = !!this.checked; rrGroupPersist(); rrDonSnap(); rrGroupRefresh(); });
      dPer.addEventListener('input', function () { const v = parseFloat(this.value); if (!(v >= 1)) return; rrGroupSettings().donPer = Math.min(1000, v); rrGroupPersist(); rrDonSnap(); rrGroupRefresh(); });
    } }
  rrGroupRenderRows();
  m.classList.add('show');
}
function rrGroupClose() {
  const m = document.getElementById('rrGroupModal');
  if (m) m.classList.remove('show');
  rrGroupPersist();
  /* 단체 모드가 선택돼 있으면 '설정' 버튼을 따로 누르지 않아도 모드·거리 설정을 바로 적용 */
  try { const sel = document.getElementById('targetDistanceMode'); if (sel && sel.value === 'group') saveTargetSettings(); } catch (e) {}
  try { updateTargetSettingsDisplay(); } catch (e) {}
  try { updateTrackDistanceMarkers(); } catch (e) {}
  rrGroupRefresh();
}
function rrGroupRenderRows() {
  const st = rrGroupSettings();
  const n = Math.max(1, Math.min(10, Number(st.groupCount) || 1));
  const total = Math.max(10, (window.rollerRaceState.speedometers || []).length);
  const host = document.getElementById('rrGroupRows');
  if (!host) return;
  const owner = {}; // 트랙 → 조(index)
  for (let i = 0; i < n; i++) (st.groups[i] || []).forEach(t => { owner[t] = i; });
  let html = '';
  for (let i = 0; i < n; i++) {
    html += '<div class="rrgm__row"><div class="rrgm__gl">' + (i + 1) + '조 :</div><div class="rrgm__tracks">';
    for (let t = 1; t <= total; t++) {
      const mine = owner[t] === i;
      const taken = owner[t] !== undefined && !mine;
      html += '<button type="button" class="rrgm__t' + (mine ? ' on' : '') + '" data-g="' + i + '" data-t="' + t + '"' + (taken ? ' disabled' : '') + '>트랙' + t + '</button>';
    }
    html += '</div></div>';
  }
  host.innerHTML = html;
  host.querySelectorAll('.rrgm__t').forEach(b => {
    b.onclick = function () {
      const g = Number(b.dataset.g), t = Number(b.dataset.t);
      const s2 = rrGroupSettings();
      while (s2.groups.length <= g) s2.groups.push([]);
      const arr = (s2.groups[g] = s2.groups[g] || []);
      const at = arr.indexOf(t);
      if (at >= 0) arr.splice(at, 1); else arr.push(t);
      arr.sort(function (a, c) { return a - c; });
      rrGroupPersist(); rrGroupRenderRows(); rrGroupRefresh();
    };
  });
}
window.rrGroupOpen = rrGroupOpen;
window.rrGroupClose = rrGroupClose;
/** 거리 모드 select 변경: 단체면 설정 화면 표시 */
window.rrGroupOnModeChange = function () {
  const sel = document.getElementById('targetDistanceMode');
  const btn = document.getElementById('rrGroupSettingsBtn');
  const on = !!sel && sel.value === 'group';
  if (btn) btn.style.display = on ? '' : 'none';
  if (on) { rrGroupOpen(); return; }
  /* 통합/개인: '설정' 버튼을 누르기 전이라도 즉시 단체 해제(조별 표시·색상 배지 모두 제거) */
  if (sel && (sel.value === 'total' || sel.value === 'individual')) {
    const st = window.rollerRaceState.raceSettings;
    st.distanceMode = sel.value;
    rrGroupPersist();
    try { updateTargetSettingsDisplay(); } catch (e) {}
    rrDonSnap();
    rrGroupRefresh();
    try { rrDonOpen(); } catch (e) {}   /* 2026-11-24 통합/개인 선택 시 기부 라이딩 설정 팝업 */
  }
};
/** 2026-11-24 통합·개인 거리 모드 기부 라이딩 설정 팝업 */
function rrDonOpen() {
  const st = window.rollerRaceState.raceSettings;
  let m = document.getElementById('rrDonModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'rrDonModal';
    m.className = 'rrgm';
    m.innerHTML = '<div class="rrgm__card" role="dialog" aria-modal="true" aria-label="기부 라이딩 설정">' +
      '<div class="rrgm__head"><b>기부 라이딩</b><button type="button" class="rrgm__x" aria-label="닫기">✕</button></div>' +
      '<div class="rrgm__cnt rrgm__don"><label class="rrgm__donl"><input type="checkbox" id="rrDonOn2"> 기부 라이딩</label><label for="rrDonPer2">바퀴당</label><input type="number" id="rrDonPer2" min="1" max="1000" step="1" inputmode="numeric" value="10"><span>원 적립</span></div>' +
      '<div class="rrgm__foot"><button type="button" class="rrgm__ok">확인</button></div></div>';
    document.body.appendChild(m);
    const close = function () { m.classList.remove('show'); rrGroupPersist(); rrGroupRefresh(); };
    m.addEventListener('click', function (e) { if (e.target === m) close(); });
    m.querySelector('.rrgm__x').onclick = close;
    m.querySelector('.rrgm__ok').onclick = close;
    m.querySelector('#rrDonOn2').addEventListener('change', function () { window.rollerRaceState.raceSettings.donOn = !!this.checked; rrGroupPersist(); rrDonSnap(); rrGroupRefresh(); });
    m.querySelector('#rrDonPer2').addEventListener('input', function () { const v = parseFloat(this.value); if (!(v >= 1)) return; window.rollerRaceState.raceSettings.donPer = Math.min(1000, v); rrGroupPersist(); rrDonSnap(); rrGroupRefresh(); });
  }
  m.querySelector('#rrDonOn2').checked = !!st.donOn;
  m.querySelector('#rrDonPer2').value = rrDonPer();
  m.classList.add('show');
}
window.rrDonOpen = rrDonOpen;
(function rrGroupInitUi() {
  function init() {
    const sel = document.getElementById('targetDistanceMode');
    if (!sel || document.getElementById('rrGroupSettingsBtn')) return;
    if (!sel.querySelector('option[value="group"]')) {
      const o = document.createElement('option'); o.value = 'group'; o.textContent = '단체'; sel.appendChild(o);
    }
    sel.addEventListener('change', window.rrGroupOnModeChange);
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'rrGroupSettingsBtn'; b.className = 'btn btn-secondary btn-xs';
    b.textContent = '조 설정'; b.style.cssText = 'padding:4px 10px;font-size:12px;margin-left:4px;display:none;';
    b.onclick = rrGroupOpen;
    sel.parentNode.insertBefore(b, sel.nextSibling);
    const sync = function () { b.style.display = sel.value === 'group' ? '' : 'none'; };
    sync(); setInterval(sync, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  setTimeout(init, 1500);
})();

/* ---- 창분할 보기 표시 개수(기본 5) ---- */
function rrSplitN() {
  let n = 5;
  try { n = parseInt(localStorage.getItem('rrSplitN'), 10) || 5; } catch (e) {}
  return Math.max(1, Math.min(10, n));
}
function rrSplitApplyN() {
  const n = rrSplitN();
  let st = document.getElementById('rrSplitNStyle');
  if (!st) { st = document.createElement('style'); st.id = 'rrSplitNStyle'; document.head.appendChild(st); }
  const S = '#rollerRaceDashboardScreen.rr-split';
  st.textContent =
    S + ' #speedometerGrid > :nth-child(n+' + (n + 1) + '),' + S + ' #speedometerList > .speedometer-list-item:nth-child(n+' + (n + 1) + '){display:none !important;}' +
    S + ' .speedometer-grid{grid-template-columns:repeat(' + n + ',minmax(0,1fr)) !important;}' +
    S + '{--rr-split-n:' + n + ';}';
  const inp = document.getElementById('rrSplitNInput');
  if (inp && Number(inp.value) !== n) inp.value = n;
  try { rrApplySplitViewBox(); rrPlaceRankBadges(); normalizeTrackWidths(); rrAlignGridToTrack(); } catch (e) {}
  setTimeout(function () { try { rrFillSplitHeight(); rrPlaceRankBadges(); normalizeTrackWidths(); } catch (e) {} }, 80);
  try { window.dispatchEvent(new Event('resize')); } catch (e) {}
}
(function rrSplitNInitUi() {
  function init() {
    const scr = document.getElementById('rollerRaceDashboardScreen');
    if (!scr || document.getElementById('rrSplitNBar')) return;
    const bar = document.createElement('div');
    bar.id = 'rrSplitNBar'; bar.className = 'rr-splitn';
    bar.innerHTML = '<label for="rrSplitNInput">표시 개수</label><input type="number" id="rrSplitNInput" min="1" max="10" step="1" inputmode="numeric" value="' + rrSplitN() + '"><span>개</span>';
    const acts = scr.querySelector('.list-header-actions');
    if (acts) acts.insertBefore(bar, acts.firstChild); else scr.appendChild(bar);
    bar.querySelector('input').addEventListener('input', function () {
      const v = parseInt(this.value, 10);
      if (!(v >= 1)) return;
      try { localStorage.setItem('rrSplitN', String(Math.min(10, v))); } catch (e) {}
      rrSplitApplyN();
    });
    rrSplitApplyN();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  setTimeout(init, 1500);
})();

/* 속도계 표시 방식 초기 적용(저장값) */
(function () {
  const go = () => { try { rrApplyGaugeStyle(); } catch (e) {} };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  setTimeout(go, 500);
})();


/* =====================================================================
 * 2026-11-22 기부 라이딩 — 단체(조별) 모드에서 바퀴 한 바퀴당 N원(기본 10원) 적립
 *  - 적립액 = Σ 조에 속한 트랙의 (누적거리 ÷ 그 트랙에 설정된 바퀴 둘레) × 바퀴당 금액  (경기 중에만 거리가 누적되므로 경과시간 기준으로 증가)
 *  - 전광판 좌/우 조 칸의 거리 자리에 적립액 표시. 1원 단위로 빈 숫자 없이 차례로 채워 올라감(밀리면 한 프레임에 여러 원씩 따라잡음)
 *  - 적립될 때마다 황금 동전이 떨어져 적립 칸으로 들어가는 애니메이션
 * ===================================================================== */
function rrDonOn() { const st = window.rollerRaceState && window.rollerRaceState.raceSettings; return !!st && !!st.donOn; } /* 2026-11-24: 통합·개인·단체 공통 설정 */
function rrDonPer() { const st = window.rollerRaceState && window.rollerRaceState.raceSettings; const v = st && Number(st.donPer); return v >= 1 ? v : 10; }
/** 조별 실제 적립액(원, 소수 포함) */
function rrDonTotal(g) {
  const sps = window.rollerRaceState.speedometers || [];
  const per = rrDonPer();
  let won = 0;
  (g.tracks || []).forEach(function (id) {
    const sp = sps.find(function (x) { return Number(x.id) === Number(id); });
    if (!sp) return;
    const circM = rrWheelSpecFor(sp).circumference / 1000;
    if (!(circM > 0)) return;
    won += ((Number(sp.totalDistance) || 0) * 1000 / circM) * per;
  });
  return won;
}
/** 2026-11-24 통합·개인: 전체 참가 트랙의 적립액(원, 소수 포함) */
function rrDonTotalAll() {
  const ids = ((window.rollerRaceState && window.rollerRaceState.speedometers) || []).map(function (sp) { return sp.id; });
  return rrDonTotal({ tracks: ids });
}
var rrDon = { disp: {}, tgt: {}, acc: {}, last: {}, ms: {}, active: 0, raf: 0 };
/* 2026-11-24 적립금 1만원 달성마다 미니 축포 + '띠링' 효과음 (통합·개인·단체 공통) */
const RR_DON_MILESTONE = 10000;
var rrDonAudio = null;
function rrDonDing() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!rrDonAudio) rrDonAudio = new AC();
    const ctx = rrDonAudio;
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.01;
    /* 띠(E6) → 링(A6) 두 음 + 은은한 배음 */
    [[1318.5, 0, 0.5], [1760, 0.11, 0.85]].forEach(function (n) {
      [[1, 0.22], [2.01, 0.07]].forEach(function (h) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = n[0] * h[0];
        const st = t0 + n[1];
        g.gain.setValueAtTime(0.0001, st);
        g.gain.exponentialRampToValueAtTime(h[1], st + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, st + n[2]);
        o.connect(g); g.connect(ctx.destination);
        o.start(st); o.stop(st + n[2] + 0.05);
      });
    });
  } catch (e) {}
}
/** 적립 칸 위치에서 터지는 미니 축포(색종이 입자) */
function rrDonConfetti(key) {
  const layer = rrDonLayer();
  const amt = document.querySelector('.rr-don[data-g="' + key + '"]');
  if (!layer || !amt) return;
  const lr = layer.getBoundingClientRect(), ar = amt.getBoundingClientRect();
  if (!lr.width || !ar.width) return;
  const cx = ar.left - lr.left + ar.width / 2, cy = ar.top - lr.top + ar.height / 2;
  const cols = ['#ffd84a', '#ff5a5a', '#38bdf8', '#a3e635', '#f472b6', '#ffffff'];
  const N = 26;
  for (let i = 0; i < N; i++) {
    const p = document.createElement('i');
    const sz = 4 + Math.random() * 5;
    p.style.cssText = 'position:absolute;left:' + cx.toFixed(1) + 'px;top:' + cy.toFixed(1) + 'px;width:' + sz.toFixed(1) + 'px;height:' + (sz * (i % 3 ? 1 : 0.5)).toFixed(1) + 'px;background:' + cols[i % cols.length] + ';border-radius:' + (i % 4 === 0 ? '50%' : '1px') + ';pointer-events:none;z-index:25;';
    layer.appendChild(p);
    const ang = Math.random() * Math.PI * 2, dist = 40 + Math.random() * Math.max(60, ar.width * 0.55);
    const dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist * 0.8 - 26;
    const a = p.animate([
      { transform: 'translate(-50%,-50%) rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'translate(' + (dx * 0.8).toFixed(1) + 'px,' + dy.toFixed(1) + 'px) rotate(' + (Math.random() * 540 - 270).toFixed(0) + 'deg) scale(1)', opacity: 1, offset: 0.55 },
      { transform: 'translate(' + dx.toFixed(1) + 'px,' + (dy + 46).toFixed(1) + 'px) rotate(' + (Math.random() * 720 - 360).toFixed(0) + 'deg) scale(.6)', opacity: 0 }
    ], { duration: 900 + Math.random() * 400, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' });
    a.onfinish = function () { try { p.remove(); } catch (e) {} };
    setTimeout(function () { try { p.remove(); } catch (e) {} }, 2000);
  }
  amt.classList.remove('rr-milestone'); void amt.offsetWidth; amt.classList.add('rr-milestone');
}
/** 표시 금액이 1만원 단위를 새로 넘을 때 한 번(밀려서 여러 단위를 한 번에 넘어도 1회) 축포+효과음 */
function rrDonMilestoneCheck(key, d) {
  const m = Math.floor(d / RR_DON_MILESTONE);
  if (rrDon.ms[key] === undefined || m < rrDon.ms[key]) { rrDon.ms[key] = m; return; }
  if (m > rrDon.ms[key]) { rrDon.ms[key] = m; if (!document.hidden) { rrDonConfetti(key); rrDonDing(); } }
}
function rrDonFmt(n) { return Math.floor(n).toLocaleString('en-US'); }
/** 전광판 칸에 넣을 HTML — 표시 숫자는 카운트업 중인 값(재렌더돼도 숫자가 되돌아가지 않음) */
function rrDonHtml(g) {
  const t = Math.floor(rrDonTotal(g));
  rrDon.tgt[g.no] = t;
  if (rrDon.disp[g.no] === undefined || rrDon.disp[g.no] > t) rrDon.disp[g.no] = t;
  rrDonKick();
  return '<span class="rr-don" data-g="' + g.no + '"><b class="rr-don-n">' + rrDonFmt(rrDon.disp[g.no]) + '</b><span class="rr-frac rr-don-w">&nbsp;원</span></span>';
}
/** 설정 변경·새 경기 시 표시 값을 실제 값으로 맞춤 */
function rrDonSnap() { rrDon.disp = {}; rrDon.tgt = {}; rrDon.acc = {}; rrDon.ms = {}; }
/**
 * 2026-11-24 통합·개인 전광판: 기부 라이딩 ON → 누적거리를 좌측으로 붙이고 그 오른쪽 옆에 적립금(카운트업 + 황금 동전 애니메이션) 표시.
 * rrGroupRefresh(매 갱신)와 0.5초 타이머에서 호출. 단체 모드·OFF 에서는 숨기고 정리.
 */
function rrDonSbRefresh() {
  const sbEl = document.querySelector('#rollerRaceDashboardScreen .scoreboard-display');
  const box = document.getElementById('scoreboardDonate');
  const prog = document.getElementById('scoreboardProgress');
  if (!sbEl || !box) return;
  const on = rrDonOn() && !rrGroupIsOn();
  sbEl.classList.toggle('rr-sb-don', on);
  sbEl.classList.toggle('rr-sb-tmode', on && rrTimeModeOn());
  if (!on) {
    if (box.innerHTML) { box.innerHTML = ''; delete rrDon.tgt.T; delete rrDon.disp.T; delete rrDon.acc.T; delete rrDon.ms.T; }
    box.style.display = 'none';
    if (prog) { prog.style.display = 'none'; prog.innerHTML = ''; }
    { const m0 = document.getElementById('scoreboardProgMeta'); if (m0) m0.remove(); }
    sbEl.style.removeProperty('--rr-don-fs');
    sbEl.querySelectorAll(':scope > .scoreboard-item').forEach(function (it) { it.style.flex = ''; it.style.marginLeft = ''; });
    const rk0 = sbEl.querySelector('.scoreboard-ranks-container'); if (rk0) rk0.style.zoom = '';
    return;
  }
  box.style.display = '';
  if (!box.querySelector('.rr-don[data-g="T"]')) {
    box.innerHTML = '<span class="rr-don" data-g="T"><img class="rr-coin-ico" src="assets/img/coin10.webp" alt="" draggable="false"><b class="rr-don-n"><i class="rr-dc">0</i></b><span class="rr-frac rr-don-w">&nbsp;원</span></span>';
  }
  const t = Math.floor(rrDonTotalAll());
  rrDon.tgt.T = t;
  if (rrDon.disp.T === undefined || rrDon.disp.T > t) rrDon.disp.T = t;
  const nEl = box.querySelector('.rr-don-n');
  if (nEl && !rrDon.raf) { const tx = rrDonFmt(rrDon.disp.T); if (nEl.__t !== tx) { nEl.__t = tx; nEl.innerHTML = rrCells(tx); } }
  /* 칸 폭 고정(2026-11-25): 왼쪽(누적거리·진행바)·오른쪽(순위, 기존 폭의 2/3)을 고정하고 나머지를 중앙 적립금 칸이 차지 — 금액이 바뀌어도 칸·글자 크기가 흔들리지 않게.
     글자는 누적거리 숫자의 1.6배, 칸 폭을 넘을 때만 5% 단위로 줄임(히스테리시스로 되돌림 떨림 방지) */
  try {
    const dEl = document.getElementById('scoreboardDistance');
    const base = (dEl && parseFloat(getComputedStyle(dEl).fontSize)) || 28;
    const don = box.querySelector('.rr-don');
    let f = base * 1.6;
    don.style.fontSize = f.toFixed(1) + 'px';
    const items = Array.prototype.filter.call(sbEl.children, function (el) { return el.classList.contains('scoreboard-item'); });
    const rk = items[2] && items[2].querySelector('.scoreboard-ranks-container');
    if (items.length >= 3) {
      const cs = getComputedStyle(sbEl);
      const gap = parseFloat(cs.columnGap) || parseFloat(cs.gap) || 0;
      const Wi = sbEl.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const W = Wi - 2 * gap;
      if (W > 320) {
        /* 중앙 칸을 전광판 정중앙에 고정: 왼쪽 칸(L+간격) 만큼 양쪽을 비우고, 오른쪽 순위 칸은 맨 오른쪽에 붙임(margin-left:auto) */
        const L = W * 1.15 / 3.7, R = W / 3.7 * 2 / 3, C = Wi - 2 * (L + gap), pad = 28;
        items[0].style.flex = '0 0 ' + L.toFixed(1) + 'px';
        items[1].style.flex = '0 0 ' + C.toFixed(1) + 'px'; items[1].style.marginLeft = '0';
        items[2].style.flex = '0 0 ' + R.toFixed(1) + 'px'; items[2].style.marginLeft = 'auto';
        if (rk) rk.style.zoom = '0.887';
        let q = don.scrollWidth + pad > C ? (C - pad) / don.scrollWidth : 1;
        q = Math.floor(Math.min(1, q) * 20) / 20;
        if (q < 0.999) { f = Math.max(16, f * q); don.style.fontSize = f.toFixed(1) + 'px'; }
      }
    }
    sbEl.style.setProperty('--rr-don-fs', f.toFixed(1) + 'px');
  } catch (e) {}
  rrSbProgressRefresh(prog);
  rrDonKick();
}
/**
 * 2026-11-25 통합·개인 기부 라이딩 전광판 좌측 진행율 바 — 거리 설정(통합=전체 합산, 개인=선두 선수) 우선,
 * 거리 설정이 없고 시간만 있으면 경과 시간 ÷ 설정 시간. 둘 다 없으면 숨김.
 */
function rrSbProgressRefresh(prog) {
  if (!prog) return;
  const rs = window.rollerRaceState, st = rs.raceSettings || {};
  const dTgt = (st.endByDistance && Number(st.targetDistance) > 0) ? Number(st.targetDistance) : 0;
  const tTgt = rrTimeModeOn() ? Number(st.targetTime) : 0;
  if (!dTgt && !tTgt) { prog.style.display = 'none'; prog.innerHTML = ''; const m1 = document.getElementById('scoreboardProgMeta'); if (m1) m1.remove(); return; }
  const sps = rs.speedometers || [];
  let pct, meta;
  if (dTgt) {
    const cur = st.distanceMode === 'individual'
      ? sps.reduce((m, sp) => Math.max(m, Number(sp.totalDistance) || 0), 0)
      : sps.reduce((a, sp) => a + (Number(sp.totalDistance) || 0), 0);
    pct = cur / dTgt * 100;
    meta = '목표 ' + (dTgt % 1 ? dTgt.toFixed(1) : dTgt) + 'km' + (st.distanceMode === 'individual' ? ' · 선두' : '');
  } else {
    const el = rs.raceState === 'idle' ? 0 : (rs.totalElapsedTime || 0);
    pct = el / tTgt * 100;
    meta = '목표 시간 ' + rrFmtHMS(tTgt);
  }
  pct = Math.max(0, Math.min(100, pct));
  prog.style.display = '';
  if (!prog.firstChild) prog.innerHTML = '<div class="rr-sb-prog-bar"><i class="rr-sb-prog-fill"></i></div>';
  /* 2026-11-25 '0% 목표 3km' 는 누적거리 줄의 오른쪽 끝(진행바 윗줄 오른쪽 끝)에 배치 */
  const row = prog.parentNode && prog.parentNode.querySelector('.rr-sb-distrow');
  let mEl = document.getElementById('scoreboardProgMeta');
  if (row && (!mEl || mEl.parentNode !== row)) {
    if (mEl) mEl.remove();
    mEl = document.createElement('div');
    mEl.id = 'scoreboardProgMeta'; mEl.className = 'rr-sb-prog-meta';
    mEl.innerHTML = '<b class="rr-sb-prog-pct">0</b><span class="rr-sb-prog-u">%</span><span class="rr-sb-prog-t"></span>';
    row.appendChild(mEl);
  }
  const fill = prog.querySelector('.rr-sb-prog-fill');
  fill.style.width = pct.toFixed(2) + '%';
  prog.classList.toggle('rr-full', pct >= 100);
  if (mEl) {
    mEl.querySelector('.rr-sb-prog-pct').textContent = String(Math.floor(pct));
    mEl.querySelector('.rr-sb-prog-t').textContent = meta;
  }
}
function rrDonKick() { if (!rrDon.raf) rrDon.raf = requestAnimationFrame(rrDonTick); }
function rrDonLayer() {
  const sb = document.querySelector('#rollerRaceDashboardScreen .scoreboard-display');
  if (!sb) return null;
  let l = sb.querySelector(':scope > .rr-coin-layer');
  if (!l) { l = document.createElement('div'); l.className = 'rr-coin-layer'; sb.appendChild(l); }
  return l;
}
/** 황금 동전 하나: 위에서 떨어져 해당 조 적립 칸으로 들어감 */
function rrDonCoin(no) {
  const layer = rrDonLayer();
  const amt = document.querySelector('.rr-don[data-g="' + no + '"]');
  if (!layer || !amt || rrDon.active >= 12) return;
  const lr = layer.getBoundingClientRect(), ar = amt.getBoundingClientRect();
  if (!lr.width || !ar.width) return;
  const ico = amt.querySelector('.rr-coin-ico');
  const ir = (ico || amt).getBoundingClientRect();
  const size = Math.max(14, Math.min(34, ar.height * 0.9));
  const x = ir.left - lr.left + ir.width / 2 - size / 2 + (Math.random() - 0.5) * ar.width * 0.5;
  const y1 = ar.top - lr.top + ar.height / 2 - size / 2;
  const y0 = -size - Math.random() * lr.height * 0.25;
  const c = document.createElement('i');
  c.className = 'rr-coin';
  c.style.cssText = 'width:' + size + 'px;height:' + size + 'px;left:' + x.toFixed(1) + 'px;top:' + y0.toFixed(1) + 'px;--rr-cdy:' + (y1 - y0).toFixed(1) + 'px;--rr-cx:' + ((Math.random() - 0.5) * 16).toFixed(1) + 'px;animation-duration:' + (0.55 + Math.random() * 0.25).toFixed(2) + 's;';
  layer.appendChild(c);
  rrDon.active++;
  const done = function () { try { c.remove(); } catch (e) {} rrDon.active = Math.max(0, rrDon.active - 1); const a2 = document.querySelector('.rr-don[data-g="' + no + '"]'); if (a2) { a2.classList.remove('rr-ting'); void a2.offsetWidth; a2.classList.add('rr-ting'); } };
  c.addEventListener('animationend', done, { once: true });
  setTimeout(function () { if (c.parentNode) done(); }, 1600);
}
function rrDonTick() {
  rrDon.raf = 0;
  if (!rrDonOn()) return;
  if (document.hidden) { Object.keys(rrDon.tgt).forEach(function (k) { rrDon.disp[k] = rrDon.tgt[k]; }); return; }
  let more = false;
  const now = performance.now();
  Object.keys(rrDon.tgt).forEach(function (k) {
    const t = rrDon.tgt[k];
    let d = rrDon.disp[k] === undefined ? t : rrDon.disp[k];
    if (d < t) {
      const back = t - d;
      const step = Math.max(1, Math.ceil(back / 60)); /* 1원씩, 밀리면 따라잡기 */
      d = Math.min(t, d + step);
      rrDon.disp[k] = d;
      rrDonMilestoneCheck(k, d);
      rrDon.acc[k] = (rrDon.acc[k] || 0) + step;
      if (rrDon.acc[k] >= rrDonPer() && now - (rrDon.last[k] || 0) > 110) { rrDon.acc[k] = 0; rrDon.last[k] = now; rrDonCoin(k); }
      more = true;
    }
    const el = document.querySelector('.rr-don[data-g="' + k + '"] .rr-don-n');
    const txt = rrDonFmt(rrDon.disp[k] === undefined ? t : rrDon.disp[k]);
    if (el && k === 'T') { if (el.__t !== txt) { el.__t = txt; el.innerHTML = rrCells(txt); } }
    else if (el && el.textContent !== txt) el.textContent = txt;
  });
  if (more) rrDon.raf = requestAnimationFrame(rrDonTick);
}
/* 거리는 1초마다 갱신되므로 목표값도 0.5초마다 새로 계산(표시는 rAF 로 1원씩 따라감). 경기 초기화(거리 0)면 즉시 0 */
setInterval(function () {
  try {
    if (!rrDonOn()) return;
    if (!rrGroupIsOn()) { rrDonSbRefresh(); return; }
    rrGroupStats().forEach(function (g) {
      const t = Math.floor(rrDonTotal(g));
      rrDon.tgt[g.no] = t;
      if (rrDon.disp[g.no] === undefined || rrDon.disp[g.no] > t) rrDon.disp[g.no] = t;
    });
    rrDonKick();
  } catch (e) {}
}, 500);
document.addEventListener('visibilitychange', function () { if (!document.hidden) { try { rrDonSnap(); rrGroupRefresh(); } catch (e) {} } });

/** 기부 라이딩: 진행바 % 옆 누적거리 — 정수는 크게, 소수점 이하·단위(km)는 정수의 40% 크기 */
function rrDonKmHtml(km) {
  const t = (Math.max(0, Number(km) || 0)).toFixed(2), i = t.indexOf('.');
  return '<span class="rr-gd-km2"><b>' + t.slice(0, i) + '</b><span class="rr-gd-kf"><span class="rr-gd-kd">' + t.slice(i) + '</span><span class="rr-gd-ku">&nbsp;km</span></span></span>';
}

/** 속도계 정보 표시 띠의 '센서 연결' 색 — 1조 주황, 2조 진단하기 띠 색(시안), 3조~ 조 색 (CSS .speedometer-info.connected 와 동일) */
function rrGroupBandColor(no) { no = Number(no); return no === 1 ? '#c8453f' : no === 2 ? '#3f6fd0' : 'color-mix(in srgb, ' + rrGroupColor(no) + ' 78%, #64748b)'; }

/* =====================================================================
 * 2026-11-23 시간 경기: 전광판 시간 = 설정 시간에서 카운트다운, 아래줄(50% 크기)에 경과 시간
 *  시간만 설정된 경기는 트랙 길이 = 시속 60km/h × 설정 시간 (rrTimeOnlyKm)
 * ===================================================================== */
function rrTimeModeOn() { const st = window.rollerRaceState && window.rollerRaceState.raceSettings; return !!st && !!st.endByTime && Number(st.targetTime) > 0; }
/** 시간만 설정(거리 목표 없음)이면 트랙 길이(km) = 60km/h × 설정 시간, 아니면 0 */
function rrTimeOnlyKm() {
  const st = window.rollerRaceState && window.rollerRaceState.raceSettings;
  if (!st || !st.endByTime || !(Number(st.targetTime) > 0)) return 0;
  if (st.endByDistance && Number(st.targetDistance) > 0) return 0;
  return 60 * Number(st.targetTime) / 3600;
}
function rrFmtHMS(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  return String(Math.floor(sec / 3600)).padStart(2, '0') + ':' + String(Math.floor((sec % 3600) / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
}
/** 2026-11-25 자릿수마다 고정 폭 칸(<i class="rr-dc">) — 숫자가 바뀌어도 글자 폭이 변하지 않아 좌우로 흔들리지 않게 */
function rrCells(t) {
  return String(t).split('').map(function (ch) { return '<i class="rr-dc' + (/\d/.test(ch) ? '' : ' rr-ds') + '">' + ch + '</i>'; }).join('');
}
/** 전광판이 기부 라이딩 모드(.rr-sb-don)면 고정 폭 칸으로, 아니면 일반 텍스트로 표시 */
function rrSetTime(el, t) {
  const cells = !!document.querySelector('#rollerRaceDashboardScreen .scoreboard-display.rr-sb-don');
  if (el.textContent === t && !!el.__rrCells === cells) return;
  el.__rrCells = cells;
  if (cells) el.innerHTML = rrCells(t); else el.textContent = t;
}
function rrRenderScoreboardTime() {
  const rs = window.rollerRaceState;
  const el = document.getElementById('scoreboardTime');
  if (!rs || !el) return;
  const elapsed = rrSmoothElapsed(rs);
  let sub = document.getElementById('scoreboardElapsedSub');
  if (rrTimeModeOn()) {
    const target = Number(rs.raceSettings.targetTime);
    const t1 = rrFmtHMS(target - elapsed);
    rrSetTime(el, t1);
    if (!sub) {
      sub = document.createElement('div');
      sub.id = 'scoreboardElapsedSub'; sub.className = 'digital-number rr-sb-sub';
      el.insertAdjacentElement('afterend', sub);
    }
    const t2 = rrFmtHMS(elapsed);
    rrSetTime(sub, t2);
    sub.style.display = 'block';
  } else {
    const t0 = rrFmtHMS(elapsed);
    rrSetTime(el, t0);
    if (sub) sub.style.display = 'none';
  }
}
/** 2026-11-23 초 건너뛰기 방지: 1초 타이머 지터(1→3초)로 숫자가 뛰던 문제 — 시작 시각 기준 실제 경과를 100ms 마다 계산하고,
 *  표시는 한 번에 +1초씩만 올림(밀리면 0.45초 간격으로 따라잡음). 되돌아가지 않으며 리셋·큰 점프(10초↑)만 즉시 맞춤 */
var rrTimeSm = { v: 0, at: 0 };
function rrSmoothElapsed(rs) {
  let target;
  if (rs.raceState === 'idle') target = 0;
  else if (rs.raceState === 'running' && rs.startTime) target = Math.max(0, Math.floor((Date.now() - rs.startTime - (rs.pausedTime || 0)) / 1000));
  else target = rs.totalElapsedTime || 0;
  const now = performance.now();
  const sm = rrTimeSm;
  if (target < sm.v || target - sm.v > 10 || document.hidden) { sm.v = target; sm.at = now; }
  else if (target > sm.v) {
    if (target - sm.v === 1 || now - sm.at >= 450) { sm.v += 1; sm.at = now; }
  }
  return sm.v;
}
setInterval(function () { if (!rrScrOn()) return; try { rrRenderScoreboardTime(); } catch (e) {} }, 100);


/* =====================================================================
 * 2026-11-25 레이스 이어하기 — 브라우저 오류·재부팅으로 화면이 다시 열려도 직전 레이스를 이어서 진행
 *  - 경기 중(진행·일시정지) 2초마다 + 화면 닫힘/숨김 시점에 이 PC(localStorage 'rrRaceResume')에 저장:
 *    경과시간, 트랙별 이동거리·회전수·평속 집계·완주기록, 단체 조별 완주/스냅샷, 경기 설정(기부 라이딩 포함)
 *  - 기부 적립금은 이동거리×바퀴 둘레로 계산되므로 거리만 복원하면 그대로 이어짐
 *  - 재접속 시 '이어서 진행 / 새로 시작' 선택 → 이어서 진행은 일시정지 상태로 복원, 시작 버튼을 누르면 경과시간이 이어서 흐름
 *  - 정상 종료(경기 종료)·새로 시작 선택 시 저장본 삭제
 * ===================================================================== */
var RR_RESUME_KEY = 'rrRaceResume';
var RR_RESUME_MAX_AGE = 24 * 3600 * 1000;
function rrResumeElapsed() {
  const rs = window.rollerRaceState;
  if (!rs.startTime) return 0;
  const end = rs.raceState === 'paused' && rs.pauseStartTime ? rs.pauseStartTime : Date.now();
  return Math.max(0, Math.floor((end - rs.startTime - (rs.pausedTime || 0)) / 1000));
}
function rrResumeSave() {
  try {
    const rs = window.rollerRaceState;
    if (!rs || (rs.raceState !== 'running' && rs.raceState !== 'paused')) return;
    const snap = {
      v: 1, savedAt: Date.now(), raceState: rs.raceState, elapsed: rrResumeElapsed(),
      settings: rs.raceSettings,
      groupFinish: rs.groupFinish || {}, groupSnapshot: rs.groupSnapshot || null,
      sps: (rs.speedometers || []).map(function (s) {
        return { id: s.id, deviceId: s.deviceId || null, totalDistance: Number(s.totalDistance) || 0, totalRevolutions: Number(s.totalRevolutions) || 0,
          maxSpeed: Number(s.maxSpeed) || 0, averageSpeed: Number(s.averageSpeed) || 0, speedSum: Number(s.speedSum) || 0, speedCount: Number(s.speedCount) || 0,
          finishTime: s.finishTime == null ? null : s.finishTime, distFrozen: !!s.distFrozen };
      })
    };
    localStorage.setItem(RR_RESUME_KEY, JSON.stringify(snap));
  } catch (e) {}
}
function rrResumeClear() { try { localStorage.removeItem(RR_RESUME_KEY); } catch (e) {} }
function rrResumeLoad() {
  try {
    const s = JSON.parse(localStorage.getItem(RR_RESUME_KEY) || 'null');
    if (!s || s.v !== 1 || !Array.isArray(s.sps)) return null;
    if (Date.now() - s.savedAt > RR_RESUME_MAX_AGE) { rrResumeClear(); return null; }
    return s;
  } catch (e) { return null; }
}
function rrResumeApply(s) {
  const rs = window.rollerRaceState;
  if (rs.raceState !== 'idle') return;
  const now = Date.now();
  if (s.settings) { rs.raceSettings = Object.assign({}, rs.raceSettings, s.settings); try { updateRaceSettingsUI(); } catch (e) {} }
  rs.startTime = now - s.elapsed * 1000;
  rs.pausedTime = 0;
  rs.pauseStartTime = now;
  rs.totalElapsedTime = s.elapsed;
  rs.raceState = 'paused';
  rs.groupFinish = s.groupFinish || {};
  rs.groupSnapshot = s.groupSnapshot || null;
  s.sps.forEach(function (d) {
    const sp = rs.speedometers.find(function (x) { return Number(x.id) === Number(d.id); });
    if (!sp) return;
    sp.totalDistance = d.totalDistance; sp.totalRevolutions = d.totalRevolutions;
    sp.maxSpeed = d.maxSpeed; sp.averageSpeed = d.averageSpeed; sp.speedSum = d.speedSum; sp.speedCount = d.speedCount;
    sp.finishTime = d.finishTime; sp.distFrozen = d.distFrozen;
    sp.needsSync = true; sp.lastEventTime = 0; sp.currentSpeed = 0;
    try { updateStraightTrackStats(sp.id, 0, sp.totalDistance); } catch (e) {}
  });
  const hh = Math.floor(s.elapsed / 3600), mm = Math.floor((s.elapsed % 3600) / 60), ss = s.elapsed % 60;
  const ts = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
  const e1 = document.getElementById('elapsedTime'); if (e1) e1.textContent = ts;
  try { updateDashboardStats(); } catch (e) {}
  try { updateRankings(); } catch (e) {}
  try { updateAllStraightTrackMascots(); } catch (e) {}
  try { rrDonSnap(); } catch (e) {}
  try { rrRenderScoreboardTime(); } catch (e) {}
  try { rrGroupRefresh(); } catch (e) {}
  const b = function (id, dis) { const el = document.getElementById(id); if (el) el.disabled = dis; };
  b('btnStartRace', false); b('btnPauseRace', true); b('btnStopRace', false); b('btnBackFromRollerRace', true);
  rrResumeSave();
  if (typeof showToast === 'function') showToast('이전 레이스를 복원했습니다. 시작 버튼을 누르면 이어서 진행됩니다.');
}
function rrResumePrompt() {
  if (window.__rrResumeAsked) return;
  const rs = window.rollerRaceState;
  if (!rs || rs.raceState !== 'idle') return;
  const s = rrResumeLoad();
  if (!s) return;
  window.__rrResumeAsked = true;
  const dist = s.sps.reduce(function (a, d) { return a + d.totalDistance; }, 0);
  const el = s.elapsed, f2 = function (n) { return String(n).padStart(2, '0'); };
  const ts = f2(Math.floor(el / 3600)) + ':' + f2(Math.floor((el % 3600) / 60)) + ':' + f2(el % 60);
  let line = '경과 ' + ts + ' · 총 이동거리 ' + dist.toFixed(2) + 'km';
  if (s.settings && s.settings.donOn) {
    const per = Number(s.settings.donPer) >= 1 ? Number(s.settings.donPer) : 10;
    let won = 0;
    s.sps.forEach(function (d) {
      const sp = rs.speedometers.find(function (x) { return Number(x.id) === Number(d.id); });
      if (!sp) return;
      const c = rrWheelSpecFor(sp).circumference / 1000;
      if (c > 0) won += (d.totalDistance * 1000 / c) * per;
    });
    line += ' · 기부 적립 ' + Math.floor(won).toLocaleString('en-US') + '원';
  }
  const at = new Date(s.savedAt);
  const m = document.createElement('div');
  m.id = 'rrResumeModal';
  m.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(2,6,23,.72);display:flex;align-items:center;justify-content:center;padding:16px;';
  m.innerHTML = '<div style="background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:14px;max-width:460px;width:100%;padding:22px 22px 18px;box-shadow:0 20px 60px rgba(0,0,0,.5);font-family:inherit;">'
    + '<div style="font-size:18px;font-weight:800;margin-bottom:6px;">이전 레이스가 중단되었습니다</div>'
    + '<div style="font-size:13px;color:#94a3b8;margin-bottom:14px;">' + (at.getMonth() + 1) + '월 ' + at.getDate() + '일 ' + f2(at.getHours()) + ':' + f2(at.getMinutes()) + ':' + f2(at.getSeconds()) + '까지 이 PC에 저장된 기록입니다.</div>'
    + '<div style="font-size:15px;font-weight:700;background:#1e293b;border-radius:10px;padding:12px 14px;margin-bottom:16px;line-height:1.5;">' + line + '</div>'
    + '<div style="display:flex;gap:10px;"><button id="rrResumeNo" style="flex:1;padding:12px;border-radius:10px;border:1px solid #475569;background:transparent;color:#cbd5e1;font-size:15px;font-weight:700;cursor:pointer;">새로 시작</button>'
    + '<button id="rrResumeYes" style="flex:1.4;padding:12px;border-radius:10px;border:0;background:#38bdf8;color:#04121f;font-size:15px;font-weight:800;cursor:pointer;">이어서 진행</button></div>'
    + '<div style="font-size:12px;color:#64748b;margin-top:10px;">이어서 진행하면 일시정지 상태로 복원되고, 시작 버튼을 누르면 저장된 경과시간부터 다시 흐릅니다.</div></div>';
  document.body.appendChild(m);
  m.querySelector('#rrResumeYes').onclick = function () { m.remove(); rrResumeApply(s); };
  m.querySelector('#rrResumeNo').onclick = function () { m.remove(); rrResumeClear(); };
}
(function () {
  setInterval(rrResumeSave, 2000);
  window.addEventListener('pagehide', rrResumeSave);
  window.addEventListener('beforeunload', rrResumeSave);
  document.addEventListener('visibilitychange', function () { if (document.hidden) rrResumeSave(); });
  /* 정상 종료 시 저장본 삭제 */
  const _stop = window.stopRace;
  if (typeof _stop === 'function') {
    window.stopRace = function () {
      const r = _stop.apply(this, arguments);
      if (window.rollerRaceState.raceState === 'finished') rrResumeClear();
      return r;
    };
  }
  /* 화면 초기화 후 이어하기 안내 */
  const _init = window.initRollerRaceDashboard;
  if (typeof _init === 'function') {
    window.initRollerRaceDashboard = function () {
      const r = _init.apply(this, arguments);
      setTimeout(rrResumePrompt, 800);
      return r;
    };
  }
})();
