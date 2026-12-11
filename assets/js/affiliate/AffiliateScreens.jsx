/* ============================================================
   AffiliateScreens.jsx
   제휴사 관리 화면 – 라이딩 모임 그룹 화면 디자인 준용
   뷰: list → detail | create | edit
   ============================================================ */

// ── 전역 React 훅 참조 ──────────────────────────────────────────
var useState   = React.useState;
var useEffect  = React.useEffect;
var useMemo    = React.useMemo;
var useRef     = React.useRef;

// ── 헬퍼 함수 ────────────────────────────────────────────────────
/** STRAVA 연결 여부 — 제휴 할인 이용 가능 판별 (환경 미설정 = STRAVA 미연결) */
function affiliateIsStravaConnected() {
  try {
    if (
      typeof window.AffiliateDiscountEligibility !== 'undefined' &&
      typeof window.AffiliateDiscountEligibility.hasStrava === 'function'
    ) {
      return window.AffiliateDiscountEligibility.hasStrava();
    }
    if (
      typeof window.AffiliateDiscountEligibility !== 'undefined' &&
      typeof window.AffiliateDiscountEligibility.isEligible === 'function'
    ) {
      return window.AffiliateDiscountEligibility.isEligible();
    }
  } catch (e0) {}
  var u = affiliateCurrentUser();
  if (!u) return false;
  var r = u.strava_refresh_token != null ? String(u.strava_refresh_token).trim() : '';
  var a = u.strava_access_token != null ? String(u.strava_access_token).trim() : '';
  return !!(r || a);
}

/**
 * RUN에서 제휴 화면에 진입했을 때는 STRAVA 연동 여부 확인을 건너뛴다(항상 이용 가능 취급).
 * affiliateIsStravaConnected() 자체와 호출부는 그대로 두고, 이 스위치만 끄면(false) 즉시
 * RUN에도 CYCLE과 동일하게 STRAVA 연동 확인이 다시 적용된다 — 기능 제거가 아닌 우회.
 */
var AFFILIATE_STRAVA_CHECK_DISABLED_FOR_RUN = true;
function affiliateShouldSkipStravaCheck() {
  if (!AFFILIATE_STRAVA_CHECK_DISABLED_FOR_RUN) return false;
  try {
    return !!(
      window.sportCategoryRoutes &&
      typeof window.sportCategoryRoutes.getActiveSport === 'function' &&
      window.sportCategoryRoutes.getActiveSport() === 'run'
    );
  } catch (e) {
    return false;
  }
}

function affiliateCurrentUser() {
  try {
    if (
      typeof window.AffiliateDiscountEligibility !== 'undefined' &&
      typeof window.AffiliateDiscountEligibility.getMergedUser === 'function'
    ) {
      var m = window.AffiliateDiscountEligibility.getMergedUser();
      if (m) return m;
    }
  } catch (e0) {}
  try {
    var cu = window.currentUser ? Object.assign({}, window.currentUser) : null;
    var uid = cu && (cu.id || cu.uid) ? String(cu.id || cu.uid) : '';
    if (uid && Array.isArray(window.users)) {
      var row = window.users.find(function (u) {
        return u && String(u.id || u.uid || '') === uid;
      });
      if (row) cu = Object.assign({}, cu || {}, row);
    }
    try {
      var ls = JSON.parse(localStorage.getItem('currentUser') || 'null');
      if (ls && typeof ls === 'object') {
        cu = Object.assign({}, ls, cu || {});
      }
    } catch (_) {}
    if (cu) return cu;
  } catch (e1) {}
  try {
    return JSON.parse(localStorage.getItem('currentUser') || 'null');
  } catch (e2) {
    return null;
  }
}

function affiliateIsAdminGrade() {
  try {
    if (typeof window.isStelvioAdminGrade === 'function' && typeof window.getLoginUserGrade === 'function') {
      return window.isStelvioAdminGrade(window.getLoginUserGrade());
    }
  } catch (e) {}
  try {
    var u = affiliateCurrentUser();
    if (!u || u.grade == null) return false;
    if (typeof window.isStelvioAdminGrade === 'function') {
      return window.isStelvioAdminGrade(u.grade);
    }
    var g = String(u.grade).trim();
    if (g === '1') return true;
    return Number(g) === 1;
  } catch (e2) {
    return false;
  }
}

function affiliateCurrentUserId() {
  try {
    if (window.authV9 && window.authV9.currentUser) return window.authV9.currentUser.uid;
    var u = affiliateCurrentUser();
    return u ? String(u.id || u.uid || '') : '';
  } catch (e) { return ''; }
}

function affiliateInitials(name) {
  if (!name) return '?';
  var s = String(name).trim();
  return s.length > 0 ? s.charAt(0).toUpperCase() : '?';
}

function affiliateDateLabel(dateStr) {
  if (!dateStr) return '';
  return String(dateStr).replace(/-/g, '.');
}

function affiliateFormatPeriod(start, end) {
  var s = affiliateDateLabel(start);
  var e = affiliateDateLabel(end);
  if (s && e) return s + ' ~ ' + e;
  if (s) return s + ' ~';
  if (e) return '~ ' + e;
  return '';
}

function affiliateShowToast(msg) {
  if (typeof window.showToast === 'function') { window.showToast(msg); return; }
  if (typeof window.showAlert === 'function') { window.showAlert(msg); return; }
  alert(msg);
}

/**
 * 텍스트 내 URL을 찾아 클릭 가능한 <a> 링크로 변환.
 * http(s)://로 시작하는 URL만 인식. XSS 방지를 위해 href 는 http/https 만 허용.
 */
function affiliateRenderTextWithLinks(text) {
  if (!text) return null;
  var URL_RE = /(https?:\/\/[^\s　\u3000"'<>）】」』\]]+)/g;
  var parts = String(text).split(URL_RE);
  return parts.map(function(part, i) {
    if (URL_RE.test(part)) {
      URL_RE.lastIndex = 0;
      return React.createElement('a', {
        key: i,
        href: part,
        target: '_blank',
        rel: 'noopener noreferrer',
        style: { color: '#7c3aed', wordBreak: 'break-all', textDecoration: 'underline' }
      }, part);
    }
    URL_RE.lastIndex = 0;
    return part;
  });
}

/**
 * Canvas API를 이용한 이미지 압축 및 리사이즈
 * @param {File}   file    - 원본 이미지 파일
 * @param {number} maxPx   - 긴 변 최대 픽셀 (초과 시 비율 유지하며 축소)
 * @param {number} quality - JPEG 출력 품질 0~1
 * @returns {Promise<File>} 압축된 File (실패 시 원본 반환)
 */
function compressImageFile(file, maxPx, quality) {
  maxPx   = maxPx   || 1200;
  quality = quality || 0.85;
  return new Promise(function(resolve) {
    if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
      resolve(file);
      return;
    }
    var reader = new FileReader();
    reader.onerror = function() { resolve(file); };
    reader.onload  = function(e) {
      var img = new Image();
      img.onerror = function() { resolve(file); };
      img.onload  = function() {
        var w = img.naturalWidth;
        var h = img.naturalHeight;
        /* 긴 변이 maxPx를 초과하면 비율 유지하며 축소 */
        if (w > maxPx || h > maxPx) {
          if (w >= h) { h = Math.round(h * maxPx / w); w = maxPx; }
          else        { w = Math.round(w * maxPx / h); h = maxPx; }
        }
        /* 원본보다 크게 되지 않도록 */
        if (w === img.naturalWidth && h === img.naturalHeight && file.type === 'image/jpeg') {
          resolve(file);
          return;
        }
        var canvas = document.createElement('canvas');
        canvas.width  = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d');
        /* JPEG는 투명도를 지원하지 않으므로 흰색 배경을 먼저 채워 투명 영역이 검정으로 변하는 것을 방지 */
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(function(blob) {
          if (!blob) { resolve(file); return; }
          var safeName = (file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg';
          resolve(new File([blob], safeName, { type: 'image/jpeg', lastModified: Date.now() }));
        }, 'image/jpeg', quality);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 제휴사 활성 기간 판정
 * - periodStart/periodEnd 모두 없으면 → 항상 활성
 * - periodEnd가 오늘보다 이전이면 → 기간 만료 (비활성)
 * - periodStart가 오늘보다 이후이면 → 기간 미도래 (비활성)
 * returns: 'active' | 'expired' | 'upcoming' | 'always'
 */
function affiliateActiveStatus(aff) {
  if (!aff) return 'expired';
  var hasStart = aff.periodStart && String(aff.periodStart).trim();
  var hasEnd   = aff.periodEnd   && String(aff.periodEnd).trim();
  if (!hasStart && !hasEnd) return 'always';
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  if (hasStart) {
    var start = new Date(aff.periodStart);
    start.setHours(0, 0, 0, 0);
    if (today < start) return 'upcoming';
  }
  if (hasEnd) {
    var end = new Date(aff.periodEnd);
    end.setHours(23, 59, 59, 999);
    if (today > end) return 'expired';
  }
  return 'active';
}

// ── Firestore 서비스 (Firebase v9 모듈러 – window.firestoreV9 기준) ──────────
var affiliateService = {
  _col: function(db) {
    var fns = window._firebaseFirestoreFns || {};
    if (typeof fns.collection === 'function') return fns.collection(db, 'affiliates');
    if (typeof firebase !== 'undefined' && firebase.firestore) return db.collection('affiliates');
    return null;
  },
  _doc: function(db, id) {
    var fns = window._firebaseFirestoreFns || {};
    if (typeof fns.doc === 'function') return fns.doc(db, 'affiliates', id);
    if (typeof firebase !== 'undefined' && firebase.firestore) return db.collection('affiliates').doc(id);
    return null;
  },

  subscribe: function(db, cb) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var col = this._col(db);
      if (!col) { cb([], new Error('Firestore 컬렉션 참조 없음')); return function(){}; }
      var orderByFn = fns.orderBy || null;
      var queryFn   = fns.query   || null;
      var onSnap    = fns.onSnapshot || null;
      var q = (queryFn && orderByFn) ? queryFn(col, orderByFn('createdAt', 'desc')) : col;
      if (typeof onSnap === 'function') {
        return onSnap(q, function(snap) {
          var list = [];
          snap.forEach(function(d) { list.push(Object.assign({ id: d.id }, d.data())); });
          cb(list, null);
        }, function(err) {
          console.error('[Affiliate] onSnapshot 에러:', err && (err.code || err.message));
          cb([], err || new Error('실시간 구독 오류'));
        });
      }
      // compat
      var unsub = q.onSnapshot(function(snap) {
        var list = [];
        snap.forEach(function(d) { list.push(Object.assign({ id: d.id }, d.data())); });
        cb(list, null);
      }, function(err) {
        console.error('[Affiliate] onSnapshot 에러(compat):', err && (err.code || err.message));
        cb([], err || new Error('실시간 구독 오류'));
      });
      return unsub;
    } catch(e) {
      console.error('[Affiliate] subscribe 초기화 오류:', e && e.message);
      cb([], e || new Error('구독 초기화 오류'));
      return function(){};
    }
  },

  fetchById: function(db, id) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var ref = this._doc(db, id);
      if (!ref) return Promise.reject(new Error('no ref'));
      /* getDocFromServer: 캐시를 건너뛰고 서버에서 직접 읽어 최신 데이터 보장
         (이미지 수정 후 즉시 최신 photoUrl 반영을 위해 서버 우선) */
      var readFn = typeof fns.getDocFromServer === 'function'
        ? fns.getDocFromServer
        : (typeof fns.getDoc === 'function' ? fns.getDoc : null);
      if (readFn) {
        return readFn(ref).then(function(d) {
          return d.exists() ? Object.assign({ id: d.id }, d.data()) : null;
        }).catch(function() {
          /* 서버 읽기 실패 시 캐시에서 재시도 */
          if (typeof fns.getDoc === 'function') {
            return fns.getDoc(ref).then(function(d) {
              return d.exists() ? Object.assign({ id: d.id }, d.data()) : null;
            });
          }
          return null;
        });
      }
      // compat
      return ref.get().then(function(d) {
        return d.exists ? Object.assign({ id: d.id }, d.data()) : null;
      });
    } catch(e) { return Promise.reject(e); }
  },

  create: function(db, userId, data) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var col = this._col(db);
      if (!col) return Promise.reject(new Error('Firestore 컬렉션에 접근할 수 없습니다.'));
      /* serverTimestamp: v9 모듈러 또는 compat 방식 모두 대응 */
      var tsFn = typeof fns.serverTimestamp === 'function' ? fns.serverTimestamp
        : (typeof firebase !== 'undefined' && firebase.firestore && typeof firebase.firestore.FieldValue !== 'undefined')
          ? firebase.firestore.FieldValue.serverTimestamp
          : null;
      var now = new Date().toISOString();
      var payload = Object.assign({}, data, {
        createdBy: userId || '',
        createdAt: tsFn ? tsFn() : now,
        updatedAt: tsFn ? tsFn() : now
      });
      if (typeof fns.addDoc === 'function') {
        return fns.addDoc(col, payload).then(function(ref) { return ref.id; });
      }
      if (typeof col.add === 'function') {
        return col.add(payload).then(function(ref) { return ref.id; });
      }
      return Promise.reject(new Error('addDoc 함수를 찾을 수 없습니다.'));
    } catch(e) { return Promise.reject(e); }
  },

  update: function(db, id, data) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var ref = this._doc(db, id);
      if (!ref) return Promise.reject(new Error('문서 참조를 찾을 수 없습니다.'));
      var tsFn = typeof fns.serverTimestamp === 'function' ? fns.serverTimestamp : null;
      var payload = Object.assign({}, data, {
        updatedAt: tsFn ? tsFn() : new Date().toISOString()
      });
      if (typeof fns.updateDoc === 'function') {
        return fns.updateDoc(ref, payload);
      }
      if (typeof ref.update === 'function') {
        return ref.update(payload);
      }
      return Promise.reject(new Error('updateDoc 함수를 찾을 수 없습니다.'));
    } catch(e) { return Promise.reject(e); }
  },

  updateSortOrder: function(db, id, sortOrder) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var ref = this._doc(db, id);
      if (!ref) return Promise.resolve();
      var payload = { sortOrder: sortOrder };
      if (typeof fns.updateDoc === 'function') return fns.updateDoc(ref, payload);
      if (typeof ref.update === 'function') return ref.update(payload);
      return Promise.resolve();
    } catch(e) { return Promise.resolve(); }
  },

  remove: function(db, id) {
    try {
      var fns = window._firebaseFirestoreFns || {};
      var ref = this._doc(db, id);
      if (!ref) return Promise.reject(new Error('no ref'));
      if (typeof fns.deleteDoc === 'function') return fns.deleteDoc(ref);
      return ref.delete();
    } catch(e) { return Promise.reject(e); }
  },

  uploadPhoto: function(storage, affiliateId, file) {
    try {
      var fns = window._firebaseStorageFns || {};
      /* 타임스탬프를 파일명에 포함해 매 업로드마다 고유 URL 생성
         → CDN/브라우저 캐시 문제 없이 항상 새 이미지 반영 */
      var ts   = Date.now();
      var path = 'affiliates/' + affiliateId + '/cover_' + ts + '.jpg';
      var meta = { contentType: 'image/jpeg' };
      if (typeof fns.ref === 'function' && typeof fns.uploadBytes === 'function' && typeof fns.getDownloadURL === 'function') {
        var storageRef = fns.ref(storage, path);
        return fns.uploadBytes(storageRef, file, meta).then(function(snap) {
          return fns.getDownloadURL(snap.ref);
        });
      }
      // compat
      if (typeof firebase !== 'undefined' && firebase.storage) {
        var r = firebase.storage().ref(path);
        return r.put(file, meta).then(function() { return r.getDownloadURL(); });
      }
      return Promise.resolve('');
    } catch(e) { return Promise.reject(e); }
  },

  uploadPromoImage: function(storage, affiliateId, file) {
    try {
      var fns = window._firebaseStorageFns || {};
      /* 타임스탬프로 고유 파일명 생성 */
      var ts   = Date.now();
      var path = 'affiliates/' + affiliateId + '/promo_' + ts + '.jpg';
      var meta = { contentType: 'image/jpeg' };
      if (typeof fns.ref === 'function' && typeof fns.uploadBytes === 'function' && typeof fns.getDownloadURL === 'function') {
        var storageRef = fns.ref(storage, path);
        return fns.uploadBytes(storageRef, file, meta).then(function(snap) {
          return fns.getDownloadURL(snap.ref);
        });
      }
      // compat
      if (typeof firebase !== 'undefined' && firebase.storage) {
        var r = firebase.storage().ref(path);
        return r.put(file, meta).then(function() { return r.getDownloadURL(); });
      }
      return Promise.resolve('');
    } catch(e) { return Promise.reject(e); }
  }
};

// ── 한국 행정구역 (koreaRegions.js 데이터를 직접 내장 – 외부 모듈 의존 없음) ──
var AFFILIATE_KOREA_REGIONS = [
  { sido: '서울특별시', districts: ['강남구','강동구','강북구','강서구','관악구','광진구','구로구','금천구','노원구','도봉구','동대문구','동작구','마포구','서대문구','서초구','성동구','성북구','송파구','양천구','영등포구','용산구','은평구','종로구','중구','중랑구'] },
  { sido: '부산광역시', districts: ['강서구','금정구','기장군','남구','동구','동래구','부산진구','북구','사상구','사하구','서구','수영구','연제구','영도구','중구','해운대구'] },
  { sido: '대구광역시', districts: ['남구','달서구','달성군','동구','북구','서구','수성구','중구','군위군'] },
  { sido: '인천광역시', districts: ['강화군','계양구','남동구','동구','미추홀구','부평구','서구','연수구','옹진군','중구'] },
  { sido: '광주광역시', districts: ['광산구','남구','동구','북구','서구'] },
  { sido: '대전광역시', districts: ['대덕구','동구','서구','유성구','중구'] },
  { sido: '울산광역시', districts: ['남구','동구','북구','울주군','중구'] },
  { sido: '세종특별자치시', districts: [] },
  { sido: '경기도', districts: ['가평군','고양시','과천시','광명시','광주시','구리시','군포시','김포시','남양주시','동두천시','부천시','성남시','수원시','시흥시','안산시','안성시','안양시','양주시','양평군','여주시','연천군','오산시','용인시','의왕시','의정부시','이천시','파주시','평택시','포천시','하남시','화성시'] },
  { sido: '강원특별자치도', districts: ['강릉시','고성군','동해시','삼척시','속초시','양구군','양양군','영월군','원주시','인제군','정선군','철원군','춘천시','태백시','평창군','홍천군','화천군','횡성군'] },
  { sido: '충청북도', districts: ['괴산군','단양군','보은군','영동군','옥천군','음성군','제천시','증평군','진천군','청주시','충주시'] },
  { sido: '충청남도', districts: ['계룡시','공주시','금산군','논산시','당진시','보령시','부여군','서산시','서천군','아산시','예산군','천안시','청양군','태안군','홍성군'] },
  { sido: '전북특별자치도', districts: ['고창군','군산시','김제시','남원시','무주군','부안군','순창군','완주군','익산시','임실군','장수군','전주시','정읍시','진안군'] },
  { sido: '전라남도', districts: ['강진군','고흥군','곡성군','광양시','구례군','나주시','담양군','목포시','무안군','보성군','순천시','신안군','여수시','영광군','영암군','완도군','장성군','장흥군','진도군','함평군','해남군','화순군'] },
  { sido: '경상북도', districts: ['경산시','경주시','고령군','구미시','김천시','문경시','봉화군','상주시','성주군','안동시','영덕군','영양군','영주시','영천시','예천군','울릉군','울진군','의성군','청도군','청송군','칠곡군','포항시'] },
  { sido: '경상남도', districts: ['거제시','거창군','고성군','김해시','남해군','밀양시','사천시','산청군','양산시','의령군','진주시','창녕군','창원시','통영시','하동군','함안군','함양군','합천군'] },
  { sido: '제주특별자치도', districts: ['서귀포시','제주시'] }
];

function affiliateGetKoreaRegions() {
  // window에 데이터가 이미 있으면 우선 사용 (openRidingBoot가 먼저 로드된 경우)
  var fn = typeof window !== 'undefined' ? window.getKoreaRegionGroupsForUi : null;
  if (typeof fn === 'function') {
    try { var r = fn(); if (r && r.length) return r; } catch(e) {}
  }
  var g = typeof window !== 'undefined' ? window.KOREA_REGION_GROUPS : null;
  if (g && g.length) return g;
  return AFFILIATE_KOREA_REGIONS;
}

function affiliateGetDistricts(sido) {
  var fn = typeof window !== 'undefined' ? window.getDistrictsForSido : null;
  if (typeof fn === 'function') try { return fn(sido); } catch(e) {}
  var list = affiliateGetKoreaRegions();
  for (var i = 0; i < list.length; i++) {
    if (list[i].sido === sido) return list[i].districts || [];
  }
  return [];
}

// ── 스타버스트 배지 SVG 경로 생성 ─────────────────────────────
function affiliateStarburstPath(cx, cy, outerR, innerR, points) {
  var pts = [];
  for (var i = 0; i < points * 2; i++) {
    var angle = (i * Math.PI) / points - Math.PI / 2;
    var r = (i % 2 === 0) ? outerR : innerR;
    pts.push((cx + r * Math.cos(angle)).toFixed(2) + ',' + (cy + r * Math.sin(angle)).toFixed(2));
  }
  return 'M' + pts.join('L') + 'Z';
}

/**
 * 빨간 스타버스트(톱니 인장) 모양의 할인율 배지
 * 첨부 이미지와 동일한 디자인 — 흰색 "N%" / "OFF"
 */
function AffiliateDiscountBadge(props) {
  var discount = props.discount;
  var size     = props.size || 54;
  if (!discount && discount !== 0) return null;
  var d = parseInt(discount, 10);
  if (isNaN(d) || d <= 0) return null;

  /* 12-포인트 스타버스트 (outerR=49, innerR=39) */
  var path = affiliateStarburstPath(50, 50, 49, 39, 12);

  /* 폰트 크기를 배지 size에 맞춰 조정 */
  var fsPct  = Math.round(size * 0.27);  /* "N%"  */
  var fsOff  = Math.round(size * 0.19);  /* "OFF" */

  return (
    React.createElement('div', {
      style: {
        position: 'relative',
        width:    size + 'px',
        height:   size + 'px',
        flexShrink: 0,
        filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.25))'
      },
      'aria-label': d + '% 할인'
    },
      React.createElement('svg', {
        viewBox: '0 0 100 100',
        style: { position: 'absolute', inset: 0, width: '100%', height: '100%' }
      },
        React.createElement('path', { d: path, fill: '#dc2626' })
      ),
      React.createElement('div', {
        style: {
          position: 'absolute', inset: 0,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center',
          color: '#ffffff',
          fontWeight: '900',
          lineHeight: '1',
          letterSpacing: '-0.01em',
          textShadow: '0 1px 2px rgba(0,0,0,0.2)',
          userSelect: 'none',
          pointerEvents: 'none'
        }
      },
        React.createElement('span', { style: { fontSize: fsPct + 'px' } }, d + '%'),
        React.createElement('span', { style: { fontSize: fsOff + 'px', marginTop: '1px', letterSpacing: '0.06em' } }, 'OFF')
      )
    )
  );
}

// ══════════════════════════════════════════════════════════════
// 만족도 별 평가 서비스
// ══════════════════════════════════════════════════════════════
var affiliateRatingService = {
  _ratingRef: function(db, affiliateId, userId) {
    var fns = window._firebaseFirestoreFns || {};
    if (typeof fns.doc === 'function') return fns.doc(db, 'affiliates', affiliateId, 'ratings', userId);
    if (typeof firebase !== 'undefined' && firebase.firestore)
      return db.collection('affiliates').doc(affiliateId).collection('ratings').doc(userId);
    return null;
  },
  _affRef: function(db, affiliateId) {
    var fns = window._firebaseFirestoreFns || {};
    if (typeof fns.doc === 'function') return fns.doc(db, 'affiliates', affiliateId);
    if (typeof firebase !== 'undefined' && firebase.firestore)
      return db.collection('affiliates').doc(affiliateId);
    return null;
  },
  getUserRating: function(db, affiliateId, userId) {
    if (!db || !affiliateId || !userId) return Promise.resolve(null);
    try {
      var fns = window._firebaseFirestoreFns || {};
      var ref = this._ratingRef(db, affiliateId, userId);
      if (!ref) return Promise.resolve(null);
      var getFn = typeof fns.getDoc === 'function' ? fns.getDoc : null;
      if (getFn) return getFn(ref).then(function(d) { return d.exists() ? d.data() : null; }).catch(function() { return null; });
      return ref.get().then(function(d) { return d.exists ? d.data() : null; }).catch(function() { return null; });
    } catch(e) { return Promise.resolve(null); }
  },
  submitRating: function(db, affiliateId, userId, newScore) {
    if (!db || !affiliateId || !userId) return Promise.reject(new Error('필수 파라미터 없음'));
    var n = Number(newScore);
    if (n !== n || n < 1 || n > 5) return Promise.reject(new Error('점수는 1~5만 허용'));
    var self = this;
    var fns = window._firebaseFirestoreFns || {};
    var tsFn = typeof fns.serverTimestamp === 'function' ? fns.serverTimestamp : null;
    var now = tsFn ? tsFn() : new Date().toISOString();
    /* FieldValue.increment 지원 여부 확인 */
    var incFn = typeof fns.increment === 'function' ? fns.increment : null;
    if (!incFn && typeof firebase !== 'undefined' && firebase.firestore && firebase.firestore.FieldValue)
      incFn = firebase.firestore.FieldValue.increment;
    return self.getUserRating(db, affiliateId, userId).then(function(oldRating) {
      var isFirst = !oldRating;
      var oldScore = oldRating ? (Number(oldRating.score) || 0) : 0;
      var oldCounted = oldScore >= 2;
      var newCounted = n >= 2;
      var countDelta = (newCounted ? 1 : 0) - (oldCounted ? 1 : 0);
      var sumDelta = 0;
      if (oldCounted && newCounted) sumDelta = n - oldScore;
      else if (!oldCounted && newCounted) sumDelta = n;
      else if (oldCounted && !newCounted) sumDelta = -oldScore;
      var ratingRef = self._ratingRef(db, affiliateId, userId);
      var affRef    = self._affRef(db, affiliateId);
      if (!ratingRef || !affRef) return Promise.reject(new Error('ref 없음'));
      /* ratings/{userId} 문서 저장 */
      var ratingPayload = { score: n, updatedAt: now };
      if (isFirst) ratingPayload.createdAt = now;
      var setFn = typeof fns.setDoc === 'function' ? fns.setDoc : null;
      var updFn = typeof fns.updateDoc === 'function' ? fns.updateDoc : null;
      var ratingP = setFn
        ? setFn(ratingRef, ratingPayload, { merge: true })
        : ratingRef.set(ratingPayload, { merge: true });
      /* affiliates 집계: 2~5점만 평균·인원에 포함(1점·미채움 구간은 제외) */
      var aggP;
      if (sumDelta === 0 && countDelta === 0) {
        aggP = Promise.resolve();
      } else if (incFn) {
        var affUpd = { updatedAt: now };
        if (sumDelta !== 0) affUpd.ratingSum = incFn(sumDelta);
        if (countDelta !== 0) affUpd.ratingCount = incFn(countDelta);
        aggP = updFn ? updFn(affRef, affUpd) : affRef.update(affUpd);
      } else {
        var getDocFn = typeof fns.getDoc === 'function' ? fns.getDoc : null;
        var readP = getDocFn ? getDocFn(affRef) : affRef.get();
        aggP = readP.then(function(d) {
          var data = d.exists() ? d.data() : {};
          var newSum   = Math.max(0, (Number(data.ratingSum)   || 0) + sumDelta);
          var newCount = Math.max(0, (Number(data.ratingCount) || 0) + countDelta);
          var affUpd2 = { ratingSum: newSum, ratingCount: newCount, updatedAt: now };
          return updFn ? updFn(affRef, affUpd2) : affRef.update(affUpd2);
        });
      }
      return Promise.all([ratingP, aggP]);
    });
  },
  /**
   * 만족도 평가 삭제: ratings 문서 제거 + affiliates 집계에서 제외 (ratingSum·ratingCount 차감)
   */
  clearRating: function(db, affiliateId, userId) {
    if (!db || !affiliateId || !userId) return Promise.reject(new Error('필수 파라미터 없음'));
    var self = this;
    var fns = window._firebaseFirestoreFns || {};
    var tsFn = typeof fns.serverTimestamp === 'function' ? fns.serverTimestamp : null;
    var now = tsFn ? tsFn() : new Date().toISOString();
    var incFn = typeof fns.increment === 'function' ? fns.increment : null;
    if (!incFn && typeof firebase !== 'undefined' && firebase.firestore && firebase.firestore.FieldValue)
      incFn = firebase.firestore.FieldValue.increment;
    var ratingRef = self._ratingRef(db, affiliateId, userId);
    var affRef    = self._affRef(db, affiliateId);
    if (!ratingRef || !affRef) return Promise.reject(new Error('ref 없음'));
    return self.getUserRating(db, affiliateId, userId).then(function(oldRating) {
      var oldScore = oldRating ? (Number(oldRating.score) || 0) : 0;
      if (!oldScore) return Promise.resolve();
      var delFn = typeof fns.deleteDoc === 'function' ? fns.deleteDoc : null;
      var updFn = typeof fns.updateDoc === 'function' ? fns.updateDoc : null;
      var ratingP = delFn
        ? delFn(ratingRef)
        : ratingRef.delete();
      var wasCounted = oldScore >= 2;
      if (!wasCounted) return ratingP;
      var aggP;
      if (incFn) {
        var affUpd = {
          ratingSum: incFn(-oldScore),
          ratingCount: incFn(-1),
          updatedAt: now
        };
        aggP = updFn ? updFn(affRef, affUpd) : affRef.update(affUpd);
      } else {
        var getDocFn = typeof fns.getDoc === 'function' ? fns.getDoc : null;
        var readP = getDocFn ? getDocFn(affRef) : affRef.get();
        aggP = readP.then(function(d) {
          var data = d.exists() ? d.data() : {};
          var newSum   = Math.max(0, (Number(data.ratingSum)   || 0) - oldScore);
          var newCount = Math.max(0, (Number(data.ratingCount) || 0) - 1);
          var affUpd2 = { ratingSum: newSum, ratingCount: newCount, updatedAt: now };
          return updFn ? updFn(affRef, affUpd2) : affRef.update(affUpd2);
        });
      }
      return Promise.all([ratingP, aggP]);
    });
  }
};

// ── 별 아이콘 공통 경로 (20×20 viewBox) ──────────────────────
var AFFILIATE_STAR_PATH = 'M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z';

/** 평균 만족도(0~5) → 채움 색 (낮음: 차분한 슬레이트, 높음: 앰버) */
function affiliateRatingFillColorForAverage(avg) {
  var t = Math.min(5, Math.max(0, Number(avg) || 0)) / 5;
  var r1 = 148, g1 = 163, b1 = 184; /* #94a3b8 */
  var r2 = 245, g2 = 158, b2 = 11;  /* #f59e0b */
  var r = Math.round(r1 + (r2 - r1) * t);
  var g = Math.round(g1 + (g2 - g1) * t);
  var b = Math.round(b1 + (b2 - b1) * t);
  return 'rgb(' + r + ',' + g + ',' + b + ')';
}

/**
 * 목록용 평균 별 표시 (display only)
 * - ratingSum / ratingCount 평균으로 각 별당 0~1 채움 (예: 4.5 → 5번째 별 50%)
 * - clipPath로 좌→우 정확히 채움, 색은 평균 만족도 비율로 보간
 */
function AffiliateRatingDisplay(props) {
  var ratingSum   = Number(props.ratingSum)   || 0;
  var ratingCount = Number(props.ratingCount) || 0;
  var size        = props.size || 12;
  var affiliateKey = String(props.affiliateId || props.uniqueKey || 'x').replace(/[^a-zA-Z0-9_-]/g, '_');
  var avg = ratingCount > 0 ? Math.min(5, Math.max(0, ratingSum / ratingCount)) : 0;
  var avgFixed = Math.round(avg * 10) / 10;
  var fillRgb = affiliateRatingFillColorForAverage(avg);
  var emptyRgb = '#e2e8f0';

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '1px', verticalAlign: 'middle' }}>
      {[1, 2, 3, 4, 5].map(function(i) {
        var fillPortion = Math.min(1, Math.max(0, avg - (i - 1)));
        var clipW = Math.max(0, Math.min(20, fillPortion * 20));
        var clipId = 'aff-star-clip-' + affiliateKey + '-' + i;
        return (
          <svg key={i} viewBox="0 0 20 20" width={size} height={size} style={{ display: 'block', flexShrink: 0 }}>
            <defs>
              <clipPath id={clipId}>
                <rect x="0" y="0" width={clipW} height="20" />
              </clipPath>
            </defs>
            <path d={AFFILIATE_STAR_PATH} fill={emptyRgb} />
            {fillPortion > 0 ? (
              <path d={AFFILIATE_STAR_PATH} fill={fillRgb} clipPath={'url(#' + clipId + ')'} />
            ) : null}
          </svg>
        );
      })}
      <span style={{ fontSize: size + 'px', color: '#94a3b8', marginLeft: '2px', lineHeight: 1 }}>
        {avgFixed > 0 ? avgFixed.toFixed(1) : ''}
      </span>
    </span>
  );
}

/**
 * 상세화면용 만족도 별 평가 위젯 (interactive)
 * - 첫 평가 시: ratingCount +1, ratingSum + score
 * - 재평가 시: ratingCount 고정, ratingSum 차분 반영
 * - 현재와 같은 별을 다시 누르면 초기화(OFF): 집계·대상자에서 제외
 * - 채움은 2점부터 표시(1점·미평가는 첫 별 구간 OFF와 동일하게 전부 비활성 색)
 */
function AffiliateRatingWidget(props) {
  var firestore   = props.firestore;
  var affiliateId = props.affiliateId || '';
  var userId      = props.userId || '';

  var _myScore = useState(0); var myScore = _myScore[0]; var setMyScore = _myScore[1];
  var _hover   = useState(0); var hoverScore = _hover[0]; var setHover = _hover[1];
  var _loading = useState(true); var loading = _loading[0]; var setLoading = _loading[1];
  var _saving  = useState(false); var saving = _saving[0]; var setSaving = _saving[1];

  useEffect(function() {
    if (!firestore || !affiliateId || !userId) { setLoading(false); return; }
    setLoading(true);
    affiliateRatingService.getUserRating(firestore, affiliateId, userId)
      .then(function(data) {
        if (data && data.score != null) setMyScore(Number(data.score) || 0);
        setLoading(false);
      })
      .catch(function() { setLoading(false); });
  }, [firestore, affiliateId, userId]);

  function handleRate(score) {
    if (saving) return;
    if (score === myScore) {
      setSaving(true);
      affiliateRatingService.clearRating(firestore, affiliateId, userId)
        .then(function() {
          setMyScore(0);
          setHover(0);
          affiliateShowToast('만족도 평가가 초기화되었습니다.');
        })
        .catch(function() {
          affiliateShowToast('초기화에 실패했습니다. 다시 시도해 주세요.');
        })
        .finally(function() { setSaving(false); });
      return;
    }
    setSaving(true);
    affiliateRatingService.submitRating(firestore, affiliateId, userId, score)
      .then(function() {
        setMyScore(score);
        affiliateShowToast('만족도가 저장되었습니다.');
      })
      .catch(function() {
        affiliateShowToast('저장에 실패했습니다. 다시 시도해 주세요.');
      })
      .finally(function() { setSaving(false); });
  }

  /* 2점 미만(미평가·1점)은 첫 별 구간까지 OFF — hover는 1점도 미리보기 가능 */
  var displayScore = hoverScore || myScore;
  var fillScore = displayScore >= 2 ? displayScore : 0;
  var STAR_SIZE = 32;

  return (
    <div className="rounded-2xl border border-violet-100 bg-white px-4 py-4 shadow-sm">
      <p className="text-sm font-semibold text-slate-700 m-0 mb-1">
        ⭐ 만족도 평가
      </p>
      <p className="text-xs text-slate-400 m-0 mb-3">
        {myScore >= 2
          ? '현재 평가: ' + myScore + '점 · 같은 별을 다시 누르면 초기화됩니다'
          : myScore === 1
            ? '1점(낮음)으로 저장됨 · 같은 별을 다시 눌러 초기화하거나 2점 이상을 선택하세요'
            : '2~5번 별을 눌러 만족도를 평가해 주세요 (같은 별 재클릭 시 초기화)'}
      </p>
      {loading ? (
        <div className="flex justify-center py-2">
          <span className="inline-block h-5 w-5 rounded-full border-2 border-violet-200 border-t-violet-600 animate-spin" style={{ animationDuration: '0.7s' }} />
        </div>
      ) : (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', justifyContent: 'center' }}>
          {[1, 2, 3, 4, 5].map(function(i) {
            var filled = fillScore >= i;
            return (
              <button
                key={i}
                type="button"
                disabled={saving}
                onClick={function() { handleRate(i); }}
                onMouseEnter={function() { setHover(i); }}
                onMouseLeave={function() { setHover(0); }}
                style={{
                  background: 'none', border: 'none', padding: '2px',
                  cursor: saving ? 'default' : 'pointer',
                  color: filled ? '#f59e0b' : '#d1d5db',
                  transition: 'color 0.1s, transform 0.1s',
                  transform: (hoverScore === i && !saving) ? 'scale(1.15)' : 'scale(1)',
                  touchAction: 'manipulation',
                  WebkitTapHighlightColor: 'transparent'
                }}
                aria-label={i + '점 평가'}
              >
                <svg viewBox="0 0 20 20" width={STAR_SIZE} height={STAR_SIZE} style={{ display: 'block' }}>
                  <path d={AFFILIATE_STAR_PATH} fill="currentColor" />
                </svg>
              </button>
            );
          })}
        </div>
      )}
      {saving && (
        <p className="text-center text-xs text-violet-500 m-0 mt-2">저장 중…</p>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// 제휴사 목록 화면
// ══════════════════════════════════════════════════════════════
function AffiliateList(props) {
  var firestore   = props.firestore;
  var isAdmin     = props.isAdmin || false;
  var onOpenDetail = props.onOpenDetail || function(){};
  var onCreate    = props.onCreate || function(){};

  var _rows = useState([]);
  var rows = _rows[0]; var setRows = _rows[1];
  var _filter = useState('');
  var filterText = _filter[0]; var setFilter = _filter[1];
  var _loading = useState(true);
  var loading = _loading[0]; var setLoading = _loading[1];
  var _error = useState(null);
  var loadError = _error[0]; var setLoadError = _error[1];
  var _retryKey = useState(0);
  var retryKey = _retryKey[0]; var setRetryKey = _retryKey[1];
  var affiliateAuthRetryRef = useRef(0);
  var affiliateFirestoreRef = useRef(null);

  /* ── 할인 안내 접기/펼치기 ── */
  var _discountOpen = useState(false);
  var discountOpen = _discountOpen[0]; var setDiscountOpen = _discountOpen[1];

  /* ── 드래그 정렬 상태 ── */
  var _localRows = useState(null);   /* 드래그 중 임시 순서 */
  var localRows = _localRows[0]; var setLocalRows = _localRows[1];
  var _draggingId = useState(null);  /* 현재 드래그 중인 아이템 id */
  var draggingId = _draggingId[0]; var setDraggingId = _draggingId[1];
  var _dragOverId = useState(null);  /* 드롭 대상 id */
  var dragOverId = _dragOverId[0]; var setDragOverId = _dragOverId[1];
  var _saving = useState(false);     /* Firestore 순서 저장 중 */
  var saving = _saving[0]; var setSaving = _saving[1];
  var dragSrcRef = useRef(null);     /* 드래그 소스 id (ref – state 클로저 방지) */
  var touchRef   = useRef(null);     /* 터치 드래그 상태 */

  var listRef = useRef(null);
  var _showScrollTop = useState(false);
  var showScrollTop = _showScrollTop[0]; var setShowScrollTop = _showScrollTop[1];

  /* 검색 중이 아닌 관리자만 드래그 허용 */
  var canDrag = isAdmin && !filterText.trim();

  // Firestore 구독 – sortOrder 있으면 오름차순, 없으면 createdAt 내림차순 보조 정렬
  useEffect(function() {
    if (affiliateFirestoreRef.current !== firestore) {
      affiliateFirestoreRef.current = firestore;
      affiliateAuthRetryRef.current = 0;
    }
    if (!firestore) {
      /* firestore prop이 null이면 initAffiliateReact의 폴링이 재렌더를 트리거할 때까지 대기 */
      setLoading(true);
      setLoadError(null);
      return;
    }
    setLoading(true);
    setLoadError(null);
    var unsub = affiliateService.subscribe(firestore, function(list, err) {
      if (err) {
        /* 에러 코드별 사용자 메시지 */
        var msg = '제휴사 목록을 불러오지 못했습니다.';
        if (err.code === 'permission-denied') {
          var hasAuth = false;
          try {
            hasAuth = !!(
              (window.authV9 && window.authV9.currentUser) ||
              (window.auth && window.auth.currentUser)
            );
          } catch (_) {}
          /* 모바일·LOCAL persistence: currentUser는 있는데 ID 토큰이 아직 안 붙은 경우도 있음 → 갱신 후 재구독 */
          if (affiliateAuthRetryRef.current < 2) {
            affiliateAuthRetryRef.current++;
            var chainPd = Promise.resolve();
            try {
              if (window.authV9 && typeof window.authV9.authStateReady === 'function') {
                chainPd = window.authV9.authStateReady();
              }
            } catch (_e0) {}
            chainPd
              .then(function () {
                try {
                  var uPd = window.authV9 && window.authV9.currentUser;
                  if (uPd && typeof uPd.getIdToken === 'function') {
                    return uPd.getIdToken(true);
                  }
                } catch (_e1) {}
              })
              .then(function () {
                return new Promise(function (r) {
                  setTimeout(r, 400 + affiliateAuthRetryRef.current * 200);
                });
              })
              .then(function () {
                setRetryKey(function (k) {
                  return k + 1;
                });
              })
              .catch(function () {
                setRetryKey(function (k) {
                  return k + 1;
                });
              });
            return;
          }
          msg = hasAuth
            ? '제휴사 정보를 읽을 권한이 없습니다. 앱을 새로고침하거나 다시 로그인해 주세요.'
            : '로그인 세션이 준비되지 않았습니다. 잠시 후 다시 시도하거나 다시 로그인해 주세요.';
        } else if (err.code === 'unavailable')  msg = '네트워크 연결을 확인하고 다시 시도해 주세요.';
        setLoadError(new Error(msg));
        setLoading(false);
        return;
      }
      affiliateAuthRetryRef.current = 0;
      setLoadError(null);
      /* 클라이언트 정렬: sortOrder ASC → createdAt DESC */
      var sorted = list.slice().sort(function(a, b) {
        var ao = a.sortOrder != null ? a.sortOrder : 999999;
        var bo = b.sortOrder != null ? b.sortOrder : 999999;
        if (ao !== bo) return ao - bo;
        var at = a.createdAt ? String(a.createdAt) : '';
        var bt = b.createdAt ? String(b.createdAt) : '';
        return bt < at ? -1 : bt > at ? 1 : 0;
      });
      /* 일반 사용자: 화면 접속 시마다 Fisher-Yates 셔플로 순서 무작위 배치
         어드민은 드래그 정렬 관리를 위해 고정 순서 유지 */
      if (!isAdmin) {
        for (var i = sorted.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = sorted[i]; sorted[i] = sorted[j]; sorted[j] = tmp;
        }
      }
      setRows(sorted);
      setLocalRows(null); /* 외부 업데이트 시 로컬 순서 초기화 */
      setLoading(false);
    });
    return function() { if (typeof unsub === 'function') unsub(); };
  }, [firestore, retryKey]);

  // 스크롤 감지 (위로 가기 버튼)
  useEffect(function() {
    var el = listRef.current;
    if (!el) return;
    function onScroll() { setShowScrollTop(el.scrollTop > 200); }
    el.addEventListener('scroll', onScroll, { passive: true });
    return function() { el.removeEventListener('scroll', onScroll); };
  }, []);

  /* ── 드래그 헬퍼 ── */
  function doReorder(srcId, dstId) {
    if (!srcId || !dstId || srcId === dstId) return;
    var base = localRows || rows;
    var fromIdx = -1, toIdx = -1;
    for (var i = 0; i < base.length; i++) {
      if (base[i].id === srcId) fromIdx = i;
      if (base[i].id === dstId) toIdx   = i;
    }
    if (fromIdx === -1 || toIdx === -1) return;
    var next = base.slice();
    var item = next.splice(fromIdx, 1)[0];
    next.splice(toIdx, 0, item);
    setLocalRows(next);
    setDragOverId(dstId);
  }

  function doSaveOrder(overrideRows) {
    var toSave = overrideRows || localRows;
    if (!toSave) { dragSrcRef.current = null; setDraggingId(null); setDragOverId(null); return; }
    setSaving(true);
    var updates = toSave.map(function(row, idx) {
      return affiliateService.updateSortOrder(firestore, row.id, idx);
    });
    Promise.all(updates)
      .catch(function(e) { console.warn('[Affiliate] 순서 저장 실패:', e); })
      .finally(function() {
        setSaving(false);
        dragSrcRef.current = null;
        setDraggingId(null);
        setDragOverId(null);
        /* localRows는 구독 업데이트 시 초기화 */
      });
  }

  /* 터치 이동 핸들러 (전역 – li에 passive:false 필요) */
  useEffect(function() {
    if (!canDrag) return;
    function onTouchMove(e) {
      if (!touchRef.current) return;
      e.preventDefault(); /* 스크롤 방지 */
      var t = e.touches[0];
      var el = document.elementFromPoint(t.clientX, t.clientY);
      if (!el) return;
      var li = el.closest ? el.closest('[data-aff-drag-id]') : null;
      if (!li) return;
      var overId = li.getAttribute('data-aff-drag-id');
      if (overId && overId !== touchRef.current.id) {
        doReorder(touchRef.current.id, overId);
      }
    }
    function onTouchEnd() {
      if (!touchRef.current) return;
      touchRef.current = null;
      doSaveOrder();
    }
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend',  onTouchEnd,  { passive: true  });
    return function() {
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend',  onTouchEnd);
    };
  }, [canDrag, localRows, rows]);  /* eslint-disable-line */

  /* baseRows: 드래그 중에는 로컬 순서 사용 */
  var baseRows = localRows || rows;

  var filtered = useMemo(function() {
    var q = String(filterText || '').trim().toLowerCase();
    if (!q) return baseRows;
    return baseRows.filter(function(a) {
      if (String(a.name || '').toLowerCase().indexOf(q) >= 0) return true;
      if ((a.regions || []).join(' ').toLowerCase().indexOf(q) >= 0) return true;
      return false;
    });
  }, [baseRows, filterText]);

  return (
    <div
      className="relative w-full max-w-lg mx-auto text-left box-border"
      style={{
        paddingBottom: 'calc(4.5rem + (2 * var(--open-riding-glass-nav-inner-fixed-height, 58px)) + env(safe-area-inset-bottom, 0px))'
      }}
    >
      {/* 검색 */}
      <div className="w-full mb-3 box-border">
        <input
          type="search"
          enterKeyHint="search"
          className="open-riding-group-search-input w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm box-border"
          placeholder="상호명으로 검색"
          value={filterText}
          onChange={function(e){ setFilter(e.target.value); }}
        />
      </div>

      {/* 목록 */}
      {loading ? (
        <div className="open-riding-loading-wrap">
          <div className="open-riding-loading-spinner" />
          <p className="open-riding-loading-text">제휴사 목록 불러오는 중...</p>
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-center py-16 gap-3">
          <p className="text-center text-slate-400 text-sm">{loadError.message}</p>
          <button
            type="button"
            className="open-riding-action-btn px-5 py-2 rounded-xl bg-violet-600 text-white text-sm font-medium hover:bg-violet-700"
            onClick={function() {
              setLoadError(null);
              setLoading(true);
              setRetryKey(function(k) { return k + 1; });
            }}
          >
            다시 불러오기
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <p className="text-center text-slate-400 text-sm py-16">
          {filterText ? '검색 결과가 없습니다.' : '등록된 제휴사가 없습니다.'}
        </p>
      ) : (
        <>
        {/* 저장 중 인디케이터 */}
        {saving && (
          <div className="flex items-center gap-2 text-xs text-violet-600 mb-2 px-1">
            <span className="inline-block h-3 w-3 rounded-full border-2 border-violet-200 border-t-violet-600 animate-spin" style={{ animationDuration: '0.7s' }} />
            순서 저장 중…
          </div>
        )}
        {!filterText && (
          <div className="mb-2 px-2 py-2 rounded-xl" style={{ background: 'linear-gradient(90deg,#f6f4ff 0%,#f9f4ff 100%)', border: '1px solid #e2dafe' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <p className="text-xs font-bold" style={{ color: '#6d28d9', flex: 1 }}>🎁 할인 적용 방법</p>
              <button
                type="button"
                onClick={function() { setDiscountOpen(!discountOpen); }}
                style={{ background: 'none', border: 'none', color: '#7c3aed', fontSize: '16px', fontWeight: 'bold', lineHeight: 1, cursor: 'pointer', padding: '0 2px', flexShrink: 0 }}
              >{discountOpen ? '-' : '+'}</button>
            </div>
            {discountOpen && (
              <p className="mt-0.5 whitespace-nowrap" style={{ color: '#7c3aed', fontSize: 'clamp(9px, 2.8vw, 12px)' }}>적용 받을 '제휴사 배너'를 클릭하여 직원에게 제시</p>
            )}
          </div>
        )}

        <ul className="space-y-2">
          {filtered.map(function(aff) {
            var initial = affiliateInitials(aff.name);
            var regionLabel = (aff.regions || []).slice(0, 2).join(' · ') + ((aff.regions || []).length > 2 ? ' 외' : '');
            var status = affiliateActiveStatus(aff);
            var isClickable = (status === 'active' || status === 'always');
            var isDragging  = draggingId === aff.id;
            var isDragOver  = dragOverId  === aff.id && !isDragging;
            /* 비활성 상태 레이블 */
            var statusBadge = null;
            if (status === 'expired') {
              statusBadge = (
                <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-400 border border-slate-200">
                  기간 만료
                </span>
              );
            } else if (status === 'upcoming') {
              statusBadge = (
                <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-500 border border-amber-200">
                  준비 중
                </span>
              );
            }
            return (
              <li
                key={aff.id}
                data-aff-drag-id={aff.id}
                className="relative"
                onDragOver={canDrag ? function(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } : undefined}
                onDragEnter={canDrag ? function() { doReorder(dragSrcRef.current, aff.id); } : undefined}
                style={{
                  opacity:   isDragging ? 0.45 : 1,
                  transform: isDragging ? 'scale(0.97)' : 'none',
                  transition: 'opacity 0.15s, transform 0.15s'
                }}
              >
                {/* 드래그 핸들 (관리자 + 필터 없을 때만) — 핸들에서만 드래그 시작 */}
                {canDrag && (
                  <span
                    className="absolute left-0 top-0 bottom-0 w-8 flex items-center justify-center text-slate-300 cursor-grab active:cursor-grabbing select-none z-10"
                    style={{ touchAction: 'none' }}
                    draggable={true}
                    onDragStart={function(e) {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', aff.id);
                      dragSrcRef.current = aff.id;
                      setDraggingId(aff.id);
                      if (!localRows) setLocalRows(rows.slice());
                    }}
                    onDragEnd={function() { doSaveOrder(); }}
                    onTouchStart={function() {
                      touchRef.current = { id: aff.id };
                      dragSrcRef.current = aff.id;
                      setDraggingId(aff.id);
                      if (!localRows) setLocalRows(rows.slice());
                    }}
                    aria-hidden="true"
                  >
                    <svg width="14" height="18" viewBox="0 0 14 18" fill="currentColor">
                      <circle cx="4" cy="3"  r="1.6"/><circle cx="10" cy="3"  r="1.6"/>
                      <circle cx="4" cy="9"  r="1.6"/><circle cx="10" cy="9"  r="1.6"/>
                      <circle cx="4" cy="15" r="1.6"/><circle cx="10" cy="15" r="1.6"/>
                    </svg>
                  </span>
                )}
                {/* 드롭 대상 강조선 */}
                {isDragOver && (
                  <span className="pointer-events-none absolute inset-0 rounded-2xl ring-2 ring-violet-400 z-20" aria-hidden="true" />
                )}
                <button
                  type="button"
                  disabled={!isClickable && !isAdmin}
                  draggable={false}
                  className={[
                    'open-riding-action-btn open-riding-group-list-row-btn relative w-full flex items-center rounded-2xl border px-3 py-3 text-left shadow-sm transition box-border overflow-hidden',
                    canDrag ? 'pl-8 gap-3' : 'gap-3',
                    isClickable || isAdmin
                      ? 'bg-white border-slate-200 hover:bg-slate-50/90'
                      : 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                  ].join(' ')}
                  onClick={function(){
                    if (!isClickable && !isAdmin) return;
                    if (!affiliateShouldSkipStravaCheck() && !affiliateIsStravaConnected() && !isAdmin) {
                      if (typeof window.showAffiliateConnectAlert === 'function') {
                        window.showAffiliateConnectAlert();
                      }
                      return;
                    }
                    onOpenDetail(aff.id);
                  }}
                  aria-disabled={!isClickable && !isAdmin}
                >
                  {/* STELVIO 워터마크 */}
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      pointerEvents: 'none',
                      zIndex: 0,
                      opacity: 0.10,
                    }}
                  >
                    <img
                      src="assets/img/stelvio.svg"
                      alt=""
                      style={{ width: '72px', height: '72px', objectFit: 'contain' }}
                    />
                  </span>
                  {/* 아바타 – 상세화면과 동일: object-contain으로 이미지 전체 표시 */}
                  <span className="relative shrink-0" style={{ zIndex: 1 }}>
                    <span className={[
                      'relative inline-block h-14 w-14 rounded-full ring-2 overflow-hidden bg-white',
                      isClickable || isAdmin
                        ? 'ring-violet-200'
                        : 'ring-slate-200'
                    ].join(' ')}>
                      {aff.photoUrl
                        ? <img src={aff.photoUrl} alt=""
                            decoding="async" loading="lazy"
                            style={{
                              display: 'block',
                              width: '100%',
                              height: '100%',
                              objectFit: 'contain',
                              objectPosition: 'center',
                              filter: (!isClickable && !isAdmin) ? 'grayscale(1)' : 'none'
                            }} />
                        : <span className={[
                            'absolute inset-0 flex items-center justify-center text-lg font-bold',
                            isClickable || isAdmin ? 'text-violet-700' : 'text-slate-400'
                          ].join(' ')}>{initial}</span>
                      }
                    </span>
                  </span>
                  {/* 텍스트 */}
                  <span className="min-w-0 flex-1" style={{ position: 'relative', zIndex: 1 }}>
                    <span className={['block font-semibold truncate text-[15px]', isClickable || isAdmin ? 'text-slate-900' : 'text-slate-400'].join(' ')}>
                      {aff.name || '(이름 없음)'}
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5 truncate">
                      {regionLabel || '지역 미설정'}
                    </span>
                    {/* 만족도 평균 (grade=1 관리자 전용) */}
                    {isAdmin && (aff.ratingCount > 0) ? (
                      <span style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '3px' }}>
                        <AffiliateRatingDisplay
                          affiliateId={aff.id}
                          ratingSum={aff.ratingSum}
                          ratingCount={aff.ratingCount}
                          size={12}
                        />
                        <span style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1 }}>
                          ({aff.ratingCount}명)
                        </span>
                      </span>
                    ) : null}
                  </span>
                  {/* 상태 배지 (만료/준비중) */}
                  {statusBadge}
                </button>

                {/* 할인율 배지 – 카드 우측 상단에 절대 위치 */}
                {aff.discount && parseInt(aff.discount, 10) > 0 ? (
                  <div style={{
                    position: 'absolute',
                    top: '-6px',
                    right: '6px',
                    zIndex: 10,
                    pointerEvents: 'none'
                  }}>
                    <AffiliateDiscountBadge discount={aff.discount} size={52} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>

        </>
      )}

      {/* 등록(+) 버튼은 상단 헤더 제목 우측(AffiliateApp)으로 이동 (2026-10) */}

      {/* 스크롤 위로 버튼 */}
      {showScrollTop && (
        <button
          type="button"
          className="affiliate-scroll-top-btn fixed z-[100099] flex items-center justify-center rounded-full shadow-lg bg-white border border-slate-200 text-slate-600"
          aria-label="위로"
          onClick={function(){
            var el = document.getElementById('affiliate-react-root');
            if (el) el.scrollTo({ top: 0, behavior: 'smooth' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        >
          ↑
        </button>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// 제휴사 등록 / 수정 폼
// ══════════════════════════════════════════════════════════════
function AffiliateForm(props) {
  var firestore  = props.firestore;
  var storage    = props.storage;
  var userId     = props.userId || '';
  var editId     = props.editId || '';
  var onCancel   = props.onCancel || function(){};
  var onSaved    = props.onSaved  || function(){};
  var isEdit     = !!editId;

  var _name = useState('');       var name = _name[0]; var setName = _name[1];
  var _regions = useState([]);    var regions = _regions[0]; var setRegions = _regions[1];
  var _sido = useState('');       var sidoPick = _sido[0]; var setSido = _sido[1];
  var _dist = useState('');       var distPick = _dist[0]; var setDist = _dist[1];
  var _intro = useState('');      var intro = _intro[0]; var setIntro = _intro[1];
  var _pStart = useState('');     var periodStart = _pStart[0]; var setPStart = _pStart[1];
  var _pEnd = useState('');       var periodEnd = _pEnd[0]; var setPEnd = _pEnd[1];
  var _discount = useState('');   var discount = _discount[0]; var setDiscount = _discount[1];
  var _address = useState('');    var address = _address[0]; var setAddress = _address[1];
  var _phone = useState('');      var phone = _phone[0]; var setPhone = _phone[1];
  var _photoUrl = useState('');   var photoUrl = _photoUrl[0]; var setPhotoUrl = _photoUrl[1];
  var _photoFile = useState(null);var photoFile = _photoFile[0]; var setPhotoFile = _photoFile[1];
  var _photoPreview = useState('');var photoPreview = _photoPreview[0]; var setPhotoPreview = _photoPreview[1];
  var _promoUrl = useState('');   var promoUrl = _promoUrl[0]; var setPromoUrl = _promoUrl[1];
  var _promoFile = useState(null);var promoFile = _promoFile[0]; var setPromoFile = _promoFile[1];
  var _promoPreview = useState('');var promoPreview = _promoPreview[0]; var setPromoPreview = _promoPreview[1];
  var _busy = useState(false);    var busy = _busy[0]; var setBusy = _busy[1];
  var _loaded = useState(!isEdit);var loaded = _loaded[0]; var setLoaded = _loaded[1];

  var koreaList = affiliateGetKoreaRegions();

  var districtsForSido = useMemo(function() {
    return affiliateGetDistricts(sidoPick);
  }, [sidoPick]);

  // 사진 미리보기
  useEffect(function() {
    if (!photoFile) { setPhotoPreview(''); return; }
    var u = URL.createObjectURL(photoFile);
    setPhotoPreview(u);
    return function() { URL.revokeObjectURL(u); };
  }, [photoFile]);

  // 홍보 이미지 미리보기
  useEffect(function() {
    if (!promoFile) { setPromoPreview(''); return; }
    var u = URL.createObjectURL(promoFile);
    setPromoPreview(u);
    return function() { URL.revokeObjectURL(u); };
  }, [promoFile]);

  // 수정 모드: 기존 데이터 로드
  useEffect(function() {
    if (!isEdit || !firestore || !editId) { setLoaded(true); return; }
    setLoaded(false);
    var cancelled = false;
    affiliateService.fetchById(firestore, editId)
      .then(function(doc) {
        if (cancelled || !doc) return;
        setName(doc.name || '');
        setRegions(Array.isArray(doc.regions) ? doc.regions : []);
        setIntro(doc.intro || '');
        setPStart(doc.periodStart || '');
        setPEnd(doc.periodEnd || '');
        setAddress(doc.address || '');
        setPhone(doc.phone || '');
        setPhotoUrl(doc.photoUrl || '');
        setPromoUrl(doc.promoImageUrl || '');
        setDiscount(doc.discount != null ? String(doc.discount) : '');
      })
      .catch(function(){})
      .finally(function(){ if (!cancelled) setLoaded(true); });
    return function(){ cancelled = true; };
  }, [firestore, editId, isEdit]);

  function addRegion() {
    if (!sidoPick) { affiliateShowToast('시·도를 먼저 선택해주세요.'); return; }
    var districts = affiliateGetDistricts(sidoPick);
    var label;
    if (districts.length === 0) {
      // 세종특별자치시 등 구·군 없는 시·도
      label = sidoPick;
    } else {
      if (!distPick) { affiliateShowToast('구·군을 선택해주세요.'); return; }
      label = sidoPick + ' ' + distPick;
    }
    if (regions.indexOf(label) >= 0) { setSido(''); setDist(''); return; }
    setRegions(regions.concat([label]));
    setSido(''); setDist('');
  }
  function removeRegion(r) { setRegions(regions.filter(function(x){ return x !== r; })); }

  function buildPayload(urlOverride, promoUrlOverride) {
    var url = urlOverride != null ? urlOverride : photoUrl;
    var pUrl = promoUrlOverride != null ? promoUrlOverride : promoUrl;
    var discountNum = parseInt(discount, 10);
    return {
      name: name.trim(),
      regions: regions,
      intro: intro.trim(),
      periodStart: periodStart,
      periodEnd: periodEnd,
      discount: (!isNaN(discountNum) && discountNum > 0) ? discountNum : null,
      address: address.trim(),
      phone: phone.trim(),
      photoUrl: url || '',
      promoImageUrl: pUrl || ''
    };
  }

  function validate() {
    if (!name.trim()) { affiliateShowToast('제휴사명을 입력해주세요.'); return false; }
    if (name.trim().length > 24) { affiliateShowToast('제휴사명은 24자 이내여야 합니다.'); return false; }
    if (!firestore) { affiliateShowToast('데이터베이스에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.'); return false; }
    return true;
  }

  function doSave(isEditMode) {
    if (!validate()) return;
    setBusy(true);

    /* 이미지 업로드 실패 시 URL을 빈 문자열로 처리하여 텍스트 데이터는 저장되도록 */
    function safeUploadPhoto(st, id, file) {
      if (!st || !file) return Promise.resolve(photoUrl || '');
      return affiliateService.uploadPhoto(st, id, file).catch(function(e){
        console.warn('[Affiliate] 대표 사진 업로드 실패:', e);
        return photoUrl || '';
      });
    }
    function safeUploadPromo(st, id, file) {
      if (!st || !file) return Promise.resolve(promoUrl || '');
      return affiliateService.uploadPromoImage(st, id, file).catch(function(e){
        console.warn('[Affiliate] 홍보 이미지 업로드 실패:', e);
        return promoUrl || '';
      });
    }

    var savePromise;
    if (isEditMode) {
      var id = editId;
      savePromise = safeUploadPhoto(storage, id, photoFile)
        .then(function(resolvedPhotoUrl){
          return safeUploadPromo(storage, id, promoFile)
            .then(function(resolvedPromoUrl){
              return affiliateService.update(firestore, id, buildPayload(resolvedPhotoUrl, resolvedPromoUrl));
            });
        })
        .then(function(){ onSaved(id); });
    } else {
      /* 1) 텍스트 데이터 먼저 저장 → 2) 이미지 업로드 후 URL 업데이트 */
      savePromise = affiliateService.create(firestore, userId, buildPayload('', ''))
        .then(function(newId){
          if (!newId) { onSaved(''); return; }
          return safeUploadPhoto(storage, newId, photoFile)
            .then(function(resolvedPhotoUrl){
              return safeUploadPromo(storage, newId, promoFile)
                .then(function(resolvedPromoUrl){
                  /* 이미지 URL이 하나라도 있으면 업데이트 */
                  if (resolvedPhotoUrl || resolvedPromoUrl) {
                    return affiliateService.update(firestore, newId, buildPayload(resolvedPhotoUrl, resolvedPromoUrl))
                      .catch(function(e){ console.warn('[Affiliate] URL 업데이트 실패:', e); });
                  }
                })
                .then(function(){ onSaved(newId); });
            });
        });
    }
    savePromise.catch(function(e){
      console.error('[Affiliate] 저장 오류:', e);
      affiliateShowToast(e && e.message ? e.message : '저장에 실패했습니다. 다시 시도해주세요.');
    }).finally(function(){ setBusy(false); });
  }

  if (!loaded) {
    return (
      <div className="flex justify-center py-16">
        <span className="inline-block h-10 w-10 rounded-full border-[3px] border-violet-200 border-t-violet-600 animate-spin" style={{ animationDuration: '0.85s' }} role="status" aria-label="불러오는 중" />
      </div>
    );
  }

  return (
    <div
      className="open-riding-create-form-root w-full max-w-lg mx-auto space-y-4 text-sm text-slate-700 px-1"
      style={{
        /* 하단 고정 버튼 바(~70px) + 네비바 위치(16+safe+navH+10) + 여유 20px */
        paddingBottom: 'calc(70px + 16px + var(--open-riding-glass-nav-inner-fixed-height, 58px) + 10px + env(safe-area-inset-bottom, 0px) + 20px)'
      }}
    >

      {/* 제휴사명 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">제휴사명 (최대 24자)</label>
        <input type="text" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
          maxLength={24} value={name}
          onChange={function(e){ setName(e.target.value); }}
          placeholder="상호명을 입력하세요" />
      </div>

      {/* 활동 지역 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">활동 지역</label>
        <div className="flex gap-1 flex-wrap items-center">
          <select className="flex-1 min-w-[110px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
            aria-label="시·도" value={sidoPick}
            onChange={function(e){ setSido(e.target.value); setDist(''); }}>
            <option value="">시·도</option>
            {koreaList.map(function(g){ return <option key={g.sido} value={g.sido}>{g.sido}</option>; })}
          </select>
          <select className="flex-1 min-w-[110px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
            aria-label="구·군" value={distPick}
            disabled={!sidoPick || !districtsForSido.length}
            onChange={function(e){ setDist(e.target.value); }}>
            <option value="">{!sidoPick ? '시·도 먼저' : !districtsForSido.length ? '해당 없음' : '구·군'}</option>
            {districtsForSido.map(function(d){ return <option key={d} value={d}>{d}</option>; })}
          </select>
          <button type="button"
            className="rounded-lg bg-violet-600 text-white px-3 py-1 text-sm shrink-0 hover:bg-violet-700"
            onClick={addRegion}>추가</button>
        </div>
        <ul className="mt-2 flex flex-wrap gap-1">
          {regions.map(function(r){
            return (
              <li key={r}>
                <button type="button"
                  className="text-xs bg-white border border-slate-200 rounded-full px-2 py-0.5 hover:border-red-300"
                  onClick={function(){ removeRegion(r); }}>
                  {r} ×
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* 제휴사 사진 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">
          제휴사 사진
          <span className="ml-2 text-slate-400 font-normal">권장: 400 × 400px · 자동 압축 적용</span>
        </label>
        <div className="flex items-center gap-3 flex-wrap">
          {/* 원형 아바타 미리보기 – overflow-hidden + block img로 꽉 채움 */}
          <span className="relative inline-block h-20 w-20 rounded-full ring-2 ring-violet-200 overflow-hidden bg-white shrink-0">
            {photoFile && photoPreview
              ? <img src={photoPreview} alt=""
                  style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center' }} />
              : photoUrl
                ? <img src={photoUrl} alt="" decoding="async"
                    style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center' }} />
                : <span className="absolute inset-0 flex items-center justify-center text-xs text-slate-400">없음</span>
            }
          </span>
          <input type="file" accept="image/*" className="text-xs max-w-[12rem]"
            onChange={function(e){
              var f = e.target.files && e.target.files[0];
              if (!f) { setPhotoFile(null); return; }
              /* 아바타: 긴 변 800px / JPEG 0.85 압축 */
              compressImageFile(f, 800, 0.85).then(function(compressed) {
                setPhotoFile(compressed);
              });
            }} />
        </div>
      </div>

      {/* 제휴 소개 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">제휴 소개 (최대 500자)</label>
        <textarea className="w-full min-h-[120px] rounded-xl border border-slate-200 px-3 py-2 text-sm resize-y"
          maxLength={500} value={intro}
          onChange={function(e){ setIntro(e.target.value); }}
          placeholder="제휴 혜택 및 소개를 입력하세요" />
        <span className="text-xs text-slate-400">{intro.length}/500</span>
      </div>

      {/* 홍보 이미지 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">
          홍보 이미지
          <span className="ml-2 text-slate-400 font-normal">권장: 750 × 422px (16:9) · 1MB 이하</span>
        </label>
        <div className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
          {/* 이미지 미리보기 영역 */}
          {(promoFile && promoPreview) ? (
            <div className="relative w-full" style={{ aspectRatio: '16/9' }}>
              <img src={promoPreview} alt="홍보 이미지 미리보기"
                className="w-full h-full object-cover" />
              <button
                type="button"
                className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/50 text-white text-sm flex items-center justify-center hover:bg-black/70"
                aria-label="이미지 제거"
                onClick={function(){ setPromoFile(null); setPromoPreview(''); }}>
                ×
              </button>
            </div>
          ) : promoUrl ? (
            <div className="relative w-full" style={{ aspectRatio: '16/9' }}>
              <img src={promoUrl} alt="홍보 이미지"
                className="w-full h-full object-cover" decoding="async" />
              <button
                type="button"
                className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/50 text-white text-sm flex items-center justify-center hover:bg-black/70"
                aria-label="이미지 제거"
                onClick={function(){ setPromoUrl(''); }}>
                ×
              </button>
            </div>
          ) : (
            <label className="flex flex-col items-center justify-center gap-2 py-8 cursor-pointer hover:bg-slate-100 transition-colors">
              <span className="text-3xl text-slate-300">🖼️</span>
              <span className="text-xs text-slate-400">클릭하여 홍보 이미지 선택</span>
              <span className="text-xs text-slate-300">JPG · PNG · WEBP</span>
              <input type="file" accept="image/*" className="hidden"
                onChange={function(e){
                  var f = e.target.files && e.target.files[0];
                  e.target.value = '';
                  if (!f) return;
                  /* 홍보 이미지: 긴 변 1200px / JPEG 0.85 압축 */
                  compressImageFile(f, 1200, 0.85).then(function(compressed) {
                    setPromoFile(compressed);
                  });
                }} />
            </label>
          )}
        </div>
        {/* 이미지가 있을 때 교체 버튼 */}
        {(promoFile || promoUrl) && (
          <label className="mt-2 inline-flex items-center gap-1 text-xs text-violet-600 cursor-pointer hover:text-violet-800">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            이미지 교체
            <input type="file" accept="image/*" className="hidden"
              onChange={function(e){ var f = e.target.files && e.target.files[0]; if(f) setPromoFile(f); e.target.value=''; }} />
          </label>
        )}
      </div>

      {/* 제휴 기간 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">제휴 기간</label>
        <div className="flex gap-2 items-center flex-wrap">
          <input type="date" className="rounded-xl border border-slate-200 px-3 py-2 text-sm flex-1 min-w-[140px]"
            value={periodStart} onChange={function(e){ setPStart(e.target.value); }} />
          <span className="text-slate-400 text-sm">~</span>
          <input type="date" className="rounded-xl border border-slate-200 px-3 py-2 text-sm flex-1 min-w-[140px]"
            value={periodEnd} onChange={function(e){ setPEnd(e.target.value); }} />
        </div>
      </div>

      {/* 할인율 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">할인율 적용</label>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min="0" max="100" step="1"
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm w-28 text-center"
            placeholder="숫자 입력"
            value={discount}
            onChange={function(e){
              var v = e.target.value.replace(/[^0-9]/g, '');
              if (v === '' || (parseInt(v, 10) >= 0 && parseInt(v, 10) <= 100)) setDiscount(v);
            }}
          />
          <span className="text-sm text-slate-600 font-semibold">%</span>
          {/* 미리보기 배지 */}
          {discount && parseInt(discount, 10) > 0 ? (
            <div className="ml-2">
              <AffiliateDiscountBadge discount={discount} size={48} />
            </div>
          ) : null}
        </div>
        <p className="text-xs text-slate-400 mt-1">0 ~ 100 사이의 숫자를 입력하세요. 비워두면 배지가 표시되지 않습니다.</p>
      </div>

      {/* 주소 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">주소</label>
        <input type="text" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
          value={address} onChange={function(e){ setAddress(e.target.value); }}
          placeholder="주소를 입력하세요" />
      </div>

      {/* 전화번호 */}
      <div>
        <label className="text-xs text-slate-500 block mb-1">전화번호</label>
        <input type="tel" className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
          value={phone} onChange={function(e){ setPhone(e.target.value); }}
          placeholder="전화번호를 입력하세요" />
      </div>

      {/* 하단 고정 버튼 – CSS로 네비바 위에 위치 고정 */}
      <div className="open-riding-bottom-actions open-riding-group-form-footer">
        <div className="w-[94%] mx-auto flex gap-2">
          <button type="button"
            className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl border border-slate-300 bg-white text-slate-800 font-medium disabled:opacity-50"
            disabled={busy} onClick={onCancel}>취소</button>
          <button type="button"
            className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl bg-violet-600 text-white font-medium hover:bg-violet-700 disabled:opacity-50"
            disabled={busy} onClick={function(){ doSave(isEdit); }}>
            {busy ? '처리 중…' : isEdit ? '수정' : '제휴사 등록'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// 제휴 상세 화면
// ══════════════════════════════════════════════════════════════
function AffiliateDetail(props) {
  var firestore   = props.firestore;
  var affiliateId = props.affiliateId || '';
  var isAdmin     = props.isAdmin || false;
  var userId      = props.userId || '';
  var onBack      = props.onBack  || function(){};
  var onEdit      = props.onEdit  || function(){};

  var _aff = useState(null);   var aff = _aff[0]; var setAff = _aff[1];
  var _loading = useState(true);var loading = _loading[0]; var setLoading = _loading[1];
  var _busy = useState(false);  var busy = _busy[0]; var setBusy = _busy[1];

  useEffect(function(){
    if (!firestore || !affiliateId) { setLoading(false); return; }
    setLoading(true);
    affiliateService.fetchById(firestore, affiliateId)
      .then(function(doc){ setAff(doc); })
      .catch(function(){ setAff(null); })
      .finally(function(){ setLoading(false); });
  }, [firestore, affiliateId]);

  function handleDelete() {
    if (!window.confirm('이 제휴사를 삭제하시겠습니까?')) return;
    setBusy(true);
    affiliateService.remove(firestore, affiliateId)
      .then(function(){ affiliateShowToast('삭제되었습니다.'); onBack(); })
      .catch(function(e){ affiliateShowToast(e && e.message ? e.message : '삭제 실패'); })
      .finally(function(){ setBusy(false); });
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <span className="inline-block h-10 w-10 rounded-full border-[3px] border-violet-200 border-t-violet-600 animate-spin" style={{ animationDuration: '0.85s' }} />
      </div>
    );
  }

  if (!aff) {
    return (
      <div className="text-center py-16 text-slate-400 text-sm">
        <p>제휴사를 찾을 수 없습니다.</p>
        <button type="button" className="mt-4 text-violet-600 underline" onClick={onBack}>목록으로</button>
      </div>
    );
  }

  var regionLabel = (aff.regions || []).join(' · ');
  var periodLabel = affiliateFormatPeriod(aff.periodStart, aff.periodEnd);
  var initial = affiliateInitials(aff.name);
  var isOwner = isAdmin || (userId && String(aff.createdBy) === String(userId));

  return (
    <div
      className="w-full max-w-lg mx-auto space-y-4 text-left"
      style={{
        paddingBottom: 'calc(var(--open-riding-glass-nav-inner-fixed-height, 58px) + env(safe-area-inset-bottom, 0px) + 32px)'
      }}
    >

      {/* ── 상단 히어로 카드: 그룹 상세와 동일 구조 ── */}
      <div className="rounded-2xl border border-slate-200 shadow-sm overflow-hidden relative isolate bg-white">
        {/* 배경 이미지 + 그라데이션 오버레이 (사진 있을 때) */}
        {aff.photoUrl ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center bg-no-repeat opacity-50"
              style={{ backgroundImage: 'url(' + JSON.stringify(String(aff.photoUrl)) + ')' }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-white/75 via-white/86 to-white/95"
            />
          </>
        ) : null}

        <div className="relative z-[1] p-4">
          <div className="flex items-start gap-3">
            {/* 아바타 – object-contain으로 이미지 전체 표시 */}
            <span className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full ring-2 ring-violet-200 overflow-hidden bg-white">
              {aff.photoUrl
                ? <img src={String(aff.photoUrl)} alt="" decoding="async"
                    style={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', objectPosition: 'center' }} />
                : <span className="text-xl font-bold text-violet-700">{initial}</span>
              }
            </span>

            <div className="min-w-0 flex-1">
              <h2 className="m-0 truncate font-extrabold text-slate-900"
                style={{ fontSize: 'clamp(1.1rem, 4.5vw, 1.35rem)', lineHeight: '1.25' }}>
                {aff.name || ''}
              </h2>
              <p className="text-xs text-slate-500 m-0 mt-1">{regionLabel || '지역 미설정'}</p>
              {/* 기간 – 관리자만 표시 */}
              {isOwner && periodLabel ? (
                <p className="text-xs text-amber-600 m-0 mt-0.5">📅 {periodLabel}</p>
              ) : null}
            </div>

            {/* 관리자 수정/삭제 버튼 */}
            {isOwner && (
              <div className="flex flex-col gap-1 shrink-0">
                <button type="button"
                  className="text-xs px-3 py-1 rounded-lg bg-violet-50 text-violet-700 border border-violet-200 hover:bg-violet-100"
                  onClick={function(){ onEdit(affiliateId); }}>수정</button>
                <button type="button"
                  className="text-xs px-3 py-1 rounded-lg bg-red-50 text-red-600 border border-red-200 hover:bg-red-100"
                  disabled={busy} onClick={handleDelete}>삭제</button>
              </div>
            )}
          </div>

          {/* 제휴 소개 – 그룹 상세처럼 히어로 카드 내부에 배치 */}
          {aff.intro ? (
            <p className="text-sm text-slate-700 mt-3 whitespace-pre-wrap m-0 leading-relaxed">
              {affiliateRenderTextWithLinks(aff.intro)}
            </p>
          ) : (
            <p className="text-sm text-slate-400 mt-3 m-0">등록된 소개가 없습니다.</p>
          )}
        </div>
      </div>

      {/* 홍보 이미지 */}
      {aff.promoImageUrl ? (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <img
            src={aff.promoImageUrl}
            alt="홍보 이미지"
            className="w-full object-cover"
            style={{ aspectRatio: '16/9' }}
            decoding="async"
            loading="lazy"
          />
        </div>
      ) : null}

      {/* 주소 / 전화번호 */}
      {(aff.address || aff.phone) ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm space-y-2">
          {aff.address ? (
            <div className="flex gap-2 text-sm text-slate-700 items-start">
              <span className="shrink-0 text-slate-400">📍</span>
              <span>{aff.address}</span>
            </div>
          ) : null}
          {aff.phone ? (
            <div className="flex gap-2 text-sm items-center">
              <span className="shrink-0 text-slate-400">📞</span>
              <a href={'tel:' + aff.phone} className="text-violet-600 hover:underline">{aff.phone}</a>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 만족도 평가 위젯 – 로그인한 사용자 전체 표시 */}
      {userId ? (
        <AffiliateRatingWidget
          firestore={firestore}
          affiliateId={affiliateId}
          userId={userId}
        />
      ) : null}

    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// 메인 앱 (라우터)
// ══════════════════════════════════════════════════════════════
function AffiliateApp(props) {
  /* 2026-12-07 Firestore 내부 오류 복구(stelvioRecoverFirestoreV9)로 옛 인스턴스가 terminate 되면
     옛 db 로 저장할 때 'The client has already been terminated' — 항상 최신 window.firestoreV9 를 쓰고 복구 이벤트로 교체 */
  var _fs = useState(function () { return window.firestoreV9 || props.firestore; });
  var firestore = _fs[0]; var setFirestore = _fs[1];
  useEffect(function () {
    var onRecovered = function () { if (window.firestoreV9) setFirestore(window.firestoreV9); };
    window.addEventListener('stelvio-firestoreV9-recovered', onRecovered);
    if (window.firestoreV9 && window.firestoreV9 !== firestore) setFirestore(window.firestoreV9);
    return function () { window.removeEventListener('stelvio-firestoreV9-recovered', onRecovered); };
  }, []);
  useEffect(function () { // 화면을 다시 열 때 새로 넘겨받은 db 반영
    var next = window.firestoreV9 || props.firestore;
    if (next && next !== firestore) setFirestore(next);
  }, [props.firestore]);
  var storage   = props.storage;
  var userId    = props.userId || '';

  var isAdmin = affiliateIsAdminGrade();

  /* 커뮤니티 제휴할인 목록에서 제휴사를 눌러 들어온 경우: 목록을 건너뛰고 바로 할인 내용(Strava 확인은 목록 클릭과 동일) */
  var _direct = useState(function () {
    var id = window.__affiliateOpenDetailId; window.__affiliateOpenDetailId = null;
    if (!id) return null;
    if (!affiliateShouldSkipStravaCheck() && !affiliateIsStravaConnected() && !affiliateIsAdminGrade()) {
      setTimeout(function () { if (typeof window.showAffiliateConnectAlert === 'function') window.showAffiliateConnectAlert(); }, 300);
      return null;
    }
    window.__affiliateDirectDetail = true;
    return id;
  });
  var directId = _direct[0];
  var _view = useState(directId ? 'detail' : 'list');
  var view = _view[0]; var setView = _view[1];
  var _detailId = useState(directId);
  var detailId = _detailId[0]; var setDetailId = _detailId[1];
  var _editId = useState(null);
  var editId = _editId[0]; var setEditId = _editId[1];

  /* 이미 마운트돼 있을 때(화면은 숨겨질 뿐 언마운트되지 않음) 커뮤니티가 보내는 이동 요청 처리 */
  useEffect(function () {
    function onNav(e) {
      var id = e && e.detail && e.detail.id;
      window.__affiliateOpenDetailId = null;
      setEditId(null);
      if (id && (affiliateShouldSkipStravaCheck() || affiliateIsStravaConnected() || affiliateIsAdminGrade())) {
        window.__affiliateDirectDetail = true; setDetailId(id); setView('detail');
      } else {
        window.__affiliateDirectDetail = false; setDetailId(null); setView('list');
        if (id && typeof window.showAffiliateConnectAlert === 'function') window.showAffiliateConnectAlert();
      }
    }
    window.addEventListener('stelvio-affiliate-nav', onNav);
    return function () { window.removeEventListener('stelvio-affiliate-nav', onNav); };
  }, []);

  var headerTitle = view === 'create' ? '제휴사 등록'
    : view === 'edit' ? '제휴사 수정'
    : view === 'detail' ? '제휴사 할인 내용'
    : '제휴사';

  function goBack() {
    if (view === 'detail') {
      // 커뮤니티에서 바로 들어온 상세는 뒤로가기 = 커뮤니티, 제휴사 목록에서 들어온 상세는 목록으로
      if (window.__affiliateDirectDetail && window.__affiliateFromHub && typeof window.openCommunityHub === 'function') { window.openCommunityHub(); return; }
      setDetailId(null); setView('list');
    }
    else if (view === 'create' || view === 'edit') { setEditId(null); setView(detailId ? 'detail' : 'list'); }
    else {
      // 목록에서 뒤로: 커뮤니티에서 들어왔으면 커뮤니티로, 아니면 프로필 화면으로 복귀
      if (window.__affiliateFromHub && typeof window.openCommunityHub === 'function') window.openCommunityHub();
      else if (typeof window.showScreen === 'function') window.showScreen('profileScreen');
    }
  }

  return (
    <div className="open-riding-app-root flex flex-col" style={{ minHeight: '100vh' }}>

      {/* 헤더 – 그룹 화면과 동일한 grid 중앙 정렬 패턴 */}
      <header className="open-riding-inner-header">
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center w-full min-w-0 flex-1 gap-x-1">
          {/* 좌: 목록에서는 뒤로가기 숨김, 상세/폼에서는 표시 */}
          {(view !== 'list' || window.__affiliateFromHub) ? (
            <button type="button"
              className="shrink-0 inline-flex items-center justify-center w-[2.5em] h-[2.5em] rounded-lg text-slate-600 hover:bg-slate-100"
              aria-label="뒤로가기"
              onClick={goBack}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          ) : (
            <span className="shrink-0 inline-block w-[2.5em]" aria-hidden="true" />
          )}
          {/* 중앙: 타이틀 */}
          <h1 className="open-riding-screen-title m-0 min-w-0 px-0.5 text-center truncate">
            {headerTitle}
          </h1>
          {/* 우: 폼에서 X 닫기, 그 외 빈 대칭 공간 */}
          {(view === 'create' || view === 'edit') ? (
            <button type="button"
              className="shrink-0 inline-flex items-center justify-center w-[2.5em] h-[2.5em] rounded-lg text-slate-400 hover:bg-slate-100"
              aria-label="닫기"
              onClick={goBack}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          ) : view === 'list' && isAdmin ? (
            /* 제휴사 등록(+) (grade=1 only) — 예전 좌하단 플로팅 버튼을 제목과 같은 수평선 우측으로 이동 */
            <button type="button"
              className="shrink-0 inline-flex items-center justify-center w-9 h-9 rounded-full border-0 text-white box-border justify-self-end"
              style={{ background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', boxShadow: '0 2px 8px rgba(102, 126, 234, 0.4)' }}
              aria-label="제휴사 등록"
              title="제휴사 등록"
              onClick={function(){ setEditId(null); setView('create'); }}>
              <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          ) : (
            <span className="shrink-0 inline-block w-[2.5em]" aria-hidden="true" />
          )}
        </div>
      </header>

      {/* 본문 */}
      <div className="open-riding-app-body flex-1 overflow-y-auto px-3 py-3">
        {view === 'list' && (
          <AffiliateList
            firestore={firestore}
            isAdmin={isAdmin}
            onOpenDetail={function(id){ setDetailId(id); setView('detail'); }}
            onCreate={function(){ setEditId(null); setView('create'); }}
          />
        )}
        {view === 'detail' && detailId && (
          <AffiliateDetail
            firestore={firestore}
            affiliateId={detailId}
            isAdmin={isAdmin}
            userId={userId}
            onBack={function(){ setDetailId(null); setView('list'); }}
            onEdit={function(id){ setEditId(id); setView('edit'); }}
          />
        )}
        {(view === 'create' || view === 'edit') && (
          <AffiliateForm
            firestore={firestore}
            storage={storage}
            userId={userId}
            editId={view === 'edit' ? editId : ''}
            onCancel={goBack}
            onSaved={function(id){
              affiliateShowToast(view === 'edit' ? '수정되었습니다.' : '등록되었습니다.');
              setDetailId(id);
              setEditId(null);
              setView('detail');
            }}
          />
        )}
      </div>
    </div>
  );
}

window.AffiliateApp = AffiliateApp;
