/**
 * Bluetooth Training Coach 대시보드
 * Firebase Realtime Database에서 사용자들의 훈련 데이터를 수신하여 모니터에 표시
 * Indoor Training 화면 디자인과 구성을 카피하되, ANT+ 관련 기능 제거
 */

// 전역 상태 (Indoor Training과 유사하지만 ANT+ 관련 제거)
window.bluetoothCoachState = {
  powerMeters: [], // 파워계 목록 (트랙 목록)
  trainingState: 'idle', // idle, running, paused, finished
  startTime: null,
  pausedTime: 0,
  totalElapsedTime: 0,
  currentWorkout: null, // 선택된 워크아웃
  currentSegmentIndex: 0,
  segmentStartTime: null,
  segmentElapsedTime: 0,
  needleAngles: {}, // 바늘 각도 저장용
  resizeHandler: null, // 리사이즈 이벤트 핸들러
  scoreboardResizeObserver: null, // 전광판 컨테이너 ResizeObserver
  segmentCountdownActive: false, // 세그먼트 카운트다운 활성화 여부
  firebaseSubscriptions: {}, // Firebase 구독 참조 저장
  maxTrackCount: 10, // 기본 최대 트랙 수
  countdownTriggered: [], // 세그먼트별 카운트다운 트리거 상태
  _countdownFired: {}, // 세그먼트별 발화 기록
  _prevRemainMs: {}, // 세그먼트별 이전 남은 ms
  gaugeAnimationFrameId: null, // 게이지 애니메이션 루프 ID (중복 실행 방지용)
  wakeLock: null // 화면 꺼짐 방지 (Screen Wake Lock API)
};

// 파워계 데이터 구조 (Indoor Training과 동일)
// PowerMeterData 클래스가 이미 정의되어 있으면 재사용, 없으면 새로 정의
if (typeof PowerMeterData === 'undefined') {
  class PowerMeterData {
    constructor(id, name, deviceId = null) {
      this.id = id;
      this.name = name;
      this.deviceId = deviceId;
      this.pairingName = null;
      this.connected = false;
      this.currentPower = 0; // W
      this.maxPower = 0; // W
      this.averagePower = 0; // W
      this.segmentPower = 0; // W (현재 세그먼트 평균 파워)
      this.heartRate = 0; // BPM
      this.cadence = 0; // RPM
      this.totalDistance = 0;
      this.lastUpdateTime = null;
      this.powerHistory = [];
      this.powerSum = 0;
      this.powerCount = 0;
      this.segmentPowerSum = 0;
      this.segmentPowerCount = 0;
      this.userId = null;
      this.userFTP = null;
      this.userName = null;
      this.screenId = null;
      this.screenName = null;
      this.userWeight = null;
      this.targetPower = 0;
      this.displayPower = 0;
      this.powerTrailHistory = [];
      this.lastTrailAngle = null;
      this.powerAverageBuffer = []; // 3초 평균 파워 계산용
      this.lastCadenceUpdateTime = 0; // 케이던스 마지막 업데이트 시간 (0 표시 오류 개선용)
      this.lastPowerValue = null; // 네트워크 단절 감지용: 마지막 파워값
      this.lastPowerChangeTime = null; // 네트워크 단절 감지용: 마지막 파워값 변경 시간
      this.networkDisconnected = false; // 네트워크 단절 상태 플래그
    }
    
    /**
     * 3초 평균 파워값 계산
     * @returns {number} 3초 평균 파워값 (W)
     */
    get3SecondAveragePower() {
      const now = Date.now();
      const threeSecondsAgo = now - 3000;
      this.powerAverageBuffer = this.powerAverageBuffer.filter(item => item.timestamp >= threeSecondsAgo);
      const currentPower = this.currentPower || 0;
      if (currentPower >= 0) {
        this.powerAverageBuffer.push({ timestamp: now, power: currentPower });
      }
      this.powerAverageBuffer = this.powerAverageBuffer.filter(item => item.timestamp >= threeSecondsAgo);
      if (this.powerAverageBuffer.length === 0) {
        return currentPower;
      }
      const sum = this.powerAverageBuffer.reduce((acc, item) => acc + item.power, 0);
      return Math.round(sum / this.powerAverageBuffer.length);
    }
  }
  
  // 전역으로 노출
  window.PowerMeterData = PowerMeterData;
} else {
  // 이미 정의되어 있으면 로그만 출력
  console.log('[Bluetooth Coach] PowerMeterData 클래스를 재사용합니다.');
}

/**
 * SESSION_ID 가져오기 (Training Room ID)
 */
function getBluetoothCoachSessionId() {
  if (typeof window !== 'undefined' && window.SESSION_ID) {
    return window.SESSION_ID;
  }
  if (typeof window !== 'undefined' && window.currentTrainingRoomId) {
    const roomId = String(window.currentTrainingRoomId);
    window.SESSION_ID = roomId;
    return roomId;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const storedRoomId = localStorage.getItem('currentTrainingRoomId');
      if (storedRoomId) {
        window.SESSION_ID = storedRoomId;
        return storedRoomId;
      }
    } catch (e) {
      console.warn('[Bluetooth Coach] localStorage 접근 실패:', e);
    }
  }
  if (typeof SESSION_ID !== 'undefined') {
    return SESSION_ID;
  }
  return 'session_room_1';
}

/* ==========================================================================================
 * 2026-10-18: Coach RTDB 전송 계층 — 휴대폰(WebView 등)에서 RTDB SDK(웹소켓·compat Auth)가 응답 없이 멈춰
 * 휴대폰 Coach 화면에 슬롯(참가자)·상태·워크아웃이 전혀 반영되지 않던 문제(PC 는 정상). Player 화면
 * (bluetoothIndividual.js __indivWatch, 2026-10-10)과 같은 방식:
 *  - 구독: SDK on('value') 우선, 5초 안에 응답이 없으면 RTDB REST 스트리밍(EventSource, v9 ID 토큰)으로 전환.
 *  - 단건 조회: SDK 시간 초과 시 REST GET.  - 쓰기: SDK 연결 중이면 SDK, 아니면 REST(PATCH/PUT/DELETE).
 * ========================================================================================== */
var bluetoothCoachRtdbConnected = false;
try {
  if (typeof db !== 'undefined' && db && db.ref) {
    db.ref('.info/connected').on('value', function (s) { bluetoothCoachRtdbConnected = !!(s && s.val()); });
  }
} catch (eConn) {}

function bluetoothCoachRtdbBase() {
  try {
    var u = window.firebase && firebase.apps && firebase.apps.length && firebase.app().options.databaseURL;
    if (u) return String(u).replace(/\/+$/, '');
  } catch (e) {}
  return 'https://stelvio-ai-default-rtdb.firebaseio.com';
}
function bluetoothCoachIdToken() {
  var u = (window.authV9 && window.authV9.currentUser) || (window.firebase && firebase.auth && firebase.auth().currentUser) || null;
  if (!u || typeof u.getIdToken !== 'function') return Promise.reject(new Error('NO_AUTH'));
  return u.getIdToken();
}
function bluetoothCoachRestUrl(path, token) {
  return bluetoothCoachRtdbBase() + '/' + String(path).replace(/^\/+|\/+$/g, '') + '.json?auth=' + encodeURIComponent(token);
}
/** ref(compat) → 'sessions/1/users' 같은 경로 */
function bluetoothCoachRefPath(ref) {
  try {
    var full = String(ref.toString());
    var base = bluetoothCoachRtdbBase();
    if (full.indexOf(base) === 0) full = full.slice(base.length);
    return decodeURIComponent(full.replace(/^\/+/, ''));
  } catch (e) { return ''; }
}
async function bluetoothCoachRest(method, path, body, ms) {
  var token = await bluetoothCoachIdToken();
  var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 8000);
  try {
    var res = await fetch(bluetoothCoachRestUrl(path, token), {
      method: method,
      cache: 'no-store',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl ? ctrl.signal : undefined
    });
    if (!res.ok) throw new Error('RTDB REST HTTP ' + res.status);
    var txt = await res.text();
    return txt ? JSON.parse(txt) : null;
  } finally {
    clearTimeout(t);
  }
}
/** 쓰기: SDK 연결 상태면 SDK, 아니면 REST */
function bluetoothCoachRtdbUpdate(path, data) {
  if (bluetoothCoachRtdbConnected) return db.ref(path).update(data);
  return bluetoothCoachRest('PATCH', path, data, 8000);
}
function bluetoothCoachRtdbSet(path, data) {
  if (bluetoothCoachRtdbConnected) return db.ref(path).set(data);
  return bluetoothCoachRest('PUT', path, data === undefined ? null : data, 8000);
}
function bluetoothCoachRtdbRemove(path) {
  if (bluetoothCoachRtdbConnected) return db.ref(path).remove();
  return bluetoothCoachRest('DELETE', path, undefined, 8000);
}
function bluetoothCoachSetAtPath(root, relPath, data, merge) {
  var parts = String(relPath || '/').split('/').filter(Boolean);
  if (!parts.length) {
    if (merge && data && typeof data === 'object' && root && typeof root === 'object' && !Array.isArray(root)) {
      var m = Object.assign({}, root);
      Object.keys(data).forEach(function (k) { if (data[k] === null) delete m[k]; else m[k] = data[k]; });
      return m;
    }
    return merge ? Object.assign({}, root || {}, data || {}) : data;
  }
  var base = root && typeof root === 'object' ? (Array.isArray(root) ? root.slice() : Object.assign({}, root)) : {};
  var head = parts[0];
  var child = bluetoothCoachSetAtPath(base[head], '/' + parts.slice(1).join('/'), data, merge);
  if (child === null || child === undefined) delete base[head];
  else base[head] = child;
  return base;
}
/** RTDB REST 스트리밍(EventSource) — 토큰 만료·오류 시 새 토큰으로 재연결. 반환: off() */
function bluetoothCoachRestStream(path, onValue) {
  var es = null, closed = false, value = null, retryTimer = null;
  function reopen(ms) { if (closed) return; clearTimeout(retryTimer); retryTimer = setTimeout(open, ms); }
  function open() {
    if (closed || typeof EventSource === 'undefined') return;
    bluetoothCoachIdToken().then(function (token) {
      if (closed) return;
      try { if (es) es.close(); } catch (e) {}
      es = new EventSource(bluetoothCoachRestUrl(path, token));
      es.addEventListener('put', function (e) {
        try { var m = JSON.parse(e.data); value = bluetoothCoachSetAtPath(value, m.path, m.data, false); onValue(value); } catch (err) {}
      });
      es.addEventListener('patch', function (e) {
        try { var m = JSON.parse(e.data); value = bluetoothCoachSetAtPath(value, m.path, m.data, true); onValue(value); } catch (err) {}
      });
      es.addEventListener('auth_revoked', function () { reopen(500); });
      es.addEventListener('cancel', function () { reopen(5000); });
      es.onerror = function () { try { es.close(); } catch (e2) {} reopen(3000); };
    }).catch(function () { reopen(5000); });
  }
  open();
  return function off() { closed = true; clearTimeout(retryTimer); try { if (es) es.close(); } catch (e) {} };
}
/**
 * on('value') 대체 — SDK 우선, 5초 안에 첫 응답이 없으면 REST 스트림 병행. 같은 값은 JSON 비교로 한 번만 전달.
 * handler(snapshotLike{val()}). 반환: 구독 해제 함수
 */
function bluetoothCoachWatch(dbInstance, path, handler) {
  var last;
  function deliver(v) {
    var key;
    try { key = JSON.stringify(v === undefined ? null : v); } catch (e) { key = String(Math.random()); }
    if (key === last) return;
    last = key;
    try { handler({ val: function () { return v === undefined ? null : v; } }); } catch (err) { console.warn('[Bluetooth Coach] 구독 처리 오류:', path, err); }
  }
  var ref = dbInstance.ref(path);
  var sdkCb = ref.on('value', function (snap) { deliver(snap ? snap.val() : null); }, function (err) {
    console.warn('[Bluetooth Coach] SDK 구독 오류:', path, err && err.message);
  });
  var offStream = null;
  var timer = setTimeout(function () {
    if (last !== undefined) return; // SDK 가 이미 응답
    console.warn('[Bluetooth Coach] SDK 구독 무응답 → REST 스트림 전환:', path);
    offStream = bluetoothCoachRestStream(path, deliver);
  }, 5000);
  return function () {
    clearTimeout(timer);
    try { ref.off('value', sdkCb); } catch (e) {}
    if (offStream) offStream();
  };
}

/**
 * RTDB once('value') 에 시간 제한 — 연결 재수립 중(모바일 네트워크 전환·앱 복귀 직후)에는 once 가
 * 성공도 실패도 하지 않고 계속 대기해, 트랙 구성 조회가 끝나지 않으면 슬롯 목록이 영영 만들어지지 않았다(2026-09-29).
 */
function bluetoothCoachOnceWithTimeout(ref, ms) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var tid = setTimeout(function () {
      if (done) return;
      done = true;
      // 2026-10-18: SDK 무응답(휴대폰) → REST GET 으로 한 번 더 시도
      var path = bluetoothCoachRefPath(ref);
      if (!path) { reject(new Error('rtdb_once_timeout')); return; }
      bluetoothCoachRest('GET', path, undefined, 8000).then(function (v) {
        resolve({ val: function () { return v; } });
      }, function () { reject(new Error('rtdb_once_timeout')); });
    }, ms || 5000);
    ref.once('value').then(function (snap) {
      if (done) return;
      done = true;
      clearTimeout(tid);
      resolve(snap);
    }, function (err) {
      if (done) return;
      done = true;
      clearTimeout(tid);
      reject(err);
    });
  });
}

/**
 * Realtime Database 규칙이 sessions에 대해 auth != null 일 때,
 * 로그인 세션 복구보다 RTDB를 먼저 읽으면 permission_denied가 납니다.
 * @returns {Promise<boolean>} 로그인된 사용자가 있으면 true
 */
function waitForFirebaseAuthForRealtimeDb(maxWaitMs) {
  var maxMs = maxWaitMs != null ? maxWaitMs : 12000;
  return new Promise(function (resolve) {
    var authInst =
      typeof window !== 'undefined' && window.auth
        ? window.auth
        : typeof firebase !== 'undefined' && firebase.auth
          ? firebase.auth()
          : null;
    if (!authInst) {
      resolve(false);
      return;
    }
    if (authInst.currentUser) {
      resolve(true);
      return;
    }
    var settled = false;
    var tid = null;
    var unsub = authInst.onAuthStateChanged(function (user) {
      if (settled) return;
      if (user) {
        settled = true;
        if (tid != null) clearTimeout(tid);
        try {
          if (typeof unsub === 'function') unsub();
        } catch (e) {}
        resolve(true);
      }
    });
    tid = setTimeout(function () {
      if (settled) return;
      settled = true;
      try {
        if (typeof unsub === 'function') unsub();
      } catch (e) {}
      console.warn(
        '[Bluetooth Coach] Firebase Auth가 준비되지 않았습니다. Realtime DB(sessions)는 로그인 후에만 접근 가능합니다. 콘솔의 규칙을 확인하거나 로그인 뒤 다시 여세요.'
      );
      resolve(false);
    }, maxMs);
  });
}

/**
 * Firebase에서 트랙 구성 정보 가져오기
 * sessions/{roomId}/devices 에서 track 값 가져오기 (track=15 형식)
 */
async function getTrackConfigFromFirebase() {
  const sessionId = getBluetoothCoachSessionId();
  
  // db 객체 확인 및 초기화 시도
  let dbInstance = db;
  if (typeof dbInstance === 'undefined') {
    if (typeof window.db !== 'undefined') {
      dbInstance = window.db;
    } else if (typeof firebase !== 'undefined' && firebase.database) {
      try {
        dbInstance = firebase.database();
        window.db = dbInstance;
        console.log('[Bluetooth Coach] Firebase db 객체를 동적으로 초기화했습니다.');
      } catch (e) {
        console.warn('[Bluetooth Coach] Firebase db 초기화 실패, 기본값 사용:', e);
        return { maxTracks: 10 }; // 기본값
      }
    } else {
      console.warn('[Bluetooth Coach] Firebase가 초기화되지 않았습니다. 기본값 사용.');
      return { maxTracks: 10 }; // 기본값
    }
  }
  
  if (!sessionId) {
    console.warn('[Bluetooth Coach] SESSION_ID가 없습니다. 기본값 사용.');
    return { maxTracks: 10 }; // 기본값
  }

  var authed = await waitForFirebaseAuthForRealtimeDb(12000);
  if (!authed) {
    console.warn('[Bluetooth Coach] 미인증 상태라 sessions 경로를 읽지 않습니다. 기본값(트랙 10) 사용.');
    return { maxTracks: 10 };
  }

  try {
    // Firebase devices DB에서 track 값 가져오기
    const devicesSnapshot = await bluetoothCoachOnceWithTimeout(dbInstance.ref(`sessions/${sessionId}/devices`), 5000);
    const devicesData = devicesSnapshot.val();
    
    if (devicesData && typeof devicesData.track === 'number' && devicesData.track > 0) {
      console.log('[Bluetooth Coach] ✅ Firebase devices에서 트랙 개수 가져옴:', devicesData.track);
      return { maxTracks: devicesData.track };
    }
  } catch (error) {
    console.warn('[Bluetooth Coach] devices DB에서 트랙 구성 정보 가져오기 실패 (계속 진행):', error);
  }
  
  // Fallback: 기존 trackConfig 확인 (하위 호환성)
  try {
    const snapshot = await bluetoothCoachOnceWithTimeout(dbInstance.ref(`sessions/${sessionId}/trackConfig`), 4000);
    const config = snapshot.val();
    if (config && typeof config.maxTracks === 'number' && config.maxTracks > 0) {
      console.log('[Bluetooth Coach] ✅ trackConfig에서 트랙 개수 가져옴:', config.maxTracks);
      return { maxTracks: config.maxTracks };
    }
  } catch (error) {
    console.warn('[Bluetooth Coach] trackConfig 가져오기 실패 (계속 진행):', error);
  }
  
  // Fallback: Firebase users 데이터에서 실제 사용 중인 트랙 수 확인
  try {
    const usersSnapshot = await bluetoothCoachOnceWithTimeout(dbInstance.ref(`sessions/${sessionId}/users`), 4000);
    const users = usersSnapshot.val();
    if (users) {
      const trackNumbers = Object.keys(users).map(key => parseInt(key)).filter(num => !isNaN(num) && num > 0);
      if (trackNumbers.length > 0) {
        const maxTrack = Math.max(...trackNumbers);
        const result = Math.max(10, maxTrack); // 최소 10개
        console.log('[Bluetooth Coach] ✅ users 데이터에서 트랙 개수 계산:', result);
        return { maxTracks: result };
      }
    }
  } catch (error) {
    console.warn('[Bluetooth Coach] 사용자 데이터 확인 실패 (계속 진행):', error);
  }
  
  console.log('[Bluetooth Coach] 기본값 사용: 10개 트랙');
  return { maxTracks: 10 }; // 기본값
}

/**
 * Bluetooth Training Coach 대시보드 초기화
 * Indoor Training과 동일: 그리드를 동기 생성 후 Firebase 구독 (옛날 잘 되던 방식)
 */
/**
 * 상단 타이틀: 접속한 Training Room 이름 표시 (없으면 기본 문구)
 */
function updateBluetoothCoachRoomTitle() {
  const titleEl = document.getElementById('bluetoothCoachRoomTitle');
  if (!titleEl) return;
  let roomName = (window.currentTrainingRoomName && String(window.currentTrainingRoomName).trim()) || '';
  if (!roomName) {
    try {
      roomName = (localStorage.getItem('currentTrainingRoomName') || '').trim();
    } catch (e) { /* localStorage 접근 불가 */ }
  }
  titleEl.textContent = roomName || 'Live Training Room';
  titleEl.title = titleEl.textContent;
}

window.initBluetoothCoachDashboard = function initBluetoothCoachDashboard() {
  console.log('🎯 [진단/bluetoothCoachDashboard.js] initBluetoothCoachDashboard 함수 실행 시작');
  updateBluetoothCoachRoomTitle();
  console.log('🎯 [진단] 함수 호출 스택:', new Error().stack);
  
  // 0. Firebase db 객체 확인 (치명적 오류 방지)
  console.log('🔍 [진단] Firebase db 객체 확인 중...');
  if (typeof db === 'undefined' && typeof firebase !== 'undefined' && firebase.database) {
    try {
      window.db = firebase.database();
      console.log('✅ [진단] Firebase db 객체 초기화 완료');
    } catch (e) {
      console.error('❌ [진단] Firebase db 초기화 실패:', e);
    }
  } else {
    console.log(`🔍 [진단] db 상태: ${typeof db}, firebase 상태: ${typeof firebase}`);
  }
  
  // 1. CSS 충돌 방지: 컨테이너 확실하게 비우고 CSS 강제 적용
  console.log('🔍 [진단] DOM 요소(#bluetoothCoachPowerMeterGrid) 검색 중...');
  const container = document.getElementById('bluetoothCoachPowerMeterGrid');
  if (!container) {
    console.error('❌ [진단/Error] 치명적 오류: bluetoothCoachPowerMeterGrid 요소를 찾을 수 없습니다.');
    console.error('❌ [진단/Error] HTML 구조를 확인하세요. index.html에 해당 요소가 존재해야 합니다.');
    console.error('❌ [진단/Error] 현재 document.readyState:', document.readyState);
    return;
  }
  
  console.log('✅ [진단] DOM 요소 발견됨');
  const beforeStyle = window.getComputedStyle(container);
  console.log('🔍 [진단] 컨테이너 초기 스타일:', {
    display: beforeStyle.display,
    visibility: beforeStyle.visibility,
    opacity: beforeStyle.opacity,
    innerHTMLLength: container.innerHTML.length
  });
  
  container.innerHTML = ''; // 기존에 그려진 트랙 잔상 제거 (중복 렌더링 방지)
  container.style.display = 'grid'; // CSS 강제 적용 (숨김 처리 방지)
  container.style.visibility = 'visible'; // 가시성 보장
  console.log('✅ [진단] 컨테이너 초기화 완료 (innerHTML 비움, display=grid, visibility=visible)');
  
  const sessionId = getBluetoothCoachSessionId();
  console.log('🔍 [진단] SESSION_ID:', sessionId);
  
  // 2. 트랙 구성 정보 가져오기 및 트랙 그리드 생성 (강화된 에러 핸들링)
  console.log('🔍 [진단] getTrackConfigFromFirebase 호출 시작...');
  getTrackConfigFromFirebase()
    .then(config => {
      console.log('✅ [진단] 트랙 구성 정보 수신:', config);
      window.bluetoothCoachState.maxTrackCount = config.maxTracks || 10;
      console.log(`🔍 [진단] maxTrackCount 설정: ${window.bluetoothCoachState.maxTrackCount}`);
      
      // 트랙 그리드 생성
      console.log('🔍 [진단] createBluetoothCoachPowerMeterGrid 호출 시작...');
      createBluetoothCoachPowerMeterGrid();
      console.log('✅ [진단] createBluetoothCoachPowerMeterGrid 호출 완료');
      
      // Firebase 구독 시작
      console.log('🔍 [진단] setupFirebaseSubscriptions 호출 시작...');
      if (typeof setupFirebaseSubscriptions === 'function') {
        setupFirebaseSubscriptions().catch(function (e) {
          console.warn('[Bluetooth Coach] setupFirebaseSubscriptions 실패:', e);
        });
        console.log('✅ [진단] setupFirebaseSubscriptions 호출 완료');
      } else {
        console.warn('⚠️ [진단] setupFirebaseSubscriptions 함수가 없습니다.');
      }
    })
    .catch(error => {
      console.error('❌ [진단/Error] 트랙 구성 정보 가져오기 실패, 기본값 사용:', error);
      // 에러 발생 시에도 기본 트랙으로 그리드 생성
      window.bluetoothCoachState.maxTrackCount = 10;
      console.log('🔍 [진단] 에러 발생으로 기본값(10)으로 그리드 생성 시도...');
      createBluetoothCoachPowerMeterGrid();
    });
  
  // 워크아웃 선택 모달은 openWorkoutSelectionModalForBluetoothCoach 함수 사용 (이미 정의됨)
  
  // 컨트롤 버튼 이벤트 연결
  if (typeof setupControlButtons === 'function') {
    setupControlButtons();
  } else {
    console.warn('[Bluetooth Coach] setupControlButtons 함수가 없습니다.');
  }
  
  // 초기 버튼 상태 설정
  if (typeof updateBluetoothCoachTrainingButtons === 'function') {
    updateBluetoothCoachTrainingButtons();
  } else {
    console.warn('[Bluetooth Coach] updateBluetoothCoachTrainingButtons 함수가 없습니다.');
  }
  
  // 속도계 바늘 애니메이션 루프 시작 (파워값에 따라 바늘이 움직이도록)
  if (typeof startGaugeAnimationLoop === 'function') {
    startGaugeAnimationLoop();
    console.log('✅ [Bluetooth Coach] 속도계 바늘 애니메이션 루프 시작됨');
  } else {
    console.warn('[Bluetooth Coach] startGaugeAnimationLoop 함수가 없습니다.');
  }
  
  // 화면 꺼짐 방지: visibilitychange 리스너 (통화/문자/SNS 복귀 시 재적용)
  setupBluetoothCoachWakeLockVisibilityListener();
  
  // 세그먼트 그래프: 화면 진입 시 이미 선택된 워크아웃이 있으면 그래프 로딩 (다중 재시도로 로딩 보장)
  if (window.bluetoothCoachState.currentWorkout && 
      window.bluetoothCoachState.currentWorkout.segments && 
      window.bluetoothCoachState.currentWorkout.segments.length > 0) {
    [150, 400, 700, 1200].forEach(delay => {
      setTimeout(() => updateWorkoutSegmentGraph(), delay);
    });
  }
  
  // 2. 화면 리사이즈 대응: 대시보드가 켜진 상태에서 화면 회전 시 UI 안정성 확보
  if (!window.bluetoothCoachResizeHandler) {
    window.bluetoothCoachResizeHandler = function() {
      // 리사이즈 시 그리드 레이아웃 재조정
      const gridContainer = document.getElementById('bluetoothCoachPowerMeterGrid');
      if (gridContainer && window.bluetoothCoachState && window.bluetoothCoachState.powerMeters) {
        // 컨테이너가 보이는지 확인하고, 숨겨져 있으면 다시 표시
        const computedStyle = window.getComputedStyle(gridContainer);
        if (computedStyle.display === 'none' || computedStyle.visibility === 'hidden') {
          gridContainer.style.display = 'grid';
          gridContainer.style.visibility = 'visible';
          console.log('[Bluetooth Coach] 리사이즈: 그리드 컨테이너 복구');
        }
      }
    };
    
    // 리사이즈 이벤트 리스너 등록 (디바운싱 적용)
    let resizeTimeout;
    window.addEventListener('resize', function() {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(window.bluetoothCoachResizeHandler, 150);
    });
    
    // 화면 방향 변경 이벤트도 처리 (모바일 기기 회전)
    window.addEventListener('orientationchange', function() {
      setTimeout(window.bluetoothCoachResizeHandler, 200);
    });
    
    console.log('[Bluetooth Coach] 리사이즈 이벤트 리스너 등록 완료');
  }
};

/**
 * 파워계 그리드 생성 (트랙 동적 생성) - Bluetooth Coach 전용
 */
/**
 * [진단 모드] 트랙 그리드 생성 함수
 * - 로직 흐름 검증을 위한 상세 로그 추가 (Step-by-Step)
 */
function createBluetoothCoachPowerMeterGrid() {
  console.log('📌 [Step 3] 그리드 생성 함수 진입 (createBluetoothCoachPowerMeterGrid)');
  
  const gridEl = document.getElementById('bluetoothCoachPowerMeterGrid');
  if (!gridEl) {
    console.error('❌ [Critical] 그리드 컨테이너(#bluetoothCoachPowerMeterGrid)가 없습니다!');
    return;
  }

  // 1. 초기화
  gridEl.innerHTML = '';
  gridEl.style.display = 'grid';
  // CSS 강제 적용 (숨김 방지)
  gridEl.style.visibility = 'visible'; 
  gridEl.style.opacity = '1';

  // 상태 초기화
  if (!window.bluetoothCoachState.powerMeters) {
      window.bluetoothCoachState.powerMeters = [];
  } else {
      window.bluetoothCoachState.powerMeters.length = 0;
  }

  // 2. 트랙 개수 확인
  const maxTracks = window.bluetoothCoachState.maxTrackCount || 10;
  console.log(`📌 [Step 3-1] 설정된 트랙 개수: ${maxTracks}개`);
  // 10개 이하: 1줄 5개 / 10개 초과: 1줄 10개 (블럭 축소 배치)
  gridEl.classList.toggle('coach-grid-dense', maxTracks > 10);

  // 3. 반복문 실행
  console.log('📌 [Step 3-2] 트랙 생성 루프 시작...');
  let successCount = 0;

  // PowerMeterData 클래스 참조 확보
  const PMClass = (typeof PowerMeterData !== 'undefined') ? PowerMeterData : window.PowerMeterData;
  if (!PMClass) {
      console.error('❌ [Critical] PowerMeterData 클래스가 정의되지 않았습니다!');
      return;
  }

  for (let i = 1; i <= maxTracks; i++) {
    // 4. 개별 트랙 요소 생성 시도
    const powerMeter = new PMClass(i, `트랙${i}`);
    window.bluetoothCoachState.powerMeters.push(powerMeter);
    
    // 핵심: 여기서 요소가 만들어지는지 확인
    let element = null;
    try {
        element = createPowerMeterElement(powerMeter); 
    } catch (err) {
        console.error(`💥 [Exception] 트랙 ${i} 생성 중 예외 발생:`, err);
    }
    
    if (element) {
      gridEl.appendChild(element);
      successCount++;
    } else {
      console.warn(`⚠️ [Step 3-Fail] 트랙 ${i}번 요소 생성 실패 (createPowerMeterElement가 null 반환 - 데이터 부족 의심)`);
    }
  }

  console.log(`📌 [Step 4] 로직 완료. 생성된 트랙: ${successCount} / ${maxTracks}`);

  placeBluetoothCoachGridLogo(gridEl, maxTracks);
  
  if (successCount === 0) {
    console.error('🚨 [결과] 트랙이 하나도 생성되지 않았습니다! createPowerMeterElement 내부 로직을 점검하세요.');
  } else {
    console.log('✅ [결과] 화면 전환 및 트랙 생성 로직이 정상 동작했습니다.');
  }
  
  // 그리드 생성 후 모든 바늘이 표시되도록 보장
  setTimeout(() => {
    if (typeof initializeNeedles === 'function') {
      initializeNeedles();
    }
    window.bluetoothCoachState.powerMeters.forEach(pm => {
      ensureNeedleVisible(pm.id);
    });
    updateBluetoothCoachSegmentInfoBar();
  }, 100);
}

/**
 * STELVIO 로고를 계기판 그리드 2번째 줄 맨 오른쪽 칸에 배치(2026-10-03).
 * 10개 초과(1줄 10칸)면 20번째 칸, 10개 이하(1줄 5칸)면 10번째 칸. 그 칸까지 계기판이 생성되면 로고는 표시하지 않음.
 */
function placeBluetoothCoachGridLogo(gridEl, trackCount) {
  if (!gridEl) return;
  const old = gridEl.querySelector('.coach-grid-logo-cell');
  if (old) old.remove();
  const cols = gridEl.classList.contains('coach-grid-dense') ? 10 : 5;
  if (Number(trackCount) >= cols * 2) return; // 2번째 줄 맨 오른쪽 칸까지 계기판이 있으면 로고 없음
  const cell = document.createElement('div');
  cell.className = 'coach-grid-logo-cell';
  cell.setAttribute('aria-hidden', 'true');
  cell.style.gridRow = '2';
  cell.style.gridColumn = String(cols);
  cell.innerHTML = '<img src="assets/img/stelvio_w.png" alt="" />';
  gridEl.appendChild(cell);
}

/**
 * 파워계 요소 생성 (Indoor Training 카피, 클릭 이벤트 제거)
 */
function createPowerMeterElement(powerMeter) {
  // [방어 로직 1] currentWorkout 의존성 제거 - 워크아웃이 없어도 기본 UI 반환
  const hasWorkout = window.bluetoothCoachState && 
                     window.bluetoothCoachState.currentWorkout && 
                     window.bluetoothCoachState.currentWorkout.segments &&
                     Array.isArray(window.bluetoothCoachState.currentWorkout.segments) &&
                     window.bluetoothCoachState.currentWorkout.segments.length > 0;
  
  if (!hasWorkout) {
    console.log(`🔍 [진단] createPowerMeterElement: currentWorkout이 없지만 기본 UI 생성 (트랙 ${powerMeter.id})`);
  }
  
  const container = document.createElement('div');
  container.className = 'speedometer-container' + (powerMeter.userName ? '' : ' coach-slot--idle');
  container.id = `power-meter-${powerMeter.id}`;
  container.dataset.powerMeterId = powerMeter.id;
  
  // 트랙 버튼은 표시만 하고 클릭 이벤트는 없음 (Coach 모니터는 읽기 전용)
  const trackButtonStyle = 'color: #ffffff !important; cursor: default !important;';
  const rrTrackColor = (typeof getMascotColor === 'function') ? getMascotColor(((Number(powerMeter.id) - 1) % 10 + 10) % 10 + 1) : '#22d3ee';
  
  container.innerHTML = `
    <div class="speedometer-header" style="display: flex !important; justify-content: space-between !important; align-items: center !important; width: 100% !important; position: relative !important;">
      <span class="speedometer-user-name" id="user-icon-${powerMeter.id}" 
            style="display: ${powerMeter.userName ? 'inline-block' : 'none'} !important; font-size: var(--coach-hdr-fs, 13px) !important; color: #ffffff !important; font-weight: 500 !important; text-align: left !important; cursor: default !important; order: 1 !important;">${powerMeter.userName || ''}</span>
      <span class="speedometer-name" style="--rr-c:${rrTrackColor}; position: absolute !important; left: 50% !important; transform: translateX(-50%) !important; font-weight: 700 !important; text-align: center !important; order: 2 !important; z-index: 1 !important; font-size: var(--coach-badge-fs, 18px) !important; line-height: 1.2 !important; min-width: 2em !important; font-variant-numeric: tabular-nums !important; ${trackButtonStyle} padding: var(--coach-badge-pad, 2px 12px) !important; display: inline-block !important;">${powerMeter.id}</span>
      <div class="connection-status-center" id="status-${powerMeter.id}" style="position: static !important; left: auto !important; transform: none !important; flex: 0 0 auto !important; text-align: right !important; margin-left: auto !important; order: 3 !important; display: flex !important; align-items: center !important; gap: 6px !important;">
        <span id="device-icons-${powerMeter.id}" style="display: none !important; align-items: center !important; gap: 4px !important;"></span>
        <span class="status-dot disconnected" id="status-dot-${powerMeter.id}"></span>
        <span class="status-text" id="status-text-${powerMeter.id}">미연결</span>
      </div>
    </div>
    <div class="speedometer-dial">
      <svg class="speedometer-svg" viewBox="0 0 200 200">
        <path class="speedometer-arc-bg" d="M 20 140 A 80 80 0 0 1 180 140" 
              fill="none" stroke="rgba(255, 255, 255, 0.15)" stroke-width="1.5"/>
        
        <!-- 속도계 센서 오버레이 (사용자 화면과 동일: 위쪽 반원, 우측→좌측 0~120 km/h) -->
        <path id="speed-arc-${powerMeter.id}" d="M 180 140 A 80 80 0 0 0 20 140"
              fill="none" stroke="rgba(0, 153, 255, 0.5)" stroke-width="12" stroke-linecap="round"
              style="stroke-dasharray: 251.33 251.33; stroke-dashoffset: 251.33;"/>
        
        <g class="speedometer-ticks">
          ${generateBluetoothCoachPowerMeterTicks(powerMeter.id)}
        </g>
        
        <g class="speedometer-labels">
          ${generateBluetoothCoachPowerMeterLabels(powerMeter.id)}
        </g>
        
        <g class="speedometer-speed-labels">${generateBluetoothCoachSpeedLabels()}</g>
        
        <text x="100" y="110" 
              id="target-power-value-${powerMeter.id}"
              text-anchor="middle" 
              dominant-baseline="middle"
              fill="#ff8c00" 
              font-size="20" 
              font-weight="700"></text>

        <circle cx="100" cy="140" r="7" fill="#000000" stroke="#ff0000" stroke-width="2"/>
        
        <g id="needle-path-${powerMeter.id}" class="speedometer-needle-path" transform="translate(100, 140)">
        </g>
        
        <g class="speedometer-needle" transform="translate(100, 140)">
          <line id="needle-${powerMeter.id}" 
                x1="0" y1="-7" 
                x2="0" y2="-80" 
                stroke="#ff0000" 
                stroke-width="3" 
                stroke-linecap="round"
                transform="rotate(-90)"/>
        </g>
        
        <circle id="speed-dot-${powerMeter.id}" cx="180" cy="140" r="7.5" fill="#4da6ff"/>
        <text id="speed-dot-value-${powerMeter.id}" x="180" y="140" text-anchor="middle" dominant-baseline="middle"
              fill="#ffffff" font-size="9" font-weight="bold">0</text>
        
        <text x="100" y="188" 
              text-anchor="middle" 
              dominant-baseline="middle"
              fill="#ffffff" 
              font-size="43" 
              font-weight="700"
              id="current-power-value-${powerMeter.id}">-</text>
        
        <text x="100" y="157" 
              text-anchor="middle" 
              dominant-baseline="middle"
              fill="#ffffff" 
              font-size="10" 
              font-weight="500">W</text>
        
        <text x="100" y="188" 
              text-anchor="start" 
              dominant-baseline="middle"
              fill="#ffffff" 
              font-size="21.6" 
              font-weight="500"
              id="ftp-percent-${powerMeter.id}"
              style="display: none;"></text>
        
      </svg>
    </div>
    <div class="speedometer-info disconnected">
      <div class="speed-display-left">
        <div class="speed-stat-row speed-stat-rpm">
          <span class="speed-stat-value" id="cadence-value-${powerMeter.id}">0</span>
          <span class="speed-unit-small">rpm</span>
        </div>
      </div>
      <div class="speed-display-center">
        <div class="speed-value-wrapper">
          <span class="speed-value" id="segment-power-value-${powerMeter.id}">0</span>
          <div class="speed-unit-bottom">랩파워[W]</div>
        </div>
      </div>
      <div class="distance-display-right">
        <div class="heart-rate-row">
          <span class="distance-value" id="heart-rate-value-${powerMeter.id}">0</span>
          <span class="speed-unit-small">bpm</span>
        </div>
      </div>
    </div>
  `;
  
  // [방어 로직 5] 반환 전 최종 검증 - 절대 null을 반환하지 않음
  if (!container) {
    console.error(`[Bluetooth Coach] ❌ 치명적 오류: createPowerMeterElement가 container를 생성하지 못했습니다 (트랙 ${powerMeter.id})`);
    // 비상 복구: 최소한의 div 요소라도 반환
    const fallbackContainer = document.createElement('div');
    fallbackContainer.className = 'speedometer-container';
    fallbackContainer.id = `power-meter-${powerMeter.id}`;
    fallbackContainer.innerHTML = `<div style="padding: 20px; color: white; text-align: center;">트랙 ${powerMeter.id} (로딩 중...)</div>`;
    return fallbackContainer;
  }
  
  // [진단 로그] 요소 생성 성공 확인
  console.log(`✅ [진단] createPowerMeterElement: 트랙 ${powerMeter.id} 요소 생성 완료 (currentWorkout: ${hasWorkout ? '있음' : '없음'})`);
  
  return container;
}

/**
 * 파워계 눈금 생성 (Bluetooth Coach 전용)
 */
/**
 * 속도계 센서 눈금 레이블 (0~120 km/h, 위쪽 반원 안쪽) — 사용자 화면 generateIndivSpeedLabels와 동일 배치
 */
function generateBluetoothCoachSpeedLabels() {
  let html = '';
  [0, 20, 40, 60, 80, 100, 120].forEach((val, i) => {
    const rad = ((360 - (i / 6) * 180) * Math.PI) / 180;
    const x = 100 + 60 * Math.cos(rad);
    const y = 140 + 60 * Math.sin(rad);
    html += `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" fill="#4595e6" font-size="8">${val === 0 ? '0 km/h' : val}</text>`;
  });
  return html;
}

/**
 * 속도계 센서 원호 업데이트 (0~120 km/h, 끝점 Dot + 속도값) — 사용자 화면 updateIndivSpeedArc와 동일 로직
 * 사용자 데이터가 10초 이상 갱신되지 않으면 0으로 표시
 */
function updateBluetoothCoachSpeedArc(trackId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === trackId);
  const arc = document.getElementById(`speed-arc-${trackId}`);
  if (!powerMeter || !arc) return;
  let speedKmh = Number(powerMeter.speed) || 0;
  if (!powerMeter.lastUpdateTime || (Date.now() - powerMeter.lastUpdateTime) > 10000) speedKmh = 0;
  const ratio = Math.min(Math.max(speedKmh / 120, 0), 1);
  const totalLen = Math.PI * 80;
  arc.style.strokeDasharray = totalLen + ' ' + totalLen;
  arc.style.strokeDashoffset = String(totalLen - totalLen * ratio);
  const dot = document.getElementById(`speed-dot-${trackId}`);
  const dotValue = document.getElementById(`speed-dot-value-${trackId}`);
  if (dot && dotValue) {
    const rad = ((360 - ratio * 180) * Math.PI) / 180;
    const cx = 100 + 80 * Math.cos(rad);
    const cy = 140 + 80 * Math.sin(rad);
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    dotValue.setAttribute('x', cx);
    dotValue.setAttribute('y', cy);
    dotValue.textContent = String(Math.round(speedKmh));
  }
}

function generateBluetoothCoachPowerMeterTicks(powerMeterId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(p => p.id === powerMeterId);
  if (!powerMeter) return '';
  
  let ticks = '';
  const centerX = 100;
  const centerY = 140;
  const radius = 80;
  const maxPos = 120;
  
  for (let pos = 0; pos <= maxPos; pos += 5) {
    let angle = 180 - (pos / maxPos) * 180;
    angle = angle + 180;
    
    const rad = (angle * Math.PI) / 180;
    const innerRadius = radius - 10;
    const x1 = centerX + innerRadius * Math.cos(rad);
    const y1 = centerY + innerRadius * Math.sin(rad);
    
    const isMajor = pos % 20 === 0;
    const tickLength = isMajor ? 14 : 7;
    const x2 = centerX + (innerRadius + tickLength) * Math.cos(rad);
    const y2 = centerY + (innerRadius + tickLength) * Math.sin(rad);
    
    ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" 
                    stroke="#ffffff" 
                    stroke-width="${isMajor ? 2.5 : 1.5}"/>`;
  }
  
  return ticks;
}

/**
 * 파워계 라벨 생성 (Bluetooth Coach 전용)
 */
function generateBluetoothCoachPowerMeterLabels(powerMeterId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(p => p.id === powerMeterId);
  if (!powerMeter) return '';
  
  let labels = '';
  const centerX = 100;
  const centerY = 140;
  const radius = 80;
  const maxPos = 120;
  
  const ftp = bcGaugeFtp(powerMeter);
  const useFTPValue = !!ftp;
  const majorPositions = [0, 20, 40, 60, 80, 100, 120];
  
  majorPositions.forEach(pos => {
    let angle = 180 - (pos / maxPos) * 180;
    angle = angle + 180;
    
    const rad = (angle * Math.PI) / 180;
    const labelRadius = radius + 18;
    const x = centerX + labelRadius * Math.cos(rad);
    const y = centerY + labelRadius * Math.sin(rad);
    
    let displayValue;
    let isOneFTP = false;
    
    if (useFTPValue) {
      let multiplier;
      if (pos === 120) multiplier = 0;
      else if (pos === 100) multiplier = 0.33;
      else if (pos === 80) multiplier = 0.67;
      else if (pos === 60) { multiplier = 1; isOneFTP = true; }
      else if (pos === 40) multiplier = 1.33;
      else if (pos === 20) multiplier = 1.67;
      else if (pos === 0) multiplier = 2;
      else multiplier = 1;
      
      displayValue = Math.round(ftp * multiplier).toString();
      const textColor = isOneFTP ? '#ef4444' : '#ffffff';
      labels += `<text x="${x}" y="${y}" 
                     text-anchor="middle" 
                     dominant-baseline="middle"
                     fill="${textColor}" 
                     font-size="15" 
                     font-weight="700">${displayValue}</text>`;
      return;
    } else {
      const percent = (120 - pos) / 120 * 200;
      const value = percent / 100;
      if (Math.abs(value - Math.round(value)) < 0.01) {
        displayValue = Math.round(value).toString();
      } else {
        const rounded = Math.round(value * 100) / 100;
        const oneDecimal = Math.round(rounded * 10) / 10;
        if (Math.abs(rounded - oneDecimal) < 0.01) {
          displayValue = oneDecimal.toFixed(1);
          if (oneDecimal === Math.round(oneDecimal)) {
            displayValue = Math.round(oneDecimal).toString();
          }
        } else {
          displayValue = rounded.toFixed(2);
          displayValue = parseFloat(displayValue).toString();
        }
      }
    }
    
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
 * 바늘이 항상 표시되도록 보장하는 헬퍼 함수
 */
function ensureNeedleVisible(powerMeterId) {
  const needleEl = document.getElementById(`needle-${powerMeterId}`);
  if (needleEl) {
    needleEl.style.display = '';
    needleEl.style.visibility = 'visible';
    needleEl.style.opacity = '1';
    // stroke 속성도 확인 (바늘이 보이도록)
    if (!needleEl.getAttribute('stroke') || needleEl.getAttribute('stroke') === 'none') {
      needleEl.setAttribute('stroke', '#ff0000');
    }
    if (!needleEl.getAttribute('stroke-width') || needleEl.getAttribute('stroke-width') === '0') {
      needleEl.setAttribute('stroke-width', '3');
    }
  }
}

/**
 * 파워계 바늘 초기화
 */
function initializeNeedles() {
  window.bluetoothCoachState.powerMeters.forEach(pm => {
    // 바늘이 항상 표시되도록 보장
    ensureNeedleVisible(pm.id);
    
    // 바늘을 초기 위치(-90도, 0W, 왼쪽 끝)로 설정
    const needleEl = document.getElementById(`needle-${pm.id}`);
    if (needleEl) {
      needleEl.style.transition = 'none';
      // 회전 중심점을 명시적으로 설정
      needleEl.setAttribute('transform', 'rotate(-90 0 0)');
    }
    updatePowerMeterNeedle(pm.id, 0);
  });
}

/**
 * 파워계 바늘 업데이트
 */
function updatePowerMeterNeedle(powerMeterId, power) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === powerMeterId);
  if (!powerMeter) return;
  
  const now = Date.now();
  const NETWORK_TIMEOUT_MS = 15000; // 같은 값이 15초 이상 유지되면 단절로 판단 (참가자 앱은 값이 같아도 5초마다 하트비트 전송 — 예전 3초 기준은 일정 파워 유지 시 0 으로 오표시)
  
  // 네트워크 단절 감지 로직
  let currentPowerValue = Math.max(0, Number(power) || 0);
  
  // 파워값이 변경되었는지 확인
  if (powerMeter.lastPowerValue === null || powerMeter.lastPowerValue !== currentPowerValue) {
    // 파워값이 변경됨 - 네트워크 정상
    powerMeter.lastPowerValue = currentPowerValue;
    powerMeter.lastPowerChangeTime = now;
    powerMeter.networkDisconnected = false;
  } else if (powerMeter.lastPowerChangeTime !== null) {
    // 파워값이 같은 상태로 유지됨
    const timeSinceLastChange = now - powerMeter.lastPowerChangeTime;
    if (timeSinceLastChange >= NETWORK_TIMEOUT_MS && currentPowerValue > 0) {
      // 일정 시간 동안 같은 값이고 0이 아니면 네트워크 단절로 판단
      powerMeter.networkDisconnected = true;
      currentPowerValue = 0;
    }
  }
  
  // 네트워크 단절 시 파워값을 0으로 설정
  if (powerMeter.networkDisconnected) {
    powerMeter.currentPower = 0;
  } else {
    powerMeter.currentPower = currentPowerValue;
  }
  
  // 파워값 표시 업데이트
  const textEl = document.getElementById(`current-power-value-${powerMeterId}`);
  if (textEl && (!window.StelvioGaugeSpring || !powerMeter.connected || window.bluetoothCoachState.gaugeAnimationFrameId === null)) { // 루프가 돌면 루프가 숫자를 부드럽게 그림
    textEl.textContent = Math.round(powerMeter.currentPower);
  }
  if (!powerMeter.__txtAt || performance.now() - powerMeter.__txtAt >= 3000) powerMeter.__txtPower = powerMeter.currentPower;
  
  // FTP 대비 % 위첨자 표시
  const ftpPercentEl = document.getElementById(`ftp-percent-${powerMeterId}`);
  if (ftpPercentEl && bcGaugeFtp(powerMeter) > 0) {
    const ftpPercent = Math.round((powerMeter.currentPower / bcGaugeFtp(powerMeter)) * 100);
    if (powerMeter.currentPower > 0) {
      // 파워값의 실제 너비를 계산하여 우측에 배치
      // 파워값 폰트 크기 43.2px의 50% = 21.6px (위첨자 크기)
      const powerText = String(Math.round(powerMeter.currentPower));
      // 대략적인 문자 너비 계산 (43.2px 폰트 기준)
      const avgCharWidth = 43.2 * 0.6; // 대략적인 문자 너비
      const powerTextWidth = powerText.length * avgCharWidth;
      const startX = 100 + (powerTextWidth / 2) + 8; // 파워값 중앙에서 우측으로 8px
      ftpPercentEl.setAttribute('x', startX);
      ftpPercentEl.setAttribute('y', 188); // 파워값과 같은 높이 (수평 배치)
      ftpPercentEl.setAttribute('font-size', '21.6'); // 폰트 크기 50% (43.2 * 0.5)
      ftpPercentEl.textContent = ftpPercent + '%';
      ftpPercentEl.style.display = '';
    } else {
      ftpPercentEl.style.display = 'none';
    }
  }
  
  powerMeter.previousPower = powerMeter.currentPower;
  
  // displayPower 업데이트 (애니메이션 루프에서 부드럽게 처리됨)
  // 네트워크 단절 시 즉시 0으로 설정, 그 외에는 애니메이션 루프가 부드럽게 처리
  if (powerMeter.networkDisconnected) {
    // 네트워크 단절 시 즉시 0으로 설정
    powerMeter.displayPower = 0;
    powerMeter.__gs = null; powerMeter.__gn = null; powerMeter.__txtPower = 0;
  }
  // 정상 작동 시에는 애니메이션 루프가 displayPower를 부드럽게 업데이트함
  
  // 즉시 업데이트가 필요한 경우를 위한 폴백 (애니메이션 루프가 실행되지 않을 때)
  const gaugeMaxPower = bcGaugeFtp(powerMeter) ? bcGaugeFtp(powerMeter) * 1.5 : 300;
  const ratio = Math.min(Math.max(powerMeter.currentPower / gaugeMaxPower, 0), 1);
  const angle = -90 + (ratio * 180); // -90도(왼쪽)에서 90도(오른쪽)까지
  
  // 바늘이 항상 표시되도록 보장
  ensureNeedleVisible(powerMeterId);
  
  const needleEl = document.getElementById(`needle-${powerMeterId}`);
  if (needleEl) {
    // 네트워크 단절 시 즉시 업데이트, 그 외에는 애니메이션 루프가 처리
    if (powerMeter.networkDisconnected) {
      needleEl.style.transition = 'none';
      needleEl.setAttribute('transform', `rotate(${angle} 0 0)`);
    }
    // 정상 작동 시에는 애니메이션 루프가 부드럽게 업데이트함
  }
}

/**
 * 게이지 애니메이션 루프 (Indoor Training과 동일)
 */
function startGaugeAnimationLoop() {
  // 이미 실행 중이면 중복 실행 방지
  if (window.bluetoothCoachState.gaugeAnimationFrameId !== null) {
    console.log('[Bluetooth Coach] 게이지 애니메이션 루프가 이미 실행 중입니다.');
    return;
  }
  
  // 초기 프레임 타임 설정
  if (!window.bluetoothCoachState.lastFrameTime) {
    window.bluetoothCoachState.lastFrameTime = performance.now();
  }
  
  const loopBody = () => {
    if (!window.bluetoothCoachState || !window.bluetoothCoachState.powerMeters) {
      return true;
    }

    // 프레임 레이트 독립적인 애니메이션을 위한 델타 타임 계산
    const now = performance.now();
    const lastFrameTime = window.bluetoothCoachState.lastFrameTime || now;
    const deltaTimeMs = now - lastFrameTime;
    const deltaTime = Math.min(deltaTimeMs / 16.67, 2.5); // 최대 2.5배까지 제한 (프레임 드롭 대응)
    window.bluetoothCoachState.lastFrameTime = now;

    // 속도 원호: 데이터 수신이 끊긴 트랙은 0으로 복귀 (1초 간격 점검)
    if (now - (window.bluetoothCoachState.lastSpeedStaleCheck || 0) > 1000) {
      window.bluetoothCoachState.lastSpeedStaleCheck = now;
      window.bluetoothCoachState.powerMeters.forEach(pm => {
        if (pm.speed > 0) updateBluetoothCoachSpeedArc(pm.id);
      });
    }

    window.bluetoothCoachState.powerMeters.forEach(pm => {
      if (!pm.connected) return;

      // 2026-11-14 코치 화면 표시값은 3초 시간가중 평균(순간 0 제외) — 순간값의 큰 낙차 방지. 달성률·순위 등 계산은 pm.currentPower 원본 그대로.
      const rawPower = pm.currentPower || 0;
      const target = window.StelvioGaugeSpring && window.StelvioGaugeSpring.avgHold
        ? window.StelvioGaugeSpring.avgHold(pm.__pw3 || (pm.__pw3 = []), rawPower, now, 3000, true)
        : rawPower;
      const current = pm.displayPower || 0;
      const diff = target - current;
      const absDiff = Math.abs(diff);

      if (window.StelvioGaugeSpring) {
        // 2026-11-10 스프링 바늘 + 정수 순차 카운트 숫자 (표시 전용, 계산은 pm.currentPower 그대로)
        const gs = pm.__gs || (pm.__gs = window.StelvioGaugeSpring.create(current));
        window.StelvioGaugeSpring.step(gs, target, now);
        pm.displayPower = gs.x;
        // 숫자는 3초 평균(updatePowerMeterUI) 값을 따라가고, 최근 3초 내 갱신이 없으면 현재 파워를 따라감
        const txtTarget = target; // 바늘과 같은 3초 평균
        const gn = pm.__gn || (pm.__gn = window.StelvioGaugeSpring.create(txtTarget));
        window.StelvioGaugeSpring.step(gn, txtTarget, now);
        const txtEl = document.getElementById(`current-power-value-${pm.id}`);
        const txt = String(Math.round(gn.n));
        if (txtEl && txtEl.textContent !== txt) txtEl.textContent = txt;
      } else
      {
      // Garmin 스타일 부드러운 애니메이션: 적응형 지수적 감쇠 (Exponential Decay)
      if (absDiff > 0.05) {
        // 거리에 따른 적응형 보간 속도 (Garmin의 실제 알고리즘 기반)
        // 큰 변화(>50W): 빠른 반응, 작은 변화(<10W): 부드러운 이동
        let adaptiveRate;
        if (absDiff > 50) {
          // 큰 변화: 빠른 반응 (0.25-0.30)
          adaptiveRate = 0.28;
        } else if (absDiff > 20) {
          // 중간 변화: 적당한 속도 (0.15-0.20)
          adaptiveRate = 0.18;
        } else {
          // 작은 변화: 부드러운 이동 (0.08-0.12)
          adaptiveRate = 0.10;
        }
        
        // 지수적 감쇠 (exponential decay) 적용 - Garmin 스타일
        // deltaTime을 고려하여 프레임 레이트 독립적으로 동작
        // 60FPS 기준으로 정규화된 보간 계수 계산
        const normalizedDelta = Math.min(deltaTime, 2.0);
        const smoothFactor = 1 - Math.pow(1 - adaptiveRate, normalizedDelta);
        
        // 부드러운 보간 적용 (Lerp: Linear Interpolation with exponential decay)
        pm.displayPower = current + diff * smoothFactor;
        
        // 매우 작은 차이는 즉시 목표값으로 설정 (떨림 방지 및 성능 최적화)
        if (Math.abs(pm.displayPower - target) < 0.1) {
          pm.displayPower = target;
        }
      } else {
        // 차이가 매우 작으면 목표값으로 고정 (떨림 방지)
        pm.displayPower = target;
      }

      }

      // FTP 기반 최대 파워 계산 (FTP × 2)
      const ftp = bcGaugeFtp(pm) || 200;
      const maxPower = ftp * 2;
      let ratio = Math.min(Math.max(pm.displayPower / maxPower, 0), 1);
      
      // 바늘 각도 계산: -90도(왼쪽) ~ 90도(오른쪽) - 위쪽 반원
      const angle = -90 + (ratio * 180);

      // 바늘이 항상 표시되도록 보장
      ensureNeedleVisible(pm.id);
      
      const needleEl = document.getElementById(`needle-${pm.id}`);
      if (needleEl) {
        // CSS transition 대신 직접 transform 업데이트 (더 부드러운 애니메이션)
        // Garmin은 하드웨어 가속을 위해 transform만 사용
        needleEl.style.transition = 'none';
        needleEl.style.willChange = 'transform'; // 브라우저 최적화 힌트
        // 회전 중심점을 명시적으로 설정 (SVG 좌표계 기준)
        needleEl.setAttribute('transform', `rotate(${angle} 0 0)`);
      }
      
      // 바늘 궤적 업데이트 (Indoor Training과 동일한 방식)
      updateBluetoothCoachPowerMeterTrail(pm.id, pm.displayPower, angle, pm);
    });

    return true;
  };
  const loop = () => {
    window.__coachGaugeBeat = Date.now();
    try { loopBody(); } catch (err) { /* 한 프레임 오류에도 루프 유지 */ }
    window.bluetoothCoachState.gaugeAnimationFrameId = requestAnimationFrame(loop);
  };
  window.bluetoothCoachState.gaugeAnimationFrameId = requestAnimationFrame(loop);
  if (window.StelvioGaugeSpring) window.StelvioGaugeSpring.fallback('coach', loopBody, () => window.__coachGaugeBeat); // 안드로이드 프레임 신호 부족 대비
}

/**
 * Firebase Realtime Database 구독 설정
 * sessions/{sessionId}/users/{trackId} 경로를 구독하여 실시간 데이터 수신
 */
async function setupFirebaseSubscriptions() {
  const sessionId = getBluetoothCoachSessionId();
  
  // db 객체 확인 및 초기화 시도
  let dbInstance = db;
  if (typeof dbInstance === 'undefined') {
    if (typeof window.db !== 'undefined') {
      dbInstance = window.db;
    } else if (typeof firebase !== 'undefined' && firebase.database) {
      try {
        dbInstance = firebase.database();
        window.db = dbInstance;
        console.log('[Bluetooth Coach] setupFirebaseSubscriptions: Firebase db 객체를 동적으로 초기화했습니다.');
      } catch (e) {
        console.warn('[Bluetooth Coach] Firebase db 초기화 실패:', e);
        return;
      }
    } else {
      console.warn('[Bluetooth Coach] Firebase가 초기화되지 않았습니다.');
      return;
    }
  }
  
  if (!sessionId) {
    console.warn('[Bluetooth Coach] SESSION_ID가 없습니다.');
    return;
  }

  var authed = await waitForFirebaseAuthForRealtimeDb(12000);
  if (!authed) {
    console.warn('[Bluetooth Coach] 미인증 상태라 Firebase 실시간 구독을 보류 — 로그인 복구되면 자동으로 다시 구독합니다.');
    /* 아침 첫 실행 등 토큰 복구가 12초를 넘기면 구독이 영영 시작되지 않아 슬롯 사용자 정보가 비어 있었다 */
    try {
      var authLate = typeof window !== 'undefined' && window.auth ? window.auth : (typeof firebase !== 'undefined' && firebase.auth ? firebase.auth() : null);
      if (authLate && !window.__bluetoothCoachAuthRetryBound) {
        window.__bluetoothCoachAuthRetryBound = true;
        var unsubLate = authLate.onAuthStateChanged(function (user) {
          if (!user) return;
          window.__bluetoothCoachAuthRetryBound = false;
          try { if (typeof unsubLate === 'function') unsubLate(); } catch (eU) {}
          setupFirebaseSubscriptions().catch(function (e) {
            console.warn('[Bluetooth Coach] 지연 구독 실패:', e);
          });
        });
      }
    } catch (eRetry) {}
    return;
  }
  
  // 기존 구독 해제
  Object.values(window.bluetoothCoachState.firebaseSubscriptions).forEach(unsubscribe => {
    if (typeof unsubscribe === 'function') {
      unsubscribe();
    }
  });
  window.bluetoothCoachState.firebaseSubscriptions = {};
  
  // 각 트랙에 대한 구독 설정
  // 2026-10-18: SDK 는 트랙별 구독, SDK 무응답(휴대폰)이면 트랙마다 스트림을 열지 않고 users 전체 스트림 1개로 나눠 전달
  const powerMeters = window.bluetoothCoachState.powerMeters;
  if (Array.isArray(powerMeters)) {
    const userHandlers = {};
    const userLastKey = {};
    let anyUserSdkReply = false;
    // 휴대폰 Coach 화면 로딩 스피너용: 참가자 정보가 처음 들어온 시각(SDK·REST 어느 쪽이든)
    window.bluetoothCoachState._usersDataAt = 0;
    function deliverUser(trackId, v) {
      if (!window.bluetoothCoachState._usersDataAt) window.bluetoothCoachState._usersDataAt = Date.now();
      let key;
      try { key = JSON.stringify(v == null ? null : v); } catch (e) { key = String(Math.random()); }
      if (userLastKey[trackId] === key) return;
      userLastKey[trackId] = key;
      const h = userHandlers[trackId];
      if (h) h({ val: function () { return v == null ? null : v; } });
    }
    powerMeters.forEach(pm => {
      const trackId = pm && pm.id;
      if (trackId == null) return;
      const userRef = dbInstance.ref(`sessions/${sessionId}/users/${trackId}`);
      const sdkCb = userRef.on('value', function (snap) {
        anyUserSdkReply = true;
        deliverUser(trackId, snap ? snap.val() : null);
      }, function (err) {
        console.warn('[Bluetooth Coach] SDK 구독 오류(users/' + trackId + '):', err && err.message);
      });
      window.bluetoothCoachState.firebaseSubscriptions[`user_${trackId}`] = function () {
        try { userRef.off('value', sdkCb); } catch (e) {}
      };
      userHandlers[trackId] = (snapshot) => {
        try {
          if (!snapshot) return;
          const userData = snapshot.val();
          if (userData) {
            updatePowerMeterDataFromFirebase(trackId, userData);
          } else {
            resetPowerMeterData(trackId);
          }
        } catch (e) {
          console.warn('[Bluetooth Coach] user value callback error:', e);
        }
      };
    });
    let offUsersStream = null;
    const usersFallbackTimer = setTimeout(function () {
      if (anyUserSdkReply) return;
      console.warn('[Bluetooth Coach] SDK 참가자 구독 무응답 → REST 스트림(users) 전환');
      offUsersStream = bluetoothCoachRestStream(`sessions/${sessionId}/users`, function (all) {
        const map = all && typeof all === 'object' ? all : {};
        Object.keys(userHandlers).forEach(function (tid) {
          deliverUser(tid, map[tid] != null ? map[tid] : null);
        });
      });
    }, 5000);
    window.bluetoothCoachState.firebaseSubscriptions['users_rest'] = function () {
      clearTimeout(usersFallbackTimer);
      if (offUsersStream) offUsersStream();
    };
    /*
     * 2026-11-05: 참가자 데이터 재동기화 안전망 — 이름은 보이는데(접속자) 12초 넘게 값이 안 들어오는 트랙만
     * 10초마다 REST 로 그 트랙 1건을 직접 읽어 최신(lastUpdate 가 더 새로운)이면 적용한다.
     * (SDK 구독이 조용히 멈춘 경우 복구. 참가자 쪽이 실제로 안 보내는 경우엔 서버 값도 오래된 그대로라 적용되지 않는다)
     */
    const resyncBusy = {};
    const resyncTimer = setInterval(function () {
      try {
        if (document.hidden) return;
        const now = Date.now();
        (window.bluetoothCoachState.powerMeters || []).forEach(function (pm) {
          if (!pm || pm.id == null || !pm.userName || resyncBusy[pm.id]) return;
          if (pm.lastUpdateTime && now - Number(pm.lastUpdateTime) <= 12000) return;
          resyncBusy[pm.id] = true;
          bluetoothCoachRest('GET', `sessions/${sessionId}/users/${pm.id}`, undefined, 6000).then(function (v) {
            if (v && typeof v === 'object' && Number(v.lastUpdate) > Number(pm.lastUpdateTime || 0)) {
              console.warn('[Bluetooth Coach] 트랙 ' + pm.id + ' 구독 누락 감지 → REST 재동기화 적용');
              deliverUser(pm.id, v);
            }
          }).catch(function () {}).finally(function () { resyncBusy[pm.id] = false; });
        });
      } catch (e) {}
    }, 10000);
    window.bluetoothCoachState.firebaseSubscriptions['users_resync'] = function () { clearInterval(resyncTimer); };
  } else {
    console.warn('[Bluetooth Coach] powerMeters가 배열이 아닙니다.');
  }
  
  // 워크아웃 상태 구독 (Indoor Training과 동일한 방식)
  const statusUnsubscribe = bluetoothCoachWatch(dbInstance, `sessions/${sessionId}/status`, (snapshot) => {
    try {
      if (!snapshot) return;
      const status = snapshot.val();
      if (status) {
        window.bluetoothCoachState._lastStatus = status;
        bluetoothCoachTrackController(status);
        bluetoothCoachYieldIfSuperseded(status);
        updateTrainingStatus(status);
      }
    } catch (e) {
      console.warn('[Bluetooth Coach] status value callback error:', e);
    }
  });
  window.bluetoothCoachState.firebaseSubscriptions['status'] = statusUnsubscribe;
  
  // 워크아웃 플랜 구독 (Firebase에서 워크아웃 변경 감지)
  const workoutPlanUnsubscribe = bluetoothCoachWatch(dbInstance, `sessions/${sessionId}/workoutPlan`, (snapshot) => {
    try {
      if (!snapshot) return;
      const workoutPlan = snapshot.val();
      if (workoutPlan) {
        if (Array.isArray(workoutPlan)) {
        // segments 배열인 경우
        /*
         * 2026-09-30: 같은 방에 Coach 화면이 2개(PC·휴대폰 등) 열려 있을 때, 다른 화면에서 고른 워크아웃을
         * 이 화면도 그대로 받아 동기화 — 예전엔 currentWorkout 이 없으면 무시해 이 화면은 "워크아웃 없음"으로
         * 훈련 상태까지 idle 로 되돌렸다. (내가 방금 저장한 것과 같으면 변화 없음)
         */
        var cwSync = window.bluetoothCoachState.currentWorkout;
        var sameSync = false;
        try { sameSync = !!(cwSync && Array.isArray(cwSync.segments) && JSON.stringify(cwSync.segments) === JSON.stringify(workoutPlan)); } catch (eSame) {}
        if (!sameSync && workoutPlan.length > 0) {
          window.bluetoothCoachState.currentWorkout = {
            id: window.bluetoothCoachState._syncWorkoutId || (cwSync && cwSync.id) || '',
            title: window.bluetoothCoachState._syncWorkoutTitle || '',
            segments: workoutPlan
          };
          var stNow = window.bluetoothCoachState.trainingState;
          var segNow = stNow === 'running' || stNow === 'paused' ? (window.bluetoothCoachState.currentSegmentIndex || 0) : -1;
          if (typeof updateWorkoutSegmentGraphForBluetoothCoach === 'function') {
            updateWorkoutSegmentGraphForBluetoothCoach(window.bluetoothCoachState.currentWorkout, segNow);
          }
          if (typeof updateBluetoothCoachTrainingButtons === 'function') updateBluetoothCoachTrainingButtons();
          // 진행 중 접속: 상태가 워크아웃보다 먼저 와서 idle 로 처리됐다면 마지막 상태를 다시 적용해 바로 진행 화면으로
          if (window.bluetoothCoachState._lastStatus) updateTrainingStatus(window.bluetoothCoachState._lastStatus);
          updateScoreboard();
        } else if (window.bluetoothCoachState.currentWorkout) {
          // 기존 currentWorkout이 있으면 segments만 업데이트 (다른 속성 보존)
          window.bluetoothCoachState.currentWorkout.segments = workoutPlan;
          // 세그먼트 그래프는 이미 표시되어 있으므로 업데이트만 수행 (삭제하지 않음)
          if (window.bluetoothCoachState.trainingState === 'running') {
            // 훈련 중이면 세그먼트 그래프 업데이트 (마스코트 위치 등)
            updateWorkoutSegmentGraph();
          }
        } else {
          // currentWorkout이 없으면 segments 배열만으로는 워크아웃 객체를 만들 수 없음
          // 이 경우는 워크아웃이 선택되지 않은 상태이므로 그래프를 표시하지 않음
          console.log('[Bluetooth Coach] Firebase에서 workoutPlan 업데이트됨 (segments 배열), 하지만 currentWorkout이 없음');
        }
      } else if (workoutPlan && typeof workoutPlan === 'object') {
        // workoutPlan이 객체인 경우 (전체 워크아웃 정보)
        if (!window.bluetoothCoachState.currentWorkout || window.bluetoothCoachState.trainingState === 'idle') {
          window.bluetoothCoachState.currentWorkout = workoutPlan;
          updateWorkoutSegmentGraph();
        } else {
          if (workoutPlan.segments) {
            window.bluetoothCoachState.currentWorkout.segments = workoutPlan.segments;
            updateWorkoutSegmentGraph();
          }
        }
      }
    }
    } catch (e) {
      console.warn('[Bluetooth Coach] workoutPlan value callback error:', e);
    }
  });
  window.bluetoothCoachState.firebaseSubscriptions['workoutPlan'] = workoutPlanUnsubscribe;

  /* 다른 Coach 화면에서 고른 워크아웃의 ID·제목(동기화용) */
  ['workoutId', 'workoutTitle'].forEach(function (key) {
    const unsub = bluetoothCoachWatch(dbInstance, `sessions/${sessionId}/${key}`, function (snap) {
      const v = snap && snap.val();
      if (v == null) return;
      if (key === 'workoutId') window.bluetoothCoachState._syncWorkoutId = String(v);
      else window.bluetoothCoachState._syncWorkoutTitle = String(v);
      const cw = window.bluetoothCoachState.currentWorkout;
      if (cw) {
        if (key === 'workoutId' && !cw.id) cw.id = String(v);
        if (key === 'workoutTitle' && !cw.title) cw.title = String(v);
      }
    });
    window.bluetoothCoachState.firebaseSubscriptions[key] = unsub;
  });
  
  console.log('[Bluetooth Coach] Firebase 구독 설정 완료');
  
  // 초기 사용자 정보 로드하여 FTP 적용
  loadInitialUserDataForTracks();
}

/**
 * 초기 트랙 사용자 정보 로드하여 FTP 적용
 */
async function loadInitialUserDataForTracks() {
  const sessionId = getBluetoothCoachSessionId();
  if (!sessionId || typeof db === 'undefined') {
    console.warn('[Bluetooth Coach] Firebase가 초기화되지 않아 초기 사용자 데이터를 로드할 수 없습니다.');
    return;
  }

  var authed = await waitForFirebaseAuthForRealtimeDb(4000);
  if (!authed) return;

  try {
    const usersSnapshot = await bluetoothCoachOnceWithTimeout(db.ref(`sessions/${sessionId}/users`), 5000);
    const usersData = usersSnapshot.val();
    
    if (usersData) {
      Object.keys(usersData).forEach(trackIdStr => {
        const trackId = parseInt(trackIdStr, 10);
        if (!isNaN(trackId) && trackId > 0) {
          const userData = usersData[trackId];
          if (userData) {
            const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === trackId);
            if (powerMeter) {
              // 사용자 정보 업데이트
              if (userData.userId) powerMeter.userId = userData.userId;
              if (userData.userName) powerMeter.userName = userData.userName;
              if (userData.screenId) powerMeter.screenId = userData.screenId;
              if (userData.screenName) powerMeter.screenName = userData.screenName;
              if (userData.weight) powerMeter.userWeight = userData.weight;
              
              // FTP 적용
              const initBase = bluetoothCoachResolveFtp(powerMeter, userData.userId, userData.ftp);
              const initAdjRaw = Number(userData.intensityAdj);
              powerMeter.__intensityAdj = initAdjRaw >= 0.5 && initAdjRaw <= 1.5 ? initAdjRaw : 1;
              const initFTP = initBase ? Math.round(initBase * powerMeter.__intensityAdj) : initBase; // 목표값 조절 반영(오늘 적용 FTP)
              if (initFTP) {
                const prevFTP = powerMeter.userFTP;
                const prevBaseInit = powerMeter.__baseFTP;
                powerMeter.__baseFTP = initBase;
                powerMeter.userFTP = initFTP;
                if (Number(prevFTP) !== Number(initFTP) || Number(prevBaseInit) !== Number(initBase)) {
                  console.log(`[Bluetooth Coach] 초기 로드: 트랙 ${trackId} FTP 적용: ${initFTP}`);
                  updateBluetoothCoachPowerMeterTicks(trackId);
                }
              }
              
              // 사용자 이름 UI 업데이트 (화면이름, 스크린ID 포함)
              const userNameEl = document.getElementById(`user-icon-${trackId}`);
              if (userNameEl && powerMeter.userName) {
                userNameEl.textContent = powerMeter.userName;
                userNameEl.style.display = 'inline-block';
              }
            }
          }
        }
      });
    }
  } catch (error) {
    console.error('[Bluetooth Coach] 초기 사용자 데이터 로드 실패:', error);
  }
}

/**
 * Firebase 데이터로 파워계 업데이트
 */
/**
 * 하단 정보바(rpm·랩파워·bpm) 바탕색 — 2026-10-02
 *  - 흰색: 접속한 사용자 없음
 *  - 연한 하늘색: 접속한 사용자 있음 + (최근 10초 데이터 미수신 또는 훈련 시작 전)
 *  - 초록: 훈련 중 랩파워 달성도 98.5% 이상(목표 파워가 없는 구간은 충족으로 간주) — 궤적색 기준과 동일
 *  - 주황: 훈련 중 랩파워 달성도 98.5% 미만
 */
function updateBluetoothCoachInfoBarColor(powerMeter) {
  if (!powerMeter) return;
  const infoEl = document.querySelector(`#power-meter-${powerMeter.id} .speedometer-info`);
  if (!infoEl) return;
  const fresh = Date.now() - Number(powerMeter.lastUpdateTime || 0) <= 10000;
  const hasData = !!powerMeter.userName && fresh &&
    ((Number(powerMeter.currentPower) || 0) > 0 || (Number(powerMeter.cadence) || 0) > 0 || (Number(powerMeter.heartRate) || 0) > 0);
  const running = window.bluetoothCoachState && window.bluetoothCoachState.trainingState === 'running';
  // 흰색: 접속자 없음 / 연한 하늘색: 접속자 있으나 데이터 미수신(10초)·훈련 시작 전 / 초록·주황: 훈련 중 달성도
  let state = powerMeter.userName ? 'waiting' : 'idle';
  if (hasData && running) {
    const target = Number(powerMeter.targetPower) || 0;
    const lap = Number(powerMeter.segmentPower) || 0;
    state = target <= 0 || (lap / target) * 100 >= 98.5 ? 'ok' : 'low'; // 계기판 궤적색(민트/주황)과 같은 98.5% 기준
  }
  if (infoEl.dataset.achState === state) return;
  infoEl.dataset.achState = state;
  infoEl.classList.remove('connected', 'disconnected', 'warning');
  // 색상은 CSS([data-ach-state])가 담당: waiting=하늘색, ok=연두, low=주황, idle=슬레이트 (STELVIO Race 디자인 톤)
  infoEl.style.backgroundColor = '';
  infoEl.style.borderColor = '';
  infoEl.style.color = '';
}

/** Coach PC 속도계 슬롯: 접속자 없는 슬롯은 휴대폰 Coach 모니터의 빈 슬롯처럼 어둡게(2026-11-01) */
function syncBluetoothCoachIdleSlots() {
  const pms = window.bluetoothCoachState && window.bluetoothCoachState.powerMeters;
  if (!Array.isArray(pms)) return;
  pms.forEach(function (pm) {
    const el = document.getElementById('power-meter-' + pm.id);
    if (el) el.classList.toggle('coach-slot--idle', !pm.userName);
  });
}
if (typeof window !== 'undefined' && !window.__bluetoothCoachIdleSlotTimer) {
  window.__bluetoothCoachIdleSlotTimer = setInterval(function () {
    try {
      const scr = document.getElementById('bluetoothTrainingCoachScreen');
      if (!scr || !scr.classList.contains('active') || document.hidden) return;
      syncBluetoothCoachIdleSlots();
    } catch (e) {}
  }, 1000);
}

/** Coach PC 전광판 그래프: 훈련 중 진행 점 이동·펄스 애니메이션을 위해 주기적으로 다시 그림(휴대폰 화면과 동일 효과) */
if (typeof window !== 'undefined' && !window.__bluetoothCoachGraphPulseTimer) {
  window.__bluetoothCoachGraphPulseTimer = setInterval(function () {
    try {
      const st = window.bluetoothCoachState && window.bluetoothCoachState.trainingState;
      if (st !== 'running' && st !== 'paused') return;
      const scr = document.getElementById('bluetoothTrainingCoachScreen');
      if (!scr || !scr.classList.contains('active') || document.hidden) return;
      const w = window.bluetoothCoachState.currentWorkout;
      const dims = window.__bluetoothCoachGraphDims;
      if (!w || !Array.isArray(w.segments) || !w.segments.length || !dims || typeof drawSegmentGraphForScoreboard !== 'function') return;
      // 레이아웃 재계산 없이 같은 크기로 캔버스만 다시 그림(진행 점 위치·펄스 링 갱신)
      const saved = window.indoorTrainingState;
      window.indoorTrainingState = window.bluetoothCoachState;
      try {
        drawSegmentGraphForScoreboard(w.segments, window.bluetoothCoachState.currentSegmentIndex ?? -1, 'bluetoothCoachSegmentGraphCanvas', dims.maxWidth, dims.maxHeight);
      } finally {
        if (saved !== undefined) window.indoorTrainingState = saved; else delete window.indoorTrainingState;
      }
    } catch (e) {}
  }, 150);
}

/** 데이터가 끊기거나 훈련 상태·구간이 바뀌어도 색이 따라가도록 1초마다 재평가 */
if (typeof window !== 'undefined' && !window.__bluetoothCoachInfoBarTimer) {
  window.__bluetoothCoachInfoBarTimer = setInterval(function () {
    try {
      const pms = (window.bluetoothCoachState && window.bluetoothCoachState.powerMeters) || [];
      pms.forEach(updateBluetoothCoachInfoBarColor);
    } catch (e) {}
  }, 1000);
}

/**
 * 2026-10-10: 계기판 FTP는 사용자 프로필(Firestore users/{uid}.ftp)을 기준으로 한다.
 * sessions/{id}/users/{track}.ftp는 트랙 신청 시점의 값을 복사한 것이라 이후 FTP 변경이 반영되지 않았다
 * (예: 트랙 210 / 프로필 240, 신청 시 FTP 미기록 → 계기판이 비율 0.33·0.67로만 표시).
 * 프로필 FTP(>0)가 있으면 우선, 없으면 트랙 값. 사용자별 10분 캐시.
 */
var __bcProfileFtpCache = {};
/**
 * 2026-11-17 계기판(눈금 숫자·바늘 배율·FTP%)은 Player 화면과 같은 '프로필 FTP'(조절 전 값)를 쓴다.
 * userFTP 는 '프로필 FTP × 목표값 조절'(목표 파워·달성도·순위 배점용)이라 눈금에 쓰면 Player(예: 245)와 PC(260)가 달라 보였다.
 */
function bcGaugeFtp(pm) {
  var b = pm && Number(pm.__baseFTP);
  if (b > 0) return b;
  var u = pm && Number(pm.userFTP);
  return u > 0 ? u : null;
}
function bluetoothCoachResolveFtp(powerMeter, userId, trackFtp) {
  var uid = userId ? String(userId) : '';
  var trackN = Number(trackFtp) > 0 ? Number(trackFtp) : null;
  if (!uid) return trackN;
  var c = __bcProfileFtpCache[uid];
  // 프로필 FTP가 있으면 10분, 없으면(미입력·0) 1분 캐시 — 나중에 입력한 FTP가 빨리 반영되도록
  var fresh = c && (Date.now() - c.at < ((c.ftp > 0) ? 10 * 60 * 1000 : 60 * 1000));
  if (!fresh && !(c && c.pending) && typeof window.getUserByUid === 'function') {
    __bcProfileFtpCache[uid] = { ftp: c ? c.ftp : null, weight: c ? c.weight : null, at: c ? c.at : 0, pending: true };
    window.getUserByUid(uid).then(function (prof) {
      var f = Number(prof && prof.ftp);
      var w = Number(prof && prof.weight);
      __bcProfileFtpCache[uid] = { ftp: f > 0 ? f : null, weight: w > 0 ? w : null, at: Date.now(), pending: false };
      // 응답이 온 시점에 같은 사용자가 그 트랙에 있으면 계기판 갱신
      var fEff = f > 0 ? Math.round(f * (Number(powerMeter && powerMeter.__intensityAdj) > 0 ? Number(powerMeter.__intensityAdj) : 1)) : 0;
      if (f > 0 && powerMeter && String(powerMeter.userId || '') === uid && (Number(powerMeter.userFTP) !== fEff || Number(powerMeter.__baseFTP) !== f)) {
        powerMeter.__baseFTP = f;
        powerMeter.userFTP = fEff;
        if (w > 0) powerMeter.userWeight = w;
        console.log('[Bluetooth Coach] 트랙 ' + powerMeter.id + ' 프로필 FTP 적용: ' + f);
        updateBluetoothCoachPowerMeterTicks(powerMeter.id);
      }
    }).catch(function () {
      __bcProfileFtpCache[uid] = { ftp: c ? c.ftp : null, weight: c ? c.weight : null, at: Date.now(), pending: false };
    });
  }
  return (c && c.ftp > 0) ? c.ftp : trackN;
}
if (typeof window !== 'undefined') window.bluetoothCoachResolveFtp = bluetoothCoachResolveFtp;

function updatePowerMeterDataFromFirebase(trackId, userData) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === trackId);
  if (!powerMeter) return;
  
  // 사용자 정보 업데이트
  if (userData.userId) powerMeter.userId = userData.userId;
  if (userData.userName) powerMeter.userName = userData.userName;
  if (userData.screenId) powerMeter.screenId = userData.screenId;
  if (userData.screenName) powerMeter.screenName = userData.screenName;
  const userNameEl = document.getElementById(`user-icon-${trackId}`);
  if (userNameEl && powerMeter.userName) {
    userNameEl.textContent = powerMeter.userName;
    userNameEl.style.display = 'inline-block';
  }
  
  // FTP 변경 감지를 위해 이전 값 저장 (업데이트 전에)
  const prevFTP = powerMeter.userFTP;
  const prevBaseFTP = powerMeter.__baseFTP;
  
  // FTP 업데이트 — 프로필 FTP 우선(트랙 값은 신청 시점 복사본이라 오래될 수 있음)
  const resolvedFTP = bluetoothCoachResolveFtp(powerMeter, userData.userId, userData.ftp);
  const ftpUid = userData.userId ? String(userData.userId) : '';
  // 2026-11-10 참석자 목표값 조절(-5%~+5%) → 오늘 적용 FTP = 프로필 FTP × 조절값(목표 파워·달성도·순위 배점·W/kg 가중 모두 이 값 사용)
  const adjRaw = Number(userData.intensityAdj);
  powerMeter.__intensityAdj = adjRaw >= 0.5 && adjRaw <= 1.5 ? adjRaw : 1;
  if (resolvedFTP) {
    powerMeter.__baseFTP = resolvedFTP;
    powerMeter.userFTP = Math.round(resolvedFTP * powerMeter.__intensityAdj);
  } else if (prevFTP && powerMeter.__ftpUid && powerMeter.__ftpUid !== ftpUid) {
    // 트랙 사용자가 바뀌었는데 새 사용자 FTP를 아직 모르면 이전 사용자 FTP를 남기지 않는다(비율 표시로 복귀)
    powerMeter.userFTP = null;
    powerMeter.__baseFTP = null;
    updateBluetoothCoachPowerMeterTicks(trackId);
  }
  powerMeter.__ftpUid = ftpUid;
  
  // FTP 변경 시 눈금 업데이트
  if (resolvedFTP && (Number(resolvedFTP) !== Number(prevBaseFTP) || Number(powerMeter.userFTP) !== Number(prevFTP))) {
    console.log(`[Bluetooth Coach] 트랙 ${trackId} FTP 변경: ${prevFTP || '없음'} → ${resolvedFTP}`);
    updateBluetoothCoachPowerMeterTicks(trackId);
  }
  
  if (userData.weight) powerMeter.userWeight = userData.weight;
  
  // 훈련 데이터 업데이트
  const power = userData.power || 0;
  const heartRate = userData.hr || 0;
  const cadence = userData.cadence || 0;
  const avgPower = userData.avgPower || 0;
  const maxPower = userData.maxPower || 0;
  const segmentPower = userData.segmentPower || 0;
  const targetPower = userData.targetPower || 0;
  
  // 파워계 데이터 업데이트 (네트워크 단절 감지를 위해 updatePowerMeterNeedle 사용)
  powerMeter.speed = Number(userData.speed) || 0;
  powerMeter.heartRate = heartRate;
  powerMeter.cadence = cadence;
  powerMeter.averagePower = avgPower;
  powerMeter.maxPower = maxPower;
  powerMeter.segmentPower = segmentPower;
  powerMeter.targetPower = targetPower;
  // 사용자 기기가 자기 계기판에 표시하는 목표값 — 아래 궤적 계산이 targetPower 를 Coach FTP×% 로
  // 덮어쓰므로 원본을 따로 보관(휴대폰 Coach 화면은 사용자 화면과 같은 이 값을 표시)
  powerMeter.reportedTargetPower = targetPower;
  // 수신 시각(내 시계 기준) — 같은 lastUpdate 가 재전달되는 경우(재접속·REST 재조회)는 새 수신으로 보지 않는다
  if (userData.lastUpdate == null || userData.lastUpdate !== powerMeter.lastUpdateTime) powerMeter.__rxAt = Date.now();
  powerMeter.lastUpdateTime = userData.lastUpdate || Date.now();
  
  // 파워값 업데이트 (네트워크 단절 감지 포함)
  if (typeof updatePowerMeterNeedle === 'function') {
    updatePowerMeterNeedle(trackId, power);
  } else {
    powerMeter.currentPower = power;
  }
  
  // 연결 상태 업데이트
  powerMeter.connected = (powerMeter.currentPower > 0 || heartRate > 0 || cadence > 0);
  
  // UI 업데이트
  updatePowerMeterUI(trackId);
  
  // 연결 상태 표시 업데이트 (Firebase 디바이스 정보 확인)
  updateBluetoothCoachConnectionStatus(trackId);
  
  // 바늘 궤적 업데이트 (목표 파워 및 궤적 표시)
  const ftp = bcGaugeFtp(powerMeter) || 200;
  const gaugeMaxPower = ftp * 2; // 게이지 최대값 (FTP의 200%)
  const currentPower = powerMeter.currentPower || 0;
  const ratio = Math.min(Math.max(currentPower / gaugeMaxPower, 0), 1);
  const angle = -90 + (ratio * 180);
  updateBluetoothCoachPowerMeterTrail(trackId, currentPower, angle, powerMeter);
}

/**
 * 파워계 UI 업데이트
 */
function updatePowerMeterUI(trackId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === trackId);
  if (!powerMeter) return;
  
  // 현재 파워값 (3초 평균)
  const currentPowerEl = document.getElementById(`current-power-value-${trackId}`);
  if (currentPowerEl) {
    const avgPower = powerMeter.get3SecondAveragePower ? powerMeter.get3SecondAveragePower() : powerMeter.currentPower;
    powerMeter.__txtPower = Math.round(avgPower); powerMeter.__txtAt = performance.now();
    if (!window.StelvioGaugeSpring || !powerMeter.connected || window.bluetoothCoachState.gaugeAnimationFrameId === null) currentPowerEl.textContent = Math.round(avgPower); // 루프가 돌면 루프가 숫자를 부드럽게 그림
  }
  
  // FTP 대비 % 위첨자 표시 (updatePowerMeterNeedle에서도 처리되지만 여기서도 업데이트)
  const ftpPercentEl = document.getElementById(`ftp-percent-${trackId}`);
  if (ftpPercentEl && bcGaugeFtp(powerMeter) > 0) {
    const currentPower = powerMeter.currentPower || 0;
    const ftpPercent = Math.round((currentPower / bcGaugeFtp(powerMeter)) * 100);
    if (currentPower > 0) {
      const powerText = String(Math.round(currentPower));
      const avgCharWidth = 43.2 * 0.6;
      const powerTextWidth = powerText.length * avgCharWidth;
      const startX = 100 + (powerTextWidth / 2) + 8;
      ftpPercentEl.setAttribute('x', startX);
      ftpPercentEl.setAttribute('y', 188); // 파워값과 같은 높이 (수평 배치)
      ftpPercentEl.setAttribute('font-size', '21.6'); // 폰트 크기 50% (43.2 * 0.5)
      ftpPercentEl.textContent = ftpPercent + '%';
      ftpPercentEl.style.display = '';
    } else {
      ftpPercentEl.style.display = 'none';
    }
  }
  
  // 세그먼트 파워
  const segPowerEl = document.getElementById(`segment-power-value-${trackId}`);
  if (segPowerEl) {
    segPowerEl.textContent = Math.round(powerMeter.segmentPower);
    segPowerEl.style.color = '#000000';
  }
  
  // 심박수
  const heartRateEl = document.getElementById(`heart-rate-value-${trackId}`);
  if (heartRateEl) {
    if (powerMeter.heartRate > 0) {
      heartRateEl.textContent = Math.round(powerMeter.heartRate);
      heartRateEl.style.color = '#ff0000'; // bpm: 빨강 (rpm과 색상 맞교환)
    } else {
      heartRateEl.textContent = '0';
      heartRateEl.style.color = '';
    }
  }
  
  // 속도계 센서 원호 (파랑)
  updateBluetoothCoachSpeedArc(trackId);
  
  // 케이던스 (좌측 표시) - 0 표시 오류 개선
  const cadenceEl = document.getElementById(`cadence-value-${trackId}`);
  if (cadenceEl) {
    const now = Date.now();
    // 케이던스가 업데이트되었는지 확인 (0 표시 오류 개선)
    if (powerMeter.cadence > 0) {
      powerMeter.lastCadenceUpdateTime = now;
    }
    
    // 5초 이내에 업데이트가 있었으면 케이던스 표시, 없으면 0 표시
    const timeSinceLastUpdate = now - (powerMeter.lastCadenceUpdateTime || 0);
    let cadenceValue = 0;
    if (timeSinceLastUpdate <= 5000 && powerMeter.cadence > 0) {
      cadenceValue = (typeof powerMeter.cadence === 'number' && powerMeter.cadence >= 0 && powerMeter.cadence <= 254) 
        ? Math.round(powerMeter.cadence) 
        : 0;
    }
    
    cadenceEl.textContent = cadenceValue.toString();
  }
  
  // 목표 파워
  const targetPowerEl = document.getElementById(`target-power-value-${trackId}`);
  if (targetPowerEl && powerMeter.targetPower > 0) {
    targetPowerEl.textContent = Math.round(powerMeter.targetPower);
  }
  
  // 하단 정보바(rpm·랩파워·bpm) 바탕색 — 랩파워 달성도 기준(2026-10-02)
  updateBluetoothCoachInfoBarColor(powerMeter);

  // 연결 상태 업데이트 (Firebase 디바이스 정보 확인)
  updateBluetoothCoachConnectionStatus(trackId);
}

/**
 * Firebase에서 트랙의 디바이스 정보 가져오기
 */
async function getFirebaseDevicesForTrackBluetoothCoach(trackId) {
  const sessionId = getBluetoothCoachSessionId();
  if (!sessionId || typeof db === 'undefined') {
    return null;
  }
  
  try {
    const snapshot = await bluetoothCoachOnceWithTimeout(db.ref(`sessions/${sessionId}/devices/${trackId}`), 5000);
    return snapshot.val();
  } catch (error) {
    console.error(`[Bluetooth Coach] Firebase 디바이스 정보 가져오기 실패 (트랙 ${trackId}):`, error);
    return null;
  }
}

/**
 * 연결 상태 업데이트 (Indoor Training의 updatePowerMeterConnectionStatus 참고)
 */
function updateBluetoothCoachConnectionStatus(powerMeterId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(p => p.id === powerMeterId);
  if (!powerMeter) return;
  
  const statusTextEl = document.getElementById(`status-text-${powerMeterId}`);
  const statusDotEl = document.getElementById(`status-dot-${powerMeterId}`);
  const deviceIconsEl = document.getElementById(`device-icons-${powerMeterId}`);
  
  // Firebase에서 디바이스 정보 가져오기 (비동기)
  getFirebaseDevicesForTrackBluetoothCoach(powerMeterId).then(deviceData => {
    // Firebase devices 정보가 있으면 사용
    const smartTrainerId = deviceData?.smartTrainerId || null;
    const powerMeterId_fb = deviceData?.powerMeterId || null;
    const heartRateId = deviceData?.heartRateId || null;
    
    // 조건 확인
    const hasUser = !!(powerMeter.userId);
    const hasPowerDevice = !!(powerMeterId_fb || smartTrainerId);
    const hasHeartRateDevice = !!(heartRateId);
    const hasAnyDevice = hasPowerDevice || hasHeartRateDevice;
    const hasData = powerMeter.currentPower > 0 || powerMeter.heartRate > 0 || powerMeter.cadence > 0;
  
    let statusClass = 'disconnected';
    let statusText = '미연결';
    
    // 연결 상태 판단 (Bluetooth Coach 로직)
    if (!hasUser) {
      // 사용자 미지정
      statusClass = 'disconnected';
      statusText = '미연결';
      powerMeter.connected = false;
    } else if (hasUser && hasAnyDevice) {
      // 사용자 지정 + 디바이스 정보 저장된 상태
      if (hasData) {
        // 데이터 수신 중
        statusClass = 'connected';
        statusText = '연결됨';
        powerMeter.connected = true;
      } else {
        // 디바이스 정보는 있지만 데이터 미수신
        statusClass = 'ready';
        statusText = '준비됨';
        powerMeter.connected = false;
      }
    } else {
      // 사용자 지정만 되어 있고 디바이스 정보 없음
      statusClass = 'disconnected';
      statusText = '미연결';
      powerMeter.connected = false;
    }
    
    // 상태 텍스트 업데이트
    if (statusTextEl) {
      statusTextEl.textContent = statusText;
    }
    
    // 상태 점 표시/숨김 처리 (녹색/빨강색 표시)
    if (statusDotEl) {
      if (statusClass === 'disconnected') {
        // 미연결 상태: 빨간 원 표시
        statusDotEl.style.display = 'inline-block';
        statusDotEl.classList.remove('ready', 'connected');
        statusDotEl.classList.add('disconnected');
      } else if (statusClass === 'connected') {
        // 연결됨 상태: 녹색 점 표시
        statusDotEl.style.display = 'inline-block';
        statusDotEl.classList.remove('disconnected', 'ready');
        statusDotEl.classList.add('connected');
      } else {
        // 준비됨 상태: 점 숨김
        statusDotEl.style.display = 'none';
      }
    }
    
    // 디바이스 아이콘 표시/숨김 처리
    if (deviceIconsEl) {
      if (statusClass === 'ready' || statusClass === 'connected') {
        // 준비됨 또는 연결됨 상태: 등록된 기기 이미지 표시
        deviceIconsEl.style.display = 'inline-flex';
        updateBluetoothCoachDeviceIcons(powerMeterId, deviceData);
      } else {
        // 미연결 상태: 디바이스 아이콘 숨김
        deviceIconsEl.style.display = 'none';
      }
    }
  }).catch(error => {
    console.error(`[Bluetooth Coach] updateBluetoothCoachConnectionStatus 오류 (트랙 ${powerMeterId}):`, error);
    // 오류 시 기본 상태로 폴백
    if (statusTextEl) {
      statusTextEl.textContent = '미연결';
    }
    if (statusDotEl) {
      statusDotEl.style.display = 'inline-block';
      statusDotEl.classList.remove('ready', 'connected');
      statusDotEl.classList.add('disconnected');
    }
    if (deviceIconsEl) {
      deviceIconsEl.style.display = 'none';
    }
  });
}

/**
 * 디바이스 아이콘 업데이트 (Bluetooth Coach 전용)
 */
function updateBluetoothCoachDeviceIcons(powerMeterId, deviceData) {
  const deviceIconsEl = document.getElementById(`device-icons-${powerMeterId}`);
  if (!deviceIconsEl) return;
  
  const icons = [];
  
  // 심박계 아이콘
  if (deviceData?.heartRateId) {
    icons.push('<img src="assets/img/bpm_g.png" alt="심박계" class="device-icon-with-bg" title="심박계" style="width: 16px; height: 16px;" />');
  }
  
  // 스마트 트레이너 아이콘
  if (deviceData?.smartTrainerId) {
    icons.push('<img src="assets/img/trainer_g.png" alt="스마트트레이너" class="device-icon-with-bg" title="스마트트레이너" style="width: 16px; height: 16px;" />');
  }
  
  // 파워메터 아이콘
  if (deviceData?.powerMeterId) {
    icons.push('<img src="assets/img/power_g.png" alt="파워메터" class="device-icon-with-bg" title="파워메터" style="width: 16px; height: 16px;" />');
  }
  
  deviceIconsEl.innerHTML = icons.join('');
}

/**
 * 세그먼트 목표 파워(W) = 사용자 FTP × 세그먼트 목표 % (cadence_rpm 은 0). PC·휴대폰 Coach 공용.
 */
function bluetoothCoachSegmentTargetPower(currentSegment, ftp) {
  if (!currentSegment) return 0;
  let targetPower = 0;
  const targetType = currentSegment.target_type || 'ftp_pct';
  let ftpPercent = 100; // 기본값
  const targetValue = currentSegment.target_value || currentSegment.target || '100';

  if (targetType === 'cadence_rpm') {
    // cadence_rpm 타입: target_value가 RPM 값
    targetPower = 0; // RPM만 있는 경우 파워는 0
  } else if (targetType === 'dual') {
    // dual 타입: target_value는 "100~120" 또는 "100/120" 형식 (앞값: ftp%, 뒤값: rpm)
    const dualDelimBcd = (typeof targetValue === 'string' && (targetValue.includes('~') || targetValue.includes('/'))) ? (targetValue.includes('~') ? '~' : '/') : null;
    if (dualDelimBcd && typeof targetValue === 'string') {
      const parts = targetValue.split(dualDelimBcd).map(s => s.trim());
      ftpPercent = Number(parts[0].replace('%', '')) || 100;
    } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
      ftpPercent = Number(targetValue[0]) || 100;
    } else {
      ftpPercent = Number(targetValue) || 100;
    }
    targetPower = (ftp * ftpPercent) / 100;
  } else if (targetType === 'ftp_pctz') {
    // 존 타입 "56~76": 2026-10-18 하한값 대신 상·하한의 중간값을 목표로(Player 화면과 동일)
    const zParts = String(Array.isArray(targetValue) ? targetValue.join('~') : targetValue)
      .replace(/%/g, '').split(/[~\/,]/).map(s => Number(s.trim())).filter(n => n > 0);
    ftpPercent = zParts.length >= 2 ? (zParts[0] + zParts[1]) / 2 : (zParts[0] || 100);
    targetPower = (ftp * ftpPercent) / 100;
  } else {
    // ftp_pct 타입 ("/" 또는 "~" 구분자 사용 시 첫 값 사용)
    if (typeof targetValue === 'string') {
      const pctDelim = (targetValue.includes('~') || targetValue.includes('/')) ? (targetValue.includes('~') ? '~' : '/') : null;
      if (pctDelim) {
        ftpPercent = Number(targetValue.split(pctDelim)[0].trim().replace('%', '')) || 100;
      } else {
        ftpPercent = Number(targetValue.replace('%', '')) || 100;
      }
    } else if (typeof targetValue === 'number') {
      ftpPercent = targetValue;
    }
    targetPower = (ftp * ftpPercent) / 100;
  }
  return targetPower;
}
if (typeof window !== 'undefined') window.bluetoothCoachSegmentTargetPower = bluetoothCoachSegmentTargetPower;
if (typeof window !== 'undefined') window.bluetoothCoachWatch = bluetoothCoachWatch;

/**
 * 파워미터 바늘 궤적 업데이트 (Indoor Training의 updatePowerMeterTrail 참고)
 */
function updateBluetoothCoachPowerMeterTrail(powerMeterId, currentPower, currentAngle, powerMeter) {
  const trailContainer = document.getElementById(`needle-path-${powerMeterId}`);
  const targetTextEl = document.getElementById(`target-power-value-${powerMeterId}`);
  
  // 컨테이너가 없거나 연결되지 않은 경우 초기화 후 종료
  if (!trailContainer) return;
  // 2026-10-10: 목표 파워 띠는 트랙에 사용자가 배정돼 있고 훈련 중(진행·일시정지)이면 실시간 데이터
  // 수신 여부(connected — 디바이스 정보·파워/심박/케이던스 0 이면 false)와 관계없이 세그먼트 시작 즉시 표시
  const bcState = window.bluetoothCoachState;
  const bcActive = !!(bcState && (bcState.trainingState === 'running' || bcState.trainingState === 'paused'));
  const bcHasUser = !!(powerMeter.userId || powerMeter.userName);
  if (!powerMeter.connected && !(bcActive && bcHasUser)) {
    trailContainer.innerHTML = '';
    if (targetTextEl) targetTextEl.textContent = '';
    powerMeter.__bandKey = '';
    return;
  }
  if (!powerMeter.connected) currentPower = 0;

  // 1. 기본 설정값 로드
  const ftp = bcGaugeFtp(powerMeter) || 200; // 계기판 눈금 배율(Player와 동일한 프로필 FTP)
  const targetFtp = Number(powerMeter.userFTP) > 0 ? Number(powerMeter.userFTP) : ftp; // 목표 파워는 '오늘 적용 FTP'(목표값 조절 반영)
  const maxPower = ftp * 2; // 게이지 최대값 (FTP의 200%)
  
  // 2. 훈련 상태 확인
  const isTrainingRunning = window.bluetoothCoachState && window.bluetoothCoachState.trainingState === 'running';
  
  // 3. 목표 파워 및 랩파워 데이터 준비 (워크아웃 중일 때만 유효)
  let targetPower = 0;
  let segmentPower = 0;
  
  // [방어 로직 2] currentWorkout이 없어도 에러 없이 기본값 사용
  const hasWorkout = window.bluetoothCoachState && 
                     window.bluetoothCoachState.currentWorkout && 
                     window.bluetoothCoachState.currentWorkout.segments &&
                     Array.isArray(window.bluetoothCoachState.currentWorkout.segments) &&
                     window.bluetoothCoachState.currentWorkout.segments.length > 0;
  
  if (hasWorkout) {
    const segments = window.bluetoothCoachState.currentWorkout.segments;
    const currentSegmentIndex = window.bluetoothCoachState.currentSegmentIndex || 0;
    const currentSegment = segments[currentSegmentIndex] || segments[0]; 
    
    // 목표 파워 계산 (휴대폰 Coach와 같은 함수)
    targetPower = bluetoothCoachSegmentTargetPower(currentSegment, targetFtp);
    
    // 현재 랩파워 (Segment Average Power) 가져오기
    segmentPower = powerMeter.segmentPower || 0;
  } else {
    // [방어 로직] currentWorkout이 없으면 기본값 사용 (에러 없이 계속 진행)
    targetPower = 0;
    segmentPower = 0;
    // 로그는 너무 많이 출력되지 않도록 주석 처리 (필요시 활성화)
    // console.log(`[Bluetooth Coach] currentWorkout이 없어 기본값 사용 (트랙 ${powerMeter.id})`);
  }
  
  // 목표 파워 텍스트 업데이트
  if (targetTextEl) {
    if (isTrainingRunning && targetPower > 0) {
      targetTextEl.textContent = Math.round(targetPower);
      targetTextEl.setAttribute('fill', '#ff8c00'); // 주황색
    } else {
      targetTextEl.textContent = '';
    }
  }
  
  // 목표 각도 계산 (주황색 아크 표시용)
  let targetAngle = -90;
  if (maxPower > 0 && targetPower > 0) {
    const targetRatio = Math.min(Math.max(targetPower / maxPower, 0), 1);
    targetAngle = -90 + (targetRatio * 180);
  }
  
  // 파워미터 객체에 목표값 저장 (참조용)
  powerMeter.targetPower = targetPower;

  // 4. 그리기 함수 호출 (핵심 로직)
  drawBluetoothCoachPowerMeterTrail(
    trailContainer, 
    targetAngle, 
    targetPower, 
    currentPower, 
    segmentPower,
    maxPower,
    isTrainingRunning
  );
}

/**
 * 실시간 데이터가 없는(connected=false) 사용자 트랙의 목표 파워 띠 갱신 — 애니메이션 루프는 연결된
 * 트랙만 매 프레임 다시 그리므로, 세그먼트·FTP·랩파워·상태가 바뀐 경우에만 다시 그린다.
 */
function refreshBluetoothCoachIdleTargetBands() {
  const st = window.bluetoothCoachState;
  if (!st || !Array.isArray(st.powerMeters)) return;
  st.powerMeters.forEach(pm => {
    if (pm.connected) { pm.__bandKey = ''; return; }
    const key = [st.trainingState, st.currentSegmentIndex, pm.userId || pm.userName || '', pm.userFTP || 0, pm.__baseFTP || 0, Math.round(pm.segmentPower || 0)].join('|');
    if (pm.__bandKey === key) return;
    pm.__bandKey = key;
    try { updateBluetoothCoachPowerMeterTrail(pm.id, 0, -90, pm); } catch (e) {}
  });
}
if (typeof window !== 'undefined' && !window.__bluetoothCoachIdleBandTimer) {
  window.__bluetoothCoachIdleBandTimer = setInterval(function () {
    if (document.hidden) return;
    refreshBluetoothCoachIdleTargetBands();
  }, 500);
}

/**
 * 파워미터 바늘 궤적 그리기 (SVG) - Indoor Training의 drawPowerMeterTrail 참고
 * 1. 목표 파워 원둘레선: 진한 투명 주황색 (두께 = 작은 눈금 높이)
 * 2. 바늘 궤적선: 98.5% 달성률 기준 민트/주황 분기
 * 3. 동작 방식: 바늘 위치(Value)에 따라 즉시 생성/삭제 (잔상 없음)
 */
function drawBluetoothCoachPowerMeterTrail(container, targetAngle, targetPower, currentPower, segmentPower, maxPower, isTrainingRunning) {
  // [방어 로직 3] container가 없으면 에러 방지
  if (!container) {
    console.warn('[Bluetooth Coach] drawBluetoothCoachPowerMeterTrail: container가 없습니다.');
    return;
  }
  
  // [핵심] 매 프레임 초기화로 잔상 완벽 제거
  container.innerHTML = '';
  
  // [방어 로직 4] currentWorkout이 없어도 기본 눈금만 그리기 (에러 없이 계속 진행)
  // segments 데이터가 없어도 기본 UI는 유지됨
  
  const centerX = 0; 
  const centerY = 0;
  const radius = 80; 
  const innerRadius = radius - 10; // 70
  const tickLengthShort = 7;       // 작은 눈금 높이
  const tickLengthLong = 14; 
  const centerCircleRadius = 7; 
  
  const angleOffset = 270;
  const startAngleNeedle = -90; 

  // =========================================================
  // A. 목표 파워 궤적 (원둘레 호) - 주황색띠
  // - 색상: 진한 투명 주황색 (rgba 255, 165, 0, 0.6)
  // - 두께: 작은 눈금 높이 (7px)
  // =========================================================
  if (targetPower > 0) {
    const targetPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    
    const startAng = startAngleNeedle;
    const endAng = targetAngle;
    
    const startRad = ((startAng + angleOffset) * Math.PI) / 180;
    const endRad = ((endAng + angleOffset) * Math.PI) / 180;
    
    // 2026-10-10: 휴대폰 Coach·사용자 훈련 화면과 같은 목표 파워 띠 — 바깥 원(r=80)에 12px 띠,
    // 현재 세그먼트 랩 평균이 목표의 98.5% 이상이면 민트, 아니면 주황
    const arcRadius = radius;
    
    const startX = centerX + arcRadius * Math.cos(startRad);
    const startY = centerY + arcRadius * Math.sin(startRad);
    const endX = centerX + arcRadius * Math.cos(endRad);
    const endY = centerY + arcRadius * Math.sin(endRad);
    
    const largeArcFlag = Math.abs(endAng - startAng) > 180 ? 1 : 0;
    const sweepFlag = endAng > startAng ? 1 : 0;
    
    const pathData = `M ${startX} ${startY} A ${arcRadius} ${arcRadius} 0 ${largeArcFlag} ${sweepFlag} ${endX} ${endY}`;
    
    const targetAchieved = segmentPower > 0 && (segmentPower / targetPower) >= 0.985;
    targetPath.setAttribute('d', pathData);
    targetPath.setAttribute('fill', 'none');
    targetPath.setAttribute('stroke', targetAchieved ? 'rgba(0, 212, 170, 0.5)' : 'rgba(255, 140, 0, 0.5)');
    targetPath.setAttribute('stroke-width', 12);
    targetPath.setAttribute('stroke-linecap', 'round');
    
    container.appendChild(targetPath);
  }

  // =========================================================
  // B. 바늘 궤적선 (Radial Lines)
  // - 색상: 98.5% 기준 민트/주황 (단, 시작 전에는 무조건 민트)
  // - 로직: 현재 파워값까지만 루프를 돌아 자동 삭제 효과 구현
  // =========================================================
  
  // 기본 색상: 투명 주황색
  let trailColor = 'rgba(255, 165, 0, 0.4)'; 

  if (!isTrainingRunning) {
    // 1. 워크아웃 시작 전(Idle): 무조건 투명 민트색
    trailColor = 'rgba(0, 212, 170, 0.4)'; 
  } else if (targetPower > 0) {
    // 2. 훈련 중: 달성률 확인
    const achievementRatio = (segmentPower / targetPower) * 100;
    if (achievementRatio >= 98.5) {
      trailColor = 'rgba(0, 212, 170, 0.4)'; // 98.5% 이상: 투명 민트
    } else {
      trailColor = 'rgba(255, 165, 0, 0.4)'; // 98.5% 미만: 투명 주황
    }
  } else {
    // 3. 훈련 중이지만 목표가 없는 경우 (자유 주행): 민트색 (성공으로 간주)
    trailColor = 'rgba(0, 212, 170, 0.4)';
  }

  // 스케일 설정 (0 ~ 120)
  const maxScalePos = 120; 
  const tickInterval = 2.5; // 눈금 1/2 간격
  
  // 현재 파워를 스케일(0~120)로 변환
  let currentScalePos = 0;
  if (maxPower > 0) {
    currentScalePos = (currentPower / maxPower) * maxScalePos;
  }
  
  // [핵심 로직] 현재 파워 위치까지만 루프 실행
  // currentScalePos를 넘는 구간은 for문이 돌지 않으므로 자동으로 삭제됨
  const limitPos = Math.min(currentScalePos, maxScalePos);

  for (let pos = 0; pos <= limitPos; pos += tickInterval) {
    // 위치 -> 각도 변환
    const ratio = pos / maxScalePos;
    const needleAngle = -90 + (ratio * 180);
    
    // SVG 좌표계 변환
    const mathAngle = needleAngle + 270;
    const rad = (mathAngle * Math.PI) / 180;
    
    // 20단위마다 긴 눈금
    const isMajor = (Math.abs(pos % 20) < 0.01);
    const tickLen = isMajor ? tickLengthLong : tickLengthShort;
    
    const outerRadius = innerRadius + tickLen;
    const startR = centerCircleRadius + 2; 
    
    const x1 = centerX + startR * Math.cos(rad);
    const y1 = centerY + startR * Math.sin(rad);
    const x2 = centerX + outerRadius * Math.cos(rad);
    const y2 = centerY + outerRadius * Math.sin(rad);
    
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', x1);
    line.setAttribute('y1', y1);
    line.setAttribute('x2', x2);
    line.setAttribute('y2', y2);
    line.setAttribute('stroke', trailColor);
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-linecap', 'round');
    
    container.appendChild(line);
  }
}

/**
 * 파워계 데이터 초기화 (데이터가 없을 때)
 */
function resetPowerMeterData(trackId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(pm => pm.id === trackId);
  if (!powerMeter) return;
  
  powerMeter.currentPower = 0;
  powerMeter.heartRate = 0;
  powerMeter.cadence = 0;
  powerMeter.speed = 0;
  powerMeter.connected = false;
  powerMeter.userId = null;
  powerMeter.userName = null;
  powerMeter.screenId = null;
  powerMeter.screenName = null;
  powerMeter.userFTP = null;
  powerMeter.__baseFTP = null;
  powerMeter.__intensityAdj = 1;
  
  // UI 초기화
  const userNameEl = document.getElementById(`user-icon-${trackId}`);
  if (userNameEl) {
    userNameEl.style.display = 'none';
  }
  
  updatePowerMeterUI(trackId);
  
  // 연결 상태 표시 업데이트
  updateBluetoothCoachConnectionStatus(trackId);
}

/**
 * 파워계 눈금 업데이트 (FTP 변경 시) - Bluetooth Coach 전용
 */
function updateBluetoothCoachPowerMeterTicks(powerMeterId) {
  const powerMeter = window.bluetoothCoachState.powerMeters.find(p => p.id === powerMeterId);
  if (!powerMeter) return;
  
  const ticksEl = document.querySelector(`#power-meter-${powerMeterId} .speedometer-ticks`);
  const labelsEl = document.querySelector(`#power-meter-${powerMeterId} .speedometer-labels`);
  
  if (!ticksEl || !labelsEl) return;
  
  ticksEl.innerHTML = generateBluetoothCoachPowerMeterTicks(powerMeterId);
  labelsEl.innerHTML = generateBluetoothCoachPowerMeterLabels(powerMeterId);
  
  // 바늘이 항상 표시되도록 보장
  ensureNeedleVisible(powerMeterId);
  
  // 바늘 위치 복원
  const needleEl = document.getElementById(`needle-${powerMeterId}`);
  if (needleEl && typeof updatePowerMeterNeedle === 'function') {
    updatePowerMeterNeedle(powerMeterId, powerMeter.currentPower || 0);
  } else if (needleEl) {
    // updatePowerMeterNeedle이 없을 경우 직접 업데이트
    const gaugeMaxPower = bcGaugeFtp(powerMeter) ? bcGaugeFtp(powerMeter) * 1.5 : 300;
    const currentPower = powerMeter.currentPower || 0;
    const ratio = Math.min(Math.max(currentPower / gaugeMaxPower, 0), 1);
    const angle = -90 + (ratio * 180);
    needleEl.setAttribute('transform', `rotate(${angle} 0 0)`);
  }
}

/**
 * 훈련 상태 업데이트 (Firebase status 구독)
 */
/**
 * 같은 방의 다른 Coach 화면이 시작한 카운트다운을 이 화면에도 표시(5·4·3·2·1·Go!).
 * 이 화면이 직접 시작한 경우(로컬 카운트다운 모달 표시 중)와 휴대폰 Coach 화면(자체 오버레이)은 제외.
 */
function bluetoothCoachObserverCountdown(status) {
  var mine = Date.now() - (window.bluetoothCoachState._localCountdownAt || 0) < 12000;
  var phone = typeof window.isCoachMobilePhone === 'function' && window.isCoachMobilePhone() &&
    document.getElementById('bluetoothCoachMobileScreen') &&
    document.getElementById('bluetoothCoachMobileScreen').classList.contains('active');
  var el = document.getElementById('bluetoothCoachObserverCountdown');
  var n = status && status.state === 'countdown' ? Number(status.countdownRemainingSec) : NaN;
  if (mine || phone) {
    if (el) el.style.display = 'none';
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'bluetoothCoachObserverCountdown';
    el.style.cssText = 'position:fixed;inset:0;z-index:100000;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,0.72);pointer-events:none;';
    el.innerHTML = '<div id="bluetoothCoachObserverCountdownNum" style="font-size:200px;font-weight:900;color:#fff;text-shadow:0 0 30px rgba(0,212,170,0.6);line-height:1;"></div>';
    document.body.appendChild(el);
  }
  var num = document.getElementById('bluetoothCoachObserverCountdownNum');
  if (Number.isFinite(n) && n >= 0) {
    clearTimeout(window.bluetoothCoachState._observerCdHide);
    num.textContent = n > 0 ? String(n) : 'Go!';
    num.style.color = n > 0 ? '#fff' : '#00d4aa';
    el.style.display = 'flex';
    if (n === 0) window.bluetoothCoachState._observerCdHide = setTimeout(function () { el.style.display = 'none'; }, 1000);
  } else if (el.style.display === 'flex' && status && status.state === 'running' && num.textContent !== 'Go!') {
    num.textContent = 'Go!';
    num.style.color = '#00d4aa';
    window.bluetoothCoachState._observerCdHide = setTimeout(function () { el.style.display = 'none'; }, 1000);
  } else if (!(status && status.state === 'running')) {
    el.style.display = 'none';
  }
}

/**
 * 훈련 제어 잠금: 다른 PC·휴대폰 Coach 화면이 훈련을 시작했으면 이 화면의 시작/건너뛰기/종료 버튼을 막는다.
 * - 시작한 화면은 status 에 controllerId(탭 고유 ID, 새로고침해도 유지) + controllerAt(하트비트)을 기록
 * - 다른 화면은 하트비트가 바뀌는 것을 '수신 시각'으로 추적(기기 간 시계 차이 영향 없음)
 * - 컨트롤러가 사라지면(하트비트 정지) 일정 시간 뒤 자동 해제 — 영구 잠금 방지
 */
function getBluetoothCoachClientId() {
  const S = window.bluetoothCoachState;
  if (S._clientId) return S._clientId;
  let id = null;
  try { id = sessionStorage.getItem('stelvioCoachClientId'); } catch (e) {}
  if (!id) {
    id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    try { sessionStorage.setItem('stelvioCoachClientId', id); } catch (e) {}
  }
  S._clientId = id;
  return id;
}

function bluetoothCoachTrackController(status) {
  const S = window.bluetoothCoachState;
  const key = (status && status.controllerId ? status.controllerId : '') + '|' + (status && status.controllerAt ? status.controllerAt : '') + '|' + (status && status.state ? status.state : '');
  if (S._ctlKey !== key) {
    S._ctlKey = key;
    S._ctlSeenAt = Date.now();
  }
}

function bluetoothCoachIsControlledByOther() {
  const S = window.bluetoothCoachState;
  const st = S && S._lastStatus;
  if (!st) return false;
  const state = st.state;
  if (state !== 'countdown' && state !== 'running' && state !== 'paused') return false;
  if (!st.controllerId || st.controllerId === getBluetoothCoachClientId()) return false;
  if (S.startTime) return false; // 이 화면이 로컬 타이머를 구동 중 = 컨트롤러
  const limit = state === 'paused' ? 10 * 60 * 1000 : 30 * 1000;
  return (Date.now() - (S._ctlSeenAt || 0)) < limit;
}
window.bluetoothCoachIsControlledByOther = bluetoothCoachIsControlledByOther;

function bluetoothCoachControllerFields() {
  const S = window.bluetoothCoachState;
  const f = { controllerId: getBluetoothCoachClientId(), controllerAt: Date.now() };
  if (S.startTime && S._controlSeq) f.controlSeq = S._controlSeq; // 동시 인계 시 낮은 번호 화면이 곧바로 내려놓게
  return f;
}

/** 제어권 번호 — 시작·재개·인계 때마다 증가(기기 시계가 어긋나도 항상 직전 값보다 큼). 더 큰 번호를 본 화면은 타이머를 내려놓는다. */
function bluetoothCoachClaimControl() {
  const S = window.bluetoothCoachState;
  const last = Number(S._lastStatus && S._lastStatus.controlSeq) || 0;
  S._controlSeq = Math.max(Date.now(), last + 1, (S._controlSeq || 0) + 1);
  return S._controlSeq;
}

/** 다른 Coach 화면이 제어권을 가져갔으면 이 화면의 타이머를 멈추고 관찰자로 전환(두 화면이 동시에 기록하지 않게) */
function bluetoothCoachYieldIfSuperseded(status) {
  const S = window.bluetoothCoachState;
  if (!S.startTime || !(Number(status && status.controlSeq) > (S._controlSeq || 0))) return;
  clearTimeout(S._timerHandle);
  S.startTime = null;
  S.segmentStartTime = null;
  S.pausedTime = 0;
  if (S.segmentCountdownActive) stopBluetoothCoachSegmentCountdown();
}

/**
 * 인계 시 이어갈 위치 계산 — 마지막 기록 이후 흐른 시간(running 일 때만)을 더해 구간을 넘긴다.
 * shortcut: 공백은 이전 컨트롤러의 controllerAt(기기 시계) 기준이며 10분을 넘으면 더하지 않음. 기기 간 시계 오차가 문제되면 RTDB 서버 시각으로 교체.
 */
function bluetoothCoachResumePoint(status, segments, nowMs) {
  let gap = status.state === 'running' ? Math.floor((nowMs - Number(status.controllerAt)) / 1000) : 0;
  if (!(gap > 0 && gap <= 600)) gap = 0;
  const last = segments.length - 1;
  const durOf = (i) => Number(segments[i] && (segments[i].duration_sec || segments[i].duration)) || 0;
  let idx = Math.max(0, Math.min(last, Number(status.segmentIndex) || 0));
  const elapsed = Math.max(0, Number(status.elapsedTime) || 0);
  let seg = Number(status.segmentElapsedSec);
  if (!Number.isFinite(seg)) {
    seg = elapsed;
    for (let i = 0; i < idx; i++) seg -= durOf(i);
  }
  seg = Math.max(0, seg) + gap;
  while (idx < last && seg >= durOf(idx)) { seg -= durOf(idx); idx++; }
  return { segmentIndex: idx, segmentElapsed: Math.min(seg, durOf(idx)), elapsed: elapsed + gap };
}

function bluetoothCoachBlockedByOther() {
  if (!bluetoothCoachIsControlledByOther()) return false;
  if (typeof showToast === 'function') showToast('다른 Coach 화면에서 훈련을 진행 중입니다. 해당 화면에서 조작해주세요.', 'error');
  return true;
}

function updateTrainingStatus(status) {
  // 워크아웃이 선택되지 않았거나 시작되지 않았으면 상태를 'idle'로 강제 설정
  const currentWorkout = window.bluetoothCoachState && window.bluetoothCoachState.currentWorkout;
  const hasWorkout = currentWorkout && (
    (currentWorkout.segments && Array.isArray(currentWorkout.segments) && currentWorkout.segments.length > 0) ||
    (currentWorkout.id && currentWorkout.title)
  );
  const firebaseState = status.state || 'idle';
  
  // Firebase 상태가 'running'이어도 워크아웃이 없으면 'idle'로 설정
  if (firebaseState === 'running' && !hasWorkout) {
    console.log('[Bluetooth Coach] Firebase 상태가 running이지만 워크아웃이 선택되지 않아 idle로 설정', {
      hasCurrentWorkout: !!currentWorkout,
      hasSegments: !!(currentWorkout && currentWorkout.segments),
      segmentsLength: currentWorkout && currentWorkout.segments ? currentWorkout.segments.length : 0
    });
    window.bluetoothCoachState.trainingState = 'idle';
  } else {
    window.bluetoothCoachState.trainingState = firebaseState;
  }
  
  bluetoothCoachObserverCountdown(status);

  const prevStateForGraph = window.bluetoothCoachState._lastSyncedState;
  window.bluetoothCoachState._lastSyncedState = window.bluetoothCoachState.trainingState;
  const prevSegmentIndex = window.bluetoothCoachState.currentSegmentIndex || 0;
  window.bluetoothCoachState.currentSegmentIndex = status.segmentIndex !== undefined ? status.segmentIndex : 0;
  /* 다른 Coach 화면이 진행 중일 때도 그래프 진행 위치를 따라가게 */
  if (hasWorkout && (prevSegmentIndex !== window.bluetoothCoachState.currentSegmentIndex || prevStateForGraph !== window.bluetoothCoachState.trainingState)) {
    try { updateWorkoutSegmentGraph(); } catch (eG) {}
  }
  
  // 세그먼트 인덱스가 변경되었거나 경과시간이 업데이트되면 세그먼트 정보도 업데이트
  const segmentIndexChanged = prevSegmentIndex !== window.bluetoothCoachState.currentSegmentIndex;
  
  // 2026-11-19: 관찰자(휴대폰 Coach 등) 보간 시계 — 수신 지터와 무관하게 1초씩 진행
  try { if (window.StelvioLiveClock && !window.bluetoothCoachState.startTime) { (window.__coachObsClock = window.__coachObsClock || new window.StelvioLiveClock()).feed({ state: firebaseState, elapsedTime: status.elapsedTime, segmentIndex: status.segmentIndex, segmentElapsedSec: status.segmentElapsedSec }); } } catch (eC) {}
  // 보간 시계가 구동 중이면 표시값은 시계(100ms 렌더러)가 단독으로 쓴다 — 수신값을 그대로 덮어쓰면 20,19,20,18 처럼 되돌아간다(2026-12-17)
  const obsSmooth = !window.bluetoothCoachState.startTime && firebaseState === 'running' && !!(window.__coachObsClock && window.__coachObsClock.ready() && window.__coachObsClock.segElapsed() != null);
  // 경과시간 업데이트 (워크아웃이 있을 때만)
  if (status.elapsedTime !== undefined && hasWorkout) {
    if (!obsSmooth) window.bluetoothCoachState.totalElapsedTime = status.elapsedTime || 0;
    updateScoreboard();
  } else if (!hasWorkout) {
    // 워크아웃이 없으면 경과시간 초기화
    window.bluetoothCoachState.totalElapsedTime = 0;
    updateScoreboard();
  } else if (segmentIndexChanged) {
    // 세그먼트 인덱스만 변경된 경우에도 세그먼트 정보 업데이트
    updateCurrentSegmentInfo();
  }
  
  // 다른 Coach 화면이 진행 중인 훈련을 보는 경우(이 화면은 타이머 미구동): 상태의 구간 내 경과로 랩카운트다운 계산
  const isObserver = !window.bluetoothCoachState.startTime;
  if (isObserver && !obsSmooth && hasWorkout && currentWorkout.segments && (firebaseState === 'running' || firebaseState === 'paused')) {
    const seg = currentWorkout.segments[window.bluetoothCoachState.currentSegmentIndex || 0];
    if (seg) {
      const dur = Number(seg.duration_sec || seg.duration || 0) || 0;
      let segEl = Number(status.segmentElapsedSec);
      if (!Number.isFinite(segEl)) {
        // 이전 버전 컨트롤러(구간 내 경과 미기록): 누적 시작 시각으로 추정
        let cum = 0;
        for (let i = 0; i < (window.bluetoothCoachState.currentSegmentIndex || 0); i++) {
          const sgi = currentWorkout.segments[i];
          cum += Number(sgi && (sgi.duration_sec || sgi.duration)) || 0;
        }
        segEl = Math.max(0, (Number(status.elapsedTime) || 0) - cum);
      }
      window.bluetoothCoachState.segmentElapsedTime = segEl;
      const remain = Math.max(0, dur - segEl);
      const lapEl = document.getElementById('bluetoothCoachLapCountdown');
      if (lapEl) lapEl.textContent = `${String(Math.floor(remain / 60)).padStart(2, '0')}:${String(Math.floor(remain % 60)).padStart(2, '0')}`;
    }
  }

  // 랩카운트다운 업데이트 (워크아웃이 있을 때만)
  if (status.lapCountdown !== undefined && hasWorkout && !obsSmooth) {
    const countdownEl = document.getElementById('bluetoothCoachLapCountdown');
    if (countdownEl) {
      const minutes = Math.floor(status.lapCountdown / 60);
      const seconds = Math.floor(status.lapCountdown % 60);
      countdownEl.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
  } else if (!hasWorkout) {
    // 워크아웃이 없으면 카운트다운 초기화
    const countdownEl = document.getElementById('bluetoothCoachLapCountdown');
    if (countdownEl) {
      countdownEl.textContent = '00:00';
    }
  }
  
  // 모든 세그먼트 완료 감지 및 Firebase status 업데이트 (Bluetooth Coach 전용)
  if (hasWorkout && firebaseState === 'running' && currentWorkout.segments) {
    const totalSegments = currentWorkout.segments.length;
    const currentSegmentIdx = window.bluetoothCoachState.currentSegmentIndex || 0;
    const lastSegmentIndex = totalSegments > 0 ? totalSegments - 1 : -1;
    
    // 모든 세그먼트가 완료되었는지 확인
    // 1. 현재 세그먼트 인덱스가 마지막 세그먼트를 넘었거나
    // 2. 마지막 세그먼트이고 남은 시간이 0 이하인 경우
    const isAllSegmentsComplete = currentSegmentIdx > lastSegmentIndex || 
                                   (currentSegmentIdx === lastSegmentIndex && 
                                    status.segmentRemainingSec !== undefined && 
                                    status.segmentRemainingSec !== null && 
                                    status.segmentRemainingSec <= 0);
    
    if (isAllSegmentsComplete && window.bluetoothCoachState.trainingState === 'running') {
      console.log('[Bluetooth Coach] 모든 세그먼트 완료 감지 - Firebase status 업데이트', {
        currentSegmentIdx,
        lastSegmentIndex,
        totalSegments,
        segmentRemainingSec: status.segmentRemainingSec
      });
      const sessionId = getBluetoothCoachSessionId();
      if (sessionId && typeof db !== 'undefined') {
        bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
          state: 'finished',
          completionMessage: '모든 세그먼트 훈련이 완료되었습니다.',
          completedAt: Date.now()
        }).then(() => {
          console.log('[Bluetooth Coach] Firebase status 업데이트 완료: finished');
          // 로컬 상태도 업데이트
          window.bluetoothCoachState.trainingState = 'finished';
          releaseBluetoothCoachWakeLock();
        }).catch((error) => {
          console.error('[Bluetooth Coach] Firebase status 업데이트 실패:', error);
        });
      }
    }
  }
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
}

/**
 * 전광판 업데이트
 */
/** 경과시간 옆에 전체 워크아웃 시간 중 남은 시간 표시 — "00:20:00 / 01:00:00" 형식(경과 / 남은), 워크아웃이 없으면 숨김 */
function updateCoachRemainTime() {
  const el = document.getElementById('bluetoothCoachRemainTime');
  if (!el) return;
  const w = window.bluetoothCoachState && window.bluetoothCoachState.currentWorkout;
  let total = w ? Number(w.total_seconds || w.totalSeconds) || 0 : 0;
  if (w && Array.isArray(w.segments)) {
    const sum = w.segments.reduce((a, g) => a + (Number(g && (g.duration_sec != null ? g.duration_sec : g.duration)) || 0), 0);
    if (sum > 0) total = sum;
  }
  if (!(total > 0)) { el.textContent = ''; return; }
  const elapsed = Math.max(0, window.bluetoothCoachState.totalElapsedTime || 0);
  const rem = Math.max(0, Math.round(total - elapsed));
  const f = (n) => String(Math.floor(n / 3600)).padStart(2, '0') + ':' + String(Math.floor((n % 3600) / 60)).padStart(2, '0') + ':' + String(Math.floor(n % 60)).padStart(2, '0');
  el.textContent = '/ ' + f(rem);
}

function updateScoreboard() {
  const elapsedEl = document.getElementById('bluetoothCoachElapsedTime');
  if (elapsedEl) {
    const elapsed = Math.max(0, window.bluetoothCoachState.totalElapsedTime || 0);
    const hours = Math.floor(elapsed / 3600);
    const minutes = Math.floor((elapsed % 3600) / 60);
    const seconds = Math.floor(elapsed % 60);
    elapsedEl.textContent = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  
  try { updateCoachRemainTime(); } catch (e) {}
  // 현재 세그먼트 정보 업데이트
  updateCurrentSegmentInfo();
  updateBluetoothCoachSegmentInfoBar();
}

/**
 * 현재 세그먼트 정보 업데이트 (제목 라인 중앙에 표시)
 */
function updateCurrentSegmentInfo() {
  try { updateCoachRemainTime(); } catch (e) {}
  const segmentInfoEl = document.getElementById('bluetoothCoachCurrentSegmentInfo');
  if (!segmentInfoEl) return;
  
  const currentWorkout = window.bluetoothCoachState.currentWorkout;
  const currentSegmentIndex = window.bluetoothCoachState.currentSegmentIndex || 0;
  
  // 워크아웃이 없거나 세그먼트가 없으면 숨김
  if (!currentWorkout || !currentWorkout.segments || currentWorkout.segments.length === 0) {
    segmentInfoEl.textContent = '';
    segmentInfoEl.style.display = 'none';
    return;
  }
  
  const currentSegment = currentWorkout.segments[currentSegmentIndex];
  if (!currentSegment) {
    segmentInfoEl.textContent = '';
    segmentInfoEl.style.display = 'none';
    return;
  }
  
  // 세그먼트 label 가져오기
  const segmentLabel = currentSegment.label || currentSegment.segment_type || '세그먼트';
  
  // 세그먼트 duration 계산 (분 단위)
  let durationSec = 0;
  if (typeof currentSegment.duration_sec === 'number') {
    durationSec = Math.max(0, Math.floor(currentSegment.duration_sec));
  } else if (typeof currentSegment.duration === 'number') {
    durationSec = Math.max(0, Math.floor(currentSegment.duration));
  }
  const durationMinutes = Math.floor(durationSec / 60);
  const durationText = durationMinutes > 0 ? `(${durationMinutes}분)` : '';
  
  // target_type과 target_value에 따라 표시 형식 결정
  const targetType = currentSegment.target_type || 'ftp_pct';
  const targetValue = currentSegment.target_value || currentSegment.target || '100';
  
  let segmentInfoText = '';
  
  if (targetType === 'ftp_pct') {
    // ftp_pct: label "FTP" target_value % (10분)
    // 예: "Main FTP 80% (10분)"
    const ftpPercent = typeof targetValue === 'number' ? targetValue : 
                       (typeof targetValue === 'string' ? parseFloat(targetValue.replace('%', '').trim()) : 100);
    segmentInfoText = `${segmentLabel} FTP ${Math.round(ftpPercent)}% ${durationText}`;
  } else if (targetType === 'cadence_rpm') {
    // cadence_rpm: label "RPM " target_value (10분)
    // 예: "Main RPM 95 (10분)"
    const rpm = typeof targetValue === 'number' ? targetValue : 
                (typeof targetValue === 'string' ? parseFloat(targetValue.trim()) : 0);
    segmentInfoText = `${segmentLabel} RPM ${Math.round(rpm)} ${durationText}`;
  } else if (targetType === 'dual') {
    // dual: label "FTP" target_value1 %, "RPM" target_value2 (10분)
    // dual target_value: "target_value1~target_value2" 또는 "target_value1/target_value2" 형식
    let ftpPercent = 100;
    let rpm = 0;
    const dualDelimLabel = (typeof targetValue === 'string' && (targetValue.includes('~') || targetValue.includes('/'))) ? (targetValue.includes('~') ? '~' : '/') : null;
    if (dualDelimLabel && typeof targetValue === 'string') {
      const parts = targetValue.split(dualDelimLabel).map(s => s.trim());
      ftpPercent = parseFloat(parts[0].replace('%', '').trim()) || 100;
      rpm = parseFloat(parts[1].trim()) || 0;
    } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
      // 배열 형식 [100, 120]
      ftpPercent = parseFloat(targetValue[0]) || 100;
      rpm = parseFloat(targetValue[1]) || 0;
    } else {
      // 단일 값인 경우 (기본값)
      ftpPercent = parseFloat(targetValue) || 100;
    }
    
    segmentInfoText = `${segmentLabel} FTP ${Math.round(ftpPercent)}%, RPM ${Math.round(rpm)} ${durationText}`;
  } else {
    // 기본 형식: "세그먼트 이름 (10분)"
    segmentInfoText = `${segmentLabel} ${durationText}`;
  }
  
  // 폰트 사이즈 설정 (제목 폰트 사이즈의 70% = 36px * 0.7 = 25.2px)
  segmentInfoEl.style.fontSize = '25.2px';
  segmentInfoText = segmentInfoText.trim();
  // 현재 >> 다음 세그먼트 (예: "WU FTP 60% (5분) >> 인터벌 FTP 110% (2분)") — 마지막 세그먼트면 현재만 표시
  const nextSegment = currentWorkout.segments[currentSegmentIndex + 1];
  if (nextSegment && typeof window.stelvioSegmentLineText === 'function') {
    const nextText = window.stelvioSegmentLineText(nextSegment);
    if (nextText) segmentInfoText += ' >> ' + nextText;
  }
  // 두 세그먼트가 한 줄에 들어가도록 좌측 방 이름·우측 버튼과 겹치지 않는 폭으로 제한
  segmentInfoEl.style.maxWidth = '58vw';
  segmentInfoEl.style.overflow = 'hidden';
  segmentInfoEl.style.textOverflow = 'ellipsis';
  segmentInfoEl.textContent = segmentInfoText;
  segmentInfoEl.style.display = 'block';
  
  // 디버깅 로그
  console.log('[Bluetooth Coach] 세그먼트 정보 업데이트:', {
    label: segmentLabel,
    targetType: targetType,
    targetValue: targetValue,
    durationText: durationText,
    result: segmentInfoText
  });
}

/**
 * 워크아웃 세그먼트 그래프 표시 (Indoor Training의 displayWorkoutSegmentGraph 로직을 Bluetooth Coach용으로 수정)
 * @param {Object} workout - 워크아웃 객체
 * @param {number} currentSegmentIndex - 현재 세그먼트 인덱스 (-1이면 선택 안됨)
 */
function updateWorkoutSegmentGraphForBluetoothCoach(workout, currentSegmentIndex = -1) {
  const container = document.getElementById('bluetoothCoachSegmentGraphContainer');
  if (!container) {
    console.warn('[Bluetooth Coach] 세그먼트 그래프 컨테이너를 찾을 수 없습니다.');
    return;
  }
  
  // 세그먼트가 있는 경우에만 표시 (workout이 null이거나 segments가 없으면 숨김)
  if (!workout) {
    console.warn('[Bluetooth Coach] 워크아웃이 없어서 세그먼트 그래프를 숨깁니다.');
    container.style.display = 'none';
    return;
  }
  
  if (!workout.segments || workout.segments.length === 0) {
    console.warn('[Bluetooth Coach] 세그먼트가 없어서 세그먼트 그래프를 숨깁니다.');
    container.style.display = 'none';
    return;
  }
  
  // 세그먼트가 있으면 표시 (레이아웃 계산을 위해 먼저 표시)
  container.style.display = 'flex';
  container.style.alignItems = 'center';
  container.style.justifyContent = 'center';
  container.style.visibility = 'visible';
  container.style.opacity = '1';
  
  // 세그먼트 그래프 그리기 (레이아웃 완료 대기 후 실행)
  function drawBluetoothCoachSegmentGraph() {
    const w = window.bluetoothCoachState?.currentWorkout;
    const idx = window.bluetoothCoachState?.currentSegmentIndex ?? -1;
    if (!w?.segments?.length) return;
    
    const canvas = document.getElementById('bluetoothCoachSegmentGraphCanvas');
    if (!canvas) return;
    
    const scoreboardContainer = container.closest('.scoreboard-display');
    if (!scoreboardContainer) return;
    
    if (!scoreboardContainer.dataset.initialHeight) {
      const originalDisplay = container.style.display;
      container.style.display = 'none';
      const initialRect = scoreboardContainer.getBoundingClientRect();
      scoreboardContainer.dataset.initialHeight = initialRect.height.toString();
      container.style.display = originalDisplay;
    }
    
    const scoreboardRect = scoreboardContainer.getBoundingClientRect();
    let scoreboardWidth = scoreboardRect.width;
    let scoreboardHeight = parseFloat(scoreboardContainer.dataset.initialHeight) || scoreboardRect.height;
    
    // 레이아웃 미완료 시 폴백 (화면 전환 직후 0으로 나올 수 있음) - 그래프 로딩 보장
    if (scoreboardWidth <= 0 || !scoreboardWidth) scoreboardWidth = Math.max(300, window.innerWidth * 0.35);
    if (scoreboardHeight <= 0 || !scoreboardHeight) scoreboardHeight = Math.max(120, (window.innerHeight || 400) * 0.15);
    
    const targetWidthRatio = 1 / 3;
    const marginFromRight = 20;
    const calculatedMaxWidth = scoreboardWidth * targetWidthRatio - marginFromRight;
    const maxWidth = Math.max(250, calculatedMaxWidth);
    
    const marginFromTop = 10;
    const marginFromBottom = 10;
    const availableHeight = scoreboardHeight - marginFromTop - marginFromBottom;
    const maxHeight = Math.max(120, Math.min(availableHeight, scoreboardHeight - 20));
    
    // 컨테이너 크기 설정 (전광판 높이를 절대 넘지 않도록)
    container.style.width = `${maxWidth}px`;
    container.style.maxWidth = `${maxWidth}px`;
    container.style.height = `${maxHeight}px`;
    container.style.maxHeight = `${maxHeight}px`;
    container.style.overflow = 'hidden'; // 넘치는 내용 숨김
    container.style.flexShrink = '0'; // 축소 방지
    container.style.flexGrow = '0'; // 확장 방지
    container.style.alignSelf = 'stretch'; // 전광판 높이에 맞춤
    
    // 내부 그래프 컨테이너도 높이 제한
    const graphContainer = container.querySelector('.scoreboard-segment-graph-container');
    if (graphContainer) {
      graphContainer.style.height = `${maxHeight}px`;
      graphContainer.style.maxHeight = `${maxHeight}px`;
      graphContainer.style.overflow = 'hidden';
      graphContainer.style.flexShrink = '0'; // 축소 방지
    }
    
    // 세그먼트 그래프를 전광판 크기에 맞춰 그리기 (현재 세그먼트 인덱스 전달)
    // drawSegmentGraphForScoreboard 함수는 window.indoorTrainingState를 참조하므로
    // Bluetooth Coach용으로 별도 함수를 만들거나, drawSegmentGraph를 사용
    if (typeof drawSegmentGraphForScoreboard === 'function') {
      const originalIndoorState = window.indoorTrainingState;
      window.indoorTrainingState = window.bluetoothCoachState;
      
      try {
        drawSegmentGraphForScoreboard(w.segments, idx, 'bluetoothCoachSegmentGraphCanvas', maxWidth, maxHeight);
        window.__bluetoothCoachGraphDims = { maxWidth: maxWidth, maxHeight: maxHeight }; // 펄스 재그리기용
      } finally {
        // 원래 상태 복원 (Indoor Training에 영향 없도록)
        if (originalIndoorState !== undefined) {
          window.indoorTrainingState = originalIndoorState;
        } else {
          delete window.indoorTrainingState;
        }
      }
    } else if (typeof drawSegmentGraph === 'function') {
      const elapsedTime = window.bluetoothCoachState.totalElapsedTime || 0;
      drawSegmentGraph(w.segments, idx, 'bluetoothCoachSegmentGraphCanvas', elapsedTime);
      
      // Canvas 크기를 전광판에 맞게 조정
      canvas.style.maxWidth = `${maxWidth}px`;
      canvas.style.maxHeight = `${maxHeight}px`;
      canvas.style.width = '100%';
      canvas.style.height = 'auto';
    } else {
      console.warn('[Bluetooth Coach] drawSegmentGraph 함수를 찾을 수 없습니다.');
    }
  }
  
  // 레이아웃 완료 대기 후 그리기 (화면 전환 직후 0 크기 방지) - 그래프 로딩 보장
  requestAnimationFrame(() => {
    drawBluetoothCoachSegmentGraph();
    setTimeout(drawBluetoothCoachSegmentGraph, 100);
    setTimeout(drawBluetoothCoachSegmentGraph, 250);
    setTimeout(drawBluetoothCoachSegmentGraph, 500);
    setTimeout(drawBluetoothCoachSegmentGraph, 800);
  });
  
  // 전역에 그리기 함수 저장 (ResizeObserver에서 호출)
  window._bluetoothCoachDrawSegmentGraph = drawBluetoothCoachSegmentGraph;
  
  // ResizeObserver: 컨테이너 크기 변경 시 재그리기
  if (!window.bluetoothCoachSegmentGraphResizeObserver) {
    window.bluetoothCoachSegmentGraphResizeObserver = new ResizeObserver(() => {
      if (typeof window._bluetoothCoachDrawSegmentGraph === 'function') {
        window._bluetoothCoachDrawSegmentGraph();
      }
    });
  }
  const roTarget = container.closest('.scoreboard-display');
  if (roTarget) {
    try { window.bluetoothCoachSegmentGraphResizeObserver.unobserve(roTarget); } catch (_) {}
    window.bluetoothCoachSegmentGraphResizeObserver.observe(roTarget);
  }
}

/**
 * 화면 꺼짐 방지 활성화 (Screen Wake Lock API)
 * 훈련 시작 시 적용, 통화/문자/SNS 복귀 시 visibilitychange에서 재적용
 */
async function activateBluetoothCoachWakeLock() {
  if (!window.bluetoothCoachState) return;
  try {
    if (typeof window.StelvioWakeLock !== 'undefined' && window.StelvioWakeLock.refresh) {
      await window.StelvioWakeLock.refresh();
    }
  } catch (e0) {
    console.warn('[Bluetooth Coach WakeLock] StelvioWakeLock.refresh:', e0);
  }
  if (!('wakeLock' in navigator)) {
    console.warn('[Bluetooth Coach WakeLock] Wake Lock API 미지원 (네이티브·무음영상 경로는 StelvioWakeLock)');
    return;
  }
  try {
    if (window.bluetoothCoachState.wakeLock) {
      try {
        await window.bluetoothCoachState.wakeLock.release();
      } catch (relErr) {}
      window.bluetoothCoachState.wakeLock = null;
    }
    window.bluetoothCoachState.wakeLock = await navigator.wakeLock.request('screen');
    console.log('[Bluetooth Coach WakeLock] 화면 꺼짐 방지 활성화');
    window.bluetoothCoachState.wakeLock.addEventListener('release', () => {
      console.log('[Bluetooth Coach WakeLock] 시스템에 의해 해제됨');
      window.bluetoothCoachState.wakeLock = null;
      if (
        document.visibilityState === 'visible' &&
        window.bluetoothCoachState &&
        window.bluetoothCoachState.trainingState === 'running'
      ) {
        setTimeout(function () {
          activateBluetoothCoachWakeLock();
        }, 150);
      }
    });
  } catch (err) {
    console.warn('[Bluetooth Coach WakeLock] 활성화 실패:', err);
    window.bluetoothCoachState.wakeLock = null;
  }
}

/**
 * 화면 꺼짐 방지 해제
 */
async function releaseBluetoothCoachWakeLock() {
  try {
    if (window.bluetoothCoachState.wakeLock) {
      await window.bluetoothCoachState.wakeLock.release();
      console.log('[Bluetooth Coach WakeLock] 화면 꺼짐 방지 해제');
    }
  } catch (err) {
    console.warn('[Bluetooth Coach WakeLock] 해제 실패:', err);
  } finally {
    window.bluetoothCoachState.wakeLock = null;
  }
}

/**
 * visibilitychange: 앱 복귀 시 (통화/문자/SNS 확인 후) 화면 꺼짐 방지 재적용
 * 웹 화면에서 반드시 적용되어야 하는 기능 - Screen Wake Lock API 사용
 */
function setupBluetoothCoachWakeLockVisibilityListener() {
  if (window._bluetoothCoachWakeLockVisibilitySetup) return;
  window._bluetoothCoachWakeLockVisibilitySetup = true;
  
  function reapplyWakeLockIfNeeded() {
    if (document.visibilityState !== 'visible') return;
    const screenEl = document.getElementById('bluetoothTrainingCoachScreen');
    if (!screenEl || window.getComputedStyle(screenEl).display === 'none') return;
    if (window.bluetoothCoachState && window.bluetoothCoachState.trainingState === 'running') {
      if (typeof window.StelvioWakeLock !== 'undefined' && window.StelvioWakeLock.refresh) {
        Promise.resolve(window.StelvioWakeLock.refresh()).catch(function () {});
      }
      setTimeout(function () {
        activateBluetoothCoachWakeLock();
      }, 80);
      setTimeout(function () {
        activateBluetoothCoachWakeLock();
      }, 450);
    }
  }
  
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // 백그라운드 전환 시 참조 정리 (브라우저가 자동 해제하므로 재요청 준비)
      if (window.bluetoothCoachState?.wakeLock) {
        window.bluetoothCoachState.wakeLock = null;
      }
    } else if (document.visibilityState === 'visible') {
      // 복귀 시 약간의 지연 후 재적용 (브라우저 준비 대기)
      setTimeout(reapplyWakeLockIfNeeded, 100);
      setTimeout(reapplyWakeLockIfNeeded, 500);
    }
  });
  
  // focus 이벤트 백업 (일부 환경에서 visibilitychange 미동작 대비)
  window.addEventListener('focus', reapplyWakeLockIfNeeded);
}

/**
 * 워크아웃 세그먼트 그래프 업데이트 (기존 함수 호출용 래퍼)
 */
function updateWorkoutSegmentGraph() {
  const workout = window.bluetoothCoachState.currentWorkout;
  const currentSegmentIndex = window.bluetoothCoachState.currentSegmentIndex || -1;
  
  if (workout) {
    updateWorkoutSegmentGraphForBluetoothCoach(workout, currentSegmentIndex);
  }
}

/**
 * 컨트롤 버튼 이벤트 설정
 */
function setupControlButtons() {
  console.log('🎮 [진단] setupControlButtons 함수 호출됨');
  
  // 워크아웃 선택 버튼은 이미 HTML에서 onclick으로 연결됨
  
  // 건너뛰기 버튼
  const skipBtn = document.getElementById('btnSkipSegmentBluetoothCoach');
  if (skipBtn) {
    // 기존 이벤트 리스너 제거 후 추가 (중복 방지)
    skipBtn.replaceWith(skipBtn.cloneNode(true));
    const newSkipBtn = document.getElementById('btnSkipSegmentBluetoothCoach');
    if (newSkipBtn) {
      newSkipBtn.addEventListener('click', () => {
        console.log('🎮 [진단] 건너뛰기 버튼 클릭됨');
        if (typeof skipCurrentBluetoothCoachSegmentTraining === 'function') {
          skipCurrentBluetoothCoachSegmentTraining();
        } else {
          console.error('🎮 [진단/Error] skipCurrentBluetoothCoachSegmentTraining 함수가 없습니다!');
        }
      });
      console.log('🎮 [진단] 건너뛰기 버튼 이벤트 연결 완료');
    }
  } else {
    console.warn('🎮 [진단] btnSkipSegmentBluetoothCoach 버튼을 찾을 수 없습니다.');
  }
  
  // 일시정지/재생 버튼 (시작 버튼)
  const togglePauseBtn = document.getElementById('btnTogglePauseBluetoothCoach');
  if (togglePauseBtn) {
    // 기존 이벤트 리스너 제거 후 추가 (중복 방지)
    togglePauseBtn.replaceWith(togglePauseBtn.cloneNode(true));
    const newToggleBtn = document.getElementById('btnTogglePauseBluetoothCoach');
    if (newToggleBtn) {
      newToggleBtn.addEventListener('click', () => {
        console.log('🎮 [진단] 시작/일시정지 버튼 클릭됨');
        if (typeof toggleStartPauseBluetoothCoachTraining === 'function') {
          toggleStartPauseBluetoothCoachTraining();
        } else {
          console.error('🎮 [진단/Error] toggleStartPauseBluetoothCoachTraining 함수가 없습니다!');
        }
      });
      console.log('🎮 [진단] 시작/일시정지 버튼 이벤트 연결 완료');
    }
  } else {
    console.error('🎮 [진단/Error] btnTogglePauseBluetoothCoach 버튼을 찾을 수 없습니다!');
  }
  
  // 종료 버튼
  const stopBtn = document.getElementById('btnStopTrainingBluetoothCoach');
  if (stopBtn) {
    // 기존 이벤트 리스너 제거 후 추가 (중복 방지)
    stopBtn.replaceWith(stopBtn.cloneNode(true));
    const newStopBtn = document.getElementById('btnStopTrainingBluetoothCoach');
    if (newStopBtn) {
      newStopBtn.addEventListener('click', () => {
        console.log('🎮 [진단] 종료 버튼 클릭됨');
        if (typeof stopBluetoothCoachTraining === 'function') {
          stopBluetoothCoachTraining();
        } else {
          console.error('🎮 [진단/Error] stopBluetoothCoachTraining 함수가 없습니다!');
        }
      });
      console.log('🎮 [진단] 종료 버튼 이벤트 연결 완료');
    }
  } else {
    console.warn('🎮 [진단] btnStopTrainingBluetoothCoach 버튼을 찾을 수 없습니다.');
  }
  
  console.log('🎮 [진단] setupControlButtons 완료');
}

/**
 * Firebase에서 트랙 구성 업데이트
 */
window.updateBluetoothCoachTracksFromFirebase = async function updateBluetoothCoachTracksFromFirebase() {
  const config = await getTrackConfigFromFirebase();
  const newMaxTracks = config.maxTracks || 10;
  
  if (newMaxTracks !== window.bluetoothCoachState.maxTrackCount) {
    window.bluetoothCoachState.maxTrackCount = newMaxTracks;
    createBluetoothCoachPowerMeterGrid();
    setupFirebaseSubscriptions().catch(function (e) {
      console.warn('[Bluetooth Coach] setupFirebaseSubscriptions:', e);
    });
    
    if (typeof showToast === 'function') {
      showToast(`${newMaxTracks}개 트랙으로 업데이트되었습니다.`);
    }
  }
  /* 트랙 구성 변경 없을 때 토스트 생략 (초기 진입 시 혼동 방지) */
};

/**
 * 트랙 개수 설정 (지정한 개수로 트랙 유지)
 */
window.addTracksToBluetoothCoach = async function addTracksToBluetoothCoach() {
  const inputEl = document.getElementById('addTrackCountInput');
  if (!inputEl) {
    console.error('[Bluetooth Coach] 트랙 개수 입력 필드를 찾을 수 없습니다.');
    return;
  }
  
  const targetTrackCount = parseInt(inputEl.value, 10);
  if (isNaN(targetTrackCount) || targetTrackCount < 1 || targetTrackCount > 50) {
    if (typeof showToast === 'function') {
      showToast('1~50 사이의 숫자를 입력해주세요.', 'error');
    }
    return;
  }
  
  const sessionId = getBluetoothCoachSessionId();
  if (!sessionId || typeof db === 'undefined') {
    if (typeof showToast === 'function') {
      showToast('세션 정보를 찾을 수 없습니다.', 'error');
    }
    return;
  }

  var authed = await waitForFirebaseAuthForRealtimeDb(12000);
  if (!authed) {
    if (typeof showToast === 'function') {
      showToast('로그인 후 트랙 설정을 변경할 수 있습니다.', 'error');
    }
    return;
  }
  
  try {
    // 현재 트랙 개수 가져오기
    const currentMaxTracks = window.bluetoothCoachState.maxTrackCount || 10;
    
    // 목표 트랙 개수와 현재 트랙 개수 비교
    if (targetTrackCount === currentMaxTracks) {
      if (typeof showToast === 'function') {
        showToast(`이미 ${currentMaxTracks}개 트랙이 설정되어 있습니다.`, 'info');
      }
      return;
    }
    
    // Firebase devices DB에 track 값 저장 (지정한 개수로 설정)
    await bluetoothCoachRtdbUpdate(`sessions/${sessionId}/devices`, {
      track: targetTrackCount
    });
    
    const changeType = targetTrackCount > currentMaxTracks ? '추가' : '삭제';
    const changeCount = Math.abs(targetTrackCount - currentMaxTracks);
    console.log(`[Bluetooth Coach] 트랙 개수 설정: ${currentMaxTracks} → ${targetTrackCount} (${changeCount}개 ${changeType})`);
    
    // 로컬 상태 업데이트
    window.bluetoothCoachState.maxTrackCount = targetTrackCount;
    
    // 트랙 그리드 완전히 재생성 (지정한 개수만큼만 생성)
    if (typeof createBluetoothCoachPowerMeterGrid === 'function') {
      createBluetoothCoachPowerMeterGrid();
    } else {
      // 폴백: 직접 그리드 재생성
      const gridEl = document.getElementById('bluetoothCoachPowerMeterGrid');
      if (gridEl) {
        gridEl.innerHTML = '';
        window.bluetoothCoachState.powerMeters = [];
        
        for (let i = 1; i <= targetTrackCount; i++) {
          const powerMeter = new PowerMeterData(i, `트랙${i}`);
          window.bluetoothCoachState.powerMeters.push(powerMeter);
          
          const element = createPowerMeterElement(powerMeter);
          if (element) {
            gridEl.appendChild(element);
          }
        }
        
        // 모든 트랙의 눈금 초기화
        for (let i = 1; i <= targetTrackCount; i++) {
          generateBluetoothCoachPowerMeterTicks(i);
          generateBluetoothCoachPowerMeterLabels(i);
          updatePowerMeterNeedle(i, 0);
        }
      }
    }
    
    // Firebase 구독 업데이트 (새 트랙 개수에 맞춰)
    if (typeof setupFirebaseSubscriptions === 'function') {
      setupFirebaseSubscriptions().catch(function (e) {
        console.warn('[Bluetooth Coach] setupFirebaseSubscriptions:', e);
      });
    }
    
    // 초과하는 트랙의 Firebase 데이터 삭제 (선택적 - 필요시 주석 해제)
    if (targetTrackCount < currentMaxTracks) {
      const deletePromises = [];
      for (let i = targetTrackCount + 1; i <= currentMaxTracks; i++) {
        // users 삭제
        deletePromises.push(bluetoothCoachRtdbRemove(`sessions/${sessionId}/users/${i}`));
        // devices 삭제 (track 필드는 devices 루트에 있으므로 개별 트랙 devices만 삭제)
        deletePromises.push(bluetoothCoachRtdbRemove(`sessions/${sessionId}/devices/${i}`));
      }
      await Promise.all(deletePromises);
      console.log(`[Bluetooth Coach] 초과 트랙(${targetTrackCount + 1}~${currentMaxTracks}) 데이터 삭제 완료`);
    }
    
    if (typeof showToast === 'function') {
      if (targetTrackCount > currentMaxTracks) {
        showToast(`${changeCount}개 트랙이 추가되었습니다. (총 ${targetTrackCount}개)`, 'success');
      } else {
        showToast(`${changeCount}개 트랙이 삭제되었습니다. (총 ${targetTrackCount}개)`, 'success');
      }
    }
    
    // 입력 필드 초기화
    inputEl.value = String(targetTrackCount);
    
  } catch (error) {
    console.error('[Bluetooth Coach] 트랙 설정 실패:', error);
    if (typeof showToast === 'function') {
      showToast('트랙 설정에 실패했습니다.', 'error');
    }
  }
};

/**
 * 워크아웃 선택 (Indoor Training의 selectWorkoutForTraining을 참고하여 Bluetooth Coach용으로 수정)
 */
async function selectWorkoutForBluetoothCoach(workoutId) {
  try {
    console.log('[Bluetooth Coach] 워크아웃 선택 시도:', workoutId);
    
    // 이전 선택 해제
    const allRows = document.querySelectorAll('.workout-selection-row');
    allRows.forEach(row => {
      row.classList.remove('selected');
    });
    
    // 현재 선택된 행에 선택 애니메이션 적용
    const selectedRow = document.querySelector(`.workout-selection-row[data-workout-id="${workoutId}"]`);
    if (selectedRow) {
      selectedRow.classList.add('selected');
      
      // 클릭 피드백 애니메이션
      selectedRow.style.transform = 'scale(0.98)';
      setTimeout(() => {
        selectedRow.style.transform = '';
      }, 150);
      
      // 워크아웃 업로드 애니메이션 시작
      selectedRow.classList.add('uploading');
      
      // 시간 컬럼에 로딩 스피너 표시
      const durationCell = selectedRow.querySelector('.workout-duration-cell');
      if (durationCell) {
        const originalDuration = durationCell.getAttribute('data-duration') || durationCell.textContent;
        durationCell.setAttribute('data-original-duration', originalDuration);
        durationCell.innerHTML = '<div class="workout-upload-spinner"></div>';
      }
    }
    
    // apiGetWorkout 함수 확인
    if (typeof apiGetWorkout !== 'function') {
      console.error('[Bluetooth Coach] apiGetWorkout 함수를 찾을 수 없습니다.');
      if (selectedRow) {
        selectedRow.classList.remove('selected', 'uploading');
        const durationCell = selectedRow.querySelector('.workout-duration-cell');
        if (durationCell) {
          const originalDuration = durationCell.getAttribute('data-original-duration') || durationCell.getAttribute('data-duration');
          if (originalDuration) {
            durationCell.innerHTML = originalDuration;
          }
        }
      }
      if (typeof showToast === 'function') {
        showToast('워크아웃 정보를 불러올 수 없습니다.', 'error');
      }
      return;
    }
    
    // 워크아웃 상세 정보 로드
    const workoutResult = await apiGetWorkout(workoutId);
    
    if (!workoutResult || !workoutResult.success) {
      if (selectedRow) {
        selectedRow.classList.remove('selected', 'uploading');
        const durationCell = selectedRow.querySelector('.workout-duration-cell');
        if (durationCell) {
          const originalDuration = durationCell.getAttribute('data-original-duration') || durationCell.getAttribute('data-duration');
          if (originalDuration) {
            durationCell.innerHTML = originalDuration;
          }
        }
      }
      return;
    }
    
    const loadedWorkout = workoutResult.workout || workoutResult.item;
    
    if (!loadedWorkout) {
      console.error('[Bluetooth Coach] workout 데이터가 없습니다.');
      if (selectedRow) {
        selectedRow.classList.remove('selected', 'uploading');
        const durationCell = selectedRow.querySelector('.workout-duration-cell');
        if (durationCell) {
          const originalDuration = durationCell.getAttribute('data-original-duration') || durationCell.getAttribute('data-duration');
          if (originalDuration) {
            durationCell.innerHTML = originalDuration;
          }
        }
      }
      if (typeof showToast === 'function') {
        showToast('워크아웃 정보를 불러올 수 없습니다.', 'error');
      }
      return;
    }
    
    console.log('[Bluetooth Coach] 선택된 워크아웃:', {
      id: loadedWorkout.id,
      title: loadedWorkout.title,
      segmentsCount: loadedWorkout.segments ? loadedWorkout.segments.length : 0
    });
    
    applyBluetoothCoachSelectedWorkout(loadedWorkout);

    // 모달 닫기
    if (typeof closeWorkoutSelectionModal === 'function') {
      closeWorkoutSelectionModal();
    }
    
    // 업로드 애니메이션 제거
    if (selectedRow) {
      selectedRow.classList.remove('uploading');
      selectedRow.classList.add('upload-complete');
      setTimeout(() => {
        selectedRow.classList.remove('upload-complete');
      }, 500);
    }
    
  } catch (error) {
    console.error('[Bluetooth Coach] 워크아웃 선택 오류:', error);
    
    const selectedRow = document.querySelector(`.workout-selection-row[data-workout-id="${workoutId}"]`);
    if (selectedRow) {
      selectedRow.classList.remove('selected', 'uploading');
      const durationCell = selectedRow.querySelector('.workout-duration-cell');
      if (durationCell) {
        const originalDuration = durationCell.getAttribute('data-original-duration') || durationCell.getAttribute('data-duration');
        if (originalDuration) {
          durationCell.innerHTML = originalDuration;
        }
      }
    }
    
    if (typeof showToast === 'function') {
      showToast(`워크아웃 선택 중 오류가 발생했습니다: ${error.message || '알 수 없는 오류'}`, 'error');
    }
  }
}

/**
 * 불러온 워크아웃을 Coach 엔진에 적용 — 상태 저장, Firebase workoutPlan/workoutId/status(idle) 기록,
 * 세그먼트 그래프·경과시간·랩파워 초기화. 일반(구글 시트)·그룹 전용(클럽) 워크아웃 공통.
 * @param {object} loadedWorkout { id, title, segments[] }
 */
function applyBluetoothCoachSelectedWorkout(loadedWorkout) {
  // 선택된 워크아웃 저장 (Bluetooth Coach State만 사용, window.currentWorkout은 덮어쓰지 않음)
  window.bluetoothCoachState.currentWorkout = loadedWorkout;
  // 주의: window.currentWorkout은 Indoor Training에서 사용하므로 덮어쓰지 않음
  // Bluetooth Coach는 window.bluetoothCoachState.currentWorkout만 사용
  
  console.log('🎮 [진단] 워크아웃 선택 완료:', {
    id: loadedWorkout.id,
    title: loadedWorkout.title,
    segmentsCount: loadedWorkout.segments ? loadedWorkout.segments.length : 0,
    storedIn: 'bluetoothCoachState.currentWorkout'
  });
  
  // 버튼 상태 업데이트 (워크아웃 선택 후 시작 버튼 활성화)
  if (typeof updateBluetoothCoachTrainingButtons === 'function') {
    updateBluetoothCoachTrainingButtons();
    console.log('🎮 [진단] 버튼 상태 업데이트 완료');
  }
  
  // Firebase에 workoutPlan 및 workoutId 저장
  if (loadedWorkout.segments && loadedWorkout.segments.length > 0 && typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    if (sessionId) {
      // workoutPlan 저장 (세그먼트 배열)
      bluetoothCoachRtdbSet(`sessions/${sessionId}/workoutPlan`, loadedWorkout.segments)
        .then(() => {
          console.log('[Bluetooth Coach] 워크아웃 선택 시 workoutPlan Firebase 저장 완료:', sessionId);
        })
        .catch(error => {
          console.error('[Bluetooth Coach] 워크아웃 선택 시 workoutPlan Firebase 저장 실패:', error);
        });
      
      // 워크아웃 제목 저장 — 같은 방의 다른 Coach 화면 동기화용
      bluetoothCoachRtdbSet(`sessions/${sessionId}/workoutTitle`, String(loadedWorkout.title || loadedWorkout.name || ''))
        .catch(function () {});

      // workoutId 저장
      if (loadedWorkout.id) {
        bluetoothCoachRtdbSet(`sessions/${sessionId}/workoutId`, loadedWorkout.id)
          .then(() => {
            console.log('[Bluetooth Coach] 워크아웃 선택 시 workoutId Firebase 저장 완료:', loadedWorkout.id, sessionId);
          })
          .catch(error => {
            console.error('[Bluetooth Coach] 워크아웃 선택 시 workoutId Firebase 저장 실패:', error);
          });
      }
      
      // Firebase status에 idle 상태 저장 (워크아웃 선택 시, 사용자 접속 시 현재 상황 바로 반영)
      bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
        state: 'idle',
        segmentIndex: 0,
        elapsedTime: 0,
        countdownRemainingSec: null
      }).then(() => {
        console.log('[Bluetooth Coach] 워크아웃 선택 시 Firebase status 업데이트 완료: idle');
      }).catch(error => {
        console.error('[Bluetooth Coach] 워크아웃 선택 시 Firebase status 업데이트 실패:', error);
      });
    }
  }
  
  // 전광판 우측에 세그먼트 그래프 표시 (Indoor Training과 동일한 방식)
  // 워크아웃 선택 시에는 현재 세그먼트 없음 (-1)
  updateWorkoutSegmentGraphForBluetoothCoach(loadedWorkout, -1);
  
  // 워크아웃 선택 시 경과시간, 랩카운트다운, 랩파워 등 초기화
  window.bluetoothCoachState.trainingState = 'idle';
  window.bluetoothCoachState.startTime = null;
  window.bluetoothCoachState.pausedTime = 0;
  window.bluetoothCoachState.totalElapsedTime = 0;
  window.bluetoothCoachState.currentSegmentIndex = 0;
  window.bluetoothCoachState.segmentStartTime = null;
  window.bluetoothCoachState.segmentElapsedTime = 0;
  window.bluetoothCoachState.segmentCountdownActive = false;
  
  // 경과시간 및 랩카운트다운 UI 초기화
  const elapsedTimeEl = document.getElementById('bluetoothCoachElapsedTime');
  if (elapsedTimeEl) {
    elapsedTimeEl.textContent = '00:00:00';
  }
  
  // 세그먼트 정보 업데이트 (워크아웃 선택 시 첫 번째 세그먼트 표시)
  updateCurrentSegmentInfo();
  updateBluetoothCoachSegmentInfoBar();
  const lapCountdownEl = document.getElementById('bluetoothCoachLapCountdown');
  if (lapCountdownEl) {
    lapCountdownEl.textContent = '00:00';
  }
  
  // 모든 트랙의 랩파워 및 통계 초기화
  window.bluetoothCoachState.powerMeters.forEach(pm => {
    // 랩파워 초기화
    pm.segmentPower = 0;
    pm.segmentPowerSum = 0;
    pm.segmentPowerCount = 0;
    
    // 궤적 초기화
    pm.powerTrailHistory = [];
    pm.lastTrailAngle = null;
    const trailContainer = document.getElementById(`needle-path-${pm.id}`);
    if (trailContainer) trailContainer.innerHTML = '';
    
    // 목표 파워 초기화
    pm.targetPower = 0;
    const targetPowerEl = document.getElementById(`target-power-value-${pm.id}`);
    if (targetPowerEl) targetPowerEl.textContent = '';
    
    // 랩파워 UI 초기화
    const segmentPowerEl = document.getElementById(`segment-power-value-${pm.id}`);
    if (segmentPowerEl) segmentPowerEl.textContent = '0';
    
    // FTP 값이 있으면 속도계 눈금 업데이트 (워크아웃 선택 시에도 반영)
    if (pm.userFTP) {
      updateBluetoothCoachPowerMeterTicks(pm.id);
    }
    
    // 목표 파워 궤적 업데이트 (초기 상태)
    const currentPower = pm.currentPower || 0;
    const ftp = bcGaugeFtp(pm) || 200;
    const maxPower = ftp * 2;
    const ratio = Math.min(Math.max(currentPower / maxPower, 0), 1);
    const angle = -90 + (ratio * 180);
    updateBluetoothCoachPowerMeterTrail(pm.id, currentPower, angle, pm);
  });
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
  
  if (typeof showToast === 'function') {
    showToast(`"${loadedWorkout.title || '워크아웃'}" 워크아웃이 선택되었습니다.`, 'success');
  }
}
window.applyBluetoothCoachSelectedWorkout = applyBluetoothCoachSelectedWorkout;

/**
 * 워크아웃 선택 모달 열기 (Indoor Training 함수를 재사용하되, selectWorkoutForBluetoothCoach 호출하도록 수정)
 */
async function openWorkoutSelectionModalForBluetoothCoach() {
  const modal = document.getElementById('workoutSelectionModal');
  if (!modal) {
    console.error('[Bluetooth Coach] 워크아웃 선택 모달을 찾을 수 없습니다.');
    return;
  }
  
  // 워크아웃 선택 버튼 클릭 애니메이션
  const selectBtn = document.getElementById('btnSelectWorkoutBluetoothCoach');
  if (selectBtn) {
    selectBtn.style.transform = 'scale(0.95)';
    selectBtn.style.transition = 'transform 0.1s ease';
    setTimeout(() => {
      if (selectBtn) {
        selectBtn.style.transform = 'scale(1)';
      }
    }, 100);
  }
  
  // 모달 표시
  modal.classList.remove('hidden');
  
  // 로딩 상태 표시
  const tbody = document.getElementById('workoutSelectionTableBody');
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 40px;">
          <div class="loading-spinner" style="display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;">
            <div class="spinner" style="width: 40px; height: 40px; border: 4px solid rgba(255, 255, 255, 0.2); border-top: 4px solid #00d4aa; border-radius: 50%; animation: spin 1s linear infinite;"></div>
            <p style="color: #ffffff; font-size: 14px; margin: 0;">워크아웃 목록을 불러오는 중...</p>
          </div>
        </td>
      </tr>
    `;
  }
  
  // 워크아웃 목록 로드 (Indoor Training의 loadWorkoutsForSelection 재사용)
  if (typeof loadWorkoutsForSelection === 'function') {
    await loadWorkoutsForSelection();
    
    // 워크아웃 선택 시 selectWorkoutForBluetoothCoach 호출하도록 이벤트 리스너 추가
    setTimeout(() => {
      const rows = document.querySelectorAll('.workout-selection-row');
      rows.forEach(row => {
        const workoutId = row.getAttribute('data-workout-id');
        if (workoutId) {
          row.onclick = () => selectWorkoutForBluetoothCoach(workoutId);
        }
      });
    }, 100);
  } else {
    console.error('[Bluetooth Coach] loadWorkoutsForSelection 함수를 찾을 수 없습니다.');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 20px; color: #dc2626;">워크아웃 목록을 불러올 수 없습니다.</td></tr>';
    }
  }
}

/**
 * showScreen 함수 감시하여 화면 활성화 시 초기화
 */
if (typeof showScreen === 'function') {
  const originalShowScreen = window.showScreen;
  window.showScreen = function(screenId, skipHistory) {
    originalShowScreen(screenId, skipHistory);
    
    if (screenId === 'bluetoothTrainingCoachScreen') {
      setTimeout(() => {
        if (typeof window.initBluetoothCoachDashboard === 'function') {
          window.initBluetoothCoachDashboard();
        }
      }, 100);
    }
  };
}

// openWorkoutSelectionModalForBluetoothCoach 함수를 전역으로 노출
window.openWorkoutSelectionModalForBluetoothCoach = openWorkoutSelectionModalForBluetoothCoach;

/**
 * 워크아웃 카운트다운 후 훈련 시작 (Indoor Training의 startTrainingWithCountdown 참고)
 */
function startBluetoothCoachTrainingWithCountdown() {
  console.log('🎮 [진단] startBluetoothCoachTrainingWithCountdown 함수 호출됨');
  
  // 워크아웃 확인 (강화된 검증)
  const hasWorkout = window.bluetoothCoachState && 
                     window.bluetoothCoachState.currentWorkout && 
                     window.bluetoothCoachState.currentWorkout.segments &&
                     Array.isArray(window.bluetoothCoachState.currentWorkout.segments) &&
                     window.bluetoothCoachState.currentWorkout.segments.length > 0;
  
  if (!hasWorkout) {
    console.error('🎮 [진단/Error] 워크아웃이 선택되지 않았습니다!');
    console.error('🎮 [진단/Error] currentWorkout 상태:', {
      exists: !!(window.bluetoothCoachState && window.bluetoothCoachState.currentWorkout),
      hasSegments: !!(window.bluetoothCoachState?.currentWorkout?.segments),
      segmentsLength: window.bluetoothCoachState?.currentWorkout?.segments?.length || 0
    });
    
    if (typeof showToast === 'function') {
      showToast('워크아웃을 선택해주세요.', 'error');
    }
    return;
  }
  
  console.log('🎮 [진단] 워크아웃 확인 완료, 카운트다운 시작');
  window.bluetoothCoachState._localCountdownAt = Date.now(); // 이 화면이 시작한 카운트다운(다른 Coach 화면은 관찰자 오버레이)
  
  // Firebase에 시작 카운트다운 상태 전송
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    let countdown = 5;
    // Firebase에 카운트다운 시작 신호 전송
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
      countdownRemainingSec: countdown,
      state: 'countdown', // 카운트다운 중임을 표시
      ...bluetoothCoachControllerFields()
    }).catch(e => console.warn('[Bluetooth Coach] 카운트다운 상태 전송 실패:', e));
    
    // 카운트다운 진행 중 Firebase 업데이트
    const countdownInterval = setInterval(() => {
      countdown--;
      if (countdown >= 0) {
        bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
          countdownRemainingSec: countdown
        }).catch(e => console.warn('[Bluetooth Coach] 카운트다운 상태 업데이트 실패:', e));
      } else {
        clearInterval(countdownInterval);
        // 카운트다운 종료 후 running 상태로 변경
        bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
          countdownRemainingSec: null,
          state: 'running',
          ...bluetoothCoachControllerFields()
        }).catch(e => console.warn('[Bluetooth Coach] 훈련 시작 상태 전송 실패:', e));
      }
    }, 1000);
  }
  
  // 카운트다운 모달 생성 및 표시 (Indoor Training과 동일)
  const countdownModal = document.createElement('div');
  countdownModal.id = 'bluetoothCoachCountdownModal';
  countdownModal.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.8);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    font-family: sans-serif;
  `;
  
  const countdownText = document.createElement('div');
  countdownText.style.cssText = `
    font-size: 600px;
    font-weight: 900;
    color: #00d4aa;
    text-shadow: 0 0 30px rgba(0, 212, 170, 0.8);
    animation: countdownPulse 0.5s ease-out;
  `;
  
  // CSS 애니메이션 추가 (Indoor Training과 동일)
  if (!document.getElementById('countdownAnimationStyle')) {
    const style = document.createElement('style');
    style.id = 'countdownAnimationStyle';
    style.textContent = `
      @keyframes countdownPulse {
        0% { transform: scale(0.5); opacity: 0; }
        50% { transform: scale(1.2); }
        100% { transform: scale(1); opacity: 1; }
      }
      @keyframes countdownFadeOut {
        0% { transform: scale(1); opacity: 1; }
        100% { transform: scale(1.5); opacity: 0; }
      }
    `;
    document.head.appendChild(style);
  }
  
  countdownModal.appendChild(countdownText);
  document.body.appendChild(countdownModal);
  
  // 카운트다운 시작 (5, 4, 3, 2, 1, GO!!)
  let count = 5;
  countdownText.textContent = count.toString();
  if (typeof playBeep === 'function') {
    playBeep(880, 120, 0.25);
  }
  
  const countdownInterval = setInterval(async () => {
    count--;
    
    if (count > 0) {
      countdownText.textContent = count.toString();
      countdownText.style.animation = 'none';
      setTimeout(() => {
        countdownText.style.animation = 'countdownPulse 0.5s ease-out';
      }, 10);
      if (typeof playBeep === 'function') {
        playBeep(880, 120, 0.25);
      }
    } else if (count === 0) {
      countdownText.textContent = 'GO!!';
      countdownText.style.animation = 'countdownPulse 0.5s ease-out';
      if (typeof playBeep === 'function') {
        try {
          await playBeep(1500, 700, 0.35, 'square');
        } catch (e) {
          console.warn('Failed to play beep:', e);
        }
      }
      count--;
    } else {
      clearInterval(countdownInterval);
      countdownText.style.animation = 'countdownFadeOut 0.3s ease-out';
      setTimeout(() => {
        if (countdownModal.parentElement) {
          document.body.removeChild(countdownModal);
        }
        startBluetoothCoachTraining();
      }, 300);
    }
  }, 1000);
}

/**
 * 시작/일시정지 토글 (Indoor Training의 toggleStartPauseTraining 참고)
 */
function toggleStartPauseBluetoothCoachTraining() {
  if (bluetoothCoachBlockedByOther()) return;
  console.log('🎮 [진단] toggleStartPauseBluetoothCoachTraining 함수 호출됨');
  
  const state = window.bluetoothCoachState ? window.bluetoothCoachState.trainingState : 'idle';
  const hasWorkout = window.bluetoothCoachState && 
                     window.bluetoothCoachState.currentWorkout && 
                     window.bluetoothCoachState.currentWorkout.segments &&
                     Array.isArray(window.bluetoothCoachState.currentWorkout.segments) &&
                     window.bluetoothCoachState.currentWorkout.segments.length > 0;
  
  console.log('🎮 [진단] 현재 상태:', {
    trainingState: state,
    hasWorkout: hasWorkout,
    currentWorkout: window.bluetoothCoachState?.currentWorkout ? '있음' : '없음'
  });
  
  if (state === 'idle' || state === 'finished') {
    if (!hasWorkout) {
      console.error('🎮 [진단/Error] 워크아웃이 선택되지 않았습니다!');
      if (typeof showToast === 'function') {
        showToast('워크아웃을 먼저 선택해주세요.', 'error');
      }
      return;
    }
    console.log('🎮 [진단] 워크아웃 시작 시도 (카운트다운 포함)');
    startBluetoothCoachTrainingWithCountdown();
  } else if (state === 'running') {
    console.log('🎮 [진단] 훈련 일시정지');
    pauseBluetoothCoachTraining();
  } else if (state === 'paused') {
    console.log('🎮 [진단] 훈련 재개');
    resumeBluetoothCoachTraining();
  } else {
    console.warn('🎮 [진단] 알 수 없는 상태:', state);
  }
}

/**
 * 훈련 시작 (Indoor Training의 startTraining 참고)
 */
function startBluetoothCoachTraining() {
  window.bluetoothCoachState.trainingState = 'running';
  window.bluetoothCoachState.startTime = Date.now();
  window.bluetoothCoachState.currentSegmentIndex = 0;
  window.bluetoothCoachState.segmentStartTime = Date.now();
  window.bluetoothCoachState.segmentElapsedTime = 0;
  
  // 세그먼트별 카운트다운 트리거 상태 초기화
  if (window.bluetoothCoachState.currentWorkout && window.bluetoothCoachState.currentWorkout.segments) {
    const segments = window.bluetoothCoachState.currentWorkout.segments;
    window.bluetoothCoachState.segmentCountdownActive = false;
    window.bluetoothCoachState.countdownTriggered = Array(segments.length).fill(false);
    window.bluetoothCoachState._countdownFired = {};
    window.bluetoothCoachState._prevRemainMs = {};
  }
  
  // Firebase에 훈련 시작 상태 전송
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    const segments = window.bluetoothCoachState.currentWorkout?.segments || [];
    const firstSegment = segments[0];
    
    const updateData = {
      state: 'running',
      segmentIndex: 0,
      elapsedTime: 0,
      segmentElapsedSec: 0,
      controlSeq: bluetoothCoachClaimControl(),
      ...bluetoothCoachControllerFields()
    };
    
    // 첫 번째 세그먼트의 target_type과 target_value도 함께 설정
    if (firstSegment) {
      updateData.segmentTargetType = firstSegment.target_type || 'ftp_pct';
      updateData.segmentTargetValue = firstSegment.target_value !== undefined ? firstSegment.target_value : null;
      console.log('[Bluetooth Coach] 워크아웃 시작 시 첫 세그먼트 목표값 설정:', {
        targetType: updateData.segmentTargetType,
        targetValue: updateData.segmentTargetValue
      });
    }
    
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, updateData)
      .catch(e => console.warn('[Bluetooth Coach] 훈련 시작 상태 전송 실패:', e));
  }
  
  // 워크아웃 시작 시 모든 파워미터의 궤적 및 통계 데이터 초기화
  window.bluetoothCoachState.powerMeters.forEach(pm => {
    pm.powerTrailHistory = [];
    pm.lastTrailAngle = null;
    pm.maxPower = 0;
    pm.powerSum = 0;
    pm.powerCount = 0;
    pm.averagePower = 0;
    pm.segmentPowerSum = 0;
    pm.segmentPowerCount = 0;
    pm.segmentPower = 0;
  });
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
  
  // 세그먼트 정보 업데이트 (훈련 시작 시 첫 번째 세그먼트 표시)
  updateCurrentSegmentInfo();
  
  // 우측 세그먼트 그래프 업데이트 (Indoor Training과 동일)
  // currentWorkout이 있는지 확인하고, segments도 확인
  if (window.bluetoothCoachState.currentWorkout && 
      window.bluetoothCoachState.currentWorkout.segments && 
      window.bluetoothCoachState.currentWorkout.segments.length > 0) {
    // 세그먼트 그래프를 즉시 표시 (setTimeout 없이)
    updateWorkoutSegmentGraphForBluetoothCoach(window.bluetoothCoachState.currentWorkout, 0);
    
    // 추가로 setTimeout으로도 업데이트 (레이아웃 계산을 위해)
    setTimeout(() => {
      if (window.bluetoothCoachState.currentWorkout) {
        updateWorkoutSegmentGraphForBluetoothCoach(window.bluetoothCoachState.currentWorkout, 0);
      }
    }, 100);
  } else {
    console.warn('[Bluetooth Coach] 워크아웃 또는 세그먼트가 없어서 세그먼트 그래프를 표시할 수 없습니다.', {
      hasWorkout: !!window.bluetoothCoachState.currentWorkout,
      hasSegments: !!(window.bluetoothCoachState.currentWorkout && window.bluetoothCoachState.currentWorkout.segments),
      segmentsLength: window.bluetoothCoachState.currentWorkout?.segments?.length || 0
    });
  }
  
  // 타이머 시작
  startBluetoothCoachTrainingTimer();
  
  // 화면 꺼짐 방지 (Screen Wake Lock API) - 훈련 시작 시 적용
  activateBluetoothCoachWakeLock();
}

/**
 * 훈련 일시정지 (Indoor Training의 pauseTraining 참고)
 */
function pauseBluetoothCoachTraining() {
  window.bluetoothCoachState.trainingState = 'paused';
  window.bluetoothCoachState.pausedTime = Date.now();
  
  // 활성 카운트다운 정지
  if (window.bluetoothCoachState.segmentCountdownActive) {
    stopBluetoothCoachSegmentCountdown();
  }
  
  // Firebase에 일시정지 상태 전송
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
      state: 'paused',
      ...bluetoothCoachControllerFields()
    }).catch(e => console.warn('[Bluetooth Coach] 일시정지 상태 전송 실패:', e));
  }
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
}

/**
 * 훈련 재개 (Indoor Training의 resumeTraining 참고)
 */
function resumeBluetoothCoachTraining() {
  // 2026-10-10: 일시정지 시점의 경과(전체·구간)로 시작 시각을 재구성한다. 기존 'startTime += 일시정지 시간'은
  // 이 화면이 훈련을 시작하지 않아 startTime이 null인 경우(새로고침한 Coach·다른 기기 Coach가 재시작 = 관찰자 모드)
  // startTime이 '몇 초'가 되어 경과가 현재 epoch(예: 497670:34:57)로 표시되고 마스코트가 그래프 맨 우측으로 밀렸다.
  // 경과는 일시정지 중 타이머가 멈춰 있으므로(관찰자는 Firebase status.elapsedTime) 정지 시점 값 그대로다.
  {
    const st = window.bluetoothCoachState;
    const nowR = Date.now();
    let elapsedSec = Math.max(0, Number(st.totalElapsedTime) || 0);
    let segSec = Math.max(0, Number(st.segmentElapsedTime) || 0);
    // 이전 오류로 이미 비정상 값(48시간 초과)이 들어 있으면 0부터가 아니라 구간 경과 기준으로라도 복구
    if (elapsedSec > 172800) elapsedSec = segSec;
    st.startTime = nowR - elapsedSec * 1000;
    st.segmentStartTime = nowR - segSec * 1000;
    st.pausedTime = 0;
  }
  
  window.bluetoothCoachState.trainingState = 'running';
  
  // Firebase에 재개 상태 전송
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
      state: 'running',
      controlSeq: bluetoothCoachClaimControl(),
      ...bluetoothCoachControllerFields()
    }).catch(e => console.warn('[Bluetooth Coach] 재개 상태 전송 실패:', e));
  }
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
  
  // 타이머 재개
  startBluetoothCoachTrainingTimer();
}

/**
 * 훈련 종료 (Indoor Training의 stopTraining 참고)
 */
function stopBluetoothCoachTraining() {
  if (bluetoothCoachIsControlledByOther()) { bluetoothCoachBlockedByOther(); return; }
  window.bluetoothCoachState.trainingState = 'idle';
  
  // 화면 꺼짐 방지 해제
  releaseBluetoothCoachWakeLock();
  
  // 활성 카운트다운 정지
  if (window.bluetoothCoachState.segmentCountdownActive) {
    stopBluetoothCoachSegmentCountdown();
  }
  
  // Firebase에 종료 상태 전송
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
      state: 'idle',
      segmentIndex: 0,
      elapsedTime: 0,
      controllerId: null,
      controllerAt: null
    }).catch(e => console.warn('[Bluetooth Coach] 훈련 종료 상태 전송 실패:', e));
  }
  
  // 상태 초기화
  window.bluetoothCoachState.startTime = null;
  window.bluetoothCoachState.pausedTime = 0;
  window.bluetoothCoachState.totalElapsedTime = 0;
  window.bluetoothCoachState.currentSegmentIndex = 0;
  window.bluetoothCoachState.segmentStartTime = null;
  window.bluetoothCoachState.segmentElapsedTime = 0;
  window.bluetoothCoachState.segmentCountdownActive = false;
  window.bluetoothCoachState.countdownTriggered = [];
  window.bluetoothCoachState._countdownFired = {};
  window.bluetoothCoachState._prevRemainMs = {};
  
  // 버튼 상태 업데이트
  updateBluetoothCoachTrainingButtons();
  
  // 세그먼트 그래프 업데이트
  updateWorkoutSegmentGraph();
  
  if (typeof showToast === 'function') {
    showToast('훈련이 종료되었습니다.');
  }
}

/**
 * 세그먼트 건너뛰기 (Indoor Training의 skipCurrentSegmentTraining 참고)
 */
function skipCurrentBluetoothCoachSegmentTraining() {
  if (bluetoothCoachBlockedByOther()) return;
  if (!window.bluetoothCoachState.currentWorkout || !window.bluetoothCoachState.currentWorkout.segments) {
    return;
  }
  
  // 활성 카운트다운 정지
  if (window.bluetoothCoachState.segmentCountdownActive) {
    stopBluetoothCoachSegmentCountdown();
  }
  
  // 해당 세그먼트의 카운트다운 트리거 상태도 리셋
  const currentIndex = window.bluetoothCoachState.currentSegmentIndex;
  if (window.bluetoothCoachState.countdownTriggered && currentIndex < window.bluetoothCoachState.countdownTriggered.length) {
    window.bluetoothCoachState.countdownTriggered[currentIndex] = true; // 건너뛴 것으로 표시
  }
  
  const segments = window.bluetoothCoachState.currentWorkout.segments;
  
  if (currentIndex >= segments.length - 1) {
    // 마지막 세그먼트이면 워크아웃 종료
    stopBluetoothCoachTraining();
    return;
  }
  
  // 다음 세그먼트로 이동
  window.bluetoothCoachState.currentSegmentIndex = currentIndex + 1;
  window.bluetoothCoachState.segmentStartTime = Date.now();
  window.bluetoothCoachState.segmentElapsedTime = 0;
  
  // 카운트다운 상태 초기화 (다음 세그먼트를 위해)
  window.bluetoothCoachState.segmentCountdownActive = false;
  
  // 세그먼트 정보 업데이트
  updateCurrentSegmentInfo();
  const nextKey = String(window.bluetoothCoachState.currentSegmentIndex);
  if (window.bluetoothCoachState._countdownFired[nextKey]) {
    delete window.bluetoothCoachState._countdownFired[nextKey];
  }
  if (window.bluetoothCoachState._prevRemainMs[nextKey]) {
    delete window.bluetoothCoachState._prevRemainMs[nextKey];
  }
  
  // Firebase에 세그먼트 인덱스 및 세그먼트 목표값 업데이트
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    const currentSegIndex = window.bluetoothCoachState.currentSegmentIndex;
    const segments = window.bluetoothCoachState.currentWorkout?.segments || [];
    const currentSegment = segments[currentSegIndex];
    
    const updateData = {
      segmentIndex: currentSegIndex,
      segmentElapsedSec: 0
    };
    
    // 현재 세그먼트의 target_type과 target_value도 함께 업데이트
    if (currentSegment) {
      updateData.segmentTargetType = currentSegment.target_type || 'ftp_pct';
      updateData.segmentTargetValue = currentSegment.target_value !== undefined ? currentSegment.target_value : null;
      console.log('[Bluetooth Coach] 세그먼트 목표값 업데이트:', {
        segmentIndex: currentSegIndex,
        targetType: updateData.segmentTargetType,
        targetValue: updateData.segmentTargetValue
      });
    }
    
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, updateData)
      .catch(e => console.warn('[Bluetooth Coach] 세그먼트 인덱스 및 목표값 업데이트 실패:', e));
  }
  
  // 세그먼트 변경 시 데이터 초기화
  window.bluetoothCoachState.powerMeters.forEach(pm => {
    if (pm.connected) {
      // 궤적 초기화
      pm.powerTrailHistory = [];
      pm.lastTrailAngle = null;
      const trailContainer = document.getElementById(`needle-path-${pm.id}`);
      if (trailContainer) trailContainer.innerHTML = '';
      
      // 세그먼트 평균 파워 통계 리셋
      pm.segmentPowerSum = 0;
      pm.segmentPowerCount = 0;
      pm.segmentPower = 0;
      
      // 목표 파워 궤적 업데이트
      const currentPower = pm.currentPower || 0;
      const ftp = bcGaugeFtp(pm) || 200;
      const maxPower = ftp * 2;
      const ratio = Math.min(Math.max(currentPower / maxPower, 0), 1);
      const angle = -90 + (ratio * 180);
      updateBluetoothCoachPowerMeterTrail(pm.id, currentPower, angle, pm);
    }
  });
  
  // 세그먼트 그래프 업데이트 (Indoor Training과 동일)
  updateWorkoutSegmentGraphForBluetoothCoach(window.bluetoothCoachState.currentWorkout, window.bluetoothCoachState.currentSegmentIndex);
}

/**
 * 훈련 타이머 (Indoor Training의 startTrainingTimer 참고)
 */
function startBluetoothCoachTrainingTimer() {
  clearTimeout(window.bluetoothCoachState._timerHandle); // 타이머 체인은 항상 하나
  if (window.bluetoothCoachState.trainingState !== 'running' || !window.bluetoothCoachState.startTime) return;
  
  const now = Date.now();
  
  // Indoor Training과 동일한 로직: startTime이 있으면 경과 시간 계산
  if (window.bluetoothCoachState.startTime) {
    let elapsed = Math.floor((now - window.bluetoothCoachState.startTime - window.bluetoothCoachState.pausedTime) / 1000);
    // 비정상 경과(48시간 초과, startTime 손상) 방지: 직전 정상 경과 기준으로 시작 시각 복구
    if (!(elapsed >= 0 && elapsed <= 172800)) {
      const prev = Math.max(0, Math.min(172800, Number(window.bluetoothCoachState.totalElapsedTime) || 0));
      window.bluetoothCoachState.startTime = now - prev * 1000;
      window.bluetoothCoachState.pausedTime = 0;
      elapsed = prev;
    }
    window.bluetoothCoachState.totalElapsedTime = Math.max(0, elapsed);
    
    // 세그먼트 경과 시간 업데이트 (Indoor Training과 동일)
    // segmentStartTime이 없으면 현재 시간으로 초기화
    if (!window.bluetoothCoachState.segmentStartTime) {
      window.bluetoothCoachState.segmentStartTime = now;
      window.bluetoothCoachState.segmentElapsedTime = 0;
    } else {
      // segmentStartTime은 resume 시 조정되므로 pausedTime을 빼지 않음
      window.bluetoothCoachState.segmentElapsedTime = Math.floor((now - window.bluetoothCoachState.segmentStartTime) / 1000);
    }
  }
  
  // 전광판 업데이트
  updateScoreboard();
  
  // 랩 카운트다운 업데이트 (항상 호출)
  updateBluetoothCoachLapTime();
  
  // Firebase에 경과 시간 및 세그먼트 정보 업데이트
  if (typeof db !== 'undefined') {
    const sessionId = getBluetoothCoachSessionId();
    const currentSegIndex = window.bluetoothCoachState.currentSegmentIndex;
    const segments = window.bluetoothCoachState.currentWorkout?.segments || [];
    const currentSegment = segments[currentSegIndex];
    
    const updateData = {
      ...bluetoothCoachControllerFields(), // 하트비트: 다른 Coach 화면이 이 화면을 컨트롤러로 인식
      elapsedTime: window.bluetoothCoachState.totalElapsedTime,
      segmentIndex: currentSegIndex,
      // 나중에 접속한 다른 Coach 화면(휴대폰 등)이 랩카운트다운을 같은 값으로 표시하도록 구간 내 경과도 기록
      segmentElapsedSec: Math.max(0, Math.floor(window.bluetoothCoachState.segmentElapsedTime || 0))
    };
    
    // 현재 세그먼트의 target_type과 target_value도 함께 업데이트
    if (currentSegment) {
      updateData.segmentTargetType = currentSegment.target_type || 'ftp_pct';
      updateData.segmentTargetValue = currentSegment.target_value !== undefined ? currentSegment.target_value : null;
    }
    
    bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, updateData)
      .catch(e => console.warn('[Bluetooth Coach] 경과 시간 및 세그먼트 정보 업데이트 실패:', e));
  }
  
  // 세그먼트 전환 체크 및 카운트다운 로직 (Indoor Training과 동일한 로직)
  if (window.bluetoothCoachState.currentWorkout && window.bluetoothCoachState.currentWorkout.segments) {
    const segments = window.bluetoothCoachState.currentWorkout.segments;
    const currentIndex = window.bluetoothCoachState.currentSegmentIndex;
    const currentSegment = segments[currentIndex];
    
    if (currentSegment) {
      const segmentDuration = currentSegment.duration_sec || currentSegment.duration || 0;
      const segmentElapsed = window.bluetoothCoachState.segmentElapsedTime;
      const remaining = segmentDuration - segmentElapsed;
      
      // 5초 카운트다운 로직 (Indoor Training과 동일)
      // 2026-11-01: 타이머가 한 번 늦어 남은 시간이 2초 → 0초 이하로 건너뛰면 '0'(오버레이 닫기)이 실행되지 않아
      //  '1'이 다음 세그먼트 내내 남던 문제 → 직전 틱에 시간이 남아 있었으면 이번 틱(0 이하)에서도 경계 확인
      const _prevRemainForKey = window.bluetoothCoachState._prevRemainMs && window.bluetoothCoachState._prevRemainMs[String(currentIndex)];
      if (remaining > 0 || _prevRemainForKey > 0) {
        // 다음 세그(마지막이면 null)
        const nextSeg = (currentIndex < segments.length - 1) ? segments[currentIndex + 1] : null;
        
        const state = window.bluetoothCoachState;
        state._countdownFired = state._countdownFired || {};   // 세그먼트별 발화 기록
        state._prevRemainMs = state._prevRemainMs || {};   // 세그먼트별 이전 남은 ms
        const key = String(currentIndex);
        
        // 남은 ms 계산
        const remainMsPrev = state._prevRemainMs[key] ?? Math.round(remaining * 1000); // 바로 직전 남은 ms
        const remainMsNow = Math.round(remaining * 1000);           // 현재 남은 ms
        
        // Edge-Driven 카운트다운: 6초(표시 5) → 1초(표시 0)에서 끝
        function maybeFire(n) {
          const firedMap = state._countdownFired[key] || {};
          if (firedMap[n]) return;
        
          // 경계: 6→5, 5→4, ..., 2→1 은 (n+1)*1000ms, 1→0 은 1000ms
          const boundary = (n > 0) ? (n + 1) * 1000 : 1000;
          const crossed = (remainMsPrev > boundary && remainMsNow <= boundary);
          if (!crossed) return;
        
          // 오버레이 표시 시작(6초 시점에 "5" 표시)
          if (n === 5 && !state.segmentCountdownActive && nextSeg) {
            startBluetoothCoachSegmentCountdown(5, nextSeg); // 오버레이 켜고 5 표시 + 짧은 비프
          } else if (state.segmentCountdownActive) {
            // 진행 중이면 숫자 업데이트만(내부 타이머 없음)
            BluetoothCoachCountdownDisplay.render(n);
            
            // 4, 3, 2, 1초일 때 벨소리 재생
            if (n > 0 && typeof playBeep === 'function') {
              playBeep(880, 120, 0.25);
            }
          }
        
          // 0은 "세그먼트 종료 1초 전"에 표시 + 강조 벨소리, 그리고 오버레이 닫기 예약
          if (n === 0) {
            // 강조 벨소리 (조금 더 강한 톤)
            if (typeof playBeep === 'function') {
              playBeep(1500, 700, 0.35, "square");
            }
            // 오버레이는 약간의 여유를 두고 닫기
            BluetoothCoachCountdownDisplay.finish(800);
            state.segmentCountdownActive = false;
          }
        
          state._countdownFired[key] = { ...firedMap, [n]: true };
        }
        
        // 5→0 모두 확인(틱이 건너뛰어도 놓치지 않음)
        maybeFire(5);
        maybeFire(4);
        maybeFire(3);
        maybeFire(2);
        maybeFire(1);
        maybeFire(0);
        
        // 다음 비교를 위해 현재 값 저장
        state._prevRemainMs[key] = remainMsNow;
      }
      
      // 세그먼트 시간이 지나면 다음 세그먼트로 이동
      if (segmentElapsed >= segmentDuration) {
        if (currentIndex >= segments.length - 1) {
          // 워크아웃 종료
          window.bluetoothCoachState.trainingState = 'finished';
          window.bluetoothCoachState.segmentCountdownActive = false;
          if (BluetoothCoachCountdownDisplay.active) BluetoothCoachCountdownDisplay.hideImmediate();
          releaseBluetoothCoachWakeLock();
          
          // Firebase에 완료 상태 전송
          if (typeof db !== 'undefined') {
            const sessionId = getBluetoothCoachSessionId();
            bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, {
              state: 'finished',
              completionMessage: '모든 세그먼트 훈련이 완료되었습니다.',
              completedAt: Date.now()
            }).then(() => {
              console.log('[Bluetooth Coach] 워크아웃 완료 - Firebase status 업데이트 완료: finished');
            }).catch((error) => {
              console.error('[Bluetooth Coach] 워크아웃 완료 - Firebase status 업데이트 실패:', error);
            });
          }
          
          // 버튼 상태 업데이트
          updateBluetoothCoachTrainingButtons();
          
          console.log(`[Bluetooth Coach] 워크아웃 완료`);
          return;
        } else {
          // 다음 세그먼트로 이동
          window.bluetoothCoachState.currentSegmentIndex = currentIndex + 1;
          window.bluetoothCoachState.segmentStartTime = Date.now();
          window.bluetoothCoachState.segmentElapsedTime = 0;
          
          // 카운트다운 상태 초기화 (다음 세그먼트를 위해) — 오버레이가 아직 떠 있으면 함께 닫음(숫자가 남지 않게)
          window.bluetoothCoachState.segmentCountdownActive = false;
          if (BluetoothCoachCountdownDisplay.active) BluetoothCoachCountdownDisplay.hideImmediate();
          
          // 세그먼트 정보 업데이트
          updateCurrentSegmentInfo();
          const nextKey = String(window.bluetoothCoachState.currentSegmentIndex);
          if (window.bluetoothCoachState._countdownFired[nextKey]) {
            delete window.bluetoothCoachState._countdownFired[nextKey];
          }
          if (window.bluetoothCoachState._prevRemainMs[nextKey]) {
            delete window.bluetoothCoachState._prevRemainMs[nextKey];
          }
          
          // Firebase에 세그먼트 인덱스 및 세그먼트 목표값 업데이트
          if (typeof db !== 'undefined') {
            const sessionId = getBluetoothCoachSessionId();
            const currentSegIndex = window.bluetoothCoachState.currentSegmentIndex;
            const segments = window.bluetoothCoachState.currentWorkout?.segments || [];
            const currentSegment = segments[currentSegIndex];
            
            const updateData = {
              segmentIndex: currentSegIndex,
              segmentElapsedSec: 0
            };
            
            // 현재 세그먼트의 target_type과 target_value도 함께 업데이트
            if (currentSegment) {
              updateData.segmentTargetType = currentSegment.target_type || 'ftp_pct';
              updateData.segmentTargetValue = currentSegment.target_value !== undefined ? currentSegment.target_value : null;
              console.log('[Bluetooth Coach] 세그먼트 전환 시 목표값 업데이트:', {
                segmentIndex: currentSegIndex,
                targetType: updateData.segmentTargetType,
                targetValue: updateData.segmentTargetValue
              });
            }
            
            bluetoothCoachRtdbUpdate(`sessions/${sessionId}/status`, updateData)
              .catch(e => console.warn('[Bluetooth Coach] 세그먼트 인덱스 및 목표값 업데이트 실패:', e));
          }
          
          // 세그먼트 변경 시 데이터 초기화 (Indoor Training과 동일)
          window.bluetoothCoachState.powerMeters.forEach(pm => {
            if (pm.connected) {
              // 궤적 초기화
              pm.powerTrailHistory = [];
              pm.lastTrailAngle = null;
              const trailContainer = document.getElementById(`needle-path-${pm.id}`);
              if (trailContainer) trailContainer.innerHTML = '';
              
              // 세그먼트 평균 파워 통계 리셋
              pm.segmentPowerSum = 0;
              pm.segmentPowerCount = 0;
              pm.segmentPower = 0;
              
              // 목표 파워 궤적 업데이트
              const currentPower = pm.currentPower || 0;
              const ftp = bcGaugeFtp(pm) || 200;
              const maxPower = ftp * 2;
              const ratio = Math.min(Math.max(currentPower / maxPower, 0), 1);
              const angle = -90 + (ratio * 180);
              updateBluetoothCoachPowerMeterTrail(pm.id, currentPower, angle, pm);
            }
          });
        }
      }
    }
  }
  
  // 세그먼트 그래프 업데이트 (마스코트 위치 업데이트를 위해) - Indoor Training과 동일
  if (window.bluetoothCoachState.currentWorkout) {
    const currentSegmentIndex = window.bluetoothCoachState.currentSegmentIndex;
    updateWorkoutSegmentGraphForBluetoothCoach(window.bluetoothCoachState.currentWorkout, currentSegmentIndex);
  }
  
  if (window.bluetoothCoachState.trainingState === 'running') {
    // 2026-11-19: 고정 1000ms 체인은 틱 처리 시간만큼 매번 밀려(누적 드리프트) 초가 건너뛰거나(2초 점프) 겹쳐 보였다.
    // 훈련 시작 기준 "다음 정각(초 경계) + 8ms" 로 다음 틱을 맞춰 매 초 정확히 한 번 실행한다.
    let delay = 1000;
    try {
      const st0 = window.bluetoothCoachState;
      if (st0.startTime) {
        const el = Date.now() - st0.startTime - (st0.pausedTime || 0);
        delay = 1000 - (((el % 1000) + 1000) % 1000) + 8;
        if (!(delay >= 20 && delay <= 1100)) delay = 1000;
      }
    } catch (eD) { delay = 1000; }
    window.bluetoothCoachState._timerHandle = setTimeout(startBluetoothCoachTrainingTimer, delay);
  }
}

/**
 * 훈련 버튼 상태 업데이트 (Indoor Training의 updateTrainingButtons 참고)
 */
function updateBluetoothCoachTrainingButtons() {
  const toggleBtn = document.getElementById('btnTogglePauseBluetoothCoach');
  const stopBtn = document.getElementById('btnStopTrainingBluetoothCoach');
  const skipBtn = document.getElementById('btnSkipSegmentBluetoothCoach');
  
  const state = window.bluetoothCoachState.trainingState;
  
  if (toggleBtn) {
    if (state === 'idle' || state === 'finished') {
      toggleBtn.className = 'enhanced-control-btn play';
      toggleBtn.title = '시작';
    } else if (state === 'running') {
      toggleBtn.className = 'enhanced-control-btn pause';
      toggleBtn.title = '일시정지';
    } else if (state === 'paused') {
      toggleBtn.className = 'enhanced-control-btn play';
      toggleBtn.title = '재개';
    }
  }
  
  const lockedByOther = bluetoothCoachIsControlledByOther();
  if (toggleBtn) toggleBtn.disabled = lockedByOther;

  if (stopBtn) {
    stopBtn.disabled = (state === 'idle') || lockedByOther;
  }
  
  if (skipBtn) {
    skipBtn.disabled = (state === 'idle' || state === 'finished') || lockedByOther;
  }
}

/**
 * Bluetooth Coach 전용 카운트다운 표시 컨트롤러 (Indoor Training의 CountdownDisplay 참고)
 */
const BluetoothCoachCountdownDisplay = {
  active: false,
  overlay: null,
  num: null,
  infoDiv: null,
  ensure(nextSegment) {
    // 오버레이가 없으면 동적으로 생성
    if (!this.overlay) {
      this.overlay = document.getElementById("bluetoothCoachCountdownOverlay");
      if (!this.overlay) {
        // 동적으로 생성
        this.overlay = document.createElement('div');
        this.overlay.id = 'bluetoothCoachCountdownOverlay';
        this.overlay.className = 'countdown-overlay hidden';
        this.overlay.style.cssText = `
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-color: rgba(0, 0, 0, 0.9);
          display: flex;
          justify-content: center;
          align-items: center;
          z-index: 10000;
          transition: opacity 0.3s ease;
        `;
        document.body.appendChild(this.overlay);
      }
    }
    
    if (!this.num) {
      this.num = document.getElementById("bluetoothCoachCountdownNumber");
      if (!this.num) {
        // 동적으로 생성
        this.num = document.createElement('div');
        this.num.id = 'bluetoothCoachCountdownNumber';
        this.num.className = 'countdown-number';
        this.num.style.cssText = `
          font-size: 600px;
          font-weight: 900;
          color: #00d4aa;
          text-shadow: 0 0 30px rgba(0, 212, 170, 0.8);
          animation: countdownPulse 0.5s ease-out;
        `;
        this.overlay.appendChild(this.num);
      }
    }
    
    if (!this.overlay || !this.num) return false;

    // CSS 애니메이션 추가 (Indoor Training과 동일)
    if (!document.getElementById('countdownAnimationStyle')) {
      const style = document.createElement('style');
      style.id = 'countdownAnimationStyle';
      style.textContent = `
        @keyframes countdownPulse {
          0% { transform: scale(0.5); opacity: 0; }
          50% { transform: scale(1.2); }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes countdownFadeOut {
          0% { transform: scale(1); opacity: 1; }
          100% { transform: scale(1.5); opacity: 0; }
        }
      `;
      document.head.appendChild(style);
    }

    // 다음 세그먼트 안내
    if (!this.infoDiv) {
      this.infoDiv = document.createElement('div');
      this.infoDiv.id = 'bluetoothCoachNextSegmentInfo';
      this.infoDiv.style.cssText = `
        position: absolute;
        bottom: 30%;
        left: 50%;
        transform: translateX(-50%);
        color: #fff;
        font-size: 18px;
        font-weight: 600;
        text-align: center;
        text-shadow: 0 2px 4px rgba(0,0,0,.5);
        opacity: .9;
      `;
      this.overlay.appendChild(this.infoDiv);
    }
    
    // getSegmentFtpPercent 함수가 있는지 확인
    const getSegmentFtpPercent = typeof window.getSegmentFtpPercent === 'function' 
      ? window.getSegmentFtpPercent 
      : (seg) => {
          if (seg.ftp_percent) return seg.ftp_percent;
          if (seg.target_type === 'ftp_pct' && seg.target_value) return Number(seg.target_value) || 60;
          if (seg.target_type === 'ftp_pctz' && seg.target_value) {
            const tv = String(seg.target_value);
            const delim = (tv.includes('~') || tv.includes('/')) ? (tv.includes('~') ? '~' : '/') : null;
            const parts = delim ? tv.split(delim) : [tv];
            return Number(parts[0]) || 60;
          }
          return 60;
        };
    
    const nextInfo = nextSegment
      ? `다음: ${(nextSegment.label || nextSegment.segment_type || '세그먼트')} FTP ${getSegmentFtpPercent(nextSegment)}%`
      : '훈련 완료';
    this.infoDiv.textContent = nextInfo;

    this.overlay.classList.remove("hidden");
    this.overlay.style.display = "flex";
    this.active = true;
    this.seq = (this.seq || 0) + 1;
    return true;
  },
  render(n) {
    if (!this.overlay || !this.num) return;
    this.num.textContent = String(n);
    // 애니메이션 재시작
    this.num.style.animation = 'none';
    setTimeout(() => {
      this.num.style.animation = 'countdownPulse 0.5s ease-out';
    }, 10);
  },
  finish(delayMs = 800) {
    if (!this.overlay) return;
    const seq = this.seq;
    setTimeout(() => {
      if (this.seq !== seq) return; // 그 사이 새 카운트다운이 시작됨(짧은 세그먼트) → 닫지 않음
      this.overlay.classList.add("hidden");
      this.overlay.style.display = "none";
      this.active = false;
    }, delayMs);
  },
  hideImmediate() {
    if (!this.overlay) return;
    this.overlay.classList.add("hidden");
    this.overlay.style.display = "none";
    this.active = false;
  }
};

/**
 * Bluetooth Coach 세그먼트 카운트다운 시작 (Indoor Training의 startSegmentCountdown 참고)
 */
function startBluetoothCoachSegmentCountdown(initialNumber, nextSegment) {
  // initialNumber 는 보통 5 (6초 시점에서 5 표시)
  if (window.bluetoothCoachState.segmentCountdownActive) return;
  window.bluetoothCoachState.segmentCountdownActive = true;

  const ok = BluetoothCoachCountdownDisplay.ensure(nextSegment);
  if (!ok) {
    window.bluetoothCoachState.segmentCountdownActive = false;
    return;
  }

  // 처음 숫자와 짧은 비프
  BluetoothCoachCountdownDisplay.render(initialNumber);
  if (typeof playBeep === 'function') {
    playBeep(880, 120, 0.25);
  }
}

/**
 * Bluetooth Coach 카운트다운 강제 정지 (Indoor Training의 stopSegmentCountdown 참고)
 */
function stopBluetoothCoachSegmentCountdown() {
  console.log('[Bluetooth Coach] 카운트다운 강제 정지');
  BluetoothCoachCountdownDisplay.hideImmediate();
  window.bluetoothCoachState.segmentCountdownActive = false;
}

/**
 * 세그먼트 정보 바 업데이트 (속도계 위: 세그먼트 시간 mm:ss, 세그먼트 진행사항)
 */
function updateBluetoothCoachSegmentInfoBar() {
  const barEl = document.getElementById('bluetoothCoachSegmentInfoBar');
  const timeEl = document.getElementById('bluetoothCoachSegmentTime');
  const progressEl = document.getElementById('bluetoothCoachSegmentProgress');
  
  const w = window.bluetoothCoachState?.currentWorkout;
  if (!w?.segments?.length) {
    if (barEl) barEl.style.display = 'none';
    return;
  }
  
  if (barEl) barEl.style.display = 'block';
  
  const idx = Math.max(0, window.bluetoothCoachState?.currentSegmentIndex ?? 0);
  const seg = w.segments[idx];
  const total = w.segments.length;
  
  // 세그먼트 시간 mm:ss (현재 세그먼트 경과 시간)
  const segElapsed = window.bluetoothCoachState?.segmentElapsedTime ?? 0;
  const mm = Math.floor(segElapsed / 60);
  const ss = Math.floor(segElapsed % 60);
  const timeStr = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  if (timeEl) timeEl.textContent = timeStr;
  
  // 세그먼트 진행사항 (예: 3/12)
  if (progressEl) progressEl.textContent = `${idx + 1}/${total}`;
  
  // 각 파워계: 속도계 위 세그먼트 시간 mm:ss, 아래 세그먼트 진행사항 업데이트
  (window.bluetoothCoachState?.powerMeters || []).forEach(pm => {
    const timeElPm = document.getElementById(`segment-time-${pm.id}`);
    if (timeElPm) timeElPm.textContent = timeStr;
    const progressElPm = document.getElementById(`segment-progress-${pm.id}`);
    if (progressElPm) progressElPm.textContent = `${idx + 1}/${total}`;
  });
}

/**
 * 랩 카운트다운 업데이트 (Indoor Training의 updateLapTime 참고)
 */
function updateBluetoothCoachLapTime() {
  // 현재 세그먼트 정보 업데이트 (세그먼트 변경 시에도 반영)
  updateCurrentSegmentInfo();
  updateBluetoothCoachSegmentInfoBar();
  
  if (!window.bluetoothCoachState.currentWorkout || !window.bluetoothCoachState.currentWorkout.segments) {
    // 워크아웃이 없으면 랩카운트다운을 00:00으로 표시
    const countdownEl = document.getElementById('bluetoothCoachLapCountdown');
    if (countdownEl) {
      countdownEl.textContent = '00:00';
    }
    return;
  }
  
  const segments = window.bluetoothCoachState.currentWorkout.segments;
  const currentIndex = window.bluetoothCoachState.currentSegmentIndex || 0;
  const currentSegment = segments[currentIndex];
  
  if (!currentSegment) {
    // 현재 세그먼트가 없으면 00:00으로 표시
    const countdownEl = document.getElementById('bluetoothCoachLapCountdown');
    if (countdownEl) {
      countdownEl.textContent = '00:00';
    }
    return;
  }
  
  const segmentDuration = currentSegment.duration_sec || currentSegment.duration || 0;
  const segmentElapsed = window.bluetoothCoachState.segmentElapsedTime || 0;
  const remaining = Math.max(0, segmentDuration - segmentElapsed);
  
  const countdownEl = document.getElementById('bluetoothCoachLapCountdown');
  if (countdownEl) {
    const minutes = Math.floor(remaining / 60);
    const seconds = Math.floor(remaining % 60);
    countdownEl.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  
  // 디버깅 로그 (개발 중에만)
  if (window.DEBUG_BLUETOOTH_COACH) {
    console.log('[Bluetooth Coach] 랩카운트다운 업데이트:', {
      segmentIndex: currentIndex,
      segmentDuration,
      segmentElapsed,
      remaining,
      countdown: `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(Math.floor(remaining % 60)).padStart(2, '0')}`
    });
  }
}

// [Critical Fix] 전역 객체에 함수 노출 (app.js에서 호출 가능하도록)
// 함수가 이미 window 객체에 할당되어 있더라도, 명시적으로 재할당하여 로드 순서 문제 해결
if (typeof initBluetoothCoachDashboard === 'function') {
  window.initBluetoothCoachDashboard = initBluetoothCoachDashboard;
} else if (typeof window.initBluetoothCoachDashboard === 'function') {
  // 이미 window에 할당되어 있는 경우, 참조만 유지
  console.log('[Bluetooth Coach] initBluetoothCoachDashboard 함수가 이미 window 객체에 할당되어 있습니다.');
} else {
  console.error('[Bluetooth Coach] ❌ 치명적 오류: initBluetoothCoachDashboard 함수를 찾을 수 없습니다.');
}

// renderBluetoothCoachDashboard 함수가 있다면 노출 (없으면 무시)
if (typeof renderBluetoothCoachDashboard === 'function') {
  window.renderBluetoothCoachDashboard = renderBluetoothCoachDashboard;
}

console.log('✅ [System] Bluetooth Coach Dashboard 모듈 로드 완료');
console.log('[Bluetooth Coach] 노출된 함수 확인:', {
  initBluetoothCoachDashboard: typeof window.initBluetoothCoachDashboard,
  renderBluetoothCoachDashboard: typeof window.renderBluetoothCoachDashboard
});

/* ==================================================================================
   [Self-Starter] 자동 실행 감지 센서 (Final Fix)
   설명: app.js의 호출 여부와 관계없이, 화면이 노출되면 스스로 감지하여 데이터를 로드합니다.
   ================================================================================== */
(function() {
    // 중복 실행 방지 플래그
    let isInitializing = false;
    let lastCheckTime = 0;

    // 1초 간격으로 화면 상태 모니터링
    setInterval(() => {
        const now = Date.now();
        // 너무 빈번한 체크 방지 (최소 500ms 간격)
        if (now - lastCheckTime < 500) return;
        lastCheckTime = now;

        const screenEl = document.getElementById('bluetoothTrainingCoachScreen');
        const gridEl = document.getElementById('bluetoothCoachPowerMeterGrid');
        
        // 조건 1: 화면 요소가 존재하고
        // 조건 2: 화면이 현재 눈에 보이며 (display != none)
        // 조건 3: 속도계 그리드가 비어있고 (초기화 안 됨)
        // 조건 4: 현재 초기화 진행 중이 아닐 때
        if (screenEl && gridEl && 
            window.getComputedStyle(screenEl).display !== 'none' && 
            gridEl.children.length === 0 &&
            !isInitializing) {
            
            console.log('⚡ [Self-Starter] 화면 노출 감지! 대시보드 자동 초기화 시작...');
            isInitializing = true;
            
            // 1. 초기화 함수 실행
            if (typeof window.initBluetoothCoachDashboard === 'function') {
                try {
                    window.initBluetoothCoachDashboard();
                    console.log('⚡ [Self-Starter] initBluetoothCoachDashboard 호출 완료');
                } catch (error) {
                    console.error('⚡ [Self-Starter] 초기화 중 오류:', error);
                    isInitializing = false;
                    return;
                }
                
                // 2. 안전장치: 1.5초 후에도 비어있으면 데이터 강제 로드 (Firebase 연동)
                setTimeout(() => {
                    if (gridEl && gridEl.children.length === 0) {
                        console.log('⚡ [Self-Starter] 데이터 로드 재시도 (updateBluetoothCoachTracksFromFirebase)...');
                        if (typeof window.updateBluetoothCoachTracksFromFirebase === 'function') {
                            window.updateBluetoothCoachTracksFromFirebase().then(() => {
                                console.log('⚡ [Self-Starter] 재시도 완료');
                                isInitializing = false;
                            }).catch(err => {
                                console.error('⚡ [Self-Starter] 재시도 실패:', err);
                                isInitializing = false;
                            });
                        } else {
                            console.warn('⚡ [Self-Starter] updateBluetoothCoachTracksFromFirebase 함수가 없습니다.');
                            isInitializing = false;
                        }
                    } else {
                        console.log('⚡ [Self-Starter] 데이터 로드 성공 확인');
                        isInitializing = false;
                    }
                }, 1500);
            } else {
                console.error('⚡ [Self-Starter] initBluetoothCoachDashboard 함수가 없습니다!');
                isInitializing = false;
            }
        }
    }, 1000);
    
    console.log('⚡ [Self-Starter] 자동 감지 센서 활성화됨 (1초 간격 모니터링)');
})();

/**
 * Coach PC 슬롯 비우기(2026-11-01) — STELVIO 확인 팝업 후 이 Live Training Session 의 모든 슬롯 사용자 제거
 * (휴대폰 Coach 「슬롯 비우기」와 같은 clearAllBluetoothTracksData: users 삭제, 트랙 수 유지)
 */
function confirmCoachPcClearSlots() {
  const sid = typeof getBluetoothCoachSessionId === 'function' ? getBluetoothCoachSessionId()
    : (window.SESSION_ID || window.currentTrainingRoomId);
  const run = function () {
    if (typeof window.clearAllBluetoothTracksData !== 'function') {
      if (typeof window.showToast === 'function') window.showToast('슬롯 비우기 기능을 불러오지 못했습니다.', 'error');
      return;
    }
    window.clearAllBluetoothTracksData({ skipConfirm: true, roomId: sid });
  };
  const msg = '정말 슬롯을 비우시겠습니까?';
  if (typeof window.showStelvioExitConfirmPopup === 'function') {
    window.showStelvioExitConfirmPopup(run, { message: msg, cancelText: '취소', okText: '확인' });
  } else if (window.confirm(msg)) {
    run();
  }
}
if (typeof window !== 'undefined') window.confirmCoachPcClearSlots = confirmCoachPcClearSlots;


/* 2026-11-19: 관찰자 Coach(휴대폰) — 100ms 주기로 보간 시계를 읽어 경과·랩 시간을 1초 단위로 매끄럽게 갱신(값이 바뀔 때만) */
(function bluetoothCoachObserverClockRenderer() {
  var lastE = -1, lastS = -1;
  setInterval(function () {
    try {
      var c = window.__coachObsClock, st = window.bluetoothCoachState;
      if (!c || !st || st.startTime || st.trainingState !== 'running' || !c.ready()) { lastE = -1; lastS = -1; return; }
      var e = c.elapsed(), se = c.segElapsed();
      if (e == null || (e === lastE && se === lastS)) return;
      lastE = e; lastS = se;
      st.totalElapsedTime = e;
      if (se != null) st.segmentElapsedTime = se;
      updateScoreboard();
      if (se != null && typeof updateBluetoothCoachLapTime === 'function') updateBluetoothCoachLapTime();
    } catch (e) {}
  }, 100);
})();

/*
 * 2026-12-04 Coach 재접속 인계: 타이머는 시작한 화면의 메모리에만 있어, 그 화면이 닫히면 새로 접속한 Coach 는 관찰자로 남고
 * 구간이 넘어가지 않았다(휴대폰 랩카운트다운이 1에서 정지). 컨트롤러 하트비트가 8초 이상 멈추면 보고 있는 Coach 화면이 이어받는다.
 * 일시정지 중에는 타이머가 없으므로 컨트롤러가 3초마다 하트비트만 보낸다.
 */
(function bluetoothCoachTakeover() {
  var STALE_MS = 8000, PAUSED_STALE_MS = 70000, busy = false, lastBeat = 0; // 숨겨진 탭은 타이머가 분당 1회로 느려짐 → 일시정지는 70초
  function screenActive() {
    return ['bluetoothTrainingCoachScreen', 'bluetoothCoachMobileScreen'].some(function (id) {
      var el = document.getElementById(id);
      return !!(el && el.classList.contains('active'));
    });
  }
  setInterval(function () {
    var S = window.bluetoothCoachState;
    if (!S) return;
    var st = S._lastStatus;
    if (S.startTime && S.trainingState === 'paused' && Date.now() - lastBeat >= 3000) {
      lastBeat = Date.now();
      bluetoothCoachRtdbUpdate('sessions/' + getBluetoothCoachSessionId() + '/status', bluetoothCoachControllerFields()).catch(function () {});
      return;
    }
    if (busy || S.startTime || !st || !st.controllerId || document.hidden || !screenActive()) return;
    if (st.state !== 'running' && st.state !== 'paused' && st.state !== 'countdown') return;
    if (Date.now() - (S._ctlSeenAt || Date.now()) < (st.state === 'paused' ? PAUSED_STALE_MS : STALE_MS)) return;
    if (Date.now() - (S._localCountdownAt || 0) < 15000) return;
    var w = S.currentWorkout;
    if (!w || !Array.isArray(w.segments) || !w.segments.length) return;
    busy = true;
    var path = 'sessions/' + getBluetoothCoachSessionId() + '/status';
    // 서버를 한 번 더 읽어 확인 — 이 화면의 수신이 끊긴 것뿐이면 인계하지 않는다(조회 실패 시에도 인계 안 함)
    bluetoothCoachRest('GET', path, undefined, 6000).then(function (cur) {
      if (!cur || S.startTime) return;
      if (cur.state !== st.state || cur.controllerAt !== st.controllerAt || cur.controllerId !== st.controllerId) {
        S._lastStatus = cur;
        bluetoothCoachTrackController(cur);
        return;
      }
      if (cur.state === 'countdown') { // 시작 카운트다운 중 끊김: 대기 상태로 돌려 다시 시작할 수 있게
        return bluetoothCoachRtdbUpdate(path, { state: 'idle', countdownRemainingSec: null, controllerId: null, controllerAt: null });
      }
      var now = Date.now();
      var p = bluetoothCoachResumePoint(cur, w.segments, now);
      S.trainingState = cur.state;
      S.currentSegmentIndex = p.segmentIndex;
      S.totalElapsedTime = p.elapsed;
      S.segmentElapsedTime = p.segmentElapsed;
      S.startTime = now - p.elapsed * 1000;
      S.segmentStartTime = now - p.segmentElapsed * 1000;
      S.pausedTime = cur.state === 'paused' ? now : 0;
      S.segmentCountdownActive = false;
      S.countdownTriggered = Array(w.segments.length).fill(false);
      S._countdownFired = {};
      S._prevRemainMs = {};
      var seg = w.segments[p.segmentIndex] || {};
      var data = Object.assign({
        controlSeq: bluetoothCoachClaimControl(),
        segmentIndex: p.segmentIndex,
        elapsedTime: p.elapsed,
        segmentElapsedSec: p.segmentElapsed,
        segmentTargetType: seg.target_type || 'ftp_pct',
        segmentTargetValue: seg.target_value !== undefined ? seg.target_value : null
      }, bluetoothCoachControllerFields());
      bluetoothCoachRtdbUpdate(path, data).catch(function (e) { console.warn('[Bluetooth Coach] 제어 인계 전송 실패:', e); });
      var cd = document.getElementById('bluetoothCoachObserverCountdown');
      if (cd) cd.style.display = 'none';
      updateCurrentSegmentInfo();
      updateScoreboard();
      updateBluetoothCoachLapTime();
      updateBluetoothCoachTrainingButtons();
      updateWorkoutSegmentGraphForBluetoothCoach(w, p.segmentIndex);
      activateBluetoothCoachWakeLock();
      startBluetoothCoachTrainingTimer(); // paused 면 바로 반환(재개 시 시작)
      if (typeof showToast === 'function') showToast('이 화면에서 훈련 제어를 이어받았습니다.', 'success');
    }).catch(function (e) {
      console.warn('[Bluetooth Coach] 제어 인계 확인 실패:', e);
    }).finally(function () { busy = false; });
  }, 1000);
})();


/*
 * 2026-12-17: 참가자 데이터가 일정 시간 끊기면 마지막 값을 남기지 않고 파워·RPM 을 0 으로(PC·휴대폰 Coach 공통, 휴대폰은 같은 pm 값을 읽음).
 * 참가자 앱은 값이 같아도 5초마다 하트비트를 보내므로 기준은 그보다 긴 7초. 새 값이 오면 update 함수가 그대로 복구한다.
 */
(function bluetoothCoachStaleZero() {
  var STALE_MS = 7000;
  setInterval(function () {
    try {
      var S = window.bluetoothCoachState;
      if (!S || !Array.isArray(S.powerMeters)) return;
      var now = Date.now();
      S.powerMeters.forEach(function (pm) {
        if (!pm || !pm.userName || !pm.__rxAt || now - pm.__rxAt <= STALE_MS) return;
        if (!((Number(pm.currentPower) || 0) > 0 || (Number(pm.cadence) || 0) > 0)) return;
        pm.cadence = 0;
        pm.lastCadenceUpdateTime = 0;
        if (typeof updatePowerMeterNeedle === 'function') updatePowerMeterNeedle(pm.id, 0); else pm.currentPower = 0;
        pm.currentPower = 0;
        var c = document.getElementById('cadence-value-' + pm.id);
        if (c) c.textContent = '0';
      });
    } catch (e) {}
  }, 1000);
})();
