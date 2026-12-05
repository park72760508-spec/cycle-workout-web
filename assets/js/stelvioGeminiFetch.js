/**
 * Gemini generateContent / streamGenerateContent 공용 호출 (fetch 대체).
 * - 종료된 모델(1.5/2.x) 대신 현행 모델을 순서대로 시도
 * - 사고(thinking) 토큰이 출력 한도에 포함되므로 한도 상향, 응답의 text part 병합
 */
(function (root) {
  var MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
  var CURRENT = /^(gemini-3(\.\d+)?-(flash|pro)(-lite)?|gemini-(flash|pro)-latest)$/;
  var MIN_OUTPUT_TOKENS = 16384;
  var lastGood = '';

  function chain(requested) {
    var list = [lastGood, CURRENT.test(requested) ? requested : ''].concat(MODELS);
    return list.filter(function (m, i) { return m && list.indexOf(m) === i; });
  }

  function adaptBody(body) {
    try {
      var data = JSON.parse(body);
      var cfg = data.generationConfig || (data.generationConfig = {});
      delete cfg.temperature;
      delete cfg.topP;
      delete cfg.topK;
      delete cfg.thinkingConfig;
      cfg.maxOutputTokens = Math.max(cfg.maxOutputTokens || 0, MIN_OUTPUT_TOKENS);
      return JSON.stringify(data);
    } catch (e) {
      return body;
    }
  }

  /** 응답(또는 스트림 청크)의 본문 text part 를 합친다. 사고 요약(thought)은 제외. */
  function text(data) {
    var c = data && data.candidates && data.candidates[0];
    var parts = (c && c.content && c.content.parts) || [];
    return parts.map(function (p) { return p && !p.thought && p.text ? p.text : ''; }).join('');
  }

  async function normalize(res) {
    var data;
    try { data = await res.clone().json(); } catch (e) { return res; }
    var merged = text(data);
    if (!merged) return res;
    data.candidates[0].content.parts = [{ text: merged }];
    return new Response(JSON.stringify(data), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }

  async function modelUnavailable(res) {
    if (res.status === 404) return true;
    if (res.status !== 400) return false;
    var msg = await res.clone().text().catch(function () { return ''; });
    return /model.{0,80}(not found|not supported|no longer|deprecated|unavailable)/i.test(msg);
  }

  async function geminiFetch(url, options) {
    var m = String(url).match(/^(https:\/\/generativelanguage\.googleapis\.com\/)v1(?:beta)?\/models\/([^:/?]+):(generateContent|streamGenerateContent)(\?.*)$/);
    if (!m) return root.fetch(url, options);
    var opts = Object.assign({}, options);
    if (typeof opts.body === 'string') opts.body = adaptBody(opts.body);
    var models = chain(m[2]);
    var quotaRes = null;
    var res = null;
    for (var i = 0; i < models.length; i++) {
      var target = m[1] + 'v1beta/models/' + models[i] + ':' + m[3] + m[4];
      res = await root.fetch(target, opts);
      if (res.status >= 500) {
        await new Promise(function (r) { setTimeout(r, 800); });
        res = await root.fetch(target, opts);
      }
      if (res.ok) {
        lastGood = models[i];
        return m[3] === 'generateContent' ? normalize(res) : res;
      }
      if (lastGood === models[i]) lastGood = '';
      if (res.status === 429) quotaRes = res;
      else if (res.status < 500 && !(await modelUnavailable(res))) return res;
      console.warn('[Gemini] ' + models[i] + ' 응답 ' + res.status + ' — 다음 모델 시도');
    }
    return quotaRes || res;
  }

  geminiFetch.text = text;
  root.stelvioGeminiFetch = geminiFetch;
})(typeof window !== 'undefined' ? window : globalThis);
