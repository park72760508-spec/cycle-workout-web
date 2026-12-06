/**
 * 훈련 결과 미전송 큐 (2026-11-08)
 * - 훈련 종료 시 서버(Firestore) 저장이 실패하면 기기에 보관했다가, 로그인·앱 시작·네트워크 복구 시 자동으로 다시 저장한다.
 * - 같은 세션은 save_key 로 한 번만 저장(saveTrainingSession 이 멱등 처리)되므로 재전송해도 중복·이중 적립이 없다.
 * - 결과 팝업은 "결과 확인" 전용: 저장은 훈련 종료 시 자동 수행되고, 저장 상태 문구만 표시한다.
 */
(function () {
  var KEY = 'stelvio_pending_training';
  var MAX_ITEMS = 20;
  var running = false;

  function readQueue() {
    try { var a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function writeQueue(q) {
    try { localStorage.setItem(KEY, JSON.stringify(q)); return true; } catch (e) {
      // 용량 초과: 큰 배열(파워·심박 스트림)을 덜어내고 요약값만 보관
      try {
        var slim = q.map(function (it) {
          var td = Object.assign({}, it.trainingData); delete td.powerData; delete td.hrData; delete td.cadenceData;
          return Object.assign({}, it, { trainingData: td, slim: true });
        });
        localStorage.setItem(KEY, JSON.stringify(slim)); return true;
      } catch (e2) { return false; }
    }
  }

  /* 2026-11-19: 큰 스트림(초 단위 파워·심박·케이던스)은 IndexedDB(수백 MB 가능)에 보관.
     localStorage(≈5MB, 다른 설정과 공유)는 용량 초과가 잦아 스트림이 잘려 구간별 결과·MMP 가 비는 원인이었다.
     localStorage 에는 스트림을 뺀 요약만 남기고(인덱스 역할), 재전송 때 IndexedDB 에서 전체 데이터를 합쳐 보낸다. */
  var DB_NAME = 'stelvio_pending_db', STORE = 'pending';
  function idb() {
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'k' }); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
  }
  function idbRun(mode, fn) {
    return idb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(STORE, mode), st = tx.objectStore(STORE), r = fn(st);
          tx.oncomplete = function () { resolve(r && r.result !== undefined ? r.result : true); db.close(); };
          tx.onerror = tx.onabort = function () { resolve(null); try { db.close(); } catch (e) {} };
        } catch (e) { resolve(null); }
      });
    });
  }
  function idbPut(key, val) { return idbRun('readwrite', function (st) { return st.put({ k: key, v: val }); }); }
  function idbGet(key) { return idbRun('readonly', function (st) { return st.get(key); }).then(function (r) { return r && r.v ? r.v : null; }); }
  function idbDel(key) { return idbRun('readwrite', function (st) { return st.delete(key); }); }
  function idbAll() { return idbRun('readonly', function (st) { return st.getAll(); }).then(function (r) { return Array.isArray(r) ? r.map(function (x) { return x.v; }) : []; }); }
  function slimOf(it) {
    var td = Object.assign({}, it.trainingData); delete td.powerData; delete td.hrData; delete td.cadenceData;
    return Object.assign({}, it, { trainingData: td, slim: true });
  }

  window.stelvioQueuePendingTraining = function (payload) {
    if (!payload || !payload.userId || !payload.trainingData) return;
    var key = payload.trainingData.save_key;
    var q = readQueue().filter(function (it) { return it.trainingData && it.trainingData.save_key !== key; });
    q.push(slimOf(payload));
    while (q.length > MAX_ITEMS) q.shift();
    writeQueue(q);
    idbPut(key, payload); // 전체 데이터(스트림 포함)는 IndexedDB 에 — 완료 후 재전송 때 사용
    console.warn('[pendingTraining] 서버 저장 실패 → 미전송 큐에 보관', key);
    if (typeof window.stelvioKickPendingTraining === 'function') window.stelvioKickPendingTraining();
  };

  function ymd(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  /** 같은 오류가 반복되는 구조적 실패(데이터 형식)일 때 마지막 안전망: 구간 정의 등 부가 정보를 빼고라도 기록·포인트는 저장 */
  function degraded(td) {
    var d = Object.assign({}, td);
    ['segments', 'segment_marks', 'race_speed_series'].forEach(function (k) { delete d[k]; });
    return d;
  }
  function isDataError(msg) { return /unsupported field value|invalid data|undefined|invalid-argument/i.test(String(msg || '')); }

  /** 반환: 'empty' | 'wait'(로그인·네트워크 대기) | 'failed' | 'done' */
  window.stelvioRetryPendingTraining = async function () {
    if (running) return 'wait';
    var q = readQueue();
    var fromIdb = await idbAll();
    fromIdb.forEach(function (full) {
      if (!full || !full.trainingData) return;
      if (!q.some(function (it) { return it.trainingData && it.trainingData.save_key === full.trainingData.save_key; })) q.push(full);
    });
    if (!q.length) { renderBanner(q); return 'empty'; }
    if (typeof window.saveTrainingSession !== 'function') return 'wait';
    var uid = window.currentUser && (window.currentUser.id || window.currentUser.uid);
    if (!uid) return 'wait';
    if (navigator.onLine === false) return 'wait';
    running = true;
    var saved = 0, failed = 0;
    try {
      var rest = [];
      for (var i = 0; i < q.length; i++) {
        var it = q[i];
        if (it.userId !== uid) { rest.push(it); continue; }
        var key = it.trainingData.save_key;
        try {
          var full = (await idbGet(key)) || it;
          var td = Object.assign({}, full.trainingData);
          // 늦게 저장돼도 훈련한 날짜로 기록 (큐에 넣은 시각 = 훈련 종료 시각)
          if (!td.training_date && (it.queuedAt || full.queuedAt)) td.training_date = ymd(it.queuedAt || full.queuedAt);
          var useDegraded = (it.attempts || 0) >= 2 && isDataError(it.lastError);
          var r = await window.saveTrainingSession(full.userId, useDegraded ? degraded(td) : td);
          if (r && r.success) {
            saved++; idbDel(key);
            if (useDegraded) console.warn('[pendingTraining] 구간 정의를 제외하고 저장함', key);
            continue;
          }
          failed++;
          rest.push(Object.assign({}, it, { attempts: (it.attempts || 0) + 1, lastError: (r && r.message) || '저장 실패', lastTryAt: Date.now() }));
        } catch (e) {
          var msg = e && e.message ? e.message : String(e);
          console.warn('[pendingTraining] 재전송 실패(다음에 다시 시도):', msg);
          failed++;
          rest.push(Object.assign({}, it, { attempts: (it.attempts || 0) + 1, lastError: msg.slice(0, 200), lastTryAt: Date.now() }));
        }
      }
      writeQueue(rest.map(slimOf));
      renderBanner(rest);
      if (saved && typeof window.showToast === 'function') {
        window.showToast('저장되지 않았던 훈련 기록 ' + saved + '건을 저장했습니다');
        try { window.dispatchEvent(new CustomEvent('stelvio:training-saved')); } catch (e) {}
      }
    } finally { running = false; }
    return failed ? 'failed' : (rest && rest.length ? 'wait' : 'done');
  };

  /** 한 번이라도 재전송에 실패한 기록이 있으면 화면 아래에 안내와 "지금 저장" 버튼을 보인다 */
  function renderBanner(list) {
    var el = document.getElementById('stelvioPendingTrainingBanner');
    var stuck = (list || []).filter(function (it) { return (it.attempts || 0) >= 1; });
    if (!stuck.length) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'stelvioPendingTrainingBanner';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:100000;background:#1f2937;color:#fff;border-radius:12px;padding:10px 12px;font-size:13px;line-height:1.45;box-shadow:0 6px 20px rgba(0,0,0,.35);display:flex;align-items:center;gap:10px;';
      el.innerHTML = '<div data-msg style="flex:1;min-width:0;word-break:keep-all;"></div><button type="button" style="flex:none;min-height:40px;padding:0 14px;border:0;border-radius:8px;background:#00d4aa;color:#000;font-weight:700;font-size:13px;">지금 저장</button>';
      el.querySelector('button').addEventListener('click', function (e) {
        e.stopPropagation(); e.preventDefault();
        fails = 0; plan(0);
      });
      document.body.appendChild(el);
    }
    var last = stuck[0].lastError ? ' (' + String(stuck[0].lastError).slice(0, 60) + ')' : '';
    el.querySelector('[data-msg]').textContent = '저장되지 않은 훈련 기록 ' + stuck.length + '건이 기기에 보관 중입니다' + last;
  }

  var TXT = {
    saved: '훈련 결과가 저장되었습니다',
    pending: '서버 연결이 불안정해 기기에 보관했습니다 · 연결되면 자동으로 저장됩니다'
  };
  window.stelvioShowSaveStatus = function (state) {
    var t = TXT[state]; if (!t) return;
    var els = document.querySelectorAll('#mobileTrainingResultModal .mobile-result-subtitle, .indiv-result-subtitle');
    for (var i = 0; i < els.length; i++) els[i].textContent = t;
    if (state === 'pending' && typeof window.showToast === 'function') window.showToast('서버 저장 지연 — 기기에 보관, 연결되면 자동 저장됩니다', 'warning');
  };

  // 자동 재전송: 기록이 남아 있는 동안 계속 시도한다.
  //  - 로그인·네트워크 대기: 5초(처음 2분) → 30초 간격
  //  - 서버 오류로 실패: 15초 → 30초 → 1분 → 2분 → 5분 간격(최대 5분), 성공하면 중단
  //  - 앱 시작 · 네트워크 복구 · 화면 복귀 · 새 보관 발생 시 즉시 다시 시작
  var timer = null, fails = 0, waits = 0;
  function plan(ms) { clearTimeout(timer); timer = setTimeout(run, ms); }
  async function run() {
    var st = 'wait';
    try { st = await window.stelvioRetryPendingTraining(); } catch (e) { st = 'failed'; }
    if (st === 'empty' || st === 'done') { fails = 0; waits = 0; return; }
    if (st === 'wait') { waits++; plan(waits <= 24 ? 5000 : 30000); return; }
    fails++;
    plan(Math.min(300000, 15000 * Math.pow(2, fails - 1)));
  }
  window.stelvioKickPendingTraining = function () { fails = 0; waits = 0; plan(1500); };
  window.addEventListener('online', window.stelvioKickPendingTraining);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) window.stelvioKickPendingTraining(); });
  plan(3000);
})();
