/**
 * deviceBridgeStorage.js
 * STELVIO AI - 앱(React Native WebView) → 웹 브릿지: deviceConnected 이벤트 수신 및 localStorage 영구 저장
 *
 * - 전역 CustomEvent 'deviceConnected' 수신
 * - 저장 포맷: { "hr": "F0:13:...", "power": "A1:B2:...", "trainer": "..." } (타입별 병합 유지)
 * - 메모리 누수 방지: setup 시 리스너 등록, teardown 시 removeEventListener
 *
 * 앱(App) 코드 변경 없이 웹 전용 구현.
 */

(function (global) {
  'use strict';

  // 기존 웹 BLE용 stelvio_saved_devices는 배열 포맷 사용 → 브릿지 전용 객체 포맷은 별도 키로 저장해 호환 유지
  var STELVIO_SAVED_DEVICES_KEY = 'stelvio_saved_devices_bridge';
  var STELVIO_SAVED_DEVICES_NAMES_KEY = 'stelvio_saved_devices_names_bridge';

  /**
   * 저장된 기기 ID 맵 로드. 항상 객체 반환 (병합 안전).
   * @returns {{ hr?: string, power?: string, trainer?: string, speed?: string }}
   */
  function loadSavedDevices() {
    try {
      var raw = localStorage.getItem(STELVIO_SAVED_DEVICES_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  /**
   * 저장된 기기 이름 맵 로드 (카드 표시용). 이름 없으면 빈 객체/빈 문자열.
   * @returns {{ hr?: string, power?: string, trainer?: string, speed?: string }}
   */
  function loadSavedDeviceNames() {
    try {
      var raw = localStorage.getItem(STELVIO_SAVED_DEVICES_NAMES_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  // 타입별 다중 저장 목록 { type: [{id,name}] }. 기존 단일 맵(STELVIO_SAVED_DEVICES_KEY)은 '대표(가장 최근 저장/연결)' 기기로 유지 → 구 리더 호환
  var STELVIO_SAVED_DEVICES_MULTI_KEY = 'stelvio_saved_devices_multi_bridge';

  function loadMulti() {
    try {
      var parsed = JSON.parse(localStorage.getItem(STELVIO_SAVED_DEVICES_MULTI_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) { return {}; }
  }

  /** 해당 타입 저장 기기 목록(대표 기기가 맨 앞). 단일 맵만 있는 기존 사용자는 여기서 자동 이관. @returns {{id:string,name:string}[]} */
  function loadSavedDeviceList(deviceType) {
    if (!deviceType) return [];
    var arr = loadMulti()[deviceType];
    var list = Array.isArray(arr) ? arr.filter(function (d) { return d && d.id; }).map(function (d) { return { id: String(d.id), name: d.name ? String(d.name) : '' }; }) : [];
    var pid = loadSavedDevices()[deviceType];
    if (pid) {
      pid = String(pid);
      var i = -1;
      for (var j = 0; j < list.length; j++) { if (list[j].id === pid) { i = j; break; } }
      var prim = i >= 0 ? list.splice(i, 1)[0] : { id: pid, name: '' };
      if (!prim.name) prim.name = String(loadSavedDeviceNames()[deviceType] || '');
      list.unshift(prim);
    }
    return list;
  }

  /** 목록·단일 맵·이름 맵을 한 번에 기록하고 갱신 이벤트 발행 (list[0] = 대표) */
  function writeList(deviceType, list) {
    var multi = loadMulti();
    var saved = loadSavedDevices();
    var names = loadSavedDeviceNames();
    if (list.length) {
      multi[deviceType] = list;
      saved[deviceType] = list[0].id;
      if (list[0].name) names[deviceType] = list[0].name; else delete names[deviceType];
    } else {
      delete multi[deviceType];
      delete saved[deviceType];
      delete names[deviceType];
    }
    localStorage.setItem(STELVIO_SAVED_DEVICES_MULTI_KEY, JSON.stringify(multi));
    localStorage.setItem(STELVIO_SAVED_DEVICES_KEY, JSON.stringify(saved));
    localStorage.setItem(STELVIO_SAVED_DEVICES_NAMES_KEY, JSON.stringify(names));
    try { global.dispatchEvent(new CustomEvent('stelvio-bridge-devices-updated', { detail: saved })); } catch (evErr) { /* no-op */ }
  }

  /* 삭제 기록(tombstone): 사용자가 지운 기기를 앱이 OS 연결·자동 연결로 다시 붙여 deviceConnected 를 보내도 저장 목록에 되살리지 않는다.
     사용자가 검색 목록에서 직접 고르면(forgetClear) 해제. */
  var STELVIO_DELETED_KEY = 'stelvio_deleted_devices_bridge';
  function loadDeleted() { try { var o = JSON.parse(localStorage.getItem(STELVIO_DELETED_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
  function saveDeleted(o) {
    try {
      var ks = Object.keys(o);
      if (ks.length > 100) { ks.sort(function (a, b) { return o[a] - o[b]; }).slice(0, ks.length - 100).forEach(function (k) { delete o[k]; }); }
      localStorage.setItem(STELVIO_DELETED_KEY, JSON.stringify(o));
    } catch (e) { /* no-op */ }
  }
  function isDeleted(deviceId) { return !!(deviceId && loadDeleted()[String(deviceId).toUpperCase()]); }
  function forgetClear(deviceId) { if (!deviceId) return; var o = loadDeleted(), k = String(deviceId).toUpperCase(); if (o[k]) { delete o[k]; saveDeleted(o); } }
  function markDeleted(deviceId) {
    if (!deviceId) return;
    var o = loadDeleted(); o[String(deviceId).toUpperCase()] = Date.now(); saveDeleted(o);
    // 앱이 이 기기를 자체 저장/대기 목록에 갖고 있으면 잊도록 알림(지원하는 앱 빌드만 처리, 이전 빌드는 무시)
    try { if (global.ReactNativeWebView && global.ReactNativeWebView.postMessage) global.ReactNativeWebView.postMessage(JSON.stringify({ type: 'FORGET_DEVICE', deviceId: String(deviceId) })); } catch (e) { /* no-op */ }
  }

  /**
   * 기기 저장: 타입별 목록에 추가/갱신하고 대표 기기로 만든다(다른 저장 기기는 유지).
   * @param {string} deviceType - 'hr' | 'power' | 'trainer' | 'speed'
   * @param {string} deviceId - 기기 ID (맥주소 등)
   * @param {string} [deviceName] - 기기 이름 (표시용)
   * @param {boolean} [keepOrder] - true면 이미 저장된 기기의 이름만 갱신(대표 변경 없음)
   */
  function saveDevice(deviceType, deviceId, deviceName, keepOrder) {
    if (!deviceType || !deviceId) return;
    if (isDeleted(deviceId)) return; // 사용자가 삭제한 기기는 자동 경로(deviceConnected 등)로 되살리지 않음
    try {
      var id = String(deviceId);
      var nm = (deviceName != null && String(deviceName).trim() !== '') ? String(deviceName).trim() : '';
      var list = loadSavedDeviceList(deviceType);
      if (keepOrder) { // 이름만 갱신(대표 기기·순서 유지): 검색 중 저장 기기가 보일 때마다 대표가 바뀌지 않도록
        for (var q = 0; q < list.length; q++) {
          if (list[q].id === id) { if (nm && list[q].name !== nm) { list[q].name = nm; writeList(deviceType, list); } return; }
        }
        return;
      }
      var old = '';
      list = list.filter(function (d) { if (d.id === id) { old = d.name; return false; } return true; });
      list.unshift({ id: id, name: nm || old });
      writeList(deviceType, list);
    } catch (e) {
      console.warn('[deviceBridgeStorage] saveDevice failed:', e);
    }
  }

  /** 저장 기기 삭제. id 지정 시 그 기기만, 생략 시 해당 타입 전체 (대표 기기가 지워지면 다음 기기가 대표) */
  function removeDevice(deviceType, deviceId) {
    if (!deviceType) return;
    try {
      if (deviceId) markDeleted(deviceId);
      else loadSavedDeviceList(deviceType).forEach(function (d) { markDeleted(d.id); });
      var list = deviceId ? loadSavedDeviceList(deviceType).filter(function (d) { return d.id !== String(deviceId); }) : [];
      writeList(deviceType, list);
    } catch (e) {
      console.warn('[deviceBridgeStorage] removeDevice failed:', e);
    }
  }

  // 자동 연결 회전: 타입별 '연결 못 하고 끝난 시도' 횟수. 앱은 타입당 첫 기기만 쓰므로 시도마다 1대씩 돌려가며 보낸다.
  // ch: 호출 경로별 독립 카운터('' = REQUEST 시도, 'w' = WATCH) — 두 경로가 카운터를 공유하면 주기가 맞물려 특정 기기가 영영 안 뽑힐 수 있음
  var attempts = {};
  /** 이번에 보낼 기기 1대 (index = attempts % 목록 길이) */
  function pickAutoConnectDevice(deviceType, ch) {
    var list = loadSavedDeviceList(deviceType);
    return list.length ? list[(attempts[(ch || '') + deviceType] || 0) % list.length] : null;
  }
  /** 연결 못 하고 시도가 끝났을 때 호출 → 다음 기기로 */
  function bumpAutoConnectAttempt(deviceType, ch) { if (isAppMulti()) return; var k = (ch || '') + deviceType; attempts[k] = (attempts[k] || 0) + 1; }

  /** 이번에 보낼 기기들. 업그레이드된 앱(STELVIO_APP_MULTI_DEVICE===1)은 저장 기기 전부(대표 먼저), 구앱은 회전 1대 */
  function isAppMulti() { return typeof global.STELVIO_APP_MULTI_DEVICE !== 'undefined' && global.STELVIO_APP_MULTI_DEVICE === 1; }
  function pickAutoConnectEntries(deviceType, ch) {
    if (isAppMulti()) { var seen = {}; return loadSavedDeviceList(deviceType).filter(function (d) { var u = d.id.toUpperCase(); return seen[u] ? false : (seen[u] = true); }); } // 중복 id 제거
    var p = pickAutoConnectDevice(deviceType, ch);
    return p ? [p] : [];
  }

  // 앱에서 보낼 수 있는 deviceType → 저장 키 매핑 (요구 포맷 hr, power, trainer, speed). smartrola → trainer
  var DEVICE_TYPE_TO_KEY = {
    hr: 'hr',
    heartRate: 'hr',
    power: 'power',
    powerMeter: 'power',
    trainer: 'trainer',
    smartrola: 'trainer',
    speed: 'speed'
  };

  function normalizeDeviceType(deviceType) {
    if (!deviceType) return null;
    var key = String(deviceType).trim();
    return DEVICE_TYPE_TO_KEY[key] || (key in DEVICE_TYPE_TO_KEY ? key : null) || key;
  }

  var boundHandler = null;

  /**
   * deviceConnected 이벤트 핸들러 (동일 참조로 등록/해제)
   */
  function onDeviceConnected(e) {
    var detail = e && e.detail;
    if (!detail) return;
    var deviceType = detail.deviceType != null ? detail.deviceType : detail.type;
    var deviceId = detail.deviceId != null ? detail.deviceId : detail.id;
    var deviceName = detail.deviceName != null ? detail.deviceName : (detail.name != null ? detail.name : '');
    if (!deviceId) return;
    var key = normalizeDeviceType(deviceType);
    if (!key) return;
    saveDevice(key, deviceId, deviceName);
    delete attempts[key]; delete attempts['w' + key]; // 연결됨 → 회전 초기화
    try {                                                   // 센서 공통 ID(antId, 앱이 전달) 보관 — 저장된 기기 목록에 표시
      if (detail.antId != null && /^\d{1,8}$/.test(String(detail.antId))) {
        var am = JSON.parse(localStorage.getItem('stelvio_saved_device_ant_ids') || '{}');
        am[key] = String(detail.antId);
        localStorage.setItem('stelvio_saved_device_ant_ids', JSON.stringify(am));
      }
    } catch (e) { /* no-op */ }
    if (typeof console !== 'undefined' && console.log) {
      console.log('[deviceBridgeStorage] deviceConnected saved:', key, deviceId, deviceName || '(no name)');
    }
  }

  /**
   * 전역 deviceConnected 리스너 등록. 앱 로드 시 한 번 호출.
   * @returns {function(): void} teardown 함수 (언마운트/소멸 시 호출하여 removeEventListener)
   */
  function setupDeviceConnectedBridge() {
    if (typeof global.addEventListener !== 'function') return function () {};
    if (boundHandler !== null) return function () {}; // 이미 등록됨, 중복 방지
    boundHandler = onDeviceConnected;
    global.addEventListener('deviceConnected', boundHandler);
    return function teardown() {
      if (boundHandler !== null && typeof global.removeEventListener === 'function') {
        global.removeEventListener('deviceConnected', boundHandler);
        boundHandler = null;
      }
    };
  }

  /**
   * 리스너 해제만 수행 (setup에서 반환한 teardown과 동일 동작).
   */
  function teardownDeviceConnectedBridge() {
    if (boundHandler !== null && typeof global.removeEventListener === 'function') {
      global.removeEventListener('deviceConnected', boundHandler);
      boundHandler = null;
    }
  }

  /**
   * 저장된 디바이스 정보 전체 초기화 (연결 초기화).
   * localStorage의 기기 ID·이름 맵을 삭제하고, stelvio-bridge-devices-updated 이벤트를 발생시킨다.
   */
  function clearSavedDevices() {
    try {
      localStorage.removeItem(STELVIO_SAVED_DEVICES_KEY);
      localStorage.removeItem(STELVIO_SAVED_DEVICES_NAMES_KEY);
      localStorage.removeItem(STELVIO_SAVED_DEVICES_MULTI_KEY);
      attempts = {};
      try {
        global.dispatchEvent(new CustomEvent('stelvio-bridge-devices-updated', { detail: {} }));
      } catch (evErr) { /* no-op */ }
      if (typeof console !== 'undefined' && console.log) {
        console.log('[deviceBridgeStorage] 연결 초기화: 저장된 디바이스 정보 삭제됨');
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[deviceBridgeStorage] clearSavedDevices failed:', e);
    }
  }


  /**
   * 속도계센서 바퀴 둘레(mm). 설정은 localStorage 에만 보관(웹 전용).
   * 앱은 CSC 속도를 BASE(2105mm, 700x25C)로 계산해 보내므로, 웹이 선택 둘레/BASE 비율로 속도를 보정하고
   * 거리는 보정된 속도의 적산이라 함께 맞춰진다.
   */
  var WHEEL_KEY = 'stelvio_wheel_circ_mm';
  var WHEEL_BASE_MM = 2105;
  function getWheelCircMm() {
    try {
      var v = Number(localStorage.getItem(WHEEL_KEY));
      return v >= 1000 && v <= 3000 ? Math.round(v) : WHEEL_BASE_MM;
    } catch (e) { return WHEEL_BASE_MM; }
  }
  function setWheelCircMm(mm) {
    var v = Math.round(Number(mm));
    if (!(v >= 1000 && v <= 3000)) return false;
    try { localStorage.setItem(WHEEL_KEY, String(v)); } catch (e) { return false; }
    return true;
  }
  /** 앱이 계산해 보낸 속도에 곱하는 보정 비율 */
  function getWheelScale() { return getWheelCircMm() / WHEEL_BASE_MM; }

  // 전역 노출 (다른 스크립트/React 훅에서 사용 가능)
  global.StelvioDeviceBridgeStorage = {
    getWheelCircMm: getWheelCircMm,
    setWheelCircMm: setWheelCircMm,
    getWheelScale: getWheelScale,
    STELVIO_SAVED_DEVICES_KEY: STELVIO_SAVED_DEVICES_KEY,
    STELVIO_SAVED_DEVICES_NAMES_KEY: STELVIO_SAVED_DEVICES_NAMES_KEY,
    loadSavedDevices: loadSavedDevices,
    loadSavedDeviceNames: loadSavedDeviceNames,
    loadSavedDeviceList: loadSavedDeviceList,
    pickAutoConnectDevice: pickAutoConnectDevice,
    bumpAutoConnectAttempt: bumpAutoConnectAttempt,
    isAppMulti: isAppMulti,
    pickAutoConnectEntries: pickAutoConnectEntries,
    saveDevice: saveDevice,
    isDeleted: isDeleted,
    forgetClear: forgetClear,
    removeDevice: removeDevice,
    clearSavedDevices: clearSavedDevices,
    setupDeviceConnectedBridge: setupDeviceConnectedBridge,
    teardownDeviceConnectedBridge: teardownDeviceConnectedBridge
  };

  // 스크립트 로드 시 한 번만 전역 리스너 등록, 페이지 이탈 시 해제 (메모리 누수 방지)
  var teardownRef = null;
  if (typeof global.addEventListener === 'function') {
    teardownRef = setupDeviceConnectedBridge();
    global.addEventListener('beforeunload', function onBeforeUnload() {
      if (typeof teardownRef === 'function') teardownRef();
      global.removeEventListener('beforeunload', onBeforeUnload);
    });
  }
})(typeof window !== 'undefined' ? window : this);
