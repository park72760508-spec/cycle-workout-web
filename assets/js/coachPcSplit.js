/**
 * Coach PC 분할 화면(2026-12-11)
 * 정지 버튼 오른쪽 '분할' ON/OFF. ON 이면 속도계 그리드를 숨기고 휴대폰 Coach 모니터 대시보드의 참석자 카드(coachm-mcard)를
 * 접속자 수에 맞춰 화면에 가득 차게 크게 표시. 카드 값·색은 휴대폰과 같은 함수(window.coachmMonitorCardModel).
 * 랭킹 전광판을 펼치면 그 왼쪽 영역만 쓰고(--crb-w), 접으면 넓혀서 다시 배치.
 */
(function () {
  'use strict';
  var SCREEN = 'bluetoothTrainingCoachScreen', LS = 'coachPcSplitOn';
  var on = (function () { try { return localStorage.getItem(LS) === '1'; } catch (e) { return false; } })();
  var timer = 0, sig = '', layoutSig = '';
  function $(id) { return document.getElementById(id); }
  function pms() {
    var a = (window.bluetoothCoachState || {}).powerMeters;
    return (Array.isArray(a) ? a : []).filter(function (p) { return p && p.userName; });
  }

  /** N 장을 W×H 에 넣을 때 카드가 가장 크게 되는 열 수(카드 폭 ≥ 높이×0.85 — 숫자가 잘리지 않는 비율) */
  function bestLayout(N, W, H, gap) {
    var best = { c: 1, r: 1, h: 0 };
    for (var c = 1; c <= N; c++) {
      var r = Math.ceil(N / c);
      var cw = (W - (c - 1) * gap) / c, ch = (H - (r - 1) * gap) / r;
      var h = Math.min(ch, cw / 0.85);
      if (h > best.h + 0.5) best = { c: c, r: r, h: h };
    }
    return best;
  }

  function ensure() {
    var grid = $('bluetoothCoachPowerMeterGrid');
    if (!grid) return null;
    var box = $('coachPcSplit');
    if (!box) {
      box = document.createElement('div');
      box.id = 'coachPcSplit';
      box.className = 'coach-split';
      box.setAttribute('role', 'list');
      box.setAttribute('aria-label', '참석자 분할 화면');
      grid.parentNode.insertBefore(box, grid.nextSibling);
    }
    var stop = $('btnStopTrainingBluetoothCoach');
    if (stop && !$('btnSplitBluetoothCoach')) {
      var b = document.createElement('button');
      b.type = 'button'; b.id = 'btnSplitBluetoothCoach';
      b.className = 'enhanced-control-btn coach-split-btn';
      b.title = '분할 화면'; b.setAttribute('aria-label', '분할 화면 켜기/끄기');
      b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg><span class="coach-split-btn__st"></span>';
      b.addEventListener('click', function () { set(!on); });
      stop.parentNode.insertBefore(b, stop.nextSibling);
    }
    return box;
  }

  function card(pm) {
    return '<div class="coachm-mcard" role="listitem" data-track="' + String(pm.id).replace(/"/g, '') + '">' +
      '<div class="coachm-mcard__head"><span class="coachm-mcard__no"></span><span class="coachm-mcard__name"></span></div>' +
      '<div class="coachm-mcard__power"><b class="coachm-mcard__pw"></b><small>W</small></div>' +
      '<div class="coachm-mcard__stats">' +
      '<div class="coachm-mcard__row"><i>LAP</i><b class="coachm-mcard__lap"></b></div>' +
      '<div class="coachm-mcard__row"><i>RPM</i><b class="coachm-mcard__rpm"></b></div>' +
      '<div class="coachm-mcard__row"><i>BPM</i><b class="coachm-mcard__bpm"></b></div>' +
      '</div></div>';
  }

  function render() {
    var box = ensure();
    if (!box || !on) return;
    var list = pms(), model = window.coachmMonitorCardModel;
    var s = list.map(function (p) { return p.id; }).join(',');
    if (s !== sig) {
      sig = s; layoutSig = '';
      box.innerHTML = list.length ? list.map(card).join('') : '<div class="coach-split__empty">접속한 참가자가 없습니다</div>';
    }
    if (!list.length) return;
    // 크기: 접속자 수·영역(전광판 펼침/접힘 포함)이 바뀔 때만 다시 계산
    var cs = getComputedStyle(box);
    var W = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    var H = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var ls = list.length + '|' + Math.round(W) + '|' + Math.round(H);
    if (ls !== layoutSig && W > 0 && H > 0) {
      layoutSig = ls;
      var gap = Math.max(6, Math.min(14, Math.round(Math.min(W, H) * 0.012)));
      var L = bestLayout(list.length, W, H, gap);
      box.style.gap = gap + 'px';
      box.style.gridTemplateColumns = 'repeat(' + L.c + ', minmax(0, 1fr))';
      box.style.gridTemplateRows = 'repeat(' + L.r + ', minmax(0, 1fr))';
      box.style.setProperty('--u', (L.h / 100).toFixed(3) + 'px');
    }
    var cards = box.querySelectorAll('.coachm-mcard');
    list.forEach(function (pm, i) {
      var el = cards[i]; if (!el || !model) return;
      var m = model(pm);
      var cls = 'coachm-mcard coachm-mcard--' + m.state;
      if (el.className !== cls) el.className = cls;
      var put = function (q, t) { var x = el.querySelector(q); if (x && x.textContent !== t) x.textContent = t; };
      put('.coachm-mcard__no', String(pm.id));
      put('.coachm-mcard__name', String(pm.userName));
      put('.coachm-mcard__pw', m.pw);
      put('.coachm-mcard__lap', m.lap);
      put('.coachm-mcard__rpm', m.rpm);
      put('.coachm-mcard__bpm', m.bpm);
    });
  }

  function apply() {
    var scr = $(SCREEN);
    ensure();
    if (scr) scr.classList.toggle('coach-split-on', on);
    var b = $('btnSplitBluetoothCoach');
    if (b) {
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var t = b.querySelector('.coach-split-btn__st'); if (t) t.textContent = on ? 'ON' : 'OFF';
    }
    sig = ''; layoutSig = '';
    if (timer) { clearInterval(timer); timer = 0; }
    if (on) {
      render();
      timer = setInterval(function () {
        var s2 = $(SCREEN);
        if (s2 && getComputedStyle(s2).display !== 'none') render();
      }, 300);
    }
  }
  function set(v) {
    on = !!v;
    try { localStorage.setItem(LS, on ? '1' : '0'); } catch (e) {}
    apply();
  }
  window.coachPcSplitToggle = function () { set(!on); };
  window.addEventListener('resize', function () { layoutSig = ''; });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
})();
