// node scripts/diag/garmin-power-check.cjs — Garmin 샘플 → 파워/NP/중복판정 자체 점검
const assert = require("assert");
const { samplesToStreams, powerStats, toStravaShape, isSameRide, slimDetail } = require("../../functions/garmin")._test;

const s = (t, w) => ({ startTimeInSeconds: t, ...(w == null ? {} : { powerInWatts: w }), heartRate: 140 });
// 스마트 기록(5초 간격)은 값 유지, 30초 넘는 공백은 일시정지, 파워 누락은 0
const st = samplesToStreams([s(0, 100), s(5, 200), s(100, null), s(101, 300)]);
assert.deepStrictEqual(st.watts, [100, 100, 100, 100, 100, 200, 0, 300]);
assert.strictEqual(st.time.length, st.heartrate.length);
assert.strictEqual(samplesToStreams([{ startTimeInSeconds: 0, heartRate: 100 }]).watts, null);

const flat = powerStats(Array(600).fill(200));
assert.deepStrictEqual(flat, { avg: 200, np: 200, kj: 120, max: 200 });
const surge = powerStats([].concat(...Array(10).fill([...Array(60).fill(300), ...Array(60).fill(100)])));
assert.ok(surge.avg === 200 && surge.np > 220);

const item = { activityId: 7, summary: { activityType: "ROAD_BIKING", startTimeInSeconds: 1764806400, startTimeOffsetInSeconds: 32400, durationInSeconds: 600, distanceInMeters: 5000, deviceName: "edge840" }, samples: Array.from({ length: 600 }, (_, i) => s(i, 200)) };
const shaped = toStravaShape(slimDetail(item));
assert.strictEqual(shaped.activity.id, "garmin-7");
assert.strictEqual(shaped.activity.weighted_average_watts, 200);
assert.ok(shaped.activity.name.endsWith("Garmin edge840"));
assert.strictEqual(toStravaShape({ ...item, summary: { ...item.summary, activityType: "SWIMMING" } }), null);
// 러닝: Strava 형식(케이던스 한 발, 1km 구간)과 구간 기록 계산까지
const runItem = { activityId: 9, summary: { activityType: "TRAIL_RUNNING", startTimeInSeconds: 1764806400, durationInSeconds: 750, distanceInMeters: 2500, averageRunCadenceInStepsPerMinute: 170 },
  samples: Array.from({ length: 751 }, (_, i) => ({ startTimeInSeconds: i, totalDistanceInMeters: i * (10 / 3), heartRate: 150, stepsPerMinute: 170 })) };
const rs = toStravaShape(slimDetail(runItem));
assert.ok(rs.run && rs.activity.type === "Run" && rs.activity.sport_type === "TrailRun" && rs.activity.average_cadence === 85);
assert.deepStrictEqual(rs.activity.splits_metric.map((x) => x.distance), [1000, 1000, 500]);
assert.strictEqual(rs.activity.splits_metric[0].elapsed_time, 300);
const efforts = require("../../functions/calculateAndSaveRunEfforts");
const effortsPromise = efforts.computeRunEffortsFromActivity(rs.activity, "").then((e) => {
  assert.ok(Math.abs(e.speed_1k - 10 / 3) < 0.01 && e.cadence_1k === 85 && e.speed_3k === null);
});

assert.ok(isSameRide({ duration_sec: 3600, distance_km: 30 }, { duration_sec: 3650, distance_km: 30.4 }));
assert.ok(!isSameRide({ duration_sec: 3600, distance_km: 30 }, { duration_sec: 1800, distance_km: 30 }));
// 웹훅 → 수신함 → 저장 호출까지 (가짜 Firestore)
(async () => {
  await effortsPromise;
  process.env.GARMIN_CLIENT_ID = "cid";
  const garmin = require("../../functions/garmin");
  const inbox = [];
  const db = { collection: (n) => ({
    add: async (d) => inbox.push(d),
    doc: () => ({ get: async () => ({ data: () => ({}) }) }),
    where: () => { const q = { get: async () => ({ empty: false, docs: [{ id: "uid1" }] }), limit: () => q }; return q; },
  }) };
  const admin = { firestore: () => db };
  let status;
  const res = { status: (c) => { status = c; return { send: () => {} }; } };
  const req = (hdr) => ({ method: "POST", get: () => hdr, headers: {}, body: { activityDetails: [{ ...item, userId: "g1" }] } });
  await garmin.handleWebhook(req("wrong"), res, { admin });
  assert.ok(status === 401 && inbox.length === 0);
  await garmin.handleWebhook(req("cid"), res, { admin });
  assert.ok(status === 200 && inbox.length === 1);
  const saved = [];
  let deleted = false;
  await garmin.processInboxDoc({ data: () => inbox[0], ref: { delete: async () => { deleted = true; } } }, {
    admin,
    supabaseDualWriteServer: { resolveSupabaseUserIdForFirebaseUid: async () => null },
    processStravaActivity: async (_db, _o, id, opt) => { saved.push([id, opt.userId, opt.prefetched.activity.average_watts]); return {}; },
  });
  assert.deepStrictEqual(saved, [["garmin-7", "uid1", 200]]);
  assert.ok(deleted);
  console.log("OK");
})().catch((e) => { console.error(e); process.exit(1); });
