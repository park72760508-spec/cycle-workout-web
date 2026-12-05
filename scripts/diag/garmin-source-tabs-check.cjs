// Garmin 탭 점검: node scripts/diag/garmin-source-tabs-check.cjs
const assert = require('assert');
global.window = { document: { addEventListener() {} }, location: { search: '' }, addEventListener() {} };
require('../../assets/js/garminConnect.js');
const w = global.window;
const t = '실내 자전거 타기 · Garmin Garmin Edge 530';
assert.strictEqual(w.stripGarminDevice(t), '실내 자전거 타기');
assert.strictEqual(w.stripGarminDevice('라이딩 · Garmin'), '라이딩');
assert.strictEqual(w.stripGarminDevice('아침 라이딩'), '아침 라이딩');
assert.strictEqual(w.garminAttribution({ activity_id: 'garmin-1', title: t }), 'Garmin Edge 530');
const logs = [{ source: 'strava', activity_id: 'garmin-1', date: 'd' }];
logs._companionStelvioLogs = [{ activity_type: 'stelvio', workout_id: '7' }];
const g = w.groupLogsBySource(logs, [], 'd', false);
assert.strictEqual(g.garmin.length, 1);
assert.strictEqual(g.garmin._companionStelvioLogs[0].workout_id, '7');
assert.strictEqual(w.groupLogsBySource([{ source: 'strava', activity_id: '9' }], [], 'd', false).garmin._companionStelvioLogs, undefined);
console.log('OK');
