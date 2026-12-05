// node scripts/diag/garmin-power-check.cjs — Garmin 샘플 → 파워/NP/중복판정 자체 점검
const assert = require("assert");
const { encodePolyline, samplesToStreams, powerStats, toStravaShape, isSameRide, slimDetail } = require("../../functions/garmin")._test;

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

// 경로: Google 문서 예제값과 일치, activity.map.summary_polyline 로 전달, 좌표 없으면 null
assert.strictEqual(encodePolyline([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]), "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
const gps = toStravaShape(slimDetail({ ...item, samples: item.samples.map((x, i) => ({ ...x, latitudeInDegree: 37.5 + i * 1e-4, longitudeInDegree: 127 })) }));
assert.ok(gps.activity.map.summary_polyline.length > 10 && shaped.activity.map === null);
assert.ok(!("latitudeInDegree" in slimDetail(item).samples[0]));
assert.ok(isSameRide({ duration_sec: 3600, distance_km: 30 }, { duration_sec: 3650, distance_km: 30.4 }));
assert.ok(!isSameRide({ duration_sec: 3600, distance_km: 30 }, { duration_sec: 1800, distance_km: 30 }));
// 실내: 거리·시간이 달라도 시간대가 겹치면 같은 훈련, 같은 날이라도 겹치지 않으면 별개
const at = (h, sec, km) => ({ start_date_local: `2026-12-05T${h}:00:00Z`, duration_sec: sec, distance_km: km });
assert.ok(isSameRide(at("07", 3600, 0), at("07", 3000, 28)));
assert.ok(!isSameRide(at("07", 3600, 30), at("19", 3600, 30)));
// 웹훅 → 수신함 → 저장 호출까지 (가짜 Firestore)
(async () => {
  await effortsPromise;
  process.env.GARMIN_CLIENT_ID = "cid";
  const garmin = require("../../functions/garmin");
  const inbox = [];
  const views = [];
  const db = { collection: (n) => ({
    add: async (d) => inbox.push(d),
    doc: () => ({ get: async () => ({ data: () => ({}) }), collection: () => ({ doc: (id) => ({ set: async (d) => views.push({ id, ...d }) }) }) }),
    where: () => { const q = { get: async () => ({ empty: false, docs: [{ id: "uid1", data: () => ({}) }] }), limit: () => q }; return q; },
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
    processStravaActivity: async (_db, _o, id, opt) => {
      if (opt.viewOnly) return { logDoc: { activity_id: id, date: "2025-12-04", earned_points: 9 } };
      saved.push([id, opt.userId, opt.prefetched.activity.average_watts]); return {};
    },
  });
  assert.deepStrictEqual(saved, [["garmin-7", "uid1", 200]]);
  assert.ok(deleted);
  // Garmin 해지 통지: 새 활동 차단 → Garmin 기록만 삭제 → 토큰 삭제. 다시 연결했으면 삭제 안 함
  const calls = [];
  let token = { garminUserId: "g1" };
  const tokenRef = { get: async () => ({ exists: !!token, data: () => token }), update: async (v) => Object.assign(token, v), delete: async () => { token = null; calls.push("token"); } };
  const empty = { size: 0, docs: [] };
  const q = { where: () => q, get: async () => empty };
  assert.deepStrictEqual([views.length, views[0].id, views[0].run, JSON.parse(views[0].json).earned_points], [1, "garmin-7", false, 0]);
  const db2 = { collection: (n) => ({
    add: async (d) => inbox.push(d),
    where: () => ({ get: async () => ({ docs: [{ id: "uid1", ref: tokenRef }] }) }),
    doc: () => (n === "garminTokens" ? tokenRef : { collection: (c) => ({ get: async () => ({ docs: c === "garminViews" ? [{ ref: { delete: async () => calls.push("garminViews/garmin-7") } }] : [] }), where: q.where, doc: (d) => ({ delete: async () => calls.push(c + "/" + d) }) }) }),
  }) };
  const admin2 = { firestore: Object.assign(() => db2, { FieldPath: { documentId: () => "__name__" } }) };
  inbox.length = 0;
  await garmin.handleWebhook({ method: "POST", get: () => "cid", headers: {}, body: { deregistrations: [{ userId: "g1" }] } }, res, { admin: admin2 });
  assert.ok(token.deregistered && inbox.length === 1 && inbox[0].uid === "uid1");
  const sds = {
    resolveSupabaseUserIdForFirebaseUid: async () => "ru",
    getSupabaseAdminClient: () => ({ from: (t) => { const c = { delete: () => c, eq: () => c, like: (_k, v) => { calls.push(t + ":" + v); return c; }, select: async (col) => ({ data: [{ [col]: "2026-12-05" }] }) }; return c; } }),
    syncRankingDayBucketsToSupabaseForUser: async () => calls.push("sync"),
  };
  const run = () => garmin.processInboxDoc({ data: () => inbox[0], ref: { delete: async () => {} } }, { admin: admin2, supabaseDualWriteServer: sds });
  await run();
  assert.deepStrictEqual(calls, ["rides:garmin-%", "activities:garmin-%", "garminViews/garmin-7", "daily_route_profiles/2026-12-05", "sync", "token"]);
  token = { garminUserId: "g1" }; calls.length = 0;
  await run();
  assert.deepStrictEqual(calls, []);
  // 로그인 CSRF: 시작한 계정만 확정 가능, 시도 후에는 state 폐기
  const docs = {};
  const db3 = {
    collection: (n) => ({
      doc: (id) => ({ id, key: n + "/" + id, set: async (d) => { docs[n + "/" + id] = d; } }),
      where: () => ({ get: async () => ({ docs: [] }) }),
    }),
    runTransaction: async (fn) => fn({ get: async (r) => { const v = docs[r.key]; return { exists: !!v, data: () => v }; }, delete: (r) => delete docs[r.key] }),
  };
  const state = "s".repeat(32);
  const confirm = async (uid) => {
    let out;
    const r = { status: (c) => ({ json: (j) => (out = [c, j]) }), json: (j) => (out = [200, j]) };
    await garmin.handleConnect({ method: "POST", body: { action: "confirm", state } }, r, { admin: { firestore: () => db3 }, verifyAuth: async () => ({ uid }), setCors: () => {} });
    return out[0];
  };
  const seed = () => (docs["garminOAuthStates/" + state] = { uid: "attacker", createdAt: Date.now(), result: { garminUserId: "g9", accessToken: "a" } });
  seed();
  assert.strictEqual(await confirm("victim"), 403);
  assert.ok(!docs["garminTokens/victim"] && !docs["garminTokens/attacker"]);
  assert.strictEqual(await confirm("attacker"), 400);
  seed();
  assert.strictEqual(await confirm("attacker"), 200);
  assert.ok(docs["garminTokens/attacker"]);
  // AI 차단: 가민 기록이 있으면 allowed=false, 클라이언트는 AI 전송만 막는다
  const ask = async (rows, caller, subject, grade) => {
    let out;
    const sds2 = {
      resolveSupabaseUserIdForFirebaseUid: async (u) => u,
      getSupabaseAdminClient: () => ({ from: () => { let who; const c = { select: () => c, eq: (_k, v) => { who = v; return c; }, like: () => c, limit: async () => ({ data: rows.includes(who) ? [{}] : [] }) }; return c; } }),
    };
    await garmin.handleConnect({ method: "POST", body: { action: "aiAllowed", subject } }, { json: (j) => (out = j) },
      { admin: { firestore: () => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ grade }) }) }) }) }) }, verifyAuth: async () => ({ uid: caller }), setCors: () => {}, supabaseDualWriteServer: sds2 });
    return out.allowed;
  };
  assert.strictEqual(await ask([], "member1", "", "2"), true);
  assert.strictEqual(await ask(["member1"], "member1", "", "2"), false);
  assert.strictEqual(await ask(["member2"], "admin01", "member2", "1"), false);
  assert.strictEqual(await ask(["member2"], "member1", "member2", "2"), true);

  const vm = require("vm");
  const sent = [];
  let reply = { success: true, allowed: false };
  const w = { location: { search: "" }, document: { addEventListener() {} }, Response, authV9: { currentUser: { getIdToken: async () => "t" } },
    fetch: async (url) => { if (String(url).includes("garminConnect")) { if (!reply) throw new Error("net"); return { ok: true, json: async () => reply }; } sent.push(String(url)); return { status: 200 }; } };
  vm.runInNewContext(require("fs").readFileSync(require.resolve("../../assets/js/garminConnect.js"), "utf8"), { window: w, document: w.document, URLSearchParams });
  const gem = "https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?key=k";
  const claude = "https://api.anthropic.com/v1/messages";
  for (const u of [gem, gem.replace(":generateContent?", ":streamGenerateContent?alt=sse&"), claude]) assert.strictEqual((await w.fetch(u, {})).status, 403);
  assert.strictEqual(sent.length, 0);
  await w.fetch("https://generativelanguage.googleapis.com/v1/models?key=k");
  reply = null;
  assert.strictEqual((await w.fetch(claude, {})).status, 403);
  reply = { success: true, allowed: true };
  assert.strictEqual((await w.fetch(claude, {})).status, 200);
  assert.strictEqual(sent.length, 2);
  // 일지 출처 탭: STRAVA / Garmin(사본 포함, 중복 제거) / STELVIO 분류
  const win = { fetch: async () => {}, location: { search: "" }, document: { addEventListener: () => {} }, addEventListener: () => {}, URLSearchParams };
  new Function("window", "URLSearchParams", require("fs").readFileSync(__dirname + "/../../assets/js/garminConnect.js", "utf8"))(win, URLSearchParams);
  const day = [{ activity_id: "1", source: "strava" }, { activity_id: "garmin-2", source: "strava" }];
  day._companionStelvioLogs = [{ activity_id: "s1", source: "stelvio" }];
  const view = (id, run, date) => ({ run, log: { activity_id: id, date } });
  const g = win.groupLogsBySource(day, [view("garmin-2", false, "d"), view("garmin-3", false, "d"), view("garmin-4", true, "d"), view("garmin-5", false, "x")], "d", false);
  assert.deepStrictEqual([g.strava, g.garmin, g.stelvio].map((a) => a.map((l) => l.activity_id)), [["1"], ["garmin-2", "garmin-3"], ["s1"]]);
  assert.deepStrictEqual([[], [{ distance_km: 12.34 }, { distance_km: 20 }], [{ distance_km: 0, duration_sec: 3720 }]].map(win.sourceTotalLabel), ["기록 없음", "32.3 km", "62분"]);
  console.log("OK");
})().catch((e) => { console.error(e); process.exit(1); });
