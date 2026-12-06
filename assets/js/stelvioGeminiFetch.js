/**
 * Gemini generateContent / streamGenerateContent 공용 호출 (fetch 대체).
 * - 사용 가능한 모델을 API(models.list)에서 1주마다 조회해 최신 Flash 부터 순서대로 시도 (호출자가 넘긴 모델명은 무시)
 * - 사고(thinking) 토큰이 출력 한도에 포함되므로 한도 상향, 응답의 text part 병합
 */
(function (root) {
  var FALLBACK = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest']; // 목록 조회 실패 시에만 사용
  var STORE = 'stelvioGeminiModels';
  var TTL_MS = 7 * 24 * 3600 * 1000;
  var MIN_OUTPUT_TOKENS = 16384;
  var lastGood = '';
  var cache = null;
  try { cache = JSON.parse(root.localStorage.getItem(STORE)); } catch (e) { /* 저장소 없음 */ }

  function saveCache(next) {
    cache = next;
    try { root.localStorage.setItem(STORE, JSON.stringify(next)); } catch (e) { /* 저장 불가 시 메모리만 */ }
  }

  /** 정식(stable) Flash 최신 2개 + Flash-Lite 최신 1개 + 별칭. Pro·preview 는 무료 등급이 없거나 불안정해 제외. */
  function pick(models) {
    var found = (models || []).map(function (x) {
      var m = String(x.name).match(/^models\/(gemini-(\d+(?:\.\d+)?)-flash(-lite)?)$/);
      return m && (x.supportedGenerationMethods || []).indexOf('generateContent') >= 0 ? { name: m[1], ver: m[2], lite: !!m[3] } : null;
    }).filter(Boolean).sort(function (a, b) { return b.ver.localeCompare(a.ver, undefined, { numeric: true }); });
    if (!found.length) return null;
    return found.filter(function (f) { return !f.lite; }).slice(0, 2)
      .concat(found.filter(function (f) { return f.lite; }).slice(0, 1))
      .map(function (f) { return f.name; })
      .concat('gemini-flash-latest');
  }

  async function availableModels(base, query) {
    if (cache && cache.list && Date.now() - cache.at < TTL_MS) return cache.list;
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 5000);
    try {
      var key = new URLSearchParams(query).get('key');
      var res = await root.fetch(base + 'v1beta/models?pageSize=1000&key=' + encodeURIComponent(key), { signal: ctl.signal });
      var list = res.ok && pick((await res.json()).models);
      if (list) saveCache({ at: Date.now(), list: list });
    } catch (e) {
      console.warn('[Gemini] 모델 목록 조회 실패:', e && e.message);
    } finally {
      clearTimeout(timer);
    }
    return (cache && cache.list) || FALLBACK;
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
    var models = await availableModels(m[1], m[4]);
    if (models.indexOf(lastGood) > 0) models = [lastGood].concat(models.filter(function (x) { return x !== lastGood; }));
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
      var gone = await modelUnavailable(res);
      if (gone && cache) saveCache({ at: 0, list: cache.list }); // 종료된 모델 발견 → 다음 호출에서 목록 갱신
      if (res.status === 429) quotaRes = res;
      else if (res.status < 500 && !gone) return res;
      console.warn('[Gemini] ' + models[i] + ' 응답 ' + res.status + ' — 다음 모델 시도');
    }
    return quotaRes || res;
  }

  geminiFetch.text = text;
  root.stelvioGeminiFetch = geminiFetch;
})(typeof window !== 'undefined' ? window : globalThis);
