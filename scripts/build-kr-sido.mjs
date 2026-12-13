// 시도 경계 GeoJSON → 커뮤니티 루트맵 '지도' 보기용 경량 SVG 경로 (assets/js/community/krSidoMap.js)
// 실행: node scripts/build-kr-sido.mjs   (출처: southkorea/southkorea-maps, 통계청 2013 단순화본)
import fs from 'node:fs';
const URL_ = 'https://raw.githubusercontent.com/southkorea/southkorea-maps/master/kostat/2013/json/skorea_provinces_geo_simple.json';
const g = await (await fetch(URL_)).json();
const KEY = { 서울: '서울', 부산: '부산', 대구: '대구', 인천: '인천', 광주: '광주', 대전: '대전', 울산: '울산', 세종: '세종', 경기: '경기', 강원: '강원', 충청북: '충북', 충청남: '충남', 전라북: '전북', 전라남: '전남', 경상북: '경북', 경상남: '경남', 제주: '제주' };
const COS = Math.cos(36 * Math.PI / 180), S = 62; // 경도 1° ≈ 62 단위
let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
const P = ([lo, la]) => [lo * COS * S, -la * S];
const polys = g.features.map(f => {
  const rings = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  return { f, rings: rings.map(r => r[0].map(P)) };
});
polys.forEach(o => o.rings.forEach(r => r.forEach(([x, y]) => { minx = Math.min(minx, x); miny = Math.min(miny, y); maxx = Math.max(maxx, x); maxy = Math.max(maxy, y); })));
const area = r => Math.abs(r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
function dp(pts, tol) {
  if (pts.length < 3) return pts;
  let mx = 0, mi = 0; const [a, b] = [pts[0], pts[pts.length - 1]];
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1e-9;
  for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + b[0] * a[1] - b[1] * a[0]) / L; if (d > mx) { mx = d; mi = i; } }
  return mx > tol ? dp(pts.slice(0, mi + 1), tol).slice(0, -1).concat(dp(pts.slice(mi), tol)) : [a, b];
}
function ring(r) { // 닫힌 고리: 가장 먼 점에서 둘로 쪼개 각각 단순화
  let fi = 1, fd = 0; r.forEach((p, i) => { const d = Math.hypot(p[0] - r[0][0], p[1] - r[0][1]); if (d > fd) { fd = d; fi = i; } });
  return dp(r.slice(0, fi + 1), 0.5).slice(0, -1).concat(dp(r.slice(fi).concat([r[0]]), 0.5).slice(0, -1));
}
const pad = 8, ox = minx - pad, oy = miny - pad;
const N = v => Math.round(v * 10) / 10;
const items = polys.map(({ f, rings }) => {
  const name = f.properties.name, k = KEY[Object.keys(KEY).find(x => name.startsWith(x))];
  const keep = rings.map(r => r.map(([x, y]) => [x - ox, y - oy])).filter(r => area(r) > 5);
  const main = keep.slice().sort((a, b) => area(b) - area(a))[0];
  const cx = main.reduce((s, p) => s + p[0], 0) / main.length, cy = main.reduce((s, p) => s + p[1], 0) / main.length;
  const d = keep.map(r => { const s = ring(r); return 'M' + s.map(p => N(p[0]) + ' ' + N(p[1])).join('L') + 'Z'; }).join('');
  return { k, n: name, d, c: [N(cx), N(cy)] };
});
const out = `/* 자동 생성: scripts/build-kr-sido.mjs — 시도 경계(통계청 2013 단순화본) */\nwindow.KR_SIDO = ${JSON.stringify({ vb: [N(maxx - minx + pad * 2), N(maxy - miny + pad * 2)], items })};\n`;
fs.writeFileSync('assets/js/community/krSidoMap.js', out);
console.log(out.length, 'bytes', items.map(i => i.k + ':' + i.c.join(',')).join(' '));
