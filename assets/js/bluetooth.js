/* ==========================================================
   bluetooth.js (v4.1 Final Feature-Complete)
   - Dual-Channel: Data (Read) and Control (Write) discovered independently
   - Mobile Safe: Bluefy/Android compatible (try-catch guarded)
   - Features Preserved: 3-sec Power Buffer, Garmin-style Cadence Logic
   - [신규 디바이스 저장 미동작 원인 및 조치]
     원인1: 저장 모달이 연결 직후 동기 호출로 뜨며 모바일에서 다른 레이어에 가리거나 페인트 전에 덮여 미표시
           → 모달 표시를 setTimeout(..., 150)으로 지연, z-index 99999 적용
     원인2: 저장 확인 시 캐시(localStorage)만 갱신하고 연결 목록(드롭다운) 갱신 미호출
           → 확인 콜백에서 updateMobileBluetoothDropdownWithSavedDevices 등 호출로 즉시 반영
     원인3: deviceId 비교 시 문자열/숫자 타입 불일치로 "이미 저장된 기기"로 오인해 신규 저장 모달 생략
           → loadSavedDevices().find() 비교 시 String(deviceId) 통일
========================================================== */

const UUIDS = {
  FTMS_SERVICE: '00001826-0000-1000-8000-00805f9b34fb', 
  FTMS_DATA:    '00002ad2-0000-1000-8000-00805f9b34fb', 
  FTMS_CONTROL: '00002ad9-0000-1000-8000-00805f9b34fb', 
  CPS_SERVICE:  '00001818-0000-1000-8000-00805f9b34fb', 
  CPS_DATA:     '00002a63-0000-1000-8000-00805f9b34fb',
  CSC_SERVICE:  '00001816-0000-1000-8000-00805f9b34fb', 
  CYCLEOPS_SERVICE: '347b0001-7635-408b-8918-8ff3949ce592',
  CYCLEOPS_CONTROL: '347b0012-7635-408b-8918-8ff3949ce592', 
  WAHOO_SERVICE:    'a026e005-0a7d-4ab3-97fa-f1500f9feb8b',
  WAHOO_CONTROL:    'a026e005-0a7d-4ab3-97fa-f1500f9feb8b',
  TACX_SERVICE:     '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e',
  TACX_CONTROL:     '6e40fec2-b5a3-f393-e0a9-e50e24dcca9e',
  HR_SERVICE:   '0000180d-0000-1000-8000-00805f9b34fb'
};

// Comprehensive list for iOS/Bluefy: Legacy services must be in optionalServices at connection time.
// Required for ErgController (v11.0) to discover CycleOps/Wahoo/FTMS control points on iPhone.
const COMPREHENSIVE_ERG_OPTIONAL_SERVICES = [
  '347b0001-7635-408b-8918-8ff3949ce592', // CycleOps - CRITICAL
  'a026e005-0a7d-4ab3-97fa-f1500f9feb8b', // Wahoo
  '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e', // Tacx
  '00001826-0000-1000-8000-00805f9b34fb', // FTMS
  '00001818-0000-1000-8000-00805f9b34fb'  // Cycling Power (CPS)
];

// Global State
window.liveData = window.liveData || { power: 0, heartRate: 0, cadence: 0, targetPower: 0, speed: 0 };
window.connectedDevices = window.connectedDevices || { trainer: null, powerMeter: null, heartRate: null, speed: null };
window._lastCadenceUpdateTime = {};
window._lastCrankData = {};
window._lastPowerUpdateTime = 0;
window._lastHeartRateUpdateTime = 0;
window._lastSpeedUpdateTime = window._lastSpeedUpdateTime || 0;
window._lastPowerNonZeroTime = window._lastPowerNonZeroTime || Date.now();  // 케이던스 0 조건: 파워 0 유지 5초

// ---------- 환경 감지: 앱(WebView) vs 순수 웹 브라우저 (투 트랙 분기) ----------
// window.StelvioInApp: 앱 단 선제 주입 플래그 (ReactNativeWebView 생성 지연 시 판별용)
function isAppEnvironment() {
  try {
    return !!(
      typeof window !== 'undefined' &&
      (window.ReactNativeWebView ||
        window.StelvioInApp ||
        window.StelvioAppChannel === 'webview-native')
    );
  } catch (e) {
    return false;
  }
}
function isWebEnvironment() {
  return !isAppEnvironment();
}
window.isAppEnvironment = window.isAppEnvironment || isAppEnvironment;
window.isWebEnvironment = window.isWebEnvironment || isWebEnvironment;

// 모바일에서 스크립트 로드 실패 시 안내용 스텁 (실제 구현은 아래에서 덮어씀)
function _stelvioBluetoothStub() {
  var msg = '블루투스 연결 기능이 로드되지 않았습니다. 페이지를 새로고침해 주세요.';
  if (typeof showToast === 'function') showToast(msg); else alert(msg);
}
if (typeof window.connectTrainer !== 'function') window.connectTrainer = _stelvioBluetoothStub;
if (typeof window.connectHeartRate !== 'function') window.connectHeartRate = _stelvioBluetoothStub;
if (typeof window.connectPowerMeter !== 'function') window.connectPowerMeter = _stelvioBluetoothStub;
if (typeof window.connectSpeedometer !== 'function') window.connectSpeedometer = _stelvioBluetoothStub;

// ========== Smart Pairing: 기기 저장 및 관리 ==========
const STORAGE_KEY = 'stelvio_saved_devices';
// 인도어 훈련장 등 다수 기기 환경: 브라우저 피커 목록 상한(참고용). 네이티브 requestDevice 피커는 브라우저가 제어.
const MAX_BLUETOOTH_DEVICES_IN_LIST = 50;

// 저장된 기기 로드
function loadSavedDevices() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    return JSON.parse(stored);
  } catch (error) {
    console.error('Failed to load saved devices:', error);
    return [];
  }
}

// 기기 저장
function saveDevice(deviceId, name, deviceType, nickname) {
  try {
    const saved = loadSavedDevices();
    const deviceData = {
      deviceId: deviceId,
      name: name || '알 수 없는 기기',
      nickname: nickname || name || '알 수 없는 기기',
      lastConnected: Date.now(),
      deviceType: deviceType
    };
    
    const existingIndex = saved.findIndex(d => d.deviceId === deviceId && d.deviceType === deviceType);
    if (existingIndex >= 0) {
      saved[existingIndex] = deviceData;
    } else {
      saved.push(deviceData);
    }
    
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    return deviceData;
  } catch (error) {
    console.error('Failed to save device:', error);
    return null;
  }
}

// 저장된 기기에서 특정 타입의 기기 찾기
function getSavedDevicesByType(deviceType) {
  return loadSavedDevices().filter(d => d.deviceType === deviceType);
}

// 저장된 기기 삭제 (캐시/localStorage에서 제거)
// deviceId·deviceType은 문자열/숫자 혼용 가능하므로 비교 시 String으로 통일
function removeSavedDevice(deviceId, deviceType) {
  try {
    const saved = loadSavedDevices();
    const idStr = String(deviceId);
    const typeStr = String(deviceType);
    const filtered = saved.filter(function (d) {
      return String(d.deviceId) !== idStr || String(d.deviceType) !== typeStr;
    });
    if (filtered.length === saved.length) return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
    return true;
  } catch (error) {
    console.error('Failed to remove saved device:', error);
    return false;
  }
}

// 전역 노출 (app.js에서 사용)
window.getSavedDevicesByType = window.getSavedDevicesByType || getSavedDevicesByType;
window.loadSavedDevices = window.loadSavedDevices || loadSavedDevices;
window.saveDevice = window.saveDevice || saveDevice;
window.removeSavedDevice = window.removeSavedDevice || removeSavedDevice;
window.MAX_BLUETOOTH_DEVICES_IN_LIST = MAX_BLUETOOTH_DEVICES_IN_LIST;

// 신규 디바이스 저장 화면 (모바일에서 confirm() 미동작 방지용 커스텀 모달)
// 원인: 연결 직후 동기 호출 시 모바일에서 다른 레이어에 가리거나 페인트 전에 덮여 미표시 → 지연 표시 + 최상단 z-index 적용
// 저장 디바이스 이름: 기기검색 시 사용될 디폴트 이름으로 자동 입력된 상태로 표시 → 확인 후 저장
function showConfirmDeviceNameModal(deviceName, callback) {
  var name = (deviceName && String(deviceName).trim()) || '알 수 없는 기기';
  var cb = typeof callback === 'function' ? callback : null;
  function show() {
    var overlay = document.createElement('div');
    overlay.setAttribute('aria-label', '신규 디바이스 저장');
    overlay.id = 'stelvio-new-device-save-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;';
    var box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:12px;padding:24px;max-width:360px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,0.3);';
    var title = document.createElement('p');
    title.textContent = '신규 디바이스 저장';
    title.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:600;color:#111;';
    var desc = document.createElement('p');
    desc.textContent = '기기 검색 시 사용될 이름으로 저장됩니다. (변경 불가)';
    desc.style.cssText = 'margin:0 0 16px;font-size:13px;color:#666;line-height:1.4;';
    var label = document.createElement('p');
    label.textContent = '저장 디바이스 이름';
    label.style.cssText = 'margin:0 0 6px;font-size:12px;color:#888;';
    var nameDisplay = document.createElement('div');
    nameDisplay.textContent = name;
    nameDisplay.style.cssText = 'padding:12px 14px;background:#f5f5f5;border:1px solid #e0e0e0;border-radius:8px;font-size:15px;color:#111;margin-bottom:20px;';
    var btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';
    var cancel = document.createElement('button');
    cancel.textContent = '취소';
    cancel.style.cssText = 'padding:10px 18px;border:1px solid #ccc;background:#fff;border-radius:8px;cursor:pointer;font-size:14px;';
    var ok = document.createElement('button');
    ok.textContent = '확인';
    ok.style.cssText = 'padding:10px 18px;border:none;background:#2e74e8;color:#fff;border-radius:8px;cursor:pointer;font-size:14px;';
    function close(doSave) {
      if (overlay.parentNode) overlay.remove();
      if (doSave && cb) {
        cb(name);
        if (typeof window.updateDevicesList === 'function') window.updateDevicesList();
        if (typeof window.updateMobileBluetoothDropdownWithSavedDevices === 'function') window.updateMobileBluetoothDropdownWithSavedDevices();
        if (typeof window.updateTrainingScreenBluetoothDropdownWithSavedDevices === 'function') window.updateTrainingScreenBluetoothDropdownWithSavedDevices();
        if (typeof window.updateMobileBluetoothConnectionStatus === 'function') window.updateMobileBluetoothConnectionStatus();
      }
    }
    cancel.onclick = function () { close(false); };
    ok.onclick = function () { close(true); };
    overlay.onclick = function (e) { if (e.target === overlay) close(false); };
    btns.appendChild(cancel);
    btns.appendChild(ok);
    box.appendChild(title);
    box.appendChild(desc);
    box.appendChild(label);
    box.appendChild(nameDisplay);
    box.appendChild(btns);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }
  setTimeout(show, 150);
  return true;
}

// 하위 호환: 기존 showNicknameModal 호출부는 확인 전용 모달로 대체
function showNicknameModal(deviceName, callback) {
  return showConfirmDeviceNameModal(deviceName, callback);
}
window.showConfirmDeviceNameModal = window.showConfirmDeviceNameModal || showConfirmDeviceNameModal;

// 선택한 기기가 저장된 기기와 다를 때 빨간색 경고 모달 (confirm 대체)
function confirmDeviceMismatch(message) {
  return new Promise(function (resolve) {
    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10003;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;';
    var box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:12px;padding:24px;max-width:340px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,0.3);';
    var msg = document.createElement('p');
    msg.textContent = message || '선택한 기기가 저장된 기기와 다른 기기입니다. 이 기기로 연결할까요?';
    msg.style.cssText = 'margin:0 0 20px;font-size:15px;line-height:1.5;color:#c00;font-weight:600;';
    var btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';
    var cancel = document.createElement('button');
    cancel.textContent = '취소';
    cancel.style.cssText = 'padding:10px 18px;border:1px solid #ccc;background:#fff;border-radius:8px;cursor:pointer;font-size:14px;';
    var ok = document.createElement('button');
    ok.textContent = '확인';
    ok.style.cssText = 'padding:10px 18px;border:none;background:#2e74e8;color:#fff;border-radius:8px;cursor:pointer;font-size:14px;';
    function close(choice) {
      overlay.remove();
      resolve(!!choice);
    }
    cancel.onclick = function () { close(false); };
    ok.onclick = function () { close(true); };
    overlay.onclick = function (e) { if (e.target === overlay) close(false); };
    btns.appendChild(cancel);
    btns.appendChild(ok);
    box.appendChild(msg);
    box.appendChild(btns);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  });
}
window.confirmDeviceMismatch = window.confirmDeviceMismatch || confirmDeviceMismatch;

// 저장된 기기 정보로 requestDevice 호출 (getDevices API 미지원 환경용)
// 모바일(iOS-Bluefy, Android): namePrefix와 services를 한 필터에 같이 쓰면 브라우저가 이름 필터를 무시하는 버그 있음
// → 저장된 기기 선택 시 "이름(name/namePrefix)만" 필터로 요청하고, 서비스는 optionalServices로만 지정
async function requestDeviceWithSavedInfo(deviceId, deviceType, savedDeviceName) {
  try {
    if (!navigator.bluetooth || !('requestDevice' in navigator.bluetooth)) {
      throw new Error('Bluetooth API를 사용할 수 없습니다.');
    }
    
    var filters = [];
    var optionalServices;
    
    var hasSavedName = !!(savedDeviceName && String(savedDeviceName).trim());
    if (hasSavedName) {
      var namePrefix = String(savedDeviceName).trim();
      // 이름만 필터(서비스는 필터에 넣지 않음) → 모바일에서 name+services 동시 사용 시 이름 무시되는 버그 회피
      filters = [{ name: namePrefix }, { namePrefix: namePrefix }];
      if (namePrefix.length > 20) filters.push({ namePrefix: namePrefix.substring(0, 20) });
      if (deviceType === 'heartRate') {
        optionalServices = ['heart_rate', UUIDS.HR_SERVICE, 'battery_service'];
      } else if (deviceType === 'trainer') {
        optionalServices = [UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE, UUIDS.CYCLEOPS_SERVICE, UUIDS.WAHOO_SERVICE, UUIDS.TACX_SERVICE, 'device_information', 'battery_service'];
      } else if (deviceType === 'powerMeter') {
        optionalServices = [UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE];
      } else if (deviceType === 'speed') {
        optionalServices = [UUIDS.CSC_SERVICE];
      } else {
        optionalServices = [UUIDS.HR_SERVICE, UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE];
      }
    }
    // 저장된 이름이 있을 때는 절대 넓은 필터 추가 안 함 → 전체 검색으로 넘어가지 않게
    if (filters.length === 0 && !hasSavedName) {
      // 이름 없을 때만: 넓은 필터
      if (deviceType === 'heartRate') {
        filters.push({ services: ['heart_rate'] });
        filters.push({ services: [UUIDS.HR_SERVICE] });
        optionalServices = ['heart_rate', UUIDS.HR_SERVICE, 'battery_service'];
      } else if (deviceType === 'trainer') {
        filters.push({ services: [UUIDS.FTMS_SERVICE] });
        filters.push({ namePrefix: 'CycleOps' });
        filters.push({ namePrefix: 'Hammer' });
        filters.push({ namePrefix: 'Saris' });
        filters.push({ namePrefix: 'Wahoo' });
        filters.push({ namePrefix: 'KICKR' });
        filters.push({ namePrefix: 'Tacx' });
        optionalServices = [UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE, UUIDS.CYCLEOPS_SERVICE, UUIDS.WAHOO_SERVICE, UUIDS.TACX_SERVICE, 'device_information', 'battery_service'];
      } else if (deviceType === 'powerMeter') {
        filters.push({ services: [UUIDS.CPS_SERVICE] });
        filters.push({ services: [UUIDS.CSC_SERVICE] });
        optionalServices = [UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE];
      } else if (deviceType === 'speed') {
        filters.push({ services: [UUIDS.CSC_SERVICE] });
        optionalServices = [UUIDS.CSC_SERVICE];
      }
    }
    
    // 저장된 기기 연결 시: namePrefix 필터만 사용. 실패 시 넓은 필터로 재시도하지 않음 → 다른 기기가 목록에 푸시되는 것 방지
    var device = await navigator.bluetooth.requestDevice({
      filters: filters.length > 0 ? filters : undefined,
      optionalServices: optionalServices
    });
    return device;
  } catch (error) {
    console.error('[requestDeviceWithSavedInfo] 기기 요청 실패:', error);
    throw error;
  }
}

// ---------- 하이브리드 디바이스 스캐닝 (Phase 1: 저장 기기만 → Phase 2: 전체 검색 폴백) ----------
function getOptionalServicesForType(deviceType) {
  if (deviceType === 'heartRate') {
    return ['heart_rate', UUIDS.HR_SERVICE, 'battery_service'];
  }
  if (deviceType === 'trainer') {
    const list = [UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE, UUIDS.CYCLEOPS_SERVICE, UUIDS.WAHOO_SERVICE, UUIDS.TACX_SERVICE, 'device_information', 'battery_service'];
    COMPREHENSIVE_ERG_OPTIONAL_SERVICES.forEach(function (uuid) {
      if (list.indexOf(uuid) === -1) list.push(uuid);
    });
    return list;
  }
  if (deviceType === 'powerMeter') {
    // 스마트 트레이너와 동일하게 크랭크형/페달형 파워미터 모두 노출 (FTMS, CycleOps, Wahoo, Tacx, device_information 등)
    const list = [UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE, UUIDS.CYCLEOPS_SERVICE, UUIDS.WAHOO_SERVICE, UUIDS.TACX_SERVICE, 'device_information', 'battery_service'];
    COMPREHENSIVE_ERG_OPTIONAL_SERVICES.forEach(function (uuid) {
      if (list.indexOf(uuid) === -1) list.push(uuid);
    });
    return list;
  }
  if (deviceType === 'speed') {
    return [UUIDS.CSC_SERVICE];
  }
  return [UUIDS.HR_SERVICE, UUIDS.FTMS_SERVICE, UUIDS.CPS_SERVICE, UUIDS.CSC_SERVICE];
}

// 디바이스 타입별 엄격한 스캔 필터 (TV 등 불필요한 장비 차단)
function getStrictFiltersForType(deviceType) {
  if (deviceType === 'heartRate') {
    return [
      { services: ['heart_rate'] },
      { services: [UUIDS.HR_SERVICE] },
      /* 2026-12-01: 애플워치 심박 방송 앱은 광고에 서비스가 없을 수 있어 이름 접두어로도 찾는다(필터끼리 OR) */
      { namePrefix: 'HeartCast' }, { namePrefix: 'HeartBLE' }, { namePrefix: 'BeatCast' },
      { namePrefix: 'BlueHeart' }, { namePrefix: 'HR Broadcast' }, { namePrefix: 'Apple Watch' }
    ];
  }
  if (deviceType === 'powerMeter') {
    /* 2026-10-19: 광고(advertising)에 Cycling Power 서비스가 안 실리는 파워미터(예: 시마노 FC-R9200-P)는
       서비스 필터로는 선택 창에 안 나온다 → 주요 브랜드 이름 접두어로도 찾는다(필터끼리는 OR). */
    var powerFilters = [
      { services: [UUIDS.CPS_SERVICE] },
      { services: [UUIDS.CSC_SERVICE] }
    ];
    ['FC-', 'SHIMANO', 'Shimano', 'ASSIOMA', 'Assioma', 'Favero', '4iiii', 'STAGES', 'Stages', 'QUARQ', 'Quarq', 'SRAM',
      'XPEDO', 'Xpedo', 'power2max', 'P2M', 'ROTOR', 'Rotor', 'INPEAK', 'SIGEYI', 'Rally', 'RS200', 'Vector', 'Magene P']
      .forEach(function (p) { powerFilters.push({ namePrefix: p }); });
    return powerFilters;
  }
  if (deviceType === 'speed') {
    return [
      { services: [UUIDS.CSC_SERVICE] }
    ];
  }
  if (deviceType === 'trainer') {
    return [
      { services: [UUIDS.FTMS_SERVICE] },
      { namePrefix: 'CycleOps' },
      { namePrefix: 'Saris' },
      { namePrefix: 'Hammer' },
      { namePrefix: 'Wahoo' },
      { namePrefix: 'KICKR' },
      { namePrefix: 'Tacx' },
      { namePrefix: 'ZWEAT' },
      { namePrefix: 'ThinkRider' },
      { namePrefix: 'Magene' },
      { namePrefix: 'Garmin' },
      { namePrefix: 'Elite' }
    ];
  }
  return [];
}

// 모바일: namePrefix+services 동시 사용 시 이름 필터가 무시되는 버그 있음 → 이름만 사용
function buildSavedOnlyFilters(deviceType, savedList) {
  var filters = [];
  var namePrefix;
  savedList.forEach(function (saved) {
    namePrefix = (saved.name && String(saved.name).trim()) || (saved.nickname && String(saved.nickname).trim());
    if (!namePrefix) return;
    filters.push({ name: namePrefix });
    filters.push({ namePrefix: namePrefix });
    if (namePrefix.length > 20) filters.push({ namePrefix: namePrefix.substring(0, 20) });
  });
  return filters;
}

/**
 * 하이브리드 디바이스 선택: Phase 1 저장 기기만 → 취소/미발견 시 Phase 2 전체 검색.
 * isNewSearch === true 이면 Phase 1/1b 건너뛰고 즉시 Phase 2(acceptAllDevices) 실행.
 * 반환: { device, server?, fromReconnect: boolean }. server 있으면 이미 GATT 연결됨.
 */
async function requestDeviceHybrid(deviceType, isNewSearch) {
  if (!navigator.bluetooth || !('requestDevice' in navigator.bluetooth)) {
    var msg = '이 브라우저는 블루투스 기기 검색을 지원하지 않습니다.';
    if (typeof showToast === 'function') showToast(msg);
    throw new Error(msg);
  }

  var optionalServices = getOptionalServicesForType(deviceType);

  // 신규 검색 의도: Phase 1·1b 건너뛰고 바로 엄격 필터로 검색 (TV 등 불필요한 기기 차단)
  if (isNewSearch) {
    try {
      var strictFilters = getStrictFiltersForType(deviceType);
      var device;
      if (strictFilters.length > 0) {
        device = await navigator.bluetooth.requestDevice({
          filters: strictFilters,
          optionalServices: optionalServices
        });
      } else {
        device = await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: optionalServices
        });
      }
      return { device: device, server: null, fromReconnect: false };
    } catch (err) {
      if (err.name === 'NotFoundError') {
        if (typeof showToast === 'function') showToast('기기를 선택하지 않았습니다.');
      } else if (err.name === 'SecurityError') {
        if (typeof showToast === 'function') showToast('블루투스 권한이 필요합니다. 브라우저 설정에서 허용해주세요.');
      }
      throw err;
    }
  }

  var savedDevices = getSavedDevicesByType(deviceType);

  // Phase 1: getDevices() 교차 검증 후 재연결 시도
  if (navigator.bluetooth && 'getDevices' in navigator.bluetooth && savedDevices.length > 0) {
    for (var i = 0; i < savedDevices.length; i++) {
      var saved = savedDevices[i];
      try {
        var result = await reconnectToSavedDevice(saved.deviceId, deviceType);
        if (result && result.device && result.server) {
          return { device: result.device, server: result.server, fromReconnect: true, saved: saved };
        }
      } catch (e) {
        console.warn('[requestDeviceHybrid] 재연결 시도 실패:', saved.deviceId, e);
      }
    }
  }

  // Phase 1b: 저장된 기기만 필터로 requestDevice (저장 목록 있으면)
  if (savedDevices.length > 0) {
    var savedOnlyFilters = buildSavedOnlyFilters(deviceType, savedDevices);
    if (savedOnlyFilters.length > 0) {
      try {
        var device = await navigator.bluetooth.requestDevice({
          filters: savedOnlyFilters,
          optionalServices: optionalServices
        });
        return { device: device, server: null, fromReconnect: false };
      } catch (err) {
        if (err.name === 'NotFoundError' || err.name === 'InvalidStateError') {
          console.log('[requestDeviceHybrid] Phase 1 취소 또는 미발견 → 전체 검색으로 전환');
        } else {
          if (err.name === 'SecurityError' && typeof showToast === 'function') {
            showToast('블루투스 권한이 필요합니다. 브라우저 설정에서 허용해주세요.');
          }
          throw err;
        }
      }
    }
  }

  // Phase 2: 엄격한 다중 필터로 검색 (TV 등 불필요한 기기 차단), 필터 없으면 acceptAllDevices 폴백
  try {
    var strictFilters = getStrictFiltersForType(deviceType);
    var device;
    if (strictFilters.length > 0) {
      device = await navigator.bluetooth.requestDevice({
        filters: strictFilters,
        optionalServices: optionalServices
      });
    } else {
      device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: optionalServices
      });
    }
    return { device: device, server: null, fromReconnect: false };
  } catch (err) {
    if (err.name === 'NotFoundError') {
      if (typeof showToast === 'function') showToast('기기를 선택하지 않았습니다.');
    } else if (err.name === 'SecurityError') {
      if (typeof showToast === 'function') showToast('블루투스 권한이 필요합니다. 브라우저 설정에서 허용해주세요.');
    }
    throw err;
  }
}

window.requestDeviceHybrid = window.requestDeviceHybrid || requestDeviceHybrid;

function notifyBluetoothConnected(deviceType) {
  try {
    window.dispatchEvent(new CustomEvent('stelvio-bluetooth-connected', { detail: { deviceType } }));
  } catch (e) {}
}

// 저장된 디바이스 전용 검색 타임아웃 (ms). 이 시간 내 미발견 시 일반 검색으로 전환 (하이브리드)
// BLE 발견은 보통 5~15초 내 완료되므로 20초로 설정 (확장성: 블루투스 개인훈련 대시보드에서도 동일 상수 사용)
const SAVED_DEVICE_SEARCH_TIMEOUT_MS = 20000;
window.SAVED_DEVICE_SEARCH_TIMEOUT_MS = SAVED_DEVICE_SEARCH_TIMEOUT_MS;

// 저장된 디바이스 재연결: 1회 시도 후 실패 시 지수 백오프(1s→2s→4s→8s)로 최대 4회 재시도. 무한 폴링 제거.
// 반환: { success: true, result: { device, server } } 또는 { success: false, fallback: 'general' }
var EXPONENTIAL_BACKOFF_MS = [1000, 2000, 4000, 8000];
var MAX_RECONNECT_ATTEMPTS = 5; // 1회 즉시 + 4회 백오프
async function tryReconnectToSavedDeviceWithPolling(deviceId, deviceType) {
  const idStr = String(deviceId);
  const reconnectFn = typeof reconnectToSavedDevice === 'function' ? reconnectToSavedDevice : (window.reconnectToSavedDevice || null);
  if (!reconnectFn) return { success: false, fallback: 'general' };

  if (!navigator.bluetooth || !('getDevices' in navigator.bluetooth))
    return { success: false, fallback: 'general' };

  let result = await reconnectFn(idStr, deviceType);
  if (result) return { success: true, result };

  for (var i = 0; i < EXPONENTIAL_BACKOFF_MS.length && i < MAX_RECONNECT_ATTEMPTS - 1; i++) {
    await new Promise(function (r) { setTimeout(r, EXPONENTIAL_BACKOFF_MS[i]); });
    result = await reconnectFn(idStr, deviceType);
    if (result) return { success: true, result };
  }
  return { success: false, fallback: 'general' };
}
window.tryReconnectToSavedDeviceWithPolling = window.tryReconnectToSavedDeviceWithPolling || tryReconnectToSavedDeviceWithPolling;

// 저장된 기기에 재연결 시도
// iOS/Bluefy: getDevices()가 비어있거나 ID 형식이 다르면 null 반환 → 호출자가 requestDevice 폴백 사용
async function reconnectToSavedDevice(deviceId, deviceType) {
  try {
    // getDevices() API 지원 여부 확인
    if (!navigator.bluetooth || !('getDevices' in navigator.bluetooth)) {
      return null;
    }
    
    console.log('[reconnectToSavedDevice] 페어링된 기기 목록 조회 중...', { deviceId, deviceType });
    const pairedDevices = await navigator.bluetooth.getDevices();
    console.log('[reconnectToSavedDevice] 페어링된 기기 수:', pairedDevices.length);
    
    if (pairedDevices.length > 0) {
      console.log('[reconnectToSavedDevice] 페어링된 기기 ID 목록:', pairedDevices.map(d => d.id));
    }
    
    // iOS/Bluefy: id가 문자열·숫자 혼용될 수 있으므로 String 비교
    const deviceIdStr = String(deviceId);
    const device = pairedDevices.find(function (d) { return String(d.id) === deviceIdStr; });
    
    if (!device) {
      console.warn('[reconnectToSavedDevice] 페어링 목록에 없음 → requestDevice 폴백 가능:', { deviceId: deviceIdStr, deviceType, pairedCount: pairedDevices.length });
      return null;
    }
    
    console.log('[reconnectToSavedDevice] 기기 발견:', { name: device.name, id: device.id });
    
    if (!device.gatt) {
      return null;
    }
    
    console.log('[reconnectToSavedDevice] GATT 서버 연결 시도...');
    const server = await device.gatt.connect();
    console.log('[reconnectToSavedDevice] 연결 성공');
    return { device, server };
  } catch (error) {
    console.warn('[reconnectToSavedDevice] 재연결 실패(폴백 시도):', error.message || error);
    return null;
  }
}

// 저장된 기기 ID로 직접 연결 (Bluetooth Individual 등에서 특정 저장 기기 클릭 시 사용)
// getDevices() 미지원(Android) 또는 페어링 목록에 없음(iOS/Bluefy) 시 저장된 기기 이름으로 requestDevice() 호출 후 연결
async function connectToSavedDeviceById(deviceId, deviceType) {
  var loadFn = typeof window.loadSavedDevices === 'function' ? window.loadSavedDevices : (typeof loadSavedDevices === 'function' ? loadSavedDevices : function () { return []; });
  var allSaved = loadFn();
  var saved = allSaved.find(function (d) { return String(d.deviceId) === String(deviceId) && String(d.deviceType) === String(deviceType); });
  if (!saved) {
    throw new Error('저장된 기기를 찾을 수 없습니다.');
  }
  var result = null;
  try {
    result = await reconnectToSavedDevice(deviceId, deviceType);
  } catch (e) {
    result = null;
  }
  var nameForFilter = (String(saved.name || '').trim() || String(saved.nickname || '').trim());
  if (!result && navigator.bluetooth && 'requestDevice' in navigator.bluetooth) {
    try {
      if (typeof showConnectionStatus === 'function') showConnectionStatus(true);
      var device = null;
      if (nameForFilter) {
        if (typeof showToast === 'function') showToast('저장된 기기 이름으로 검색 중… 목록에서 본인 기기를 선택하세요.');
        try {
          device = await requestDeviceWithSavedInfo(deviceId, deviceType, nameForFilter);
        } catch (nameErr) {
          if (nameErr.name === 'NotFoundError') {
            var firstWord = nameForFilter.split(/\s/)[0] || nameForFilter.substring(0, 10);
            if (firstWord && firstWord.length >= 2) {
              try {
                if (typeof showToast === 'function') showToast('기기 검색 중… 목록에서 본인 기기를 선택하세요.');
                device = await requestDeviceWithSavedInfo(deviceId, deviceType, firstWord);
              } catch (retryErr) {
                if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
                if (typeof showToast === 'function') showToast('저장된 기기를 찾을 수 없습니다. 전원과 연결 상태를 확인해주세요.');
                return null;
              }
            } else {
              if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
              if (typeof showToast === 'function') showToast('저장된 기기를 찾을 수 없습니다. 전원과 연결 상태를 확인해주세요.');
              return null;
            }
          } else {
            throw nameErr;
          }
        }
      } else {
        if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
        if (typeof showToast === 'function') showToast('저장된 기기를 찾을 수 없습니다. 전원과 연결 상태를 확인해주세요.');
        return null;
      }
      var server = await device.gatt.connect();
      result = { device: device, server: server };
      if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
      if (result && result.device && String(result.device.id) !== String(deviceId)) {
        if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
        var confirmFn = typeof confirmDeviceMismatch === 'function' ? confirmDeviceMismatch : (window.confirmDeviceMismatch || function (msg) { return Promise.resolve(confirm(msg)); });
        var goAhead = await confirmFn('선택한 기기가 저장된 기기와 다른 기기입니다. 이 기기로 연결할까요?');
        if (!goAhead) {
          try { result.device.gatt.disconnect(); } catch (e) {}
          result = null;
        }
        if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
      }
    } catch (reqErr) {
      if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
      if (reqErr.name === 'NotFoundError') {
        if (typeof showToast === 'function') showToast('저장된 기기를 찾을 수 없습니다. 전원과 연결 상태를 확인해주세요.');
        return null;
      }
      throw reqErr;
    }
  }
  if (!result) return null;
  var device = result.device, server = result.server;

  var _safeGetService = async (uuid) => { try { return await server.getPrimaryService(uuid); } catch (e) { return null; } };
  var _safeGetChar = async (svc, uuid) => { if (!svc) return null; try { return await svc.getCharacteristic(uuid); } catch (e) { return null; } };

  if (deviceType === 'heartRate') {
    let service;
    try { service = await server.getPrimaryService('heart_rate'); } catch (e) { service = await server.getPrimaryService(UUIDS.HR_SERVICE); }
    let characteristic;
    try { characteristic = await service.getCharacteristic('heart_rate_measurement'); } catch (e) { characteristic = await service.getCharacteristic(0x2A37); }
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleHeartRateData);
    window.connectedDevices.heartRate = { name: device.name || saved.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'heartRate' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', () => handleDisconnect('heartRate', device));
    saveDevice(saved.deviceId, device.name || saved.name, 'heartRate', saved.nickname);
    if (typeof updateDevicesList === 'function') updateDevicesList();
    if (typeof notifyBluetoothConnected === 'function') notifyBluetoothConnected('heartRate');
    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
    if (typeof showToast === 'function') showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
    return { device, server };
  }

  if (deviceType === 'trainer') {
    let dataChar = null, dataProtocol = 'UNKNOWN';
    if (!dataChar) {
      const svc = await _safeGetService(UUIDS.FTMS_SERVICE);
      dataChar = await _safeGetChar(svc, UUIDS.FTMS_DATA);
      if (dataChar) dataProtocol = 'FTMS';
    }
    if (!dataChar) {
      const svc = await _safeGetService(UUIDS.CPS_SERVICE);
      dataChar = await _safeGetChar(svc, UUIDS.CPS_DATA);
      if (dataChar) dataProtocol = 'CPS';
    }
    if (!dataChar) {
      const svc = await _safeGetService(UUIDS.CYCLEOPS_SERVICE);
      if (svc) {
        try {
          const chars = await svc.getCharacteristics();
          if (chars.length > 0) { dataChar = chars[0]; dataProtocol = 'CYCLEOPS_LEGACY'; }
        } catch (e) {}
      }
    }
    if (!dataChar) throw new Error('데이터 전송 서비스를 찾을 수 없습니다.');
    await dataChar.startNotifications();
    const parser = (dataProtocol === 'FTMS') ? handleTrainerData : handlePowerMeterData;
    dataChar.addEventListener('characteristicvaluechanged', parser);
    let controlChar = null, controlProtocol = 'NONE';
    const svcFtms = await _safeGetService(UUIDS.FTMS_SERVICE);
    controlChar = await _safeGetChar(svcFtms, UUIDS.FTMS_CONTROL);
    if (controlChar) controlProtocol = 'FTMS';
    if (!controlChar) {
      const svcCy = await _safeGetService(UUIDS.CYCLEOPS_SERVICE);
      controlChar = await _safeGetChar(svcCy, UUIDS.CYCLEOPS_CONTROL);
      if (controlChar) controlProtocol = 'CYCLEOPS';
    }
    if (!controlChar) {
      const svcWahoo = await _safeGetService(UUIDS.WAHOO_SERVICE);
      controlChar = await _safeGetChar(svcWahoo, UUIDS.WAHOO_CONTROL);
      if (controlChar) controlProtocol = 'WAHOO';
    }
    window.connectedDevices.trainer = {
      name: device.name || saved.name, device, server, characteristic: dataChar, controlPoint: controlChar,
      protocol: controlProtocol, dataProtocol: dataProtocol, realProtocol: controlProtocol
    };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'trainer' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', () => handleDisconnect('trainer', device));
    saveDevice(saved.deviceId, device.name || saved.name, 'trainer', saved.nickname);
    if (typeof updateDevicesList === 'function') updateDevicesList();
    if (typeof notifyBluetoothConnected === 'function') notifyBluetoothConnected('trainer');
    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
    if (typeof showToast === 'function') showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결됨 [' + dataProtocol + ']');
    if (window.ergController) setTimeout(function () { window.ergController.initializeTrainer(); }, 500);
    return { device, server };
  }

  if (deviceType === 'powerMeter') {
    let service, characteristic;
    try {
      service = await server.getPrimaryService(UUIDS.CPS_SERVICE);
      characteristic = await service.getCharacteristic(UUIDS.CPS_DATA);
    } catch (e) {
      service = await server.getPrimaryService(UUIDS.CSC_SERVICE);
      characteristic = await service.getCharacteristic(0x2A5B);
    }
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handlePowerMeterData);
    window.connectedDevices.powerMeter = { name: device.name || saved.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'powerMeter' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', () => handleDisconnect('powerMeter', device));
    saveDevice(saved.deviceId, device.name || saved.name, 'powerMeter', saved.nickname);
    if (typeof updateDevicesList === 'function') updateDevicesList();
    if (typeof notifyBluetoothConnected === 'function') notifyBluetoothConnected('powerMeter');
    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
    if (typeof showToast === 'function') showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
    return { device, server };
  }

  if (deviceType === 'speed') {
    const service = await server.getPrimaryService(UUIDS.CSC_SERVICE);
    const characteristic = await service.getCharacteristic(0x2A5B);
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleSpeedSensorData);
    window._lastSpeedUpdateTime = 0;
    window.connectedDevices.speed = { name: device.name || saved.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'speed' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', () => handleDisconnect('speed', device));
    saveDevice(saved.deviceId, device.name || saved.name, 'speed', saved.nickname);
    if (typeof updateDevicesList === 'function') updateDevicesList();
    if (typeof notifyBluetoothConnected === 'function') notifyBluetoothConnected('speed');
    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
    if (typeof showToast === 'function') showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
    return { device, server };
  }

  return null;
}

// 전역 노출 (app.js에서 사용)
window.reconnectToSavedDevice = window.reconnectToSavedDevice || reconnectToSavedDevice;
window.connectToSavedDeviceById = window.connectToSavedDeviceById || connectToSavedDeviceById;
window.requestDeviceWithSavedInfo = window.requestDeviceWithSavedInfo || requestDeviceWithSavedInfo;
window.handleHeartRateData = window.handleHeartRateData || handleHeartRateData;
window.handlePowerMeterData = window.handlePowerMeterData || handlePowerMeterData;
window.handleTrainerData = window.handleTrainerData || handleTrainerData;
window.handleDisconnect = window.handleDisconnect || handleDisconnect; 

// UI Helpers (Preserved)
window.showConnectionStatus = window.showConnectionStatus || function (show) {
  const el = document.getElementById("connectionStatus");
  if (el) el.classList.toggle("hidden", !show);
};
window.showToast = window.showToast || function (msg) {
  const t = document.getElementById("toast");
  if (!t) { console.log("[TOAST]", msg); return; }
  t.classList.remove("hidden");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2400);
};
window.updateDevicesList = function () {
    if (typeof window.updateDeviceButtonImages === 'function') window.updateDeviceButtonImages();
};

// ── [Connection Engine] ──

async function connectTrainer(isNewSearch) {
  if (typeof isNewSearch === 'undefined') isNewSearch = false;
  try {
    showConnectionStatus(true);
    
    // 기존 트레이너 연결 해제 (나중에 연결한 기기가 이전 기기를 대체)
    if (window.connectedDevices?.trainer) {
      console.log('[connectTrainer] 기존 트레이너 연결 해제 중...', window.connectedDevices.trainer.name);
      try {
        const oldDevice = window.connectedDevices.trainer.device;
        if (oldDevice && oldDevice.gatt && oldDevice.gatt.connected) {
          await oldDevice.gatt.disconnect();
        }
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('trainer', oldDevice); } finally { window._stelvioSkipAutoReconnect = false; } }
        // UI 업데이트를 위해 잠시 대기
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (disconnectError) {
        console.warn('[connectTrainer] 기존 연결 해제 실패:', disconnectError);
        // 강제로 연결 상태 해제
        window.connectedDevices.trainer = null;
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('trainer', null); } finally { window._stelvioSkipAutoReconnect = false; } }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    console.log('[connectTrainer] ZWIFT-Class Scan (Dual-Channel) Started...');

    var hybrid = await requestDeviceHybrid('trainer', isNewSearch);
    var device = hybrid.device;
    var server = hybrid.server;

    if (hybrid.fromReconnect && server && hybrid.saved) {
      var saved = hybrid.saved;
      var _safeGetService = async (uuid) => { try { return await server.getPrimaryService(uuid); } catch (e) { return null; } };
      var _safeGetChar = async (svc, uuid) => { if (!svc) return null; try { return await svc.getCharacteristic(uuid); } catch (e) { return null; } };
      var dataChar = null, dataProtocol = 'UNKNOWN';
      if (!dataChar) { var svc = await _safeGetService(UUIDS.FTMS_SERVICE); dataChar = await _safeGetChar(svc, UUIDS.FTMS_DATA); if (dataChar) dataProtocol = 'FTMS'; }
      if (!dataChar) { svc = await _safeGetService(UUIDS.CPS_SERVICE); dataChar = await _safeGetChar(svc, UUIDS.CPS_DATA); if (dataChar) dataProtocol = 'CPS'; }
      if (!dataChar) { svc = await _safeGetService(UUIDS.CYCLEOPS_SERVICE); if (svc) { try { var chars = await svc.getCharacteristics(); if (chars.length > 0) { dataChar = chars[0]; dataProtocol = 'CYCLEOPS_LEGACY'; } } catch (e) {} } }
      if (!dataChar) throw new Error('데이터 전송 서비스를 찾을 수 없습니다.');
      await dataChar.startNotifications();
      dataChar.addEventListener('characteristicvaluechanged', (dataProtocol === 'FTMS') ? handleTrainerData : handlePowerMeterData);
      var controlChar = null, controlProtocol = 'NONE';
      svc = await _safeGetService(UUIDS.FTMS_SERVICE); controlChar = await _safeGetChar(svc, UUIDS.FTMS_CONTROL); if (controlChar) controlProtocol = 'FTMS';
      if (!controlChar) { svc = await _safeGetService(UUIDS.CYCLEOPS_SERVICE); controlChar = await _safeGetChar(svc, UUIDS.CYCLEOPS_CONTROL); if (controlChar) controlProtocol = 'CYCLEOPS'; }
      if (!controlChar) { svc = await _safeGetService(UUIDS.WAHOO_SERVICE); controlChar = await _safeGetChar(svc, UUIDS.WAHOO_CONTROL); if (controlChar) controlProtocol = 'WAHOO'; }
      window.connectedDevices.trainer = { name: device.name || saved.name, device, server, characteristic: dataChar, controlPoint: controlChar, protocol: controlProtocol, dataProtocol: dataProtocol, realProtocol: controlProtocol };
      window.isSensorConnected = true;
      try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'trainer' } })); } catch (e) {}
      device.addEventListener('gattserverdisconnected', function () { handleDisconnect('trainer', device); });
      saveDevice(saved.deviceId, device.name || saved.name, 'trainer', saved.nickname);
      updateDevicesList();
      notifyBluetoothConnected('trainer');
      showConnectionStatus(false);
      var statusMsg = '✅ ' + (saved.nickname || device.name || saved.name) + ' 연결됨 [' + dataProtocol + ']';
      if (controlChar) statusMsg += '\n⚡ ERG 제어 가능 [' + controlProtocol + ']'; else statusMsg += '\n⚠️ 파워미터 모드 (제어 불가)';
      showToast(statusMsg);
      if (window.ergController) setTimeout(function () { window.ergController.initializeTrainer(); }, 500);
      return;
    }

    server = await device.gatt.connect();

    // Helper: Safe Service Discovery (같은 함수 내 위쪽 if 블록에서 이미 var로 선언될 수 있으므로 재선언 방지)
    var _safeGetService = async (uuid) => { try { return await server.getPrimaryService(uuid); } catch (e) { return null; } };
    var _safeGetChar = async (svc, uuid) => { if (!svc) return null; try { return await svc.getCharacteristic(uuid); } catch (e) { return null; } };

    // 3. Data Channel Discovery (FTMS -> CPS -> Legacy) — 상단 if 블록과 동일 스코프이므로 var 사용
    var dataChar = null;
    var dataProtocol = 'UNKNOWN';

    // A. FTMS
    if (!dataChar) {
      const svc = await _safeGetService(UUIDS.FTMS_SERVICE);
      dataChar = await _safeGetChar(svc, UUIDS.FTMS_DATA);
      if(dataChar) dataProtocol = 'FTMS';
    }
    // B. CPS
    if (!dataChar) {
      const svc = await _safeGetService(UUIDS.CPS_SERVICE);
      dataChar = await _safeGetChar(svc, UUIDS.CPS_DATA);
      if(dataChar) dataProtocol = 'CPS';
    }
    // C. Legacy (CycleOps)
    if (!dataChar) {
       const svc = await _safeGetService(UUIDS.CYCLEOPS_SERVICE);
       if (svc) {
           try {
             const chars = await svc.getCharacteristics();
             // Often the first char is notification
             if (chars.length > 0) { dataChar = chars[0]; dataProtocol = 'CYCLEOPS_LEGACY'; }
           } catch(e) {}
       }
    }
    
    if (!dataChar) throw new Error("데이터 전송 서비스를 찾을 수 없습니다.");
    
    await dataChar.startNotifications();
    const parser = (dataProtocol === 'FTMS') ? handleTrainerData : handlePowerMeterData; 
    dataChar.addEventListener("characteristicvaluechanged", parser);

    // 4. Control Channel Discovery (Independent Search) — 상단 if 블록과 동일 스코프이므로 var 사용
    var controlChar = null;
    var controlProtocol = 'NONE';

    // A. FTMS Control
    if (!controlChar) {
      const svc = await _safeGetService(UUIDS.FTMS_SERVICE);
      controlChar = await _safeGetChar(svc, UUIDS.FTMS_CONTROL);
      if(controlChar) controlProtocol = 'FTMS';
    }
    // B. CycleOps / Hammer Control (Legacy)
    if (!controlChar) {
      const svc = await _safeGetService(UUIDS.CYCLEOPS_SERVICE);
      controlChar = await _safeGetChar(svc, UUIDS.CYCLEOPS_CONTROL);
      if(controlChar) controlProtocol = 'CYCLEOPS';
    }
    // C. Wahoo Control (Legacy)
    if (!controlChar) {
      const svc = await _safeGetService(UUIDS.WAHOO_SERVICE);
      controlChar = await _safeGetChar(svc, UUIDS.WAHOO_CONTROL);
      if(controlChar) controlProtocol = 'WAHOO';
    }

    // 5. Finalize Connection Object
    window.connectedDevices.trainer = {
      name: device.name, device, server, characteristic: dataChar, controlPoint: controlChar,
      protocol: controlProtocol, dataProtocol: dataProtocol, realProtocol: controlProtocol
    };

    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'trainer' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', function () { handleDisconnect('trainer', device); });

    // Phase 3: 연결 성공 후 저장 여부 판별 (String(device.id)로 비교), 신규일 때만 저장 모달
    var deviceName = device.name || '알 수 없는 기기';
    var saved = loadSavedDevices().find(function (d) { return String(d.deviceId) === String(device.id) && String(d.deviceType) === 'trainer'; });

    if (!saved) {
      try {
        window.dispatchEvent(new CustomEvent('stelvio-show-new-device-save-modal', {
          detail: { deviceId: device.id, deviceName: deviceName, deviceType: 'trainer' }
        }));
      } catch (evErr) {
        if (typeof showConfirmDeviceNameModal === 'function') showConfirmDeviceNameModal(deviceName, function (nameToSave) {
          saveDevice(device.id, nameToSave, 'trainer', nameToSave);
          if (typeof showToast === 'function') showToast('✅ ' + nameToSave + ' 저장 완료');
        });
      }
    } else {
      saveDevice(device.id, deviceName, 'trainer', saved.name || deviceName);
    }

    updateDevicesList();
    notifyBluetoothConnected('trainer');
    showConnectionStatus(false);

    var displayName = saved ? (saved.name || deviceName) : deviceName;
    var statusMsg = '✅ ' + displayName + ' 연결됨 [' + dataProtocol + ']';
    if (controlChar) statusMsg += '\n⚡ ERG 제어 가능 [' + controlProtocol + ']';
    else statusMsg += '\n⚠️ 파워미터 모드 (제어 불가)';
    showToast(statusMsg);

    if (window.ergController) setTimeout(function () { window.ergController.initializeTrainer(); }, 500);

  } catch (err) {
    showConnectionStatus(false);
    console.error(err);
    if (err.name !== 'NotFoundError' && err.name !== 'SecurityError') {
      if (typeof showToast === 'function') showToast('연결 실패: ' + (err.message || '알 수 없는 오류'));
      else alert('❌ 연결 실패: ' + err.message);
    }
  }
}

// ── [Data Parsers - STRICTLY PRESERVED] ──

function handleTrainerData(e) {
  const dv = e.target.value;
  if (dv.byteLength < 4) return;
  
  let off = 0;
  const flags = dv.getUint16(off, true); off += 2;
  off += 2; // Speed (Mandatory)

  if (flags & 0x0002) off += 2; // Avg Speed

  if (flags & 0x0004) { // Cadence
    const cadenceRaw = dv.getUint16(off, true); off += 2;
    const rpm = Math.round(cadenceRaw * 0.5);
    window.liveData.cadence = rpm;
    notifyChildWindows('cadence', rpm);
    window._lastCadenceUpdateTime['trainer'] = Date.now();
  }
  
  if (flags & 0x0008) off += 2; // Avg Cadence
  if (flags & 0x0010) off += 3; // Total Distance
  if (flags & 0x0020) off += 2; // Resistance
  
  if (flags & 0x0040) { // Power
    const p = dv.getInt16(off, true); off += 2;
    if (!Number.isNaN(p)) {
      // 파워미터가 연결되어 있으면 트레이너 파워 값 무시 (파워미터 우선)
      if (!window.connectedDevices?.powerMeter) {
        window.liveData.power = p;
        window._lastPowerUpdateTime = Date.now();
        if (p > 0) window._lastPowerNonZeroTime = Date.now();
        // ★ 3-Second Power Buffer Logic (Preserved)
        if (typeof window.addPowerToBuffer === 'function') window.addPowerToBuffer(p);
        if(window.ergController) window.ergController.updatePower(p);
        notifyChildWindows('power', p);
      }
      // 파워미터가 연결되어 있으면 트레이너 파워 값은 무시 (파워미터가 더 정확)
    }
  }
}

function handlePowerMeterData(event) {
  const dv = event.target.value;
  let off = 0;
  const flags = dv.getUint16(off, true); off += 2;
  
  const instPower = dv.getInt16(off, true); off += 2;
  if (!Number.isNaN(instPower)) {
    window.liveData.power = instPower;
    window._lastPowerUpdateTime = Date.now();
    if (instPower > 0) window._lastPowerNonZeroTime = Date.now();
    // ★ 3-Second Power Buffer Logic (Preserved)
    if (typeof window.addPowerToBuffer === 'function') window.addPowerToBuffer(instPower);
    if(window.ergController) window.ergController.updatePower(instPower);
    notifyChildWindows('power', instPower);
  }
  
  if (flags & 0x0001) off += 1;
  if (flags & 0x0004) off += 2;
  if (flags & 0x0010) off += 6;
  
  // ★ Garmin-Style Complex Cadence Logic (Preserved)
  if (flags & 0x0020) { 
    const cumulativeCrankRevolutions = dv.getUint16(off, true); off += 2;
    const lastCrankEventTime = dv.getUint16(off, true); off += 2;
    
    const deviceKey = window.connectedDevices.trainer ? 'trainer' : 'powerMeter';
    const lastData = window._lastCrankData[deviceKey];
    
    if (lastData && lastCrankEventTime !== lastData.lastCrankEventTime) {
      let timeDiff = lastCrankEventTime - lastData.lastCrankEventTime;
      if (timeDiff < 0) timeDiff += 65536; // Handle Overflow
      let revDiff = cumulativeCrankRevolutions - lastData.cumulativeCrankRevolutions;
      if (revDiff < 0) revDiff += 65536; // Handle Overflow
      
      if (timeDiff > 0 && revDiff > 0) {
        const timeInSeconds = timeDiff / 1024.0;
        const cadence = Math.round((revDiff / timeInSeconds) * 60);
        if (cadence > 0 && cadence <= 250) {
          window.liveData.cadence = cadence;
          window._lastCadenceUpdateTime[deviceKey] = Date.now();
          notifyChildWindows('cadence', cadence);
        }
      }
    }
    window._lastCrankData[deviceKey] = { cumulativeCrankRevolutions, lastCrankEventTime, timestamp: Date.now() };
  }
}

// 스피드/케이던스 분리형 센서(CSC) 전용 데이터 파서 (와트바이크 등 대응)
function handleCSCData(event) {
  const dv = event.target.value;
  let off = 0;
  const flags = dv.getUint8(off); off += 1;

  if (flags & 0x01) off += 6; // Wheel Revolution Data Present (Skip)

  if (flags & 0x02) { // Crank Revolution Data Present (Cadence)
    const cumulativeCrankRevolutions = dv.getUint16(off, true); off += 2;
    const lastCrankEventTime = dv.getUint16(off, true); off += 2;

    const deviceKey = window.connectedDevices.trainer ? 'trainer' : 'powerMeter';
    const lastData = window._lastCrankData[deviceKey];

    if (lastData && lastCrankEventTime !== lastData.lastCrankEventTime) {
      let timeDiff = lastCrankEventTime - lastData.lastCrankEventTime;
      if (timeDiff < 0) timeDiff += 65536; // Overflow 처리
      let revDiff = cumulativeCrankRevolutions - lastData.cumulativeCrankRevolutions;
      if (revDiff < 0) revDiff += 65536; // Overflow 처리

      if (timeDiff > 0 && revDiff > 0) {
        const timeInSeconds = timeDiff / 1024.0;
        const cadence = Math.round((revDiff / timeInSeconds) * 60);
        if (cadence > 0 && cadence <= 250) {
          window.liveData.cadence = cadence;
          window._lastCadenceUpdateTime[deviceKey] = Date.now();
          if (typeof notifyChildWindows === 'function') notifyChildWindows('cadence', cadence);
        }
      }
    }
    window._lastCrankData[deviceKey] = { cumulativeCrankRevolutions, lastCrankEventTime, timestamp: Date.now() };
  }
}
window.handleCSCData = window.handleCSCData || handleCSCData;

// 속도계 센서(CSC) 전용 데이터 파서 — 휠 회전 데이터로 속도(km/h) 계산
const WHEEL_CIRCUMFERENCE_M = 2.1; // 700c 기본값
window._lastWheelData = window._lastWheelData || {};
function handleSpeedSensorData(event) {
  const dv = event.target.value;
  let off = 0;
  const flags = dv.getUint8(off); off += 1;
  if (flags & 0x01) {
    const cumulativeWheelRevolutions = dv.getUint32(off, true); off += 4;
    const lastWheelEventTime = dv.getUint16(off, true); off += 2;
    const lastData = window._lastWheelData['speed'];
    if (lastData && lastWheelEventTime !== lastData.lastWheelEventTime) {
      let timeDiff = lastWheelEventTime - lastData.lastWheelEventTime;
      if (timeDiff < 0) timeDiff += 65536;
      const revDiff = cumulativeWheelRevolutions - lastData.cumulativeWheelRevolutions;
      if (timeDiff > 0 && revDiff > 0) {
        const timeInSeconds = timeDiff / 1024.0;
        const wheelM = (window.StelvioDeviceBridgeStorage && window.StelvioDeviceBridgeStorage.getWheelCircMm) ? window.StelvioDeviceBridgeStorage.getWheelCircMm() / 1000 : WHEEL_CIRCUMFERENCE_M; // 설정의 바퀴 사이즈
        const speedKmh = (revDiff * wheelM / timeInSeconds) * 3.6;
        if (speedKmh > 0 && speedKmh <= 150) {
          window.liveData.speed = Math.round(speedKmh * 10) / 10;
          window._lastSpeedUpdateTime = Date.now();
          if (typeof notifyChildWindows === 'function') notifyChildWindows('speed', window.liveData.speed);
          if (typeof window.updateMobileSpeedArc === 'function') window.updateMobileSpeedArc();
          if (typeof window.updateIndivSpeedArc === 'function') window.updateIndivSpeedArc();
        }
      }
    } else if (lastData && lastWheelEventTime === lastData.lastWheelEventTime) {
      window.liveData.speed = 0;
      window._lastSpeedUpdateTime = Date.now();
      if (typeof window.updateMobileSpeedArc === 'function') window.updateMobileSpeedArc();
      if (typeof window.updateIndivSpeedArc === 'function') window.updateIndivSpeedArc();
    }
    window._lastWheelData['speed'] = { cumulativeWheelRevolutions, lastWheelEventTime };
  }
}
window.handleSpeedSensorData = window.handleSpeedSensorData || handleSpeedSensorData;

// (Helper functions for HR/PM connection are kept standard)
async function connectHeartRate(isNewSearch) {
  if (typeof isNewSearch === 'undefined') isNewSearch = false;
  try {
    showConnectionStatus(true);
    
    // 기존 심박계 연결 해제 (나중에 연결한 기기가 이전 기기를 대체)
    if (window.connectedDevices?.heartRate) {
      console.log('[connectHeartRate] 기존 심박계 연결 해제 중...', window.connectedDevices.heartRate.name);
      try {
        const oldDevice = window.connectedDevices.heartRate.device;
        if (oldDevice && oldDevice.gatt && oldDevice.gatt.connected) {
          await oldDevice.gatt.disconnect();
        }
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('heartRate', oldDevice); } finally { window._stelvioSkipAutoReconnect = false; } }
        // UI 업데이트를 위해 잠시 대기
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (disconnectError) {
        console.warn('[connectHeartRate] 기존 연결 해제 실패:', disconnectError);
        // 강제로 연결 상태 해제
        window.connectedDevices.heartRate = null;
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('heartRate', null); } finally { window._stelvioSkipAutoReconnect = false; } }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    var hybrid = await requestDeviceHybrid('heartRate', isNewSearch);
    var device = hybrid.device;
    var server = hybrid.server;

    if (hybrid.fromReconnect && server && hybrid.saved) {
      var saved = hybrid.saved;
      var service;
      try { service = await server.getPrimaryService('heart_rate'); } catch (e) { service = await server.getPrimaryService(UUIDS.HR_SERVICE); }
      var characteristic;
      try { characteristic = await service.getCharacteristic('heart_rate_measurement'); } catch (e) { characteristic = await service.getCharacteristic(0x2A37); }
      await characteristic.startNotifications();
      characteristic.addEventListener('characteristicvaluechanged', handleHeartRateData);
      window.connectedDevices.heartRate = { name: device.name || saved.name, device, server, characteristic };
      window.isSensorConnected = true;
      try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'heartRate' } })); } catch (e) {}
      device.addEventListener('gattserverdisconnected', function () { handleDisconnect('heartRate', device); });
      saveDevice(saved.deviceId, device.name || saved.name, 'heartRate', saved.nickname);
      updateDevicesList();
      notifyBluetoothConnected('heartRate');
      showConnectionStatus(false);
      showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
      return;
    }

    server = await device.gatt.connect();
    var service;
    try { service = await server.getPrimaryService('heart_rate'); } catch (e) { service = await server.getPrimaryService(UUIDS.HR_SERVICE); }
    var characteristic;
    try { characteristic = await service.getCharacteristic('heart_rate_measurement'); } catch (e) { characteristic = await service.getCharacteristic(0x2A37); }
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleHeartRateData);
    window.connectedDevices.heartRate = { name: device.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'heartRate' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', function () { handleDisconnect('heartRate', device); });

    var deviceName = device.name || '알 수 없는 기기';
    var saved = loadSavedDevices().find(function (d) { return String(d.deviceId) === String(device.id) && String(d.deviceType) === 'heartRate'; });

    if (!saved) {
      try {
        window.dispatchEvent(new CustomEvent('stelvio-show-new-device-save-modal', {
          detail: { deviceId: device.id, deviceName: deviceName, deviceType: 'heartRate' }
        }));
      } catch (evErr) {
        if (typeof showConfirmDeviceNameModal === 'function') showConfirmDeviceNameModal(deviceName, function (nameToSave) {
          saveDevice(device.id, nameToSave, 'heartRate', nameToSave);
          if (typeof showToast === 'function') showToast('✅ ' + nameToSave + ' 저장 완료');
        });
      }
    } else {
      saveDevice(device.id, deviceName, 'heartRate', saved.name || deviceName);
    }

    updateDevicesList();
    notifyBluetoothConnected('heartRate');
    showConnectionStatus(false);
    showToast('✅ ' + deviceName + ' 연결 성공');
  } catch (err) {
    showConnectionStatus(false);
    if (err.name !== 'NotFoundError' && err.name !== 'SecurityError') {
      if (typeof showToast === 'function') showToast('심박계 연결 실패: ' + (err.message || '알 수 없는 오류'));
      else alert('심박계 오류: ' + err.message);
    }
  }
}

async function connectPowerMeter(isNewSearch) {
  if (typeof isNewSearch === 'undefined') isNewSearch = false;
  // 트레이너가 연결되어 있으면 확인 (트레이너와 파워미터는 별개)
  if (window.connectedDevices.trainer && !confirm("트레이너가 이미 연결됨. 파워미터로 교체?")) return;
  
  try {
    showConnectionStatus(true);
    
    // 기존 파워미터 연결 해제 (나중에 연결한 기기가 이전 기기를 대체)
    if (window.connectedDevices?.powerMeter) {
      console.log('[connectPowerMeter] 기존 파워미터 연결 해제 중...', window.connectedDevices.powerMeter.name);
      try {
        const oldDevice = window.connectedDevices.powerMeter.device;
        if (oldDevice && oldDevice.gatt && oldDevice.gatt.connected) {
          await oldDevice.gatt.disconnect();
        }
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('powerMeter', oldDevice); } finally { window._stelvioSkipAutoReconnect = false; } }
        // UI 업데이트를 위해 잠시 대기
        await new Promise(resolve => setTimeout(resolve, 100));
      } catch (disconnectError) {
        console.warn('[connectPowerMeter] 기존 연결 해제 실패:', disconnectError);
        // 강제로 연결 상태 해제
        window.connectedDevices.powerMeter = null;
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('powerMeter', null); } finally { window._stelvioSkipAutoReconnect = false; } }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    
    var hybrid = await requestDeviceHybrid('powerMeter', isNewSearch);
    var device = hybrid.device;
    var server = hybrid.server;

    if (hybrid.fromReconnect && server && hybrid.saved) {
      var saved = hybrid.saved;
      var service, characteristic;
      try { service = await server.getPrimaryService(UUIDS.CPS_SERVICE); characteristic = await service.getCharacteristic(UUIDS.CPS_DATA); } catch (e) { service = await server.getPrimaryService(UUIDS.CSC_SERVICE); characteristic = await service.getCharacteristic(0x2A5B); }
      await characteristic.startNotifications();
      characteristic.addEventListener('characteristicvaluechanged', handlePowerMeterData);
      window.connectedDevices.powerMeter = { name: device.name || saved.name, device, server, characteristic };
      window.isSensorConnected = true;
      try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'powerMeter' } })); } catch (e) {}
      device.addEventListener('gattserverdisconnected', function () { handleDisconnect('powerMeter', device); });
      saveDevice(saved.deviceId, device.name || saved.name, 'powerMeter', saved.nickname);
      updateDevicesList();
      notifyBluetoothConnected('powerMeter');
      showConnectionStatus(false);
      showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
      return;
    }

    server = await device.gatt.connect();
    var service, characteristic;
    try { service = await server.getPrimaryService(UUIDS.CPS_SERVICE); characteristic = await service.getCharacteristic(UUIDS.CPS_DATA); } catch (e) { service = await server.getPrimaryService(UUIDS.CSC_SERVICE); characteristic = await service.getCharacteristic(0x2A5B); }
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handlePowerMeterData);
    window.connectedDevices.powerMeter = { name: device.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'powerMeter' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', function () { handleDisconnect('powerMeter', device); });

    var deviceName = device.name || '알 수 없는 기기';
    var saved = loadSavedDevices().find(function (d) { return String(d.deviceId) === String(device.id) && String(d.deviceType) === 'powerMeter'; });

    if (!saved) {
      try {
        window.dispatchEvent(new CustomEvent('stelvio-show-new-device-save-modal', {
          detail: { deviceId: device.id, deviceName: deviceName, deviceType: 'powerMeter' }
        }));
      } catch (evErr) {
        if (typeof showConfirmDeviceNameModal === 'function') showConfirmDeviceNameModal(deviceName, function (nameToSave) {
          saveDevice(device.id, nameToSave, 'powerMeter', nameToSave);
          if (typeof showToast === 'function') showToast('✅ ' + nameToSave + ' 저장 완료');
        });
      }
    } else {
      saveDevice(device.id, deviceName, 'powerMeter', saved.name || deviceName);
    }

    updateDevicesList();
    notifyBluetoothConnected('powerMeter');
    showConnectionStatus(false);
    showToast('✅ ' + deviceName + ' 연결 성공');
  } catch (err) {
    showConnectionStatus(false);
    if (err.name !== 'NotFoundError' && err.name !== 'SecurityError') {
      if (typeof showToast === 'function') showToast('파워미터 연결 실패: ' + (err.message || '알 수 없는 오류'));
      else alert('파워미터 오류: ' + err.message);
    }
  }
}

async function connectSpeedometer(isNewSearch) {
  if (typeof isNewSearch === 'undefined') isNewSearch = false;
  try {
    showConnectionStatus(true);
    if (window.connectedDevices?.speed) {
      try {
        const oldDevice = window.connectedDevices.speed.device;
        if (oldDevice?.gatt?.connected) await oldDevice.gatt.disconnect();
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('speed', oldDevice); } finally { window._stelvioSkipAutoReconnect = false; } }
        await new Promise(r => setTimeout(r, 100));
      } catch (e) {
        window.connectedDevices.speed = null;
        { window._stelvioSkipAutoReconnect = true; try { handleDisconnect('speed', null); } finally { window._stelvioSkipAutoReconnect = false; } }
        await new Promise(r => setTimeout(r, 100));
      }
    }
    var hybrid = await requestDeviceHybrid('speed', isNewSearch);
    var device = hybrid.device;
    var server = hybrid.server;
    if (hybrid.fromReconnect && server && hybrid.saved) {
      var saved = hybrid.saved;
      var service = await server.getPrimaryService(UUIDS.CSC_SERVICE);
      var characteristic = await service.getCharacteristic(0x2A5B);
      await characteristic.startNotifications();
      characteristic.addEventListener('characteristicvaluechanged', handleSpeedSensorData);
      window._lastSpeedUpdateTime = 0;
      window.connectedDevices.speed = { name: device.name || saved.name, device, server, characteristic };
      window.isSensorConnected = true;
      try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'speed' } })); } catch (e) {}
      device.addEventListener('gattserverdisconnected', () => handleDisconnect('speed', device));
      saveDevice(saved.deviceId, device.name || saved.name, 'speed', saved.nickname);
      updateDevicesList();
      notifyBluetoothConnected('speed');
      showConnectionStatus(false);
      showToast('✅ ' + (saved.nickname || device.name || saved.name) + ' 연결 성공');
      return;
    }
    server = await device.gatt.connect();
    var service = await server.getPrimaryService(UUIDS.CSC_SERVICE);
    var characteristic = await service.getCharacteristic(0x2A5B);
    await characteristic.startNotifications();
    characteristic.addEventListener('characteristicvaluechanged', handleSpeedSensorData);
    window._lastSpeedUpdateTime = 0;
    window.connectedDevices.speed = { name: device.name, device, server, characteristic };
    window.isSensorConnected = true;
    try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: true, deviceType: 'speed' } })); } catch (e) {}
    device.addEventListener('gattserverdisconnected', () => handleDisconnect('speed', device));
    var deviceName = device.name || '알 수 없는 기기';
    var saved = loadSavedDevices().find(d => String(d.deviceId) === String(device.id) && String(d.deviceType) === 'speed');
    if (!saved) {
      try {
        window.dispatchEvent(new CustomEvent('stelvio-show-new-device-save-modal', { detail: { deviceId: device.id, deviceName: deviceName, deviceType: 'speed' } }));
      } catch (evErr) {
        if (typeof showConfirmDeviceNameModal === 'function') showConfirmDeviceNameModal(deviceName, (nameToSave) => {
          saveDevice(device.id, nameToSave, 'speed', nameToSave);
          if (typeof showToast === 'function') showToast('✅ ' + nameToSave + ' 저장 완료');
        });
      }
    } else {
      saveDevice(device.id, deviceName, 'speed', saved.name || deviceName);
    }
    updateDevicesList();
    notifyBluetoothConnected('speed');
    showConnectionStatus(false);
    showToast('✅ ' + deviceName + ' 연결 성공');
  } catch (err) {
    showConnectionStatus(false);
    if (err.name !== 'NotFoundError' && err.name !== 'SecurityError') {
      if (typeof showToast === 'function') showToast('속도계 센서 연결 실패: ' + (err.message || '알 수 없는 오류'));
      else alert('속도계 센서 오류: ' + err.message);
    }
  }
}

function handleHeartRateData(event) {
  const dv = event.target.value;
  const flags = dv.getUint8(0);
  const hr = (flags & 0x01) ? dv.getUint16(1, true) : dv.getUint8(1);
  window.liveData.heartRate = hr;
  window._lastHeartRateUpdateTime = Date.now();
  notifyChildWindows('heartRate', hr);
}

/** 디바이스 타입별 liveData 0 리셋 (연결 해제/데이터 미송출 시 훈련화면 0 표시) */
function resetLiveDataForDevice(type) {
  if (!window.liveData) window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0, speed: 0 };
  var t = String(type || '').toLowerCase();
  if (t === 'heartrate' || t === 'hr') {
    window.liveData.heartRate = 0;
    notifyChildWindows('heartRate', 0);
  } else if (t === 'powermeter' || t === 'power') {
    window.liveData.power = 0;
    window.liveData.cadence = 0;
    notifyChildWindows('power', 0);
    notifyChildWindows('cadence', 0);
  } else if (t === 'trainer') {
    window.liveData.power = 0;
    window.liveData.cadence = 0;
    window.liveData.speed = 0;
    notifyChildWindows('power', 0);
    notifyChildWindows('cadence', 0);
    notifyChildWindows('speed', 0);
  } else if (t === 'speed') {
    window.liveData.speed = 0;
    window.liveData.cadence = 0;
    window._lastSpeedUpdateTime = 0;
    notifyChildWindows('speed', 0);
    notifyChildWindows('cadence', 0);
  }
  try { window.dispatchEvent(new CustomEvent('stelvio-live-data-reset', { detail: { deviceType: type } })); } catch (e) {}
  if (typeof window.updateTrainingDisplay === 'function') window.updateTrainingDisplay();
  if (typeof window.updateMobileDashboardData === 'function') window.updateMobileDashboardData();
  if (typeof window.updateDashboard === 'function') window.updateDashboard();
  if (typeof window.updateIndivSpeedArc === 'function') window.updateIndivSpeedArc();
  if (typeof window.updateMobileSpeedArc === 'function') window.updateMobileSpeedArc();
}
window.resetLiveDataForDevice = window.resetLiveDataForDevice || resetLiveDataForDevice;

function handleDisconnect(type, device) {
  // device가 null이거나 undefined인 경우 강제 해제 (기존 연결 해제 시)
  if (device === null || device === undefined) {
    window.connectedDevices[type] = null;
  } else if (window.connectedDevices[type]?.device === device) {
    window.connectedDevices[type] = null;
  } else if (window.connectedDevices[type]) {
    // device가 일치하지 않아도 기존 연결이 있으면 해제 (안전장치)
    window.connectedDevices[type] = null;
  }
  resetLiveDataForDevice(type);
  
  if (type === 'trainer' && typeof updateErgModeUI === 'function') updateErgModeUI(false);
  const anyConnected = !!(window.connectedDevices?.heartRate || window.connectedDevices?.trainer || window.connectedDevices?.powerMeter || window.connectedDevices?.speed);
  window.isSensorConnected = anyConnected;
  try { window.dispatchEvent(new CustomEvent('stelvio-sensor-update', { detail: { connected: anyConnected, deviceType: type, action: 'disconnected' } })); } catch (e) {}

  // 훈련 화면 연결 버튼 + 센서 연결(Device Settings) 화면/팝업 반영: 연결해제 상태 및 "연결 전" 디자인
  if (!window._stelvioDisconnectedTypes) window._stelvioDisconnectedTypes = {};
  window._stelvioDisconnectedTypes[type] = Date.now();
  if (typeof window.updateMobileBluetoothConnectionStatus === 'function') {
    window.updateMobileBluetoothConnectionStatus();
  }
  try {
    window.dispatchEvent(new CustomEvent('stelvio-connection-lost', { detail: { deviceType: type, key: type } }));
  } catch (evErr) {}

  updateDevicesList();

  // [웹 전용] gattserverdisconnected 기반 자동 재연결: 저장된 기기가 있으면 지수 백오프(1s→2s→4s→8s)로 재시도
  if (isWebEnvironment()) {
    var saved = pickSavedDeviceForReconnect(type);
    if (saved && !window._stelvioSkipAutoReconnect && (!window._stelvioReconnectScheduled || !window._stelvioReconnectScheduled[type])) {
      if (!window._stelvioReconnectScheduled) window._stelvioReconnectScheduled = {};
      window._stelvioReconnectScheduled[type] = true;
      scheduleWebReconnectWithBackoff(type, saved.deviceId, 0);
    }
  }
}

// 웹 환경 전용 끊김 후 자동 재연결(requestDevice 없음 = 사용자 터치 불필요)
// 2026-11-01 휴식 중 기기 전원이 꺼졌다 켜지는 경우 대응:
//  - 1→2→4→8초 후, 훈련 화면에 있는 동안은 15초 간격으로 최대 30분 계속 시도(훈련 화면 밖이면 기존처럼 4회 후 중단)
//  - 크롬 watchAdvertisements 지원 시 기기 광고(전원 켜짐)를 감지하는 즉시 연결
//  - 화면이 다시 켜지거나 훈련 화면을 터치하면 기다리지 않고 즉시 시도
var WEB_RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000];
var WEB_RECONNECT_STEADY_MS = 15000;
var WEB_RECONNECT_MAX_MS = 30 * 60 * 1000;
var _webReconnect = {};
function isOnTrainingScreenForReconnect() {
  try {
    var B = window.StelvioTrainingDashboardBridge;
    var ids = (B && B.TARGET_SCREENS) || ['trainingScreen', 'mobileDashboardScreen', 'bluetoothTrainingCoachScreen', 'bluetoothIndividualScreen', 'bluetoothCoachMobileScreen', 'rrMobileScreen'];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && (el.classList.contains('active') || (el.offsetParent !== null && getComputedStyle(el).display !== 'none'))) return true;
    }
    return /bluetoothIndividual|individual/i.test(location.pathname);
  } catch (e) { return false; }
}
function stopWebReconnect(deviceType) {
  var st = _webReconnect[deviceType];
  if (!st) return;
  if (st.timer) clearTimeout(st.timer);
  if (st.adAbort) { try { st.adAbort.abort(); } catch (e) {} }
  delete _webReconnect[deviceType];
  if (window._stelvioReconnectScheduled) window._stelvioReconnectScheduled[deviceType] = false;
}
function webReconnectFailNotice(deviceType, keepTrying) {
  var msg = keepTrying
    ? '기기 연결이 끊겼습니다. 기기 전원이 켜지면 자동으로 다시 연결합니다.'
    : '기기를 찾을 수 없습니다. 스마트로라(또는 센서)의 전원을 확인하고 수동으로 다시 연결해 주세요.';
  try {
    if (typeof showToast === 'function') showToast(msg);
    else if (!keepTrying) alert(msg);
  } catch (e) {}
  if (!keepTrying) {
    try {
      window.dispatchEvent(new CustomEvent('bleReconnectFailed', { detail: { message: '기기 전원 및 연결 상태를 확인해 주세요.', deviceType: deviceType } }));
    } catch (evErr) {}
  }
}
/** 크롬 watchAdvertisements: 기기가 다시 광고(전원 켜짐)하면 바로 연결 시도 */
function watchWebDeviceAdvertisement(deviceType, deviceId) {
  var st = _webReconnect[deviceType];
  if (!st || st.adAbort || !navigator.bluetooth || !navigator.bluetooth.getDevices) return;
  navigator.bluetooth.getDevices().then(function (list) {
    var dev = (list || []).find(function (d) { return String(d.id) === String(deviceId); });
    if (!dev || typeof dev.watchAdvertisements !== 'function' || !_webReconnect[deviceType]) return;
    var ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    st.adAbort = ac;
    dev.addEventListener('advertisementreceived', function onAd() {
      dev.removeEventListener('advertisementreceived', onAd);
      if (st.adAbort) { try { st.adAbort.abort(); } catch (e) {} st.adAbort = null; }
      runWebReconnectAttemptNow(deviceType, 'advertisement');
    });
    dev.watchAdvertisements(ac ? { signal: ac.signal } : undefined).catch(function () { st.adAbort = null; });
  }).catch(function () {});
}
function runWebReconnectAttemptNow(deviceType, reason) {
  var st = _webReconnect[deviceType];
  if (!st) return;
  if (st.busy) { st.kick = true; return; } // 2026-11-21 시도 중 광고(전원 켜짐) 감지 → 끝나는 즉시 다시 시도
  if (st.timer) { clearTimeout(st.timer); st.timer = null; }
  console.log('[bluetooth] 재연결 즉시 시도', deviceType, reason || '');
  doWebReconnectAttempt(deviceType);
}
function doWebReconnectAttempt(deviceType) {
  var st = _webReconnect[deviceType];
  if (!st) return;
  if (window.connectedDevices && window.connectedDevices[deviceType]) { stopWebReconnect(deviceType); return; }
  var connectById = typeof connectToSavedDeviceById === 'function' ? connectToSavedDeviceById : (window.connectToSavedDeviceById || null);
  if (!connectById) { stopWebReconnect(deviceType); return; }
  st.busy = true;
  var afterFail = function () {
    st.busy = false;
    if (st.kick && _webReconnect[deviceType] === st) { st.kick = false; doWebReconnectAttempt(deviceType); return; }
    scheduleWebReconnectWithBackoff(deviceType, st.deviceId, st.attempt + 1);
  };
  reconnectToSavedDevice(st.deviceId, deviceType).then(function (result) {
    st.busy = false;
    if (result && result.device && result.server) {
      stopWebReconnect(deviceType);
      // 여러 기기가 동시에 켜져도 서비스 설정 단계는 한 번에 하나씩(BLE 스택 포화 방지)
      runWebConnectExclusive(function () {
        if (window.connectedDevices && window.connectedDevices[deviceType]) return null;
        return connectById(st.deviceId, deviceType);
      });
    } else {
      afterFail();
    }
  }).catch(afterFail);
}
var _webConnectChain = Promise.resolve();
function runWebConnectExclusive(fn) {
  _webConnectChain = _webConnectChain.then(function () { return fn(); }).catch(function () {});
  return _webConnectChain;
}
/** 같은 종류의 저장 기기가 여럿이면 가장 최근에 연결한 기기부터 */
function pickSavedDeviceForReconnect(type) {
  var list = getSavedDevicesByType(type).slice().sort(function (a, b) { return (b.lastConnected || 0) - (a.lastConnected || 0); });
  return list[0] || null;
}
function scheduleWebReconnectWithBackoff(deviceType, deviceId, attemptIndex, opts) {
  if (!isWebEnvironment() || isAppEnvironment()) return;
  var connectById = typeof connectToSavedDeviceById === 'function' ? connectToSavedDeviceById : (window.connectToSavedDeviceById || null);
  if (!connectById) return;
  var st = _webReconnect[deviceType];
  if (!st || attemptIndex === 0) {
    if (st) stopWebReconnect(deviceType);
    st = _webReconnect[deviceType] = { deviceId: deviceId, attempt: 0, startedAt: Date.now(), timer: null, busy: false, adAbort: null, noticed: false, kick: false, silent: !!(opts && opts.silent) };
    watchWebDeviceAdvertisement(deviceType, deviceId); // 2026-11-21 첫 시도 때부터 광고 감지(전원 켜짐 즉시 연결)
    if (!window._stelvioReconnectScheduled) window._stelvioReconnectScheduled = {};
    window._stelvioReconnectScheduled[deviceType] = true;
    installWebReconnectResumeHooks();
  }
  st.attempt = attemptIndex;
  var delay;
  if (attemptIndex < WEB_RECONNECT_BACKOFF_MS.length) {
    delay = WEB_RECONNECT_BACKOFF_MS[attemptIndex];
  } else if (Date.now() - st.startedAt < WEB_RECONNECT_MAX_MS) {
    // 2026-11-15 화면과 무관하게 슬립(슬림 모드)에서 깨어날 때까지 계속 시도(훈련 화면 밖은 30초 간격, 광고 감지 시 즉시)
    var onTr = isOnTrainingScreenForReconnect();
    if (onTr && !st.noticed && !st.silent) { st.noticed = true; webReconnectFailNotice(deviceType, true); }
    watchWebDeviceAdvertisement(deviceType, deviceId);
    delay = onTr ? WEB_RECONNECT_STEADY_MS : 30000;
  } else {
    console.warn('[bluetooth] 최대 재연결 시도 횟수 초과. 연결 실패.');
    var wasSilent = st.silent;
    stopWebReconnect(deviceType);
    if (!wasSilent) webReconnectFailNotice(deviceType, false);
    return;
  }
  st.timer = setTimeout(function () {
    st.timer = null;
    doWebReconnectAttempt(deviceType);
  }, delay);
}
/** 훈련 화면 진입 등: 끊긴(연결됐다가 해제된) 저장 기기를 즉시 재연결 대상으로 되살림 */
window.StelvioResumeWebReconnect = function (reason) {
  try {
    if (!isWebEnvironment() || isAppEnvironment()) return;
    var dropped = window._stelvioDisconnectedTypes || {};
    var enter = reason === 'screen-enter';
    ['heartRate', 'powerMeter', 'trainer', 'speed'].forEach(function (t, i) {
      if (window.connectedDevices && window.connectedDevices[t]) return;
      // 2026-11-21 화면 진입 시에는 끊긴 적 없는(처음부터 꺼져 있던) 저장 기기도 대상 — 전원이 켜지면 자동 연결
      if (!dropped[t] && !enter) return;
      if (_webReconnect[t]) { runWebReconnectAttemptNow(t, reason || 'resume'); return; }
      var sv = pickSavedDeviceForReconnect(t);
      if (!sv) return;
      // 기기 종류별 시작 시점을 0.5초씩 어긋나게(동시 gatt.connect 방지). 진입 자동연결은 안내 토스트 없이 조용히
      setTimeout(function () {
        if ((window.connectedDevices && window.connectedDevices[t]) || _webReconnect[t]) return;
        scheduleWebReconnectWithBackoff(t, sv.deviceId, 0, { silent: !dropped[t] });
      }, enter ? i * 500 : 0);
    });
  } catch (e) {}
};
var _webReconnectHooks = false;
var _webReconnectKickAt = 0;
function installWebReconnectResumeHooks() {
  if (_webReconnectHooks) return;
  _webReconnectHooks = true;
  function kick(reason) {
    var types = Object.keys(_webReconnect);
    if (!types.length) return;
    var now = Date.now();
    if (now - _webReconnectKickAt < 8000) return;
    _webReconnectKickAt = now;
    types.forEach(function (t) { runWebReconnectAttemptNow(t, reason); });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') kick('visible'); });
  window.addEventListener('focus', function () { kick('focus'); });
  document.addEventListener('pointerdown', function () { if (isOnTrainingScreenForReconnect()) kick('touch'); }, true);
}

function notifyChildWindows(field, value) {
  if (!window._bluetoothChildWindows) return;
  window._bluetoothChildWindows = window._bluetoothChildWindows.filter(w => !w.closed);
  window._bluetoothChildWindows.forEach(w => {
    w.postMessage({ type: 'bluetoothLiveDataUpdate', updatedField: field, updatedValue: value, ...window.liveData }, '*');
  });
}

window.connectTrainer = connectTrainer;
window.connectPowerMeter = connectPowerMeter;
window.connectHeartRate = connectHeartRate;
window.connectSpeedometer = connectSpeedometer;
window.setTargetPower = function(targetWatts) {
    if (window.ergController) window.ergController.setTargetPower(targetWatts);
};

// ==========================================================
// ⚠️ [Restored Features] UI Updates & Safety Utilities
// (Recovered from legacy version to ensure full functionality)
// ==========================================================

// 1. UI Button Image & Color Updates
window.updateDeviceButtonImages = window.updateDeviceButtonImages || function () {
  const btnTrainer = document.getElementById("btnConnectTrainer");
  const btnHR = document.getElementById("btnConnectHR");
  const btnPM = document.getElementById("btnConnectPM");
  
  const updateBtn = (btn, type, imgOn, imgOff) => {
    if (!btn) return;
    let img = btn.querySelector(".device-btn-icon");
    if (!img) {
      img = document.createElement("img");
      img.className = "device-btn-icon";
      const span = btn.querySelector("span");
      span ? btn.insertBefore(img, span) : btn.appendChild(img);
    }
    const isConnected = window.connectedDevices && window.connectedDevices[type];
    if (isConnected) {
      img.src = imgOn;
      btn.classList.add("connected");
    } else {
      img.src = imgOff;
      btn.classList.remove("connected");
      btn.classList.remove("erg-mode-active");
    }
    img.style.display = "block";
    img.style.margin = "0 auto";
  };
  
  // Update button images (Path preserved)
  updateBtn(btnTrainer, 'trainer', "assets/img/trainer_g.png", "assets/img/trainer_i.png");
  updateBtn(btnHR, 'heartRate', "assets/img/bpm_g.png", "assets/img/bpm_i.png");
  updateBtn(btnPM, 'powerMeter', "assets/img/power_g.png", "assets/img/power_i.png");
  
  // Trigger color update for ERG mode
  if (typeof window.updateBluetoothConnectionButtonColor === 'function') {
      window.updateBluetoothConnectionButtonColor();
  }
};

// 2. Button Color Update for ERG Mode
window.updateBluetoothConnectionButtonColor = function() {
  const btnTrainer = document.getElementById("btnConnectTrainer");
  if (!btnTrainer) return;
  
  const isTrainerConnected = window.connectedDevices?.trainer;
  const isErgModeActive = window.ergController && window.ergController.state && window.ergController.state.enabled;
  
  if (isTrainerConnected && isErgModeActive) {
    btnTrainer.classList.add("erg-mode-active");
  } else {
    btnTrainer.classList.remove("erg-mode-active");
  }
};

// 3. Safety: Disconnect on Page Unload
window.addEventListener("beforeunload", () => {
  try {
    if (window.connectedDevices?.trainer?.device?.gatt?.connected) {
        window.connectedDevices.trainer.device.gatt.disconnect();
    }
  } catch (e) {}
});

// 4. Safety: 데이터 미송출 시 0 리셋
// - speed: 수초 이상 미수신 시 0 (깜빡임 방지, 5초)
// - cadence: 파워값이 0으로 5초 이상 유지 시 0 표시
// - power/hr: 연결 해제 시 3초 타임아웃
const SPEED_STALE_MS = 5000;          // 속도 수초 이상 없을 때 0 (깜빡임 방지)
const CADENCE_WHEN_POWER_ZERO_MS = 5000;  // 파워 0 유지 5초 이상 시 케이던스 0
const DATA_STALE_TIMEOUT_MS = 3000;   // 연결 해제 감지용
setInterval(function () {
  if (!window.liveData) return;
  var now = Date.now();
  var changed = false;
  var powerNow = Number(window.liveData.power) || 0;
  var hasPowerSource = !!(window.connectedDevices?.powerMeter || window.connectedDevices?.trainer);
  if (powerNow > 0) window._lastPowerNonZeroTime = now;
  var powerZeroDuration = now - (window._lastPowerNonZeroTime || now);
  var times = window._lastCadenceUpdateTime || {};
  var lastCadence = Object.keys(times).length ? Math.max.apply(null, Object.values(times)) : 0;
  var cadenceStaleDuration = lastCadence ? (now - lastCadence) : 0;
  var shouldResetCadence = (hasPowerSource && powerZeroDuration >= CADENCE_WHEN_POWER_ZERO_MS) ||
    (!hasPowerSource && cadenceStaleDuration >= CADENCE_WHEN_POWER_ZERO_MS);
  if (shouldResetCadence && window.liveData.cadence !== 0) {
    window.liveData.cadence = 0;
    notifyChildWindows('cadence', 0);
    changed = true;
  }
  var lastPower = window._lastPowerUpdateTime || 0;
  if (lastPower && (now - lastPower > DATA_STALE_TIMEOUT_MS)) {
    window.liveData.power = 0;
    notifyChildWindows('power', 0);
    window._lastPowerUpdateTime = 0;
    changed = true;
  }
  var lastHr = window._lastHeartRateUpdateTime || 0;
  if (lastHr && (now - lastHr > DATA_STALE_TIMEOUT_MS)) {
    window.liveData.heartRate = 0;
    notifyChildWindows('heartRate', 0);
    window._lastHeartRateUpdateTime = 0;
    changed = true;
  }
  var lastSpeed = window._lastSpeedUpdateTime || 0;
  if (lastSpeed && (now - lastSpeed > SPEED_STALE_MS)) {
    window.liveData.speed = 0;
    window._lastSpeedUpdateTime = 0;
    notifyChildWindows('speed', 0);
    changed = true;
  }
  if (changed) {
    if (typeof window.updateTrainingDisplay === 'function') window.updateTrainingDisplay();
    if (typeof window.updateMobileDashboardData === 'function') window.updateMobileDashboardData();
    if (typeof window.updateDashboard === 'function') window.updateDashboard();
    if (typeof window.updateIndivSpeedArc === 'function') window.updateIndivSpeedArc();
    if (typeof window.updateMobileSpeedArc === 'function') window.updateMobileSpeedArc();
  }
}, 1000);
