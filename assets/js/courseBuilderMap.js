/**
 * 코스맵 그리기 지도 어댑터(2026-12-08): OpenStreetMap(Leaflet) / 카카오맵 을 같은 방식으로 다루게 한다.
 *   window.CBMap.create(engine, el, { lat, lng, zoom, onClick({lat,lng}) }) → 지도 객체
 * 좌표는 선·후보는 [lat,lng] 배열 목록, 한 점은 {lat,lng}. 줌은 항상 Leaflet 기준(카카오 레벨 = 20 − 줌)으로 주고받는다.
 * 카카오 쪽은 SDK 가 지원하지 않는 것(HTML 마커 끌기·선 누르고 끌기)을 포인터 이벤트로 직접 처리한다.
 */
(function () {
  'use strict';
  var KZ = 20;
  var lv = function (z) { return Math.max(1, Math.min(14, Math.round(KZ - z))); };

  /* ---------- OpenStreetMap (Leaflet) ---------- */
  function osm(el, o) {
    var map = L.map(el, { zoomControl: false, attributionControl: true, renderer: L.svg({ padding: 0.5 }), doubleClickZoom: false }).setView([o.lat, o.lng], o.zoom);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, updateWhenIdle: true, keepBuffer: 1, attribution: '&copy; OpenStreetMap' }).addTo(map);
    L.control.zoom({ position: 'topright' }).addTo(map);
    var layer = L.layerGroup().addTo(map), cand = L.layerGroup().addTo(map);
    map.on('click', function (e) { o.onClick({ lat: e.latlng.lat, lng: e.latlng.lng }); });
    var ll = function (e) { var p = map.mouseEventToLatLng(e); return { lat: p.lat, lng: p.lng }; };
    return {
      engine: 'osm',
      setView: function (lat, lng, z) { map.setView([lat, lng], z); },
      getView: function () { var c = map.getCenter(); return { lat: c.lat, lng: c.lng, z: map.getZoom() }; },
      fit: function (pts) { map.fitBounds(L.latLngBounds(pts), { padding: [30, 30] }); },
      resize: function () { map.invalidateSize(); },
      toLatLng: ll,
      drag: function (on) { if (on) map.dragging.enable(); else map.dragging.disable(); },
      clear: function () { layer.clearLayers(); },
      clearCands: function () { cand.clearLayers(); },
      seg: function (pts, color, dash, onDown) {
        L.polyline(pts, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(layer);
        L.polyline(pts, { color: color, weight: 5, opacity: 0.95, dashArray: dash, interactive: false }).addTo(layer);
        var hit = L.polyline(pts, { color: '#000', weight: 26, opacity: 0.001, interactive: true, className: 'cb-hit' }).addTo(layer);
        var e = hit.getElement && hit.getElement();
        if (e) e.addEventListener('pointerdown', onDown);
      },
      marker: function (p, html, draggable, h) {
        var mk = L.marker([p.lat, p.lng], { draggable: draggable, icon: L.divIcon({ className: '', html: html, iconSize: [30, 30], iconAnchor: [15, 15] }) }).addTo(layer);
        mk.on('dragstart', h.start);
        mk.on('dragend', function () { var q = mk.getLatLng(); h.end({ lat: q.lat, lng: q.lng }); });
        mk.on('click', h.click);
      },
      dot: function (p, color) {
        var c = L.circleMarker(p, { radius: 8, color: color, weight: 4, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(map);
        return { set: function (q) { c.setLatLng(q); }, remove: function () { map.removeLayer(c); } };
      },
      popup: function (p, html) { L.popup({ closeButton: false, className: 'cb-pop', offset: [0, -10] }).setLatLng([p.lat, p.lng]).setContent(html).openOn(map); },
      closePopup: function () { map.closePopup(); },
      cand: function (pts, color, onClick) { L.polyline(pts, { color: color, weight: 5, opacity: 0.85 }).on('click', onClick).addTo(cand); },
      outside: function (p) { return !map.getBounds().pad(-0.1).contains(p); },
      pan: function (p) { map.panTo(p, { animate: false }); },
      destroy: function () { map.remove(); }
    };
  }

  /* ---------- 카카오맵 ---------- */
  function kakao(el, o) {
    var K = window.kakao.maps;
    var map = new K.Map(el, { center: new K.LatLng(o.lat, o.lng), level: lv(o.zoom), draggable: true });
    map.addControl(new K.ZoomControl(), K.ControlPosition.TOPRIGHT);
    var segs = [], lines = [], marks = [], cands = [], pop = null;
    var P = function (a) { return new K.LatLng(a[0], a[1]); };
    var toLL = function (e) {
      var r = el.getBoundingClientRect();
      var c = map.getProjection().coordsFromContainerPoint(new K.Point(e.clientX - r.left, e.clientY - r.top));
      return { lat: c.getLat(), lng: c.getLng() };
    };
    K.event.addListener(map, 'click', function (me) { o.onClick({ lat: me.latLng.getLat(), lng: me.latLng.getLng() }); });
    var over = function (node, p, z) {
      var ov = new K.CustomOverlay({ position: new K.LatLng(p.lat, p.lng), content: node, xAnchor: 0.5, yAnchor: 0.5, zIndex: z || 5, clickable: true });
      ov.setMap(map); return ov;
    };
    /* 선 누르고 끌기: 카카오 선에는 터치 이벤트가 없어, 지도 위 포인터가 선 근처(14px)면 직접 감지한다 */
    function nearSeg(e) {
      var r = el.getBoundingClientRect(), pr = map.getProjection(), x = e.clientX - r.left, y = e.clientY - r.top, best = null, bd = 14;
      segs.forEach(function (s) {
        var a = null;
        for (var i = 0; i < s.pts.length; i += Math.max(1, Math.floor(s.pts.length / 800))) {
          var q = pr.containerPointFromCoords(P(s.pts[i]));
          if (a) {
            var dx = q.x - a.x, dy = q.y - a.y, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L2)) : 0;
            var d = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
            if (d < bd) { bd = d; best = s; }
          }
          a = q;
        }
      });
      return best;
    }
    el.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('.cb-pin, .cb-pop, .leaflet-control, [class*="Zoom"]')) return;
      var s = nearSeg(e);
      if (s && s.onDown) s.onDown(e);
    }, true);
    return {
      engine: 'kakao',
      setView: function (lat, lng, z) { map.setLevel(lv(z)); map.setCenter(new K.LatLng(lat, lng)); },
      getView: function () { var c = map.getCenter(); return { lat: c.getLat(), lng: c.getLng(), z: KZ - map.getLevel() }; },
      fit: function (pts) {
        var b = new K.LatLngBounds(); pts.forEach(function (p) { b.extend(P(p)); });
        map.setBounds(b, 30, 30, 30, 30);
      },
      resize: function () { map.relayout(); },
      toLatLng: toLL,
      drag: function (on) { map.setDraggable(!!on); },
      clear: function () {
        lines.forEach(function (x) { x.setMap(null); }); marks.forEach(function (x) { x.setMap(null); });
        lines = []; marks = []; segs = [];
      },
      clearCands: function () { cands.forEach(function (x) { x.setMap(null); }); cands = []; },
      seg: function (pts, color, dash, onDown) {
        var path = pts.map(P);
        lines.push(new K.Polyline({ map: map, path: path, strokeWeight: 9, strokeColor: '#ffffff', strokeOpacity: 0.9, zIndex: 1 }));
        lines.push(new K.Polyline({ map: map, path: path, strokeWeight: 5, strokeColor: color, strokeOpacity: 0.95, strokeStyle: dash ? 'shortdash' : 'solid', zIndex: 2 }));
        segs.push({ pts: pts, onDown: onDown });
      },
      marker: function (p, html, draggable, h) {
        var node = document.createElement('div');
        node.className = 'cb-kmk'; node.innerHTML = html;
        var ov = over(node, p, 6), moved = false, sx = 0, sy = 0, cur = p;
        marks.push(ov);
        node.addEventListener('pointerdown', function (e) {
          e.stopPropagation();
          sx = e.clientX; sy = e.clientY; moved = false;
          if (!draggable) return;
          try { node.setPointerCapture(e.pointerId); } catch (x) {}
          map.setDraggable(false);
          var mv = function (ev) {
            if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
            if (!moved) { moved = true; h.start(); }
            cur = toLL(ev); ov.setPosition(new K.LatLng(cur.lat, cur.lng));
          };
          var up = function () {
            node.removeEventListener('pointermove', mv); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up);
            map.setDraggable(true);
            if (moved) h.end(cur); else h.click();
          };
          node.addEventListener('pointermove', mv); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
        });
        if (!draggable) node.addEventListener('click', function (e) { e.stopPropagation(); h.click(); });
      },
      dot: function (p, color) {
        var node = document.createElement('i'); node.className = 'cb-kdot'; node.style.borderColor = color;
        var ov = over(node, { lat: p[0], lng: p[1] }, 7);
        return { set: function (q) { ov.setPosition(P(q)); }, remove: function () { ov.setMap(null); } };
      },
      popup: function (p, html) {
        if (pop) pop.setMap(null);
        var node = document.createElement('div'); node.className = 'cb-pop cb-kpop'; node.innerHTML = html;
        node.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
        pop = new K.CustomOverlay({ position: new K.LatLng(p.lat, p.lng), content: node, xAnchor: 0.5, yAnchor: 1.4, zIndex: 9, clickable: true });
        pop.setMap(map);
      },
      closePopup: function () { if (pop) { pop.setMap(null); pop = null; } },
      cand: function (pts, color, onClick) {
        var pl = new K.Polyline({ map: map, path: pts.map(P), strokeWeight: 5, strokeColor: color, strokeOpacity: 0.85, zIndex: 3 });
        K.event.addListener(pl, 'click', onClick); cands.push(pl);
      },
      outside: function (p) {
        var b = map.getBounds(), sw = b.getSouthWest(), ne = b.getNorthEast();
        var dy = (ne.getLat() - sw.getLat()) * 0.1, dx = (ne.getLng() - sw.getLng()) * 0.1;
        return p[0] < sw.getLat() + dy || p[0] > ne.getLat() - dy || p[1] < sw.getLng() + dx || p[1] > ne.getLng() - dx;
      },
      pan: function (p) { map.setCenter(P(p)); },
      destroy: function () { el.innerHTML = ''; }
    };
  }

  window.CBMap = {
    create: function (engine, el, o) { return engine === 'kakao' ? kakao(el, o) : osm(el, o); }
  };
})();
