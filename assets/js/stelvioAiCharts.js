/*
 * AI 분석 화면의 도식(2026-12-06): 항목별 그래프 + 설명 접기/펼치기, 진행률 스피너.
 * 그래프 값은 AI 가 아니라 회원의 기록에서 직접 계산한다. stelvioAiEngine.js 뒤에 로드.
 */
(function (w) {
  'use strict';

  var ai = w.stelvioAI;
  if (!ai) return;

  var NOW = '#3b82f6', SECOND = '#f97316', PREV = '#d1d5db', INK = '#111827', MUTED = '#6b7280', GRID = '#e5e7eb';
  /* 대시보드 "파워 영역별 누적시간"과 같은 존 색(원색이 아닌 55% 투명도). 심박 존은 Z4·Z5 색만 다르다 */
  var ZONE_RGB = { Z1: '156,163,175', Z2: '59,130,246', Z3: '34,197,94', Z4: '234,179,8', Z5: '249,115,22', Z6: '239,68,68', Z7: '168,85,247' };
  var HR_ZONE_RGB = { Z1: '156,163,175', Z2: '59,130,246', Z3: '34,197,94', Z4: '249,115,22', Z5: '239,68,68' };
  var BLUE_RGB = '59,130,246';
  function rgba(rgb, a) { return 'rgba(' + rgb + ',' + a + ')'; }
  /** 계획 하루의 존: AI 가 준 zone → 세션 문구의 Zn → 강도(intensity) 순으로 추정. 휴식은 'rest' */
  var INTENSITY_ZONE = { rest: 'rest', easy: 'Z2', moderate: 'Z3', hard: 'Z5' };
  function zoneOf(d) {
    var z = String((d && d.zone) || '').toUpperCase();
    if (z === 'REST') return 'rest';
    if (ZONE_RGB[z]) return z;
    var m = /Z([1-7])/i.exec(String((d && d.session) || ''));
    if (m) return 'Z' + m[1];
    return INTENSITY_ZONE[d && d.intensity] || 'Z2';
  }

  /* ---------------- 진행률 스피너 ---------------- */
  /** 실제 진행률을 알 수 없어 예상 시간으로 환산: 예상 시간에 90%, 이후 99% 에 천천히 접근 */
  function percent(elapsedSec, estSec) {
    var e = Math.max(0, elapsedSec), est = Math.max(1, estSec);
    return Math.floor(e <= est ? (90 * e) / est : 90 + 9 * (1 - Math.exp(-(e - est) / est)));
  }

  if (w.customElements && !w.customElements.get('stelvio-progress')) {
    w.customElements.define('stelvio-progress', class extends w.HTMLElement {
      connectedCallback() {
        var self = this, est = Number(this.getAttribute('est')) || 30, start = this._start || (this._start = Date.now());
        this.innerHTML = '<style>@keyframes stelvioSpin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.stelvio-spin{animation:none!important}}</style>' +
          '<div role="progressbar" aria-label="예상 진행률" aria-valuemin="0" aria-valuemax="100" style="position:relative;width:112px;height:112px;margin:0 auto;">' +
          '<svg width="112" height="112" viewBox="0 0 112 112" style="transform:rotate(-90deg)"><circle cx="56" cy="56" r="48" fill="none" stroke="' + GRID + '" stroke-width="8"/>' +
          '<circle data-arc cx="56" cy="56" r="48" fill="none" stroke="' + NOW + '" stroke-width="8" stroke-linecap="round" stroke-dasharray="301.6" stroke-dashoffset="301.6" style="transition:stroke-dashoffset .5s linear"/></svg>' +
          '<div class="stelvio-spin" style="position:absolute;inset:12px;border-radius:50%;border:2px solid transparent;border-top-color:' + NOW + ';opacity:.55;animation:stelvioSpin 1.1s linear infinite;"></div>' +
          '<div data-pct style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;color:' + INK + ';font-variant-numeric:tabular-nums;">0%</div></div>' +
          '<div style="text-align:center;font-size:11px;color:' + MUTED + ';margin-top:6px;">예상 시간 기준 진행률</div>';
        function tick() {
          var p = percent((Date.now() - start) / 1000, est);
          self.querySelector('[data-pct]').textContent = p + '%';
          self.querySelector('[data-arc]').style.strokeDashoffset = String(301.6 * (1 - p / 100));
          self.firstElementChild.nextElementSibling.setAttribute('aria-valuenow', p);
        }
        tick();
        this._timer = setInterval(tick, 500);
      }
      disconnectedCallback() { clearInterval(this._timer); }
    });
  }

  /* ---------------- 데이터 ---------------- */
  function round(v, d) { var m = Math.pow(10, d || 0); return Math.round(v * m) / m; }
  function sum(a) { return a.reduce(function (s, v) { return s + (Number(v) || 0); }, 0); }
  function md(daysBack, now) { var d = new Date(now); d.setDate(d.getDate() - daysBack); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function change(cur, prev) { return prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null; }
  function signed(v, unit) { return (v > 0 ? '+' : '') + v + (unit || ''); }

  /** 최근 days 일의 일별 부하(마지막 = 오늘) */
  function dailyLoad(logs, days, now) {
    var out = [], i;
    for (i = 0; i < days; i++) out.push(0);
    var today = new Date(now); today.setHours(0, 0, 0, 0);
    (logs || []).forEach(function (l) {
      var d = l.date || l.completed_at;
      if (d && typeof d.toDate === 'function') d = d.toDate();
      var day = d instanceof Date ? new Date(d) : new Date(String(d || '').slice(0, 10) + 'T00:00:00');
      day.setHours(0, 0, 0, 0);
      var age = Math.round((today - day) / 86400000), tss = Number(l.tss) || 0;
      if (age >= 0 && age < days && tss > 0 && tss < 1200) out[days - 1 - age] += tss;
    });
    return out;
  }

  /** 만성(42일)·급성(7일) 부하. 앞 42일 평균으로 초기화한 추정치 */
  function fitnessFatigue(daily) {
    var seed = sum(daily.slice(0, 42)) / 42, ctl = seed, atl = seed;
    return daily.map(function (t) {
      ctl += (t - ctl) / 42; atl += (t - atl) / 7;
      return { ctl: round(ctl, 1), atl: round(atl, 1) };
    });
  }

  function zoneShares(zones, keys) {
    var total = sum(keys.map(function (k) { return zones && zones[k]; }));
    return keys.map(function (k) { return total ? Math.round(((Number(zones[k]) || 0) / total) * 100) : 0; });
  }

  /** key → { title, stat, statLabel, kind, ... }. 데이터가 없는 항목은 만들지 않는다. */
  function buildCharts(hist, isRun, now) {
    now = now || Date.now();
    var out = {}, data = (hist && hist.data) || {}, logs = (hist && hist.logs) || [];
    if (!logs.length) return out;
    var unit = isRun ? 'rTSS' : 'TSS';
    var daily = dailyLoad(logs, 84, now);
    var ff = fitnessFatigue(daily).slice(-42);
    var last = ff[ff.length - 1];
    var ready = Math.round(last.ctl - last.atl);
    out.load = {
      note: '체력(42일 평균 부하)은 ' + last.ctl + ', 피로(7일 평균 부하)는 ' + last.atl + '입니다. ' +
        (ready >= 5 ? '피로가 체력보다 낮아 회복이 된 상태입니다.' : ready <= -10 ? '피로가 많이 쌓여 있어 회복을 챙길 때입니다.' : '훈련과 회복이 대체로 균형을 이루고 있습니다.'),
      title: '부하와 피로', kind: 'line', stat: signed(Math.round(last.ctl - last.atl)), statLabel: '현재 준비도(체력 − 피로)',
      labels: ff.map(function (_, i) { return md(41 - i, now); }),
      series: [
        { name: '체력(42일 평균)', color: NOW, values: ff.map(function (p) { return p.ctl; }) },
        { name: '피로(7일 평균)', color: SECOND, values: ff.map(function (p) { return p.atl; }) }
      ]
    };
    var weeks = (data.weekly_12 || []).slice().reverse(); // 오래된 주 → 이번 7일
    var weekLabels = weeks.map(function (x) { return md(x.weeks_ago * 7 + 6, now) + '~'; });
    if (weeks.length) {
      var tss = weeks.map(function (x) { return x.tss; });
      var recent = sum(tss.slice(-4)), before = sum(tss.slice(-8, -4)), pct = change(recent, before);
      out.trend = {
        note: '막대 하나가 7일 동안의 부하입니다. 최근 4주 합계는 ' + Math.round(recent) + ' ' + unit + ', 직전 4주는 ' + Math.round(before) + ' ' + unit + '입니다.',
        title: '12주 훈련 추세', kind: 'bar', stat: pct == null ? Math.round(recent) + '' : signed(pct, '%'),
        statLabel: pct == null ? '최근 4주 ' + unit : '최근 4주 부하(직전 4주 대비)', unit: unit, labels: weekLabels, values: tss
      };
      var eff = weeks.map(function (x) { return (isRun ? x.m_per_beat : x.np_per_hr) || null; });
      var known = eff.filter(function (v) { return v != null; });
      if (known.length >= 2) {
        out.efficiency = {
          note: (isRun ? '심박 1회당 이동 거리' : '평균 심박 1당 파워') + '가 ' + known[0] + '에서 ' + known[known.length - 1] + '(으)로 변했습니다. 값이 오를수록 같은 심박에서 더 ' + (isRun ? '멀리 달립니다' : '큰 파워를 냅니다') + '. 더위·피로·코스에 따라서도 달라집니다.',
          title: isRun ? '심박 대비 주행 효율' : '심박 대비 파워 효율', kind: 'line', fit: true,
          stat: String(known[known.length - 1]), statLabel: isRun ? '심박 1회당 이동 거리(m), 최근 주' : '평균 심박 1당 파워(W), 최근 주',
          labels: weekLabels, series: [{ name: '효율', color: NOW, values: eff }],
          // shortcut: 공인 기준이 없는 경험칙 범위(NP÷평균심박). 근거 자료가 정리되면 교체
          refs: isRun ? null : [
            { label: '일반 라이더', from: 1.2, to: 1.6, rgb: '156,163,175' },
            { label: '상급·선수급', from: 1.6, to: 2.0, rgb: '59,130,246' },
            { label: '엘리트·PRO', from: 2.0, to: 2.6, rgb: '168,85,247' }
          ]
        };
      }
    }
    var cur = data.time_in_zones_sec_last_4_weeks, prev = data.time_in_zones_sec_previous_4_weeks;
    if (cur) {
      var usePower = !isRun && sum(Object.keys(cur.power || {}).map(function (k) { return cur.power[k]; })) > 0;
      var field = usePower ? 'power' : 'hr';
      var keys = usePower ? ['z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7'] : ['z1', 'z2', 'z3', 'z4', 'z5'];
      var a = zoneShares(cur[field], keys), b = zoneShares(prev && prev[field], keys);
      if (sum(a) > 0) {
        out.intensity = {
          note: '최근 4주 훈련 시간의 ' + (a[0] + a[1]) + '%가 저강도(Z1~Z2)입니다' + (sum(b) > 0 ? '(직전 4주 ' + (b[0] + b[1]) + '%)' : '') + '. 진한 막대가 최근 4주, 연한 막대가 직전 4주입니다.',
          title: usePower ? '강도 분포(파워 존)' : '강도 분포(심박 존)', kind: 'pairs', zones: true, hr: !usePower,
          stat: (a[0] + a[1]) + '%', statLabel: '최근 4주 저강도(Z1~Z2) 비율', unit: '%',
          names: ['최근 4주', '직전 4주'],
          rows: keys.map(function (k, i) { return { label: k.toUpperCase(), a: a[i], b: b[i] }; })
        };
      }
    }
    var p4 = data.peak_power_last_4_weeks, py = data.peak_power_last_year;
    if (!isRun && p4 && py) {
      var rows = [['max_watts', '최대'], ['max_1min_watts', '1분'], ['max_5min_watts', '5분'], ['max_20min_watts', '20분'], ['max_60min_watts', '60분']]
        .filter(function (d) { return Number(py[d[0]]) > 0; })
        .map(function (d) { return { label: d[1], a: Math.round(Number(p4[d[0]]) || 0), b: Math.round(Number(py[d[0]])) }; });
      if (rows.length) {
        var weakest = rows.slice().sort(function (x, y) { return x.a / x.b - y.a / y.b; })[0];
        out.limiter = {
          note: weakest.a >= weakest.b ? '최근 4주 파워가 모든 구간에서 1년 최고 수준입니다.' : weakest.label + ' 파워가 최근 4주 ' + weakest.a + 'W, 1년 최고 ' + weakest.b + 'W(' + Math.round((weakest.a / weakest.b) * 100) + '%)로 차이가 가장 큽니다.',
          title: '파워 프로필', kind: 'pairs', unit: 'W',
          stat: weakest.a >= weakest.b ? '100%' : weakest.label,
          statLabel: weakest.a >= weakest.b ? '전 구간이 1년 최고 수준' : '1년 최고 대비 가장 낮은 구간',
          names: ['최근 4주', '최근 1년'], rows: rows
        };
      }
    } else if (isRun && weeks.some(function (x) { return x.km; })) {
      var km = weeks.map(function (x) { return x.km || 0; });
      out.limiter = { note: '막대 하나가 7일 동안의 거리입니다. 최근 4주 합계는 ' + round(sum(km.slice(-4)), 1) + 'km입니다.', title: '주간 주행 거리', kind: 'bar', stat: String(round(km[km.length - 1], 1)), statLabel: '최근 7일 km', unit: 'km', labels: weekLabels, values: km };
    }
    var d28 = daily.slice(-28);
    var restDays = d28.filter(function (v) { return !v; }).length;
    out.recovery = {
      note: '막대가 없는 날이 휴식일입니다. 최근 28일 중 ' + restDays + '일을 쉬어, 한 주에 평균 ' + round(restDays / 4, 1) + '일입니다.',
      title: '회복 리듬', kind: 'bar', stat: restDays + '일', statLabel: '최근 28일 중 휴식일',
      unit: unit, labels: d28.map(function (_, i) { return md(27 - i, now); }), values: d28.map(Math.round)
    };
    return out;
  }

  /* ---------------- 그래프 ---------------- */
  var W = 320, H = 136, ML = 34, MR = 6, MT = 6, MB = 4, PW = W - ML - MR, PH = H - MT - MB;

  function fmt(v, span) {
    var a = Math.abs(v);
    if (span < 1) return String(round(v, 2));
    return a >= 1000 ? round(v / 1000, 1) + 'k' : String(a >= 10 && span >= 4 ? Math.round(v) : round(v, 1));
  }

  /** 훈련 밸런스 차트(Chart.js monotone)와 같은 부드러운 곡선: 단조 3차 보간(Fritsch-Carlson) → SVG 베지어 */
  function smoothPath(pts) {
    var n = pts.length;
    if (!n) return '';
    var d = 'M' + pts[0][0] + ',' + pts[0][1];
    if (n === 1) return d;
    var dx = [], sl = [], m = [], i;
    for (i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; sl[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
    m[0] = sl[0]; m[n - 1] = sl[n - 2];
    for (i = 1; i < n - 1; i++) m[i] = sl[i - 1] * sl[i] <= 0 ? 0 : (sl[i - 1] + sl[i]) / 2;
    for (i = 0; i < n - 1; i++) {
      if (sl[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      var a = m[i] / sl[i], b = m[i + 1] / sl[i], r = a * a + b * b;
      if (r > 9) { var k = 3 / Math.sqrt(r); m[i] = k * a * sl[i]; m[i + 1] = k * b * sl[i]; }
    }
    for (i = 0; i < n - 1; i++) {
      var h3 = dx[i] / 3;
      d += 'C' + (pts[i][0] + h3) + ',' + (pts[i][1] + m[i] * h3) + ' ' + (pts[i + 1][0] - h3) + ',' + (pts[i + 1][1] - m[i + 1] * h3) + ' ' + pts[i + 1][0] + ',' + pts[i + 1][1];
    }
    return d;
  }

  /** 선택한 지점 안내(대시보드 그래프와 같은 흰 패널 + 테두리) */
  function Chip(props) {
    var h = w.React.createElement;
    return h('div', { style: { display: 'flex', justifyContent: 'center', marginBottom: 6, pointerEvents: 'none' } },
      h('div', { style: { background: 'rgba(255,255,255,.96)', border: '1.5px solid ' + props.accent, borderRadius: 8, padding: '4px 14px', display: 'flex', flexDirection: 'column', alignItems: 'center', boxShadow: '0 2px 8px rgba(0,0,0,.09)', minWidth: 110 } },
        h('span', { style: { fontSize: 12, fontWeight: 700, color: '#374151' } }, props.title),
        h('span', { style: { fontSize: 11, color: MUTED, marginTop: 1, display: 'flex', flexWrap: 'wrap', gap: '2px 10px', justifyContent: 'center', fontVariantNumeric: 'tabular-nums' } }, props.children)));
  }

  /** 막대·선 공용: 누르거나 올리면 그 지점의 값을 위 패널에 표시 */
  function Plot(props) {
    var React = w.React, h = React.createElement, c = props.chart;
    var sel = React.useState(c.labels.length - 1), n = c.labels.length, i = Math.min(sel[0], n - 1);
    var isBar = c.kind === 'bar', step = PW / n;
    var all = isBar ? c.values : [].concat.apply([], c.series.map(function (s) { return s.values; })).filter(function (v) { return v != null; });
    if (c.refs) c.refs.forEach(function (r) { all = all.concat([r.from, r.to]); });
    var max = Math.max.apply(null, all.concat([1])), min = c.fit ? Math.min.apply(null, all) : 0;
    if (c.fit) { var pad = (max - min) * 0.15 || 0.1; max += pad; min -= pad; } else max *= 1.1;
    var span = max - min || 1;
    function x(k) { return ML + step * k + step / 2; }
    function y(v) { return MT + PH - ((v - min) / span) * PH; }
    var marks = [];
    (c.refs || []).forEach(function (r, k) {
      marks.push(h('rect', { key: 'ref' + k, x: ML, y: y(r.to), width: PW, height: Math.max(0, y(r.from) - y(r.to)), fill: rgba(r.rgb, 0.14) }));
    });
    [0, 0.5, 1].forEach(function (f) {
      var v = min + span * f;
      marks.push(h('line', { key: 'g' + f, x1: ML, x2: W - MR, y1: y(v), y2: y(v), stroke: f ? GRID : '#d1d5db', strokeWidth: 1, strokeDasharray: f ? '3 3' : undefined }));
      marks.push(h('text', { key: 't' + f, x: ML - 6, y: y(v), textAnchor: 'end', dominantBaseline: 'middle', fontSize: 10, fill: MUTED }, fmt(v, span)));
    });
    if (isBar) {
      c.values.forEach(function (v, k) {
        var bw = Math.max(3, step * 0.66), top = y(v), base = y(min), r = Math.min(6, bw / 2, Math.max(0, base - top));
        if (v > 0) marks.push(h('path', { key: 'b' + k, d: 'M' + (x(k) - bw / 2) + ',' + base + 'V' + (top + r) + 'q0,-' + r + ' ' + r + ',-' + r + 'h' + (bw - 2 * r) + 'q' + r + ',0 ' + r + ',' + r + 'V' + base + 'Z', fill: rgba(BLUE_RGB, k === i ? 0.85 : 0.5) }));
      });
    } else {
      c.series.forEach(function (s, si) {
        var d = '', run = [];
        s.values.concat([null]).forEach(function (v, k) {
          if (v != null) { run.push([x(k), y(v)]); return; }
          d += smoothPath(run);
          run = [];
        });
        marks.push(h('path', { key: 'l' + si, d: d, fill: 'none', stroke: s.color, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round', opacity: 0.85 }));
        if (s.values[i] != null) marks.push(h('circle', { key: 'd' + si, cx: x(i), cy: y(s.values[i]), r: 4, fill: s.color, stroke: '#fff', strokeWidth: 2 }));
      });
      marks.push(h('line', { key: 'cross', x1: x(i), x2: x(i), y1: MT, y2: MT + PH, stroke: '#9ca3af', strokeWidth: 1.5, strokeDasharray: '6 4' }));
    }
    function pick(e) {
      var box = e.currentTarget.getBoundingClientRect();
      var px = ((e.clientX - box.left) / box.width) * W;
      sel[1](Math.max(0, Math.min(n - 1, Math.floor(((px - ML) / PW) * n))));
    }
    var readout = isBar
      ? [h('span', { key: 'v' }, h('b', { style: { color: INK } }, String(c.values[i])), ' ' + c.unit)]
      : c.series.map(function (s) {
        return h('span', { key: s.name, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
          h('i', { style: { width: 8, height: 8, borderRadius: 4, background: s.color, opacity: 0.85 } }), s.name, ' ',
          h('b', { style: { color: INK } }, s.values[i] == null ? '–' : String(s.values[i])));
      });
    var axis = { fontSize: 10.5, color: MUTED, display: 'flex', justifyContent: 'space-between', paddingLeft: (ML / W) * 100 + '%', paddingRight: (MR / W) * 100 + '%' };
    return h('div', null,
      h(Chip, { accent: isBar ? NOW + '99' : c.series[0].color + '99', title: c.labels[i] }, readout),
      h('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': c.title + ' 그래프', onPointerMove: pick, onPointerDown: pick, style: { display: 'block', touchAction: 'pan-y', cursor: 'crosshair' } }, marks),
      h('div', { style: axis }, h('span', null, c.labels[0]), n > 2 ? h('span', null, c.labels[Math.floor((n - 1) / 2)]) : null, h('span', null, c.labels[n - 1])),
      c.refs ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 6px', marginTop: 8 } },
        c.refs.map(function (r) {
          return h('span', { key: r.label, style: { display: 'inline-flex', alignItems: 'center', gap: 5, border: '1px solid #e2e8f0', borderRadius: 999, padding: '2px 8px', fontSize: 10, fontWeight: 600, color: '#475569' } },
            h('i', { style: { width: 10, height: 10, borderRadius: 3, background: rgba(r.rgb, 0.45) } }), r.label + ' ' + r.from + '~' + r.to);
        })) : null,
      c.refs ? h('p', { style: { margin: '6px 0 0', fontSize: 10.5, color: MUTED, lineHeight: 1.5, wordBreak: 'keep-all' } }, '대략적인 경험 범위(NP÷평균 심박)이며 공식 기준이 아닙니다. 개인 심박 특성·기온·코스에 따라 달라 참고용으로만 보세요.') : null);
  }

  /** 두 기간을 나란히 비교하는 가로 막대. 존 항목은 대시보드와 같은 존 색 원형 표시 */
  function Pairs(props) {
    var React = w.React, h = React.createElement, c = props.chart;
    var sel = React.useState(0), i = Math.min(sel[0], c.rows.length - 1);
    var palette = c.hr ? HR_ZONE_RGB : ZONE_RGB;
    var max = Math.max.apply(null, c.rows.map(function (r) { return Math.max(r.a, r.b); }).concat([1]));
    function rgbOf(r) { return c.zones ? palette[r.label] || BLUE_RGB : BLUE_RGB; }
    function bar(v, color, thin) { return h('div', { style: { height: thin ? 5 : 10, width: Math.max(v ? 1 : 0, (v / max) * 100) + '%', background: color, borderRadius: '0 6px 6px 0' } }); }
    var r0 = c.rows[i];
    return h('div', null,
      h(Chip, { accent: rgba(rgbOf(r0), 0.7), title: r0.label },
        h('span', { key: 'a' }, c.names[0] + ' ', h('b', { style: { color: INK } }, r0.a + c.unit)),
        h('span', { key: 'b' }, c.names[1] + ' ', h('b', { style: { color: INK } }, r0.b + c.unit))),
      h('div', { style: { display: 'flex', gap: 12, fontSize: 11, color: MUTED, marginBottom: 8 } },
        [rgba(BLUE_RGB, 0.55), PREV].map(function (col, k) {
          return h('span', { key: k, style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h('i', { style: { width: 10, height: 10, borderRadius: 3, background: col } }), c.names[k]);
        })),
      c.rows.map(function (r, k) {
        var rgb = rgbOf(r), on = k === i;
        return h('div', { key: r.label, onPointerDown: function () { sel[1](k); }, style: { display: 'grid', gridTemplateColumns: '30px 1fr 74px', alignItems: 'center', gap: 8, marginBottom: 6, cursor: 'pointer' } },
          c.zones
            ? h('span', { style: { width: 24, height: 24, borderRadius: 12, background: rgba(rgb, 0.55), border: '1px solid ' + (on ? 'rgba(0,0,0,.25)' : 'rgba(0,0,0,.08)'), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 600, color: '#1f2937' } }, r.label)
            : h('span', { style: { fontSize: 11.5, fontWeight: 700, color: INK } }, r.label),
          h('div', { style: { display: 'grid', gap: 2, padding: '3px 0', borderBottom: '1px dashed ' + GRID } }, bar(r.a, rgba(rgb, on ? 0.85 : 0.55)), bar(r.b, PREV, true)),
          h('span', { style: { fontSize: 11, color: MUTED, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } },
            h('b', { style: { color: INK } }, r.a + c.unit), ' / ' + r.b + c.unit));
      }));
  }

  /** 앞으로 7일: 요일 줄은 고정, 존별 색 막대(높이=존), 존 표시, 세션 설명은 아래로 길어진다 */
  var ZONE_H = { rest: 6, Z1: 14, Z2: 24, Z3: 34, Z4: 44, Z5: 54, Z6: 64, Z7: 72 };
  function PlanStrip(props) {
    var h = w.React.createElement, plan = props.plan, n = plan.length;
    var zones = plan.map(zoneOf);
    var row = function (key, cell) { return plan.map(function (d, i) { return h('div', { key: key + i, style: cell(d, i, zones[i]) }, null); }); };
    function cells(key, make, style) {
      return plan.map(function (d, i) { return h('div', { key: key + i, style: Object.assign({ minWidth: 0, textAlign: 'center' }, style) }, make(d, zones[i], i)); });
    }
    return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(' + n + ', minmax(0, 1fr))', columnGap: 4, rowGap: 0 } },
      cells('b', function (d, z) {
        return z === 'rest'
          ? h('div', { style: { width: '100%', height: ZONE_H.rest, background: rgba('156,163,175', 0.3), borderRadius: 3 } })
          : h('div', { style: { width: '100%', height: ZONE_H[z], background: rgba(ZONE_RGB[z], 0.55), borderRadius: '6px 6px 0 0' } });
      }, { height: 76, display: 'flex', alignItems: 'flex-end', borderBottom: '1px solid #d1d5db' }),
      cells('d', function (d) { return d.day; }, { fontSize: 12.5, fontWeight: 800, color: INK, paddingTop: 7 }),
      cells('z', function (d, z) {
        return z === 'rest'
          ? h('span', { style: { fontSize: 10.5, color: MUTED } }, '휴식')
          : h('span', { style: { width: 24, height: 24, borderRadius: 12, background: rgba(ZONE_RGB[z], 0.55), border: '1px solid rgba(0,0,0,.1)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 600, color: '#1f2937' } }, z);
      }, { paddingTop: 5, height: 29, display: 'flex', alignItems: 'center', justifyContent: 'center' }),
      cells('s', function (d) { return d.session; }, { fontSize: 10.5, color: '#374151', lineHeight: 1.4, wordBreak: 'keep-all', overflowWrap: 'anywhere', paddingTop: 4 }));
  }

  /** 설명 접기/펼치기(+ / −) */
  function Fold(props) {
    var React = w.React, h = React.createElement;
    var open = React.useState(false);
    return h('div', null,
      h('button', {
        type: 'button', 'aria-expanded': open[0],
        onClick: function (e) { e.preventDefault(); e.stopPropagation(); open[1](!open[0]); },
        style: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 40, padding: 0, border: 0, background: 'none', cursor: 'pointer', color: INK, fontSize: 13, fontWeight: 600 }
      },
        h('span', { 'aria-hidden': 'true', style: { width: 22, height: 22, borderRadius: '50%', border: '1.5px solid #9ca3af', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 } },
          h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', style: { display: 'block' } },
            h('path', { d: open[0] ? 'M1.5 6h9' : 'M6 1.5v9M1.5 6h9', stroke: INK, strokeWidth: 1.8, strokeLinecap: 'round', fill: 'none' }))),
        props.label || (open[0] ? '설명 접기' : '설명 보기')),
      open[0] ? h('p', { style: { fontSize: 13.5, color: '#374151', lineHeight: 1.75, whiteSpace: 'pre-wrap', wordBreak: 'keep-all', margin: '4px 0 0' } }, props.text) : null);
  }

  var ORDER = ['load', 'trend', 'intensity', 'efficiency', 'limiter', 'recovery', 'plan', 'run_program'];

  /** 설명이 어느 그래프 것인지: 제목 우선(key 가 없는 이전 저장 결과 대비), 없으면 key */
  var TITLE_KEYS = [['run_program', /러닝 프로그램/], ['limiter', /한계|성장 기회/], ['recovery', /회복|부상/], ['load', /부하와 피로/], ['trend', /추세/], ['intensity', /강도 분/], ['efficiency', /효율|파워 프로필/], ['plan', /7일|계획/]];
  function sectionKey(s) {
    var hit = TITLE_KEYS.filter(function (t) { return t[1].test(String((s && s.title) || '')); })[0];
    return hit ? hit[0] : s && s.key;
  }

  /** 컨디션 분석 결과: 항목마다 숫자 → 그래프 → 접을 수 있는 설명(AI 설명이 없으면 기록 기반 설명). */
  function Report(props) {
    var React = w.React, h = React.createElement, d = props.data || {};
    var isRun = props.sport === 'run';
    var user = props.userProfile || {};
    var state = React.useState(null);
    React.useEffect(function () {
      var live = true;
      ai.history(user, isRun, true).then(function (hist) {
        if (live) state[1]({ charts: buildCharts(hist, isRun), hasGarmin: hist.hasGarmin });
      });
      return function () { live = false; };
    }, [user.id, isRun]);
    var charts = (state[0] && state[0].charts) || {};
    var sections = Array.isArray(d.sections) ? d.sections : [];
    var actions = Array.isArray(d.actions) ? d.actions : [];
    var plan = Array.isArray(d.plan) ? d.plan : [];
    var used = {};
    var blocks = ORDER.map(function (key) {
      var s = sections.filter(function (x) { return sectionKey(x) === key; })[0];
      var c = charts[key];
      if (s) used[sections.indexOf(s)] = true;
      if (key === 'plan' && plan.length) c = { title: '앞으로 7일 계획', kind: 'plan' };
      return s || c ? { key: key, chart: c, section: s } : null;
    }).filter(Boolean).concat(sections.map(function (s, i) { return used[i] ? null : { key: 'x' + i, section: s }; }).filter(Boolean));
    var body = { fontSize: 13.5, color: '#374151', lineHeight: 1.75, wordBreak: 'keep-all' };
    return h('div', { style: { textAlign: 'left', marginBottom: 24 } },
      state[0] ? null : h('p', { style: { fontSize: 12, color: MUTED, textAlign: 'center' } }, '그래프를 불러오는 중입니다'),
      blocks.map(function (b) {
        var c = b.chart;
        return h('section', { key: b.key, style: { borderTop: '1px solid ' + GRID, padding: '16px 0 8px' } },
          h('div', { style: { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10, marginBottom: 10 } },
            h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 800, color: INK, wordBreak: 'keep-all' } }, c ? c.title : b.section.title),
            c && c.stat != null ? h('div', { style: { textAlign: 'right' } },
              h('div', { style: { fontSize: 24, fontWeight: 800, color: INK, lineHeight: 1.1 } }, c.stat),
              h('div', { style: { fontSize: 11, color: MUTED } }, c.statLabel)) : null),
          !c ? null : c.kind === 'plan' ? h(PlanStrip, { plan: plan }) : c.kind === 'pairs' ? h(Pairs, { chart: c }) : h(Plot, { chart: c }),
          b.section || (c && c.note) ? h(Fold, { text: b.section ? b.section.body : c.note }) : null);
      }),
      state[0] && state[0].hasGarmin && sections.length
        ? h('p', { style: { fontSize: 11.5, color: MUTED } }, '그래프에는 Garmin 기록이 포함되고, AI 설명은 Garmin 기록을 제외한 값입니다.') : null,
      actions.length ? h('div', { style: { borderTop: '1px solid ' + GRID, paddingTop: 16 } },
        h('h3', { style: { margin: '0 0 6px', fontSize: 15, fontWeight: 800, color: INK } }, '지금 할 일'),
        h('ol', { style: { margin: 0, paddingLeft: 20, listStyle: 'decimal' } },
          actions.map(function (a, i) { return h('li', { key: i, style: body }, a); }))) : null);
  }

  /** "[소제목] 본문" 형식의 인사이트를 접을 수 있는 항목으로. 형식이 아니면 그대로 표시 */
  function splitInsight(text) {
    var parts = String(text || '').split(/^\s*\[([^\]\n]{2,30})\]\s*/m);
    var items = [];
    for (var i = 1; i < parts.length; i += 2) items.push({ title: parts[i], body: (parts[i + 1] || '').trim() });
    return items.length >= 2 ? { lead: parts[0].trim(), items: items } : { lead: String(text || ''), items: [] };
  }
  function Insight(props) {
    var h = w.React.createElement, s = splitInsight(props.text);
    return h('div', null,
      s.lead ? h('p', { style: { fontSize: 14, color: '#374151', lineHeight: 1.7, whiteSpace: 'pre-wrap', wordBreak: 'keep-all', margin: 0 } }, s.lead) : null,
      s.items.map(function (it, i) { return h('div', { key: i, style: { borderTop: '1px solid ' + GRID } }, h(Fold, { label: it.title, text: it.body })); }));
  }

  ai.Report = Report;
  ai.Insight = Insight;
  ai.charts = { buildCharts: buildCharts, percent: percent, dailyLoad: dailyLoad, splitInsight: splitInsight, sectionKey: sectionKey, zoneOf: zoneOf };
})(window);
