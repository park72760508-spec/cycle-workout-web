/**
 * trainingDashboardBridge.js (Dual Pipeline 업그레이드)
 * - 앱(App) vs 웹(Web) 환경 분기: isAppEnvironment 시 연결 버튼 클릭 가로채기(UI 보호)
 * - deviceConnected/deviceError 시 UI 녹색/회색 유지 + connectedDevices 반영(연결 버튼/목록 동기화)
 * - Track 1 (App): powerUpdate, trainerUpdate, speedUpdate, heartRateUpdate 파싱 → liveData + 기존 DOM 업데이트 경로 재사용
 * - 앱에서 심박 표시: heartRateUpdate 이벤트로 detail = BPM 숫자 또는 [flags, bpm] 배열 전달
 */

(function (global) {
  'use strict';

  /** 스크립트 로드 시점 값. 앱에서는 WebView 주입이 늦을 수 있으므로 런타임에 재확인 */
  var isAppEnvironment = !!(typeof global !== 'undefined' && global.ReactNativeWebView);
  function isAppEnvironmentNow() {
    try {
      return !!(typeof global !== 'undefined' && (global.ReactNativeWebView || global.StelvioInApp));
    } catch (e) {
      return false;
    }
  }
  /** 웹 환경에서 Native 전용 객체 호출 방지: 앱 환경에서만 postMessage 실행 */
  function safePostToNative(messageObj) {
    try {
      if (typeof global === 'undefined' || !global.ReactNativeWebView || typeof global.ReactNativeWebView.postMessage !== 'function') return false;
      global.ReactNativeWebView.postMessage(JSON.stringify(messageObj));
      return true;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[trainingDashboardBridge] Native postMessage failed', e);
      return false;
    }
  }

  var TARGET_SCREENS = ['trainingScreen', 'mobileDashboardScreen', 'bluetoothTrainingCoachScreen', 'bluetoothIndividualScreen', 'rrMobileScreen'];
  var AUTO_CONNECT_SENT_KEY = '_stelvioTrainingAutoConnectSent';
  /** 자동 연결 진행 중 플래그 — 사용자 수동 클릭 시 중단(Abort)용 */
  var AUTO_CONNECT_IN_PROGRESS_KEY = '_stelvioAutoConnectInProgress';
  var AUTO_CONNECT_TIMEOUT_MS = 20000;
  var _autoConnectTimeoutId = null;
  /** 브릿지 미주입 시 재시도 간격(ms). 앱에서 ReactNativeWebView가 늦게 들어올 수 있음 */
  var AUTO_CONNECT_RETRY_DELAYS_MS = [100, 300, 600, 1000, 2000];
  var _autoConnectRetryCount = 0;
  /** REQUEST_AUTO_CONNECT 전송 전 대기(ms). 앱/WebView가 메시지 수신 준비될 시간 확보 */
  var AUTO_CONNECT_SEND_DELAY_MS = 350;

  /** 파워/케이던스 소스 선택: 'powerMeter' | 'trainer' | null(미선택). 파워미터·스마트트레이너 동시 연결 시 팝업으로 선택 */
  var POWER_CADENCE_SOURCE_KEY = '_stelvioPowerCadenceSource';

  /**
   * 순간 끊김 디바운스: deviceError 수신 후 이 시간(ms) 이내에 deviceConnected 오면 해제로 간주하지 않음.
   * 15초: 일시 끊김과 실제 방전/이탈 구분, 재연결 여유 확보.
   */
  var DISCONNECT_DEBOUNCE_MS = 15000;
  var _disconnectDebounceTimers = {};

  var DEVICE_UI_MAP = {
    hr: [
      { item: 'trainingScreenBluetoothHRItem', status: 'trainingScreenHeartRateStatus' },
      { item: 'mobileBluetoothHRItem', status: 'mobileHeartRateStatus' }
    ],
    heartRate: [
      { item: 'trainingScreenBluetoothHRItem', status: 'trainingScreenHeartRateStatus' },
      { item: 'mobileBluetoothHRItem', status: 'mobileHeartRateStatus' }
    ],
    power: [
      { item: 'trainingScreenBluetoothPMItem', status: 'trainingScreenPowerMeterStatus' },
      { item: 'mobileBluetoothPMItem', status: 'mobilePowerMeterStatus' }
    ],
    powerMeter: [
      { item: 'trainingScreenBluetoothPMItem', status: 'trainingScreenPowerMeterStatus' },
      { item: 'mobileBluetoothPMItem', status: 'mobilePowerMeterStatus' }
    ],
    speed: [
      { item: 'trainingScreenBluetoothSpeedItem', status: 'trainingScreenSpeedStatus' },
      { item: 'mobileBluetoothSpeedItem', status: 'mobileSpeedStatus' },
      { item: 'indiv-bluetoothSpeedItem', status: 'indiv-speedStatus' }
    ],
    trainer: [
      { item: 'trainingScreenBluetoothTrainerItem', status: 'trainingScreenTrainerStatus' },
      { item: 'mobileBluetoothTrainerItem', status: 'mobileTrainerStatus' }
    ]
  };

  var deviceErrorHandlerRef = null;
  var deviceConnectedHandlerRef = null;
  var autoConnectStateHandlerRef = null;
  var powerUpdateHandlerRef = null;
  var trainerUpdateHandlerRef = null;
  var speedUpdateHandlerRef = null;
  var speedDataHandlerRef = null;
  var heartRateUpdateHandlerRef = null;

  /** deviceType(앱) → connectedDevices 키 (heartRate, trainer, powerMeter, speed). 다중 센서 개별 반영. smartrola → trainer 매핑 */
  function toConnectedDevicesKey(deviceType) {
    var t = String(deviceType || '').toLowerCase();
    if (t === 'hr' || t === 'heartrate') return 'heartRate';
    if (t === 'power' || t === 'powermeter') return 'powerMeter';
    if (t === 'trainer' || t === 'smartrola') return 'trainer';
    if (t === 'speed') return 'speed';
    return deviceType;
  }

  /** CSC 속도 계산용 이전 휠 데이터 (평로라 규격 재사용) */
  var _lastWheelData = { rev: null, time: null };
  var DEFAULT_WHEEL_CIRCUMFERENCE_MM = 2096;
  /** 파워미터 케이던스 계산용 크랭크 데이터 (앱 powerUpdate 시 케이던스 반영) */
  var _lastCrankDataBridge = {};

  function isTargetScreen(screenId) {
    return TARGET_SCREENS.indexOf(screenId) !== -1;
  }

  function wasOnTargetScreen(prevScreen) {
    return prevScreen != null && isTargetScreen(prevScreen);
  }

  /**
   * 원시 배열을 DataView로 변환 (앱에서 [0, 24, ...] 형태로 전달)
   */
  function arrayToDataView(arr) {
    if (!arr || !arr.length) return null;
    var buf = new ArrayBuffer(arr.length);
    var view = new Uint8Array(buf);
    for (var i = 0; i < arr.length; i++) view[i] = arr[i] & 0xff;
    return new DataView(buf);
  }

  /**
   * liveData 반영 후 기존 화면 업데이트 경로 호출 (훈련화면, 모바일대시보드, bluetoothIndividual)
   */
  function applyLiveDataToScreen() {
    try {
      if (typeof global.updateTrainingDisplay === 'function') global.updateTrainingDisplay();
      if (typeof global.updateMobileDashboardData === 'function') global.updateMobileDashboardData();
      if (typeof global.updateDashboard === 'function') global.updateDashboard();
      // 속도계 원호: liveData.speed 반영 (모바일·bluetoothIndividualScreen 동일 적용)
      if (typeof global.updateMobileSpeedArc === 'function') global.updateMobileSpeedArc();
      if (typeof global.updateIndivSpeedArc === 'function') global.updateIndivSpeedArc();
    } catch (err) {
      if (console && console.warn) console.warn('[trainingDashboardBridge] applyLiveDataToScreen failed', err);
    }
  }

  // ---------- Track 1 (App) 전용 파서 ----------

  /**
   * powerUpdate: BLE Cycling Power (0x1818/0x2a63) 규격
   * Flags(2) + Instantaneous Power(2) + [선택: Pedal 0x01, Torque 0x04, Wheel 0x10, Crank 0x20]
   * 앱에서 파워미터 데이터 수신 시 파워+케이던스 모두 반영 (웹 bluetooth.js handlePowerMeterData와 동일)
   */
  function parsePowerUpdate(detail) {
    if (global[POWER_CADENCE_SOURCE_KEY] === 'trainer') return;
    var arr = detail;
    if (!Array.isArray(arr) || arr.length < 4) return;
    var dv = arrayToDataView(arr);
    if (!dv) return;
    var off = 0;
    var flags = dv.getUint16(off, true); off += 2;
    var instPower = dv.getInt16(off, true); off += 2;
    if (Number.isNaN(instPower)) return;
    if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    global.liveData.power = instPower;
    global._lastPowerUpdateTime = Date.now();
    if (instPower > 0) global._lastPowerNonZeroTime = Date.now();
    if (typeof global.addPowerToBuffer === 'function') global.addPowerToBuffer(instPower);
    if (global.ergController && typeof global.ergController.updatePower === 'function') {
      global.ergController.updatePower(instPower);
    }
    if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('power', instPower);
    // 선택 필드 스킵 후 Crank Revolution Data(0x0020) 파싱 — 케이던스 반영
    if (flags & 0x0001) off += 1;
    if (flags & 0x0004) off += 2;
    if (flags & 0x0010) off += 6;
    if (flags & 0x0020 && arr.length >= off + 4) {
      var cumulativeCrankRevolutions = dv.getUint16(off, true); off += 2;
      var lastCrankEventTime = dv.getUint16(off, true); off += 2;
      var deviceKey = 'powerMeter'; // 파워미터 데이터(스마트로라와 함께 연결돼도 파워미터 기준)
      var lastData = _lastCrankDataBridge[deviceKey];
      if (lastData && lastCrankEventTime !== lastData.lastCrankEventTime) {
        var timeDiff = lastCrankEventTime - lastData.lastCrankEventTime;
        if (timeDiff < 0) timeDiff += 65536;
        var revDiff = cumulativeCrankRevolutions - lastData.cumulativeCrankRevolutions;
        if (revDiff < 0) revDiff += 65536;
        if (timeDiff > 0 && revDiff > 0) {
          var timeInSeconds = timeDiff / 1024.0;
          var cadence = Math.round((revDiff / timeInSeconds) * 60);
          if (cadence > 0 && cadence <= 250) {
            global.liveData.cadence = cadence;
            if (!global._lastCadenceUpdateTime) global._lastCadenceUpdateTime = {};
            global._lastCadenceUpdateTime[deviceKey] = Date.now();
            if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('cadence', cadence);
          }
        }
      }
      _lastCrankDataBridge[deviceKey] = { cumulativeCrankRevolutions: cumulativeCrankRevolutions, lastCrankEventTime: lastCrankEventTime };
    }
    applyLiveDataToScreen();
  }

  /**
   * trainerUpdate: FTMS (0x1826/0x2ad2) 규격
   * Flags(2), Instantaneous Speed(2), [Avg Speed], [Cadence], [Avg Cadence], [Total Distance], [Resistance], [Power]
   */
  function parseTrainerUpdate(detail) {
    var arr = detail;
    if (!Array.isArray(arr) || arr.length < 4) return;
    var dv = arrayToDataView(arr);
    if (!dv) return;
    var usePowerCadence = global[POWER_CADENCE_SOURCE_KEY] !== 'powerMeter';
    var off = 0;
    var flags = dv.getUint16(off, true); off += 2;
    var speedRaw = dv.getUint16(off, true); off += 2;
    var speedKmh = speedRaw / 100.0;
    if (flags & 0x0002) off += 2;
    if (flags & 0x0004) {
      var cadenceRaw = dv.getUint16(off, true); off += 2;
      var rpm = Math.round(cadenceRaw * 0.5);
      if (usePowerCadence) {
        if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
        global.liveData.cadence = rpm;
        if (!global._lastCadenceUpdateTime) global._lastCadenceUpdateTime = {};
        global._lastCadenceUpdateTime.trainer = Date.now();
        if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('cadence', rpm);
      }
    }
    if (flags & 0x0008) off += 2;
    if (flags & 0x0010) off += 3;
    if (flags & 0x0020) off += 2;
    if (flags & 0x0040) {
      var p = dv.getInt16(off, true);
      if (!Number.isNaN(p) && usePowerCadence) {
        if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
        global.liveData.power = p;
        global._lastPowerUpdateTime = Date.now();
        if (p > 0) global._lastPowerNonZeroTime = Date.now();
        if (typeof global.addPowerToBuffer === 'function') global.addPowerToBuffer(p);
        if (global.ergController && typeof global.ergController.updatePower === 'function') {
          global.ergController.updatePower(p);
        }
        if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('power', p);
      }
    }
    if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    global.liveData.speed = speedKmh;
    global._lastSpeedUpdateTime = Date.now();
    if (typeof window !== 'undefined') window._lastSpeedUpdateTime = global._lastSpeedUpdateTime;
    applyLiveDataToScreen();
  }

  /**
   * speedUpdate: CSC (0x1816/0x2a5b) 규격
   * Flags(1), [Wheel rev(4) + Last wheel time(2)], [Crank rev(2) + Last crank time(2)]
   * 속도: 평로라 대회용 계산(회전수 기반) 또는 누적 휠 회전수 기반
   */
  function parseSpeedUpdate(detail) {
    var arr = detail;
    if (!Array.isArray(arr) || arr.length < 1) return;
    var dv = arrayToDataView(arr);
    if (!dv) return;
    var off = 0;
    var flags = dv.getUint8(off); off += 1;
    if (flags & 0x01 && arr.length >= 7) {
      var currentRev = dv.getUint32(off, true); off += 4;
      var currentTime = dv.getUint16(off, true); off += 2;
      var last = _lastWheelData;
      if (last.rev !== null && last.time !== null) {
        var revDiff = currentRev - last.rev;
        var timeDiff = currentTime - last.time;
        if (revDiff < 0) revDiff += 4294967296;
        if (timeDiff < 0) timeDiff += 65536; // 16비트 롤오버 보정 (Last Wheel Event Time uint16)
        if (timeDiff > 0 && revDiff > 0) {
          // (바퀴 차이 * 둘레 mm / 1000) = 이동 거리(m), (시간 차이 / 1024) = 걸린 시간(초), m/s → km/h * 3.6
          var wheelMm = (global.StelvioDeviceBridgeStorage && global.StelvioDeviceBridgeStorage.getWheelCircMm) ? global.StelvioDeviceBridgeStorage.getWheelCircMm() : DEFAULT_WHEEL_CIRCUMFERENCE_MM; // 설정의 바퀴 사이즈
          var speedKmh = (revDiff * wheelMm * 1024 * 3.6) / (timeDiff * 1000);
          if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
          global.liveData.speed = Math.min(speedKmh, 999);
          global._lastSpeedUpdateTime = Date.now();
          if (typeof window !== 'undefined') window._lastSpeedUpdateTime = global._lastSpeedUpdateTime;
          applyLiveDataToScreen();
        }
      }
      _lastWheelData = { rev: currentRev, time: currentTime };
    }
    if (flags & 0x02 && arr.length >= off + 4) {
      var crankRev = dv.getUint16(off, true); off += 2;
      var crankTime = dv.getUint16(off, true); off += 2;
      if (!global._lastCrankData) global._lastCrankData = {};
      var deviceKey = 'speedSensor';
      var lastData = global._lastCrankData[deviceKey];
      if (lastData && crankTime !== lastData.lastCrankEventTime) {
        var timeDiff = crankTime - lastData.lastCrankEventTime;
        if (timeDiff < 0) timeDiff += 65536; // 16비트 롤오버 보정
        var revDiff = crankRev - lastData.cumulativeCrankRevolutions;
        if (revDiff < 0) revDiff += 65536;
        if (timeDiff > 0 && revDiff > 0) {
          var timeInSeconds = timeDiff / 1024.0;
          var cadence = Math.round((revDiff / timeInSeconds) * 60);
          if (cadence > 0 && cadence <= 250 && global.liveData) {
            global.liveData.cadence = cadence;
            if (!global._lastCadenceUpdateTime) global._lastCadenceUpdateTime = {};
            global._lastCadenceUpdateTime.speedSensor = Date.now();
            if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('cadence', cadence);
            applyLiveDataToScreen();
          }
        }
      }
      global._lastCrankData[deviceKey] = { cumulativeCrankRevolutions: crankRev, lastCrankEventTime: crankTime };
    }
  }

  // ---------- 연결 버튼 클릭 가로채기 (앱 환경) ----------

  var _originalConnectMobileBluetoothDevice = null;

  /** 훈련 화면에서 연결 버튼 클릭 시: Device Settings를 오버레이 팝업으로 표시 (화면 이탈 없음) */
  function openDeviceSettingPopup() {
    var overlay = document.getElementById('deviceSettingOverlay');
    var popupContent = document.getElementById('deviceSettingPopupContent');
    var screenEl = document.getElementById('deviceSettingScreen');
    if (!overlay || !popupContent || !screenEl) return;
    var container = screenEl.querySelector('.connection-main-container');
    if (!container) return;
    popupContent.innerHTML = '';
    popupContent.appendChild(container);
    var backBtn = container.querySelector('.connection-header button[aria-label="뒤로 가기"], .connection-header button[onclick*="basecamp"]');
    if (backBtn) {
      backBtn._originalOnClick = backBtn.onclick;
      backBtn.onclick = function () { if (typeof global.closeDeviceSettingPopup === 'function') global.closeDeviceSettingPopup(); };
    }
    overlay.style.display = 'flex';
    overlay.setAttribute('aria-hidden', 'false');
    if (typeof global.StelvioDeviceSettings !== 'undefined' && typeof global.StelvioDeviceSettings.refreshDeviceSettingCards === 'function') {
      global.StelvioDeviceSettings.refreshDeviceSettingCards();
    }
  }

  function closeDeviceSettingPopup() {
    if (isAppEnvironmentNow() && typeof safePostToNative === 'function') {
      safePostToNative({ type: 'ABORT_AUTO_CONNECT' });
    }
    var overlay = document.getElementById('deviceSettingOverlay');
    var popupContent = document.getElementById('deviceSettingPopupContent');
    var screenEl = document.getElementById('deviceSettingScreen');
    if (!overlay || !popupContent || !screenEl) return;
    var container = popupContent.querySelector('.connection-main-container');
    if (container) {
      var backBtn = container.querySelector('.connection-header button[aria-label="뒤로 가기"], .connection-header button[onclick*="basecamp"]');
      if (backBtn && backBtn._originalOnClick != null) {
        backBtn.onclick = backBtn._originalOnClick;
      }
      screenEl.appendChild(container);
    }
    overlay.style.display = 'none';
    overlay.setAttribute('aria-hidden', 'true');
    if (global.self !== global.top) {
      try { global.parent.postMessage({ type: 'CLOSE_DEVICE_SETTINGS_OVERLAY' }, '*'); } catch (e) {}
    }
  }

  var _interceptConnectButtonDone = false;
  /** 앱 환경: 연결 버튼 클릭 시 자동 연결 중단 후 Device Settings를 오버레이 팝업으로 표시 */
  function interceptConnectButton() {
    if (_interceptConnectButtonDone) return;
    if (!isAppEnvironmentNow()) return;
    _interceptConnectButtonDone = true;
    var origToggle = global.toggleBluetoothDropdown;
    var origMobileToggle = global.toggleMobileBluetoothDropdown;
    if (typeof origToggle === 'function') {
      global.toggleBluetoothDropdown = function (context) {
        abortAutoConnect();
        if (typeof global.openDeviceSettingPopup === 'function') {
          global.openDeviceSettingPopup();
        } else if (typeof global.showScreen === 'function') {
          global.showScreen('deviceSettingScreen');
        } else {
          origToggle(context);
        }
      };
    }
    if (typeof origMobileToggle === 'function') {
      global.toggleMobileBluetoothDropdown = function () {
        abortAutoConnect();
        if (typeof global.openDeviceSettingPopup === 'function') {
          global.openDeviceSettingPopup();
        } else if (typeof global.showScreen === 'function') {
          global.showScreen('deviceSettingScreen');
        } else {
          origMobileToggle();
        }
      };
    }
    _originalConnectMobileBluetoothDevice = global.connectMobileBluetoothDevice;
    if (typeof _originalConnectMobileBluetoothDevice === 'function') {
      global.connectMobileBluetoothDevice = function (deviceType, savedDeviceId) {
        abortAutoConnect();
        if (typeof global.openDeviceSettingPopup === 'function') {
          global.openDeviceSettingPopup();
        } else if (typeof global.showScreen === 'function') {
          global.showScreen('deviceSettingScreen');
        } else {
          _originalConnectMobileBluetoothDevice(deviceType, savedDeviceId);
        }
        return Promise.resolve();
      };
    }
  }

  // ---------- REQUEST_AUTO_CONNECT / 앱 '연결 중' 신호 / deviceConnected ----------
  // 훈련 화면 진입 시 앱에 REQUEST_AUTO_CONNECT 전송 → 앱이 기억한 기기로 자동 연결.
  // 앱에서 '연결 중' 신호(stelvio-auto-connect-state)가 오면 버튼 옆에 상태 표시, 성공 시 deviceConnected로 데이터 노출.
  // 수동: 연결 버튼 클릭 시 목록(드롭다운) 유지, 목록에서 기기 클릭 시만 상세 연결 흐름.

  /** 연결 버튼 왼쪽에 '연결 중...' + 로딩 인디케이터 표시 (O 연결중,, [연결 버튼] 형태) */
  /** 2026-12-11 심박계 + (파워미터 | 스마트로라) 연결 중에는 '연결 중...'·대기 배지를 모두 숨김(끊긴 부가 기기 재연결·세션 상태와 무관) */
  /** 이번 훈련 화면 진입 이후 연결됐다가 끊긴(재연결 대상) 저장 기기가 있는지 — 있으면 핵심 기기가 연결돼 있어도 재연결 중 배지를 보여준다 */
  function hasDroppedDevices() {
    var s = _acSession, c = global.connectedDevices || {};
    if (!s || !s.drop) return false;
    return Object.keys(s.drop).some(function (t) { return !c[AUTO_CONNECT_TYPE_KEY[t]]; });
  }
  global.stelvioHasDroppedDevices = hasDroppedDevices;
  function hideAllConnectBadges() {
    var list = document.querySelectorAll('.stelvio-auto-connect-status-wrap');
    for (var i = 0; i < list.length; i++) {
      if (list[i].style.display !== 'none') list[i].style.display = 'none';
      var t = list[i].querySelector('.stelvio-auto-connect-status'); if (t && t.textContent) t.textContent = '';
    }
    var btns = document.querySelectorAll('.auto-connecting');
    for (var j = 0; j < btns.length; j++) {
      btns[j].classList.remove('auto-connecting');
      var sp = btns[j].querySelector('span'); if (sp && sp.textContent === '연결중') sp.textContent = '연결';
    }
  }
  function setAutoConnectStatusNextToButton(buttonEl, show, text) {
    if (show && isCoreConnected() && !hasDroppedDevices()) { show = false; hideAllConnectBadges(); }
    if (!buttonEl || !buttonEl.parentNode) return;
    var statusId = buttonEl.id ? 'stelvio-auto-connect-wrap-' + buttonEl.id : null;
    var wrapEl = statusId ? document.getElementById(statusId) : buttonEl.parentNode.querySelector('.stelvio-auto-connect-status-wrap');
    if (show && text) {
      if (!wrapEl) {
        wrapEl = document.createElement('span');
        // 헤더 붉은 구분선 아래 오른쪽 끝 배지(헤더를 찾지 못하면 기존처럼 버튼 왼쪽)
        var acHost = buttonEl.closest ? buttonEl.closest('.mobile-dashboard-header, .enhanced-training-user-info, .indiv-header') : null;
        wrapEl.className = 'stelvio-auto-connect-status-wrap' + (acHost ? ' stelvio-ac-badge' : '');
        if (statusId) wrapEl.id = statusId;
        if (!acHost) wrapEl.style.cssText = 'display:inline-flex;align-items:center;margin-right:8px;white-space:nowrap;gap:6px;';
        var spinner = document.createElement('span');
        spinner.className = 'stelvio-auto-connect-spinner';
        spinner.setAttribute('aria-hidden', 'true');
        var textEl = document.createElement('span');
        textEl.className = 'stelvio-auto-connect-status';
        wrapEl.appendChild(spinner);
        wrapEl.appendChild(textEl);
        if (acHost) { acHost.classList.add('stelvio-ac-host'); acHost.appendChild(wrapEl); }
        else buttonEl.parentNode.insertBefore(wrapEl, buttonEl);
      }
      var textNode = wrapEl.querySelector('.stelvio-auto-connect-status');
      if (textNode) textNode.textContent = text;
      wrapEl.style.display = '';
    } else if (wrapEl) {
      wrapEl.style.display = 'none';
      var t = wrapEl.querySelector('.stelvio-auto-connect-status');
      if (t) t.textContent = '';
    }
  }

  /** 연결 버튼 문구 + 버튼 옆 상태 표시 (연결중 / 연결). 앱 'connecting' 시 '연결 중...' + 로딩 인디케이터 */
  function setConnectButtonConnectingLabel(connecting) {
    // 2026-12-10 심박계+파워미터(스마트로라)가 연결돼 있고 끊긴 기기가 없거나 10분 연결 대기가 끝났으면 '연결 중...' 배지를 띄우지 않는다
    if (connecting && shouldHideConnectingBadge()) connecting = false;
    var mobileBtn = document.getElementById('mobileBluetoothConnectBtn');
    var tsBtn = document.getElementById('trainingScreenBluetoothConnectBtn');
    var label = connecting ? '연결중' : '연결';
    var statusText = connecting ? '연결 중...' : '';
    if (mobileBtn) {
      var span = mobileBtn.querySelector('span');
      if (span) span.textContent = label;
      mobileBtn.classList.toggle('auto-connecting', !!connecting);
      setAutoConnectStatusNextToButton(mobileBtn, !!connecting, statusText);
    }
    var rrmBtn = document.getElementById('rrmConnectBtn');          // STELVIO Race 휴대폰 화면: 연결중 ↔ 연결 라벨
    if (rrmBtn) {
      var spanRrm = rrmBtn.querySelector('span');
      if (spanRrm) spanRrm.textContent = label;
      rrmBtn.classList.toggle('auto-connecting', !!connecting);
    }
    if (tsBtn) {
      var spanTs = tsBtn.querySelector('span');
      if (spanTs) spanTs.textContent = label;
      tsBtn.classList.toggle('auto-connecting', !!connecting);
      setAutoConnectStatusNextToButton(tsBtn, !!connecting, statusText);
    }
  }

  /** 자동 연결 진행 종료(성공/실패/타임아웃): 플래그 해제, 버튼 문구 복구, UI 갱신 */
  function clearAutoConnectInProgress() {
    if (_autoConnectTimeoutId != null) {
      clearTimeout(_autoConnectTimeoutId);
      _autoConnectTimeoutId = null;
    }
    global[AUTO_CONNECT_IN_PROGRESS_KEY] = false;
    setConnectButtonConnectingLabel(false);
    if (typeof global.updateMobileBluetoothConnectionStatus === 'function') {
      global.updateMobileBluetoothConnectionStatus();
    }
  }

  /** 사용자 수동 연결 버튼 클릭 시 호출: 자동 연결 즉시 중단 후 수동 검색(Device Settings)으로 유도 */
  function abortAutoConnect() {
    pauseAutoConnectSession(); // 수동 연결로 넘어가면 자동 연결은 1분 쉼
    if (!global[AUTO_CONNECT_IN_PROGRESS_KEY]) return;
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] AUTO_CONNECT aborted by user');
    }
    try {
      safePostToNative({ type: 'ABORT_AUTO_CONNECT' });
    } catch (e) {}
    clearAutoConnectInProgress();
  }

  /**
   * 훈련 화면 진입 시 앱에 자동 연결 요청. (앱 WebView 전용 — 웹 전용에서는 표시/요청 없음)
   * - 진입 시 즉시 '연결중' 표시(낙관적). ReactNativeWebView가 없으면 재시도(100,300,600,1000,2000ms).
   */
  function sendRequestAutoConnect(onlyType, quiet) {
    if (!isAppEnvironmentNow()) return;
    _autoConnectRetryCount = 0;
    global[AUTO_CONNECT_IN_PROGRESS_KEY] = true;
    if (!quiet) setConnectButtonConnectingLabel(true); // quiet: 스마트로라·속도계 등 백그라운드 시도는 '연결 중' 표시 없이
    if (_autoConnectTimeoutId != null) clearTimeout(_autoConnectTimeoutId);
    _autoConnectTimeoutId = setTimeout(function () {
      _autoConnectTimeoutId = null;
      if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) {
        clearAutoConnectInProgress();
      }
    }, AUTO_CONNECT_TIMEOUT_MS);

    function tryPost() {
      var post = isAppEnvironmentNow();
      if (!post) {
        var idx = _autoConnectRetryCount;
        if (idx < AUTO_CONNECT_RETRY_DELAYS_MS.length) {
          var delay = AUTO_CONNECT_RETRY_DELAYS_MS[idx];
          _autoConnectRetryCount += 1;
          if (typeof console !== 'undefined' && console.log) {
            console.log('[trainingDashboardBridge] ReactNativeWebView 대기 중, ' + delay + 'ms 후 재시도 (' + (_autoConnectRetryCount) + '/' + AUTO_CONNECT_RETRY_DELAYS_MS.length + ')');
          }
          setTimeout(tryPost, delay);
          return;
        }
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[trainingDashboardBridge] sendRequestAutoConnect: 재시도 후에도 ReactNativeWebView 없음');
        }
        return;
      }
      _autoConnectRetryCount = 0;
      function doSend() {
        try {
          var payload = { type: 'REQUEST_AUTO_CONNECT' };
          if (global.StelvioDeviceBridgeStorage && typeof global.StelvioDeviceBridgeStorage.loadSavedDevices === 'function') {
            var saved = global.StelvioDeviceBridgeStorage.loadSavedDevices();
            if (saved && typeof saved === 'object' && Object.keys(saved).length > 0) {
              payload.devices = {};
              var names = (typeof global.StelvioDeviceBridgeStorage.loadSavedDeviceNames === 'function')
                ? global.StelvioDeviceBridgeStorage.loadSavedDeviceNames() : {};
              var list = [];
              var keys = onlyType ? [onlyType] : ['hr', 'power', 'trainer', 'speed']; // onlyType: 기기 1대만 요청(번갈아 시도)
              for (var i = 0; i < keys.length; i++) {
                var k = keys[i];
                if ((global.connectedDevices || {})[AUTO_CONNECT_TYPE_KEY[k]]) continue; // 이미 연결된 종류는 보내지 않음
                var SB = global.StelvioDeviceBridgeStorage;
                var picks = SB.pickAutoConnectEntries ? SB.pickAutoConnectEntries(k) : []; // 다중 앱: 저장 기기 전부, 구앱: 시도마다 1대 회전
                if (!picks.length && saved[k]) picks = [{ id: saved[k] }];
                if (!picks.length) continue;
                payload.devices[k] = picks[0].id;
                if (k === 'trainer') payload.devices.smartrola = picks[0].id;
                for (var pi = 0; pi < picks.length; pi++) {
                  list.push({
                    deviceType: k,
                    deviceId: picks[pi].id,
                    deviceName: picks[pi].name || ((names && names[k] && pi === 0) ? names[k] : '')
                  });
                }
              }
              if (list.length > 0) payload.devicesList = list;
              if (names && typeof names === 'object') payload.deviceNames = names;
            }
          }
          if (safePostToNative(payload)) {
            global[AUTO_CONNECT_SENT_KEY] = true;
            if (typeof console !== 'undefined' && console.log) {
              console.log('[trainingDashboardBridge] REQUEST_AUTO_CONNECT 발송됨', payload);
            }
          }
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[trainingDashboardBridge] REQUEST_AUTO_CONNECT postMessage failed', e);
          }
        }
      }
      if (AUTO_CONNECT_SEND_DELAY_MS > 0) {
        setTimeout(doSend, AUTO_CONNECT_SEND_DELAY_MS);
      } else {
        doSend();
      }
    }
    tryPost();
  }

  /*
   * 2026-11-01 연결 대기 10분: 훈련 화면 진입 후 심박계 + 파워미터(또는 스마트로라)가 모두 연결될 때까지 최대 10분 동안
   * 앱에 자동 연결을 다시 요청한다. 기기 전원을 늦게 켜도(연결 준비가 늦어도) 그때 연결되도록.
   *  - 앱의 한 번 시도(아이폰: 기기당 15초)가 끝나면 20초 간격으로 다시 요청, 이미 연결된 기기는 앱이 건너뜀
   *  - 끝나는 조건: 목표 기기 연결 · 훈련 화면을 떠남 · 사용자가 연결 버튼(수동 연결) · 10분 경과(남은 연결 시도 취소)
   */
  var AUTO_CONNECT_WINDOW_MS = 10 * 60 * 1000;
  var AUTO_CONNECT_RESEND_MS = 20000;
  /*
   * 기기별 번갈아 연결(2026-11-01, 안드로이드·아이폰 공통 — 순서는 웹이 정하고 앱은 요청받은 1대만 연결)
   *  - 저장된 기기(심박계·파워미터·스마트로라·속도계)만, 종류마다 따로 연결(파워미터와 스마트로라도 둘 다)
   *  - 한 번에 1대만 요청 → 30초 안에 연결 안 되면 취소(ABORT) 후 다음 기기. 안드로이드는 없는 기기를 시간 제한 없이
   *    기다려 다음 기기를 못 하던 문제(심박계를 두고 오면 파워미터도 연결 안 됨) 해결.
   *    (연결 후 서비스 확인·센서 준비에 약 7초 → 시도 시간 30초)
   *  - 훈련 화면 진입 후 10분: 저장된 모든 기기 시도('연결 대기 중 · N분' 표시는 심박계·파워미터가 남았을 때만)
   *  - 10분 이후에도 화면에 있는 동안: 이번 훈련에서 연결됐다가 끊긴 기기만 계속 시도(표시 없음). 한 번도 연결 안 된 속도계·스마트로라는 10분 후 시도 안 함
   */
  var AUTO_CONNECT_ATTEMPT_MS = 30000;
  var AUTO_CONNECT_ORDER = ['hr', 'power', 'trainer', 'speed'];
  var AUTO_CONNECT_TYPE_KEY = { hr: 'heartRate', power: 'powerMeter', trainer: 'trainer', speed: 'speed' };
  var AUTO_CONNECT_INTERMITTENT = { trainer: true, speed: true };
  var _acSession = null;
  var _screenKillAt = 0; // 화면 판정 실패로 연결 세션/대기 목록을 끊은 시각 — 워치독이 훈련 화면이 다시 보이면 복구
  /*
   * 2026-11-21 저장 기기 상시 대기 연결(앱): 훈련 화면에 있는 동안 저장된 기기(미연결 종류)를 앱이 OS에 '대기 연결'로 걸어둔다.
   * 폰 설정의 페어링 기기처럼 기기 전원이 켜지는 순간 자동 연결 — 위의 번갈아 시도(30초씩)를 기다리지 않는다.
   * 웹은 30초마다 목록을 갱신(앱은 90초 갱신이 없으면 스스로 해제), 훈련 화면을 떠나면 즉시 해제 요청.
   */
  var WATCH_KEEPALIVE_MS = 30000;
  /*
   * 테스트 빌드 전용 진단 표시(앱이 window.StelvioBleDiagOn=true 로 켬): 앱의 BLE 자동 연결 상태·최근 로그를
   * 화면 왼쪽 아래에 작게 표시 — 스크린샷만으로 어디서 막히는지 확인. 배포 빌드에서는 표시되지 않음.
   */
  global.addEventListener('stelvioBleDiag', function (ev) {
    try {
      if (!global.StelvioBleDiagOn) return;
      var el = document.getElementById('stelvioBleDiag');
      if (!el) {
        el = document.createElement('div');
        el.id = 'stelvioBleDiag';
        el.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:2147483001;max-width:92vw;padding:4px 6px;border-radius:6px;' +
          'background:rgba(0,0,0,.72);color:#7CFC9A;font:10px/1.35 ui-monospace,Menlo,monospace;pointer-events:none;white-space:pre-wrap;';
        document.body.appendChild(el);
      }
      var d = ev && ev.detail ? ev.detail : {};
      var active = getActiveScreenId();
      el.style.display = (active && isTargetScreen(active)) ? 'block' : 'none';
      el.textContent = (d.state || '') + '\n' + (d.lines || []).join('\n');
    } catch (e) {}
  });
  /**
   * 앱(상시 대기)에 내려보내는 원격 설정 — 검색 주기·시간을 앱 재배포 없이 웹에서 조정한다(앱 새 빌드부터 적용, 이전 빌드는 무시).
   * tiers: [훈련 진입 후 N초 미만, 검색 간격(초), 검색 시간(초)] / tail: 마지막 구간 이후 단계별 간격(초)
   */
  var WATCH_CFG = { tiers: [[180, 10, 8], [300, 20, 14], [600, 30, 18]], tail: [20, 60, 120], manualGuardMs: 16000, iosPhase1Ms: 300000, ttlMs: 90000, contFilter: false }; // contFilter:false = 초반 5분 연속 스캔을 서비스 필터 없이(광고에 1816 이 없는 센서도 이름·ID 로 매칭). 새 앱 빌드부터 적용
  /** 심박계 + (파워미터 또는 스마트로라, Race 화면은 속도계센서) 가 연결되면 10분 집중 연결을 1분 주기로 완화 (핵심 기기가 갖춰졌으니 발열·배터리 절감) */
  function isCoreConnected() {
    var c = global.connectedDevices || {};
    // STELVIO Race(rrMobileScreen)는 심박계 + 속도계센서, 그 외 훈련 화면은 심박계 + (파워미터 또는 스마트로라)
    if (getActiveScreenId() === 'rrMobileScreen') return !!(c.heartRate && c.speed);
    return !!(c.heartRate && (c.powerMeter || c.trainer));
  }
  var WATCH_CFG_RELAXED = { tiers: [[600, 60, 8]], tail: [60, 120, 120], manualGuardMs: 16000, iosPhase1Ms: 300000, ttlMs: 90000, contMs: 0, contFilter: false };
  var _watchTimer = null;
  var _watchSentStop = false; // 조용 모드 진입 시 STOP 을 이미 보냈는지
  function sendWatchSavedDevices() {
    if (!isAppEnvironmentNow()) return;
    var sess = _acSession;
    if (sess && Date.now() < (sess.pauseUntil || 0)) return; // 수동 연결 중에는 갱신 보류
    var S = global.StelvioDeviceBridgeStorage;
    if (!S || typeof S.loadSavedDevices !== 'function') return;
    var saved = S.loadSavedDevices();
    if (!saved || typeof saved !== 'object') return;
    var names = typeof S.loadSavedDeviceNames === 'function' ? S.loadSavedDeviceNames() : {};
    var c = global.connectedDevices || {};
    var list = [];
    if (!sess) return; // 세션이 없으면(종료됨) 목록을 보내지 않음
    // 핵심 기기 연결 + 끊김 없음: 빈 목록 대신 STOP 을 한 번만 보낸다(침묵하면 앱 감독이 90초 뒤 다시 검색을 시작함). 끊기면 아래에서 다시 목록 전송
    if (isConnectLogicQuiet(sess)) {
      if (!_watchSentStop) { _watchSentStop = true; safePostToNative({ type: 'STOP_WATCH_SAVED_DEVICES' }); }
      return;
    }
    _watchSentStop = false;
    var inWin = (Date.now() - sess.start) < (sess.windowMs || AUTO_CONNECT_WINDOW_MS);
    AUTO_CONNECT_ORDER.forEach(function (k) {
      if (!saved[k] || c[AUTO_CONNECT_TYPE_KEY[k]]) return;
      // 10분 이후에는 이번 훈련에서 연결됐다가 끊긴 기기만 대기(발열 절감)
      if (!inWin && !(sess && (sess.seen[k] || sess.drop[k]))) return;
      // 앱은 타입당 첫 기기만 대기 → 전송마다 1대씩 돌려가며 모든 저장 기기가 대기 시간을 갖게 함 (전송 간격 = WATCH_KEEPALIVE_MS)
      var picks = S.pickAutoConnectEntries ? S.pickAutoConnectEntries(k, 'w') : [];
      if (S.bumpAutoConnectAttempt) S.bumpAutoConnectAttempt(k, 'w'); // 다중 앱 모드에서는 내부적으로 무시됨
      if (!picks.length) picks = [{ id: saved[k] }];
      picks.forEach(function (pk, i) { list.push({ deviceType: k, deviceId: pk.id, deviceName: pk.name || ((i === 0 && names && names[k]) ? names[k] : '') }); });
    });
    // webKnowsSaved: 웹이 저장 기기를 알고 있으면 앱은 자기 저장소로 목록을 보충하지 않는다(제외한 기기가 되살아나지 않게)
    safePostToNative({ type: 'WATCH_SAVED_DEVICES', devicesList: list, webKnowsSaved: Object.keys(saved).length > 0, sessAgeMs: Date.now() - sess.start, cfg: isCoreConnected() ? WATCH_CFG_RELAXED : WATCH_CFG });
  }
  function stopWatchSavedDevices() {
    if (_watchTimer) { clearInterval(_watchTimer); _watchTimer = null; }
    try { safePostToNative({ type: 'STOP_WATCH_SAVED_DEVICES' }); } catch (e) {}
  }
  function startWatchSavedDevices() {
    if (!isAppEnvironmentNow()) return;
    if (_watchTimer) clearInterval(_watchTimer);
    _watchSentStop = false;
    sendWatchSavedDevices();
    _watchTimer = setInterval(function () {
      var active = getActiveScreenId();
      if (!active || !isTargetScreen(active)) { _screenKillAt = Date.now(); stopWatchSavedDevices(); return; }
      sendWatchSavedDevices();
    }, WATCH_KEEPALIVE_MS);
  }
  function savedTrainingDevices() {
    try {
      var S = global.StelvioDeviceBridgeStorage;
      var v = S && typeof S.loadSavedDevices === 'function' ? S.loadSavedDevices() : null;
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  }
  /** 연결해야 할(저장됐고 아직 연결 안 된) 기기 종류 — 10분이 지나면 간헐 기기·끊긴 기기만 */
  /** 2026-12-01 핵심 기기(심박계+파워미터/스마트로라)가 연결돼 있고 끊긴 기기가 없으면 연결 로직(요청·대기 연결·검색)을 멈춘다 — 10분 안팎 공통 */
  function isConnectLogicQuiet(sess) {
    // 연결 버튼(센서 연결 화면)으로 연 세션은 windowMs(2분) 동안 조용 모드를 건너뛰고 저장된 미연결 기기를 시도한다
    if (sess && sess.windowMs && Date.now() - sess.start < sess.windowMs) return false;
    return isCoreConnected() && !(sess && Object.keys(sess.drop || {}).length);
  }
  /** '연결 중...' 배지를 숨겨야 하는 상태: 핵심 기기 연결 완료(끊김 없음) 또는 10분 연결 대기 종료(끊긴 기기 없음) */
  function shouldHideConnectingBadge() {
    if (isCoreConnected() && !hasDroppedDevices()) return true;
    var s = _acSession;
    if (s && Object.keys(s.drop || {}).length) return false; // 끊긴 기기 재연결 중에는 표시
    if (isCoreConnected()) return !(s && s.windowMs && Date.now() - s.start < s.windowMs); // 연결 버튼으로 연 2분 세션은 예외
    return !!(s && Date.now() - s.start > (s.windowMs || AUTO_CONNECT_WINDOW_MS));
  }
  /** 배지가 켜진 채 남은 경우(앱 idle 신호 유실 등) 강제로 정리 */
  function clearStuckConnectingBadge() {
    if (isCoreConnected() && !hasDroppedDevices()) { hideAllConnectBadges(); if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress(); return; }
    if (global[AUTO_CONNECT_IN_PROGRESS_KEY] && shouldHideConnectingBadge()) clearAutoConnectInProgress();
  }
  function pendingAutoConnectTypes(sess, inWindow) {
    if (isConnectLogicQuiet(sess)) return [];
    var c = global.connectedDevices || {};
    var sv = savedTrainingDevices();
    return AUTO_CONNECT_ORDER.filter(function (t) {
      if (!sv[t] || c[AUTO_CONNECT_TYPE_KEY[t]]) return false;
      if (inWindow) return true; // 처음 10분: 저장된 모든 기기
      // 10분 이후: 이번 훈련에서 한 번이라도 연결됐다가 끊긴 기기만 계속(자주 안 쓰는 기기는 자동 시도 목록에서 제외)
      return !!(sess && (sess.seen[t] || sess.drop[t]));
    });
  }
  function setAutoConnectWaitingLabel(text) {
    ['mobileBluetoothConnectBtn', 'trainingScreenBluetoothConnectBtn'].forEach(function (id) {
      var btn = document.getElementById(id);
      if (btn) setAutoConnectStatusNextToButton(btn, !!text, text || '');
    });
  }
  function stopAutoConnectSession(abortPending) {
    var sess = _acSession;
    if (!sess) return;
    _acSession = null;
    if (sess.timer) clearInterval(sess.timer);
    if (abortPending && sess.cur) {
      try { safePostToNative({ type: 'ABORT_AUTO_CONNECT' }); } catch (e) {}
      if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
    }
    if (!global[AUTO_CONNECT_IN_PROGRESS_KEY]) setAutoConnectWaitingLabel('');
  }
  /** 수동 연결(연결 버튼)로 넘어가면 지금 시도만 멈추고 1분 쉼(그 뒤 다시 자동 연결) */
  function pauseAutoConnectSession() {
    var sess = _acSession;
    if (!sess) return;
    sess.cur = null;
    sess.pauseUntil = Date.now() + 60000;
    if (!global[AUTO_CONNECT_IN_PROGRESS_KEY]) setAutoConnectWaitingLabel('');
  }
  function tickAutoConnectSession() {
    clearStuckConnectingBadge();
    var sess = _acSession;
    if (!sess) return;
    var now = Date.now();
    var active = getActiveScreenId();
    if (!active || !isTargetScreen(active)) { _screenKillAt = Date.now(); stopAutoConnectSession(true); stopWatchSavedDevices(); return; }
    var c = global.connectedDevices || {};
    clearStuckConnectingBadge();
    AUTO_CONNECT_ORDER.forEach(function (t) { if (c[AUTO_CONNECT_TYPE_KEY[t]]) sess.seen[t] = true; });
    if (isCoreConnected() && !sess.relaxed) { sess.relaxed = true; sendWatchSavedDevices(); } // 완화 설정을 앱에 바로 전달
    else if (!isCoreConnected() && sess.relaxed) { sess.relaxed = false; sendWatchSavedDevices(); }
    var left = (sess.windowMs || AUTO_CONNECT_WINDOW_MS) - (now - sess.start);
    var inWindow = left > 0;
    var sv = savedTrainingDevices();
    var knownSaved = AUTO_CONNECT_ORDER.some(function (t) { return !!sv[t]; });
    if (!knownSaved) {
      // 저장된 기기 목록을 웹에서 알 수 없음(앱에만 저장) → 10분 동안 전체 요청을 20초 간격으로
      // 끊긴 기기가 있으면 10분이 지나도 계속(연결되면 목록에서 제외)
      Object.keys(sess.drop).forEach(function (t) { if (c[AUTO_CONNECT_TYPE_KEY[t]]) delete sess.drop[t]; });
      var dropAny = Object.keys(sess.drop);
      if (!inWindow && !dropAny.length) { stopAutoConnectSession(false); if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress(); return; }
      if (isConnectLogicQuiet(sess)) { setAutoConnectWaitingLabel(''); return; }
      if (!global[AUTO_CONNECT_IN_PROGRESS_KEY]) {
        setAutoConnectWaitingLabel(dropAny.length
          ? '재연결 대기 · ' + dropAny.map(function (t) { return RECONNECT_LABEL[t]; }).join('·')
          : '연결 대기 중 · ' + Math.ceil(left / 60000) + '분');
        if (now - sess.lastSent >= (inWindow ? AUTO_CONNECT_RESEND_MS : 60000)) { sess.lastSent = now; sendRequestAutoConnect(); }
      }
      return;
    }
    if (now < (sess.pauseUntil || 0)) return;
    var pending = pendingAutoConnectTypes(sess, inWindow);
    // 훈련 중 끊긴 기기(재연결 대상) 정리: 다시 연결됐거나 저장 목록에서 빠지면 제외
    Object.keys(sess.drop).forEach(function (t) {
      if (c[AUTO_CONNECT_TYPE_KEY[t]] || !sv[t]) delete sess.drop[t];
    });
    var dropMain = AUTO_CONNECT_ORDER.filter(function (t) { return sess.drop[t] && !AUTO_CONNECT_INTERMITTENT[t]; });
    var mainLeft = inWindow && pending.some(function (t) { return !AUTO_CONNECT_INTERMITTENT[t] && !sess.drop[t]; });
    if (!global[AUTO_CONNECT_IN_PROGRESS_KEY]) {
      setAutoConnectWaitingLabel(
        dropMain.length ? '재연결 대기 · ' + dropMain.map(function (t) { return RECONNECT_LABEL[t]; }).join('·')
          : mainLeft ? '연결 대기 중 · ' + Math.ceil(left / 60000) + '분' : ''
      );
    }
    if (sess.cur) {
      var curDrop = sess.drop[sess.cur];
      if (c[AUTO_CONNECT_TYPE_KEY[sess.cur]]) { sess.cur = null; sess.nextAt = now + 1000; }
      else if (now - sess.curAt >= (curDrop ? RECONNECT_ATTEMPT_MS : AUTO_CONNECT_ATTEMPT_MS) || pending.indexOf(sess.cur) < 0) {
        // 이 기기는 아직 연결 준비가 안 됨(꺼져 있음) → 시도 취소 후 다음 기기
        // 새 앱(다중 기기)은 요청을 28초에 스스로 끝내고 대기 연결은 유지하므로 ABORT 를 보내지 않는다
        // (ABORT 가 방금 깨어나 연결 중인 센서를 끊는 경합 방지)
        if (global.STELVIO_APP_MULTI_DEVICE !== 1) { try { safePostToNative({ type: 'ABORT_AUTO_CONNECT' }); } catch (e) {} }
        if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
        try { global.StelvioDeviceBridgeStorage.bumpAutoConnectAttempt(sess.cur); } catch (eB) {} // 연결 못 하고 끝남 → 다음 저장 기기로
        if (curDrop) {
          // 끊긴 기기 재시도 간격: 2 → 5 → 10 → 15초(이후 15초 유지)
          curDrop.nextAt = now + RECONNECT_GAPS_MS[Math.min(curDrop.tries, RECONNECT_GAPS_MS.length - 1)];
          curDrop.tries++;
        }
        sess.cur = null;
        sess.nextAt = now + (inWindow ? (isCoreConnected() ? 30000 : 1500) : 20000); // 10분 이후 20초 휴식(배터리·발열) / 핵심 기기(심박+파워or로라) 연결 시 1분 주기로 완화
      } else return;
    }
    if (!pending.length || now < (sess.nextAt || 0)) return;
    // ① 훈련 중 끊긴 기기 우선(심박계 → 파워미터 → 스마트로라 → 속도계, 재시도 간격이 된 것만)
    var type = null;
    for (var d = 0; d < AUTO_CONNECT_ORDER.length; d++) {
      var dt = AUTO_CONNECT_ORDER[d];
      if (sess.drop[dt] && pending.indexOf(dt) >= 0 && now >= sess.drop[dt].nextAt && dt !== sess.lastDropType) { type = dt; break; }
    }
    if (!type) {
      for (var d2 = 0; d2 < AUTO_CONNECT_ORDER.length; d2++) {
        var dt2 = AUTO_CONNECT_ORDER[d2];
        if (sess.drop[dt2] && pending.indexOf(dt2) >= 0 && now >= sess.drop[dt2].nextAt) { type = dt2; break; }
      }
    }
    // ② 그 외 기기는 번갈아(끊긴 기기는 재시도 간격 동안 건너뜀). 끊긴 기기 차례가 20초 안에 오면 기다림
    var dropSoon = Object.keys(sess.drop).some(function (t) { return pending.indexOf(t) >= 0 && sess.drop[t].nextAt - now < 20000; });
    if (!type && !dropSoon) {
      var idx = sess.lastType ? AUTO_CONNECT_ORDER.indexOf(sess.lastType) : -1;
      for (var k = 1; k <= AUTO_CONNECT_ORDER.length; k++) {
        var cand = AUTO_CONNECT_ORDER[(idx + k) % AUTO_CONNECT_ORDER.length];
        if (pending.indexOf(cand) >= 0 && !sess.drop[cand]) { type = cand; break; }
      }
    }
    if (!type) return;
    sess.cur = type; sess.curAt = now; sess.lastType = type; sess.lastSent = now;
    sess.lastDropType = sess.drop[type] ? type : null;
    sess.quiet = !!sess.drop[type] || !(inWindow && !AUTO_CONNECT_INTERMITTENT[type]);
    sendRequestAutoConnect(type, sess.quiet);
  }

  /*
   * 2026-11-01 훈련 중 끊긴 기기 재연결(휴식 중 기기 전원 꺼짐 → 훈련 재개 시 자동 복구)
   *  - 끊김 즉시 재연결 대상으로 등록 → 다른 기기보다 먼저, 2→5→10→15초 간격으로 계속 재시도(훈련 화면에 있는 동안, 시간 제한 없음)
   *  - 휴대폰 화면이 다시 켜지거나 앱으로 돌아오면(휴식 후 복귀) · 훈련 화면을 터치하면(재개 버튼 등) 기다리지 않고 즉시 재시도
   *  - 10분 연결 대기가 끝난 뒤에 끊겨도 재연결 세션을 다시 열어 동작
   */
  var RECONNECT_GAPS_MS = [2000, 5000, 10000, 15000, 30000, 60000]; // 오래 쉬는 기기는 점점 간격을 늘림(발열 절감) — 깨어나면 앱의 대기 연결이 즉시 연결
  /** 끊긴 기기 한 번 시도 시간(연결 + 센서 준비 약 7초 포함) — 여러 대가 끊겨도 빨리 돌아가도록 25초 */
  var RECONNECT_ATTEMPT_MS = 25000;
  var RECONNECT_LABEL = { hr: '심박계', power: '파워미터', trainer: '스마트로라', speed: '속도계' };
  var KEY_TO_AC_TYPE = { heartRate: 'hr', powerMeter: 'power', trainer: 'trainer', speed: 'speed' };
  /** 훈련 화면 밖에서 끊긴 기기(type → 시각). 훈련 화면 진입 시 재연결 세션에 반영 */
  var _dropMemo = {};
  function ensureReconnectSession() {
    if (_acSession) return _acSession;
    // 10분 연결 대기는 이미 지난 것으로 보고(표시 없음) 재연결만 수행
    _acSession = { start: Date.now() - AUTO_CONNECT_WINDOW_MS - 1, lastSent: 0, timer: null, cur: null, curAt: 0, lastType: null,
      nextAt: 0, pauseUntil: 0, seen: {}, drop: {}, lastDropType: null };
    _acSession.timer = setInterval(tickAutoConnectSession, 2000);
    return _acSession;
  }
  function onTrainingDeviceDropped(key) {
    var t = KEY_TO_AC_TYPE[key];
    if (!t || !isAppEnvironmentNow()) return;
    var active = getActiveScreenId();
    if (!active || !isTargetScreen(active)) {
      // 2026-11-15 센서 연결/기기 설정 등 훈련 화면 밖에서 슬립(슬림 모드)으로 끊긴 기기도 기억 → 훈련 화면 진입 시 즉시 재연결 대상
      _dropMemo[t] = Date.now();
      return;
    }
    var sess = ensureReconnectSession();
    sess.seen[t] = true;
    sess.drop[t] = { at: Date.now(), tries: 0, nextAt: Date.now() };
    // 연결 안 된 다른 기기(꺼진 속도계 등)를 기다리는 중이면 양보
    if (sess.cur && !sess.drop[sess.cur]) {
      try { safePostToNative({ type: 'ABORT_AUTO_CONNECT' }); } catch (e) {}
      if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
      sess.cur = null;
    }
    sess.nextAt = Math.min(sess.nextAt || 0, Date.now() + 500);
    setTimeout(tickAutoConnectSession, 600);
    sendWatchSavedDevices(); // 끊긴 기기를 앱 상시 대기 목록에 즉시 반영
  }
  var _lastReconnectKickAt = 0;
  /** 휴식 후 복귀 신호 → 끊긴 기기 즉시 재시도 */
  function kickReconnectNow(reason) {
    var sess = _acSession;
    if (!sess || !Object.keys(sess.drop).length) return;
    var now = Date.now();
    if (now - _lastReconnectKickAt < (reason === 'touch' ? 60000 : 8000)) return; // 터치는 60초에 한 번만(재시도 간격 점증이 매번 초기화되지 않게)
    _lastReconnectKickAt = now;
    Object.keys(sess.drop).forEach(function (t) { sess.drop[t].nextAt = now; sess.drop[t].tries = 0; });
    sess.pauseUntil = 0;
    sess.lastSent = 0;
    if (sess.cur && !sess.drop[sess.cur]) {
      try { safePostToNative({ type: 'ABORT_AUTO_CONNECT' }); } catch (e) {}
      if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
      sess.cur = null;
    }
    sess.nextAt = 0;
    if (typeof console !== 'undefined' && console.log) console.log('[trainingDashboardBridge] 재연결 즉시 시도:', reason, Object.keys(sess.drop).join(','));
    tickAutoConnectSession();
  }
  function installReconnectResumeHooks() {
    if (global._stelvioReconnectHooks || typeof document === 'undefined') return;
    global._stelvioReconnectHooks = true;
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') kickReconnectNow('visible');
    });
    global.addEventListener('pageshow', function () { kickReconnectNow('pageshow'); });
    global.addEventListener('focus', function () { kickReconnectNow('focus'); });
    document.addEventListener('pointerdown', function () {
      var active = getActiveScreenId();
      if (active && isTargetScreen(active)) kickReconnectNow('touch');
    }, true);
  }
  /** 훈련 화면 진입 시 호출 — 첫 요청 + 연결 대기 시작 */
  var _lastSessionStartScreen = null;
  function startAutoConnectSession(opts) {
    // 진입 직후 중복 호출(showScreen 래퍼 + 화면 감지 폴백)이 방금 보낸 연결 요청을 ABORT 로 취소하지 않게: 같은 화면에서 8초 안의 재시작은 무시
    var curScreen = getActiveScreenId();
    if (_acSession && curScreen && curScreen === _lastSessionStartScreen && Date.now() - _acSession.start < 8000) return;
    _lastSessionStartScreen = curScreen;
    stopAutoConnectSession(true);
    if (!isAppEnvironmentNow()) {
      // 웹: 슬립으로 끊겨 재연결을 포기했던 기기를 훈련 화면 진입 시 다시 시도
      try { if (typeof global.StelvioResumeWebReconnect === 'function') global.StelvioResumeWebReconnect('screen-enter'); } catch (eRw) {}
      sendRequestAutoConnect();
      return;
    }
    installReconnectResumeHooks();
    _acSession = { start: Date.now(), lastSent: 0, timer: null, cur: null, curAt: 0, lastType: null, nextAt: 0, pauseUntil: 0, seen: {}, drop: {}, lastDropType: null, windowMs: (opts && opts.windowMs) || 0 };
    // 훈련 화면 밖에서 끊긴 기기: 10분 연결 대기 이후에도 계속 재연결(우선순위 높음)
    (function seedDropMemo() {
      var cc = global.connectedDevices || {};
      Object.keys(_dropMemo).forEach(function (t) {
        // 30분 넘게 지난 끊김 기록은 무시(지난 라이딩 후 꺼진 기기가 영구 재시도 대상이 되지 않게)
        if (!cc[AUTO_CONNECT_TYPE_KEY[t]] && Date.now() - _dropMemo[t] < 30 * 60 * 1000) {
          _acSession.seen[t] = true;
          _acSession.drop[t] = { at: _dropMemo[t], tries: 0, nextAt: Date.now() };
        }
      });
      _dropMemo = {};
    })();
    startWatchSavedDevices(); // 2026-11-21 저장 기기 상시 대기 연결(전원 켜짐 즉시 연결) — 세션 생성 후 시작
    tickAutoConnectSession(); // 바로 첫 기기(저장 목록이 없으면 전체) 요청
    if (_acSession) _acSession.timer = setInterval(tickAutoConnectSession, 2000);
  }

  function setDeviceErrorUI(deviceType) {
    var list = DEVICE_UI_MAP[deviceType];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      var ui = list[i];
      var itemEl = document.getElementById(ui.item);
      var statusEl = document.getElementById(ui.status);
      if (statusEl) {
        statusEl.textContent = '연결해제';
        statusEl.classList.add('device-error');
        statusEl.classList.remove('device-connected');
        statusEl.style.color = '#9ca3af';
        statusEl.style.opacity = '1';
      }
      if (itemEl) {
        itemEl.classList.add('device-error');
        itemEl.classList.remove('device-connected');
        itemEl.style.opacity = '0.6';
        itemEl.style.color = '#9ca3af';
      }
    }
  }

  function setDeviceConnectedUI(deviceType) {
    var list = DEVICE_UI_MAP[deviceType];
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      var ui = list[i];
      var itemEl = document.getElementById(ui.item);
      var statusEl = document.getElementById(ui.status);
      if (statusEl) {
        statusEl.textContent = '연결됨';
        statusEl.classList.remove('device-error');
        statusEl.classList.add('device-connected');
        statusEl.style.color = '#00d4aa';
        statusEl.style.opacity = '1';
      }
      if (itemEl) {
        itemEl.classList.remove('device-error');
        itemEl.classList.add('device-connected');
        itemEl.style.opacity = '1';
        itemEl.style.color = '';
      }
    }
  }

  /** 디바운스 후 실제 연결 해제 적용: connectedDevices 갱신, liveData 0 리셋, UI, 전역 플래그, 이벤트 */
  function applyDisconnect(key, deviceType) {
    if (global.connectedDevices && key) global.connectedDevices[key] = null;
    if (typeof global.resetLiveDataForDevice === 'function') {
      try { global.resetLiveDataForDevice(key); } catch (e) {}
    }
    if (key === 'powerMeter' || key === 'trainer') {
      if (!global.connectedDevices.powerMeter && !global.connectedDevices.trainer) {
        global[POWER_CADENCE_SOURCE_KEY] = null;
      } else if (key === 'powerMeter' && global.connectedDevices.trainer) {
        global[POWER_CADENCE_SOURCE_KEY] = 'trainer'; // 파워미터가 끊기면 스마트로라 값으로
      }
    }
    if (!global._stelvioDisconnectedTypes) global._stelvioDisconnectedTypes = {};
    global._stelvioDisconnectedTypes[key] = Date.now();
    try { onTrainingDeviceDropped(key); } catch (eDrop) {}
    setDeviceErrorUI(String(deviceType));
    if (typeof global.updateMobileBluetoothConnectionStatus === 'function') {
      global.updateMobileBluetoothConnectionStatus();
    }
    try {
      global.dispatchEvent(new CustomEvent('stelvio-connection-lost', { detail: { deviceType: deviceType, key: key } }));
    } catch (evErr) {}
    if (typeof global.StelvioDeviceSettings !== 'undefined' && typeof global.StelvioDeviceSettings.refreshDeviceSettingCards === 'function') {
      try { global.StelvioDeviceSettings.refreshDeviceSettingCards(); } catch (e) {}
    }
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] 연결해제 적용', deviceType, key);
    }
    notifyBluetoothChildWindows('deviceError', { deviceType: deviceType, key: key });
  }

  function onDeviceError(e) {
    var detail = e && e.detail;
    if (!detail) return;
    var deviceType = detail.deviceType != null ? detail.deviceType : detail.type;
    if (!deviceType) return;
    var key = toConnectedDevicesKey(deviceType);
    if (!key) return;
    var hadConnection = !!(global.connectedDevices && global.connectedDevices[key]);
    if (!hadConnection) {
      if (_disconnectDebounceTimers[key]) {
        clearTimeout(_disconnectDebounceTimers[key]);
        _disconnectDebounceTimers[key] = null;
      }
      if (typeof console !== 'undefined' && console.log) {
        console.log('[trainingDashboardBridge] deviceError 무시 (연결된 적 없음, "연결 해제" 미표시)', deviceType, key);
      }
      return;
    }
    if (_disconnectDebounceTimers[key]) {
      clearTimeout(_disconnectDebounceTimers[key]);
      _disconnectDebounceTimers[key] = null;
    }
    _disconnectDebounceTimers[key] = setTimeout(function () {
      _disconnectDebounceTimers[key] = null;
      applyDisconnect(key, deviceType);
    }, DISCONNECT_DEBOUNCE_MS);
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] deviceError(디바운스 ' + DISCONNECT_DEBOUNCE_MS + 'ms)', deviceType, detail.deviceId);
    }
  }

  function onDeviceConnected(e) {
    var detail = e && e.detail;
    if (!detail) return;
    var deviceType = detail.deviceType != null ? detail.deviceType : detail.type;
    if (!deviceType) return;
    var key = toConnectedDevicesKey(deviceType);
    if (key && _disconnectDebounceTimers[key]) {
      clearTimeout(_disconnectDebounceTimers[key]);
      _disconnectDebounceTimers[key] = null;
    }
    if (key && global._stelvioDisconnectedTypes) {
      delete global._stelvioDisconnectedTypes[key];
    }
    setDeviceConnectedUI(String(deviceType));
    if (!global.connectedDevices) global.connectedDevices = { trainer: null, powerMeter: null, heartRate: null, speed: null };
    if (key) {
      global.connectedDevices[key] = {
        name: detail.deviceName || detail.name || '연결됨',
        deviceId: detail.deviceId || detail.id
      };
    }
    if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) {
      clearAutoConnectInProgress();
    } else if (typeof global.updateMobileBluetoothConnectionStatus === 'function') {
      global.updateMobileBluetoothConnectionStatus();
    }
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] deviceConnected', deviceType, detail.deviceId, '(connectedDevices 반영)');
    }
    // 트레이너만 연결된 경우 파워/케이던스 소스를 trainer로 자동 설정 (앱이 trainerUpdate 보내면 즉시 표시)
    if (key === 'trainer') {
      var hasPm = global.connectedDevices && global.connectedDevices.powerMeter;
      if (!hasPm && (global[POWER_CADENCE_SOURCE_KEY] == null)) {
        global[POWER_CADENCE_SOURCE_KEY] = 'trainer';
        if (typeof console !== 'undefined' && console.log) {
          console.log('[trainingDashboardBridge] 트레이너만 연결됨 → 파워/케이던스 소스: trainer (trainerUpdate 수신 시 표시)');
        }
      }
    }
    tryShowPowerSourceSelectPopup();
    notifyBluetoothChildWindows('deviceConnected', detail);
  }

  function openPowerSourceSelectPopup() {
    var overlay = document.getElementById('powerSourceSelectOverlay');
    var pmName = document.getElementById('powerSourcePowerMeterName');
    var trName = document.getElementById('powerSourceTrainerName');
    if (!overlay) return;
    var pm = global.connectedDevices && global.connectedDevices.powerMeter;
    var tr = global.connectedDevices && global.connectedDevices.trainer;
    if (pmName) pmName.textContent = pm && pm.name ? pm.name : '—';
    if (trName) trName.textContent = tr && tr.name ? tr.name : '—';
    overlay.style.display = 'flex';
    overlay.setAttribute('aria-hidden', 'false');
  }

  function closePowerSourceSelectPopup() {
    var overlay = document.getElementById('powerSourceSelectOverlay');
    if (overlay) {
      overlay.style.display = 'none';
      overlay.setAttribute('aria-hidden', 'true');
    }
  }

  function setPowerCadenceSource(source) {
    if (source === 'powerMeter' || source === 'trainer') {
      global[POWER_CADENCE_SOURCE_KEY] = source;
      if (typeof console !== 'undefined' && console.log) {
        console.log('[trainingDashboardBridge] 파워/케이던스 소스 선택:', source);
      }
    }
    closePowerSourceSelectPopup();
    applyLiveDataToScreen();
  }

  var _powerSourcePopupBound = false;
  function bindPowerSourceSelectPopup() {
    if (_powerSourcePopupBound) return;
    _powerSourcePopupBound = true;
    var btnPm = document.getElementById('powerSourceSelectPowerMeter');
    var btnTr = document.getElementById('powerSourceSelectTrainer');
    if (btnPm) btnPm.addEventListener('click', function () { setPowerCadenceSource('powerMeter'); });
    if (btnTr) btnTr.addEventListener('click', function () { setPowerCadenceSource('trainer'); });
  }

  /* 2026-11-01: 파워미터와 스마트로라가 함께 연결되면 묻지 않고 파워미터의 파워·케이던스를 사용(먼저 스마트로라로 정해져 있었어도) */
  function tryShowPowerSourceSelectPopup() {
    if (!global.connectedDevices) return;
    var pm = global.connectedDevices.powerMeter;
    var tr = global.connectedDevices.trainer;
    if (!pm || !tr) return;
    if (global[POWER_CADENCE_SOURCE_KEY] !== 'powerMeter') {
      global[POWER_CADENCE_SOURCE_KEY] = 'powerMeter';
      if (typeof console !== 'undefined' && console.log) console.log('[trainingDashboardBridge] 파워미터+스마트로라 연결 → 파워/케이던스: 파워미터');
    }
    closePowerSourceSelectPopup();
    applyLiveDataToScreen();
  }

  function onPowerUpdate(e) {
    var detail = e && e.detail;
    if (detail != null) parsePowerUpdate(Array.isArray(detail) ? detail : (detail.data || detail.payload));
  }

  function onTrainerUpdate(e) {
    var detail = e && e.detail;
    if (detail == null) return;
    if (detail && typeof detail === 'object' && !Array.isArray(detail) && (detail.power != null || detail.cadence != null || detail.speed != null)) {
      applyTrainerUpdateSimple(detail);
      return;
    }
    parseTrainerUpdate(Array.isArray(detail) ? detail : (detail.data || detail.payload));
  }

  /** 앱이 파싱한 값을 보낼 때: detail = { power?, cadence?, speed? } → liveData 반영 */
  function applyTrainerUpdateSimple(detail) {
    // 파워미터 우선이면 스마트로라의 파워·케이던스는 쓰지 않고 속도만 반영
    var pmFirst = global[POWER_CADENCE_SOURCE_KEY] === 'powerMeter';
    if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    var changed = false;
    if (!pmFirst && detail.power != null && !Number.isNaN(Number(detail.power))) {
      var p = Math.round(Number(detail.power));
      if (p >= 0 && p <= 2000) {
        global.liveData.power = p;
        if (typeof global.addPowerToBuffer === 'function') global.addPowerToBuffer(p);
        if (global.ergController && typeof global.ergController.updatePower === 'function') global.ergController.updatePower(p);
        if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('power', p);
        changed = true;
      }
    }
    if (!pmFirst && detail.cadence != null && !Number.isNaN(Number(detail.cadence))) {
      var c = Math.round(Number(detail.cadence));
      if (c >= 0 && c <= 250) {
        global.liveData.cadence = c;
        if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('cadence', c);
        changed = true;
      }
    }
    if (detail.speed != null && !Number.isNaN(Number(detail.speed))) {
      var s = Number(detail.speed);
      if (s >= 0 && s < 1000) {
        global.liveData.speed = s;
        global._lastSpeedUpdateTime = Date.now();
        if (typeof window !== 'undefined') window._lastSpeedUpdateTime = global._lastSpeedUpdateTime;
      }
      changed = true;
    }
    if (changed) applyLiveDataToScreen();
  }

  /**
   * 앱이 파싱한 속도만 보낼 때: detail = { deviceId?, speed } (km/h) → liveData.speed 반영
   */
  function applySpeedUpdateSimple(detail) {
    if (!detail || typeof detail !== 'object' || Number.isNaN(Number(detail.speed))) return;
    var speedKmh = Number(detail.speed);
    if (speedKmh < 0 || speedKmh >= 1000) return;
    // 앱은 2105mm(700x25C) 기준으로 계산해 보냄 → 설정한 바퀴 사이즈 비율로 보정 (거리는 이 속도의 적산)
    if (global.StelvioDeviceBridgeStorage && global.StelvioDeviceBridgeStorage.getWheelScale) speedKmh *= global.StelvioDeviceBridgeStorage.getWheelScale();
    if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    global.liveData.speed = Math.min(speedKmh, 999);
    global._lastSpeedUpdateTime = Date.now();
    if (typeof window !== 'undefined') window._lastSpeedUpdateTime = global._lastSpeedUpdateTime;
    if (typeof global.notifyChildWindows === 'function') global.notifyChildWindows('speed', speedKmh);
    applyLiveDataToScreen();
  }

  function onSpeedUpdate(e) {
    var detail = e && e.detail;
    if (detail == null) return;
    if (typeof detail === 'object' && !Array.isArray(detail) && detail.speed != null) {
      applySpeedUpdateSimple(detail);
      return;
    }
    var raw = Array.isArray(detail) ? detail : (detail.data || detail.payload);
    if (raw != null) parseSpeedUpdate(raw);
  }

  /** 앱이 CustomEvent('speedData', { detail: { deviceId, speed } }) 로 보낼 때 */
  function onSpeedData(e) {
    var detail = e && e.detail;
    if (detail && typeof detail === 'object' && detail.speed != null) applySpeedUpdateSimple(detail);
  }

  /**
   * heartRateUpdate: 앱에서 심박수(BPM) 전달 시 liveData.heartRate 반영 (하이브리드 표시용)
   * payload: number(bpm) | { bpm, heartRate } | 배열(BLE 0x2A37: [flags, bpm] 또는 [flags, bpmLo, bpmHi])
   */
  function parseHeartRateUpdate(detail) {
    var bpm = null;
    if (typeof detail === 'number' && !Number.isNaN(detail)) {
      bpm = Math.max(0, Math.min(255, Math.round(detail)));
    } else if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      bpm = detail.bpm != null ? Number(detail.bpm) : detail.heartRate != null ? Number(detail.heartRate) : null;
      if (bpm != null && !Number.isNaN(bpm)) bpm = Math.max(0, Math.min(255, Math.round(bpm)));
    } else if (Array.isArray(detail) && detail.length >= 2) {
      var flags = detail[0] & 0xff;
      if (flags & 0x01 && detail.length >= 3) {
        bpm = (detail[1] & 0xff) | ((detail[2] & 0xff) << 8);
      } else {
        bpm = detail[1] & 0xff;
      }
      if (bpm != null && !Number.isNaN(bpm)) bpm = Math.max(0, Math.min(255, bpm));
    }
    if (bpm == null || Number.isNaN(bpm)) return;
    if (!global.liveData) global.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    global.liveData.heartRate = bpm;
    global._lastHeartRateUpdateTime = Date.now();
    if (global.ergController && typeof global.ergController.updateHeartRate === 'function') {
      try { global.ergController.updateHeartRate(bpm); } catch (err) {}
    }
    applyLiveDataToScreen();
  }

  function onHeartRateUpdate(e) {
    var detail = e && e.detail;
    if (detail != null) parseHeartRateUpdate(Array.isArray(detail) ? detail : (detail && (detail.data != null || detail.payload != null) ? (detail.data || detail.payload) : detail));
  }

  /** 앱에서 보내는 '연결 중' 신호 수신. detail.state: 'connecting' | 'connected' | 'idle' */
  function onAutoConnectState(e) {
    var state = e && e.detail && e.detail.state;
    if (state === 'connecting') {
      global[AUTO_CONNECT_IN_PROGRESS_KEY] = true;
      if (!(_acSession && _acSession.cur && _acSession.quiet)) setConnectButtonConnectingLabel(true); // 백그라운드 시도는 표시 없음
      // 앱의 idle 신호가 유실돼도 배지가 끝까지 남지 않게: 앱 한 번 시도(최대 약 53초)보다 길게 안전 타이머
      if (_autoConnectTimeoutId != null) clearTimeout(_autoConnectTimeoutId);
      _autoConnectTimeoutId = setTimeout(function () {
        _autoConnectTimeoutId = null;
        if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
      }, 60000);
      if (typeof console !== 'undefined' && console.log) {
        console.log('[trainingDashboardBridge] stelvio-auto-connect-state: connecting');
      }
    } else if (state === 'connected' || state === 'idle') {
      if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
      if (state === 'connected' && typeof global.updateMobileBluetoothConnectionStatus === 'function') {
        global.updateMobileBluetoothConnectionStatus();
      }
    }
    notifyBluetoothChildWindows('stelvio-auto-connect-state', (e && e.detail) ? e.detail : {});
  }

  /** 블루투스 개인 훈련 창(자식 창)에 연결/해제/자동연결 상태 전달 — 모바일과 동일 로직 반영용 */
  function notifyBluetoothChildWindows(msgType, detail) {
    var list = global._bluetoothChildWindows;
    if (!list || !list.length) return;
    list = list.filter(function (w) { return w && !w.closed; });
    global._bluetoothChildWindows = list;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i].postMessage({ type: msgType, detail: detail || {} }, '*');
      } catch (err) {}
    }
  }

  /** deviceError/deviceConnected는 페이지 로드 시 1회만 등록. 훈련 화면 여부와 무관하게 연결 해제 시 UI 반영 */
  var _connectionListenersRegistered = false;
  function registerConnectionListenersOnce() {
    if (_connectionListenersRegistered) return;
    _connectionListenersRegistered = true;
    deviceErrorHandlerRef = onDeviceError;
    deviceConnectedHandlerRef = onDeviceConnected;
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('deviceError', deviceErrorHandlerRef);
      global.addEventListener('deviceConnected', deviceConnectedHandlerRef);
    }
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] deviceError/deviceConnected 리스너 등록 (연결 해제 시 훈련/Device Settings 반영)');
    }
  }

  function mountTrainingDashboardBridge() {
    registerConnectionListenersOnce();
    if (autoConnectStateHandlerRef !== null) return;
    autoConnectStateHandlerRef = onAutoConnectState;
    if (typeof global.addEventListener === 'function') {
      global.addEventListener('stelvio-auto-connect-state', autoConnectStateHandlerRef);
    }
    if (isAppEnvironmentNow()) {
      powerUpdateHandlerRef = onPowerUpdate;
      trainerUpdateHandlerRef = onTrainerUpdate;
      speedUpdateHandlerRef = onSpeedUpdate;
      speedDataHandlerRef = onSpeedData;
      heartRateUpdateHandlerRef = onHeartRateUpdate;
      global.addEventListener('powerUpdate', powerUpdateHandlerRef);
      global.addEventListener('trainerUpdate', trainerUpdateHandlerRef);
      global.addEventListener('speedUpdate', speedUpdateHandlerRef);
      global.addEventListener('speedData', speedDataHandlerRef);
      global.addEventListener('heartRateUpdate', heartRateUpdateHandlerRef);
    }
  }

  function teardownTrainingDashboardBridge() {
    stopAutoConnectSession(true);
    stopWatchSavedDevices(); // 화면을 떠나면 앱의 대기 검색도 즉시 해제(30초 keepalive 대기 제거)
    if (typeof global.removeEventListener === 'function') {
      if (autoConnectStateHandlerRef !== null) {
        global.removeEventListener('stelvio-auto-connect-state', autoConnectStateHandlerRef);
        autoConnectStateHandlerRef = null;
      }
      if (powerUpdateHandlerRef !== null) {
        global.removeEventListener('powerUpdate', powerUpdateHandlerRef);
        powerUpdateHandlerRef = null;
      }
      if (trainerUpdateHandlerRef !== null) {
        global.removeEventListener('trainerUpdate', trainerUpdateHandlerRef);
        trainerUpdateHandlerRef = null;
      }
      if (speedUpdateHandlerRef !== null) {
        global.removeEventListener('speedUpdate', speedUpdateHandlerRef);
        speedUpdateHandlerRef = null;
      }
      if (speedDataHandlerRef !== null) {
        global.removeEventListener('speedData', speedDataHandlerRef);
        speedDataHandlerRef = null;
      }
      if (heartRateUpdateHandlerRef !== null) {
        global.removeEventListener('heartRateUpdate', heartRateUpdateHandlerRef);
        heartRateUpdateHandlerRef = null;
      }
    }
    global[AUTO_CONNECT_SENT_KEY] = false;
    global[AUTO_CONNECT_IN_PROGRESS_KEY] = false;
    _lastActiveTargetScreenId = null;
    if (_autoConnectTimeoutId != null) {
      clearTimeout(_autoConnectTimeoutId);
      _autoConnectTimeoutId = null;
    }
    setConnectButtonConnectingLabel(false);
  }

  /** 현재 활성(보이는) 화면 ID 반환. .active 클래스 또는 display !== 'none' 기준 */
  function getActiveScreenId() {
    // 훈련(대상) 화면이 실제로 보이면 그 화면을 우선 반환 — DOM 앞쪽의 다른 .screen 이 display 가 none 이 아니라서
    // 훈련 화면을 '훈련 화면이 아님'으로 오판해 연결 세션·대기 목록을 끊던 문제 방지 (실기기 로그: 진입 직후 STOP_WATCH)
    for (var ti = 0; ti < TARGET_SCREENS.length; ti++) {
      var tEl = document.getElementById(TARGET_SCREENS[ti]);
      if (!tEl) continue;
      var tSt = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(tEl) : null;
      if (tSt ? (tSt.display !== 'none' && tSt.visibility !== 'hidden') : tEl.classList.contains('active')) return TARGET_SCREENS[ti];
    }
    var screens = document.querySelectorAll('.screen');
    for (var i = 0; i < screens.length; i++) {
      var el = screens[i];
      var id = el.id;
      if (!id) continue;
      if (el.classList.contains('active')) return id;
      var style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
      if (style && style.display !== 'none') return id;
    }
    return null;
  }

  var _stelvioShowScreenWrapped = false;
  function wrapShowScreen() {
    var current = global.showScreen;
    if (typeof current !== 'function') return;
    if (current._stelvioTrainingBridgeWrap) return;
    var original = current;
    _stelvioShowScreenWrapped = true;
    var prevScreen = null;
    function wrappedShowScreen(screenId, skipHistory) {
      if (wasOnTargetScreen(prevScreen) && !isTargetScreen(screenId)) {
        teardownTrainingDashboardBridge();
      }
      original(screenId, skipHistory);
      // Player(bluetoothIndividual) 화면 바늘 루프 — 다른 대시보드의 같은 이름 함수와 충돌하지 않도록 indiv 전용 함수 호출
      if (screenId === 'bluetoothIndividualScreen' && typeof global.indivStartGaugeAnimationLoop === 'function') {
        global.indivStartGaugeAnimationLoop();
      }
      if (isTargetScreen(screenId)) {
        mountTrainingDashboardBridge();
        startAutoConnectSession();
        tryShowPowerSourceSelectPopup();
        if (typeof console !== 'undefined' && console.log) {
          console.log('[trainingDashboardBridge] 훈련 화면 진입(showScreen) → REQUEST_AUTO_CONNECT, screenId=', screenId);
        }
      }
      prevScreen = screenId;
    }
    wrappedShowScreen._stelvioTrainingBridgeWrap = true;
    global.showScreen = wrappedShowScreen;
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] showScreen 래핑 완료');
    }
  }

  /** 훈련 화면이 DOM에서 active가 된 것을 감지해 자동연결 트리거 (showScreen 미호출 시 폴백) */
  var _lastActiveTargetScreenId = null;
  function onTargetScreenBecameActive(screenId) {
    if (!screenId || !isTargetScreen(screenId)) return;
    if (_lastActiveTargetScreenId === screenId) return;
    _lastActiveTargetScreenId = screenId;
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] 훈련 화면 active 감지 → 자동연결 트리거, screenId=', screenId);
    }
    mountTrainingDashboardBridge();
    startAutoConnectSession();
    tryShowPowerSourceSelectPopup();
  }
  function checkActiveScreenForAutoConnect() {
    var activeId = getActiveScreenId();
    if (activeId && isTargetScreen(activeId)) {
      onTargetScreenBecameActive(activeId);
    } else {
      _lastActiveTargetScreenId = null;
    }
  }
  var _observerRef = null;
  var _checkActiveDebounceTimer = null;
  function startActiveScreenObserver() {
    if (_observerRef) return;
    try {
      var body = global.document && global.document.body;
      if (!body) return;
      _observerRef = new MutationObserver(function () {
        if (_checkActiveDebounceTimer) clearTimeout(_checkActiveDebounceTimer);
        _checkActiveDebounceTimer = setTimeout(function () {
          _checkActiveDebounceTimer = null;
          checkActiveScreenForAutoConnect();
        }, 150);
      });
      _observerRef.observe(body, { attributes: true, attributeFilter: ['class'], subtree: true, childList: false });
      if (typeof console !== 'undefined' && console.log) {
        console.log('[trainingDashboardBridge] 훈련 화면 active 감시(MutationObserver) 시작');
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[trainingDashboardBridge] MutationObserver 실패', e);
    }
  }
  /** 앱/디버깅용: 훈련 화면에서 수동으로 자동연결 트리거 */
  function triggerAutoConnectNow() {
    mountTrainingDashboardBridge();
    sendRequestAutoConnect();
    if (typeof console !== 'undefined' && console.log) {
      console.log('[trainingDashboardBridge] triggerAutoConnectNow() 호출됨');
    }
  }
  /** 주기적으로 showScreen이 덮어씌워졌는지 확인 후 재래핑 */
  function ensureShowScreenWrapped() {
    if (typeof global.showScreen !== 'function') return;
    if (global.showScreen._stelvioTrainingBridgeWrap) return;
    _stelvioShowScreenWrapped = false;
    wrapShowScreen();
  }

  var _initialAutoConnectDone = false;
  function tryInitialAutoConnect() {
    if (_initialAutoConnectDone) return;
    var activeId = getActiveScreenId();
    if (activeId && isTargetScreen(activeId)) {
      _initialAutoConnectDone = true;
      mountTrainingDashboardBridge();
      startAutoConnectSession();
      tryShowPowerSourceSelectPopup();
      if (typeof console !== 'undefined' && console.log) {
        console.log('[trainingDashboardBridge] 초기 화면이 훈련 화면 → REQUEST_AUTO_CONNECT 시도, screenId=', activeId, 'inApp=', isAppEnvironmentNow());
      }
    }
  }

  function installShowScreenAndInitialAutoConnect() {
    wrapShowScreen();
    tryInitialAutoConnect();
  }

  if (typeof global.showScreen === 'function') {
    installShowScreenAndInitialAutoConnect();
  }
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('DOMContentLoaded', function onReady() {
      _stelvioShowScreenWrapped = false;
      if (typeof global.showScreen === 'function') wrapShowScreen();
      tryInitialAutoConnect();
      startActiveScreenObserver();
      setTimeout(checkActiveScreenForAutoConnect, 100);
      setTimeout(checkActiveScreenForAutoConnect, 600);
    });
  }
  registerConnectionListenersOnce();
  setTimeout(installShowScreenAndInitialAutoConnect, 0);
  setTimeout(installShowScreenAndInitialAutoConnect, 300);
  setTimeout(function () {
    startActiveScreenObserver();
    checkActiveScreenForAutoConnect();
  }, 100);
  setTimeout(tryInitialAutoConnect, 500);
  setTimeout(tryInitialAutoConnect, 1000);
  setTimeout(tryInitialAutoConnect, 1500);
  var _rewrapCount = 0;
  var _rewrapInterval = setInterval(function () {
    ensureShowScreenWrapped();
    checkActiveScreenForAutoConnect();
    _rewrapCount += 1;
    if (_rewrapCount >= 10) clearInterval(_rewrapInterval);
  }, 2000);
  if (typeof global.document !== 'undefined' && global.document.readyState === 'complete') {
    startActiveScreenObserver();
    checkActiveScreenForAutoConnect();
  }

  // 워치독(앱 전용): 화면 판정 실패로 세션이 끊긴 뒤 훈련 화면이 실제로 보이면 연결 세션을 다시 시작한다.
  // 정상 종료(10분 경과·화면 이탈)는 _screenKillAt 이 0 이라 재시작하지 않는다.
  setInterval(function () {
    if (!_screenKillAt || !isAppEnvironmentNow() || _acSession) return;
    if (Date.now() - _screenKillAt >= 15 * 60 * 1000) { _screenKillAt = 0; return; } // 15분 지나면 복구 대상 아님 → 이후 화면 순회 중단
    var id = getActiveScreenId();
    if (id && isTargetScreen(id)) {
      _screenKillAt = 0;
      if (typeof console !== 'undefined' && console.log) console.log('[trainingDashboardBridge] 워치독: 훈련 화면 확인 → 연결 세션 재시작', id);
      startAutoConnectSession();
    }
  }, 4000);

  // 숨김 기능: 앱에서 손가락 3개로 화면을 동시에 탭하면 BLE 진단 오버레이(연두색 로그)를 켜고 끈다. 평소에는 보이지 않음.
  var _diagTapAt = 0;
  if (typeof global.document !== 'undefined') {
    global.document.addEventListener('touchstart', function (e) {
      try {
        if (!e.touches || e.touches.length !== 3 || !isAppEnvironmentNow()) return;
        // 관리자(grade 1)만 켜고 끌 수 있음 — 그 외 사용자는 진단 화면이 항상 숨김
        if (typeof global.getViewerGrade !== 'function' || String(global.getViewerGrade()).trim() !== '1') return;
        var now = Date.now();
        if (now - _diagTapAt < 1500) return;
        _diagTapAt = now;
        safePostToNative({ type: 'TOGGLE_BLE_DIAG' });
      } catch (err) { /* no-op */ }
    }, { passive: true, capture: true });
  }

  /**
   * 2026-12-02 심박 '연결됐지만 값이 없음' 자동 복구 (애플워치·HeartCast 등)
   * 앱은 bpm>0 일 때만 heartRateUpdate 를 보낸다 → 심박계가 '연결됨'인데 25초 넘게 값이 없으면 죽은 연결로 보고,
   * 저장된 다른 심박계(애플워치 계열 이름 우선)로 교체 연결한다(CONNECT_DEVICE replaceDevice). 후보가 없으면 같은 기기를 다시 연결(재구독).
   * 같은 기기 반복 시도는 60초 간격·최대 3회. 값이 정상으로 들어오면 모든 기록 초기화.
   */
  var _hrDead = { since: 0, lastSwapAt: 0, tried: {}, sameTries: 0, curId: '' };
  function hrWatchdogTick() {
    try {
      if (!isAppEnvironmentNow()) return;
      if (!(global.connectedDevices && global.connectedDevices.heartRate)) { _hrDead.since = 0; return; } // 심박계 없으면 화면 순회 없이 종료
      var sid = getActiveScreenId();
      if (!sid || TARGET_SCREENS.indexOf(sid) < 0) return;
      var c = global.connectedDevices && global.connectedDevices.heartRate;
      var now = Date.now();
      if (!c) { _hrDead.since = 0; return; }
      var curId = String(c.deviceId || '');
      if (curId !== _hrDead.curId) { _hrDead.curId = curId; _hrDead.since = now; }
      if (!_hrDead.since) _hrDead.since = now;
      var lastOk = Number(global._lastHeartRateUpdateTime) || 0;
      if (lastOk > _hrDead.since && lastOk > 0 && global.liveData && Number(global.liveData.heartRate) > 0 && now - lastOk < 25000) {
        _hrDead.tried = {}; _hrDead.sameTries = 0; return;
      }
      var ref = Math.max(lastOk, _hrDead.since);
      var st = global.StelvioDeviceBridgeStorage;
      var list = st && st.loadSavedDeviceList ? st.loadSavedDeviceList('hr') : [];
      var WATCH_RE = /apple|watch|heartcast|워치/i;
      // 연결된 심박계가 애플워치 계열이 아닌데 저장 목록에 애플워치가 있으면(예: 아이폰에 이미 붙어 있던 Garmin 시계가 먼저 잡힌 경우) 10초만 기다린다
      var curIsWatch = WATCH_RE.test(String(c.name || '')) || list.some(function (d) { return d.id === curId && WATCH_RE.test(d.name); });
      var hasWatchSaved = list.some(function (d) { return d.id !== curId && WATCH_RE.test(d.name); });
      var waitMs = (!curIsWatch && hasWatchSaved) ? 10000 : 25000;
      if (now - ref < waitMs || now - _hrDead.lastSwapAt < 30000) return;
      var pool = list.filter(function (d) { return d.id !== curId && !_hrDead.tried[d.id.toUpperCase()]; });
      pool.sort(function (a, b) { var wa = /apple|watch|heartcast|워치/i.test(a.name) ? 0 : 1, wb = /apple|watch|heartcast|워치/i.test(b.name) ? 0 : 1; return wa - wb; });
      var pick = pool[0];
      if (!pick) {
        // 같은 기기 재연결은 앱의 자체 재구독(8·10·12초)이 끝난 뒤(약 50초)에만
        if (_hrDead.sameTries >= 3 || now - _hrDead.lastSwapAt < 60000 || now - ref < 50000) return;
        _hrDead.sameTries++;
        pick = { id: curId, name: c.name || '' };
      } else {
        _hrDead.tried[pick.id.toUpperCase()] = true;
      }
      if (!pick.id) return;
      _hrDead.lastSwapAt = now; _hrDead.since = now;
      if (typeof console !== 'undefined' && console.log) console.log('[trainingDashboardBridge] 심박 값 없음 → 교체/재연결', curId, '→', pick.id, pick.name);
      safePostToNative({ type: 'CONNECT_DEVICE', deviceId: pick.id, deviceType: 'hr', deviceName: pick.name || undefined, replaceDevice: true });
    } catch (err) { /* no-op */ }
  }
  setInterval(hrWatchdogTick, 5000);
  // 2026-12-11 세션이 없어도(10분 경과·조용 모드) 핵심 기기 연결 상태면 남은 '연결 중...' 배지를 정리
  setInterval(function () { try { clearStuckConnectingBadge(); } catch (e) {} }, 2000);

  function tryInterceptConnectButton() {
    if (!isAppEnvironmentNow()) return;
    if (typeof global.connectMobileBluetoothDevice === 'function' || typeof global.toggleBluetoothDropdown === 'function') {
      interceptConnectButton();
    }
  }
  if (isAppEnvironmentNow()) {
    tryInterceptConnectButton();
  }
  setTimeout(tryInterceptConnectButton, 300);
  setTimeout(tryInterceptConnectButton, 800);
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('DOMContentLoaded', function onReady() {
      tryInterceptConnectButton();
    });
  }

  global.StelvioTrainingDashboardBridge = {
    isAppEnvironment: isAppEnvironment,
    TARGET_SCREENS: TARGET_SCREENS,
    mount: mountTrainingDashboardBridge,
    teardown: teardownTrainingDashboardBridge,
    triggerAutoConnectNow: triggerAutoConnectNow,
    abortAutoConnect: abortAutoConnect,
    openDeviceSettingPopup: openDeviceSettingPopup,
    closeDeviceSettingPopup: closeDeviceSettingPopup,
    closePowerSourceSelectPopup: closePowerSourceSelectPopup,
    setPowerCadenceSource: setPowerCadenceSource,
    setDeviceErrorUI: setDeviceErrorUI,
    setDeviceConnectedUI: setDeviceConnectedUI,
    parsePowerUpdate: parsePowerUpdate,
    parseTrainerUpdate: parseTrainerUpdate,
    parseSpeedUpdate: parseSpeedUpdate,
    parseHeartRateUpdate: parseHeartRateUpdate
  };
  /**
   * 연결 버튼 클릭 → 화면 진입 때와 같은 센서 연결 로직(저장된 센서 순차 연결 + 슬립 복귀 재연결)을 새로 구동.
   * 대상: 훈련화면·모바일 대시보드·개인훈련(Player/태블릿)·그룹훈련 참석자 모바일·STELVIO Race 휴대폰 화면의 연결 버튼.
   * 기존 버튼 동작(메뉴/센서 연결 팝업)은 그대로 두고, 그 직후 연결 세션을 재시작한다.
   */
  var CONNECT_BUTTON_IDS = ['trainingScreenBluetoothConnectBtn', 'mobileBluetoothConnectBtn', 'indiv-bluetoothConnectBtn', 'coachmMenuBtn', 'rrmConnectBtn'];
  var _lastSensorConnectKickAt = 0;
  function startSensorConnectFromButton(force) {
    var now = Date.now();
    if (force !== true && now - _lastSensorConnectKickAt < 1500) return; // 연타 방지(수동 재연결 메뉴는 force)
    _lastSensorConnectKickAt = now;
    try { mountTrainingDashboardBridge(); } catch (e0) {}
    try { startAutoConnectSession({ windowMs: 120000 }); } catch (e1) { // 2026-12-01 연결 버튼: 2분 동안 저장된 미연결 기기만 시도(연결된 기기는 유지)
      try { sendRequestAutoConnect(); } catch (e2) {}
    }
    // 연결할 저장된 센서가 남아 있으면 '연결중' 라벨 표시(완료·타임아웃 시 clearAutoConnectInProgress 가 '연결'로 복구)
    try {
      var savedMap = (global.StelvioDeviceBridgeStorage && global.StelvioDeviceBridgeStorage.loadSavedDevices && global.StelvioDeviceBridgeStorage.loadSavedDevices()) || {};
      var conn = global.connectedDevices || {};
      var needs = Object.keys(savedMap).some(function (t) { return savedMap[t] && !conn[AUTO_CONNECT_TYPE_KEY[t]]; });
      if (needs && isAppEnvironmentNow()) {
        global[AUTO_CONNECT_IN_PROGRESS_KEY] = true;
        setConnectButtonConnectingLabel(true);
        if (_autoConnectTimeoutId != null) clearTimeout(_autoConnectTimeoutId);
        _autoConnectTimeoutId = setTimeout(function () {
          _autoConnectTimeoutId = null;
          if (global[AUTO_CONNECT_IN_PROGRESS_KEY]) clearAutoConnectInProgress();
        }, AUTO_CONNECT_TIMEOUT_MS);
      }
    } catch (e3) {}
    if (typeof console !== 'undefined' && console.log) console.log('[trainingDashboardBridge] 연결 버튼 클릭 → 센서 연결 로직 재구동');
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    while (t && t !== document) {
      if (t.id && CONNECT_BUTTON_IDS.indexOf(t.id) !== -1) {
        setTimeout(startSensorConnectFromButton, 80); // 버튼 자체 핸들러(메뉴/팝업 열기·기존 자동연결 중단) 처리 후 실행
        return;
      }
      t = t.parentNode;
    }
  }, false);
  global.StelvioStartSensorConnect = startSensorConnectFromButton;
  // 수동 재연결(STELVIO Race 휴대폰 연결 메뉴 > 재연결): 연결 후 해제된 저장 센서를 다시 연결
  global.StelvioReconnectSavedSensors = function () { startSensorConnectFromButton(true); };
  global.abortAutoConnect = abortAutoConnect;
  global.StelvioTriggerAutoConnect = triggerAutoConnectNow;
  global.openDeviceSettingPopup = openDeviceSettingPopup;
  global.closeDeviceSettingPopup = closeDeviceSettingPopup;
  global.closePowerSourceSelectPopup = closePowerSourceSelectPopup;
})(typeof window !== 'undefined' ? window : this);
