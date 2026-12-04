/**
 * Garmin Connect 연동 (환경설정) + Garmin 출처 판별.
 * Garmin 약관: Garmin 데이터(및 파생값)는 AI 분석에 보내지 않는다 → AI 입력 전에 isGarminLog 로 걸러낸다.
 */
(function (w) {
  'use strict';
  var API = 'https://us-central1-stelvio-ai.cloudfunctions.net/garminConnect';

  w.isGarminLog = function (log) {
    if (!log) return false;
    if (log.has_garmin) return true; // 날짜별 합산 결과에 Garmin 이 섞인 경우
    return [log.activity_id, log.activityId, log.id].some(function (id) {
      return String(id || '').indexOf('garmin-') === 0;
    });
  };

  /** Garmin 브랜드 지침의 출처 표시: "Garmin [기기명]" (기기명을 모르면 "Garmin"). Garmin 기록이 없으면 ''. */
  w.garminAttribution = function (logs) {
    var list = [].concat(logs || []).filter(w.isGarminLog);
    if (!list.length) return '';
    var names = [];
    list.forEach(function (log) {
      var m = /· (Garmin(?: [^·]+)?)\s*$/.exec(String(log.title || ''));
      var name = m ? m[1].trim() : 'Garmin';
      if (names.indexOf(name) < 0) names.push(name);
    });
    return names.join(', ');
  };

  async function call(action, extra) {
    var user = w.authV9 && w.authV9.currentUser;
    if (!user) throw new Error('로그인이 필요합니다.');
    var res = await w.fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await user.getIdToken()) },
      body: JSON.stringify(Object.assign({ action: action }, extra))
    });
    var json = await res.json().catch(function () { return {}; });
    if (!res.ok || !json.success) throw new Error(json.error || 'Garmin 서버에 연결하지 못했습니다.');
    return json;
  }

  // ── AI 차단 지점 ──
  // AI 호출은 모두 브라우저 fetch 로 나가므로 여기 한 곳에서 막는다. 새 AI 기능도 자동 적용된다.
  var AI_SEND = /generativelanguage\.googleapis\.com\/[^?]*:(streamGenerateContent|generateContent)|api\.anthropic\.com\/v1\/messages/;
  var BLOCKED = 'Garmin에서 가져온 기록이 있어 AI 분석을 사용할 수 없습니다. Garmin의 서면 승인을 받으면 다시 제공합니다.';
  var UNKNOWN = 'Garmin 데이터 사용 여부를 확인하지 못해 AI 요청을 보내지 않았습니다. 잠시 후 다시 시도해 주세요.';

  function refuse(message) {
    return new w.Response(JSON.stringify({ type: 'error', error: { type: 'permission_error', code: 403, message: message } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  if (typeof w.fetch === 'function') {
    var nativeFetch = w.fetch;
    w.fetch = function (input, init) {
      var url = String((input && input.url) || input || '');
      if (!AI_SEND.test(url)) return nativeFetch.apply(w, arguments);
      var args = arguments;
      var viewer = w.authV9 && w.authV9.currentUser;
      if (!viewer) return nativeFetch.apply(w, args); // 로그인 전: 훈련 데이터 없음
      var subject = w.currentUser && w.currentUser.id != null ? String(w.currentUser.id) : '';
      return call('aiAllowed', { subject: subject }).then(
        function (r) { return r.allowed === true ? nativeFetch.apply(w, args) : refuse(BLOCKED); },
        function () { return refuse(UNKNOWN); }
      );
    };
  }

  function render(state, message) {
    var line = document.getElementById('settingsGarminStatusLine');
    var connectBtn = document.getElementById('btnConnectGarmin');
    var disconnectBtn = document.getElementById('btnDisconnectGarmin');
    if (!line || !connectBtn || !disconnectBtn) return;
    var connected = !!(state && state.connected);
    var needsAction = connected && (state.expired || !state.activityAllowed);
    var done = connected && !needsAction;
    disconnectBtn.hidden = !connected;
    // 연결되면 연결 버튼 자체가 상태 표시가 된다
    connectBtn.disabled = done;
    connectBtn.textContent = done ? '✓ Garmin Connect 연결됨' : needsAction ? 'Garmin Connect 다시 연결하기' : 'Garmin Connect 연결하기';
    connectBtn.style.background = done ? '#ecfdf5' : '#000';
    connectBtn.style.color = done ? '#15803d' : '#fff';
    connectBtn.style.border = done ? '1px solid #86efac' : 'none';
    connectBtn.style.cursor = done ? 'default' : 'pointer';
    connectBtn.style.opacity = '1';
    line.style.color = needsAction || message ? '#b45309' : connected ? '#15803d' : '#64748b';
    line.textContent = message ? message
      : !connected ? 'Garmin Connect 미연결. 연결하면 이후 라이딩의 파워·심박 기록이 자동으로 들어옵니다.'
      : state.expired ? '연결이 만료되었습니다. 다시 연결해 주세요.'
      : !state.activityAllowed ? '활동 기록 공유가 꺼져 있습니다. 다시 연결하면서 허용해 주세요.'
      : '연결 이후의 새 라이딩이 자동으로 수집됩니다.';
  }

  w.refreshGarminStatus = async function () {
    var block = document.getElementById('settingsGarminBlock');
    if (!block || block.style.display === 'none') return;
    try {
      render(await call('status'));
    } catch (e) {
      render(null, '연결 상태를 확인하지 못했습니다. ' + e.message);
    }
  };

  w.connectGarmin = async function () {
    var btn = document.getElementById('btnConnectGarmin');
    if (btn) btn.disabled = true;
    try {
      w.location.href = (await call('start')).url;
    } catch (e) {
      alert(e.message);
      if (btn) btn.disabled = false;
    }
  };

  w.disconnectGarmin = async function () {
    if (!confirm('Garmin Connect 연결을 해제할까요?\n새 기록 수집이 멈춥니다. 이미 저장된 기록은 남습니다.')) return;
    try {
      render(await call('disconnect'));
    } catch (e) {
      alert(e.message);
    }
  };

  // 환경설정을 어떤 경로로 열든, 블록이 화면에 보일 때마다 상태를 다시 읽는다
  w.document.addEventListener('DOMContentLoaded', function () {
    var block = document.getElementById('settingsGarminBlock');
    if (!block || !w.IntersectionObserver) return;
    new IntersectionObserver(function (entries) {
      if (entries[entries.length - 1].isIntersecting) w.refreshGarminStatus();
    }).observe(block);
  });

  // 로그인 복원을 기다린 뒤 연결을 확정한다
  async function confirmConnection(state) {
    for (var i = 0; i < 60 && !(w.authV9 && w.authV9.currentUser); i++) {
      await new Promise(function (r) { w.setTimeout(r, 500); });
    }
    try {
      render(await call('confirm', { state: state }));
      alert('Garmin 연결이 완료되었습니다.');
    } catch (e) {
      alert('Garmin 연결에 실패했습니다. ' + e.message);
    }
  }

  // OAuth 콜백에서 돌아온 경우 (?garmin=confirm&gs=... | failed)
  var params = new URLSearchParams(w.location.search);
  var result = params.get('garmin');
  if (result) {
    var state = params.get('gs');
    params.delete('garmin');
    params.delete('gs');
    var q = params.toString();
    w.history.replaceState(null, '', w.location.pathname + (q ? '?' + q : '') + w.location.hash);
    w.addEventListener('load', function () {
      if (result === 'confirm' && state) confirmConnection(state);
      else alert('Garmin 연결에 실패했습니다. 환경설정에서 다시 시도해 주세요.');
    });
  }
})(window);
