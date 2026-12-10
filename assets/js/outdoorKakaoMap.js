/**
 * 루트맵(야외 라이딩) 지도 선택 — 카카오맵 바탕 지도 (2026-12-08, 12-11 전면 개편)
 *
 * 루트맵의 모든 기능(진행 방향 회전·카메라 따라가기·길안내·코스·지하철/버스·즐겨찾기·지도 끌기/확대)은 Leaflet 지도 위에서 동작한다.
 * 카카오맵 모드에서도 Leaflet 지도는 그대로 두고 OSM 타일만 빼서 투명하게 만든 뒤, 그 아래(같은 회전판 #outdMapRot 안)에
 * 카카오맵을 바탕 지도로 깐다. → 위의 선·핀·아바타·회전·카메라 로직은 OSM 때와 100% 같은 코드로 동작.
 *  - 카카오맵은 직접 조작하지 않음(끌기·확대 꺼짐). Leaflet 이 움직일 때마다 같은 중심·배율로 따라 맞춘다.
 *  - 카카오(TM 좌표)와 Leaflet(메르카토르)의 축척·북쪽 방향 차이는 화면 중심에서 직접 재서 CSS scale·rotate 로 보정(어긋남 없음).
 *  - 카카오 레벨은 정수라 가장 가까운 레벨을 쓰고 남는 배율은 scale 로 맞춘다.
 */
(function () {
  'use strict';
  var KEY = 'stelvio_outd_map_v2'; // v2: 기본 카카오맵(사용자가 OSM 을 고르면 기억)
  var KZ = 20;
  var lv = function (z) { return Math.max(1, Math.min(14, Math.round(KZ - z))); };
  var H = null, on = false, busy = false;
  var K = null, host = null, wrap = null, tiles = [], listeners = [], raf = 0, size = 0, pending = null;

  function api() { return window.stelvioRouteApi || {}; }
  function toast(m, t) { if (api().toast) api().toast(m, t || 'info'); }
  function saved() { try { return localStorage.getItem(KEY) !== 'osm'; } catch (e) { return true; } }
  function save(v) { try { localStorage.setItem(KEY, v ? 'kakao' : 'osm'); } catch (e) {} }

  /** Leaflet 의 (목표) 중심·줌에 카카오맵을 맞춘다 */
  function sync(target) {
    if (!on || !K || !H.st.map) return;
    var map = H.st.map, M = window.kakao.maps;
    var c = target ? target.center : map.getCenter();
    var z = target ? target.zoom : map.getZoom();
    var plate = host.parentNode;
    var D = plate ? plate.offsetWidth : 0;
    if (!D) return;
    var L0 = lv(z);
    if (K.getLevel() !== L0) K.setLevel(L0);
    var kc = new M.LatLng(c.lat, c.lng);
    K.setCenter(kc);
    // 화면 중심에서 북쪽으로 약 200m 떨어진 점까지의 벡터를 두 지도에서 재서 배율·방향 차이를 구함
    var d = 0.002, pr = K.getProjection();
    var a = pr.containerPointFromCoords(kc), b = pr.containerPointFromCoords(new M.LatLng(c.lat + d, c.lng));
    var la = map.project([c.lat, c.lng], z), lb = map.project([c.lat + d, c.lng], z);
    var kx = b.x - a.x, ky = b.y - a.y, lx = lb.x - la.x, ly = lb.y - la.y;
    var kl = Math.sqrt(kx * kx + ky * ky);
    if (!kl) return;
    var r = Math.sqrt(lx * lx + ly * ly) / kl;
    var g = (Math.atan2(ly, lx) - Math.atan2(ky, kx)) * 180 / Math.PI;
    // 카카오 지도 크기: 배율·미세 회전 후에도 회전판을 빈틈없이 덮게(3% 여유)
    var S = Math.ceil(D * 1.03 / r);
    if (S > size || S < size * 0.95) {
      size = S;
      host.style.width = S + 'px'; host.style.height = S + 'px';
      host.style.marginLeft = (-S / 2) + 'px'; host.style.marginTop = (-S / 2) + 'px';
      K.relayout();
      K.setCenter(kc);
    }
    host.style.transform = 'rotate(' + g.toFixed(3) + 'deg) scale(' + r.toFixed(5) + ')';
  }
  /** 지도 이동 중에는 한 프레임에 한 번만 */
  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(function () { raf = 0; var t = pending; pending = null; sync(t); });
  }

  /* ---------- 켜기·끄기 ---------- */
  function enable() {
    if (on || busy) return Promise.resolve();
    busy = true;
    H = api().outdHost && api().outdHost();
    if (!H || !H.st.map || typeof api().loadKakao !== 'function') { busy = false; return Promise.reject(new Error('no host')); }
    return api().loadKakao().then(function (kk) {
      if (!kk.maps.Map) throw new Error('no maps');
      var st = H.st, map = st.map, M = kk.maps;
      var plate = document.getElementById('outdMapRot');
      wrap = plate.parentNode;
      host = document.createElement('div'); host.id = 'outdKakao'; host.className = 'outd-kakao';
      plate.insertBefore(host, plate.firstChild);
      size = 0;
      var c = map.getCenter();
      K = new M.Map(host, { center: new M.LatLng(c.lat, c.lng), level: lv(map.getZoom()), draggable: false, scrollwheel: false,
        disableDoubleClick: true, disableDoubleClickZoom: true, keyboardShortcuts: false, tileAnimation: false });
      K.setZoomable(false); K.setDraggable(false);
      tiles = []; map.eachLayer(function (l) { if (l instanceof L.TileLayer) tiles.push(l); });
      tiles.forEach(function (t) { map.removeLayer(t); });
      // 나중에 다른 코드가 OSM 타일을 다시 올려도 카카오 모드 동안은 내림
      var tl = function (e) { if (on && e.layer instanceof L.TileLayer) { tiles.push(e.layer); map.removeLayer(e.layer); } };
      var mv = function () { schedule(); };
      var za = function (e) { pending = { center: e.center, zoom: e.zoom }; sync(pending); pending = null; };
      map.on('layeradd', tl); map.on('move zoom viewreset resize zoomend', mv); map.on('zoomanim', za);
      listeners = [['layeradd', tl], ['move zoom viewreset resize zoomend', mv], ['zoomanim', za]];
      on = true;
      wrap.classList.add('is-kakao');
      var at = wrap.querySelector('.outd-attrib'); if (at) at.textContent = '© Kakao';
      sync();
      setTimeout(sync, 120); // 회전판 크기가 막 바뀐 경우 대비
      setSel(true); busy = false;
    }).catch(function (e) { busy = false; throw e; });
  }
  function disable() {
    if (!on) return;
    on = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    var map = H.st.map;
    listeners.forEach(function (x) { map.off(x[0], x[1]); }); listeners = [];
    if (host) { host.remove(); host = null; }
    K = null;
    if (wrap) {
      wrap.classList.remove('is-kakao');
      var at = wrap.querySelector('.outd-attrib'); if (at) at.textContent = '© OpenStreetMap';
    }
    tiles.forEach(function (t) { if (!map.hasLayer(t)) t.addTo(map); }); tiles = [];
    setSel(false);
    setTimeout(function () { try { map.invalidateSize(); } catch (e) {} }, 50);
  }
  function setSel(kakao) {
    var b = document.getElementById('outdMapSel'); if (!b) return;
    b.classList.toggle('is-kakao', !!kakao);
    b.setAttribute('aria-pressed', kakao ? 'true' : 'false');
    var s = b.querySelector('span'); if (s) s.textContent = kakao ? '카카오' : 'OSM';
  }

  window.OutdKakao = {
    toggle: function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      if (on) { disable(); save(false); toast('OpenStreetMap 으로 바꿨어요', 'info'); return; }
      enable().then(function () { save(true); toast('카카오맵으로 바꿨어요', 'success'); })
        .catch(function () { setSel(false); toast('카카오맵을 불러오지 못했어요. 잠시 후 다시 시도해 주세요', 'error'); });
    },
    /** 지도가 처음 만들어진 뒤 호출: 기본은 카카오맵, 사용자가 OSM 을 골랐으면 OSM 유지 */
    restore: function () { if (saved() && !on) enable().catch(function () { setSel(false); }); },
    /** 예전 호출 호환(길안내 시작 시 OSM 전환) — 이제 카카오맵에서도 모든 기능이 동작하므로 아무것도 하지 않음 */
    off: function () {},
    isOn: function () { return on; },
    resync: function () { sync(); }
  };
})();
