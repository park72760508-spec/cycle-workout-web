/* 워크아웃 난이도(별 1~5) — 사이클 운동생리학 모델 (2026-12-19)
 * 입력은 세그먼트(%FTP)뿐이라 사용자 FTP·체중과 무관하게 같은 워크아웃은 같은 등급이다.
 * 네 가지 근거를 합친다:
 *  A 부하      TSS = 시간(h) × IF² × 100 (Coggan). IF = NP/FTP, NP = 30초 이동평균 4제곱 평균의 4제곱근 → 평균이 아닌 NP 라
 *              짧은 고강도 인터벌이 평균 강도에 묻히지 않는다.
 *  B 강도      IF 자체(0.55 이하 회복 ~ 0.95 이상 = 최상).
 *  C W′ 소진   임계파워(CP≈FTP) 위로 쓴 무산소 작업량을 Skiba(2012) W′bal 모델로 시뮬레이션 — 회복 시상수 τ=546·e^(−0.01·ΔCP)+316초.
 *              VO2max·무산소 인터벌처럼 TSS 는 낮아도 매우 힘든 세션을 잡아낸다. W′ = 80 FTP·초(≈ CP 250W 에 20kJ).
 *  D 임계 체류  FTP 88% 이상(스윗스팟~임계~그 위)에 머문 시간 — 대사 부하가 누적되는 구간(75분 = 만점).
 * 점수 S = .20A + .30B + .25C + .25D → 임계값으로 5단계. 단계는 라이더 W/kg 기준(2.0~4.5)에 대응:
 *  ★1 2.0 · ★2 2.6 · ★3 3.2 · ★4 3.8 · ★5 4.5 W/kg 이상이 완수 가능한 권장 수준.
 * shortcut: 가중치·임계값은 문헌 기반 추정치(아래 상수). 실제 완수·RPE 데이터가 쌓이면 보정. */
(function () {
  'use strict';
  var WP = 80, CP_REF_W = 250, W = { A: .20, B: .30, C: .25, D: .25 }, CUT = [.15, .28, .43, .58];
  var LV = [
    { name: '입문', wkg: '2.0', col: '#59b98b' }, { name: '초급', wkg: '2.6', col: '#9ccb5a' }, { name: '중급', wkg: '3.2', col: '#f2c23c' },
    { name: '상급', wkg: '3.8', col: '#f08c3c' }, { name: '최상급', wkg: '4.5', col: '#e5574b' }
  ];
  var STAR = 'M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.7L12 16.5l-5.1 2.8L8 13.6l-4.3-4 5.8-.7z';
  function clamp(x) { return Math.max(0, Math.min(1, x)); }
  function dur(s) { var d = Number(s.duration_sec) || Number(s.duration) || 0; return d > 0 ? Math.floor(d) : 0; }
  function pct(s) {
    var f = typeof window.getSegmentFtpPercentForPreview === 'function' ? window.getSegmentFtpPercentForPreview(s) : (Number(s.target_value) || 0);
    return f > 0 ? f : 50; // 파워 목표가 없는 구간(케이던스 등)은 가벼운 주행으로 본다
  }
  /** @returns {null|{stars,score,tss,IF,depth,dwellMin,level}} 세그먼트가 없으면 null */
  function compute(w) {
    var segs = w && w.segments;
    if (!Array.isArray(segs) || !segs.length) return null;
    var key = segs.length + ':' + segs.reduce(function (n, s) { return n + dur(s) + (Number(s.target_value) || 0); }, 0);
    if (w.__diff && w.__diffKey === key) return w.__diff;
    var p = [];
    segs.forEach(function (s) {
      var d = dur(s); if (!d) return;
      var a = pct(s) / 100, r = Number(s.ramp_to_value), b = r > 0 ? r / 100 : a;
      for (var i = 0; i < d && p.length < 21600; i++) p.push(d > 1 ? a + (b - a) * (i / (d - 1)) : a);
    });
    if (p.length < 60) return null;
    // NP: 30초 이동평균의 4제곱 평균
    var sum = 0, q = 0, n = 0, bal = WP, minBal = WP, dwell = 0;
    for (var t = 0; t < p.length; t++) {
      sum += p[t]; if (t >= 30) sum -= p[t - 30];
      if (t >= 29) { var m = sum / 30; q += m * m * m * m; n++; }
      if (p[t] >= .88) dwell++;
      if (p[t] > 1) bal -= p[t] - 1;
      else { var tau = 546 * Math.exp(-.01 * (1 - p[t]) * CP_REF_W) + 316; bal += (WP - bal) * (1 - Math.exp(-1 / tau)); }
      if (bal < minBal) minBal = bal;
    }
    var IF = n ? Math.pow(q / n, .25) : 0, tss = p.length / 3600 * IF * IF * 100, depth = clamp(1 - minBal / WP), dwellMin = dwell / 60;
    var score = W.A * clamp((tss - 25) / 135) + W.B * clamp((IF - .55) / .40) + W.C * depth + W.D * clamp(dwellMin / 75);
    var stars = 1; CUT.forEach(function (c) { if (score >= c) stars++; });
    var out = { stars: stars, score: score, tss: Math.round(tss), IF: IF, depth: depth, dwellMin: Math.round(dwellMin), level: LV[stars - 1] };
    w.__diff = out; w.__diffKey = key;
    return out;
  }
  function html(w, size) {
    var d = compute(w); if (!d) return '';
    var sz = size || 15, L = d.level, tip = '난이도 ' + L.name + ' · 권장 ' + L.wkg + ' W/kg 이상';
    return '<span role="img" aria-label="' + tip + ' (5단계 중 ' + d.stars + ')" title="' + tip + '" style="display:inline-flex;gap:1px;flex:none;">' + [1, 2, 3, 4, 5].map(function (i) {
      return '<svg viewBox="0 0 24 24" width="' + sz + '" height="' + sz + '" aria-hidden="true"><path d="' + STAR + '" fill="' + (i <= d.stars ? L.col : 'none') + '" stroke="' + (i <= d.stars ? L.col : '#cfd6e0') + '" stroke-width="1.9" stroke-linejoin="round"/></svg>';
    }).join('') + '</span>';
  }
  window.stelvioWorkoutDifficulty = compute;
  window.stelvioWorkoutDifficultyHtml = html;
})();
