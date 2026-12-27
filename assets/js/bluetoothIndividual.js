// bluetoothIndividual.js
window.__sa = window.__sa || function (el, k, v) { v = String(v); if (el.getAttribute(k) !== v) el.setAttribute(k, v); };
window.__ss = window.__ss || function (el, k, v) { if (el.style[k] !== v) el.style[k] = v; };

// 통합 스크린(id=bluetoothIndividualScreen)용 ID 접두사: index.html에서는 'indiv-', bluetoothIndividual.html에서는 ''
var __indivIdPrefix = (typeof window.__bluetoothIndividualIdPrefix === 'string') ? window.__bluetoothIndividualIdPrefix : '';
/*
 * 2026-09-30: 전역 이름 충돌 방지 — indoorTrainingDashboard.js(나중에 로드)의 showSegmentCountdown(startCount)가
 * 이 파일의 카운트다운 함수를 덮어써 그룹 훈련 시작 5·4·3·2·1·GO!! 오버레이가 사용자 화면에 전혀 표시되지 않았다.
 * (반대로 이 파일의 stopSegmentCountdown 이 app.js 의 같은 이름 함수를 덮어쓰고 있었음) → indiv* 고유 이름 사용.
 * currentUserIdForSession 은 individual.js 에만 선언돼 SPA 에서 ReferenceError 가 나던 변수 — 전역에 안전하게 준비.
 */
if (typeof window !== 'undefined' && typeof window.currentUserIdForSession === 'undefined') window.currentUserIdForSession = null;

function __indivEl(id) {
  var mapped = (id === 'bluetoothUserName') ? 'bluetooth-dashboard-user-name' : id;
  return document.getElementById(__indivIdPrefix + mapped);
}
var __indivHiddenClass = __indivIdPrefix ? 'indiv-hidden' : 'hidden';

/** 통합 블루투스 대시보드 고빈도 디버그 로그 — 기본 꺼짐. 콘솔에서 window.__STELVIO_BT_INDIV_VERBOSE = true 또는 DEBUG_MODE */
function __stelvioBtIndivVerboseLog() {
    try {
        return typeof window !== 'undefined' && (window.__STELVIO_BT_INDIV_VERBOSE === true || window.DEBUG_MODE === true);
    } catch (e) {
        return false;
    }
}

// Firebase status (updateTargetPower, updateSpeedometerSegmentInfo 등에서 사용, attachBluetoothIndividualFirebaseListeners 내부 리스너가 설정)
var firebaseStatus = null;
// 훈련 상태/세그먼트 추적 — attachBluetoothIndividualFirebaseListeners 내부 리스너가 설정, 전역 함수에서 참조
var currentSegmentIndex = -1;
var previousTrainingState = null;
var lastWorkoutId = null;
var bluetoothIndividualSegmentStartTime = null;
var bluetoothIndividualSegmentElapsedTime = 0;
var bluetoothIndividualTotalElapsedTime = 0;
var bluetoothIndividualTrainingStartTime = null;

/**
 * 2026-10-10: 그룹 훈련(블루투스 개인 대시보드)도 개인 훈련(app.js)과 동일하게 1초 단위
 * window.trainingMetrics(실질 훈련초·일·30초 롤링 NP)를 누적한다. resultManager.saveTrainingResult와
 * 결과 모달이 이 값으로 NP·TSS·active_sec를 계산하므로, 누락 시 평균파워×1.05 근사·유휴시간 포함 TSS가
 * 되거나 같은 페이지에서 앞서 한 개인 훈련 값이 섞일 수 있었다. 알고리즘은 app.js와 동일.
 */
var __indivTmTimer = null;
function __indivStartTrainingMetrics() {
    if (!window.trainingMetrics) window.trainingMetrics = {};
    Object.assign(window.trainingMetrics, { elapsedSec: 0, joules: 0, ra30: 0, np4sum: 0, count: 0, zeroStreak: 0 });
    if (__indivTmTimer) clearInterval(__indivTmTimer);
    __indivTmTimer = setInterval(function () {
        if (window.currentTrainingState !== 'running') return;
        var tm = window.trainingMetrics;
        if (!tm) return;
        var p = Math.max(0, Number(window.liveData && window.liveData.power) || 0);
        var pauseZeroSec = Number(window.STELVIO_TSS_PAUSE_ZERO_SEC) > 0 ? Number(window.STELVIO_TSS_PAUSE_ZERO_SEC) : 15;
        tm.zeroStreak = p > 0 ? 0 : (tm.zeroStreak || 0) + 1;
        if (p <= 0 && tm.zeroStreak > pauseZeroSec) return; // 일시정지 구간: 누적 제외(ra30 동결)
        tm.elapsedSec += 1;
        tm.joules += p;
        tm.ra30 += (p - tm.ra30) / 30;
        tm.np4sum += Math.pow(tm.ra30, 4);
        tm.count += 1;
    }, 1000);
}
function __indivStopTrainingMetrics() {
    if (__indivTmTimer) {
        clearInterval(__indivTmTimer);
        __indivTmTimer = null;
    }
}

// 화면 방향 고정 함수 (세로 모드)
async function lockScreenOrientation() {
    try {
        // Screen Orientation API 사용 (최신 브라우저)
        if (screen.orientation && screen.orientation.lock) {
            await screen.orientation.lock('portrait');
            console.log('[BluetoothIndividual] 화면 방향 세로 모드로 고정됨');
            return true;
        }
        // iOS Safari 대응 (구형 API)
        else if (screen.lockOrientation) {
            screen.lockOrientation('portrait');
            console.log('[BluetoothIndividual] 화면 방향 세로 모드로 고정됨 (구형 API)');
            return true;
        }
        // 더 구형 브라우저 대응
        else if (screen.mozLockOrientation) {
            screen.mozLockOrientation('portrait');
            console.log('[BluetoothIndividual] 화면 방향 세로 모드로 고정됨 (Mozilla)');
            return true;
        }
        else if (screen.msLockOrientation) {
            screen.msLockOrientation('portrait');
            console.log('[BluetoothIndividual] 화면 방향 세로 모드로 고정됨 (IE/Edge)');
            return true;
        }
        else {
            console.warn('[BluetoothIndividual] 화면 방향 고정을 지원하지 않는 브라우저입니다');
            return false;
        }
    } catch (error) {
        // 사용자가 전체화면 모드가 아니거나 권한이 없는 경우 등
        console.warn('[BluetoothIndividual] 화면 방향 고정 실패:', error);
        return false;
    }
}

// 화면 방향 고정 해제 함수
function unlockScreenOrientation() {
    try {
        if (screen.orientation && screen.orientation.unlock) {
            screen.orientation.unlock();
            console.log('[BluetoothIndividual] 화면 방향 고정 해제됨');
        }
        else if (screen.unlockOrientation) {
            screen.unlockOrientation();
            console.log('[BluetoothIndividual] 화면 방향 고정 해제됨 (구형 API)');
        }
        else if (screen.mozUnlockOrientation) {
            screen.mozUnlockOrientation();
        }
        else if (screen.msUnlockOrientation) {
            screen.msUnlockOrientation();
        }
    } catch (error) {
        console.warn('[BluetoothIndividual] 화면 방향 고정 해제 실패:', error);
    }
}

// ========== 전역 변수 안전 초기화 (파일 최상단) ==========
// window.connectedDevices 안전 초기화 (bluetooth.js와 동일한 구조)
if (!window.connectedDevices) {
    window.connectedDevices = {
        trainer: null,
        powerMeter: null,
        heartRate: null
    };
}

// window.liveData 안전 초기화
if (!window.liveData) {
    window.liveData = {
        power: 0,
        heartRate: 0,
        cadence: 0,
        targetPower: 0
    };
}

// 훈련 화면 접속 시 앱에 자동 연결 요청 (REQUEST_AUTO_CONNECT). 앱이 기억한 기기로 연결, 앱 '연결 중' 신호에 따라 UI 표시.
window._bluetoothIndividualAutoConnectInProgress = false;
window._bluetoothIndividualAutoConnectTimeoutId = null;
var BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_TIMEOUT_MS = 20000;

/** 앱 WebView 여부 (모바일 훈련화면과 동일 판단). StelvioInApp: 앱 단 선제 주입 플래그 */
function isAppEnvironmentNow() {
    try {
        return !!(typeof window !== 'undefined' && (window.ReactNativeWebView || window.StelvioInApp));
    } catch (e) {
        return false;
    }
}
/** 웹 환경에서 Native 전용 객체 호출 방지: 앱 환경에서만 postMessage 실행 */
function safePostToNative(messageObj) {
    try {
        if (typeof window === 'undefined' || !window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== 'function') return false;
        window.ReactNativeWebView.postMessage(JSON.stringify(messageObj));
        return true;
    } catch (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[BluetoothIndividual] Native postMessage failed', e);
        return false;
    }
}

/** 심박계 + (파워미터 또는 스마트로라) 연결 = 기본 연결 상태 — 이때는 '연결 중...' 배지를 띄우지 않는다(2026-12-10) */
function __indivCoreConnected() {
    var c = window.connectedDevices || {};
    if (typeof window.stelvioHasDroppedDevices === 'function' && window.stelvioHasDroppedDevices()) return false; // 연결됐다가 끊긴 저장 기기 재연결 중에는 표시
    return !!(c.heartRate && (c.powerMeter || c.trainer));
}
function setBluetoothIndividualConnectButtonLabel(connecting) {
    if (connecting && __indivCoreConnected()) connecting = false;
    if (!connecting || __indivCoreConnected()) { document.querySelectorAll('.stelvio-auto-connect-status-wrap').forEach(function (w) { if (__indivCoreConnected()) w.style.display = 'none'; }); }
    var btn = __indivEl('bluetoothConnectBtn');
    if (!btn) return;
    var span = btn.querySelector('span');
    if (span) span.textContent = connecting ? '연결중' : '연결';
    btn.classList.toggle('auto-connecting', !!connecting);
    if (btn.parentNode) {
        var wrapEl = btn.parentNode.querySelector('.stelvio-auto-connect-status-wrap');
        if (connecting) {
            if (!wrapEl) {
                wrapEl = document.createElement('span');
                var acHost = btn.closest ? btn.closest('.indiv-header, .mobile-dashboard-header') : null;
                wrapEl.className = 'stelvio-auto-connect-status-wrap' + (acHost ? ' stelvio-ac-badge' : '');
                if (!acHost) wrapEl.style.cssText = 'display:inline-flex;align-items:center;margin-right:8px;white-space:nowrap;gap:6px;';
                var spinner = document.createElement('span');
                spinner.className = 'stelvio-auto-connect-spinner';
                spinner.setAttribute('aria-hidden', 'true');
                var textEl = document.createElement('span');
                textEl.className = 'stelvio-auto-connect-status';
                wrapEl.appendChild(spinner);
                wrapEl.appendChild(textEl);
                if (acHost) { acHost.classList.add('stelvio-ac-host'); acHost.appendChild(wrapEl); } else btn.parentNode.insertBefore(wrapEl, btn);
            }
            var textEl = wrapEl.querySelector('.stelvio-auto-connect-status');
            if (textEl) textEl.textContent = '연결 중...';
            wrapEl.style.display = '';
        } else if (wrapEl) {
            wrapEl.style.display = 'none';
            var t = wrapEl.querySelector('.stelvio-auto-connect-status');
            if (t) t.textContent = '';
        }
    }
}

function clearBluetoothIndividualAutoConnect() {
    if (window._bluetoothIndividualAutoConnectTimeoutId != null) {
        clearTimeout(window._bluetoothIndividualAutoConnectTimeoutId);
        window._bluetoothIndividualAutoConnectTimeoutId = null;
    }
    window._bluetoothIndividualAutoConnectInProgress = false;
    setBluetoothIndividualConnectButtonLabel(false);
    if (typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
}

function abortBluetoothIndividualAutoConnect() {
    if (!window._bluetoothIndividualAutoConnectInProgress) return;
    if (typeof console !== 'undefined' && console.log) console.log('[BluetoothIndividual] auto-connect aborted by user');
    try {
        safePostToNative({ type: 'ABORT_AUTO_CONNECT' });
    } catch (e) {}
    clearBluetoothIndividualAutoConnect();
}

var BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_RETRY_MS = [100, 300, 600, 1000, 2000];
var _bluetoothIndividualAutoConnectRetryCount = 0;
var BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_SEND_DELAY_MS = 350;

/** 페이지 로드 시 앱 WebView일 때만 자동 연결 요청. 웹 전용에서는 '연결중' 표시 및 요청 없음. */
function sendRequestAutoConnectIfInApp() {
    function tryPost() {
        try {
            if (!isAppEnvironmentNow()) {
                var idx = _bluetoothIndividualAutoConnectRetryCount;
                if (idx < BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_RETRY_MS.length) {
                    var delay = BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_RETRY_MS[idx];
                    _bluetoothIndividualAutoConnectRetryCount += 1;
                    if (typeof console !== 'undefined' && console.log) {
                        console.log('[BluetoothIndividual] ReactNativeWebView 대기 중, ' + delay + 'ms 후 재시도');
                    }
                    setTimeout(tryPost, delay);
                    return;
                }
                return;
            }
            _bluetoothIndividualAutoConnectRetryCount = 0;
            window._bluetoothIndividualAutoConnectInProgress = true;
            setBluetoothIndividualConnectButtonLabel(true);
            if (window._bluetoothIndividualAutoConnectTimeoutId != null) clearTimeout(window._bluetoothIndividualAutoConnectTimeoutId);
            window._bluetoothIndividualAutoConnectTimeoutId = setTimeout(function () {
                window._bluetoothIndividualAutoConnectTimeoutId = null;
                if (window._bluetoothIndividualAutoConnectInProgress) clearBluetoothIndividualAutoConnect();
            }, BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_TIMEOUT_MS);
            function doSend() {
                try {
                    var payload = { type: 'REQUEST_AUTO_CONNECT' };
                    if (window.StelvioDeviceBridgeStorage && typeof window.StelvioDeviceBridgeStorage.loadSavedDevices === 'function') {
                        var saved = window.StelvioDeviceBridgeStorage.loadSavedDevices();
                        if (saved && typeof saved === 'object' && Object.keys(saved).length > 0) {
                            payload.devices = {};
                            var names = (typeof window.StelvioDeviceBridgeStorage.loadSavedDeviceNames === 'function')
                                ? window.StelvioDeviceBridgeStorage.loadSavedDeviceNames() : {};
                            var list = [];
                            var keys = ['hr', 'power', 'trainer', 'speed'];
                            for (var ki = 0; ki < keys.length; ki++) {
                                var k = keys[ki];
                                var S = window.StelvioDeviceBridgeStorage;
                                if (window.connectedDevices && window.connectedDevices[k === 'hr' ? 'heartRate' : k === 'power' ? 'powerMeter' : k]) continue; // 이미 연결된 종류 제외
                                var picks = S.pickAutoConnectEntries ? S.pickAutoConnectEntries(k) : []; // 다중 앱: 저장 기기 전부, 구앱: 시도마다 1대 회전
                                if (!picks.length && saved[k]) picks = [{ id: saved[k] }];
                                if (!picks.length) continue;
                                if (S.bumpAutoConnectAttempt) S.bumpAutoConnectAttempt(k); // 이 화면은 1회 전송 후 결과를 모르므로 전송 후 다음 기기로(다중 앱 모드에서는 무시됨)
                                payload.devices[k] = picks[0].id;
                                if (k === 'trainer') payload.devices.smartrola = picks[0].id;
                                for (var pi = 0; pi < picks.length; pi++) list.push({ deviceType: k, deviceId: picks[pi].id, deviceName: picks[pi].name || ((pi === 0 && names && names[k]) ? names[k] : '') });
                            }
                            if (list.length > 0) payload.devicesList = list;
                            if (names && typeof names === 'object') payload.deviceNames = names;
                        }
                    }
                    safePostToNative(payload);
                    if (typeof console !== 'undefined' && console.log) console.log('[BluetoothIndividual] REQUEST_AUTO_CONNECT 발송 완료', payload);
                } catch (err) {
                    if (typeof console !== 'undefined' && console.warn) console.warn('[BluetoothIndividual] sendRequestAutoConnectIfInApp doSend failed', err);
                }
            }
            if (BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_SEND_DELAY_MS > 0) {
                setTimeout(doSend, BLUETOOTH_INDIVIDUAL_AUTO_CONNECT_SEND_DELAY_MS);
            } else {
                doSend();
            }
        } catch (e) {
            if (typeof console !== 'undefined' && console.warn) console.warn('[BluetoothIndividual] sendRequestAutoConnectIfInApp failed', e);
        }
    }
    tryPost();
}

// 자동 연결 성공 시 "연결중" 해제 및 연결 상태 UI 갱신 (앱에서 deviceConnected 이벤트 발송 시)
if (typeof window.addEventListener === 'function') {
    window.addEventListener('deviceConnected', function (e) {
        if (window._bluetoothIndividualAutoConnectInProgress || __indivCoreConnected()) {
            clearBluetoothIndividualAutoConnect();
        } else if (typeof updateBluetoothConnectionStatus === 'function') {
            updateBluetoothConnectionStatus();
        }
    });
    // 앱에서 '연결 중' 신호 수신 시 UI 유지, connected/idle 시 해제
    window.addEventListener('stelvio-auto-connect-state', function (e) {
        var state = e && e.detail && e.detail.state;
        if (state === 'connecting') {
            window._bluetoothIndividualAutoConnectInProgress = true;
            setBluetoothIndividualConnectButtonLabel(true);
            // 앱의 idle 신호가 유실돼도 배지가 끝까지 남지 않게 안전 타이머(앱 한 번 시도 최대 약 53초)
            if (window._bluetoothIndividualAutoConnectTimeoutId != null) clearTimeout(window._bluetoothIndividualAutoConnectTimeoutId);
            window._bluetoothIndividualAutoConnectTimeoutId = setTimeout(function () {
                window._bluetoothIndividualAutoConnectTimeoutId = null;
                if (window._bluetoothIndividualAutoConnectInProgress) clearBluetoothIndividualAutoConnect();
            }, 60000);
        } else if (state === 'connected' || state === 'idle') {
            clearBluetoothIndividualAutoConnect();
            if (state === 'connected' && typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
        }
    });
}

// 부모 창(메인 앱)에서 전달되는 연결/해제/자동연결 상태 — 모바일 훈련화면과 동일 로직 반영
function toConnectedDevicesKeyBluetooth(deviceType) {
    var t = String(deviceType || '').toLowerCase();
    if (t === 'hr' || t === 'heartrate') return 'heartRate';
    if (t === 'power' || t === 'powermeter') return 'powerMeter';
    if (t === 'trainer') return 'trainer';
    if (t === 'speed') return 'speed';
    return deviceType;
}
if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', function (event) {
        if (!event.data || typeof event.data.type !== 'string') return;
        if (event.source !== window.opener || !window.opener || window.opener.closed) return;
        var type = event.data.type;
        var detail = event.data.detail || {};
        if (type === 'deviceConnected') {
            var key = toConnectedDevicesKeyBluetooth(detail.deviceType != null ? detail.deviceType : detail.type);
            if (key) {
                if (!window.connectedDevices) window.connectedDevices = { trainer: null, powerMeter: null, heartRate: null, speed: null };
                window.connectedDevices[key] = { name: detail.deviceName || detail.name || '연결됨', deviceId: detail.deviceId || detail.id };
            }
            if (window._stelvioDisconnectedTypes && key) delete window._stelvioDisconnectedTypes[key];
            window.dispatchEvent(new CustomEvent('deviceConnected', { detail: detail }));
        } else if (type === 'deviceError') {
            var key = toConnectedDevicesKeyBluetooth(detail.deviceType != null ? detail.deviceType : detail.type) || detail.key;
            if (key && window.connectedDevices) window.connectedDevices[key] = null;
            if (key) {
                if (!window._stelvioDisconnectedTypes) window._stelvioDisconnectedTypes = {};
                window._stelvioDisconnectedTypes[key] = Date.now();
            }
            window.dispatchEvent(new CustomEvent('deviceError', { detail: detail }));
            if (typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
        } else if (type === 'stelvio-auto-connect-state') {
            window.dispatchEvent(new CustomEvent('stelvio-auto-connect-state', { detail: detail }));
        }
    });
}

// 1. URL 파라미터에서 트랙 번호 확인 (?track=1 또는 ?bike=1)
const params = new URLSearchParams(window.location.search);
let myTrackId = params.get('track') || params.get('bike'); // bike 파라미터도 지원 (하위 호환성)

// 통합 모드(index.html): 초기 로딩 시 prompt 금지 — URL 또는 신버전 선택 시 전달된 트랙 사용, 없으면 기본값 1
if (__indivIdPrefix) {
    myTrackId = myTrackId || (typeof window.__bluetoothIndividualTrackId !== 'undefined' ? String(window.__bluetoothIndividualTrackId) : null) || '1';
} else {
    // 단독 페이지(bluetoothIndividual.html): 번호가 없으면 사용자에게 물어봄
    while (!myTrackId) {
        myTrackId = prompt("트랙 번호를 입력하세요 (예: 1, 5, 12)", "1");
        if (myTrackId) {
            const newUrl = window.location.protocol + "//" + window.location.host + window.location.pathname + '?track=' + myTrackId + (params.get('room') ? '&room=' + params.get('room') : '');
            window.history.pushState({ path: newUrl }, '', newUrl);
        }
    }
}

// 초기 표시 (나중에 사용자 이름으로 업데이트됨)
// 상단 사용자 이름 라벨의 나가기 기능 제거 (종료 메뉴로 이동)
// 좌측 상단은 left_a.png + 사용자 이름 표시 (bluetooth-dashboard-user-name). 클릭 시 베이스캠프로 이동·화면 닫기

// 사용자 FTP 값 저장 (전역 변수)
let userFTP = 200; // 기본값 200W
window.userFTP = userFTP; // workoutManager.js에서 접근 가능하도록 전역 노출

// Firebase에서 받은 목표 파워 값 저장 (전역 변수)
let firebaseTargetPower = null;

// 개인 훈련 대시보드 강도 조절 변수
let individualIntensityAdjustment = 1.0; // 기본값: 1.0 (100%)
// 오늘 적용 강도: 훈련 화면에서 목표값 조절(슬라이더)을 직접 바꿨으면 그 값, 아니면 컨디션별 강도 보정(모달) 값,
// 둘 다 없으면 저장된 슬라이더 값. 목표 파워·Coach 달성도·순위 W/kg 가중이 모두 이 값을 쓴다(곱하지 않음).
function indivEffectiveAdj() {
    const a = Number(individualIntensityAdjustment) > 0 ? Number(individualIntensityAdjustment) : 1;
    const c = Number(window.trainingIntensityAdjustment);
    if (window.__indivAdjTouched || !(c >= 0.5 && c <= 1.5) || c === 1) return a;
    return c;
}

// 가민 스타일 부드러운 바늘 움직임을 위한 변수
let currentPowerValue = 0; // window.liveData에서 받은 실제 파워값
let displayPower = 0; // 화면에 표시되는 부드러운 파워값 (보간 적용)
let gaugeAnimationFrameId = null; // 애니메이션 루프 ID

// 파워 히스토리 저장 (avgPower, maxPower, segmentPower 계산용)
let powerHistory = []; // 전체 파워 히스토리
let segmentPowerHistory = []; // 현재 세그먼트 파워 히스토리
/** 달성 라인(workoutManager.js drawSegmentGraph)용: 현재 세그먼트 평균 파워(W), 데이터 없으면 null */
window.__indivSegAvgNow = function () {
    if (!segmentPowerHistory.length) return null;
    var sum = 0;
    for (var i = 0; i < segmentPowerHistory.length; i++) sum += Number(segmentPowerHistory[i].power) || 0;
    return sum / segmentPowerHistory.length;
};
let currentSegmentStartTime = null; // 현재 세그먼트 시작 시간
let maxPowerRecorded = 0; // 기록된 최대 파워

// Firebase 쓰기 절감(변화량 기반 억제) — RTDB 트래픽 비용 최적화
let fbLastSentPower = null;
let fbLastSentHr = null;
let fbLastSentCadence = null;
let fbLastSentSpeed = null;
let fbLastSentTargetPower = null;
let fbLastSentAt = 0;
const FB_SEND_HEARTBEAT_MS = 5000; // 값이 안 바뀌어도 최소 이 주기로는 강제 전송(코치 화면 정지 방지)
const FB_POWER_DELTA_THRESHOLD = 3; // watt
const FB_HR_DELTA_THRESHOLD = 2; // bpm
const FB_CADENCE_DELTA_THRESHOLD = 2; // rpm
const FB_SPEED_DELTA_THRESHOLD = 1; // km/h

// ★ 블루투스 개인훈련 대시보드 전용 3초 평균 파워 계산 버퍼 (app.js와 독립적)
let bluetoothIndividualPowerBuffer = [];

// 사용자 정보 저장 (Firebase 업데이트용)
let currentUserInfo = {
    userId: null,
    userName: null,
    ftp: null, // 초기값 null로 변경 (Firebase에서 읽어온 후에만 설정)
    weight: null
};

/**
 * 블루투스 개인훈련 대시보드 전용: 파워값을 버퍼에 추가하는 함수
 * app.js의 addPowerToBuffer와 독립적으로 작동
 * @param {number} power - 파워값 (W)
 */
function addPowerToBufferIndividual(power) {
    if (!bluetoothIndividualPowerBuffer) {
        bluetoothIndividualPowerBuffer = [];
    }
    
    const now = Date.now();
    const powerValue = Number(power);
    
    // 유효한 파워값만 추가 (0 이상, 2000 이하)
    if (powerValue >= 0 && powerValue <= 2000) {
        bluetoothIndividualPowerBuffer.push({
            timestamp: now,
            power: powerValue
        });
        
        // 버퍼 크기 제한 (최대 100개, 약 3초치 데이터)
        if (bluetoothIndividualPowerBuffer.length > 100) {
            bluetoothIndividualPowerBuffer.shift();
        }
        
        // 3초 이전의 오래된 데이터 제거
        const threeSecondsAgo = now - 3000;
        bluetoothIndividualPowerBuffer = bluetoothIndividualPowerBuffer.filter(item => item.timestamp >= threeSecondsAgo);
    }
}

/**
 * 블루투스 개인훈련 대시보드 전용: 3초 평균 파워값 계산 함수
 * app.js의 get3SecondAveragePower와 독립적으로 작동
 * 시간 가중 평균을 사용하여 더 안정적인 값 제공
 * @returns {number} 3초 평균 파워값 (W)
 */
function get3SecondAveragePowerIndividual() {
    if (!bluetoothIndividualPowerBuffer || bluetoothIndividualPowerBuffer.length === 0) {
        // 버퍼가 비어있으면 현재값 반환
        return Math.round(Number(window.liveData?.power ?? 0));
    }
    
    const now = Date.now();
    const threeSecondsAgo = now - 3000;
    
    // 3초 이전의 오래된 데이터 제거
    const validBuffer = bluetoothIndividualPowerBuffer.filter(item => item.timestamp >= threeSecondsAgo);
    
    // 유효한 데이터가 없으면 현재값 반환
    if (validBuffer.length === 0) {
        return Math.round(Number(window.liveData?.power ?? 0));
    }
    
    // 최소 2개 이상의 샘플이 있어야 시간 가중 평균 계산
    if (validBuffer.length >= 2) {
        // 시간 가중 평균 계산 (더 정확한 평균)
        let totalWeightedPower = 0;
        let totalWeight = 0;
        
        for (let i = 0; i < validBuffer.length - 1; i++) {
            const current = validBuffer[i];
            const next = validBuffer[i + 1];
            const timeDiff = (next.timestamp - current.timestamp) / 1000; // 초 단위
            const weight = timeDiff; // 시간 차이를 가중치로 사용
            totalWeightedPower += current.power * weight;
            totalWeight += weight;
        }
        
        // 마지막 샘플 처리 (현재 시점까지의 시간)
        const lastSample = validBuffer[validBuffer.length - 1];
        const lastTimeDiff = (now - lastSample.timestamp) / 1000;
        if (lastTimeDiff > 0) {
            totalWeightedPower += lastSample.power * lastTimeDiff;
            totalWeight += lastTimeDiff;
        }
        
        if (totalWeight > 0) {
            const average = Math.round(totalWeightedPower / totalWeight);
            // 버퍼 업데이트 (오래된 데이터 제거된 버전)
            bluetoothIndividualPowerBuffer = validBuffer;
            return average;
        }
    }
    
    // 샘플이 부족하거나 시간 가중 평균 계산 실패 시 단순 평균 사용
    const sum = validBuffer.reduce((acc, item) => acc + item.power, 0);
    const average = Math.round(sum / validBuffer.length);
    
    // 버퍼 업데이트 (오래된 데이터 제거된 버전)
    bluetoothIndividualPowerBuffer = validBuffer;
    
    return average;
}

// 2. window.liveData에서 데이터 읽기 및 Firebase로 전송
// SESSION_ID는 firebaseConfig.js에 정의됨
// window.liveData는 bluetooth.js에서 업데이트됨 (power, heartRate, cadence)
let firebaseDataUpdateInterval = null; // Firebase 전송 인터벌

// Firebase에 데이터를 전송하는 함수 (통합/구버전 공통: window.SESSION_ID 우선 사용)
function sendDataToFirebase() {
    var sessionId = (typeof window !== 'undefined' && window.SESSION_ID) || SESSION_ID;
    if (!window.liveData || !sessionId || !myTrackId) {
        return;
    }
    
    // window.liveData에서 데이터 읽기
    const power = Number(window.liveData.power || 0);
    const heartRate = Number(window.liveData.heartRate || 0);
    const cadence = Number(window.liveData.cadence || 0);
    const targetPower = Number(window.liveData.targetPower || firebaseTargetPower || 0);
    // 속도계 센서 (km/h) — 5초 이상 수신 없으면 0 (updateIndivSpeedArc와 동일 기준)
    let speed = Number(window.liveData.speed || 0);
    if (!(speed > 0) || !window._lastSpeedUpdateTime || (Date.now() - window._lastSpeedUpdateTime) > 5000) {
        speed = 0;
    }
    speed = Math.round(speed * 10) / 10;
    
    // ★ 블루투스 개인훈련 대시보드 전용: 3초 평균 파워 계산을 위한 버퍼에 추가
    if (power > 0) {
        addPowerToBufferIndividual(power);
    }
    
    // ErgController에 데이터 업데이트 (Edge AI 분석용)
    if (window.ergController) {
        if (cadence > 0) {
            window.ergController.updateCadence(cadence);
        }
        if (power > 0) {
            window.ergController.updatePower(power);
        }
        if (heartRate > 0) {
            window.ergController.updateHeartRate(heartRate);
        }
    }
    
    const now = Date.now();
    
    // 파워 히스토리 업데이트 (유효한 파워값만)
    if (power > 0) {
        powerHistory.push({ power, timestamp: now });
        // 히스토리 크기 제한 (메모리 관리: 최근 1시간 분량만 유지)
        const oneHourAgo = now - (60 * 60 * 1000);
        powerHistory = powerHistory.filter(entry => entry.timestamp > oneHourAgo);
        
        // 최대 파워 업데이트
        if (power > maxPowerRecorded) {
            maxPowerRecorded = power;
        }
        
        // 세그먼트 파워 히스토리 업데이트
        segmentPowerHistory.push({ power, timestamp: now });
        // 세그먼트 히스토리도 최근 1시간 분량만 유지
        const segmentOneHourAgo = now - (60 * 60 * 1000);
        segmentPowerHistory = segmentPowerHistory.filter(entry => entry.timestamp > segmentOneHourAgo);
    }
    
    // 평균 파워 계산 (전체)
    let avgPower = 0;
    if (powerHistory.length > 0) {
        const totalPower = powerHistory.reduce((sum, entry) => sum + entry.power, 0);
        avgPower = Math.round(totalPower / powerHistory.length);
    }
    
    // 세그먼트 평균 파워 계산
    let segmentPower = 0;
    if (segmentPowerHistory.length > 0) {
        const totalSegmentPower = segmentPowerHistory.reduce((sum, entry) => sum + entry.power, 0);
        segmentPower = Math.round(totalSegmentPower / segmentPowerHistory.length);
    }
    
    // 변화량 기반 전송 억제: 파워·HR·케이던스·목표파워가 임계값 이상 안 바뀌었고
    // 하트비트 주기(5초)도 안 지났으면 이번 틱은 Firebase 쓰기를 건너뛴다.
    // (로컬 히스토리·UI 갱신은 위에서 이미 처리됐으므로 화면 표시엔 영향 없음 — RTDB 다운로드 트래픽만 절감)
    const sinceLastSendMs = now - fbLastSentAt;
    const powerChanged = fbLastSentPower === null || Math.abs(power - fbLastSentPower) >= FB_POWER_DELTA_THRESHOLD;
    const hrChanged = fbLastSentHr === null || Math.abs(heartRate - fbLastSentHr) >= FB_HR_DELTA_THRESHOLD;
    const cadenceChanged = fbLastSentCadence === null || Math.abs(cadence - fbLastSentCadence) >= FB_CADENCE_DELTA_THRESHOLD;
    const targetPowerChanged = fbLastSentTargetPower === null || targetPower !== fbLastSentTargetPower;
    const speedChanged = fbLastSentSpeed === null || Math.abs(speed - fbLastSentSpeed) >= FB_SPEED_DELTA_THRESHOLD || (speed === 0) !== (fbLastSentSpeed === 0);
    const heartbeatDue = sinceLastSendMs >= FB_SEND_HEARTBEAT_MS;
    if (!powerChanged && !hrChanged && !cadenceChanged && !targetPowerChanged && !speedChanged && !heartbeatDue) {
        return;
    }
    fbLastSentPower = power;
    fbLastSentHr = heartRate;
    fbLastSentCadence = cadence;
    fbLastSentSpeed = speed;
    fbLastSentTargetPower = targetPower;
    fbLastSentAt = now;

    // Firebase에 전송할 데이터 객체 (hr/cadence/lastUpdate만 — heartRate/rpm/timestamp는
    // 동일 값의 중복 필드라 코치 대시보드가 읽지도 않음, 페이로드만 키우던 항목이라 제거)
    const dataToSend = {
        power: power > 0 ? power : 0,
        hr: heartRate > 0 ? heartRate : 0,
        cadence: cadence > 0 ? cadence : 0,
        speed: speed,
        avgPower: avgPower,
        maxPower: maxPowerRecorded,
        segmentPower: segmentPower,
        targetPower: targetPower,
        // 2026-11-10 목표값 조절(강도 조절): Coach 가 '오늘 적용 FTP = 프로필 FTP × 조절값'으로 목표·달성도·순위 배점을 계산하도록 함께 전송
        intensityAdj: Math.round(indivEffectiveAdj() * 1000) / 1000,
        lastUpdate: now
    };

    // 사용자 정보 추가 (있는 경우)
    if (currentUserInfo.userId) {
        dataToSend.userId = currentUserInfo.userId;
    }
    if (currentUserInfo.userName) {
        dataToSend.userName = currentUserInfo.userName;
    }
    // FTP 값은 유효한 값(0보다 큰 값)일 때만 업로드 (초기값 200이 업로드되는 것을 방지)
    if (currentUserInfo.ftp !== null && currentUserInfo.ftp !== undefined && currentUserInfo.ftp > 0) {
        dataToSend.ftp = currentUserInfo.ftp;
    }
    if (currentUserInfo.weight !== null && currentUserInfo.weight !== undefined) {
        dataToSend.weight = currentUserInfo.weight;
    }
    // 클라이언트 화면 구분 (Coach 대시보드 표시용)
    var screenInfo = (function() {
        if (typeof window !== 'undefined' && window.location && window.location.pathname && String(window.location.pathname).indexOf('bluetoothIndividual.html') >= 0) {
            return { screenId: 'bluetoothIndividual.html', screenName: '구 블루투스 개인훈련 대시보드' };
        }
        if (typeof __indivIdPrefix === 'string' && __indivIdPrefix === 'indiv-') {
            return { screenId: 'bluetoothIndividualScreen', screenName: '통합 블루투스 개인훈련' };
        }
        return { screenId: 'bluetoothIndividual', screenName: '블루투스 개인훈련' };
    })();
    dataToSend.screenId = screenInfo.screenId;
    dataToSend.screenName = screenInfo.screenName;
    
    // Firebase에 업데이트 (merge: true로 기존 데이터 보존)
    __indivUpdate(`sessions/${sessionId}/users/${myTrackId}`, dataToSend)
        .then(() => {
            // Firebase 전송 성공 로그 (UI 업데이트는 startFirebaseDataTransmission의 setInterval에서 처리)
            // UI 업데이트는 주기적으로 window.liveData를 읽어서 처리하므로 여기서는 전송만 함
        })
        .catch((error) => {
            console.error('[BluetoothIndividual] Firebase 전송 실패:', error);
        });
}

// 주기적으로 Firebase에 데이터 전송 및 UI 업데이트 (rAF + 절대 시간 기반, setInterval 배제)
function startFirebaseDataTransmission() {
    if (typeof TrainingTimer !== 'undefined') {
        TrainingTimer.stop('bluetoothIndividual');
    }
    if (firebaseDataUpdateInterval) {
        clearInterval(firebaseDataUpdateInterval);
        firebaseDataUpdateInterval = null;
    }
    
    var startMs = bluetoothIndividualTrainingStartTime || Date.now();
    var screenId = __indivIdPrefix ? 'bluetoothIndividualScreen' : null;
    
    if (typeof TrainingTimer !== 'undefined') {
        TrainingTimer.start({
            instanceId: 'bluetoothIndividual',
            screenId: screenId,
            startMs: startMs,
            getPausedMs: function () { return 0; },
            isActive: function () { return true; },
            onTick: function (elapsedSec) {
                if (!window.liveData) {
                    window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
                }
                if (window.currentTrainingState === 'running' && bluetoothIndividualTrainingStartTime) {
                    bluetoothIndividualTotalElapsedTime = elapsedSec;
                    if (bluetoothIndividualSegmentStartTime && currentSegmentIndex >= 0) {
                        bluetoothIndividualSegmentElapsedTime = Math.floor((Date.now() - bluetoothIndividualSegmentStartTime) / 1000);
                    }
                }
                updateDashboard();
                if (firebaseStatus && firebaseStatus.elapsedTime !== undefined) {
                    window.lastElapsedTime = firebaseStatus.elapsedTime;
                }
                updateLapTime(firebaseStatus);
                if (window.currentTrainingState === 'running' && window.currentWorkout && window.currentWorkout.segments) {
                    var segIdx = (firebaseStatus && firebaseStatus.segmentIndex !== undefined) ? firebaseStatus.segmentIndex : currentSegmentIndex;
                    updateSegmentGraph(window.currentWorkout.segments, segIdx);
                }
                sendDataToFirebase();
            }
        });
    } else {
        firebaseDataUpdateInterval = setInterval(function () {
            if (!window.liveData) window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
            if (window.currentTrainingState === 'running' && bluetoothIndividualTrainingStartTime) {
                var now = Date.now();
                bluetoothIndividualTotalElapsedTime = Math.floor((now - bluetoothIndividualTrainingStartTime) / 1000);
                if (bluetoothIndividualSegmentStartTime && currentSegmentIndex >= 0) {
                    bluetoothIndividualSegmentElapsedTime = Math.floor((now - bluetoothIndividualSegmentStartTime) / 1000);
                }
            }
            updateDashboard();
            if (firebaseStatus && firebaseStatus.elapsedTime !== undefined) window.lastElapsedTime = firebaseStatus.elapsedTime;
            updateLapTime(firebaseStatus);
            if (window.currentTrainingState === 'running' && window.currentWorkout && window.currentWorkout.segments) {
                var segIdx = (firebaseStatus && firebaseStatus.segmentIndex !== undefined) ? firebaseStatus.segmentIndex : currentSegmentIndex;
                updateSegmentGraph(window.currentWorkout.segments, segIdx);
            }
            sendDataToFirebase();
        }, 1000);
    }
    
    console.log('[BluetoothIndividual] Firebase 데이터 전송 및 UI 업데이트 시작 (rAF 기반)');
}

// Firebase 데이터 전송 중지
function stopFirebaseDataTransmission() {
    if (typeof TrainingTimer !== 'undefined') {
        TrainingTimer.stop('bluetoothIndividual');
    }
    if (firebaseDataUpdateInterval) {
        clearInterval(firebaseDataUpdateInterval);
        firebaseDataUpdateInterval = null;
    }
    console.log('[BluetoothIndividual] Firebase 데이터 전송 중지');
}

// Firebase에 디바이스 정보 업데이트 (통합/구버전 공통: window.SESSION_ID 우선)
function updateFirebaseDevices() {
    var sessionId = (typeof window !== 'undefined' && window.SESSION_ID) || SESSION_ID;
    if (!sessionId || !myTrackId || !db) {
        console.warn('[BluetoothIndividual] Firebase 업데이트 실패: SESSION_ID 또는 myTrackId가 없습니다.');
        return;
    }
    
    // 연결된 디바이스 ID 가져오기
    const heartRateId = window.connectedDevices?.heartRate?.device?.id || null;
    const powerMeterId = window.connectedDevices?.powerMeter?.device?.id || null;
    const smartTrainerId = window.connectedDevices?.trainer?.device?.id || null;
    
    // Firebase에 업데이트할 데이터 객체 (연결되지 않은 디바이스는 null로 설정)
    const devicesData = {
        heartRateId: heartRateId || null,
        powerMeterId: powerMeterId || null,
        smartTrainerId: smartTrainerId || null
    };
    
    // devices 경로에 업데이트 (sessions/{sessionId}/devices/{myTrackId})
    __indivUpdate(`sessions/${sessionId}/devices/${myTrackId}`, devicesData)
        .then(() => {
            console.log('[BluetoothIndividual] ✅ Firebase 디바이스 정보 업데이트 성공:', {
                path: `sessions/${sessionId}/devices/${myTrackId}`,
                heartRateId,
                powerMeterId,
                smartTrainerId
            });
        })
        .catch((error) => {
            console.error('[BluetoothIndividual] ❌ Firebase 디바이스 정보 업데이트 실패:', error);
        });
    
    // 하위 호환성을 위해 users 경로에도 업데이트 (기존 코드와의 호환성)
    __indivUpdate(`sessions/${sessionId}/users/${myTrackId}/devices`, devicesData)
        .then(() => {
            console.log('[BluetoothIndividual] ✅ Firebase users/devices 경로 업데이트 성공 (하위 호환성)');
        })
        .catch((error) => {
            console.warn('[BluetoothIndividual] ⚠️ Firebase users/devices 경로 업데이트 실패:', error);
        });
}

// 페이지 로드 시 Firebase 데이터 전송 시작 및 초기 UI 업데이트
// window.liveData 초기화 (bluetooth.js가 로드되기 전일 수 있으므로)
if (!window.liveData) {
    window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
    console.log('[BluetoothIndividual] window.liveData 초기화 (페이지 로드 시)');
}

function initializeBluetoothDashboard() {
    // 부모 창(window.opener)에서 Bluetooth 연결 상태 복사
    // bluetoothIndividual.html이 새 창으로 열렸을 때 부모 창의 연결 상태를 가져옴
    if (window.opener && !window.opener.closed) {
        try {
            // 부모 창의 자식 창 배열에 자신을 등록 (postMessage를 받기 위해)
            if (!window.opener._bluetoothChildWindows) {
                window.opener._bluetoothChildWindows = [];
            }
            // 이미 등록되어 있지 않은 경우만 추가
            if (!window.opener._bluetoothChildWindows.includes(window)) {
                window.opener._bluetoothChildWindows.push(window);
                console.log('[BluetoothIndividual] ✅ 부모 창의 자식 창 배열에 등록 완료 (postMessage 받을 준비됨)');
            }
            
            // 부모 창의 window.connectedDevices 복사 시도
            const parentConnectedDevices = window.opener.connectedDevices;
            const parentLiveData = window.opener.liveData;
            
            if (parentConnectedDevices) {
                // 부모 창의 연결 상태 복사 (참조가 아닌 구조 복사)
                window.connectedDevices = {
                    trainer: parentConnectedDevices.trainer ? {
                        name: parentConnectedDevices.trainer.name,
                        device: parentConnectedDevices.trainer.device, // 참조 복사
                        server: parentConnectedDevices.trainer.server,
                        characteristic: parentConnectedDevices.trainer.characteristic
                    } : null,
                    powerMeter: parentConnectedDevices.powerMeter ? {
                        name: parentConnectedDevices.powerMeter.name,
                        device: parentConnectedDevices.powerMeter.device,
                        server: parentConnectedDevices.powerMeter.server,
                        characteristic: parentConnectedDevices.powerMeter.characteristic
                    } : null,
                    heartRate: parentConnectedDevices.heartRate ? {
                        name: parentConnectedDevices.heartRate.name,
                        device: parentConnectedDevices.heartRate.device,
                        server: parentConnectedDevices.heartRate.server,
                        characteristic: parentConnectedDevices.heartRate.characteristic
                    } : null
                };
                console.log('[BluetoothIndividual] ✅ 부모 창에서 연결 상태 복사 완료:', {
                    heartRate: window.connectedDevices.heartRate?.name || null,
                    powerMeter: window.connectedDevices.powerMeter?.name || null,
                    trainer: window.connectedDevices.trainer?.name || null
                });
                clearBluetoothIndividualAutoConnect();
                if (typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
            }
            
            // 부모 창의 window.liveData 값 복사 (초기값)
            if (parentLiveData) {
                if (!window.liveData) {
                    window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
                }
                // 현재 값 복사 (부모 창과 동기화되지 않으므로 초기값만)
                if (parentLiveData.heartRate) {
                    window.liveData.heartRate = parentLiveData.heartRate;
                }
                if (parentLiveData.power) {
                    window.liveData.power = parentLiveData.power;
                }
                if (parentLiveData.cadence) {
                    window.liveData.cadence = parentLiveData.cadence;
                }
                console.log('[BluetoothIndividual] ✅ 부모 창에서 liveData 초기값 복사 완료:', {
                    heartRate: window.liveData.heartRate,
                    power: window.liveData.power,
                    cadence: window.liveData.cadence
                });
                
                // 부모 창의 liveData를 주기적으로 동기화 (polling)
                // postMessage를 통한 실시간 동기화도 함께 사용
                const syncInterval = setInterval(() => {
                    try {
                        if (!window.opener.closed && window.opener.liveData) {
                            const parentHR = window.opener.liveData.heartRate;
                            const parentPower = window.opener.liveData.power;
                            const parentCadence = window.opener.liveData.cadence;
                            
                            // 값이 변경되었으면 복사 및 UI 업데이트
                            let updated = false;
                            if (parentHR !== undefined && parentHR !== null && window.liveData.heartRate !== parentHR) {
                                window.liveData.heartRate = parentHR;
                                updated = true;
                            }
                            if (parentPower !== undefined && parentPower !== null && window.liveData.power !== parentPower) {
                                window.liveData.power = parentPower;
                                updated = true;
                            }
                            if (parentCadence !== undefined && parentCadence !== null && window.liveData.cadence !== parentCadence) {
                                window.liveData.cadence = parentCadence;
                                updated = true;
                            }
                            
                            // 값이 업데이트되었으면 대시보드 업데이트
                            if (updated) {
                                updateDashboard();
                            }
                        } else {
                            // 부모 창이 닫혔으면 인터벌 정리
                            clearInterval(syncInterval);
                        }
                    } catch (e) {
                        // 부모 창 접근 실패 (CORS 또는 닫힘) - 조용히 무시
                        clearInterval(syncInterval);
                    }
                }, 100); // 100ms마다 부모 창의 liveData 동기화
                console.log('[BluetoothIndividual] ✅ 부모 창 liveData 동기화 시작 (100ms마다 polling)');
                
                // postMessage를 통한 실시간 동기화 리스너 등록
                window.addEventListener('message', (event) => {
                    // 보안: 같은 origin에서 온 메시지만 처리
                    if (event.origin !== window.location.origin) {
                        return;
                    }
                    
                    // 부모 창에서 liveData 업데이트 알림
                    if (event.data && event.data.type === 'bluetoothLiveDataUpdate') {
                        const ed = event.data || {};
                        const heartRate = ed.heartRate;
                        const power = ed.power;
                        const cadence = ed.cadence;
                        
                        if (!window.liveData) {
                            window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
                        }
                        
                        let updated = false;
                        if (heartRate !== undefined && heartRate !== null && window.liveData.heartRate !== heartRate) {
                            window.liveData.heartRate = heartRate;
                            updated = true;
                        }
                        if (power !== undefined && power !== null && window.liveData.power !== power) {
                            window.liveData.power = power;
                            updated = true;
                        }
                        if (cadence !== undefined && cadence !== null && window.liveData.cadence !== cadence) {
                            window.liveData.cadence = cadence;
                            updated = true;
                        }
                        
                        // 값이 업데이트되었으면 대시보드 업데이트
                        if (updated) {
                            updateDashboard();
                            console.log('[BluetoothIndividual] ✅ postMessage로 부모 창 liveData 동기화:', { heartRate, power, cadence });
                        }
                    }
                });
                console.log('[BluetoothIndividual] ✅ postMessage 리스너 등록 완료 (부모 창에서 liveData 업데이트 알림 받음)');
            }
        } catch (e) {
            console.warn('[BluetoothIndividual] 부모 창에서 연결 상태 복사 실패 (CORS 또는 다른 이유):', e.message);
            // window.connectedDevices 초기화 (bluetooth.js가 로드되기 전일 수 있음)
            if (!window.connectedDevices) {
                window.connectedDevices = {
                    trainer: null,
                    powerMeter: null,
                    heartRate: null
                };
                console.log('[BluetoothIndividual] window.connectedDevices 초기화 (부모 창 접근 실패)');
            }
        }
    } else {
        // 부모 창이 없거나 닫힌 경우 (직접 접속)
        // window.connectedDevices 초기화 (bluetooth.js가 로드되기 전일 수 있음)
        if (!window.connectedDevices) {
            window.connectedDevices = {
                trainer: null,
                powerMeter: null,
                heartRate: null
            };
            console.log('[BluetoothIndividual] window.connectedDevices 초기화 (부모 창 없음)');
        }
    }
    
    // window.liveData 모니터링을 위한 Proxy 설정 (디버깅용)
    // bluetooth.js의 handleHeartRateData가 호출될 때 값이 업데이트되는지 확인
    if (window.liveData && !window.liveData._isProxied) {
        const originalLiveData = window.liveData;
        
        // Proxy를 사용하여 값 변경 감지
        window.liveData = new Proxy(originalLiveData, {
            set(target, property, value) {
                const oldValue = target[property];
                target[property] = value;
                // 값이 변경되면 로그 출력 (heartRate, power, cadence만)
                if (['heartRate', 'power', 'cadence'].includes(property) && oldValue !== value) {
                    console.log(`[BluetoothIndividual] ✅ window.liveData.${property} 업데이트:`, oldValue, '→', value, '(handleHeartRateData 호출 확인됨)');
                    // 값이 업데이트되면 즉시 UI 업데이트
                    if (value > 0 || (property === 'power' && value >= 0)) {
                        updateDashboard();
                    }
                }
                return true;
            },
            get(target, property) {
                return target[property];
            }
        });
        window.liveData._isProxied = true;
        console.log('[BluetoothIndividual] window.liveData Proxy 설정 완료 (변경 감지 활성화)');
        
        // handleHeartRateData 함수 확인 및 래핑 (심박계)
        if (typeof window.handleHeartRateData === 'function') {
            const originalHandleHeartRateData = window.handleHeartRateData;
            window.handleHeartRateData = function(event) {
                console.log('[BluetoothIndividual] ✅ handleHeartRateData 호출됨 (bluetooth.js에서)');
                const result = originalHandleHeartRateData.call(this, event);
                // handleHeartRateData가 호출된 후 window.liveData를 확인
                setTimeout(() => {
                    if (window.liveData?.heartRate) {
                        console.log('[BluetoothIndividual] handleHeartRateData 후 heartRate 확인:', window.liveData.heartRate, 'bpm');
                        updateDashboard();
                    }
                }, 100);
                return result;
            };
            console.log('[BluetoothIndividual] handleHeartRateData 래핑 완료 (호출 감지 활성화)');
        }
        
        // handlePowerMeterData 함수 확인 및 래핑 (파워미터 - power, cadence 업데이트)
        if (typeof window.handlePowerMeterData === 'function') {
            const originalHandlePowerMeterData = window.handlePowerMeterData;
            window.handlePowerMeterData = function(event) {
                console.log('[BluetoothIndividual] ✅ handlePowerMeterData 호출됨 (bluetooth.js에서)');
                const result = originalHandlePowerMeterData.call(this, event);
                // handlePowerMeterData가 호출된 후 window.liveData를 확인
                setTimeout(() => {
                    if (window.liveData?.power || window.liveData?.cadence) {
                        console.log('[BluetoothIndividual] handlePowerMeterData 후 데이터 확인:', {
                            power: window.liveData.power,
                            cadence: window.liveData.cadence
                        });
                        updateDashboard();
                    }
                }, 100);
                return result;
            };
            console.log('[BluetoothIndividual] handlePowerMeterData 래핑 완료 (호출 감지 활성화)');
        } else if (typeof handlePowerMeterData === 'function') {
            // window에 노출되지 않은 경우 (블록 스코프) 전역으로 노출
            const originalHandlePowerMeterData = handlePowerMeterData;
            window.handlePowerMeterData = function(event) {
                console.log('[BluetoothIndividual] ✅ handlePowerMeterData 호출됨 (bluetooth.js에서)');
                const result = originalHandlePowerMeterData.call(this, event);
                setTimeout(() => {
                    if (window.liveData?.power || window.liveData?.cadence) {
                        console.log('[BluetoothIndividual] handlePowerMeterData 후 데이터 확인:', {
                            power: window.liveData.power,
                            cadence: window.liveData.cadence
                        });
                        updateDashboard();
                    }
                }, 100);
                return result;
            };
            console.log('[BluetoothIndividual] handlePowerMeterData 래핑 완료 (전역 노출 및 호출 감지 활성화)');
        }
        
        // handleTrainerData 함수 확인 및 래핑 (스마트 트레이너 - power, cadence 업데이트)
        if (typeof window.handleTrainerData === 'function') {
            const originalHandleTrainerData = window.handleTrainerData;
            window.handleTrainerData = function(event) {
                console.log('[BluetoothIndividual] ✅ handleTrainerData 호출됨 (bluetooth.js에서)');
                const result = originalHandleTrainerData.call(this, event);
                // handleTrainerData가 호출된 후 window.liveData를 확인
                setTimeout(() => {
                    if (window.liveData?.power || window.liveData?.cadence) {
                        console.log('[BluetoothIndividual] handleTrainerData 후 데이터 확인:', {
                            power: window.liveData.power,
                            cadence: window.liveData.cadence
                        });
                        updateDashboard();
                    }
                }, 100);
                return result;
            };
            console.log('[BluetoothIndividual] handleTrainerData 래핑 완료 (호출 감지 활성화)');
        } else if (typeof handleTrainerData === 'function') {
            // window에 노출되지 않은 경우 (블록 스코프) 전역으로 노출
            const originalHandleTrainerData = handleTrainerData;
            window.handleTrainerData = function(event) {
                console.log('[BluetoothIndividual] ✅ handleTrainerData 호출됨 (bluetooth.js에서)');
                const result = originalHandleTrainerData.call(this, event);
                setTimeout(() => {
                    if (window.liveData?.power || window.liveData?.cadence) {
                        console.log('[BluetoothIndividual] handleTrainerData 후 데이터 확인:', {
                            power: window.liveData.power,
                            cadence: window.liveData.cadence
                        });
                        updateDashboard();
                    }
                }, 100);
                return result;
            };
            console.log('[BluetoothIndividual] handleTrainerData 래핑 완료 (전역 노출 및 호출 감지 활성화)');
        }
    }
    
    // Firebase 데이터 전송 시작
    startFirebaseDataTransmission();
    
    // 초기 UI 업데이트 (window.liveData 값 표시)
    setTimeout(() => {
        const connectedDevicesInfo = {
            heartRate: window.connectedDevices?.heartRate ? (window.connectedDevices.heartRate.name || 'connected') : null,
            powerMeter: window.connectedDevices?.powerMeter ? (window.connectedDevices.powerMeter.name || 'connected') : null,
            trainer: window.connectedDevices?.trainer ? (window.connectedDevices.trainer.name || 'connected') : null
        };
        console.log('[BluetoothIndividual] 초기 UI 업데이트:', {
            liveData: window.liveData,
            heartRate: window.liveData?.heartRate,
            power: window.liveData?.power,
            cadence: window.liveData?.cadence,
            connectedDevices: connectedDevicesInfo,
            hasBluetoothJS: typeof window.connectHeartRate === 'function',
            handleHeartRateDataExists: typeof window.handleHeartRateData === 'function',
            connectedDevicesObject: window.connectedDevices
        });
        
        // 연결된 디바이스 확인 (bluetooth.js가 로드되었는지 확인)
        const hasBluetoothJS = typeof window.connectHeartRate === 'function' || typeof window.connectTrainer === 'function' || typeof window.connectPowerMeter === 'function';
        
        // bluetooth.js가 로드되지 않았으면 대기
        if (!hasBluetoothJS) {
            console.log('[BluetoothIndividual] bluetooth.js가 아직 로드되지 않았습니다. 잠시 후 다시 확인합니다.');
            // 1초 후 다시 확인
            setTimeout(() => {
                const retryConnectedDevices = window.connectedDevices || { trainer: null, powerMeter: null, heartRate: null };
                if (!retryConnectedDevices.heartRate && !retryConnectedDevices.powerMeter && !retryConnectedDevices.trainer) {
                    console.info('[BluetoothIndividual] ℹ️ 연결된 Bluetooth 디바이스가 없습니다. bluetoothIndividual.html은 별도 페이지이므로, 이 페이지에서 직접 디바이스를 연결해야 합니다.');
                    console.info('[BluetoothIndividual] ℹ️ 또는 index.html에서 연결한 후 새 창으로 bluetoothIndividual.html을 열면 연결 상태가 공유되지 않을 수 있습니다.');
                }
            }, 1000);
        } else {
            // bluetooth.js가 로드되었고, 연결된 디바이스가 없으면 안내 (경고 대신 정보)
            if (!window.connectedDevices?.heartRate && !window.connectedDevices?.powerMeter && !window.connectedDevices?.trainer) {
                console.info('[BluetoothIndividual] ℹ️ 연결된 Bluetooth 디바이스가 없습니다. 이 페이지에서 직접 디바이스를 연결해주세요.');
            }
        }
        
        updateDashboard(); // 초기 표시를 위해 한 번 호출
        // 블루투스 연결 상태 업데이트
        if (typeof updateBluetoothConnectionStatus === 'function') {
            updateBluetoothConnectionStatus();
        }
    }, 500); // bluetooth.js가 로드되고 초기화될 시간을 줌
}

// 통합 스크린(index.html): 로드 시 대시보드 자동 초기화하지 않음 → 화면 표시 시 initBluetoothIndividualIntegratedScreen() 호출
if (!__indivIdPrefix) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initializeBluetoothDashboard();
        });
    } else {
        initializeBluetoothDashboard();
    }
}

// 페이지 언로드 시 Firebase 데이터 전송 중지
window.addEventListener('beforeunload', () => {
    stopFirebaseDataTransmission();
});

// 사용자 이름 업데이트 함수 (강화된 버전 — runBluetoothIndividualScreenInit 및 Firebase 콜백에서 사용, 전역에 정의)
function updateUserName(data) {
    const nameEl = __indivEl('bluetooth-dashboard-user-name');
    if (!nameEl) {
        console.warn('[BluetoothIndividual] bluetooth-dashboard-user-name 요소를 찾을 수 없습니다.');
        return;
    }
    let userName = null;
    if (data && data.userName) {
        userName = String(data.userName).trim();
    } else if (currentUserInfo && currentUserInfo.userName) {
        userName = String(currentUserInfo.userName).trim();
    } else if (window.currentUser && window.currentUser.name) {
        userName = String(window.currentUser.name).trim();
    } else {
        try {
            const storedUser = localStorage.getItem('currentUser');
            if (storedUser) {
                const userData = JSON.parse(storedUser);
                if (userData && userData.name) {
                    userName = String(userData.name).trim();
                    if (!window.currentUser) window.currentUser = userData;
                }
            }
        } catch (e) {}
    }
    if (userName && userName !== 'null' && userName !== 'undefined') {
        nameEl.textContent = userName;
    } else {
        nameEl.textContent = '사용자';
        setTimeout(() => loadUserInfoAndUpdateName(), 500);
    }
}

// 사용자 정보를 로드하고 이름을 업데이트 (runBluetoothIndividualScreenInit 등에서 호출, 전역에 정의)
async function loadUserInfoAndUpdateName() {
    const nameEl = __indivEl('bluetooth-dashboard-user-name');
    if (!nameEl) return;
    let userName = null;
    try {
        const storedUser = localStorage.getItem('currentUser');
        if (storedUser) {
            const userData = JSON.parse(storedUser);
            if (userData && userData.name) {
                userName = String(userData.name).trim();
                if (!window.currentUser) window.currentUser = userData;
            }
        }
    } catch (e) {}
    if (!userName && window.currentUser && window.currentUser.name) {
        userName = String(window.currentUser.name).trim();
    }
    if (!userName && currentUserIdForSession) {
        try {
            if (window.firestore && window.firestore.collection) {
                const userDoc = await window.firestore.collection('users').doc(currentUserIdForSession).get();
                if (userDoc.exists) {
                    const userData = userDoc.data() || {};
                    if (userData && userData.name) {
                        userName = String(userData.name).trim();
                        window.currentUser = userData;
                        localStorage.setItem('currentUser', JSON.stringify(userData));
                    }
                }
            }
        } catch (error) {}
        if (!userName && db) {
            try {
                const userData = await __indivGet(`users/${currentUserIdForSession}`);
                if (userData && userData.name) {
                    userName = String(userData.name).trim();
                    if (!window.currentUser) window.currentUser = userData;
                    localStorage.setItem('currentUser', JSON.stringify(userData));
                }
            } catch (error) {}
        }
    }
    if (userName && userName !== 'null' && userName !== 'undefined') {
        nameEl.textContent = userName;
    } else {
        nameEl.textContent = '사용자';
    }
}

// 사용자 이름 및 기타 메타데이터는 Firebase에서 한 번만 읽기 (통합 모드: 화면 표시 시 attachBluetoothIndividualFirebaseListeners 호출)
let userDataLoaded = false;

// [비용절감] RTDB .on() 리스너 참조 저장소 — 화면 이탈 시 .off() 호출로 누수 방지
if (!window.__btIndivFirebaseRefs) window.__btIndivFirebaseRefs = [];

/* ==========================================================================================
 * 2026-10-10: 그룹 훈련 Player RTDB 전송 계층 — SDK(웹소켓 + compat Auth)가 일부 휴대폰(WebView)에서
 * 응답 없이 멈춰 Coach가 보낸 워크아웃·진행 상태를 받지 못하던 문제의 근본 대응.
 *  - 구독: SDK on('value') 우선, 5초 내 첫 값이 없으면 RTDB REST 스트리밍(EventSource, v9 ID 토큰)으로 자동 전환.
 *    두 경로에서 같은 값이 와도 JSON 비교로 한 번만 처리.
 *  - 단건 조회: REST 우선(8초) → SDK 폴백. 쓰기(라이브 데이터): SDK 연결 시 SDK, 아니면 REST PATCH.
 * ========================================================================================== */
var __indivRtdbConnected = false;
try {
    db.ref('.info/connected').on('value', function (s) { __indivRtdbConnected = !!(s && s.val()); });
} catch (e) {}
function __indivRtdbBase() {
    try {
        var u = window.firebase && firebase.apps && firebase.apps.length && firebase.app().options.databaseURL;
        if (u) return String(u).replace(/\/+$/, '');
    } catch (e) {}
    return 'https://stelvio-ai-default-rtdb.firebaseio.com';
}
function __indivIdToken() {
    var u = (window.authV9 && window.authV9.currentUser) || (window.firebase && firebase.auth && firebase.auth().currentUser) || null;
    if (!u || typeof u.getIdToken !== 'function') return Promise.reject(new Error('NO_AUTH'));
    return u.getIdToken();
}
function __indivRestUrl(path, token) {
    return __indivRtdbBase() + '/' + String(path).replace(/^\/+|\/+$/g, '') + '.json?auth=' + encodeURIComponent(token);
}
async function __indivRest(method, path, body, ms) {
    var token = await __indivIdToken();
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 8000);
    try {
        var res = await fetch(__indivRestUrl(path, token), {
            method: method, cache: 'no-store',
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: ctrl ? ctrl.signal : undefined
        });
        if (!res.ok) throw new Error('RTDB REST HTTP ' + res.status);
        var txt = await res.text();
        return txt ? JSON.parse(txt) : null;
    } finally { clearTimeout(t); }
}
/** 단건 조회: REST 우선 → SDK(10초 제한) 폴백. 반환은 값(val) */
async function __indivGet(path) {
    try { return await __indivRest('GET', path, undefined, 8000); }
    catch (eRest) {
        console.warn('[BluetoothIndividual] REST 조회 실패 → SDK 폴백:', path, eRest && eRest.message);
        return await Promise.race([
            db.ref(path).once('value').then(function (s) { return s.val(); }),
            new Promise(function (_, rej) { setTimeout(function () { rej(new Error('RTDB_TIMEOUT ' + path)); }, 10000); })
        ]);
    }
}
/** once('value', cb) 대체 — cb(snapshotLike) */
function __indivOnce(path, cb) {
    __indivGet(path).then(function (v) { cb({ val: function () { return v; } }); })
        .catch(function (e) { console.warn('[BluetoothIndividual] 조회 실패:', path, e && e.message); });
}
function __indivSetAtPath(root, relPath, data, merge) {
    var parts = String(relPath || '/').split('/').filter(Boolean);
    if (!parts.length) {
        if (merge && data && typeof data === 'object' && root && typeof root === 'object' && !Array.isArray(root)) {
            var m = Object.assign({}, root);
            Object.keys(data).forEach(function (k) { if (data[k] === null) delete m[k]; else m[k] = data[k]; });
            return m;
        }
        return merge ? Object.assign({}, root || {}, data || {}) : data;
    }
    var base = (root && typeof root === 'object') ? (Array.isArray(root) ? root.slice() : Object.assign({}, root)) : {};
    var head = parts[0];
    var rest = '/' + parts.slice(1).join('/');
    var child = __indivSetAtPath(base[head], rest, data, merge);
    if (child === null || child === undefined) delete base[head]; else base[head] = child;
    return base;
}
/** RTDB REST 스트리밍(EventSource). 토큰 만료·오류 시 새 토큰으로 재연결. */
function __indivStream(path, onValue) {
    var es = null, closed = false, value = null, retryTimer = null;
    function scheduleReopen(ms) { if (closed) return; clearTimeout(retryTimer); retryTimer = setTimeout(open, ms); }
    function open() {
        if (closed) return;
        if (typeof EventSource === 'undefined') { console.warn('[BluetoothIndividual] EventSource 미지원'); return; }
        __indivIdToken().then(function (token) {
            if (closed) return;
            try { if (es) es.close(); } catch (e) {}
            es = new EventSource(__indivRestUrl(path, token));
            es.addEventListener('put', function (e) {
                try { var m = JSON.parse(e.data); value = __indivSetAtPath(value, m.path, m.data, false); onValue(value); } catch (err) {}
            });
            es.addEventListener('patch', function (e) {
                try { var m = JSON.parse(e.data); value = __indivSetAtPath(value, m.path, m.data, true); onValue(value); } catch (err) {}
            });
            es.addEventListener('auth_revoked', function () { scheduleReopen(500); });
            es.addEventListener('cancel', function () { scheduleReopen(5000); });
            es.onerror = function () {
                // 연결 끊김: 토큰 만료(1시간) 가능성까지 고려해 새 토큰으로 재연결
                try { es.close(); } catch (e2) {}
                scheduleReopen(3000);
            };
        }).catch(function () { scheduleReopen(5000); });
    }
    open();
    return { off: function () { closed = true; clearTimeout(retryTimer); try { if (es) es.close(); } catch (e) {} } };
}
/** on('value', handler) 대체 — SDK 우선, 5초 내 무응답이면 REST 스트림 병행. handler(snapshotLike) */
function __indivWatch(path, handler) {
    var last; // JSON 문자열(중복 전달 방지)
    var lastVal;
    function run(v) {
        try { handler({ val: function () { return v === undefined ? null : v; } }); } catch (err) { console.error('[BluetoothIndividual] 구독 처리 오류:', path, err); }
    }
    function deliver(v) {
        var key;
        try { key = JSON.stringify(v === undefined ? null : v); } catch (e) { key = String(Math.random()); }
        if (key === last) return;
        last = key;
        lastVal = v;
        run(v);
    }
    // 재입장 시 구독이 유지되고 있으면 마지막 값을 화면에 다시 적용(워크아웃 그래프·목표 파워 등 재표시)
    if (!window.__btIndivWatchers) window.__btIndivWatchers = [];
    window.__btIndivWatchers.push({
        path: path,
        replay: function () { if (last !== undefined) run(lastVal); },
        // 2026-12-08: SDK 소켓이 조용히 멈췄을 때 REST 로 한 번 다시 읽어 최신 값을 반영(카운트다운 멈춤 복구용)
        refetch: function () { return __indivRest('GET', path, undefined, 5000).then(deliver).catch(function () {}); }
    });
    var ref = db.ref(path);
    window.__btIndivFirebaseRefs.push(ref);
    ref.on('value', function (snap) { deliver(snap.val()); }, function (err) { console.warn('[BluetoothIndividual] SDK 구독 오류:', path, err && err.message); });
    var fallbackTimer = setTimeout(function () {
        if (last !== undefined) return; // SDK가 이미 값을 전달함
        console.warn('[BluetoothIndividual] SDK 구독 무응답 → REST 스트림 전환:', path);
        window.__btIndivFirebaseRefs.push(__indivStream(path, deliver));
    }, 5000);
    window.__btIndivFirebaseRefs.push({ off: function () { clearTimeout(fallbackTimer); } });
}
/** update() 대체 — SDK 연결 상태면 SDK, 아니면 REST PATCH(동시 요청 1건 제한)
 * 2026-11-05: SDK 쓰기는 서버 응답이 6초 안에 없으면(반쯤 끊긴 소켓·WebView 멈춤) 실패로 보고 REST PATCH 로 즉시 재전송하고,
 * 60초 동안은 SDK 를 건너뛰고 REST 로만 보낸다. (예전엔 .info/connected 가 true 인 채로 SDK 쓰기가 조용히 멈추면 Coach 에 0 으로 보였다)
 */
var __indivPatchInFlight = {};
var __indivSdkBadUntil = 0;
function __indivRestPatchGuarded(path, data) {
    if (__indivPatchInFlight[path]) return Promise.resolve();
    __indivPatchInFlight[path] = true;
    return __indivRest('PATCH', path, data, 8000).finally(function () { __indivPatchInFlight[path] = false; });
}
function __indivUpdate(path, data) {
    if (__indivRtdbConnected && Date.now() > __indivSdkBadUntil) {
        var timedOut = false;
        var sdkP = db.ref(path).update(data);
        var guard = new Promise(function (_, rej) { setTimeout(function () { timedOut = true; rej(new Error('SDK_WRITE_TIMEOUT')); }, 6000); });
        return Promise.race([sdkP, guard]).then(function (v) { window.__indivLastWriteOkAt = Date.now(); return v; }).catch(function (err) {
            if (timedOut) {
                __indivSdkBadUntil = Date.now() + 60000;
                console.warn('[BluetoothIndividual] SDK 쓰기 무응답 → 60초간 REST 전송으로 전환:', path);
            }
            return __indivRestPatchGuarded(path, data).then(function (v) { window.__indivLastWriteOkAt = Date.now(); return v; });
        });
    }
    return __indivRestPatchGuarded(path, data).then(function (v) { window.__indivLastWriteOkAt = Date.now(); return v; });
}

/**
 * 2026-11-05: Coach 로 보내는 전송 타이머(TrainingTimer rAF)가 죽어 있으면 되살린다.
 * 원인: 통합 화면 재입장 시 initializeBluetoothDashboard()(= startFirebaseDataTransmission)를 다시 부르지 않았고,
 *      TrainingTimer 는 화면이 숨겨지면 스스로 영구 정지하므로 참가자 화면엔 센서값이 보여도 Coach 로는 아무것도 전송되지 않았다.
 */
function __indivEnsureSender(reason) {
    try {
        if (!window.SESSION_ID && !(typeof SESSION_ID !== 'undefined' && SESSION_ID)) return;
        if (!myTrackId) return;
        if (__indivIdPrefix) {
            var scr = document.getElementById('bluetoothIndividualScreen');
            var vis = scr && (scr.classList.contains('active') || window.getComputedStyle(scr).display !== 'none');
            if (!vis) return;
        }
        var running = (typeof TrainingTimer !== 'undefined' && TrainingTimer.isRunning)
            ? !!TrainingTimer.isRunning('bluetoothIndividual') : !!firebaseDataUpdateInterval;
        if (!running) {
            console.warn('[BluetoothIndividual] 전송 타이머 정지 감지 → 재시작 (' + (reason || '') + ')');
            fbLastSentAt = 0; // 즉시 1회 전송
            startFirebaseDataTransmission();
            if (typeof updateFirebaseDevices === 'function') updateFirebaseDevices();
        } else if (reason === 'resume') {
            fbLastSentAt = 0; // 복귀 직후 즉시 한 번 보내 Coach 화면 갱신
        }
    } catch (e) { console.warn('[BluetoothIndividual] __indivEnsureSender 오류:', e); }
}
if (!window.__indivSenderWatchdogInstalled) {
    window.__indivSenderWatchdogInstalled = true;
    setInterval(function () { if (!document.hidden) __indivEnsureSender('watchdog'); }, 3000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) __indivEnsureSender('resume'); });
    window.addEventListener('pageshow', function () { __indivEnsureSender('resume'); });
    window.addEventListener('online', function () { __indivSdkBadUntil = 0; __indivEnsureSender('resume'); });
}

/**
 * [비용절감] 등록된 모든 RTDB 실시간 리스너를 해제합니다.
 * 화면 이탈(뒤로가기, 탭 전환) 시 반드시 호출해야 합니다.
 */
function detachBluetoothIndividualFirebaseListeners() {
    if (Array.isArray(window.__btIndivFirebaseRefs)) {
        window.__btIndivFirebaseRefs.forEach(function(ref) {
            try { ref.off(); } catch(e) { /* ignore */ }
        });
        window.__btIndivFirebaseRefs = [];
    }
    window.__btIndivWatchers = [];
    window.__bluetoothIndividualFirebaseListenersAttached = false;
    console.log('[BluetoothIndividual] RTDB 리스너 모두 해제 완료');
}
window.detachBluetoothIndividualFirebaseListeners = detachBluetoothIndividualFirebaseListeners;

function attachBluetoothIndividualFirebaseListeners() {
    if (window.__bluetoothIndividualFirebaseListenersAttached) return;
    window.__bluetoothIndividualFirebaseListenersAttached = true;
    window.__btIndivAttachedKey = String(window.SESSION_ID || '') + '|' + String(myTrackId || '');
    var sessionId = (typeof window !== 'undefined' && window.SESSION_ID)
        || (typeof localStorage !== 'undefined' && localStorage.getItem('currentTrainingRoomId'))
        || (typeof SESSION_ID !== 'undefined' ? SESSION_ID : '');
    sessionId = sessionId ? String(sessionId) : '';
    if (!sessionId) {
        console.warn('[BluetoothIndividual] Firebase 리스너: SESSION_ID가 없어 리스너를 설정하지 않습니다.');
        return;
    }
    __indivOnce(`sessions/${sessionId}/users/${myTrackId}`, (snapshot) => {
    const data = snapshot.val();
    
    if (data && !userDataLoaded) {
        userDataLoaded = true;
        
        // 사용자 FTP 값 업데이트
        let foundFTP = null;
        
        if (data.ftp !== undefined && data.ftp !== null && data.ftp !== '') {
            foundFTP = Number(data.ftp);
        } else if (data.FTP !== undefined && data.FTP !== null && data.FTP !== '') {
            foundFTP = Number(data.FTP);
        } else if (data.userFTP !== undefined && data.userFTP !== null && data.userFTP !== '') {
            foundFTP = Number(data.userFTP);
        } else if (data.userFtp !== undefined && data.userFtp !== null && data.userFtp !== '') {
            foundFTP = Number(data.userFtp);
        } else if (data.participant && data.participant.ftp !== undefined && data.participant.ftp !== null) {
            foundFTP = Number(data.participant.ftp);
        } else if (data.participant && data.participant.FTP !== undefined && data.participant.FTP !== null) {
            foundFTP = Number(data.participant.FTP);
        } else if (data.user && data.user.ftp !== undefined && data.user.ftp !== null) {
            foundFTP = Number(data.user.ftp);
        } else if (data.user && data.user.FTP !== undefined && data.user.FTP !== null) {
            foundFTP = Number(data.user.FTP);
        }
        
        // 2026-10-10: 트랙의 ftp는 신청 시점 복사본이라 오래될 수 있다 — 본인 트랙이면 프로필 FTP(window.currentUser)를
        // 우선 적용하고, 다르면 트랙 값도 바로잡아 Coach 계기판·다른 화면이 같은 FTP를 쓰게 한다.
        try {
            var _cuF = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null');
            var _profFtp = _cuF ? Number(_cuF.ftp) : 0;
            var _isMine = _cuF && data.userId && String(_cuF.id) === String(data.userId);
            if (_isMine && _profFtp > 0) {
                if (foundFTP !== _profFtp) {
                    console.log('[BluetoothIndividual] 트랙 FTP(' + foundFTP + ') → 프로필 FTP(' + _profFtp + ')로 보정');
                    var _sidF = (typeof window !== 'undefined' && window.SESSION_ID) || sessionId;
                    __indivUpdate(`sessions/${_sidF}/users/${myTrackId}`, { ftp: _profFtp }).catch(function () {});
                }
                foundFTP = _profFtp;
            }
        } catch (eProfFtp) {}
        
        if (foundFTP !== null && !isNaN(foundFTP) && foundFTP > 0) {
            userFTP = foundFTP;
            window.userFTP = userFTP;
            console.log('[BluetoothIndividual] FTP 값 업데이트 (Firebase):', userFTP);
            // FTP 값이 업데이트되면 속도계 눈금 및 레이블 업데이트
            setTimeout(() => {
                if (typeof updateGaugeTicksAndLabels === 'function') {
                    updateGaugeTicksAndLabels();
                    console.log('[BluetoothIndividual] 속도계 눈금 및 레이블 업데이트 완료 (FTP:', userFTP, ')');
                } else {
                    console.warn('[BluetoothIndividual] updateGaugeTicksAndLabels 함수를 찾을 수 없습니다.');
                }
            }, 100);
        }
        
        // targetPower 값 확인
        if (data.targetPower !== undefined && data.targetPower !== null && data.targetPower !== '') {
            const targetPowerValue = Number(data.targetPower);
            if (!isNaN(targetPowerValue) && targetPowerValue >= 0) {
                firebaseTargetPower = targetPowerValue;
            }
        } else if (data.target_power !== undefined && data.target_power !== null && data.target_power !== '') {
            const targetPowerValue = Number(data.target_power);
            if (!isNaN(targetPowerValue) && targetPowerValue >= 0) {
                firebaseTargetPower = targetPowerValue;
            }
        } else if (data.segmentTargetPowerW !== undefined && data.segmentTargetPowerW !== null && data.segmentTargetPowerW !== '') {
            const targetPowerValue = Number(data.segmentTargetPowerW);
            if (!isNaN(targetPowerValue) && targetPowerValue >= 0) {
                firebaseTargetPower = targetPowerValue;
            }
        }
        
        // 사용자 ID 저장
        if (data.userId) {
            currentUserIdForSession = String(data.userId);
            currentUserInfo.userId = String(data.userId);
        }
        
        // 사용자 이름 저장
        if (data.userName) {
            currentUserInfo.userName = String(data.userName);
            // window.currentUser도 업데이트 (없으면 생성)
            if (!window.currentUser) {
                window.currentUser = {};
            }
            window.currentUser.name = String(data.userName);
            // localStorage에도 저장
            try {
                const storedUser = localStorage.getItem('currentUser');
                if (storedUser) {
                    const userData = JSON.parse(storedUser);
                    userData.name = String(data.userName);
                    localStorage.setItem('currentUser', JSON.stringify(userData));
                } else {
                    localStorage.setItem('currentUser', JSON.stringify({ name: String(data.userName) }));
                }
            } catch (e) {
                console.warn('[BluetoothIndividual] localStorage 저장 실패:', e);
            }
        }
        
        // 사용자 FTP 저장
        if (foundFTP !== null && !isNaN(foundFTP) && foundFTP > 0) {
            currentUserInfo.ftp = foundFTP;
        }
        
        // 사용자 체중 저장
        if (data.weight !== undefined && data.weight !== null && data.weight !== '') {
            currentUserInfo.weight = Number(data.weight);
        }
        
        // 사용자 이름 업데이트 (강화된 함수 사용)
        updateUserName(data);
        
        // TARGET 파워 업데이트
        updateTargetPower();
    }
});

// Firebase에서 사용자 정보 실시간 업데이트 감지 (추가 보강)
// sessions/{sessionId}/users/{myTrackId}의 변경사항을 실시간으로 감지
// [비용절감] ref 저장 → detachBluetoothIndividualFirebaseListeners()로 일괄 해제 가능
__indivWatch(`sessions/${sessionId}/users/${myTrackId}`, (snapshot) => {
    const data = snapshot.val();
    if (data && data.userName) {
        // 사용자 이름이 업데이트되면 즉시 반영
        const userName = String(data.userName).trim();
        if (userName && userName !== 'null' && userName !== 'undefined') {
            currentUserInfo.userName = userName;
            if (!window.currentUser) {
                window.currentUser = {};
            }
            window.currentUser.name = userName;
            
            // UI 업데이트
            const nameEl = __indivEl('bluetooth-dashboard-user-name');
            if (nameEl) {
                nameEl.textContent = userName || '사용자';
                console.log('[BluetoothIndividual] ✅ 사용자 이름 실시간 업데이트:', userName);
            }
        }
    }
});

// 3. 훈련 상태 구독 (타이머, 세그먼트 정보) — firebaseStatus, currentSegmentIndex 등은 스크립트 상단에 선언됨
window.currentTrainingState = 'idle'; // 전역 훈련 상태 (마스코트 애니메이션용)

/**
 * Workout ID를 가져오는 헬퍼 함수 (비동기)
 * @returns {Promise<string|null>} workoutId 또는 null
 */
async function getWorkoutId() {
    // 1순위: window.currentWorkout.id (가장 빠름)
    if (window.currentWorkout?.id) {
        return window.currentWorkout.id;
    }
    
    // 2순위: lastWorkoutId (로컬 변수)
    if (lastWorkoutId) {
        return lastWorkoutId;
    }
    
    // 3순위: Firebase에서 직접 가져오기
    try {
        const sid = (typeof window !== 'undefined' && window.SESSION_ID)
            || (typeof localStorage !== 'undefined' && localStorage.getItem('currentTrainingRoomId'))
            || (typeof SESSION_ID !== 'undefined' ? SESSION_ID : '');
        const workoutId = await __indivGet(`sessions/${sid}/workoutId`);
        if (workoutId) {
            // 가져온 값 저장
            if (!window.currentWorkout) {
                window.currentWorkout = {};
            }
            window.currentWorkout.id = workoutId;
            lastWorkoutId = workoutId;
            return workoutId;
        }
    } catch (error) {
        console.error('[getWorkoutId] Firebase에서 workoutId 가져오기 실패:', error);
    }
    
    return null;
}

/**
 * Workout ID를 동기적으로 가져오는 함수 (이미 로드된 경우)
 * @returns {string|null} workoutId 또는 null
 */
function getWorkoutIdSync() {
    // 1순위: window.currentWorkout.id
    if (window.currentWorkout?.id) {
        return window.currentWorkout.id;
    }
    
    // 2순위: lastWorkoutId
    if (lastWorkoutId) {
        return lastWorkoutId;
    }
    
    return null;
}

// 전역으로 노출 (다른 스크립트에서도 사용 가능)
window.getWorkoutId = getWorkoutId;
window.getWorkoutIdSync = getWorkoutIdSync;

// [비용절감] ref 저장 → detachBluetoothIndividualFirebaseListeners()로 일괄 해제 가능
__indivWatch(`sessions/${sessionId}/status`, (snapshot) => {
    const status = snapshot.val();
    if (status) {
        // Firebase status 저장 (updateTargetPower에서 사용)
        firebaseStatus = status;
        
        // 훈련 상태 변화 감지 및 세션 관리
        const currentState = status.state || 'idle';
        const previousState = window.currentTrainingState;
        window.currentTrainingState = currentState; // 전역 변수에 저장
        
        // 화면 잠금 방지 제어 (훈련 진행 중·시작 카운트다운에 활성화, 모바일 개인훈련 대시보드와 동일)
        if (typeof window.wakeLockControl !== 'undefined') {
            var shouldActivate = (currentState === 'running' || currentState === 'countdown');
            var wasActive = (previousState === 'running' || previousState === 'countdown');
            if (shouldActivate && !wasActive) {
                // 훈련 시작 또는 시작 카운트다운: 화면 잠금 방지 활성화
                console.log('[Bluetooth 개인 훈련] 훈련 시작/카운트다운 - 화면 꺼짐 방지 활성화');
                window.wakeLockControl.request();
            } else if (!shouldActivate && wasActive) {
                // 훈련 종료/일시정지: 화면 잠금 방지 해제
                console.log('[Bluetooth 개인 훈련] 훈련 종료/일시정지 - 화면 꺼짐 방지 해제');
                window.wakeLockControl.release();
            }
        }
        
        // 훈련 시작 감지 (idle/paused -> running)
        if (previousTrainingState !== 'running' && currentState === 'running') {
            // 워크아웃 ID 가져오기 (Firebase에서 또는 window.currentWorkout에서)
            __indivOnce(`sessions/${sessionId}/workoutId`, (workoutIdSnapshot) => {
                const workoutId = workoutIdSnapshot.val();
                if (workoutId) {
                    if (!window.currentWorkout) {
                        window.currentWorkout = {};
                    }
                    window.currentWorkout.id = workoutId;
                    lastWorkoutId = workoutId;
                }
                
                // 세션 시작 (사용자 ID는 이미 currentUserIdForSession에 저장됨)
                if (window.trainingResults && typeof window.trainingResults.startSession === 'function' && currentUserIdForSession) {
                    window.trainingResults.startSession(currentUserIdForSession);
                    console.log('[BluetoothIndividual] 훈련 세션 시작:', { userId: currentUserIdForSession, workoutId: lastWorkoutId || window.currentWorkout?.id });
                } else if (!currentUserIdForSession) {
                    console.warn('[BluetoothIndividual] 사용자 ID가 없어 세션을 시작할 수 없습니다.');
                }
            });
        }
        
        // 훈련 종료 감지 (running -> finished/stopped/idle 또는 모든 세그먼트 완료)
        if (previousTrainingState === 'running' && (currentState === 'finished' || currentState === 'stopped' || currentState === 'idle')) {
            // ★ 블루투스 개인훈련 대시보드 전용: 3초 평균 파워 버퍼 초기화
            bluetoothIndividualPowerBuffer = [];
            console.log('[BluetoothIndividual] 훈련 종료 - 3초 평균 파워 버퍼 초기화');
            // 또는 모든 세그먼트가 완료되었는지 확인
            const totalSegments = window.currentWorkout?.segments?.length || 0;
            const lastSegmentIndex = totalSegments > 0 ? totalSegments - 1 : -1;
            const isAllSegmentsComplete = (status.segmentIndex !== undefined && status.segmentIndex >= lastSegmentIndex) || currentState === 'finished';
            
            if (isAllSegmentsComplete || currentState === 'finished' || currentState === 'stopped') {
                // elapsedTime을 전역 변수에 저장 (저장 시 사용)
                if (status.elapsedTime !== undefined && status.elapsedTime !== null) {
                    window.lastElapsedTime = status.elapsedTime;
                    console.log('[BluetoothIndividual] 훈련 종료 시 elapsedTime 저장:', window.lastElapsedTime);
                }
                
                // 모바일 대시보드와 동일한 훈련 결과 저장 로직 적용 (Bluetooth 개인 훈련 대시보드 전용, 독립적 구동)
                // Android 등에서 탭 백그라운드 시 저장 미완료 방지: 저장 완료까지 await 후 결과 모달 표시
                __indivStopTrainingMetrics();
                (async function bluetoothSaveAndShowResult() {
                    showBluetoothTrainingResultModalSaving();
                    const beforeAccPoints = window.currentUser?.acc_points || 0;
                    const beforeRemPoints = window.currentUser?.rem_points || 0;
                    window.beforeTrainingPoints = {
                        acc_points: beforeAccPoints,
                        rem_points: beforeRemPoints
                    };
                    console.log('[BluetoothIndividual] 0️⃣ 훈련 전 포인트 저장:', window.beforeTrainingPoints);
                    try {
                        if (window.trainingResults && typeof window.trainingResults.endSession === 'function') {
                            window.trainingResults.endSession();
                        }
                        const extra = {
                            workoutId: window.currentWorkout?.id || '',
                            workoutName: window.currentWorkout?.title || window.currentWorkout?.name || '',
                            elapsedTime: status?.elapsedTime !== undefined ? status.elapsedTime : (window.lastElapsedTime || 0),
                            completionType: 'normal',
                            appVersion: '1.0.0',
                            timestamp: new Date().toISOString(),
                            source: 'bluetooth_individual_dashboard'
                        };
                        console.log('[BluetoothIndividual] 🚀 결과 저장 시작 (저장 완료까지 대기)');
                        var saveResult = (window.trainingResults && typeof window.trainingResults.saveTrainingResult === 'function')
                            ? await window.trainingResults.saveTrainingResult(extra)
                            : { success: false, error: 'trainingResults not initialized' };
                        console.log('[BluetoothIndividual] ✅ 저장 결과:', saveResult);
                        if (saveResult?.source === 'local' && typeof showToast === "function") {
                            showToast("훈련 결과가 기기에 저장되었습니다 (서버 연결 불가)", "warning");
                        } else if (saveResult?.source === 'gas' && typeof showToast === "function") {
                            showToast("훈련 결과가 서버에 저장되었습니다");
                        } else if (saveResult?.success && window.lastMileageUpdate?.success) {
                            console.log('[BluetoothIndividual] ✅ 포인트 적립 완료:', window.lastMileageUpdate);
                        }
                        await (window.trainingResults?.initializeResultScreen?.() || Promise.resolve());
                    } catch (e) {
                        console.error('[BluetoothIndividual] ❌ 저장 중 오류:', e);
                    }
                    showBluetoothTrainingResultModal(status);
                })();
            }
        }
        
        previousTrainingState = currentState;
        
        try { if (window.StelvioLiveClock) { (window.__indivClock = window.__indivClock || new window.StelvioLiveClock()).feed(status); } } catch (eClk) {}
        updateTimer(status);
        
        // 세그먼트 정보 표시
        const previousSegmentIndex = currentSegmentIndex;
        // 훈련 상태가 'running'이 아닐 때는 세그먼트 인덱스를 -1로 설정 (첫 로딩 시 마지막 세그먼트 표시 방지)
        if (currentState === 'running') {
            currentSegmentIndex = status.segmentIndex !== undefined ? status.segmentIndex : -1;
        } else {
            // 훈련이 진행 중이 아니면 세그먼트 인덱스 초기화
            currentSegmentIndex = -1;
        }
        
        // 세그먼트가 변경되면 세그먼트 파워 히스토리 초기화 및 로컬 시간 추적 초기화
        if (previousSegmentIndex !== currentSegmentIndex && currentSegmentIndex >= 0 && currentState === 'running') {
            segmentPowerHistory = [];
            currentSegmentStartTime = Date.now();
            // Bluetooth 개인훈련 대시보드 전용 세그먼트 시간 추적 초기화
            bluetoothIndividualSegmentStartTime = Date.now();
            bluetoothIndividualSegmentElapsedTime = 0;
            console.log(`[BluetoothIndividual] 세그먼트 변경: ${previousSegmentIndex} → ${currentSegmentIndex}, 파워 히스토리 및 시간 추적 초기화`);
            
            // 세그먼트 변경 시 속도계 목표값 및 세그먼트 정보 업데이트 (Bluetooth 개인훈련 대시보드 전용)
            updateSpeedometerTargetForSegment(currentSegmentIndex);
            // 세그먼트 정보는 약간의 지연 후 업데이트 (세그먼트 데이터가 완전히 로드된 후)
            setTimeout(() => {
                updateSpeedometerSegmentInfo();
            }, 100);
        }
        
        // 훈련 시작 시 로컬 시간 추적 초기화 및 속도계 목표값 업데이트
        if (previousTrainingState !== 'running' && currentState === 'running') {
            bluetoothIndividualTrainingStartTime = Date.now();
            bluetoothIndividualTotalElapsedTime = 0;
            if (typeof startFirebaseDataTransmission === 'function') startFirebaseDataTransmission();
            window._indivDistanceKm = 0;
            __indivStartTrainingMetrics();
            if (currentSegmentIndex >= 0) {
                bluetoothIndividualSegmentStartTime = Date.now();
                bluetoothIndividualSegmentElapsedTime = 0;
                // 훈련 시작 시 첫 세그먼트의 속도계 목표값 및 세그먼트 정보 업데이트
                updateSpeedometerTargetForSegment(currentSegmentIndex);
                setTimeout(() => {
                    updateSpeedometerSegmentInfo();
                }, 100);
            }
            console.log('[BluetoothIndividual] 훈련 시작 - 로컬 시간 추적 초기화');
            
            // 훈련 시작 시 세그먼트 그래프 업데이트하여 펄스 애니메이션 시작
            if (window.currentWorkout && window.currentWorkout.segments) {
                setTimeout(() => {
                    updateSegmentGraph(window.currentWorkout.segments, currentSegmentIndex);
                }, 200);
            }
        }
        
        // 훈련 종료 시 로컬 시간 추적 정리
        if (previousTrainingState === 'running' && (currentState === 'idle' || currentState === 'finished' || currentState === 'stopped')) {
            bluetoothIndividualTrainingStartTime = null;
            bluetoothIndividualSegmentStartTime = null;
            bluetoothIndividualTotalElapsedTime = 0;
            bluetoothIndividualSegmentElapsedTime = 0;
            // ★ 블루투스 개인훈련 대시보드 전용: 3초 평균 파워 버퍼 초기화
            bluetoothIndividualPowerBuffer = [];
            console.log('[BluetoothIndividual] 훈련 종료 - 3초 평균 파워 버퍼 초기화');
            console.log('[BluetoothIndividual] 훈련 종료 - 로컬 시간 추적 정리');
            
            // 훈련 종료 시 펄스 애니메이션 중지
            if (mascotAnimationInterval) {
                clearInterval(mascotAnimationInterval);
                mascotAnimationInterval = null;
                console.log('[BluetoothIndividual] 훈련 종료 - 펄스 애니메이션 중지');
            }
        }
        
        // 세그먼트 인덱스가 변경되었지만 이전에 감지하지 못한 경우 처리
        if (currentSegmentIndex >= 0 && !bluetoothIndividualSegmentStartTime && currentState === 'running') {
            bluetoothIndividualSegmentStartTime = Date.now();
            bluetoothIndividualSegmentElapsedTime = 0;
            // 늦은 감지 시에도 속도계 목표값 및 세그먼트 정보 업데이트
            updateSpeedometerTargetForSegment(currentSegmentIndex);
            updateSpeedometerSegmentInfo();
            console.log('[BluetoothIndividual] 세그먼트 시간 추적 초기화 (늦은 감지)');
        }
        
        // 세그먼트 정보 업데이트 (Bluetooth 개인훈련 대시보드 전용)
        updateSpeedometerSegmentInfo();
        
        // 모든 세그먼트 완료 여부 확인 (Bluetooth 개인훈련 대시보드 전용)
        const isAllSegmentsComplete = checkAllSegmentsComplete(status, currentState, currentSegmentIndex);
        
        // 모든 세그먼트가 완료되었으면 더 이상 동작하지 않도록 처리
        if (isAllSegmentsComplete) {
            console.log('[BluetoothIndividual] 모든 세그먼트 완료 - 업데이트 중지');
            // 완료 상태 표시
            const segmentInfoEl = __indivEl('segment-info');
            if (segmentInfoEl) {
                segmentInfoEl.textContent = '훈련 완료';
                segmentInfoEl.setAttribute('fill', '#fff'); // 흰색
                segmentInfoEl.setAttribute('font-size', __indivIdPrefix ? '9' : '5.4'); // 통합: 1/3 축소
            }
            // 경과시간은 마지막 값 유지, 카운트다운은 00:00으로 표시
            const lapTimeEl = __indivEl('ui-lap-time');
            if (lapTimeEl) {
                lapTimeEl.textContent = '00:00';
                lapTimeEl.setAttribute('fill', '#00d4aa');
            }
            // 카운트다운 오버레이 숨김
            if (indivSegmentCountdownActive || startCountdownActive) {
                __indivEndStartCountdown();
            }
            // 더 이상 업데이트하지 않음 (return으로 함수 종료)
            return;
        }
        
        // 랩타임 카운트다운 업데이트
        updateLapTime(status);
        
        // 현재 세그먼트 정보 확인 및 로그 출력 (디버깅용)
        if (status.state === 'running') {
            logCurrentSegmentInfo();
        }
        
        // 속도계 하단 세그먼트 정보 및 진행률 업데이트 (Bluetooth 개인훈련 대시보드 전용)
        updateSpeedometerSegmentInfo();
        
        // TARGET 파워 업데이트 (세그먼트 변경 시)
        updateTargetPower();
        
        // 세그먼트 그래프 업데이트
        if (window.currentWorkout && window.currentWorkout.segments) {
            updateSegmentGraph(window.currentWorkout.segments, currentSegmentIndex);
        }
    }
});

// 4. 워크아웃 정보 구독 (세그먼트 그래프 표시용)
// [비용절감] ref 저장 → detachBluetoothIndividualFirebaseListeners()로 일괄 해제 가능
__indivWatch(`sessions/${sessionId}/workoutPlan`, (snapshot) => {
    const segments = snapshot.val();
    if (segments && Array.isArray(segments) && segments.length > 0) {
        // 워크아웃 객체 생성
        if (!window.currentWorkout) {
            window.currentWorkout = {};
        }
        window.currentWorkout.segments = segments;
        
        // 워크아웃 ID 가져오기 (Firebase에서 확인)
        // workoutPlan이 업데이트될 때 workoutId도 함께 확인하여 저장
        // 헬퍼 함수를 사용하여 workoutId 가져오기
        (async () => {
            try {
                const workoutId = await getWorkoutId();
                if (workoutId) {
                    console.log('[BluetoothIndividual] workoutPlan 업데이트 시 workoutId 확인:', workoutId);
                } else {
                    // workoutId가 없어도 경고만 출력 (나중에 로드될 수 있음)
                    console.log('[BluetoothIndividual] workoutPlan은 있지만 workoutId를 아직 찾을 수 없습니다. (나중에 로드될 수 있음)');
                }
            } catch (error) {
                console.warn('[BluetoothIndividual] workoutId 가져오기 실패:', error);
            }
        })();
        
        // 세그먼트 그래프 그리기
        updateSegmentGraph(segments, currentSegmentIndex);
        // TARGET 파워 업데이트 (워크아웃 정보 로드 시)
        updateTargetPower();
        
        // 워크아웃 로드 시 현재 세그먼트의 속도계 목표값 및 세그먼트 정보 업데이트 (Bluetooth 개인훈련 대시보드 전용)
        if (currentSegmentIndex >= 0 && currentSegmentIndex < segments.length) {
            updateSpeedometerTargetForSegment(currentSegmentIndex);
            setTimeout(() => {
                updateSpeedometerSegmentInfo();
            }, 100);
        }
    }
});
}
if (!__indivIdPrefix) attachBluetoothIndividualFirebaseListeners();

// =========================================================
// UI 업데이트 함수들
// =========================================================

// updateDashboard 함수: window.liveData에서 읽어서 대시보드 업데이트
// Bluetooth 개인훈련 대시보드 전용 (다른 화면과 독립)
function updateDashboard(data = null) {
    // Bluetooth 개인훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    // window.liveData 초기화 확인 (bluetooth.js에서 초기화하지만 안전을 위해)
    if (!window.liveData) {
        window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
        console.log('[BluetoothIndividual] window.liveData 초기화');
    }
    
    // data가 없으면 window.liveData에서 직접 읽기 (Bluetooth 디바이스 데이터)
    // data 파라미터는 Firebase에서 받은 데이터일 수 있으므로, window.liveData를 우선 사용
    if (!data) {
        data = window.liveData;
    }
    
    if (__stelvioBtIndivVerboseLog()) {
        if (!window.lastDashboardLog || (Date.now() - window.lastDashboardLog) > 5000) {
            window.lastDashboardLog = Date.now();
            const connectedDevicesInfo = {
                heartRate: window.connectedDevices?.heartRate ? (window.connectedDevices.heartRate.name || 'connected') : null,
                powerMeter: window.connectedDevices?.powerMeter ? (window.connectedDevices.powerMeter.name || 'connected') : null,
                trainer: window.connectedDevices?.trainer ? (window.connectedDevices.trainer.name || 'connected') : null
            };
            console.log('[BluetoothIndividual] updateDashboard 호출:', {
                power: window.liveData?.power,
                heartRate: window.liveData?.heartRate,
                cadence: window.liveData?.cadence,
                hasData: !!data,
                connectedDevices: connectedDevicesInfo,
                hasBluetoothJS: typeof window.connectHeartRate === 'function',
                handleHeartRateDataExists: typeof window.handleHeartRateData === 'function'
            });
        }
    }
    
    // 1. 텍스트 업데이트
    // 파워값 가져오기 (window.liveData 우선 사용, bluetooth.js에서 업데이트됨)
    const power = Number(window.liveData?.power || data?.power || data?.currentPower || data?.watts || data?.currentPowerW || 0);
    
    // ★ 블루투스 개인훈련 대시보드 전용: 3초 평균 파워값 계산 (독립적인 로직 사용)
    // app.js의 get3SecondAveragePower와 독립적으로 작동
    let powerValue = power; // 기본값은 현재 파워값
    if (typeof get3SecondAveragePowerIndividual === 'function') {
        powerValue = get3SecondAveragePowerIndividual();
    } else {
        // 함수가 없으면 현재값 사용
        powerValue = Math.round(power);
    }
    
    // 현재 파워값을 전역 변수에 저장 (바늘 애니메이션 루프에서 사용)
    currentPowerValue = powerValue;

    // W/kg 등급 상태 표시등 업데이트 (헤더 녹색 버튼 내 원형 도트)
    (function updateIndivWkgDot() {
        const dot = document.getElementById('indiv-wkg-dot');
        if (!dot || typeof window.updateWkgStatusDot !== 'function') return;
        const _wt = Number(
            currentUserInfo.weight || window.userProfile?.weightKg ||
            window.currentUser?.weightKg || window.currentUser?.weight
        ) || 0;
        const _pw = powerValue > 0
            ? powerValue
            : Number(userFTP || window.userProfile?.ftp || window.currentUser?.ftp || 0);
        const _wkg = (_wt > 0 && _pw > 0) ? (_pw / _wt) : NaN;
        window.updateWkgStatusDot(_wkg, dot);
    })();

    // SVG text 요소는 textContent 사용 (innerText보다 안정적)
    // 텍스트는 즉시 업데이트 (바늘은 애니메이션 루프에서 부드럽게 이동)
    const powerEl = __indivEl('ui-current-power');
    if (powerEl) {
        if (!window.StelvioGaugeSpring || gaugeAnimationFrameId === null) powerEl.textContent = powerValue; // 루프가 돌면 루프가 숫자를 부드럽게 그림
        powerEl.setAttribute('fill', '#fff');
    }
    
    // 현재 파워값 하단에 세그먼트 정보 및 진행률 표시 (Bluetooth 개인훈련 대시보드 전용)
    updateSpeedometerSegmentInfo();
    
    // TARGET 파워는 세그먼트 정보에서 계산
    updateTargetPower();
    
    // 목표 파워 원호 업데이트 (달성도에 따라 색상 변경)
    if (typeof updateTargetPowerArc === 'function') {
        updateTargetPowerArc();
    }
    
    // CADENCE 표시 (Bluetooth 디바이스에서 받은 값)
    // window.liveData.cadence 우선 사용 (bluetooth.js에서 직접 업데이트됨)
    const cadence = Number(window.liveData?.cadence || data?.cadence || data?.rpm || 0);
    const cadenceEl = __indivEl('ui-cadence');
    if (cadenceEl) {
        // cadence가 0이거나 유효하지 않으면 확실히 0으로 표시
        const displayCadence = (cadence > 0 && !isNaN(cadence)) ? Math.round(cadence) : 0;
        cadenceEl.textContent = displayCadence;
    }
    
    // HEART RATE 표시 (Bluetooth 디바이스에서 받은 값)
    // window.liveData.heartRate 우선 사용 (bluetooth.js에서 직접 업데이트됨)
    const hr = Number(window.liveData?.heartRate || data?.hr || data?.heartRate || data?.bpm || 0);
    const hrEl = __indivEl('ui-hr');
    if (hrEl) {
        hrEl.textContent = Math.round(hr);
        // 디버깅 로그 (심박수가 업데이트될 때마다)
        if (__stelvioBtIndivVerboseLog() && hr > 0 && (!window.lastHRLog || (Date.now() - window.lastHRLog) > 5000)) {
            window.lastHRLog = Date.now();
            console.log('[BluetoothIndividual] 심박수 업데이트:', hr, 'bpm (window.liveData.heartRate:', window.liveData?.heartRate, ')');
        }
    }
    
    // 랩파워 표시 (세그먼트 평균 파워)
    // 세그먼트가 진행됨에 따라 실시간으로 계산
    // 1순위: segmentPowerHistory를 사용하여 직접 계산 (실시간 업데이트)
    // 2순위: Firebase에서 받은 segmentPower 값 사용
    let lapPower = 0;
    
    // segmentPowerHistory를 사용하여 직접 계산 (세그먼트 진행 중 실시간 업데이트)
    if (segmentPowerHistory.length > 0) {
        const totalSegmentPower = segmentPowerHistory.reduce((sum, entry) => sum + entry.power, 0);
        lapPower = Math.round(totalSegmentPower / segmentPowerHistory.length);
    } else {
        // segmentPowerHistory가 없으면 Firebase에서 받은 값 사용
        lapPower = Number(data.segmentPower || data.avgPower || data.segmentAvgPower || data.averagePower || 0);
    }
    
    const lapPowerEl = __indivEl('ui-lap-power');
    if (lapPowerEl) {
        lapPowerEl.textContent = Math.round(lapPower);
    }
    
    // 실시간 데이터를 resultManager에 기록 (훈련 진행 중일 때만)
    if (window.trainingResults && typeof window.trainingResults.appendStreamSample === 'function') {
        // 구간 전환 시각 기록(파워 0W 구간에서도 경계가 남도록 매초 호출)
        if (typeof window.trainingResults.markSegmentStart === 'function' && currentSegmentIndex >= 0) window.trainingResults.markSegmentStart(currentSegmentIndex, new Date());
        // 파워 데이터 기록
        if (powerValue > 0) {
            window.trainingResults.appendStreamSample('power', powerValue);
        }
        // 심박수 데이터 기록
        if (hr > 0) {
            window.trainingResults.appendStreamSample('hr', hr);
        }
        // 케이던스 데이터 기록
        if (cadence > 0) {
            window.trainingResults.appendStreamSample('cadence', cadence);
        }
    }
    
    // 바늘 움직임은 startGaugeAnimationLoop에서 처리 (가민 스타일 부드러운 움직임)
}

function updateTimer(status) {
    const timerEl = __indivEl('main-timer');
    if (!timerEl) return;
    
    if (status.state === 'running') {
        // 방장이 계산해서 보내준 elapsedTime 사용 (가장 정확) — 항상 mm:ss 형식 (hh:mm:ss 금지)
        // 2026-11-19: 메시지 도착 간격(네트워크 지터)에 흔들리지 않도록 보간 시계 사용(없으면 수신값)
        const __clkSec = window.__indivClock && window.__indivClock.ready() ? window.__indivClock.elapsed() : null;
        const totalSeconds = __clkSec != null ? __clkSec : (Number(status.elapsedTime) || 0);
        timerEl.innerText = formatTimerDisplay(totalSeconds);
        timerEl.style.color = '#00d4aa'; // 실행중 색상
        
        // 경과시간을 전역 변수에 저장 (마스코트 위치 계산용)
        if (status.elapsedTime !== undefined && status.elapsedTime !== null) {
            window.lastElapsedTime = status.elapsedTime;
        }
        
        // 세그먼트 그래프 업데이트 (마스코트 위치 업데이트 및 펄스 애니메이션)
        if (window.currentWorkout && window.currentWorkout.segments) {
            const currentSegmentIndex = status.segmentIndex !== undefined ? status.segmentIndex : -1;
            updateSegmentGraph(window.currentWorkout.segments, currentSegmentIndex);
            
            // 훈련 중이면 펄스 애니메이션도 시작 (상태가 변경되었을 수 있으므로)
            if (status.state === 'running' && window.currentTrainingState === 'running') {
                // updateSegmentGraph 내부에서 이미 처리되지만, 확실히 하기 위해 약간의 지연 후 다시 확인
                setTimeout(() => {
                    if (window.currentTrainingState === 'running' && !mascotAnimationInterval) {
                        console.log('[Bluetooth 개인 훈련] 타이머 업데이트 시 펄스 애니메이션 재시작 시도');
                        updateSegmentGraph(window.currentWorkout.segments, currentSegmentIndex);
                    }
                }, 300);
            }
        }
    } else if (status.state === 'paused') {
        timerEl.style.color = '#ffaa00'; // 일시정지 색상
    } else {
        timerEl.innerText = '00:00'; // mm:ss 형식 유지
        timerEl.style.color = '#fff';
        
        // 훈련이 종료되거나 시작 전이면 마스코트를 0 위치로
        if (window.currentWorkout && window.currentWorkout.segments) {
            window.lastElapsedTime = 0;
            const currentSegmentIndex = status.segmentIndex !== undefined ? status.segmentIndex : -1;
            updateSegmentGraph(window.currentWorkout.segments, currentSegmentIndex);
        }
    }
}

// 통합 블루투스 개인훈련 전용: mm:ss 형식 (indiv-ui-lap-time, indiv-main-timer 항상 00:00 유지)
// ※ 전역 formatTime은 rollerRaceDashboard.js 등에서 hh:mm:ss로 덮어쓰므로, 이 모듈 전용 함수 사용
function formatIndivMMSS(seconds) {
    const sec = Math.max(0, Math.floor(seconds || 0));
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

// 2026-11-19: 100ms 주기로 보간 시계를 읽어 경과·랩 시간 텍스트만 갱신(값이 바뀔 때만 DOM 쓰기) — 수신 지터와 무관하게 1초씩 부드럽게
(function indivClockRenderer() {
    var lastMain = '', lastLap = '';
    setInterval(function () {
        try {
            var c = window.__indivClock, st = window.firebaseStatus;
            if (!c || !c.ready() || !st || st.state !== 'running') { lastMain = ''; lastLap = ''; return; }
            var el = __indivEl('main-timer');
            if (el) {
                var tx = formatTimerDisplay(c.elapsed());
                if (tx !== lastMain) { lastMain = tx; if (el.innerText !== tx) el.innerText = tx; }
            }
            var lapEl = __indivEl('ui-lap-time');
            var segs = window.currentWorkout && window.currentWorkout.segments;
            var se = c.segElapsed();
            var idx = st.segmentIndex !== undefined ? st.segmentIndex : currentSegmentIndex;
            var sg = segs && idx >= 0 ? segs[idx] : null;
            if (lapEl && se != null && sg) {
                var dur = Number(sg.duration_sec || sg.duration) || 0;
                if (dur > 0) {
                    var rem = Math.max(1, dur - se);
                    var lt = formatIndivMMSS(rem);
                    if (lt !== lastLap) { lastLap = lt; lapEl.textContent = lt; lapEl.setAttribute('fill', rem <= 10 ? '#ff4444' : '#00d4aa'); }
                }
            }
        } catch (e) {}
    }, 100);
})();

// 시간 포맷: 초 → "hh:mm:ss" (다른 모듈용, bluetoothIndividual 내부에서는 사용 안 함)
function formatHMS(totalSeconds) {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = Math.floor(totalSeconds % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// 통합 블루투스 개인훈련 전용: 항상 mm:ss 형식 (경과시간·랩타임 표시)
function formatTimerDisplay(totalSeconds) {
    return formatIndivMMSS(Math.floor(totalSeconds || 0));
}

// 5초 카운트다운 상태 관리
let indivSegmentCountdownActive = false;
let indivSegmentCountdownTimer = null;
let lastCountdownValue = null;
let startCountdownActive = false; // 시작 카운트다운 활성 상태
let goDisplayTime = null; // GO!! 표시 시작 시간
let startCdWatchdog = null; // 시작 카운트다운 숫자가 멈췄는지 감시
let startCdStaleValue = null; // 감시가 닫은 숫자(같은 숫자가 다시 와도 다시 띄우지 않음)

// Beep 사운드 (Web Audio)
let __indivBeepCtx = null;

// 오디오 컨텍스트 초기화 함수
async function ensureBeepContext() {
    try {
        if (!window.AudioContext && !window.webkitAudioContext) {
            console.warn('[Bluetooth 개인 훈련] Web Audio API not supported');
            return false;
        }

        if (!__indivBeepCtx) {
            __indivBeepCtx = new (window.AudioContext || window.webkitAudioContext)();
            console.log('[Bluetooth 개인 훈련] New audio context created');
        }
        
        if (__indivBeepCtx.state === "suspended") {
            await __indivBeepCtx.resume();
            console.log('[Bluetooth 개인 훈련] Audio context resumed');
        }
        
        return __indivBeepCtx.state === "running";
        
    } catch (error) {
        console.error('[Bluetooth 개인 훈련] Audio context initialization failed:', error);
        __indivBeepCtx = null;
        return false;
    }
}

// 벨소리 재생 함수
async function playBeep(freq = 880, durationMs = 120, volume = 0.2, type = "sine") {
    try {
        console.log(`[Bluetooth 개인 훈련] Beep 재생 시도: ${freq}Hz, ${durationMs}ms, ${volume} 볼륨, ${type} 타입`);
        
        const contextReady = await ensureBeepContext();
        if (!contextReady) {
            console.warn('[Bluetooth 개인 훈련] Audio context not available for beep');
            return;
        }

        const osc = __indivBeepCtx.createOscillator();
        const gain = __indivBeepCtx.createGain();
        
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.value = volume;

        osc.connect(gain);
        gain.connect(__indivBeepCtx.destination);

        const now = __indivBeepCtx.currentTime;
        
        // 볼륨 페이드 아웃 설정
        gain.gain.setValueAtTime(volume, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);

        // 오실레이터 시작 및 정지
        osc.start(now);
        osc.stop(now + durationMs / 1000);
        
        console.log(`[Bluetooth 개인 훈련] Beep 재생 성공: ${freq}Hz`);
        
        // Promise로 재생 완료 시점 반환
        return new Promise(resolve => {
            setTimeout(resolve, durationMs);
        });
        
    } catch (error) {
        console.error('[Bluetooth 개인 훈련] Beep 재생 실패:', error);
    }
}

// 랩카운트다운 업데이트 함수 (훈련방의 세그먼트 시간 경과값 표시)
// Bluetooth 개인훈련 대시보드 전용 (다른 화면과 독립)
function updateLapTime(status = null) {
    const lapTimeEl = __indivEl('ui-lap-time');
    if (!lapTimeEl) return;
    
    // status가 없으면 firebaseStatus 사용
    if (!status) {
        status = firebaseStatus || { state: 'idle' };
    }
    
    // 모든 세그먼트 완료 여부 확인 (독립적으로 체크)
    const currentState = status.state || 'idle';
    const currentSegIdx = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
    const isAllSegmentsComplete = checkAllSegmentsComplete(status, currentState, currentSegIdx);
    
    // 모든 세그먼트가 완료되었으면 더 이상 업데이트하지 않음
    if (isAllSegmentsComplete) {
        lapTimeEl.textContent = '00:00';
        lapTimeEl.setAttribute('fill', '#00d4aa');
        return;
    }
    
    // 훈련방의 세그먼트 남은 시간 값 사용 (5,4,3,2,1,0 카운트다운과는 별개)
    let countdownValue = null;
    
    // 훈련 중일 때: 경과시간(elapsedTime)과 동일하게 실시간 동기화 — Firebase status.elapsedTime 우선 사용
    if (status.state === 'running') {
        // 1순위: segmentRemainingSec (훈련방에서 계산된 세그먼트 남은 시간)
        if (status.segmentRemainingSec !== undefined && status.segmentRemainingSec !== null && Number.isFinite(Number(status.segmentRemainingSec))) {
            countdownValue = Math.max(0, Math.floor(Number(status.segmentRemainingSec)));
        }
        // 2순위: segmentRemainingTime (다른 필드명)
        else if (status.segmentRemainingTime !== undefined && status.segmentRemainingTime !== null && Number.isFinite(Number(status.segmentRemainingTime))) {
            countdownValue = Math.max(0, Math.floor(Number(status.segmentRemainingTime)));
        }
        // 2-1순위(2026-10-03): Coach 가 매초 기록하는 구간 내 경과(segmentElapsedSec) — Coach 랩카운트다운과 같은 값.
        // 전체 경과 기반(아래 3순위)은 Coach 가 구간을 건너뛰면 어긋나므로 이 값이 있으면 우선 사용(훈련 도중 접속 포함)
        else if (window.currentWorkout && window.currentWorkout.segments &&
                 status.segmentElapsedSec !== undefined && status.segmentElapsedSec !== null && Number.isFinite(Number(status.segmentElapsedSec))) {
            const segIndexS = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
            const segS = window.currentWorkout.segments[segIndexS];
            if (segS && segIndexS >= 0) {
                const durS = segS.duration_sec || segS.duration || 0;
                const elS = Math.max(0, Math.floor(Number(status.segmentElapsedSec)));
                bluetoothIndividualSegmentElapsedTime = elS;
                countdownValue = Math.max(0, durS - elS);
            }
        }
        // 3순위: elapsedTime 기반 계산 (경과시간과 동일한 실시간 동기화)
        else if (window.currentWorkout && window.currentWorkout.segments && status.elapsedTime !== undefined) {
            const segIndex = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
            const seg = window.currentWorkout.segments[segIndex];
            if (seg && segIndex >= 0) {
                const segDuration = seg.duration_sec || seg.duration || 0;
                let prevSegmentsTime = 0;
                for (let i = 0; i < segIndex; i++) {
                    const prevSeg = window.currentWorkout.segments[i];
                    if (prevSeg) prevSegmentsTime += (prevSeg.duration_sec || prevSeg.duration || 0);
                }
                const segElapsed = Math.max(0, status.elapsedTime - prevSegmentsTime);
                bluetoothIndividualSegmentElapsedTime = segElapsed;
                countdownValue = Math.max(0, segDuration - segElapsed);
                if (countdownValue === 0 && segElapsed >= segDuration) {
                    const hasNextSegment = (segIndex + 1) < window.currentWorkout.segments.length;
                    if (!hasNextSegment || (status.segmentIndex !== undefined && status.segmentIndex === segIndex)) {
                        countdownValue = null;
                    }
                }
            }
        }
        // 4순위: segmentElapsedSec / segmentElapsedTime / segmentStartTime
        else if (window.currentWorkout && window.currentWorkout.segments) {
            const segIndex = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
            const seg = window.currentWorkout.segments[segIndex];
            if (seg && segIndex >= 0) {
                const segDuration = seg.duration_sec || seg.duration || 0;
                if (status.segmentElapsedSec !== undefined && Number.isFinite(status.segmentElapsedSec)) {
                    const elapsed = Math.floor(status.segmentElapsedSec);
                    countdownValue = Math.max(0, segDuration - elapsed);
                } else if (status.segmentElapsedTime !== undefined && Number.isFinite(status.segmentElapsedTime)) {
                    const elapsed = Math.floor(status.segmentElapsedTime);
                    countdownValue = Math.max(0, segDuration - elapsed);
                } else if (status.elapsedTime !== undefined && status.segmentStartTime !== undefined) {
                    const segElapsed = Math.max(0, status.elapsedTime - status.segmentStartTime);
                    countdownValue = Math.max(0, segDuration - segElapsed);
                }
                // 5순위: 로컬 fallback (Firebase 데이터 없을 때만)
                else if (bluetoothIndividualSegmentStartTime && segIndex >= 0) {
                    const now = Date.now();
                    const elapsed = Math.floor((now - bluetoothIndividualSegmentStartTime) / 1000);
                    bluetoothIndividualSegmentElapsedTime = elapsed;
                    countdownValue = Math.max(0, segDuration - elapsed);
                }
                if (countdownValue !== null && countdownValue === 0) {
                    const hasNextSegment = (segIndex + 1) < window.currentWorkout.segments.length;
                    if (!hasNextSegment || (status.segmentIndex !== undefined && status.segmentIndex === segIndex)) {
                        countdownValue = null;
                    }
                }
            }
        }
    }
    // 훈련 시작 전: countdownRemainingSec (전체 훈련 시작 카운트다운)
    else if (status.countdownRemainingSec !== undefined && status.countdownRemainingSec !== null && Number.isFinite(Number(status.countdownRemainingSec))) {
        countdownValue = Math.max(0, Math.floor(Number(status.countdownRemainingSec)));
    }
    
    // 2026-11-19: 훈련 중 랩 남은 시간은 보간 시계로 매끄럽게(수신 지터 제거). 호스트 값이 0 이하·없음이면 그대로 둔다.
    if (status.state === 'running' && countdownValue !== null && countdownValue > 0 && window.__indivClock && window.currentWorkout && window.currentWorkout.segments) {
        const __se = window.__indivClock.segElapsed();
        const __sg = window.currentWorkout.segments[status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex];
        if (__se != null && __sg) {
            const __dur = Number(__sg.duration_sec || __sg.duration) || 0;
            if (__dur > 0) countdownValue = Math.max(1, __dur - __se);
        }
    }
    // 카운트다운 값 표시 — 항상 mm:ss 형식 (hh:mm:ss 금지)
    if (countdownValue !== null && countdownValue >= 0) {
        const sec = Number(countdownValue);
        lapTimeEl.textContent = formatIndivMMSS(sec);
        lapTimeEl.setAttribute('fill', sec <= 10 ? '#ff4444' : '#00d4aa');
    } else {
        lapTimeEl.textContent = '00:00';
        lapTimeEl.setAttribute('fill', '#00d4aa');
    }
    
    // 5초 카운트다운 오버레이 처리
    if (status) {
        indivHandleSegmentCountdown(countdownValue, status);
    }
}

// 5초 카운트다운 오버레이 처리 함수
function indivHandleSegmentCountdown(countdownValue, status) {
    // 시작 카운트다운인지 세그먼트 카운트다운인지 구분
    const isStartCountdown = status.state === 'countdown' || 
                             (status.countdownRemainingSec !== undefined && 
                              status.countdownRemainingSec !== null && 
                              status.countdownRemainingSec >= 0 && 
                              status.state !== 'running');
    
    // 시작 카운트다운이 취소됨(Coach 재접속이 대기 상태로 되돌림 등) — 남은 숫자 오버레이 닫기
    if (status.state === 'idle' && (startCountdownActive || startCdStaleValue !== null)) {
        startCdStaleValue = null;
        __indivEndStartCountdown();
        return;
    }

    // 시작 카운트다운 처리 (5, 4, 3, 2, 1, GO!!)
    if (isStartCountdown && countdownValue !== null && countdownValue >= 0) {
        startCountdownActive = true; // 시작 카운트다운 활성화
        // 감시가 이미 닫은 숫자가 1초 타이머로 다시 들어오면(상태 수신 멈춤) 다시 띄우지 않는다
        if (countdownValue === startCdStaleValue) return;
        startCdStaleValue = null;
        
        // 5초 이상이면 오버레이 표시하지 않음 (Firebase 동기화 지연 고려)
        if (countdownValue <= 5) {
            // 이전 값과 다르거나 카운트다운이 시작되지 않은 경우
            if (lastCountdownValue !== countdownValue || !indivSegmentCountdownActive) {
                lastCountdownValue = countdownValue;
                // 0일 때는 "GO!!" 표시
                const displayValue = countdownValue === 0 ? 'Go!' : countdownValue;
                indivShowSegmentCountdown(displayValue);
                
                // GO!! 표시 시 시간 기록
                if (displayValue === 'Go!') {
                    goDisplayTime = Date.now();
                    if (startCdWatchdog) { clearTimeout(startCdWatchdog); startCdWatchdog = null; }
                } else {
                    __indivArmStartCdWatchdog(countdownValue);
                }
            }
        }
        return; // 시작 카운트다운 중에는 세그먼트 카운트다운 로직 실행하지 않음
    }

    // 2026-12-08: 0(Go!) 업데이트를 못 받고 바로 running 등으로 넘어온 경우 — 예전엔 startCountdownActive 가 영원히 true 로 남아
    // 오버레이가 "1"에서 멈췄다(참가자 11명 동시 접속 시 일부 폰). running 이면 Go! 를 대신 보여 주고 1초 뒤 닫고, 그 밖의 상태면 바로 닫는다.
    if (startCountdownActive && goDisplayTime === null) {
        startCdStaleValue = null;
        if (status.state === 'running') {
            if (startCdWatchdog) { clearTimeout(startCdWatchdog); startCdWatchdog = null; }
            lastCountdownValue = 0;
            indivShowSegmentCountdown('Go!');
        } else {
            __indivEndStartCountdown();
        }
        return;
    }
    
    // GO!! 표시 후 1초 이내에는 오버레이 유지 (시작 카운트다운 종료 후 보호)
    if (goDisplayTime !== null) {
        const elapsedSinceGo = Date.now() - goDisplayTime;
        if (elapsedSinceGo < 1000) { // GO!! 표시 후 1초 이내
            // 오버레이가 표시되어 있는지 확인하고 유지
            const overlay = __indivEl('countdownOverlay');
            if (overlay && !overlay.classList.contains('hidden')) {
                return; // 오버레이 유지
            }
        } else {
            // 1초 경과 후 GO!! 표시 시간 초기화
            goDisplayTime = null;
            startCountdownActive = false;
        }
    }
    
    // 시작 카운트다운이 활성화되어 있으면 세그먼트 카운트다운 로직 실행하지 않음
    if (startCountdownActive) {
        return;
    }
    
    // 세그먼트 카운트다운 처리 (기존 로직)
    // countdownValue가 null이면 세그먼트가 완료되었으므로 오버레이 숨김
    if (countdownValue === null) {
        if (indivSegmentCountdownActive && !startCountdownActive) {
            indivStopSegmentCountdown();
        }
        lastCountdownValue = null;
        return;
    }
    
    // 마지막 세그먼트인지 확인 (Bluetooth 개인훈련 대시보드 전용)
    const isLastSegment = checkIsLastSegment(status);
    if (isLastSegment) {
        // 마지막 세그먼트에서는 5초 카운트다운 표시하지 않음
        if (indivSegmentCountdownActive && !startCountdownActive) {
            indivStopSegmentCountdown();
        }
        lastCountdownValue = null;
        return;
    }
    
    // countdownValue가 유효하지 않거나 5초보다 크면 오버레이 숨김
    if (countdownValue > 5) {
        if (indivSegmentCountdownActive && !startCountdownActive) {
            indivStopSegmentCountdown();
        }
        lastCountdownValue = null;
        return;
    }
    
    // 5초 이하일 때만 오버레이 표시 (마지막 세그먼트가 아닐 때만)
    if (countdownValue <= 5 && countdownValue >= 0) {
        // 이전 값과 다르거나 카운트다운이 시작되지 않은 경우
        if (lastCountdownValue !== countdownValue || !indivSegmentCountdownActive) {
            lastCountdownValue = countdownValue;
            indivShowSegmentCountdown(countdownValue);
        }
    } else if (countdownValue < 0) {
        // 0 미만이면 오버레이 숨김 (시작 카운트다운이 아닐 때만)
        if (indivSegmentCountdownActive && !startCountdownActive) {
            indivStopSegmentCountdown();
        }
        lastCountdownValue = null;
    }
}

// 세그먼트 카운트다운 오버레이 표시
function indivShowSegmentCountdown(value) {
    const overlay = __indivEl('countdownOverlay');
    const numEl = __indivEl('countdownNumber');
    
    if (!overlay || !numEl) return;
    
    // 오버레이 표시 (강제로 표시)
    overlay.classList.remove(__indivHiddenClass);
    overlay.style.display = 'flex';
    overlay.style.visibility = 'visible';
    overlay.style.opacity = '1';
    
    // 숫자 또는 "GO!!" 업데이트
    numEl.textContent = String(value);
    
    // "GO!!"일 때 스타일 조정
    if (value === 'Go!') {
        numEl.style.fontSize = '150px'; // GO!!는 조금 작게
        numEl.style.color = '#00d4aa'; // 민트색
        goDisplayTime = Date.now(); // GO!! 표시 시간 기록
    } else {
        numEl.style.fontSize = '200px'; // 기본 크기
        numEl.style.color = '#fff'; // 흰색
    }
    
    // 애니메이션 효과를 위해 클래스 재적용 (강제 리플로우)
    numEl.style.animation = 'none';
    setTimeout(() => {
        numEl.style.animation = '';
    }, 10);
    
    // 벨소리 재생
    if (value === 'Go!' || value === 0) {
        // GO!! 또는 0일 때: 강조 벨소리 (높은 주파수, 긴 지속시간)
        playBeep(1500, 700, 0.35, "square").catch(err => {
            console.warn('[Bluetooth 개인 훈련] 벨소리 재생 실패:', err);
        });
    } else if (typeof value === 'number' && value > 0 && value <= 5) {
        // 1~5초일 때: 일반 벨소리
        playBeep(880, 120, 0.25, "sine").catch(err => {
            console.warn('[Bluetooth 개인 훈련] 벨소리 재생 실패:', err);
        });
    }
    
    indivSegmentCountdownActive = true;
    
    // 0 또는 "GO!!"일 때 1초 후 오버레이 숨김 (GO!!는 더 길게 표시)
    if (value === 0 || value === 'Go!') {
        // 기존 타이머가 있으면 제거
        if (indivSegmentCountdownTimer) {
            clearTimeout(indivSegmentCountdownTimer);
        }
        // 1초 뒤 닫기 — 예전엔 플래그를 지우기 전에 닫기를 불러 닫기가 무시됐다. 플래그를 먼저 정리하고 강제로 닫는다.
        indivSegmentCountdownTimer = setTimeout(() => {
            indivSegmentCountdownTimer = null;
            __indivEndStartCountdown();
        }, 1000);
    }
}

// 세그먼트 카운트다운 오버레이 숨김
function indivStopSegmentCountdown(force) {
    // 시작 카운트다운 중이거나 GO!! 표시 후 1초가 안 지났으면 숨기지 않음 (force 면 무조건 닫음)
    if (!force && (startCountdownActive || (goDisplayTime !== null && (Date.now() - goDisplayTime) < 1000))) {
        return;
    }
    if (startCdWatchdog) { clearTimeout(startCdWatchdog); startCdWatchdog = null; }
    
    const overlay = __indivEl('countdownOverlay');
    if (overlay) {
        overlay.classList.add(__indivHiddenClass);
        overlay.style.display = 'none';
        overlay.style.visibility = 'hidden';
    }
    
    if (indivSegmentCountdownTimer) {
        clearTimeout(indivSegmentCountdownTimer);
        indivSegmentCountdownTimer = null;
    }
    
    indivSegmentCountdownActive = false;
    lastCountdownValue = null;
    startCountdownActive = false;
    goDisplayTime = null;
}

// 시작 카운트다운 종료: 플래그를 먼저 정리하고 오버레이를 강제로 닫는다
function __indivEndStartCountdown() {
    startCountdownActive = false;
    goDisplayTime = null;
    indivStopSegmentCountdown(true);
}

// 시작 카운트다운 숫자가 2초 넘게 안 바뀌면(상태 수신 멈춤) REST 로 상태를 다시 읽고, 그래도 그대로면 2초 뒤 오버레이를 닫는다.
// 닫은 뒤 running 이 오면 위 분기에서 Go! 를 보여 주고 훈련 화면으로 넘어간다.
function __indivArmStartCdWatchdog(value) {
    if (startCdWatchdog) clearTimeout(startCdWatchdog);
    startCdWatchdog = setTimeout(function () {
        (window.__btIndivWatchers || []).forEach(function (w) {
            if (w && w.refetch && /\/status$/.test(w.path || '')) w.refetch();
        });
        startCdWatchdog = setTimeout(function () {
            startCdWatchdog = null;
            if (!startCountdownActive || goDisplayTime !== null || lastCountdownValue !== value) return;
            console.warn('[BluetoothIndividual] 시작 카운트다운 수신 멈춤 → 오버레이 닫음 (값 ' + value + ')');
            startCdStaleValue = value;
            __indivEndStartCountdown();
        }, 2000);
    }, 2000);
}

// TARGET 파워 업데이트 함수 (Firebase에서 계산된 값 우선 사용)
// Bluetooth 개인훈련 대시보드 전용 (다른 화면과 독립)
/** ftp_pctz(존) 목표 "56~76" · "56/76" · "56,76" · [56,76] → { min, max } (2026-10-18) */
function indivParsePctzRange(targetValue) {
    let min = 60;
    let max = 75;
    if (Array.isArray(targetValue) && targetValue.length >= 2) {
        min = Number(targetValue[0]) || min;
        max = Number(targetValue[1]) || max;
    } else if (targetValue !== undefined && targetValue !== null) {
        const parts = String(targetValue).replace(/%/g, '').split(/[~\/,]/).map(s => s.trim()).filter(Boolean);
        if (parts.length >= 2) {
            min = Number(parts[0]) || min;
            max = Number(parts[1]) || max;
        } else if (parts.length === 1) {
            min = Number(parts[0]) || min;
        }
    }
    if (max < min) { const t = min; min = max; max = t; }
    return { min, max };
}

/** 존 훈련 목표 % — 2026-10-18: 하한값 대신 존 상·하한의 중간값(예: Zone2 56~76% → 66%) */
function indivPctzMidPercent(range) {
    return (range.min + range.max) / 2;
}

function updateTargetPower() {
    // Bluetooth 개인훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    const targetPowerEl = __indivEl('ui-target-power');
    if (!targetPowerEl) {
        console.warn('[updateTargetPower] ui-target-power 요소를 찾을 수 없습니다.');
        return;
    }
    
    // 모든 세그먼트 완료 여부 확인 (독립적으로 체크)
    const status = firebaseStatus || { state: 'idle' };
    const currentState = status.state || 'idle';
    const currentSegIdx = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
    const isAllSegmentsComplete = checkAllSegmentsComplete(status, currentState, currentSegIdx);
    
    // 모든 세그먼트가 완료되었으면 더 이상 업데이트하지 않음
    if (isAllSegmentsComplete) {
        return;
    }
    
    // 1순위: Firebase에서 받은 targetPower 값 사용 (서버에서 계산된 값)
    // 단, targetPower가 0이면 세그먼트 정보로부터 계산 (Firebase 값이 0일 수 있음)
    // 2026-10-10: 내 트랙 targetPower 는 이 기기가 직접 써 둔 값이라 1순위로 다시 읽으면 이전 세그먼트 값(예: 120)에
    // 고정된다. 현재 세그먼트 목표(코치 status 또는 워크아웃)와 FTP를 알면 항상 FTP×세그먼트 % 로 계산한다.
    const __segKnownTP = !!((firebaseStatus && firebaseStatus.segmentTargetType && firebaseStatus.segmentTargetValue !== undefined && firebaseStatus.segmentTargetValue !== null) || getCurrentSegment());
    const __ftpKnownTP = Number(userFTP) > 0;
    if (!(__segKnownTP && __ftpKnownTP) && firebaseTargetPower !== null && !isNaN(firebaseTargetPower) && firebaseTargetPower > 0) {
        // 강도 조절 비율 적용 (개인 훈련 대시보드 슬라이드 바)
        const adjustedTargetPower = Math.round(firebaseTargetPower * indivEffectiveAdj());
        if (__stelvioBtIndivVerboseLog()) {
            console.log('[updateTargetPower] Firebase targetPower 값 사용:', firebaseTargetPower, 'W');
            console.log('[updateTargetPower] 강도 조절 적용:', indivEffectiveAdj(), '→ 조절된 목표 파워:', adjustedTargetPower, 'W');
        }
        
        // TARGET 라벨 업데이트 로직 (Firebase 값 사용 시)
        const targetLabelEl = __indivEl('ui-target-label');
        const targetRpmUnitEl = __indivEl('ui-target-rpm-unit');
        const seg = getCurrentSegment();
        const targetType = seg?.target_type || 'ftp_pct';
        
        // ftp_pctz 타입인 경우 상한값 저장
        if (targetType === 'ftp_pctz' && seg?.target_value) {
            const targetValue = seg.target_value;
            let minPercent = 60;
            let maxPercent = 75;
            const pctzSep = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
            if (pctzSep && typeof targetValue === 'string') {
                const parts = targetValue.split(pctzSep).map(s => s.trim());
                if (parts.length >= 2) {
                    minPercent = Number(parts[0]) || 60;
                    maxPercent = Number(parts[1]) || 75;
                }
            } else if (typeof targetValue === 'string' && targetValue.includes(',')) {
                // 기존 형식(쉼표)도 지원 (하위 호환성)
                const parts = targetValue.split(',').map(s => s.trim());
                if (parts.length >= 2) {
                    minPercent = Number(parts[0]) || 60;
                    maxPercent = Number(parts[1]) || 75;
                }
            } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
                minPercent = Number(targetValue[0]) || 60;
                maxPercent = Number(targetValue[1]) || 75;
            }
            
            const ftp = userFTP || window.currentUser?.ftp || 200;
            const baseMaxPower = Math.round(ftp * (maxPercent / 100));
            const baseMinPower = Math.round(ftp * (minPercent / 100));
            // 강도 조절 비율 적용
            window.currentSegmentMaxPower = Math.round(baseMaxPower * indivEffectiveAdj());
            window.currentSegmentMinPower = Math.round(baseMinPower * indivEffectiveAdj());
        } else {
            window.currentSegmentMaxPower = null;
            window.currentSegmentMinPower = null;
        }
        
        if (targetType === 'dual') {
            const targetValue = seg?.target_value || seg?.target || '0';
            let targetRpm = 0;
            const dualSep = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
            if (dualSep && typeof targetValue === 'string') {
                const parts = targetValue.split(dualSep).map(s => s.trim());
                targetRpm = Number(parts[1]) || 0;
            } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
                targetRpm = Number(targetValue[1]) || 0;
            }
            
            if (targetRpm > 0 && targetLabelEl) {
                // 기존 내용 삭제
                targetLabelEl.textContent = '';
                targetLabelEl.setAttribute('fill', '#ef4444'); // 기본 색상 빨강색
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93'); // 고정: 폰트 6, y 93
                
                // 숫자는 빨강색, RPM 단위는 그레이로 1줄에 표시
                const rpmNumber = Math.round(targetRpm);
                const tspanNumber = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                tspanNumber.setAttribute('fill', '#ef4444'); // 빨강색
                tspanNumber.textContent = rpmNumber.toString();
                targetLabelEl.appendChild(tspanNumber);
                
                const tspanUnit = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                tspanUnit.setAttribute('fill', '#888'); // 그레이
                tspanUnit.textContent = ' RPM';
                targetLabelEl.appendChild(tspanUnit);
                
                // RPM 단위 요소는 숨김 처리
                if (targetRpmUnitEl) {
                    targetRpmUnitEl.style.display = 'none';
                }
            } else {
                if (targetLabelEl) {
                    targetLabelEl.textContent = 'TARGET';
                    targetLabelEl.setAttribute('fill', '#888');
                    targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
                }
                if (targetRpmUnitEl) {
                    targetRpmUnitEl.style.display = 'none';
                }
            }
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
        } else if (targetType === 'cadence_rpm') {
            // cadence_rpm 타입: 목표 파워값 자리에 RPM 값 표시, 색상 #ef4444 (빨강색), TARGET 라벨을 'CADENCE'로 변경
            const targetValue = seg?.target_value || seg?.target || '0';
            const targetRpm = Number(targetValue) || 0;
            
            if (targetRpm > 0) {
                if (targetLabelEl) {
                    targetLabelEl.textContent = 'CADENCE';
                    targetLabelEl.setAttribute('fill', '#888');
                    targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
                }
                if (targetRpmUnitEl) {
                    targetRpmUnitEl.style.display = 'none';
                }
                targetPowerEl.textContent = Math.round(targetRpm).toString();
                targetPowerEl.setAttribute('fill', '#ef4444'); // 빨강색
            } else {
                if (targetLabelEl) {
                    targetLabelEl.textContent = 'TARGET';
                    targetLabelEl.setAttribute('fill', '#888');
                    targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
                }
                if (targetRpmUnitEl) {
                    targetRpmUnitEl.style.display = 'none';
                }
                targetPowerEl.textContent = '0';
                targetPowerEl.setAttribute('fill', '#ff8c00');
            }
        } else if (targetType === 'ftp_pctz') {
            // ftp_pctz 타입: TARGET 라벨 표시, 목표 파워값(주황색) - 하한값 표시
            if (targetLabelEl) {
                targetLabelEl.textContent = 'TARGET';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
        } else {
            // ftp_pct 타입: TARGET 라벨 표시, 목표 파워값(주황색) 원래 색상으로 되돌림
            if (targetLabelEl) {
                targetLabelEl.textContent = 'TARGET';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
        }
        
        // 목표 파워 원호 업데이트
        if (typeof updateTargetPowerArc === 'function') {
            updateTargetPowerArc();
        }
        return;
    }
    
    // 2순위: Firebase status의 segmentTargetType/segmentTargetValue 사용 (Firebase targetPower가 없거나 0일 때)
    // Firebase status에서 세그먼트 정보 가져오기
    let targetType = null;
    let targetValue = null;
    
    if (firebaseStatus && firebaseStatus.segmentTargetType && firebaseStatus.segmentTargetValue !== undefined) {
        targetType = firebaseStatus.segmentTargetType;
        targetValue = firebaseStatus.segmentTargetValue;
        if (__stelvioBtIndivVerboseLog()) console.log('[updateTargetPower] Firebase status에서 세그먼트 정보 사용:', { targetType, targetValue });
    }
    
    // Firebase status에 세그먼트 정보가 없으면 getCurrentSegment() 사용
    if (!targetType || targetValue === null) {
        const seg = getCurrentSegment();
        if (seg) {
            targetType = seg.target_type || 'ftp_pct';
            targetValue = seg.target_value;
            if (__stelvioBtIndivVerboseLog()) console.log('[updateTargetPower] getCurrentSegment()에서 세그먼트 정보 사용:', { targetType, targetValue });
        }
    }
    
    // 세그먼트 정보가 없으면 워크아웃 데이터 확인
    if (!targetType || targetValue === null || targetValue === undefined) {
        // 워크아웃 데이터 확인
        if (!window.currentWorkout || !window.currentWorkout.segments || window.currentWorkout.segments.length === 0) {
        // 경고 메시지는 디버깅 모드에서만 출력 (조용히 처리)
        if (window.DEBUG_MODE) {
            console.warn('[updateTargetPower] 워크아웃 데이터가 없습니다.');
        }
        const targetLabelEl = __indivEl('ui-target-label');
        const targetRpmUnitEl = __indivEl('ui-target-rpm-unit');
        if (targetLabelEl) {
            targetLabelEl.textContent = 'TARGET';
            targetLabelEl.setAttribute('fill', '#888');
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
        }
        if (targetRpmUnitEl) {
            targetRpmUnitEl.style.display = 'none';
        }
        targetPowerEl.textContent = '0';
            targetPowerEl.setAttribute('fill', '#ff8c00');
            // 목표 파워 원호 숨김
            if (typeof updateTargetPowerArc === 'function') {
                updateTargetPowerArc();
            }
            return;
        }
        
        // 워크아웃 데이터가 있어도 세그먼트 정보가 없으면 기본값 사용
        const targetLabelEl = __indivEl('ui-target-label');
        const targetRpmUnitEl = __indivEl('ui-target-rpm-unit');
        if (targetLabelEl) {
            targetLabelEl.textContent = 'TARGET';
            targetLabelEl.setAttribute('fill', '#888');
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
        }
        if (targetRpmUnitEl) {
            targetRpmUnitEl.style.display = 'none';
        }
        targetPowerEl.textContent = '0';
        targetPowerEl.setAttribute('fill', '#ff8c00');
        // 목표 파워 원호 숨김
        if (typeof updateTargetPowerArc === 'function') {
            updateTargetPowerArc();
        }
        return;
    }
    
    // FTP 값 사용 (Firebase에서 가져온 사용자 FTP 값)
    const ftp = Number(userFTP) || Number(window.currentUser && window.currentUser.ftp) || 200;
    
    // 세그먼트 목표 파워 계산
    let targetPower = 0;
    
    // target_type에 따라 계산 (Firebase status 또는 getCurrentSegment()에서 가져온 값 사용)
    
    if (__stelvioBtIndivVerboseLog()) {
        console.log('[updateTargetPower] 세그먼트 데이터로 계산 (Firebase targetPower 없음)');
        console.log('[updateTargetPower] 세그먼트 인덱스:', currentSegmentIndex);
        console.log('[updateTargetPower] target_type:', targetType, 'target_value:', targetValue, '타입:', typeof targetValue);
        console.log('[updateTargetPower] 사용자 FTP 값:', ftp);
    }
    
    if (targetType === 'ftp_pct') {
        const ftpPercent = Number(String(targetValue).split(/[~\/]/)[0].replace('%', '').trim()) || 100;
        targetPower = Math.round(ftp * (ftpPercent / 100));
        if (__stelvioBtIndivVerboseLog()) console.log('[updateTargetPower] ftp_pct 계산: FTP', ftp, '*', ftpPercent, '% =', targetPower);
    } else if (targetType === 'dual') {
        // dual 타입: 구분자 "~" 또는 "/" 파싱
        const dualDelim = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
        if (dualDelim && typeof targetValue === 'string') {
            const parts = targetValue.split(dualDelim).map(s => s.trim());
            if (parts.length >= 1) {
                const ftpPercent = Number(parts[0]) || 100;
                targetPower = Math.round(ftp * (ftpPercent / 100));
            }
        } else if (Array.isArray(targetValue) && targetValue.length > 0) {
            const ftpPercent = Number(targetValue[0]) || 100;
            targetPower = Math.round(ftp * (ftpPercent / 100));
        } else {
            // 숫자로 저장된 경우 처리
            const numValue = Number(targetValue);
            if (numValue > 1000 && numValue < 1000000) {
                const str = String(numValue);
                if (str.length >= 4) {
                    const ftpPart = str.slice(0, -3);
                    const ftpPercent = Number(ftpPart) || 100;
                    targetPower = Math.round(ftp * (ftpPercent / 100));
                }
            } else {
                const ftpPercent = numValue <= 1000 ? numValue : 100;
                targetPower = Math.round(ftp * (ftpPercent / 100));
            }
        }
    } else if (targetType === 'cadence_rpm') {
        // RPM만 있는 경우 파워는 0
        targetPower = 0;
    } else if (targetType === 'ftp_pctz') {
        let minPercent = 60;
        let maxPercent = 75;
        const pctzD = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
        if (pctzD && typeof targetValue === 'string') {
            const parts = targetValue.split(pctzD).map(s => s.trim());
            if (parts.length >= 2) {
                minPercent = Number(parts[0]) || 60;
                maxPercent = Number(parts[1]) || 75;
            } else {
                minPercent = Number(parts[0]) || 60;
                maxPercent = 75;
            }
        } else if (typeof targetValue === 'string' && targetValue.includes(',')) {
            // 기존 형식(쉼표)도 지원 (하위 호환성)
            const parts = targetValue.split(',').map(s => s.trim());
            if (parts.length >= 2) {
                minPercent = Number(parts[0]) || 60;
                maxPercent = Number(parts[1]) || 75;
            } else {
                minPercent = Number(parts[0]) || 60;
                maxPercent = 75;
            }
        } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
            minPercent = Number(targetValue[0]) || 60;
            maxPercent = Number(targetValue[1]) || 75;
        }
        
        // 존 상·하한의 중간값을 목표 파워값으로 사용(2026-10-18, 이전: 하한값)
        targetPower = Math.round(ftp * (indivPctzMidPercent({ min: minPercent, max: maxPercent }) / 100));
        if (__stelvioBtIndivVerboseLog()) console.log('[updateTargetPower] ftp_pctz 계산: FTP', ftp, '* 중간', (minPercent + maxPercent) / 2, '% =', targetPower, 'W (하한:', minPercent, '% 상한:', maxPercent, '%)');
        
        // 상·하한값을 전역 변수에 저장 (updateTargetPowerArc 존 원호에서 사용)
        const baseMaxPower = Math.round(ftp * (maxPercent / 100));
        // 강도 조절 비율 적용 (나중에 adjustedTargetPower와 함께 적용)
        window.currentSegmentMaxPower = baseMaxPower; // 일단 기본값 저장, 나중에 강도 조절 적용
        window.currentSegmentMinPower = Math.round(ftp * (minPercent / 100)); // 일단 기본값 저장, 나중에 강도 조절 적용
    } else {
        window.currentSegmentMaxPower = null;
        window.currentSegmentMinPower = null;
    }
    
    // 강도 조절 비율 적용 (개인 훈련 대시보드 슬라이드 바)
    const adjustedTargetPower = Math.round(targetPower * indivEffectiveAdj());
    
    // ftp_pctz 타입인 경우 상한값에도 강도 조절 비율 적용
    if (targetType === 'ftp_pctz' && window.currentSegmentMaxPower) {
        window.currentSegmentMaxPower = Math.round(window.currentSegmentMaxPower * indivEffectiveAdj());
        window.currentSegmentMinPower = Math.round((window.currentSegmentMinPower || 0) * indivEffectiveAdj()); // 목표(중간값)와 별개로 하한 유지
    }
    
    if (__stelvioBtIndivVerboseLog()) {
        console.log('[updateTargetPower] 최종 계산된 목표 파워:', targetPower, 'W');
        console.log('[updateTargetPower] 강도 조절 적용:', indivEffectiveAdj(), '→ 조절된 목표 파워:', adjustedTargetPower, 'W');
        console.log('[updateTargetPower] 계산 상세: FTP =', ftp, ', target_type =', targetType, ', target_value =', targetValue);
    }
    
    // TARGET 라벨 업데이트 로직
    const targetLabelEl = __indivEl('ui-target-label');
    const targetRpmUnitEl = __indivEl('ui-target-rpm-unit');
    
    if (targetType === 'dual') {
        let targetRpm = 0;
        const dualD = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
        if (dualD && typeof targetValue === 'string') {
            const parts = targetValue.split(dualD).map(s => s.trim());
            targetRpm = Number(parts[1]) || 0;
        } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
            targetRpm = Number(targetValue[1]) || 0;
        }
        
        if (targetRpm > 0 && targetLabelEl) {
            // 기존 내용 삭제
            targetLabelEl.textContent = '';
            targetLabelEl.setAttribute('fill', '#ef4444'); // 기본 색상 빨강색
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93'); // 고정: 폰트 6, y 93
            
            // 숫자는 빨강색, RPM 단위는 그레이로 1줄에 표시
            const rpmNumber = Math.round(targetRpm);
            const tspanNumber = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
            tspanNumber.setAttribute('fill', '#ef4444'); // 빨강색
            tspanNumber.textContent = rpmNumber.toString();
            targetLabelEl.appendChild(tspanNumber);
            
            const tspanUnit = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
            tspanUnit.setAttribute('fill', '#888'); // 그레이
            tspanUnit.textContent = ' RPM';
            targetLabelEl.appendChild(tspanUnit);
            
            // RPM 단위 요소는 숨김 처리
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
        } else if (targetLabelEl) {
            targetLabelEl.textContent = 'TARGET';
            targetLabelEl.setAttribute('fill', '#888'); // 원래 색상
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
        }
        
        // targetPowerEl은 파워 값 표시 (dual이므로 파워도 있음)
        targetPowerEl.textContent = adjustedTargetPower > 0 ? String(adjustedTargetPower) : '0';
        targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
    } else if (targetType === 'cadence_rpm') {
        // cadence_rpm 타입: 목표 파워값 자리에 RPM 값 표시, 색상 #ef4444 (빨강색), TARGET 라벨을 'CADENCE'로 변경
        const targetRpm = Number(targetValue) || 0;
        
        if (targetRpm > 0) {
            // TARGET 라벨을 CADENCE로 변경
            if (targetLabelEl) {
                targetLabelEl.textContent = 'CADENCE';
                targetLabelEl.setAttribute('fill', '#888'); // 원래 색상
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            // RPM 단위 숨김
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            // 목표 파워값 자리에 RPM 값 표시
            targetPowerEl.textContent = Math.round(targetRpm).toString();
            targetPowerEl.setAttribute('fill', '#ef4444'); // 빨강색
        } else {
            if (targetLabelEl) {
                targetLabelEl.textContent = 'TARGET';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            targetPowerEl.textContent = '0';
            targetPowerEl.setAttribute('fill', '#ff8c00');
        }
    } else if (targetType === 'ftp_pctz') {
        // ftp_pctz 타입: TARGET 라벨 표시, 목표 파워값(주황색) - 하한값 표시
        if (targetLabelEl) {
            targetLabelEl.textContent = 'TARGET';
            targetLabelEl.setAttribute('fill', '#888'); // 원래 색상
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
        }
        if (targetRpmUnitEl) {
            targetRpmUnitEl.style.display = 'none';
        }
        targetPowerEl.textContent = adjustedTargetPower > 0 ? String(adjustedTargetPower) : '0';
        targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
    } else {
        // ftp_pct 타입: TARGET 라벨 표시, 목표 파워값(주황색) 원래 색상으로 되돌림
        if (targetLabelEl) {
            targetLabelEl.textContent = 'TARGET';
            targetLabelEl.setAttribute('fill', '#888'); // 원래 색상
            targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
        }
        if (targetRpmUnitEl) {
            targetRpmUnitEl.style.display = 'none';
        }
        targetPowerEl.textContent = adjustedTargetPower > 0 ? String(adjustedTargetPower) : '0';
        targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
    }
    
    // 목표 파워 원호 업데이트 (애니메이션 루프에서도 호출되지만 여기서도 즉시 업데이트)
    if (typeof updateTargetPowerArc === 'function') {
        updateTargetPowerArc();
    }
}

/**
 * 세그먼트 변경 시 속도계 목표값 업데이트 (Bluetooth 개인훈련 대시보드 전용)
 * 인도어 대시보드의 applySegmentTarget 로직을 참고하여 독립적으로 구현
 * 다른 화면과 독립적으로 작동
 * @param {number} segmentIndex - 현재 세그먼트 인덱스
 */
function updateSpeedometerTargetForSegment(segmentIndex) {
    // Bluetooth 개인훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    try {
        // Firebase status에서 세그먼트 정보 우선 확인
        const status = firebaseStatus || {};
        let targetType = 'ftp_pct';
        let targetValue = null;
        
        // 1순위: Firebase status에서 받은 값 사용
        if (status.segmentTargetType && status.segmentTargetValue !== undefined) {
            targetType = status.segmentTargetType;
            targetValue = status.segmentTargetValue;
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] Firebase status 값 사용 - 타입:', targetType, '값:', targetValue);
        } 
        // 2순위: window.currentWorkout에서 가져온 값 사용
        else {
            const workout = window.currentWorkout;
            if (!workout || !workout.segments || workout.segments.length === 0) {
                console.warn('[updateSpeedometerTargetForSegment] 워크아웃 또는 세그먼트가 없습니다.');
                return;
            }
            
            // 세그먼트 인덱스 유효성 확인
            if (segmentIndex < 0 || segmentIndex >= workout.segments.length) {
                console.warn('[updateSpeedometerTargetForSegment] 유효하지 않은 세그먼트 인덱스:', segmentIndex);
                return;
            }
            
            const seg = workout.segments[segmentIndex];
            if (!seg) {
                console.warn('[updateSpeedometerTargetForSegment] 세그먼트 데이터가 없습니다. 인덱스:', segmentIndex);
                return;
            }
            
            targetType = seg.target_type || 'ftp_pct';
            targetValue = seg.target_value;
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] window.currentWorkout 값 사용 - 타입:', targetType, '값:', targetValue);
        }
        
        // targetValue가 null이면 기본값 사용
        if (targetValue === null || targetValue === undefined) {
            console.warn('[updateSpeedometerTargetForSegment] targetValue가 없습니다. 기본값 사용');
            targetValue = targetType === 'cadence_rpm' ? 90 : 100;
        }
        
        const ftp = userFTP || window.currentUser?.ftp || 200;
        
        // 속도계 UI 요소 가져오기
        const targetLabelEl = __indivEl('ui-target-label');
        const targetPowerEl = __indivEl('ui-target-power');
        const targetRpmUnitEl = __indivEl('ui-target-rpm-unit');
        
        if (!targetPowerEl) {
            console.warn('[updateSpeedometerTargetForSegment] ui-target-power 요소를 찾을 수 없습니다.');
            return;
        }
        
        // 강도 조절 비율 적용
        const intensityAdjustment = indivEffectiveAdj();
        
        // 세그먼트 타입에 따라 목표값 계산 및 표시
        if (targetType === 'cadence_rpm') {
            // cadence_rpm 타입: 목표 파워값 자리에 RPM 값 표시
            const targetRpm = Number(targetValue) || 0;
            
            if (targetLabelEl) {
                targetLabelEl.textContent = 'CADENCE';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            targetPowerEl.textContent = targetRpm > 0 ? String(Math.round(targetRpm)) : '0';
            targetPowerEl.setAttribute('fill', '#ef4444'); // 빨강색
            
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] cadence_rpm 타입 - RPM:', targetRpm);
            
        } else if (targetType === 'dual') {
            // dual 타입: FTP%와 RPM 모두 표시
            let ftpPercent = 100;
            let targetRpm = 0;
            
            const dualDelim2 = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
            if (dualDelim2 && typeof targetValue === 'string') {
                const parts = targetValue.split(dualDelim2).map(s => s.trim());
                if (parts.length >= 2) {
                    ftpPercent = Number(parts[0]) || 100;
                    targetRpm = Number(parts[1]) || 0;
                } else if (parts.length === 1) {
                    ftpPercent = Number(parts[0]) || 100;
                }
            } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
                ftpPercent = Number(targetValue[0]) || 100;
                targetRpm = Number(targetValue[1]) || 0;
            }
            
            // 목표 파워 계산
            const baseTargetPower = Math.round(ftp * (ftpPercent / 100));
            const adjustedTargetPower = Math.round(baseTargetPower * intensityAdjustment);
            
            // TARGET 라벨에 RPM 표시
            if (targetRpm > 0 && targetLabelEl) {
                targetLabelEl.textContent = '';
                targetLabelEl.setAttribute('fill', '#ef4444');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93'); // 고정
                
                // 기존 tspan 제거
                while (targetLabelEl.firstChild) {
                    targetLabelEl.removeChild(targetLabelEl.firstChild);
                }
                
                // RPM 숫자와 단위 추가
                const tspanNumber = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                tspanNumber.setAttribute('fill', '#ef4444');
                tspanNumber.textContent = String(Math.round(targetRpm));
                targetLabelEl.appendChild(tspanNumber);
                
                const tspanUnit = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                tspanUnit.setAttribute('fill', '#888');
                tspanUnit.textContent = ' RPM';
                targetLabelEl.appendChild(tspanUnit);
            } else {
                if (targetLabelEl) {
                    targetLabelEl.textContent = 'TARGET';
                    targetLabelEl.setAttribute('fill', '#888');
                    targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
                }
            }
            
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
            
            // window.liveData에 목표 파워 저장
            if (window.liveData) {
                window.liveData.targetPower = adjustedTargetPower;
            }
            
            // ErgController를 사용하여 목표 파워 자동 설정 (ERG 모드 활성화 시)
            if (window.ergController && window.ergController.state.enabled && adjustedTargetPower > 0) {
                window.ergController.setTargetPower(adjustedTargetPower).catch(err => {
                    console.warn('[updateSpeedometerTargetForSegment] ErgController 목표 파워 설정 실패:', err);
                });
            }
            
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] dual 타입 - FTP%:', ftpPercent, 'RPM:', targetRpm, 'Power:', adjustedTargetPower);
            
        } else if (targetType === 'ftp_pctz') {
            let minPercent = 60;
            let maxPercent = 75;
            const pctzDelim2 = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
            if (pctzDelim2 && typeof targetValue === 'string') {
                const parts = targetValue.split(pctzDelim2).map(s => s.trim());
                if (parts.length >= 2) {
                    minPercent = Number(parts[0]) || 60;
                    maxPercent = Number(parts[1]) || 75;
                } else if (parts.length === 1) {
                    minPercent = Number(parts[0]) || 60;
                }
            } else if (typeof targetValue === 'string' && targetValue.includes(',')) {
                const parts = targetValue.split(',').map(s => s.trim());
                if (parts.length >= 2) {
                    minPercent = Number(parts[0]) || 60;
                    maxPercent = Number(parts[1]) || 75;
                }
            } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
                minPercent = Number(targetValue[0]) || 60;
                maxPercent = Number(targetValue[1]) || 75;
            }
            
            // 존 상·하한의 중간값을 목표로(2026-10-18, 이전: 하한값)
            const baseTargetPower = Math.round(ftp * (indivPctzMidPercent({ min: minPercent, max: maxPercent }) / 100));
            const adjustedTargetPower = Math.round(baseTargetPower * intensityAdjustment);
            
            // 상·하한값 저장 (존 원호 표시용)
            const baseMaxPower = Math.round(ftp * (maxPercent / 100));
            window.currentSegmentMaxPower = Math.round(baseMaxPower * intensityAdjustment);
            window.currentSegmentMinPower = Math.round(ftp * (minPercent / 100) * intensityAdjustment);
            
            if (targetLabelEl) {
                targetLabelEl.textContent = 'TARGET';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
            
            // window.liveData에 목표 파워 저장
            if (window.liveData) {
                window.liveData.targetPower = adjustedTargetPower;
            }
            
            // ErgController를 사용하여 목표 파워 자동 설정 (ERG 모드 활성화 시)
            if (window.ergController && window.ergController.state.enabled && adjustedTargetPower > 0) {
                window.ergController.setTargetPower(adjustedTargetPower).catch(err => {
                    console.warn('[updateSpeedometerTargetForSegment] ErgController 목표 파워 설정 실패:', err);
                });
            }
            
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] ftp_pctz 타입 - 하한:', minPercent, '상한:', maxPercent, 'Power:', adjustedTargetPower);
            
        } else {
            // ftp_pct 타입 (기본)
            const ftpPercent = Number(targetValue) || 100;
            const baseTargetPower = Math.round(ftp * (ftpPercent / 100));
            const adjustedTargetPower = Math.round(baseTargetPower * intensityAdjustment);
            
            if (targetLabelEl) {
                targetLabelEl.textContent = 'TARGET';
                targetLabelEl.setAttribute('fill', '#888');
                targetLabelEl.setAttribute('font-size', '6'); targetLabelEl.setAttribute('y', '93');
            }
            if (targetRpmUnitEl) {
                targetRpmUnitEl.style.display = 'none';
            }
            
            targetPowerEl.textContent = String(adjustedTargetPower);
            targetPowerEl.setAttribute('fill', '#ff8c00'); // 주황색
            
            // window.liveData에 목표 파워 저장
            if (window.liveData) {
                window.liveData.targetPower = adjustedTargetPower;
            }
            
            // ErgController를 사용하여 목표 파워 자동 설정 (ERG 모드 활성화 시)
            if (window.ergController && window.ergController.state.enabled && adjustedTargetPower > 0) {
                window.ergController.setTargetPower(adjustedTargetPower).catch(err => {
                    console.warn('[updateSpeedometerTargetForSegment] ErgController 목표 파워 설정 실패:', err);
                });
            }
            
            if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerTargetForSegment] ftp_pct 타입 - FTP%:', ftpPercent, 'Power:', adjustedTargetPower);
        }
        
        // cadence_rpm 타입의 경우 목표 파워는 0이므로 ErgController 호출하지 않음
        
        // 목표 파워 원호 업데이트
        if (typeof updateTargetPowerArc === 'function') {
            updateTargetPowerArc();
        }
        
    } catch (error) {
        console.error('[updateSpeedometerTargetForSegment] 오류:', error);
    }
}

/**
 * 속도계 하단 세그먼트 정보 업데이트 (Bluetooth 개인훈련 대시보드 전용)
 * 현재 파워값 하단에 현재 진행 세그먼트 정보를 표시
 * 인도어 대시보드의 applySegmentTarget 로직을 참고하여 독립적으로 구현
 * 다른 화면과 독립적으로 작동
 */
function updateSpeedometerSegmentInfo() {
    // Bluetooth 개인훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    // 2026-11-05: 그래프 하단 "현재 세그먼트 >> 다음 세그먼트" (속도계 안의 세그먼트 문구는 숨김)
    try {
        const flowEl = __indivEl('segment-flow');
        if (flowEl && typeof window.stelvioSegmentFlowText === 'function') {
            const segs = window.currentWorkout && window.currentWorkout.segments;
            flowEl.textContent = segs && segs.length ? window.stelvioSegmentFlowText(segs, Math.max(0, currentSegmentIndex)) : '';
        }
    } catch (e) { /* ignore */ }

    const segmentInfoEl = __indivEl('segment-info');
    if (!segmentInfoEl) {
        return;
    }
    // 통합 블루투스 개인훈련: 세그먼트 표시 1/3 축소 (27→9)
    const segmentInfoFontSize = __indivIdPrefix ? '9' : '5.4';

    try {
        // 현재 상태 확인
        const status = firebaseStatus || { state: 'idle' };
        const currentState = status.state || 'idle';
        
        // 훈련이 실행 중이 아니면 기본 메시지 표시
        if (currentState !== 'running') {
            if (currentState === 'paused') {
                segmentInfoEl.textContent = '일시정지';
            } else {
                segmentInfoEl.textContent = '대기 중';
            }
            segmentInfoEl.setAttribute('fill', '#fff'); // 흰색
            segmentInfoEl.setAttribute('font-size', segmentInfoFontSize); // 60% 축소
            return;
        }
        
        // 현재 세그먼트 정보 가져오기
        const currentSeg = getCurrentSegment();
        if (!currentSeg) {
            // 세그먼트 정보가 없으면 Firebase status에서 받은 정보로 표시
            if (status.segmentTargetType && status.segmentTargetValue !== undefined) {
                const segmentText = formatSegmentInfo(status.segmentTargetType, status.segmentTargetValue);
                segmentInfoEl.textContent = segmentText;
                segmentInfoEl.setAttribute('fill', '#fff'); // 흰색
                segmentInfoEl.setAttribute('font-size', segmentInfoFontSize); // 60% 축소
            } else {
                segmentInfoEl.textContent = '준비 중';
                segmentInfoEl.setAttribute('fill', '#fff'); // 흰색
                segmentInfoEl.setAttribute('font-size', segmentInfoFontSize); // 60% 축소
            }
            return;
        }
        
        // 세그먼트 타입과 값 가져오기 (인도어 대시보드 로직 참고)
        const targetType = status.segmentTargetType || currentSeg.target_type || 'ftp_pct';
        const targetValue = status.segmentTargetValue !== undefined ? status.segmentTargetValue : currentSeg.target_value;
        
        // 세그먼트 이름 가져오기 (인도어 대시보드와 동일한 방식)
        const segmentName = currentSeg.label || currentSeg.name || currentSeg.segment_type || `세그먼트 ${currentSegmentIndex + 1}`;
        
        // target_type에 따라 세그먼트 정보 텍스트 구성 (인도어 대시보드 로직 참고)
        let segmentText = '';
        
        if (targetType === 'cadence_rpm') {
            // cadence_rpm 타입: "세그먼트 이름 - RPM 값"
            const targetRpm = Number(targetValue) || 0;
            segmentText = `${segmentName} RPM ${targetRpm}`;
        } else if (targetType === 'dual') {
            // dual 타입: "세그먼트 이름 - FTP 값% / RPM 값"
            let ftpPercent = 100;
            let targetRpm = 0;
            
            const dualSep2 = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
            if (dualSep2 && typeof targetValue === 'string') {
                const parts = targetValue.split(dualSep2).map(s => s.trim());
                if (parts.length >= 2) {
                    ftpPercent = Number(parts[0]) || 100;
                    targetRpm = Number(parts[1]) || 0;
                } else if (parts.length === 1) {
                    ftpPercent = Number(parts[0]) || 100;
                }
            } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
                ftpPercent = Number(targetValue[0]) || 100;
                targetRpm = Number(targetValue[1]) || 0;
            }
            
            segmentText = `${segmentName} FTP ${ftpPercent}% / RPM ${targetRpm || 0}`;
        } else if (targetType === 'ftp_pctz') {
            // 존 타입: "세그먼트 이름 - FTP 56 ~ 76%" (2026-10-18: "56~76"을 숫자로 읽지 못해 FTP 100%로 표시되던 오류 수정)
            const range = indivParsePctzRange(targetValue);
            segmentText = `${segmentName} FTP ${range.min} ~ ${range.max}%`;
        } else {
            // ftp_pct 타입: "세그먼트 이름 - FTP 값%"
            const ftpPercent = Number(targetValue) || 100;
            segmentText = `${segmentName} FTP ${ftpPercent}%`;
        }
        // 2026-11-01: 세그먼트 시간 — 예: SST FTP 80% (5분)
        const segSec = Math.max(0, Math.round(Number(currentSeg.duration_sec != null ? currentSeg.duration_sec : currentSeg.duration) || 0));
        if (segSec > 0) {
            const sm = Math.floor(segSec / 60), sr = segSec % 60;
            segmentText += ' (' + (!sm ? sr + '초' : (sr ? sm + '분 ' + sr + '초' : sm + '분')) + ')';
        }
        
        // 표시
        segmentInfoEl.textContent = segmentText;
        segmentInfoEl.setAttribute('fill', '#fff'); // 흰색
        segmentInfoEl.setAttribute('font-size', segmentInfoFontSize); // 60% 축소
        
        if (__stelvioBtIndivVerboseLog()) console.log('[updateSpeedometerSegmentInfo] 세그먼트 정보 업데이트:', segmentText, '타입:', targetType, '값:', targetValue);
        
    } catch (error) {
        console.error('[updateSpeedometerSegmentInfo] 오류:', error);
        const errSegmentInfoEl = __indivEl('segment-info');
        if (errSegmentInfoEl) {
            errSegmentInfoEl.textContent = '준비 중';
            errSegmentInfoEl.setAttribute('fill', '#fff'); // 흰색
            errSegmentInfoEl.setAttribute('font-size', segmentInfoFontSize); // 60% 축소
        }
    }
}

/**
 * 마지막 세그먼트인지 확인 (Bluetooth 개인훈련 대시보드 전용)
 * @param {Object} status - Firebase status 객체
 * @returns {boolean} 마지막 세그먼트이면 true
 */
function checkIsLastSegment(status) {
    // 워크아웃이 없으면 false
    if (!window.currentWorkout || !window.currentWorkout.segments || window.currentWorkout.segments.length === 0) {
        return false;
    }
    
    const totalSegments = window.currentWorkout.segments.length;
    const lastSegmentIndex = totalSegments > 0 ? totalSegments - 1 : -1;
    
    // 현재 세그먼트 인덱스 확인
    const currentSegIdx = status.segmentIndex !== undefined ? status.segmentIndex : currentSegmentIndex;
    
    // 현재 세그먼트가 마지막 세그먼트인지 확인
    return currentSegIdx === lastSegmentIndex && currentSegIdx >= 0;
}

/**
 * 모든 세그먼트 완료 여부 확인 (Bluetooth 개인훈련 대시보드 전용)
 * @param {Object} status - Firebase status 객체
 * @param {string} currentState - 현재 훈련 상태
 * @param {number} currentSegmentIndex - 현재 세그먼트 인덱스
 * @returns {boolean} 모든 세그먼트가 완료되었으면 true
 */
function checkAllSegmentsComplete(status, currentState, currentSegmentIndex) {
    // 훈련이 실행 중이 아니면 완료로 간주하지 않음
    if (currentState !== 'running' && currentState !== 'finished') {
        return false;
    }
    
    // Firebase 상태가 'finished'이면 완료
    if (currentState === 'finished' || status.state === 'finished') {
        return true;
    }
    
    // 워크아웃이 없으면 완료로 간주하지 않음
    if (!window.currentWorkout || !window.currentWorkout.segments || window.currentWorkout.segments.length === 0) {
        return false;
    }
    
    const totalSegments = window.currentWorkout.segments.length;
    const lastSegmentIndex = totalSegments > 0 ? totalSegments - 1 : -1;
    
    // 현재 세그먼트 인덱스가 마지막 세그먼트를 넘었으면 완료
    if (currentSegmentIndex > lastSegmentIndex) {
        return true;
    }
    
    // 마지막 세그먼트이고 남은 시간이 0 이하인 경우 완료
    if (currentSegmentIndex === lastSegmentIndex) {
        // segmentRemainingSec 확인
        if (status.segmentRemainingSec !== undefined && status.segmentRemainingSec !== null && status.segmentRemainingSec <= 0) {
            return true;
        }
        // segmentRemainingTime 확인
        if (status.segmentRemainingTime !== undefined && status.segmentRemainingTime !== null && status.segmentRemainingTime <= 0) {
            return true;
        }
        // Coach 가 기록한 구간 내 경과가 있으면 그것이 기준(Coach 공백 뒤 로컬 시계는 앞서 있음)
        const seElapsed = status.segmentElapsedSec;
        if (seElapsed !== undefined && seElapsed !== null && Number.isFinite(Number(seElapsed))) {
            const segC = window.currentWorkout.segments[currentSegmentIndex];
            const durC = segC ? Number(segC.duration_sec || segC.duration) || 0 : 0;
            return durC > 0 && Number(seElapsed) >= durC;
        }
        // 로컬 시간으로 계산
        if (bluetoothIndividualSegmentStartTime) {
            const currentSegment = window.currentWorkout.segments[currentSegmentIndex];
            if (currentSegment) {
                const segDuration = currentSegment.duration_sec || currentSegment.duration || 0;
                const now = Date.now();
                const elapsed = Math.floor((now - bluetoothIndividualSegmentStartTime) / 1000);
                if (elapsed >= segDuration) {
                    return true;
                }
            }
        }
    }
    
    return false;
}

/**
 * 세그먼트 목표값을 표시 형식으로 변환 (Bluetooth 개인훈련 대시보드 전용)
 * 인도어 대시보드의 applySegmentTarget 로직을 참고하여 독립적으로 구현
 * @param {string} targetType - 세그먼트 타입 (ftp_pct, dual, cadence_rpm, ftp_pctz)
 * @param {any} targetValue - 세그먼트 목표값
 * @returns {string} 표시할 텍스트
 */
function formatSegmentInfo(targetType, targetValue) {
    if (!targetType || targetValue === undefined || targetValue === null) {
        return '준비 중';
    }
    
    // target_type에 따라 표시 형식 결정
    if (targetType === 'ftp_pct') {
        // FTP 퍼센트: "FTP 60%"
        const percent = Number(targetValue) || 100;
        return `FTP ${percent}%`;
    } else if (targetType === 'dual') {
        // Dual 타입: "FTP 값% / RPM 값" 형식
        let ftpPercent = 100;
        let targetRpm = 0;
        
        // target_value 파싱 ("~" 또는 "/" 지원)
        const dualSepParsed = (typeof targetValue === 'string' && (targetValue.includes('~') || targetValue.includes('/'))) ? (targetValue.includes('~') ? '~' : '/') : null;
        if (dualSepParsed && typeof targetValue === 'string') {
            const parts = targetValue.split(dualSepParsed).map(s => s.trim());
            if (parts.length >= 2) {
                ftpPercent = Number(parts[0]) || 100;
                targetRpm = Number(parts[1]) || 0;
            } else if (parts.length === 1) {
                ftpPercent = Number(parts[0]) || 100;
            }
        } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
            ftpPercent = Number(targetValue[0]) || 100;
            targetRpm = Number(targetValue[1]) || 0;
        } else if (typeof targetValue === 'number') {
            // 숫자로 저장된 경우 처리
            const numValue = targetValue;
            if (numValue > 1000 && numValue < 1000000) {
                const str = String(numValue);
                if (str.length >= 4) {
                    const ftpPart = str.slice(0, -3);
                    const rpmPart = str.slice(-3);
                    ftpPercent = Number(ftpPart) || 100;
                    targetRpm = Number(rpmPart) || 0;
                }
            } else {
                ftpPercent = numValue <= 1000 ? numValue : 100;
            }
        }
        
        return `FTP ${ftpPercent}% / RPM ${targetRpm || 0}`;
    } else if (targetType === 'cadence_rpm') {
        // RPM: "RPM 90"
        const rpm = Number(targetValue) || 0;
        return `RPM ${rpm}`;
    } else if (targetType === 'ftp_pctz') {
        // FTP 퍼센트 존: "FTP 60-75%" 형식
        let minPercent = 60;
        let maxPercent = 75;
        const pctzSep3 = typeof targetValue === 'string' ? (targetValue.includes('~') ? '~' : (targetValue.includes('/') ? '/' : null)) : null;
        if (pctzSep3 && typeof targetValue === 'string') {
            const parts = targetValue.split(pctzSep3).map(s => s.trim());
            if (parts.length >= 2) {
                minPercent = Number(parts[0]) || 60;
                maxPercent = Number(parts[1]) || 75;
            }
        } else if (typeof targetValue === 'string' && targetValue.includes(',')) {
            const parts = targetValue.split(',').map(s => s.trim());
            if (parts.length >= 2) {
                minPercent = Number(parts[0]) || 60;
                maxPercent = Number(parts[1]) || 75;
            }
        } else if (Array.isArray(targetValue) && targetValue.length >= 2) {
            minPercent = Number(targetValue[0]) || 60;
            maxPercent = Number(targetValue[1]) || 75;
        }
        
        return `FTP ${minPercent} ~ ${maxPercent}%`;
    } else {
        // 알 수 없는 타입: 기본값 표시
        const segIdx = (currentSegmentIndex >= 0 ? currentSegmentIndex + 1 : 1);
        return `Segment ${segIdx}`;
    }
}

/**
 * 현재 진행 중인 세그먼트 정보 가져오기
 * @returns {Object|null} 현재 세그먼트 객체 또는 null
 */
function getCurrentSegment() {
    // 세그먼트 인덱스 확인
    // currentSegmentIndex가 -1인 것은 훈련이 시작되지 않았을 때 정상 상태이므로 조용히 처리
    if (currentSegmentIndex < 0) {
        // 디버그 모드에서만 로그 출력 (훈련 시작 전에는 정상적인 상태)
        if (window.DEBUG_MODE) {
            console.log('[getCurrentSegment] 현재 세그먼트 인덱스가 유효하지 않음 (훈련 시작 전):', currentSegmentIndex);
        }
        return null;
    }
    
    // 워크아웃 데이터 확인
    if (!window.currentWorkout || !window.currentWorkout.segments || window.currentWorkout.segments.length === 0) {
        if (__stelvioBtIndivVerboseLog()) console.log('[getCurrentSegment] 워크아웃 데이터가 없음');
        return null;
    }
    
    // 세그먼트 인덱스 범위 확인
    if (currentSegmentIndex >= window.currentWorkout.segments.length) {
        console.warn('[getCurrentSegment] 세그먼트 인덱스가 범위를 벗어남:', currentSegmentIndex, '세그먼트 개수:', window.currentWorkout.segments.length);
        return null;
    }
    
    const segment = window.currentWorkout.segments[currentSegmentIndex];
    if (!segment) {
        console.warn('[getCurrentSegment] 세그먼트 데이터가 없음. 인덱스:', currentSegmentIndex);
        return null;
    }
    
    return segment;
}

/**
 * 현재 세그먼트 정보를 로그로 출력 (디버깅용)
 */
function logCurrentSegmentInfo() {
    const segment = getCurrentSegment();
    if (segment) {
        console.log('[현재 세그먼트 정보]', {
            index: currentSegmentIndex,
            target_type: segment.target_type,
            target_value: segment.target_value,
            duration_sec: segment.duration_sec || segment.duration,
            segment_type: segment.segment_type,
            name: segment.name
        });
    } else {
        console.log('[현재 세그먼트 정보] 세그먼트를 찾을 수 없음');
    }
}

// 세그먼트 그래프 업데이트 함수
let mascotAnimationInterval = null; // 마스코트 애니메이션 인터벌
// 펄스 인터벌은 최초 1회만 생성되므로, 최신 세그먼트 인덱스를 별도로 보관해 매 프레임 참조
let pulseGraphSegmentIndex = -1;

function updateSegmentGraph(segments, currentSegmentIndex = -1) {
    if (!segments || segments.length === 0) return;
    pulseGraphSegmentIndex = currentSegmentIndex;
    
    // workoutManager.js의 drawSegmentGraph 함수 사용
    if (typeof drawSegmentGraph === 'function') {
        // 컨테이너 크기가 확정된 후 그래프 그리기
        const drawGraph = () => {
            const canvas = __indivEl('individualSegmentGraph');
            if (!canvas) {
                console.warn('[updateSegmentGraph] Canvas 요소를 찾을 수 없습니다.');
                return;
            }
            
            const container = canvas.parentElement;
            if (!container) {
                console.warn('[updateSegmentGraph] 컨테이너 요소를 찾을 수 없습니다.');
                return;
            }
            
            // 컨테이너가 실제 높이를 가지도록 대기
            if (container.clientHeight === 0) {
                // 컨테이너가 아직 준비되지 않았으면 다시 시도
                setTimeout(drawGraph, 50);
                return;
            }
            
            // 그래프 그리기 (경과시간 전달) — 통합 화면은 canvas.id가 'indiv-individualSegmentGraph'
            const elapsedTime = window.lastElapsedTime || 0;
            const canvasId = canvas.id || 'individualSegmentGraph';
            drawSegmentGraph(segments, currentSegmentIndex, canvasId, elapsedTime);
            
            // 펄스 애니메이션을 위한 주기적 그래프 재그리기 (훈련 중일 때만)
            // drawGraph가 실행된 후에 펄스 애니메이션 시작 여부 확인
            const checkAndStartPulseAnimation = () => {
                const currentState = window.currentTrainingState || 'idle';
                if (currentState === 'running') {
                    // 이미 인터벌이 실행 중이면 재시작하지 않음 (핵심 최적화)
                    if (mascotAnimationInterval) {
                        return;
                    }
                    
                    // 100ms마다 그래프를 다시 그려서 펄스 애니메이션 효과
                    mascotAnimationInterval = setInterval(() => {
                        if (document.hidden) return; // 화면 꺼짐/백그라운드에서는 캔버스 리드로 생략
                        // 상태를 다시 확인 (훈련 중인지)
                        const isRunning = window.currentTrainingState === 'running';
                        if (window.currentWorkout && window.currentWorkout.segments && isRunning) {
                            const elapsedTime = window.lastElapsedTime || 0;
                            // 최신 세그먼트 인덱스 사용 (클로저의 최초 인덱스 고정 → 첫 세그먼트 네온 고정 버그 방지)
                            drawSegmentGraph(window.currentWorkout.segments, pulseGraphSegmentIndex, canvasId, elapsedTime);
                        } else {
                            // 훈련이 종료되면 애니메이션 중지
                            if (mascotAnimationInterval) {
                                clearInterval(mascotAnimationInterval);
                                mascotAnimationInterval = null;
                            }
                        }
                    }, 100);
                } else {
                    // 훈련이 실행 중이 아니면 애니메이션 중지
                    if (mascotAnimationInterval) {
                        clearInterval(mascotAnimationInterval);
                        mascotAnimationInterval = null;
                    }
                }
            };
            
            // drawGraph 실행 후 펄스 애니메이션 확인
            setTimeout(checkAndStartPulseAnimation, 50);
        };
        
        // DOM이 준비될 때까지 대기 후 그리기
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                setTimeout(drawGraph, 150);
            });
        } else {
            // DOM이 이미 로드되었으면 바로 실행 (약간의 지연으로 레이아웃 안정화)
            setTimeout(drawGraph, 150);
        }
        
        // 마스코트 펄스 애니메이션은 drawGraph 함수 내부에서 처리됨 (컨테이너 준비 후 시작)
    } else {
        console.warn('[Bluetooth 개인 훈련] drawSegmentGraph 함수를 찾을 수 없습니다.');
    }
}

// 속도계 눈금 생성 함수 (Indoor Training 스타일)
function generateGaugeTicks() {
    const centerX = 100;
    const centerY = 140;
    const radius = 80;
    const innerRadius = radius - 10; // 눈금 안쪽 시작점
    
    let ticksHTML = '';
    
    // 주눈금: 0, 1, 2, 3, 4, 5, 6 (총 7개)
    // 각도: 180도(왼쪽 상단, 0)에서 270도(위쪽)를 거쳐 360도(0도, 오른쪽 상단, 6)까지 180도 범위
    // 주눈금 간격: 180도 / 6 = 30도
    
    // 모든 눈금 생성 (주눈금 + 보조눈금)
    for (let i = 0; i <= 24; i++) { // 0~24 (주눈금 7개 + 보조눈금 18개 = 총 25개)
        const isMajor = i % 4 === 0; // 4 간격마다 주눈금 (0, 4, 8, 12, 16, 20, 24)
        
        // 각도 계산: 180도에서 시작하여 270도를 거쳐 360도(0도)까지 (위쪽 반원)
        // i=0 → 180도 (왼쪽 상단), i=12 → 270도 (위쪽), i=24 → 360도(0도) (오른쪽 상단)
        // 180도에서 시작하여 270도를 거쳐 360도(0도)로 가는 경로 (총 180도 범위)
        // 각도가 증가하는 방향: 180 → 270 → 360(0)
        let angle = 180 + (i / 24) * 180; // 180도에서 시작하여 360도까지
        if (angle >= 360) angle = angle % 360; // 360도는 0도로 변환
        const rad = (angle * Math.PI) / 180;
        
        // 눈금 위치 계산
        const x1 = centerX + innerRadius * Math.cos(rad);
        const y1 = centerY + innerRadius * Math.sin(rad);
        
        // 주눈금은 길게, 보조눈금은 짧게
        const tickLength = isMajor ? 14 : 7;
        const x2 = centerX + (innerRadius + tickLength) * Math.cos(rad);
        const y2 = centerY + (innerRadius + tickLength) * Math.sin(rad);
        
        // 흰색 눈금
        ticksHTML += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" 
                            stroke="#ffffff" 
                            stroke-width="${isMajor ? 2.5 : 1.5}"/>`;
    }
    
    return ticksHTML;
}

// 속도계 레이블 생성 함수 (Indoor Training 스타일)
function generateGaugeLabels() {
    const centerX = 100;
    const centerY = 140;
    const radius = 80;
    const labelRadius = radius + 18; // 레이블 위치 (원 바깥쪽)
    
    let labelsHTML = '';
    
    // FTP 배수 정의
    const multipliers = [
        { index: 0, mult: 0, color: '#ffffff' },
        { index: 1, mult: 0.33, color: '#ffffff' },
        { index: 2, mult: 0.67, color: '#ffffff' },
        { index: 3, mult: 1, color: '#ef4444' }, // 빨강색
        { index: 4, mult: 1.33, color: '#ffffff' },
        { index: 5, mult: 1.67, color: '#ffffff' },
        { index: 6, mult: 2, color: '#ffffff' }
    ];
    
    // 주눈금 레이블 생성 (7개)
    multipliers.forEach((item, i) => {
        // 각도 계산: 180도에서 270도를 거쳐 360도(0도)까지 (위쪽 반원)
        // i=0 → 180도 (왼쪽 상단), i=3 → 270도 (위쪽), i=6 → 360도(0도) (오른쪽 상단)
        // 각도가 증가하는 방향: 180 → 270 → 360(0)
        let angle = 180 + (i / 6) * 180; // 180도에서 시작하여 360도까지
        if (angle >= 360) angle = angle % 360; // 360도는 0도로 변환
        const rad = (angle * Math.PI) / 180;
        
        // 레이블 위치 계산
        const x = centerX + labelRadius * Math.cos(rad);
        const y = centerY + labelRadius * Math.sin(rad);
        
        // FTP 값을 곱한 값 계산 (정수만 표기)
        const value = Math.round(userFTP * item.mult);
        const labelText = value === 0 ? '0 w' : String(value);
        
        // 레이블 생성 (정수값만 표기, 9시 방향 0 → 0 w)
        labelsHTML += `<text x="${x}" y="${y}" 
                             text-anchor="middle" 
                             dominant-baseline="middle"
                             fill="${item.color}" 
                             font-size="10" 
                             font-weight="600">${labelText}</text>`;
    });
    
    return labelsHTML;
}

// 속도계 눈금 및 레이블 업데이트 함수
function updateGaugeTicksAndLabels() {
    const ticksGroup = __indivEl('gauge-ticks');
    const labelsGroup = __indivEl('gauge-labels');
    
    if (!ticksGroup) {
        console.warn('[BluetoothIndividual] gauge-ticks 요소를 찾을 수 없습니다.');
        return;
    }
    
    if (!labelsGroup) {
        console.warn('[BluetoothIndividual] gauge-labels 요소를 찾을 수 없습니다.');
        return;
    }
    
    // 눈금 생성 및 표시
    const ticksHTML = generateGaugeTicks();
    if (ticksHTML) {
        ticksGroup.innerHTML = ticksHTML;
        if (__stelvioBtIndivVerboseLog()) console.log('[BluetoothIndividual] 속도계 눈금 생성 완료:', ticksHTML.length, '문자');
    }
    // generateGaugeTicks()는 항상 문자열을 반환하므로 else 경고는 불필요
    
    // 레이블 생성 및 표시
    const labelsHTML = generateGaugeLabels();
    if (labelsHTML) {
        labelsGroup.innerHTML = labelsHTML;
        if (__stelvioBtIndivVerboseLog()) console.log('[BluetoothIndividual] 속도계 레이블 생성 완료:', labelsHTML.length, '문자');
    }
    // generateGaugeLabels()는 항상 문자열을 반환하므로 else 경고는 불필요
    
    // 눈금과 레이블이 표시되도록 스타일 확인
    if (ticksGroup) {
        ticksGroup.style.display = '';
        ticksGroup.style.visibility = '';
        ticksGroup.style.opacity = '';
    }
    
    if (labelsGroup) {
        labelsGroup.style.display = '';
        labelsGroup.style.visibility = '';
        labelsGroup.style.opacity = '';
    }
    
    // 속도계 센서 눈금 레이블 (0~120 km/h, 안쪽, TARGET 스타일)
    const speedLabelsGroup = __indivEl('gauge-speed-labels');
    if (speedLabelsGroup) {
        speedLabelsGroup.innerHTML = generateIndivSpeedLabels();
    }
}

/** 속도계 센서 눈금 레이블 (0~120 km/h, 위쪽 반원 안쪽, TARGET 스타일) */
function generateIndivSpeedLabels() {
    const centerX = 100;
    const centerY = 140;
    const innerLabelRadius = 60;
    const speedValues = [0, 20, 40, 60, 80, 100, 120];
    var html = '';
    speedValues.forEach(function (val, i) {
        // 위쪽 반원: 우측(3시,0°) → 12시(270°) → 좌측(9시,180°)
        const angleDeg = 360 - (i / 6) * 180;
        const rad = (angleDeg * Math.PI) / 180;
        const x = centerX + innerLabelRadius * Math.cos(rad);
        const y = centerY + innerLabelRadius * Math.sin(rad);
        const labelText = val === 0 ? '0 km/h' : String(val);
        html += '<text x="' + x + '" y="' + y + '" text-anchor="middle" dominant-baseline="middle" fill="#4595e6" font-size="6">' + labelText + '</text>';
    });
    return html;
}

/** 블루투스 개인훈련 속도계 원호 업데이트 (0~120 km/h, 우측→좌측, 끝점 Dot + 속도값) — 모바일 updateMobileSpeedArc와 동일 로직 */
function updateIndivSpeedArc() {
    var arc = __indivEl('gauge-speed-arc');
    var dot = __indivEl('gauge-speed-dot');
    var dotValue = __indivEl('gauge-speed-dot-value');
    if (!arc) return;
    var SPEED_STALE_MS = 5000;  // 속도 수초 이상 없을 때 0 (깜빡임 방지)
    var speedKmh = Number(window.liveData && window.liveData.speed);
    var lastUpdate = window._lastSpeedUpdateTime;
    var isStale = speedKmh > 0 && (!lastUpdate || (Date.now() - lastUpdate) > SPEED_STALE_MS);
    if (isStale) {
        speedKmh = 0;
        if (window.liveData) window.liveData.speed = 0;
    }
    var hasValidSpeed = speedKmh != null && !Number.isNaN(speedKmh) && speedKmh >= 0;
    var displaySpeed = hasValidSpeed ? speedKmh : 0;
    var totalLen = Math.PI * 80;
    var ratio = hasValidSpeed ? Math.min(Math.max(speedKmh / 120, 0), 1) : 0;
    var filledLen = totalLen * ratio;
    // style 값은 브라우저가 정규화해 돌려줘 DOM 비교가 항상 어긋난다 → 마지막에 쓴 값을 요소에 기억(이 원호는 여기서만 씀)
    var dOff = String(totalLen - filledLen);
    if (arc.__do !== dOff) { arc.__do = dOff; arc.style.strokeDasharray = totalLen + ' ' + totalLen; arc.style.strokeDashoffset = dOff; }
    if (dot && dotValue) {
        var angleDeg = 360 - ratio * 180;
        var rad = (angleDeg * Math.PI) / 180;
        var cx = 100 + 80 * Math.cos(rad);
        var cy = 140 + 80 * Math.sin(rad);
        window.__sa(dot, 'cx', cx);
        window.__sa(dot, 'cy', cy);
        window.__sa(dotValue, 'x', cx);
        window.__sa(dotValue, 'y', cy);
        var dvTxt = String(Math.round(displaySpeed));
        if (dotValue.textContent !== dvTxt) dotValue.textContent = dvTxt;
    }
}
window.updateIndivSpeedArc = updateIndivSpeedArc;

/**
 * [가민 스타일] 게이지 애니메이션 루프 (60FPS 보간 이동)
 * - 바늘은 매 프레임 부드럽게 이동 (Lerp 적용)
 * - Indoor Training의 바늘 움직임 로직과 동일
 */
/*
 * 2026-10-18: 전역 이름 충돌 수정 — indoorTrainingDashboard.js·bluetoothCoachDashboard.js(나중에 로드)의
 * 같은 이름 startGaugeAnimationLoop 가 이 함수를 덮어써, SPA 그룹훈련 Player 화면에서 화면 진입 시 코치 대시보드용
 * 루프가 실행되고 이 화면(indiv-) 바늘 루프는 돌지 않아 현재 파워 바늘이 0W에 고정됐다 → indiv 고유 이름 사용.
 */
function indivStartGaugeAnimationLoop() {
    // 이미 실행 중이면 중복 실행 방지 — 단, 프레임 루프가 멈췄는데 id 만 남은 경우(예외로 죽음·백그라운드 정지)는 다시 시작
    if (gaugeAnimationFrameId !== null) {
        if (Date.now() - (window.__indivGaugeBeat || 0) < 2500) return;
        try { cancelAnimationFrame(gaugeAnimationFrameId); } catch (e) {}
        gaugeAnimationFrameId = null;
    }
    indivGaugeWatchdogInstall();
    
    updateIndivSpeedArc();
    
    const loopBody = () => {
        // SPA 모드: 모바일 개인훈련과 동일, bluetoothIndividualScreen 비활성(display:none) 시 루프 중지
        if (__indivIdPrefix) {
            var indivScreen = (window.__indivChkN = ((window.__indivChkN | 0) + 1) % 30) === 1 ? document.getElementById('bluetoothIndividualScreen') : null; // 화면 이탈 검사는 30프레임에 1번(강제 스타일 계산 절감)
            if (indivScreen) {
                var style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(indivScreen) : null;
                if (style && style.display === 'none') {
                    gaugeAnimationFrameId = null;
                    return false;
                }
            }
        }
        // 1. 목표값(currentPowerValue)과 현재표시값(displayPower)의 차이 계산
        const target = currentPowerValue || 0;
        const current = displayPower || 0;
        const diff = target - current;
        
        // 2. 보간(Interpolation) 적용: 거리가 멀면 빠르게, 가까우면 천천히 (감속 효과)
        // 0.15는 반응속도 계수 (높을수록 빠름, 낮을수록 부드러움. 0.1~0.2 추천)
        if (window.StelvioGaugeSpring) {
            // 2026-11-10 스프링 바늘 + 정수 순차 카운트 숫자 (표시 전용, 계산은 currentPowerValue 그대로)
            const gs = window.__indivGaugeSpring || (window.__indivGaugeSpring = window.StelvioGaugeSpring.create(current));
            window.StelvioGaugeSpring.step(gs, target, performance.now());
            displayPower = gs.x;
            const pe = __indivEl('ui-current-power');
            const txt = String(Math.round(gs.n));
            if (pe && pe.textContent !== txt) pe.textContent = txt;
        } else if (Math.abs(diff) > 0.1) {
            displayPower = current + diff * 0.15;
        } else {
            displayPower = target; // 차이가 미세하면 목표값으로 고정 (떨림 방지)
        }
        
        // 3. 바늘 각도 계산 및 업데이트 (매 프레임 실행)
        // FTP 기반으로 최대 파워 계산 (FTP × 2)
        const maxPower = (Number(userFTP) > 0 ? Number(userFTP) : 200) * 2; // FTP 가 0/NaN 이면 바늘 각도가 NaN 이 되어 멈추므로 기본값 사용
        let ratio = Math.min(Math.max(displayPower / maxPower, 0), 1);
        
        // -90도(왼쪽 상단) ~ 90도(오른쪽 상단) - 위쪽 반원
        const angle = -90 + (ratio * 180);
        
        const needle = __indivEl('gauge-needle');
        if (needle) {
            // CSS Transition 간섭 제거하고 직접 제어
            if (needle.style.transition !== 'none') needle.style.transition = 'none';
            const nTf = `translate(100, 140) rotate(${angle})`;
            if (needle.getAttribute('transform') !== nTf) needle.setAttribute('transform', nTf);
        }
        
        // 4. 목표 파워 원호 업데이트
        updateTargetPowerArc();
        
        // 5. 속도계 센서 원호 업데이트 (liveData.speed → 0~120 km/h)
        updateIndivSpeedArc();
        
        // 6. 속도 적산 거리 (km)
        var speedKmh = Number(window.liveData && window.liveData.speed);
        if (speedKmh != null && !Number.isNaN(speedKmh) && speedKmh >= 0) {
            var now = Date.now() / 1000;
            if (window._indivLastSpeedUpdateTime != null) {
                var dt = now - window._indivLastSpeedUpdateTime;
                if (dt > 0 && dt < 10) {
                    window._indivDistanceKm = (window._indivDistanceKm || 0) + speedKmh * (dt / 3600);
                }
            }
            window._indivLastSpeedUpdateTime = now;
        } else {
            window._indivLastSpeedUpdateTime = null;
        }
        
        return true;
    };
    // 한 프레임에서 예외가 나도(목표 원호·속도 원호·거리 계산 등) 다음 프레임은 반드시 이어간다 — 예전에는 예외 한 번에 루프가 영구 정지하고
    // 재시작도 '이미 실행 중' 검사에 막혀 바늘이 멈춘 채(Time·순위는 정상) 복구되지 않았다.
    const loop = () => {
        window.__indivGaugeBeat = Date.now();
        let go = true;
        try { go = loopBody() !== false; }
        catch (err) {
            const t = Date.now();
            if (!window.__indivGaugeErrAt || t - window.__indivGaugeErrAt > 10000) { window.__indivGaugeErrAt = t; console.warn('[Indiv Gauge] 프레임 오류(루프 계속):', err && err.message); }
        }
        if (go) gaugeAnimationFrameId = requestAnimationFrame(loop);
    };
    
    // 루프 시작
    gaugeAnimationFrameId = requestAnimationFrame(loop);
    if (window.StelvioGaugeSpring) window.StelvioGaugeSpring.fallback('indiv', loopBody, () => window.__indivGaugeBeat); // 안드로이드 프레임 신호 부족 대비
}
/**
 * 바늘 루프 감시(워치독): 화면이 보이는데 프레임이 2.5초 넘게 안 돌면(예외·WebView 일시정지·백그라운드 복귀 등) 루프를 다시 시작하고,
 * 화면이 다시 보이면(visibilitychange/pageshow/focus) 즉시 점검. 그룹훈련 중 '바늘만 멈추는' 현상 방지.
 */
function indivGaugeWatchdogCheck() {
    try {
        if (document.hidden) return;
        var scr = document.getElementById('bluetoothIndividualScreen');
        if (scr) {
            var cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(scr) : null;
            if (cs && cs.display === 'none') return;
        }
        if (Date.now() - (window.__indivGaugeBeat || 0) > 2500) {
            console.warn('[Indiv Gauge] 바늘 루프 정지 감지 → 재시작');
            try { if (gaugeAnimationFrameId !== null) cancelAnimationFrame(gaugeAnimationFrameId); } catch (e) {}
            gaugeAnimationFrameId = null;
            indivStartGaugeAnimationLoop();
        }
    } catch (e) {}
}
function indivGaugeWatchdogInstall() {
    if (window.__indivGaugeWdInstalled) return;
    window.__indivGaugeWdInstalled = true;
    setInterval(indivGaugeWatchdogCheck, 2000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(indivGaugeWatchdogCheck, 50); });
    window.addEventListener('pageshow', function () { setTimeout(indivGaugeWatchdogCheck, 50); });
    window.addEventListener('focus', function () { setTimeout(indivGaugeWatchdogCheck, 50); });
}
window.indivStartGaugeAnimationLoop = indivStartGaugeAnimationLoop;

/**
 * 훈련 결과 팝업 표시
 * @param {Object} status - Firebase status 객체 (elapsedTime 포함)
 */
/**
 * 저장 중 모달 표시 (Bluetooth 개인 훈련 대시보드 전용, 독립적 구동)
 */
function showBluetoothTrainingResultModalSaving() {
    const modal = __indivEl('trainingResultModal');
    if (!modal) {
        console.warn('[Bluetooth 개인 훈련] 훈련 결과 모달을 찾을 수 없습니다.');
        return;
    }
    
    // 저장 중 상태 표시
    const savingStateEl = __indivEl('bluetoothResultSavingState');
    const resultContentEl = __indivEl('bluetoothResultContent');
    
    if (savingStateEl) {
        savingStateEl.style.display = 'flex';
    }
    if (resultContentEl) {
        resultContentEl.classList.remove('show');
    }
    
    // 모달 표시
    modal.classList.remove(__indivHiddenClass);
    modal.style.display = 'flex';
    modal.style.zIndex = '10100200';
    
    console.log('[Bluetooth 개인 훈련] 저장 중 모달 표시');
}

/**
 * 훈련 결과 모달 표시 (Bluetooth 개인 훈련 대시보드 전용, 독립적 구동)
 * 모바일 개인훈련 대시보드와 동일한 디자인 및 로직
 */
function showBluetoothTrainingResultModal(status = null) {
    const modal = __indivEl('trainingResultModal');
    if (!modal) {
        console.warn('[Bluetooth 개인 훈련] 훈련 결과 모달을 찾을 수 없습니다.');
        return;
    }
    
    // Bluetooth 개인 훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    // 결과 헤더 스타일 적용 (모바일과 동일)
    const resultHeader = modal.querySelector('.result-header');
    const resultTitle = modal.querySelector('.result-title');
    const resultSubtitle = modal.querySelector('.result-subtitle');
    if (resultHeader) {
        resultHeader.style.textAlign = 'center';
        resultHeader.style.marginBottom = '16px';
    }
    if (resultTitle) {
        resultTitle.style.fontSize = '1.5em';
        resultTitle.style.fontWeight = 'bold';
        resultTitle.style.color = '#00d4aa';
        resultTitle.style.margin = '0 0 4px 0';
        resultTitle.style.textShadow = '0 0 10px rgba(0, 212, 170, 0.5)';
    }
    if (resultSubtitle) {
        resultSubtitle.style.fontSize = '0.9em';
        resultSubtitle.style.color = '#ffffff';
        resultSubtitle.style.margin = '0';
        resultSubtitle.style.opacity = '0.9';
    }
    
    // 결과값 계산
    const sessionData = window.trainingResults?.getCurrentSessionData?.();
    if (!sessionData) {
        console.warn('[Bluetooth 개인 훈련] 세션 데이터를 찾을 수 없습니다.');
        return;
    }
    
    // 통계 계산
    const stats = window.trainingResults?.calculateSessionStats?.() || {};
    
    // 훈련 시간 계산 - status.elapsedTime 우선 사용 (세그먼트 그래프 상단 시간값)
    let totalSeconds = 0;
    let duration_min = 0;
    
    if (status && status.elapsedTime !== undefined && status.elapsedTime !== null) {
        // Firebase에서 받은 elapsedTime 사용 (가장 정확)
        totalSeconds = Math.max(0, Math.floor(status.elapsedTime));
        duration_min = Math.floor(totalSeconds / 60);
        console.log('[Bluetooth 개인 훈련] elapsedTime 사용:', { elapsedTime: status.elapsedTime, totalSeconds, duration_min });
    } else if (window.lastElapsedTime !== undefined && window.lastElapsedTime !== null) {
        // 전역 변수에 저장된 elapsedTime 사용
        totalSeconds = Math.max(0, Math.floor(window.lastElapsedTime));
        duration_min = Math.floor(totalSeconds / 60);
        console.log('[Bluetooth 개인 훈련] lastElapsedTime 사용:', { lastElapsedTime: window.lastElapsedTime, totalSeconds, duration_min });
    } else {
        // 대체: startTime과 endTime으로 계산
        const startTime = sessionData.startTime ? new Date(sessionData.startTime) : null;
        const endTime = sessionData.endTime ? new Date(sessionData.endTime) : new Date();
        totalSeconds = startTime ? Math.floor((endTime - startTime) / 1000) : 0;
        duration_min = Math.floor(totalSeconds / 60);
        console.log('[Bluetooth 개인 훈련] startTime/endTime 사용:', { startTime, endTime, totalSeconds, duration_min });
    }
    
    // TSS 및 NP 계산 — rTSS (trainingResultService / 인도어와 동일)
    let tss = 0;
    let np = 0;
    const wKgRtss = (Number(window.currentUser && window.currentUser.weight) > 0)
      ? Number(window.currentUser.weight)
      : (window.STELVIO_RTSS_DEFAULT_WEIGHT_KG || 70);
    function tssFromRtssOrLegacy(elapsedSec, avgP, npVal, userFtp) {
      const ftpN = Number(userFtp) || 0;
      const dur = Number(elapsedSec) || 0;
      const npN = Number(npVal) || 0;
      const ap = (Number(avgP) > 0) ? Number(avgP) : npN;
      if (typeof window.calculateStelvioRevisedTSS === 'function' && ftpN > 0 && dur > 0 && npN > 0) {
        return window.calculateStelvioRevisedTSS(dur, ap, npN, ftpN, wKgRtss);
      }
      const IF = ftpN > 0 ? (npN / ftpN) : 0;
      return (dur / 3600) * (IF * IF) * 100;
    }
    
    // trainingMetrics가 있으면 사용 (가장 정확)
    if (window.trainingMetrics && window.trainingMetrics.elapsedSec > 0) {
        const elapsedSec = window.trainingMetrics.elapsedSec;
        const np4sum = window.trainingMetrics.np4sum || 0;
        const count = window.trainingMetrics.count || 1;
        
        if (count > 0 && np4sum > 0) {
            np = Math.pow(np4sum / count, 0.25);
            const userFtp = window.currentUser?.ftp || userFTP || 200;
            const avgP = elapsedSec > 0 && window.trainingMetrics.joules
              ? (window.trainingMetrics.joules / elapsedSec)
              : (stats.avgPower || np);
            tss = tssFromRtssOrLegacy(elapsedSec, avgP, np, userFtp);
            console.log('[Bluetooth 개인 훈련] TSS 계산 (trainingMetrics, rTSS):', { elapsedSec, np, tss, userFtp });
        }
    }
    
    // trainingMetrics가 없으면 대체 계산 (elapsedTime 또는 totalSeconds 사용)
    if (!tss || tss === 0) {
        const userFtp = window.currentUser?.ftp || userFTP || 200;
        
        // NP가 없으면 평균 파워 * 1.05로 근사
        if (!np || np === 0) {
            np = Math.round((stats.avgPower || 0) * 1.05);
        }
        
        // TSS 계산: elapsedTime 우선 사용, 없으면 totalSeconds 사용
        const timeForTss = totalSeconds > 0 ? totalSeconds : (duration_min * 60);
        const avgP = (stats.avgPower != null && stats.avgPower > 0) ? stats.avgPower : np;
        tss = tssFromRtssOrLegacy(timeForTss, avgP, np, userFtp);
        console.log('[Bluetooth 개인 훈련] TSS 계산 (대체, rTSS):', { totalSeconds, duration_min, timeForTss, np, tss, userFtp, avgPower: stats.avgPower });
    }
    
    // 값 반올림 및 최소값 보장
    tss = Math.max(0, Math.round(tss * 100) / 100);
    np = Math.max(0, Math.round(np * 10) / 10);
    
    // 칼로리 계산 (평균 파워 * 시간(초) * 3.6 / 4184)
    // 또는 더 간단한 공식: 평균 파워(W) * 시간(분) * 0.0143
    const avgPower = stats.avgPower || 0;
    const calories = Math.round(avgPower * duration_min * 0.0143);
    
    // 1분 미만이어도 최소 1분으로 표시 (모바일과 동일)
    if (totalSeconds > 0 && duration_min === 0) {
        duration_min = 1;
        console.log('[Bluetooth 개인 훈련] 1분 미만 훈련을 1분으로 표시:', { totalSeconds, duration_min });
    }
    
    // 결과값 표시
    const durationEl = __indivEl('result-duration');
    const avgPowerEl = __indivEl('result-avg-power');
    const npEl = __indivEl('result-np');
    const tssEl = __indivEl('result-tss');
    const ifEl = __indivEl('result-if');
    const hrAvgEl = __indivEl('result-hr-avg');
    const caloriesEl = __indivEl('result-calories');
    
    if (durationEl) durationEl.textContent = `${duration_min}분`;
    if (avgPowerEl) avgPowerEl.textContent = `${stats.avgPower || 0}W`;
    if (npEl) npEl.textContent = `${np}W`;
    if (tssEl) tssEl.textContent = `${tss}`;
    if (ifEl) { const __ftp = window.currentUser?.ftp || userFTP || 200; ifEl.textContent = __ftp > 0 ? (np / __ftp).toFixed(2) : '0.00'; }
    if (hrAvgEl) hrAvgEl.textContent = `${stats.avgHR || 0}bpm`;
    if (caloriesEl) caloriesEl.textContent = `${calories}kcal`;
    
    // 마일리지 정보 표시 (주황색톤)
    const accPointsEl = __indivEl('result-acc-points');
    const remPointsEl = __indivEl('result-rem-points');
    const earnedPointsEl = __indivEl('result-earned-points');
    
    // 훈련 전 포인트 값 가져오기 (훈련 종료 전 저장된 값)
    const beforePoints = window.beforeTrainingPoints || null;
    const beforeAccPoints = beforePoints ? beforePoints.acc_points : (window.currentUser?.acc_points || 0);
    const beforeRemPoints = beforePoints ? beforePoints.rem_points : (window.currentUser?.rem_points || 0);
    
    // 마일리지 업데이트 결과가 있으면 사용 (서버에서 업데이트된 최종 값)
    // 모바일 대시보드와 동일한 로직 적용
    const mileageUpdate = window.lastMileageUpdate || null;
    if (mileageUpdate && mileageUpdate.success) {
        // 훈련 후 값 = 훈련 전 값 + TSS (획득 포인트)
        const afterAccPoints = beforeAccPoints + tss;
        const afterRemPoints = beforeRemPoints + tss;
        
        // 서버에서 업데이트된 최종 값 사용 (500 이상일 때 차감된 값)
        // ?? (nullish coalescing) 사용: 0도 유효한 값이므로 null/undefined일 때만 fallback 사용
        const finalAccPoints = (mileageUpdate.acc_points !== undefined && mileageUpdate.acc_points !== null) 
          ? mileageUpdate.acc_points 
          : (mileageUpdate.newAccPoints !== undefined && mileageUpdate.newAccPoints !== null)
            ? mileageUpdate.newAccPoints
            : afterAccPoints;
        const finalRemPoints = (mileageUpdate.rem_points !== undefined && mileageUpdate.rem_points !== null)
          ? mileageUpdate.rem_points
          : (mileageUpdate.newRemPoints !== undefined && mileageUpdate.newRemPoints !== null)
            ? mileageUpdate.newRemPoints
            : afterRemPoints;
        
        if (accPointsEl) accPointsEl.textContent = Math.round(finalAccPoints);
        if (remPointsEl) remPointsEl.textContent = Math.round(finalRemPoints);
        if (earnedPointsEl) earnedPointsEl.textContent = Math.round(tss);
        
        console.log('[Bluetooth 개인 훈련] 포인트 표시:', {
            mileageUpdate,
            finalAccPoints,
            finalRemPoints,
            tss,
            beforeAccPoints,
            beforeRemPoints
        });
    } else {
        // 마일리지 업데이트가 아직 완료되지 않았거나 실패한 경우: 훈련 전 값 + TSS로 표시
        const afterAccPoints = beforeAccPoints + tss;
        const afterRemPoints = beforeRemPoints + tss;
        if (accPointsEl) accPointsEl.textContent = Math.round(afterAccPoints);
        if (remPointsEl) remPointsEl.textContent = Math.round(afterRemPoints);
        if (earnedPointsEl) earnedPointsEl.textContent = Math.round(tss);
    }
    
    console.log('[Bluetooth 개인 훈련] 최종 결과:', { duration_min, avgPower: stats.avgPower, np, tss, hrAvg: stats.avgHR, calories, mileageUpdate });
    
    // 저장 중 상태 숨기고 결과 표시
    const savingStateEl = __indivEl('bluetoothResultSavingState');
    const resultContentEl = __indivEl('bluetoothResultContent');
    
    if (savingStateEl) {
        savingStateEl.style.display = 'none';
    }
    if (resultContentEl) {
        resultContentEl.classList.add('show');
    }
    
    // 모달 표시
    modal.classList.remove(__indivHiddenClass);
    modal.style.display = 'flex';
    modal.style.zIndex = '10100200';
    
    // 축하 오버레이 표시 (보유포인트 500 이상일 때 또는 마일리지 연장 시)
    // 모바일 대시보드와 동일한 로직 적용
    console.log('[Bluetooth 개인 훈련] 축하 화면 표시 조건 확인:', {
        mileageUpdate: mileageUpdate,
        hasMileageUpdate: !!mileageUpdate,
        success: mileageUpdate?.success,
        add_days: mileageUpdate?.add_days,
        extended_days: mileageUpdate?.extended_days,
        rem_points: mileageUpdate?.rem_points,
        tss: tss
    });
    
    const addDays = mileageUpdate?.add_days || mileageUpdate?.extended_days || 0;
    const remPoints = mileageUpdate?.rem_points || 0;
    
    const shouldShowCelebration = (mileageUpdate && mileageUpdate.success && addDays > 0) ||
                                   (mileageUpdate && mileageUpdate.success && remPoints >= 500);
    
    console.log('[Bluetooth 개인 훈련] 축하 화면 표시 여부:', {
        shouldShowCelebration: shouldShowCelebration,
        condition1: (mileageUpdate && mileageUpdate.success && addDays > 0),
        condition2: (mileageUpdate && mileageUpdate.success && remPoints >= 500),
        addDays: addDays,
        remPoints: remPoints
    });
    
    if (shouldShowCelebration) {
        console.log('[Bluetooth 개인 훈련] ✅ 축하 화면 표시 시작');
        showBluetoothMileageCelebration(mileageUpdate, tss);
    } else {
        console.log('[Bluetooth 개인 훈련] ⚠️ 축하 화면 표시 조건 미충족');
    }
}

/**
 * Bluetooth 개인 훈련 대시보드 마일리지 축하 오버레이 표시
 * 모바일 대시보드와 동일한 로직 적용
 */
function showBluetoothMileageCelebration(mileageUpdate, earnedTss) {
    const modal = __indivEl('bluetoothMileageCelebrationModal');
    const messageEl = __indivEl('bluetooth-celebration-message');
    
    if (!modal || !messageEl) {
        console.warn('[Bluetooth 개인 훈련] 축하 오버레이 요소를 찾을 수 없습니다.');
        return;
    }
    
    // 이전 보유 포인트 계산: 현재 잔액 + 사용한 포인트 - 획득 포인트
    // 예: 잔액 100 + 사용 500 - 획득 120 = 이전 보유 480
    const currentRemPoints = Math.round(mileageUpdate.rem_points || 0);
    const earnedPoints = Math.round(earnedTss);
    const addDays = mileageUpdate.add_days || mileageUpdate.extended_days || 0; // 두 필드 모두 지원 (하위 호환성)
    const usedPoints = addDays * 500;
    const previousRemPoints = Math.round(currentRemPoints + usedPoints - earnedPoints);
    const totalAfterEarned = previousRemPoints + earnedPoints;
    
    // 축하 메시지 생성 (모바일 대시보드와 동일)
    const message = `
        <div style="margin-bottom: 12px; font-size: 1.1em; font-weight: 600;">
          오늘의 훈련으로 ${earnedPoints} S-Point 획득!
        </div>
        <div style="margin-bottom: 12px; font-size: 0.95em;">
          💰 (현재 보유: ${previousRemPoints} SP + ${earnedPoints} SP = ${totalAfterEarned} SP)
        </div>
        <div style="font-size: 0.95em; font-weight: 600;">
          🎉 ${usedPoints} SP를 사용하여 구독 기간이 ${addDays}일 연장되었습니다! (잔액: ${currentRemPoints} SP)
        </div>
    `;
    
    messageEl.innerHTML = message;
    
    // 오버레이 표시 (결과 모달 위에 표시)
    // hidden 클래스 제거 및 display 스타일 명시적 설정 (!important 우회)
    modal.classList.remove(__indivHiddenClass);
    modal.style.display = 'flex'; // !important를 우회하기 위해 인라인 스타일로 명시적 설정
    modal.style.visibility = 'visible';
    modal.style.opacity = '1';
    
    console.log('[Bluetooth 개인 훈련] 축하 오버레이 표시:', { 
        mileageUpdate, 
        earnedTss,
        addDays: addDays,
        usedPoints: usedPoints,
        modalDisplay: modal.style.display,
        hasHiddenClass: modal.classList.contains('hidden')
    });
}

/**
 * Bluetooth 개인 훈련 대시보드 마일리지 축하 오버레이 닫기
 * 모바일 대시보드와 동일한 로직
 */
function closeBluetoothMileageCelebration() {
    const modal = __indivEl('bluetoothMileageCelebrationModal');
    if (modal) {
        modal.classList.add(__indivHiddenClass);
        modal.style.display = 'none';
        modal.style.visibility = 'hidden';
        modal.style.opacity = '0';
        console.log('[Bluetooth 개인 훈련] 축하 오버레이 닫기');
    }
}

// 전역으로 노출
window.showBluetoothMileageCelebration = showBluetoothMileageCelebration;
window.closeBluetoothMileageCelebration = closeBluetoothMileageCelebration;

/**
 * 기존 함수 호환성 유지 (다른 화면에서 사용 가능)
 */
function showTrainingResultModal(status = null) {
    // Bluetooth 개인 훈련 대시보드 화면인지 확인
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (isBluetoothIndividualScreen) {
        // Bluetooth 개인 훈련 대시보드에서는 새로운 함수 사용
        showBluetoothTrainingResultModal(status);
    } else {
        // 다른 화면에서는 기존 로직 유지 (필요시)
        console.warn('[showTrainingResultModal] Bluetooth 개인 훈련 대시보드가 아닙니다.');
    }
}

/**
 * 훈련 결과 팝업 닫기
 */
function closeTrainingResultModal() {
    const modal = __indivEl('trainingResultModal');
    if (modal) {
        modal.classList.add(__indivHiddenClass);
        modal.style.display = 'none';
        console.log('[Bluetooth 개인 훈련] 훈련 결과 모달 닫기');
    }
}

// 전역 함수로 노출 (Bluetooth 개인 훈련 대시보드 전용, 독립적 구동)
window.showBluetoothTrainingResultModal = showBluetoothTrainingResultModal;
window.showBluetoothTrainingResultModalSaving = showBluetoothTrainingResultModalSaving;
window.showTrainingResultModal = showTrainingResultModal;
window.closeTrainingResultModal = closeTrainingResultModal;

/**
 * 속도계 원호에 목표 파워값만큼 채우기 (세그먼트 달성도에 따라 색상 변경)
 * - LAP AVG 파워값 / 목표 파워값 비율이 0.985 이상이면 투명 민트색
 * - 미만이면 투명 주황색
 * Bluetooth 개인훈련 대시보드 전용 (다른 화면과 독립)
 */
function updateTargetPowerArc() {
    // Bluetooth 개인훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    // 목표 파워값 가져오기
    const targetPowerEl = __indivEl('ui-target-power');
    if (!targetPowerEl) return;
    
    const targetPower = Number(targetPowerEl.textContent) || 0;
    if (targetPower <= 0) {
        // 목표 파워가 없으면 원호 숨김
        const targetArc = __indivEl('gauge-target-arc');
        if (targetArc) {
            window.__ss(targetArc, 'display', 'none');
        }
        // 상한 원호도 숨김
        const maxArc = __indivEl('gauge-max-arc');
        if (maxArc) {
            window.__ss(maxArc, 'display', 'none');
        }
        return;
    }
    
    // LAP AVG 파워값 가져오기
    const lapPowerEl = __indivEl('ui-lap-power');
    const lapPower = lapPowerEl ? Number(lapPowerEl.textContent) || 0 : 0;
    
    // 세그먼트 달성도 계산 (LAP AVG / 목표 파워) - 하한값 기준
    const achievementRatio = targetPower > 0 ? lapPower / targetPower : 0;
    
    // 색상 결정: 비율이 0.985 이상이면 민트색, 미만이면 주황색
    const arcColor = achievementRatio >= 0.985 
        ? '#00d4aa'  // 진한 민트색(목표값 숫자와 동일, 2026-10-18)
        : '#ff8c00'; // 진한 주황색(목표값 숫자와 동일)
    
    // FTP 기반으로 최대 파워 계산
    const maxPower = userFTP * 2;
    if (maxPower <= 0) return;
    
    // 현재 세그먼트 정보 가져오기
    const seg = getCurrentSegment();
    const targetType = seg?.target_type || 'ftp_pct';
    const isFtpPctz = targetType === 'ftp_pctz';
    
    // cadence_rpm 타입인 경우: 파워값이 없으므로 원호 표시하지 않음
    if (targetType === 'cadence_rpm') {
        const targetArc = __indivEl('gauge-target-arc');
        if (targetArc) {
            window.__ss(targetArc, 'display', 'none');
        }
        const maxArc = __indivEl('gauge-max-arc');
        if (maxArc) {
            window.__ss(maxArc, 'display', 'none');
        }
        return;
    }
    
    // 목표 파워 비율 계산 (0 ~ 1) - 하한값 기준
    // 2026-11-07: 존 세그먼트는 목표 원호를 존 하한까지만 그리고, 존 구간(하한~상한)은 진한 색 띠로 따로 표시
    const __zMinP = Number(window.currentSegmentMinPower) || 0;
    const __zMaxP = Number(window.currentSegmentMaxPower) || 0;
    const arcEndPower = (isFtpPctz && __zMaxP > targetPower) ? __zMaxP : targetPower;
    const minRatio = Math.min(Math.max(arcEndPower / maxPower, 0), 1);
    
    // 각도 계산: 180도(왼쪽 상단)에서 시작하여 각도가 증가하는 방향으로
    const startAngle = 180;
    let minEndAngle = 180 + (minRatio * 180);
    
    // SVG 원호 경로 생성
    const centerX = 100;
    const centerY = 140;
    const radius = 80;
    
    // 하한값 원호 경로 생성
    const startRad = (startAngle * Math.PI) / 180;
    const minEndRad = (minEndAngle * Math.PI) / 180;
    
    const startX = centerX + radius * Math.cos(startRad);
    const startY = centerY + radius * Math.sin(startRad);
    const minEndX = centerX + radius * Math.cos(minEndRad);
    const minEndY = centerY + radius * Math.sin(minEndRad);
    
    const minAngleDiff = minEndAngle - startAngle;
    const minLargeArcFlag = minAngleDiff > 180 ? 1 : 0;
    const minPathData = `M ${startX} ${startY} A ${radius} ${radius} 0 ${minLargeArcFlag} 1 ${minEndX} ${minEndY}`;
    
    // 목표 파워 원호 요소 가져오기 또는 생성 (하한값)
    let targetArc = __indivEl('gauge-target-arc');
    if (!targetArc) {
        // SVG에 원호 요소 추가
        const svg = document.querySelector((__indivIdPrefix ? '.indiv-gauge-container' : '.gauge-container') + ' svg');
        if (svg) {
            targetArc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            targetArc.id = __indivIdPrefix + 'gauge-target-arc';
            window.__sa(targetArc, 'fill', 'none');
            window.__sa(targetArc, 'stroke-width', '12');
            window.__sa(targetArc, 'stroke-linecap', 'round');
            // 원호 배경(및 존 색상 띠, gaugeZoneBands.js) 뒤에, 눈금 앞에 배치 → 목표 원호가 존 띠 위에 겹쳐 보임
            const arcBg = svg.querySelector('.stelvio-gauge-zone-bands') || svg.querySelector('path[d*="M 20 140"]');
            if (arcBg && arcBg.nextSibling) {
                svg.insertBefore(targetArc, arcBg.nextSibling);
            } else {
                svg.insertBefore(targetArc, svg.firstChild.nextSibling);
            }
        } else {
            return;
        }
    }
    
    // 하한값 원호 경로 및 색상 업데이트
    window.__sa(targetArc, 'd', minPathData);
    // 2026-10-21: 달성 시 원호는 민트 대신 아웃도어 속도계와 같은 녹색 그라데이션(index.html #stelvioGaugeGreenGrad)
    const arcOk = achievementRatio >= 0.985;
    window.__sa(targetArc, 'stroke', arcOk ? 'url(#stelvioGaugeGreenGrad)' : arcColor);
    window.__sa(targetArc, 'stroke-opacity', arcOk ? '0.92' : '1');
    window.__ss(targetArc, 'display', 'block');
    
    // 목표 파워값 색상: 원호가 녹색(민트)이면 Lap 타임 색상, 주황이면 원래 주황색
    window.__sa(targetPowerEl, 'fill', achievementRatio >= 0.985 ? '#00d4aa' : '#ff8c00');
    
    // ftp_pctz 타입인 경우 상한값 원호 추가
    if (isFtpPctz && window.currentSegmentMaxPower && window.currentSegmentMaxPower > targetPower) {
        const maxPowerValue = window.currentSegmentMaxPower;
        const maxRatio = Math.min(Math.max(maxPowerValue / maxPower, 0), 1);
        const maxEndAngle = 180 + (maxRatio * 180);
        const maxEndRad = (maxEndAngle * Math.PI) / 180;
        const maxEndX = centerX + radius * Math.cos(maxEndRad);
        const maxEndY = centerY + radius * Math.sin(maxEndRad);
        
        const __zs = (__zMinP > 0 && __zMinP < maxPowerValue) ? __zMinP : targetPower;
        const __zsRad = ((180 + Math.min(Math.max(__zs / maxPower, 0), 1) * 180) * Math.PI) / 180;
        const maxPathData = `M ${centerX + radius * Math.cos(__zsRad)} ${centerY + radius * Math.sin(__zsRad)} A ${radius} ${radius} 0 0 1 ${maxEndX} ${maxEndY}`;
        
        // 상한값 원호 요소 가져오기 또는 생성
        let maxArc = __indivEl('gauge-max-arc');
        if (!maxArc) {
            const svg = document.querySelector((__indivIdPrefix ? '.indiv-gauge-container' : '.gauge-container') + ' svg');
            if (svg) {
                maxArc = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                maxArc.id = __indivIdPrefix + 'gauge-max-arc';
                window.__sa(maxArc, 'fill', 'none');
                window.__sa(maxArc, 'stroke-width', '12');
                window.__sa(maxArc, 'stroke-linecap', 'round');
                // 하한값 원호 다음에 배치
                if (targetArc && targetArc.nextSibling) {
                    svg.insertBefore(maxArc, targetArc.nextSibling);
                } else {
                    svg.appendChild(maxArc);
                }
            } else {
                return;
            }
        }
        
        // 상한값 원호 경로 및 색상 업데이트 (투명도 낮춘 주황색)
        // 발열: 매 프레임 주황(rgba)↔존 색을 번갈아 쓰고 getComputedStyle 을 강제하던 것을, 달성 여부가 바뀌거나 원호가 새로 보일 때부터 0.6초만 실행
        // (존 색은 목표 원호의 계산된 색을 따라가는데 그 색이 CSS 로 전환될 수 있음 → 전환이 끝날 때까지는 계속 따라가야 최종 색이 맞음)
        const zNow = performance.now();
        if (maxArc.__zok !== arcOk || maxArc.style.display !== 'block' || zNow - (maxArc.__zl || 0) > 250) { maxArc.__zok = arcOk; maxArc.__zt = zNow; } // 루프가 쉬었다 돌아온 경우(백그라운드)도 다시 맞춤
        maxArc.__zl = zNow;
        window.__sa(maxArc, 'd', maxPathData);
        window.__ss(maxArc, 'display', 'block');
        // 2026-11-07: 존 구간 띠 = 미달 주황 / 달성 민트보다 15% 진한 색(불투명, 존 띠 두께)
        if (typeof window.stelvioStyleZoneArc === 'function') {
            if (zNow - maxArc.__zt < 600) window.stelvioStyleZoneArc(maxArc, arcOk);
        } else window.__sa(maxArc, 'stroke', 'rgba(255, 140, 0, 0.2)');
    } else {
        // ftp_pctz가 아니거나 상한값이 없으면 상한 원호 숨김
        const maxArc = __indivEl('gauge-max-arc');
        if (maxArc) {
            window.__ss(maxArc, 'display', 'none');
        }
    }
    
    if (__stelvioBtIndivVerboseLog() && achievementRatio > 0) {
        console.log(`[updateTargetPowerArc] 달성도: ${(achievementRatio * 100).toFixed(1)}% (LAP: ${lapPower}W / 목표: ${targetPower}W), 색상: ${achievementRatio >= 0.985 ? '민트색' : '주황색'}${isFtpPctz ? `, 상한: ${window.currentSegmentMaxPower}W` : ''}`);
    }
}

/**
 * 개인 훈련 대시보드 강도 조절 슬라이드 바 초기화
 */
// ========== Challenge 타입별 목표값 조절 슬라이드 범위 테이블 ==========
const INDIV_SLIDER_RANGE_BY_CHALLENGE = {
    'Fitness': { min: -10, max: 10 },      // -10% ~ +10%
    'GranFondo': { min: -8, max: 8 },      // -8% ~ +8%
    'Racing': { min: -6, max: 6 },         // -6% ~ +6%
    'Elite': { min: -5, max: 5 },           // -5% ~ +5%
    'PRO': { min: -4, max: 4 }              // -4% ~ +4%
};

/**
 * 사용자의 challenge 타입 가져오기 (강화된 버전)
 * 1. window.currentUser 확인
 * 2. localStorage.currentUser 확인
 * 3. API에서 직접 가져오기 (필요시)
 */
async function getUserChallenge() {
    let userChallenge = null;
    let currentUser = null;
    
    // 1. window.currentUser 확인
    if (window.currentUser && window.currentUser.challenge) {
        userChallenge = String(window.currentUser.challenge).trim();
        currentUser = window.currentUser;
        console.log('[BluetoothIndividual getUserChallenge] window.currentUser에서 가져옴:', userChallenge);
    }
    
    // 2. localStorage.currentUser 확인
    if (!userChallenge) {
        try {
            const storedUser = JSON.parse(localStorage.getItem('currentUser') || 'null');
            if (storedUser && storedUser.challenge) {
                userChallenge = String(storedUser.challenge).trim();
                currentUser = storedUser;
                // window.currentUser도 업데이트
                if (!window.currentUser) {
                    window.currentUser = storedUser;
                }
                console.log('[BluetoothIndividual getUserChallenge] localStorage.currentUser에서 가져옴:', userChallenge);
            }
        } catch (e) {
            console.warn('[BluetoothIndividual getUserChallenge] localStorage 파싱 실패:', e);
        }
    }
    
    // 3. API에서 직접 가져오기 (여전히 없으면)
    if (!userChallenge && typeof apiGetUsers === 'function') {
        try {
            const result = await apiGetUsers();
            if (result && result.success && result.items && result.items.length > 0) {
                const userId = window.currentUser?.id || JSON.parse(localStorage.getItem('currentUser') || 'null')?.id;
                if (userId) {
                    const user = result.items.find(u => String(u.id) === String(userId));
                    if (user && user.challenge) {
                        userChallenge = String(user.challenge).trim();
                        currentUser = user;
                        // window.currentUser와 localStorage 업데이트
                        window.currentUser = user;
                        try {
                            localStorage.setItem('currentUser', JSON.stringify(user));
                        } catch (e) {
                            console.warn('[BluetoothIndividual getUserChallenge] localStorage 저장 실패:', e);
                        }
                        console.log('[BluetoothIndividual getUserChallenge] API에서 가져옴:', userChallenge);
                    }
                }
            }
        } catch (e) {
            console.warn('[BluetoothIndividual getUserChallenge] API 호출 실패:', e);
        }
    }
    
    // 대소문자 정규화
    if (userChallenge) {
        const normalized = userChallenge.toLowerCase();
        if (normalized === 'fitness') return 'Fitness';
        if (normalized === 'granfondo') return 'GranFondo';
        if (normalized === 'racing') return 'Racing';
        if (normalized === 'elite') return 'Elite';
        if (normalized === 'pro') return 'PRO';
        // 원본 값이 이미 정규화되어 있으면 그대로 반환
        if (['Fitness', 'GranFondo', 'IronMan', 'Racing', 'Elite', 'PRO'].includes(userChallenge)) {
            return userChallenge;
        }
    }
    
    console.warn('[BluetoothIndividual getUserChallenge] challenge를 찾을 수 없어 기본값 Fitness 사용');
    return 'Fitness'; // 기본값
}

/**
 * 동기 버전 (비동기 호출이 어려운 경우)
 */
function getUserChallengeSync() {
    let userChallenge = null;
    
    // 1. window.currentUser 확인
    if (window.currentUser && window.currentUser.challenge) {
        userChallenge = String(window.currentUser.challenge).trim();
    }
    
    // 2. localStorage.currentUser 확인
    if (!userChallenge) {
        try {
            const storedUser = JSON.parse(localStorage.getItem('currentUser') || 'null');
            if (storedUser && storedUser.challenge) {
                userChallenge = String(storedUser.challenge).trim();
            }
        } catch (e) {
            console.warn('[BluetoothIndividual getUserChallengeSync] localStorage 파싱 실패:', e);
        }
    }
    
    // 대소문자 정규화
    if (userChallenge) {
        const normalized = userChallenge.toLowerCase();
        if (normalized === 'fitness') return 'Fitness';
        if (normalized === 'granfondo') return 'GranFondo';
        if (normalized === 'racing') return 'Racing';
        if (normalized === 'elite') return 'Elite';
        if (normalized === 'pro') return 'PRO';
        if (['Fitness', 'GranFondo', 'IronMan', 'Racing', 'Elite', 'PRO'].includes(userChallenge)) {
            return userChallenge;
        }
    }
    
    return 'Fitness'; // 기본값
}

/** 슬라이더 양옆 라벨에 실제 조절 가능 범위 표시 */
function indivSetIntensityRangeLabels(slider, range) {
    const wrap = slider && slider.parentElement;
    const minLabel = wrap && wrap.querySelector('[class$="intensity-adjustment-min"]');
    const maxLabel = wrap && wrap.querySelector('[class$="intensity-adjustment-max"]');
    if (minLabel) minLabel.textContent = `${range.min}%`;
    if (maxLabel) maxLabel.textContent = `+${range.max}%`;
}
/** 사용자 정보(등급)가 늦게 불러와져도 범위·라벨을 다시 맞춤(범위를 벗어난 현재 값은 범위 안으로) */
function indivReapplyIntensityRange() {
    const slider = __indivEl('individualIntensityAdjustmentSlider');
    if (!slider) return;
    const challenge = getUserChallengeSync();
    const range = INDIV_SLIDER_RANGE_BY_CHALLENGE[challenge] || INDIV_SLIDER_RANGE_BY_CHALLENGE['Fitness'];
    slider.min = range.min;
    slider.max = range.max;
    indivSetIntensityRangeLabels(slider, range);
    const v = parseInt(slider.value, 10);
    if (!isNaN(v) && (v < range.min || v > range.max)) {
        const c = Math.max(range.min, Math.min(range.max, v));
        slider.value = c;
        updateIndividualIntensityAdjustment(c);
    }
}
window.indivReapplyIntensityRange = indivReapplyIntensityRange;

function initializeIndividualIntensitySlider() {
    setTimeout(indivReapplyIntensityRange, 1200);
    setTimeout(indivReapplyIntensityRange, 3500);
    const slider = __indivEl('individualIntensityAdjustmentSlider');
    const valueDisplay = __indivEl('individualIntensityAdjustmentValue');
    
    if (!slider || !valueDisplay) {
        console.warn('[Bluetooth 개인 훈련] 강도 조절 슬라이더 요소를 찾을 수 없습니다');
        return;
    }
    
    // challenge 타입에 따른 슬라이더 범위 설정 (동기 버전 사용)
    const challenge = getUserChallengeSync();
    const range = INDIV_SLIDER_RANGE_BY_CHALLENGE[challenge] || INDIV_SLIDER_RANGE_BY_CHALLENGE['Fitness'];
    slider.min = range.min;
    slider.max = range.max;
    
    // 슬라이더 범위 표시 라벨 업데이트 — 2026-11-10: 통합 화면의 라벨 클래스는 'indiv-individual-…' 이라 예전 선택자로는 찾지 못해
    // 등급과 관계없이 HTML 기본값(-5%/+5%)이 그대로 보였다 → 슬라이더 옆 라벨을 직접 찾음
    indivSetIntensityRangeLabels(slider, range);
    
    console.log('[Bluetooth 개인 훈련] Challenge 타입:', challenge, '슬라이더 범위:', range);
    
    // 초기값 설정: 로컬 스토리지에서 불러오기
    let currentAdjustment = individualIntensityAdjustment;
    
    try {
        const saved = localStorage.getItem('individualIntensityAdjustment');
        if (saved) {
            currentAdjustment = parseFloat(saved);
            individualIntensityAdjustment = currentAdjustment;
        } else {
            currentAdjustment = 1.0;
            individualIntensityAdjustment = 1.0;
        }
    } catch (e) {
        currentAdjustment = 1.0;
        individualIntensityAdjustment = 1.0;
    }
    
    // 조정 계수를 슬라이더 값으로 변환 (0.95 → -5, 1.0 → 0, 1.05 → +5)
    const sliderValue = Math.round((currentAdjustment - 1.0) * 100);
    // challenge 타입에 따른 범위로 클램프
    const clampedValue = Math.max(range.min, Math.min(range.max, sliderValue));
    
    console.log('[Bluetooth 개인 훈련] 강도 조절 초기값 설정:', {
        adjustment: currentAdjustment,
        sliderValue: sliderValue,
        clampedValue: clampedValue
    });
    
    slider.value = clampedValue;
    updateIndividualIntensityDisplay(clampedValue);
    
    // 초기화 시에도 목표 파워 업데이트
    updateTargetPower();
    
    // 기존 이벤트 리스너 제거 (중복 방지)
    const newSlider = slider.cloneNode(true);
    slider.parentNode.replaceChild(newSlider, slider);
    
    // 슬라이더 이벤트 리스너 (input: 실시간 반영)
    newSlider.addEventListener('input', function(e) {
        const value = parseInt(e.target.value, 10);
        if (!isNaN(value)) {
            window.__indivAdjTouched = true;
            // 실시간으로 목표 파워와 표시 값 업데이트
            updateIndividualIntensityAdjustment(value);
        }
    });
    
    // 슬라이더 변경 완료 시 (마우스 떼거나 터치 종료) - 로컬 스토리지 저장
    newSlider.addEventListener('change', function(e) {
        const value = parseInt(e.target.value, 10);
        if (!isNaN(value)) {
            window.__indivAdjTouched = true;
            updateIndividualIntensityAdjustment(value);
            // 로컬 스토리지에 저장
            localStorage.setItem('individualIntensityAdjustment', String(individualIntensityAdjustment));
            console.log('[Bluetooth 개인 훈련] 강도 조절 로컬 스토리지에 저장:', individualIntensityAdjustment);
        }
    });
}

/**
 * 개인 훈련 대시보드 강도 조절 업데이트
 */
function updateIndividualIntensityAdjustment(sliderValue) {
    // 슬라이더 값(-5 ~ +5)을 조정 계수로 변환 (0.95 ~ 1.05)
    const adjustment = 1.0 + (sliderValue / 100);
    individualIntensityAdjustment = adjustment;
    
    console.log('[Bluetooth 개인 훈련] 강도 조절 값 변경:', {
        sliderValue: sliderValue,
        adjustment: adjustment,
        percentage: (adjustment * 100).toFixed(1) + '%'
    });
    
    // 1. 표시 업데이트 (강도 조절 % 표시) - 즉시 반영
    updateIndividualIntensityDisplay(sliderValue);
    
    // 2. 목표 파워 실시간 업데이트
    updateTargetPower();
}

/**
 * 개인 훈련 대시보드 강도 조절 표시 업데이트
 */
function updateIndividualIntensityDisplay(sliderValue) {
    const valueDisplay = __indivEl('individualIntensityAdjustmentValue');
    if (valueDisplay) {
        const sign = sliderValue >= 0 ? '+' : '';
        valueDisplay.textContent = `${sign}${sliderValue}%`;
        
        // 색상 변경 (음수: 파란색, 0: 회색, 양수: 빨간색)
        if (sliderValue < 0) {
            valueDisplay.style.color = '#3b82f6'; // 파란색
        } else if (sliderValue > 0) {
            valueDisplay.style.color = '#ef4444'; // 빨간색
        } else {
            valueDisplay.style.color = '#9ca3af'; // 회색
        }
        
        console.log('[Bluetooth 개인 훈련] 강도 조절 표시 업데이트:', `${sign}${sliderValue}%`);
    } else {
        console.warn('[Bluetooth 개인 훈련] individualIntensityAdjustmentValue 요소를 찾을 수 없습니다');
    }
}

/** 모바일과 동일: 센서연결(Device Settings) 오버레이만 iframe으로 띄움. 베이스캠프로 이동 없음. */
function openDeviceSettingsOverlayOnly() {
    var wrapId = 'stelvio-device-settings-iframe-wrap';
    if (document.getElementById(wrapId)) return;
    var baseUrl = window.location.href.replace(/[#?].*$/, '').replace(/\/[^/]*$/, '/');
    var iframeSrc = baseUrl + 'index.html?openDeviceSettingsOnly=1';
    var wrap = document.createElement('div');
    wrap.id = wrapId;
    wrap.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:99999;background:rgba(0,0,0,0.5);';
    var iframe = document.createElement('iframe');
    iframe.src = iframeSrc;
    iframe.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;border:none;background:transparent;';
    wrap.appendChild(iframe);
    function removeOverlay() {
        var w = document.getElementById(wrapId);
        if (w) w.remove();
        window.removeEventListener('message', onMessage);
        if (typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
    }
    function onMessage(e) {
        if (e.data && e.data.type === 'CLOSE_DEVICE_SETTINGS_OVERLAY') removeOverlay();
    }
    window.addEventListener('message', onMessage);
    wrap.addEventListener('click', function (ev) {
        if (ev.target === wrap) removeOverlay();
    });
    document.body.appendChild(wrap);
}

// 블루투스 연결 버튼 — 모바일 개인훈련 대시보드와 동일: [앱] Device Settings 오버레이, [웹] 드롭다운(저장된 기기 목록)
function toggleBluetoothDropdown() {
    if (window._bluetoothIndividualAutoConnectInProgress && (window.ReactNativeWebView || (window.opener && !window.opener.closed))) {
        abortBluetoothIndividualAutoConnect();
    }
    // [앱] 모바일 훈련화면과 동일: 연결 클릭 시 Device Settings 오버레이 팝업 (화면 이탈 없음)
    if (isAppEnvironmentNow()) {
        if (typeof window.abortAutoConnect === 'function') window.abortAutoConnect();
        // 모바일 훈련화면 앱 환경과 동일: openDeviceSettingPopup → deviceSettingOverlay 오버레이 표시
        if (typeof window.openDeviceSettingPopup === 'function') {
            window.openDeviceSettingPopup();
            return;
        }
        // [통합 SPA] openDeviceSettingPopup 없을 때: iframe 오버레이 fallback (postMessage는 화면 이탈 유발하므로 사용 안 함)
        if (__indivIdPrefix) {
            openDeviceSettingsOverlayOnly();
            return;
        }
        // [standalone 앱] opener 또는 postMessage + iframe
        if (window.opener && !window.opener.closed && typeof window.opener.openDeviceSettingPopup === 'function') {
            window.opener.openDeviceSettingPopup();
            return;
        }
        if (!window.opener || window.opener.closed) {
            try {
                if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'OPEN_DEVICE_SETTINGS' }));
            } catch (e) {}
            openDeviceSettingsOverlayOnly();
            return;
        }
    }
    // [웹 — 통합/standalone 동일] 모바일 개인훈련 대시보드와 동일: 연결 클릭 시 드롭다운(저장된 기기 목록) 토글
    const dropdown = __indivEl('bluetoothDropdown');
    if (!dropdown) {
        console.error('[BluetoothIndividual] bluetoothDropdown 요소를 찾을 수 없습니다.');
        return;
    }
    const isShowing = dropdown.classList.contains('show');
    if (isShowing) {
        dropdown.classList.remove('show');
        document.removeEventListener('click', closeBluetoothDropdownOnOutsideClick);
    } else {
        updateBluetoothIndividualDropdownWithSavedDevices();
        dropdown.classList.add('show');
        setTimeout(() => {
            document.addEventListener('click', closeBluetoothDropdownOnOutsideClick, true);
        }, 0);
    }
}

// 드롭다운 외부 클릭 시 닫기
function closeBluetoothDropdownOnOutsideClick(event) {
    const dropdown = __indivEl('bluetoothDropdown');
    const button = __indivEl('bluetoothConnectBtn');
    if (dropdown && button && !dropdown.contains(event.target) && !button.contains(event.target)) {
        dropdown.classList.remove('show');
        document.removeEventListener('click', closeBluetoothDropdownOnOutsideClick, true);
    }
}

// Bluetooth 개인 훈련 대시보드 드롭다운에 저장된 기기 목록 표시 (모바일 개인훈련 대시보드와 동일 로직, localStorage 폴백 포함)
var BLUETOOTH_INDIVIDUAL_SAVED_DEVICES_KEY = 'stelvio_saved_devices';

function updateBluetoothIndividualDropdownWithSavedDevices() {
    var dropdown = __indivEl('bluetoothDropdown');
    if (!dropdown) return;

    var getSavedDevicesByTypeFn = typeof getSavedDevicesByType === 'function'
        ? getSavedDevicesByType
        : (typeof window.getSavedDevicesByType === 'function' ? window.getSavedDevicesByType : null);

    if (!getSavedDevicesByTypeFn) {
        getSavedDevicesByTypeFn = function (deviceType) {
            try {
                var stored = localStorage.getItem(BLUETOOTH_INDIVIDUAL_SAVED_DEVICES_KEY);
                var all = stored ? JSON.parse(stored) : [];
                return all.filter(function (d) { return String(d.deviceType) === String(deviceType); });
            } catch (e) { return []; }
        };
    }

    var deviceTypes = ['trainer', 'heartRate', 'powerMeter', 'speed'];
    const deviceTypeLabels = {
        trainer: '스마트 트레이너',
        heartRate: '심박계',
        powerMeter: '파워미터',
        speed: '속도계 센서'
    };

    deviceTypes.forEach(deviceType => {
        const savedDevices = getSavedDevicesByTypeFn(deviceType);
        if (savedDevices.length === 0) return;

        let itemId = '';
        switch (deviceType) {
            case 'trainer': itemId = 'bluetoothTrainerItem'; break;
            case 'heartRate': itemId = 'bluetoothHRItem'; break;
            case 'powerMeter': itemId = 'bluetoothPMItem'; break;
            case 'speed': itemId = 'bluetoothSpeedItem'; break;
        }

        const mainItem = __indivEl(itemId);
        if (!mainItem) return;

        const savedListId = 'bluetoothSaved' + deviceType.charAt(0).toUpperCase() + deviceType.slice(1) + 'List';
        const existingList = __indivEl(savedListId);
        if (existingList) existingList.remove();

        // 저장된 기기 목록 컨테이너 (구분선은 디바이스+저장 목록 아래에, 글자는 디바이스 텍스트 시작 위치에 맞춤)
        const savedListContainer = document.createElement('div');
        savedListContainer.id = __indivIdPrefix + savedListId;
        savedListContainer.style.cssText = 'padding-top: 4px; margin-top: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); padding-bottom: 8px; margin-bottom: 8px;';

        const header = document.createElement('div');
        header.style.cssText = 'font-size: 11px; color: #888; padding: 4px 12px 4px 34px; margin-bottom: 4px; text-align: left;';
        header.textContent = '⭐ 저장된 ' + deviceTypeLabels[deviceType];
        savedListContainer.appendChild(header);

        savedDevices.forEach(saved => {
            const savedItem = document.createElement('div');
            savedItem.className = 'bluetooth-dropdown-item';
            savedItem.style.cssText = 'padding: 8px 12px 8px 34px; font-size: 13px; cursor: pointer; text-align: left; display: flex; align-items: center; justify-content: space-between; gap: 8px;';

            const labelWrap = document.createElement('span');
            labelWrap.style.cssText = 'flex: 1; min-width: 0;';
            labelWrap.onclick = (e) => {
                e.stopPropagation();
                connectBluetoothDevice(deviceType, saved.deviceId);
            };

            const nickname = document.createElement('span');
            nickname.textContent = saved.nickname || saved.name || '알 수 없는 기기';
            nickname.style.cssText = 'color: #fff;';

            const deviceName = document.createElement('span');
            deviceName.textContent = ' (' + (saved.name || '') + ')';
            deviceName.style.cssText = 'color: #888; font-size: 11px;';

            labelWrap.appendChild(nickname);
            labelWrap.appendChild(deviceName);
            savedItem.appendChild(labelWrap);

            const deleteBtn = document.createElement('span');
            deleteBtn.textContent = '삭제';
            deleteBtn.style.cssText = 'color: #f87171; font-size: 12px; flex-shrink: 0; cursor: pointer;';
            deleteBtn.onclick = (e) => {
                e.stopPropagation();
                var removed = false;
                if (typeof window.removeSavedDevice === 'function') {
                    removed = window.removeSavedDevice(saved.deviceId, deviceType);
                }
                if (removed && typeof showToast === 'function') {
                    showToast('저장된 기기가 목록에서 삭제되었습니다.');
                }
                if (typeof updateBluetoothIndividualDropdownWithSavedDevices === 'function') {
                    updateBluetoothIndividualDropdownWithSavedDevices();
                }
            };
            savedItem.appendChild(deleteBtn);
            savedListContainer.appendChild(savedItem);
        });

        mainItem.parentNode.insertBefore(savedListContainer, mainItem.nextSibling);
    });
}

// 블루투스 디바이스 연결 함수 (모바일 개인훈련 대시보드와 동일 로직)
// savedDeviceId 있음: reconnectToSavedDevice → connectToSavedDeviceById(이름 필터) → 실패 시 일반 검색 폴백
// savedDeviceId 없음: connectTrainer/connectHeartRate/connectPowerMeter (하이브리드)
async function connectBluetoothDevice(deviceType, savedDeviceId) {
    console.log('[BluetoothIndividual] connectBluetoothDevice 호출됨:', deviceType, savedDeviceId || '(새 기기 검색)');

    var dropdown = __indivEl('bluetoothDropdown');
    if (dropdown) {
        dropdown.classList.remove('show');
        document.removeEventListener('click', closeBluetoothDropdownOnOutsideClick, true);
    }

    // 저장된 기기 클릭 시: 모바일과 동일 플로우 (reconnect → connectById → 실패 시 일반 검색)
    if (savedDeviceId) {
        var reconnectFn = typeof window.reconnectToSavedDevice === 'function' ? window.reconnectToSavedDevice : null;
        if (reconnectFn) {
            var result = null;
            if (typeof showConnectionStatus === 'function') showConnectionStatus(true);
            if (typeof showToast === 'function') showToast('저장된 기기 검색 중…');
            try { result = await reconnectFn(savedDeviceId, deviceType); } catch (e) { result = null; }
            if (typeof showConnectionStatus === 'function') showConnectionStatus(false);

            if (!result && typeof window.connectToSavedDeviceById === 'function') {
                try {
                    if (typeof showConnectionStatus === 'function') showConnectionStatus(true);
                    if (typeof showToast === 'function') showToast('저장된 기기 이름으로 연결 시도 중…');
                    var out = await window.connectToSavedDeviceById(savedDeviceId, deviceType);
                    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
                    if (out) {
                        updateBluetoothConnectionStatus();
                        updateFirebaseDevices();
                        if (typeof window.updateDevicesList === 'function') window.updateDevicesList();
                        return;
                    }
                } catch (byIdErr) {
                    if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
                    console.warn('[BluetoothIndividual] connectToSavedDeviceById 실패:', byIdErr);
                }
            } else if (result) {
                updateBluetoothConnectionStatus();
                updateFirebaseDevices();
                if (typeof window.updateDevicesList === 'function') window.updateDevicesList();
                return;
            }
        } else if (typeof window.connectToSavedDeviceById === 'function') {
            try {
                if (typeof showConnectionStatus === 'function') showConnectionStatus(true);
                if (typeof showToast === 'function') showToast('저장된 기기 이름으로 연결 시도 중…');
                var out = await window.connectToSavedDeviceById(savedDeviceId, deviceType);
                if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
                if (out) {
                    updateBluetoothConnectionStatus();
                    updateFirebaseDevices();
                    if (typeof window.updateDevicesList === 'function') window.updateDevicesList();
                    return;
                }
            } catch (byIdErr) {
                if (typeof showConnectionStatus === 'function') showConnectionStatus(false);
                console.warn('[BluetoothIndividual] connectToSavedDeviceById 실패:', byIdErr);
            }
        }

        if (typeof showToast === 'function') showToast('저장된 기기를 찾을 수 없습니다. 전원과 연결 상태를 확인해주세요.');
        return;
    }

    // 새 기기 검색: 신규 검색 의도로 연결 함수에 true 전달 (Phase 1/1b 건너뛰고 즉시 전체 검색창 오픈)
    var connectFunction = deviceType === 'trainer' ? window.connectTrainer : deviceType === 'heartRate' ? window.connectHeartRate : deviceType === 'powerMeter' ? window.connectPowerMeter : deviceType === 'speed' ? window.connectSpeedometer : null;
    if (!connectFunction || typeof connectFunction !== 'function') {
        await new Promise(function (r) { setTimeout(r, 300); });
        connectFunction = deviceType === 'trainer' ? window.connectTrainer : deviceType === 'heartRate' ? window.connectHeartRate : deviceType === 'powerMeter' ? window.connectPowerMeter : deviceType === 'speed' ? window.connectSpeedometer : null;
    }
    if (!connectFunction || typeof connectFunction !== 'function') {
        console.error('[BluetoothIndividual] 블루투스 연결 함수를 찾을 수 없습니다:', deviceType);
        if (typeof showToast === 'function') showToast('블루투스 연결 기능이 로드되지 않았습니다. 페이지를 새로고침해 주세요.');
        else alert('블루투스 연결 기능이 로드되지 않았습니다. 페이지를 새로고침해 주세요.');
        return;
    }

    try {
        console.log('[BluetoothIndividual] 블루투스 디바이스 연결 시도 (신규 검색):', deviceType);
        await connectFunction(true);
        updateBluetoothConnectionStatus();
        updateFirebaseDevices();
        if (typeof window.updateDevicesList === 'function') window.updateDevicesList();
    } catch (error) {
        console.error('[BluetoothIndividual] 블루투스 디바이스 연결 실패:', deviceType, error);
        if (typeof showToast === 'function') showToast('연결 실패: ' + (error.message || '알 수 없는 오류'));
    }
}

// 블루투스 연결 상태 업데이트 함수
function updateBluetoothConnectionStatus() {
    const hrItem = __indivEl('bluetoothHRItem');
    const hrStatus = __indivEl('heartRateStatus');
    const trainerItem = __indivEl('bluetoothTrainerItem');
    const trainerStatus = __indivEl('trainerStatus');
    const pmItem = __indivEl('bluetoothPMItem');
    const pmStatus = __indivEl('powerMeterStatus');
    const speedItem = __indivEl('bluetoothSpeedItem');
    const speedStatus = __indivEl('speedStatus');
    const connectBtn = __indivEl('bluetoothConnectBtn');
    
    // 이전 연결 상태 저장 (변경 감지용)
    const prevHRConnected = hrItem?.classList.contains('connected') || false;
    const prevTrainerConnected = trainerItem?.classList.contains('connected') || false;
    const prevPMConnected = pmItem?.classList.contains('connected') || false;
    const prevSpeedConnected = speedItem?.classList.contains('connected') || false;
    
    // 심박계 상태
    if (window.connectedDevices?.heartRate) {
        if (hrItem) hrItem.classList.add('connected');
        if (hrStatus) {
            hrStatus.textContent = '연결됨';
            hrStatus.style.color = '#00d4aa';
        }
    } else {
        if (hrItem) hrItem.classList.remove('connected');
        if (hrStatus) {
            hrStatus.textContent = (window._stelvioDisconnectedTypes && window._stelvioDisconnectedTypes.heartRate) ? '연결해제' : '미연결';
            hrStatus.style.color = '#888';
        }
    }
    
    // 스마트 트레이너 상태
    if (window.connectedDevices?.trainer) {
        if (trainerItem) trainerItem.classList.add('connected');
        if (trainerStatus) {
            trainerStatus.textContent = '연결됨';
            trainerStatus.style.color = '#00d4aa';
        }
        
        // ERG 동작 메뉴 표시 (스마트 트레이너 연결 시)
        const ergMenu = __indivEl('bluetoothErgMenu');
        if (ergMenu) {
            ergMenu.style.display = 'block';
        }
        
        // ErgController 연결 상태 업데이트
        if (window.ergController) {
            window.ergController.updateConnectionStatus('connected');
        }
    } else {
        if (trainerItem) trainerItem.classList.remove('connected');
        if (trainerStatus) {
            trainerStatus.textContent = (window._stelvioDisconnectedTypes && window._stelvioDisconnectedTypes.trainer) ? '연결해제' : '미연결';
            trainerStatus.style.color = '#888';
        }
        
        // ERG 동작 메뉴 숨김 (스마트 트레이너 미연결 시)
        const ergMenu = __indivEl('bluetoothErgMenu');
        if (ergMenu) {
            ergMenu.style.display = 'none';
        }
        
        // ErgController 연결 상태 업데이트
        if (window.ergController) {
            window.ergController.updateConnectionStatus('disconnected');
        }
    }
    
    // 파워미터 상태
    if (window.connectedDevices?.powerMeter) {
        if (pmItem) pmItem.classList.add('connected');
        if (pmStatus) {
            pmStatus.textContent = '연결됨';
            pmStatus.style.color = '#00d4aa';
        }
    } else {
        if (pmItem) pmItem.classList.remove('connected');
        if (pmStatus) {
            pmStatus.textContent = (window._stelvioDisconnectedTypes && window._stelvioDisconnectedTypes.powerMeter) ? '연결해제' : '미연결';
            pmStatus.style.color = '#888';
        }
    }
    
    // 속도계 센서 상태
    if (window.connectedDevices?.speed) {
        if (speedItem) speedItem.classList.add('connected');
        if (speedStatus) {
            speedStatus.textContent = '연결됨';
            speedStatus.style.color = '#00d4aa';
        }
    } else {
        if (speedItem) speedItem.classList.remove('connected');
        if (speedStatus) {
            speedStatus.textContent = (window._stelvioDisconnectedTypes && window._stelvioDisconnectedTypes.speed) ? '연결해제' : '미연결';
            speedStatus.style.color = '#888';
        }
    }
    
    // 연결 버튼 상태 업데이트 (연결된 디바이스가 하나라도 있으면)
    if (connectBtn) {
        if (window.connectedDevices?.heartRate || window.connectedDevices?.trainer || window.connectedDevices?.powerMeter || window.connectedDevices?.speed) {
            connectBtn.classList.add('has-connection');
        } else {
            connectBtn.classList.remove('has-connection');
        }
    }
    
    if (typeof window.stelvioSyncSensorIcons === 'function') window.stelvioSyncSensorIcons(); // 연결 버튼 센서 아이콘

    // 연결 상태가 변경되었으면 Firebase 업데이트
    const currentHRConnected = window.connectedDevices?.heartRate ? true : false;
    const currentTrainerConnected = window.connectedDevices?.trainer ? true : false;
    const currentPMConnected = window.connectedDevices?.powerMeter ? true : false;
    const currentSpeedConnected = window.connectedDevices?.speed ? true : false;
    
    if (prevHRConnected !== currentHRConnected || 
        prevTrainerConnected !== currentTrainerConnected || 
        prevPMConnected !== currentPMConnected ||
        prevSpeedConnected !== currentSpeedConnected) {
        // 연결 상태가 변경되었으므로 Firebase 업데이트
        updateFirebaseDevices();
    }
}

// 전역 함수로 노출
/**
 * Bluetooth 개인 훈련 대시보드 종료 (초기화면으로 이동)
 * 훈련 중이면 종료 전까지의 훈련 로그를 저장한 뒤 종료
 */
function exitBluetoothIndividualTraining() {
    // Bluetooth 개인 훈련 대시보드 화면인지 확인 (독립적 구동 보장)
    const isBluetoothIndividualScreen = window.location.pathname.includes('bluetoothIndividual.html') || __indivIdPrefix;
    if (!isBluetoothIndividualScreen) {
        return; // 다른 화면에서는 실행하지 않음
    }
    
    // 드롭다운 닫기
    const dropdown = __indivEl('bluetoothDropdown');
    if (dropdown) {
        dropdown.classList.remove('show');
        document.removeEventListener('click', closeBluetoothDropdownOnOutsideClick);
    }
    
    if (!confirm('초기화면으로 나가시겠습니까?')) {
        return;
    }

    function doExit() {
        if (typeof window.wakeLockControl !== 'undefined' && typeof window.wakeLockControl.release === 'function') {
            window.wakeLockControl.release();
        }
        if (typeof window.showScreen === 'function' && document.getElementById('indoorTrainingSubScreen')) { window.showScreen('indoorTrainingSubScreen'); return; }
        window.location.href = 'index.html#basecampScreen';
        console.log('[Bluetooth 개인 훈련] 초기화면으로 이동');
    }

    var isTrainingRunning = window.currentTrainingState === 'running';
    if (!isTrainingRunning) {
        doExit();
        return;
    }

    // 훈련 중: 경과시간 갱신 → 결과 저장 후 종료
    if (bluetoothIndividualTrainingStartTime) {
        bluetoothIndividualTotalElapsedTime = Math.floor((Date.now() - bluetoothIndividualTrainingStartTime) / 1000);
    }
    window.lastElapsedTime = bluetoothIndividualTotalElapsedTime || 0;
    console.log('[Bluetooth 개인 훈련] 연결>종료 시 훈련 로그 저장 후 종료, elapsedTime:', window.lastElapsedTime);

    var beforeAccPoints = window.currentUser?.acc_points || 0;
    var beforeRemPoints = window.currentUser?.rem_points || 0;
    window.beforeTrainingPoints = { acc_points: beforeAccPoints, rem_points: beforeRemPoints };

    __indivStopTrainingMetrics();
    (async function saveAndExit() {
        try {
            if (window.trainingResults && typeof window.trainingResults.endSession === 'function') {
                window.trainingResults.endSession();
            }
            var extra = {
                workoutId: window.currentWorkout?.id || '',
                workoutName: window.currentWorkout?.title || window.currentWorkout?.name || '',
                elapsedTime: window.lastElapsedTime || 0,
                completionType: 'early_exit',
                appVersion: '1.0.0',
                timestamp: new Date().toISOString(),
                source: 'bluetooth_individual_dashboard'
            };
            if (window.trainingResults && typeof window.trainingResults.saveTrainingResult === 'function') {
                await window.trainingResults.saveTrainingResult(extra);
            }
            await (window.trainingResults?.initializeResultScreen?.() || Promise.resolve());
        } catch (e) {
            console.error('[Bluetooth 개인 훈련] 종료 시 저장 오류:', e);
            if (typeof showToast === 'function') showToast('훈련 로그 저장 중 오류가 났습니다. 초기화면으로 이동합니다.');
        }
        doExit();
    })();
}

/** 좌측 상단 둥근네모(이름) 클릭 시 베이스캠프로 이동하고 블루투스 화면 닫기 */
function goToBaseCampAndClose() {
    try {
        if (typeof window.showScreen === 'function' && document.getElementById('indoorTrainingSubScreen')) { window.showScreen('indoorTrainingSubScreen'); return; }
        if (window.opener && !window.opener.closed && typeof window.opener.showScreen === 'function') {
            window.opener.showScreen('basecampScreen');
            window.close();
            return;
        }
        if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'NAVIGATE_BASE_CAMP', screen: 'basecampScreen' }));
        }
        // 앱에서 window.close()가 동작하지 않는 경우(직접 이동한 페이지) 대비: 메인 페이지로 이동해 베이스캠프 표시
        window.location.href = 'index.html#basecampScreen';
    } catch (e) {
        window.location.href = 'index.html#basecampScreen';
    }
}
window.goToBaseCampAndClose = goToBaseCampAndClose;

// 전역 함수로 노출 (app.js가 window.toggleBluetoothDropdown를 덮어쓰므로, 통합 화면은 toggleBluetoothIndividualConnectDropdown 사용)
window.toggleBluetoothDropdown = toggleBluetoothDropdown;
// 통합 화면 전용: 클로저로 bluetoothIndividual 전용 토글 함수 고정 (app.js 덮어쓰기 영향 받지 않음)
var _toggleBluetoothIndividualDropdownImpl = toggleBluetoothDropdown;
window.toggleBluetoothIndividualConnectDropdown = function () {
    if (typeof _toggleBluetoothIndividualDropdownImpl === 'function') {
        _toggleBluetoothIndividualDropdownImpl();
    }
};
window.connectBluetoothDevice = connectBluetoothDevice;
window.exitBluetoothIndividualTraining = exitBluetoothIndividualTraining;
window.updateBluetoothConnectionStatus = updateBluetoothConnectionStatus;
window.updateFirebaseDevices = updateFirebaseDevices;
window.updateBluetoothIndividualDropdownWithSavedDevices = updateBluetoothIndividualDropdownWithSavedDevices;

// 모바일과 동일: 연결 성공 시 대시보드 UI 즉시 갱신 (bluetooth.js의 stelvio-bluetooth-connected 수신)
if (typeof window.addEventListener === 'function') {
    window.addEventListener('stelvio-live-data-reset', function () {
        if (typeof updateDashboard === 'function') updateDashboard();
        if (typeof updateIndivSpeedArc === 'function') updateIndivSpeedArc();
    });
    window.addEventListener('stelvio-bluetooth-connected', function () {
        if (typeof updateBluetoothConnectionStatus === 'function') updateBluetoothConnectionStatus();
        if (typeof updateBluetoothIndividualDropdownWithSavedDevices === 'function') updateBluetoothIndividualDropdownWithSavedDevices();
        if (typeof updateFirebaseDevices === 'function') updateFirebaseDevices();
    });
}

// 하이브리드: 앱에서 heartRateUpdate 수신 시 liveData.heartRate 반영 + 블루투스 개인훈련 대시보드(ui-hr) 즉시 갱신
if (typeof window.addEventListener === 'function') {
    window.addEventListener('heartRateUpdate', function (e) {
        var d = e && e.detail;
        var bpm = NaN;
        if (typeof d === 'number' && !isNaN(d)) bpm = d;
        else if (d != null && typeof d === 'object' && (d.bpm != null || d.heartRate != null)) bpm = Number(d.bpm != null ? d.bpm : d.heartRate);
        else if (d != null) bpm = Number(d);
        if (!isNaN(bpm) && bpm > 0) bpm = Math.round(Math.min(255, Math.max(0, bpm)));
        if (!window.liveData) window.liveData = { power: 0, heartRate: 0, cadence: 0, targetPower: 0 };
        if (!isNaN(bpm) && bpm >= 0) window.liveData.heartRate = bpm;
        if (typeof updateDashboard === 'function') updateDashboard();
    });
}

// 초기 속도계 눈금 및 레이블 생성
// ErgController 초기화 함수 (BluetoothIndividual 전용)
function initBluetoothIndividualErgController() {
    if (!window.ergController) {
        console.warn('[BluetoothIndividual] ErgController를 찾을 수 없습니다');
        return;
    }

    console.log('[BluetoothIndividual] ErgController 초기화 시작');

    // ERG 상태 구독 (반응형 상태 관리)
    window.ergController.subscribe((state, key, value) => {
        if (key === 'enabled') {
            // ERG 모드 활성화/비활성화 시 UI 업데이트
            const ergToggle = __indivEl('bluetoothErgToggle');
            const ergStatus = __indivEl('bluetoothErgStatus');
            if (ergToggle) {
                ergToggle.checked = value;
            }
            if (ergStatus) {
                ergStatus.textContent = value ? 'ON' : 'OFF';
                ergStatus.style.color = value ? '#00d4aa' : '#888';
            }
            console.log('[BluetoothIndividual] ERG 모드 상태:', value ? 'ON' : 'OFF');
        }
        if (key === 'targetPower') {
            // 목표 파워 변경 시 UI 업데이트
            const targetPowerInput = __indivEl('bluetoothErgTargetPower');
            if (targetPowerInput) {
                targetPowerInput.value = Math.round(value);
            }
            // window.liveData.targetPower도 업데이트 (기존 코드와 호환성)
            if (window.liveData) {
                window.liveData.targetPower = value;
            }
            console.log('[BluetoothIndividual] 목표 파워 변경:', value, 'W');
        }
        if (key === 'fatigueLevel' && value > 70) {
            // 피로도가 높을 때 사용자에게 알림
            console.warn('[BluetoothIndividual] 피로도 감지:', value);
            if (typeof showToast === 'function') {
                showToast(`⚠️ 피로도 감지! ERG 강도를 낮춥니다.`);
            }
        }
    });

    // window.liveData.targetPower 변경 감지 (세그먼트 변경 시 자동 업데이트)
    let lastTargetPower = window.liveData?.targetPower || 0;
    const checkTargetPowerChange = () => {
        const currentTargetPower = window.liveData?.targetPower || 0;
        if (currentTargetPower !== lastTargetPower && currentTargetPower > 0) {
            // 목표 파워가 변경되었고 ERG 모드가 활성화되어 있으면 자동 업데이트
            if (window.ergController.state.enabled) {
                window.ergController.setTargetPower(currentTargetPower).catch(err => {
                    console.warn('[BluetoothIndividual] ErgController 목표 파워 자동 업데이트 실패:', err);
                });
            }
            lastTargetPower = currentTargetPower;
        }
    };
    
    // 1초마다 목표 파워 변경 확인
    setInterval(checkTargetPowerChange, 1000);

    // ERG 토글 버튼 이벤트 리스너
    const ergToggle = __indivEl('bluetoothErgToggle');
    if (ergToggle) {
        ergToggle.addEventListener('change', async (e) => {
            try {
                await window.ergController.toggleErgMode(e.target.checked);
            } catch (err) {
                console.error('[BluetoothIndividual] ERG 모드 토글 오류:', err);
                if (typeof showToast === 'function') {
                    // ErgController에서 던진 구체적인 에러 메시지 표시
                    const errorMessage = err.message || '스마트로라 연결을 확인해주세요.';
                    showToast(errorMessage);
                }
                e.target.checked = !e.target.checked; // 실패 시 UI 원복
            }
        });
    }

    // 목표 파워 설정 버튼 이벤트 리스너
    const ergSetBtn = __indivEl('bluetoothErgSetBtn');
    const ergTargetPowerInput = __indivEl('bluetoothErgTargetPower');
    if (ergSetBtn && ergTargetPowerInput) {
        ergSetBtn.addEventListener('click', () => {
            const targetPower = Number(ergTargetPowerInput.value) || 0;
            if (targetPower > 0) {
                window.ergController.setTargetPower(targetPower);
                if (typeof showToast === 'function') {
                    showToast(`목표 파워 ${targetPower}W로 설정되었습니다.`);
                }
            } else {
                if (typeof showToast === 'function') {
                    showToast('유효한 목표 파워를 입력해주세요.');
                }
            }
        });

        // Enter 키로도 설정 가능
        ergTargetPowerInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                ergSetBtn.click();
            }
        });
    }

    // 연결 상태 업데이트
    const isTrainerConnected = window.connectedDevices?.trainer?.controlPoint;
    if (isTrainerConnected) {
        window.ergController.updateConnectionStatus('connected');
    }

    // 케이던스 업데이트 (Edge AI 분석용)
    if (window.liveData && window.liveData.cadence) {
        window.ergController.updateCadence(window.liveData.cadence);
    }

    console.log('[BluetoothIndividual] ErgController 초기화 완료');
}

// 페이지 로드 시 모든 모달 초기화 (숨김 상태로 확실히 설정)
function initializeCelebrationModal() {
    const celebrationModal = __indivEl('bluetoothMileageCelebrationModal');
    if (celebrationModal) {
        celebrationModal.classList.add(__indivHiddenClass);
        celebrationModal.style.display = 'none';
        console.log('[Bluetooth 개인 훈련] 축하 모달 초기화 완료 (숨김 상태)');
    }
    
    // 훈련 결과 모달도 초기화
    const resultModal = __indivEl('trainingResultModal');
    if (resultModal) {
        resultModal.classList.add(__indivHiddenClass);
        resultModal.style.display = 'none';
        console.log('[Bluetooth 개인 훈련] 훈련 결과 모달 초기화 완료 (숨김 상태)');
    }
    
    // 카운트다운 오버레이도 초기화
    const countdownOverlay = __indivEl('countdownOverlay');
    if (countdownOverlay) {
        countdownOverlay.classList.add(__indivHiddenClass);
        countdownOverlay.style.display = 'none';
        console.log('[Bluetooth 개인 훈련] 카운트다운 오버레이 초기화 완료 (숨김 상태)');
    }
}

// 사용자 정보 초기화 함수 (window.currentUser에서 가져오기) - 강화된 버전
function initializeUserInfo() {
    try {
        let userName = null;
        
        // 1순위: window.currentUser 확인
        if (window.currentUser && window.currentUser.name) {
            userName = String(window.currentUser.name).trim();
            console.log('[Bluetooth 개인 훈련] 사용자 이름 (window.currentUser):', userName);
        } 
        // 2순위: localStorage에서 가져오기
        else {
            const storedUser = localStorage.getItem('currentUser');
            if (storedUser) {
                try {
                    const userData = JSON.parse(storedUser);
                    if (userData && userData.name) {
                        userName = String(userData.name).trim();
                        window.currentUser = userData;
                        console.log('[Bluetooth 개인 훈련] 사용자 이름 (localStorage):', userName);
                    }
                } catch (e) {
                    console.warn('[Bluetooth 개인 훈련] localStorage 사용자 정보 파싱 실패:', e);
                }
            }
        }
        
        // 사용자 이름이 있으면 모든 관련 요소 업데이트
        if (userName && userName !== 'null' && userName !== 'undefined') {
            const nameEl = __indivEl('bluetooth-dashboard-user-name');
            if (nameEl) {
                nameEl.textContent = userName;
                console.log('[Bluetooth 개인 훈련] ✅ 좌측 사용자 이름 업데이트:', userName);
            }
            
            // bluetoothUserName 요소 업데이트 (있는 경우)
            const userNameEl = __indivEl('bluetoothUserName');
            if (userNameEl) {
                userNameEl.textContent = userName;
                console.log('[Bluetooth 개인 훈련] ✅ bluetoothUserName 업데이트:', userName);
            }
        } else {
            console.warn('[Bluetooth 개인 훈련] ⚠️ 사용자 이름을 찾을 수 없습니다.');
        }
    } catch (error) {
        console.warn('[Bluetooth 개인 훈련] 사용자 정보 초기화 실패:', error);
    }
}

/** SPA 전용: 화면 꺼짐 방지 — StelvioWakeLock 브리지 (window.wakeLockControl) */
function initializeBluetoothIndividualWakeLockForSPA() {
    if (window.__bluetoothIndividualWakeLockInitialized) return;
    window.__bluetoothIndividualWakeLockInitialized = true;
    window.wakeLockControl = {
        request: function () {
            if (typeof window.StelvioWakeLock !== 'undefined' && window.StelvioWakeLock.refresh) {
                return Promise.resolve(window.StelvioWakeLock.refresh());
            }
            return Promise.resolve();
        },
        release: function () {
            if (typeof window.StelvioWakeLock !== 'undefined' && window.StelvioWakeLock.releaseLegacy) {
                return Promise.resolve(window.StelvioWakeLock.releaseLegacy());
            }
            return Promise.resolve();
        }
    };
    console.log('[BluetoothIndividual] StelvioWakeLock bridge (wake lock)');
}

/** SPA 전용: Pull-to-refresh 방지 (모바일 대시보드·구버전 bluetoothIndividual.html과 동일, iOS/Bluefy 강화) */
function initializeBluetoothIndividualPullToRefreshPrevention() {
    if (window.__bluetoothIndividualP2RInitialized) return;
    window.__bluetoothIndividualP2RInitialized = true;
    teardownBluetoothIndividualPullToRefreshPrevention();
    var screenEl = document.getElementById('bluetoothIndividualScreen');
    if (!screenEl) return;
    function isIOS() { var ua = navigator.userAgent || ''; return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
    function isBluefy() { return /Bluefy/i.test(navigator.userAgent || ''); }
    var isIOSDevice = isIOS();
    var isBluefyApp = isBluefy();
    var touchStartY = 0;
    var lastScrollY = 0;
    var isScrolling = false;
    function isAtTop() {
        return (window.scrollY === 0 || window.scrollY <= 1) &&
            (screenEl.scrollTop === 0 || screenEl.scrollTop <= 1) &&
            (document.documentElement.scrollTop === 0 || document.documentElement.scrollTop <= 1);
    }
    function touchStartHandler(e) {
        if (e.touches && e.touches.length) {
            touchStartY = e.touches[0].clientY;
            lastScrollY = window.scrollY || screenEl.scrollTop || document.documentElement.scrollTop || 0;
            isScrolling = false;
        }
    }
    function touchMoveHandler(e) {
        if (!e.touches || !e.touches.length) return;
        var touchY = e.touches[0].clientY;
        var deltaY = touchY - touchStartY;
        var currentScrollY = window.scrollY || screenEl.scrollTop || document.documentElement.scrollTop || 0;
        if (Math.abs(currentScrollY - lastScrollY) > 1) isScrolling = true;
        lastScrollY = currentScrollY;
        if (deltaY > 0) {
            var threshold = (isIOSDevice || isBluefyApp) ? 3 : 10;
            var shouldBlock = deltaY > threshold || ((isIOSDevice || isBluefyApp) && isAtTop());
            if (shouldBlock) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                return false;
            }
        }
    }
    function touchEndHandler() { touchStartY = 0; lastScrollY = 0; isScrolling = false; }
    function documentTouchMoveHandler(e) {
        var target = e.target;
        if (screenEl && (screenEl.contains(target) || target === screenEl)) {
            var touchY = e.touches && e.touches[0] ? e.touches[0].clientY : 0;
            var deltaY = touchY - touchStartY;
            if (deltaY > 3 && (isIOSDevice || isBluefyApp)) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                return false;
            }
        }
    }
    function beforeUnloadHandler(e) {
        if (window.currentTrainingState === 'running') {
            e.preventDefault();
            e.returnValue = '훈련이 진행 중입니다. 정말 나가시겠습니까?';
            return e.returnValue;
        }
    }
    screenEl.addEventListener('touchstart', touchStartHandler, { passive: true, capture: true });
    screenEl.addEventListener('touchmove', touchMoveHandler, { passive: false, capture: true });
    screenEl.addEventListener('touchend', touchEndHandler, { passive: true, capture: true });
    document.addEventListener('touchmove', documentTouchMoveHandler, { passive: false, capture: true });
    window.addEventListener('beforeunload', beforeUnloadHandler);
    window.__bluetoothIndividualP2RHandlers = {
        touchStartHandler: touchStartHandler,
        touchMoveHandler: touchMoveHandler,
        touchEndHandler: touchEndHandler,
        documentTouchMoveHandler: documentTouchMoveHandler,
        beforeUnloadHandler: beforeUnloadHandler
    };
    console.log('[BluetoothIndividual] Pull-to-refresh 방지 초기화 (iOS/Bluefy 강화)', { isIOS: isIOSDevice, isBluefy: isBluefyApp });
}
function teardownBluetoothIndividualPullToRefreshPrevention() {
    var screenEl = document.getElementById('bluetoothIndividualScreen');
    var refs = window.__bluetoothIndividualP2RHandlers;
    if (!refs || !screenEl) return;
    screenEl.removeEventListener('touchstart', refs.touchStartHandler, { capture: true });
    screenEl.removeEventListener('touchmove', refs.touchMoveHandler, { capture: true });
    screenEl.removeEventListener('touchend', refs.touchEndHandler, { capture: true });
    document.removeEventListener('touchmove', refs.documentTouchMoveHandler, { capture: true });
    window.removeEventListener('beforeunload', refs.beforeUnloadHandler);
    window.__bluetoothIndividualP2RHandlers = null;
    window.__bluetoothIndividualP2RInitialized = false;
    console.log('[BluetoothIndividual] Pull-to-refresh 방지 해제');
}

/** 통합 스크린(SPA) 전용: 화면이 열릴 때 한 번만 호출. Firebase 리스너 + 블루투스 대시보드 + UI 초기화 */
function runBluetoothIndividualScreenInit() {
    initializeCelebrationModal();
    lockScreenOrientation();
    initializeBluetoothIndividualPullToRefreshPrevention();
    sendRequestAutoConnectIfInApp();
    // 연결 버튼: 화면 컨테이너에 위임 처리해 항상 통합 화면 전용 토글 동작 (웹=드롭다운, 앱=Device Settings)
    var screenEl = document.getElementById('bluetoothIndividualScreen');
    if (screenEl && !screenEl._indivConnectDelegate) {
        screenEl._indivConnectDelegate = true;
        screenEl.addEventListener('click', function (e) {
            var btn = e.target && (e.target.closest ? e.target.closest('#indiv-bluetoothConnectBtn') : (e.target.id === 'indiv-bluetoothConnectBtn' ? e.target : null));
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            if (typeof window.toggleBluetoothIndividualConnectDropdown === 'function') {
                window.toggleBluetoothIndividualConnectDropdown();
            } else {
                toggleBluetoothDropdown();
            }
        });
        console.log('[BluetoothIndividual] 연결 버튼 위임 핸들러 등록 완료');
    }
    // 사용자 이름 클릭: STELVIO 종료 확인 팝업 후 경로 선택 화면(베이스캠프)으로 이동 (취소 시 팝업만 닫힘)
    const userNameWrap = __indivEl('bluetooth-user-name-wrap');
    if (userNameWrap) {
        userNameWrap.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            function goRouteSelectScreen() {
                if (typeof showScreen === 'function') {
                    showScreen('indoorTrainingSubScreen');
                } else {
                    try { window.location.href = 'index.html'; } catch (err) {}
                }
            }
            if (typeof window.showStelvioExitConfirmPopup === 'function') {
                window.showStelvioExitConfirmPopup(goRouteSelectScreen);
            } else {
                goRouteSelectScreen();
            }
        });
    }
    initializeIndividualIntensitySlider();
    initializeUserInfo();
    loadUserInfoAndUpdateName();
    setTimeout(() => loadUserInfoAndUpdateName(), 1000);
    setTimeout(() => loadUserInfoAndUpdateName(), 3000);
    setTimeout(() => {
        updateGaugeTicksAndLabels();
        if (typeof updateIndivSpeedArc === 'function') updateIndivSpeedArc();
        console.log('[BluetoothIndividual] 초기 속도계 눈금 및 레이블 생성 완료');
    }, 100);
    indivStartGaugeAnimationLoop();
    setTimeout(() => initBluetoothIndividualErgController(), 500);
    setTimeout(() => {
        updateBluetoothConnectionStatus();
        setInterval(updateBluetoothConnectionStatus, 1000);
    }, 1000);
    window.addEventListener('beforeunload', unlockScreenOrientation);
    window.addEventListener('pagehide', unlockScreenOrientation);
    initializeCelebrationModal();
}

if (__indivIdPrefix) {
    // 통합 모드: 로드 시 초기화하지 않음. 화면 표시 시 index에서 initBluetoothIndividualIntegratedScreen() 호출
    window.initBluetoothIndividualIntegratedScreen = function () {
        if (typeof window.__bluetoothIndividualTrackId !== 'undefined' && window.__bluetoothIndividualTrackId != null && window.__bluetoothIndividualTrackId !== '') {
            myTrackId = String(window.__bluetoothIndividualTrackId);
        }
        if (window.__bluetoothIndividualIntegratedScreenInitialized) {
            // 2026-10-10: 재입장 — 이탈 시(showScreen) 리스너가 해제되므로 매 입장마다 현재 방·트랙으로 다시 구독한다.
            // (기존에는 초기화 플래그 때문에 두 번째 입장부터 워크아웃·진행 상태 구독이 연결되지 않았다)
            var curKey = String(window.SESSION_ID || '') + '|' + String(myTrackId || '');
            if (window.__bluetoothIndividualFirebaseListenersAttached && window.__btIndivAttachedKey !== curKey) {
                detachBluetoothIndividualFirebaseListeners();
            }
            userDataLoaded = false;
            __indivEnsureSender('reenter'); // 2026-11-05: 재입장 시 Coach 전송 타이머 재시작(앱 재실행 전까지 0 으로 보이던 간헐 오류)
            if (window.__bluetoothIndividualFirebaseListenersAttached) {
                (window.__btIndivWatchers || []).forEach(function (w) { try { w.replay(); } catch (e) {} });
            } else {
                attachBluetoothIndividualFirebaseListeners();
            }
            return;
        }
        window.__bluetoothIndividualIntegratedScreenInitialized = true;
        initializeBluetoothIndividualWakeLockForSPA();
        attachBluetoothIndividualFirebaseListeners();
        initializeBluetoothDashboard();
        runBluetoothIndividualScreenInit();
        console.log('[BluetoothIndividual] 통합 스크린 초기화 완료 (Firebase·블루투스·UI)');
    };
} else {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', async () => {
            await lockScreenOrientation();
            runBluetoothIndividualScreenInit();
        });
    } else {
        lockScreenOrientation();
        runBluetoothIndividualScreenInit();
    }
}

// 통합 스크린(index.html)에서 사용: 훈련 종료 확인 팝업 (standalone은 HTML 인라인 스크립트에서 정의)
if (typeof window.showStelvioExitConfirmPopup === 'undefined') {
    var __stelvioExitConfirmPolyDefaults = {
        message: '정말 종료하시겠습니까?',
        cancelText: '취소',
        okText: '확인'
    };
    function __applyStelvioExitConfirmPolyTexts(modal, opts) {
        if (!modal) return;
        var o = opts && typeof opts === 'object' ? opts : {};
        var msgEl = modal.querySelector('.stelvio-exit-confirm-message') || modal.querySelector('.indiv-stelvio-exit-confirm-message');
        var cancelBtn = modal.querySelector('.stelvio-exit-confirm-btn-cancel') || modal.querySelector('.indiv-stelvio-exit-confirm-btn-cancel');
        var okBtn = modal.querySelector('.stelvio-exit-confirm-btn-ok') || modal.querySelector('.indiv-stelvio-exit-confirm-btn-ok');
        if (msgEl) msgEl.textContent = o.message != null ? o.message : __stelvioExitConfirmPolyDefaults.message;
        if (cancelBtn) cancelBtn.textContent = o.cancelText != null ? o.cancelText : __stelvioExitConfirmPolyDefaults.cancelText;
        if (okBtn) okBtn.textContent = o.okText != null ? o.okText : __stelvioExitConfirmPolyDefaults.okText;
    }
    window.showStelvioExitConfirmPopup = function (callback, options) {
        window.__stelvioExitConfirmCallback = typeof callback === 'function' ? callback : function () {};
        var modal = __indivEl('stelvioExitConfirmModal');
        if (modal) {
            __applyStelvioExitConfirmPolyTexts(modal, options);
            modal.classList.remove(__indivIdPrefix ? 'indiv-hidden' : 'hidden');
            modal.style.display = 'flex';
            document.body.style.overflow = 'hidden';
        }
    };
    window.closeStelvioExitConfirmPopup = function () {
        var modal = __indivEl('stelvioExitConfirmModal');
        if (modal) {
            modal.classList.add(__indivIdPrefix ? 'indiv-hidden' : 'hidden');
            modal.style.display = 'none';
            document.body.style.overflow = '';
            __applyStelvioExitConfirmPolyTexts(modal, __stelvioExitConfirmPolyDefaults);
        }
        window.__stelvioExitConfirmCallback = null;
    };
}
