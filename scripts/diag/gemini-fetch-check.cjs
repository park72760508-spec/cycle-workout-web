// node scripts/diag/gemini-fetch-check.cjs — stelvioGeminiFetch 자체 점검 (네트워크 사용 안 함)
const assert = require('assert');
const calls = [];
let reply;
globalThis.fetch = async (url, opts) => {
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
  console.log('OK');
})();
