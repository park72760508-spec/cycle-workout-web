/**
 * 레벨 표시(육각 엠블럼 + 단계 게이지) — 분석 화면 헤더와 랭킹 프로필 팝업 공용.
 * CYCLE: FTP W/kg 6단계 (경계값 = index.html getWkgGradeInfo)
 * RUN: 10k 페이스 7단계 (경계값 = runDashboardPace.js RUN_HEXAGON_PACE_TIER_CUTOFFS)
 * 두 대조는 scripts/diag/wkg-level-check.cjs
 */
(function (w) {
  'use strict';

  var CYCLE = [
    { key: 'novice', label: '입문', min: 0, color: '#eab308', ink: '#854d0e' },
    { key: 'beginner', label: '초급', min: 2.5, color: '#65a30d', ink: '#3f6212' },
    { key: 'intermediate', label: '중급', min: 3.2, color: '#7c3aed', ink: '#5b21b6' },
    { key: 'advanced', label: '상급', min: 3.7, color: '#ea580c', ink: '#9a3412' },
    { key: 'elite', label: '엘리트', min: 4.2, color: '#dc2626', ink: '#991b1b' },
    { key: 'pro', label: 'PRO', min: 5.0, color: '#17171a', ink: '#17171a' }
  ];
  /* 느린 단계부터. max = 그 단계에 들어가는 가장 느린 페이스(초/km) */
  var RUN = [
    { key: 'C6', label: '레벨G', max: Infinity, color: '#9ca3af', ink: '#4b5563' },
    { key: 'C5', label: '레벨F', max: 480, color: '#3b82f6', ink: '#1d4ed8' },
    { key: 'C4', label: '레벨E', max: 420, color: '#22c55e', ink: '#15803d' },
    { key: 'C3', label: '레벨D', max: 360, color: '#eab308', ink: '#854d0e' },
    { key: 'C2', label: '레벨C', max: 300, color: '#f97316', ink: '#9a3412' },
    { key: 'C1', label: '레벨B', max: 270, color: '#ef4444', ink: '#991b1b' },
    { key: 'HC', label: '레벨A', max: 240, color: '#8b5cf6', ink: '#5b21b6' }
  ];

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function model(levels, index, hasValue, fill, value, unit, nextText) {
    return {
      levels: levels,
      index: index,
      level: levels[index],
      hasValue: hasValue,
      fill: fill,
      value: value,
      unit: unit,
      nextText: nextText
    };
  }

  /** @param {string} [basis] 값의 출처 표시 — '20분'(랭킹보드) 또는 'FTP'(프로필) */
  function cycle(wkg, basis) {
    var v = Number(wkg) || 0;
    var unit = (basis ? basis + ' ' : '') + 'W/kg';
    if (!(v > 0)) return model(CYCLE, 0, false, 0, '-', unit, 'FTP·체중 입력 필요');
    var i = 0;
    while (i < CYCLE.length - 1 && v >= CYCLE[i + 1].min) i++;
    var next = CYCLE[i + 1];
    /* 올림: 표시한 만큼 올리면 실제로 다음 등급이 되도록 */
    var remain = next ? Math.ceil((next.min - v) * 100 - 1e-6) / 100 : 0;
    return model(
      CYCLE, i, true,
      next ? clamp01((v - CYCLE[i].min) / (next.min - CYCLE[i].min)) : 1,
      v.toFixed(2), unit,
      next ? next.label + '까지 +' + remain.toFixed(2) : '최고 레벨'
    );
  }

  function run(paceSec) {
    var s = Number(paceSec);
    if (!(s > 0) || !isFinite(s)) return model(RUN, 0, false, 0, '-', '10k /km', '10k 페이스 기록 없음');
    var i = 0;
    while (i < RUN.length - 1 && s <= RUN[i + 1].max) i++;
    var next = RUN[i + 1];
    var slow = i === 0 ? RUN[1].max + 120 : RUN[i].max;
    var shown = Math.round(s);
    return model(
      RUN, i, true,
      next ? clamp01((slow - s) / (slow - next.max)) : 1,
      Math.floor(shown / 60) + ':' + ('0' + (shown % 60)).slice(-2), '10k /km',
      next ? next.label + '까지 ' + Math.ceil(s - next.max - 1e-6) + '초 단축' : '최고 레벨'
    );
  }

  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 단계 바: 지난 단계는 채움, 현재 단계는 다음 단계까지의 진행만큼 채움 */
  function ladderHtml(m, aria) {
    var steps = m.levels.map(function (step, i) {
      var width = !m.hasValue || i > m.index ? 0 : (i < m.index ? 1 : m.fill);
      return '<span class="wkg-level-step' + (m.hasValue && i === m.index ? ' is-current' : '') +
        '" style="--step:' + step.color + '"><i style="width:' + (width * 100) + '%"></i></span>';
    }).join('');
    return '<div class="wkg-level-ladder" ' + (aria ? 'role="img" aria-label="' + aria + '"' : 'aria-hidden="true"') +
      ' style="grid-template-columns:repeat(' + m.levels.length + ',minmax(0,1fr))">' + steps + '</div>';
  }

  /** @param {{name?: string, role?: string}} [who] 없으면 이름 줄 생략(팝업) */
  function html(m, who) {
    var lv = m.level;
    var color = m.hasValue ? lv.color : '#94a3b8';
    var ink = m.hasValue ? lv.ink : '#475569';
    var chip = m.hasValue ? 'Lv.' + (m.index + 1) + ' ' + lv.label : '레벨 미측정';
    var aria = m.hasValue
      ? m.levels.length + '단계 중 ' + (m.index + 1) + '단계 ' + lv.label + ', ' + m.value + ' ' + m.unit + ', ' + m.nextText
      : '레벨 미측정';
    return '<div class="wkg-level wkg-level--' + lv.key + '" style="--lv:' + color + ';--lv-ink:' + ink + '">' +
      '<div class="wkg-level-emblem" aria-hidden="true"><div class="wkg-level-emblem-core">' +
      '<strong>' + m.value + '</strong><span>' + m.unit + '</span></div></div>' +
      '<div class="wkg-level-body">' +
      (who ? '<div class="wkg-level-who"><span class="wkg-level-name">' + esc(who.name) +
        '</span><span class="wkg-level-role">' + esc(who.role) + '</span></div>' : '') +
      '<div class="wkg-level-rank"><span class="wkg-level-chip">' + chip + '</span>' +
      '<span class="wkg-level-next">' + m.nextText + '</span></div>' +
      ladderHtml(m, aria) + '</div></div>';
  }

  /** 팝업 슬롯 채우기. m 이 null 이면 숨김 */
  function fill(slotId, m) {
    var slot = w.document.getElementById(slotId);
    if (!slot) return;
    slot.innerHTML = m && m.hasValue ? html(m) : '';
    slot.classList.toggle('hidden', !slot.innerHTML);
  }

  var cache = {};

  /** 랭킹보드 20분 파워 W/kg. 기록 없음·비공개·조회 실패는 null (10분 캐시, 실패는 캐시 안 함) */
  function fetch20(userId) {
    var id = String(userId || '');
    if (!id) return Promise.resolve(null);
    var hit = cache[id];
    if (hit && Date.now() - hit.at < 600000) return hit.p;
    var rpc = typeof w.stelvioSupabaseRpc === 'function'
      ? Promise.resolve(w.stelvioSupabaseRpc)
      : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
    var p = rpc.then(function (call) { return call('fn_user_wkg_level', { p_user_id: id }); })
      .then(function (v) { return Number(v) > 0 ? Number(v) : null; })
      .catch(function (e) {
        delete cache[id];
        console.warn('[level] 20분 파워 조회 실패:', e && e.message);
        return null;
      });
    cache[id] = { at: Date.now(), p: p };
    return p;
  }

  /** 랭킹 팝업: 랭킹보드 기록이 있을 때만 표시 */
  function fillCyclePopup(slotId, userId, isStale) {
    fill(slotId, null);
    fetch20(userId).then(function (wkg) {
      if (!isStale()) fill(slotId, wkg ? cycle(wkg, '20분') : null);
    });
  }

  /* ───── 훈련 화면 좌상단: 원래 이름 칩의 크기는 그대로 두고 투명 레벨 버튼을 덮어 그림 ───── */
  /** 어두운 훈련 화면에서 쓰는 레벨 색. PRO 의 검정은 배경에 묻혀 금색. 미측정은 '' */
  function toneOf(m) {
    if (!m || !m.hasValue) return '';
    return m.level.key === 'pro' ? '#e8c14a' : m.level.color;
  }

  /** 칩 내용 + 헤더 아래 구분선 색(미측정이면 원래 빨강) */
  function drawChip(wrap, over, name, m) {
    over.innerHTML = chipHtml(name, m);
    var tone = toneOf(m);
    if (tone) wrap.parentNode.style.setProperty('--lv-line', tone);
    else wrap.parentNode.style.removeProperty('--lv-line');
  }

  function chipHtml(name, m) {
    var has = !!(m && m.hasValue);
    var shown = has ? m : cycle(0);
    var tone = toneOf(m) || '#94a3b8';
    /* 등급명 없이 2줄: 이름 + W/kg(레벨 색) / 6단계 바 */
    return '<b class="lvc-back" aria-hidden="true">&lsaquo;</b>' +
      '<b class="lvc-text wkg-level--' + shown.level.key + '" style="--lv:' + tone + '">' +
      '<b class="lvc-line"><b class="lvc-name">' + esc(name) + '</b>' +
      '<b class="lvc-val">' + (has ? m.value + '<small>W/kg</small>' : '-') + '</b></b>' +
      ladderHtml(shown) + '</b>';
  }

  function readCurrentUser() {
    if (w.currentUser && w.currentUser.id) return w.currentUser;
    try {
      return JSON.parse(w.localStorage.getItem('currentUser') || 'null') || {};
    } catch (e) {
      return {};
    }
  }

  function profileWkg(u) {
    var ftp = Number(u && u.ftp) || 0;
    var kg = Number(u && u.weight) || 0;
    return ftp > 0 && kg > 0 ? ftp / kg : 0;
  }

  var CHIPS = [
    {
      screen: 'mobileDashboardScreen',
      wrap: 'mobile-dashboard-user-name-wrap',
      name: 'mobile-dashboard-user-name',
      who: function () {
        var u = readCurrentUser();
        return { id: u.id, fallback: profileWkg(u) };
      }
    },
    {
      screen: 'rrMobileScreen',
      wrap: 'rrm-dashboard-user-name-wrap',
      name: 'rrm-dashboard-user-name',
      who: function () {
        var u = readCurrentUser();
        return { id: u.id, fallback: profileWkg(u) };
      }
    },
    {
      screen: 'bluetoothIndividualScreen',
      wrap: 'indiv-bluetooth-user-name-wrap',
      name: 'indiv-bluetooth-dashboard-user-name',
      who: function () {
        /* 그룹훈련 참가자 정보(bluetoothIndividual.js 전역) 우선 */
        var info = typeof currentUserInfo !== 'undefined' && currentUserInfo ? currentUserInfo : {};
        var me = readCurrentUser();
        var id = info.userId || me.id;
        return { id: id, fallback: profileWkg(info) || (String(id) === String(me.id) ? profileWkg(me) : 0) };
      }
    }
  ];

  function renderChip(cfg) {
    var doc = w.document;
    var screen = doc.getElementById(cfg.screen);
    var wrap = doc.getElementById(cfg.wrap);
    var nameEl = doc.getElementById(cfg.name);
    if (!screen || !wrap || !nameEl || !screen.getClientRects().length) return;
    var who = cfg.who();
    var name = nameEl.textContent;
    var key = [who.id, name, who.fallback].join('|');
    if (wrap.getAttribute('data-lv-key') === key) return;
    wrap.setAttribute('data-lv-key', key);
    var over = wrap.querySelector('.lvc');
    if (!over) {
      over = doc.createElement('em');
      over.className = 'lvc';
      wrap.appendChild(over);
      wrap.classList.add('has-lv');
    }
    drawChip(wrap, over, name, who.fallback ? cycle(who.fallback) : null);
    fetch20(who.id).then(function (wkg) {
      if (wrap.getAttribute('data-lv-key') !== key || !wkg) return;
      drawChip(wrap, over, name, cycle(wkg));
    });
  }

  function watchChips() {
    CHIPS.forEach(function (cfg) {
      var screen = w.document.getElementById(cfg.screen);
      var nameEl = w.document.getElementById(cfg.name);
      if (!screen || !nameEl) return;
      var run = function () { renderChip(cfg); };
      new MutationObserver(run).observe(nameEl, { childList: true, characterData: true, subtree: true });
      new MutationObserver(run).observe(screen, { attributes: true, attributeFilter: ['class', 'style'] });
      run();
    });
  }

  if (w.document && typeof MutationObserver === 'function') {
    if (w.document.readyState === 'loading') w.document.addEventListener('DOMContentLoaded', watchChips);
    else watchChips();
  }

  /** 컨디션별 강도 보정 팝업 머리: 엠블럼·6칸 바·배지를 현재 사용자 레벨로 채운다(20분 파워 우선, 없으면 프로필 FTP) */
  function fillRpeHead() {
    var head = w.document.getElementById('rpeLevelHead');
    if (!head) return;
    var u = readCurrentUser();
    var paint = function (wkg, basis) {
      var m = cycle(wkg, basis);
      head.className = 'wkg-level rpe-level-head wkg-level--' + m.level.key;
      head.style.setProperty('--lv', m.hasValue ? m.level.color : '#94a3b8');
      head.style.setProperty('--lv-ink', m.hasValue ? m.level.ink : '#475569');
      var set = function (id, v) { var el = w.document.getElementById(id); if (el) el.textContent = v; };
      set('rpeLevelValue', m.value);
      set('rpeLevelUnit', m.unit);
      set('rpeLevelChip', m.hasValue ? 'Lv.' + (m.index + 1) + ' ' + m.level.label : '레벨 미측정');
      set('rpeLevelNext', m.nextText);
      var slot = w.document.getElementById('rpeLevelLadder');
      if (slot) slot.innerHTML = ladderHtml(m, m.hasValue ? m.levels.length + '단계 중 ' + (m.index + 1) + '단계 ' + m.level.label : '레벨 미측정');
    };
    paint(profileWkg(u), 'FTP');
    // 제목 글자 폭을 6칸 바 폭에 맞춘다(10px 로 폭을 재서 비례 계산)
    var title = w.document.getElementById('rpeLevelTitle'), bar = w.document.getElementById('rpeLevelLadder');
    if (title && bar) {
      var fit = function () {
        var barW = bar.getBoundingClientRect().width;
        title.style.cssText += ';display:inline-block;white-space:nowrap;font-size:10px';
        var textW = title.getBoundingClientRect().width;
        if (barW > 0 && textW > 0) title.style.fontSize = Math.max(11, Math.min(40, 10 * barW / textW)) + 'px';
      };
      fit();
      w.requestAnimationFrame(fit);
    }
    if (u && u.id) fetch20(u.id).then(function (v) { if (v) paint(v, '20분'); });
  }

  var api = { fillRpeHead: fillRpeHead, cycle: cycle, run: run, html: html, fill: fill, fetch20: fetch20, fillCyclePopup: fillCyclePopup, chipHtml: chipHtml, toneOf: toneOf, CYCLE: CYCLE, RUN: RUN };
  w.stelvioLevel = api;
})(window);
