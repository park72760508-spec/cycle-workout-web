/**
 * 자유 훈련(워크아웃 없이 기록만) — 2026-12-05
 * 기존 훈련 엔진(타이머·일시정지·저장)을 그대로 쓰기 위해 긴 1구간짜리 가상 워크아웃을 만들고,
 * 세그먼트 그래프 자리에는 파워·심박 실시간 그래프를 그린다. 목표 파워·ERG·구간 건너뛰기는 없다.
 */
(function () {
  var BASE_SEC = 3600;
  var GAP_SEC = 5;
  var CANVAS = { mobileIndividualSegmentGraph: 'mobileDashboardScreen', trainingSegmentGraph: 'trainingScreen' };
  var power = [], hr = [], lastSec = 0, timer = null, lastDraw = 0;

  function on() { return !!(window.currentWorkout && window.currentWorkout.freeRide); }
  function reset() { power = []; hr = []; lastSec = 0; lastDraw = 0; }
  function axisMax(elapsed) { return Math.max(BASE_SEC, Math.floor(elapsed) || 0); }

  function record(sec, p, h) {
    sec = Math.max(0, Math.floor(sec) || 0);
    if (sec < lastSec) reset(); // 새로 시작
    lastSec = sec;
    power[sec] = Math.max(0, Math.round(p) || 0);
    if (h > 0) hr[sec] = Math.round(h);
  }

  /** step 초 단위 평균 [[초, 값], ...] — 긴 끊김은 null 로 선을 나눈다 */
  function series(data, step) {
    var out = [], prev = -1;
    for (var s = 0; s < data.length; s += step) {
      var sum = 0, n = 0;
      for (var i = s; i < s + step && i < data.length; i++) {
        if (data[i] !== undefined) { sum += data[i]; n++; }
      }
      if (!n) continue;
      if (prev >= 0 && s - prev > Math.max(GAP_SEC, step)) out.push(null);
      out.push([s, sum / n]);
      prev = s;
    }
    return out;
  }

  function clock(sec) {
    var m = Math.floor(sec / 60);
    return m < 60 ? m + '분' : Math.floor(m / 60) + ':' + ('0' + (m % 60)).slice(-2);
  }

  function start() {
    reset();
    window.currentWorkout = {
      freeRide: true, id: '', title: '자유 훈련',
      segments: [{ label: '자유 훈련', segment_type: 'free', target_type: 'ftp_pct', target_value: 0, duration_sec: 86400 }]
    };
    window.liveData = window.liveData || {};
    window.liveData.targetPower = 0;
    if (!timer) timer = setInterval(tick, 1000);
  }

  function activeCanvas() {
    for (var id in CANVAS) {
      var screen = document.getElementById(CANVAS[id]);
      if (screen && screen.classList.contains('active')) return id;
    }
    return null;
  }

  /** 그래프를 가리는 구간 안내 문구·마스코트 숨김(해제 시 원복) */
  function hideOverlays(hide) {
    ['mobile-segment-info', 'segmentGraphMascotLayer'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = hide ? 'none' : '';
    });
  }

  function state(canvasId) {
    return (canvasId === 'trainingSegmentGraph' ? window.trainingState : window.mobileTrainingState) || {};
  }

  function tick() {
    var id = activeCanvas();
    // 워크아웃을 골랐거나 훈련 화면을 벗어나면 가상 워크아웃 정리
    if (!on() || !id) {
      if (on()) window.currentWorkout = null;
      clearInterval(timer);
      timer = null;
      hideOverlays(false);
      return;
    }
    var st = state(id);
    if (!st.timerId || st.paused) return;
    var live = window.liveData || {};
    record(st.elapsedSec,
      window.get3SecondAveragePower ? window.get3SecondAveragePower() : live.power,
      Number(live.heartRate) || 0);
    draw(id);
  }

  /** drawSegmentGraph 대신 그린다. 자유 훈련의 훈련 화면 캔버스가 아니면 false */
  function draw(canvasId) {
    if (!on() || !CANVAS[canvasId]) return false;
    var canvas = document.getElementById(canvasId);
    var box = canvas && canvas.parentElement;
    if (!box || document.hidden) return true;
    if (Date.now() - lastDraw < 500) return true; // 펄스 애니메이션의 10Hz 호출 억제
    var css = window.getComputedStyle(box);
    var w = box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    if (!(w > 0)) return true;
    lastDraw = Date.now();
    // 태블릿 컨테이너는 높이가 캔버스를 따라가므로 너비 비율로 정한다
    var h = canvasId === 'trainingSegmentGraph'
      ? Math.max(140, Math.min(320, Math.round(w * 0.3)))
      : Math.max(100, Math.min(400, box.clientHeight || 100));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    hideOverlays(true);

    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var L = 34, R = 30, T = 20, B = 18, cw = w - L - R, ch = h - T - B;
    var elapsed = Number(state(canvasId).elapsedSec) || 0;
    var xMax = axisMax(Math.max(elapsed, lastSec));
    var ftp = Number(window.userFTP) || Number(window.currentUser && window.currentUser.ftp) || 200;
    var pPeak = 0, hPeak = 0;
    power.forEach(function (v) { if (v > pPeak) pPeak = v; });
    hr.forEach(function (v) { if (v > hPeak) hPeak = v; });
    var pMax = Math.ceil(Math.max(ftp * 1.5, pPeak * 1.1) / 50) * 50;
    var hMin = 60, hMax = Math.max(200, Math.ceil(hPeak / 10) * 10);
    function x(s) { return L + (s / xMax) * cw; }
    function yP(v) { return T + ch - (v / pMax) * ch; }
    function yH(v) { return T + ch - (Math.max(0, v - hMin) / (hMax - hMin)) * ch; }

    ctx.font = '600 10px "Barlow Semi Condensed", "Noto Sans KR", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gy = T + ch - (ch * g) / 4;
      ctx.strokeStyle = 'rgba(255,255,255,.09)';
      ctx.beginPath(); ctx.moveTo(L, gy); ctx.lineTo(L + cw, gy); ctx.stroke();
      if (g % 2) continue;
      ctx.fillStyle = '#7dd3fc'; ctx.textAlign = 'right';
      ctx.fillText(String(Math.round((pMax * g) / 4)), L - 5, gy);
      ctx.fillStyle = '#ff8a9a'; ctx.textAlign = 'left';
      ctx.fillText(String(Math.round(hMin + ((hMax - hMin) * g) / 4)), L + cw + 5, gy);
    }
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    for (var q = 0; q <= 4; q++) {
      ctx.textAlign = q === 0 ? 'left' : q === 4 ? 'right' : 'center';
      ctx.fillText(clock((xMax * q) / 4), x((xMax * q) / 4), T + ch + 10);
    }
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,140,0,.75)';
    ctx.beginPath(); ctx.moveTo(L, yP(ftp)); ctx.lineTo(L + cw, yP(ftp)); ctx.stroke();
    ctx.setLineDash([]);

    var step = Math.max(1, Math.ceil(xMax / Math.max(1, cw)));
    function plot(data, y, color, fill) {
      var run = [];
      function flush() {
        if (!run.length) return;
        ctx.beginPath();
        run.forEach(function (pt, i) { ctx[i ? 'lineTo' : 'moveTo'](x(pt[0]), y(pt[1])); });
        ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.stroke();
        if (fill) {
          ctx.lineTo(x(run[run.length - 1][0]), T + ch);
          ctx.lineTo(x(run[0][0]), T + ch);
          ctx.fillStyle = fill; ctx.fill();
        }
        run = [];
      }
      series(data, step).forEach(function (pt) { if (pt) run.push(pt); else flush(); });
      flush();
    }
    plot(power, yP, '#22d3ee', 'rgba(34,211,238,.18)');
    plot(hr, yH, '#ff4d67');

    var running = lastSec > 0 || power.length > 0;
    ctx.textAlign = 'left'; ctx.fillStyle = '#22d3ee';
    ctx.fillText('파워 ' + (running ? power[lastSec] : '-') + ' W', L, 9);
    ctx.textAlign = 'right'; ctx.fillStyle = '#ff4d67';
    ctx.fillText('심박 ' + (hr[lastSec] || '-') + ' bpm', L + cw, 9);
    return true;
  }

  window.stelvioFreeRide = { on: on, start: start, draw: draw, axisMax: axisMax, record: record, series: series, reset: reset };
})();
