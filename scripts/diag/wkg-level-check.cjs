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
