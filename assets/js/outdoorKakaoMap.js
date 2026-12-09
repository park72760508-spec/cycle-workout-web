/**
 * 루트맵(야외 라이딩) 지도 선택 — 카카오맵 보기 (2026-12-08)
 * 루트맵 화면의 지도는 Leaflet(OpenStreetMap) 기반으로 회전·길안내·지하철/버스 겹쳐 보기까지 깊게 연결돼 있어,
 * Leaflet 지도는 그대로 "계산용"으로 두고(내 위치·경로·즐겨찾기 로직 전부 그대로), 보이는 지도만 카카오맵으로 바꿔 그 위에
 * Leaflet 에 올라간 선·점·핀을 그대로 따라 그린다. 카카오맵 보기에서는 북쪽 위 고정이고, 지하철·버스 겹쳐 보기와 지도 회전은 OSM 에서만 동작한다.
 */
(function () {
  'use strict';
  var KEY = 'stelvio_outd_map_v1';
  var KZ = 20;
  var MAX = 500; // 따라 그릴 선·핀 최대 개수(발열 방지)
  var lv = function (z) { return Math.max(1, Math.min(14, Math.round(KZ - z))); };
  var H = null, on = false, busy = false;
  var K = null, host = null, wrap = null, ovs = new Map(), tiles = [], timer = 0, prevHU = null, sync = false, listeners = [];

  function api() { return window.stelvioRouteApi || {}; }
  function toast(m, t) { if (api().toast) api().toast(m, t || 'info'); }
  function saved() { try { return localStorage.getItem(KEY) === 'kakao'; } catch (e) { return false; } }
  function save(v) { try { localStorage.setItem(KEY, v ? 'kakao' : 'osm'); } catch (e) {} }
  function P(ll) { return new window.kakao.maps.LatLng(ll.lat, ll.lng); }

  /* ---------- Leaflet 레이어 → 카카오 오버레이 ---------- */
  function flat(a, out) { out = out || []; (a || []).forEach(function (x) { if (Array.isArray(x)) flat(x, out); else out.push(x); }); return out; }
  function make(l) {
    var M = window.kakao.maps, o = l.options || {};
    if (l instanceof L.Marker) {
      var node = document.createElement('div'); node.className = 'outd-kmk';
      var rec = { l: l, kind: 'm', node: node, html: '' };
      rec.ov = new M.CustomOverlay({ position: P(l.getLatLng()), content: node, xAnchor: 0, yAnchor: 0, zIndex: 5, clickable: true });
      node.addEventListener('click', function (e) { e.stopPropagation(); var el = l.getElement && l.getElement(); if (el) el.dispatchEvent(new MouseEvent('click', { bubbles: false })); else l.fire('click'); });
      rec.ov.setMap(K); return rec;
    }
    if (l instanceof L.CircleMarker && !(l instanceof L.Circle)) {
      var d = document.createElement('i'); d.className = 'outd-kdot';
      var r2 = { l: l, kind: 'c', node: d };
      r2.ov = new M.CustomOverlay({ position: P(l.getLatLng()), content: d, xAnchor: 0.5, yAnchor: 0.5, zIndex: 4 });
      r2.ov.setMap(K); return r2;
    }
    if (l instanceof L.Polyline) { // Polygon 포함
      var poly = l instanceof L.Polygon;
      var r3 = { l: l, kind: 'p', poly: poly, sig: '' };
      r3.ov = poly ? new M.Polygon({ map: K, path: [] }) : new M.Polyline({ map: K, path: [] });
      return r3;
    }
    return null;
  }
  function paint(rec) {
    var l = rec.l, o = l.options || {};
    if (rec.kind === 'm') {
      var el = l.getElement && l.getElement(), h = el ? el.outerHTML : '';
      if (h !== rec.html) {
        rec.html = h; rec.node.innerHTML = el ? el.cloneNode(true).outerHTML : '';
        var c = rec.node.firstChild;
        if (c && c.style) {
          var ax = -(parseFloat(el.style.marginLeft) || 0), ay = -(parseFloat(el.style.marginTop) || 0);
          c.style.transform = 'none'; c.style.position = 'relative'; c.style.margin = '0'; c.style.left = '0'; c.style.top = '0'; c.style.pointerEvents = 'auto';
          rec.node.style.transform = 'translate(' + (-ax) + 'px,' + (-ay) + 'px)';
        }
      }
      var ll = l.getLatLng(), s = ll.lat + ',' + ll.lng;
      if (s !== rec.pos) { rec.pos = s; rec.ov.setPosition(P(ll)); }
    } else if (rec.kind === 'c') {
      var q = l.getLatLng(), s2 = q.lat + ',' + q.lng + '|' + l.getRadius() + o.color + o.fillColor;
      if (s2 !== rec.pos) {
        rec.pos = s2; var r = Math.max(3, (l.getRadius() || 6));
        rec.node.style.cssText = 'display:block;box-sizing:border-box;border-radius:50%;width:' + 2 * r + 'px;height:' + 2 * r + 'px;border:' + (o.weight || 2) + 'px solid ' + (o.color || '#3388ff') + ';background:' + (o.fill === false ? 'transparent' : (o.fillColor || o.color || '#3388ff')) + ';opacity:' + (o.opacity != null ? o.opacity : 1) + ';pointer-events:none';
        rec.ov.setPosition(P(q));
      }
    } else {
      var pts = flat(l.getLatLngs()), n = pts.length, sg = n + '|' + (n ? pts[0].lat + ',' + pts[0].lng + ',' + pts[n - 1].lat + ',' + pts[n - 1].lng : '') + '|' + o.color + o.weight + o.opacity + o.dashArray + o.fillColor + o.fillOpacity;
      if (sg !== rec.sig) {
        rec.sig = sg;
        var path = pts.map(P);
        rec.ov.setPath(path);
        var st = { strokeColor: o.color || '#3388ff', strokeWeight: o.weight || 3, strokeOpacity: o.opacity != null ? o.opacity : 1, strokeStyle: o.dashArray ? 'shortdash' : 'solid' };
        if (rec.poly) { st.fillColor = o.fillColor || o.color || '#3388ff'; st.fillOpacity = o.fillOpacity != null ? o.fillOpacity : 0.2; }
        rec.ov.setOptions(st);
      }
    }
  }
  function add(l) {
    if (!on || ovs.has(l) || ovs.size >= MAX) return;
    if (l instanceof L.LayerGroup && !(l instanceof L.Marker)) return; // 그룹은 안의 레이어가 각각 들어온다
    var o = l.options || {};
    if ((o.pane && /^outd(Subway|Bus)/.test(o.pane)) || l instanceof L.TileLayer) return;
    var rec = make(l); if (!rec) return;
    ovs.set(l, rec); paint(rec);
  }
  function drop(l) {
    var rec = ovs.get(l); if (!rec) return;
    if (rec.kind === 'p') rec.ov.setMap(null); else rec.ov.setMap(null);
    ovs.delete(l);
  }
  function tick() {
    if (!on) return;
    ovs.forEach(function (rec, l) { if (!H.st.map || !H.st.map.hasLayer(l)) { drop(l); return; } paint(rec); });
    // 내 위치를 따라가는 중이면 카카오 지도도 따라감
    var st = H.st;
    if (st.follow && st.mePos) {
      var c = K.getCenter(), dy = Math.abs(c.getLat() - st.mePos[0]), dx = Math.abs(c.getLng() - st.mePos[1]);
      if (dy > 1e-6 || dx > 1e-6) { sync = true; K.panTo(new window.kakao.maps.LatLng(st.mePos[0], st.mePos[1])); setTimeout(function () { sync = false; }, 300); }
    }
  }

  /* ---------- 카카오 ↔ Leaflet 보기 맞추기 ---------- */
  function toLeaflet() {
    if (sync || !on) return;
    var c = K.getCenter(), z = KZ - K.getLevel();
    sync = true;
    try { H.st.map.setView([c.getLat(), c.getLng()], z, { animate: false }); } catch (e) {}
    sync = false;
  }
  function fromLeaflet() {
    if (sync || !on) return;
    var c = H.st.map.getCenter(), z = H.st.map.getZoom();
    sync = true;
    K.setLevel(lv(z)); K.setCenter(new window.kakao.maps.LatLng(c.lat, c.lng));
    setTimeout(function () { sync = false; }, 120);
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
      wrap = document.getElementById('outdMapRot').parentNode;
      host = document.createElement('div'); host.id = 'outdKakao'; host.className = 'outd-kakao'; wrap.appendChild(host);
      var c = map.getCenter();
      K = new M.Map(host, { center: new M.LatLng(c.lat, c.lng), level: lv(map.getZoom()) });
      // 북쪽 위 고정
      prevHU = st.headingUp; if (st.headingUp) { st.headingUp = false; H.applyRotation(); }
      wrap.classList.add('is-kakao');
      tiles = []; map.eachLayer(function (l) { if (l instanceof L.TileLayer) tiles.push(l); });
      tiles.forEach(function (t) { map.removeLayer(t); });
      on = true;
      map.eachLayer(add);
      var ml = function (e) { add(e.layer); }, dl = function (e) { drop(e.layer); };
      map.on('layeradd', ml); map.on('layerremove', dl); map.on('zoomend moveend', fromLeaflet);
      listeners = [['layeradd', ml], ['layerremove', dl], ['zoomend moveend', fromLeaflet]];
      M.event.addListener(K, 'dragstart', function () { st.follow = false; });
      M.event.addListener(K, 'dragend', toLeaflet);
      M.event.addListener(K, 'zoom_changed', toLeaflet);
      M.event.addListener(K, 'click', function (me) { // 지도 누르기(목적지·즐겨찾기 위치 고르기)를 Leaflet 로 전달
        var ll = L.latLng(me.latLng.getLat(), me.latLng.getLng()), cp = map.latLngToContainerPoint(ll);
        map.fire('click', { latlng: ll, containerPoint: cp, layerPoint: map.containerPointToLayerPoint(cp), originalEvent: { clientX: 0, clientY: 0, target: host, preventDefault: function () {}, stopPropagation: function () {} } });
      });
      K.addControl(new M.ZoomControl(), M.ControlPosition.TOPRIGHT);
      timer = setInterval(tick, 350);
      setSel(true); save(true); busy = false;
      var z = document.getElementById('outdZoomLv'); if (z) z.style.display = 'none';
    }).catch(function (e) { busy = false; throw e; });
  }
  function disable(keepPref) {
    if (!on) return;
    on = false; clearInterval(timer);
    var map = H.st.map;
    listeners.forEach(function (x) { map.off(x[0], x[1]); }); listeners = [];
    ovs.forEach(function (rec) { rec.ov.setMap(null); }); ovs.clear();
    if (host) { host.remove(); host = null; }
    if (wrap) wrap.classList.remove('is-kakao');
    tiles.forEach(function (t) { t.addTo(map); }); tiles = [];
    if (prevHU) { H.st.headingUp = true; H.applyRotation(); }
    var z = document.getElementById('outdZoomLv'); if (z) z.style.display = '';
    K = null; setSel(false); if (!keepPref) save(false);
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
      if (on) { disable(); toast('OpenStreetMap 으로 바꿨어요', 'info'); return; }
      toast('카카오맵을 불러오는 중이에요…', 'info');
      enable().then(function () { toast('카카오맵으로 바꿨어요 · 북쪽 위 고정, 지하철·버스 겹쳐 보기는 OpenStreetMap 에서 볼 수 있어요', 'success'); })
        .catch(function () { toast('카카오맵을 불러오지 못했어요. 잠시 후 다시 시도해 주세요', 'error'); });
    },
    /** 지도가 처음 만들어진 뒤 호출: 마지막에 카카오를 골랐으면 다시 켠다 */
    restore: function () { if (saved() && !on) enable().catch(function () { setSel(false); }); },
    /** 코스를 골라 길안내를 시작할 때: 회전·방향 전환 로직이 있는 OpenStreetMap 으로(선택은 기억해 두지 않음) */
    off: function () { disable(true); },
    isOn: function () { return on; }
  };
})();
