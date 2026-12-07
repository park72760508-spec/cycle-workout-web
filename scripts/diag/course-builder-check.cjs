// node scripts/diag/course-builder-check.cjs — 코스맵 그리기 계산 코어 자체 점검 (네트워크 사용 안 함)
const assert = require('assert');
const C = require('../../assets/js/courseBuilderCore.js');

(async () => {
  const s = { lat: 37.5, lng: 127 };
  assert.strictEqual(C.haversineM(s, s), 0);
  const d = C.haversineM({ lat: 37.5663, lng: 126.9779 }, { lat: 37.4979, lng: 127.0276 }) / 1000; // 시청 → 강남역
  assert.ok(Math.abs(d - 8.9) < 0.5, 'haversine ' + d);

  const a = { lat: 37.1, lng: 127.1 }, b = { lat: 37.2, lng: 127.2 };
  assert.strictEqual(C.segKey(a, b, 'kakao', { use_roads: 0.1 }), C.segKey(a, b, 'kakao', { use_roads: 0.9 }));
  assert.notStrictEqual(C.segKey(a, b, 'stelvio', { use_roads: 0.1 }), C.segKey(a, b, 'stelvio', { use_roads: 0.9 }));

  const j = C.joinSegs([{ latlngs: [[0, 0], [0, 1]], km: 1 }, null, { latlngs: [[0, 1], [0, 2]], km: 1 }]);
  assert.strictEqual(j.latlngs.length, 3);
  assert.strictEqual(j.km, 2);
  // 같은 점 두 번(0km 구간)도 깨지지 않음
  const z = C.joinSegs([{ latlngs: [[1, 1], [1, 1]], km: 0 }]);
  assert.strictEqual(z.km, 0);

  const w = C.loopWaypoints(s, 30, 0, 1);
  assert.strictEqual(w.length, 3);
  w.forEach((p) => { const k = C.haversineM(s, p) / 1000; assert.ok(k > 0.5 && k < 12, 'loop pt ' + k); });
  assert.notDeepStrictEqual(w[0], w[1]);

  assert.ok(Math.abs(C.nextScale(1, 30, 40) - 0.75) < 1e-9);
  assert.strictEqual(C.nextScale(1, 30, 1), 3);
  assert.strictEqual(C.nextScale(1, 30, 0), 3);

  const det = C.detourPoint(a, b, 2);
  const mid = { lat: 37.15, lng: 127.15 };
  assert.ok(Math.abs(C.haversineM(mid, det) / 1000 - 2) < 0.05, 'detour');

  const e = C.elevStats([10, 11, 10, 11, 30, 20]);
  assert.strictEqual(e.gain, 20);
  assert.strictEqual(e.loss, 10);

  // 평지 잡음(±8m 불규칙)은 상승 고도로 거의 안 잡히고, 실제 오르막(0→50m)은 남는다
  const nd = Array.from({ length: 101 }, (_, i) => i * 20), nh = nd.map((_, i) => 10 + ((i * 37) % 17) - 8);
  assert.ok(C.elevStats(nh).gain > 100, 'raw noise inflates ' + C.elevStats(nh).gain);
  const sm = C.smoothElev(nd, nh, 100);
  assert.ok(C.elevStats(sm.h).gain <= C.elevStats(nh).gain * 0.2, 'smoothed noise ' + C.elevStats(sm.h).gain + ' vs raw ' + C.elevStats(nh).gain);
  const up = C.smoothElev(nd, nd.map((x) => x / 40), 100);
  assert.ok(Math.abs(C.elevStats(up.h).gain - 50) <= 5, 'climb kept (끝점 중앙값·3m 문턱으로 몇 m 덜 잡힘) ' + C.elevStats(up.h).gain);
  assert.deepStrictEqual(C.smoothElev([0, 10], [5, 6]).h, [5, 6]);

  const g = C.buildCourseGpx('A&B', [[37, 127], [37.1, 127.1]], [10, 20], [{ lat: 37, lng: 127, name: '출발' }]);
  assert.ok(g.includes('A&amp;B'));
  assert.ok(g.includes('<ele>20</ele>'));
  assert.strictEqual((g.match(/<trkpt/g) || []).length, 2);
  assert.ok(g.includes('<wpt lat="37.000000" lon="127.000000"><name>출발</name></wpt>'));

  const g2 = C.buildCourseGpx('T', [[37, 127], [37.1, 127.1]], null, [{ lat: 37, lng: 127, name: 'A', desc: '출발지' }], '출발지 → 경유지1 → 도착지');
  assert.strictEqual((g2.match(/<desc>출발지 → 경유지1 → 도착지<\/desc>/g) || []).length, 2, 'metadata + trk desc');
  assert.ok(g2.includes('<name>A</name><desc>출발지</desc></wpt>'));
  assert.ok(!C.buildCourseGpx('T', [[1, 1]], null, [], '').includes('<desc>'));

  // GPX 가져오기: 트랙만 있으면 4km 마다 경유지, 웨이포인트가 트랙 위에 있으면 그대로, 구간 모양은 원본 그대로
  const trk = Array.from({ length: 101 }, (_, i) => [37 + i * 0.001, 127]);
  const pl = C.gpxPlan(trk, [], 20, 52);
  assert.strictEqual(pl.fromWpts, false);
  assert.ok(pl.pts.length >= 3 && pl.pts.length <= 5, 'auto vias ' + pl.pts.length);
  assert.deepStrictEqual(pl.pts[0], { lat: 37, lng: 127 });
  assert.strictEqual(pl.segs.length, pl.pts.length - 1);
  assert.strictEqual(pl.segs.reduce((q, x) => q + x.latlngs.length, 0) - (pl.segs.length - 1), 101, 'all vertices kept');
  assert.ok(Math.abs(pl.segs.reduce((q, x) => q + x.km, 0) - pl.km) < 1e-6);
  const w3 = [{ lat: 37, lng: 127, name: '시작' }, { lat: 37.05, lng: 127.00002, name: '중간' }, { lat: 37.1, lng: 127, name: '끝' }];
  const pw = C.gpxPlan(trk, w3, 20, 52);
  assert.strictEqual(pw.fromWpts, true); assert.strictEqual(pw.pts.length, 3); assert.strictEqual(pw.pts[1].name, '중간');
  assert.strictEqual(pw.segs[0].latlngs.length, 51);
  // 트랙에서 먼 웨이포인트(>150m)는 무시하고 자동 경유지
  assert.strictEqual(C.gpxPlan(trk, [{ lat: 37, lng: 127 }, { lat: 37.05, lng: 127.05 }, { lat: 37.1, lng: 127 }], 20, 52).fromWpts, false);
  // 루프(출발=도착)의 도착 웨이포인트는 트랙 끝으로 붙는다
  const loop = trk.concat(trk.slice(0, -1).reverse());
  const pj = C.gpxPlan(loop, [{ lat: 37, lng: 127 }, { lat: 37.1, lng: 127 }, { lat: 37, lng: 127 }], 20, 52);
  assert.strictEqual(pj.fromWpts, true); assert.strictEqual(pj.segs[1].latlngs.length, 101);
  assert.strictEqual(C.gpxPlan([[1, 1]], [], 20, 52), null);

  const many = Array.from({ length: 1000 }, (_, i) => [i, i]);
  const sp = C.simplify(many, 100);
  assert.ok(sp.length <= 100);
  assert.deepStrictEqual(sp[0], many[0]);
  assert.deepStrictEqual(sp[sp.length - 1], many[999]);

  // ---- 구간 탐색(가짜 fetch·kakao) ----
  const enc = (pts) => { // polyline6 인코딩(테스트용)
    let out = '', pl = 0, pg = 0;
    const one = (v) => { v = v < 0 ? ~(v << 1) : v << 1; let s2 = ''; while (v >= 0x20) { s2 += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s2 + String.fromCharCode(v + 63); };
    pts.forEach(([la, lo]) => { const L = Math.round(la * 1e6), G = Math.round(lo * 1e6); out += one(L - pl) + one(G - pg); pl = L; pg = G; });
    return out;
  };
  assert.deepStrictEqual(C.decodePolyline6(enc([[37.1, 127.1], [37.2, 127.25]])), [[37.1, 127.1], [37.2, 127.25]]);
  const okFetch = async () => ({ ok: true, json: async () => ({ trip: { legs: [{ shape: enc([[37.1, 127.1], [37.15, 127.15], [37.2, 127.2]]) }], summary: { length: 15.2 } } }) });
  const kOk = async () => ({ latlngs: [[37.1, 127.1], [37.2, 127.2]], km: 14 });
  const kBad = async () => { throw new Error('quota'); };
  let r = await C.routeSeg(a, b, 'kakao', null, { fetch: okFetch, kakao: kOk });
  assert.strictEqual(r.mode, 'kakao'); assert.strictEqual(r.fallback, false); assert.strictEqual(r.km, 14);
  r = await C.routeSeg(a, b, 'kakaoShort', null, { fetch: okFetch, kakao: kBad });
  assert.strictEqual(r.fallback, true); assert.strictEqual(r.km, 15.2); assert.strictEqual(r.latlngs.length, 3);
  r = await C.routeSeg(a, b, 'stelvio', { use_roads: 0.1 }, { fetch: async () => ({ ok: false, status: 400, json: async () => ({}) }), kakao: kOk });
  assert.strictEqual(r.failed, true); assert.strictEqual(r.latlngs.length, 2);
  r = await C.routeSeg(a, b, 'line', null, { fetch: okFetch, kakao: kOk });
  assert.strictEqual(r.latlngs.length, 2); assert.ok(Math.abs(r.km - C.haversineM(a, b) / 1000) < 1e-9);
  // 로그인 안 됨 등 kakao 없음 → STELVIO 대체
  r = await C.routeSeg(a, b, 'kakao', null, { fetch: okFetch, kakao: null });
  assert.strictEqual(r.fallback, true);

  const lim = C.makeLimiter(3);
  let run = 0, peak = 0;
  await Promise.all(Array.from({ length: 10 }, () => lim(async () => { run++; peak = Math.max(peak, run); await new Promise((q) => setTimeout(q, 5)); run--; })));
  assert.strictEqual(peak, 3);

  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
