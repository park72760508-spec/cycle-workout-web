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

  const g = C.buildCourseGpx('A&B', [[37, 127], [37.1, 127.1]], [10, 20], [{ lat: 37, lng: 127, name: '출발' }]);
  assert.ok(g.includes('A&amp;B'));
  assert.ok(g.includes('<ele>20</ele>'));
  assert.strictEqual((g.match(/<trkpt/g) || []).length, 2);
  assert.ok(g.includes('<wpt lat="37.000000" lon="127.000000"><name>출발</name></wpt>'));

  const many = Array.from({ length: 1000 }, (_, i) => [i, i]);
  const sp = C.simplify(many, 100);
  assert.ok(sp.length <= 100);
  assert.deepStrictEqual(sp[0], many[0]);
  assert.deepStrictEqual(sp[sp.length - 1], many[999]);

  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
