/**
 * 커뮤니티 허브 1단계 — 라운지 이미지 버튼 + 공개 코스 + 최신 매물 (읽기 전용).
 * 설계: docs/superpowers/specs/2026-12-11-community-hub-design.md
 */
(function () {
  'use strict';

  var SERVICE_URL = '../market/marketService.js?v=20261023thumb'; // marketScreen.js와 같은 모듈(캐시 공유)
  var TABS = [
    { id: 'cycle', cls: 'cycle', label: 'CYCLE', sub: '라이딩 · 업힐 · 장비', img: 'assets/img/cycling.png' },
    { id: 'run', cls: 'run', label: 'RUN', sub: '러닝 · 대회 · 신발', img: 'assets/img/running.png' },
    { id: 'route', cls: 'route', label: '루트맵', sub: '코스 · 내비 · 대중교통', mask: true },
    { id: 'market', cls: 'market', label: '중고랜드', sub: '사고 팔기', mask: true }
  ];
  var state = { tab: 'all', svc: null, cache: { courses: null, items: {}, feed: {} } };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function maskName(n) { n = String(n || '라이더').trim(); return n.charAt(0) + '**'; }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }

  function loadSvc() {
    if (state.svc) return Promise.resolve(state.svc);
    return import(SERVICE_URL).then(function (m) { state.svc = m; return m; });
  }


  function rpc(name, args) {
    var fn = window.stelvioSupabaseRpc ? Promise.resolve(window.stelvioSupabaseRpc)
      : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
    return fn.then(function (f) { return f(name, args); });
  }
  function toast(m) { if (typeof window.showToast === 'function') window.showToast(m); }

  // Google encoded polyline(정밀도 5) → 카드 지도용 SVG 경로
  function decodePoly(str) {
    var pts = [], i = 0, lat = 0, lng = 0;
    while (i < str.length) {
      for (var k = 0; k < 2; k++) {
        var sh = 0, res = 0, b;
        do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << sh; sh += 5; } while (b >= 32 && i < str.length);
        var d = (res & 1) ? ~(res >> 1) : (res >> 1);
        if (k === 0) lat += d; else lng += d;
      }
      pts.push([lat / 1e5, lng / 1e5]);
    }
    return pts;
  }
  function routeSvg(poly, sport) {
    var color = sport === 'run' ? '#ff7a3d' : '#2f6bff';
    var pts = poly ? decodePoly(poly) : [];
    if (pts.length < 2) return '<div class="ch-rec__nomap ch-rec__nomap--' + sport + '"></div>';
    if (pts.length > 160) { var st = (pts.length - 1) / 159; pts = Array.apply(null, { length: 160 }).map(function (_, n) { return pts[Math.round(n * st)]; }); }
    var la = pts.map(function (q) { return q[0]; }), lo = pts.map(function (q) { return q[1]; });
    var minLa = Math.min.apply(null, la), maxLa = Math.max.apply(null, la), minLo = Math.min.apply(null, lo), maxLo = Math.max.apply(null, lo);
    var cosLat = Math.cos((minLa + maxLa) / 2 * Math.PI / 180);
    var w = Math.max((maxLo - minLo) * cosLat, 1e-6), h = Math.max(maxLa - minLa, 1e-6);
    var W = 268, H = 150, pad = 22, sc = Math.min((W - pad * 2) / w, (H - pad * 2) / h);
    var ox = (W - w * sc) / 2, oy = (H - h * sc) / 2;
    var xy = pts.map(function (q) { return [ox + (q[1] - minLo) * cosLat * sc, oy + (maxLa - q[0]) * sc]; });
    var d = 'M' + xy.map(function (q) { return q[0].toFixed(1) + ' ' + q[1].toFixed(1); }).join('L');
    var a = xy[0], z = xy[xy.length - 1];
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + a[0].toFixed(1) + '" cy="' + a[1].toFixed(1) + '" r="6" fill="#16b079" stroke="#fff" stroke-width="2.5"/>' +
      '<circle cx="' + z[0].toFixed(1) + '" cy="' + z[1].toFixed(1) + '" r="6" fill="#ff5a4f" stroke="#fff" stroke-width="2.5"/></svg>';
  }
  function paceText(kmh) {
    kmh = Number(kmh); if (!(kmh > 0)) return '-';
    var sec = Math.round(3600 / kmh);
    return Math.floor(sec / 60) + "'" + ('0' + (sec % 60)).slice(-2) + '"';
  }
  function dayText(d) {
    if (!d) return '';
    var diff = Math.round((new Date(new Date().toDateString()) - new Date(String(d).slice(0, 10) + 'T00:00:00')) / 864e5);
    return diff <= 0 ? '오늘' : diff === 1 ? '어제' : diff + '일 전';
  }
  function num(v, f) { v = Number(v); return v > 0 ? v.toFixed(f) : '-'; }

  function recStats(r) {
    return r.sport === 'run'
      ? [[num(r.distance_km, 1), 'km', '거리'], [paceText(r.avg_speed_kmh), '', '페이스 /km'], [r.elevation_gain_m > 0 ? Math.round(r.elevation_gain_m) : '-', 'm', '고도']]
      : [[num(r.distance_km, 1), 'km', '거리'], [r.elevation_gain_m > 0 ? Number(Math.round(r.elevation_gain_m)).toLocaleString('ko-KR') : '-', 'm', '획득고도'], [num(r.avg_speed_kmh, 1), '', '평속 km/h']];
  }

  function feedHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) {
      return '<div class="ch-empty-card"><strong>이번 주 첫 자랑의 주인공이 되어 보세요</strong>' +
        '<p>저장한 주행 기록이 지도와 숫자가 담긴 카드로 만들어져요.</p><button type="button" class="ch-btn" data-act="post">기록 자랑하기</button></div>';
    }
    return '<div class="ch-rail">' + list.map(function (r, i) {
      var st = recStats(r);
      return '<article class="ch-rec">' +
        '<div class="ch-rec__map ch-rec__map--' + r.sport + '">' + routeSvg(r.polyline, r.sport) +
          '<span class="ch-rec__sport">' + (r.sport === 'run' ? 'RUN' : 'CYCLE') + '</span>' +
          (i < 3 && r.clap_count > 0 ? '<span class="ch-rec__rank">' + (i + 1) + '</span>' : '') + '</div>' +
        '<div class="ch-rec__body"><div class="ch-rec__who">' + esc(r.owner_name) + '님 · ' + dayText(r.activity_date) + '</div>' +
          '<strong class="ch-rec__title">' + esc(r.title) + '</strong>' +
          '<div class="ch-rec__stats">' + st.map(function (x) { return '<div><b>' + x[0] + '<small>' + x[1] + '</small></b><i>' + x[2] + '</i></div>'; }).join('') + '</div>' +
          (r.comment ? '<p class="ch-rec__cmt">' + esc(r.comment) + '</p>' : '') +
          '<div class="ch-rec__foot"><button type="button" class="ch-clap" data-act="clap" data-id="' + r.id + '" aria-pressed="' + !!r.clapped + '"' + (r.is_mine ? ' disabled title="내 기록"' : '') + '>👏 <span>' + (r.clap_count || 0) + '</span></button>' +
          (r.is_mine ? '<button type="button" class="ch-link" data-act="unpost" data-id="' + r.id + '">내리기</button>' : '') + '</div></div></article>';
    }).join('') + '</div>';
  }

  function openPostSheet() {
    var el = $('communityHubScreen');
    var old = $('chSheet'); if (old) old.remove();
    var sh = document.createElement('div');
    sh.id = 'chSheet'; sh.className = 'ch-sheet';
    sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="기록 자랑하기">' +
      '<div class="ch-sheet__head"><h3>어떤 기록을 자랑할까요?</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
      '<input id="chComment" class="ch-input" maxlength="140" placeholder="한마디 남기기 (선택)" />' +
      '<div id="chRecList" class="ch-sheet__list"><div class="ch-empty">기록을 불러오는 중…</div></div></div>';
    el.appendChild(sh);
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { sh.remove(); return; }
      var b = e.target.closest('[data-pick]');
      if (!b || b.disabled) return;
      b.disabled = true; b.textContent = '올리는 중…';
      rpc('fn_community_post_record', { p_ref_table: b.dataset.t, p_ref_id: Number(b.dataset.pick), p_comment: ($('chComment').value || '').trim() })
        .then(function (r) {
          if (!r || !r.success) { b.disabled = false; b.textContent = '올리기'; toast((r && r.error) || '올리지 못했어요. 잠시 후 다시 시도해 주세요.'); return; }
          toast('자랑 카드를 올렸어요');
          state.cache.feed = {};
          sh.remove();
          renderBody();
        }).catch(function () { b.disabled = false; b.textContent = '올리기'; toast('올리지 못했어요. 잠시 후 다시 시도해 주세요.'); });
    });
    rpc('fn_community_my_records', { p_limit: 20 }).then(function (r) {
      var list = (r && r.items) || [], box = $('chRecList');
      if (!box) return;
      if (!list.length) { box.innerHTML = '<div class="ch-empty">최근 30일 안에 저장된 1km 이상의 기록이 없어요. 주행을 저장하면 여기에 나타나요.</div>'; return; }
      box.innerHTML = list.map(function (x) {
        return '<div class="ch-pick"><span class="ch-pick__sport ch-pick__sport--' + x.sport + '">' + (x.sport === 'run' ? 'RUN' : 'CYCLE') + '</span>' +
          '<span class="ch-pick__txt"><strong>' + esc(x.title) + '</strong><small>' + dayText(x.activity_date) + ' · ' + num(x.distance_km, 1) + 'km' +
          (x.elevation_gain_m > 0 ? ' · ' + Math.round(x.elevation_gain_m) + 'm' : '') + '</small></span>' +
          (x.posted ? '<span class="ch-pick__done">올림</span>' : '<button type="button" class="ch-btn ch-btn--sm" data-t="' + x.ref_table + '" data-pick="' + x.ref_id + '">올리기</button>') + '</div>';
      }).join('');
    }).catch(function () { var box = $('chRecList'); if (box) box.innerHTML = '<div class="ch-empty">기록을 불러오지 못했어요.</div>'; });
  }

  function clapClick(btn) {
    var n = btn.querySelector('span'), on = btn.getAttribute('aria-pressed') === 'true', cur = Number(n.textContent) || 0;
    btn.setAttribute('aria-pressed', !on); n.textContent = Math.max(0, cur + (on ? -1 : 1)); // 낙관적 표시
    rpc('fn_community_clap_toggle', { p_post_id: Number(btn.dataset.id) }).then(function (r) {
      if (!r || !r.success) throw new Error((r && r.error) || '');
      btn.setAttribute('aria-pressed', !!r.clapped); n.textContent = r.count;
    }).catch(function (e) { btn.setAttribute('aria-pressed', on); n.textContent = cur; toast(e.message || '박수를 보내지 못했어요.'); });
  }

  function tileHtml(t) {
    var art = t.img
      ? '<img class="ch-tile__img" src="' + t.img + '" alt="" loading="lazy" decoding="async" />'
      : '<i class="ch-tile__mask" aria-hidden="true"></i>';
    return '<button type="button" class="ch-tile' + (t.cls ? ' ch-tile--' + t.cls : '') + '" data-tab="' + t.id +
      '" aria-pressed="' + (t.id === state.tab) + '">' + art + '<b>' + t.label + '</b><small>' + t.sub + '</small></button>';
  }

  function shell() {
    var el = $('communityHubScreen');
    if (!el || el.__chReady) return el;
    el.__chReady = true;
    el.innerHTML =
      '<div class="ch-wrap">' +
        '<div class="ch-top"><button type="button" class="ch-back" id="chBack" aria-label="뒤로 가기">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
          '<h1 class="ch-title">커뮤니티</h1></div>' +
        '<p class="ch-lede">라이더와 러너가 코스와 장비 이야기를 나누는 곳</p>' +
        '<div class="ch-lounge" id="chLounge"></div>' +
        '<div id="chBody"></div>' +
      '</div>' +
      '<button type="button" class="ch-fab" id="chFab" data-act="post">＋ 기록 자랑하기</button>';
    $('chFab').addEventListener('click', openPostSheet);
    $('chBack').addEventListener('click', function () {
      if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen');
    });
    $('chLounge').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (!b) return;
      if (b.dataset.tab === 'market') { // 중고랜드는 기존 화면 그대로 연다
        if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
        else if (typeof window.showScreen === 'function') window.showScreen('marketHomeScreen');
        return;
      }
      state.tab = state.tab === b.dataset.tab ? 'all' : b.dataset.tab; // 선택된 타일을 다시 누르면 전체
      renderLounge();
      renderBody();
    });
    $('chBody').addEventListener('click', function (e) {
      var a = e.target.closest('[data-act]');
      if (!a) return;
      if (a.dataset.act === 'market') {
        if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      } else if (a.dataset.act === 'route') {
        if (typeof window.openOutdoorRide === 'function') window.openOutdoorRide({});
      } else if (a.dataset.act === 'post') {
        openPostSheet();
      } else if (a.dataset.act === 'clap') {
        clapClick(a);
      } else if (a.dataset.act === 'unpost') {
        if (window.confirm('이 자랑 카드를 내릴까요? 받은 박수도 함께 사라져요.')) {
          rpc('fn_community_post_delete', { p_post_id: Number(a.dataset.id) }).then(function () { state.cache.feed = {}; renderBody(); });
        }
      } else if (a.dataset.act === 'item') {
        if (typeof window.openMarketItemDetail === 'function') window.openMarketItemDetail(a.dataset.id);
        else if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      }
    });
    return el;
  }

  function renderLounge() {
    $('chLounge').innerHTML = TABS.map(tileHtml).join('');
  }

  function coursesHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) return '<div class="ch-empty">아직 공개된 코스가 없어요. 루트맵에서 첫 코스를 공유해 보세요.</div>';
    return list.slice(0, 5).map(function (c) {
      var km = (Number(c.distance_m) || 0) / 1000;
      return '<button type="button" class="ch-course" data-act="route"><span class="ch-course__ico"><i></i></span>' +
        '<span><strong>' + esc(c.title || '이름 없는 코스') + '</strong><small>' + esc(maskName(c.owner_name)) + '님이 공유</small></span>' +
        '<span class="ch-course__km">' + (km ? km.toFixed(1) : '-') + '<small>km</small></span></button>';
    }).join('');
  }

  function itemsHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) return '<div class="ch-empty">아직 올라온 매물이 없어요.</div>';
    return '<div class="ch-rail">' + list.map(function (it) {
      var full = (it.images && it.images[0]) || 'assets/img/profile-placeholder.svg';
      var img = state.svc && state.svc.marketThumbUrl ? state.svc.marketThumbUrl(full) : full;
      return '<button type="button" class="ch-item' + (it.status === 'SOLD' ? ' ch-item--sold' : '') + '" data-act="item" data-id="' + esc(it.id) + '">' +
        '<img class="ch-item__img" src="' + esc(img) + '"' + (img !== full ? ' data-full="' + esc(full) + '" onerror="this.onerror=null;this.src=this.dataset.full"' : '') + ' alt="" loading="lazy" decoding="async" />' +
        '<span class="ch-item__body"><strong>' + esc(it.title) + '</strong><span class="ch-item__price">' + won(it.price) + '</span></span></button>';
    }).join('') + '</div>';
  }

  function renderBody() {
    var tab = state.tab;
    var showCourse = tab !== 'market';
    var cat = tab === 'cycle' ? 'CYCLE' : tab === 'run' ? 'RUN' : '';
    var items = state.cache.items[cat];
    var showFeed = tab === 'all' || tab === 'cycle' || tab === 'run';
    var feedKey = tab === 'cycle' || tab === 'run' ? tab : '';
    $('chBody').innerHTML =
      (showFeed ? '<section class="ch-sec"><div class="ch-sec__head"><h2>이번 주 자랑</h2><button type="button" data-act="post">기록 올리기</button></div>' + feedHtml(state.cache.feed[feedKey]) + '</section>' : '') +
      (showCourse ? '<section class="ch-sec"><div class="ch-sec__head"><h2>지금 뜨는 코스</h2><button type="button" data-act="route">루트맵에서 보기</button></div>' + coursesHtml(state.cache.courses) + '</section>' : '') +
      '<section class="ch-sec"><div class="ch-sec__head"><h2>방금 올라온 매물</h2><button type="button" data-act="market">중고랜드 전체</button></div>' + itemsHtml(items) + '</section>' +
      '<section class="ch-sec"><div class="ch-soon"><h3>곧 열려요</h3><p>궁금한 걸 물어보고, 일상을 나누는 공간을 준비하고 있어요.</p>' +
        '<span>물어보기</span><span>이야기</span></div></section>';
    loadData(cat);
  }

  function loadData(cat) {
    var tabAtCall = state.tab;
    if (state.tab !== 'market' && state.cache.courses === null) {
      state.cache.courses = false; // 요청 중 표시(재요청 방지)
      var rpc = window.stelvioSupabaseRpc ? Promise.resolve(window.stelvioSupabaseRpc)
        : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
      rpc.then(function (fn) { return fn('fn_route_course_list', { p_scope: 'public' }); }).then(function (r) {
        state.cache.courses = (r && r.items) || [];
      }).catch(function () { state.cache.courses = []; }).then(function () { if (state.tab === tabAtCall) renderBody(); });
    }
    var fk = tabAtCall === 'cycle' || tabAtCall === 'run' ? tabAtCall : '';
    if ((tabAtCall === 'all' || fk) && state.cache.feed[fk] === undefined) {
      state.cache.feed[fk] = null;
      rpc('fn_community_feed', { p_sport: fk || null, p_days: 7, p_limit: 12 })
        .then(function (r) { state.cache.feed[fk] = (r && r.items) || []; })
        .catch(function () { state.cache.feed[fk] = []; })
        .then(function () { if (state.tab === tabAtCall) renderBody(); });
    }
    if (state.cache.items[cat] === undefined) {
      state.cache.items[cat] = null;
      loadSvc().then(function (s) { return s.listMarketItems({ category: cat || undefined, limit: 8 }); })
        .then(function (rows) { state.cache.items[cat] = rows || []; })
        .catch(function () { state.cache.items[cat] = []; })
        .then(function () { if (state.cache.items[cat] && state.tab === tabAtCall) renderBody(); });
    }
  }

  window.openCommunityHub = function () {
    shell();
    state.cache.feed = {}; // 열 때마다 최신 자랑을 다시 받는다
    renderLounge();
    renderBody();
    if (typeof window.showScreen === 'function') window.showScreen('communityHubScreen');
    var el = $('communityHubScreen');
    if (el) el.scrollTop = 0;
  };
})();
