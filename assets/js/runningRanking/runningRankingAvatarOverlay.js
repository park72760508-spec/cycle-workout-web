/**
 * RUN 랭킹보드 — 프로필 아바타 확대 오버레이 (CYCLE 랭킹보드와 동일 디자인·형식)
 */
(function () {
  'use strict';

  var BACKDROP_ID = 'runningRankAvatarZoomBackdrop';
  var IMG_ID = 'runningRankAvatarZoomImg';
  var PROFILE_ID = 'runningRankAvatarZoomProfile';
  var SPINNER_ID = 'runningRankAvatarZoomRankSpinner';
  var LINE_IDS = ['runningRankAvatarZoomLine1', 'runningRankAvatarZoomLine2', 'runningRankAvatarZoomLine3'];

  function el(id) {
    return document.getElementById(id);
  }

  function defaultProfileImg() {
    if (typeof window.stelvioRankingDefaultProfileImg === 'function') {
      return window.stelvioRankingDefaultProfileImg();
    }
    return 'assets/img/profile-placeholder.svg';
  }

  function resolveUiState() {
    var st = window.runningRankingUiState || {};
    return {
      gender: st.gender || 'all',
      ageCategory: st.activeCategory || 'Supremo'
    };
  }

  function setSpinner(on) {
    var sp = el(SPINNER_ID);
    if (!sp) return;
    if (on) {
      sp.classList.remove('hidden');
      sp.setAttribute('aria-busy', 'true');
    } else {
      sp.classList.add('hidden');
      sp.setAttribute('aria-busy', 'false');
    }
  }

  function getRows() {
    if (window.runningRankingLeaderboardRows && window.runningRankingLeaderboardRows.length) {
      return window.runningRankingLeaderboardRows.slice();
    }
    if (window.runningRankingApi && typeof window.runningRankingApi.getCachedRows === 'function') {
      var cached = window.runningRankingApi.getCachedRows();
      if (cached && cached.length) return cached;
    }
    return [];
  }

  function bindBackdropListeners() {
    var backdrop = el(BACKDROP_ID);
    if (!backdrop) return false;

    if (!backdrop._runningRankAvatarZoomBound) {
      backdrop._runningRankAvatarZoomBound = true;
      backdrop.addEventListener('click', function (evBd) {
        if (!evBd.target.closest('.stelvio-rank-avatar-zoom-card')) {
          closeRunningRankAvatarZoom();
        }
      });
      backdrop.addEventListener('touchstart', function (evTs) {
        if (!evTs.target.closest('.stelvio-rank-avatar-zoom-card')) {
          closeRunningRankAvatarZoom();
        }
      }, { passive: true });

      var zoomCard = backdrop.querySelector('.stelvio-rank-avatar-zoom-card');
      if (zoomCard) {
        zoomCard.addEventListener('click', function (evIn) {
          evIn.stopPropagation();
        });
      }
    }
    return true;
  }

  function ensureOverlayDom() {
    var backdrop = el(BACKDROP_ID);
    if (!backdrop) return false;
    if (backdrop.parentElement && backdrop.parentElement !== document.body) {
      document.body.appendChild(backdrop);
    }
    bindBackdropListeners();
    return !!(el(BACKDROP_ID) && el(LINE_IDS[0]) && el(LINE_IDS[1]) && el(LINE_IDS[2]));
  }

  function buildProfileLines(userId, rows, displayName, ageCategory) {
    var dataMod = window.runningRankingData;
    if (!dataMod || typeof dataMod.buildAvatarOverlayProfile !== 'function') return null;
    var ui = resolveUiState();
    try {
      return dataMod.buildAvatarOverlayProfile(userId, rows, {
        gender: ui.gender,
        ageCategory: ageCategory || ui.ageCategory,
        displayName: displayName
      });
    } catch (e) {
      return null;
    }
  }

  var LEVEL_ID = 'runningRankAvatarZoomLevel';

  /* 분석 화면과 같은 계산: 랭킹 행의 구간 기록 중 빠른 10k 환산 페이스. 비공개 회원은 본인만 */
  function fillLevel(userId, rows) {
    var level = window.stelvioLevel;
    var pace = window.runDashboardPace;
    var data = window.runningRankingData;
    if (!level || !pace || typeof pace.computeThresholdPaceFromPeaks !== 'function' || !data) return;
    var uid = String(userId || '').toLowerCase();
    /* 행의 회원 정보는 row.user_info 아래에 있음 */
    var row = (rows || []).filter(function (r) {
      var ui = (r && r.user_info) || {};
      return String(ui.user_id || '').toLowerCase() === uid;
    })[0];
    var ui = (row && row.user_info) || {};
    var priv = ui.is_private === true || ui.is_private === 'true' || ui.is_private === 1;
    var identity = data.getViewerIdentity ? data.getViewerIdentity(rows) : {};
    var isMe = String(identity.boardUserId || '').toLowerCase() === uid;
    if (!row || (priv && !isMe)) {
      level.fill(LEVEL_ID, null);
      return;
    }
    var secs = [row.peak_performances, row.profile_peak_performances]
      .map(function (p) { return p ? pace.computeThresholdPaceFromPeaks(p).secPerKm : null; })
      .filter(function (v) { return v > 0; });
    level.fill(LEVEL_ID, secs.length ? level.run(Math.min.apply(null, secs)) : null);
  }

  function loadProfilePanels(userId, displayName, ageCategory, gen) {
    var backdrop = el(BACKDROP_ID);
    var l1 = el(LINE_IDS[0]);
    var l2 = el(LINE_IDS[1]);
    var l3 = el(LINE_IDS[2]);
    if (!backdrop || !l1 || !l2 || !l3) {
      setSpinner(false);
      return;
    }

    function isStale() {
      return !backdrop.classList.contains('hidden')
        && Number(backdrop.getAttribute('data-running-rank-zoom-gen')) === Number(gen);
    }

    function finish(lines, errMsg) {
      if (!isStale()) return;
      var name = displayName || backdrop.getAttribute('data-running-rank-overlay-name') || '';
      if (lines) {
        l1.textContent = lines.line1 || name || '';
        l2.textContent = lines.line2 || '';
        l3.textContent = lines.line3 || '';
      } else {
        l1.textContent = name
          ? name + ' · ' + (errMsg || '순위 정보 없음')
          : (errMsg || '순위 정보 없음');
        l2.textContent = '';
        l3.textContent = '';
      }
      setSpinner(false);
    }

    setSpinner(true);

    function applyRows(rows) {
      if (!isStale()) return;
      fillLevel(userId, rows);
      var lines = buildProfileLines(userId, rows, displayName, ageCategory);
      if (lines) {
        finish(lines);
        return;
      }
      finish(null, '순위 정보를 불러오지 못했습니다.');
    }

    var rows = getRows();
    if (rows.length) {
      setTimeout(function () { applyRows(rows); }, 0);
      return;
    }

    var fetchFn = window.runningRankingApi && window.runningRankingApi.fetchLeaderboard;
    if (typeof fetchFn !== 'function') {
      finish(null, '랭킹 데이터가 없습니다.');
      return;
    }

    fetchFn({}).then(function (res) {
      applyRows((res && res.rows) || getRows());
    }).catch(function () {
      finish(null, '순위 정보를 불러오지 못했습니다.');
    });
  }

  function openRunningRankAvatarZoom(imageSrc, meta) {
    if (!ensureOverlayDom()) return;

    var backdrop = el(BACKDROP_ID);
    var img = el(IMG_ID);
    var profWrap = el(PROFILE_ID);
    var l1 = el(LINE_IDS[0]);
    var l2 = el(LINE_IDS[1]);
    var l3 = el(LINE_IDS[2]);
    if (!backdrop || !img || !imageSrc) return;

    meta = meta || {};

    backdrop._runningRankAvatarZoomSeq = Number(backdrop._runningRankAvatarZoomSeq || 0) + 1;
    var seq = backdrop._runningRankAvatarZoomSeq;
    backdrop.setAttribute('data-running-rank-zoom-gen', String(seq));
    backdrop.setAttribute('data-running-rank-overlay-name', meta.overlayName != null ? String(meta.overlayName) : '');

    img.onerror = function () {
      img.onerror = null;
      var def = defaultProfileImg();
      if (img.src !== def) img.src = def;
    };
    img.src = imageSrc;

    var uidTrim = meta.userId != null ? String(meta.userId).trim() : '';
    if (window.stelvioLevel) window.stelvioLevel.fill(LEVEL_ID, null);

    /* RUN 랭킹 행의 data-stelvio-rank-user-id는 Supabase board UUID(user_info.user_id)이지
     * window.currentUser.id는 Firebase uid라 직접 비교하면 절대 일치하지 않는다(자기 아바타에도
     * 카메라 버튼이 안 보이던 원인). runningRankingData.getViewerIdentity가 이미 같은 문제를
     * "나의 위치" 배지용으로 해결해둔 board UUID 매핑을 그대로 재사용한다 — stelvioOpenProfilePhotoPicker는
     * 반대로 Firebase uid를 요구하므로, 버튼 타깃은 반드시 identity.firebaseId로 설정한다. */
    var cameraBtn = el('runningRankAvatarZoomCameraBtn');
    if (cameraBtn) {
      var isMe = false;
      var myFirebaseUid = '';
      try {
        var dataMod = window.runningRankingData;
        if (dataMod && typeof dataMod.getViewerIdentity === 'function') {
          var identity = dataMod.getViewerIdentity(getRows());
          myFirebaseUid = identity && identity.firebaseId ? String(identity.firebaseId) : '';
          var myBoardUid = identity && identity.boardUserId ? String(identity.boardUserId) : '';
          if (uidTrim && myBoardUid && uidTrim === myBoardUid) isMe = true;
          if (!isMe && uidTrim && myFirebaseUid && uidTrim === myFirebaseUid) isMe = true;
        }
      } catch (eIdentity) {}
      if (isMe && myFirebaseUid) {
        cameraBtn.setAttribute('data-target-uid', myFirebaseUid);
        cameraBtn.classList.remove('hidden');
      } else {
        cameraBtn.removeAttribute('data-target-uid');
        cameraBtn.classList.add('hidden');
      }
    }

    if (profWrap && l1 && l2 && l3) {
      if (uidTrim) {
        profWrap.classList.remove('hidden');
        setSpinner(true);
        l1.textContent = meta.overlayName
          ? String(meta.overlayName) + ' · 불러오는 중…'
          : '불러오는 중…';
        l2.textContent = '';
        l3.textContent = '';
        var ageTrim = meta.ageCategory != null ? String(meta.ageCategory).trim() : '';
        loadProfilePanels(uidTrim, meta.overlayName, ageTrim, seq);
      } else {
        profWrap.classList.add('hidden');
        setSpinner(false);
        l1.textContent = '';
        l2.textContent = '';
        l3.textContent = '';
      }
    }

    backdrop.classList.remove('hidden');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.classList.add('running-rank-avatar-zoom-open');

    if (backdrop._runningRankAvatarZoomEscKey) {
      document.removeEventListener('keydown', backdrop._runningRankAvatarZoomEscKey);
      backdrop._runningRankAvatarZoomEscKey = null;
    }
    function onEsc(evK) {
      if (evK.key === 'Escape') closeRunningRankAvatarZoom();
    }
    backdrop._runningRankAvatarZoomEscKey = onEsc;
    document.addEventListener('keydown', onEsc);
  }

  function closeRunningRankAvatarZoom() {
    var backdrop = el(BACKDROP_ID);
    if (!backdrop) return;
    backdrop.classList.add('hidden');
    backdrop.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('running-rank-avatar-zoom-open');
    if (backdrop._runningRankAvatarZoomEscKey) {
      document.removeEventListener('keydown', backdrop._runningRankAvatarZoomEscKey);
      backdrop._runningRankAvatarZoomEscKey = null;
    }
    var img = el(IMG_ID);
    if (img) img.removeAttribute('src');
    var cameraBtnClose = el('runningRankAvatarZoomCameraBtn');
    if (cameraBtnClose) {
      cameraBtnClose.classList.add('hidden');
      cameraBtnClose.removeAttribute('data-target-uid');
    }
    var pw = el(PROFILE_ID);
    var i;
    for (i = 0; i < LINE_IDS.length; i++) {
      var ln = el(LINE_IDS[i]);
      if (ln) ln.textContent = '';
    }
    if (pw) pw.classList.add('hidden');
    setSpinner(false);
  }

  function runningRankingAvatarZoomHandler(ev) {
    var t = ev.target;
    var btn = typeof t.closest === 'function' ? t.closest('.stelvio-rank-avatar-btn') : null;
    if (!btn) return;
    var runRoot = document.getElementById('running-ranking-react-root');
    if (!runRoot || !runRoot.contains(btn)) return;

    ev.preventDefault();
    ev.stopPropagation();

    var srcAttr = btn.getAttribute('data-stelvio-rank-zoom-src');
    if (!srcAttr || !String(srcAttr).trim()) return;

    openRunningRankAvatarZoom(String(srcAttr).trim(), {
      userId: btn.getAttribute('data-stelvio-rank-user-id'),
      overlayName: btn.getAttribute('data-stelvio-rank-overlay-name'),
      ageCategory: btn.getAttribute('data-stelvio-rank-age-cat')
    });
  }

  function initOverlay() {
    ensureOverlayDom();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOverlay);
  } else {
    initOverlay();
  }

  window.runningRankingAvatarZoomHandler = runningRankingAvatarZoomHandler;
  window.openRunningRankAvatarZoom = openRunningRankAvatarZoom;
  window.closeRunningRankAvatarZoom = closeRunningRankAvatarZoom;
  window.initRunningRankAvatarOverlay = initOverlay;
})();
