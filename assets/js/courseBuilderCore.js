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

  /**
   * 고도 잡음 줄이기: 거리 step(m) 간격으로 다시 뽑고 5점 중앙값.
   * DEM(건물·나무·다리)이 평지에서도 ±5~10m 튀어 상승 고도가 몇 배로 부풀던 문제(한강 9km: 137m → 25m).
   */
  function smoothElev(d, h, step) {
    step = step || 100;
    var n = Math.min((d || []).length, (h || []).length), tot = n ? d[n - 1] : 0;
    if (n < 3 || !(tot > step)) return { d: (d || []).slice(0, n), h: (h || []).slice(0, n) };
    var rd = [], rh = [], k = 0;
    for (var t = 0; t <= tot + 1e-9; t += step) {
      while (k < n - 2 && d[k + 1] < t) k++;
      var span = d[k + 1] - d[k], f = span > 0 ? Math.min(1, Math.max(0, (t - d[k]) / span)) : 0;
      rd.push(t); rh.push(h[k] + (h[k + 1] - h[k]) * f);
    }
    var med = rh.map(function (_, i) {
      var w = rh.slice(Math.max(0, i - 2), i + 3).sort(function (x, y) { return x - y; });
      return w[w.length >> 1];
    });
    return { d: rd, h: med };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; });
  }

  /** desc = 코스 순서 문구(예: 출발지 → 경유지1 → 도착지). 메타·트랙에 넣어 가민·스트라바 등에서 보이게 한다. */
  function buildCourseGpx(name, latlngs, eles, wpts, desc) {
    var w = (wpts || []).map(function (p) {
      return '  <wpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lng.toFixed(6) + '"><name>' + esc(p.name) + '</name>' + (p.desc ? '<desc>' + esc(p.desc) + '</desc>' : '') + '</wpt>';
    }).join('\n');
    var d = desc ? '<desc>' + esc(desc) + '</desc>' : '';
    var t = (latlngs || []).map(function (p, i) {
      var e = eles && typeof eles[i] === 'number' && isFinite(eles[i]) ? '<ele>' + Math.round(eles[i] * 10) / 10 + '</ele>' : '';
      return '      <trkpt lat="' + p[0].toFixed(6) + '" lon="' + p[1].toFixed(6) + '">' + e + '</trkpt>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="STELVIO" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <metadata><name>' + esc(name) + '</name>' + d + '</metadata>\n' + (w ? w + '\n' : '') +
      '  <trk><name>' + esc(name) + '</name>' + d + '<type>cycling</type><trkseg>\n' + t + '\n  </trkseg></trk>\n</gpx>\n';
  }

  /** 균등 샘플(첫·끝점 보존) */
  function simplify(latlngs, maxPts) {
    var n = (latlngs || []).length;
    if (n <= maxPts) return (latlngs || []).slice();
    var out = [], step = (n - 1) / (maxPts - 1);
    for (var i = 0; i < maxPts; i++) out.push(latlngs[Math.round(i * step)]);
    return out;
  }

  function decodePolyline6(str) {
    var idx = 0, lat = 0, lng = 0, out = [];
    while (idx < str.length) {
      var b, shift = 0, res = 0;
      do { b = str.charCodeAt(idx++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lat += res & 1 ? ~(res >> 1) : res >> 1;
      shift = 0; res = 0;
      do { b = str.charCodeAt(idx++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      lng += res & 1 ? ~(res >> 1) : res >> 1;
      out.push([lat / 1e6, lng / 1e6]);
    }
    return out;
  }

  /**
   * 가져온 GPX 를 편집 가능한 점으로 바꾸기(2026-12-08).
   * track [[lat,lng],…], wpts [{lat,lng,name}], autoVia = 웨이포인트가 없을 때 넣을 경유지 최대 수, maxPts = 웨이포인트를 점으로 쓸 수 있는 최대 개수.
   *  - 웨이포인트(우리가 내보낸 GPX 의 출발·경유·도착)가 트랙 위에 순서대로 있으면 그 점을 그대로 쓰고,
   *  - 아니면 출발·도착 + 약 4km 마다 트랙 위 점을 경유지로 잡는다.
   * 각 구간의 모양은 원본 트랙을 그대로 잘라 돌려준다(segs[i] = pts[i]→pts[i+1]).
   */
  function gpxPlan(track, wpts, autoVia, maxPts) {
    var n = (track || []).length;
    if (n < 2) return null;
    var T = track.map(function (q) { return { lat: q[0], lng: q[1] }; });
    var cum = [0], i;
    for (i = 1; i < n; i++) cum.push(cum[i - 1] + haversineM(T[i - 1], T[i]));
    var total = cum[n - 1], idx = null, names = null;
    if (wpts && wpts.length >= 2 && wpts.length <= maxPts) {
      var from = 0, ok = true, got = [];
      for (var k = 0; k < wpts.length && ok; k++) {
        var best = -1, bd = Infinity, last = k === wpts.length - 1;
        for (i = from; i < n; i++) {
          var d = haversineM(wpts[k], T[i]);
          if (last ? d <= bd : d < bd) { bd = d; best = i; }
        }
        if (best < 0 || bd > 150) ok = false; else { got.push(best); from = best; }
      }
      if (ok && got[0] <= n * 0.02 && got[got.length - 1] >= (n - 1) * 0.98) {
        idx = got; names = wpts.map(function (w) { return w.name || ''; });
      }
    }
    if (!idx) {
      var nv = Math.max(0, Math.min(autoVia, Math.floor(total / 4000)));
      idx = [0];
      for (var v = 1; v <= nv; v++) {
        var tg = total * v / (nv + 1), j = idx[idx.length - 1] + 1;
        while (j < n - 1 && cum[j] < tg) j++;
        if (j < n - 1 && j > idx[idx.length - 1]) idx.push(j);
      }
      idx.push(n - 1);
    }
    var pts = idx.map(function (ix, q) { var o = { lat: T[ix].lat, lng: T[ix].lng }; if (names && names[q]) o.name = names[q]; return o; });
    var segs = [];
    for (var m = 0; m < idx.length - 1; m++) {
      var a0 = idx[m], b0 = idx[m + 1];
      segs.push(b0 > a0
        ? { latlngs: track.slice(a0, b0 + 1).map(function (q) { return [q[0], q[1]]; }), km: (cum[b0] - cum[a0]) / 1000 }
        : { latlngs: [[T[a0].lat, T[a0].lng], [T[a0].lat, T[a0].lng]], km: 0 });
    }
    return { pts: pts, segs: segs, km: total / 1000, fromWpts: !!names };
  }

  var VALHALLA = 'https://valhalla1.openstreetmap.de';
  function line(a, b) { return { latlngs: [[a.lat, a.lng], [b.lat, b.lng]], km: haversineM(a, b) / 1000 }; }

  /** STELVIO(Valhalla 자전거) 한 구간. opts = costing_options.bicycle (shortest 포함 가능) */
  function valhallaSeg(a, b, opts, f) {
    var body = { locations: [{ lat: a.lat, lon: a.lng }, { lat: b.lat, lon: b.lng }], costing: 'bicycle', costing_options: { bicycle: opts || {} }, units: 'kilometers', directions_type: 'none' };
    return f(VALHALLA + '/route', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      var legs = (j && j.trip && j.trip.legs) || [];
      if (!legs.length) throw new Error('경로 없음');
      var ll = [];
      legs.forEach(function (l) { ll = ll.concat(decodePolyline6(l.shape || '')); });
      return { latlngs: ll, km: (j.trip.summary && j.trip.summary.length) || 0 };
    });
  }

  /**
   * 구간 하나 탐색. mode: 'kakao'|'kakaoShort'|'stelvio'|'line'
   * deps.fetch = fetch, deps.kakao = (from,to,'bike'|'short') => Promise<{latlngs,km}> (없으면 STELVIO 로 대체)
   * 결과 {latlngs, km, mode, fallback(카카오 → STELVIO 대체), failed(경로 없음 → 직선)}
   */
  function routeSeg(a, b, mode, opts, deps) {
    var f = deps.fetch;
    var done = function (r, fb) { return { latlngs: r.latlngs, km: r.km, mode: mode, fallback: !!fb, failed: false }; };
    var stelvio = function (fb) {
      return valhallaSeg(a, b, opts, f).then(function (r) { return done(r, fb); }, function () {
        var l = line(a, b);
        return { latlngs: l.latlngs, km: l.km, mode: mode, fallback: !!fb, failed: true };
      });
    };
    if (mode === 'line') return Promise.resolve(done(line(a, b), false));
    if (mode === 'kakao' || mode === 'kakaoShort') {
      if (typeof deps.kakao !== 'function') return stelvio(true);
      return Promise.resolve().then(function () { return deps.kakao(a, b, mode === 'kakao' ? 'bike' : 'short'); }).then(function (r) {
        if (!r || !r.latlngs || r.latlngs.length < 2) throw new Error('카카오 경로 없음');
        return done(r, false);
      }).catch(function () { return stelvio(true); });
    }
    return stelvio(false);
  }

  /** 동시 실행 n 개 제한 */
  function makeLimiter(n) {
    var active = 0, q = [];
    var next = function () {
      if (active >= n || !q.length) return;
      var it = q.shift();
      active++;
      Promise.resolve().then(it.fn).then(it.res, it.rej).then(function () { active--; next(); });
    };
    return function (fn) { return new Promise(function (res, rej) { q.push({ fn: fn, res: res, rej: rej }); next(); }); };
  }

  var api = {
    decodePolyline6: decodePolyline6, routeSeg: routeSeg, makeLimiter: makeLimiter, VALHALLA: VALHALLA,
    haversineM: haversineM, segKey: segKey, joinSegs: joinSegs, loopWaypoints: loopWaypoints, nextScale: nextScale,
    detourPoint: detourPoint, elevStats: elevStats, smoothElev: smoothElev, gpxPlan: gpxPlan, buildCourseGpx: buildCourseGpx, simplify: simplify, offsetKm: offsetKm
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.stelvioCourseCore = api;
})();
