// node scripts/diag/ai-tab-cache-check.cjs — 기본/심층 결과가 따로 저장·표시되는지 점검
const assert = require('assert');
const mem = () => { const o = {}; return new Proxy(o, { get: (t, k) => k === 'getItem' ? (x) => (x in t ? t[x] : null) : k === 'setItem' ? (x, v) => { t[x] = String(v); } : k === 'removeItem' ? (x) => { delete t[x]; } : k === 'key' ? (i) => Object.keys(t)[i] : k === 'length' ? Object.keys(t).length : t[k] }); };
let engine = 'gemini';
global.window = global;
global.localStorage = mem();
global.sessionStorage = mem();
global.setTimeout = () => 0;
require('../../assets/js/stelvioAiEngine.js');
const { pickShown, engineOf } = window.stelvioAI;
window.stelvioAI.get = () => engine;
require('../../assets/js/dashboard/dashboardAICache.js');
require('../../assets/js/runDashboard/runDashboardAICache.js');
const basic = { condition_score: 60, coach_comment: 'g', engine_tab: 'gemini', recommended_workout: 'Easy Run (Z2)' };
const deep = Object.assign({}, basic, { coach_comment: 'c', engine_tab: 'claude' });
for (const kind of ['Cycle', 'Run']) {
  const get = window['get' + kind + 'DashboardCoachCache'], set = window['set' + kind + 'DashboardCoachCache'];
  set('u', 'd', 's', basic);
  engine = 'claude'; assert.strictEqual(get('u', 'd', 's'), null, kind + ': 심층 결과 없음');
  set('u', 'd', 's', deep);
  assert.strictEqual(get('u', 'd', 's').coach_comment, 'c');
  engine = 'gemini'; assert.strictEqual(get('u', 'd', 's').coach_comment, 'g', kind + ': 기본 결과 유지');
}
engine = 'claude'; assert.strictEqual(window.getRunDashboardCoachDailyCache('u', 'd').coach_comment, 'c');
engine = 'gemini'; assert.strictEqual(window.getRunDashboardCoachDailyCache('u', 'd').coach_comment, 'g');
assert.strictEqual(engineOf({ analysis_engine: 'claude' }), 'claude');
assert.strictEqual(pickShown(basic, null, 'claude'), null);
assert.strictEqual(pickShown(basic, deep, 'claude'), deep);
const failed = { engine_tab: 'claude', error_reason: 'x' };
assert.strictEqual(pickShown(failed, deep, 'claude'), failed);
assert.strictEqual(pickShown(failed, basic, 'gemini'), basic);
console.log('OK');
