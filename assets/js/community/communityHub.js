/**
 * 커뮤니티 허브 1단계 — 라운지 이미지 버튼 + 공개 코스 + 최신 매물 (읽기 전용).
 * 설계: docs/superpowers/specs/2026-12-11-community-hub-design.md
 */
(function () {
  'use strict';

  var SERVICE_URL = '../market/marketService.js?v=20261212status'; // marketScreen.js와 같은 모듈(캐시 공유)
  var TABS = [
    { id: 'cycle', cls: 'cycle', label: 'CYCLE', sub: '라이딩·장비', img: 'assets/img/cycling.png' },
    { id: 'run', cls: 'run', label: 'RUN', sub: '러닝·신발', img: 'assets/img/running.png' },
    { id: 'route', cls: 'route', label: '루트맵', sub: '코스·내비', mask: true },
    { id: 'comp', cls: 'comp', label: '대회 신청', sub: '다가오는 대회', mask: true },
    { id: 'market', cls: 'market', label: '중고랜드', sub: '사고 팔기', mask: true },
    { id: 'affiliate', cls: 'affiliate', label: '제휴 및 할인', sub: '제휴사 혜택', mask: true }
  ];
  var bodyClick, bodyChange; // 라운지 본문과 홈 2 코스 영역이 같은 핸들러를 쓴다
  var state = { tab: 'free', sport: 'cycle', sub: '', pg: { talk: 1, qna: 1 }, rev: null, openCourse: null, svc: null, cache: { courses: null, items: {}, feed: {}, paged: {}, threads: {}, poll: undefined, stats: undefined, more: {}, cdet: {} } };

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
    return '<svg data-kp="' + esc(poly) + '" data-kc="' + color + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + a[0].toFixed(1) + '" cy="' + a[1].toFixed(1) + '" r="6" fill="#16b079" stroke="#fff" stroke-width="2.5"/>' +
      '<circle cx="' + z[0].toFixed(1) + '" cy="' + z[1].toFixed(1) + '" r="6" fill="#ff5a4f" stroke="#fff" stroke-width="2.5"/></svg>';
  }
  // 카드의 경로 SVG 를 카카오맵 위 경로로 바꾼다(화면에 보일 때만, 실패하면 SVG 그대로)
  var kmP = null;
  function kmLoad() {
    if (window.kakao && window.kakao.maps && window.kakao.maps.Map) return Promise.resolve(window.kakao);
    if (kmP) return kmP;
    var key = window.STELVIO_KAKAO_JS_KEY;
    if (!key) return Promise.reject(new Error('no key'));
    kmP = new Promise(function (ok, no) {
      var sc = document.createElement('script'), t = setTimeout(function () { no(new Error('timeout')); }, 10000);
      sc.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      sc.onload = function () { try { window.kakao.maps.load(function () { clearTimeout(t); ok(window.kakao); }); } catch (e) { no(e); } };
      sc.onerror = function () { no(new Error('load')); };
      document.head.appendChild(sc);
    }).catch(function (e) { kmP = null; throw e; });
    return kmP;
  }
  function kmDraw(svg) {
    var box = svg.parentNode;
    if (!box || svg.getAttribute('data-kd')) return;
    svg.setAttribute('data-kd', '1');
    kmLoad().then(function (kakao) {
      var K = kakao.maps, pts = decodePoly(svg.getAttribute('data-kp') || '');
      if (pts.length < 2 || !svg.isConnected) return;
      // Zwift·MyWhoosh 같은 가상 코스는 좌표가 한국 밖이라 카카오맵에 타일이 없다 → 경로 그림 유지
      var mla = 0, mlo = 0; pts.forEach(function (q) { mla += q[0]; mlo += q[1]; }); mla /= pts.length; mlo /= pts.length;
      if (mla < 32.5 || mla > 39 || mlo < 123.5 || mlo > 132.5) { svg.setAttribute('data-kd', 'x'); return; }
      if (pts.length > 400) { var st = (pts.length - 1) / 399; pts = Array.apply(null, { length: 400 }).map(function (_, n) { return pts[Math.round(n * st)]; }); }
      var el = document.createElement('div');
      el.className = 'ch-km'; box.appendChild(el);
      var path = pts.map(function (q) { return new K.LatLng(q[0], q[1]); });
      var map = new K.Map(el, { center: path[0], level: 6, draggable: false, scrollwheel: false, disableDoubleClick: true, disableDoubleClickZoom: true });
      var b = new K.LatLngBounds(); path.forEach(function (q) { b.extend(q); });
      var fit = function () { map.relayout(); map.setBounds(b, 22, 22, 22, 22); };
      fit();
      if (window.ResizeObserver) { var ro = new ResizeObserver(function () { if (el.clientWidth > 0) fit(); }); ro.observe(el); }
      else setTimeout(fit, 300);
      new K.Polyline({ map: map, path: path, strokeWeight: 9, strokeColor: '#ffffff', strokeOpacity: 0.95 });
      new K.Polyline({ map: map, path: path, strokeWeight: 5, strokeColor: svg.getAttribute('data-kc') || '#2f6bff', strokeOpacity: 1 });
      [[path[0], '#16b079'], [path[path.length - 1], '#ff5a4f']].forEach(function (d) {
        new K.CustomOverlay({ map: map, position: d[0], yAnchor: 0.5, xAnchor: 0.5,
          content: '<i style="display:block;width:12px;height:12px;border-radius:50%;background:' + d[1] + ';border:2.5px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35)"></i>' });
      });
      svg.style.display = 'none';
    }).catch(function () { svg.removeAttribute('data-kd'); svg.setAttribute('data-kd', 'x'); });
  }
  var kmIO = window.IntersectionObserver ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { kmIO.unobserve(e.target); kmDraw(e.target); } });
  }, { rootMargin: '120px' }) : null;
  var kmT = 0;
  function kmScan() {
    kmT = 0;
    [].forEach.call(document.querySelectorAll('svg[data-kp]:not([data-kd]):not([data-kq])'), function (v) {
      v.setAttribute('data-kq', '1');
      if (kmIO) kmIO.observe(v); else kmDraw(v);
    });
  }
  new MutationObserver(function () { if (!kmT) kmT = setTimeout(kmScan, 120); }).observe(document.body || document.documentElement, { childList: true, subtree: true });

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

  function hms(sec) {
    sec = Math.round(Number(sec) || 0); if (sec <= 0) return '-';
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
    return h + ':' + ('0' + m).slice(-2);
  }
  // 워크아웃 그래프: [[초, FTP%], ...] → 구간 막대(강도별 색)
  function graphSvg(g, actual, ftp) {
    if (!Array.isArray(g) || !g.length) return '<div class="ch-rec__nomap ch-rec__nomap--cycle"></div>';
    var tot = g.reduce(function (a, q) { return a + (Number(q[0]) || 0); }, 0) || 1;
    var W = 268, H = 150, top = 24, base = H - 8, x = 6, bw = W - 12, out = '', over = '';
    g.forEach(function (q) {
      var w = (Number(q[0]) || 0) / tot * bw, pct = Math.max(0, Number(q[1]) || 0);
      var h = Math.min(pct, 150) / 150 * (base - top);
      var c = pct < 56 ? '#9db8d8' : pct < 76 ? '#3f86ff' : pct < 91 ? '#16b079' : pct < 106 ? '#f2b21b' : pct < 121 ? '#ff8a3d' : '#ff4f5e';
      out += '<rect x="' + x.toFixed(1) + '" y="' + (base - h).toFixed(1) + '" width="' + Math.max(w - .6, .6).toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1.5" fill="' + c + '"/>';
      // 실제 구간 평균 파워(있으면): 목표 막대 위에 진한 선으로 겹쳐 그림
      var aw = actual && ftp > 0 ? Number(actual[q[2]]) : 0;
      if (aw > 0) {
        var ay = base - Math.min(aw / ftp * 100, 150) / 150 * (base - top);
        over += '<rect x="' + (x + 1).toFixed(1) + '" y="' + (ay - 1.5).toFixed(1) + '" width="' + Math.max(w - 2.2, .6).toFixed(1) + '" height="3" rx="1.5" fill="#10233d"/>';
      }
      x += w;
    });
    out += over;
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + out + '</svg>';
  }
  // 인도어 구간 정의 → [[초, FTP%]]. 못 구하면 null(그래프 없이 올라감)
  function workoutGraph(wid) {
    var u = window.journalWorkoutGraphUtils;
    if (!wid || !u || !u.loadWorkoutSegmentsForJournal) return Promise.resolve(null);
    return Promise.race([u.loadWorkoutSegmentsForJournal(wid), new Promise(function (r) { setTimeout(function () { r(null); }, 6000); })]).then(function (res) {
      var segs = (res && res.segments) || [], g = [];
      segs.forEach(function (sg, gi) {
        var d = Number(sg.duration_sec != null ? sg.duration_sec : sg.duration) || 0;
        var pct = typeof window.getSegmentFtpPercent === 'function' ? window.getSegmentFtpPercent(sg) : Number(sg.target_value) || 0;
        var to = Number(sg.ramp_to_value);
        if (sg.ramp && sg.ramp !== 'none' && to > 0) pct = (pct + to) / 2; // shortcut: 램프는 평균 높이로 표시, 필요하면 사다리꼴로
        if (d > 0) g.push([Math.round(d), Math.round(pct), gi]);
      });
      return g.length && g.length <= 120 ? g : null;
    }).catch(function () { return null; });
  }

  // 인도어 후기 카드의 워크아웃 그래프·달성도: 워크아웃 > 나의 훈련 목록과 같은 renderSegmentedWorkoutGraph 로 그리고,
  // 실제 구간 평균 파워(주황 계단선)를 겹쳐 달성도를 보여 준다. 구간 정의는 워크아웃마다 한 번만 불러와 캐시한다.
  var wgCache = {}, wgPend = {}, rgPosts = {}, rgTimer = 0;
  function segPct(sg) {
    var pct = typeof window.getSegmentFtpPercent === 'function' ? window.getSegmentFtpPercent(sg) : Number(sg.target_value) || 0;
    var to = Number(sg.ramp_to_value);
    return sg.ramp && sg.ramp !== 'none' && to > 0 ? (pct + to) / 2 : pct;
  }
  // 달성도 = 구간 길이 가중 평균 min(실제 평균 파워 / 목표 파워, 1) — 목표보다 높게 밟은 구간은 100% 로 본다
  function achOf(segs, actual, ftp) {
    if (!Array.isArray(segs) || !Array.isArray(actual) || !(ftp > 0)) return null;
    var sw = 0, sd = 0;
    segs.forEach(function (sg, i) {
      var d = Number(sg.duration_sec != null ? sg.duration_sec : sg.duration) || 0, tgt = segPct(sg) / 100 * ftp, aw = Number(actual[i]);
      if (!(d > 0) || !(tgt > 0) || actual[i] == null || !(aw >= 0)) return;
      sw += Math.min(aw / tgt, 1) * d; sd += d;
    });
    return sd > 0 ? Math.round(sw / sd * 100) : null;
  }
  function rgInner(r) {
    if (r.workout_id && wgCache[r.workout_id] === undefined) return '<div class="ch-rg workout-card__graph" data-rgg="' + r.id + '"><div class="segmented-workout-graph-empty">그래프 불러오는 중…</div></div>';
    if (r.workout_id && wgCache[r.workout_id]) return '<div class="ch-rg workout-card__graph" data-rgg="' + r.id + '"></div><span class="ch-rec__ach" data-rga="' + r.id + '" hidden></span>';
    return graphSvg(r.graph);
  }
  function rgPaint() {
    rgTimer = 0;
    [].forEach.call(document.querySelectorAll('[data-rgg]'), function (el) {
      var p = rgPosts[el.getAttribute('data-rgg')], segs = p && wgCache[p.workout_id];
      if (!segs || el.getAttribute('data-rgp') === '1' || typeof window.renderSegmentedWorkoutGraph !== 'function') return;
      var ftp = Number(p.ftp_at_time) || 0, seg = Array.isArray(p.segment_avg_watts) ? p.segment_avg_watts : null;
      window.renderSegmentedWorkoutGraph(el, segs, { maxHeight: 100, ftpLinePercent: 100 / 1.4, actualSegmentAvgWatts: seg, actualFtp: ftp > 0 ? ftp : null });
      el.setAttribute('data-rgp', '1');
      var a = achOf(segs, seg, ftp), b = el.parentNode.querySelector('[data-rga]');
      if (b && a != null) { b.textContent = '달성도 ' + a + '%'; b.hidden = false; }
    });
  }
  function rgSoon() { if (!rgTimer) rgTimer = setTimeout(rgPaint, 30); }
  function rgLoad(r) {
    var wid = r.workout_id;
    rgPosts[r.id] = r;
    rgSoon();
    if (!wid || wgCache[wid] !== undefined || wgPend[wid]) return;
    var u = window.journalWorkoutGraphUtils;
    if (!u || !u.loadWorkoutSegmentsForJournal) return;
    wgPend[wid] = 1;
    Promise.race([u.loadWorkoutSegmentsForJournal(wid), new Promise(function (x) { setTimeout(function () { x(null); }, 6000); })]).then(function (res) {
      var segs = res && res.segments;
      wgCache[wid] = Array.isArray(segs) && segs.length ? segs : false; delete wgPend[wid];
      // 불러오는 중 표시를 실제 카드/그래프 자리로 교체(같은 워크아웃의 모든 카드)
      [].forEach.call(document.querySelectorAll('[data-rgg]'), function (el) {
        var p = rgPosts[el.getAttribute('data-rgg')];
        if (p && p.workout_id === wid && el.parentNode) el.parentNode.innerHTML = rgInner(p);
      });
      rgSoon();
    }).catch(function () { wgCache[wid] = false; delete wgPend[wid]; });
  }

  // 오늘(한국 시간) 올라온 글이면 제목 끝 new 배지
  function kstDay(t) { var d = new Date(new Date(t).getTime() + 9 * 3600000); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }
  function newBadge(r) { return r && r.created_at && kstDay(r.created_at) === kstDay(Date.now()) ? '<em class="ch-new">new</em>' : ''; }

  function recStats(r) {
    if (r.indoor) return [[hms(r.duration_sec), '', '훈련시간'], [r.avg_watts > 0 ? r.avg_watts : '-', 'W', '평균파워'], [r.avg_hr > 0 ? r.avg_hr : '-', '', '평균심박'],
      [r.tss > 0 ? Math.round(r.tss) : '-', '', 'TSS'], [r.intensity_factor > 0 ? Number(r.intensity_factor).toFixed(2) : '-', '', 'IF']];
    return r.sport === 'run'
      ? [[num(r.distance_km, 1), 'km', '거리'], [paceText(r.avg_speed_kmh), '', '페이스 /km'], [r.elevation_gain_m > 0 ? Math.round(r.elevation_gain_m) : '-', 'm', '고도']]
      : [[num(r.distance_km, 1), 'km', '거리'], [r.elevation_gain_m > 0 ? Number(Math.round(r.elevation_gain_m)).toLocaleString('ko-KR') : '-', 'm', '획득고도'], [num(r.avg_speed_kmh, 1), '', '평속 km/h']];
  }

  // 점은 장마다 그 장 안에 그려서(현재 장 = 진한 점) 어느 장에서도 항상 보인다
  function dots(cur, n) { var o = ''; for (var k = 0; k < n; k++) o += '<i' + (k === cur ? ' class="on"' : '') + '></i>'; return '<span class="ch-dots">' + o + '</span>'; }
  function feedHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) {
      return '<div class="ch-empty-card"><strong>첫 후기의 주인공이 되어 보세요</strong>' +
        '<p>저장한 주행 기록이 지도와 숫자가 담긴 카드로 만들어져요.</p><button type="button" class="ch-btn" data-act="post">후기 쓰기</button></div>';
    }
    return '<div class="ch-rail">' + list.map(function (r, i) { return recCardHtml(r, i); }).join('') + '</div>';
  }
  function recCardHtml(r, i, wide, noNew) {
      var st = recStats(r), imgs = (r.images || []).slice(0, 4);
      return '<article class="ch-rec' + (wide ? ' ch-rec--wide' : '') + (imgs.length ? ' ch-rec--sl' : '') + '">' +
        (imgs.length ? '<div class="ch-rec__slides"><div class="ch-rec__s1">' : '') +
        '<div class="ch-rec__media"><div class="ch-rec__map ch-rec__map--' + (r.indoor ? 'indoor' : r.sport) + '"'+ '>' + (r.indoor ? (rgLoad(r), rgInner(r)) : routeSvg(r.polyline, r.sport)) + '</div>' +
          '<span class="ch-rec__sport">' + (r.indoor ? 'INDOOR' : r.sport === 'run' ? 'RUN' : 'CYCLE') + '</span>' +
          (i >= 0 && i < 3 && r.clap_count > 0 ? '<span class="ch-rec__rank">' + (i + 1) + '</span>' : '') +
          '</div>' +
        '<div class="ch-rec__body"><div class="ch-rec__who">' + esc(r.owner_name) + '님 · ' + dayText(r.activity_date) + '</div>' +
          '<strong class="ch-rec__title">' + esc(r.title) + (noNew ? '' : newBadge(r)) + '</strong>' +
          '<div class="ch-rec__stats' + (r.indoor ? ' ch-rec__stats--5' : '') + '">' + st.map(function (x) { return '<div><b>' + x[0] + '<small>' + x[1] + '</small></b><i>' + x[2] + '</i></div>'; }).join('') + '</div>' +
          (r.comment ? '<p class="ch-rec__cmt">' + esc(r.comment) + '</p>' : '') +
          '<div class="ch-rec__foot"><button type="button" class="ch-clap" data-act="clap" data-id="' + r.id + '" aria-pressed="' + !!r.clapped + '"' + (r.is_mine ? ' disabled title="내 기록"' : '') + '>👏 <span>' + (r.clap_count || 0) + '</span></button>' +
          (r.is_mine ? '<button type="button" class="ch-link" data-act="unpost" data-id="' + r.id + '">내리기</button>' : '<button type="button" class="ch-link" data-act="report-rec" data-id="' + r.id + '">신고</button>') + '</div></div>' +
        (imgs.length ? dots(0, imgs.length + 1) + '</div>' + imgs.map(function (u, k) { return '<div class="ch-rec__img"><img src="' + esc(u) + '" alt="" loading="lazy" />' + dots(k + 1, imgs.length + 1) + '</div>'; }).join('') + '</div>' : '') + '</article>';
  }


  window.stelvioReviewCardHtml = function (r) { return recCardHtml(r, -1, true, true); }; // 홈 2 새 소식 후기 펼침용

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
    var TL = { thread: '글', comment: '댓글', record: '후기' };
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
    sh.__f = []; sh.__u = []; sh.__name = null;
    function listView() {
      sh.__pick = null;
      sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="후기 쓰기">' +
        '<div class="ch-sheet__head"><h3>어떤 기록으로 후기를 쓸까요?</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
        '<div id="chRecList" class="ch-sheet__list">' + (sh.__list ? '' : '<div class="ch-empty">기록을 불러오는 중…</div>') + '</div></div>';
      if (sh.__list) fillList(sh.__list);
    }
    function composeView() {
      var pk = sh.__pick;
      sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="후기 쓰기">' +
        '<div class="ch-sheet__head"><h3>' + esc(pk.title) + '</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
        '<input id="chNick" class="ch-input" maxlength="20" placeholder="표시할 이름" value="' + esc(sh.__name || '') + '" />' +
        '<textarea id="chBody2" class="ch-input ch-textarea" maxlength="300" placeholder="후기를 적어 주세요 (선택)">' + esc(sh.__b || '') + '</textarea>' +
        '<div class="ch-photos">' + sh.__f.map(function (f, i) {
          return '<span class="ch-photo"><img src="' + esc(sh.__u[i]) + '" alt="" /><button type="button" data-rmf="' + i + '" aria-label="사진 빼기">×</button></span>';
        }).join('') + (sh.__f.length < 4 ? '<button type="button" class="ch-photo ch-photo--add" data-addf="1" aria-label="사진 추가">＋<small>사진</small></button>' : '') +
        '<input type="file" id="chFile" accept="image/*" multiple hidden /></div>' +
        '<button type="button" class="ch-btn ch-btn--block" id="chSubmit">후기 올리기</button>' +
        '<button type="button" class="ch-link" data-sheet="back" style="margin-top:8px">다른 기록 고르기</button></div>';
    }
    function keep() { sh.__name = ($('chNick') || {}).value; sh.__b = ($('chBody2') || {}).value; }
    function free() { sh.__u.forEach(function (u) { URL.revokeObjectURL(u); }); }
    el.appendChild(sh);
    listView();
    sh.addEventListener('change', function (e) {
      if (e.target.id !== 'chFile') return;
      keep();
      Array.prototype.slice.call(e.target.files || []).forEach(function (f) {
        if (sh.__f.length < 4 && /^image\//.test(f.type)) { sh.__f.push(f); sh.__u.push(URL.createObjectURL(f)); }
      });
      composeView();
    });
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { free(); sh.remove(); return; }
      if (e.target.closest('[data-sheet="back"]')) { keep(); listView(); return; }
      if (e.target.closest('[data-addf]')) { $('chFile').click(); return; }
      var rm = e.target.closest('[data-rmf]');
      if (rm) { keep(); var k = Number(rm.dataset.rmf); URL.revokeObjectURL(sh.__u[k]); sh.__f.splice(k, 1); sh.__u.splice(k, 1); composeView(); return; }
      var b = e.target.closest('[data-pick]');
      if (b && !b.disabled) {
        sh.__pick = { t: b.dataset.t, id: Number(b.dataset.pick), wid: b.dataset.wid || '', title: b.dataset.title || '기록' };
        composeView();
        if (sh.__name == null) { // 기본값은 실명. 가져오는 동안 비어 있어도 직접 입력할 수 있다
          sh.__name = '';
          rpc('fn_community_my_name', {}).then(function (n) { var i = $('chNick'); if (typeof n === 'string' && i && !i.value) { i.value = n; sh.__name = n; } }).catch(function () {});
        }
        return;
      }
      if (e.target.id !== 'chSubmit') return;
      var btn = e.target, pk = sh.__pick; keep();
      btn.disabled = true; btn.textContent = '올리는 중…';
      var fail = function (m) { btn.disabled = false; btn.textContent = '후기 올리기'; toast(m || '올리지 못했어요. 잠시 후 다시 시도해 주세요.'); };
      Promise.all([pk.wid ? workoutGraph(pk.wid) : Promise.resolve(null),
        uploadPhotos(sh.__f, function (n, tot) { btn.textContent = '사진 올리는 중… ' + n + '/' + tot; })]).then(function (x) {
        return rpc('fn_community_post_record', { p_ref_table: pk.t, p_ref_id: pk.id, p_comment: (sh.__b || '').trim(), p_graph: x[0], p_images: x[1], p_name: (sh.__name || '').trim() || null });
      }).then(function (r) {
        if (!r || !r.success) { fail(r && r.error); return; }
        toast('후기를 올렸어요');
        resetLists(); state.cache.stats = undefined;
        free(); sh.remove(); renderBody();
      }).catch(function () { fail(); });
    });
    function fillList(list) {
      var box = $('chRecList');
      if (!box) return;
      if (!list.length) { box.innerHTML = '<div class="ch-empty">최근 30일 안에 저장된 1km 이상의 기록이 없어요. 주행을 저장하면 여기에 나타나요.</div>'; return; }
      box.innerHTML = list.map(function (x) {
        return '<div class="ch-pick"><span class="ch-pick__sport ch-pick__sport--' + (x.indoor ? 'indoor' : x.sport) + '">' + (x.indoor ? 'INDOOR' : x.sport === 'run' ? 'RUN' : 'CYCLE') + '</span>' +
          '<span class="ch-pick__txt"><strong>' + esc(x.title) + '</strong><small>' + dayText(x.activity_date) + (x.indoor
            ? ' · ' + hms(x.duration_sec) + (x.avg_watts > 0 ? ' · ' + x.avg_watts + 'W' : '') + (x.tss > 0 ? ' · TSS ' + Math.round(x.tss) : '')
            : ' · ' + num(x.distance_km, 1) + 'km' + (x.elevation_gain_m > 0 ? ' · ' + Math.round(x.elevation_gain_m) + 'm' : '')) + '</small></span>' +
          (x.posted ? '<span class="ch-pick__done">올림</span>' : '<button type="button" class="ch-btn ch-btn--sm" data-t="' + x.ref_table + '" data-title="' + esc(x.title) + '" data-pick="' + x.ref_id + '"' + (x.workout_id ? ' data-wid="' + esc(x.workout_id) + '"' : '') + '>올리기</button>') +
          // 인도어 기록: 후기 카드와 같은 워크아웃 그래프(주황 실제 파워선·달성도)
          (x.indoor && x.workout_id ? (function () { var q = { id: 'p' + x.ref_id, workout_id: x.workout_id, ftp_at_time: x.ftp_at_time, segment_avg_watts: x.segment_avg_watts }; rgLoad(q); return '<div class="ch-rec__map ch-rec__map--indoor ch-pick__g">' + rgInner(q) + '</div>'; })() : '') + '</div>';
      }).join('');
    }
    rpc('fn_community_my_records', { p_limit: 20 }).then(function (r) {
      sh.__list = (r && r.items) || [];
      fillList(sh.__list);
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
  function boardOfTab() { return state.tab === 'route' ? 'route' : (state.tab === 'free' || state.tab === 'qna' || state.tab === 'review') ? state.sport : ''; }
  function tkey(type) { return type + '|' + boardOfTab() + '|' + (type === 'qna' ? state.sub || '' : ''); }

  function threadsHtml(type, list, more) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) {
      return '<div class="ch-empty-card"><strong>' + (type === 'qna' ? '아직 질문이 없어요' : '아직 글이 없어요') + '</strong>' +
        '<p>' + (type === 'qna' ? '코스, 장비, 훈련, 길 찾기까지 궁금한 걸 먼저 물어보세요.' : '오늘 달린 이야기, 장비 자랑, 뭐든 좋아요.') + '</p>' +
        '<button type="button" class="ch-btn" data-act="write" data-type="' + type + '">' + (type === 'qna' ? '질문하기' : '글쓰기') + '</button></div>';
    }
    return threadRowsHtml(type, list) + (more ? '<button type="button" class="ch-more" data-act="more" data-type="' + type + '">더 보기</button>' : '');
  }
  function threadRowsHtml(type, list) {
    return '<div class="ch-list">' + list.map(function (t) {
      return '<button type="button" class="ch-row" data-act="thread" data-id="' + t.id + '">' +
        (type === 'talk' && t.thumb ? '<span class="ch-row__av"><img src="' + esc(t.thumb) + '" alt="" loading="lazy" decoding="async" /></span>' : '') +
        '<span class="ch-row__main"><strong>' + esc(t.title) + '</strong>' +
        '<small>' + (BOARD_LABEL[t.board] || '') + (t.sub ? ' · ' + SUB_LABEL[t.sub] : '') + ' · ' + esc(t.owner_name) + ' · ' + relTime(t.created_at) + (t.image_count > 0 ? ' · 📷' + t.image_count : '') + (type === 'talk' && t.like_count != null ? ' · ♥ ' + t.like_count + ' · 조회 ' + (t.view_count || 0) : '') + '</small></span>' +
        (t.accepted ? '<span class="ch-badge ch-badge--ok">채택됨</span>' : '') +
        '<span class="ch-cnt"><b>' + (t.comment_count || 0) + '</b>' + (type === 'qna' ? '답변' : '댓글') + '</span></button>';
    }).join('') + '</div>';
  }

  function subChipsHtml() {
    if (state.tab !== 'route') return '';
    var items = [['', '전체'], ['course', '코스'], ['navi', '자전거 내비'], ['transit', '대중교통']];
    return '<div class="ch-chips">' + items.map(function (c) {
      return '<button type="button" class="ch-chip" data-act="sub" data-sub="' + c[0] + '" aria-pressed="' + (state.sub === c[0]) + '">' + c[1] + '</button>';
    }).join('') + '</div>';
  }

  function openWriteSheet(type, edit) {
    var el = $('communityHubScreen');
    var old = $('chSheet'); if (old) old.remove();
    var board = edit ? edit.board : (boardOfTab() || 'cycle'), sub = edit ? edit.sub || '' : '';
    var sh = document.createElement('div');
    sh.id = 'chSheet'; sh.className = 'ch-sheet';
    function chipRow(attr, items, cur) {
      return '<div class="ch-chips">' + items.map(function (c) {
        return '<button type="button" class="ch-chip" ' + attr + '="' + c[0] + '" aria-pressed="' + (c[0] === cur) + '">' + c[1] + '</button>';
      }).join('') + '</div>';
    }
    function draw() {
      sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="' + (type === 'qna' ? '질문하기' : '글쓰기') + '">' +
        '<div class="ch-sheet__head"><h3>' + (edit ? '글 수정' : type === 'qna' ? '무엇이 궁금하세요?' : '어떤 이야기를 나눌까요?') + '</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
        (edit ? '' : chipRow('data-board', [['cycle', 'CYCLE'], ['run', 'RUN'], ['route', '루트맵']], board)) +
        (!edit && type === 'qna' && board === 'route' ? chipRow('data-wsub', [['', '선택 안 함'], ['course', '코스'], ['navi', '자전거 내비'], ['transit', '대중교통']], sub) : '') +
        '<input id="chTitle" class="ch-input" maxlength="60" placeholder="제목 (2~60자)" value="' + esc(sh.__t || '') + '" />' +
        '<textarea id="chBody2" class="ch-input ch-textarea" maxlength="2000" placeholder="내용을 적어 주세요">' + esc(sh.__b || '') + '</textarea>' +
        '<div class="ch-photos">' + sh.__p.map(function (p, i) {
          return '<span class="ch-photo' + (i === 0 ? ' is-cover' : '') + '"><img src="' + esc(p.url || p.prev) + '" alt="" /><button type="button" data-rmf="' + i + '" aria-label="사진 빼기">×</button>' +
            '<button type="button" class="ch-photo__cv" data-cover="' + i + '">' + (i === 0 ? '대표' : '대표로') + '</button></span>';
        }).join('') + (sh.__p.length < 4 ? '<button type="button" class="ch-photo ch-photo--add" data-addf="1" aria-label="사진 추가">＋<small>사진</small></button>' : '') +
        '<input type="file" id="chFile" accept="image/*" multiple hidden /></div>' +
        '<button type="button" class="ch-btn ch-btn--block" id="chSubmit">' + btnLabel + '</button></div>';
    }
    var btnLabel = edit ? '수정 저장' : type === 'qna' ? '질문 올리기' : '글 올리기';
    sh.__p = edit ? (edit.images || []).map(function (u) { return { url: u }; }) : [];
    if (edit) { sh.__t = edit.title; sh.__b = edit.body; }
    function freeP() { sh.__p.forEach(function (p) { if (p.prev) URL.revokeObjectURL(p.prev); }); }
    draw(); el.appendChild(sh);
    sh.addEventListener('change', function (e) {
      if (e.target.id !== 'chFile') return;
      sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value;
      Array.prototype.slice.call(e.target.files || []).forEach(function (f) {
        if (sh.__p.length < 4 && /^image\//.test(f.type)) sh.__p.push({ file: f, prev: URL.createObjectURL(f) });
      });
      draw();
    });
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { freeP(); sh.remove(); return; }
      if (e.target.closest('[data-addf]')) { $('chFile').click(); return; }
      var cv = e.target.closest('[data-cover]');
      if (cv) { sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value; sh.__p.unshift(sh.__p.splice(Number(cv.dataset.cover), 1)[0]); draw(); return; }
      var rm = e.target.closest('[data-rmf]');
      if (rm) { sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value; var k = Number(rm.dataset.rmf); if (sh.__p[k].prev) URL.revokeObjectURL(sh.__p[k].prev); sh.__p.splice(k, 1); draw(); return; }
      var b = e.target.closest('[data-board]'), w = e.target.closest('[data-wsub]');
      if (b || w) {
        sh.__t = ($('chTitle') || {}).value; sh.__b = ($('chBody2') || {}).value;
        if (b) { board = b.dataset.board; if (board !== 'route') sub = ''; } else sub = w.dataset.wsub;
        draw(); return;
      }
      if (e.target.id !== 'chSubmit') return;
      var btn = e.target; btn.disabled = true; btn.textContent = '올리는 중…';
      var title = $('chTitle').value, body = $('chBody2').value;
      var news = sh.__p.filter(function (p) { return p.file; }).map(function (p) { return p.file; });
      uploadPhotos(news, function (n, tot) { btn.textContent = '사진 올리는 중… ' + n + '/' + tot; })
        .then(function (up) {
          var ni = 0, urls = sh.__p.map(function (p) { return p.file ? up[ni++] : p.url; }); // 순서 유지: 첫 장 = 대표
          return edit ? rpc('fn_community_thread_update', { p_id: edit.id, p_title: title, p_body: body, p_images: urls })
            : rpc('fn_community_thread_create', { p_type: type, p_board: board, p_sub: sub || null, p_title: title, p_body: body, p_images: urls });
        })
        .then(function (r) {
          if (!r || !r.success) { btn.disabled = false; btn.textContent = btnLabel; toast((r && r.error) || (edit ? '수정하지 못했어요.' : '올리지 못했어요.')); return; }
          toast(edit ? '글을 수정했어요' : type === 'qna' ? '질문을 올렸어요' : '글을 올렸어요');
          resetLists(); state.cache.stats = undefined; freeP(); sh.remove(); renderBody();
          if (edit && edit.after) edit.after();
        }).catch(function () { btn.disabled = false; btn.textContent = '다시 시도'; toast('올리지 못했어요. 잠시 후 다시 시도해 주세요.'); });
    });
  }

  function openThread(id, fromHome) {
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
        pg.__t = t;
        box.innerHTML =
          '<div class="ch-tags"><span class="ch-tag">' + (t.type === 'qna' ? 'Q&A' : '자유') + '</span><span class="ch-tag">' + (BOARD_LABEL[t.board] || '') + (t.sub ? ' · ' + SUB_LABEL[t.sub] : '') + '</span></div>' +
          '<h2 class="ch-th__title">' + esc(t.title) + '</h2>' +
          '<div class="ch-th__meta">' + esc(t.owner_name) + ' · ' + relTime(t.created_at) + (t.view_count != null ? ' · 조회 ' + t.view_count : '') + '</div>' +
          '<div class="ch-th__body">' + esc(t.body) + '</div>' +
          ((t.images || []).length ? '<div class="ch-th__imgs">' + t.images.map(function (u) { return '<img src="' + esc(u) + '" alt="" loading="lazy" data-pg="zoom" data-src="' + esc(u) + '" />'; }).join('') + '</div>' : '') +
          '<div class="ch-th__acts">' + (t.like_count != null ? '<button type="button" class="ch-link ch-like" data-pg="like" aria-pressed="' + !!t.liked + '">♥ 좋아요 <b>' + t.like_count + '</b></button>' : '') + (t.is_mine ? '<button type="button" class="ch-link" data-pg="edit-thread">수정</button>' : '') + (t.is_mine || r.is_admin ? '<button type="button" class="ch-link" data-pg="del-thread">삭제</button>' : '') +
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
    function done() { resetLists(); state.cache.stats = undefined; renderBody(); }
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-pg]'); if (!a) return;
      var k = a.dataset.pg, cid = Number(a.dataset.cid);
      if (k === 'close') { pg.remove(); if (fromHome && typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen'); return; } // 홈 2 에서 연 글은 홈 2 로
      if (k === 'zoom') {
        var z = document.createElement('div'); z.className = 'ch-zoom'; z.innerHTML = '<img src="' + esc(a.dataset.src) + '" alt="" />';
        z.addEventListener('click', function () { z.remove(); }); pg.appendChild(z); return;
      }
      if (k === 'like') {
        rpc('fn_community_thread_like', { p_id: id }).then(function (r) {
          if (!r || !r.success) { toast((r && r.error) || '좋아요를 누르지 못했어요.'); return; }
          a.setAttribute('aria-pressed', String(!!r.liked)); a.querySelector('b').textContent = r.count; state.cache.paged = {};
        }).catch(function () { toast('좋아요를 누르지 못했어요.'); });
        return;
      }
      if (k === 'edit-thread') {
        var t0 = pg.__t; if (!t0) return;
        openWriteSheet(t0.type, { id: id, board: t0.board, sub: t0.sub, title: t0.title, body: t0.body, images: t0.images || [], after: function () { done(); load(); } });
        return;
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
    m.innerHTML = '<button type="button" data-fab="post">📍 후기 쓰기<small>저장한 주행을 카드로</small></button>' +
      '<button type="button" data-fab="qna">❓ Q&A 질문하기<small>코스·장비·길 찾기</small></button>' +
      '<button type="button" data-fab="talk">💬 자유 글쓰기<small>자유롭게 나누기</small></button>';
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

  // GPX 글자 + 제목 → 경로 계산 → 스토리지 저장 → 공개 코스 등록 (직접 올리기·수집 공통)
  // 수집한 GPX 파일명: 올리는 날짜(한국) + 순번 001~999 (예: 20261213001.gpx). 같은 날 이미 있는 번호는 건너뛴다
  function nextGpxName(dir) {
    var st = window.firebaseStorageV9, fns = window._firebaseStorageFns || {};
    var d = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).replace(/-/g, '');
    var lk = 'ch_gpxseq_' + d, n = Number(localStorage.getItem(lk) || 0);
    function probe() {
      n++;
      if (n > 999) return Promise.reject(new Error('오늘 GPX 번호(001~999)를 모두 사용했어요.'));
      var name = d + String(n).padStart(3, '0');
      return fns.getDownloadURL(fns.ref(st, dir + name + '.gpx')).then(probe, function () { try { localStorage.setItem(lk, String(n)); } catch (e) {} return name; });
    }
    return probe();
  }
  function publishCourse(txt, title, renamed) {
    var api = window.stelvioRouteApi || {}, st = window.firebaseStorageV9, fns = window._firebaseStorageFns || {};
    var u = window.authV9 && window.authV9.currentUser ? window.authV9.currentUser.uid : '';
    if (!u || !st || !fns.ref || !fns.uploadBytes || !fns.getDownloadURL || !api.crsSig) return Promise.reject(new Error('올리기 기능을 불러오지 못했어요. 새로고침 후 다시 시도해 주세요.'));
    var doc = new DOMParser().parseFromString(txt, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return Promise.reject(new Error('GPX 형식이 올바르지 않아요.'));
    var ll = [];
    doc.querySelectorAll('trkpt, rtept').forEach(function (n) {
      var la = parseFloat(n.getAttribute('lat')), lo = parseFloat(n.getAttribute('lon'));
      if (!isNaN(la) && !isNaN(lo)) ll.push([la, lo]);
    });
    if (ll.length < 2) return Promise.reject(new Error('코스 포인트가 없는 GPX 예요.'));
    var sg = api.crsSig(ll);
    if (!(sg.distance_m > 0)) return Promise.reject(new Error('코스 거리를 계산하지 못했어요.'));
    var dir = 'open_riding_gpx/drawn_' + u + '/';
    return (renamed ? nextGpxName(dir) : Promise.resolve(String(Date.now()))).then(function (base) {
      var r = fns.ref(st, dir + base + '.gpx');
      return fns.uploadBytes(r, new Blob([txt], { type: 'application/gpx+xml' }), { contentType: 'application/gpx+xml' })
        .then(function () { return { url: null, r: r, base: base }; });
    }).then(function (o) { return fns.getDownloadURL(o.r).then(function (u2) { publishCourse.last = o.base + '.gpx'; return u2; }); })
      .then(function (url) { return rpc('fn_route_course_save', { p: { gpx_url: url, ride_id: '', title: title, description: null, is_public: true, sig: sg.sig, distance_m: sg.distance_m } }); })
      .then(function (res) {
        if (!res || !res.success) throw new Error((res && res.error) || '올리지 못했어요.');
        if (api.reloadCourses) api.reloadCourses();
        return res;
      });
  }

  // 관리자: 너구리 바이크랩 코스 목록에서 골라 한꺼번에 올리기
  function openCourseCollect() {
    var el = $('communityHubScreen'); if (!el) return;
    var old = $('chPage'); if (old) old.remove();
    var pg = document.createElement('div');
    pg.id = 'chPage'; pg.className = 'ch-page';
    pg.innerHTML = '<div class="ch-page__bar"><button type="button" class="ch-back" data-cc="close" aria-label="닫기"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button></div>' +
      '<div class="ch-page__body"><h2 class="ch-th__title">코스 수집</h2><p class="ch-th__meta">너구리 바이크랩 코스 페이지의 주소를 넣고 불러오세요. 올릴 코스를 체크하면 GPX 파일과 정보가 코스 리스트에 올라가요.</p>' +
      '<div class="ch-cc__url"><input id="chCcUrl" class="ch-input" value="https://nugoori.com/courses?n=485" /><button type="button" class="ch-btn ch-btn--sm" data-cc="load">불러오기</button></div>' +
      '<div id="chCcBody"></div></div>';
    el.appendChild(pg);
    var items = [], q = '', busy = false;
    function call(body) {
      return import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseEdgeAsUser('course-collector', body); });
    }
    function vis() { return items.filter(function (x) { return !q || (x.name + ' ' + x.start + ' ' + x.end + ' ' + x.sido).toLowerCase().indexOf(q) >= 0; }); }
    function draw() {
      var box = $('chCcBody'); if (!box) return;
      var v = vis(), shown = v.slice(0, 100), n = items.filter(function (x) { return x.sel; }).length;
      box.innerHTML = '<div class="ch-cc__bar"><input id="chCcQ" class="ch-input" placeholder="이름·지역 검색" value="' + esc(q) + '" />' +
        '<button type="button" class="ch-link" data-cc="all">' + (v.length && v.every(function (x) { return x.sel; }) ? '전체 해제' : '검색된 코스 전체 선택') + '</button></div>' +
        '<div class="ch-cc__count">' + v.length + '개 중 ' + shown.length + '개 표시 · 체크 ' + n + '개</div>' +
        shown.map(function (x) {
          return '<div class="ch-cc__row' + (x.state ? ' is-' + x.state : '') + '" data-id="' + esc(x.id) + '"><input type="checkbox" class="ch-cc__ck" data-cc="ck" aria-label="선택"' + (x.sel ? ' checked' : '') + (x.state === 'ok' ? ' disabled' : '') + ' />' +
            '<div class="ch-cc__main"><input class="ch-input ch-cc__title" data-cc="title" maxlength="40" value="' + esc(x.title) + '" />' +
            '<small class="ch-course__loc">' + ICO_PIN + esc(x.start || '-') + (x.end ? ARROW + esc(x.end) : '') + ' · ' + (x.km ? x.km.toFixed(1) : '-') + 'km</small>' +
            '<small class="ch-cc__file">' + esc(x.gpx.split('/').pop()) + (x.msg ? ' · ' + esc(x.msg) : '') + '</small></div></div>';
        }).join('') +
        '<button type="button" class="ch-btn ch-btn--block ch-cc__go" data-cc="go"' + (n && !busy ? '' : ' disabled') + '>' + (busy ? '올리는 중…' : '체크한 코스 ' + n + '개 올리기') + '</button>';
      var qi = $('chCcQ'); qi.addEventListener('input', function () { q = qi.value.trim().toLowerCase(); var pos = qi.selectionStart; draw(); var q2 = $('chCcQ'); q2.focus(); q2.setSelectionRange(pos, pos); });
    }
    function byId(id) { return items.filter(function (x) { return x.id === id; })[0]; }
    pg.addEventListener('input', function (e) {
      if (e.target.dataset.cc !== 'title') return;
      var x = byId(e.target.closest('.ch-cc__row').dataset.id); if (x) x.title = e.target.value;
    });
    pg.addEventListener('change', function (e) {
      if (e.target.dataset.cc !== 'ck') return;
      var x = byId(e.target.closest('.ch-cc__row').dataset.id); if (x) { x.sel = e.target.checked; draw(); }
    });
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-cc]'); if (!a) return;
      var act = a.dataset.cc;
      if (act === 'close') { pg.remove(); state.cache.courses = null; renderBody(); return; }
      if (act === 'all') { var v = vis(), on = !v.every(function (x) { return x.sel; }); v.forEach(function (x) { if (x.state !== 'ok') x.sel = on; }); draw(); return; }
      if (act === 'load') {
        a.disabled = true; $('chCcBody').innerHTML = '<div class="ch-empty">코스 목록을 불러오는 중…</div>';
        call({ action: 'list', url: $('chCcUrl').value.trim() }).then(function (r) {
          if (!r || !r.success) throw new Error((r && r.error) || '불러오지 못했어요.');
          items = (r.items || []).map(function (c) { c.title = cleanTitle(c.name).slice(0, 40); c.sel = false; return c; });
          q = ''; draw();
        }).catch(function (err) { $('chCcBody').innerHTML = '<div class="ch-empty">' + esc((err && err.message) || '불러오지 못했어요.') + '</div>'; })
          .then(function () { a.disabled = false; });
        return;
      }
      if (act === 'go') {
        var todo = items.filter(function (x) { return x.sel && x.state !== 'ok'; });
        if (!todo.length || busy) return;
        busy = true; var okN = 0, i = 0;
        (function next() {
          if (i >= todo.length) { busy = false; draw(); toast('코스 ' + okN + '개를 올렸어요' + (okN < todo.length ? ' (' + (todo.length - okN) + '개 실패)' : '')); return; }
          var x = todo[i++]; x.state = ''; x.msg = '올리는 중…'; draw();
          call({ action: 'gpx', url: x.gpx }).then(function (r) {
            if (!r || !r.success) throw new Error((r && r.error) || 'GPX 를 받지 못했어요.');
            return publishCourse(r.gpx, (x.title || x.name).trim().slice(0, 40) || x.name.slice(0, 40), true);
          }).then(function () { x.state = 'ok'; x.sel = false; x.msg = '올림 · ' + publishCourse.last; okN++; })
            .catch(function (err) { x.state = 'err'; x.msg = (err && err.message) || '실패'; })
            .then(next);
        })();
      }
    });
  }

  // 코스 올리기: 제목 + GPX 파일 → Firebase 스토리지에 저장 → 공개 코스로 등록(코스 리스트에 바로 표시)
  function openCourseUpload() {
    var el = $('communityHubScreen');
    var old = $('chSheet'); if (old) old.remove();
    var sh = document.createElement('div');
    sh.id = 'chSheet'; sh.className = 'ch-sheet';
    sh.innerHTML = '<div class="ch-sheet__dim" data-sheet="close"></div><div class="ch-sheet__panel" role="dialog" aria-label="코스 올리기">' +
      '<div class="ch-sheet__head"><h3>코스 올리기</h3><button type="button" class="ch-link" data-sheet="close">닫기</button></div>' +
      '<input id="chCuTitle" class="ch-input" maxlength="40" placeholder="코스 제목 (예: 북한강 자전거길 왕복)" />' +
      '<label class="ch-file" for="chCuFile"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5"/></svg><span id="chCuName">GPX 파일 선택</span></label>' +
      '<input id="chCuFile" type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" hidden />' +
      '<p class="ch-cu__note">올린 코스는 모두에게 공개되고 코스 리스트에 표시돼요. 같은 경로가 이미 있으면 올릴 수 없어요.</p>' +
      '<button type="button" class="ch-btn ch-btn--block" id="chCuGo">올리기</button></div>';
    el.appendChild(sh);
    var file = null;
    $('chCuFile').addEventListener('change', function (e) {
      file = e.target.files && e.target.files[0] || null;
      $('chCuName').textContent = file ? file.name : 'GPX 파일 선택';
      if (file && !$('chCuTitle').value.trim()) $('chCuTitle').value = file.name.replace(/\.gpx$/i, '').slice(0, 40);
    });
    sh.addEventListener('click', function (e) {
      if (e.target.closest('[data-sheet="close"]')) { sh.remove(); return; }
      if (e.target.id !== 'chCuGo') return;
      var btn = e.target, title = $('chCuTitle').value.trim();
      if (!title) { toast('코스 제목을 입력해 주세요.'); return; }
      if (!file) { toast('GPX 파일을 선택해 주세요.'); return; }
      if (file.size > 8 * 1024 * 1024) { toast('GPX 파일은 8MB 이하만 올릴 수 있어요.'); return; }
      btn.disabled = true; btn.textContent = '올리는 중…';
      file.text().then(function (txt) { return publishCourse(txt, title); }).then(function () {
        toast('코스를 올렸어요');
        state.cache.courses = null; sh.remove(); renderBody();
      }).catch(function (err) {
        toast((err && err.message) || '올리지 못했어요.');
        btn.disabled = false; btn.textContent = '올리기';
      });
    });
  }

  function tileHtml(t) {
    var art = t.img
      ? '<img class="ch-tile__img" src="' + t.img + '" alt="" loading="lazy" decoding="async" />'
      : '<i class="ch-tile__mask" aria-hidden="true"></i>';
    return '<button type="button" class="ch-tile' + (t.cls ? ' ch-tile--' + t.cls : '') + '" data-tab="' + t.id +
      '" aria-pressed="' + (t.id === state.tab) + '">' + art + '<b>' + t.label + '</b><small>' + t.sub + '</small></button>';
  }

  var NAV_LABEL = { affiliate: '제휴/할인', route: '코스맵' };
  // 하단 네비: 홈 + 루트맵·대회·중고랜드·제휴(CYCLE/RUN 은 상단 탭으로 이동)
  var NAVS = '<svg class="open-riding-bottom-glass-nav__icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
  var NAV_TABS = [{ id: 'home', cls: 'home', label: '홈' },
    { id: 'free', cls: 'free', label: '자유', svg: NAVS + '<path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.3A8 8 0 1121 12z"/></svg>' },
    { id: 'qna', cls: 'qna', label: 'Q&A', svg: NAVS + '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 015 .9c0 1.7-2.5 2-2.5 3.6M12 17h.01"/></svg>' },
    { id: 'review', cls: 'review', label: '후기', svg: NAVS + '<path d="M12 3l2.6 5.5 6 .8-4.4 4.1 1.1 6L12 16.6 6.7 19.4l1.1-6L3.4 9.3l6-.8z"/></svg>' }
  ].concat(TABS.filter(function (t) { return t.id === 'route' || t.id === 'affiliate'; }));
  function goHome() { if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen'); }
  function navHtml(t, activeId) {
    if (t.id === 'home') return '<div class="open-riding-bottom-glass-nav__slot"><button type="button" class="open-riding-bottom-glass-nav__btn" data-tab="home" aria-label="홈으로 이동"><svg class="open-riding-bottom-glass-nav__icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/></svg><span class="open-riding-bottom-glass-nav__label">홈</span></button></div>';
    var on = t.id === (activeId || state.tab);
    var art = t.svg ? t.svg : t.img
      ? '<img class="open-riding-bottom-glass-nav__friend-img block object-contain" src="' + t.img + '" alt="" width="22" height="22" decoding="async" />'
      : '<i class="ch-tile__mask ch-navico" aria-hidden="true"></i>';
    return '<div class="open-riding-bottom-glass-nav__slot"><button type="button" class="open-riding-bottom-glass-nav__btn ch-tile--' + t.cls +
      (on ? ' open-riding-bottom-glass-nav__btn--active' : '') + '" data-tab="' + t.id + '" aria-pressed="' + on +
      '" aria-label="' + (NAV_LABEL[t.id] || t.label) + '">' + art + '<span class="open-riding-bottom-glass-nav__label">' + (NAV_LABEL[t.id] || t.label) + '</span></button></div>';
  }

  function shell() {
    var el = $('communityHubScreen');
    if (!el || el.__chReady) return el;
    el.__chReady = true;
    el.style.setProperty('padding-top', '0', 'important'); // 공통 .screen.active 의 위쪽 패딩(!important)을 없애 고정 헤더가 맨 위에 붙게
    el.innerHTML =
      '<div class="ch-wrap">' +
        '<div class="ch-fixed"><div class="ch-top"><button type="button" class="ch-back" id="chBack" aria-label="뒤로 가기">' +
          '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
          '<h1 class="ch-title">라운지</h1><button type="button" class="ch-link ch-admin" id="chAdmin" hidden>신고 관리</button></div>' +
          '<div class="ch-segrow"><div class="ch-seg" id="chSeg" role="tablist" aria-label="종목" data-s=""><i class="ch-seg__thumb" aria-hidden="true"></i><button type="button" role="tab" data-sport="cycle">CYCLE</button><button type="button" role="tab" data-sport="run">RUN</button></div></div>' +
          '<div id="chMe"></div></div>' +
        '<div id="chBody"></div>' +
      '</div>' +
      '<nav id="chNavRoot" class="open-riding-bottom-glass-nav" role="navigation" aria-label="라운지 메뉴"><div class="open-riding-bottom-glass-nav__pill">' +
        '<div class="open-riding-bottom-glass-nav__pill-bg" aria-hidden="true"></div>' +
        '<div class="open-riding-bottom-glass-nav__pill-surface"><div class="open-riding-bottom-glass-nav__inner" id="chLounge"></div></div></div></nav>' +
      '<button type="button" class="ch-fab" id="chFab">＋ 글쓰기</button>';
    $('chFab').addEventListener('click', openFabMenu);
    $('chAdmin').addEventListener('click', openModeration);
    $('chBack').addEventListener('click', function () {
      if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen');
    });
    $('chSeg').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sport]');
      if (!b) return;
      state.sport = b.dataset.sport; state.courseSport = state.raceSport = state.dealSport = null; state.openCourse = null;
      resetPaging();
      renderLounge();
      renderBody();
    });
    $('chLounge').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (!b) return;
      if (b.dataset.tab === 'home') { goHome(); return; }
      state.tab = b.dataset.tab; // 메뉴는 항상 하나가 선택된 상태(다시 눌러도 해제되지 않음)
      state.sub = ''; state.openCourse = null; resetPaging();
      renderLounge();
      renderBody();
    });
    bodyChange = function (e) {
      var f = e.target.dataset && e.target.dataset.cf; if (!f) return;
      if (f === 'sido') { state.cSido = e.target.value; state.cGu = ''; } else state.cGu = e.target.value;
      state.openCourse = null; renderBody();
    };
    bodyClick = function (e) {
      var a = e.target.closest('[data-act]');
      if (!a) return;
      if (boardAct(a)) return;
      if (a.dataset.act === 'market') {
        window.__marketFromHub = true;
        if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      } else if (a.dataset.act === 'course') {
        openCourse(a.dataset.id);
      } else if (a.dataset.act === 'affd') {
        window.__affiliateFromHub = true; window.__affiliateOpenDetailId = a.dataset.id;
        if (typeof window.onAffiliateButtonClick === 'function') window.onAffiliateButtonClick();
        else if (typeof window.showScreen === 'function') window.showScreen('affiliateScreen');
        window.dispatchEvent(new CustomEvent('stelvio-affiliate-nav', { detail: { id: a.dataset.id } }));
      } else if (a.dataset.act === 'affl') {
        window.__affiliateFromHub = true; window.__affiliateOpenDetailId = null;
        if (typeof window.onAffiliateButtonClick === 'function') window.onAffiliateButtonClick();
        else if (typeof window.showScreen === 'function') window.showScreen('affiliateScreen');
        window.dispatchEvent(new CustomEvent('stelvio-affiliate-nav', { detail: { id: null } }));
      } else if (a.dataset.act === 'deal-sport') {
        state.dealSport = a.dataset.sport === 'RUN' ? 'RUN' : 'CYCLE'; state.dealCat = ''; renderBody();
      } else if (a.dataset.act === 'deal-cat') {
        state.dealCat = a.dataset.cat || ''; renderBody();
      } else if (a.dataset.act === 'deal-open') {
        openUrl(a.dataset.url);
      } else if (a.dataset.act === 'deal-admin') {
        openDealAdmin();
      } else if (a.dataset.act === 'course-fav') {
        toggleFav(a.dataset.id); renderBody();
      } else if (a.dataset.act === 'course-favonly') {
        state.courseFavOnly = !state.courseFavOnly; state.openCourse = null; renderBody();
      } else if (a.dataset.act === 'cpage') {
        state.cPage = Math.max(0, (state.cPage || 0) + Number(a.dataset.d || 0)); renderBody();
      } else if (a.dataset.act === 'course-view') {
        state.courseFavOnly = false; state.courseView = a.dataset.view === 'all' ? 'all' : 'map'; state.openCourse = null; renderBody();
      } else if (a.dataset.act === 'kr-pin') {
        state.mapProv = state.mapProv === a.dataset.prov ? '' : a.dataset.prov; state.openCourse = null; renderBody();
      } else if (a.dataset.act === 'kr-clear') {
        state.mapProv = ''; renderBody();
      } else if (a.dataset.act === 'course-sport') {
        state.courseSport = a.dataset.sport === 'RUN' ? 'RUN' : 'CYCLE'; state.openCourse = null; renderBody();
      } else if (a.dataset.act === 'race-sport') {
        state.raceSport = a.dataset.sport === 'RUN' ? 'RUN' : 'CYCLE'; state.openMonth = null; renderBody();
      } else if (a.dataset.act === 'race-month') {
        state.openMonth = state.openMonth === a.dataset.key ? null : a.dataset.key; renderBody();
      } else if (a.dataset.act === 'race-open') {
        openUrl(a.dataset.url);
      } else if (a.dataset.act === 'race-alarm') {
        a.disabled = true;
        rpc('fn_race_alarm_toggle', { p_race_id: Number(a.dataset.id) }).then(function (r) {
          if (!r || !r.success) { toast((r && r.error) || '알림을 바꾸지 못했어요.'); return; }
          (state.cache.races || []).forEach(function (x) { if (String(x.id) === a.dataset.id) x.alarm = r.alarm; });
          toast(r.alarm ? '접수가 시작되면 라운지에서 알려 드릴게요' : '알림을 껐어요');
          renderBody();
        }).catch(function () { toast('알림을 바꾸지 못했어요.'); }).then(function () { a.disabled = false; });
      } else if (a.dataset.act === 'due-close') {
        state.cache.due = null; renderBody();
      } else if (a.dataset.act === 'race-admin') {
        openRaceAdmin();
      } else if (a.dataset.act === 'comp') {
        window.__compFromHub = true;
        var fn = a.dataset.sport === 'RUN' ? window.openCompetitionFromRunBasecamp : window.openCompetitionFromCycleBasecamp;
        if (typeof fn === 'function') fn(); else if (typeof window.showScreen === 'function') window.showScreen('competitionScreen');
      } else if (a.dataset.act === 'cgarmin') {
        var cg = findCourse(a.dataset.id); if (cg) sendCourseToGarmin(cg);
      } else if (a.dataset.act === 'csave') {
        var cc = findCourse(a.dataset.id); if (cc) saveCourseGpx(cc);
      } else if (a.dataset.act === 'course-collect') {
        openCourseCollect();
      } else if (a.dataset.act === 'course-up') {
        openCourseUpload();
      } else if (a.dataset.act === 'draw') {
        if (typeof window.openCourseBuilder === 'function') window.openCourseBuilder(); else toast('코스맵 그리기를 불러오지 못했어요. 새로고침해 주세요.');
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
        if (window.confirm('이 후기를 신고할까요?')) rpc('fn_community_report', { p_target_type: 'record', p_id: Number(a.dataset.id), p_reason: '' })
          .then(function (r) { toast(r && r.success ? '신고했어요. 확인 후 조치할게요.' : ((r && r.error) || '신고하지 못했어요.')); });
      } else if (a.dataset.act === 'post') {
        openPostSheet();
      } else if (a.dataset.act === 'clap') {
        clapClick(a);
      } else if (a.dataset.act === 'unpost') {
        if (window.confirm('이 후기를 내릴까요? 받은 박수도 함께 사라져요.')) {
          rpc('fn_community_post_delete', { p_post_id: Number(a.dataset.id) }).then(function () { resetLists(); renderBody(); });
        }
      } else if (a.dataset.act === 'item') {
        window.__marketFromHub = true;
        if (typeof window.openMarketItemDetail === 'function') window.openMarketItemDetail(a.dataset.id);
        else if (typeof window.navigateToMarketLand === 'function') window.navigateToMarketLand();
      }
    };
    $('chBody').addEventListener('change', bodyChange);
    $('chBody').addEventListener('click', bodyClick);
    return el;
  }

  function renderLounge() {
    $('chLounge').innerHTML = NAV_TABS.map(function (t) { return navHtml(t); }).join('');
    var hub = $('communityHubScreen'); if (hub) hub.dataset.sport = state.sport === 'run' ? 'run' : 'cycle';
    var sg = $('chSeg');
    if (sg) {
      sg.dataset.s = state.sport === 'run' ? 'run' : 'cycle';
      [].forEach.call(sg.querySelectorAll('[data-sport]'), function (b) { b.setAttribute('aria-selected', String(b.dataset.sport === sg.dataset.s)); });
    }
  }

  // ---- 코스: 목록(펼치기) · 지도 · 고도표 · 이미지 저장 ----
  function hav(a, b, c, d) {
    var R = 6371000, p = Math.PI / 180, dl = (c - a) * p, dg = (d - b) * p;
    var x = Math.sin(dl / 2) * Math.sin(dl / 2) + Math.cos(a * p) * Math.cos(c * p) * Math.sin(dg / 2) * Math.sin(dg / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function parseGpx(txt) {
    var doc = new DOMParser().parseFromString(String(txt || ''), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('코스 파일 형식이 올바르지 않아요.');
    var nodes = doc.querySelectorAll('trkpt, rtept'), pts = [];
    for (var i = 0; i < nodes.length && pts.length < 20000; i++) {
      var lat = parseFloat(nodes[i].getAttribute('lat')), lon = parseFloat(nodes[i].getAttribute('lon'));
      if (isNaN(lat) || isNaN(lon)) continue;
      var el = nodes[i].getElementsByTagName('ele')[0], ev = el ? parseFloat(el.textContent) : NaN;
      var lp = pts[pts.length - 1];
      if (lp && hav(lp[0], lp[1], lat, lon) < 3) continue;
      pts.push([lat, lon, isNaN(ev) ? null : ev]);
    }
    if (pts.length < 2) throw new Error('코스 포인트가 없어요.');
    return pts;
  }
  function courseModel(pts) {
    var cum = [0], i;
    for (i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hav(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    var withEle = pts.filter(function (q) { return q[2] !== null; }).length;
    var ele = null, gain = 0, min = 0, max = 0, series = [];
    if (withEle >= pts.length * 0.5) {
      var last = null;
      var raw = pts.map(function (q) { if (q[2] !== null) last = q[2]; return last; });
      var k = raw.findIndex(function (v) { return v !== null; });
      for (i = 0; i < k; i++) raw[i] = raw[k];
      ele = raw.map(function (_, n) { var lo = Math.max(0, n - 2), hi = Math.min(raw.length - 1, n + 2), sum = 0; for (var m = lo; m <= hi; m++) sum += raw[m]; return sum / (hi - lo + 1); });
      min = Math.min.apply(null, ele); max = Math.max.apply(null, ele);
      for (i = 1; i < ele.length; i++) if (ele[i] > ele[i - 1]) gain += ele[i] - ele[i - 1];
      var N = Math.min(120, ele.length);
      for (i = 0; i < N; i++) { var idx = Math.round(i * (ele.length - 1) / Math.max(1, N - 1)); series.push([cum[idx], ele[idx]]); }
    }
    return { pts: pts, km: cum[cum.length - 1] / 1000, hasEle: !!ele, gain: Math.round(gain), min: Math.round(min), max: Math.round(max), series: series };
  }
  function projectPts(pts, W, H, pad) {
    var la = pts.map(function (q) { return q[0]; }), lo = pts.map(function (q) { return q[1]; });
    var minLa = Math.min.apply(null, la), maxLa = Math.max.apply(null, la), minLo = Math.min.apply(null, lo), maxLo = Math.max.apply(null, lo);
    var cosLat = Math.cos((minLa + maxLa) / 2 * Math.PI / 180);
    var w = Math.max((maxLo - minLo) * cosLat, 1e-6), h = Math.max(maxLa - minLa, 1e-6);
    var sc = Math.min((W - pad * 2) / w, (H - pad * 2) / h), ox = (W - w * sc) / 2, oy = (H - h * sc) / 2;
    var step = Math.max(1, Math.ceil(pts.length / 400));
    return pts.filter(function (_, n) { return n % step === 0 || n === pts.length - 1; }).map(function (q) {
      return [ox + (q[1] - minLo) * cosLat * sc, oy + (maxLa - q[0]) * sc];
    });
  }
  function xyPath(xy) { return 'M' + xy.map(function (q) { return q[0].toFixed(1) + ' ' + q[1].toFixed(1); }).join('L'); }

  function mapSvg(m) {
    var W = 320, H = 190, xy = projectPts(m.pts, W, H, 24), d = xyPath(xy), a = xy[0], z = xy[xy.length - 1];
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="ch-cd__svg" role="img" aria-label="코스 지도">' +
      '<rect width="' + W + '" height="' + H + '" fill="#e6f1ea"/>' +
      '<g stroke="#fff" stroke-opacity=".8" stroke-width="1"><path d="M0 63H320M0 127H320M107 0V190M213 0V190"/></g>' +
      '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="none" stroke="#2f6bff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + a[0].toFixed(1) + '" cy="' + a[1].toFixed(1) + '" r="6.5" fill="#16b079" stroke="#fff" stroke-width="2.5"/>' +
      '<circle cx="' + z[0].toFixed(1) + '" cy="' + z[1].toFixed(1) + '" r="6.5" fill="#ff5a4f" stroke="#fff" stroke-width="2.5"/></svg>';
  }
  function elevSvg(m) {
    if (!m.hasEle) return '<div class="ch-empty">이 코스에는 고도 정보가 없어요.</div>';
    var W = 320, H = 120, L = 34, R = 8, T = 10, B = 20, sr = m.series, tot = sr[sr.length - 1][0] || 1;
    var lo = m.min, hi = Math.max(m.max, m.min + 10), pw = W - L - R, ph = H - T - B;
    var pt = sr.map(function (q) { return [(L + q[0] / tot * pw).toFixed(1), (T + (1 - (q[1] - lo) / (hi - lo)) * ph).toFixed(1)]; });
    var line = 'M' + pt.map(function (q) { return q[0] + ' ' + q[1]; }).join('L');
    var area = line + 'L' + (L + pw) + ' ' + (T + ph) + 'L' + L + ' ' + (T + ph) + 'Z';
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="ch-cd__svg" role="img" aria-label="고도표">' +
      '<defs><linearGradient id="chEg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f6bff" stop-opacity=".35"/><stop offset="1" stop-color="#2f6bff" stop-opacity=".04"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#chEg)"/><path d="' + line + '" fill="none" stroke="#2f6bff" stroke-width="2.2" stroke-linejoin="round"/>' +
      '<g font-size="10" fill="#667589" font-family="Noto Sans KR, sans-serif"><text x="' + (L - 4) + '" y="' + (T + 4) + '" text-anchor="end">' + Math.round(hi) + 'm</text>' +
      '<text x="' + (L - 4) + '" y="' + (T + ph) + '" text-anchor="end">' + Math.round(lo) + 'm</text>' +
      '<text x="' + L + '" y="' + (H - 5) + '">0</text><text x="' + (L + pw) + '" y="' + (H - 5) + '" text-anchor="end">' + m.km.toFixed(1) + 'km</text></g></svg>';
  }

  // 대회 신청 카드와 같은 라인 아이콘(24px, 선 2, 둥근 끝) — 휴대폰이면 스마트폰, PC면 모니터
  function deviceIcon() {
    var mobile = !!window.ReactNativeWebView || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return '<svg class="ch-dicon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (mobile ? '<rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line>'
              : '<rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line>') + '</svg>';
  }
  function etaHtml(km) {
    var min = Math.round(km / 25 * 60), h = Math.floor(min / 60);
    return (h ? h + '<small>시간</small> ' : '') + (min % 60) + '<small>분</small>';
  }
  // 즐겨찾기 코스와 같은 카카오맵 미리보기(고정 지도). 실패하면 그려 둔 SVG 지도를 그대로 둔다.
  var kakaoP = null;
  function loadKakao() {
    if (window.kakao && window.kakao.maps && window.kakao.maps.Map) return Promise.resolve(window.kakao);
    if (kakaoP) return kakaoP;
    var key = window.STELVIO_KAKAO_JS_KEY;
    if (!key) return Promise.reject(new Error('no key'));
    kakaoP = new Promise(function (res, rej) {
      var sc = document.createElement('script'), t = setTimeout(function () { rej(new Error('timeout')); }, 10000);
      sc.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      sc.onload = function () { try { window.kakao.maps.load(function () { clearTimeout(t); res(window.kakao); }); } catch (e) { clearTimeout(t); rej(e); } };
      sc.onerror = function () { clearTimeout(t); rej(new Error('load')); };
      document.head.appendChild(sc);
    }).catch(function (e) { kakaoP = null; throw e; });
    return kakaoP;
  }
  function drawKakaoMap() {
    var c = state.openCourse != null && findCourse(state.openCourse), box = c && document.querySelector('#chBody [data-kmap="' + c.id + '"], .ch-host [data-kmap="' + c.id + '"]');
    var st = c && state.cache.cdet[c.gpx_url];
    if (!box || !st || st.status !== 'ok') return;
    loadKakao().then(function (kk) {
      if (!box.isConnected) return;
      var M = kk.maps, ll = st.model.pts, step = Math.max(1, Math.ceil(ll.length / 1500)), pts = [];
      for (var i = 0; i < ll.length; i += step) pts.push(ll[i]);
      pts.push(ll[ll.length - 1]);
      var P = function (a) { return new M.LatLng(a[0], a[1]); };
      box.innerHTML = '';
      var map = new M.Map(box, { center: P(pts[0]), level: 5, draggable: false, scrollwheel: false, disableDoubleClick: true, disableDoubleClickZoom: true, keyboardShortcuts: false });
      new M.Polyline({ map: map, path: pts.map(P), strokeWeight: 5, strokeColor: '#2f6bff', strokeOpacity: 0.95, zIndex: 2 });
      [[ll[0], '#00b894'], [ll[ll.length - 1], '#111827']].forEach(function (d) {
        var dot = document.createElement('i');
        dot.style.cssText = 'display:block;width:12px;height:12px;box-sizing:border-box;border-radius:50%;border:2px solid #fff;background:' + d[1] + ';box-shadow:0 1px 3px rgba(0,0,0,.4)';
        new M.CustomOverlay({ map: map, position: P(d[0]), content: dot, xAnchor: 0.5, yAnchor: 0.5, zIndex: 3 });
      });
      var bd = new M.LatLngBounds(); pts.forEach(function (q) { bd.extend(P(q)); });
      map.setBounds(bd, 14, 14, 14, 14);
    }).catch(function () { /* SVG 지도 유지 */ });
  }

  // 가민 속도계로 보내기: 즐겨찾기 코스와 같은 garmin-course.html (앱은 시스템 브라우저로 연다)
  function sendCourseToGarmin(c) {
    var base = /^https?:$/.test(location.protocol) ? location.origin : 'https://stelvio.ai.kr';
    var url = base + '/garmin-course.html?u=' + encodeURIComponent(c.gpx_url) + '&n=' + encodeURIComponent(cleanTitle(c.title));
    var rn = window.ReactNativeWebView;
    if (rn && typeof rn.postMessage === 'function') {
      rn.postMessage(JSON.stringify({ type: 'OPEN_EXTERNAL_URL', url: url }));
      toast('브라우저에서 가민 커넥트로 보내기 화면을 엽니다');
      return;
    }
    if (!window.open(url, '_blank', 'noopener')) location.href = url;
  }

  function detailHtml(c) {
    var st = state.cache.cdet[c.gpx_url];
    if (!st || st.status === 'loading') return '<div class="ch-cd"><div class="ch-empty">코스를 불러오는 중…</div></div>';
    if (st.status === 'err') return '<div class="ch-cd"><div class="ch-empty">' + esc(st.msg || '코스를 불러오지 못했어요.') + '</div></div>';
    var m = st.model;
    return '<div class="ch-cd"><div class="ch-cd__stats"><div><b>' + etaHtml(m.km) + '</b><i>예상시간 (25km/h)</i></div>' +
      '<div><b>' + (m.hasEle ? m.gain.toLocaleString('ko-KR') : '-') + '<small>m</small></b><i>획득고도</i></div>' +
      '<div><b>' + (m.hasEle ? m.max.toLocaleString('ko-KR') : '-') + '<small>m</small></b><i>최고점</i></div></div>' +
      '<div class="ch-cd__label">코스맵</div><div class="ch-kmap" data-kmap="' + c.id + '">' + mapSvg(m) + '</div><div class="ch-cd__label">고도표</div>' + elevSvg(m) +
      '<div class="ch-cd__btns"><button type="button" class="ch-btn" data-act="csave" data-id="' + c.id + '">' + deviceIcon() + '내 기기에 저장</button>' +
      '<button type="button" class="ch-btn ch-btn--ghost" data-act="cgarmin" data-id="' + c.id + '"><img class="ch-gicon" src="assets/img/garmin-connect-tile.png" alt="" width="20" height="20" />가민으로 내보내기</button></div></div>';
  }

  // ---- 코스 출발지 › 도착지 (시/구/군): 출발은 저장된 지역, 없으면 좌표를 카카오로 변환. 변환값은 기기에 저장 ----
  var ICO_PIN = '<svg class="ch-pin" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
  var ARROW = '<svg class="ch-arr" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  var rgCache = (function () { try { return JSON.parse(localStorage.getItem('ch_rg2') || '{}'); } catch (e) { return {}; } })();
  var rgBusy = {}, kakaoP = null;
  function rgKey(la, ln) { return Number(la).toFixed(3) + ',' + Number(ln).toFixed(3); }
  function loadKakao() {
    if (window.kakao && window.kakao.maps && window.kakao.maps.services) return Promise.resolve(window.kakao);
    if (kakaoP) return kakaoP;
    var key = window.STELVIO_KAKAO_JS_KEY;
    if (!key) return Promise.reject(new Error('no key'));
    kakaoP = new Promise(function (res, rej) {
      var sc = document.createElement('script');
      sc.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      sc.onload = function () { try { window.kakao.maps.load(function () { res(window.kakao); }); } catch (e) { rej(e); } };
      sc.onerror = function () { kakaoP = null; rej(new Error('kakao')); };
      document.head.appendChild(sc);
    });
    return kakaoP;
  }
  // GPX 파일의 첫·마지막 경로점을 찾아 둔다(서버에 좌표가 없는 코스용). 한 번 찾은 값은 기기에 저장
  var epCache = (function () { try { return JSON.parse(localStorage.getItem('ch_ep2') || '{}'); } catch (e) { return {}; } })();
  var epQ = [], epRun = 0, epSeen = {}; // epSeen: 이번 접속에서 이미 요청한 주소(실패해도 다시 요청하지 않음)
  // GPX 글자에서 첫·마지막 경로점과 획득고도(m)를 뽑는다. 고도(<ele>)는 5점 이동평균으로 잡음을 줄인 뒤 오르막만 더한다
  function pts(txt) {
    var re = /<(?:trkpt|rtept)\b[^>]*>(?:\s*<ele>\s*([-\d.]+)\s*<\/ele>)?/g, m, f = null, l = null, el = [];
    function ll(tag) { var la = /\blat=["']([-\d.]+)["']/.exec(tag), lo = /\blon=["']([-\d.]+)["']/.exec(tag); return la && lo ? [parseFloat(la[1]), parseFloat(lo[1])] : null; }
    while ((m = re.exec(txt))) {
      var p = ll(m[0]); if (!p) continue;
      if (!f) f = p; l = p;
      if (m[1] != null) el.push(parseFloat(m[1]));
    }
    if (!f) return null;
    var gain = null;
    if (el.length >= 10) {
      var sm = el.map(function (_, i) { var a = Math.max(0, i - 2), b = Math.min(el.length, i + 3), t = 0; for (var k = a; k < b; k++) t += el[k]; return t / (b - a); });
      gain = 0;
      for (var i = 1; i < sm.length; i++) if (sm[i] > sm[i - 1]) gain += sm[i] - sm[i - 1];
      gain = Math.round(gain);
    }
    return { s: f, e: l, a: gain };
  }
  function epPump() {
    while (epRun < 3 && epQ.length) {
      epRun++;
      (function (url) {
        fetch(url, { cache: 'force-cache' }).then(function (r) { if (!r.ok) throw new Error('http'); return r.text(); })
          .then(function (t) { var p = pts(t); if (p) epCache[url] = p; })
          .catch(function () {})
          .then(function () {
            epRun--;
            try { localStorage.setItem('ch_ep2', JSON.stringify(epCache)); } catch (e) {}
            clearTimeout(epPump.t); epPump.t = setTimeout(function () { if (state.tab === 'route') renderBody(); }, 250);
            epPump();
          });
      })(epQ.shift());
    }
  }
  function epOf(c) { // GPX 분석값(좌표·획득고도) — 없으면 받아 오도록 요청
    if (!c.gpx_url) return null;
    var ep = epCache[c.gpx_url];
    if (ep) return ep;
    if (!epSeen[c.gpx_url]) { epSeen[c.gpx_url] = 1; epQ.push(c.gpx_url); epPump(); }
    return null;
  }
  function coordOf(c, w) {
    var ep = epOf(c), la = c[w === 's' ? 'start_lat' : 'end_lat'], ln = c[w === 's' ? 'start_lng' : 'end_lng'];
    if (la != null && ln != null) return [Number(la), Number(ln)];
    return ep ? ep[w] : null;
  }
  // 난이도 별 1~5: 동호인 기준 거리 점수(0~50) + 획득고도 점수(0~50). CYCLE 150km·1,000m, RUN(43km 이하 탭) 42km·800m 에서 만점
  function diffOf(c, run) {
    var ep = epOf(c), km = (Number(c.distance_m) || 0) / 1000;
    if (!ep || !km) return null;
    var ds = Math.min(50, km * (run ? 50 / 42 : 50 / 150));
    var as = ep.a == null ? ds : Math.min(50, ep.a / (run ? 16 : 20)); // 고도 자료가 없으면 거리 점수만 두 배로
    var t = ds + as;
    return { n: t < 20 ? 1 : t < 40 ? 2 : t < 60 ? 3 : t < 80 ? 4 : 5, gain: ep.a };
  }
  var STAR_COL = ['#34b27b', '#6cbf43', '#f2b01e', '#f27a1a', '#e5484d'];
  function starsHtml(c, run) {
    var d = diffOf(c, run), n = d ? d.n : 0, col = d ? STAR_COL[n - 1] : '#c9d3e0', out = '';
    for (var i = 0; i < 5; i++) {
      out += '<svg viewBox="0 0 24 24" width="9" height="9" aria-hidden="true"><path d="M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.7L12 16.5l-5.1 2.8L8 13.6l-4.3-4 5.8-.7z" fill="' + (i < n ? col : 'none') + '" stroke="' + (i < n ? col : '#b6c2d2') + '" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    }
    var tip = d ? '난이도 ' + n + '/5 · 거리 ' + (Number(c.distance_m) / 1000).toFixed(1) + 'km' + (d.gain != null ? ' · 획득고도 ' + d.gain + 'm' : '') : '난이도 계산 중';
    return '<span class="ch-stars" title="' + tip + '" aria-label="' + tip + '">' + out + '</span>';
  }
  // '서울특별시' + '강동구' → '서울시 강동구'
  function fmtPlace(sido, sgg) {
    var d = String(sido || '').replace(/(특별자치시|특별시|광역시)$/, '시').replace(/특별자치도$/, '도');
    return [d, sgg].filter(Boolean).join(' ');
  }
  function placeName(c, w) {
    if (w === 's' && (c.start_sigungu || c.start_sido)) return fmtPlace(c.start_sido, c.start_sigungu);
    var xy = coordOf(c, w);
    if (!xy) return '';
    var k = rgKey(xy[0], xy[1]);
    if (rgCache[k] !== undefined) return rgCache[k];
    if (!rgBusy[k]) {
      rgBusy[k] = 1;
      loadKakao().then(function (kk) {
        new kk.maps.services.Geocoder().coord2RegionCode(xy[1], xy[0], function (r, st) {
          var b = st === kk.maps.services.Status.OK && r && r.length ? (r.filter(function (x) { return x.region_type === 'B'; })[0] || r[0]) : null;
          rgCache[k] = b ? fmtPlace(b.region_1depth_name, b.region_2depth_name) : '';
          try { localStorage.setItem('ch_rg2', JSON.stringify(rgCache)); } catch (e) {}
          clearTimeout(placeName.t); placeName.t = setTimeout(function () { if (state.tab === 'route') renderBody(); }, 300);
        });
      }).catch(function () { rgCache[k] = ''; });
    }
    return '';
  }

  // 집결장소(출발지 지번 주소): '서울시 강동구 천호동 21'. 좌표→주소는 카카오, 5자리 좌표 키로 캐시
  var adCache = (function () { try { return JSON.parse(localStorage.getItem('ch_ad1') || '{}'); } catch (e) { return {}; } })();
  function addrName(c) {
    var xy = coordOf(c, 's');
    if (!xy) return placeName(c, 's');
    var k = Number(xy[0]).toFixed(5) + ',' + Number(xy[1]).toFixed(5);
    if (adCache[k] !== undefined) return adCache[k] || placeName(c, 's');
    if (!rgBusy['a' + k]) {
      rgBusy['a' + k] = 1;
      loadKakao().then(function (kk) {
        new kk.maps.services.Geocoder().coord2Address(xy[1], xy[0], function (r, st) {
          var d = st === kk.maps.services.Status.OK && r && r[0] && r[0].address;
          adCache[k] = d ? [fmtPlace(d.region_1depth_name, d.region_2depth_name), d.region_3depth_name, d.main_address_no ? d.main_address_no + (Number(d.sub_address_no) ? '-' + d.sub_address_no : '') : ''].filter(Boolean).join(' ') : '';
          try { localStorage.setItem('ch_ad1', JSON.stringify(adCache)); } catch (e) {}
          clearTimeout(addrName.t); addrName.t = setTimeout(function () { if (state.tab === 'route') renderBody(); }, 300);
        });
      }).catch(function () { adCache[k] = ''; });
    }
    return placeName(c, 's');
  }
  // 제목 끝의 거리 표기(예: ' 108.3km') 제거
  function cleanTitle(t) { return String(t || '').replace(/[\s·,]*\d+(\.\d+)?\s*km\s*$/i, '').trim(); }
  // 코스 즐겨찾기: 이 기기(브라우저)에 코스 id 저장
  var favSet = (function () { try { return JSON.parse(localStorage.getItem('ch_cfav') || '{}'); } catch (e) { return {}; } })();
  function isFav(c) { return !!favSet[c.id]; }
  function toggleFav(id) {
    if (favSet[id]) delete favSet[id]; else favSet[id] = 1;
    try { localStorage.setItem('ch_cfav', JSON.stringify(favSet)); } catch (e) {}
  }
  var FAV_PATH = 'M12 3.6l2.5 5.3 5.8.7-4.3 4 1.1 5.7L12 16.5l-5.1 2.8L8 13.6l-4.3-4 5.8-.7z';
  function favStar(on, w) {
    return '<svg viewBox="0 0 24 24" width="' + w + '" height="' + w + '" aria-hidden="true"><path d="' + FAV_PATH + '" fill="' + (on ? '#f2b01e' : 'none') + '" stroke="' + (on ? '#f2b01e' : '#a9b6c6') + '" stroke-width="1.9" stroke-linejoin="round"/></svg>';
  }
  // 완주 인증: 내 라이딩 기록(summary_polyline)이 코스 출발·도착 500m 이내를 지나고 거리가 ±20% 이내면 완주
  // 한 번 완주 인증된 코스는 기록이 자동 삭제돼도 남도록 기기에 누적 저장(사용자별)
  var doneSet = {}, doneKey = '', doneLoaded = false;
  function doneStore(save) {
    var u = window.currentUser || {}, k = u.id ? 'ch_cdone:' + u.id : '';
    if (!k) return;
    try {
      if (!doneLoaded || doneKey !== k) { doneKey = k; doneLoaded = true; JSON.parse(localStorage.getItem(k) || '[]').forEach(function (id) { doneSet[id] = 1; }); }
      if (save) localStorage.setItem(k, JSON.stringify(Object.keys(doneSet)));
    } catch (e) {}
  }
  function isDone(c) { doneStore(false); return !!doneSet[c.id]; }
  function loadDone(courses) {
    doneStore(false);
    // 서버에 누적된 완주 이력(기록이 삭제돼도 유지). RPC 가 아직 없으면 조용히 건너뜀
    var srv = rpc('fn_course_done_list', {}).then(function (r) {
      var ids = {}; ((r && r.ids) || []).forEach(function (id) { ids[id] = 1; doneSet[id] = 1; });
      return ids;
    }).catch(function () { return null; });
    return srv.then(function (known) { return loadDoneFromRides(courses, known); });
  }
  function loadDoneFromRides(courses, known) {
    return rpc('fn_my_ride_logs', { p_limit: 1000 }).then(function (r) {
      var rides = ((r && r.rows) || []).filter(function (x) { return x.summary_polyline && Number(x.distance_km) > 0; }).map(function (x) {
        return { km: Number(x.distance_km), pts: decodePoly(x.summary_polyline) };
      });
      var near = function (pts, la, ln) { return pts.some(function (q) { return hav(q[0], q[1], la, ln) <= 500; }); };
      courses.forEach(function (c) {
        var km = (Number(c.distance_m) || 0) / 1000, a = [c.start_lat, c.start_lng], b = [c.end_lat, c.end_lng];
        if (!km || a[0] == null || b[0] == null) return;
        if (rides.some(function (x) { return Math.abs(x.km - km) <= km * 0.2 && near(x.pts, a[0], a[1]) && near(x.pts, b[0], b[1]); })) doneSet[c.id] = 1;
      });
      doneStore(true);
      if (known) {
        var fresh = Object.keys(doneSet).filter(function (id) { return !known[id] && /^[0-9a-f-]{36}$/i.test(id); });
        if (fresh.length) rpc('fn_course_done_mark', { p_ids: fresh }).catch(function () {});
      }
    }).catch(function () {});
  }
  function curSp() { return state.sport === 'run' ? 'RUN' : 'CYCLE'; } // 상단 CYCLE/RUN 선택(메뉴를 옮겨도 유지)
  function courseSport() { return state.courseSport || curSp(); }
  function coursesHtml(list) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    // 43km 이하 = RUN, 초과 = CYCLE. 홈 2 의 CYCLE 은 20km 이상도 포함(20~43km 는 RUN 에도 그대로 남는다)
    var sp = courseSport(), allCourses = list;
    list = list.filter(function (c) {
      var km = (Number(c.distance_m) || 0) / 1000;
      return sp === 'RUN' ? km <= 43 : km > 43 || (inHost && km >= 20);
    });
    var route = state.tab === 'route', filt = '', vw = state.courseView === 'all' ? 'all' : 'map';
    var favOnly = route && !!state.courseFavOnly;
    var toggle = route ? '<div class="ch-viewrow"><span class="ch-seg ch-seg--view" role="tablist" aria-label="코스 보기 방식">' + [['all', '목록'], ['map', '지도']].map(function (v) {
      return '<button type="button" role="tab" data-act="course-view" data-view="' + v[0] + '" aria-selected="' + (!favOnly && vw === v[0]) + '">' + v[1] + '</button>'; }).join('') + '</span>' +
      '<button type="button" class="ch-favtab" data-act="course-favonly" aria-pressed="' + favOnly + '" aria-label="즐겨찾기 코스만 보기" title="즐겨찾기">' + favStar(favOnly, 22) + '</button></div>' : '';
    if (favOnly) {
      var fl = allCourses.filter(isFav);
      return toggle + (fl.length ? '<div class="ch-clist">' + pagedRows(fl, sp, 'fav' + sp) + '</div>'
        : '<div class="ch-empty">즐겨찾기한 코스가 없어요. 코스 오른쪽의 별을 눌러 추가해 보세요.</div>');
    }
    if (!list.length) return toggle + '<div class="ch-empty">' + sp + ' 코스가 아직 없어요. 오른쪽 위 아이콘으로 코스를 그려 보세요.</div>';
    if (route && vw === 'map') return toggle + mapHtml(list, sp);
    if (route) {
      // 시도·구군 필터(출발지 기준). 옵션은 종목별 코스에서 확인된 지역만
      var tree = {};
      list.forEach(function (c) {
        var pn = placeName(c, 's').split(' '); if (!pn[0]) return;
        (tree[pn[0]] = tree[pn[0]] || {})[pn.slice(1).join(' ')] = 1;
      });
      var sd = tree[state.cSido] ? state.cSido : '', gu = sd && tree[sd][state.cGu] ? state.cGu : '';
      function opts(keys, cur, all) { return '<option value="">' + all + '</option>' + keys.sort().filter(Boolean).map(function (k) { return '<option' + (k === cur ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join(''); }
      filt = '<div class="ch-cfilter"><select data-cf="sido" aria-label="시도">' + opts(Object.keys(tree), sd, '시도 전체') + '</select>' +
        '<select data-cf="gu" aria-label="구군"' + (sd ? '' : ' disabled') + '>' + opts(sd ? Object.keys(tree[sd]) : [], gu, '구군 전체') + '</select></div>';
      if (sd) list = list.filter(function (c) { var pn = placeName(c, 's').split(' '); return pn[0] === sd && (!gu || pn.slice(1).join(' ') === gu); });
      if (!list.length) return toggle + filt + '<div class="ch-empty">해당 지역의 코스가 없어요.</div>';
    }
    var rows = route ? pagedRows(list.slice(0, 300), sp, 'all' + sp + state.cSido + state.cGu) : list.slice(0, 5).map(function (c) { return courseRow(c, sp); }).join('');
    return route ? toggle + filt + '<div class="ch-clist">' + rows + '</div>' : rows;
  }
  // 홈 2 코스 영역: 4개씩 페이지 나누기(할인 정보 더보기와 같은 스타일). 필터·보기 방식이 바뀌면 1페이지로
  var inHost = false;
  var PGS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">', PG_L = PGS + '<path d="M15 6l-6 6 6 6"/></svg>', PG_R = PGS + '<path d="M9 6l6 6-6 6"/></svg>';
  function pagedRows(list, sp, sig) {
    if (!inHost) return list.map(function (c) { return courseRow(c, sp); }).join('');
    var PER = 4, pages = Math.max(1, Math.ceil(list.length / PER));
    if (state.cPageSig !== sig) { state.cPageSig = sig; state.cPage = 0; }
    var pg = Math.min(state.cPage || 0, pages - 1); state.cPage = pg;
    var html = list.slice(pg * PER, pg * PER + PER).map(function (c) { return courseRow(c, sp); }).join('');
    if (pages < 2) return html;
    return html + '<div class="hv2__dpager"><button type="button" data-act="cpage" data-d="-1"' + (pg === 0 ? ' disabled' : '') + ' aria-label="이전 페이지">' + PG_L + '</button><span><b>' + (pg + 1) + '</b> / ' + pages + '</span><button type="button" data-act="cpage" data-d="1"' + (pg >= pages - 1 ? ' disabled' : '') + ' aria-label="다음 페이지">' + PG_R + '</button></div>';
  }
  function courseRow(c, sp) {
    var km = (Number(c.distance_m) || 0) / 1000, open = String(state.openCourse) === String(c.id);
    var done = isDone(c);
    return '<div class="ch-cwrap' + (open ? ' is-open' : '') + (done ? ' is-done' : '') + '"><button type="button" class="ch-course" data-act="course" data-id="' + c.id + '" aria-expanded="' + open + '">' +
      '<span class="ch-course__ico"><i></i>' + starsHtml(c, sp === 'RUN') + (done ? '<b class="ch-done" title="완주 인증"><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg></b>' : '') + '</span>' +
      '<span><strong>' + esc(cleanTitle(c.title) || '이름 없는 코스') + '</strong><small class="ch-course__loc">' + ICO_PIN + esc(addrName(c) || '-') + '</small></span>' +
      '<span class="ch-course__end"><span class="ch-fav" role="button" tabindex="0" data-act="course-fav" data-id="' + c.id + '" aria-pressed="' + isFav(c) + '" aria-label="즐겨찾기">' + favStar(isFav(c), 22) + '</span>' +
      '<span class="ch-course__km">' + (km ? km.toFixed(1) : '-') + '<small>km</small></span></span></button>' + (open ? detailHtml(c) : '') + '</div>';
  }

  // ── 지도 보기: 시도 경계 일러스트 + 코스 수 핀(경계 데이터 krSidoMap.js) ──
  var PROV_ORDER = [['충청북', '충북'], ['충북', '충북'], ['충청남', '충남'], ['충남', '충남'], ['전라북', '전북'], ['전북', '전북'], ['전라남', '전남'], ['전남', '전남'],
    ['경상북', '경북'], ['경북', '경북'], ['경상남', '경남'], ['경남', '경남'], ['서울', '서울'], ['부산', '부산'], ['대구', '대구'], ['인천', '인천'], ['광주', '광주'],
    ['대전', '대전'], ['울산', '울산'], ['세종', '세종'], ['경기', '경기'], ['강원', '강원'], ['제주', '제주']];
  function provKey(sido) {
    for (var i = 0; i < PROV_ORDER.length; i++) if (String(sido || '').indexOf(PROV_ORDER[i][0]) === 0) return PROV_ORDER[i][1];
    return '';
  }
  // 겹치는 수도권·충청 핀 위치 보정(viewBox 좌표)
  var PIN_AT = { 서울: [128, 66], 인천: [103, 82], 경기: [152, 90], 세종: [136, 126], 대전: [152, 150], 충남: [112, 140] };
  function mapHtml(list, sp) {
    var M = window.KR_SIDO;
    if (!M) return '<div class="ch-empty">지도를 불러오지 못했어요.</div>';
    var cnt = {}, max = 1;
    list.forEach(function (c) { var k = provKey(placeName(c, 's').split(' ')[0]); if (k) { cnt[k] = (cnt[k] || 0) + 1; if (cnt[k] > max) max = cnt[k]; } });
    var sel = cnt[state.mapProv] ? state.mapProv : '';
    var paths = M.items.map(function (i) {
      var n = cnt[i.k] || 0, lv = n ? 1 + Math.min(3, Math.floor(n / max * 3.999)) : 0;
      return '<path class="ch-kr__p lv' + lv + (i.k === sel ? ' is-sel' : '') + '" d="' + i.d + '"' + (n ? ' data-act="kr-pin" data-prov="' + i.k + '"' : '') + '><title>' + esc(i.n) + (n ? ' · 코스 ' + n + '개' : '') + '</title></path>';
    }).join('');
    var pins = M.items.filter(function (i) { return cnt[i.k]; }).sort(function (a, b) { return (a.k === sel) - (b.k === sel); }).map(function (i) {
      var at = PIN_AT[i.k] || i.c, n = cnt[i.k];
      return '<g class="ch-kr__pin' + (i.k === sel ? ' is-sel' : '') + '" data-act="kr-pin" data-prov="' + i.k + '" transform="translate(' + at[0] + ' ' + at[1] + ')" role="button" aria-label="' + esc(i.n) + ' 코스 ' + n + '개">' +
        '<path d="M0 0C-3.5-6-9.5-9.5-9.5-16.5a9.5 9.5 0 1 1 19 0C9.5-9.5 3.5-6 0 0Z"/><text y="-13.4">' + n + '</text></g>';
    }).join('');
    var head = sel ? '<div class="ch-kr__sel"><span><b>' + esc((M.items.filter(function (i) { return i.k === sel; })[0] || {}).n || sel) + '</b> 코스 ' + cnt[sel] + '개</span><button type="button" data-act="kr-clear">선택 해제</button></div>'
      : '<p class="ch-kr__hint">핀을 눌러 지역의 ' + sp + ' 코스를 확인하세요</p>';
    var rows = '';
    if (sel) rows = '<div class="ch-clist">' + pagedRows(list.filter(function (c) { return provKey(placeName(c, 's').split(' ')[0]) === sel; }), sp, 'map' + sp + sel) + '</div>';
    return '<div class="ch-kr"><svg viewBox="0 0 ' + M.vb[0] + ' ' + M.vb[1] + '" role="group" aria-label="시도별 ' + sp + ' 코스 지도">' +
      '<defs><filter id="chKrSh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.6" flood-color="#0f3d5e" flood-opacity=".28"/></filter></defs>' +
      '<g class="ch-kr__land">' + paths + '</g>' + pins + '</svg></div>' + head + rows;
  }

  function findCourse(id) {
    var l = state.cache.courses || [];
    for (var i = 0; i < l.length; i++) if (String(l[i].id) === String(id)) return l[i];
    return null;
  }
  function openCourse(id) {
    if (String(state.openCourse) === String(id)) { state.openCourse = null; renderBody(); return; }
    var c = findCourse(id); if (!c) return;
    state.openCourse = id;
    var st = state.cache.cdet[c.gpx_url];
    if (!st || st.status === 'err') {
      state.cache.cdet[c.gpx_url] = { status: 'loading' };
      fetch(c.gpx_url, { cache: 'force-cache' }).then(function (r) { if (!r.ok) throw new Error('코스 파일을 불러오지 못했어요.'); return r.text(); })
        .then(function (t) { state.cache.cdet[c.gpx_url] = { status: 'ok', model: courseModel(parseGpx(t)), gpx: t }; })
        .catch(function (e) { state.cache.cdet[c.gpx_url] = { status: 'err', msg: e && e.message }; })
        .then(function () { renderBody(); });
    }
    renderBody();
  }

  // 코스 GPX 원본을 기기에 저장: 파일 공유 시트(iOS·모바일) → 앱(Android WebView)은 시스템 브라우저로 GPX 주소 열기 → PC 는 일반 다운로드
  function saveCourseGpx(c) {
    var st = state.cache.cdet[c.gpx_url];
    if (!st || st.status !== 'ok' || !st.gpx) { toast('코스를 먼저 불러와 주세요.'); return; }
    var name = 'STELVIO_' + String(c.title || 'course').replace(/[^\w가-힣]+/g, '_').slice(0, 30) + '.gpx';
    var blob = new Blob([st.gpx], { type: 'application/gpx+xml' });
    var inApp = window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function';
    var file = typeof File !== 'undefined' ? new File([blob], name, { type: blob.type }) : null;
    function fallback() {
      if (inApp && /^https?:/.test(c.gpx_url || '')) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'OPEN_EXTERNAL_URL', url: c.gpx_url }));
        toast('브라우저에서 GPX 파일을 열어요. 저장해 주세요'); return;
      }
      var u = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
      toast('GPX 파일을 저장했어요');
    }
    if (file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: c.title || 'GPX' }).then(function () { toast('GPX 파일을 내보냈어요'); })
        .catch(function (e) { if (!e || e.name !== 'AbortError') fallback(); });
    } else fallback();
  }

  // 앞으로 열릴 대회(승인된 대회 중 대회일이 오늘 이후) — 대회 신청 화면과 같은 Firestore 컬렉션
  function toMs(v) {
    if (!v) return null;
    var d = typeof v.toDate === 'function' ? v.toDate() : new Date(v);
    return isNaN(d.getTime()) ? null : d.getTime();
  }
  function loadComps() {
    if (state.cache.comps !== undefined) return;
    state.cache.comps = null;
    var tries = 0;
    (function go() {
      var db = window.firestoreV9, f = window._firebaseFirestoreFns;
      if (!db || !f) { if (++tries < 40) return setTimeout(go, 250); state.cache.comps = []; return renderBody(); }
      f.getDocs(f.query(f.collection(db, 'competitions'), f.where('approvalStatus', '==', 'APPROVED'))).then(function (snap) {
        var today = new Date(); today.setHours(0, 0, 0, 0);
        var rows = [];
        snap.forEach(function (d) { var x = d.data(); x.id = d.id; x._ms = toMs(x.raceDate); if (x._ms == null || x._ms >= today.getTime()) rows.push(x); });
        rows.sort(function (a, b) { return (a._ms == null ? 9e15 : a._ms) - (b._ms == null ? 9e15 : b._ms); });
        state.cache.comps = rows;
      }).catch(function () { state.cache.comps = []; }).then(function () { renderBody(); });
    })();
  }
  function compStatus(c) {
    var now = Date.now(), o = toMs(c.opensAt), cl = toMs(c.closesAt);
    if (o != null && now < o) return '접수 예정';
    if (cl != null && now > cl) return '접수 마감';
    return c.status === 'open' ? '접수중' : '접수 마감';
  }
  // 외부 대회(자동 수집 + 관리자 승인) — Supabase
  function loadRaces() {
    if (state.cache.races !== undefined) return;
    state.cache.races = null;
    rpc('fn_race_list', {}).then(function (r) { state.cache.races = (r && r.success && r.items) || []; })
      .catch(function () { state.cache.races = []; }).then(function () { renderBody(); });
  }
  function ymd(ms) { var d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function dayMs(s) { return s ? new Date(String(s).slice(0, 10) + 'T00:00:00').getTime() : null; }
  function extStatus(r) {
    var now = Date.now(), o = dayMs(r.reg_open), c = dayMs(r.reg_close);
    if (o != null && now < o) return '접수 ' + ymd(o) + ' 시작';
    if (c != null && now > c + 864e5) return '접수 마감';
    if (o != null || c != null) return '접수중';
    return '일정 확인';
  }
  // 대회 데이터 공개: 홈 2·대회 화면의 월별 카드(assets/js/raceMonths.js)가 같은 소스를 쓴다
  function raceMonths(sport) {
    var rows = [];
    (state.cache.comps || []).forEach(function (c) {
      rows.push({ k: 'st', sport: c.category === 'CYCLE' ? 'CYCLE' : 'RUN', title: c.title || c.name || '대회', ms: c._ms, place: c.location || '', st: compStatus(c) });
    });
    (state.cache.races || []).forEach(function (r) {
      rows.push({ k: 'ext', id: r.id, sport: r.sport === 'cycle' ? 'CYCLE' : 'RUN', title: r.title, ms: dayMs(r.race_date), place: r.region || '', st: extStatus(r), url: r.url });
    });
    rows = rows.filter(function (x) { return x.ms != null && (!sport || x.sport === sport); }).sort(function (a, b) { return a.ms - b.ms; });
    var months = [], by = {}, now = new Date();
    for (var i = 0; i < 12; i++) { var m0 = new Date(now.getFullYear(), now.getMonth() + i, 1), k0 = m0.getFullYear() + '-' + (m0.getMonth() + 1); by[k0] = { key: k0, y: m0.getFullYear(), m: m0.getMonth() + 1, list: [] }; months.push(by[k0]); }
    var from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    rows.forEach(function (x) { if (x.ms < from) return; var d = new Date(x.ms), key = d.getFullYear() + '-' + (d.getMonth() + 1); if (by[key]) by[key].list.push(x); });
    return months;
  }
  window.stelvioRaceData = function (sport) {
    shell(); loadComps(); loadRaces();
    return new Promise(function (res) {
      var n = 0;
      (function w() { if ((state.cache.comps && state.cache.races) || ++n > 80) res(raceMonths(sport)); else setTimeout(w, 250); })();
    });
  };
  window.stelvioOpenRaceAdmin = function () { window.openCommunityHub('comp'); setTimeout(openRaceAdmin, 200); };
  // STELVIO 대회 + 외부 대회 → 월별 카드(누르면 펼침)
  function racesHtml(sport) {
    if (!state.cache.comps || !state.cache.races) return '<div class="ch-empty">불러오는 중…</div>';
    var rows = [];
    state.cache.comps.forEach(function (c) {
      rows.push({ k: 'st', sport: c.category === 'CYCLE' ? 'CYCLE' : 'RUN', title: c.title || c.name || '대회', ms: c._ms, place: c.location || '', st: compStatus(c) });
    });
    state.cache.races.forEach(function (r) {
      rows.push({ k: 'ext', id: r.id, sport: r.sport === 'cycle' ? 'CYCLE' : 'RUN', title: r.title, ms: dayMs(r.race_date), place: r.region || '', st: extStatus(r), url: r.url, alarm: r.alarm, canAlarm: !!r.reg_open && Date.now() < dayMs(r.reg_open) });
    });
    rows = rows.filter(function (x) { return x.ms != null && (!sport || x.sport === sport); }).sort(function (a, b) { return a.ms - b.ms; });
    // 이번 달부터 12개월(예: 12월이면 12월~다음 해 11월) — 대회 없는 달도 카드로 보여 줌
    var months = [], by = {}, now = new Date();
    for (var i = 0; i < 12; i++) { var m0 = new Date(now.getFullYear(), now.getMonth() + i, 1), k0 = m0.getFullYear() + '-' + (m0.getMonth() + 1); months.push(k0); by[k0] = []; }
    var from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    rows.forEach(function (x) {
      if (x.ms < from) return;
      var d = new Date(x.ms), key = d.getFullYear() + '-' + (d.getMonth() + 1);
      if (by[key]) by[key].push(x);
    });
    return '<div class="ch-mons">' + months.map(function (key) {
      var list = by[key], open = state.openMonth === key && list.length > 0, ym = key.split('-');
      var nc = list.filter(function (x) { return x.sport === 'CYCLE'; }).length, nr = list.length - nc;
      return '<div class="ch-mon' + (open ? ' is-open' : '') + (list.length ? '' : ' is-empty') + '"><button type="button" class="ch-mon__head" data-act="race-month" data-key="' + key + '" aria-expanded="' + open + '"' + (list.length ? '' : ' disabled') + '>' +
        '<span class="ch-mon__m"><small>' + ym[0] + '</small><b>' + ym[1] + '월</b></span>' +
        '<span class="ch-mon__info"><strong>' + (list.length ? '대회 ' + list.length + '개' : '대회 없음') + '</strong><small>' + (nc ? 'CYCLE ' + nc : '') + (nc && nr ? ' · ' : '') + (nr ? 'RUN ' + nr : '') + '</small></span>' +
        '<svg class="ch-mon__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>' +
        (open ? '<div class="ch-mon__list">' + list.map(function (x) {
          var d = new Date(x.ms), cy = x.sport === 'CYCLE';
          var main = x.k === 'st'
            ? '<button type="button" class="ch-race__main" data-act="comp" data-sport="' + x.sport + '">'
            : '<button type="button" class="ch-race__main" data-act="race-open" data-url="' + esc(x.url || '') + '">';
          return '<div class="ch-race">' + main +
            '<span class="ch-race__day"><b>' + d.getDate() + '</b><small>' + '일월화수목금토'[d.getDay()] + '</small></span>' +
            '<span class="ch-race__txt"><strong>' + esc(x.title) + '</strong><small><i class="ch-race__sp ch-race__sp--' + (cy ? 'cycle' : 'run') + '">' + x.sport + '</i>' +
              (x.k === 'st' ? '<i class="ch-race__st">STELVIO 접수</i>' : '') + esc(x.place) + '</small></span>' +
            '<span class="ch-race__stat">' + esc(x.st) + '</span></button>' +
            (x.k === 'ext' && (x.canAlarm || x.alarm) ? '<button type="button" class="ch-race__bell" data-act="race-alarm" data-id="' + x.id + '" aria-pressed="' + !!x.alarm + '" aria-label="접수 시작 알림" title="접수 시작 알림">' +
              '<svg viewBox="0 0 24 24" fill="' + (x.alarm ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></button>' : '') +
            '</div>';
        }).join('') + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }
  window.stelvioOpenUrl = function (u) { openUrl(u); };
  function openUrl(url) {
    if (!/^https?:\/\//.test(url || '')) { toast('공식 링크가 아직 없어요. 대회명으로 검색해 주세요.'); return; }
    var rn = window.ReactNativeWebView;
    if (rn && typeof rn.postMessage === 'function') { rn.postMessage(JSON.stringify({ type: 'OPEN_EXTERNAL_URL', url: url })); return; }
    if (!window.open(url, '_blank', 'noopener')) location.href = url;
  }
  // 알림 신청한 대회의 접수가 열렸으면 커뮤니티를 열 때 한 번 알려 준다
  function checkRaceAlarms() {
    rpc('fn_race_alarm_due', {}).then(function (r) {
      var list = (r && r.success && r.items) || [];
      if (!list.length) return;
      state.cache.due = list;
      renderBody();
    }).catch(function () {});
  }
  function dueHtml() {
    var list = state.cache.due;
    if (!list || !list.length) return '';
    return '<div class="ch-due">' + list.map(function (x) {
      return '<button type="button" class="ch-due__row" data-act="race-open" data-url="' + esc(x.url || '') + '">🔔 <b>' + esc(x.title) + '</b> 접수가 시작됐어요' +
        (x.reg_close ? '<small> · ' + ymd(dayMs(x.reg_close)) + ' 마감</small>' : '') + '</button>';
    }).join('') + '<button type="button" class="ch-due__x" data-act="due-close" aria-label="닫기">✕</button></div>';
  }

  // 관리자: 수집 사이트·검토 대기
  /* ---- 할인 정보: 수집된 할인 품목(기준 % 이상) — 좌우 스크롤, 누르면 판매처 상품 페이지 ---- */
  function loadDeals() {
    if (state.cache.deals !== undefined) return;
    state.cache.deals = null;
    rpc('fn_deal_list', {}).then(function (r) { state.cache.deals = (r && r.success && r.items) || []; })
      .catch(function () { state.cache.deals = []; }).then(function () { renderBody(); });
  }
  var DEAL_CATS = { bike: '자전거', helmet: '헬멧', eyewear: '고글·선글라스', apparel: '의류', shoes: '신발', wheels: '휠·타이어', parts: '부품', tools: '공구·정비', accessory: '용품', electronics: '전자기기', other: '기타' };
  function dealsHtml(sport) {
    if (!state.cache.deals) return '<div class="ch-empty">불러오는 중…</div>';
    var list = state.cache.deals.filter(function (d) { return d.sport === sport.toLowerCase(); });
    if (!list.length) return '<div class="ch-empty">지금 진행 중인 ' + sport + ' 할인 정보가 없어요.</div>';
    // 품목 필터: 이 종목에 실제로 있는 품목만 칩으로(2개 이상일 때)
    var cnt = {}; list.forEach(function (d) { var k = DEAL_CATS[d.category] ? d.category : 'other'; cnt[k] = (cnt[k] || 0) + 1; });
    var keys = Object.keys(DEAL_CATS).filter(function (k) { return cnt[k]; });
    var cat = cnt[state.dealCat] ? state.dealCat : '';
    var chips = keys.length < 2 ? '' : '<div class="ch-dcats ch-dcats--in" role="group" aria-label="품목">' +
      '<button type="button" class="ch-chip" data-act="deal-cat" data-cat="" aria-pressed="' + (cat === '') + '">전체 ' + list.length + '</button>' +
      keys.map(function (k) { return '<button type="button" class="ch-chip" data-act="deal-cat" data-cat="' + k + '" aria-pressed="' + (cat === k) + '">' + DEAL_CATS[k] + ' ' + cnt[k] + '</button>'; }).join('') + '</div>';
    if (cat) list = list.filter(function (d) { return (DEAL_CATS[d.category] ? d.category : 'other') === cat; });
    return chips + '<div class="ch-rail ch-rail--in">' + list.map(function (d) {
      return '<button type="button" class="ch-item ch-deal" data-act="deal-open" data-url="' + esc(d.url) + '">' +
        '<span class="ch-deal__pic"><img class="ch-item__img" src="' + esc(d.image_url || 'assets/img/profile-placeholder.svg') + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'assets/img/profile-placeholder.svg\'" />' +
        '<i class="ch-deal__pct">' + d.discount_pct + '%</i></span>' +
        '<span class="ch-item__body">' + (d.brand ? '<small class="ch-deal__brand">' + esc(d.brand) + '</small>' : '') + '<strong>' + esc(d.title) + '</strong>' +
        '<span class="ch-item__price">' + (d.price ? won(d.price) : '') + '</span>' +
        (d.orig_price ? '<s class="ch-deal__orig">' + won(d.orig_price) + '</s>' : '') + '</span></button>';
    }).join('') + '</div>';
  }
  function openDealAdmin() {
    var el = $('communityHubScreen'); if (!el) return;
    var old = $('chPage'); if (old) old.remove();
    var pg = document.createElement('div');
    pg.id = 'chPage'; pg.className = 'ch-page';
    pg.innerHTML = '<div class="ch-page__bar"><button type="button" class="ch-back" data-da="close" aria-label="닫기">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button></div>' +
      '<div class="ch-page__body"><h2 class="ch-th__title">할인 수집 관리</h2><p class="ch-th__meta">매일 오전 6시 30분에 아래 쇼핑 페이지에서 할인 품목을 모아요. 할인율이 기준 이상이면 바로 게시돼요.</p>' +
      '<div id="chDaBody"><div class="ch-empty">불러오는 중…</div></div></div>';
    el.appendChild(pg);
    var SP = { cycle: 'CYCLE', run: 'RUN', all: '전체' };
    function sel(name, v, opts) { return '<select class="ch-input ch-ra__in" data-f="' + name + '">' + opts.map(function (o) { return '<option value="' + o + '"' + (o === v ? ' selected' : '') + '>' + SP[o] + '</option>'; }).join('') + '</select>'; }
    function inp(name, v, ph, type) { return '<input class="ch-input ch-ra__in" data-f="' + name + '" type="' + (type || 'text') + '" value="' + esc(v || '') + '" placeholder="' + ph + '" />'; }
    var CRAWL = [[1, '이 페이지만'], [10, '전체 상품 탐색 (10쪽)'], [20, '전체 상품 탐색 (20쪽)'], [40, '전체 상품 탐색 (40쪽)'], [100, '전체 상품 탐색 (100쪽)'], [200, '전체 상품 탐색 (200쪽)']];
    function crawlSel(v, attr) { return '<select class="ch-input ch-ra__in" ' + attr + '>' + CRAWL.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === (v || 1) ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'; }
    var FREQ = [['daily', '매일 수집'], ['weekly', '매주 월요일 수집'], ['monthly', '매월 1일 수집']];
    function freqSel(v, attr) { return '<select class="ch-input ch-ra__in" ' + attr + '>' + FREQ.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === (v || 'weekly') ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'; }
    function load() {
      rpc('fn_deal_sources_list', {}).then(function (src) {
        var box = $('chDaBody'); if (!box) return;
        if (!src || !src.success) { box.innerHTML = '<div class="ch-empty">' + esc((src && src.error) || '불러오지 못했어요.') + '</div>'; return; }
        box.innerHTML =
          '<div class="ch-ra__key' + (src.claude_key ? ' is-ok' : '') + '">' + (src.claude_key ? 'Claude 키 저장됨' : 'Claude 키가 없어요 — 루트맵 메뉴 \'API 인증키\'에서 Anthropic Claude 키를 저장해 주세요') + '</div>' +
          '<div class="ch-modrow"><b>게시 기준 할인율</b><div class="ch-ra__grid"><input class="ch-input ch-ra__in" id="chDaMin" type="number" min="1" max="90" value="' + src.min_pct + '" /></div>' +
          '<small class="ch-ra__src">이 % 이상 할인된 품목만 라운지에 보여요. 지금 게시 중 ' + (src.shown || 0) + '개</small>' +
          '<button type="button" class="ch-btn ch-btn--sm" data-da="min">기준 저장</button></div>' +
          '<button type="button" class="ch-btn ch-btn--block" data-da="run">지금 수집하기</button>' +
          '<h3 class="ch-ra__h">수집 사이트</h3>' +
          ((src.items || []).map(function (s) {
            return '<div class="ch-modrow ch-ra__src-row"><div><b>' + esc(s.name) + '</b> <span class="ch-tag">' + SP[s.sport] + '</span>' + (s.enabled ? '' : ' <span class="ch-badge">꺼짐</span>') +
              '<small class="ch-ra__src">' + esc(s.url) + '</small><div class="ch-da__scope">' + crawlSel(s.crawl_pages, 'data-da-crawl="' + s.id + '"') + freqSel(s.frequency, 'data-da-freq="' + s.id + '"') + '</div><small class="ch-ra__src">' +
              (s.crawl_done > 0 ? '탐색 진행 중 ' + s.crawl_done + '/' + s.crawl_pages + '쪽 — 10분 간격으로 자동 이어서 수집 · ' : '') +
              (s.last_run_at ? '마지막 수집 ' + new Date(s.last_run_at).toLocaleString('ko-KR') + ' · 기준 이상 ' + (s.last_found || 0) + '개' : '아직 수집 전') +
              (s.last_error ? ' · ⚠ ' + esc(s.last_error) : '') + '</small></div>' +
              '<div class="ch-th__acts"><button type="button" class="ch-link" data-da="src-run" data-sid="' + s.id + '"' + (s.crawl_done > 0 ? ' data-cont="1"' : '') + '>' + (s.crawl_done > 0 ? '이어서 수집' : '이 사이트만 수집') + '</button>' +
              '<button type="button" class="ch-link" data-da="toggle" data-sid="' + s.id + '" data-on="' + s.enabled + '">' + (s.enabled ? '끄기' : '켜기') + '</button>' +
              '<button type="button" class="ch-link ch-link--danger" data-da="src-del" data-sid="' + s.id + '">삭제</button></div></div>';
          }).join('') || '<div class="ch-empty">등록된 사이트가 없어요. 아래에서 할인 목록 페이지 주소를 추가해 주세요.</div>') +
          '<div class="ch-modrow ch-ra__add"><b>사이트 추가</b><div class="ch-ra__grid">' + inp('name', '', '이름 (예: ○○몰 자전거 세일)') + inp('url', '', '할인 목록 페이지 주소 https://') + sel('sport', 'all', ['all', 'cycle', 'run']) + crawlSel(1, 'data-f="crawl_pages"') + freqSel('weekly', 'data-f="frequency"') + '</div>' +
          '<small class="ch-ra__src">할인 품목이 상점 전체에 섞여 있는 사이트는 \'전체 상품 탐색\'을 고르세요. 사이트의 카테고리·목록 페이지를 따라가며 할인 표시가 있는 상품을 찾아요(가벼운 Claude 모델 사용).</small>' +
          '<button type="button" class="ch-btn ch-btn--sm" data-da="src-add">추가</button></div>';
      }).catch(function () { var box = $('chDaBody'); if (box) box.innerHTML = '<div class="ch-empty">불러오지 못했어요.</div>'; });
    }
    function runCollect(btn, sid, cont) {
      btn.disabled = true; var t = btn.textContent; btn.textContent = '수집 중… (최대 2~3분)';
      import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseEdgeAsUser('deal-collector', sid ? { source_id: sid, continue: !!cont } : {}); }).then(function (r) {
        if (!r || !r.success) { toast((r && r.error) || '수집하지 못했어요.'); return; }
        var n = (r.results || []).reduce(function (a, x) { return a + (x.published || 0); }, 0);
        toast('기준 이상 할인 품목 ' + n + '개를 게시했어요' + ((r.results || []).some(function (x) { return x.more; }) ? ' · 남은 쪽은 10분 간격으로 자동 이어서 수집해요' : ''));
        load();
      }).catch(function (e) { toast((e && e.message) || '수집하지 못했어요.'); })
        .then(function () { btn.disabled = false; btn.textContent = t; });
    }
    pg.addEventListener('change', function (e) {
      var c = e.target.closest('[data-da-crawl],[data-da-freq]'); if (!c) return;
      var fq = c.hasAttribute('data-da-freq');
      rpc('fn_deal_source_save', { p: fq ? { id: Number(c.dataset.daFreq), frequency: c.value } : { id: Number(c.dataset.daCrawl), crawl_pages: Number(c.value) } })
        .then(function (r) { toast(r && r.success ? (fq ? '수집 주기를 바꿨어요' : '수집 범위를 바꿨어요') : ((r && r.error) || '저장하지 못했어요.')); }).catch(function () { toast('저장하지 못했어요.'); });
    });
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-da]'); if (!a) return;
      var act = a.dataset.da, sid = Number(a.dataset.sid);
      if (act === 'close') { pg.remove(); state.cache.deals = undefined; renderBody(); return; }
      if (act === 'run') return runCollect(a);
      if (act === 'src-run') return runCollect(a, sid, !!a.dataset.cont);
      var call;
      if (act === 'min') call = rpc('fn_deal_set_min', { p_min: Number($('chDaMin').value) });
      else if (act === 'toggle') call = rpc('fn_deal_source_save', { p: { id: sid, enabled: a.dataset.on !== 'true' } });
      else if (act === 'src-del') { if (!confirm('이 수집 사이트를 삭제할까요?')) return; call = rpc('fn_deal_source_delete', { p_id: sid }); }
      else if (act === 'src-add') {
        var box = a.closest('.ch-ra__add'), o = {}; box.querySelectorAll('[data-f]').forEach(function (i) { o[i.dataset.f] = i.value.trim(); });
        call = rpc('fn_deal_source_save', { p: o });
      }
      if (!call) return;
      call.then(function (r) { if (r && r.success) { toast('저장했어요'); load(); } else toast((r && r.error) || '저장하지 못했어요.'); }).catch(function () { toast('저장하지 못했어요.'); });
    });
    load();
  }

  function openRaceAdmin() {
    var el = $('communityHubScreen');
    var old = $('chPage'); if (old) old.remove();
    var pg = document.createElement('div');
    pg.id = 'chPage'; pg.className = 'ch-page';
    pg.innerHTML = '<div class="ch-page__bar"><button type="button" class="ch-back" data-ra="close" aria-label="닫기">' +
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button></div>' +
      '<div class="ch-page__body"><h2 class="ch-th__title">대회 수집 관리</h2><p class="ch-th__meta">매일 오전 6시에 아래 사이트에서 대회를 모아 검토 대기에 올려요. 승인한 대회만 회원에게 보여요.</p>' +
      '<div id="chRaBody"><div class="ch-empty">불러오는 중…</div></div></div>';
    el.appendChild(pg);
    var SP = { cycle: 'CYCLE', run: 'RUN', all: '전체' };
    function sel(name, v, opts) { return '<select class="ch-input ch-ra__in" data-f="' + name + '">' + opts.map(function (o) { return '<option value="' + o + '"' + (o === v ? ' selected' : '') + '>' + SP[o] + '</option>'; }).join('') + '</select>'; }
    function inp(name, v, ph, type) { return '<input class="ch-input ch-ra__in" data-f="' + name + '" type="' + (type || 'text') + '" value="' + esc(v || '') + '" placeholder="' + ph + '" />'; }
    function load() {
      Promise.all([rpc('fn_race_sources_list', {}), rpc('fn_race_admin_pending', {})]).then(function (rs) {
        var box = $('chRaBody'); if (!box) return;
        var src = rs[0] || {}, pend = rs[1] || {};
        if (!src.success) { box.innerHTML = '<div class="ch-empty">' + esc(src.error || '불러오지 못했어요.') + '</div>'; return; }
        box.innerHTML =
          '<div class="ch-ra__key' + (src.claude_key ? ' is-ok' : '') + '">' + (src.claude_key ? 'Claude 키 저장됨' : 'Claude 키가 없어요 — 루트맵 메뉴 \'API 인증키\'에서 Anthropic Claude 키를 저장해 주세요') + '</div>' +
          '<button type="button" class="ch-btn ch-btn--block" data-ra="run">지금 수집하기</button>' +
          '<h3 class="ch-ra__h">검토 대기 ' + ((pend.items || []).length) + '건</h3>' +
          ((pend.items || []).map(function (x) {
            return '<div class="ch-modrow ch-ra__card" data-id="' + x.id + '">' +
              '<div class="ch-ra__grid">' + inp('title', x.title, '대회명') + inp('race_date', x.race_date, '대회일', 'date') + sel('sport', x.sport, ['cycle', 'run']) +
              inp('region', x.region, '지역') + inp('reg_open', x.reg_open, '접수 시작', 'date') + inp('reg_close', x.reg_close, '접수 마감', 'date') + inp('url', x.url, '공식 링크 https://') + '</div>' +
              '<small class="ch-ra__src">출처: ' + esc(x.source_name || '-') + (x.url ? ' · <a href="' + esc(x.url) + '" target="_blank" rel="noopener">링크 열기</a>' : '') + '</small>' +
              '<div class="ch-th__acts"><button type="button" class="ch-link" data-ra="approve">승인</button><button type="button" class="ch-link ch-link--danger" data-ra="reject">거절</button></div></div>';
          }).join('') || '<div class="ch-empty">검토할 대회가 없어요.</div>') +
          '<h3 class="ch-ra__h">수집 사이트</h3>' +
          (src.items || []).map(function (s) {
            return '<div class="ch-modrow ch-ra__src-row"><div><b>' + esc(s.name) + '</b> <span class="ch-tag">' + SP[s.sport] + '</span>' + (s.enabled ? '' : ' <span class="ch-badge">꺼짐</span>') +
              '<small class="ch-ra__src">' + esc(s.url) + '</small><small class="ch-ra__src">' +
              (s.last_run_at ? '마지막 수집 ' + new Date(s.last_run_at).toLocaleString('ko-KR') + ' · 새 대회 ' + (s.last_found || 0) + '건' : '아직 수집 전') +
              (s.last_error ? ' · ⚠ ' + esc(s.last_error) : '') + '</small></div>' +
              '<div class="ch-th__acts"><button type="button" class="ch-link" data-ra="src-run" data-sid="' + s.id + '">이 사이트만 수집</button>' +
              '<button type="button" class="ch-link" data-ra="src-paste" data-sid="' + s.id + '">붙여넣어 수집</button>' + '<button type="button" class="ch-link" data-ra="toggle" data-sid="' + s.id + '" data-on="' + s.enabled + '">' + (s.enabled ? '끄기' : '켜기') + '</button>' +
              '<button type="button" class="ch-link ch-link--danger" data-ra="src-del" data-sid="' + s.id + '">삭제</button></div>' +
              '<div class="ch-ra__paste" id="chRaPaste' + s.id + '" hidden><small class="ch-ra__src">사이트가 서버 접속을 막을 때: 브라우저에서 해당 페이지를 열어 전체 선택(Ctrl+A) → 복사 → 아래에 붙여넣으세요.</small>' +
              '<textarea class="ch-input" rows="6" placeholder="페이지 내용 붙여넣기"></textarea><button type="button" class="ch-btn ch-btn--sm" data-ra="src-paste-run" data-sid="' + s.id + '">이 내용으로 수집</button></div></div>';
          }).join('') +
          '<div class="ch-modrow ch-ra__add"><b>사이트 추가</b><div class="ch-ra__grid">' + inp('name', '', '이름 (예: 러닝위키 2027 일정)') + inp('url', '', '주소 https://') + sel('sport', 'all', ['all', 'cycle', 'run']) + '</div>' +
          '<button type="button" class="ch-btn ch-btn--sm" data-ra="src-add">추가</button></div>';
      }).catch(function () { var box = $('chRaBody'); if (box) box.innerHTML = '<div class="ch-empty">불러오지 못했어요.</div>'; });
    }
    function vals(card) { var o = {}; card.querySelectorAll('[data-f]').forEach(function (i) { o[i.dataset.f] = i.value.trim(); }); return o; }
    function runCollect(btn, sid, text) {
      btn.disabled = true; var t = btn.textContent; btn.textContent = '수집 중… (1~2분)';
      import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseEdgeAsUser('race-collector', sid ? (text ? { source_id: sid, text: text } : { source_id: sid }) : {}); }).then(function (r) {
        if (!r || !r.success) { toast((r && r.error) || '수집하지 못했어요.'); return; }
        var n = (r.results || []).reduce(function (a, x) { return a + (x.new || 0); }, 0);
        toast('새 대회 ' + n + '건을 검토 대기에 올렸어요');
        load();
      }).catch(function (e) { toast((e && e.message) || '수집하지 못했어요.'); })
        .then(function () { btn.disabled = false; btn.textContent = t; });
    }
    pg.addEventListener('click', function (e) {
      var a = e.target.closest('[data-ra]'); if (!a) return;
      var act = a.dataset.ra, card = a.closest('.ch-ra__card, .ch-ra__add'), sid = Number(a.dataset.sid);
      if (act === 'close') { pg.remove(); state.cache.races = undefined; renderBody(); return; }
      if (act === 'run') return runCollect(a);
      if (act === 'src-run') return runCollect(a, sid);
      if (act === 'src-paste') { var pb = $('chRaPaste' + sid); if (pb) pb.hidden = !pb.hidden; return; }
      if (act === 'src-paste-run') { var ta = a.parentNode.querySelector('textarea'); var tx = ta ? ta.value.trim() : ''; if (tx.length < 200) { toast('붙여넣은 내용이 너무 짧아요.'); return; } return runCollect(a, sid, tx); }
      var call;
      if (act === 'approve' || act === 'reject') call = rpc('fn_race_admin_review', { p_id: Number(card.dataset.id), p_approve: act === 'approve', p_patch: vals(card) });
      else if (act === 'toggle') call = rpc('fn_race_source_save', { p: { id: sid, enabled: a.dataset.on !== 'true' } });
      else if (act === 'src-del') { if (!window.confirm('이 수집 사이트를 삭제할까요? 이미 모은 대회는 그대로 남아요.')) return; call = rpc('fn_race_source_delete', { p_id: sid }); }
      else if (act === 'src-add') call = rpc('fn_race_source_save', { p: vals(card) });
      if (!call) return;
      a.disabled = true;
      call.then(function (r) {
        if (!r || !r.success) { a.disabled = false; toast((r && r.error) || '처리하지 못했어요.'); return; }
        toast({ approve: '승인했어요', reject: '거절했어요', toggle: '바꿨어요', 'src-del': '삭제했어요', 'src-add': '추가했어요' }[act]);
        load();
      }).catch(function () { a.disabled = false; toast('처리하지 못했어요.'); });
    });
    load();
  }

  // 제휴할인 목록 — 제휴사 화면과 같은 affiliates 컬렉션(진행 중인 제휴사만, 정렬 순서대로)
  function loadAffs() {
    if (state.cache.affs !== undefined) return;
    state.cache.affs = null;
    var tries = 0;
    (function go() {
      var db = window.firestoreV9, f = window._firebaseFirestoreFns;
      if (!db || !f) { if (++tries < 40) return setTimeout(go, 250); state.cache.affs = []; return renderBody(); }
      f.getDocs(f.collection(db, 'affiliates')).then(function (snap) {
        var t0 = new Date(); t0.setHours(0, 0, 0, 0);
        var rows = [];
        snap.forEach(function (d) {
          var x = d.data(); x.id = d.id;
          var ps = x.periodStart && new Date(x.periodStart), pe = x.periodEnd && new Date(x.periodEnd);
          if (ps && t0 < new Date(ps.getFullYear(), ps.getMonth(), ps.getDate())) return;
          if (pe && t0 > new Date(pe.getFullYear(), pe.getMonth(), pe.getDate())) return;
          rows.push(x);
        });
        rows.sort(function (a, b) { return (a.sortOrder != null ? a.sortOrder : 999999) - (b.sortOrder != null ? b.sortOrder : 999999); });
        state.cache.affs = rows;
      }).catch(function () { state.cache.affs = []; }).then(function () { renderBody(); });
    })();
  }
  // 제휴 화면의 할인 배지(빨간 12각 별 + 흰 'N% OFF')와 같은 모양
  function affBadge(d) {
    var pts = [], i, r, ang;
    for (i = 0; i < 24; i++) { ang = i * Math.PI / 12 - Math.PI / 2; r = i % 2 ? 39 : 49; pts.push((50 + r * Math.cos(ang)).toFixed(2) + ',' + (50 + r * Math.sin(ang)).toFixed(2)); }
    return '<span class="ch-aff__badge" aria-label="' + d + '% 할인"><svg viewBox="0 0 100 100" aria-hidden="true"><path d="M' + pts.join('L') + 'Z" fill="#dc2626"/></svg>' +
      '<span><b>' + d + '%</b><i>OFF</i></span></span>';
  }
  function affsHtml(list, max) {
    if (!list) return '<div class="ch-empty">불러오는 중…</div>';
    if (!list.length) return '<div class="ch-empty">진행 중인 제휴할인이 없습니다.</div>';
    // 커뮤니티를 열 때마다 무작위 순서(열려 있는 동안은 유지)
    if (!state.cache.affShuf || state.cache.affShuf.length !== list.length) {
      state.cache.affShuf = list.slice();
      for (var i = list.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = state.cache.affShuf[i]; state.cache.affShuf[i] = state.cache.affShuf[j]; state.cache.affShuf[j] = t; }
    }
    return state.cache.affShuf.slice(0, max).map(function (a) {
      var d = parseInt(a.discount, 10), reg = (a.regions || []).slice(0, 2).join(' · ');
      return '<button type="button" class="ch-course ch-aff" data-act="affd" data-id="' + esc(a.id) + '">' +
        '<span class="ch-course__ico ch-aff__logo">' + (a.photoUrl ? '<img src="' + esc(a.photoUrl) + '" alt="" loading="lazy" decoding="async" />' : esc(String(a.name || '?').charAt(0))) + '</span>' +
        '<span><strong>' + esc(a.name || '제휴사') + '</strong><small>' + esc(reg || '전국') + '</small></span>' +
        (d > 0 ? affBadge(d) : '<span></span>') + '</button>';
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

  var ICO_TROPHY = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 01-10 0V4zM7 6H4a3 3 0 003 3M17 6h3a3 3 0 01-3 3"/></svg>';
  // ---- 라운지 개편: 자유·Q&A 페이지 목록(15개), 후기 요약 카드(2열×3줄) + 펼친 카드·댓글·이전/다음 ----
  var PER = 15, REV_PER = 6;
  function newRev() { return { page: 1, items: null, total: 0, open: -1, cm: undefined, pendingOpen: null, busy: false }; }
  state.rev = newRev();
  function resetLists() { state.cache.threads = {}; state.cache.more = {}; state.cache.paged = {}; state.cache.feed = {}; state.rev = newRev(); }
  function resetPaging() { state.pg = { talk: 1, qna: 1 }; state.rev = newRev(); }
  function pagerHtml(act, page, pages, hasNext, attr) {
    if (page <= 1 && !(pages > 1) && !hasNext) return '';
    var last = pages != null ? page >= pages : !hasNext;
    return '<div class="pgr"><button type="button" data-act="' + act + '"' + (attr || '') + ' data-d="-1"' + (page <= 1 ? ' disabled' : '') + ' aria-label="이전 페이지">' + PG_L + '</button>' +
      '<span><b>' + page + '</b>' + (pages != null ? ' / ' + pages : ' 페이지') + '</span>' +
      '<button type="button" data-act="' + act + '"' + (attr || '') + ' data-d="1"' + (last ? ' disabled' : '') + ' aria-label="다음 페이지">' + PG_R + '</button></div>';
  }
  function pagedKey(type) { return tkey(type) + '|' + (state.pg[type] || 1); }
  function boardHtml(type) {
    var d = state.cache.paged[pagedKey(type)];
    if (!d) return '<div class="ch-empty">불러오는 중…</div>';
    var pg = state.pg[type] || 1, pages = d.total != null ? Math.max(1, Math.ceil(d.total / PER)) : null;
    return (d.items.length ? threadRowsHtml(type, d.items) : threadsHtml(type, [], false)) + pagerHtml('tpage', pg, pages, d.hasNext, ' data-type="' + type + '"');
  }
  function loadPaged(type, tabAtCall) {
    var key = pagedKey(type);
    if (state.cache.paged[key] !== undefined) return;
    state.cache.paged[key] = null;
    var pg = state.pg[type] || 1;
    rpc('fn_community_thread_list', { p_type: type, p_board: boardOfTab() || null, p_sub: null, p_limit: PER + 1, p_offset: (pg - 1) * PER })
      .then(function (r) { var it = (r && r.items) || []; state.cache.paged[key] = { items: it.slice(0, PER), hasNext: it.length > PER, total: r && r.total != null ? Number(r.total) : null }; })
      .catch(function () { state.cache.paged[key] = { items: [], hasNext: false, total: null }; })
      .then(function () { if (state.tab === tabAtCall) renderBody(); });
  }

  function loadReview(tabAtCall) {
    var rv = state.rev;
    if (rv.items !== null || rv.busy) return;
    rv.busy = true;
    var pg = rv.page, sp = state.sport;
    rpc('fn_community_review_list', { p_sport: sp, p_limit: REV_PER, p_offset: (pg - 1) * REV_PER })
      .then(function (r) { if (!r || !r.success) throw new Error('x'); return { items: r.items || [], total: Number(r.total) || 0 }; })
      .catch(function () { // 새 RPC 가 아직 없으면 기존 피드(최근 60일)를 화면에서 나눈다
        return rpc('fn_community_feed', { p_sport: sp, p_days: 60, p_limit: 50 }).then(function (r) { var all = (r && r.items) || []; return { items: all.slice((pg - 1) * REV_PER, pg * REV_PER), total: all.length }; });
      })
      .catch(function () { return { items: [], total: 0 }; })
      .then(function (d) {
        rv.busy = false;
        if (state.rev === rv && rv.page === pg && state.sport === sp) {
          rv.items = d.items; rv.total = d.total;
          if (rv.pendingOpen) { rv.open = rv.pendingOpen === 'last' ? d.items.length - 1 : 0; rv.pendingOpen = null; rv.cm = undefined; }
        }
        if (state.tab === tabAtCall) renderBody();
      });
  }
  function loadRevComments(tabAtCall) {
    var rv = state.rev, r = rv.items && rv.items[rv.open];
    if (!r || rv.cm !== undefined) return;
    rv.cm = null;
    rpc('fn_community_post_comments', { p_post_id: r.id }).then(function (x) { return x && x.success ? { items: x.comments || [], admin: !!x.is_admin } : false; })
      .catch(function () { return false; })
      .then(function (cm) {
        var cur = rv.items && rv.items[rv.open];
        if (state.rev === rv && cur && cur.id === r.id) { rv.cm = cm; if (cm) cur.comment_count = cm.items.length; }
        if (state.tab === tabAtCall) renderBody();
      });
  }
  function revCardHtml(r, i) {
    var imgs = r.images || [], kind = r.indoor ? 'indoor' : r.sport;
    var art = imgs.length ? '<img src="' + esc(imgs[0]) + '" alt="" loading="lazy" />' : '<div class="ch-rec__map ch-rec__map--' + kind + '">' + (r.indoor ? (rgLoad(r), rgInner(r)) : routeSvg(r.polyline, r.sport)) + '</div>';
    var st = recStats(r).slice(0, 2).map(function (x) { return x[0] + (x[1] || ''); }).join(' · ');
    return '<button type="button" class="ch-rv" data-act="rev-open" data-i="' + i + '"><span class="ch-rv__art">' + art + '</span>' +
      '<strong>' + esc(r.title) + newBadge(r) + '</strong><small>' + esc(r.owner_name) + ' · ' + dayText(r.activity_date) + '</small>' +
      '<span class="ch-rv__st">' + st + '</span><span class="ch-rv__cnt">👏 ' + (r.clap_count || 0) + ' · 💬 ' + (r.comment_count || 0) + '</span></button>';
  }
  function reviewHtml() {
    var rv = state.rev;
    if (rv.items === null) return '<div class="ch-empty">불러오는 중…</div>';
    if (rv.open >= 0 && rv.items[rv.open]) return revDetailHtml();
    if (!rv.items.length) return feedHtml([]);
    var pages = Math.max(1, Math.ceil(rv.total / REV_PER));
    return '<div class="ch-rvgrid">' + rv.items.map(revCardHtml).join('') + '</div>' + pagerHtml('rpage', rv.page, pages, rv.page < pages);
  }
  function revDetailHtml() {
    var rv = state.rev, r = rv.items[rv.open], gi = (rv.page - 1) * REV_PER + rv.open;
    var cm = rv.cm, list = cm && cm.items || [];
    var cms = cm === false ? '<div class="ch-empty">댓글을 불러오지 못했어요.</div>' : cm === undefined || cm === null ? '<div class="ch-empty">댓글 불러오는 중…</div>' :
      (list.length ? list.map(function (c) {
        return '<div class="ch-cm"><div class="ch-cm__h"><b>' + esc(c.owner_name) + '</b><small>' + relTime(c.created_at) + '</small></div><p>' + esc(c.body) + '</p>' +
          (c.is_mine || cm.admin ? '<div class="ch-th__acts"><button type="button" class="ch-link" data-act="rev-delc" data-cid="' + c.id + '">삭제</button></div>' : '') + '</div>';
      }).join('') : '<div class="ch-empty">첫 댓글을 남겨 주세요.</div>');
    return '<div class="ch-rvdet">' + recCardHtml(r, -1, true) +
      '<h3 class="ch-th__ch">댓글 ' + list.length + '</h3>' + cms +
      '<div class="ch-cmform"><input id="chRvCm" class="ch-input" maxlength="300" placeholder="댓글 쓰기" /><button type="button" class="ch-btn ch-btn--sm" data-act="rev-send">등록</button></div>' +
      '<div class="ch-rvnav"><button type="button" data-act="rev-nav" data-d="-1"' + (gi <= 0 ? ' disabled' : '') + '>‹ 이전</button><button type="button" data-act="rev-list">목록</button>' +
      '<button type="button" data-act="rev-nav" data-d="1"' + (gi >= rv.total - 1 ? ' disabled' : '') + '>다음 ›</button></div></div>';
  }
  function toTop() { var el = $('communityHubScreen'); if (el) el.scrollTop = 0; }
  // 새 라운지 화면의 클릭(페이지 이동·후기 펼침·댓글). 처리했으면 true
  function boardAct(a) {
    var act = a.dataset.act, rv = state.rev, d = Number(a.dataset.d) || 0;
    if (act === 'tpage') {
      var ty = a.dataset.type; state.pg[ty] = Math.max(1, (state.pg[ty] || 1) + d); renderBody(); toTop(); return true;
    }
    if (act === 'rpage') { rv.page = Math.max(1, rv.page + d); rv.items = null; rv.open = -1; rv.cm = undefined; renderBody(); toTop(); return true; }
    if (act === 'rev-open') { rv.open = Number(a.dataset.i); rv.cm = undefined; renderBody(); toTop(); return true; }
    if (act === 'rev-list') { rv.open = -1; rv.cm = undefined; renderBody(); return true; }
    if (act === 'rev-nav') {
      var ni = rv.open + d;
      if (ni >= 0 && ni < rv.items.length) { rv.open = ni; rv.cm = undefined; }
      else { rv.page = Math.max(1, rv.page + d); rv.items = null; rv.open = -1; rv.cm = undefined; rv.pendingOpen = d > 0 ? 'first' : 'last'; }
      renderBody(); toTop(); return true;
    }
    if (act === 'rev-send') {
      var r = rv.items && rv.items[rv.open], inp = $('chRvCm'), v = inp && inp.value.trim();
      if (!r || !v) return true;
      a.disabled = true;
      rpc('fn_community_post_comment_add', { p_post_id: r.id, p_body: v }).then(function (x) {
        a.disabled = false;
        if (!x || !x.success) { toast((x && x.error) || '등록하지 못했어요.'); return; }
        rv.cm = undefined; renderBody();
      }).catch(function () { a.disabled = false; toast('등록하지 못했어요.'); });
      return true;
    }
    if (act === 'rev-delc') {
      if (window.confirm('이 댓글을 삭제할까요?')) rpc('fn_community_post_comment_delete', { p_id: Number(a.dataset.cid) }).then(function (x) {
        if (x && x.success) { rv.cm = undefined; renderBody(); } else toast('삭제하지 못했어요.');
      });
      return true;
    }
    return false;
  }

  function renderBody() {
    if ($('chBody')) renderLoungeBody(); renderHost();
    var fab = $('chFab'); if (fab) fab.hidden = state.tab === 'review' && state.rev.open >= 0; // 후기 상세에서는 글쓰기 숨김
  }
  function renderLoungeBody() {
    var tab = state.tab;
    var showCourse = tab === 'route';
    var cat = tab === 'market' ? curSp() : '';
    var items = state.cache.items[cat];
    var isAdm = !!(state.cache.poll && state.cache.poll.is_admin);
    var rsp = state.raceSport || curSp();
    var secComp = tab === 'route' || tab === 'affiliate' ? '' : '<section class="ch-sec"><div class="ch-sec__head"><h2>대회 신청</h2><span class="ch-seg" role="tablist" aria-label="종목">' +
      ['CYCLE', 'RUN'].map(function (sp) { return '<button type="button" role="tab" data-act="race-sport" data-sport="' + sp + '" aria-selected="' + (rsp === sp) + '">' + sp + '</button>'; }).join('') + '</span><span class="ch-draw-grp">' +
      (isAdm ? '<button type="button" data-act="race-admin">수집 관리</button>' : '') +
      '<button type="button" class="ch-ico" data-act="comp" data-sport="' + rsp + '" aria-label="STELVIO 대회 접수" title="STELVIO 대회 접수">' + ICO_TROPHY + '</button></span></div>' +
      racesHtml(rsp) + '</section>';
    var drawBtn = '<span class="ch-draw-grp">' + (isAdm ? '<button type="button" class="ch-draw-lbl" data-act="course-collect">수집하기</button>' : '') + '<button type="button" class="ch-draw" data-act="draw" aria-label="코스맵 그리기" title="코스맵 그리기"><i aria-hidden="true"></i>' +
      '<svg class="ch-draw__pen" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg></button>' +
      '<button type="button" class="ch-ico ch-up" data-act="course-up" aria-label="코스 GPX 올리기" title="코스 GPX 올리기"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg></button></span>';
    var secCourse = showCourse ? '<section class="ch-sec"><div class="ch-sec__head"><h2>코스</h2>' + drawBtn + '</div>' + coursesHtml(state.cache.courses) + '</section>' : '';
    var secFree = '<section class="ch-sec"><div class="ch-sec__head"><h2>자유</h2><button type="button" data-act="write" data-type="talk">글쓰기</button></div>' + boardHtml('talk') + '</section>';
    var secQ2 = '<section class="ch-sec"><div class="ch-sec__head"><h2>Q&amp;A</h2><button type="button" data-act="write" data-type="qna">질문하기</button></div>' + boardHtml('qna') + '</section>';
    var secRev = '<section class="ch-sec"><div class="ch-sec__head"><h2>후기</h2><button type="button" data-act="post">후기 쓰기</button></div>' + reviewHtml() + '</section>';
    var secAff = tab === 'route' ? '' : '<section class="ch-sec"><div class="ch-sec__head"><h2>제휴할인</h2><button type="button" class="ch-ico" data-act="affl" aria-label="제휴할인 전체" title="제휴할인 전체"><img src="assets/img/deal.png" alt="" width="22" height="22" /></button></div>' +
      affsHtml(state.cache.affs, tab === 'affiliate' ? 20 : 5) + '</section>';
    var dsp = state.dealSport || curSp();
    var secDeal = tab === 'route' ? '' : '<section class="ch-sec"><div class="ch-sec__head"><h2>할인 정보</h2>' +
      (isAdm ? '<button type="button" class="ch-draw-lbl" data-act="deal-admin">수집하기</button>' : '') + '</div>' + dealsHtml(dsp) + '</section>';
    var secItems = '<section class="ch-sec"><div class="ch-sec__head"><h2>방금 올라온 매물</h2><button type="button" class="ch-ico ch-tile--market" data-act="market" aria-label="중고랜드 전체" title="중고랜드 전체"><i class="ch-tile__mask" aria-hidden="true"></i></button></div>' + itemsHtml(items) + '</section>';
    var talkOn = tab === 'route';
    var secQna = talkOn ? '<section class="ch-sec"><div class="ch-sec__head"><h2>Q&amp;A</h2><button type="button" data-act="write" data-type="qna">질문하기</button></div>' + subChipsHtml() + threadsHtml('qna', state.cache.threads[tkey('qna')], state.cache.more[tkey('qna')]) + '</section>' : '';
    var secStory = talkOn ? '<section class="ch-sec"><div class="ch-sec__head"><h2>자유</h2><button type="button" data-act="write" data-type="talk">글쓰기</button></div>' + threadsHtml('talk', state.cache.threads[tkey('talk')], state.cache.more[tkey('talk')]) + '</section>' : '';
    var secTalk = secQna + secStory;
    // 고정 3줄(제목·종목·등급)은 헤더, 4번째 블럭부터 메뉴(자유·Q&A·후기·코스맵)별 화면
    var body = {
      free: pollHtml() + secFree, qna: secQ2, review: secRev, route: secCourse + secTalk,
      comp: secComp, market: secItems, affiliate: secAff + secDeal
    }[tab] || (pollHtml() + secFree);
    var cl = document.querySelector('#chBody .ch-clist'), cst = cl ? cl.scrollTop : 0;
    $('chBody').innerHTML = (tab === 'comp' ? dueHtml() : '') + body;
    var me = $('chMe'); if (me) me.innerHTML = statsHtml();
    cl = document.querySelector('#chBody .ch-clist'); if (cl && cst) cl.scrollTop = cst;
    var ab = $('chAdmin'); if (ab) ab.hidden = !(state.cache.poll && state.cache.poll.is_admin);
    loadData(cat);
    drawKakaoMap();
  }

  function loadCourses(done) {
    if (state.cache.courses !== null) return;
    state.cache.courses = false; // 요청 중 표시(재요청 방지)
    rpc('fn_route_course_list', { p_scope: 'public' }).then(function (r) {
      state.cache.courses = (r && r.items) || [];
      return loadDone(state.cache.courses);
    }).catch(function () { state.cache.courses = []; }).then(done);
  }

  // 홈 2 의 코스 영역(전체/지도): 라운지 '루트맵' 과 같은 목록·지도·상세를 같은 핸들러로 그린다
  var host = null;
  function renderHost() {
    if (!host || !host.isConnected) return;
    var t = state.tab; state.tab = 'route';
    inHost = true;
    try { host.innerHTML = coursesHtml(state.cache.courses); } finally { state.tab = t; inHost = false; }
    drawKakaoMap();
  }
  // 홈 2 '중고랜드 미거래 상품' 한 줄 목록용
  window.stelvioHomeMarket = function (cat) {
    return loadSvc().then(function (sv) {
      return sv.listMarketItems({ category: cat || undefined, status: 'ON_SALE', limit: 20 }).then(function (rows) {
        return (rows || []).map(function (it) {
          var full = (it.images && it.images[0]) || '';
          return { id: it.id, title: it.title, price: it.price, img: full ? (sv.marketThumbUrl ? sv.marketThumbUrl(full) : full) : '', full: full };
        });
      });
    });
  };
  window.stelvioHomeCourses = {
    mount: function (el, sport) {
      if (!el) return;
      shell();
      if (host !== el) { host = el; el.addEventListener('click', function (e) { bodyClick(e); }); el.addEventListener('change', function (e) { bodyChange(e); }); }
      state.sport = sport === 'RUN' ? 'run' : 'cycle'; state.courseSport = null;
      loadCourses(renderHost);
      renderHost();
    }
  };

  function loadData(cat) {
    var tabAtCall = state.tab;
    if (tabAtCall === 'comp' || tabAtCall === 'market' || tabAtCall === 'affiliate') { loadComps(); loadRaces(); loadAffs(); loadDeals(); }
    if (tabAtCall === 'route') loadCourses(function () { if (state.tab === tabAtCall) renderBody(); });
    if (state.cache.stats === undefined) {
      state.cache.stats = null;
      rpc('fn_community_my_stats', {}).then(function (r) { state.cache.stats = r || false; })
        .catch(function () { state.cache.stats = false; }).then(function () { renderBody(); });
    }
    if (tabAtCall === 'free' && state.cache.poll === undefined) {
      state.cache.poll = null;
      rpc('fn_community_poll_today', {}).then(function (r) { state.cache.poll = r && r.success ? r : false; })
        .catch(function () { state.cache.poll = false; }).then(function () { renderBody(); });
    }
    if (tabAtCall === 'free') loadPaged('talk', tabAtCall);
    if (tabAtCall === 'qna') loadPaged('qna', tabAtCall);
    if (tabAtCall === 'review') { loadReview(tabAtCall); if (state.rev.open >= 0) loadRevComments(tabAtCall); }
    if (tabAtCall === 'route') {
      ['qna', 'talk'].forEach(function (type) {
        var key = tkey(type);
        if (state.cache.threads[key] !== undefined) return;
        state.cache.threads[key] = null;
        rpc('fn_community_thread_list', { p_type: type, p_board: 'route', p_sub: (type === 'qna' ? state.sub : '') || null, p_limit: 6, p_offset: 0 })
          .then(function (r) { state.cache.threads[key] = (r && r.items) || []; state.cache.more[key] = state.cache.threads[key].length >= 6; })
          .catch(function () { state.cache.threads[key] = []; })
          .then(function () { if (state.tab === tabAtCall && state.cache.threads[key]) renderBody(); });
      });
    }
    if (tabAtCall === 'market' && state.cache.items[cat] === undefined) {
      state.cache.items[cat] = null;
      loadSvc().then(function (s) { return s.listMarketItems({ category: cat || undefined, status: 'ON_SALE', limit: 200 }); })
        .then(function (rows) { state.cache.items[cat] = rows || []; })
        .catch(function () { state.cache.items[cat] = []; })
        .then(function () { if (state.cache.items[cat] && state.tab === tabAtCall) renderBody(); });
    }
  }

  // 제휴사 화면 하단 네비: 커뮤니티 네비와 같은 6메뉴(제휴/할인 선택 표시), 누르면 해당 탭으로 커뮤니티를 연다
  (function initAffNav() {
    var box = $('chLoungeAff');
    if (!box) return;
    box.innerHTML = NAV_TABS.map(function (t) { return navHtml(t, 'affiliate'); }).join('');
    box.addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (!b) return;
      if (b.dataset.tab === 'home') { goHome(); return; }
      window.openCommunityHub(b.dataset.tab);
    });
  })();

  // 홈 2 새 소식에서: 라운지를 열고 해당 글을 바로 펼친다(닫으면 홈 2 로 복귀)
  window.openCommunityThread = function (id, tab) {
    window.openCommunityHub(tab);
    openThread(Number(id), true);
  };
  window.openCommunityHub = function (tab, sp) {
    shell();
    if (sp === 'cycle' || sp === 'run') state.sport = sp;
    var tb = typeof tab === 'string' ? tab : '';
    if (tb === 'cycle' || tb === 'run') { state.sport = tb; tb = 'free'; } // 홈 2 등에서 종목으로 열면 그 종목의 자유 탭
    state.tab = ['free', 'qna', 'review', 'route', 'comp', 'market', 'affiliate'].indexOf(tb) >= 0 ? tb : 'free';
    state.sub = ''; state.openCourse = null; resetPaging();
    state.cache.feed = {}; state.cache.threads = {}; state.cache.more = {}; state.cache.paged = {}; state.cache.poll = undefined; state.cache.stats = undefined; state.cache.affShuf = null; state.cache.races = undefined; state.cache.deals = undefined; // 열 때마다 최신 내용을 다시 받는다
    renderLounge();
    renderBody();
    if (typeof window.showScreen === 'function') window.showScreen('communityHubScreen');
    checkRaceAlarms();
    var el = $('communityHubScreen');
    if (el) el.scrollTop = 0;
  };
})();
