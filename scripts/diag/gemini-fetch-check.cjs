// node scripts/diag/gemini-fetch-check.cjs — stelvioGeminiFetch 자체 점검 (네트워크 사용 안 함)
const assert = require('assert');
const calls = [];
let reply;
let listed = null; // null = 모델 목록 조회 실패
let listCalls = 0;
const store = {};
globalThis.localStorage = { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } };
globalThis.fetch = async (url, opts) => {
  if (url.includes('/v1beta/models?')) {
    listCalls++;
    if (!listed) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({ models: listed.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) }));
  }
  const model = url.match(/models\/([^:]+):/)[1];
  calls.push({ model, url, body: opts.body && JSON.parse(opts.body) });
  const [status, body] = reply(model);
  return new Response(JSON.stringify(body), { status });
};
console.warn = () => {};
require('../../assets/js/stelvioGeminiFetch.js');
const gf = globalThis.stelvioGeminiFetch;
const url = 'https://generativelanguage.googleapis.com/v1/models/gemini-2.5-flash:generateContent?key=x';
const opts = { method: 'POST', body: JSON.stringify({ generationConfig: { maxOutputTokens: 4096, temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } } }) };
const ok = { candidates: [{ content: { parts: [{ text: '생각', thought: true }, { text: '{"a":' }, { text: '1}' }] } }] };

(async () => {
  reply = () => [400, { error: { message: 'API key not valid' } }];
  assert.strictEqual((await gf(url, opts)).status, 400);
  assert.strictEqual(calls.length, 1, '키 오류는 즉시 반환');
  assert.strictEqual(calls[0].model, 'gemini-3.8-flash', '종료 모델은 건너뜀');
  assert.ok(calls[0].url.includes('/v1beta/'));
  assert.deepStrictEqual(calls[0].body.generationConfig, { maxOutputTokens: 16384 });

  calls.length = 0;
  reply = () => [429, { error: { message: 'quota' } }];
  const q = await gf(url, opts);
  assert.strictEqual(q.status, 429);
  assert.strictEqual((await q.json()).error.message, 'quota');
  assert.strictEqual(calls.length, 4);

  calls.length = 0;
  reply = (m) => (m === 'gemini-3.8-flash' ? [404, { error: {} }] : [200, ok]);
  const r = await (await gf(url, opts)).json();
  assert.deepStrictEqual(r.candidates[0].content.parts, [{ text: '{"a":1}' }]);

  calls.length = 0;
  await gf(url, opts);
  assert.strictEqual(calls[0].model, 'gemini-3.6-flash', '마지막 성공 모델 우선');

  // 새 모델이 출시되면 코드 수정 없이 목록에서 골라 쓴다 (1주 지난 캐시는 다시 조회)
  listed = ['gemini-2.5-flash', 'gemini-4-flash', 'gemini-4-flash-image', 'gemini-4-flash-preview', 'gemini-4-pro', 'gemini-3.10-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
  const realNow = Date.now;
  Date.now = () => realNow() + 8 * 24 * 3600 * 1000;
  calls.length = 0;
  reply = () => [429, { error: {} }];
  await gf(url, opts);
  assert.deepStrictEqual(calls.map((c) => c.model), ['gemini-4-flash', 'gemini-3.10-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest']);

  // 1주 안에는 목록을 다시 조회하지 않고, 모델이 사라지면(404) 다음 호출에서 다시 조회
  const before = listCalls;
  reply = () => [200, ok];
  await gf(url, opts);
  assert.strictEqual(listCalls, before, '캐시 사용');
  reply = (m) => (m === 'gemini-4-flash' ? [404, { error: {} }] : [200, ok]);
  await gf(url, opts);
  await gf(url, opts);
  assert.strictEqual(listCalls, before + 1, '404 후 재조회');
  Date.now = realNow;
  console.log('OK');
})();
