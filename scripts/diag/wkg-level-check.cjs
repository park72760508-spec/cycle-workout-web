// 분석 헤더의 WKG_LEVELS 가 index.html getWkgGradeInfo 등급과 같은지, 게이지 계산이 맞는지 확인
const fs = require('fs');
const assert = require('assert');
const read = (p) => fs.readFileSync(require('path').join(__dirname, '../..', p), 'utf8').replace(/\r\n/g, '\n');
const jsx = read('assets/js/dashboard/PerformanceDashboard.jsx');
const src = jsx.slice(jsx.indexOf('  var WKG_LEVELS'), jsx.indexOf('  function WkgLevelHeader'));
const { getWkgLevelProgress } = new Function(src + 'return { getWkgLevelProgress };')();
const html = read('index.html');
const a = html.indexOf('function getWkgGradeInfo(wkg)');
const grade = new Function(html.slice(a, html.indexOf('function WkgGradeIndicator', a)) + 'return getWkgGradeInfo;')();
for (let c = 0; c <= 700; c++) assert.strictEqual(getWkgLevelProgress(c / 100).level.key, grade(c / 100).grade, 'W/kg ' + c / 100);
assert.strictEqual(getWkgLevelProgress(3.7).remain, 0.5);
assert.strictEqual(getWkgLevelProgress(4.199).remain, 0.01);
assert.strictEqual(getWkgLevelProgress(5.4).next, null);
assert.strictEqual(getWkgLevelProgress(null).hasValue, false);
console.log('OK');
