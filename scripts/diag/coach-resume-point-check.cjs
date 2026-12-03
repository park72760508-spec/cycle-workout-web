// node scripts/diag/coach-resume-point-check.cjs — Coach 재접속 인계 위치 계산 점검
const assert = require('assert');
const src = require('fs').readFileSync(__dirname + '/../../assets/js/bluetoothCoachDashboard.js', 'utf8');
const f = eval('(' + src.match(/function bluetoothCoachResumePoint[\s\S]*?\n}\n/)[0] + ')');
const segs = [{ duration_sec: 60 }, { duration_sec: 30 }, { duration_sec: 60 }];
const st = { state: 'running', segmentIndex: 0, segmentElapsedSec: 55, elapsedTime: 55, controllerAt: 1000000 };
assert.deepStrictEqual(f(st, segs, 1000000 + 10000), { segmentIndex: 1, segmentElapsed: 5, elapsed: 65 });
assert.deepStrictEqual(f({ ...st, state: 'paused' }, segs, 1000000 + 10000), { segmentIndex: 0, segmentElapsed: 55, elapsed: 55 });
assert.deepStrictEqual(f(st, segs, 1000000 + 3600000), { segmentIndex: 0, segmentElapsed: 55, elapsed: 55 });
assert.deepStrictEqual(f(st, segs, 1000000 + 300000), { segmentIndex: 2, segmentElapsed: 60, elapsed: 355 });
console.log('ok');
