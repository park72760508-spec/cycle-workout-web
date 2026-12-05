// 자유 훈련 그래프 데이터 점검: node scripts/diag/free-ride-check.cjs
const assert = require('assert');
global.window = {};
require('../../assets/js/freeRide.js');
const f = window.stelvioFreeRide;
assert.strictEqual(f.axisMax(0), 3600);
assert.strictEqual(f.axisMax(3599), 3600);
assert.strictEqual(f.axisMax(5400), 5400);
assert.deepStrictEqual(f.series([100, 200, 300, 500], 2), [[0, 150], [2, 400]]);
const gap = []; gap[0] = 1; gap[100] = 2;
assert.deepStrictEqual(f.series(gap, 1), [[0, 1], null, [100, 2]]);
assert.strictEqual(f.draw('mobileIndividualSegmentGraph'), false); // 워크아웃 모드에는 관여하지 않음
console.log('OK');
