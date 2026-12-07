/**
 * 코스맵 그리기 계산 코어(2026-12-07) — 화면·지도와 무관한 순수 계산 + 구간 탐색.
 * 브라우저: window.stelvioCourseCore / Node: module.exports (scripts/diag/course-builder-check.cjs 로 점검)
 */
(function () {
  var R = 6371000;
  var KM_LAT = 111.32;

  function haversineM(a, b) {
    var t = Math.PI / 180;
    var dLat = (b.lat - a.lat) * t, dLng = (b.lng - a.lng) * t;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** 구간 캐시 키 — 카카오·직선은 STELVIO 옵션과 무관 */
  function segKey(a, b, mode, opts) {
    return a.lat.toFixed(6) + ',' + a.lng.toFixed(6) + '>' + b.lat.toFixed(6) + ',' + b.lng.toFixed(6) + '|' + mode +
      (mode === 'stelvio' ? '|' + JSON.stringify(opts || {}) : '');
  }

  /** 구간들을 한 선으로(연결점 중복 제거, 없는 구간은 건너뜀) */
  function joinSegs(segs) {
    var out = [], km = 0;
    (segs || []).forEach(function (s) {
      if (!s || !s.latlngs || !s.latlngs.length) return;
      km += s.km || 0;
      s.latlngs.forEach(function (p, i) {
        var last = out[out.length - 1];
        if (i === 0 && last && last[0] === p[0] && last[1] === p[1]) return;
        out.push(p);
      });
    });
    return { latlngs: out, km: km };
  }

  /** start 에서 동쪽 dx km, 북쪽 dy km 떨어진 점(짧은 거리 평면 근사) */
  function offsetKm(p, dx, dy) {
    return { lat: p.lat + dy / KM_LAT, lng: p.lng + dx / (KM_LAT * Math.cos(p.lat * Math.PI / 180)) };
  }

  /** 왕복 루프 경유점 3개: bearing 방향으로 중심을 두고, 원 위 1/4·반대편·3/4 지점 */
  function loopWaypoints(start, km, bearingDeg, scale) {
    var r = km / (2 * Math.PI * 1.25) * (scale || 1);
    var br = bearingDeg * Math.PI / 180;
    var c = offsetKm(start, Math.sin(br) * r, Math.cos(br) * r);
    var base = br + Math.PI; // 중심에서 본 출발점 방향
    return [Math.PI / 2, Math.PI, Math.PI * 1.5].map(function (d) {
      var a = base + d;
      return offsetKm(c, Math.sin(a) * r, Math.cos(a) * r);
    });
  }

  function nextScale(scale, targetKm, gotKm) {
    if (!(gotKm > 0)) return 3;
    return Math.max(0.3, Math.min(3, scale * targetKm / gotKm));
  }

  /** a·b 중점에서 진행 방향 왼쪽 수직으로 offsetKm(음수면 오른쪽) */
  function detourPoint(a, b, offset) {
    var mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
    var dx = (b.lng - a.lng) * KM_LAT * Math.cos(mid.lat * Math.PI / 180), dy = (b.lat - a.lat) * KM_LAT;
    var len = Math.hypot(dx, dy) || 1;
    return offsetKm(mid, -dy / len * offset, dx / len * offset);
  }

  /** 상승·하강 고도 — 3m 미만 흔들림은 무시(기준점에서 3m 넘게 움직였을 때만 누적) */
  function elevStats(h) {
    var vals = (h || []).filter(function (x) { return typeof x === 'number' && isFinite(x); });
    if (!vals.length) return { gain: 0, loss: 0, min: 0, max: 0 };
    var ref = vals[0], gain = 0, loss = 0;
    vals.forEach(function (v) {
      if (v - ref >= 3) { gain += v - ref; ref = v; } else if (ref - v >= 3) { loss += ref - v; ref = v; }
    });
    return { gain: Math.round(gain), loss: Math.round(loss), min: Math.min.apply(null, vals), max: Math.max.apply(null, vals) };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; });
  }

  function buildCourseGpx(name, latlngs, eles, wpts) {
    var w = (wpts || []).map(function (p) {
      return '  <wpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lng.toFixed(6) + '"><name>' + esc(p.name) + '</name></wpt>';
    }).join('\n');
    var t = (latlngs || []).map(function (p, i) {
      var e = eles && typeof eles[i] === 'number' && isFinite(eles[i]) ? '<ele>' + Math.round(eles[i] * 10) / 10 + '</ele>' : '';
      return '      <trkpt lat="' + p[0].toFixed(6) + '" lon="' + p[1].toFixed(6) + '">' + e + '</trkpt>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="STELVIO" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <metadata><name>' + esc(name) + '</name></metadata>\n' + (w ? w + '\n' : '') +
      '  <trk><name>' + esc(name) + '</name><type>cycling</type><trkseg>\n' + t + '\n  </trkseg></trk>\n</gpx>\n';
  }

  /** 균등 샘플(첫·끝점 보존) */
  function simplify(latlngs, maxPts) {
    var n = (latlngs || []).length;
    if (n <= maxPts) return (latlngs || []).slice();
    var out = [], step = (n - 1) / (maxPts - 1);
    for (var i = 0; i < maxPts; i++) out.push(latlngs[Math.round(i * step)]);
    return out;
  }

  var api = {
    haversineM: haversineM, segKey: segKey, joinSegs: joinSegs, loopWaypoints: loopWaypoints, nextScale: nextScale,
    detourPoint: detourPoint, elevStats: elevStats, buildCourseGpx: buildCourseGpx, simplify: simplify, offsetKm: offsetKm
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.stelvioCourseCore = api;
})();
