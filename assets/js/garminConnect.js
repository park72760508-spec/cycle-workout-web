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
      var name = m ? m[1].trim().replace(/^Garmin(\s+Garmin\b)+/i, 'Garmin') : 'Garmin'; // 기기명에 Garmin 이 이미 있으면 한 번만
      if (names.indexOf(name) < 0) names.push(name);
    });
    return names.join(', ');
  };

  /** 요약 문구용: 제목 끝의 "· Garmin [기기명]" 제거(출처는 garminAttribution 이 따로 표시) */
  w.stripGarminDevice = function (title) {
    return String(title || '').replace(/\s*· Garmin(?: [^·]+)?\s*$/, '');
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

  // ── 일지 출처 탭 (STRAVA / Garmin / STELVIO) ──
  var SOURCES = [
    { key: 'strava', label: 'STRAVA', icon: 'assets/img/strava2.png' },
    // shortcut: Garmin 타일 가이드의 최소 88px 미달(사용자 요청, STRAVA 로고와 같은 크기). 30일 통지 검토 결과에 따라 조정
    { key: 'garmin', label: 'Garmin', icon: 'assets/img/garmin-connect-tile.png' },
    { key: 'stelvio', label: 'STELVIO', icon: 'assets/img/stelvio-logo-cut.png' }
  ];

  /** 탭에 보여줄 비교값: 거리 합, 거리가 없으면(실내) 운동 시간 합 */
  w.sourceTotalLabel = function (logs) {
    if (!logs.length) return '기록 없음';
    var km = 0, sec = 0;
    logs.forEach(function (l) {
      km += Number(l.distance_km) || 0;
      sec += Number(l.duration_sec != null ? l.duration_sec : l.time) || 0;
    });
    return km > 0 ? km.toFixed(1) + ' km' : Math.round(sec / 60) + '분';
  };

  /** 하루치 로그를 출처별로 나눈다. views: Garmin 보기 전용 사본 [{run, log}] */
  w.groupLogsBySource = function (logs, views, date, run) {
    logs = logs || [];
    var seen = {};
    logs.forEach(function (l) { seen[String(l.activity_id)] = true; });
    var isStrava = function (l) { return String(l.source || '').toLowerCase() === 'strava'; };
    var strava = logs.filter(function (l) { return isStrava(l) && !w.isGarminLog(l); });
    if (logs._companionStelvioLogs) strava._companionStelvioLogs = logs._companionStelvioLogs;
    var garmin = logs.filter(w.isGarminLog).concat((views || []).filter(function (v) {
      return v.run === run && v.log.date === date && !seen[String(v.log.activity_id)];
    }).map(function (v) { return v.log; }));
    var stelvio = logs.filter(function (l) { return !isStrava(l) && !w.isGarminLog(l); }).concat(logs._companionStelvioLogs || []);
    // STRAVA 탭처럼, 코스 없는 실내 라이딩은 같은 날 STELVIO 워크아웃의 구간 그래프를 보여준다
    if (garmin.length && stelvio.length) garmin._companionStelvioLogs = stelvio.slice();
    return { strava: strava, garmin: garmin, stelvio: stelvio };
  };

  /** 일지 화면용 훅. 반환: { logs: 선택 출처의 로그, source, tabs: 탭 요소 | null } */
  w.useGarminSourceTabs = function (date, logs, run) {
    var R = w.React;
    var viewsState = R.useState([]);
    var pickState = R.useState('');
    R.useEffect(function () {
      var alive = true;
      var load = function () {
        // shortcut: 공개 전에는 관리자만 조회(함수 호출 비용). 공개 시 Garmin 연결 회원 기준으로 변경
        if (String((w.currentUser && w.currentUser.grade) || '') !== '1') return;
        call('views').then(function (r) { if (alive) viewsState[1](r.views || []); }, function () {});
      };
      load();
      w.addEventListener('journal-training-logs-refresh', load);
      return function () { alive = false; w.removeEventListener('journal-training-logs-refresh', load); };
    }, []);
    return R.useMemo(function () {
      var groups = w.groupLogsBySource(logs, viewsState[0], date, !!run);
      // shortcut: 30일 통지 기간에는 관리자와 Garmin 기록이 있는 날에만 탭 표시. 공개 시 이 조건 제거
      var isAdmin = String((w.currentUser && w.currentUser.grade) || '') === '1';
      var first = SOURCES.filter(function (s) { return groups[s.key].length; })[0];
      if (!date || !first || !(isAdmin || groups.garmin.length)) return { logs: logs, source: '', tabs: null };
      var source = groups[pickState[0]] && groups[pickState[0]].length ? pickState[0] : first.key;
      var tabs = R.createElement('div', { className: 'source-tabs', role: 'group', 'aria-label': '기록 출처 선택' },
        SOURCES.map(function (s) {
          return R.createElement('button', {
            key: s.key, type: 'button', className: 'source-tab' + (s.key === source ? ' is-active' : ''),
            disabled: !groups[s.key].length, 'aria-pressed': s.key === source,
            onClick: function () { pickState[1](s.key); }
          }, R.createElement('span', { className: 'source-tab-name' }, R.createElement('img', { src: s.icon, alt: '' }), s.label),
          R.createElement('span', { className: 'source-tab-value' }, w.sourceTotalLabel(groups[s.key])));
        }));
      return { logs: groups[source], source: source, tabs: tabs };
    }, [logs, viewsState[0], pickState[0], date]);
  };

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
