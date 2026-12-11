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
  var state = { tab: 'all', sub: '', svc: null, cache: { courses: null, items: {}, feed: {}, threads: {}, poll: undefined, stats: undefined, more: {} } };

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
          (r.is_mine ? '<button type="button" class="ch-link" data-act="unpost" data-id="' + r.id + '">내리기</button>' : '<button type="button" class="ch-link" data-act="report-rec" data-id="' + r.id + '">신고</button>') + '</div></div></article>';
    }).join('') + '</div>';
  }


  // 사진은 중고랜드와 같은 market-images 버킷의 "<내 uid>/community/" 폴더에 올린다(가로 800px JPEG로 줄임)
  function uploadPhotos(files, onProgress) {
    if (!files || !files.length) return Promise.resolve([]);
    return loadSvc().then(function (svc) {
      return Promise.all([svc.getMySupabaseUserId(), svc.ensureMarketSupabaseSession()]).then(function (a) {
        var uid = a[0], sb = a[1], urls = [], done = 0;
        return files.reduce(function (chain, f, i) {
          return chain.then(function () {
            return svc.resizeAndCompressImage(f).then(function (blob) {
              var path = uid + '/community/img' + i + '_' + Date.now() + '.jpg';
              return sb.storage.from('market-images').upload(path, blob, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' }).then(function (res) {
                if (res.error) throw res.error;
                urls.push(sb.storage.from('market-images').getPublicUrl(path).data.publicUrl);
                if (onProgress) onProgress(++done, files.length);
              });
            });
          });
        }, Promise.resolve()).then(function () { return urls; });
      });
    });
  }

  function openModeration() {
    var el = $('communityHubScreen');
    var old = $('chPage'); if (old) old.remove();
    var pg = document.createElement('div');
    pg.id = 'chPage'; pg.className = 'ch-page';
    pg.innerHTML = '<div class="ch-page__bar"><button type="button" class="ch-back" data-md="close" aria-label="닫기">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button></div>' +
      '<div class="ch-page__body"><h2 class="ch-th__title">신고 관리</h2><p class="ch-th__meta">서로 다른 3명이 신고하면 자동으로 숨겨져요. 확인 후 복원하거나 삭제하세요.</p><div id="chModBody" class="ch-mod"><div class="ch-empty">불러오는 중…</div></div></div>';
    el.appendChild(pg);
    var TL = { thread: '글', comment: '댓글', record: '자랑 카드' };
    function load() {
      rpc('fn_community_admin_reports', {}).then(function (r) {
        var box = $('chModBody'); if (!box) return;
        if (!r || !r.success) { box.innerHTML = '<div class="ch-empty">' + esc((r && r.error) || '불러오지 못했어요.') + '</div>'; return; }
        var list = r.items || [];
        box.innerHTML = list.length ? list.map(function (x) {
          return '<div class="ch-modrow"><div class="ch-modrow__h"><span class="ch-tag">' + TL[x.target_type] + '</span>' +
            (x.hidden ? '<span class="ch-badge ch-badge--hot">숨김</span>' : '') + '<small>신고 ' + x.report_count + '건 · ' + esc(x.owner_name) + '</small></div>' +
            '<p>' + esc(x.snippet || '(내용 없음)') + '</p><div class="ch-th__acts">' +
            '<button type="button" class="ch-link" data-md="restore" data-t="' + x.target_type + '" data-id="' + x.target_id + '">복원</button>' +
            '<button type="button" class="ch-link ch-link--danger" data-md="delete" data-t="' + x.target_type + '" data-id="' + x.target_id + '">삭제</button></div></div>';
        }).join('') : '<div class="ch-empty">신고된 글이 없어요.</div>';
      }).catch(function () { var box = $('chModBody'); if (box) box.innerHTML = '<div class="ch-empty">불러오지 못했어요.</div>'; });
    }
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-md]'); if (!a) return;
      if (a.dataset.md === 'close') { pg.remove(); return; }
      if (a.dataset.md === 'delete' && !window.confirm('완전히 삭제할까요? 되돌릴 수 없어요.')) return;
      rpc('fn_community_admin_resolve', { p_target_type: a.dataset.t, p_id: Number(a.dataset.id), p_action: a.dataset.md }).then(function (r) {
        if (!r || !r.success) { toast((r && r.error) || '처리하지 못했어요.'); return; }
        toast(a.dataset.md === 'restore' ? '복원했어요' : '삭제했어요');
        state.cache.threads = {}; state.cache.more = {}; state.cache.feed = {}; load(); renderBody();
      });
    });
    load();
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
          state.cache.feed = {}; state.cache.stats = undefined;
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


  var BOARD_LABEL = { cycle: 'CYCLE', run: 'RUN', route: '루트맵' };
  var SUB_LABEL = { course: '코스', navi: '자전거 내비', transit: '대중교통' };
  function relTime(t) {
    var m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
    if (!(m >= 0)) return '';
    if (m < 1) return '방금'; if (m < 60) return m + '분 전';
    if (m < 1440) return Math.floor(m / 60) + '시간 전';
    return Math.floor(m / 1440) + '일 전';
  }
  function boardOfTab() { return state.tab === 'cycle' || state.tab === 'run' || state.tab === 'route' ? state.tab : ''; }
  function tkey(type) { return type + '|' + boardOfTab() + '|' + (type === 'qna' ? state.sub || '' : ''); }

  function threadsHtml(type, list, more) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) {
      return '<div class="ch-empty-card"><strong>' + (type === 'qna' ? '아직 질문이 없어요' : '아직 이야기가 없어요') + '</strong>' +
        '<p>' + (type === 'qna' ? '코스, 장비, 훈련, 길 찾기까지 궁금한 걸 먼저 물어보세요.' : '오늘 달린 이야기, 장비 자랑, 뭐든 좋아요.') + '</p>' +
        '<button type="button" class="ch-btn" data-act="write" data-type="' + type + '">' + (type === 'qna' ? '질문하기' : '이야기 쓰기') + '</button></div>';
    }
    return '<div class="ch-list">' + list.map(function (t) {
      return '<button type="button" class="ch-row" data-act="thread" data-id="' + t.id + '">' +
        '<span class="ch-row__main"><strong>' + esc(t.title) + '</strong>' +
        '<small>' + (BOARD_LABEL[t.board] || '') + (t.sub ? ' · ' + SUB_LABEL[t.sub] : '') + ' · ' + esc(t.owner_name) + ' · ' + relTime(t.created_at) + (t.image_count > 0 ? ' · 📷' + t.image_count : '') + '</small></span>' +
        (t.accepted ? '<span class="ch-badge ch-badge--ok">채택됨</span>' : '') +
        '<span class="ch-cnt"><b>' + (t.comment_count || 0) + '</b>' + (type === 'qna' ? '답변' : '댓글') + '</span></button>';
    }).join('') + '</div>' + (more ? '<button type="button" class="ch-more" data-act="more" data-type="' + type + '">더 보기</button>' : '');
  }

  function subChipsHtml() {
    if (state.tab !== 'route') return '';
    var items = [['', '전체'], ['course', '코스'], ['navi', '자전거 내비'], ['transit', '대중교통']];
    return '<div class="ch-chips">' + items.map(function (c) {
      return '<button type="button" class="ch-chip" data-act="sub" data-sub="' + c[0] + '" aria-pressed="' + (state.sub === c[0]) + '">' + c[1] + '</button>';
    }).join('') + '</div>';
  }

  function openWriteSheet(type) {
    var el = $('communityHubScreen');
    var old = $('chSheet'); if (old) old.remove();
    var board = boardOfTab() || 'cycle', sub = '';
    var sh = document.createElement('div');
    sh.id = 'chSheet'; sh.className = 'ch-sheet';
    function chipRow(attr, items, cur) {
      return '<div class="ch-chips">' + items.map(function (c) {
        return '<button type="button" class="ch-chip" ' + attr + '="' + c[0] + '" aria-pressed="' + (c[0] === cur) + '">' + c[1] + '</button>';
      }).join('') + '</div>';
    }
    function draw() {
      sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="' + (type === 'qna' ? '질문하기' : '이야기 쓰기') + '">' +
        '<div class="ch-sheet__head"><h3>' + (type === 'qna' ? '무엇이 궁금하세요?' : '어떤 이야기를 나눌까요?') + '</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
        chipRow('data-board', [['cycle', 'CYCLE'], ['run', 'RUN'], ['route', '루트맵']], board) +
        (type === 'qna' && board === 'route' ? chipRow('data-wsub', [['', '선택 안 함'], ['course', '코스'], ['navi', '자전거 내비'], ['transit', '대중교통']], sub) : '') +
        '<input id="chTitle" class="ch-input" maxlength="60" placeholder="제목 (2~60자)" value="' + esc(sh.__t || '') + '" />' +
        '<textarea id="chBody2" class="ch-input ch-textarea" maxlength="2000" placeholder="내용을 적어 주세요">' + esc(sh.__b || '') + '</textarea>' +
        '<div class="ch-photos">' + (sh.__f || []).map(function (f, i) {
          return '<span class="ch-photo"><img src="' + esc(sh.__u[i]) + '" alt="" /><button type="button" data-rmf="' + i + '" aria-label="사진 빼기">×</button></span>';
        }).join('') + ((sh.__f || []).length < 4 ? '<button type="button" class="ch-photo ch-photo--add" data-addf="1" aria-label="사진 추가">＋<small>사진</small></button>' : '') +
        '<input type="file" id="chFile" accept="image/*" multiple hidden /></div>' +
        '<button type="button" class="ch-btn ch-btn--block" id="chSubmit">' + (type === 'qna' ? '질문 올리기' : '이야기 올리기') + '</button></div>';
    }
    sh.__f = []; sh.__u = [];
    draw(); el.appendChild(sh);
    sh.addEventListener('change', function (e) {
      if (e.target.id !== 'chFile') return;
      sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value;
      Array.prototype.slice.call(e.target.files || []).forEach(function (f) {
        if (sh.__f.length < 4 && /^image\//.test(f.type)) { sh.__f.push(f); sh.__u.push(URL.createObjectURL(f)); }
      });
      draw();
    });
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { sh.__u.forEach(function (u) { URL.revokeObjectURL(u); }); sh.remove(); return; }
      if (e.target.closest('[data-addf]')) { $('chFile').click(); return; }
      var rm = e.target.closest('[data-rmf]');
      if (rm) { sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value; var k = Number(rm.dataset.rmf); URL.revokeObjectURL(sh.__u[k]); sh.__f.splice(k, 1); sh.__u.splice(k, 1); draw(); return; }
      var b = e.target.closest('[data-board]'), w = e.target.closest('[data-wsub]');
      if (b || w) {
        sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value;
        if (b) { board = b.dataset.board; if (board !== 'route') sub = ''; } else sub = w.dataset.wsub;
        draw(); return;
      }
      if (e.target.id !== 'chSubmit') return;
      var btn = e.target; btn.disabled = true; btn.textContent = '올리는 중…';
      var title = $('chTitle').value, body = $('chBody2').value;
      uploadPhotos(sh.__f, function (n, tot) { btn.textContent = '사진 올리는 중… ' + n + '/' + tot; })
        .then(function (urls) { return rpc('fn_community_thread_create', { p_type: type, p_board: board, p_sub: sub || null, p_title: title, p_body: body, p_images: urls }); })
        .then(function (r) {
          if (!r || !r.success) { btn.disabled = false; btn.textContent = type === 'qna' ? '질문 올리기' : '이야기 올리기'; toast((r && r.error) || '올리지 못했어요.'); return; }
          toast(type === 'qna' ? '질문을 올렸어요' : '이야기를 올렸어요');
          state.cache.threads = {}; state.cache.more = {}; state.cache.stats = undefined; sh.remove(); renderBody();
        }).catch(function () { btn.disabled = false; btn.textContent = '다시 시도'; toast('올리지 못했어요. 잠시 후 다시 시도해 주세요.'); });
    });
  }

  function openThread(id) {
    var el = $('communityHubScreen');
    var old = $('chPage'); if (old) old.remove();
    var pg = document.createElement('div');
    pg.id = 'chPage'; pg.className = 'ch-page';
    pg.innerHTML = '<div class="ch-page__bar"><button type="button" class="ch-back" data-pg="close" aria-label="닫기">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button></div>' +
      '<div class="ch-page__body" id="chPageBody"><div class="ch-empty">불러오는 중…</div></div>';
    el.appendChild(pg);
    function load() {
      return rpc('fn_community_thread_get', { p_id: id }).then(function (r) {
        var box = $('chPageBody'); if (!box) return;
        if (!r || !r.success) { box.innerHTML = '<div class="ch-empty">' + esc((r && r.error) || '글을 불러오지 못했어요.') + '</div>'; return; }
        var t = r.thread, cs = r.comments || [];
        box.innerHTML =
          '<div class="ch-tags"><span class="ch-tag">' + (t.type === 'qna' ? '질문' : '이야기') + '</span><span class="ch-tag">' + (BOARD_LABEL[t.board] || '') + (t.sub ? ' · ' + SUB_LABEL[t.sub] : '') + '</span></div>' +
          '<h2 class="ch-th__title">' + esc(t.title) + '</h2>' +
          '<div class="ch-th__meta">' + esc(t.owner_name) + ' · ' + relTime(t.created_at) + '</div>' +
          '<div class="ch-th__body">' + esc(t.body) + '</div>' +
          ((t.images || []).length ? '<div class="ch-th__imgs">' + t.images.map(function (u) { return '<img src="' + esc(u) + '" alt="" loading="lazy" data-pg="zoom" data-src="' + esc(u) + '" />'; }).join('') + '</div>' : '') +
          '<div class="ch-th__acts">' + (t.is_mine || r.is_admin ? '<button type="button" class="ch-link" data-pg="del-thread">삭제</button>' : '') +
            (!t.is_mine ? '<button type="button" class="ch-link" data-pg="rep-thread">신고</button>' : '') + '</div>' +
          '<h3 class="ch-th__ch">' + (t.type === 'qna' ? '답변 ' : '댓글 ') + cs.length + '</h3>' +
          (cs.length ? cs.map(function (c) {
            var ok = t.accepted_comment_id === c.id;
            return '<div class="ch-cm' + (ok ? ' ch-cm--ok' : '') + '"><div class="ch-cm__h"><b>' + esc(c.owner_name) + '</b><small>' + relTime(c.created_at) + '</small>' + (ok ? '<span class="ch-badge ch-badge--ok">채택됨</span>' : '') + '</div>' +
              '<p>' + esc(c.body) + '</p><div class="ch-th__acts">' +
              (t.type === 'qna' && t.is_mine ? '<button type="button" class="ch-link" data-pg="accept" data-cid="' + c.id + '">' + (ok ? '채택 취소' : '채택하기') + '</button>' : '') +
              (c.is_mine || r.is_admin ? '<button type="button" class="ch-link" data-pg="del-c" data-cid="' + c.id + '">삭제</button>' : '') +
              (!c.is_mine ? '<button type="button" class="ch-link" data-pg="rep-c" data-cid="' + c.id + '">신고</button>' : '') + '</div></div>';
          }).join('') : '<div class="ch-empty">' + (t.type === 'qna' ? '첫 답변을 남겨 주세요.' : '첫 댓글을 남겨 주세요.') + '</div>') +
          '<div class="ch-cmform"><input id="chCm" class="ch-input" maxlength="500" placeholder="' + (t.type === 'qna' ? '답변 쓰기' : '댓글 쓰기') + '" />' +
          '<button type="button" class="ch-btn ch-btn--sm" data-pg="send">등록</button></div>';
      }).catch(function () { var box = $('chPageBody'); if (box) box.innerHTML = '<div class="ch-empty">글을 불러오지 못했어요.</div>'; });
    }
    function done() { state.cache.threads = {}; state.cache.more = {}; state.cache.stats = undefined; renderBody(); }
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-pg]'); if (!a) return;
      var k = a.dataset.pg, cid = Number(a.dataset.cid);
      if (k === 'close') { pg.remove(); return; }
      if (k === 'zoom') {
        var z = document.createElement('div'); z.className = 'ch-zoom'; z.innerHTML = '<img src="' + esc(a.dataset.src) + '" alt="" />';
        z.addEventListener('click', function () { z.remove(); }); pg.appendChild(z); return;
      }
      if (k === 'send') {
        var v = ($('chCm').value || '').trim(); if (!v) return; a.disabled = true;
        rpc('fn_community_comment_add', { p_thread_id: id, p_body: v }).then(function (r) {
          a.disabled = false;
          if (!r || !r.success) { toast((r && r.error) || '등록하지 못했어요.'); return; }
          done(); load();
        }).catch(function () { a.disabled = false; toast('등록하지 못했어요.'); });
      } else if (k === 'accept') {
        rpc('fn_community_accept', { p_thread_id: id, p_comment_id: cid }).then(function (r) { if (r && r.success) { done(); load(); } else toast((r && r.error) || '채택하지 못했어요.'); });
      } else if (k === 'del-thread' || k === 'del-c') {
        if (!window.confirm(k === 'del-c' ? '이 댓글을 삭제할까요?' : '이 글을 삭제할까요? 댓글도 함께 사라져요.')) return;
        rpc('fn_community_delete', { p_target_type: k === 'del-c' ? 'comment' : 'thread', p_id: k === 'del-c' ? cid : id }).then(function (r) {
          if (!r || !r.success) { toast('삭제하지 못했어요.'); return; }
          done(); if (k === 'del-c') load(); else pg.remove();
        });
      } else if (k === 'rep-thread' || k === 'rep-c') {
        if (!window.confirm('이 ' + (k === 'rep-c' ? '댓글' : '글') + '을 신고할까요?')) return;
        rpc('fn_community_report', { p_target_type: k === 'rep-c' ? 'comment' : 'thread', p_id: k === 'rep-c' ? cid : id, p_reason: '' })
          .then(function (r) { toast(r && r.success ? '신고했어요. 확인 후 조치할게요.' : ((r && r.error) || '신고하지 못했어요.')); });
      }
    });
    load();
  }

  function openFabMenu() {
    var old = $('chFabMenu'); if (old) { old.remove(); return; }
    var m = document.createElement('div');
    m.id = 'chFabMenu'; m.className = 'ch-fabmenu';
    m.innerHTML = '<button type="button" data-fab="post">📍 기록 자랑하기<small>저장한 주행을 카드로</small></button>' +
      '<button type="button" data-fab="qna">❓ 질문하기<small>코스·장비·길 찾기</small></button>' +
      '<button type="button" data-fab="talk">💬 이야기 쓰기<small>자유롭게 나누기</small></button>';
    $('communityHubScreen').appendChild(m);
    m.addEventListener('click', function (e) {
      var b = e.target.closest('[data-fab]'); if (!b) return;
      m.remove();
      if (b.dataset.fab === 'post') openPostSheet(); else openWriteSheet(b.dataset.fab);
    });
  }


  function pollHtml() {
    var d = state.cache.poll;
    if (!d) return '';
    var pl = d.poll;
    if (!pl) {
      return d.is_admin ? '<section class="ch-sec"><div class="ch-empty-card"><strong>진행 중인 오늘의 질문이 없어요</strong><p>관리자만 보이는 안내예요. 가볍게 답할 수 있는 질문을 올려 보세요.</p>' +
        '<button type="button" class="ch-btn" data-act="poll-new">오늘의 질문 올리기</button></div></section>' : '';
    }
    var counts = pl.counts || [], total = counts.reduce(function (a, b) { return a + b; }, 0);
    var voted = pl.my_vote !== null && pl.my_vote !== undefined;
    var left = Math.max(0, Math.round((new Date(pl.closes_at) - Date.now()) / 36e5));
    var opts = (pl.options || []).map(function (o, i) {
      if (!voted) return '<button type="button" class="ch-opt" data-act="vote" data-pid="' + pl.id + '" data-idx="' + i + '"><span>' + esc(o) + '</span></button>';
      var pct = total ? Math.round(counts[i] / total * 100) : 0;
      return '<div class="ch-opt ch-opt--res' + (pl.my_vote === i ? ' is-mine' : '') + '"><i style="width:' + pct + '%"></i><span>' + esc(o) + '</span><b>' + pct + '%</b></div>';
    }).join('');
    return '<section class="ch-sec"><div class="ch-ask"><div class="ch-ask__tag">오늘의 질문</div><h2>' + esc(pl.question) + '</h2>' +
      '<div class="ch-opts">' + opts + '</div>' +
      '<div class="ch-ask__foot">' + (voted ? total + '명 참여 · ' : '고르면 결과를 볼 수 있어요 · ') + (left >= 24 ? Math.floor(left / 24) + '일 뒤 마감' : left + '시간 뒤 마감') +
      (d.is_admin ? ' <button type="button" class="ch-link" data-act="poll-close" data-pid="' + pl.id + '">마감하기</button> <button type="button" class="ch-link" data-act="poll-new">새 질문</button>' : '') + '</div></div></section>';
  }

  function statsHtml() {
    var m = state.cache.stats;
    if (!m || !m.success) return '';
    var pct = m.next_at ? Math.min(100, Math.round((m.points - m.floor) / (m.next_at - m.floor) * 100)) : 100;
    return '<div class="ch-me"><span class="ch-me__badge ch-me__badge--' + esc(m.badge) + '">' + esc(m.badge) + '</span>' +
      '<span class="ch-me__pts"><b>' + m.points + '</b>점</span>' +
      '<span class="ch-me__bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>' +
      '<span class="ch-me__next">' + (m.next_at ? (m.next_at - m.points) + '점 더 모으면 ' + esc(m.next_badge) : '최고 등급이에요') + '</span></div>';
  }

  function openPollSheet() {
    var el = $('communityHubScreen');
    var old = $('chSheet'); if (old) old.remove();
    var sh = document.createElement('div');
    sh.id = 'chSheet'; sh.className = 'ch-sheet';
    var days = 1;
    sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="오늘의 질문 올리기">' +
      '<div class="ch-sheet__head"><h3>오늘의 질문 올리기</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
      '<input id="chPq" class="ch-input" maxlength="80" placeholder="질문 (예: 겨울 주말, 몇 시에 나가세요?)" />' +
      [1, 2, 3, 4].map(function (n) { return '<input class="ch-input chPo" maxlength="40" placeholder="선택지 ' + n + (n > 2 ? ' (선택)' : '') + '" />'; }).join('') +
      '<div class="ch-chips" id="chDays">' + [[1, '1일'], [3, '3일'], [7, '7일']].map(function (c) {
        return '<button type="button" class="ch-chip" data-days="' + c[0] + '" aria-pressed="' + (c[0] === 1) + '">마감 ' + c[1] + '</button>'; }).join('') + '</div>' +
      '<button type="button" class="ch-btn ch-btn--block" id="chPollGo">올리기</button></div>';
    el.appendChild(sh);
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { sh.remove(); return; }
      var d = e.target.closest('[data-days]');
      if (d) { days = Number(d.dataset.days); sh.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', x === d); }); return; }
      if (e.target.id !== 'chPollGo') return;
      var btn = e.target, opts = Array.prototype.map.call(sh.querySelectorAll('.chPo'), function (i) { return i.value.trim(); }).filter(Boolean);
      btn.disabled = true;
      rpc('fn_community_poll_create', { p_question: $('chPq').value, p_options: opts, p_days: days }).then(function (r) {
        btn.disabled = false;
        if (!r || !r.success) { toast((r && r.error) || '올리지 못했어요.'); return; }
        toast('오늘의 질문을 올렸어요'); state.cache.poll = undefined; sh.remove(); renderBody();
      }).catch(function () { btn.disabled = false; toast('올리지 못했어요.'); });
    });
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
          '<h1 class="ch-title">커뮤니티</h1><button type="button" class="ch-link ch-admin" id="chAdmin" hidden>신고 관리</button></div>' +
        '<p class="ch-lede">라이더와 러너가 코스와 장비 이야기를 나누는 곳</p>' +
        '<div class="ch-lounge" id="chLounge"></div>' +
        '<div id="chBody"></div>' +
      '</div>' +
      '<button type="button" class="ch-fab" id="chFab">＋ 글쓰기</button>';
    $('chFab').addEventListener('click', openFabMenu);
    $('chAdmin').addEventListener('click', openModeration);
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
      state.sub = '';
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
      } else if (a.dataset.act === 'vote') {
        rpc('fn_community_poll_vote', { p_poll_id: Number(a.dataset.pid), p_idx: Number(a.dataset.idx) }).then(function (r) {
          if (!r || !r.success) { toast((r && r.error) || '투표하지 못했어요.'); }
          state.cache.poll = undefined; renderBody();
        }).catch(function () { toast('투표하지 못했어요.'); });
      } else if (a.dataset.act === 'poll-new') {
        openPollSheet();
      } else if (a.dataset.act === 'poll-close') {
        if (window.confirm('이 투표를 지금 마감할까요?')) rpc('fn_community_poll_close', { p_poll_id: Number(a.dataset.pid) }).then(function () { state.cache.poll = undefined; renderBody(); });
      } else if (a.dataset.act === 'more') {
        var mk = tkey(a.dataset.type), cur = state.cache.threads[mk] || [];
        a.disabled = true; a.textContent = '불러오는 중…';
        rpc('fn_community_thread_list', { p_type: a.dataset.type, p_board: boardOfTab() || null, p_sub: (a.dataset.type === 'qna' ? state.sub : '') || null, p_limit: 10, p_offset: cur.length })
          .then(function (r) {
            var add = (r && r.items) || [], seen = {};
            cur.forEach(function (x) { seen[x.id] = 1; });
            state.cache.threads[mk] = cur.concat(add.filter(function (x) { return !seen[x.id]; }));
            state.cache.more[mk] = add.length >= 10; renderBody();
          }).catch(function () { a.disabled = false; a.textContent = '더 보기'; toast('불러오지 못했어요.'); });
      } else if (a.dataset.act === 'write') {
        openWriteSheet(a.dataset.type);
      } else if (a.dataset.act === 'thread') {
        openThread(Number(a.dataset.id));
      } else if (a.dataset.act === 'sub') {
        state.sub = a.dataset.sub; renderBody();
      } else if (a.dataset.act === 'report-rec') {
        if (window.confirm('이 자랑 카드를 신고할까요?')) rpc('fn_community_report', { p_target_type: 'record', p_id: Number(a.dataset.id), p_reason: '' })
          .then(function (r) { toast(r && r.success ? '신고했어요. 확인 후 조치할게요.' : ((r && r.error) || '신고하지 못했어요.')); });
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
    var showTop = tab !== 'market';
    $('chBody').innerHTML =
      (showTop ? statsHtml() + pollHtml() : '') +
      (showFeed ? '<section class="ch-sec"><div class="ch-sec__head"><h2>이번 주 자랑</h2><button type="button" data-act="post">기록 올리기</button></div>' + feedHtml(state.cache.feed[feedKey]) + '</section>' : '') +
      (showCourse ? '<section class="ch-sec"><div class="ch-sec__head"><h2>지금 뜨는 코스</h2><button type="button" data-act="route">루트맵에서 보기</button></div>' + coursesHtml(state.cache.courses) + '</section>' : '') +
      '<section class="ch-sec"><div class="ch-sec__head"><h2>방금 올라온 매물</h2><button type="button" data-act="market">중고랜드 전체</button></div>' + itemsHtml(items) + '</section>' +
      (showFeed || tab === 'route' ? '<section class="ch-sec"><div class="ch-sec__head"><h2>물어보기</h2><button type="button" data-act="write" data-type="qna">질문하기</button></div>' + subChipsHtml() + threadsHtml('qna', state.cache.threads[tkey('qna')], state.cache.more[tkey('qna')]) + '</section>' +
        '<section class="ch-sec"><div class="ch-sec__head"><h2>이야기</h2><button type="button" data-act="write" data-type="talk">이야기 쓰기</button></div>' + threadsHtml('talk', state.cache.threads[tkey('talk')], state.cache.more[tkey('talk')]) + '</section>' : '');
    var ab = $('chAdmin'); if (ab) ab.hidden = !(state.cache.poll && state.cache.poll.is_admin);
    loadData(cat);
  }

  function loadData(cat) {
    var tabAtCall = state.tab;
    if (state.tab !== 'market' && state.cache.courses === null) {
      state.cache.courses = false; // 요청 중 표시(재요청 방지)
      rpc('fn_route_course_list', { p_scope: 'public' }).then(function (r) {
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
    if (tabAtCall !== 'market') {
      if (state.cache.poll === undefined) {
        state.cache.poll = null;
        rpc('fn_community_poll_today', {}).then(function (r) { state.cache.poll = r && r.success ? r : false; })
          .catch(function () { state.cache.poll = false; }).then(function () { renderBody(); });
      }
      if (state.cache.stats === undefined) {
        state.cache.stats = null;
        rpc('fn_community_my_stats', {}).then(function (r) { state.cache.stats = r || false; })
          .catch(function () { state.cache.stats = false; }).then(function () { renderBody(); });
      }
      ['qna', 'talk'].forEach(function (type) {
        var key = tkey(type);
        if (state.cache.threads[key] !== undefined) return;
        state.cache.threads[key] = null;
        var sub = type === 'qna' ? state.sub : '';
        rpc('fn_community_thread_list', { p_type: type, p_board: boardOfTab() || null, p_sub: sub || null, p_limit: 6, p_offset: 0 })
          .then(function (r) { state.cache.threads[key] = (r && r.items) || []; state.cache.more[key] = state.cache.threads[key].length >= 6; })
          .catch(function () { state.cache.threads[key] = []; })
          .then(function () { if (state.tab === tabAtCall && state.cache.threads[key]) renderBody(); });
      });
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
    state.cache.feed = {}; state.cache.threads = {}; state.cache.more = {}; state.cache.poll = undefined; state.cache.stats = undefined; // 열 때마다 최신 내용을 다시 받는다
    renderLounge();
    renderBody();
    if (typeof window.showScreen === 'function') window.showScreen('communityHubScreen');
    var el = $('communityHubScreen');
    if (el) el.scrollTop = 0;
  };
})();
