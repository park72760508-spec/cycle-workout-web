// 공용 레벨 표시(stelvioLevelBadge.js)의 경계값이 기존 등급 함수와 같은지, 게이지 계산이 맞는지 확인
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8').replace(/\r\n/g, '\n');
const load = (p) => { const w = {}; new Function('window', read(p))(w); return w; };

const level = load('assets/js/stelvioLevelBadge.js').stelvioLevel;

const html = read('index.html');
const a = html.indexOf('function getWkgGradeInfo(wkg)');
const grade = new Function(html.slice(a, html.indexOf('function WkgGradeIndicator', a)) + 'return getWkgGradeInfo;')();
for (let c = 1; c <= 700; c++) assert.strictEqual(level.cycle(c / 100).level.key, grade(c / 100).grade, 'W/kg ' + c / 100);

const pace = load('assets/js/runDashboard/runDashboardPace.js').runDashboardPace;
for (let s = 150; s <= 700; s += 0.5) assert.strictEqual(level.run(s).level.key, pace.getRunHexagonTierFromPaceSec(s).tierId, 'pace ' + s);

assert.strictEqual(level.cycle(3.7).nextText, '엘리트까지 +0.50');
assert.strictEqual(level.cycle(4.199).nextText, '엘리트까지 +0.01');
assert.strictEqual(level.cycle(5.4).nextText, '최고 레벨');
assert.strictEqual(level.cycle(null).hasValue, false);
assert.strictEqual(level.run(312).value, '5:12');
assert.strictEqual(level.run(312).nextText, '레벨C까지 12초 단축');
assert.strictEqual(level.run(230).nextText, '최고 레벨');
assert.strictEqual(level.run(null).hasValue, false);
assert.ok(!level.html(level.cycle(3), { name: '<img src=x onerror=1>', role: '"' }).includes('<img'));
console.log('OK');

// RUN 랭킹 팝업: 행 구조(user_info) → 레벨, 비공개 회원은 본인 외 숨김
const ov = read('assets/js/runningRanking/runningRankingAvatarOverlay.js');
const fillSrc = ov.slice(ov.indexOf('  function fillLevel('), ov.indexOf('  function loadProfilePanels('));
let shown;
const win = {
  stelvioLevel: Object.assign({}, level, { fill: (id, m) => { shown = m; } }),
  runDashboardPace: pace,
  runningRankingData: { getViewerIdentity: () => ({ boardUserId: 'me' }) }
};
const fillLevel = new Function('window', 'LEVEL_ID', fillSrc + 'return fillLevel;')(win, 'x');
const row = (id, priv) => ({ user_info: { user_id: id, is_private: priv }, peak_performances: { '10k': { pace: '5:12' } } });
fillLevel('a', [row('a')]); assert.strictEqual(shown.level.label, '레벨D');
fillLevel('a', [row('a', true)]); assert.strictEqual(shown, null);
fillLevel('me', [row('me', true)]); assert.strictEqual(shown.value, '5:12');
fillLevel('zz', [row('a')]); assert.strictEqual(shown, null);
console.log('OK popup');

// 20분 파워 조회(캐시·실패 처리)와 훈련 화면 칩
assert.strictEqual(level.cycle(3.84, '20분').unit, '20분 W/kg');
assert.ok(level.chipHtml('홍', level.cycle(3.84)).includes('3.84<small>W/kg</small>'));
assert.ok(!level.chipHtml('홍', level.cycle(3.84)).includes('상급'));
assert.ok(!level.chipHtml('<img>', null).includes('<img'));
/* 훈련 버튼의 6단계 바는 랭킹 팝업과 같은 마크업 */
const ladder = (h) => h.slice(h.indexOf('<span class="wkg-level-step'), h.lastIndexOf('</span>'));
assert.strictEqual(ladder(level.chipHtml('홍', level.cycle(3.84))), ladder(level.html(level.cycle(3.84))));
assert.strictEqual((level.chipHtml('홍', null).match(/wkg-level-step/g) || []).length, 6);
assert.ok(!level.chipHtml('홍', null).includes('is-current'));
(async () => {
  let calls = 0;
  let fail = true;
  const w = { stelvioSupabaseRpc: async () => { calls++; if (fail) throw new Error('x'); return '3.50'; } };
  new Function('window', read('assets/js/stelvioLevelBadge.js'))(w);
  console.warn = () => {};
  assert.strictEqual(await w.stelvioLevel.fetch20('u'), null);
  fail = false;
  assert.strictEqual(await w.stelvioLevel.fetch20('u'), 3.5);
  assert.strictEqual(await w.stelvioLevel.fetch20('u'), 3.5);
  assert.strictEqual(calls, 2);
  assert.strictEqual(await w.stelvioLevel.fetch20(''), null);
  console.log('OK 20min');
})();

// 훈련 헤더 구분선 색: 레벨 색, PRO 는 검정 대신 금색, 미측정은 원래 색 유지('')
assert.strictEqual(level.toneOf(level.cycle(3.84)), '#ea580c');
assert.strictEqual(level.toneOf(level.cycle(5.3)), '#e8c14a');
assert.strictEqual(level.toneOf(level.cycle(0)), '');
assert.strictEqual(level.toneOf(null), '');
