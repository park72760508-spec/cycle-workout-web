// node scripts/diag/pending-training-check.cjs — 미전송 큐 재전송·undefined 제거 자체 점검 (네트워크 없음)
const assert = require('assert'), fs = require('fs'), path = require('path');
// 1) undefined 필드 제거 (Firestore 는 undefined 를 거부한다)
const src = fs.readFileSync(path.join(__dirname, '../../assets/js/trainingResultService.js'), 'utf8');
const m = src.match(/function stripUndefined\(v\) \{[\s\S]*?\n\}\n/);
assert(m, 'stripUndefined 없음');
const stripUndefined = eval('(' + m[0].replace('function stripUndefined', 'function') + ')');
const segs = [{ segment_type: 'interval', ramp: 'none', ramp_to_value: undefined }, { a: [1, undefined] }];
const out = stripUndefined({ title: 'x', workout_segments: segs, d: new Date(0), n: null });
assert.deepStrictEqual(out.workout_segments, [{ segment_type: 'interval', ramp: 'none' }, { a: [1, null] }]);
assert(out.d instanceof Date && out.n === null);
assert(!JSON.stringify(Object.keys(out.workout_segments[0])).includes('ramp_to_value'));

// 2) 재전송 큐
const store = {};
global.window = global;
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
global.navigator = { onLine: true };
global.document = { getElementById: () => null, createElement: () => ({ style: {}, setAttribute() {}, querySelector: () => ({ addEventListener() {}, textContent: '' }), addEventListener() {} }), body: { appendChild() {} }, addEventListener() {}, hidden: false, querySelectorAll: () => [] };
global.addEventListener = () => {};
const realSetTimeout = setTimeout; global.setTimeout = (f, ms) => 0; global.clearTimeout = () => {};
global.currentUser = { id: 'u1' };
const calls = [];
let mode = 'dataError';
global.saveTrainingSession = async (uid, td) => {
  calls.push(td);
  if (mode === 'dataError' && td.segments) throw new Error('Unsupported field value: undefined');
  if (mode === 'down') throw new Error('unavailable');
  return { success: true };
};
require('../../assets/js/trainingPendingQueue.js');
(async () => {
  const queuedAt = new Date(2026, 11, 6, 21, 0).getTime();
  window.stelvioQueuePendingTraining({ userId: 'u1', queuedAt, trainingData: { save_key: 'k1', segments: [{}], duration: 60 } });
  assert.strictEqual(await window.stelvioRetryPendingTraining(), 'failed');     // 1회차 실패
  assert.strictEqual(await window.stelvioRetryPendingTraining(), 'failed');     // 2회차 실패
  const q = JSON.parse(store.stelvio_pending_training);
  assert.strictEqual(q[0].attempts, 2); assert(/Unsupported/.test(q[0].lastError));
  assert.strictEqual(await window.stelvioRetryPendingTraining(), 'done');       // 3회차: 구간 정의 제외하고 저장
  assert.strictEqual(calls[calls.length - 1].segments, undefined);
  assert.strictEqual(calls[calls.length - 1].training_date, '2026-12-06');      // 훈련한 날짜 유지
  assert.deepStrictEqual(JSON.parse(store.stelvio_pending_training), []);
  assert.strictEqual(await window.stelvioRetryPendingTraining(), 'empty');

  // 네트워크/서버 장애: 구간 정의는 빼지 않고 계속 재시도
  mode = 'down'; calls.length = 0;
  window.stelvioQueuePendingTraining({ userId: 'u1', queuedAt, trainingData: { save_key: 'k2', segments: [{}] } });
  for (let i = 0; i < 4; i++) await window.stelvioRetryPendingTraining();
  assert(calls.every((t) => t.segments), '서버 장애는 degraded 저장 안 함');
  mode = 'ok'; assert.strictEqual(await window.stelvioRetryPendingTraining(), 'done');
  // 다른 계정 기록은 건드리지 않는다
  window.stelvioQueuePendingTraining({ userId: 'other', queuedAt, trainingData: { save_key: 'k3' } });
  assert.strictEqual(await window.stelvioRetryPendingTraining(), 'wait');
  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
