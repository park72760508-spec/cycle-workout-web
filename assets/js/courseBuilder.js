/**
 * 루트맵 코스맵 그리기(2026-12-07) — ☰ 메뉴 > 코스맵 그리기
 * 설계: docs/superpowers/specs/2026-12-07-routemap-course-builder-design.md
 *  - 지도 탭 = 끝에 점 추가(출발 → 도착 → 이후 기존 도착이 경유), 경유 최대 50
 *  - 구간마다 길찾기 방식: 카카오 추천 / 카카오 최단 / STELVIO(옵션) / 직선 — 카카오 실패 시 그 구간만 STELVIO 대체
 *  - 선 끌기 = 경유 삽입, 마커 끌기 = 이동, 마커 탭 = 삭제, 실행 취소·다시 실행, 뒤집기·왕복·출발점으로 닫기
 *  - 목표 거리: 루프 후보 3개 / 출발→도착 우회점
 *  - 고도 그래프, GPX 저장·공유, 내 코스로 저장(즐겨찾기), 가민으로 보내기, 이 코스로 안내
 * 계산·탐색은 courseBuilderCore.js(window.stelvioCourseCore), 루트맵 기능은 window.stelvioRouteApi.
 * 라이딩 기록 상태는 건드리지 않는다(안내 시작만 useCourseGpxText).
 */
(function () {
  var C = function () { return window.stelvioCourseCore; };
  var API = function () { return window.stelvioRouteApi || {}; };
  var MAX_VIA = 50;
  var MODES = [['kakao', '카카오 추천'], ['kakaoShort', '카카오 최단'], ['stelvio', 'STELVIO'], ['line', '직선']];
  var MODE_COLOR = { kakao: '#7c3aed', kakaoShort: '#7c3aed', stelvio: '#7c3aed', line: '#7c3aed', gpx: '#7c3aed' }; // 경로선은 모두 보라색(직선은 점선, 대체=주황·실패=빨강 점선으로 구분)
  var PRESETS = { bike: { use_roads: 0.1 }, mid: { use_roads: 0.5 }, road: { use_roads: 0.9 }, short: { use_roads: 0.5, shortest: true } };
  var PRESET_LABEL = [['bike', '자전거 우선'], ['mid', '균형'], ['road', '공도 포함'], ['short', '최단 거리']];
  var BIKES = [['Road', '로드'], ['Hybrid', '하이브리드'], ['Mountain', 'MTB']];

  var cb = {
    el: null, map: null, engine: 'osm', hoverMk: null,
    pts: [], modes: [], cache: {}, pending: {}, undo: [], redo: [],
    preset: 'bike', hills: 0.5, rough: true, bike: 'Road', speed: 22, defMode: 'stelvio',
    elev: null, elevKey: '', elevT: null, names: {}, nameBusy: {}, desc: '', descEdited: false, dragging: false, noClickUntil: 0,
    cands: null, saved: null, title: '', setOpen: false
  };
  var limit = null;
  var ICON = {
    back: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    undo: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    redo: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
    folder: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>',
    next: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'
  };

  function toast(m, t) { if (API().toast) API().toast(m, t || 'info'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; }); }
  function opts() {
    var o = Object.assign({}, PRESETS[cb.preset]);
    o.use_hills = cb.hills;
    o.avoid_bad_surfaces = cb.rough ? 0.6 : 0.1;
    o.bicycle_type = cb.bike;
    return o;
  }
  function key(i) { return C().segKey(cb.pts[i], cb.pts[i + 1], cb.modes[i], opts()); }
  function segAt(i) { return cb.cache[key(i)] || null; }

  /* ---------- 상태 변경 + 실행 취소 ---------- */
  function snap() { return { pts: cb.pts.map(function (p) { return Object.assign({}, p); }), modes: cb.modes.slice() }; }
  function commit(fn) {
    cb.undo.push(snap());
    if (cb.undo.length > 50) cb.undo.shift();
    cb.redo = [];
    cb.cands = null; cb.saved = null; cb.editVia = null; cb.pick = null; // 점 번호가 바뀔 수 있어 경유 지정은 닫음
    fn();
    sync();
  }
  function restore(s) { cb.pts = s.pts; cb.modes = s.modes; cb.cands = null; cb.saved = null; cb.editVia = null; cb.pick = null; sync(); }
  /** 경유 i 지정 열기(위쪽 입력칸: 장소 검색 / 지도에서 지정) */
  function openVia(i, focus) {
    cb.editVia = i; cb.pick = null;
    render();
    var inp = cb.el.querySelector('[data-cb-q="via"]');
    if (focus && inp) inp.focus();
  }
  function viaCount() { return Math.max(0, cb.pts.length - 2); }
  function canAdd(n) {
    if (viaCount() + (n || 1) > MAX_VIA && cb.pts.length + (n || 1) > 2) { toast('경유지는 최대 50개까지 추가할 수 있어요', 'error'); return false; }
    return true;
  }

  /* ---------- 탐색: 캐시에 없는 구간만, 동시 3개 ---------- */
  function kakaoDep() {
    var f = API().fetchKakaoRoute;
    return typeof f === 'function' ? function (a, b, m) { return f({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }, m); } : null;
  }
  function sync() {
    resolveNames();
    for (var i = 0; i < cb.pts.length - 1; i++) {
      if (cb.modes[i] === 'gpx' && !cb.cache[key(i)]) cb.modes[i] = cb.defMode; // 점을 옮겨 원본 모양이 없어진 구간은 기본 방식으로 다시 찾음
      var k = key(i);
      if (cb.cache[k] || cb.pending[k]) continue;
      cb.pending[k] = true;
      (function (k, a, b, m, o) {
        limit(function () { return C().routeSeg(a, b, m, o, { fetch: window.fetch.bind(window), kakao: kakaoDep() }); }).then(function (r) {
          cb.cache[k] = r;
        }, function () {
          cb.cache[k] = { latlngs: [[a.lat, a.lng], [b.lat, b.lng]], km: C().haversineM(a, b) / 1000, mode: m, failed: true };
        }).then(function () { delete cb.pending[k]; render(); });
      })(k, cb.pts[i], cb.pts[i + 1], cb.modes[i], opts());
    }
    render();
  }

  /* ---------- 지도 ---------- */
  var ENG_KEY = 'stelvio_cb_map_v1';
  function savedEngine() { try { return localStorage.getItem(ENG_KEY) === 'kakao' ? 'kakao' : 'osm'; } catch (e) { return 'osm'; } }
  function onMapClick(ll) {
    if (Date.now() < cb.noClickUntil || cb.cands) return;
    if (cb.pick != null) {
      var k = cb.pick;
      placePoint({ lat: ll.lat, lng: ll.lng }, 'via:' + k);
      toast('경유 ' + k + ' 위치를 지정했어요', 'success');
      return;
    }
    placePoint({ lat: ll.lat, lng: ll.lng });
  }
  /** 지도 엔진(osm / kakao)으로 지도를 새로 만든다. view 가 있으면 그 위치·줌으로 */
  function mountMap(engine, view) {
    var host = cb.el.querySelector('.cb-map');
    if (cb.map) { try { cb.map.destroy(); } catch (e) {} cb.map = null; }
    host.innerHTML = '';
    var d = document.createElement('div'); d.className = 'cb-map__in'; host.appendChild(d);
    var c = view || (API().mapCenter && API().mapCenter()) || { lat: 37.5665, lng: 126.978 };
    cb.map = window.CBMap.create(engine, d, { lat: c.lat, lng: c.lng, zoom: c.z || 14, onClick: onMapClick });
    cb.engine = engine;
    var sw = cb.el.querySelector('[data-cb-engtoggle]'); // 루트맵 지도 선택 버튼과 같은 모양: OSM ↔ 카카오
    if (sw) { sw.classList.toggle('is-kakao', engine === 'kakao'); sw.setAttribute('aria-pressed', engine === 'kakao' ? 'true' : 'false'); sw.querySelector('span').textContent = engine === 'kakao' ? '카카오' : 'OSM'; }
  }
  function ensureMap() {
    if (cb.map) return;
    var api = API();
    var want = savedEngine();
    var has = !!(api.mapCenter && api.mapCenter());
    mountMap('osm'); // 먼저 OSM 으로 바로 열고, 카카오를 고른 적이 있으면 SDK 가 준비되는 대로 바꾼다(상태·위치 유지)
    if (want === 'kakao') useKakao().then(function () { switchEngine('kakao'); }, function () { toast('카카오맵을 불러오지 못해 OpenStreetMap 으로 열었어요', 'error'); });
    if (!has && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(function (p) { if (!cb.pts.length && cb.map) cb.map.setView(p.coords.latitude, p.coords.longitude, 14); }, function () {}, { maximumAge: 300000, timeout: 5000 });
    }
  }
  /** 카카오 지도 SDK 불러오기(없거나 실패하면 거절) */
  function useKakao() {
    var api = API();
    if (typeof api.loadKakao !== 'function') return Promise.reject(new Error('no loader'));
    return api.loadKakao().then(function (k) { if (!k || !k.maps || !k.maps.Map) throw new Error('no maps'); return k; });
  }
  /** 아래 패널(출발·도착·경로)을 아래로 숨기고 펼침 — 루트맵 속도계 숨기기와 같은 1초 ease-in-out 슬라이드, 지도는 그만큼 같이 커졌다 줄어든다 */
  function setSheetMin(min) {
    var el = cb.el, sh = el && el.querySelector('.cb-sheet');
    if (!sh || el.classList.contains('is-min') === !!min) return;
    if (window.matchMedia('(min-width: 900px)').matches) return; // 넓은 화면은 옆 패널이라 접지 않음
    var h0 = sh.offsetHeight, target;
    if (min) {
      var hd = sh.querySelector('.cb-handle'), st = sh.querySelector('.cb-stat');
      target = hd.offsetHeight + (st ? st.offsetHeight : 0) + (parseFloat(getComputedStyle(sh).paddingBottom) || 0);
      sh.style.maxHeight = h0 + 'px'; void sh.offsetHeight;
      el.classList.add('is-min'); sh.style.maxHeight = target + 'px';
    } else {
      el.classList.remove('is-min');
      sh.style.transition = 'none'; sh.style.maxHeight = ''; target = sh.offsetHeight;
      sh.style.maxHeight = h0 + 'px'; void sh.offsetHeight;
      sh.style.transition = ''; sh.style.maxHeight = target + 'px';
    }
    var t0 = Date.now(), last = 0;
    (function tick() {
      var n = Date.now();
      if (cb.map && n - last > 100) { last = n; try { cb.map.resize(); } catch (e) {} }
      if (n - t0 < 1100) requestAnimationFrame(tick);
      else { if (!min) sh.style.maxHeight = ''; if (cb.map) try { cb.map.resize(); } catch (e2) {} }
    })();
  }
  /** 손잡이·요약 줄을 쓸어내리면 접고 쓸어올리면 펼친다(탭은 기존대로 토글) */
  function bindSheetSwipe(el) {
    var y0 = null;
    el.addEventListener('touchstart', function (e) { y0 = e.target.closest('.cb-handle, .cb-stat') && e.touches.length === 1 ? e.touches[0].clientY : null; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (y0 === null) return;
      var dy = e.changedTouches[0].clientY - y0; y0 = null;
      if (Math.abs(dy) < 28) return;
      if (e.cancelable) e.preventDefault(); // 쓸기 뒤 따라오는 클릭(토글) 막기
      setSheetMin(dy > 0);
    }, { passive: false });
  }
  function switchEngine(engine) {
    if (!cb.map || cb.engine === engine) return;
    var go = function () {
      var v = cb.map.getView();
      mountMap(engine, v);
      try { localStorage.setItem(ENG_KEY, engine); } catch (e) {}
      render();
      if (cb.cands) drawCands();
    };
    if (engine === 'kakao') {
      toast('카카오맵을 불러오는 중이에요…');
      useKakao().then(go, function () { toast('카카오맵을 불러오지 못했어요. 지도 키·도메인 설정을 확인해 주세요', 'error'); });
    } else go();
  }

  /**
   * 점 넣기. role 'start' = 출발지 바꾸기, 'end' = 도착지 바꾸기,
   * 없음(지도 탭) = 출발 → 도착 순서로 채우고, 둘 다 있으면 도착지 앞에 경유지 추가.
   */
  function placePoint(p, role) {
    var n = cb.pts.length, vi = /^via:(\d+)$/.exec(role || '');
    if (vi) {
      var k = Number(vi[1]);
      if (k > 0 && k < n - 1) commit(function () { cb.pts[k] = p; });
      return;
    }
    if (!role && n >= 2 && !canAdd(1)) return;
    commit(function () {
      if (role === 'start') { if (!n) cb.pts.push(p); else cb.pts[0] = p; }
      else if (role === 'end' && !n) cb.pendEnd = p; // 출발지 정해지면 붙임
      else if (role === 'end' && n >= 2) cb.pts[n - 1] = p;
      else if (!n) cb.pts.push(p);
      else if (n === 1) { cb.pts.push(p); cb.modes.push(cb.defMode); }
      else { cb.pts.splice(n - 1, 0, p); cb.modes.splice(n - 2, 0, cb.defMode); }
      if (cb.pts.length === 1 && cb.pendEnd) { cb.pts.push(cb.pendEnd); cb.modes.push(cb.defMode); cb.pendEnd = null; }
    });
    if (!role && n >= 2) toast('도착지 앞에 경유지를 추가했어요');
  }
  function fieldName(role) {
    var n = cb.pts.length, p = role === 'start' ? cb.pts[0] : n >= 2 ? cb.pts[n - 1] : cb.pendEnd;
    return p ? (pointName(p) || '지도에서 고른 위치') : '';
  }
  function ptLabel(i) { return i === 0 ? '출발' : i === cb.pts.length - 1 && cb.pts.length > 1 ? '도착' : String(i); }
  function nkey(p) { return p.lat.toFixed(5) + ',' + p.lng.toFixed(5); }
  /** 점의 이름: 검색으로 고른 이름 → 지도에서 찍은 점은 대표 명칭(역·명소·도로 등, 자동 조회) */
  function pointName(p) { return p.name || cb.names[nkey(p)] || ''; }
  /** 이름 없는 점의 대표 명칭을 한 번씩 조회(실패하면 '' 로 기억해 다시 묻지 않음) */
  function resolveNames() {
    var f = API().placeNameAt;
    if (typeof f !== 'function') return;
    cb.pts.forEach(function (p) {
      var k = nkey(p);
      if (p.name || k in cb.names || cb.nameBusy[k]) return;
      cb.nameBusy[k] = true;
      Promise.resolve().then(function () { return f(p.lat, p.lng); }).then(function (nm) { return String(nm || '').trim(); }, function () { return ''; })
        .then(function (nm) { cb.names[k] = nm; delete cb.nameBusy[k]; renderPanel(); });
    });
  }
  function ptName(i) { return pointName(cb.pts[i]) || (i === 0 ? '출발지' : i === cb.pts.length - 1 ? '도착지' : '경유지' + i); }
  /** 순서 역할 이름: 출발지 / 경유지N / 도착지 */
  function roleName(i) { return i === 0 ? '출발지' : i === cb.pts.length - 1 ? '도착지' : '경유지' + i; }
  /** 경로 설명 기본값: 광나루자전거공원>국수역>미움나루고개>크림베이클 (이름 모르는 점은 출발지/경유지N/도착지) */
  function descAuto() {
    return cb.pts.map(function (p, i) { return pointName(p) || roleName(i); }).join('>');
  }
  /** 사용자가 고친 값이 있으면 그것, 없으면 자동 */
  function descText() { return String((cb.descEdited ? cb.desc : descAuto()) || '').trim(); }

  function render() {
    if (!cb.map) return;
    updateHeader();
    scheduleDraft();
    if (cb.dragging) return;
    cb.map.clear();
    if (!cb.cands) cb.map.clearCands();
    var n = cb.pts.length;
    for (var i = 0; i < n - 1; i++) drawSeg(i);
    cb.pts.forEach(function (p, i) { drawMarker(p, i); });
    renderPanel();
    scheduleElev();
  }

  /** 헤더 버튼 상태: 되돌릴 게 없으면 비활성 */
  function updateHeader() {
    var set = function (sel, off) { var b = cb.el && cb.el.querySelector(sel); if (b) b.disabled = off; };
    set('[data-cb-undo]', !cb.undo.length);
    set('[data-cb-redo]', !cb.redo.length);
    set('[data-cb-clear]', !cb.pts.length);
  }

  function drawSeg(i) {
    var s = segAt(i), a = cb.pts[i], b = cb.pts[i + 1];
    var ll = s ? s.latlngs : [[a.lat, a.lng], [b.lat, b.lng]];
    var color = !s ? '#94a3b8' : s.failed ? '#ef4444' : s.fallback ? '#f97316' : MODE_COLOR[cb.modes[i]];
    var dash = !s || s.failed || s.fallback || cb.modes[i] === 'line' ? '8 8' : null;
    cb.map.seg(ll, color, dash, function (ev) { lineDrag(ev, i); });
  }

  /** 경로선 누르고 끌기 → 놓은 자리에 경유 삽입(구간 i 를 둘로) */
  function lineDrag(ev, i) {
    if (cb.cands) return;
    ev.stopPropagation(); ev.preventDefault();
    if (cb.pick != null) { // 경유 '지도에서 지정' 중이면 선 위를 눌러도 그 경유 위치로
      var k = cb.pick, at = cb.map.toLatLng(ev);
      cb.noClickUntil = Date.now() + 500;
      placePoint({ lat: at.lat, lng: at.lng }, 'via:' + k);
      toast('경유 ' + k + ' 위치를 지정했어요', 'success');
      return;
    }
    cb.map.drag(false);
    var ll = cb.map.toLatLng(ev);
    var ghost = cb.map.dot([ll.lat, ll.lng], '#0f172a');
    var raf = 0;
    var move = function (e) {
      ll = cb.map.toLatLng(e);
      if (!raf) raf = requestAnimationFrame(function () { raf = 0; ghost.set([ll.lat, ll.lng]); });
    };
    var up = function () {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      cb.map.drag(true);
      ghost.remove();
      cb.noClickUntil = Date.now() + 500;
      if (!canAdd(1)) return;
      commit(function () {
        cb.pts.splice(i + 1, 0, { lat: ll.lat, lng: ll.lng });
        cb.modes.splice(i + 1, 0, cb.modes[i]);
      });
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  }

  function drawMarker(p, i) {
    var lab = ptLabel(i);
    var cls = 'cb-pin' + (i === cb.editVia ? ' is-edit' : '') + (i === 0 ? ' is-start' : i === cb.pts.length - 1 && cb.pts.length > 1 ? ' is-end' : '');
    var before = null;
    cb.map.marker(p, '<span class="' + cls + '">' + esc(lab) + '</span>', !cb.cands, {
      start: function () { cb.dragging = true; before = snap(); },
      end: function (q) {
        cb.dragging = false;
        cb.undo.push(before); cb.redo = []; cb.cands = null; cb.saved = null;
        cb.pts[i] = { lat: q.lat, lng: q.lng };
        cb.noClickUntil = Date.now() + 400;
        sync();
      },
      click: function () {
        cb.noClickUntil = Date.now() + 400;
        cb.map.popup(p, '<div class="cb-pop__in"><b>' + esc(ptName(i)) + '</b><button type="button" data-cb-del="' + i + '">이 점 삭제</button></div>');
      }
    });
  }

  function delPoint(i) {
    commit(function () {
      cb.pts.splice(i, 1);
      // 구간 합치기: 앞 구간 방식을 유지
      if (i === 0) cb.modes.splice(0, 1);
      else cb.modes.splice(i < cb.modes.length ? i : i - 1, 1);
      if (cb.pts.length < 2) cb.modes = [];
    });
    cb.map.closePopup();
  }

  /* ---------- 고도 ---------- */
  function full() { var arr = []; for (var i = 0; i < cb.pts.length - 1; i++) arr.push(segAt(i)); return C().joinSegs(arr); }
  function settled() { for (var i = 0; i < cb.pts.length - 1; i++) if (!segAt(i)) return false; return cb.pts.length > 1; }
  function scheduleElev() {
    clearTimeout(cb.elevT);
    var seq = cb.elevSeq = (cb.elevSeq || 0) + 1; // 이미 보낸 고도 요청이 지운 뒤에 도착해도 무시
    if (cb.pts.length < 2) { var had = !!cb.elev; cb.elev = null; cb.elevKey = ''; if (had) renderPanel(); return; } // 지도를 비우면 고도표도 함께 초기화(패널은 render() 에서 이미 그려진 뒤라 다시 그림)
    if (!settled()) return;
    var f = full();
    var sp = C().simplify(f.latlngs, 500);
    var k = JSON.stringify(sp.length ? [sp[0], sp[sp.length - 1], sp.length, f.km.toFixed(3)] : []);
    if (k === cb.elevKey) return;
    cb.elevT = setTimeout(function () {
      fetch(C().VALHALLA + '/height', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ range: true, shape: sp.map(function (p) { return { lat: p[0], lon: p[1] }; }) }) })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (j) {
          if (seq !== cb.elevSeq) return;
          var rh = (j && j.range_height) || [];
          cb.elevKey = k;
          var sm = C().smoothElev(rh.map(function (x) { return x[0]; }), rh.map(function (x) { return x[1]; }), 100);
          var cum = [0];
          for (var q = 1; q < sp.length; q++) cum.push(cum[q - 1] + C().haversineM({ lat: sp[q - 1][0], lng: sp[q - 1][1] }, { lat: sp[q][0], lng: sp[q][1] }));
          var mn = Math.min.apply(null, sm.h), mx = Math.max.apply(null, sm.h);
          cb.elev = { pts: sp, d: sm.d, h: sm.h, cum: cum, mn: mn, mx: mx, span: Math.max(20, mx - mn) };
          renderPanel();
        }).catch(function () { if (seq !== cb.elevSeq) return; cb.elev = null; renderPanel(); });
    }, 1000);
  }
  /** GPX 용: 전체 선의 각 점 고도(단순화 표본에서 거리 비율로 보간) */
  function elevFor(latlngs) {
    var e = cb.elev;
    if (!e || !e.h.length) return null;
    var cum = [0];
    for (var i = 1; i < latlngs.length; i++) cum.push(cum[i - 1] + C().haversineM({ lat: latlngs[i - 1][0], lng: latlngs[i - 1][1] }, { lat: latlngs[i][0], lng: latlngs[i][1] }));
    var tot = cum[cum.length - 1] || 1, dmax = e.d[e.d.length - 1] || 1, j = 0;
    return cum.map(function (c) {
      var t = c / tot * dmax;
      while (j < e.d.length - 2 && e.d[j + 1] < t) j++;
      var a = e.d[j], b = e.d[Math.min(j + 1, e.d.length - 1)], ha = e.h[j], hb = e.h[Math.min(j + 1, e.h.length - 1)];
      return b > a ? ha + (hb - ha) * (t - a) / (b - a) : ha;
    });
  }

  /* ---------- 아래 시트 ---------- */
  function fmtTime(km) {
    var m = Math.round(km / (cb.speed || 22) * 60);
    return m >= 60 ? Math.floor(m / 60) + '시간 ' + (m % 60) + '분' : m + '분';
  }
  /** 고도 그래프 세로 위치(%): 위쪽 28px 은 최고 고도 숫자 자리, 아래 6px 여백 */
  function elevY(h) { var e = cb.elev; return (90 - 6 - (h - e.mn) / e.span * (90 - 34)) / 90 * 100; }
  /** X축 눈금: 시작·끝은 항상, 중간은 보기 좋은 간격(0.5·1·2·5·10…km)으로 4~6개 안팎 */
  function distTicks(km) {
    var steps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200], st = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) if (km / steps[i] <= 6) { st = steps[i]; break; }
    var out = [];
    for (var d = st; d < km - st * 0.8; d += st) out.push(d);
    return out;
  }
  function fmtKm(d) { return (d % 1 === 0 ? String(d) : d.toFixed(d * 10 % 1 === 0 ? 1 : 2)) + 'km'; }
  function elevSvg() {
    var e = cb.elev;
    if (!e || e.h.length < 2) return '<p class="cb-muted">' + (settled() ? '고도 불러오는 중…' : '경로를 만들면 고도 그래프가 보여요') + '</p>';
    var W = 320, H = 90, dmax = e.d[e.d.length - 1] || 1, km = dmax / 1000;
    var pts = e.h.map(function (h, i) { return (e.d[i] / dmax * W).toFixed(1) + ',' + (H * elevY(h) / 100).toFixed(1); });
    var ticks = distTicks(km);
    var grid = ticks.map(function (d) { var x = (d / km * W).toFixed(1); return '<line x1="' + x + '" y1="0" x2="' + x + '" y2="' + H + '" stroke="#e2e8f0" stroke-width="1" vector-effect="non-scaling-stroke" stroke-dasharray="3 3"/>'; }).join('');
    var mi = 0; e.h.forEach(function (h, i) { if (h > e.h[mi]) mi = i; });
    var px = e.d[mi] / dmax * 100, py = elevY(e.h[mi]);
    var axis = '<span class="cb-elev__tk is-first" style="left:0"><b>0</b><small>시작</small></span>' +
      ticks.map(function (d) { return '<span class="cb-elev__tk" style="left:' + (d / km * 100).toFixed(2) + '%"><b>' + fmtKm(d) + '</b></span>'; }).join('') +
      '<span class="cb-elev__tk is-last" style="left:100%"><b>' + fmtKm(Math.round(km * 10) / 10) + '</b><small>끝</small></span>';
    return '<div class="cb-elevbox" data-cb-elevbox><svg class="cb-elev" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" data-cb-elev>' + grid +
      '<polygon points="0,' + H + ' ' + pts.join(' ') + ' ' + W + ',' + H + '" fill="rgba(124,58,237,0.14)"/>' +
      '<polyline points="' + pts.join(' ') + '" fill="none" stroke="#7c3aed" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>' +
      '<i class="cb-elev__peak" style="left:' + px.toFixed(2) + '%;top:' + py.toFixed(2) + '%"></i>' +
      '<span class="cb-elev__max" style="left:' + Math.max(9, Math.min(91, px)).toFixed(2) + '%;top:' + py.toFixed(2) + '%">' + Math.round(e.mx) + 'm</span>' +
      '<i class="cb-elev__line"></i><i class="cb-elev__dot"></i><span class="cb-elev__tip"></span></div>' +
      '<div class="cb-elev__axis" aria-label="거리 눈금">' + axis + '</div>' +
      '<p class="cb-muted cb-elev__hint">최저 ' + Math.round(e.mn) + 'm · 최고 ' + Math.round(e.mx) + 'm · 그래프를 누르거나 끌면 지도에 위치가 표시돼요</p>';
  }
  /* 고도 그래프 ↔ 지도 위치: t(0~1) = 거리 비율 */
  function elevAt(t) {
    var e = cb.elev, dmax = e.d[e.d.length - 1] || 1, x = Math.max(0, Math.min(1, t)) * dmax, j = 0;
    while (j < e.d.length - 2 && e.d[j + 1] < x) j++;
    var a = e.d[j], b = e.d[j + 1], f = b > a ? Math.min(1, Math.max(0, (x - a) / (b - a))) : 0;
    return { x: x, h: e.h[j] + (e.h[j + 1] - e.h[j]) * f };
  }
  function lineAt(t) {
    var e = cb.elev, tot = e.cum[e.cum.length - 1];
    if (!(tot > 0)) return e.pts[0];
    var x = Math.max(0, Math.min(1, t)) * tot, i = 0;
    while (i < e.cum.length - 2 && e.cum[i + 1] < x) i++;
    var f = (x - e.cum[i]) / ((e.cum[i + 1] - e.cum[i]) || 1);
    return [e.pts[i][0] + (e.pts[i + 1][0] - e.pts[i][0]) * f, e.pts[i][1] + (e.pts[i + 1][1] - e.pts[i][1]) * f];
  }
  function hideElevPos() {
    clearTimeout(cb.elevHide);
    var bx = cb.el && cb.el.querySelector('[data-cb-elevbox]');
    if (bx) bx.classList.remove('is-on');
    if (cb.hoverMk) { cb.hoverMk.remove(); cb.hoverMk = null; }
  }
  function showElevPos(ev, bx) {
    if (!cb.elev || cb.elev.h.length < 2) return;
    clearTimeout(cb.elevHide);
    var r = bx.getBoundingClientRect(), t = Math.max(0, Math.min(1, (ev.clientX - r.left) / (r.width || 1)));
    var cur = elevAt(t), dmax = cb.elev.d[cb.elev.d.length - 1] || 1, dt = 150 / dmax;
    var a = elevAt(t - dt), b = elevAt(t + dt), slope = (b.h - a.h) / ((b.x - a.x) || 1) * 100;
    var top = elevY(cur.h);
    bx.classList.add('is-on');
    bx.querySelector('.cb-elev__line').style.left = (t * 100) + '%';
    var dot = bx.querySelector('.cb-elev__dot'); dot.style.left = (t * 100) + '%'; dot.style.top = top + '%';
    var tip = bx.querySelector('.cb-elev__tip');
    tip.textContent = (cur.x / 1000).toFixed(1) + 'km · ' + Math.round(cur.h) + 'm · 경사 ' + (slope > 0 ? '+' : '') + slope.toFixed(1) + '%';
    tip.style.left = Math.max(22, Math.min(78, t * 100)) + '%';
    var p = lineAt(t);
    if (!cb.hoverMk) cb.hoverMk = cb.map.dot(p, '#7c3aed');
    else cb.hoverMk.set(p);
    if (cb.map.outside(p)) cb.map.pan(p);
  }

  function chips(name, list, cur) {
    return '<div class="cb-chips">' + list.map(function (x) {
      return '<button type="button" class="cb-chip' + (x[0] === cur ? ' is-on' : '') + '" data-cb-' + name + '="' + x[0] + '">' + x[1] + '</button>';
    }).join('') + '</div>';
  }
  function renderPanel() {
    var body = cb.el && cb.el.querySelector('.cb-body');
    if (!body) return;
    var f = full(), n = cb.pts.length;
    var es = cb.elev && settled() ? C().elevStats(cb.elev.h) : null;
    var stat = cb.el.querySelector('.cb-stat');
    var vf = cb.el.querySelector('.cb-fld--via'), ev = cb.editVia, vOn = ev != null && ev > 0 && ev < n - 1;
    if (vf) {
      vf.hidden = !vOn;
      if (vOn) {
        vf.querySelector('[data-cb-vlab]').textContent = ev;
        var vi = vf.querySelector('[data-cb-q="via"]');
        vi.placeholder = '경유 ' + ev + ' 장소 검색';
        if (document.activeElement !== vi) vi.value = pointName(cb.pts[ev]);
        vf.querySelector('[data-cb-pick]').classList.toggle('is-on', cb.pick === ev);
      }
    }
    ['start', 'end'].forEach(function (r) {
      var inp = cb.el.querySelector('[data-cb-q="' + r + '"]');
      if (inp && document.activeElement !== inp) inp.value = fieldName(r);
    });
    stat.innerHTML = cb.pick != null ? '<span class="cb-pickhint">지도에서 경유 ' + cb.pick + ' 위치를 누르세요</span>' : n < 2 ? '<span>' + (n ? '도착지를 검색하거나 지도를 눌러 찍으세요' : '출발지를 검색하거나 지도를 눌러 찍으세요') + '</span>' :
      '<b>' + f.km.toFixed(1) + '<small>km</small></b><b>' + (es ? '↑' + es.gain : '–') + '<small>m</small></b><b>' + fmtTime(f.km) + '</b>' +
      (Object.keys(cb.pending).length ? '<i class="cb-spin" aria-label="경로 찾는 중"></i>' : '');
    var ro = cb.el.querySelector('[data-cb-readout]');
    if (ro) ro.innerHTML = n < 2 ? '<span class="cb-readout__hint">' + (n ? '도착지를 정해 주세요' : '출발지를 정해 주세요') + '</span>' :
      '<div><b>' + f.km.toFixed(1) + '</b><small>km</small><span>거리</span></div>' +
      '<div><b>' + (es ? es.gain : '–') + '</b><small>m</small><span>누적 상승</span></div>' +
      '<div><b>' + fmtTime(f.km) + '</b><span>예상 시간</span></div>' +
      (Object.keys(cb.pending).length ? '<i class="cb-spin" aria-label="경로 찾는 중"></i>' : '');
    if (cb.elevBox) return; // 그래프를 끄는 중에는 패널을 다시 그리지 않음
    var ae = document.activeElement;
    if (ae && ae.matches && ae.matches('[data-cb-title],[data-cb-desc]') && body.contains(ae)) return; // 입력 중 다시 그리면 커서가 사라짐 → 입력을 마친 뒤 반영
    hideElevPos();
    var scroll = body.scrollTop;
    var list = cb.pts.map(function (p, i) {
      var row = '<li class="cb-pt"><span class="cb-pin' + (i === 0 ? ' is-start' : i === n - 1 && n > 1 ? ' is-end' : '') + '">' + esc(ptLabel(i)) + '</span>' +
        (i > 0 && i < n - 1
          ? '<button type="button" class="cb-pt__nm cb-pt__btn" data-cb-edit="' + i + '">' + esc(ptName(i)) + '<small>' + (cb.editVia === i ? '지정 중' : '장소 지정') + '</small></button>'
          : '<span class="cb-pt__nm">' + esc(ptName(i)) + '</span>') + '<button type="button" class="cb-x" data-cb-del="' + i + '" aria-label="' + esc(ptName(i)) + ' 삭제">✕</button></li>';
      if (i < n - 1) {
        var s = segAt(i);
        var st = !s ? '찾는 중' : s.failed ? '경로 없음 · 직선' : s.fallback ? '카카오 대신 STELVIO' : s.km.toFixed(1) + 'km';
        row += '<li class="cb-seg"><select data-cb-mode="' + i + '" aria-label="' + (i + 1) + '구간 길찾기 방식">' +
          MODES.concat(cb.modes[i] === 'gpx' ? [['gpx', 'GPX 원본']] : []).map(function (m) { return '<option value="' + m[0] + '"' + (cb.modes[i] === m[0] ? ' selected' : '') + '>' + m[1] + '</option>'; }).join('') +
          '</select><span class="cb-seg__st' + (s && (s.failed || s.fallback) ? ' is-warn' : '') + '">' + st + '</span>' +
          (s && s.failed ? '<button type="button" class="cb-link" data-cb-retry="' + i + '">다시 찾기</button>' : '') +
          '<button type="button" class="cb-plus" data-cb-ins="' + i + '" aria-label="' + (i + 1) + '구간에 경유 추가">+</button></li>';
      }
      return row;
    }).join('');
    var cands = cb.cands ? '<div class="cb-cands">' + cb.cands.map(function (c, i) {
      return '<button type="button" class="cb-cand" data-cb-cand="' + i + '" style="--c:' + c.color + '"><i></i>후보 ' + (i + 1) + ' · ' + c.km.toFixed(1) + 'km</button>';
    }).join('') + '<button type="button" class="cb-link" data-cb-cand="x">취소</button></div>' : '';
    body.innerHTML =
      '<section><h3>경로 <span class="cb-muted">경유 ' + viaCount() + '/' + MAX_VIA + '</span></h3>' +
      (n ? '<ol class="cb-list">' + list + '</ol>' : '<p class="cb-muted">위에서 출발지·도착지를 정하세요.</p>') +
      (n >= 2 ? '<p class="cb-muted">지도를 누르면 도착지 앞에 경유지가 추가돼요 · 경로선을 끌어도 경유지가 생겨요</p>' : '') +
      '</section>' + '<section><h3>고도</h3>' + elevSvg() + '<div class="cb-row"><label class="cb-lbl">평속</label><input type="number" inputmode="decimal" min="5" max="60" value="' + cb.speed + '" data-cb-speed><span class="cb-muted">km/h 기준 예상 시간</span></div></section>' +
      '<section><button type="button" class="cb-setbtn' + (cb.setOpen ? ' is-open' : '') + '" data-cb-setbtn aria-expanded="' + (cb.setOpen ? 'true' : 'false') + '"><i class="cb-setbtn__ic" aria-hidden="true"></i>' + (cb.setOpen ? '설정 접기' : '설정 보기') + '</button></section>' +
      (cb.setOpen ? '<section class="cb-setbox">' +
        '<div class="cb-row"><label class="cb-lbl">새 구간 기본</label><select data-cb-def>' + MODES.map(function (m) { return '<option value="' + m[0] + '"' + (cb.defMode === m[0] ? ' selected' : '') + '>' + m[1] + '</option>'; }).join('') + '</select>' +
        '<button type="button" class="cb-link" data-cb-allmode>모든 구간에 적용</button></div>' +
        '<div class="cb-tools"><button type="button" data-cb-tool="rev">뒤집기</button><button type="button" data-cb-tool="back">왕복</button><button type="button" data-cb-tool="close">출발점으로</button></div>' +
        '<h3>목표 거리</h3><div class="cb-row"><input type="number" inputmode="decimal" min="1" max="400" step="1" placeholder="km" data-cb-target value="' + esc(cb.target || '') + '">' +
        '<button type="button" class="cb-btn2" data-cb-loop>루프 만들기</button><button type="button" class="cb-btn2" data-cb-fit>거리 맞추기</button></div>' +
        '<p class="cb-muted">루프: 출발지 하나만 찍고 누르면 후보 3개 · 거리 맞추기: 출발·도착 두 점일 때 우회 경로</p>' + cands +
        '<h3>STELVIO 길찾기 옵션</h3>' + chips('preset', PRESET_LABEL, cb.preset) +
        '<div class="cb-row"><label class="cb-lbl">언덕</label><input type="range" min="0" max="1" step="0.1" value="' + cb.hills + '" data-cb-hills><span class="cb-muted">' + (cb.hills < 0.35 ? '피하기' : cb.hills > 0.65 ? '괜찮음' : '보통') + '</span></div>' +
        '<label class="cb-row cb-check"><input type="checkbox" data-cb-rough' + (cb.rough ? ' checked' : '') + '> 비포장 피하기</label>' +
        chips('bike', BIKES, cb.bike) + '</section>' : (cands ? '<section>' + cands + '</section>' : '')) +
      '<section class="cb-save"><h3>완성</h3><input type="text" maxlength="40" placeholder="코스 이름" data-cb-title value="' + esc(cb.title) + '">' +
      '<textarea rows="1" wrap="off" maxlength="300" class="cb-desc" placeholder="경로 설명" data-cb-desc aria-label="경로 설명" spellcheck="false">' + esc(cb.descEdited ? cb.desc : descAuto()) + '</textarea>' +
      '<label class="cb-check"><input type="checkbox" data-cb-pub' + (cb.pub ? ' checked' : '') + '> 공개 코스로 공유</label>' +
      '<div class="cb-acts"><button type="button" class="cb-btn" data-cb-act="save">' + (cb.saved ? '저장됨 ✓' : '내 코스로 저장') + '</button>' +
      '<button type="button" class="cb-btn" data-cb-act="garmin">가민으로 보내기</button></div></section>';
    body.scrollTop = scroll;
  }

  /* ---------- 목표 거리 ---------- */
  var CAND_COLORS = ['#2563eb', '#9333ea', '#e11d48'];
  function chainKm(points, mode) {
    var segs = [];
    for (var i = 0; i < points.length - 1; i++) (function (a, b) {
      segs.push(limit(function () { return C().routeSeg(a, b, mode, opts(), { fetch: window.fetch.bind(window), kakao: kakaoDep() }); }).then(function (r) {
        cb.cache[C().segKey(a, b, mode, opts())] = r; return r;
      }));
    })(points[i], points[i + 1]);
    return Promise.all(segs).then(function (rs) { var j = C().joinSegs(rs); return { km: j.km, latlngs: j.latlngs, failed: rs.some(function (r) { return r.failed; }) }; });
  }
  function makeLoops(target) {
    var s = cb.pts[0];
    toast('루프 후보를 만드는 중이에요…');
    return Promise.all([0, 120, 240].map(function (br) {
      var scale = 1, best = null, n = 0;
      var step = function () {
        var w = C().loopWaypoints(s, target, br, scale);
        var pts = [s].concat(w, [s]);
        return chainKm(pts, 'stelvio').then(function (r) {
          if (!best || Math.abs(r.km - target) < Math.abs(best.km - target)) best = { km: r.km, latlngs: r.latlngs, pts: pts };
          if (++n >= 4 || Math.abs(r.km - target) / target <= 0.05) return best;
          scale = C().nextScale(scale, target, r.km);
          return step();
        });
      };
      return step();
    })).then(function (cs) {
      cb.cands = cs.map(function (c, i) { c.color = CAND_COLORS[i]; return c; });
      drawCands();
      renderPanel();
    });
  }
  function drawCands() {
    cb.map.clearCands();
    if (!cb.cands) return;
    var all = [];
    cb.cands.forEach(function (c, i) {
      cb.map.cand(c.latlngs, c.color, function () { pickCand(i); });
      all = all.concat(c.latlngs);
    });
    if (all.length) cb.map.fit(all);
  }
  function pickCand(i) {
    var c = cb.cands && cb.cands[i];
    cb.cands = null; cb.map.clearCands();
    if (!c) { render(); return; }
    commit(function () {
      cb.pts = c.pts.map(function (p, k) { return { lat: p.lat, lng: p.lng, name: k === 0 ? cb.pts[0].name : null }; });
      cb.modes = c.pts.slice(1).map(function () { return 'stelvio'; });
    });
  }
  function fitDetour(target) {
    var a = cb.pts[0], b = cb.pts[1], m = cb.modes[0];
    chainKm([a, b], m).then(function (base) {
      if (target < base.km * 0.98) { toast('목표 거리가 최단 경로(' + base.km.toFixed(1) + 'km)보다 짧아요', 'error'); return; }
      toast('목표 거리에 맞는 우회 경로를 찾는 중이에요…');
      var lo = 0, hi = target / 2, best = null, n = 0, side = 1;
      var step = function () {
        var off = (lo + hi) / 2, d = C().detourPoint(a, b, off * side);
        return chainKm([a, d, b], m).then(function (r) {
          if (!best || Math.abs(r.km - target) < Math.abs(best.km - target)) best = { km: r.km, d: d };
          if (++n >= 6 || Math.abs(r.km - target) / target <= 0.05) return best;
          if (r.km < target) lo = off; else hi = off;
          return step();
        });
      };
      return step().then(function (bst) {
        commit(function () { cb.pts.splice(1, 0, { lat: bst.d.lat, lng: bst.d.lng }); cb.modes = [m, m]; });
        toast('우회 경로 ' + bst.km.toFixed(1) + 'km', 'success');
      });
    });
  }

  /* ---------- 완성: GPX·저장·가민·안내 ---------- */
  function courseTitle() {
    var t = (cb.el.querySelector('[data-cb-title]') || {}).value || cb.title || '';
    t = String(t).trim();
    if (!t) { var d = new Date(); t = '내 코스 ' + (d.getMonth() + 1) + '/' + d.getDate(); }
    return t.slice(0, 40);
  }
  function gpxText() {
    var f = full();
    var wp = cb.pts.map(function (p, i) { return { lat: p.lat, lng: p.lng, name: ptName(i), desc: roleName(i) }; });
    return C().buildCourseGpx(courseTitle(), f.latlngs, elevFor(f.latlngs), wp, descText());
  }
  function ready() {
    if (!settled()) { toast(cb.pts.length < 2 ? '출발지와 도착지를 먼저 찍어 주세요' : '경로를 찾는 중이에요. 잠시 후 다시 눌러 주세요', 'error'); return false; }
    return true;
  }
  function fileName() {
    var d = new Date(), z = function (x) { return String(x).padStart(2, '0'); };
    return 'STELVIO_course_' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '_' + z(d.getHours()) + z(d.getMinutes()) + '.gpx';
  }
  function shareGpx() {
    var name = fileName(), blob = new Blob([gpxText()], { type: 'application/gpx+xml' });
    try {
      var file = new File([blob], name, { type: 'application/gpx+xml' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) { navigator.share({ files: [file], title: courseTitle() }).catch(function () {}); return; }
    } catch (e) {}
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  function uid() { return window.authV9 && window.authV9.currentUser ? window.authV9.currentUser.uid : ''; }
  function saveCourse() {
    if (cb.saved) return Promise.resolve(cb.saved);
    var u = uid(), st = window.firebaseStorageV9, fns = window._firebaseStorageFns || {}, api = API();
    if (!u) return Promise.reject(new Error('로그인 후 저장할 수 있어요'));
    if (!st || !fns.ref || !fns.uploadBytes || !fns.getDownloadURL || !api.favRpc) return Promise.reject(new Error('저장 기능을 불러오지 못했어요. 새로고침 후 다시 시도해 주세요'));
    var title = courseTitle(), pub = !!cb.pub;
    var r = fns.ref(st, 'open_riding_gpx/drawn_' + u + '/' + Date.now() + '.gpx');
    return fns.uploadBytes(r, new Blob([gpxText()], { type: 'application/gpx+xml' }), { contentType: 'application/gpx+xml' })
      .then(function () { return fns.getDownloadURL(r); })
      .then(function (url) {
        var body = { gpx_url: url, ride_id: '', title: title, description: descText().slice(0, 300) || null, is_public: pub };
        if (api.crsSig) { var s = api.crsSig(full().latlngs); body.sig = s.sig; body.distance_m = s.distance_m; }
        return api.favRpc('fn_route_course_save', { p: body }).then(function (res) {
          if (!res || !res.success) throw new Error((res && res.error) || '저장하지 못했어요');
          if (api.reloadCourses) api.reloadCourses();
          cb.saved = { url: url, title: title };
          renderPanel();
          return cb.saved;
        });
      });
  }
  function act(kind) {
    if (!ready()) return;
    if (kind === 'gpx') { shareGpx(); return; }
    if (kind === 'nav') {
      if (typeof API().useCourseGpxText !== 'function') { toast('안내 기능을 불러오지 못했어요', 'error'); return; }
      API().useCourseGpxText(gpxText(), courseTitle());
      window.closeCourseBuilder();
      toast('그린 코스로 안내합니다 · ' + full().km.toFixed(1) + ' km', 'success');
      return;
    }
    var btn = cb.el.querySelector('[data-cb-act="' + kind + '"]');
    if (btn) btn.disabled = true;
    saveCourse().then(function (s) {
      if (kind === 'save') toast('내 즐겨찾기에 저장했어요 · 코스맵 선택에서 열 수 있어요', 'success');
      if (kind === 'garmin' && API().sendGpxUrlToGarmin) API().sendGpxUrlToGarmin({ url: s.url, title: s.title });
    }).catch(function (e) { toast((e && e.message) || '저장하지 못했어요', 'error'); })
      .then(function () { if (btn && btn.isConnected) btn.disabled = false; });
  }

  /* ---------- 이벤트 ---------- */
  function onClick(e) {
    var t = e.target, b;
    if (t.closest('[data-cb-close]')) { requestClose(); return; }
    if (t.closest('[data-cb-open]')) { openSrc(); return; }
    if (t.closest('[data-cb-clear]')) {
      if (!cb.pts.length) return;
      tool('clear');
      cb.descEdited = false; cb.desc = ''; cb.results = null;
      var rs = cb.el.querySelector('[data-cb-res]'); if (rs) rs.innerHTML = '';
      toast('지도를 초기화했어요. 처음부터 다시 그려 보세요 (되돌리기로 복구할 수 있어요)');
      return;
    }
    if (t.closest('[data-cb-setbtn]')) { cb.setOpen = !cb.setOpen; renderPanel(); return; }
    if (t.closest('[data-cb-undo]')) { if (cb.undo.length) { cb.redo.push(snap()); restore(cb.undo.pop()); } return; }
    if (t.closest('[data-cb-redo]')) { if (cb.redo.length) { cb.undo.push(snap()); restore(cb.redo.pop()); } return; }
    if (t.closest('[data-cb-sheet]')) { setSheetMin(!cb.el.classList.contains('is-min')); return; }
    if (t.closest('[data-cb-engtoggle]')) { switchEngine(cb.engine === 'kakao' ? 'osm' : 'kakao'); return; }
    if ((b = t.closest('[data-cb-del]'))) { delPoint(Number(b.getAttribute('data-cb-del'))); return; }
    if ((b = t.closest('[data-cb-ins]'))) {
      var i = Number(b.getAttribute('data-cb-ins')), s = segAt(i);
      if (!canAdd(1)) return;
      var mid = s && s.latlngs.length > 2 ? s.latlngs[Math.floor(s.latlngs.length / 2)] : [(cb.pts[i].lat + cb.pts[i + 1].lat) / 2, (cb.pts[i].lng + cb.pts[i + 1].lng) / 2];
      commit(function () { cb.pts.splice(i + 1, 0, { lat: mid[0], lng: mid[1] }); cb.modes.splice(i + 1, 0, cb.modes[i]); });
      openVia(i + 1, true);
      toast('경유 ' + (i + 1) + ' 장소를 검색하거나 [지도]를 눌러 지정하세요');
      return;
    }
    if ((b = t.closest('[data-cb-edit]'))) { openVia(Number(b.getAttribute('data-cb-edit')), true); return; }
    if (t.closest('[data-cb-pick]')) {
      if (cb.editVia == null) return;
      cb.pick = cb.pick === cb.editVia ? null : cb.editVia;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      renderPanel();
      if (cb.pick != null) toast('지도에서 경유 ' + cb.pick + ' 위치를 누르세요');
      return;
    }
    if (t.closest('[data-cb-vclose]')) { cb.editVia = null; cb.pick = null; cb.results = null; cb.el.querySelector('[data-cb-res]').innerHTML = ''; render(); return; }
    if ((b = t.closest('[data-cb-retry]'))) { delete cb.cache[key(Number(b.getAttribute('data-cb-retry')))]; sync(); return; }
    if ((b = t.closest('[data-cb-allmode]'))) { commit(function () { cb.modes = cb.modes.map(function () { return cb.defMode; }); }); return; }
    if ((b = t.closest('[data-cb-tool]'))) { tool(b.getAttribute('data-cb-tool')); return; }
    if ((b = t.closest('[data-cb-preset]'))) { cb.preset = b.getAttribute('data-cb-preset'); sync(); return; }
    if ((b = t.closest('[data-cb-bike]'))) { cb.bike = b.getAttribute('data-cb-bike'); sync(); return; }
    if ((b = t.closest('[data-cb-cand]'))) { var v = b.getAttribute('data-cb-cand'); pickCand(v === 'x' ? -1 : Number(v)); return; }
    if (t.closest('[data-cb-loop]') || t.closest('[data-cb-fit]')) {
      var km = Number((cb.el.querySelector('[data-cb-target]') || {}).value);
      if (!(km >= 1 && km <= 400)) { toast('목표 거리를 1~400km 로 입력해 주세요', 'error'); return; }
      cb.target = km;
      if (t.closest('[data-cb-loop]')) {
        if (cb.pts.length !== 1) { toast('루프는 출발지 하나만 찍은 상태에서 만들 수 있어요', 'error'); return; }
        makeLoops(km).catch(function () { toast('루프를 만들지 못했어요', 'error'); });
      } else {
        if (cb.pts.length !== 2) { toast('거리 맞추기는 출발·도착 두 점일 때 쓸 수 있어요', 'error'); return; }
        fitDetour(km);
      }
      return;
    }
    if ((b = t.closest('[data-cb-act]'))) { act(b.getAttribute('data-cb-act')); return; }
    if ((b = t.closest('[data-cb-go]'))) { search(b.getAttribute('data-cb-go')); return; }
    if (t.closest('[data-cb-here]')) {
      if (!navigator.geolocation) { toast('현재 위치를 쓸 수 없어요', 'error'); return; }
      navigator.geolocation.getCurrentPosition(function (q) {
        placePoint({ lat: q.coords.latitude, lng: q.coords.longitude, name: '현재 위치' }, 'start');
        cb.map.setView(q.coords.latitude, q.coords.longitude, Math.max(cb.map.getView().z, 15));
      }, function () { toast('현재 위치를 가져오지 못했어요. 위치 권한을 확인해 주세요', 'error'); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
      return;
    }
    if ((b = t.closest('[data-cb-hit]'))) {
      var r = cb.results && cb.results[Number(b.getAttribute('data-cb-hit'))];
      if (!r) return;
      placePoint({ lat: r.lat, lng: r.lng, name: r.name }, cb.resRole);
      cb.map.setView(r.lat, r.lng, Math.max(cb.map.getView().z, 14));
      cb.results = null;
      cb.el.querySelector('[data-cb-res]').innerHTML = '';
    }
  }
  function onChange(e) {
    var t = e.target;
    if (t.matches('[data-cb-file]')) { readGpxFile(t.files && t.files[0]); t.value = ''; return; }
    if (t.matches('[data-cb-mode]')) { var i = Number(t.getAttribute('data-cb-mode')), v = t.value; commit(function () { cb.modes[i] = v; }); }
    else if (t.matches('[data-cb-def]')) cb.defMode = t.value;
    else if (t.matches('[data-cb-hills]')) { cb.hills = Number(t.value); sync(); }
    else if (t.matches('[data-cb-rough]')) { cb.rough = t.checked; sync(); }
    else if (t.matches('[data-cb-speed]')) { cb.speed = Math.max(5, Math.min(60, Number(t.value) || 22)); renderPanel(); }
    else if (t.matches('[data-cb-pub]')) cb.pub = t.checked;
  }
  function onInput(e) {
    var t = e.target;
    if (t.matches('[data-cb-title]')) { cb.title = t.value; scheduleDraft(); }
    else if (t.matches('[data-cb-desc]')) { scheduleDraft(); if (/[\r\n]/.test(t.value)) t.value = t.value.replace(/[\r\n]+/g, ' '); cb.desc = t.value; cb.descEdited = t.value.trim() !== ''; } // 비우면 다시 자동 채움
    else if (t.matches('[data-cb-target]')) cb.target = t.value;
  }
  /** 뒤집기·왕복 때 GPX 원본 구간은 반대 방향 모양도 미리 넣어 두어 그대로 이어지게 */
  function mirrorGpxSegs() {
    for (var i = 0; i < cb.pts.length - 1; i++) {
      var sg = cb.modes[i] === 'gpx' ? segAt(i) : null;
      if (sg) cb.cache[C().segKey(cb.pts[i + 1], cb.pts[i], 'gpx', opts())] = { latlngs: sg.latlngs.slice().reverse(), km: sg.km, mode: 'gpx', fallback: false, failed: false };
    }
  }
  /* ---------- GPX 가져오기(2026-12-08) ---------- */
  function childText(parent, tag) {
    if (!parent) return '';
    for (var c = parent.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (c.localName || c.nodeName) === tag) return String(c.textContent || '').trim();
    return '';
  }
  function importGpx(text, fname, titleOv) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('GPX 파일을 읽지 못했어요');
    var pick = function (tag) {
      return Array.prototype.map.call(doc.getElementsByTagName(tag), function (e) { return [parseFloat(e.getAttribute('lat')), parseFloat(e.getAttribute('lon'))]; })
        .filter(function (q) { return isFinite(q[0]) && isFinite(q[1]); });
    };
    var track = pick('trkpt');
    if (track.length < 2) track = pick('rtept');
    if (track.length < 2) throw new Error('경로(트랙) 점이 없는 GPX 예요');
    var generic = /^(출발지|도착지|경유지\d+)$/;
    var wpts = Array.prototype.map.call(doc.getElementsByTagName('wpt'), function (e) {
      var nm = childText(e, 'name');
      return { lat: parseFloat(e.getAttribute('lat')), lng: parseFloat(e.getAttribute('lon')), name: generic.test(nm) ? '' : nm };
    }).filter(function (w) { return isFinite(w.lat) && isFinite(w.lng); });
    var plan = C().gpxPlan(track, wpts, 20, MAX_VIA + 2);
    if (!plan) throw new Error('경로(트랙) 점이 없는 GPX 예요');
    var md = doc.getElementsByTagName('metadata')[0], trk = doc.getElementsByTagName('trk')[0];
    var title = titleOv || childText(md, 'name') || childText(trk, 'name') || String(fname || '').replace(/\.[^.]+$/, '');
    var desc = childText(md, 'desc') || childText(trk, 'desc');
    // 구간 모양 = 원본 트랙(캐시에 미리 넣어 두면 길찾기를 부르지 않음)
    plan.segs.forEach(function (sg, i) {
      cb.cache[C().segKey(plan.pts[i], plan.pts[i + 1], 'gpx', opts())] = { latlngs: sg.latlngs, km: sg.km, mode: 'gpx', fallback: false, failed: false };
    });
    cb.elev = null; cb.elevKey = ''; // commit 안의 render 가 고도를 다시 불러오게 먼저 비움
    commit(function () { cb.pts = plan.pts; cb.modes = plan.pts.slice(1).map(function () { return 'gpx'; }); });
    cb.title = String(title).slice(0, 40);
    cb.desc = desc.slice(0, 300); cb.descEdited = !!desc;
    cb.map.fit(track);
    renderPanel();
    toast('GPX를 불러왔어요 · ' + plan.km.toFixed(1) + 'km · 경유지 ' + Math.max(0, plan.pts.length - 2) + '개 · 점을 끌거나 선을 끌어 고쳐 보세요', 'success');
  }
  function readGpxFile(file) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) { toast('GPX 파일이 너무 커요(15MB 이하)', 'error'); return; }
    var rd = new FileReader();
    rd.onload = function () { try { importGpx(String(rd.result || ''), file.name); } catch (e) { toast((e && e.message) || 'GPX 파일을 읽지 못했어요', 'error'); } };
    rd.onerror = function () { toast('GPX 파일을 읽지 못했어요', 'error'); };
    rd.readAsText(file);
  }

  /* ---------- 불러오기 창: 내 기기 파일 / 내 즐겨찾기 ---------- */
  function srcBox() {
    var m = cb.el.querySelector('.cb-src');
    if (!m) {
      m = document.createElement('div'); m.className = 'cb-src'; m.hidden = true;
      m.addEventListener('click', onSrcClick);
      m.addEventListener('change', function (e) {
        var sel = e.target.closest && e.target.closest('[data-cb-pf]'); if (!sel || !cb.pubF) return;
        cb.pubF[sel.getAttribute('data-cb-pf')] = sel.value;
        if (sel.getAttribute('data-cb-pf') === 'sido') cb.pubF.sigungu = '';
        renderFavs(true);
      });
      cb.el.appendChild(m);
    }
    return m;
  }
  function srcCard(html) { var m = srcBox(); m.hidden = false; m.innerHTML = '<div class="cb-src__card" role="dialog" aria-modal="true" aria-label="코스 불러오기">' + html + '</div>'; }
  function openSrc() {
    srcCard('<h3>코스 불러오기</h3>' +
      '<button type="button" class="cb-src__btn" data-cb-src="file">' + ICON.folder + '<span><b>내 기기에서 GPX 파일</b><small>휴대폰·PC에 있는 GPX 파일을 열어요</small></span></button>' +
      '<button type="button" class="cb-src__btn" data-cb-src="fav">' + ICON.star + '<span><b>내 즐겨찾기에서</b><small>내가 저장한 코스를 열어요</small></span></button>' +
      '<button type="button" class="cb-src__btn" data-cb-src="pub">' + ICON.star + '<span><b>공개 코스에서</b><small>다른 사용자가 공개한 코스를 열어 참고해요</small></span></button>' +
      '<button type="button" class="cb-src__x" data-cb-src="close">취소</button>');
  }
  function showFavs(pub) {
    var H = pub ? '공개 코스' : '내 즐겨찾기';
    cb.pubF = { sido: '', sigungu: '' }; cb.pubMode = true; cb.isPubList = !!pub; cb.pubOpen = -1;
    srcCard('<h3>' + H + '</h3><p class="cb-muted">불러오는 중…</p><button type="button" class="cb-src__x" data-cb-src="back">뒤로</button>');
    var f = pub ? API().publicCourses : API().myCourses;
    (typeof f === 'function' ? f() : Promise.reject(new Error(H + '를 불러오지 못했어요'))).then(function (list) {
      cb.favs = list || []; renderFavs(pub);
    }, function (e) {
      srcCard('<h3>' + H + '</h3><p class="cb-muted">' + esc((e && e.message) || H + '를 불러오지 못했어요') + '</p><button type="button" class="cb-src__x" data-cb-src="back">뒤로</button>');
    });
  }
  /** 목록 그리기. 공개 코스는 제목 줄에 시도·시군구 필터(목록에 있는 지역만 고를 수 있음) */
  function renderFavs(pub) {
    var H = pub ? '공개 코스' : '내 즐겨찾기', F = cb.pubF, all = cb.favs, head = '<h3>' + H + '</h3>';
    if (pub) {
      var uniq = function (a) { return a.filter(function (v, i) { return v && a.indexOf(v) === i; }).sort(); };
      var sidos = uniq(all.map(function (c) { return c.sido; }));
      var sigs = uniq(all.filter(function (c) { return !F.sido || c.sido === F.sido; }).map(function (c) { return c.sigungu; }));
      var opt = function (arr, cur, all0) { return '<option value="">' + all0 + '</option>' + arr.map(function (v) { return '<option' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join(''); };
      head = '<div class="cb-src__hd"><h3>' + H + '</h3><select data-cb-pf="sido" aria-label="시도">' + opt(sidos, F.sido, '시도 전체') + '</select>' +
        '<select data-cb-pf="sigungu" aria-label="시군구"' + (F.sido ? '' : ' disabled') + '>' + opt(sigs, F.sigungu, '시군구 전체') + '</select></div>';
    }
    var rows = all.map(function (c, i) { return { c: c, i: i }; }).filter(function (r) { return !pub || ((!F.sido || r.c.sido === F.sido) && (!F.sigungu || r.c.sigungu === F.sigungu)); });
    srcCard(head + (rows.length
      ? '<ul class="cb-src__list">' + rows.map(function (r) {
        var c = r.c;
        var open = cb.pubOpen === r.i;
        return '<li' + (open ? ' class="is-open"' : '') + '><button type="button" data-cb-fav="' + r.i + '"><b>' + esc(c.title || '코스') + '</b><span>' + (c.km > 0 ? (c.km / 1000).toFixed(1) + ' km' : '거리 정보 없음') + (pub ? (c.owner ? ' · ' + esc(c.owner) : '') + (c.region ? ' · 출발 ' + esc(c.region) : '') : (c.pub ? ' · 공개' : '')) + '</span></button>' +
          (open ? '<button type="button" class="cb-src__prev" data-cb-use="' + r.i + '" aria-label="이 코스 불러오기"><div class="cb-src__prevmap"></div><span>코스맵을 누르면 이 코스를 불러옵니다</span></button>' : '') + '</li>';
      }).join('') + '</ul>'
      : '<p class="cb-muted">' + (pub ? (all.length ? '이 지역에서 출발하는 공개 코스가 없어요.' : '공개된 코스가 아직 없어요.') : '저장한 코스가 없어요. 코스를 완성한 뒤 [내 코스로 저장]을 눌러 보세요.') + '</p>') +
      '<button type="button" class="cb-src__x" data-cb-src="back">뒤로</button>');
    if (cb.pubOpen >= 0 && all[cb.pubOpen]) { // 루트맵 코스맵 불러오기와 같은 미리보기 지도
      var box = srcBox().querySelector('.cb-src__prevmap'), pv = API().drawCoursePreview;
      if (box && pv) pv(box, all[cb.pubOpen].url); else if (box) box.textContent = '미리보기를 불러오지 못했어요';
      var li = box && box.closest('li'); if (li && li.scrollIntoView) li.scrollIntoView({ block: 'nearest' });
    }
  }
  function onSrcClick(e) {
    var m = srcBox(), b = e.target.closest && e.target.closest('[data-cb-src],[data-cb-fav],[data-cb-use]');
    if (e.target === m || (b && b.getAttribute('data-cb-src') === 'close')) { m.hidden = true; return; }
    if (!b) return;
    var k = b.getAttribute('data-cb-src');
    if (k === 'back') { cb.pubMode = false; openSrc(); return; }
    if (k === 'file') { m.hidden = true; var fi = cb.el.querySelector('[data-cb-file]'); if (fi) { fi.value = ''; fi.click(); } return; }
    if (k === 'fav') { showFavs(); return; }
    if (k === 'pub') { showFavs(true); return; }
    var fi0 = b.getAttribute('data-cb-fav');
    if (fi0 !== null && cb.pubMode) { var n0 = Number(fi0); cb.pubOpen = cb.pubOpen === n0 ? -1 : n0; renderFavs(!!cb.isPubList); return; } // 먼저 미리보기
    var it = cb.favs && cb.favs[Number(fi0 !== null ? fi0 : b.getAttribute('data-cb-use'))];
    if (!it) return;
    b.disabled = true; b.querySelector('span').textContent = '불러오는 중…';
    (API().gpxText ? API().gpxText(it.url) : Promise.reject(new Error('불러오지 못했어요'))).then(function (txt) {
      m.hidden = true;
      importGpx(txt, it.title, it.title);
    }).catch(function (err) {
      b.disabled = false; b.querySelector('span').textContent = '불러오지 못했어요 · 다시 눌러 보세요';
      toast((err && err.message) || '코스를 불러오지 못했어요', 'error');
    });
  }

  function tool(k) {
    var n = cb.pts.length;
    if (k === 'clear') { cb.pendEnd = null; commit(function () { cb.pts = []; cb.modes = []; }); return; }
    if (n < 2) { toast('출발지와 도착지를 먼저 찍어 주세요', 'error'); return; }
    mirrorGpxSegs();
    if (k === 'rev') commit(function () { cb.pts.reverse(); cb.modes.reverse(); });
    else if (k === 'back') { if (!canAdd(n - 1)) return; commit(function () { var r = cb.pts.slice(0, -1).reverse().map(function (p) { return Object.assign({}, p); }); cb.pts = cb.pts.concat(r); cb.modes = cb.modes.concat(cb.modes.slice().reverse()); }); }
    else if (k === 'close') { if (!canAdd(1)) return; commit(function () { cb.pts.push({ lat: cb.pts[0].lat, lng: cb.pts[0].lng, name: cb.pts[0].name }); cb.modes.push(cb.defMode); }); }
  }
  function search(role) {
    cb.resRole = role === 'via' ? 'via:' + cb.editVia : role;
    var q = String((cb.el.querySelector('[data-cb-q="' + role + '"]') || {}).value || '').trim();
    var box = cb.el.querySelector('[data-cb-res]');
    if (!q || !box || typeof API().searchPlaces !== 'function') return;
    box.innerHTML = '<li class="cb-muted">검색 중…</li>';
    API().searchPlaces(q).then(function (list) {
      cb.results = (list || []).slice(0, 8);
      box.innerHTML = cb.results.length ? cb.results.map(function (r, i) {
        return '<li><button type="button" data-cb-hit="' + i + '"><b>' + esc(r.name) + '</b><span>' + esc(r.sub || '') + '</span></button></li>';
      }).join('') : '<li class="cb-muted">검색 결과가 없어요</li>';
    }, function () { box.innerHTML = '<li class="cb-muted">검색하지 못했어요</li>'; });
  }

  /* ---------- 임시 저장(2026-12-08): 이 기기 localStorage — 앱을 완전히 종료해도 남음 ---------- */
  function draftKey() {
    var u = '';
    try { u = (window.authV9 && window.authV9.currentUser && window.authV9.currentUser.uid) || ''; } catch (e) {}
    return 'stelvio_course_draft_v1_' + (u || 'anon');
  }
  function buildDraft(withSegs) {
    var d = {
      v: 1, ts: Date.now(), modes: cb.modes.slice(), title: cb.title, desc: cb.desc, descEdited: cb.descEdited, defMode: cb.defMode,
      preset: cb.preset, hills: cb.hills, rough: cb.rough, bike: cb.bike, speed: cb.speed, pub: !!cb.pub, names: {},
      pts: cb.pts.map(function (p) { var o = { lat: p.lat, lng: p.lng }; if (p.name) o.name = p.name; return o; })
    };
    cb.pts.forEach(function (p) { var k = nkey(p); if (cb.names[k]) d.names[k] = cb.names[k]; });
    if (cb.map) d.view = cb.map.getView();
    if (withSegs) { // 구간 모양도 저장: GPX 원본·카카오 결과를 다시 찾지 않고 그대로 복원
      d.segs = {};
      for (var i = 0; i < cb.pts.length - 1; i++) {
        var sg = segAt(i);
        if (sg && !sg.failed) d.segs[key(i)] = { latlngs: sg.latlngs.map(function (q) { return [Math.round(q[0] * 1e5) / 1e5, Math.round(q[1] * 1e5) / 1e5]; }), km: sg.km, mode: sg.mode, fallback: !!sg.fallback, failed: false };
      }
    }
    return d;
  }
  function clearDraft() { clearTimeout(cb.draftT); try { localStorage.removeItem(draftKey()); } catch (e) {} }
  function saveDraftNow() {
    clearTimeout(cb.draftT);
    if (cb.restoring || cb.saved) return; // 이미 코스로 저장한 상태는 임시 저장하지 않음
    if (!cb.pts.length) { clearDraft(); return; }
    try { localStorage.setItem(draftKey(), JSON.stringify(buildDraft(true))); }
    catch (e) { try { localStorage.setItem(draftKey(), JSON.stringify(buildDraft(false))); } catch (e2) { /* shortcut: 저장 공간 부족이면 임시 저장 포기, 다음에 다시 시도 */ } }
  }
  function scheduleDraft() { clearTimeout(cb.draftT); cb.draftT = setTimeout(saveDraftNow, 600); }
  function restoreDraft() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch (e) {}
    if (!d || d.v !== 1 || !Array.isArray(d.pts) || !d.pts.length || Date.now() - (d.ts || 0) > 90 * 864e5) return false;
    var okPt = function (p) { return p && isFinite(p.lat) && isFinite(p.lng); };
    if (!d.pts.every(okPt)) return false;
    var valid = { kakao: 1, kakaoShort: 1, stelvio: 1, line: 1, gpx: 1 };
    cb.restoring = true;
    cb.pts = d.pts.map(function (p) { var o = { lat: Number(p.lat), lng: Number(p.lng) }; if (p.name) o.name = String(p.name); return o; });
    cb.modes = cb.pts.slice(1).map(function (_, i) { return valid[d.modes && d.modes[i]] ? d.modes[i] : 'stelvio'; });
    if (PRESETS[d.preset]) cb.preset = d.preset;
    if (valid[d.defMode] && d.defMode !== 'gpx') cb.defMode = d.defMode;
    if (isFinite(d.hills)) cb.hills = Number(d.hills);
    cb.rough = d.rough !== false;
    if (/^(Road|Hybrid|Mountain)$/.test(d.bike)) cb.bike = d.bike;
    if (d.speed >= 5 && d.speed <= 60) cb.speed = Number(d.speed);
    cb.pub = !!d.pub; cb.title = String(d.title || '').slice(0, 40);
    cb.desc = String(d.desc || '').slice(0, 300); cb.descEdited = !!d.descEdited && !!cb.desc;
    Object.keys(d.names || {}).forEach(function (k) { if (typeof d.names[k] === 'string') cb.names[k] = d.names[k]; });
    Object.keys(d.segs || {}).forEach(function (k) { var sg = d.segs[k]; if (sg && Array.isArray(sg.latlngs) && sg.latlngs.length >= 2) cb.cache[k] = sg; });
    cb.undo = []; cb.redo = []; cb.cands = null; cb.saved = null; cb.editVia = null; cb.pick = null;
    cb.restoring = false;
    if (d.view && isFinite(d.view.lat) && isFinite(d.view.lng)) cb.map.setView(d.view.lat, d.view.lng, d.view.z || 14);
    sync();
    toast('임시 저장된 코스를 불러왔어요 · 새로 시작하려면 휴지통을 누르세요', 'success');
    return true;
  }
  /** X 닫기: 그리던 작업이 있으면 확인 후 닫기(작업은 임시 저장). 이미 저장한 코스면 그냥 닫기 */
  function requestClose() {
    if (!cb.pts.length) { window.closeCourseBuilder(); return; }
    if (cb.saved) { clearDraft(); window.closeCourseBuilder(); return; }
    saveDraftNow();
    var m = cb.el.querySelector('.cb-ask');
    if (!m) {
      m = document.createElement('div'); m.className = 'cb-ask';
      m.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-cb-ask]');
        if (e.target === m || (b && b.getAttribute('data-cb-ask') === 'stay')) { m.hidden = true; return; }
        if (b) { m.hidden = true; window.closeCourseBuilder(); }
      });
      cb.el.appendChild(m);
    }
    m.innerHTML = '<div class="cb-ask__card" role="alertdialog" aria-modal="true" aria-labelledby="cbAskT"><h3 id="cbAskT">정말 종료하시겠습니까?</h3>' +
      '<p>그리던 코스는 이 기기에 임시 저장돼요. 코스맵 그리기를 다시 열면 이어서 그릴 수 있어요.</p>' +
      '<div class="cb-ask__btns"><button type="button" data-cb-ask="stay">계속 그리기</button><button type="button" class="is-main" data-cb-ask="exit">종료</button></div></div>';
    m.hidden = false;
    var stay = m.querySelector('[data-cb-ask="stay"]'); if (stay) stay.focus();
  }

  /* ---------- 열기·닫기 ---------- */
  function build() {
    var el = document.createElement('div');
    el.id = 'courseBuilder';
    el.className = 'cb';
    el.innerHTML =
      '<header class="cb-top"><button type="button" class="cb-ic cb-ic--close" data-cb-close aria-label="뒤로" title="뒤로">' + ICON.back + '</button><h2>코스맵 그리기</h2>' +
      '<div class="cb-readout" data-cb-readout aria-live="polite"></div>' +
      '<button type="button" class="cb-ic cb-ic--open" data-cb-open aria-label="코스 불러오기" title="코스 불러오기(파일·내 즐겨찾기)">' + ICON.folder + '<span class="cb-lb">불러오기</span></button>' +
      '<div class="cb-hist" role="group" aria-label="편집 되돌리기"><button type="button" class="cb-ic" data-cb-undo aria-label="되돌리기" title="되돌리기">' + ICON.undo + '<span class="cb-lb">되돌리기</span></button><i aria-hidden="true"></i>' +
      '<button type="button" class="cb-ic" data-cb-redo aria-label="다시 실행" title="다시 실행">' + ICON.redo + '<span class="cb-lb">다시 실행</span></button></div>' +
      '<button type="button" class="cb-ic cb-ic--clear" data-cb-clear aria-label="지도 초기화" title="지도 초기화">' + ICON.trash + '<span class="cb-lb">지우기</span></button></header>' +
      '<div class="cb-mapwrap"><div class="cb-map"></div>' +
      '<button type="button" class="cb-mapsel" data-cb-engtoggle aria-pressed="false" aria-label="지도 선택(OpenStreetMap / 카카오맵)"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/></svg><span>OSM</span></button></div>' +
      '<input type="file" accept=".gpx,application/gpx+xml,.xml" data-cb-file hidden>' +
      '<div class="cb-sheet"><button type="button" class="cb-handle" data-cb-sheet aria-label="패널 접기·펼치기"><i></i></button><div class="cb-stat"></div>' +
      '<div class="cb-route">' +
      '<div class="cb-fld"><span class="cb-pin is-start">출발</span><input type="search" data-cb-q="start" placeholder="출발지 검색" enterkeyhint="search" aria-label="출발지 검색"><button type="button" class="cb-go" data-cb-go="start">검색</button><button type="button" class="cb-here" data-cb-here aria-label="현재 위치를 출발지로">◎</button></div>' +
      '<div class="cb-fld"><span class="cb-pin is-end">도착</span><input type="search" data-cb-q="end" placeholder="도착지 검색" enterkeyhint="search" aria-label="도착지 검색"><button type="button" class="cb-go" data-cb-go="end">검색</button></div>' +
      '<div class="cb-fld cb-fld--via" hidden><span class="cb-pin is-edit" data-cb-vlab></span><input type="search" data-cb-q="via" enterkeyhint="search" aria-label="경유지 장소 검색"><button type="button" class="cb-go" data-cb-go="via">검색</button>' +
      '<button type="button" class="cb-pickbtn" data-cb-pick>지도</button><button type="button" class="cb-x" data-cb-vclose aria-label="경유지 지정 닫기">✕</button></div>' +
      '<ul class="cb-res" data-cb-res></ul></div>' +
      '<div class="cb-body"></div></div>';
    el.addEventListener('click', onClick);
    bindSheetSwipe(el);
    el.addEventListener('change', onChange);
    el.addEventListener('input', onInput);
    el.addEventListener('focusout', function (e) { if (e.target.matches && e.target.matches('[data-cb-title],[data-cb-desc]')) setTimeout(renderPanel, 0); });
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.matches('[data-cb-desc]')) { e.preventDefault(); e.target.blur(); return; } // 한 줄 입력
      if (e.key === 'Enter' && e.target.matches('[data-cb-q]')) { e.preventDefault(); search(e.target.getAttribute('data-cb-q')); } });
    // 지도 위 팝업(마커 삭제 버튼)
    el.querySelector('.cb-map').addEventListener('click', function (e) {
      var d = e.target.closest && e.target.closest('.cb-pop [data-cb-del]');
      if (d) { e.stopPropagation(); delPoint(Number(d.getAttribute('data-cb-del'))); }
    });
    // 고도 그래프 누르기·끌기(마우스는 올리기) → 그래프에 점 + 지도 코스선에 같은 위치 점
    el.addEventListener('pointerdown', function (e) {
      var bx = e.target.closest && e.target.closest('[data-cb-elevbox]');
      if (!bx) return;
      cb.elevBox = bx;
      try { bx.setPointerCapture(e.pointerId); } catch (x) {}
      showElevPos(e, bx);
    });
    el.addEventListener('pointermove', function (e) {
      var bx = cb.elevBox || (e.pointerType === 'mouse' && e.target.closest && e.target.closest('[data-cb-elevbox]'));
      if (bx) showElevPos(e, bx);
    });
    var elevEnd = function (e) {
      if (!cb.elevBox) return;
      cb.elevBox = null;
      clearTimeout(cb.elevHide);
      cb.elevHide = setTimeout(hideElevPos, e && e.pointerType === 'mouse' ? 0 : 3000); // 손가락을 떼도 잠깐 남겨 읽을 수 있게
    };
    el.addEventListener('pointerup', elevEnd);
    el.addEventListener('pointercancel', elevEnd);
    el.addEventListener('pointerout', function (e) {
      var bx = e.target.closest && e.target.closest('[data-cb-elevbox]');
      if (bx && e.pointerType === 'mouse' && !cb.elevBox && !bx.contains(e.relatedTarget)) hideElevPos();
    });
    var flush = function () { if (cb.el && cb.el.style.display !== 'none') saveDraftNow(); };
    document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });
    window.addEventListener('pagehide', flush);
    document.body.appendChild(el);
    return el;
  }

  window.openCourseBuilder = function (e) {
    if (e && e.stopPropagation) e.stopPropagation();
    if (!C() || typeof L === 'undefined' || !window.CBMap) { toast('코스맵 그리기를 불러오지 못했어요. 새로고침해 주세요', 'error'); return; }
    if (!limit) limit = C().makeLimiter(3);
    if (!cb.el) cb.el = build();
    cb.el.style.display = 'flex';
    ensureMap();
    setTimeout(function () { if (cb.map) cb.map.resize(); }, 50);
    if (!cb.pts.length) restoreDraft();
    render();
  };
  window.closeCourseBuilder = function () {
    var ask = cb.el && cb.el.querySelector('.cb-ask'); if (ask) ask.hidden = true;
    var src = cb.el && cb.el.querySelector('.cb-src'); if (src) src.hidden = true;
    if (cb.el && cb.el.style.display !== 'none') saveDraftNow();
    if (cb.el) cb.el.style.display = 'none';
    if (cb.hoverMk) { cb.hoverMk.remove(); cb.hoverMk = null; }
  };
})();
