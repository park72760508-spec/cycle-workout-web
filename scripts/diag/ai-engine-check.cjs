// stelvioAiEngine.js 자체 점검: node scripts/diag/ai-engine-check.cjs
const assert = require('assert');
const fs = require('fs');
const store = {};
let key = '';
let sent = null;
const w = {
  dispatchEvent() {}, addEventListener() {},
  __claudeReco: {
    getKey: () => key,
    callClaude: async (k, body) => {
      sent = body;
      return { stop_reason: 'end_turn', content: [{ type: 'thinking' }, { type: 'text', text: JSON.stringify({ training_status: 'x', coach_comment: 'c', sections: [], actions: [], recommended_workout: 'Endurance (Z2)' }) }] };
    }
  },
  isGarminLog: (l) => l.id === 'garmin-1',
  getUserTrainingLogs: async () => [{ id: 'garmin-1', date: '2000-01-01', secret: 'GARMIN' }]
};
global.CustomEvent = class {};
global.localStorage = { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } };
new Function('window', fs.readFileSync(__dirname + '/../../assets/js/stelvioAiEngine.js', 'utf8'))(w);

(async () => {
  const ai = w.stelvioAI;
  ai.set('claude');
  assert.strictEqual(ai.get(), 'gemini', '키가 없으면 Gemini');
  key = 'sk-ant-test';
  assert.strictEqual(ai.get(), 'claude');

  assert.deepStrictEqual(ai.autoOptions(88, 'GranFondo', {}, '2026-12-06'), { cond: '최상', goal: 'granfondo', time: 90, date: '' });
  assert.deepStrictEqual(ai.autoOptions(52, 'PRO', { goal: 'diet', time: 60, date: '2026-01-01' }, '2026-12-06'), { cond: '나쁨', goal: 'diet', time: 60, date: '' });
  assert.strictEqual(ai.autoOptions(undefined, 'x', {}, '2026-12-06').cond, '보통');

  const now = new Date('2026-12-06T12:00:00').getTime();
  const wk = ai.weeklyTotals([
    { date: '2026-12-06', duration_sec: 3600, tss: 50, np: 200, avg_hr: 140 },
    { date: '2026-11-29', duration_sec: 1800, tss: 20 },
    { date: '2026-08-01', duration_sec: 1800, tss: 99 }
  ], now);
  assert.deepStrictEqual([wk[0].tss, wk[0].np_w, wk[0].hr, wk[1].tss], [50, 200, 140, 20]);
  assert.strictEqual(wk.reduce((n, x) => n + x.sessions, 0), 2, '12주 밖 제외');

  const r = await ai.coach({
    sportCategory: 'cycle', conditionScore: 80, calculatedVO2Max: 50,
    userProfile: { id: 'u', name: '홍길동', contact: '010-0000-0000', ftp: 200, weight: 70 },
    workoutDecision: { category: 'endurance', reason: 'r', allowedWorkouts: ['Endurance (Z2)'] }
  }, []);
  assert.strictEqual(r.analysis_engine, 'claude');
  assert.strictEqual(r.condition_score, 80);
  assert.strictEqual(sent.model, 'claude-opus-5-5');
  assert.ok(!/홍길동|010-0000|GARMIN/.test(sent.messages[0].content), '이름·연락처·Garmin 은 보내지 않음');
  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
