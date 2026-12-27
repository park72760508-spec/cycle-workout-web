/**
 * 중고랜드(Market Land) 화면 컨트롤러 — 홈/목록·등록·상세·마이페이지 4개 화면을 vanilla JS로 렌더링한다.
 * (openRiding처럼 React가 아니라 competitionScreen.js/userManager.js와 동일한 템플릿 문자열 방식 —
 * 이 화면군은 별도 React 마운트가 필요 없을 만큼 단순해 무거운 React 트리 없이도 충분하다.)
 */
(function () {
  'use strict';

  var MARKET_SERVICE_URL = './marketService.js?v=20261212status';
  var svc = null;

  function loadMarketService() {
    if (svc) return Promise.resolve(svc);
    return import(MARKET_SERVICE_URL).then(function (mod) {
      svc = mod;
      return svc;
    });
  }

  /** 통신판매중개자 면책 고지 — 전자상거래법 제20조 등. STELVIO(우원미디어)는 통신판매의
   * 당사자가 아니라 개인 간(C2C) 거래를 중개하는 플랫폼일 뿐이므로, 상품 정보의 진실성·
   * 품질보증·배송·분쟁 등에 대한 책임은 거래 당사자(판매자·구매자)에게 있음을 상품 상세·
   * 등록·결제·홈(푸터) 화면에 일관되게 고지한다. */
  var MARKET_DISCLAIMER_DETAIL_LINE1 = 'STELVIO는 통신판매중개자이며 통신판매의 당사자가 아닙니다. ';
  var MARKET_DISCLAIMER_DETAIL_LINE2 = '등록된 상품 정보 및 거래에 관한 의무와 책임은 개별 판매자에게 있습니다.';
  var MARKET_TERMS_FULL_TEXT =
    '제1조 (통신판매중개자로서의 면책 및 지위)\n\n' +
    'STELVIO(이하 "회사")는 개인 간 자전거 및 러닝 관련 중고 상품의 거래를 위한 온라인 플랫폼(장소) 및 결제 중개 시스템만을 제공할 뿐, 통신판매의 당사자가 아닙니다.\n\n' +
    '상품의 등록, 상태 설명, 품질 보증, 배송, 교환, 환불 등 거래 일체의 의무와 법적 책임은 각 거래 당사자(판매자 및 구매자)에게 귀속됩니다.\n\n' +
    '회사는 회원이 등록한 상품 정보의 진실성, 완전성, 적법성 및 제3자의 권리 침해 여부에 대하여 일체 보증하지 아니하며, 이와 관련하여 발생한 손해에 대하여 고의 또는 중과실이 없는 한 책임을 부담하지 않습니다.\n\n' +
    '제2조 (거래 분쟁 및 중재의 한계)\n\n' +
    '개인 간 거래 중 발생한 물품 하자, 미배송, 사기 거래 등의 분쟁은 거래 당사자 간 합의 해결을 원칙으로 합니다.\n\n' +
    '회사는 원활한 거래를 지원하기 위해 거래 내역 제공, 에스크로 정산 보류 등의 제한적인 중재 지원을 제공할 수 있으나, 사법기관 또는 분쟁조정위원회의 최종 판단을 대행하지 않습니다.\n\n' +
    '제3조 (거래 금지 품목 및 제재)\n\n' +
    '도난/장물, 위조품(가품), 전기/전자 안전 미인증 기기, 기타 관련 법령상 유통이 금지된 물품의 등록을 엄격히 금지합니다.\n\n' +
    '위반 시 사전 통보 없이 게시물이 삭제될 수 있으며, 계정 영구 이용정지 및 관련 수사기관에 정보가 제공될 수 있습니다.';

  function marketDisclaimerBannerHtml() {
    return (
      '<div class="market-disclaimer-banner">' +
        escapeHtml(MARKET_DISCLAIMER_DETAIL_LINE1) + '<br/>' +
        escapeHtml(MARKET_DISCLAIMER_DETAIL_LINE2) +
      '</div>'
    );
  }

  /** [전문보기] 링크 — 기존 marketConfirmModal(showMarketAlertPopup)을 그대로 재사용해 별도
   * 모달 마크업 없이 접근성·스타일이 이미 검증된 컴포넌트로 전문을 보여준다. */
  function openMarketTermsModal() {
    showMarketAlertPopup(MARKET_TERMS_FULL_TEXT, null, { title: '통신판매중개자 면책 및 이용약관' });
  }
  window.openMarketTermsModal = openMarketTermsModal;


  /** 라이딩 모임 글래스 네비와 동일한 iOS 폰 판별(assets/js/openRiding/OpenRidingScreens.jsx의
   * openRidingIsIOSPhoneUA와 동일 로직) — iOS Safari에서 안전영역 부근 버튼이 눌리지 않는 문제를
   * 같은 방식(html 클래스 + bottom 오프셋 보정)으로 대응하기 위함. */
  function marketIsIOSPhoneUA() {
    if (typeof navigator === 'undefined') return false;
    var ua = navigator.userAgent || '';
    if (/android/i.test(ua)) return false;
    if (/iPhone|iPod/.test(ua)) return true;
    if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
    return false;
  }
  if (typeof document !== 'undefined' && marketIsIOSPhoneUA()) {
    document.documentElement.classList.add('market-glass-nav-ios-phone');
  }

  /** 인스타그램 스타일 엣지-투-엣지 프로스티드 글래스 하단 네비(v2) on/off 스위치 —
   * true면 화면 가장자리에 붙는 반투명 블러 바(하이라인 테두리, safe-area 패딩)로 표시되고,
   * false면 기존 플로팅 pill 스타일로 즉시 원복된다(assets/css/style.css의
   * html.market-bottom-nav-glass-v2 스코프 규칙 참고). 마음에 안 들면 이 한 줄만 바꾸면 됨. */
  var MARKET_BOTTOM_NAV_GLASS_V2 = false;
  if (typeof document !== 'undefined' && MARKET_BOTTOM_NAV_GLASS_V2) {
    document.documentElement.classList.add('market-bottom-nav-glass-v2');
  }

  /** body 최상위 단일 네비(#marketBottomNav)의 표시 여부·활성 탭을 화면 전환마다 동기화한다.
   * activeKey가 null이면(상세 화면) 네비 자체를 숨긴다. */
  function syncMarketBottomNav(activeKey) {
    var nav = document.getElementById('marketBottomNav');
    if (activeKey) {
      var floatingBar = document.getElementById('marketDetailFloatingBar');
      if (floatingBar) floatingBar.style.display = 'none';
    }
    if (!nav) return;
    if (!activeKey) {
      nav.style.display = 'none';
      return;
    }
    // marketBottomNav는 특정 .screen 내부가 아니라 body 바로 아래 독립 요소라(주석 참고)
    // .screen 전환 자체가 실패해도 이 함수만 호출되면 화면과 무관하게 표시될 수 있다 —
    // 실제로 중고랜드 화면이 활성 상태일 때만 표시해 "다른 화면인데 하단 네비만 남는" 문제를 막는다.
    var activeScreen = document.querySelector('.screen.active');
    if (!activeScreen || activeScreen.id.indexOf('market') !== 0) {
      nav.style.display = 'none';
      return;
    }
    nav.style.display = 'block';
    var idByKey = {
      home: 'marketNavBtnHome',
      list: 'marketNavBtnList',
      register: 'marketNavBtnRegister',
      mypage: 'marketNavBtnMyPage',
    };
    Object.keys(idByKey).forEach(function (key) {
      var btn = document.getElementById(idByKey[key]);
      if (btn) btn.classList.toggle('active', key === activeKey);
    });
    refreshMarketMyPageBadge();
    refreshMarketNavAlertBadge();
  }

  /** 하단 네비 마이페이지 아이콘 배지 — 내가 판매자인 상품에 완결되지 않은 거래 요청이
   * 있거나, 내가 구매자로서 아직 거래완료(CONFIRMED)되지 않은 진행 중인(예약중 포함) 주문이
   * 하나라도 있으면 점을 표시한다. 거래완료·취소·환불이 되어야 사라진다.
   * 중고랜드 화면에 들어올 때마다(syncMarketBottomNav) 갱신. */
  var marketMyPageBadgeRefreshing = false;
  function refreshMarketMyPageBadge() {
    if (marketMyPageBadgeRefreshing) return;
    marketMyPageBadgeRefreshing = true;
    loadMarketService()
      .then(function (s) { return s.getMyActiveDealItemIds(); })
      .then(function (ids) {
        var badge = document.getElementById('marketNavMyPageBadge');
        if (badge) badge.style.display = (ids && ids.size) ? 'block' : 'none';
      })
      .catch(function () {})
      .finally(function () { marketMyPageBadgeRefreshing = false; });
  }

  /** 하단 네비 마이페이지 아이콘 좌측 상단 — 마이페이지 찜 탭과 동일한 오렌지 원형 숫자 배지로
   * 키워드 알림 매칭 건수를 표시. 중고랜드 어느 화면에서든(syncMarketBottomNav) 갱신. */
  var marketNavAlertBadgeRefreshing = false;
  function refreshMarketNavAlertBadge() {
    if (marketNavAlertBadgeRefreshing) return;
    marketNavAlertBadgeRefreshing = true;
    loadMarketService()
      .then(function (s) { return s.getMyMarketAlertMatches(); })
      .then(function (rows) {
        var badge = document.getElementById('marketNavMyPageAlertBadge');
        if (!badge) return;
        var count = (rows || []).length;
        if (count > 0) {
          badge.textContent = count > 99 ? '99+' : String(count);
          badge.style.display = 'flex';
        } else {
          badge.style.display = 'none';
        }
      })
      .catch(function () {})
      .finally(function () { marketNavAlertBadgeRefreshing = false; });
  }

  /** 마이페이지 찜 서브탭 아이콘의 키워드 알림 매칭 건수 배지(오렌지 원형 숫자) — renderMyPageTabs가
   * 탭을 다시 그릴 때마다(탭 전환 포함) 호출된다. */
  var marketFavoritesAlertBadgeRefreshing = false;
  function refreshMarketFavoritesAlertBadge() {
    if (marketFavoritesAlertBadgeRefreshing) return;
    marketFavoritesAlertBadgeRefreshing = true;
    loadMarketService()
      .then(function (s) { return s.getMyMarketAlertMatches(); })
      .then(function (rows) {
        var badge = document.getElementById('marketFavoritesAlertBadge');
        if (!badge) return;
        var count = (rows || []).length;
        if (count > 0) {
          badge.textContent = count > 99 ? '99+' : String(count);
          badge.style.display = 'flex';
        } else {
          badge.style.display = 'none';
        }
      })
      .catch(function () {})
      .finally(function () { marketFavoritesAlertBadgeRefreshing = false; });
  }

  /** competitionBottomSheet.js의 BANK_OPTIONS와 동일 목록(모듈이 분리돼 있어 값만 그대로 복사) */
  var MARKET_BANK_OPTIONS = [
    { code: '20', name: '우리은행' },
    { code: '81', name: 'KEB하나은행' },
    { code: '88', name: '신한은행' },
    { code: '06', name: 'KB국민은행' },
    { code: '11', name: 'NH농협은행' },
    { code: '90', name: '카카오뱅크' },
    { code: '92', name: '토스뱅크' },
    { code: '03', name: 'IBK기업은행' },
    { code: '39', name: '경남은행' },
    { code: '34', name: '광주은행' },
    { code: '31', name: 'iM뱅크(대구)' },
    { code: '32', name: '부산은행' },
    { code: '07', name: 'Sh수협은행' },
    { code: '71', name: '우체국예금보험' },
    { code: '37', name: '전북은행' },
  ];

  /** deliveryapi.co.kr 공식 문서(GET /v1/tracking/couriers, POST /v1/tracking/trace)의 courierCode
   * 전체 목록 — supabase/functions/market-set-tracking의 MARKET_COURIERS와 동일하게 유지해야 함. */
  var MARKET_COURIER_OPTIONS = [
    { code: 'cj', name: 'CJ대한통운' },
    { code: 'lotte', name: '롯데택배' },
    { code: 'post', name: '우체국택배' },
    { code: 'hanjin', name: '한진택배' },
    { code: 'logen', name: '로젠택배' },
    { code: 'kyungdong', name: '경동택배' },
    { code: 'daesin', name: '대신택배' },
    { code: 'hapdong', name: '합동택배' },
    { code: 'coupang', name: '쿠팡' },
    { code: 'woori', name: '우리택배' },
  ];

  var SUB_CATEGORIES = {
    CYCLE: [
      { label: '완차', icon: 'bike1' },
      { label: '프레임', icon: 'bike2' },
      { label: '휠셋', icon: 'bike3' },
      { label: '구동계', icon: 'bike4' },
      { label: '부품', icon: 'bike5' },
      { label: '의류', icon: 'bike6' },
      { label: '용품', icon: 'bike7' },
    ],
    RUN: [
      { label: '런닝화', icon: 'run1' },
      { label: '워치', icon: 'run2' },
      { label: '의류', icon: 'run3' },
      { label: '용품', icon: 'run4' },
    ],
  };

  /** "전체" 탭 — 하단 네비게이션바 "목록" 아이콘과 동일한 SVG(그리드)를 재사용 */
  var SUB_CATEGORY_ALL_ICON_SVG =
    '<svg class="market-subtab__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect>' +
    '<rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect>' +
    '</svg>';

  /** "전체" 아이콘(인라인 SVG, stroke로 색 전환)과 달리 카테고리별 아이콘은 <img> 참조 SVG라
   * CSS로 색을 바꿀 수 없다 — mask-image로 실루엣을 만들어 배경색(background-color)으로
   * 선택/미선택 색을 전환한다(assets/js/openRiding 쪽 riding-moim-intro-cyclist와 동일 기법). */
  function subCategoryIconHtml(sub) {
    if (!sub) return SUB_CATEGORY_ALL_ICON_SVG;
    var url = "assets/img/" + sub.icon + ".svg";
    return '<span class="market-subtab__icon market-subtab__icon--masked" style="-webkit-mask-image:url(\'' + url + '\');mask-image:url(\'' + url + '\');"></span>';
  }
  var PAGE_SIZE = 60;
  var MAX_IMAGES = 3;
  var MAX_DESC_LEN = 1000;

  var homeState = {
    category: 'CYCLE',
    subCategory: '',
    keyword: '',
    items: [],
    offset: 0,
    hasMore: true,
    loading: false,
    favoriteIds: new Set(),
    blockedSellerIds: new Set(),
    myUserId: null,
    activeOrderIds: new Set(),
    categoryOverrideUserKey: null,
    imageSearchActive: false,
    // 서브 카테고리 순환 선택 ON/OFF — ON이면 선택 항목이 항상 맨 왼쪽으로 회전하고,
    // OFF면 전체→완차→...→용품(CYCLE)/전체→런닝화→...→용품(RUN) 고정 순서로 표시된다.
    subCategoryRotateEnabled: false,
  };

  var formState = {
    files: [null, null, null],
    previews: [null, null, null],
    uploaded: [null, null, null], // {url, hash}
    editingId: null,
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatPrice(n) {
    return Number(n || 0).toLocaleString('ko-KR');
  }

  /** 상품 상세 화면 기본 가격 표시 — 구입가가 있으면 취소선 구입가 + 판매가, 없으면(구가 등록 이전
   * 상품) 판매가만 표시. 가격 조정(네고) 수락 시의 3단 표시는 renderMarketDetail의 acceptedNego
   * 분기에서 별도로 처리한다. */
  function marketDetailPlainPriceHtml(item) {
    var purchasePrice = item.purchase_price != null ? Number(item.purchase_price) : 0;
    if (purchasePrice > 0) {
      return (
        '<div class="market-detail-price market-detail-price--with-original">' +
          '<span class="market-detail-price__original">' + formatPrice(purchasePrice) + '원</span>' +
          '<span class="market-detail-price__final">' + formatPrice(item.price) + '원</span>' +
        '</div>'
      );
    }
    return '<div class="market-detail-price">' + formatPrice(item.price) + '원</div>';
  }

  /** 구입가 대비 판매가 할인율(%) — 등록 폼의 할인 배지(updateMarketFormPriceDiscountBadge)와
   * 동일한 계산식. 구입가가 없거나 판매가보다 낮으면(할인이 아니면) 0을 반환한다. */
  function marketItemDiscountPercent(item) {
    var purchasePrice = item.purchase_price != null ? Number(item.purchase_price) : 0;
    var price = Number(item.price) || 0;
    return purchasePrice > 0 && price > 0 && price < purchasePrice ? Math.round((1 - price / purchasePrice) * 100) : 0;
  }

  /** 스타버스트 배지 SVG 경로 생성 — assets/js/affiliate/AffiliateScreens.jsx의
   * affiliateStarburstPath(제휴사 화면 할인 배지, 12각 톱니 도장 모양)와 동일한 로직을 그대로 이식. */
  function marketStarburstPath(cx, cy, outerR, innerR, points) {
    var pts = [];
    for (var i = 0; i < points * 2; i++) {
      var angle = (i * Math.PI) / points - Math.PI / 2;
      var r = (i % 2 === 0) ? outerR : innerR;
      pts.push((cx + r * Math.cos(angle)).toFixed(2) + ',' + (cy + r * Math.sin(angle)).toFixed(2));
    }
    return 'M' + pts.join('L') + 'Z';
  }
  /* 12-포인트 스타버스트(outerR=49, innerR=39) — 제휴사 배지와 동일한 좌표라 카드마다 다시
     계산할 필요 없이 한 번만 구해 재사용한다. */
  var MARKET_DISCOUNT_STARBURST_PATH = marketStarburstPath(50, 50, 49, 39, 12);

  /** 할인율 구간별 배지 색상 — 50% 이상은 기존 진한 회색을 유지. 20% 이하는 "판매완료"
   * 상태 배지(.market-badge--sold, #64748b)와 같은 톤으로 보이도록 맞춘다 — 이 배지는
   * drop-shadow + 톱니 테두리 때문에 판매완료 배지와 같은 #64748b를 그대로 써도 실제로는
   * 더 진하게 보여, 그만큼 밝힌 색을 쓴다. 20% 초과~50% 미만은 원래 20% 이하에 쓰이던
   * #64748b를 그대로 물려받는다. */
  function marketCardDiscountBadgeFill(pct) {
    if (pct >= 50) return '#475569';
    if (pct <= 20) return '#94a3b8';
    return '#64748b';
  }

  /** 목록 카드 할인율 배지 노출 토글 — 요청 시 이 값만 true로 바꾸면 바로 재노출된다. */
  var MARKET_LIST_DISCOUNT_BADGE_ENABLED = false;

  /** 목록 카드 가격 옆 할인율 배지 — 제휴사 화면의 스타버스트(톱니 도장) 배지와 동일한 모양을
   * 회색 톤으로 옮겨와, 가격 텍스트("...원") 우측 상단에 떠 있는 배지로 표시한다. */
  function marketCardDiscountBadgeHtml(item) {
    if (!MARKET_LIST_DISCOUNT_BADGE_ENABLED) return '';
    var pct = marketItemDiscountPercent(item);
    if (!pct) return '';
    return '<span class="market-card__discount-badge" aria-label="' + pct + '% 할인">' +
      '<svg viewBox="0 0 100 100" class="market-card__discount-badge-svg" aria-hidden="true">' +
        '<path d="' + MARKET_DISCOUNT_STARBURST_PATH + '" fill="' + marketCardDiscountBadgeFill(pct) + '"></path>' +
      '</svg>' +
      '<span class="market-card__discount-badge-text">' +
        '<span class="market-card__discount-badge-pct">' + pct + '%</span>' +
        '<span class="market-card__discount-badge-off">OFF</span>' +
      '</span>' +
    '</span>';
  }

  function haptic(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms || 8);
    } catch (e) {}
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
    else alert(msg);
  }

  /** 판매완료 후 버튼 블록 유지는 등급 1(정관리자)만 예외로 둔다 — grade=3(부관리자)은
   * 일반 판매자와 동일하게 취급한다(userManager.js의 isStelvioAdminGrade, 등급 1만 true). */
  function marketIsAdminUser() {
    try {
      return (
        typeof window.getLoginUserGrade === 'function' &&
        typeof window.isStelvioAdminGrade === 'function' &&
        window.isStelvioAdminGrade(window.getLoginUserGrade())
      );
    } catch (e) {
      return false;
    }
  }

  function statusBadgeHtml(status) {
    if (status === 'SOLD') return '<span class="market-badge market-badge--sold">판매완료</span>';
    if (status === 'RESERVED') return '<span class="market-badge market-badge--reserved">예약중</span>';
    return '';
  }

  /** 상세화면 이미지 중앙 오버레이 배지(목록 카드용 statusBadgeHtml과 별도 — 이미지 위에
   * 놓이도록 반투명·큰 크기로 표시) */
  function marketDetailImageStatusBadgeHtml(status) {
    if (status === 'SOLD') return '<div class="market-detail-slider__status-badge market-detail-slider__status-badge--sold">판매완료</div>';
    if (status === 'RESERVED') return '<div class="market-detail-slider__status-badge market-detail-slider__status-badge--reserved">예약중</div>';
    return '';
  }

  function marketFormatDate(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString('ko-KR');
    } catch (e) { return ''; }
  }

  /** 미니 달력이 돌려주는 "YYYY-MM-DD" 문자열을 marketFormatDate와 같은 표기("2026. 8. 29.")로
   * 바꾼다 — new Date('YYYY-MM-DD')는 UTC 자정으로 해석되어 관리자 브라우저 시간대에 따라
   * 하루 밀릴 수 있어, Date 객체를 거치지 않고 문자열에서 바로 구성한다. */
  function marketFormatYmdDot(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!m) return '';
    return m[1] + '. ' + Number(m[2]) + '. ' + Number(m[3]) + '.';
  }

  /** 대회 참가신청 입금기한 카운트다운(competitionBottomSheet.js의 formatRemaining)과 동일 로직.
   * expiredText: 기한 만료 시 표시할 문구 — 미지정 시 입금기한용 기본 문구를 그대로 쓴다
   * (자동 구매확정처럼 "입금"과 무관한 카운트다운은 호출부에서 별도 문구를 넘긴다). */
  function marketFormatRemaining(dueDateStr, expiredText) {
    var due = new Date(dueDateStr).getTime();
    var diff = due - Date.now();
    if (!isFinite(due) || diff <= 0) return expiredText || '입금 기한이 지났습니다';
    var totalSec = Math.floor(diff / 1000);
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return pad(h) + ':' + pad(m) + ':' + pad(s) + ' 남음';
  }

  function marketOrderStatusLabel(status) {
    if (status === 'PENDING') return '입금 대기중';
    if (status === 'RESERVED') return '직거래 예약중';
    if (status === 'PAID') return '입금완료';
    if (status === 'CONFIRMED') return '구매확정 완료';
    if (status === 'REFUNDED') return '환불 완료';
    if (status === 'CANCELLED') return '거래 취소됨';
    return status;
  }

  /** 연락처 공개 시점 — 예약(RESERVED/PENDING) 시점부터 판매자·구매자가 바로 연락을
   * 조율할 수 있도록 서버 함수(get_market_buyer_contact)와 동일한 조건을 클라이언트에서도 사용. */
  function marketOrderRevealsPhone(status) {
    return status === 'PENDING' || status === 'RESERVED' || status === 'PAID' || status === 'CONFIRMED';
  }

  function marketDeliveryFormHtml(o, isEdit) {
    var selectedCourier = isEdit ? o.courier_code : '';
    return '<div class="market-delivery-form' + (isEdit ? ' is-hidden' : '') + '" data-order-id="' + o.id + '">' +
      '<select class="market-form-select market-delivery-courier-select">' +
        MARKET_COURIER_OPTIONS.map(function (c) {
          return '<option value="' + c.code + '"' + (c.code === selectedCourier ? ' selected' : '') + '>' + escapeHtml(c.name) + '</option>';
        }).join('') +
      '</select>' +
      '<div class="market-tracking-input-row">' +
        '<input type="text" inputmode="numeric" class="market-form-input market-delivery-tracking-input" placeholder="송장번호(숫자만)" value="' + escapeHtml(isEdit ? o.tracking_number : '') + '" />' +
        marketBarcodeScanBtnHtml(o.id, 'forward') +
      '</div>' +
      '<div class="market-delivery-form__actions">' +
        '<button type="button" class="market-btn market-btn--outline market-delivery-submit-btn" data-order-id="' + o.id + '">' + (isEdit ? '수정 완료' : '택배사/송장번호 등록') + '</button>' +
        (isEdit ? '<button type="button" class="market-btn market-btn--outline market-delivery-edit-cancel-btn" data-order-id="' + o.id + '">취소</button>' : '') +
      '</div>' +
    '</div>';
  }

  /** "송장정보 : " 라벨(굵은 오렌지) + 택배사/송장번호(보통 굵기 검정) 한 줄 — 판매자·구매자 공용. */
  function marketTrackingInfoLineHtml(o) {
    return '<span class="market-delivery-info__label">송장정보 : </span>' +
      '<span class="market-delivery-info__value">' +
        escapeHtml(o.courier_name || o.courier_code || '') + ' / ' + escapeHtml(o.tracking_number) +
      '</span>';
  }

  /** 거래내역 카드의 "라벨 : 값" 한 줄 표시(가상 계좌·배송 주소 등) — 입금 금액 행
   * (marketDealAmountStatusHtml)과 동일하게 라벨은 굵게, 좌측 정렬도 동일한 패딩으로
   * 맞춘다. 앞으로 거래내역에 새 항목을 추가할 때도 이 함수로 형식을 통일한다. */
  function marketDealInfoLineHtml(label, value, copyValue) {
    var copyBtnHtml = copyValue
      ? '<button type="button" class="market-deal-contact-btn market-copy-btn" data-copy-value="' + escapeHtml(copyValue) + '" aria-label="복사">' + MARKET_COPY_ICON_SVG + '</button>'
      : '';
    return '<div class="market-deal-info-row">' +
      '<span class="market-deal-info-row__text">' +
        '<span class="market-delivery-info__label">' + label + '</span>' +
        '<span class="market-delivery-info__value">' + value + '</span>' +
      '</span>' +
      copyBtnHtml +
    '</div>';
  }

  /** 복사 버튼 바로 옆(좌측)에 뜨는 작은 말풍선 — 화면 하단 플로팅 액션바에 가려 안 보이던
   * 전역 토스트 대신, 버튼을 누른 자리에서 바로 결과를 확인할 수 있게 한다. */
  function showMarketCopyInlineToast(btn, msg) {
    var row = btn.closest ? btn.closest('.market-deal-info-row') : null;
    if (!row) { toast(msg); return; }
    var existing = row.querySelector('.market-copy-toast');
    if (existing) existing.parentNode.removeChild(existing);
    var el = document.createElement('span');
    el.className = 'market-copy-toast';
    el.textContent = msg;
    row.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('market-copy-toast--visible'); });
    setTimeout(function () {
      el.classList.remove('market-copy-toast--visible');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
    }, 1400);
  }

  /** 가상 계좌번호 등 복사 버튼(marketDealInfoLineHtml) 클릭 처리 — execCommand('copy')를
   * 먼저 시도한다(동기적이라 네이티브 앱 WebView에서도 즉시 성공 여부를 알 수 있음).
   * Clipboard API(navigator.clipboard.writeText)는 일부 WebView에서 권한 프롬프트가
   * 뜨지 않고 Promise가 영영 resolve/reject 되지 않는 경우가 있어(토스트가 아예 안 뜨는
   * 원인) 보조 수단으로만 쓰고, 반드시 타임아웃을 둬 어떤 경우든 결과 토스트가 뜨게 한다. */
  function handleMarketCopyClick(btn) {
    var value = btn.getAttribute('data-copy-value') || '';
    if (!value) return;
    function onSuccess() { showMarketCopyInlineToast(btn, '복사되었습니다.'); }
    function onFail() { showMarketCopyInlineToast(btn, '복사 실패'); }
    if (marketFallbackCopy(value)) {
      onSuccess();
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        onFail();
      }, 1200);
      navigator.clipboard.writeText(value).then(function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        onSuccess();
      }).catch(function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        onFail();
      });
    } else {
      onFail();
    }
  }

  function marketFallbackCopy(value) {
    try {
      var ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  /** 안전결제 구매 시점에 입력받은 배송 주소 — 구매자·판매자 거래내역 공통 표시(직거래는 해당 없음). */
  function marketDeliveryAddressLineHtml(o) {
    if (o.deal_type === 'DIRECT_DEAL' || !o.delivery_address1) return '';
    return marketDealInfoLineHtml('배송 주소 : ',
      escapeHtml('(' + (o.delivery_address_zip || '') + ') ' + (o.delivery_address1 || '') + ' ' + (o.delivery_address2 || '')));
  }

  /** 판매자 거래내역 행 아래 택배 정보 — 입금완료(PAID)+안전결제 주문에서만 노출.
   * 송장 미등록 시 입력 폼, 등록 후에는 조회된 배송상태 + 수정 버튼(오입력 정정용)을 표시한다. */
  function marketSellerDeliveryHtml(o) {
    if (o.deal_type === 'DIRECT_DEAL' || o.escrow_status !== 'PAID') return '';
    if (o.tracking_number) {
      // 배송 상태 자체는 위쪽 6단계 진행 스텝바(marketDealStepsHtml)에서 이미 보여주므로
      // 여기서는 택배사·송장번호 확인 + 오입력 시 정정할 수 있는 수정 버튼만 남긴다.
      return '<div class="market-delivery-info" data-order-id="' + o.id + '">' +
        '<div class="market-delivery-info__row">' +
          '<span class="market-delivery-info__text">' + marketTrackingInfoLineHtml(o) + '</span>' +
          '<button type="button" class="market-deal-contact-btn market-delivery-edit-btn" data-order-id="' + o.id + '" aria-label="송장정보 수정">' + MARKET_EDIT_ICON_SVG + '</button>' +
        '</div>' +
      '</div>' +
      marketDeliveryFormHtml(o, true);
    }
    return marketDeliveryFormHtml(o, false);
  }

  /** 구매자 거래내역의 배송 추적 카드 — 배송완료 시 72시간 자동 구매확정 잔여 타이머 포함. */
  function marketBuyerDeliveryHtml(o) {
    if (o.deal_type === 'DIRECT_DEAL' || !o.tracking_number) return '';
    var timerHtml = '';
    if (o.delivery_status === 'DELIVERED') {
      if (o.return_status) {
        // 반품이 신청된 이후로는 72시간 자동 구매확정이 더 이상 의미가 없다(반품이 대신 진행됨).
        timerHtml = '<div>자동 구매확정까지 : <span class="market-return-cancelled-text">시간표시 취소됨</span></div>';
      } else if (o.delivered_at) {
        var deadlineIso = new Date(new Date(o.delivered_at).getTime() + 72 * 3600 * 1000).toISOString();
        var autoConfirmExpiredText = '구매확정이 완료되었습니다.';
        timerHtml = '<div>자동 구매확정까지 : <span class="market-due-countdown market-tx-row__due" data-va-due="' + escapeHtml(deadlineIso) + '" data-va-expired-text="' + escapeHtml(autoConfirmExpiredText) + '">' + escapeHtml(marketFormatRemaining(deadlineIso, autoConfirmExpiredText)) + '</span></div>';
      }
    }
    // 배송 상태 자체는 위쪽 6단계 진행 스텝바(marketDealStepsHtml)에서 이미 보여주므로
    // 여기서는 송장정보와 72시간 자동확정 타이머만 남긴다.
    return '<div class="market-delivery-info">' +
      '<div>' + marketTrackingInfoLineHtml(o) + '</div>' +
      timerHtml +
    '</div>';
  }

  /** 거래 주문 카드 상단 — 금액+상태(+입금기한)만 표시(아바타·이름은 아래 상대방 카드가
   * 전담하므로 marketTxRowHtml처럼 중복 표시하지 않는다). */
  function marketDealAmountStatusHtml(labelText, valueText, status, vaDueAt) {
    var statusClass = status ? status.toLowerCase() : '';
    var dueHtml = (status === 'PENDING' && vaDueAt)
      ? '<span class="market-due-countdown market-tx-row__due" data-va-due="' + escapeHtml(vaDueAt) + '">' + escapeHtml(marketFormatRemaining(vaDueAt)) + '</span>'
      : '';
    return '<div class="market-deal-amount-row">' +
      '<span class="market-tx-row__amount">' +
        '<span class="market-delivery-info__label">' + labelText + '</span>' +
        '<span class="market-delivery-info__value">' + valueText + '</span>' +
      '</span>' +
      '<span class="market-order-history-status market-order-history-status--' + statusClass + '">' + marketOrderStatusLabel(status) + '</span>' +
      dueHtml +
    '</div>';
  }

  function marketRatingHintText(myScore) {
    if (myScore >= 2) return '현재 평가: ' + myScore + '점 · 같은 별을 다시 누르면 초기화됩니다';
    if (myScore === 1) return '1점(낮음)으로 저장됨 · 같은 별을 다시 눌러 초기화하거나 2점 이상을 선택하세요';
    return '2~5번 별을 눌러 만족도를 평가해 주세요 (같은 별 재클릭 시 초기화)';
  }

  function marketFormatPhone(raw) {
    var digits = String(raw || '').replace(/\D/g, '').slice(0, 11);
    if (!digits) return '';
    if (digits.length <= 3) return digits;
    if (digits.length <= 7) return digits.slice(0, 3) + '-' + digits.slice(3);
    return digits.slice(0, 3) + '-' + digits.slice(3, 7) + '-' + digits.slice(7, 11);
  }

  /** 중고랜드는 실거래 상대를 식별해야 하는 특성상, 랭킹보드 등과 달리 비공개(is_private)
   * 설정과 무관하게 실명을 그대로 표시한다. */
  function marketSellerDisplayName(profile) {
    return (profile && profile.display_name) ? String(profile.display_name) : '판매자';
  }

  /** 제휴사 만족도(별점) 로직 그대로 이식(assets/js/affiliate/AffiliateScreens.jsx) —
   * AFFILIATE_STAR_PATH/색 보간/부분 채움(clip-path) 방식을 vanilla HTML 문자열로 재구현. */
  var AFFILIATE_STAR_PATH = 'M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z';

  /** 상세화면 상단 요약행 만족도 표시 — 별 아이콘 대신 "4.2/5" 숫자 표기(5점 만점) */
  function marketRatingNumericHtml(avg) {
    var avgFixed = Math.round((Number(avg) || 0) * 10) / 10;
    return '<span class="market-detail-stat market-detail-stat--rating">' + avgFixed.toFixed(1) + '/5</span>';
  }

  var MARKET_EYE_ICON_SVG =
    '<svg class="market-detail-stat__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"></path>' +
    '<path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>';
  var MARKET_HEART_ICON_SVG =
    '<svg class="market-detail-stat__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z"></path></svg>';

  var MARKET_CALL_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.25 6.75c0 8.284 6.716 15 15 15h1.5a2.25 2.25 0 002.25-2.25v-1.372a1.125 1.125 0 00-.852-1.091l-4.423-1.106a1.125 1.125 0 00-1.173.417l-.97 1.293a.996.996 0 01-1.21.38 12.035 12.035 0 01-7.143-7.143.996.996 0 01.38-1.21l1.293-.97a1.125 1.125 0 00.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z"></path></svg>';
  var MARKET_SMS_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"></path>' +
    '<path d="M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z"></path></svg>';
  var MARKET_EDIT_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M16.862 4.487a2.1 2.1 0 112.97 2.97L7.5 19.79l-4.5 1.13 1.13-4.5L16.862 4.487z"></path>' +
    '<path d="M15.232 6.117l2.65 2.65"></path></svg>';
  var MARKET_BARCODE_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M4 5v14M7.5 5v14M10 5v14M12.5 5v14M15 5v14M17.5 5v14M20 5v14"></path></svg>';
  var MARKET_COPY_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="9" width="12" height="12" rx="2"></rect>' +
    '<path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path></svg>';

  /** getUserMedia 카메라 스캔 지원 여부 — 네이티브 STELVIO 앱 WebView는 페이지 내
   * getUserMedia 카메라 브릿지가 없어(과거 실측: navigator.mediaDevices가 undefined,
   * 별도 시도인 <input capture> 방식은 실제 앱 크래시까지 유발해 긴급 롤백된 이력이 있음)
   * 이 경로를 쓰지 않는다 — 일반 모바일/데스크톱 브라우저(Safari, Chrome 등 직접 접속)
   * 전용. 네이티브 앱에서는 marketBarcodeNativeScanSupported()의 별도 브릿지 경로를 쓴다. */
  function marketBarcodeScanSupported() {
    try {
      if (typeof window.isStelvioNativeApp === 'function' && window.isStelvioNativeApp()) return false;
      return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    } catch (e) {
      return false;
    }
  }

  /** 네이티브 앱 WebView 전용 스캔 경로 지원 여부 — 페이지 내 getUserMedia 대신 네이티브
   * 카메라 화면을 호출하는 브릿지(marketBarcodeBridgeOpenScanner)를 쓴다. 오픈라이딩
   * 주소록 브릿지(openRidingBridgeOpenAddressBook)와 동일하게 Android JSObject·iOS
   * WKWebView messageHandlers·stelvio:// 커스텀 스킴 3단 폴백을 시도하므로, 이 값은
   * "네이티브 앱으로 판별됐다"는 것 이상은 보장하지 않는다 — 실제 브릿지 미구현 시
   * marketBarcodeBridgeOpenScanner()가 조용히 아무 효과 없이 끝나고 사용자는 직접 입력으로
   * 폴백해야 한다(네이티브 쪽 구현은 별도 작업). */
  function marketBarcodeNativeScanSupported() {
    try {
      return !!(typeof window.isStelvioNativeApp === 'function' && window.isStelvioNativeApp());
    } catch (e) {
      return false;
    }
  }

  function marketBarcodeScanBtnHtml(orderId, target) {
    if (!marketBarcodeScanSupported() && !marketBarcodeNativeScanSupported()) return '';
    return '<button type="button" class="market-barcode-scan-btn" data-order-id="' + orderId + '" data-scan-target="' + target + '" aria-label="바코드로 송장번호 스캔">' + MARKET_BARCODE_ICON_SVG + '</button>';
  }

  /** 거래 진행 6단계 — 직거래(DIRECT_DEAL)는 안전결제·택배 배송 개념이 없어 예약(RESERVED)
   * 시점에 2~5단계가 한꺼번에 완료되는 것으로 취급한다(대면 거래는 앱이 중간 과정을 추적하지 않음). */
  var MARKET_DEAL_STEPS = [
    { icon: 'deal', label: '구매협상' },
    { icon: 'bank', label: '입금확인' },
    { icon: 'delivery1', label: '택배접수' },
    { icon: 'delivery2', label: '배송중' },
    { icon: 'delivery3', label: '배송완료' },
    { icon: 'delivery4', label: '구매확정' },
  ];

  // "배송중"·"구매확정 대기"처럼 실제로 지금 진행 중인 단계는 done(완료)이 아니라
  // active(진행중 — 점선 테두리+펄스)로 표시해야 한다. 이전엔 "다음에 아직 안 끝난 단계"를
  // 무조건 active로 잡는 단순 컷오프 방식이라, 배송중일 때 정작 배송중 아이콘은 완료로
  // 채워지고 아직 시작도 안 한 배송완료 아이콘이 대신 깜빡이는 오해를 낳았다 — 각 단계의
  // 상태를 실제 의미에 맞게 개별적으로 판정한다.
  function marketDealStepStates(order) {
    var isDirect = order.deal_type === 'DIRECT_DEAL';
    var status = order.escrow_status;
    var negoState = 'done'; // 주문이 존재하는 시점엔 가격이 이미 합의된 상태

    if (isDirect) {
      // 직거래는 안전결제·택배 배송 개념이 없어 입금확인~배송완료(2~5단계)를 실제로 거치지
      // 않는다 — 마치 진행된 것처럼 채워 보이지 않도록 비활성(회색) 아이콘으로 표시하되,
      // 거래 자체는 이어졌음을 보여주기 위해 연결선은 완료 단계와 동일한 오렌지로 유지한다
      // (skipped 상태 — CSS는 .market-deal-step--skipped:not(:first-child)::before만
      // 오렌지로 지정하고 아이콘·라벨은 기본(pending) 회색 스타일을 그대로 물려받는다).
      var confirmedStateDirect = status === 'CONFIRMED' ? 'done' : 'active';
      return [negoState, 'skipped', 'skipped', 'skipped', 'skipped', confirmedStateDirect];
    }

    var paidDone = status === 'PAID' || status === 'CONFIRMED';
    var shippedDone = !!order.tracking_number;
    var deliveredDone = order.delivery_status === 'DELIVERED';
    var confirmedDone = status === 'CONFIRMED';

    // 2026-10-27: 송장만 입력되고 택배사 집하 전(또는 배송 조회 대기)이면 '택배접수'까지만 완료로 표시.
    // 집하(PICKED_UP)·배송중 등 실제 이동이 조회되면 그때 '배송중'을 진행중으로.
    var ds = String(order.delivery_status || '').toUpperCase();
    var awaitingPickup = shippedDone && !deliveredDone && (ds === 'REGISTERED' || ds === 'PENDING' || ds === 'PICKUP_READY' || ds === 'UNKNOWN' || ds === '');

    var paidState = paidDone ? 'done' : 'active';
    var shippedState = !paidDone ? 'pending' : shippedDone ? 'done' : 'active';
    // 송장 등록 후 배송완료 전까지는 "배송중"이 지금 실제로 진행되는 단계(집하 전이면 아직 대기).
    var transitState = !shippedDone || awaitingPickup ? 'pending' : deliveredDone ? 'done' : 'active';
    var deliveredState = !shippedDone ? 'pending' : deliveredDone ? 'done' : 'pending';
    // 반품이 신청된 이후로는 구매확정이 더 이상 진행될 수 없는 경로이므로(반품이 최종 종료를
    // 대신함) "구매확정" 단계를 다른 완료 단계와 동일한 done 스타일로 표시하되 라벨만
    // marketDealStepsHtml에서 "구매취소"로 바꾼다.
    var confirmedState = order.return_status
      ? 'done'
      : (!deliveredDone ? 'pending' : confirmedDone ? 'done' : 'active');

    return [negoState, paidState, shippedState, transitState, deliveredState, confirmedState];
  }

  // CSS의 dashed 테두리는 점 개수를 지정할 수 없어(브라우저가 굵기 기준으로 자동 계산),
  // 진행중(active) 단계는 SVG 원 stroke-dasharray로 정확히 20개 점선을 그린다.
  // 원 지름 34px(반지름 16) 기준 둘레 ≈ 100.5px → 점 20개+칸 20개 = 40구간, 구간당 ≈ 2.51px.
  var MARKET_DEAL_STEP_ACTIVE_RING_SVG =
    '<svg class="market-deal-step__active-ring" viewBox="0 0 34 34" aria-hidden="true">' +
    '<circle cx="17" cy="17" r="16" fill="none" stroke="#ea580c" stroke-width="2" stroke-dasharray="2.51 2.51"></circle>' +
    '</svg>';

  /** 반품 진행 스텝바 전용 — 위 오렌지 링과 동일한 형태에 색상만 파란 톤(#2563eb)으로 적용. */
  var MARKET_RETURN_STEP_ACTIVE_RING_SVG =
    '<svg class="market-deal-step__active-ring" viewBox="0 0 34 34" aria-hidden="true">' +
    '<circle cx="17" cy="17" r="16" fill="none" stroke="#2563eb" stroke-width="2" stroke-dasharray="2.51 2.51"></circle>' +
    '</svg>';

  function marketDealStepsHtml(order) {
    var states = marketDealStepStates(order);
    return '<div class="market-deal-steps">' +
      MARKET_DEAL_STEPS.map(function (step, i) {
        var state = states[i];
        var label = (i === MARKET_DEAL_STEPS.length - 1 && order.return_status) ? '구매취소' : step.label;
        return '<div class="market-deal-step market-deal-step--' + state + '">' +
          '<div class="market-deal-step__icon-wrap">' +
            (state === 'active' ? MARKET_DEAL_STEP_ACTIVE_RING_SVG : '') +
            '<img class="market-deal-step__icon" src="assets/img/' + step.icon + '.svg" alt="" />' +
          '</div>' +
          '<span class="market-deal-step__label">' + label + '</span>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  /** 반품 진행 6단계 — return_status(REQUESTED→ADDRESS_SET→…→COMPLETED)가 안전거래
   * escrow_status와 완전히 독립적으로 진행되므로, 위의 거래 6단계와 별개의 스텝바로 표시한다.
   * 이의제기(DISPUTED)는 별도 아이콘 없이 "반품확인" 단계가 보류(active)된 상태로 취급한다. */
  var MARKET_RETURN_STEPS = [
    { icon: 'return', label: '반품신청' },
    { icon: 'address', label: '주소입력' },
    { icon: 'delivery1', label: '택배접수' },
    { icon: 'delivery2', label: '배송중' },
    { icon: 'delivery3', label: '배송완료' },
    { icon: 'delivery4', label: '반품확인' },
  ];

  function marketReturnStepStates(order) {
    var rs = order.return_status;
    var requestedDone = !!rs;
    var addressDone = rs === 'ADDRESS_SET' || rs === 'DELIVERED' || rs === 'DISPUTED' || rs === 'COMPLETED';
    var shippedDone = !!order.return_tracking_number;
    var deliveredDone = rs === 'DELIVERED' || rs === 'DISPUTED' || rs === 'COMPLETED';
    var completedDone = rs === 'COMPLETED';

    var requestedState = requestedDone ? 'done' : 'pending';
    var addressState = !requestedDone ? 'pending' : addressDone ? 'done' : 'active';
    var shippedState = !addressDone ? 'pending' : shippedDone ? 'done' : 'active';
    var transitState = !shippedDone ? 'pending' : deliveredDone ? 'done' : 'active';
    var deliveredState = !shippedDone ? 'pending' : deliveredDone ? 'done' : 'pending';
    var completedState = !deliveredDone ? 'pending' : completedDone ? 'done' : 'active';

    return [requestedState, addressState, shippedState, transitState, deliveredState, completedState];
  }

  function marketReturnStepsHtml(order) {
    var states = marketReturnStepStates(order);
    return '<div class="market-deal-steps market-deal-steps--return">' +
      MARKET_RETURN_STEPS.map(function (step, i) {
        var state = states[i];
        return '<div class="market-deal-step market-deal-step--' + state + '">' +
          '<div class="market-deal-step__icon-wrap">' +
            (state === 'active' ? MARKET_RETURN_STEP_ACTIVE_RING_SVG : '') +
            '<img class="market-deal-step__icon" src="assets/img/' + step.icon + '.svg" alt="" />' +
          '</div>' +
          '<span class="market-deal-step__label">' + step.label + '</span>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  /** 구매자 또는 판매자 — 이의제기(DISPUTED) 상태에서 "합의완료" 인라인 버튼/대기 상태 표시.
   * 본인이 이미 합의했다면 비활성 버튼으로 상대방 확인 대기 중임을 알린다. */
  function marketReturnAgreeHtml(o, isBuyer) {
    var agreed = isBuyer ? o.return_dispute_agreed_by_buyer : o.return_dispute_agreed_by_seller;
    if (agreed) {
      return '<button type="button" class="market-btn market-btn--disabled" disabled>합의완료(상대방 확인 대기 중)</button>';
    }
    return '<button type="button" class="market-btn market-btn--primary market-return-agree-btn" data-order-id="' + o.id + '">합의완료</button>';
  }

  /** 구매자가 반품 택배사/송장번호를 입력하는 폼 — marketDeliveryFormHtml과 동일 구조를
   * return_* 컬럼·전용 클래스로 재사용한다(제출 시 market-set-return-tracking 호출). */
  function marketReturnDeliveryFormHtml(o, isEdit) {
    var selectedCourier = isEdit ? o.return_courier_code : '';
    return '<div class="market-delivery-form market-return-delivery-form' + (isEdit ? ' is-hidden' : '') + '" data-order-id="' + o.id + '">' +
      '<select class="market-form-select market-return-delivery-courier-select">' +
        MARKET_COURIER_OPTIONS.map(function (c) {
          return '<option value="' + c.code + '"' + (c.code === selectedCourier ? ' selected' : '') + '>' + escapeHtml(c.name) + '</option>';
        }).join('') +
      '</select>' +
      '<div class="market-tracking-input-row">' +
        '<input type="text" inputmode="numeric" class="market-form-input market-return-delivery-tracking-input" placeholder="반품 송장번호(숫자만)" value="' + escapeHtml(isEdit ? o.return_tracking_number : '') + '" />' +
        marketBarcodeScanBtnHtml(o.id, 'return') +
      '</div>' +
      '<div class="market-delivery-form__actions">' +
        '<button type="button" class="market-btn market-btn--outline market-return-delivery-submit-btn" data-order-id="' + o.id + '">' + (isEdit ? '수정 완료' : '반품 송장번호 등록') + '</button>' +
        (isEdit ? '<button type="button" class="market-btn market-btn--outline market-return-delivery-edit-cancel-btn" data-order-id="' + o.id + '">취소</button>' : '') +
      '</div>' +
    '</div>';
  }

  function marketReturnTrackingInfoLineHtml(o) {
    return '<span class="market-delivery-info__label">반품 송장정보 : </span>' +
      '<span class="market-delivery-info__value">' +
        escapeHtml(o.return_courier_name || o.return_courier_code || '') + ' / ' + escapeHtml(o.return_tracking_number) +
      '</span>';
  }

  /** 판매자가 "반품 확인" 클릭 후 반품받을 주소를 입력하는 폼 — 대회 참가신청의 Daum
   * 우편번호 embed 로직(openDaumPostcode)을 그대로 재사용한다. */
  function marketReturnAddressFormHtml(o) {
    return '<div class="market-return-address" data-order-id="' + o.id + '">' +
      '<button type="button" class="market-btn market-btn--outline market-return-confirm-btn" data-order-id="' + o.id + '">반품 확인</button>' +
      '<div class="market-return-address-form is-hidden" data-order-id="' + o.id + '">' +
        '<div class="market-address-search-row">' +
          '<input type="text" class="market-form-input market-return-zip" placeholder="우편번호" readonly />' +
          '<button type="button" class="market-btn market-btn--outline market-return-zip-search-btn" data-order-id="' + o.id + '">주소 검색</button>' +
        '</div>' +
        '<input type="text" class="market-form-input market-return-address1" placeholder="주소" readonly />' +
        '<input type="text" class="market-form-input market-return-address2" placeholder="상세주소" />' +
        '<button type="button" class="market-btn market-btn--primary market-return-address-submit-btn" data-order-id="' + o.id + '">주소 등록</button>' +
      '</div>' +
    '</div>';
  }

  /** 판매자 화면(내 상품 거래내역) — 반품 진행 카드. return_status가 있을 때만 표시된다. */
  function marketSellerReturnHtml(o) {
    if (!o.return_status) return '';
    var body = '';
    if (o.return_status === 'REQUESTED') {
      body = marketReturnAddressFormHtml(o);
    } else if (o.return_status === 'ADDRESS_SET') {
      body =
        '<div class="market-delivery-info">반품 받을 주소 : ' +
          escapeHtml('(' + (o.return_address_zip || '') + ') ' + (o.return_address1 || '') + ' ' + (o.return_address2 || '')) +
        '</div>' +
        '<div class="market-delivery-info">구매자의 반품 송장 등록을 기다리는 중입니다.</div>';
    } else if (o.return_status === 'DELIVERED') {
      var deadlineIso = o.return_delivered_at ? new Date(new Date(o.return_delivered_at).getTime() + 72 * 3600 * 1000).toISOString() : null;
      var timerHtml = deadlineIso
        ? '<div class="market-due-line">자동 반품완료까지 : <span class="market-due-countdown market-tx-row__due" data-va-due="' + escapeHtml(deadlineIso) + '">' + escapeHtml(marketFormatRemaining(deadlineIso)) + '</span></div>'
        : '';
      body =
        '<div class="market-delivery-info">' +
          '<div>' + marketReturnTrackingInfoLineHtml(o) + '</div>' +
          timerHtml +
        '</div>' +
        '<div class="market-detail-actions market-return-actions">' +
          '<button type="button" class="market-btn market-btn--primary market-return-complete-btn" data-order-id="' + o.id + '">반품완료</button>' +
          '<button type="button" class="market-btn market-btn--outline market-return-dispute-btn" data-order-id="' + o.id + '">이의제기</button>' +
        '</div>';
    } else if (o.return_status === 'DISPUTED') {
      body =
        '<div class="market-delivery-info market-return-dispute-notice">이의제기 중입니다. 구매자와 합의 후 [합의완료]를 눌러주세요.</div>' +
        marketReturnAgreeHtml(o, false);
    } else if (o.return_status === 'COMPLETED') {
      body = '<div class="market-delivery-info market-return-complete-notice">반품이 완료되어 구매자에게 환불되었습니다.</div>';
    }
    return '<div class="market-nego-divider"></div>' +
      '<p class="market-order-history__title--deal-status">반품 진행 상태</p>' +
      marketReturnStepsHtml(o) +
      body;
  }

  /** 구매자 화면(거래 진행 상태) — 반품 진행 카드. return_status가 있을 때만 표시된다. */
  function marketBuyerReturnHtml(o) {
    if (!o.return_status) return '';
    var body = '';
    if (o.return_status === 'REQUESTED') {
      body = '<div class="market-delivery-info">판매자가 반품 받으실 주소를 등록하면 반품 송장을 입력할 수 있습니다.</div>';
    } else if (o.return_status === 'ADDRESS_SET' || o.return_status === 'DELIVERED') {
      var addrHtml = '<div class="market-delivery-info">' +
        '<span class="market-delivery-info__label">반품 주소 : </span>' +
        '<span class="market-delivery-info__value">' +
          escapeHtml('(' + (o.return_address_zip || '') + ') ' + (o.return_address1 || '') + ' ' + (o.return_address2 || '')) +
        '</span>' +
      '</div>';
      var trackingHtml;
      if (o.return_tracking_number) {
        trackingHtml =
          '<div class="market-delivery-info" data-order-id="' + o.id + '">' +
            '<div class="market-delivery-info__row">' +
              '<span class="market-delivery-info__text">' + marketReturnTrackingInfoLineHtml(o) + '</span>' +
              '<button type="button" class="market-deal-contact-btn market-return-delivery-edit-btn" data-order-id="' + o.id + '" aria-label="반품 송장정보 수정">' + MARKET_EDIT_ICON_SVG + '</button>' +
            '</div>' +
          '</div>' +
          marketReturnDeliveryFormHtml(o, true);
      } else {
        trackingHtml = marketReturnDeliveryFormHtml(o, false);
      }
      var timerHtml = '';
      if (o.return_status === 'DELIVERED' && o.return_delivered_at) {
        var deadlineIso2 = new Date(new Date(o.return_delivered_at).getTime() + 72 * 3600 * 1000).toISOString();
        timerHtml = '<div class="market-delivery-info market-due-line">판매자 확인 대기(자동 환불까지) : <span class="market-due-countdown market-tx-row__due" data-va-due="' + escapeHtml(deadlineIso2) + '">' + escapeHtml(marketFormatRemaining(deadlineIso2)) + '</span></div>';
      }
      body = addrHtml + trackingHtml + timerHtml;
    } else if (o.return_status === 'DISPUTED') {
      body =
        '<div class="market-delivery-info market-return-dispute-notice">판매자가 이의제기하여 대금 지급이 보류되었습니다. 합의가 완료되면 환불됩니다.</div>' +
        marketReturnAgreeHtml(o, true);
    } else if (o.return_status === 'COMPLETED') {
      body = '<div class="market-delivery-info market-return-complete-notice">반품이 완료되어 환불되었습니다.</div>';
    }
    return '<div class="market-nego-divider"></div>' +
      '<p class="market-order-history__title--deal-status">반품 진행 상태</p>' +
      marketReturnStepsHtml(o) +
      body;
  }

  /** 상대방(구매자/판매자) 정보 + 전화·문자·신고 바로가기 카드 — 연락처가 아직 공개되지 않은
   * 단계(marketOrderRevealsPhone 이전)에서는 통화/문자 버튼 없이 아바타+이름만 표시한다.
   * 신고 버튼은 targetUserId가 있으면(=상대방 uid를 알 수 있는 컨텍스트) 연락처 공개 여부와
   * 무관하게 항상 노출한다 — 연락이 끊긴 사기 의심 상황이야말로 신고가 필요한 경우이기 때문. */
  /** 통화·문자·신고 버튼 아래 오렌지색 라벨을 붙이는 공통 래퍼 — 버튼 자체는 그대로 두고
   * 세로로 버튼+라벨을 쌓는다. */
  function marketDealContactItemHtml(btnHtml, label) {
    return '<div class="market-deal-contact-item">' + btnHtml + '<span class="market-deal-contact-label">' + escapeHtml(label) + '</span></div>';
  }

  function marketCounterpartCardHtml(avatarUrl, name, phone, disabled, targetUserId, itemId) {
    var phoneFormatted = marketFormatPhone(phone);
    var digitsOnly = phoneFormatted.replace(/[^0-9]/g, '');
    var contactHtml = '';
    if (digitsOnly && disabled) {
      // 거래완료(구매확정) 후에는 더 이상 연락을 조율할 필요가 없으므로 전화·문자 버튼을
      // 비활성 표시로 전환한다(카드 자체는 유지).
      contactHtml =
        marketDealContactItemHtml('<span class="market-deal-contact-btn market-deal-contact-btn--disabled" aria-hidden="true">' + MARKET_CALL_ICON_SVG + '</span>', '통화') +
        marketDealContactItemHtml('<span class="market-deal-contact-btn market-deal-contact-btn--disabled" aria-hidden="true">' + MARKET_SMS_ICON_SVG + '</span>', '문자');
    } else if (digitsOnly) {
      contactHtml =
        marketDealContactItemHtml('<a class="market-deal-contact-btn" href="tel:' + digitsOnly + '" aria-label="전화 걸기">' + MARKET_CALL_ICON_SVG + '</a>', '통화') +
        marketDealContactItemHtml('<a class="market-deal-contact-btn" href="sms:' + digitsOnly + '" aria-label="문자 보내기">' + MARKET_SMS_ICON_SVG + '</a>', '문자');
    }
    var reportHtml = targetUserId
      ? marketDealContactItemHtml('<button type="button" class="market-deal-contact-btn market-deal-contact-btn--report" data-report-target="' + escapeHtml(targetUserId) + '" data-report-item="' + escapeHtml(itemId || '') + '" aria-label="신고하기"><img src="assets/img/problem.svg" alt="" /></button>', '신고')
      : '';
    var actionsHtml = (contactHtml || reportHtml) ? ('<div class="market-deal-contact-card__actions">' + contactHtml + reportHtml + '</div>') : '';
    return '<div class="market-deal-contact-card">' +
      '<img class="market-deal-contact-card__avatar" src="' + escapeHtml(avatarUrl) + '" alt="" />' +
      // 2026-10-27: 연락처가 공개된 단계(입금확인 이후)면 이름 옆에 전화번호도 표시
      '<span class="market-deal-contact-card__name">' + escapeHtml(name) +
        (digitsOnly && !disabled ? ' <span class="market-deal-contact-card__phone">(' + escapeHtml(phoneFormatted) + ')</span>' : '') + // 구매확정 후(disabled)엔 번호 숨김
      '</span>' +
      actionsHtml +
    '</div>';
  }

  /** 연결된 주문이 입금완료(PAID) 이후 단계인지 — 이 단계부터는 수락된 가격 조정을
   * 취소해도 이미 그 가격으로 결제까지 끝난 뒤라 의미가 없으므로 취소 버튼을 숨긴다. */
  function marketNegoOrderPastPayment(escrowStatus) {
    return escrowStatus === 'PAID' || escrowStatus === 'CONFIRMED';
  }

  /** 아직 주문으로 이어지지 않은 가격 조정 요청 — 어떤 구매자인지 특정할 상대방 카드가
   * 아직 없으므로 이름을 함께 표시(요청당 1행, item+buyer 유니크). */
  function marketNegoRowHtml(r) {
    var bp = r.buyerProfile;
    var bName = marketSellerDisplayName(bp);
    var bAvatar = (bp && bp.profile_image_url) || 'assets/img/profile-placeholder.svg';
    return '<div class="market-nego-divider"></div>' +
      '<div class="market-tx-row">' +
        '<img class="market-tx-row__avatar" src="' + escapeHtml(bAvatar) + '" alt="" />' +
        '<span class="market-tx-row__name">' + escapeHtml(bName) + '</span>' +
        '<span class="market-tx-row__amount">조정 가격 : ' + formatPrice(r.requested_price) + '원</span>' +
        marketNegoActionHtml(r) +
      '</div>';
  }

  /** 이미 주문이 있는 구매자의 가격 조정 요청 — 위쪽 거래 상대 정보 카드가 이미 구매자를
   * 알려주므로 아바타·이름 없이, 아래 입금 금액 행과 동일한 형식(label : 값 + 상태)으로 표시.
   * readOnly=true면 수락/거절 버튼 없이 상태 배지만 표시 — 구매자 본인 화면(거래 진행 상태)에서
   * 재사용할 때 판매자 전용 버튼이 노출되지 않도록 한다. hideCancelBtn=true면(연결된 주문이
   * 입금완료 이후 단계) 수락됨 취소 버튼도 함께 숨긴다. */
  function marketNegoAmountRowHtml(r, readOnly, hideCancelBtn) {
    return '<div class="market-deal-amount-row">' +
      '<span class="market-tx-row__amount">' +
        '<span class="market-delivery-info__label">조정 가격 : </span>' +
        '<span class="market-delivery-info__value">' + formatPrice(r.requested_price) + '원</span>' +
      '</span>' +
      (readOnly ? marketNegoStatusOnlyHtml(r, hideCancelBtn) : marketNegoActionHtml(r, hideCancelBtn)) +
    '</div>';
  }

  /** 수락됨 상태에는 구매자·판매자 누구나 누를 수 있는 취소 버튼을 함께 붙인다(변심 등으로
   * 더 이상 그 조정가로 거래하지 않기로 한 경우) — 이 함수가 구매자 readOnly 뷰와 판매자
   * 뷰(marketNegoActionHtml의 비-PENDING 분기) 양쪽에서 공용으로 쓰이므로 한 곳만 고치면
   * 양쪽 화면에 동시에 반영된다. hideCancelBtn=true면(연결된 주문이 이미 입금완료(PAID) 이후
   * 단계) "수락됨" 배지는 그대로 두고 취소 버튼만 숨긴다 — 취소는 입금완료 전까지만 허용된다
   * (서버 RPC도 진행 중인 주문이 있으면 어차피 거부하지만, 버튼 자체를 노출하지 않아 혼란을
   * 없앤다). 연결된 주문이 없는 컨텍스트(주문 이전 네고 목록 등)에서는 hideCancelBtn을 넘기지
   * 않으므로 기존과 동일하게 계속 노출된다. */
  function marketNegoStatusOnlyHtml(r, hideCancelBtn) {
    if (r.status === 'PENDING') {
      return '<span class="market-nego-request-status market-nego-request-status--pending">대기 중</span>';
    }
    if (r.status === 'ACCEPTED') {
      return '<span class="market-nego-accepted-wrap">' +
        '<span class="market-nego-request-status market-nego-request-status--accepted">수락됨</span>' +
        (hideCancelBtn ? '' : '<button type="button" class="market-nego-cancel-btn" data-nego-id="' + r.id + '">취소</button>') +
      '</span>';
    }
    if (r.status === 'CANCELLED') {
      return '<span class="market-nego-request-status market-nego-request-status--cancelled">취소됨</span>';
    }
    return '<span class="market-nego-request-status market-nego-request-status--rejected">거절</span>';
  }

  function marketNegoActionHtml(r, hideCancelBtn) {
    if (r.status === 'PENDING') {
      return '<div class="market-tx-row__actions">' +
        '<button type="button" class="market-nego-accept-btn" data-nego-id="' + r.id + '">수락</button>' +
        '<button type="button" class="market-nego-reject-btn" data-nego-id="' + r.id + '">거절</button>' +
      '</div>';
    }
    return marketNegoStatusOnlyHtml(r, hideCancelBtn);
  }

  // ───────────────────────── 홈/목록 화면 ─────────────────────────

  /** 원형 아이콘 아래 카테고리명을 붙인다 — 라벨 너비를 원 지름(40px)으로 제한해 원 폭보다
   * 커지지 않게 하고, 혹시 모를 긴 이름 대비 ellipsis로 안전하게 자른다(market-subtab__label). */
  function subCategoryButtonHtml(label, iconHtml, dataSub, isActive) {
    return '<button type="button" class="market-subtab' + (isActive ? ' active' : '') +
      '" data-sub="' + escapeHtml(dataSub) + '" aria-label="' + escapeHtml(label) + '" title="' + escapeHtml(label) + '">' +
      '<span class="market-subtab__icon-wrap">' + iconHtml + '</span>' +
      '<span class="market-subtab__label">' + escapeHtml(label) + '</span>' +
    '</button>';
  }

  /** "전체"(빈 문자열 키)를 포함한 정식 순서 — 이 순서를 기준으로 매번 다시 회전시킨다
   * (직전 화면 순서가 아니라 항상 이 고정 순서에서 회전해야 "전체→완차→...→용품"이
   * 그대로 순환하는 것처럼 보인다). */
  function getCanonicalSubCategoryKeys(cat) {
    var subs = SUB_CATEGORIES[cat] || [];
    return [''].concat(subs.map(function (s) { return s.label; }));
  }

  /** 선택된 키가 맨 앞에 오도록 정식 순서를 회전(순환)한다. */
  function getRotatedSubCategoryOrder(cat, selectedKey) {
    var keys = getCanonicalSubCategoryKeys(cat);
    var idx = keys.indexOf(selectedKey);
    if (idx <= 0) return keys;
    return keys.slice(idx).concat(keys.slice(0, idx));
  }

  var marketSubTabsLastRenderedCategory = null;

  function renderSubCategoryTabs() {
    var wrap = document.getElementById('marketSubCategoryTabs');
    if (!wrap) return;
    var subs = SUB_CATEGORIES[homeState.category] || [];
    var byLabel = {};
    subs.forEach(function (s) { byLabel[s.label] = s; });

    // FLIP 1단계: 재배치 전 각 항목의 현재 화면 위치를 key(data-sub)별로 기록.
    // 종목(CYCLE/RUN) 자체가 바뀌는 경우엔 같은 라벨("의류"/"용품")이 우연히 겹쳐도
    // 서로 다른 항목이므로 애니메이션을 걸지 않는다.
    var categoryChanged = marketSubTabsLastRenderedCategory !== null && marketSubTabsLastRenderedCategory !== homeState.category;
    var oldRects = {};
    if (!categoryChanged) {
      Array.prototype.forEach.call(wrap.querySelectorAll('.market-subtab'), function (btn) {
        oldRects[btn.getAttribute('data-sub')] = btn.getBoundingClientRect();
      });
    }
    marketSubTabsLastRenderedCategory = homeState.category;

    var order = homeState.subCategoryRotateEnabled
      ? getRotatedSubCategoryOrder(homeState.category, homeState.subCategory)
      : getCanonicalSubCategoryKeys(homeState.category);
    var html = order.map(function (key) {
      var s = key === '' ? null : byLabel[key];
      var label = key === '' ? '전체' : (s ? s.label : key);
      return subCategoryButtonHtml(label, subCategoryIconHtml(s), key, homeState.subCategory === key);
    }).join('');
    wrap.innerHTML = html;
    wrap.scrollLeft = 0;

    // FLIP 2단계: 새 위치를 측정해 이전 위치와의 차이만큼 즉시 되돌려놓은 뒤(트랜지션 없이),
    // 다시 0으로 되돌아가게 해 실제로는 순간이동한 DOM이 미끄러져 이동한 것처럼 보이게 한다.
    Array.prototype.forEach.call(wrap.querySelectorAll('.market-subtab'), function (btn) {
      var key = btn.getAttribute('data-sub');
      var oldRect = oldRects[key];
      if (!oldRect) return;
      var newRect = btn.getBoundingClientRect();
      var delta = oldRect.left - newRect.left;
      if (!delta) return;
      btn.style.transition = 'none';
      btn.style.transform = 'translateX(' + delta + 'px)';
      void btn.offsetWidth;
      btn.style.transition = '';
      btn.style.transform = '';
    });

    Array.prototype.forEach.call(wrap.querySelectorAll('.market-subtab'), function (btn) {
      btn.onclick = function () {
        homeState.subCategory = btn.getAttribute('data-sub') || '';
        renderSubCategoryTabs();
        reloadMarketHomeList();
      };
    });
  }

  // content-visibility:auto(.market-card, 아래 CSS)는 화면 밖 카드의 레이아웃을 건너뛰어
  // 스크롤 발열을 낮추지만, 목록 진입 직후(스크롤 전) 곧바로 탭하는 상위 몇 장은 아직 브라우저가
  // "화면 안"으로 확정하기 전인 짧은 시점이 있어 WebKit(iOS Safari)에서 히트 테스트가 어긋나
  // 탭이 씹히는 사례가 있었다(2번째 카드 상품명 클릭 불량, 2026-09 실사례 — contain-intrinsic-size
  // 보정만으로는 해결 안 됨). 처음부터 항상 화면에 보이는 상위 카드는 아예 content-visibility
  // 최적화 대상에서 제외해(market-card--eager) 이 문제 자체를 원천 차단한다 — 성능 이점은 목록
  // 아래쪽 수백 장에서만 의미가 크므로 상위 몇 장을 제외해도 체감 차이는 없다.
  var MARKET_CARD_EAGER_COUNT = 12;

  var MARKET_THUMB_SINCE_MS = 1792711740000; // 썸네일 저장 시작 시각(2026-10-23 배포)
  /** 목록 카드용 썸네일 주소(올릴 때 함께 저장한 '_t.jpg', marketService.marketThumbUrl 과 같은 규칙) — 없으면 onerror 로 원본 */
  function marketThumbUrl(url) {
    var u = String(url || '');
    if (u.indexOf('/market-images/') < 0 || /_t\.jpg$/i.test(u)) return u;
    // 썸네일은 이 기능 배포 이후 올린 사진에만 있다(파일 이름의 업로드 시각으로 판단) — 예전 사진은 원본 그대로
    var m = /_(\d{13})\.jpg$/i.exec(u);
    if (!m || Number(m[1]) < MARKET_THUMB_SINCE_MS) return u;
    return u.replace(/\.jpg$/i, '_t.jpg');
  }

  function marketItemCardHtml(item, activeOrderIds, eager) {
    var full = (item.images && item.images[0]) || 'assets/img/profile-placeholder.svg';
    var img = marketThumbUrl(full);
    var isFav = homeState.favoriteIds.has(item.id);
    var soldClass = item.status === 'SOLD' ? ' market-card--sold' : '';
    var eagerClass = eager ? ' market-card--eager' : '';
    var viewCount = Number(item.view_count) || 0;
    var favCount = Number(item.__favoriteCount) || 0;
    var hasActiveRequest = !!(activeOrderIds && activeOrderIds.has(item.id));
    var isFraudReported = homeState.blockedSellerIds.has(item.user_id);
    return (
      '<div class="market-card' + soldClass + eagerClass + '" data-item-id="' + item.id + '">' +
        '<div class="market-card__img-wrap">' +
          '<img class="market-card__img" src="' + escapeHtml(img) + '"' +
            (img !== full ? ' data-full="' + escapeHtml(full) + '" onerror="this.onerror=null;this.src=this.getAttribute(\'data-full\')"' : '') +
            ' alt="" loading="lazy" decoding="async" />' +
          statusBadgeHtml(item.status) +
          (isFraudReported ? '<span class="market-badge market-badge--fraud">사기 피해 접수</span>' : '') +
          (hasActiveRequest ? '<span class="market-card__request-dot" aria-label="거래 요청 있음" title="거래 요청이 있습니다"></span>' : '') +
          '<button type="button" class="market-card__heart" data-fav-toggle="' + item.id + '" aria-label="관심상품">' +
            (isFav ? '♥' : '♡') +
          '</button>' +
        '</div>' +
        '<div class="market-card__info">' +
          '<div class="market-card__title">' + escapeHtml(item.title) + '</div>' +
          '<div class="market-card__price">' + formatPrice(item.price) + '원' + marketCardDiscountBadgeHtml(item) + '</div>' +
          '<div class="market-card__condition">' + escapeHtml(item.condition || '') + '</div>' +
          '<div class="market-card__stats">' +
            MARKET_EYE_ICON_SVG + '<span>' + viewCount + '</span>' +
            MARKET_HEART_ICON_SVG + '<span class="market-card__fav-count">' + favCount + '</span>' +
            marketRatingNumericHtml(item.__sellerRatingAvg) +
          '</div>' +
          '<div class="market-card__date">' + escapeHtml(marketFormatDate(item.created_at)) + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  // 더보기(append) 시 새로 받아온 페이지(newItems)만 카드로 만들어 붙인다 — 이전에는 매번
  // homeState.items(누적 전체 목록)를 통째로 다시 append해서 "더보기"를 누를수록 카드가
  // 60→180→360→600개로 중복 누적되며(스크롤 시 화면 발열의 주요 원인) DOM/이미지 디코딩
  // 비용이 제곱으로 커졌다.
  function renderMarketGrid(append, newItems) {
    var grid = document.getElementById('marketItemGrid');
    if (!grid) return;
    if (!append) {
      var html = homeState.items.map(function (item, i) {
        return marketItemCardHtml(item, homeState.activeOrderIds, i < MARKET_CARD_EAGER_COUNT);
      }).join('');
      grid.innerHTML =
        html ||
        (homeState.keyword
          ? '<div class="market-empty">\'' + escapeHtml(homeState.keyword) + '\'에 대한 검색 결과가 없습니다.</div>'
          : '<div class="market-empty">등록된 상품이 없습니다.</div>');
    } else {
      var alreadyRendered = homeState.items.length - (newItems || []).length;
      var appendHtml = (newItems || []).map(function (item, i) {
        return marketItemCardHtml(item, homeState.activeOrderIds, (alreadyRendered + i) < MARKET_CARD_EAGER_COUNT);
      }).join('');
      if (appendHtml) grid.insertAdjacentHTML('beforeend', appendHtml);
    }
    wireMarketGridEvents(grid);
    var moreBtn = document.getElementById('marketLoadMoreBtn');
    if (moreBtn) moreBtn.style.display = homeState.hasMore ? 'block' : 'none';
  }

  // 카드 클릭/찜 버튼을 그리드 컨테이너 하나에만 위임 바인딩한다 — 기존에는 카드마다
  // addEventListener를 새로 추가해서, "더보기"로 그리드가 커질 때마다 이전 카드에도 리스너가
  // 누적되어(카드 1개당 클릭 시 상세 조회가 N번 중복 실행) 불필요한 네트워크 요청과 렌더링이
  // 반복되는 원인이 됐다. 컨테이너 엘리먼트당 한 번만 바인딩되도록 플래그로 가드한다.
  function wireMarketGridEvents(scope) {
    if (scope.__marketGridClickWired) return;
    scope.__marketGridClickWired = true;
    scope.addEventListener('click', function (e) {
      var favBtn = e.target.closest('[data-fav-toggle]');
      if (favBtn) {
        e.stopPropagation();
        handleFavoriteToggle(favBtn.getAttribute('data-fav-toggle'), favBtn);
        return;
      }
      var card = e.target.closest('.market-card');
      if (card) openMarketItemDetail(card.getAttribute('data-item-id'));
    });
  }

  /** 카드 하단 통계(찜 카운트) 표시를 delta만큼 조정 — DOM(현재 목록에 렌더된 카드)과
   * homeState.items(캐시된 데이터, 재렌더 시 이 값으로 다시 그려짐) 둘 다 갱신해야
   * "새로고침 없이는 찜 카운트가 그대로"인 문제가 재발하지 않는다. */
  function adjustMarketCardFavCount(itemId, delta) {
    var item = homeState.items.find(function (it) { return it.id === itemId; });
    if (item) {
      item.__favoriteCount = Math.max(0, (Number(item.__favoriteCount) || 0) + delta);
    }
    var card = document.querySelector('.market-card[data-item-id="' + itemId + '"]');
    var countEl = card ? card.querySelector('.market-card__fav-count') : null;
    if (countEl) {
      countEl.textContent = Math.max(0, (Number(countEl.textContent) || 0) + delta);
    }
  }

  function handleFavoriteToggle(itemId, btn) {
    var next = !homeState.favoriteIds.has(itemId);
    btn.textContent = next ? '♥' : '♡';
    if (next) homeState.favoriteIds.add(itemId);
    else homeState.favoriteIds.delete(itemId);
    adjustMarketCardFavCount(itemId, next ? 1 : -1);
    haptic(8);
    loadMarketService().then(function (s) {
      return s.toggleMarketFavorite(itemId, next);
    }).catch(function (err) {
      // 실패 시 낙관적 업데이트 롤백
      if (next) homeState.favoriteIds.delete(itemId);
      else homeState.favoriteIds.add(itemId);
      adjustMarketCardFavCount(itemId, next ? -1 : 1);
      btn.textContent = homeState.favoriteIds.has(itemId) ? '♥' : '♡';
      toast('관심상품 처리 실패: ' + (err && err.message ? err.message : err));
    });
  }

  function handleBump(itemId, btn) {
    btn.disabled = true;
    loadMarketService()
      .then(function (s) { return s.bumpMarketItem(itemId); })
      .then(function () {
        toast('끌어올렸습니다.');
        reloadMarketHomeList();
      })
      .catch(function (err) {
        toast(err && err.message ? err.message : '끌어올리기에 실패했습니다.');
      })
      .finally(function () {
        btn.disabled = false;
      });
  }

  function reloadMarketHomeList() {
    homeState.imageSearchActive = false;
    hideMarketImageSearchBanner();
    homeState.items = [];
    homeState.offset = 0;
    homeState.hasMore = true;
    var grid = document.getElementById('marketItemGrid');
    if (grid) grid.innerHTML = '<div class="market-loading market-loading--spinner"><div class="market-loading__spinner-circle"></div><div class="market-loading__spinner-text">상품 로딩 중 ....</div></div>';
    loadMoreMarketItems();
  }

  function loadMoreMarketItems() {
    if (homeState.loading || !homeState.hasMore) return;
    homeState.loading = true;
    var svcRef = null;
    loadMarketService()
      .then(function (s) {
        svcRef = s;
        return s.listMarketItems({
          category: homeState.category,
          subCategory: homeState.subCategory || undefined,
          keyword: homeState.keyword || undefined,
          offset: homeState.offset,
          limit: PAGE_SIZE,
        });
      })
      .then(function (rows) {
        // 목록 카드에 조회수/관심수/만족도를 표시하기 위해 이번 페이지 상품에 대해서만
        // 관심수·판매자 만족도를 배치 조회해 병합한다(상품별 개별 조회 시 N+1 방지).
        var itemIds = rows.map(function (r) { return r.id; });
        var sellerIds = rows.map(function (r) { return r.user_id; });
        return Promise.all([
          svcRef.getMarketFavoriteCountsForItems(itemIds).catch(function () { return {}; }),
          svcRef.getSellerRatingAggregatesForSellers(sellerIds).catch(function () { return {}; }),
        ]).then(function (res) {
          var favCounts = res[0] || {};
          var ratingAggs = res[1] || {};
          rows.forEach(function (r) {
            r.__favoriteCount = favCounts[r.id] || 0;
            r.__sellerRatingAvg = (ratingAggs[r.user_id] && ratingAggs[r.user_id].avg) || 0;
          });
          return rows;
        });
      })
      .then(function (rows) {
        var append = homeState.offset > 0;
        homeState.items = append ? homeState.items.concat(rows) : rows;
        homeState.offset += rows.length;
        homeState.hasMore = rows.length === PAGE_SIZE;
        renderMarketGrid(append, rows);
      })
      .catch(function (err) {
        var grid = document.getElementById('marketItemGrid');
        if (grid) grid.innerHTML = '<div class="market-empty">목록을 불러오지 못했습니다: ' + escapeHtml(err.message || String(err)) + '</div>';
      })
      .finally(function () {
        homeState.loading = false;
      });
  }

  /** 선택된 탭(CYCLE/RUN)이 항상 왼쪽에 오도록 자리를 바꾼다. DOM 순서는 그대로 두고
   * (cycleTab이 항상 첫 번째 자식) transform: translateX만 바꿔 자연스럽게 미끄러지듯
   * 교체되게 한다 — offsetLeft는 transform의 영향을 받지 않는 레이아웃 값이라, 이미
   * 이동해 있는 상태에서 다시 계산해도 항상 정확한 이동 거리가 나온다. */
  function applyMarketCategoryTabSwap(cat, skipAnimation) {
    var cycleTab = document.getElementById('marketCategoryTabCycle');
    var runTab = document.getElementById('marketCategoryTabRun');
    if (!cycleTab || !runTab) return;
    var leftEl = cat === 'RUN' ? runTab : cycleTab;
    var rightEl = cat === 'RUN' ? cycleTab : runTab;
    if (skipAnimation) {
      leftEl.style.transition = 'none';
      rightEl.style.transition = 'none';
    }
    var leftSlotX = Math.min(cycleTab.offsetLeft, runTab.offsetLeft);
    var rightSlotX = Math.max(cycleTab.offsetLeft, runTab.offsetLeft);
    leftEl.style.transform = 'translateX(' + (leftSlotX - leftEl.offsetLeft) + 'px)';
    rightEl.style.transform = 'translateX(' + (rightSlotX - rightEl.offsetLeft) + 'px)';
    if (skipAnimation) {
      // 강제 리플로우 후 트랜지션을 되돌려, 이번 배치만 즉시 반영되고 다음 변경부터는
      // 다시 애니메이션이 걸리게 한다(최초 진입 시 탭이 미끄러지는 것처럼 보이는 것 방지).
      void leftEl.offsetWidth;
      leftEl.style.transition = '';
      rightEl.style.transition = '';
    }
  }

  function applyMarketCategoryTabUI(cat, skipAnimation) {
    var cycleTab = document.getElementById('marketCategoryTabCycle');
    var runTab = document.getElementById('marketCategoryTabRun');
    if (cycleTab) {
      cycleTab.classList.toggle('active', cat === 'CYCLE');
      cycleTab.setAttribute('aria-pressed', cat === 'CYCLE' ? 'true' : 'false');
    }
    if (runTab) {
      runTab.classList.toggle('active', cat === 'RUN');
      runTab.setAttribute('aria-pressed', cat === 'RUN' ? 'true' : 'false');
    }
    applyMarketCategoryTabSwap(cat, skipAnimation);
  }

  function setMarketCategory(cat) {
    homeState.category = cat;
    homeState.subCategory = '';
    homeState.categoryOverrideUserKey = getCurrentUserKeyForMarketDefault();
    applyMarketCategoryTabUI(cat);
    renderSubCategoryTabs();
    reloadMarketHomeList();
  }

  function getCurrentUserKeyForMarketDefault() {
    var user = window.currentUser || null;
    if (!user) {
      try {
        user = JSON.parse(localStorage.getItem('currentUser') || 'null');
      } catch (e) {
        user = null;
      }
    }
    return (user && (user.id != null ? user.id : user.uid)) || null;
  }

  /** 회원가입 시 등록한 종목(category: CYCLE/RUN/CYCLE+RUN)에 따라 중고랜드 접속 시 기본
   * 카테고리 탭을 선택한다. CYCLE·CYCLE+RUN → 라이더 마켓, RUN → 러너 마켓.
   * 같은 계정으로 세션 중 탭을 직접 전환한 뒤에는(categoryOverrideUserKey) 재진입 시 덮어쓰지
   * 않되, 로그아웃 후 다른 계정으로 로그인하면(사용자 키가 달라지면) 새 계정의 종목으로 다시
   * 반영된다. */
  function getPreferredMarketCategoryFromCurrentUser() {
    var user = window.currentUser || null;
    if (!user) {
      try {
        user = JSON.parse(localStorage.getItem('currentUser') || 'null');
      } catch (e) {
        user = null;
      }
    }
    var raw = user && (user.category || user.sport_category);
    var normalized = typeof window.normalizeUserSportCategory === 'function' ? window.normalizeUserSportCategory(raw) : String(raw || '').trim().toUpperCase();
    return normalized === 'RUN' ? 'RUN' : 'CYCLE';
  }

  function applyDefaultMarketCategoryFromCurrentUser() {
    var userKey = getCurrentUserKeyForMarketDefault();
    if (homeState.categoryOverrideUserKey && homeState.categoryOverrideUserKey === userKey) return;
    homeState.category = getPreferredMarketCategoryFromCurrentUser();
    homeState.subCategory = '';
    applyMarketCategoryTabUI(homeState.category, true);
  }

  window.marketScreenInit = function () {
    syncMarketBottomNav('list');
    applyDefaultMarketCategoryFromCurrentUser();
    // 하단 네비 등 뒤로가기 버튼을 거치지 않는 경로로 상세 화면을 벗어날 수도 있어, 목록
    // 화면 재진입 시점에 스캐너가 열려 있었다면 카메라 스트림을 확실히 정리한다.
    if (typeof window.closeMarketBarcodeScanner === 'function') window.closeMarketBarcodeScanner();
    // 화면 접속과 동시에 스피너부터 표시 — 즐겨찾기/로그인 사용자 조회가 끝나야 시작되던
    // reloadMarketHomeList() 호출 이전에도 곧바로 로딩 상태가 보이게 한다.
    var grid = document.getElementById('marketItemGrid');
    if (grid) grid.innerHTML = '<div class="market-loading market-loading--spinner"><div class="market-loading__spinner-circle"></div><div class="market-loading__spinner-text">상품 로딩 중 ....</div></div>';
    loadMarketService()
      .then(function (s) {
        return Promise.all([
          s.getMyFavoriteItemIds(),
          s.getMySupabaseUserId(),
          s.getMyActiveDealItemIds().catch(function () { return new Set(); }),
          s.getBlockedSellerIds().catch(function () { return new Set(); }),
        ]);
      })
      .then(function (res) {
        homeState.favoriteIds = res[0] || new Set();
        homeState.myUserId = res[1] || null;
        homeState.activeOrderIds = res[2] || new Set();
        homeState.blockedSellerIds = res[3] || new Set();
      })
      .catch(function () {})
      .finally(function () {
        renderSubCategoryTabs();
        reloadMarketHomeList();
      });

    var cycleTab = document.getElementById('marketCategoryTabCycle');
    var runTab = document.getElementById('marketCategoryTabRun');
    if (cycleTab) cycleTab.onclick = function () { setMarketCategory('CYCLE'); };
    if (runTab) runTab.onclick = function () { setMarketCategory('RUN'); };
    // 화면 회전 등으로 탭바 폭이 바뀌면 이동 거리도 다시 계산해야 한다(애니메이션 없이 즉시 반영).
    if (!window.__marketCategoryTabResizeWired) {
      window.__marketCategoryTabResizeWired = true;
      window.addEventListener('resize', function () {
        applyMarketCategoryTabSwap(homeState.category, true);
      });
    }
    var moreBtn = document.getElementById('marketLoadMoreBtn');
    if (moreBtn) moreBtn.onclick = function () { loadMoreMarketItems(); };
    var rotateToggleBtn = document.getElementById('marketSubCategoryRotateToggleBtn');
    if (rotateToggleBtn) {
      rotateToggleBtn.classList.toggle('active', homeState.subCategoryRotateEnabled);
      rotateToggleBtn.setAttribute('aria-pressed', homeState.subCategoryRotateEnabled ? 'true' : 'false');
      rotateToggleBtn.title = '서브 카테고리 순환 선택 ' + (homeState.subCategoryRotateEnabled ? '켜짐' : '꺼짐');
      rotateToggleBtn.onclick = function () {
        homeState.subCategoryRotateEnabled = !homeState.subCategoryRotateEnabled;
        rotateToggleBtn.classList.toggle('active', homeState.subCategoryRotateEnabled);
        rotateToggleBtn.setAttribute('aria-pressed', homeState.subCategoryRotateEnabled ? 'true' : 'false');
        rotateToggleBtn.title = '서브 카테고리 순환 선택 ' + (homeState.subCategoryRotateEnabled ? '켜짐' : '꺼짐');
        renderSubCategoryTabs();
      };
    }
    wireMarketSearchInput();
    initMarketBackToTopButton();
  };

  /** 랭킹보드(stelvioInitBackToTopButton/handleStelvioBackToTop)와 동일한 로직 — 목록 스크롤
   * 영역이 300px 이상 내려가면 우측 하단 오렌지 원형 버튼을 표시하고, 클릭 시 맨 위로 스크롤. */
  var marketBackToTopScrollHandler = null;
  function initMarketBackToTopButton() {
    var scrollEl = document.getElementById('marketHomeScrollArea');
    var btn = document.getElementById('marketBackToTopBtn');
    if (!scrollEl || !btn) return;
    if (marketBackToTopScrollHandler) {
      scrollEl.removeEventListener('scroll', marketBackToTopScrollHandler, { passive: true });
      marketBackToTopScrollHandler = null;
    }
    // 스크롤 이벤트는 고주사율 화면에서 초당 백여 번까지도 발생할 수 있어, 매 이벤트마다
    // scrollTop을 읽고 classList를 건드리면 스크롤 내내 메인 스레드가 계속 깨어있게 되어
    // 발열 요인이 된다. rAF로 프레임당 최대 1회만 처리하고, 표시 상태가 실제로 바뀔 때만
    // classList를 갱신한다.
    var ticking = false;
    var isVisible = null;
    marketBackToTopScrollHandler = function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        ticking = false;
        var shouldShow = scrollEl.scrollTop >= 300;
        if (shouldShow === isVisible) return;
        isVisible = shouldShow;
        btn.classList.toggle('market-back-to-top-visible', shouldShow);
      });
    };
    scrollEl.addEventListener('scroll', marketBackToTopScrollHandler, { passive: true });
  }
  window.handleMarketBackToTop = function () {
    var scrollEl = document.getElementById('marketHomeScrollArea');
    if (scrollEl) scrollEl.scrollTo({ top: 0, behavior: 'smooth' });
  };

  var marketSearchDebounceTimer = null;

  function wireMarketSearchInput() {
    var input = document.getElementById('marketSearchInput');
    var clearBtn = document.getElementById('marketSearchClearBtn');
    var toggleBtn = document.getElementById('marketSearchToggleBtn');
    var closeBtn = document.getElementById('marketSearchCloseBtn');
    var headerRow = document.querySelector('#marketHomeScreen .market-header');
    var searchRow = document.getElementById('marketSearchRow');
    var imageBtn = document.getElementById('marketSearchImageBtn');
    var imageFileInput = document.getElementById('marketSearchImageFileInput');
    if (!input) return;
    input.value = homeState.keyword;
    if (clearBtn) clearBtn.style.display = homeState.keyword ? 'flex' : 'none';

    // 이미지 검색(카메라 아이콘) — CLIP 임베딩을 브라우저에서 직접 계산하므로(서버 API 키
    // 불필요) 모든 사용자에게 노출한다.
    if (imageBtn) imageBtn.style.display = 'flex';
    var imageSearchClearBtn = document.getElementById('marketImageSearchClearBtn');
    if (imageSearchClearBtn) imageSearchClearBtn.onclick = function () { reloadMarketHomeList(); };

    if (headerRow && searchRow) {
      // 검색어가 남아있는 채로 화면을 재진입했다면 펼쳐진 상태로 시작.
      if (homeState.keyword) {
        headerRow.style.display = 'none';
        searchRow.style.display = 'flex';
      } else {
        headerRow.style.display = 'flex';
        searchRow.style.display = 'none';
      }
    }
    if (toggleBtn && headerRow && searchRow) {
      toggleBtn.onclick = function () {
        headerRow.style.display = 'none';
        searchRow.style.display = 'flex';
        input.focus();
      };
    }
    if (closeBtn && headerRow && searchRow) {
      closeBtn.onclick = function () {
        searchRow.style.display = 'none';
        headerRow.style.display = 'flex';
        if (input.value) {
          input.value = '';
          if (clearBtn) clearBtn.style.display = 'none';
          if (marketSearchDebounceTimer) clearTimeout(marketSearchDebounceTimer);
          homeState.keyword = '';
          reloadMarketHomeList();
        }
      };
    }

    input.oninput = function () {
      var val = input.value;
      if (clearBtn) clearBtn.style.display = val ? 'flex' : 'none';
      if (marketSearchDebounceTimer) clearTimeout(marketSearchDebounceTimer);
      marketSearchDebounceTimer = setTimeout(function () {
        homeState.keyword = val.trim();
        reloadMarketHomeList();
      }, 350);
    };
    if (clearBtn) {
      clearBtn.onclick = function () {
        input.value = '';
        clearBtn.style.display = 'none';
        if (marketSearchDebounceTimer) clearTimeout(marketSearchDebounceTimer);
        homeState.keyword = '';
        reloadMarketHomeList();
        input.focus();
      };
    }
    if (imageBtn && imageFileInput) {
      imageBtn.onclick = function () { imageFileInput.click(); };
      imageFileInput.onchange = function () {
        var file = imageFileInput.files && imageFileInput.files[0];
        imageFileInput.value = '';
        if (file) handleMarketImageSearch(file);
      };
    }
  }

  /** 이미지 검색 — CLIP(ViT-B/32) 임베딩을 브라우저에서 직접 계산해(서버 API 키·비용 없음)
   * 계산된 벡터로 Postgres RPC(match_products_by_image)를 바로 호출하는 진짜 이미지 유사도
   * 검색. 예전 버전은 개인 Gemini API 키로 사진→검색어 텍스트를 뽑아 기존 키워드 검색을
   * 재사용하는 임시방편이었다 — 이제 그 방식을 대체한다. 모델은 esm.sh CDN(이 파일이 이미
   * @zxing/browser에 쓰는 것과 동일한 방식)에서 최초 1회만 받아 브라우저에 캐시된다. */
  var MARKET_CLIP_MODEL_ID = 'Xenova/clip-vit-base-patch32';
  var marketClipVisionPipelinePromise = null;

  function loadMarketClipVisionPipeline() {
    if (!marketClipVisionPipelinePromise) {
      marketClipVisionPipelinePromise = import('https://esm.sh/@huggingface/transformers@3.8.1').then(function (mod) {
        return Promise.all([
          mod.AutoProcessor.from_pretrained(MARKET_CLIP_MODEL_ID),
          mod.CLIPVisionModelWithProjection.from_pretrained(MARKET_CLIP_MODEL_ID, { dtype: 'q8' }),
        ]).then(function (res) {
          return { RawImage: mod.RawImage, processor: res[0], visionModel: res[1] };
        });
      });
    }
    return marketClipVisionPipelinePromise;
  }

  function marketL2Normalize(values) {
    var sumSq = 0;
    var i;
    for (i = 0; i < values.length; i++) sumSq += values[i] * values[i];
    var norm = Math.sqrt(sumSq) || 1;
    var out = new Array(values.length);
    for (i = 0; i < values.length; i++) out[i] = values[i] / norm;
    return out;
  }

  async function computeMarketImageEmbeddingFromBlob(blob) {
    var ctx = await loadMarketClipVisionPipeline();
    var url = URL.createObjectURL(blob);
    try {
      var image = await ctx.RawImage.read(url);
      var inputs = await ctx.processor(image);
      var output = await ctx.visionModel(inputs);
      return marketL2Normalize(Array.prototype.slice.call(output.image_embeds.data));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function showMarketImageSearchResults(items) {
    homeState.imageSearchActive = true;
    homeState.items = items;
    homeState.hasMore = false;
    renderMarketGrid(false);
    // 결과별로 실제 이미지 일치율(%)을 카드 가격 옆에 표시 — 왜 이 상품이 검색됐는지 사용자가
    // 판단할 수 있게 하고, 임계값(threshold) 튜닝에도 참고가 되도록 한다.
    items.forEach(function (item) {
      if (item.similarity == null) return;
      var card = document.querySelector('.market-card[data-item-id="' + item.id + '"]');
      var priceEl = card && card.querySelector('.market-card__price');
      if (!priceEl) return;
      var pct = Math.round(Math.max(0, Math.min(1, item.similarity)) * 100);
      var badge = document.createElement('span');
      badge.className = 'market-card__similarity-badge';
      badge.textContent = pct + '% 일치';
      priceEl.appendChild(badge);
    });
    var banner = document.getElementById('marketImageSearchBanner');
    var text = document.getElementById('marketImageSearchBannerText');
    if (text) text.textContent = items.length ? ('이미지 검색 결과 ' + items.length + '건') : '비슷한 상품을 찾지 못했습니다.';
    if (banner) banner.style.display = 'flex';
  }

  function hideMarketImageSearchBanner() {
    var banner = document.getElementById('marketImageSearchBanner');
    if (banner) banner.style.display = 'none';
  }

  async function handleMarketImageSearch(file) {
    var imageBtn = document.getElementById('marketSearchImageBtn');
    var grid = document.getElementById('marketItemGrid');
    var moreBtn = document.getElementById('marketLoadMoreBtn');
    if (imageBtn) imageBtn.disabled = true;
    hideMarketImageSearchBanner();
    if (moreBtn) moreBtn.style.display = 'none';
    // 목록 로딩과 동일한 오렌지 원형 스피너 — 아래에 진행 상태 문구를 표시한다.
    if (grid) grid.innerHTML = '<div class="market-loading market-loading--spinner"><div class="market-loading__spinner-circle"></div><div class="market-loading__spinner-text">검색 중....</div></div>';
    try {
      var s = await loadMarketService();
      var blob = await s.resizeAndCompressImage(file);
      var embedding = await computeMarketImageEmbeddingFromBlob(blob);
      // threshold 0.68 — 실측 결과 서로 다른 카테고리 상품끼리도 CLIP 코사인 유사도가
      // 0.5~0.6까지 나와, 그보다 낮은 임계값은 사실상 무관한 상품까지 다 걸러졌다
      // (marketService.js의 matchMarketItemsByImage 기본값과 동일 — RPC 기본값도 동일하게 맞춤).
      var results = await s.matchMarketItemsByImage(embedding, {
        category: homeState.category || undefined,
        limit: 30,
        threshold: 0.68,
      });
      if (results.length) {
        // 목록 카드와 동일한 부가 정보(관심수·판매자 만족도)를 배치 조회로 채운다
        // (loadMoreMarketItems와 동일한 N+1 방지 패턴).
        var itemIds = results.map(function (r) { return r.id; });
        var sellerIds = results.map(function (r) { return r.user_id; });
        var extra = await Promise.all([
          s.getMarketFavoriteCountsForItems(itemIds).catch(function () { return {}; }),
          s.getSellerRatingAggregatesForSellers(sellerIds).catch(function () { return {}; }),
        ]);
        var favCounts = extra[0] || {};
        var ratingAggs = extra[1] || {};
        results.forEach(function (r) {
          r.__favoriteCount = favCounts[r.id] || 0;
          r.__sellerRatingAvg = (ratingAggs[r.user_id] && ratingAggs[r.user_id].avg) || 0;
        });
      }
      var input = document.getElementById('marketSearchInput');
      var clearBtn = document.getElementById('marketSearchClearBtn');
      if (input) input.value = '';
      if (clearBtn) clearBtn.style.display = 'none';
      homeState.keyword = '';
      showMarketImageSearchResults(results);
      toast(results.length ? ('비슷한 상품 ' + results.length + '건을 찾았습니다.') : '비슷한 상품을 찾지 못했습니다. 다른 사진으로 시도해 주세요.');
    } catch (err) {
      toast('이미지 검색 실패: ' + (err && err.message ? err.message : err));
      reloadMarketHomeList();
    } finally {
      if (imageBtn) imageBtn.disabled = false;
    }
  }

  // 카테고리 화면(CYCLE·RUN)의 "중고랜드" 버튼 등에서 간헐적으로, showScreen이 화면 전환에
  // 실패(인증 상태 순간 불안정·환영 오버레이 등 index.html showScreen 래퍼 내부 사유로 무시됨)
  // 하는데도 마켓 홈 초기화 콜백(marketScreenInit)이 이미 실행돼 있어, 하단 중고랜드 네비만
  // 화면에 남고 실제 화면은 이전 화면(카테고리 등)에 그대로 머무르는 문제가 보고되었다.
  // 연타(더블탭/고스트클릭)로 인한 중복 요청은 막고, 요청 후 실제로 전환됐는지 재확인해
  // 실패 시 여러 번 재시도한다(1회만 재시도했을 때 인증 상태 안정화가 200ms보다 늦게 끝나는
  // 경우까지는 못 잡아서 "간헐적으로" 여전히 실패한다는 재현 보고가 있었음).
  var marketLandNavPending = false;
  window.navigateToMarketLand = function () {
    if (marketLandNavPending) return;
    marketLandNavPending = true;
    var attempts = 0;
    var maxAttempts = 4; // 약 200+300+500+800ms에 걸쳐 재확인
    var delays = [200, 300, 500, 800];
    function attempt() {
      if (typeof window.showScreen === 'function') window.showScreen('marketHomeScreen');
      setTimeout(function () {
        var marketScreenEl = document.getElementById('marketHomeScreen');
        var isActive = marketScreenEl && marketScreenEl.classList.contains('active');
        attempts++;
        if (!isActive && attempts < maxAttempts) {
          attempt();
        } else {
          marketLandNavPending = false;
        }
      }, delays[attempts] || 800);
    }
    attempt();
  };

  // 위 재시도로도 화면 전환 자체가 늦어지거나 실패하는 순간이 있을 수 있는데, 그 사이에
  // marketScreenInit이 한 번이라도 실행돼 하단 네비(#marketBottomNav)가 표시된 채로 남아있는
  // 상태에서, 다른 비동기 로직(인증 상태 변경 리스너 등 마켓과 무관한 코드)이 뒤늦게
  // showScreen(다른 화면)을 호출해 실제 활성 화면이 카테고리 등으로 되돌아가 버리면, 네비만
  // 화면에 계속 남는 "간헐적" 증상이 생긴다. 이 재현 경로 전부를 근본적으로 막기 위해, 원인이
  // 무엇이든 상관없이 "showScreen 호출이 끝난 뒤 실제 활성 화면이 market* 화면이 아니면 네비를
  // 무조건 숨긴다"는 규칙을 전역 showScreen에 걸어 마켓 화면 전용 코드 경로에 의존하지 않게 한다.
  function hideMarketBottomNavIfNotOnMarketScreen() {
    var activeScreen = document.querySelector('.screen.active');
    var isMarketScreen = !!activeScreen && activeScreen.id.indexOf('market') === 0;
    // 마켓 화면을 벗어났는데도(뒤로가기 버튼을 거치지 않는 경로 포함) 입금기한 카운트다운
    // 타이머나 바코드 스캐너 카메라가 계속 살아있으면 배터리·발열 원인이 되므로, 전역 showScreen
    // 훅에서 확실히 정리한다 — 목록 화면 재진입까지 기다리지 않고 화면을 벗어나는 즉시 멈춘다.
    if (!isMarketScreen) {
      if (typeof stopMarketDetailVaTimer === 'function') stopMarketDetailVaTimer();
      if (typeof window.closeMarketBarcodeScanner === 'function') window.closeMarketBarcodeScanner();
    }
    var nav = document.getElementById('marketBottomNav');
    if (nav && nav.style.display !== 'none' && !isMarketScreen) nav.style.display = 'none';
    // 상품 상세 화면 전용 body-level 플로팅 액션바(끌어올리기/수정/삭제 등)도 같은 이유로
    // 마켓 화면을 벗어나면 반드시 숨긴다 — .screen 클래스가 없어 showScreen()의 화면 순회
    // 로직 대상이 아니고, 상세화면 진입 시에만 display:block이 켜질 뿐 이탈 시 꺼주는
    // 코드가 없어 다른 화면으로 이동해도 fixed 오버레이로 계속 떠 있던 버그의 원인이었다.
    var floatingBar = document.getElementById('marketDetailFloatingBar');
    if (floatingBar && floatingBar.style.display !== 'none' && !isMarketScreen) floatingBar.style.display = 'none';
  }
  (function installMarketBottomNavGuard() {
    function wrap() {
      if (typeof window.showScreen !== 'function') return;
      if (window.showScreen.__stelvioMarketNavGuardWrapped) return;
      var prev = window.showScreen;
      function wrapped() {
        var ret = prev.apply(this, arguments);
        // index.html의 showScreen 래퍼 자체가 최대 100ms 뒤에 폴백 전환을 시도할 수 있고,
        // navigateToMarketLand의 재시도도 200ms 단위로 이어지므로 여러 시점에 확인한다.
        setTimeout(hideMarketBottomNavIfNotOnMarketScreen, 0);
        setTimeout(hideMarketBottomNavIfNotOnMarketScreen, 150);
        setTimeout(hideMarketBottomNavIfNotOnMarketScreen, 900);
        return ret;
      }
      wrapped.__stelvioMarketNavGuardWrapped = true;
      window.showScreen = wrapped;
    }
    wrap();
    setTimeout(wrap, 0);
    setTimeout(wrap, 400);
    setTimeout(wrap, 1500);
  })();

  // ───────────────────────── 마이페이지 진입 ─────────────────────────

  window.navigateToMarketForm = function () {
    pendingEditItem = null;
    if (typeof window.showScreen === 'function') window.showScreen('marketItemFormScreen');
  };

  /** 상품 상세 화면의 [수정] 버튼 — 기존 상품 정보로 채운 등록 화면을 연다. */
  window.navigateToMarketFormForEdit = function (item) {
    pendingEditItem = item;
    if (typeof window.showScreen === 'function') window.showScreen('marketItemFormScreen');
  };

  // ───────────────────────── 상품 등록/수정 화면 ─────────────────────────

  var pendingEditItem = null;

  function getMarketFormPriceRaw(el) {
    return el ? Number((el.value || '').replace(/[^0-9]/g, '')) || 0 : 0;
  }

  /** 구입가·판매가를 모두 입력하면 "가격 입력" 라벨 옆에 할인율을 오렌지로 표기한다.
   * 판매가가 구입가보다 낮을 때만(할인일 때만) 보여주고, 그 외(동일가·인상 등)에는 숨긴다. */
  function updateMarketFormPriceDiscountBadge() {
    var badgeEl = document.getElementById('marketFormPriceDiscountBadge');
    if (!badgeEl) return;
    var purchasePrice = getMarketFormPriceRaw(document.getElementById('marketFormPurchasePrice'));
    var price = getMarketFormPriceRaw(document.getElementById('marketFormPrice'));
    var discountPct = purchasePrice > 0 && price > 0 && price < purchasePrice ? Math.round((1 - price / purchasePrice) * 100) : 0;
    if (discountPct > 0) {
      badgeEl.textContent = '(' + discountPct + '% 할인)';
      badgeEl.style.display = '';
    } else {
      badgeEl.style.display = 'none';
    }
  }

  function wireMarketFormPriceInputs() {
    var purchasePriceEl = document.getElementById('marketFormPurchasePrice');
    var priceEl = document.getElementById('marketFormPrice');
    if (purchasePriceEl) {
      purchasePriceEl.oninput = function () {
        var digits = purchasePriceEl.value.replace(/[^0-9]/g, '');
        purchasePriceEl.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
        updateMarketFormPriceDiscountBadge();
      };
    }
    if (priceEl) {
      priceEl.oninput = function () {
        var digits = priceEl.value.replace(/[^0-9]/g, '');
        priceEl.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
        updateMarketFormPriceDiscountBadge();
      };
    }
  }

  function populateMarketFormForEdit(item) {
    resetMarketForm();
    formState.editingId = item.id;
    var titleEl = document.getElementById('marketFormTitle');
    var purchasePriceEl = document.getElementById('marketFormPurchasePrice');
    var priceEl = document.getElementById('marketFormPrice');
    var descEl = document.getElementById('marketFormDescription');
    if (titleEl) titleEl.value = item.title || '';
    if (purchasePriceEl) purchasePriceEl.value = item.purchase_price != null ? Number(item.purchase_price).toLocaleString('ko-KR') : '';
    if (priceEl) priceEl.value = item.price != null ? Number(item.price).toLocaleString('ko-KR') : '';
    updateMarketFormPriceDiscountBadge();
    if (descEl) descEl.value = item.description || '';
    renderMarketFormCategoryOptions(item.category || 'CYCLE');
    var subEl = document.getElementById('marketFormSubCategory');
    if (subEl && item.sub_category) subEl.value = item.sub_category;
    var bankEl = document.getElementById('marketFormSettlementBank');
    var accNumEl = document.getElementById('marketFormSettlementAccountNumber');
    var holderEl = document.getElementById('marketFormSettlementHolderName');
    if (bankEl && item.settlement_bank) bankEl.value = item.settlement_bank;
    if (accNumEl) accNumEl.value = item.settlement_account_number || '';
    if (holderEl) holderEl.value = item.settlement_holder_name || '';
    var dealMethods = item.deal_method || [];
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-deal-checkbox'), function (cb) {
      cb.checked = dealMethods.indexOf(cb.value) !== -1;
    });
    var negotiableEditEl = document.getElementById('marketFormNegotiable');
    if (negotiableEditEl) negotiableEditEl.checked = !!item.negotiable;
    var directWrap = document.getElementById('marketFormDirectLocationWrap');
    if (directWrap) directWrap.style.display = dealMethods.indexOf('직거래') !== -1 ? 'block' : 'none';
    updateMarketFormSettlementVisibility();
    resetMarketDirectRegionPicker();
    setMarketDirectLocation(item.direct_deal_location || '');
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-condition'), function (r) {
      r.checked = r.value === item.condition;
    });
    var images = item.images || [];
    var hashes = item.image_hashes || [];
    for (var i = 0; i < MAX_IMAGES; i++) {
      if (images[i]) {
        formState.previews[i] = images[i];
        formState.uploaded[i] = { url: images[i], hash: hashes[i] || '' };
      }
    }
    renderMarketImageSlots();
    updateMarketDescCounter();
  }

  /** 거래방법에 "택배거래" 체크 여부에 따라 안전거래 입금 계좌 섹션을 보이거나 숨긴다. */
  function updateMarketFormSettlementVisibility() {
    var wrap = document.getElementById('marketFormSettlementWrap');
    if (!wrap) return;
    var checkedDelivery = document.querySelector('.market-form-deal-checkbox[value="택배거래"]');
    wrap.style.display = (checkedDelivery && checkedDelivery.checked) ? 'block' : 'none';
  }

  function resetMarketForm() {
    formState.files = [null, null, null];
    formState.previews = [null, null, null];
    formState.uploaded = [null, null, null];
    formState.editingId = null;
    var titleEl = document.getElementById('marketFormTitle');
    var purchasePriceEl = document.getElementById('marketFormPurchasePrice');
    var priceEl = document.getElementById('marketFormPrice');
    var descEl = document.getElementById('marketFormDescription');
    if (titleEl) titleEl.value = '';
    if (purchasePriceEl) purchasePriceEl.value = '';
    if (priceEl) priceEl.value = '';
    updateMarketFormPriceDiscountBadge();
    if (descEl) descEl.value = '';
    resetMarketDirectRegionPicker();
    var bankEl = document.getElementById('marketFormSettlementBank');
    var accNumEl = document.getElementById('marketFormSettlementAccountNumber');
    var holderEl = document.getElementById('marketFormSettlementHolderName');
    if (bankEl) bankEl.value = MARKET_BANK_OPTIONS[0].code;
    if (accNumEl) accNumEl.value = '';
    if (holderEl) holderEl.value = '';
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-deal-checkbox'), function (cb) {
      cb.checked = false;
    });
    updateMarketFormSettlementVisibility();
    var negotiableEl0 = document.getElementById('marketFormNegotiable');
    if (negotiableEl0) negotiableEl0.checked = false;
    var termsEl0 = document.getElementById('marketFormTermsAgree');
    if (termsEl0) termsEl0.checked = false;
    var termsRow0 = document.getElementById('marketFormTermsAgreeRow');
    if (termsRow0) termsRow0.classList.remove('market-terms-agree-row--error');
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-condition'), function (r) {
      r.checked = r.value === '중고 상품';
    });
    // 신규 등록 시엔 "종목선택" 플레이스홀더 상태로 시작해 사용자가 직접 펼쳐서 선택하게 한다
    // (수정 화면은 populateMarketFormForEdit에서 기존 상품의 실제 카테고리로 채움).
    renderMarketFormCategoryOptions('');
    renderMarketFormBankOptions();
    renderMarketImageSlots();
    updateMarketDescCounter();
  }

  function renderMarketFormBankOptionsInto(elId) {
    var bankEl = document.getElementById(elId);
    if (!bankEl || bankEl.options.length) return;
    bankEl.innerHTML = MARKET_BANK_OPTIONS.map(function (b) {
      return '<option value="' + b.code + '">' + escapeHtml(b.name) + '</option>';
    }).join('');
  }

  function renderMarketFormBankOptions() {
    renderMarketFormBankOptionsInto('marketFormSettlementBank');
  }

  /** 카테고리(종목)별 상품 설명 작성 가이드 — HTML placeholder가 아니라 실제 textarea 값으로
   * 채워 넣는다. placeholder와 달리 포커스해도 사라지지 않고, 예시 부분만 지우고 실제 값으로
   * 바꿔 쓸 수 있다(직접 입력한 글도 그대로 유지되고 서버에 저장되는 값 자체가 된다). */
  var MARKET_DESC_TEMPLATE_CYCLE = [
    '[📌 기본 정보]',
    '* 제품명/브랜드: (예: 스페셜라이즈드 타막 SL7 / 가민 엣지 830)',
    '* 구매 시기 및 연식: (예: 2024년 정품 구매 / 23년식)',
    '* 사이즈: (예: 52사이즈 / 의류 L / 신발 42 EU)',
    '',
    '[⚙️ 제품 상태 및 상세 스펙]',
    '* 누적 주행거리: (예: 약 1,500km / 실내 롤러 위주 사용)',
    '* 구동계/파츠 스펙: (예: 울테그라 Di2 12단 / 카본 휠셋)',
    '* 배터리/센서 상태: (예: 충전 100% 정상 작동 / 완충 시 20시간 유지)',
    '* 소모품 잔여 상태: (체인, 타이어 마모도, 패드 등)',
    '',
    '[🔍 하자 및 사용감 안내]',
    '* 낙차/도색 까짐/스크래치: (예: 우측 레버 미세 긁힘 있음, 크랙 일절 없음)',
    '* 정비 내역: (예: 최근 숍에서 전체 점검 및 오일링 완료)'
  ].join('\n');

  var MARKET_DESC_TEMPLATE_RUN = [
    '[📌 기본 정보]',
    '* 제품명/브랜드: (예: 나이키 알파플라이 3 / 가민 포러너 265)',
    '* 사이즈: (예: 270mm / 발볼 D 보통 / 의류 M)',
    '* 구매처 및 구매 시기: (예: 나이키 코리아 공홈 / 2025년 10월)',
    '',
    '[⚙️ 착용 및 마일리지 상태]',
    '* 누적 러닝 거리(마일리지): (예: 50km 미만 러닝 / 트랙 3회 착용)',
    '* 아웃솔/쿠션 상태: (예: 힐컵 마모 거의 없음, 줌에어 빵빵함)',
    '* 시계/기기 배터리 및 센서: (예: GPS/심박 센서 정상, 배터리 효율 최상)',
    '',
    '[🔍 제품 상태 상세]',
    '* 세탁/관리 여부: (예: 단독 손세탁 완료 / 제습 보관)',
    '* 하자 및 사용감: (예: 갑피 오염 없음, 아웃솔 흙먼지 미세 흔적)'
  ].join('\n');

  function marketDescTemplateForCategory(cat) {
    if (cat === 'RUN') return MARKET_DESC_TEMPLATE_RUN;
    if (cat === 'CYCLE') return MARKET_DESC_TEMPLATE_CYCLE;
    return '';
  }

  /** 아직 손대지 않은 상태(비어있거나 두 템플릿 중 하나와 완전히 동일)인지 — 이 경우에만
   * 확인 없이 바로 다른 종목의 템플릿으로 갈아 끼운다. 그 외(사용자가 실제로 수정/작성한
   * 내용이 있음)에는 호출부에서 확인창을 거치게 한다. */
  function marketDescIsUntouchedTemplate(text) {
    var t = (text || '').trim();
    if (!t) return true;
    return t === MARKET_DESC_TEMPLATE_CYCLE.trim() || t === MARKET_DESC_TEMPLATE_RUN.trim();
  }

  /** confirmMessage가 주어졌고 사용자가 이미 템플릿을 손댄 상태라면 확인 후에만 덮어쓴다.
   * confirmMessage를 생략하면 항상 강제로 덮어쓴다. 반환값은 실제로 덮어썼는지 여부 —
   * 호출부(카테고리 select onchange)가 사용자가 취소를 누르면 select 값 자체도 이전
   * 카테고리로 되돌릴 수 있도록 한다(취소했는데 카테고리만 바뀐 채 남는 상태 방지). */
  function applyMarketDescTemplateForCategory(cat, confirmMessage) {
    var descEl = document.getElementById('marketFormDescription');
    if (!descEl) return true;
    var template = marketDescTemplateForCategory(cat);
    if (!template) return true;
    if (confirmMessage && !marketDescIsUntouchedTemplate(descEl.value)) {
      if (!window.confirm(confirmMessage)) return false;
    }
    descEl.value = template;
    updateMarketDescCounter();
    return true;
  }

  function renderMarketFormCategoryOptions(cat) {
    var catSelect = document.getElementById('marketFormCategory');
    var subSelect = document.getElementById('marketFormSubCategory');
    if (catSelect) catSelect.value = cat;
    if (!subSelect) return;
    var subs = SUB_CATEGORIES[cat] || [];
    subSelect.innerHTML = '<option value="" disabled selected>품목선택</option>' + subs.map(function (s) {
      return '<option value="' + escapeHtml(s.label) + '">' + escapeHtml(s.label) + '</option>';
    }).join('');
  }

  function renderMarketImageSlots() {
    var wrap = document.getElementById('marketImageSlots');
    if (!wrap) return;
    var html = '';
    for (var i = 0; i < MAX_IMAGES; i++) {
      var preview = formState.previews[i];
      html +=
        '<label class="market-image-slot' + (preview ? ' has-image' : '') + '">' +
          (preview
            ? '<img src="' + preview + '" alt="" />'
            : (
              /* 촬영/선택한 사진이 목록·상세에서 실제로 보이는 영역(정사각형 크롭)을
                 미리 안내하는 뷰파인더 가이드 — 네이티브 카메라 화면 자체에는 오버레이를
                 그릴 수 없어(OS 카메라 앱이 별도로 뜸), 빈 슬롯 단계에서 미리 보여준다. */
              '<span class="market-image-slot__guide" aria-hidden="true">' +
                '<span class="market-image-slot__guide-corner market-image-slot__guide-corner--tl"></span>' +
                '<span class="market-image-slot__guide-corner market-image-slot__guide-corner--tr"></span>' +
                '<span class="market-image-slot__guide-corner market-image-slot__guide-corner--bl"></span>' +
                '<span class="market-image-slot__guide-corner market-image-slot__guide-corner--br"></span>' +
              '</span>' +
              '<span class="market-image-slot__plus">+</span>' +
              '<span class="market-image-slot__guide-hint">정사각형</span>'
            )) +
          '<input type="file" accept="image/*" data-slot="' + i + '" style="display:none" />' +
        '</label>';
    }
    wrap.innerHTML = html;
    Array.prototype.forEach.call(wrap.querySelectorAll('input[type="file"]'), function (input) {
      input.onchange = function () {
        var idx = Number(input.getAttribute('data-slot'));
        var file = input.files && input.files[0];
        input.value = '';
        if (file) openMarketPhotoCropModal(idx, file);
      };
    });
  }

  function handleMarketImageSelected(idx, file) {
    formState.files[idx] = file;
    formState.previews[idx] = URL.createObjectURL(file);
    formState.uploaded[idx] = null;
    renderMarketImageSlots();
  }

  // ───────────────── 사진 첨부 가이드: 확대/축소·이동 크롭 모달 ─────────────────
  // 목록·상세가 정사각형(cover)으로 잘라 보여주므로, 첨부 전에 사용자가 직접 원하는
  // 부분을 정사각형 가이드 안에 맞춰 넣을 수 있게 한다(핀치줌·드래그·슬라이더 모두 지원).
  var marketPhotoCropState = {
    idx: null,
    objectUrl: null,
    loaded: false,
    naturalWidth: 0,
    naturalHeight: 0,
    coverScale: 1,
    minScale: 1,
    maxScale: 1,
    scale: 1,
    x: 0,
    y: 0,
    // 제스처 상태 — 모달을 열 때마다 반드시 초기화한다(이전 세션에서 pointerup이 정상
    // 발화하지 못하고 남은 낡은 포인터가 다음 사진의 제스처 계산에 섞여 들어가는 것을 방지).
    activePointers: {},
    gestureMode: 'none', // 'none' | 'drag' | 'pinch'
    dragStartX: 0,
    dragStartY: 0,
    dragOrigX: 0,
    dragOrigY: 0,
    pinchId1: null,
    pinchId2: null,
    pinchStartDist: 0,
    pinchStartScale: 1,
    wired: false
  };

  function marketPhotoCropIsFiniteNum(n) {
    return typeof n === 'number' && isFinite(n);
  }

  function marketPhotoCropSetLoadingUi(isLoading) {
    var loadingEl = document.getElementById('marketPhotoCropLoading');
    var img = document.getElementById('marketPhotoCropImg');
    var stage = document.getElementById('marketPhotoCropStage');
    var range = document.getElementById('marketPhotoCropZoomRange');
    var confirmBtn = document.getElementById('marketPhotoCropConfirmBtn');
    if (loadingEl) loadingEl.classList.toggle('hidden', !isLoading);
    if (img) img.style.opacity = isLoading ? '0' : '1';
    if (stage) stage.style.pointerEvents = isLoading ? 'none' : '';
    if (range) range.disabled = isLoading;
    if (confirmBtn) confirmBtn.disabled = isLoading;
  }

  /**
   * 사진 위치/배율을 화면에 반영 — x·y·scale 중 하나라도 유한수가 아니면(NaN/Infinity)
   * 절대 style.transform에 쓰지 않고 즉시 안전값(중앙·cover 배율)으로 복구한다.
   * 과거 이 가드가 없어, 드래그 중 어떤 경로로든 값이 깨지면 transform 전체가 무효화되어
   * <img>가 변환 없이 원본 해상도로 튀어나가고, 그 결과 사진의 특정 픽셀(대개 흰 배경)만
   * 스테이지를 가득 채워 "백색 화면"으로 보이며 이후 조작에도 반응하지 않는 문제가 있었다.
   */
  function marketPhotoCropClampAndApply() {
    var st = marketPhotoCropState;
    var stage = document.getElementById('marketPhotoCropStage');
    var img = document.getElementById('marketPhotoCropImg');
    if (!stage || !img) return;

    if (!marketPhotoCropIsFiniteNum(st.scale) || st.scale <= 0) {
      st.scale = marketPhotoCropIsFiniteNum(st.coverScale) && st.coverScale > 0 ? st.coverScale : 1;
    }
    if (!marketPhotoCropIsFiniteNum(st.x)) st.x = 0;
    if (!marketPhotoCropIsFiniteNum(st.y)) st.y = 0;

    var stageSize = stage.clientWidth || 1;
    var scaledW = st.naturalWidth * st.scale;
    var scaledH = st.naturalHeight * st.scale;
    var maxOffsetX = Math.max(0, (scaledW - stageSize) / 2);
    var maxOffsetY = Math.max(0, (scaledH - stageSize) / 2);
    st.x = Math.max(-maxOffsetX, Math.min(maxOffsetX, st.x));
    st.y = Math.max(-maxOffsetY, Math.min(maxOffsetY, st.y));

    if (!marketPhotoCropIsFiniteNum(st.x) || !marketPhotoCropIsFiniteNum(st.y) || !marketPhotoCropIsFiniteNum(st.scale)) {
      // 클램프 계산 자체가 어떤 이유로든 다시 깨졌다면(이론상 도달 불가하지만 안전망으로) 완전히 재중앙 정렬.
      st.x = 0;
      st.y = 0;
      st.scale = marketPhotoCropIsFiniteNum(st.coverScale) && st.coverScale > 0 ? st.coverScale : 1;
    }

    img.style.transform =
      'translate(-50%, -50%) translate(' + st.x + 'px, ' + st.y + 'px) scale(' + st.scale + ')';
  }

  function marketPhotoCropSetScale(nextScale) {
    var st = marketPhotoCropState;
    if (!st.loaded || !marketPhotoCropIsFiniteNum(nextScale) || nextScale <= 0) return;
    st.scale = Math.max(st.minScale, Math.min(st.maxScale, nextScale));
    var range = document.getElementById('marketPhotoCropZoomRange');
    if (range) range.value = String(st.scale);
    marketPhotoCropClampAndApply();
  }

  /**
   * 현재 activePointers 구성(0/1/2개 이상)에 맞춰 드래그·핀치 기준점을 다시 잡는다.
   * pointerdown·pointerup·pointercancel 등 포인터 "개수"가 바뀌는 모든 이벤트 직후
   * 반드시 호출한다 — 예를 들어 두 손가락 핀치 중 한 손가락을 떼 한 손가락 드래그로
   * 전환될 때도 여기서 다시 잡아주지 않으면 남은 손가락이 계속 반응하지 않는(먹통)
   * 상태가 된다.
   */
  function marketPhotoCropRearmGesture() {
    var st = marketPhotoCropState;
    var stage = document.getElementById('marketPhotoCropStage');
    var ids = Object.keys(st.activePointers);
    if (ids.length === 0) {
      st.gestureMode = 'none';
      st.pinchId1 = null;
      st.pinchId2 = null;
      if (stage) stage.classList.remove('market-photo-crop-stage--dragging');
      return;
    }
    if (ids.length === 1) {
      var p = st.activePointers[ids[0]];
      st.gestureMode = 'drag';
      st.dragStartX = p.x;
      st.dragStartY = p.y;
      st.dragOrigX = st.x;
      st.dragOrigY = st.y;
      if (stage) stage.classList.add('market-photo-crop-stage--dragging');
      return;
    }
    // 2개 이상이면 항상 처음 두 개(오름차순 id)만 핀치에 사용 — 나머지는 무시.
    ids.sort(function (a, b) { return Number(a) - Number(b); });
    var id1 = ids[0];
    var id2 = ids[1];
    var p1 = st.activePointers[id1];
    var p2 = st.activePointers[id2];
    var dist = marketPhotoCropPointerDist(p1, p2);
    st.gestureMode = 'pinch';
    st.pinchId1 = id1;
    st.pinchId2 = id2;
    st.pinchStartDist = marketPhotoCropIsFiniteNum(dist) && dist > 0.5 ? dist : 1;
    st.pinchStartScale = st.scale;
    if (stage) stage.classList.remove('market-photo-crop-stage--dragging');
  }

  // 크롭 작업용으로 화면에 띄우는 이미지의 최대 변 길이 — 최종 출력(OUTPUT_SIZE=1080, 아래
  // confirmBtn 참고)보다 충분히 크면서도 최근 스마트폰 카메라 원본(12~50MP, 종종 4000px 이상)
  // 보다는 훨씬 작다.
  var MARKET_PHOTO_CROP_WORKING_MAX_DIM = 2000;
  var marketPhotoCropOpenGen = 0;

  /**
   * 원본 사진을 그대로 <img>에 물려두고 확대·축소마다 CSS transform을 다시 계산하면, 최근
   * 스마트폰 카메라 원본(가로·세로 4000~8000px, 디코딩 시 수백MB 메모리)을 붙잡은 채로 매
   * pointermove·oninput마다 리컴포지트가 일어나 모바일 브라우저 메모리 압박으로 탭이
   * 죽고 흰 화면(먹통)으로 남는 사례가 있었다. 크롭 결과물은 1080px로 저장되므로, 편집
   * 중에는 이보다 훨씬 작지 않은 선에서 미리 축소한 사본을 대신 사용해 화질 손실 없이
   * 인터랙션 부하를 크게 줄인다.
   */
  function marketPhotoCropDownscaleForEditing(file, maxDim) {
    return new Promise(function (resolve) {
      var probeUrl = URL.createObjectURL(file);
      var probeImg = new Image();
      probeImg.onload = function () {
        var nw = probeImg.naturalWidth;
        var nh = probeImg.naturalHeight;
        if (!nw || !nh || Math.max(nw, nh) <= maxDim) {
          resolve(probeUrl);
          return;
        }
        try {
          var scale = maxDim / Math.max(nw, nh);
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(nw * scale));
          canvas.height = Math.max(1, Math.round(nh * scale));
          var ctx = canvas.getContext('2d');
          ctx.drawImage(probeImg, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            if (blob) {
              URL.revokeObjectURL(probeUrl);
              resolve(URL.createObjectURL(blob));
            } else {
              resolve(probeUrl);
            }
          }, 'image/jpeg', 0.92);
        } catch (eDownscale) {
          resolve(probeUrl);
        }
      };
      probeImg.onerror = function () { resolve(probeUrl); };
      probeImg.src = probeUrl;
    });
  }

  function openMarketPhotoCropModal(idx, file) {
    var modal = document.getElementById('marketPhotoCropModal');
    var img = document.getElementById('marketPhotoCropImg');
    var stage = document.getElementById('marketPhotoCropStage');
    if (!modal || !img || !stage) { handleMarketImageSelected(idx, file); return; }
    var st = marketPhotoCropState;
    if (st.objectUrl) URL.revokeObjectURL(st.objectUrl);
    st.idx = idx;
    st.loaded = false;
    st.objectUrl = null;
    st.x = 0;
    st.y = 0;
    // 이전 사진에서 비정상 종료된 제스처(예: pointerup 유실)가 다음 사진에 섞이지 않도록
    // 매번 완전히 새로 시작한다.
    st.activePointers = {};
    st.gestureMode = 'none';
    st.pinchId1 = null;
    st.pinchId2 = null;
    if (stage) stage.classList.remove('market-photo-crop-stage--dragging');
    wireMarketPhotoCropModalOnce();
    marketPhotoCropSetLoadingUi(true);
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    marketPhotoCropOpenGen += 1;
    var myGen = marketPhotoCropOpenGen;

    marketPhotoCropDownscaleForEditing(file, MARKET_PHOTO_CROP_WORKING_MAX_DIM).then(function (workingUrl) {
      // 축소 처리 중 취소되거나 다른 사진으로 넘어갔다면 낡은 결과를 반영하지 않고 정리한다.
      if (myGen !== marketPhotoCropOpenGen) { URL.revokeObjectURL(workingUrl); return; }
      st.objectUrl = workingUrl;
      var sessionToken = workingUrl;
      img.onload = function () {
        // 모달이 열리는 도중(레이아웃 전) 로드가 끝나 stage 크기를 0으로 읽는 경쟁 상태를 막기
        // 위해 다음 프레임에 크기를 다시 읽는다. 축소본이라도 onload 시점에 디코딩이 아직
        // 끝나지 않아 naturalWidth/Height가 한두 프레임 동안 0으로 읽히는 브라우저가 있어,
        // 유효한 값이 나올 때까지 몇 프레임 더 재시도한다(과거 이때 1×1로 잘못 확정되면
        // 배율이 극단적으로 커져 사실상 백색에 가까운 확대 화면에 갇혔다).
        var initAttemptsLeft = 20;
        function initCropSizingWhenReady() {
          // 재시도 대기 중 사용자가 취소하거나 다른 사진으로 넘어갔다면 낡은 결과를 덮어쓰지 않는다.
          if (myGen !== marketPhotoCropOpenGen || st.objectUrl !== sessionToken) return;
          var nw = img.naturalWidth;
          var nh = img.naturalHeight;
          if ((!nw || !nh) && initAttemptsLeft > 0) {
            initAttemptsLeft -= 1;
            requestAnimationFrame(initCropSizingWhenReady);
            return;
          }
          st.naturalWidth = nw || 1;
          st.naturalHeight = nh || 1;
          var stageSize = stage.clientWidth || 300;
          var coverScale = stageSize / Math.min(st.naturalWidth, st.naturalHeight);
          var containScale = stageSize / Math.max(st.naturalWidth, st.naturalHeight);
          st.coverScale = marketPhotoCropIsFiniteNum(coverScale) && coverScale > 0 ? coverScale : 1;
          // 최소 배율을 "정사각형을 꽉 채우는 값(cover)"이 아니라 "사진 전체가 다 들어오는
          // 값(contain)"까지 낮춰, 원하는 만큼 더 축소해서 여백을 두고 첨부할 수 있게 한다.
          st.minScale = marketPhotoCropIsFiniteNum(containScale) && containScale > 0 ? containScale : st.coverScale;
          st.maxScale = st.coverScale * 3;
          st.scale = st.coverScale;
          st.x = 0;
          st.y = 0;
          var range = document.getElementById('marketPhotoCropZoomRange');
          if (range) {
            range.min = String(st.minScale);
            range.max = String(st.maxScale);
            range.step = String(Math.max(0.0001, (st.maxScale - st.minScale) / 200));
            range.value = String(st.scale);
          }
          st.loaded = true;
          marketPhotoCropSetLoadingUi(false);
          marketPhotoCropClampAndApply();
        }
        requestAnimationFrame(initCropSizingWhenReady);
      };
      img.onerror = function () {
        if (myGen !== marketPhotoCropOpenGen) return;
        st.loaded = false;
        marketPhotoCropSetLoadingUi(false);
        toast('사진을 불러오지 못했습니다. 다른 사진을 선택해 주세요.');
        window.closeMarketPhotoCropModal();
      };
      img.src = workingUrl;
    });
  }

  window.closeMarketPhotoCropModal = function () {
    // 진행 중이던 축소(다운스케일) 작업이 있었다면 그 결과가 뒤늦게 반영되지 않게 세대를 올린다.
    marketPhotoCropOpenGen += 1;
    var modal = document.getElementById('marketPhotoCropModal');
    if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    var st = marketPhotoCropState;
    if (st.objectUrl) { URL.revokeObjectURL(st.objectUrl); st.objectUrl = null; }
    st.idx = null;
    st.loaded = false;
    st.activePointers = {};
    st.gestureMode = 'none';
  };

  function marketPhotoCropPointerDist(t1, t2) {
    var dx = t1.x - t2.x;
    var dy = t1.y - t2.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function wireMarketPhotoCropModalOnce() {
    var st = marketPhotoCropState;
    if (st.wired) return;
    st.wired = true;
    var stage = document.getElementById('marketPhotoCropStage');
    var range = document.getElementById('marketPhotoCropZoomRange');
    var confirmBtn = document.getElementById('marketPhotoCropConfirmBtn');
    var cancelBtn = document.getElementById('marketPhotoCropCancelBtn');

    if (range) {
      range.oninput = function () {
        if (!st.loaded) return;
        marketPhotoCropSetScale(Number(range.value));
      };
    }
    if (cancelBtn) cancelBtn.onclick = function () { window.closeMarketPhotoCropModal(); };

    if (stage) {
      var removePointer = function (ev) {
        delete st.activePointers[ev.pointerId];
        try { stage.releasePointerCapture(ev.pointerId); } catch (eRelease) {}
        marketPhotoCropRearmGesture();
      };

      stage.onpointerdown = function (ev) {
        if (!st.loaded) return;
        try { stage.setPointerCapture(ev.pointerId); } catch (eCapture) {}
        st.activePointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
        marketPhotoCropRearmGesture();
      };

      stage.onpointermove = function (ev) {
        if (!st.loaded) return;
        if (!st.activePointers[ev.pointerId]) return;
        st.activePointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
        try {
          if (st.gestureMode === 'pinch' && st.pinchId1 != null && st.pinchId2 != null) {
            var p1 = st.activePointers[st.pinchId1];
            var p2 = st.activePointers[st.pinchId2];
            if (p1 && p2) {
              var dist = marketPhotoCropPointerDist(p1, p2);
              if (marketPhotoCropIsFiniteNum(dist) && dist > 0.5) {
                marketPhotoCropSetScale(st.pinchStartScale * (dist / st.pinchStartDist));
              }
            }
          } else if (st.gestureMode === 'drag') {
            st.x = st.dragOrigX + (ev.clientX - st.dragStartX);
            st.y = st.dragOrigY + (ev.clientY - st.dragStartY);
            marketPhotoCropClampAndApply();
          }
        } catch (eMove) {
          // 어떤 경로로든 계산 중 예외가 나도 화면이 먹통으로 남지 않도록 안전 위치로 복구.
          console.warn('[marketPhotoCrop] pointermove 처리 실패, 안전 위치로 복구:', eMove);
          st.x = 0;
          st.y = 0;
          st.scale = st.coverScale;
          marketPhotoCropClampAndApply();
        }
      };

      stage.onpointerup = removePointer;
      stage.onpointercancel = removePointer;
      stage.onpointerleave = removePointer;
      stage.onwheel = function (ev) {
        if (!st.loaded) return;
        ev.preventDefault();
        marketPhotoCropSetScale(st.scale * (ev.deltaY < 0 ? 1.08 : 0.92));
      };
    }

    if (confirmBtn) {
      confirmBtn.onclick = function () {
        if (!st.loaded) return;
        var idx = st.idx;
        if (idx == null) { window.closeMarketPhotoCropModal(); return; }
        var img = document.getElementById('marketPhotoCropImg');
        var stageEl = document.getElementById('marketPhotoCropStage');
        var stageSize = (stageEl && stageEl.clientWidth) || 300;
        var OUTPUT_SIZE = 1080;
        var canvas = document.createElement('canvas');
        canvas.width = OUTPUT_SIZE;
        canvas.height = OUTPUT_SIZE;
        var ctx = canvas.getContext('2d');
        // 축소(contain)로 여백이 생길 수 있어, JPEG로 저장될 때 빈 영역이 검게 나오지
        // 않도록 흰 배경을 먼저 채운다.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
        // 스테이지(정사각형) 좌표계 → 원본 이미지 좌표계로 역산해 실제 보이는 부분만 그린다.
        var safeScale = marketPhotoCropIsFiniteNum(st.scale) && st.scale > 0 ? st.scale : st.coverScale;
        var safeX = marketPhotoCropIsFiniteNum(st.x) ? st.x : 0;
        var safeY = marketPhotoCropIsFiniteNum(st.y) ? st.y : 0;
        var visibleSizeInImagePx = stageSize / safeScale;
        var centerXInImagePx = st.naturalWidth / 2 - safeX / safeScale;
        var centerYInImagePx = st.naturalHeight / 2 - safeY / safeScale;
        var srcX = centerXInImagePx - visibleSizeInImagePx / 2;
        var srcY = centerYInImagePx - visibleSizeInImagePx / 2;
        try {
          ctx.drawImage(img, srcX, srcY, visibleSizeInImagePx, visibleSizeInImagePx, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
        } catch (eDraw) {
          toast('사진 처리에 실패했습니다. 다시 시도해 주세요.');
          return;
        }
        canvas.toBlob(function (blob) {
          if (!blob) { toast('사진 처리에 실패했습니다. 다시 시도해 주세요.'); return; }
          var croppedFile = new File([blob], 'market-photo-' + idx + '-' + Date.now() + '.jpg', { type: 'image/jpeg' });
          window.closeMarketPhotoCropModal();
          handleMarketImageSelected(idx, croppedFile);
        }, 'image/jpeg', 0.92);
      };
    }
  }

  function updateMarketDescCounter() {
    var descEl = document.getElementById('marketFormDescription');
    var counterEl = document.getElementById('marketFormDescCounter');
    if (!descEl || !counterEl) return;
    var len = (descEl.value || '').length;
    counterEl.textContent = len + '/' + MAX_DESC_LEN;
  }

  function collectDealMethods() {
    var out = [];
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-deal-checkbox:checked'), function (cb) {
      out.push(cb.value);
    });
    return out;
  }

  /** 라이딩 생성 폼과 동일한 시·도→구·군 단일 소스(koreaRegions.js)를 재사용 —
   * 목록이 251개 구·군에 달해 중고랜드에서 별도로 들고 있지 않는다. */
  var koreaRegionGroupsPromise = null;
  function loadKoreaRegionGroups() {
    if (window.KOREA_REGION_GROUPS) return Promise.resolve(window.KOREA_REGION_GROUPS);
    if (!koreaRegionGroupsPromise) {
      koreaRegionGroupsPromise = import('../openRiding/koreaRegions.js').then(function (mod) {
        return mod.KOREA_REGION_GROUPS;
      });
    }
    return koreaRegionGroupsPromise;
  }

  function setMarketDirectLocation(text) {
    var locEl = document.getElementById('marketFormDirectLocation');
    var pillEl = document.getElementById('marketFormDirectLocationPill');
    var pillTextEl = document.getElementById('marketFormDirectLocationPillText');
    var emptyHintEl = document.getElementById('marketFormDirectLocationEmptyHint');
    var t = String(text || '').trim();
    if (locEl) locEl.value = t;
    if (pillTextEl) pillTextEl.textContent = t;
    if (pillEl) pillEl.style.display = t ? 'inline-flex' : 'none';
    if (emptyHintEl) emptyHintEl.style.display = t ? 'none' : '';
  }

  function resetMarketDirectRegionPicker() {
    var sidoEl = document.getElementById('marketFormDirectSido');
    var gugunEl = document.getElementById('marketFormDirectGugun');
    if (sidoEl) sidoEl.value = '';
    if (gugunEl) {
      gugunEl.innerHTML = '<option value="">구·군</option>';
      gugunEl.disabled = true;
    }
    setMarketDirectLocation('');
  }

  /** 직거래 희망 지역: 라이딩 생성 폼의 지역 선택 로직을 그대로 적용하되, "추가" 버튼 없이
   * 구·군을 선택하는 즉시 지역이 추가(대체)되도록 한다. */
  function setupMarketDirectRegionPicker() {
    var sidoEl = document.getElementById('marketFormDirectSido');
    var gugunEl = document.getElementById('marketFormDirectGugun');
    var clearBtn = document.getElementById('marketFormDirectLocationClearBtn');
    if (!sidoEl || !gugunEl) return;
    loadKoreaRegionGroups().then(function (groups) {
      if (sidoEl.options.length <= 1) {
        (groups || []).forEach(function (g) {
          var opt = document.createElement('option');
          opt.value = g.sido;
          opt.textContent = g.sido;
          sidoEl.appendChild(opt);
        });
      }
      sidoEl.onchange = function () {
        var group = (groups || []).find(function (g) { return g.sido === sidoEl.value; });
        var districts = group && Array.isArray(group.districts) ? group.districts : [];
        gugunEl.innerHTML = '<option value="">구·군</option>';
        districts.forEach(function (d) {
          var opt = document.createElement('option');
          opt.value = d;
          opt.textContent = d;
          gugunEl.appendChild(opt);
        });
        gugunEl.disabled = districts.length === 0;
        if (sidoEl.value && !districts.length) {
          // 세종특별자치시 등 구·군이 없는 시·도는 시·도 선택만으로 바로 추가
          setMarketDirectLocation(sidoEl.value);
          sidoEl.value = '';
        }
      };
      gugunEl.onchange = function () {
        if (!sidoEl.value || !gugunEl.value) return;
        setMarketDirectLocation(sidoEl.value + ' ' + gugunEl.value);
        sidoEl.value = '';
        gugunEl.innerHTML = '<option value="">구·군</option>';
        gugunEl.disabled = true;
      };
    });
    if (clearBtn) {
      clearBtn.onclick = function () {
        setMarketDirectLocation('');
      };
    }
  }

  async function submitMarketForm() {
    var submitBtn = document.getElementById('marketFormSubmitBtn');
    var titleEl = document.getElementById('marketFormTitle');
    var purchasePriceEl = document.getElementById('marketFormPurchasePrice');
    var priceEl = document.getElementById('marketFormPrice');
    var descEl = document.getElementById('marketFormDescription');
    var catEl = document.getElementById('marketFormCategory');
    var subEl = document.getElementById('marketFormSubCategory');
    var locEl = document.getElementById('marketFormDirectLocation');
    var conditionEl = document.querySelector('.market-form-condition:checked');
    var bankEl = document.getElementById('marketFormSettlementBank');
    var accNumEl = document.getElementById('marketFormSettlementAccountNumber');
    var holderEl = document.getElementById('marketFormSettlementHolderName');

    var title = (titleEl.value || '').trim();
    var purchasePriceRaw = (purchasePriceEl.value || '').replace(/[^0-9]/g, '');
    var purchasePrice = Number(purchasePriceRaw);
    var priceRaw = (priceEl.value || '').replace(/[^0-9]/g, '');
    var price = Number(priceRaw);
    var description = (descEl.value || '').trim();
    var dealMethods = collectDealMethods();
    var negotiableEl = document.getElementById('marketFormNegotiable');
    var negotiable = !!(negotiableEl && negotiableEl.checked);
    var directLocation = (locEl.value || '').trim();
    var settlementBank = bankEl ? bankEl.value : '';
    var settlementAccountNumber = (accNumEl ? accNumEl.value : '').replace(/[^0-9]/g, '');
    var settlementHolderName = (holderEl ? holderEl.value : '').trim();

    var termsAgreeEl = document.getElementById('marketFormTermsAgree');
    var termsAgreeRowEl = document.getElementById('marketFormTermsAgreeRow');
    if (!termsAgreeEl || !termsAgreeEl.checked) {
      if (termsAgreeRowEl) termsAgreeRowEl.classList.add('market-terms-agree-row--error');
      toast('통신판매중개자 면책 고지 동의가 필요합니다.');
      return;
    }
    if (termsAgreeRowEl) termsAgreeRowEl.classList.remove('market-terms-agree-row--error');

    if (!title) { toast('상품명을 입력해 주세요.'); return; }
    if (!catEl.value) { toast('종목을 선택해 주세요.'); return; }
    if (!subEl.value) { toast('품목을 선택해 주세요.'); return; }
    if (purchasePriceRaw && purchasePrice < 0) { toast('구입가를 정확히 입력해 주세요.'); return; }
    if (!priceRaw || price < 0) { toast('판매가를 입력해 주세요.'); return; }
    if (!dealMethods.length) { toast('거래 방법을 하나 이상 선택해 주세요.'); return; }
    if (dealMethods.indexOf('직거래') !== -1 && !directLocation) {
      toast('직거래 지역을 입력해 주세요.');
      return;
    }
    if (formState.files.every(function (f) { return !f; }) && formState.uploaded.every(function (u) { return !u; })) {
      toast('사진을 최소 1장 첨부해 주세요.');
      return;
    }
    var isDeliveryDeal = dealMethods.indexOf('택배거래') !== -1;
    if (isDeliveryDeal) {
      if (!settlementAccountNumber || !/^[0-9]{6,20}$/.test(settlementAccountNumber)) {
        toast('안전거래 입금 계좌번호를 정확히 입력해 주세요(숫자만).');
        return;
      }
      if (!settlementHolderName || settlementHolderName.length < 2) {
        toast('안전거래 입금 계좌의 예금주명을 입력해 주세요.');
        return;
      }
    }

    var isEditing = !!formState.editingId;
    submitBtn.disabled = true;
    submitBtn.textContent = isEditing ? '수정 중...' : '등록 중...';
    try {
      var s = await loadMarketService();
      var userId = await s.getMySupabaseUserId();
      if (!userId) throw new Error('로그인이 필요합니다.');
      var draftId = 'draft-' + Date.now();

      for (var i = 0; i < MAX_IMAGES; i++) {
        if (formState.files[i] && !formState.uploaded[i]) {
          submitBtn.textContent = '사진 업로드 중 (' + (i + 1) + '/' + MAX_IMAGES + ')...';
          formState.uploaded[i] = await s.processAndUploadMarketImage(formState.files[i], userId, draftId, i);
        }
      }
      var images = formState.uploaded.filter(Boolean).map(function (u) { return u.url; });
      var hashes = formState.uploaded.filter(Boolean).map(function (u) { return u.hash; });

      var payload = {
        title: title,
        category: catEl.value,
        sub_category: subEl.value,
        purchase_price: purchasePriceRaw ? purchasePrice : null,
        price: price,
        condition: conditionEl ? conditionEl.value : '중고 상품',
        deal_method: dealMethods,
        negotiable: negotiable,
        direct_deal_location: dealMethods.indexOf('직거래') !== -1 ? directLocation : null,
        description: description,
        images: images,
        image_hashes: hashes,
        settlement_bank: isDeliveryDeal ? settlementBank : null,
        settlement_account_number: isDeliveryDeal ? settlementAccountNumber : null,
        settlement_holder_name: isDeliveryDeal ? settlementHolderName : null,
      };

      if (isEditing) {
        await s.updateMarketItem(formState.editingId, payload);
        // 이미지 검색용 임베딩 재색인 — 검색 정확도에만 영향을 주는 부가 작업이라 결과를
        // 기다리지 않고(best-effort) 실패해도 수정 자체는 그대로 성공 처리한다.
        s.indexMarketItemImage(formState.editingId).catch(function (e) {
          console.warn('[market] 이미지 검색 색인 실패:', e && e.message ? e.message : e);
        });
        toast('수정되었습니다.');
        openMarketItemDetail(formState.editingId);
      } else {
        var createdItem = await s.createMarketItem(payload);
        if (createdItem && createdItem.id) {
          s.indexMarketItemImage(createdItem.id).catch(function (e) {
            console.warn('[market] 이미지 검색 색인 실패:', e && e.message ? e.message : e);
          });
        }
        toast('등록되었습니다.');
        window.navigateToMarketLand();
      }
    } catch (err) {
      if (err && err.code === 'DUPLICATE_IMAGE') {
        toast(err.message);
      } else {
        toast((isEditing ? '수정' : '등록') + ' 실패: ' + (err && err.message ? err.message : err));
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = isEditing ? '수정 완료' : '등록 하기';
    }
  }

  window.marketFormScreenInit = function () {
    syncMarketBottomNav('register');
    var titleEl = document.getElementById('marketFormScreenTitle');
    var submitBtnLabelEl = document.getElementById('marketFormSubmitBtn');
    if (pendingEditItem) {
      populateMarketFormForEdit(pendingEditItem);
      pendingEditItem = null;
      if (titleEl) titleEl.textContent = '상품 수정';
      if (submitBtnLabelEl) submitBtnLabelEl.textContent = '수정 완료';
    } else {
      resetMarketForm();
      if (titleEl) titleEl.textContent = '상품 등록';
      if (submitBtnLabelEl) submitBtnLabelEl.textContent = '등록 하기';
    }
    var catEl = document.getElementById('marketFormCategory');
    if (catEl) {
      var lastCommittedCategory = catEl.value;
      catEl.onchange = function () {
        var nextCat = catEl.value;
        var applied = applyMarketDescTemplateForCategory(nextCat, '카테고리를 변경하면 작성 중인 내용이 템플릿으로 초기화됩니다. 변경하시겠습니까?');
        if (!applied) {
          // 사용자가 취소를 누르면 select 표시값도 원래 카테고리로 되돌려, "설명은 그대로인데
          // 카테고리만 바뀐" 불일치 상태가 남지 않게 한다.
          catEl.value = lastCommittedCategory;
          renderMarketFormCategoryOptions(lastCommittedCategory);
          return;
        }
        lastCommittedCategory = nextCat;
        renderMarketFormCategoryOptions(nextCat);
      };
    }
    var descEl = document.getElementById('marketFormDescription');
    if (descEl) descEl.oninput = updateMarketDescCounter;
    var descTemplateResetBtn = document.getElementById('marketFormDescTemplateResetBtn');
    if (descTemplateResetBtn) {
      descTemplateResetBtn.onclick = function () {
        var cat = catEl ? catEl.value : '';
        if (!cat) { toast('먼저 종목을 선택해 주세요.'); return; }
        applyMarketDescTemplateForCategory(cat, '작성 중인 내용을 지우고 가이드를 다시 불러올까요?');
      };
    }
    wireMarketFormPriceInputs();
    var directWrap = document.getElementById('marketFormDirectLocationWrap');
    setupMarketDirectRegionPicker();
    Array.prototype.forEach.call(document.querySelectorAll('.market-form-deal-checkbox'), function (cb) {
      cb.onchange = function () {
        var checkedDirect = document.querySelector('.market-form-deal-checkbox[value="직거래"]');
        var isDirect = !!(checkedDirect && checkedDirect.checked);
        if (directWrap) directWrap.style.display = isDirect ? 'block' : 'none';
        if (!isDirect) resetMarketDirectRegionPicker();
        updateMarketFormSettlementVisibility();
      };
    });
    var submitBtn = document.getElementById('marketFormSubmitBtn');
    if (submitBtn) submitBtn.onclick = submitMarketForm;
  };

  // ───────────────────────── 상품 상세 화면 ─────────────────────────

  var detailState = { item: null, sliderIndex: 0, sellerProfile: null, sellerPhone: '', favoriteCount: 0, ratingAvg: 0, ratingCount: 0, myRating: 0, myNegoRequest: null, negoRequests: [], orderHistory: [], myOrder: null };

  // 입금기한 카운트다운(1초 간격) 핸들 — 이전에는 함수 지역 변수라 화면 밖에서 정지시킬 방법이
  // 없어, 상세 화면을 벗어나도(뒤로가기 없이 하단 네비로 다른 화면 이동 등) 타이머가 앱 세션
  // 내내 계속 돌며 배터리를 소모했다. 모듈 스코프로 끌어올려 재렌더링/화면 이탈 시 확실히 멈춘다.
  var marketDetailVaTimer = null;
  function stopMarketDetailVaTimer() {
    if (marketDetailVaTimer) {
      clearInterval(marketDetailVaTimer);
      marketDetailVaTimer = null;
    }
  }

  /** 취소(CANCELLED)·환불(REFUNDED)로 끝난 주문은 협상가를 소비한 것으로 보고 무효화한다
   * (renderMarketDetail의 가격 표시 초기화와 동일한 정책 — 구매/직거래 버튼도 같은 기준을 써야
   * 화면에 보이는 가격과 실제 결제 금액이 어긋나지 않는다).
   * getMarketOrderForItem은 "가장 최근" 주문 1건만 돌려주므로, 이 협상(nego)이 수락되기 이전에
   * 이미 취소·환불로 끝나있던 옛 주문(이 협상과 무관)까지 무조건 "소비됨"으로 오판하지 않도록,
   * 주문 생성 시각이 협상 수락 시각 이후일 때만 소비된 것으로 본다. 예: 구매자가 예전에 원가로
   * 주문했다가 취소한 뒤, 나중에 새로 가격 조정을 요청해 수락받은 경우 — 그 옛 취소 주문 때문에
   * 방금 수락된 조정가가 가려지던 버그(2026-09 실사례로 확인). */
  function marketNegoStillActiveForOrder(order, nego) {
    if (!order || (order.escrow_status !== 'CANCELLED' && order.escrow_status !== 'REFUNDED')) return true;
    if (nego && nego.decided_at && order.created_at) {
      return new Date(order.created_at).getTime() < new Date(nego.decided_at).getTime();
    }
    return false;
  }

  window.openMarketItemDetail = openMarketItemDetail; // 커뮤니티 허브 매물 카드에서 호출
  function openMarketItemDetail(itemId) {
    if (typeof window.showScreen === 'function') window.showScreen('marketItemDetailScreen');
    var body = document.getElementById('marketDetailBody');
    if (body) body.innerHTML = '<div class="market-loading">불러오는 중...</div>';
    // 판매자 프로필은 판매자 본인, 협상 신청자, 주문 구매자로 최대 3곳에서 겹쳐 조회될 수 있다
    // (예: 협상도 하고 실제 주문도 한 구매자는 이전에는 동일 프로필을 2번 조회했다). 상세 화면
    // 1회 진입당 사용자 id 기준으로 캐싱해 중복 네트워크 요청(=불필요한 모뎀 웨이크업)을 없앤다.
    var sellerProfileCache = {};
    function getCachedSellerProfile(s, userId) {
      if (Object.prototype.hasOwnProperty.call(sellerProfileCache, userId)) return sellerProfileCache[userId];
      var p = s.getSellerPublicProfile(userId).catch(function () { return null; });
      sellerProfileCache[userId] = p;
      return p;
    }
    loadMarketService()
      .then(function (s) {
        s.incrementMarketItemView(itemId).catch(function () {});
        return Promise.all([s.getMarketItem(itemId), s.getMySupabaseUserId(), s.getMarketOrderForItem(itemId)])
          .then(function (res) {
            var item = res[0];
            var myUserId = res[1];
            var isMine = myUserId && item.user_id === myUserId;
            return Promise.all([
              getCachedSellerProfile(s, item.user_id),
              s.getSellerPhone(item.user_id).catch(function () { return ''; }),
              s.getMarketFavoriteCount(item.id).catch(function () { return 0; }),
              s.getSellerRatingAggregate(item.user_id).catch(function () { return { avg: 0, count: 0 }; }),
              res[2] && res[2].escrow_status === 'CONFIRMED' ? s.getMyRatingForOrder(res[2].id).catch(function () { return 0; }) : Promise.resolve(0),
              item.negotiable ? s.getMarketNegoRequestsForItem(item.id).catch(function () { return []; }) : Promise.resolve([]),
            ]).then(function (extra) {
              var negoRows = extra[5] || [];
              var myNegoRequest = !isMine ? (negoRows.filter(function (r) { return r.buyer_id === myUserId; })[0] || null) : null;
              // 판매자에게는 결정 여부와 무관하게 전체 요청 이력을 보여준다(수락/거절 후에도
              // 목록에서 사라지지 않고 상태만 갱신되어야 하므로 PENDING만 걸러내지 않는다).
              var sellerNego = isMine ? negoRows : [];
              return Promise.all(sellerNego.map(function (r) { return getCachedSellerProfile(s, r.buyer_id); }))
                .then(function (buyerProfiles) {
                  var sellerNegoWithBuyer = sellerNego.map(function (r, i) { return Object.assign({}, r, { buyerProfile: buyerProfiles[i] }); });
                  // 판매자 전용 "거래내역" — 해당 상품의 전체 주문(입금/구매확정/환불 등)을 시간순으로 표시.
                  return (isMine ? s.getMarketOrdersForItem(item.id).catch(function () { return []; }) : Promise.resolve([]))
                    .then(function (orders) {
                      return Promise.all(orders.map(function (o) {
                        var revealPhone = marketOrderRevealsPhone(o.escrow_status);
                        return Promise.all([
                          getCachedSellerProfile(s, o.buyer_id),
                          revealPhone ? s.getBuyerPhone(o.buyer_id).catch(function () { return ''; }) : Promise.resolve(''),
                        ]);
                      })).then(function (pairs) {
                        var orderHistory = orders.map(function (o, i) {
                          return Object.assign({}, o, { buyerProfile: pairs[i][0], buyerPhone: pairs[i][1] });
                        });
                        return {
                          item: item, myUserId: myUserId, myOrder: res[2],
                          sellerProfile: extra[0], sellerPhone: extra[1], favoriteCount: extra[2], ratingAgg: extra[3], myRating: extra[4],
                          myNegoRequest: myNegoRequest, negoRequests: sellerNegoWithBuyer, orderHistory: orderHistory,
                        };
                      });
                    });
                });
            });
          });
      })
      .then(function (res) {
        detailState.item = res.item;
        detailState.sliderIndex = 0;
        detailState.sellerProfile = res.sellerProfile;
        detailState.sellerPhone = res.sellerPhone || '';
        detailState.favoriteCount = res.favoriteCount;
        detailState.ratingAvg = res.ratingAgg ? res.ratingAgg.avg : 0;
        detailState.ratingCount = res.ratingAgg ? res.ratingAgg.count : 0;
        detailState.myRating = res.myRating || 0;
        detailState.myNegoRequest = res.myNegoRequest;
        detailState.negoRequests = res.negoRequests;
        detailState.orderHistory = res.orderHistory;
        renderMarketDetail(res.myUserId, res.myOrder);
      })
      .catch(function (err) {
        if (body) body.innerHTML = '<div class="market-empty">상품을 불러오지 못했습니다: ' + escapeHtml(err.message || String(err)) + '</div>';
      });
  }

  function renderMarketDetail(myUserId, myOrder) {
    var item = detailState.item;
    var body = document.getElementById('marketDetailBody');
    if (!body || !item) return;
    detailState.myOrder = myOrder || null;
    var images = item.images && item.images.length ? item.images : ['assets/img/profile-placeholder.svg'];
    var isMine = myUserId && item.user_id === myUserId;

    // 신고 3건 이상 누적으로 차단된 판매자의 상품 — 판매자 본인·관리자를 제외하고는 상세
    // 열람을 안내 문구로 대체한다(목록에는 "사기 피해 접수" 배지와 함께 계속 노출됨).
    if (homeState.blockedSellerIds.has(item.user_id) && !isMine && !marketIsAdminUser()) {
      body.innerHTML = '<div class="market-empty market-report-blocked-notice">신고 누적으로 열람이 제한된 상품입니다.</div>';
      var headerDeleteBtnBlocked = document.getElementById('marketDetailHeaderDeleteBtn');
      if (headerDeleteBtnBlocked) headerDeleteBtnBlocked.classList.add('hidden');
      return;
    }

    var isUnavailableStatus = item.status === 'RESERVED' || item.status === 'SOLD';
    var sliderHtml =
      '<div class="market-detail-slider' + (isUnavailableStatus ? ' market-detail-slider--dimmed' : '') + '" id="marketDetailSlider">' +
        '<div class="market-detail-slider__track" id="marketDetailSliderTrack">' +
          images.map(function (url) {
            return '<img class="market-detail-slider__img" src="' + escapeHtml(url) + '" alt="" loading="lazy" decoding="async" />';
          }).join('') +
        '</div>' +
        (images.length > 1
          ? '<div class="market-detail-slider__dots">' +
              images.map(function (_, i) {
                return '<span class="market-detail-slider__dot' + (i === 0 ? ' active' : '') + '"></span>';
              }).join('') +
            '</div>'
          : '') +
        marketDetailImageStatusBadgeHtml(item.status) +
      '</div>';

    var dealMethodText = (item.deal_method || []).join(', ') + (item.direct_deal_location ? (' (' + escapeHtml(item.direct_deal_location) + ')') : '');

    var actionHtml;
    if (isMine && item.status === 'SOLD' && marketIsAdminUser()) {
      // 관리자 본인이 판매한 구매확정(SOLD) 상품 — 일반 판매자와 달리 삭제(실거래 기록이라
      // DB 외래키로도 보호됨) 대신 끌어올리기·수정·숨기기(목록/검색 노출 토글)를 계속 쓸 수
      // 있게 한다. 숨기기는 status를 건드리지 않고 별도 hidden 플래그만 토글(뱃지 등 기존
      // SOLD 표시는 그대로 유지) — 서버(RLS)가 숨김 상태를 강제하므로 일반 사용자는 목록·검색
      // 어디서도 이 상품을 볼 수 없다.
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailBumpBtn">끌어올리기</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailEditBtn">수정</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailHideToggleBtn">' + (item.hidden ? '보이기' : '숨기기') + '</button>' +
        '</div>';
    } else if (isMine && item.status === 'SOLD') {
      // 판매 완료된 상품은 더 이상 끌어올리기·수정·삭제·거래 액션이 의미가 없으므로
      // 하단 버튼 블록 자체를 표시하지 않는다(그 외 상태에서는 버튼 블록 유지).
      actionHtml = '';
    } else if (isMine) {
      // 예약중(거래 진행 중)인 상품은 구매자와의 거래가 완결되기 전까지 삭제·수동 거래완료를 할 수 없다.
      // 삭제는 상단 헤더의 휴지통 아이콘으로 이관됐고(renderMarketDetail 참고), 이 값은 그 아이콘의
      // 비활성 상태에도 그대로 재사용된다.
      var deleteDisabled = item.status === 'RESERVED';
      // 예약중 상태에서는 끌어올리기·수정이 거래 내용과 어긋날 수 있으므로 비활성화
      // (판매완료 상태는 이 분기에 도달하지 않음 — 위쪽 SOLD 분기에서 별도 처리).
      var bumpEditDisabled = item.status === 'RESERVED';
      // 직거래는 안전결제 없이 현장에서 대금·물품을 주고받으므로, 예약(RESERVED) 중인 직거래
      // 건이 있으면 구매자 화면의 "구매 확정하기/예약 취소"와 동일한 디자인의 버튼을
      // 판매자 화면 하단에도 배치해 판매자도 거래완료·예약취소를 처리할 수 있게 한다.
      var activeDirectDealOrder = (detailState.orderHistory || []).filter(function (o) {
        return o.escrow_status === 'RESERVED' && o.deal_type === 'DIRECT_DEAL';
      })[0] || null;
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--outline' + (bumpEditDisabled ? ' market-btn--disabled' : '') + '" id="marketDetailBumpBtn"' + (bumpEditDisabled ? ' disabled' : '') + '>끌어올리기</button>' +
          '<button type="button" class="market-btn market-btn--outline' + (bumpEditDisabled ? ' market-btn--disabled' : '') + '" id="marketDetailEditBtn"' + (bumpEditDisabled ? ' disabled' : '') + '>수정</button>' +
          '<button type="button" class="market-btn market-btn--primary' + (deleteDisabled ? ' market-btn--disabled' : '') + '" id="marketDetailManualSoldBtn"' + (deleteDisabled ? ' disabled' : '') + '>거래완료</button>' +
        '</div>' +
        (activeDirectDealOrder
          ? '<div class="market-detail-actions">' +
              '<button type="button" class="market-btn market-btn--primary" id="marketDetailSellerCompleteBtn" data-order-id="' + activeDirectDealOrder.id + '">거래완료</button>' +
              '<button type="button" class="market-btn market-btn--outline" id="marketDetailSellerCancelBtn" data-order-id="' + activeDirectDealOrder.id + '">예약 취소</button>' +
            '</div>'
          : '');
    } else if (myOrder && myOrder.escrow_status === 'PAID' && (myOrder.return_status === 'DISPUTED' || myOrder.return_status === 'COMPLETED')) {
      // 이의제기 중엔 인라인 [합의완료] 버튼(marketBuyerReturnHtml)이, 반품완료 후엔 별도 액션이 필요 없다.
      actionHtml = '';
    } else if (myOrder && myOrder.escrow_status === 'PAID' && myOrder.return_status === 'REQUESTED') {
      actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>판매자의 반품 주소 등록을 기다리는 중입니다</button>';
    } else if (myOrder && myOrder.escrow_status === 'PAID' && myOrder.return_status === 'ADDRESS_SET') {
      actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>반품 송장번호를 등록해 주세요</button>';
    } else if (myOrder && myOrder.escrow_status === 'PAID' && myOrder.return_status === 'DELIVERED') {
      actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>판매자의 반품 확인을 기다리는 중입니다</button>';
    } else if (myOrder && myOrder.escrow_status === 'PAID' && myOrder.delivery_status === 'DELIVERED') {
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--primary" id="marketDetailConfirmBtn">구매 확정</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailReturnToggleBtn">반품 신청</button>' +
        '</div>' +
        '<div id="marketReturnRequestForm" class="market-refund-form" style="display:none;">' +
          '<p class="market-form-hint">환불 받으실 계좌 정보를 입력해 주세요. 반품 상품이 판매자에게 배송완료되면 환불됩니다.</p>' +
          '<select id="marketReturnBank" class="market-form-select"></select>' +
          '<input id="marketReturnAccountNumber" class="market-form-input" inputmode="numeric" placeholder="환불 계좌번호(숫자만)" />' +
          '<input id="marketReturnHolderName" class="market-form-input" placeholder="예금주명(본인)" />' +
          '<button type="button" class="market-btn market-btn--danger" id="marketReturnRequestSubmitBtn">반품 신청</button>' +
        '</div>';
    } else if (myOrder && myOrder.escrow_status === 'PAID') {
      // 배송완료 전에는 [구매 확정]을 비활성화해 실수로 물품을 받기 전에 확정을 눌러버리는
      // 사고를 막는다(배송완료 상태가 되면 위 분기(delivery_status === 'DELIVERED')로 넘어가
      // 자동으로 활성화된 버튼이 렌더링된다).
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--primary market-btn--disabled" id="marketDetailConfirmBtn" disabled title="배송완료 후 구매 확정이 가능합니다">구매 확정하기</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailRefundToggleBtn">구매 취소</button>' +
        '</div>' +
        '<div id="marketRefundForm" class="market-refund-form" style="display:none;">' +
          '<p class="market-form-hint">본인 명의 환불 계좌로 상품가(수수료 1,000원 제외)가 환불됩니다.</p>' +
          '<select id="marketRefundBank" class="market-form-select"></select>' +
          '<input id="marketRefundAccountNumber" class="market-form-input" inputmode="numeric" placeholder="환불 계좌번호(숫자만)" />' +
          '<input id="marketRefundHolderName" class="market-form-input" placeholder="예금주명(본인)" />' +
          '<button type="button" class="market-btn market-btn--danger" id="marketRefundSubmitBtn">구매 취소 및 환불 신청</button>' +
        '</div>';
    } else if (myOrder && myOrder.escrow_status === 'PENDING') {
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--disabled" disabled>입금 확인 대기 중입니다</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailCancelOrderBtn">구매 취소</button>' +
        '</div>';
    } else if (myOrder && myOrder.escrow_status === 'RESERVED') {
      actionHtml =
        '<div class="market-detail-actions">' +
          '<button type="button" class="market-btn market-btn--primary" id="marketDetailConfirmBtn">구매 확정하기</button>' +
          '<button type="button" class="market-btn market-btn--outline" id="marketDetailCancelOrderBtn">예약 취소</button>' +
        '</div>';
    } else if (myOrder && myOrder.escrow_status === 'CONFIRMED') {
      actionHtml =
        '<div class="market-rating-widget">' +
          '<p class="market-rating-widget__title">⭐ 판매자 만족도 평가</p>' +
          '<p class="market-rating-widget__hint" id="marketRatingHint">' + marketRatingHintText(detailState.myRating) + '</p>' +
          '<div class="market-rating-widget__stars" id="marketRatingStars">' +
            [1, 2, 3, 4, 5].map(function (i) {
              var filled = (detailState.myRating >= 2 ? detailState.myRating : 0) >= i;
              return '<button type="button" class="market-rating-star-btn' + (filled ? ' filled' : '') + '" data-score="' + i + '" aria-label="' + i + '점 평가">' +
                '<svg viewBox="0 0 20 20" width="30" height="30"><path d="' + AFFILIATE_STAR_PATH + '" fill="currentColor"></path></svg>' +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>';
    } else if (item.status === 'SOLD') {
      actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>판매 완료된 상품입니다</button>';
    } else if (item.status === 'RESERVED') {
      actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>거래 진행 중인 상품입니다</button>';
    } else {
      var supportsPostDeal = item.deal_method && item.deal_method.indexOf('택배거래') !== -1;
      var supportsDirectDeal = item.deal_method && item.deal_method.indexOf('직거래') !== -1;
      if (!supportsPostDeal && !supportsDirectDeal) {
        actionHtml = '<button type="button" class="market-btn market-btn--disabled" disabled>거래 방법이 설정되지 않은 상품입니다</button>';
      } else {
        actionHtml =
          '<div class="market-detail-actions">' +
            (supportsPostDeal
              ? '<button type="button" class="market-btn market-btn--primary" id="marketDetailBuyBtn">택배거래(안전결제)</button>'
              : '') +
            (supportsDirectDeal
              ? '<button type="button" class="market-btn market-btn--outline" id="marketDetailDirectDealBtn">직거래</button>'
              : '') +
          '</div>';
      }
    }

    var seller = detailState.sellerProfile;
    var sellerName = marketSellerDisplayName(seller);
    var sellerAvatarUrl = (seller && seller.profile_image_url) || 'assets/img/profile-placeholder.svg';
    var sellerRatingAvgFixed = Math.round((Number(detailState.ratingAvg) || 0) * 10) / 10;
    var sellerRowHtml =
      '<div class="market-detail-seller-row">' +
        '<div class="market-detail-seller-row__left">' +
          '<img id="marketDetailSellerAvatar" class="market-detail-seller-avatar" src="' + escapeHtml(sellerAvatarUrl) + '" alt="' + escapeHtml(sellerName) + '님 판매 상품 리스트 보기" />' +
          '<span id="marketDetailSellerName" class="market-detail-seller-name" title="' + escapeHtml(sellerName) + '님 판매 상품 리스트 보기">' + escapeHtml(sellerName) + '</span>' +
          '<span class="market-detail-seller-rating">(' + sellerRatingAvgFixed.toFixed(1) + '/5)</span>' +
          '<span class="market-detail-seller-sep">·</span>' +
          '<span>' + escapeHtml(item.sub_category || '') + '</span>' +
          '<span class="market-detail-seller-sep">·</span>' +
          '<span>' + escapeHtml(marketFormatDate(item.created_at)) + '</span>' +
        '</div>' +
        '<div class="market-detail-seller-row__right">' +
          '<span class="market-detail-stat">' + MARKET_EYE_ICON_SVG + (Number(item.view_count) || 0) + '</span>' +
          '<span class="market-detail-stat">' + MARKET_HEART_ICON_SVG + (detailState.favoriteCount || 0) + '</span>' +
        '</div>' +
      '</div>';

    var nego = detailState.myNegoRequest;
    // buyerHasActiveOrder: 구매자에게 현재 진행 중(취소/환불로 끝나지 않은)인 주문이 있는지.
    // "가격 조정 요구" 폼 노출 여부는 이 값만으로 판단해야 한다 — marketNegoStillActiveForOrder는
    // "이 협상가가 이 주문 이력 기준으로 아직 유효한가"를 묻는 별개의 질문이라, 오래되고 이미
    // 종료된 주문(현재 협상보다 앞선 시점)이 하나라도 있으면 오작동해 폼이 아예 사라지는 문제가 있었다.
    var buyerHasActiveOrder = !!(myOrder && myOrder.escrow_status !== 'CANCELLED' && myOrder.escrow_status !== 'REFUNDED');
    // 수락된 가격 조정 — 판매자와 해당 예약자(구매 예정자) 화면에만 취소선 원가 + 조정가를 표시.
    // 다른 사용자가 보는 목록/상세에는 영향 없음(각자 화면 기준으로만 계산). 취소·환불로 끝난
    // 거래는 협상가를 소비한 것으로 보고 무효화한다(marketNegoStillActiveForOrder).
    var acceptedNego = isMine
      ? (detailState.negoRequests || []).filter(function (r) {
          if (r.status !== 'ACCEPTED') return false;
          var order = (detailState.orderHistory || []).find(function (o) { return o.buyer_id === r.buyer_id; });
          return marketNegoStillActiveForOrder(order, r);
        })[0] || null
      : (nego && nego.status === 'ACCEPTED' && marketNegoStillActiveForOrder(myOrder, nego) ? nego : null);

    var priceRowHtml;
    if (acceptedNego) {
      // 가격 조정 수락 시 구매자·판매자 화면에 한해(위 acceptedNego 계산 참고) 구입가·판매가를
      // 모두 취소선으로, 조정된 최종가만 오렌지로 표시한다.
      var negoPurchasePrice = item.purchase_price != null ? Number(item.purchase_price) : 0;
      priceRowHtml =
        '<div class="market-detail-price market-detail-price--negotiated">' +
          (negoPurchasePrice > 0 ? '<span class="market-detail-price__original">' + formatPrice(negoPurchasePrice) + '원</span>' : '') +
          '<span class="market-detail-price__original">' + formatPrice(item.price) + '원</span>' +
          '<span class="market-detail-price__final">' + formatPrice(acceptedNego.requested_price) + '원</span>' +
        '</div>' +
        (!isMine && !myOrder
          ? '<div class="market-nego-status market-nego-status--accepted">판매자가 가격 조정을 수락했습니다. 조정된 금액으로 구매할 수 있습니다.</div>'
          : '');
    } else if (!isMine && item.negotiable && !buyerHasActiveOrder) {
      if (nego && nego.status === 'PENDING') {
        priceRowHtml =
          marketDetailPlainPriceHtml(item) +
          '<div class="market-nego-status market-nego-status--pending">가격 조정 요청 중 (제안가 ' + formatPrice(nego.requested_price) + '원)</div>';
      } else {
        priceRowHtml =
          marketDetailPlainPriceHtml(item) +
          (nego && nego.status === 'REJECTED'
            ? '<div class="market-nego-status market-nego-status--rejected">네고 불가 (이전 제안 ' + formatPrice(nego.requested_price) + '원이 거절되었습니다)</div>'
            : '') +
          (nego && nego.status === 'CANCELLED'
            ? '<div class="market-nego-status market-nego-status--rejected">이전 제안(' + formatPrice(nego.requested_price) + '원)이 취소되었습니다. 새로 제안할 수 있습니다.</div>'
            : '') +
          '<div class="market-nego-form">' +
            '<input type="text" inputmode="numeric" id="marketNegoPriceInput" class="market-form-input market-nego-input" placeholder="희망 가격(숫자만)" />' +
            '<button type="button" class="market-btn market-btn--outline market-nego-submit-btn" id="marketNegoSubmitBtn">가격 조정 요구</button>' +
          '</div>';
      }
    } else {
      priceRowHtml = marketDetailPlainPriceHtml(item);
    }

    // 판매자 전용 "거래내역" — 예약(RESERVED/PENDING) 시점부터 구매자 연락처를 노출하되,
    // 본인(판매자) 연락처는 표시하지 않는다. 취소(CANCELLED)·환불(REFUNDED, 조기환불·반품환불
    // 모두 포함)로 끝난 거래는 더 이상 진행 중이 아니므로 거래/반품 진행 상태를 표시하지 않고
    // 초기 판매 등록 상태처럼 보이게 한다.
    var orderRowsHtml = '';
    var activeOrderHistory = (detailState.orderHistory || []).filter(function (o) {
      return o.escrow_status !== 'CANCELLED' && o.escrow_status !== 'REFUNDED';
    });

    // 가격 조정 요청은 구매자당 1건(유니크)이라, "진행 중인(취소·환불로 끝나지 않은)" 주문이 이미
    // 있는 구매자의 요청은 해당 주문의 거래 상대 정보 카드 아래에 발생 순서대로 붙여서 보여준다
    // (요청 → 주문 흐름이 한 곳에 보이게). 아직 주문으로 이어지지 않았거나, 예전 주문이 취소·환불로
    // 끝나 더 이상 진행 중이 아닌 구매자의 요청은 별도 목록으로 상단에 남긴다 — activeOrderHistory
    // 기준으로 판단해야 한다(취소·환불된 "죽은" 주문만 있는 구매자를 orderBuyerIds에 잘못 포함시키면,
    // 그 주문은 orderRowsHtml에서 이미 걸러졌는데 네고 요청도 이 필터에 걸려 두 곳 어디에도 표시되지
    // 않는 버그가 생긴다).
    var orderBuyerIds = {};
    if (isMine) {
      activeOrderHistory.forEach(function (o) { orderBuyerIds[o.buyer_id] = true; });
    }
    var negoRowsHtml = '';
    if (isMine && detailState.negoRequests && detailState.negoRequests.length) {
      negoRowsHtml = detailState.negoRequests
        .filter(function (r) { return !orderBuyerIds[r.buyer_id]; })
        .map(marketNegoRowHtml)
        .join('');
    }

    if (isMine && activeOrderHistory.length) {
      orderRowsHtml = activeOrderHistory.map(function (o) {
        var bp = o.buyerProfile;
        var bName = marketSellerDisplayName(bp);
        var bAvatar = (bp && bp.profile_image_url) || 'assets/img/profile-placeholder.svg';
        // 구매자 연락처는 전화·문자 버튼이 붙은 상대방 카드(marketCounterpartCardHtml)로 대체 —
        // 텍스트로 따로 또 보여주지 않는다.
        var counterpartHtml = marketOrderRevealsPhone(o.escrow_status)
          ? marketCounterpartCardHtml(bAvatar, bName, o.buyerPhone, o.escrow_status === 'CONFIRMED', o.buyer_id, item.id)
          : '';
        // 이 구매자가 제출한 가격 조정 요청(있다면) — 거래 상대 정보 카드 바로 아래, 발생 순서에 표시.
        // 이 주문이 이미 입금완료(PAID) 이후 단계면 수락된 가격 조정의 취소 버튼은 숨긴다(취소는
        // 입금완료 전까지만 허용).
        var negoForThisOrder = (detailState.negoRequests || []).find(function (r) { return r.buyer_id === o.buyer_id; });
        var negoHtml = negoForThisOrder ? marketNegoAmountRowHtml(negoForThisOrder, false, marketNegoOrderPastPayment(o.escrow_status)) : '';
        // 판매자에게는 실제 정산받는 금액(수수료 차감된 item_price)을 보여준다 — amount는
        // 구매자가 실제로 입금한 총액(수수료 포함)이라 판매자 관점에서는 오해를 줄 수 있다.
        var sellerAmountLabelText = o.deal_type === 'DIRECT_DEAL' ? '거래 금액 : ' : '입금 금액 : ';
        var sellerAmountValueText = formatPrice(o.item_price) + '원';
        return '<div class="market-nego-divider"></div>' +
          marketDealStepsHtml(o) +
          counterpartHtml +
          negoHtml +
          marketDealAmountStatusHtml(sellerAmountLabelText, sellerAmountValueText, o.escrow_status, o.va_due_at) +
          marketDeliveryAddressLineHtml(o) +
          marketSellerDeliveryHtml(o) +
          marketSellerReturnHtml(o);
      }).join('');
    }

    var dealsHistoryHtml = (negoRowsHtml || orderRowsHtml)
      ? '<div class="market-order-history"><div class="market-nego-divider"></div>' +
        '<p class="market-order-history__title--deal-status">거래 진행 상태</p>' +
        negoRowsHtml + orderRowsHtml + '</div>'
      : '';

    // 구매자 전용 "거래내역" — 안전결제로 구매하기 클릭 후, 이후 화면을 나갔다 돌아와도
    // 6단계 진행 스텝바·판매자 연락처(전화·문자 바로가기)를 계속 확인할 수 있게 한다.
    // 단, 거래가 취소(CANCELLED)되었거나 환불(REFUNDED, 조기환불·반품환불 모두 포함)로
    // 끝난 경우엔 더 이상 진행 중인 거래가 아니므로 기록을 표시하지 않고 초기 판매 등록
    // 상태처럼 보이게 한다(상단 액션 버튼은 이미 item.status 기준으로 "구매하기"로 복귀함).
    // (buyerHasActiveOrder는 위 priceRowHtml 계산에서 이미 선언됨)

    // 구매자 전용 — 아직 진행 중인 주문으로 이어지지 않은 내 가격 조정 요청의 결과(수락/거절)를
    // 판매자 화면(negoRowsHtml)과 동일하게 "거래 진행 상태" 카드로 보여준다. 진행 중인 주문이
    // 이미 있으면 그 주문 카드(아래 buyerOrderHistoryHtml)에 함께 표시하므로 여기서는 생략.
    // PENDING은 상단 가격 영역에 이미 안내가 있어(priceRowHtml) 여기서는 결정된 건만 다룬다.
    var buyerNegoOnlyHtml = '';
    if (!isMine && !buyerHasActiveOrder && nego && (nego.status === 'ACCEPTED' || nego.status === 'REJECTED' || nego.status === 'CANCELLED')) {
      buyerNegoOnlyHtml =
        '<div class="market-order-history"><div class="market-nego-divider"></div>' +
        '<p class="market-order-history__title--deal-status">거래 진행 상태</p>' +
        marketNegoAmountRowHtml(nego, true) +
        '</div>';
    }

    var buyerOrderHistoryHtml = '';
    if (!isMine && buyerHasActiveOrder) {
      var sp = detailState.sellerProfile;
      var sellerName = marketSellerDisplayName(sp);
      var sellerAvatar = (sp && sp.profile_image_url) || 'assets/img/profile-placeholder.svg';
      var isDirectDeal = myOrder.deal_type === 'DIRECT_DEAL';
      var buyerAmountLabelText = isDirectDeal ? '거래 금액 : ' : '입금 금액 : ';
      var buyerAmountValueText = formatPrice(myOrder.amount) + '원';
      var vaLineHtml = myOrder.va_account_number
        ? marketDealInfoLineHtml('가상 계좌 : ', escapeHtml((myOrder.va_bank_name || '') + ' ' + myOrder.va_account_number), myOrder.va_account_number)
        : '';
      var sellerCounterpartHtml = marketOrderRevealsPhone(myOrder.escrow_status)
        ? marketCounterpartCardHtml(sellerAvatar, sellerName, detailState.sellerPhone, myOrder.escrow_status === 'CONFIRMED', item.user_id, item.id)
        : '';
      // 이 거래에 연결된 가격 조정 요청(있다면) — 판매자 화면(negoHtml, 위 dealsHistoryHtml)과
      // 동일한 위치(거래 상대 정보 카드 바로 아래)에 보여준다. 구매자 화면이라 수락/거절 버튼은
      // 감추고 상태 배지만 표시(readOnly=true). 이 주문이 이미 입금완료(PAID) 이후 단계면
      // 수락된 가격 조정의 취소 버튼도 숨긴다(취소는 입금완료 전까지만 허용).
      var buyerNegoHtml = nego ? marketNegoAmountRowHtml(nego, true, marketNegoOrderPastPayment(myOrder.escrow_status)) : '';
      buyerOrderHistoryHtml =
        '<div class="market-order-history">' +
          '<div class="market-nego-divider"></div>' +
          '<p class="market-order-history__title--deal-status">거래 진행 상태</p>' +
          marketDealStepsHtml(myOrder) +
          sellerCounterpartHtml +
          buyerNegoHtml +
          marketDealAmountStatusHtml(buyerAmountLabelText, buyerAmountValueText, myOrder.escrow_status, myOrder.va_due_at) +
          vaLineHtml +
          marketDeliveryAddressLineHtml(myOrder) +
          marketBuyerDeliveryHtml(myOrder) +
          marketBuyerReturnHtml(myOrder) +
        '</div>';
    }

    body.innerHTML =
      sliderHtml +
      '<div class="market-detail-info">' +
        sellerRowHtml +
        '<div class="market-detail-title">' + escapeHtml(item.title) + '</div>' +
        priceRowHtml +
        '<div class="market-detail-meta">' +
          '<span>' + escapeHtml(item.condition) + '</span>' +
          '<span>' + escapeHtml(dealMethodText) + '</span>' +
        '</div>' +
        '<div class="market-detail-desc">' + escapeHtml(item.description || '').replace(/\n/g, '<br/>') + '</div>' +
        marketDisclaimerBannerHtml() +
        dealsHistoryHtml +
        buyerNegoOnlyHtml +
        buyerOrderHistoryHtml +
      '</div>';

    // 하단 액션 버튼은 body 레벨 플로팅 바(#marketDetailFloatingBar)에 렌더링한다 —
    // .market-scroll-area 안에 있으면 전역 .screen.active 스크롤 컨테이너와 겹쳐 버튼이
    // 눌리지 않는 문제가 있어 하단 네비와 동일하게 완전히 분리했다.
    var floatingBar = document.getElementById('marketDetailFloatingBar');
    var floatingBarContent = document.getElementById('marketDetailFloatingBarContent');
    var hideFloatingBar = isMine && item.status === 'SOLD' && !marketIsAdminUser();
    if (floatingBarContent) floatingBarContent.innerHTML = hideFloatingBar ? '' : '<div class="market-detail-action-bar">' + actionHtml + '</div>';
    if (floatingBar) floatingBar.style.display = hideFloatingBar ? 'none' : 'block';

    wireMarketDetailSlider();
    // 거래내역의 입금기한 카운트다운 — 판매자 화면엔 여러 건이 동시에 있을 수 있어 클래스
    // 기준으로 전체를 매초 갱신한다(대회 참가신청 입금기한 표시와 동일 로직). 재렌더링마다
    // 이전 타이머부터 정리해 중복 실행을 막는다.
    stopMarketDetailVaTimer();
    if (document.querySelector('.market-tx-row__due')) {
      marketDetailVaTimer = setInterval(function () {
        var els = document.querySelectorAll('.market-tx-row__due');
        if (!els.length) {
          stopMarketDetailVaTimer();
          return;
        }
        Array.prototype.forEach.call(els, function (el) {
          el.textContent = marketFormatRemaining(el.getAttribute('data-va-due'), el.getAttribute('data-va-expired-text'));
        });
      }, 1000);
    }
    var openSellerItemsFn = function () { openMarketSellerItemsModal(item.user_id); };
    var sellerAvatarEl = document.getElementById('marketDetailSellerAvatar');
    if (sellerAvatarEl) sellerAvatarEl.onclick = openSellerItemsFn;
    var sellerNameEl = document.getElementById('marketDetailSellerName');
    if (sellerNameEl) sellerNameEl.onclick = openSellerItemsFn;
    var buyBtn = document.getElementById('marketDetailBuyBtn');
    if (buyBtn) buyBtn.onclick = function () { handleMarketBuy(item); };
    var directDealBtn = document.getElementById('marketDetailDirectDealBtn');
    if (directDealBtn) directDealBtn.onclick = function () { handleMarketDirectDeal(item, directDealBtn); };
    var confirmBtn = document.getElementById('marketDetailConfirmBtn');
    if (confirmBtn) confirmBtn.onclick = function () { handleMarketConfirmPurchase(item.id, myOrder.id); };
    var cancelOrderBtn = document.getElementById('marketDetailCancelOrderBtn');
    if (cancelOrderBtn) cancelOrderBtn.onclick = function () { handleMarketCancelOrder(item.id, myOrder.id); };
    var refundToggleBtn = document.getElementById('marketDetailRefundToggleBtn');
    if (refundToggleBtn) {
      refundToggleBtn.onclick = function () {
        var form = document.getElementById('marketRefundForm');
        if (!form) return;
        var showing = form.style.display !== 'none';
        form.style.display = showing ? 'none' : 'block';
        if (!showing) renderMarketFormBankOptionsInto('marketRefundBank');
      };
    }
    var refundSubmitBtn = document.getElementById('marketRefundSubmitBtn');
    if (refundSubmitBtn) refundSubmitBtn.onclick = function () { handleMarketRefundSubmit(item.id, myOrder.id, refundSubmitBtn); };
    var returnToggleBtn = document.getElementById('marketDetailReturnToggleBtn');
    if (returnToggleBtn) {
      returnToggleBtn.onclick = function () {
        var form = document.getElementById('marketReturnRequestForm');
        if (!form) return;
        var showing = form.style.display !== 'none';
        form.style.display = showing ? 'none' : 'block';
        if (!showing) renderMarketFormBankOptionsInto('marketReturnBank');
      };
    }
    var returnSubmitBtn = document.getElementById('marketReturnRequestSubmitBtn');
    if (returnSubmitBtn) returnSubmitBtn.onclick = function () { handleMarketReturnRequestSubmit(item.id, myOrder.id, returnSubmitBtn); };
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-confirm-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var form = document.querySelector('.market-return-address-form[data-order-id="' + orderId + '"]');
        if (form) form.classList.remove('is-hidden');
        btn.style.display = 'none';
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-zip-search-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var wrap = document.querySelector('.market-return-address[data-order-id="' + orderId + '"]');
        if (!wrap) return;
        openDaumPostcode(function (result) {
          var zipEl = wrap.querySelector('.market-return-zip');
          var addr1El = wrap.querySelector('.market-return-address1');
          var addr2El = wrap.querySelector('.market-return-address2');
          if (zipEl) zipEl.value = result.zonecode;
          if (addr1El) addr1El.value = result.address;
          if (addr2El) addr2El.focus();
        });
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-address-submit-btn'), function (btn) {
      btn.onclick = function () { handleMarketSetReturnAddress(item.id, btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-delivery-submit-btn'), function (btn) {
      btn.onclick = function () { handleMarketSetReturnTracking(item.id, btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-delivery-edit-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var form = document.querySelector('.market-return-delivery-form[data-order-id="' + orderId + '"]');
        if (form) form.classList.remove('is-hidden');
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-delivery-edit-cancel-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var form = document.querySelector('.market-return-delivery-form[data-order-id="' + orderId + '"]');
        if (form) form.classList.add('is-hidden');
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-complete-btn'), function (btn) {
      btn.onclick = function () { handleMarketReturnComplete(item.id, btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-dispute-btn'), function (btn) {
      btn.onclick = function () { handleMarketReturnDispute(item.id, btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-return-agree-btn'), function (btn) {
      btn.onclick = function () { handleMarketReturnAgree(item.id, btn.getAttribute('data-order-id'), btn); };
    });
    var bumpBtn = document.getElementById('marketDetailBumpBtn');
    if (bumpBtn) bumpBtn.onclick = function () { handleBump(item.id, bumpBtn); };
    var editBtn = document.getElementById('marketDetailEditBtn');
    if (editBtn) editBtn.onclick = function () { window.navigateToMarketFormForEdit(item); };
    var manualSoldBtn = document.getElementById('marketDetailManualSoldBtn');
    if (manualSoldBtn) manualSoldBtn.onclick = function () { handleMarketManualSoldComplete(item.id); };
    // 삭제는 상단 헤더의 휴지통 아이콘으로 이관 — 판매완료(SOLD) 상품은 원래도 삭제 불가라 숨기고,
    // 예약중(RESERVED)은 하단 끌어올리기·수정과 동일하게 비활성 처리한다(deleteDisabled 재사용).
    var headerDeleteBtn = document.getElementById('marketDetailHeaderDeleteBtn');
    if (headerDeleteBtn) {
      var showHeaderDelete = isMine && item.status !== 'SOLD';
      headerDeleteBtn.classList.toggle('hidden', !showHeaderDelete);
      headerDeleteBtn.disabled = showHeaderDelete && item.status === 'RESERVED';
      headerDeleteBtn.onclick = function () { handleMarketDelete(item.id); };
    }
    var hideToggleBtn = document.getElementById('marketDetailHideToggleBtn');
    if (hideToggleBtn) hideToggleBtn.onclick = function () { handleMarketHideToggle(item.id, !item.hidden); };
    var sellerCompleteBtn = document.getElementById('marketDetailSellerCompleteBtn');
    if (sellerCompleteBtn) {
      sellerCompleteBtn.onclick = function () {
        handleMarketSellerComplete(item.id, sellerCompleteBtn.getAttribute('data-order-id'), sellerCompleteBtn);
      };
    }
    var sellerCancelBtn = document.getElementById('marketDetailSellerCancelBtn');
    if (sellerCancelBtn) {
      sellerCancelBtn.onclick = function () {
        handleMarketSellerCancelReservation(item.id, sellerCancelBtn.getAttribute('data-order-id'), sellerCancelBtn);
      };
    }
    var negoSubmitBtn = document.getElementById('marketNegoSubmitBtn');
    if (negoSubmitBtn) negoSubmitBtn.onclick = function () { handleMarketNegoSubmit(item, negoSubmitBtn); };
    Array.prototype.forEach.call(document.querySelectorAll('.market-nego-accept-btn'), function (btn) {
      btn.onclick = function () { handleMarketNegoDecide(item.id, btn.getAttribute('data-nego-id'), true); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-nego-reject-btn'), function (btn) {
      btn.onclick = function () { handleMarketNegoDecide(item.id, btn.getAttribute('data-nego-id'), false); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-nego-cancel-btn'), function (btn) {
      btn.onclick = function () { handleMarketNegoCancel(item.id, btn.getAttribute('data-nego-id')); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-deal-contact-btn--report'), function (btn) {
      btn.onclick = function () {
        showMarketReportModal(btn.getAttribute('data-report-target'), btn.getAttribute('data-report-item'));
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-delivery-submit-btn'), function (btn) {
      btn.onclick = function () { handleMarketSetTracking(item.id, btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-copy-btn'), function (btn) {
      btn.onclick = function () { handleMarketCopyClick(btn); };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-delivery-edit-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var form = document.querySelector('.market-delivery-form[data-order-id="' + orderId + '"]');
        if (form) form.classList.remove('is-hidden');
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-delivery-edit-cancel-btn'), function (btn) {
      btn.onclick = function () {
        var orderId = btn.getAttribute('data-order-id');
        var form = document.querySelector('.market-delivery-form[data-order-id="' + orderId + '"]');
        if (form) form.classList.add('is-hidden');
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll('.market-barcode-scan-btn'), function (btn) {
      btn.onclick = function () { handleMarketBarcodeScanBtnClick(btn); };
    });
    if (myOrder && myOrder.escrow_status === 'CONFIRMED') {
      var starsWrap = document.getElementById('marketRatingStars');
      if (starsWrap) {
        Array.prototype.forEach.call(starsWrap.querySelectorAll('.market-rating-star-btn'), function (starBtn) {
          starBtn.onclick = function () {
            handleMarketRateSeller(myOrder.id, item.user_id, Number(starBtn.getAttribute('data-score')));
          };
        });
      }
    }
  }

  /** 상품 상세 — 판매자 아바타 클릭 시 "판매 상품 리스트" 팝업. 카드는 목록 화면과
   * 완전히 동일한 marketItemCardHtml을 그대로 재사용해 형식을 통일한다. */
  function wireMarketSellerItemsGridEvents(scope) {
    if (scope.__marketSellerItemsGridWired) return;
    scope.__marketSellerItemsGridWired = true;
    scope.addEventListener('click', function (e) {
      var favBtn = e.target.closest('[data-fav-toggle]');
      if (favBtn) {
        e.stopPropagation();
        handleFavoriteToggle(favBtn.getAttribute('data-fav-toggle'), favBtn);
        return;
      }
      var card = e.target.closest('.market-card');
      if (card) {
        window.closeMarketSellerItemsModal();
        openMarketItemDetail(card.getAttribute('data-item-id'));
      }
    });
  }

  async function openMarketSellerItemsModal(sellerId) {
    var modal = document.getElementById('marketSellerItemsModal');
    var profileEl = document.getElementById('marketSellerItemsProfile');
    var gridEl = document.getElementById('marketSellerItemsGrid');
    if (!modal || !sellerId) return;
    if (profileEl) profileEl.innerHTML = '';
    if (gridEl) gridEl.innerHTML = '<div class="market-empty">불러오는 중...</div>';
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    try {
      var s = await loadMarketService();
      var results = await Promise.all([
        s.getSellerPublicProfile(sellerId),
        s.getPublicMarketItemsBySeller(sellerId),
        s.getSellerRatingAggregate(sellerId)
      ]);
      var profile = results[0];
      var items = results[1] || [];
      var ratingAgg = results[2];
      var itemIds = items.map(function (it) { return it.id; });
      var favCounts = itemIds.length ? await s.getMarketFavoriteCountsForItems(itemIds) : {};
      items.forEach(function (it) {
        it.__favoriteCount = (favCounts && favCounts[it.id]) || 0;
        it.__sellerRatingAvg = ratingAgg ? ratingAgg.avg : 0;
      });
      var totalCount = items.length;
      var soldCount = items.filter(function (it) { return it.status === 'SOLD'; }).length;
      var avatarUrl = (profile && profile.profile_image_url) || 'assets/img/profile-placeholder.svg';
      var name = marketSellerDisplayName(profile);
      if (profileEl) {
        profileEl.innerHTML =
          '<img class="market-seller-items-avatar" src="' + escapeHtml(avatarUrl) + '" alt="" />' +
          '<div class="market-seller-items-meta">' +
            '<div class="market-seller-items-name">' + escapeHtml(name) + '</div>' +
            '<div class="market-seller-items-stats">' +
              '<span>업로드 상품 ' + totalCount + '건</span>' +
              '<span>판매완료 ' + soldCount + '건</span>' +
            '</div>' +
          '</div>';
      }
      if (gridEl) {
        gridEl.innerHTML = items.length
          ? items.map(function (it, i) { return marketItemCardHtml(it, homeState.activeOrderIds, i < 6); }).join('')
          : '<div class="market-empty">등록된 상품이 없습니다.</div>';
        wireMarketSellerItemsGridEvents(gridEl);
      }
    } catch (err) {
      if (gridEl) gridEl.innerHTML = '<div class="market-empty">판매 상품을 불러오지 못했습니다.</div>';
      toast('판매 상품을 불러오지 못했습니다: ' + (err && err.message ? err.message : err));
    }
  }

  window.closeMarketSellerItemsModal = function () {
    var modal = document.getElementById('marketSellerItemsModal');
    if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
  };

  var marketRatingSaving = false;
  function handleMarketRateSeller(orderId, sellerId, score) {
    if (marketRatingSaving) return;
    marketRatingSaving = true;
    var isClear = score === detailState.myRating;
    loadMarketService()
      .then(function (s) {
        return isClear ? s.clearSellerRating(orderId) : s.submitSellerRating(orderId, sellerId, score);
      })
      .then(function () {
        detailState.myRating = isClear ? 0 : score;
        toast(isClear ? '만족도 평가가 초기화되었습니다.' : '만족도가 저장되었습니다.');
        return loadMarketService().then(function (s) { return s.getSellerRatingAggregate(sellerId); });
      })
      .then(function (agg) {
        detailState.ratingAvg = agg ? agg.avg : 0;
        detailState.ratingCount = agg ? agg.count : 0;
        var hint = document.getElementById('marketRatingHint');
        if (hint) hint.textContent = marketRatingHintText(detailState.myRating);
        var starsWrap = document.getElementById('marketRatingStars');
        if (starsWrap) {
          Array.prototype.forEach.call(starsWrap.querySelectorAll('.market-rating-star-btn'), function (starBtn) {
            var i = Number(starBtn.getAttribute('data-score'));
            starBtn.classList.toggle('filled', (detailState.myRating >= 2 ? detailState.myRating : 0) >= i);
          });
        }
      })
      .catch(function (err) {
        toast('평가 저장 실패: ' + (err && err.message ? err.message : err));
      })
      .finally(function () { marketRatingSaving = false; });
  }

  /** 상품 상세 사진 확대 팝업 — 핀치/휠/더블탭 확대, 드래그 이동, 좌우 버튼·방향키로 사진 넘김. */
  function openMarketPhotoViewer(urls, startIdx) {
    if (!urls || !urls.length) return;
    var old = document.getElementById('marketPhotoViewer');
    if (old) old.remove();
    var idx = startIdx || 0, scale = 1, tx = 0, ty = 0;
    var pts = {}, pinch0 = 0, scale0 = 1, lastTap = 0, moved = false;
    var el = document.createElement('div');
    el.id = 'marketPhotoViewer';
    el.style.cssText = 'position:fixed;inset:0;z-index:2000000;background:rgba(0,0,0,.92);touch-action:none;overflow:hidden;user-select:none;-webkit-user-select:none;';
    var btn = 'position:absolute;z-index:2;width:44px;height:44px;border:0;border-radius:22px;background:rgba(255,255,255,.16);color:#fff;font-size:22px;line-height:44px;cursor:pointer;';
    el.innerHTML =
      '<img id="mpvImg" alt="" draggable="false" style="position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;transform-origin:50% 50%;will-change:transform;" />' +
      '<button type="button" id="mpvClose" aria-label="닫기" style="' + btn + 'top:calc(env(safe-area-inset-top,0px) + 12px);right:12px;">✕</button>' +
      (urls.length > 1
        ? '<button type="button" id="mpvPrev" aria-label="이전 사진" style="' + btn + 'top:50%;left:8px;margin-top:-22px;">‹</button>' +
          '<button type="button" id="mpvNext" aria-label="다음 사진" style="' + btn + 'top:50%;right:8px;margin-top:-22px;">›</button>'
        : '') +
      '<div id="mpvCount" style="position:absolute;left:0;right:0;bottom:calc(env(safe-area-inset-bottom,0px) + 16px);text-align:center;color:#fff;font:600 14px Pretendard,system-ui,sans-serif;"></div>';
    document.body.appendChild(el);
    var img = el.querySelector('#mpvImg');
    function apply() {
      if (scale <= 1) { scale = 1; tx = 0; ty = 0; }
      img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
    }
    function show(i) {
      idx = (i + urls.length) % urls.length; scale = 1; tx = 0; ty = 0;
      img.src = urls[idx]; apply();
      el.querySelector('#mpvCount').textContent = urls.length > 1 ? (idx + 1) + ' / ' + urls.length : '';
    }
    function close() { document.removeEventListener('keydown', onKey); el.remove(); }
    function onKey(e) {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft' && urls.length > 1) show(idx - 1);
      else if (e.key === 'ArrowRight' && urls.length > 1) show(idx + 1);
    }
    document.addEventListener('keydown', onKey);
    el.querySelector('#mpvClose').onclick = close;
    var pv = el.querySelector('#mpvPrev'), nx = el.querySelector('#mpvNext');
    if (pv) pv.onclick = function (e) { e.stopPropagation(); show(idx - 1); };
    if (nx) nx.onclick = function (e) { e.stopPropagation(); show(idx + 1); };
    function dist() { var k = Object.keys(pts); return Math.hypot(pts[k[0]].x - pts[k[1]].x, pts[k[0]].y - pts[k[1]].y); }
    el.addEventListener('pointerdown', function (e) {
      if (e.target.tagName === 'BUTTON') return;
      el.setPointerCapture(e.pointerId);
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      moved = false;
      if (Object.keys(pts).length === 2) { pinch0 = dist(); scale0 = scale; }
    });
    el.addEventListener('pointermove', function (e) {
      var p = pts[e.pointerId]; if (!p) return;
      var n = Object.keys(pts).length;
      if (n === 2) {
        p.x = e.clientX; p.y = e.clientY;
        scale = Math.min(6, Math.max(1, scale0 * dist() / (pinch0 || 1))); moved = true; apply();
      } else if (n === 1 && scale > 1) {
        tx += e.clientX - p.x; ty += e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved = true; apply();
      } else { p.x = e.clientX; p.y = e.clientY; }
    });
    function up(e) {
      var p = pts[e.pointerId]; if (!p) return;
      delete pts[e.pointerId];
      if (moved || Object.keys(pts).length) return;
      var now = Date.now();
      if (now - lastTap < 300) { scale = scale > 1 ? 1 : 2.5; apply(); lastTap = 0; } else lastTap = now;
    }
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', function (e) {
      e.preventDefault();
      scale = Math.min(6, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); apply();
    }, { passive: false });
    show(idx);
  }

  function wireMarketDetailSlider() {
    var track = document.getElementById('marketDetailSliderTrack');
    var slider = document.getElementById('marketDetailSlider');
    if (!track || !slider) return;
    var startX = null;
    slider.addEventListener('touchstart', function (e) {
      startX = e.touches[0].clientX;
    }, { passive: true });
    slider.addEventListener('click', function (e) {
      if (e.target && e.target.classList && e.target.classList.contains('market-detail-slider__img')) {
        openMarketPhotoViewer(Array.prototype.map.call(track.querySelectorAll('.market-detail-slider__img'), function (im) { return im.getAttribute('src'); }), detailState.sliderIndex || 0);
      }
    });
    slider.addEventListener('touchend', function (e) {
      if (startX == null) return;
      var dx = e.changedTouches[0].clientX - startX;
      var imgs = track.querySelectorAll('.market-detail-slider__img');
      if (dx < -40 && detailState.sliderIndex < imgs.length - 1) detailState.sliderIndex++;
      else if (dx > 40 && detailState.sliderIndex > 0) detailState.sliderIndex--;
      applySliderPosition();
      startX = null;
    }, { passive: true });
  }

  function applySliderPosition() {
    var track = document.getElementById('marketDetailSliderTrack');
    if (!track) return;
    track.style.transform = 'translateX(-' + (detailState.sliderIndex * 100) + '%)';
    var dots = document.querySelectorAll('.market-detail-slider__dot');
    Array.prototype.forEach.call(dots, function (dot, i) {
      dot.classList.toggle('active', i === detailState.sliderIndex);
    });
  }

  function handleMarketBuy(item) {
    var nego = detailState.myNegoRequest;
    var negoActive = nego && nego.status === 'ACCEPTED' && marketNegoStillActiveForOrder(detailState.myOrder, nego);
    var buyPrice = negoActive ? Number(nego.requested_price) : Number(item.price);
    showMarketPurchaseAddressPopup(item, buyPrice);
  }

  /** 안전결제 구매 확인 팝업 — 결제 전 배송받을 주소를 입력받는다(대회 참가신청과 동일한
   * Daum 우편번호 검색 폼을 openDaumPostcode로 재사용). 주소 입력을 완료해야 결제가 진행된다. */
  function showMarketPurchaseAddressPopup(item, buyPrice) {
    var modal = document.getElementById('marketPurchaseAddressModal');
    if (!modal) { doMarketBuy(item, null); return; }
    var msgEl = document.getElementById('marketPurchaseAddressMessage');
    var zipEl = document.getElementById('marketPurchaseZip');
    var addr1El = document.getElementById('marketPurchaseAddress1');
    var addr2El = document.getElementById('marketPurchaseAddress2');
    var okBtn = document.getElementById('marketPurchaseAddressOkBtn');
    var cancelBtn = document.getElementById('marketPurchaseAddressCancelBtn');
    var searchBtn = document.getElementById('marketPurchaseZipSearchBtn');
    if (msgEl) {
      msgEl.textContent =
        formatPrice(buyPrice) + '원 + 안전결제 수수료 1,000원 = 총 ' + formatPrice(buyPrice + 1000) + '원을 결제합니다.\n' +
        '상품을 받으실 배송 주소를 입력해 주세요.';
    }
    if (zipEl) zipEl.value = '';
    if (addr1El) addr1El.value = '';
    if (addr2El) addr2El.value = '';
    var termsAgreeEl = document.getElementById('marketPurchaseTermsAgree');
    var termsAgreeRowEl = document.getElementById('marketPurchaseTermsAgreeRow');
    if (termsAgreeEl) termsAgreeEl.checked = false;
    if (termsAgreeRowEl) termsAgreeRowEl.classList.remove('market-terms-agree-row--error');
    if (searchBtn) {
      searchBtn.onclick = function () {
        openDaumPostcode(function (result) {
          if (zipEl) zipEl.value = result.zonecode;
          if (addr1El) addr1El.value = result.address;
          if (addr2El) addr2El.focus();
        });
      };
    }
    if (cancelBtn) cancelBtn.onclick = closeMarketPurchaseAddressPopup;
    if (okBtn) {
      okBtn.onclick = function () {
        var zipCode = zipEl ? zipEl.value.trim() : '';
        var address1 = addr1El ? addr1El.value.trim() : '';
        var address2 = addr2El ? addr2El.value.trim() : '';
        if (!zipCode || !address1) { toast('주소 검색으로 배송받을 주소를 입력해 주세요.'); return; }
        if (!address2) { toast('상세주소를 입력해 주세요.'); return; }
        if (!termsAgreeEl || !termsAgreeEl.checked) {
          if (termsAgreeRowEl) termsAgreeRowEl.classList.add('market-terms-agree-row--error');
          toast('안전결제 이용 안내 동의가 필요합니다.');
          return;
        }
        closeMarketPurchaseAddressPopup();
        doMarketBuy(item, { zipCode: zipCode, address1: address1, address2: address2 });
      };
    }
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
  }

  function closeMarketPurchaseAddressPopup() {
    var modal = document.getElementById('marketPurchaseAddressModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  }
  window.closeMarketPurchaseAddressPopup = closeMarketPurchaseAddressPopup;

  function marketReportErrorMessage(err) {
    var msg = err && err.message ? err.message : String(err || '');
    if (msg.indexOf('ALREADY_REPORTED') !== -1) return '이미 신고하셨습니다.';
    if (msg.indexOf('CANNOT_REPORT_SELF') !== -1) return '본인은 신고할 수 없습니다.';
    if (msg.indexOf('INVALID_DETAIL') !== -1) return '기타 사유를 1~30자로 입력해 주세요.';
    if (msg.indexOf('AUTH_REQUIRED') !== -1) return '로그인이 필요합니다.';
    return '신고 접수 실패: ' + msg;
  }

  /** 신고 접수 팝업 — 상세화면 거래 상대방 카드의 신고 버튼(marketCounterpartCardHtml)에서
   * 연다. 라디오 3종(사기 피해 의심/가품·허위매물/기타 30자 이내) 중 하나를 골라 제출하며,
   * 최종 제출 전 showMarketConfirmPopup으로 한 번 더 확인한다(다른 신고성 액션과 동일 패턴). */
  function showMarketReportModal(targetUserId, itemId) {
    var modal = document.getElementById('marketReportModal');
    if (!modal || !targetUserId) return;
    var radios = document.querySelectorAll('input[name="marketReportReason"]');
    var otherWrap = document.getElementById('marketReportOtherWrap');
    var otherInput = document.getElementById('marketReportOtherDetail');
    var cancelBtn = document.getElementById('marketReportCancelBtn');
    var okBtn = document.getElementById('marketReportSubmitBtn');
    Array.prototype.forEach.call(radios, function (radio) { radio.checked = false; });
    if (otherWrap) otherWrap.style.display = 'none';
    if (otherInput) otherInput.value = '';
    // 신고 항목을 하나 선택하기 전까지는 "신고하기" 버튼을 비활성 상태로 둔다.
    if (okBtn) okBtn.disabled = true;
    Array.prototype.forEach.call(radios, function (radio) {
      radio.onchange = function () {
        if (otherWrap) otherWrap.style.display = (radio.value === 'OTHER' && radio.checked) ? 'block' : 'none';
        if (okBtn) okBtn.disabled = false;
      };
    });
    if (cancelBtn) cancelBtn.onclick = closeMarketReportModal;
    if (okBtn) {
      okBtn.onclick = function () {
        var checked = document.querySelector('input[name="marketReportReason"]:checked');
        if (!checked) { toast('신고 항목을 선택해 주세요.'); return; }
        var reason = checked.value;
        var detail = '';
        if (reason === 'OTHER') {
          detail = (otherInput ? otherInput.value : '').trim();
          if (!detail) { toast('기타 사유를 입력해 주세요.'); return; }
          if (detail.length > 30) { toast('기타 사유는 30자 이내로 입력해 주세요.'); return; }
        }
        showMarketConfirmPopup(
          '신고를 접수할까요? 허위 신고의 경우 이용이 제한될 수 있습니다.',
          async function () {
            try {
              var s = await loadMarketService();
              await s.submitMarketReport(targetUserId, itemId || null, reason, detail);
              toast('신고가 접수되었습니다.');
              closeMarketReportModal();
            } catch (err) {
              toast(marketReportErrorMessage(err));
            }
          },
          { okText: '예, 신고합니다', cancelText: '아니오' }
        );
      };
    }
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
  }
  window.showMarketReportModal = showMarketReportModal;

  function closeMarketReportModal() {
    var modal = document.getElementById('marketReportModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  }
  window.closeMarketReportModal = closeMarketReportModal;

  async function doMarketBuy(item, address) {
    var btn = document.getElementById('marketDetailBuyBtn');
    if (btn) { btn.disabled = true; btn.textContent = '가상계좌 발급 중...'; }
    try {
      var s = await loadMarketService();
      var result = await s.requestMarketPurchase(item.id, address);
      var va = result.virtualAccount || {};
      showMarketAlertPopup(
        '은행: ' + (va.bankName || va.bankCode || '') + '\n' +
        '계좌번호: ' + (va.accountNumber || '') + '\n' +
        '입금액: ' + formatPrice(result.amount) + '원\n' +
        '입금기한: ' + (va.dueDate ? new Date(va.dueDate).toLocaleString('ko-KR') : '') + '\n\n' +
        '입금이 확인되면 판매자에게 알림이 가고, 물품 수령 후 [구매 확정]을 눌러주세요.',
        function () { openMarketItemDetail(item.id); },
        { title: '안전결제 가상계좌가 발급되었습니다' }
      );
    } catch (err) {
      toast('구매 요청 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '택배거래(안전결제)'; }
    }
  }

  function handleMarketDirectDeal(item, btn) {
    var nego = detailState.myNegoRequest;
    var negoActive = nego && nego.status === 'ACCEPTED' && marketNegoStillActiveForOrder(detailState.myOrder, nego);
    var dealPrice = negoActive ? Number(nego.requested_price) : Number(item.price);
    showMarketConfirmPopup(
      formatPrice(dealPrice) + '원에 직거래를 요청할까요? 안전결제(가상계좌 입금) 없이 예약되며, 판매자와 직접 만나 대금을 주고받습니다.',
      function () { doMarketDirectDeal(item, btn); },
      { okText: '직거래' }
    );
  }

  async function doMarketDirectDeal(item, btn) {
    if (btn) { btn.disabled = true; btn.textContent = '요청 중...'; }
    try {
      var s = await loadMarketService();
      await s.requestMarketDirectDeal(item.id);
      // 알림톡 발송은 부가 기능 — 실패해도 이미 성공한 직거래 요청 자체는 그대로 유지한다.
      s.notifyMarketDirectDealRequest(item.id).catch(function (e) {
        console.warn('[market] 직거래 요청 알림톡 발송 실패:', e && e.message ? e.message : e);
      });
      toast('직거래를 요청했습니다. 판매자 연락처를 확인해 거래를 진행해 주세요.');
      openMarketItemDetail(item.id);
    } catch (err) {
      toast('직거래 요청 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '직거래'; }
    }
  }

  function handleMarketConfirmPurchase(itemId, orderId) {
    showMarketConfirmPopup(
      '물품을 정상적으로 수령하셨습니까? 확정하면 판매자에게 대금이 정산됩니다.',
      function () { doMarketConfirmPurchase(itemId, orderId); },
      { okText: '구매 확정' }
    );
  }

  async function doMarketConfirmPurchase(itemId, orderId) {
    var btn = document.getElementById('marketDetailConfirmBtn');
    if (btn) { btn.disabled = true; btn.textContent = '처리 중...'; }
    try {
      var s = await loadMarketService();
      await s.confirmMarketPurchase(orderId);
      toast('구매를 확정했습니다. 이용해 주셔서 감사합니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('구매 확정 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '구매 확정하기'; }
    }
  }

  function handleMarketCancelOrder(itemId, orderId) {
    showMarketConfirmPopup(
      '구매를 취소할까요? 아직 입금 전이라 별도 환불 절차 없이 바로 취소됩니다.',
      function () { doMarketCancelOrder(itemId, orderId); },
      { okText: '구매 취소', cancelText: '계속 진행' }
    );
  }

  async function doMarketCancelOrder(itemId, orderId) {
    var btn = document.getElementById('marketDetailCancelOrderBtn');
    if (btn) { btn.disabled = true; btn.textContent = '취소 중...'; }
    try {
      var s = await loadMarketService();
      await s.cancelMarketOrder(orderId);
      toast('구매가 취소되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('취소 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '구매 취소'; }
    }
  }

  /** 직거래 예약 건에서 판매자가 "거래완료" 클릭 — confirmMarketPurchase를 그대로 재사용한다
   * (Firebase 쪽에서 직거래 RESERVED 건은 판매자 호출도 허용하도록 확장됨). */
  function handleMarketSellerComplete(itemId, orderId, btn) {
    showMarketConfirmPopup(
      '거래를 완료할까요? 확정하면 예약이 종료되고 판매완료로 처리됩니다.',
      function () { doMarketSellerComplete(itemId, orderId, btn); },
      { okText: '거래완료' }
    );
  }

  async function doMarketSellerComplete(itemId, orderId, btn) {
    if (btn) { btn.disabled = true; btn.textContent = '처리 중...'; }
    try {
      var s = await loadMarketService();
      await s.confirmMarketPurchase(orderId);
      toast('거래를 완료했습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('거래완료 처리 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '거래완료'; }
    }
  }

  /** 직거래 예약 건에서 판매자가 "예약 취소" 클릭 — cancelMarketOrder를 그대로 재사용한다. */
  function handleMarketSellerCancelReservation(itemId, orderId, btn) {
    showMarketConfirmPopup(
      '예약을 취소할까요? 상품이 다시 판매중 상태로 전환됩니다.',
      function () { doMarketSellerCancelReservation(itemId, orderId, btn); },
      { okText: '예약 취소', cancelText: '계속 진행' }
    );
  }

  async function doMarketSellerCancelReservation(itemId, orderId, btn) {
    if (btn) { btn.disabled = true; btn.textContent = '취소 중...'; }
    try {
      var s = await loadMarketService();
      await s.cancelMarketOrder(orderId);
      toast('예약이 취소되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('취소 실패: ' + (err && err.message ? err.message : err));
      if (btn) { btn.disabled = false; btn.textContent = '예약 취소'; }
    }
  }

  function handleMarketRefundSubmit(itemId, orderId, submitBtn) {
    var bankEl = document.getElementById('marketRefundBank');
    var accNumEl = document.getElementById('marketRefundAccountNumber');
    var holderEl = document.getElementById('marketRefundHolderName');
    var bank = bankEl ? bankEl.value : '';
    var accountNumber = (accNumEl ? accNumEl.value : '').replace(/[^0-9]/g, '');
    var holderName = (holderEl ? holderEl.value : '').trim();
    if (!accountNumber || !/^[0-9]{6,20}$/.test(accountNumber)) {
      toast('환불 계좌번호를 정확히 입력해 주세요(숫자만).');
      return;
    }
    if (!holderName || holderName.length < 2) {
      toast('예금주명을 입력해 주세요.');
      return;
    }
    showMarketConfirmPopup(
      '구매를 취소하고 환불을 신청할까요? 상품가만 환불되며(수수료 1,000원 제외), 신청 후 취소할 수 없습니다.',
      function () { doMarketRefundSubmit(itemId, orderId, submitBtn, bank, accountNumber, holderName); },
      { okText: '구매 취소' }
    );
  }

  async function doMarketRefundSubmit(itemId, orderId, submitBtn, bank, accountNumber, holderName) {
    submitBtn.disabled = true;
    submitBtn.textContent = '구매 취소 처리 중...';
    try {
      var s = await loadMarketService();
      var result = await s.requestMarketOrderRefund(orderId, { bank: bank, accountNumber: accountNumber, holderName: holderName });
      toast(formatPrice(result.refundAmount) + '원 환불이 접수되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('구매 취소 실패: ' + (err && err.message ? err.message : err));
      submitBtn.disabled = false;
      submitBtn.textContent = '구매 취소 및 환불 신청';
    }
  }

  function handleMarketDelete(itemId) {
    showMarketConfirmPopup(
      '이 상품을 삭제할까요?',
      function () { doMarketDelete(itemId); },
      { okText: '삭제' }
    );
  }

  async function doMarketDelete(itemId) {
    try {
      var s = await loadMarketService();
      await s.deleteMarketItem(itemId);
      toast('삭제되었습니다.');
      window.navigateToMarketLand();
    } catch (err) {
      toast('삭제 실패: ' + (err && err.message ? err.message : err));
    }
  }

  /** 수동 거래완료 — 여러 사이트에 동시 등록해 다른 곳에서 먼저 판매완료된 경우처럼, 앱 내
   * 안전결제·직거래 주문 없이도 판매자가 직접 판매완료 처리할 수 있게 한다. */
  function handleMarketManualSoldComplete(itemId) {
    showMarketConfirmPopup(
      '이 상품의 거래를 완료 할까요?',
      function () { doMarketManualSoldComplete(itemId); },
      { okText: '완료' }
    );
  }

  async function doMarketManualSoldComplete(itemId) {
    try {
      var s = await loadMarketService();
      await s.manualCompleteMarketSale(itemId);
      toast('판매완료로 처리되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('처리 실패: ' + (err && err.message ? err.message : err));
    }
  }

  function handleMarketHideToggle(itemId, nextHidden) {
    showMarketConfirmPopup(
      nextHidden ? '이 상품을 목록·검색에서 숨길까요?' : '이 상품을 다시 목록·검색에 표시할까요?',
      function () { doMarketHideToggle(itemId, nextHidden); },
      { okText: nextHidden ? '숨기기' : '보이기' }
    );
  }

  async function doMarketHideToggle(itemId, nextHidden) {
    try {
      var s = await loadMarketService();
      await s.setMarketItemHidden(itemId, nextHidden);
      toast(nextHidden ? '숨김 처리되었습니다.' : '다시 표시됩니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast((nextHidden ? '숨기기' : '보이기') + ' 실패: ' + (err && err.message ? err.message : err));
    }
  }

  async function handleMarketNegoSubmit(item, btn) {
    var input = document.getElementById('marketNegoPriceInput');
    var priceRaw = input ? (input.value || '').replace(/[^0-9]/g, '') : '';
    var price = Number(priceRaw);
    if (!priceRaw || price <= 0) { toast('희망 가격을 숫자로 입력해 주세요.'); return; }
    if (price >= Number(item.price)) { toast('현재 판매가보다 낮은 금액을 입력해 주세요.'); return; }
    btn.disabled = true;
    btn.textContent = '요청 중...';
    try {
      var s = await loadMarketService();
      await s.submitMarketNegoRequest(item.id, price);
      // 알림톡 발송은 부가 기능 — 실패해도 이미 성공한 가격 조정 요청 자체는 그대로 유지한다.
      s.notifyMarketNegoRequest(item.id, price).catch(function (e) {
        console.warn('[market] 가격 조정 요청 알림톡 발송 실패:', e && e.message ? e.message : e);
      });
      toast('가격 조정을 요청했습니다.');
      openMarketItemDetail(item.id);
    } catch (err) {
      toast('요청 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '가격 조정 요구';
    }
  }

  /** 스텔비오 전역 종료확인 팝업(showStelvioExitConfirmPopup)과 동일한 구조·상호작용을
   * 중고랜드 전용 오렌지 톤(#marketConfirmModal)으로 재구현 — 네이티브 confirm() 대체.
   * 팝업 요소가 없는 예외 상황을 대비해 네이티브 confirm() 폴백은 유지한다. */
  function showMarketConfirmPopup(message, onConfirm, options) {
    options = options || {};
    var modal = document.getElementById('marketConfirmModal');
    if (!modal) {
      if (confirm(message)) onConfirm();
      return;
    }
    var titleEl = document.getElementById('marketConfirmTitle');
    var msgEl = document.getElementById('marketConfirmMessage');
    var okBtn = document.getElementById('marketConfirmOkBtn');
    var cancelBtn = document.getElementById('marketConfirmCancelBtn');
    if (titleEl) {
      if (options.title) { titleEl.textContent = options.title; titleEl.style.display = 'block'; }
      else { titleEl.textContent = ''; titleEl.style.display = 'none'; }
    }
    if (msgEl) {
      msgEl.textContent = message;
      msgEl.classList.toggle('market-confirm-message--detail', !!options.detail);
    }
    if (okBtn) okBtn.textContent = options.okText || '확인';
    if (cancelBtn) {
      cancelBtn.textContent = options.cancelText || '취소';
      cancelBtn.style.display = options.hideCancel ? 'none' : '';
    }
    if (okBtn) {
      okBtn.onclick = function () {
        closeMarketConfirmPopup();
        if (typeof onConfirm === 'function') onConfirm();
      };
    }
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
  }

  /** 확인 버튼 하나만 있는 안내형 팝업(가상계좌 발급 안내 등) — showMarketConfirmPopup을
   * 취소 버튼 없이 재사용한다. */
  function showMarketAlertPopup(message, onOk, options) {
    options = Object.assign({ hideCancel: true, detail: true }, options || {});
    showMarketConfirmPopup(message, onOk, options);
  }

  function closeMarketConfirmPopup() {
    var modal = document.getElementById('marketConfirmModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  }
  window.closeMarketConfirmPopup = closeMarketConfirmPopup;

  async function handleMarketNegoDecide(itemId, requestId, accept) {
    showMarketConfirmPopup(
      accept ? '이 가격 조정 요청을 수락할까요?' : '이 가격 조정 요청을 거절할까요?',
      async function () {
        try {
          var s = await loadMarketService();
          await s.decideMarketNegoRequest(requestId, accept);
          // 알림톡 발송은 부가 기능 — 실패해도 이미 성공한 수락/거절 처리 자체는 그대로 유지한다.
          s.notifyMarketNegoDecision(itemId, requestId).catch(function (e) {
            console.warn('[market] 가격 조정 수락/거절 알림톡 발송 실패:', e && e.message ? e.message : e);
          });
          toast(accept ? '가격 조정을 수락했습니다.' : '가격 조정을 거절했습니다.');
          openMarketItemDetail(itemId);
        } catch (err) {
          toast('처리 실패: ' + (err && err.message ? err.message : err));
        }
      },
      { okText: accept ? '수락' : '거절' }
    );
  }

  /** 수락된 가격 조정 취소 — 구매자·판매자 누구든 가능(변심 등). 이미 그 가격으로 진행 중인
   * 주문이 있으면 서버가 ORDER_ALREADY_IN_PROGRESS로 거부한다(그 경우엔 주문 자체를 취소해야
   * 함 — 안내만 하고 별도 화면 이동은 하지 않는다). */
  function marketNegoCancelErrorMessage(err) {
    var msg = err && err.message ? err.message : String(err || '');
    if (msg.indexOf('ORDER_ALREADY_IN_PROGRESS') !== -1) {
      return '이미 이 가격으로 진행 중인 주문이 있어 취소할 수 없습니다. 주문을 취소해 주세요.';
    }
    if (msg.indexOf('NOT_CANCELLABLE') !== -1) {
      return '이미 처리된 요청이라 취소할 수 없습니다.';
    }
    if (msg.indexOf('NOT_PARTICIPANT') !== -1) {
      return '이 거래의 당사자만 취소할 수 있습니다.';
    }
    return '취소 실패: ' + msg;
  }

  async function handleMarketNegoCancel(itemId, requestId) {
    showMarketConfirmPopup(
      '수락된 가격 조정을 취소할까요? 취소 후에는 원래 가격으로 되돌아갑니다.',
      async function () {
        try {
          var s = await loadMarketService();
          await s.cancelMarketNegoRequest(requestId);
          toast('가격 조정을 취소했습니다.');
          openMarketItemDetail(itemId);
        } catch (err) {
          toast(marketNegoCancelErrorMessage(err));
        }
      },
      { okText: '예, 취소합니다', cancelText: '아니오' }
    );
  }

  async function handleMarketSetTracking(itemId, btn) {
    var orderId = btn.getAttribute('data-order-id');
    var form = document.querySelector('.market-delivery-form[data-order-id="' + orderId + '"]');
    if (!form) return;
    var courierSelect = form.querySelector('.market-delivery-courier-select');
    var trackingInput = form.querySelector('.market-delivery-tracking-input');
    var courierCode = courierSelect ? courierSelect.value : '';
    // 국내 택배사(deliveryapi.co.kr 지원 목록)는 전부 운송장번호가 숫자로만 구성되어
    // 있어, 계좌번호 입력과 동일하게 제출 시점에 숫자 외 문자를 제거한다.
    var trackingNumber = (trackingInput ? trackingInput.value : '').trim().replace(/[^0-9]/g, '');
    if (!trackingNumber) { toast('송장번호를 숫자로 입력해 주세요.'); return; }
    btn.disabled = true;
    btn.textContent = '등록 중...';
    try {
      var s = await loadMarketService();
      await s.setMarketOrderTracking(orderId, courierCode, trackingNumber);
      toast('택배사·송장번호를 등록했습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('등록 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '택배사/송장번호 등록';
    }
  }

  // ───────────────────────── 송장번호 바코드 스캔 ─────────────────────────
  // getUserMedia 실시간 카메라 + ZXing(@zxing/browser, esm.sh 동적 import — 과거
  // <input capture> 방식이 실제 앱 크래시를 유발해 롤백된 이력이 있어, 카메라 스트림을
  // 직접 다루는 이 방식으로 재구현한다). marketBarcodeScanSupported()가 네이티브 앱
  // WebView에서는 버튼 자체를 렌더링하지 않으므로 이 코드 경로는 일반 브라우저에서만 실행된다.
  var marketBarcodeScannerState = {
    controls: null,
    devices: [],
    deviceIndex: 0,
    torchOn: false,
    onSuccess: null,
  };
  var marketBarcodeLastResult = '';
  var marketBarcodeLastResultAt = 0;

  async function ensureZXingBrowserModule() {
    if (window.__marketZXingBrowser) return window.__marketZXingBrowser;
    var mod = await import('https://esm.sh/@zxing/browser@0.1.5');
    window.__marketZXingBrowser = mod;
    return mod;
  }

  function marketBarcodeSetStatus(text) {
    var el = document.getElementById('marketBarcodeScannerStatus');
    if (el) el.textContent = text;
  }

  function marketBarcodeErrorMessage(e) {
    var name = e && e.name ? e.name : '';
    if (name === 'NotAllowedError') return '카메라 접근 권한이 거부되었습니다. 브라우저 설정에서 카메라 권한을 허용해 주세요.';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return '사용 가능한 카메라를 찾을 수 없습니다.';
    if (typeof window !== 'undefined' && window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
      return '카메라는 보안 연결(https)에서만 사용할 수 있습니다.';
    }
    return '카메라를 시작할 수 없습니다. 잠시 후 다시 시도하거나 송장번호를 직접 입력해 주세요.';
  }

  /** 택배사별 송장번호 자릿수 관례에 기반한 참고용 추정 — 사업자별 예외가 있어 100%
   * 정확하지 않다. 애매한 자릿수(10~11자리는 여러 택배사가 겹침)는 자동 선택하지 않고
   * 사용자가 직접 택배사를 고르게 둔다. */
  function marketBarcodeGuessCourier(digits) {
    if (digits.length === 13) return 'post';
    if (digits.length === 12) return 'cj';
    return '';
  }

  function marketBarcodeSuccessFeedback() {
    haptic(30);
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      setTimeout(function () {
        try { osc.stop(); ctx.close(); } catch (e) {}
      }, 120);
    } catch (e) {}
  }

  function marketBarcodeHandleResult(rawText) {
    var digits = String(rawText || '').replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 13) return; // 유효하지 않은 형식 — 계속 스캔
    var now = Date.now();
    if (digits === marketBarcodeLastResult && now - marketBarcodeLastResultAt < 1500) return; // 연속 프레임 중복 방지
    marketBarcodeLastResult = digits;
    marketBarcodeLastResultAt = now;
    marketBarcodeSuccessFeedback();
    var courierCode = marketBarcodeGuessCourier(digits);
    var cb = marketBarcodeScannerState.onSuccess;
    closeMarketBarcodeScanner();
    if (typeof cb === 'function') cb(digits, courierCode);
  }

  async function marketBarcodeStartDecode() {
    var ZXingBrowser = window.__marketZXingBrowser;
    var video = document.getElementById('marketBarcodeScannerVideo');
    if (!ZXingBrowser || !video) return;
    if (marketBarcodeScannerState.controls) {
      try { marketBarcodeScannerState.controls.stop(); } catch (e) {}
      marketBarcodeScannerState.controls = null;
    }
    var devices = marketBarcodeScannerState.devices;
    var videoConstraints;
    if (devices.length) {
      var device = devices[marketBarcodeScannerState.deviceIndex % devices.length];
      videoConstraints = { deviceId: { exact: device.deviceId } };
    } else {
      videoConstraints = { facingMode: { ideal: 'environment' } };
    }
    marketBarcodeSetStatus('송장번호 바코드를 사각형 안에 맞춰주세요');
    if (!marketBarcodeScannerState.reader) {
      marketBarcodeScannerState.reader = new ZXingBrowser.BrowserMultiFormatReader();
    }
    var controls = await marketBarcodeScannerState.reader.decodeFromConstraints(
      { audio: false, video: videoConstraints },
      video,
      function (result) {
        if (result) marketBarcodeHandleResult(result.getText());
        // NotFoundException은 프레임마다 코드가 안 보일 때 정상적으로 발생 — 무시.
      }
    );
    marketBarcodeScannerState.controls = controls;
    var torchBtn = document.getElementById('marketBarcodeScannerTorchBtn');
    if (torchBtn) {
      var track = video.srcObject && video.srcObject.getVideoTracks ? video.srcObject.getVideoTracks()[0] : null;
      var caps = track && track.getCapabilities ? track.getCapabilities() : null;
      torchBtn.style.display = caps && caps.torch ? 'block' : 'none';
    }
  }

  window.openMarketBarcodeScanner = async function (onSuccess) {
    var modal = document.getElementById('marketBarcodeScannerModal');
    var video = document.getElementById('marketBarcodeScannerVideo');
    if (!modal || !video) return;
    marketBarcodeScannerState.onSuccess = onSuccess;
    marketBarcodeScannerState.deviceIndex = 0;
    marketBarcodeScannerState.torchOn = false;
    marketBarcodeLastResult = '';
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    marketBarcodeSetStatus('카메라를 준비하는 중...');
    var torchBtn = document.getElementById('marketBarcodeScannerTorchBtn');
    var switchBtn = document.getElementById('marketBarcodeScannerSwitchBtn');
    if (torchBtn) { torchBtn.style.display = 'none'; torchBtn.classList.remove('active'); torchBtn.textContent = '조명 켜기'; }
    if (switchBtn) switchBtn.style.display = 'none';

    try {
      var ZXingBrowser = await ensureZXingBrowserModule();
      var devices = await ZXingBrowser.BrowserCodeReader.listVideoInputDevices();
      marketBarcodeScannerState.devices = devices || [];
      if (switchBtn && marketBarcodeScannerState.devices.length > 1) switchBtn.style.display = 'block';
      await marketBarcodeStartDecode();
    } catch (e) {
      console.error('[marketBarcodeScanner] 초기화 실패:', e);
      marketBarcodeSetStatus(marketBarcodeErrorMessage(e));
    }
  };

  window.closeMarketBarcodeScanner = function () {
    var modal = document.getElementById('marketBarcodeScannerModal');
    if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    if (marketBarcodeScannerState.controls) {
      try { marketBarcodeScannerState.controls.stop(); } catch (e) {}
      marketBarcodeScannerState.controls = null;
    }
    var video = document.getElementById('marketBarcodeScannerVideo');
    if (video) {
      // controls.stop()이 내부적으로 실패해도(위 catch로 삼켜짐) 카메라 LED가 계속 켜진 채
      // 남지 않도록, 스트림의 각 트랙을 직접 멈추는 안전망을 둔다.
      try {
        if (video.srcObject && typeof video.srcObject.getTracks === 'function') {
          video.srcObject.getTracks().forEach(function (t) { t.stop(); });
        }
      } catch (e) {}
      try { video.srcObject = null; } catch (e) {}
    }
    marketBarcodeScannerState.onSuccess = null;
  };

  // 앱이 백그라운드로 전환되거나(다른 앱 전환, 화면 잠금) 페이지를 벗어날 때도 카메라 스트림이
  // 계속 켜진 채 남지 않도록 정리한다 — 기존에는 뒤로가기 버튼·목록 화면 재진입 경로에서만
  // 정리됐다.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && typeof window.closeMarketBarcodeScanner === 'function') window.closeMarketBarcodeScanner();
  });
  window.addEventListener('pagehide', function () {
    if (typeof window.closeMarketBarcodeScanner === 'function') window.closeMarketBarcodeScanner();
  });

  window.toggleMarketBarcodeTorch = async function () {
    var video = document.getElementById('marketBarcodeScannerVideo');
    var track = video && video.srcObject && video.srcObject.getVideoTracks ? video.srcObject.getVideoTracks()[0] : null;
    if (!track) return;
    var next = !marketBarcodeScannerState.torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      marketBarcodeScannerState.torchOn = next;
      var btn = document.getElementById('marketBarcodeScannerTorchBtn');
      if (btn) { btn.classList.toggle('active', next); btn.textContent = next ? '조명 끄기' : '조명 켜기'; }
    } catch (e) {
      toast('이 기기에서는 조명을 지원하지 않습니다.');
    }
  };

  window.switchMarketBarcodeCamera = async function () {
    if (!marketBarcodeScannerState.devices.length) return;
    marketBarcodeScannerState.deviceIndex = (marketBarcodeScannerState.deviceIndex + 1) % marketBarcodeScannerState.devices.length;
    try {
      await marketBarcodeStartDecode();
    } catch (e) {
      marketBarcodeSetStatus(marketBarcodeErrorMessage(e));
    }
  };

  // ─── 네이티브 앱 WebView 바코드 스캔 브릿지 ───
  // 오픈라이딩 주소록 브릿지(openRidingBridgeOpenAddressBook, OpenRidingScreens.jsx)와
  // 완전히 동일한 3단 폴백 프로토콜을 그대로 재사용한다 — Android JSObject
  // (window.AndroidBridge/window.Android.openBarcodeScanner()) → iOS WKWebView
  // messageHandlers(openBarcodeScanner/Stelvio/message에 문자열+JSON 두 형태 모두 postMessage)
  // → stelvio://openBarcodeScanner 커스텀 스킴. 네이티브 쪽에는 별도 구현이 필요하며(카메라
  // 스트림은 반드시 네이티브 화면에서만 열 것 — getUserMedia/<input capture>를 WebView 안에서
  // 직접 쓰면 과거처럼 앱이 크래시한 이력이 있다), 스캔 완료 후 웹 페이지로 결과를 돌려줄 때는
  // 아래 marketBarcodeReceiveNativeResult 콜백 규약을 따라야 한다.
  var marketBarcodePendingNativeScan = null; // { orderId, target, trackingInput, courierSelect }

  function marketBarcodeBridgeOpenScanner() {
    try {
      var and = window.AndroidBridge || window.Android;
      if (and && and.openBarcodeScanner) {
        and.openBarcodeScanner();
        return;
      }
    } catch (e) {}

    if (window.webkit && window.webkit.messageHandlers) {
      var h = window.webkit.messageHandlers;
      if (h.openBarcodeScanner) {
        try { h.openBarcodeScanner.postMessage('STELVIO_COMMAND:OPEN_BARCODE_SCANNER'); } catch (e) {}
        try { h.openBarcodeScanner.postMessage({ type: 'OPEN_BARCODE_SCANNER' }); } catch (e) {}
      }
      if (h.Stelvio) {
        try { h.Stelvio.postMessage('STELVIO_COMMAND:OPEN_BARCODE_SCANNER'); } catch (e) {}
      }
      if (h.message) {
        try { h.message.postMessage('STELVIO_COMMAND:OPEN_BARCODE_SCANNER'); } catch (e) {}
      }
    }

    try {
      window.location.href = 'stelvio://openBarcodeScanner';
    } catch (e) {}
  }

  /** 네이티브 카메라 화면에서 인식된 원문(바코드 텍스트)을 받는 진입점 — 여러 이름으로
   * 중복 노출해 네이티브 쪽 구현체가 어느 이름을 부르든 받아진다(주소록 브릿지의
   * onOpenRidingAddressBookSelected/onAddressBookSelected/stelvioAddressBookPicked
   * 다중 노출과 동일한 관례). rawText 하나만 필요하며, courierCode는 자릿수 기반으로
   * 이 함수가 직접 추정한다(marketBarcodeGuessCourier). */
  function marketBarcodeReceiveNativeResult(rawText) {
    var digits = String(rawText || '').replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 13) {
      toast('인식된 바코드가 송장번호 형식이 아닙니다. 다시 스캔하거나 직접 입력해 주세요.');
      return;
    }
    var pending = marketBarcodePendingNativeScan;
    marketBarcodePendingNativeScan = null;
    var courierCode = marketBarcodeGuessCourier(digits);
    marketBarcodeSuccessFeedback();
    if (pending) {
      if (pending.trackingInput) pending.trackingInput.value = digits;
      if (courierCode && pending.courierSelect) pending.courierSelect.value = courierCode;
    }
    toast('송장번호를 인식했습니다: ' + digits);
  }
  window.onMarketBarcodeScanned = marketBarcodeReceiveNativeResult;
  window.stelvioMarketBarcodeScanned = marketBarcodeReceiveNativeResult;
  window.marketBarcodeScanned = marketBarcodeReceiveNativeResult;
  window.addEventListener('marketBarcodeScanned', function (ev) {
    var detail = ev && ev.detail;
    var text = (detail && (detail.text || detail.rawText || detail.value)) || detail;
    marketBarcodeReceiveNativeResult(text);
  });

  /** 송장 입력 폼 옆 스캔 버튼 클릭 — data-scan-target(forward/return)으로 정확한 폼을
   * 찾아 인식 결과를 해당 택배사 select·송장번호 input에 채운다. 네이티브 앱에서는 페이지 내
   * getUserMedia 대신 네이티브 카메라 화면을 호출하는 브릿지 경로를 탄다. */
  function handleMarketBarcodeScanBtnClick(btn) {
    var orderId = btn.getAttribute('data-order-id');
    var target = btn.getAttribute('data-scan-target');
    var formSelector = target === 'return'
      ? '.market-return-delivery-form[data-order-id="' + orderId + '"]'
      : '.market-delivery-form[data-order-id="' + orderId + '"]:not(.market-return-delivery-form)';
    var form = document.querySelector(formSelector);
    if (!form) return;
    var trackingInput = form.querySelector(target === 'return' ? '.market-return-delivery-tracking-input' : '.market-delivery-tracking-input');
    var courierSelect = form.querySelector(target === 'return' ? '.market-return-delivery-courier-select' : '.market-delivery-courier-select');

    if (marketBarcodeNativeScanSupported()) {
      marketBarcodePendingNativeScan = { orderId: orderId, target: target, trackingInput: trackingInput, courierSelect: courierSelect };
      marketBarcodeBridgeOpenScanner();
      return;
    }

    openMarketBarcodeScanner(function (digits, courierCode) {
      if (trackingInput) trackingInput.value = digits;
      if (courierCode && courierSelect) courierSelect.value = courierCode;
      toast('송장번호를 인식했습니다: ' + digits);
    });
  }

  /** 반품 신청 시 환불 계좌 정보 입력 폼 — handleMarketRefundSubmit과 동일한 검증 로직. */
  function handleMarketReturnRequestSubmit(itemId, orderId, submitBtn) {
    var bankEl = document.getElementById('marketReturnBank');
    var accNumEl = document.getElementById('marketReturnAccountNumber');
    var holderEl = document.getElementById('marketReturnHolderName');
    var bank = bankEl ? bankEl.value : '';
    var accountNumber = (accNumEl ? accNumEl.value : '').replace(/[^0-9]/g, '');
    var holderName = (holderEl ? holderEl.value : '').trim();
    if (!accountNumber || !/^[0-9]{6,20}$/.test(accountNumber)) {
      toast('환불 계좌번호를 정확히 입력해 주세요(숫자만).');
      return;
    }
    if (!holderName || holderName.length < 2) {
      toast('예금주명을 입력해 주세요.');
      return;
    }
    showMarketConfirmPopup(
      '반품을 신청할까요? 신청 후 판매자가 반품 받을 주소를 등록하면 반품 택배를 발송할 수 있습니다.',
      function () { doMarketReturnRequestSubmit(itemId, orderId, submitBtn, bank, accountNumber, holderName); },
      { okText: '반품 신청' }
    );
  }

  async function doMarketReturnRequestSubmit(itemId, orderId, submitBtn, bank, accountNumber, holderName) {
    submitBtn.disabled = true;
    submitBtn.textContent = '신청 중...';
    try {
      var s = await loadMarketService();
      await s.requestMarketReturn(orderId, { bank: bank, accountNumber: accountNumber, holderName: holderName });
      toast('반품을 신청했습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('반품 신청 실패: ' + (err && err.message ? err.message : err));
      submitBtn.disabled = false;
      submitBtn.textContent = '반품 신청';
    }
  }

  async function handleMarketSetReturnAddress(itemId, btn) {
    var orderId = btn.getAttribute('data-order-id');
    var wrap = document.querySelector('.market-return-address[data-order-id="' + orderId + '"]');
    if (!wrap) return;
    var zipEl = wrap.querySelector('.market-return-zip');
    var addr1El = wrap.querySelector('.market-return-address1');
    var addr2El = wrap.querySelector('.market-return-address2');
    var zipCode = zipEl ? zipEl.value.trim() : '';
    var address1 = addr1El ? addr1El.value.trim() : '';
    var address2 = addr2El ? addr2El.value.trim() : '';
    if (!zipCode || !address1) { toast('주소 검색으로 주소를 입력해 주세요.'); return; }
    if (!address2) { toast('상세주소를 입력해 주세요.'); return; }
    btn.disabled = true;
    btn.textContent = '등록 중...';
    try {
      var s = await loadMarketService();
      await s.setMarketReturnAddress(orderId, zipCode, address1, address2);
      toast('반품 받을 주소를 등록했습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('주소 등록 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '주소 등록';
    }
  }

  async function handleMarketSetReturnTracking(itemId, btn) {
    var orderId = btn.getAttribute('data-order-id');
    var form = document.querySelector('.market-return-delivery-form[data-order-id="' + orderId + '"]');
    if (!form) return;
    var courierSelect = form.querySelector('.market-return-delivery-courier-select');
    var trackingInput = form.querySelector('.market-return-delivery-tracking-input');
    var courierCode = courierSelect ? courierSelect.value : '';
    var trackingNumber = (trackingInput ? trackingInput.value : '').trim().replace(/[^0-9]/g, '');
    if (!trackingNumber) { toast('반품 송장번호를 숫자로 입력해 주세요.'); return; }
    btn.disabled = true;
    btn.textContent = '등록 중...';
    try {
      var s = await loadMarketService();
      await s.setMarketReturnTracking(orderId, courierCode, trackingNumber);
      toast('반품 택배사·송장번호를 등록했습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('등록 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '반품 송장번호 등록';
    }
  }

  function handleMarketReturnComplete(itemId, btn) {
    var orderId = btn.getAttribute('data-order-id');
    showMarketConfirmPopup(
      '반품을 완료 처리할까요? 즉시 구매자에게 환불됩니다.',
      function () { doMarketReturnComplete(itemId, orderId, btn); },
      { okText: '반품완료' }
    );
  }

  async function doMarketReturnComplete(itemId, orderId, btn) {
    btn.disabled = true;
    btn.textContent = '처리 중...';
    try {
      var s = await loadMarketService();
      await s.completeMarketReturn(orderId);
      toast('반품이 완료되어 환불되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('반품완료 처리 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '반품완료';
    }
  }

  function handleMarketReturnDispute(itemId, btn) {
    var orderId = btn.getAttribute('data-order-id');
    showMarketConfirmPopup(
      '이의제기할까요? 대금 지급이 보류되며, 구매자와 합의 후 [합의완료]를 눌러야 환불됩니다.',
      function () { doMarketReturnDispute(itemId, orderId, btn); },
      { okText: '이의제기' }
    );
  }

  async function doMarketReturnDispute(itemId, orderId, btn) {
    btn.disabled = true;
    try {
      var s = await loadMarketService();
      await s.disputeMarketReturn(orderId);
      toast('이의제기가 접수되었습니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('이의제기 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
    }
  }

  async function handleMarketReturnAgree(itemId, orderId, btn) {
    btn.disabled = true;
    btn.textContent = '처리 중...';
    try {
      var s = await loadMarketService();
      var result = await s.agreeMarketReturnDispute(orderId);
      toast(result && result.finalized ? '합의가 완료되어 환불되었습니다.' : '합의 처리되었습니다. 상대방 확인을 기다립니다.');
      openMarketItemDetail(itemId);
    } catch (err) {
      toast('처리 실패: ' + (err && err.message ? err.message : err));
      btn.disabled = false;
      btn.textContent = '합의완료';
    }
  }

  /**
   * 반품받을 주소 검색 — 대회 참가신청(competitionApplicationForm.js의 openDaumPostcode)과
   * 동일한 로직: .embed()로 오버레이 안에 iframe 렌더링해 iOS Safari 팝업 차단을 피한다.
   * CSS는 index.html에 이미 전역으로 정의된 .competition-postcode-* 클래스를 그대로 재사용한다.
   */
  function openDaumPostcode(onComplete) {
    function launch() {
      var overlay = document.createElement('div');
      overlay.className = 'competition-postcode-overlay';
      overlay.innerHTML =
        '<div class="competition-postcode-modal">' +
        '  <div class="competition-postcode-header">' +
        '    <span>주소 검색</span>' +
        '    <button type="button" class="competition-postcode-close" aria-label="닫기">&times;</button>' +
        '  </div>' +
        '  <div class="competition-postcode-embed"></div>' +
        '</div>';
      document.body.appendChild(overlay);

      var removed = false;
      var remove = function () {
        if (removed) return;
        removed = true;
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      };
      overlay.querySelector('.competition-postcode-close').addEventListener('click', remove);
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) remove();
      });

      new window.daum.Postcode({
        oncomplete: function (data) {
          var addr = data.userSelectedType === 'R' ? data.roadAddress : data.jibunAddress;
          var extra = '';
          if (data.userSelectedType === 'R') {
            if (data.bname) extra += data.bname;
            if (data.buildingName) extra += extra ? ', ' + data.buildingName : data.buildingName;
            if (extra) addr += ' (' + extra + ')';
          }
          remove();
          onComplete({ zonecode: data.zonecode, address: addr });
        },
        width: '100%',
        height: '100%',
      }).embed(overlay.querySelector('.competition-postcode-embed'));
    }
    if (window.daum && window.daum.Postcode) {
      launch();
      return;
    }
    var script = document.createElement('script');
    script.src = '//t1.daumcdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
    script.onload = launch;
    script.onerror = function () {
      alert('우편번호 서비스를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    };
    document.body.appendChild(script);
  }

  window.marketItemDetailScreenInit = function () {
    syncMarketBottomNav(null);
  };

  // ───────────────────────── 마이페이지 화면 ─────────────────────────

  var myPageState = { tab: 'selling' };

  // 알림 조건 설정 화면(#marketAlertKeywordSettingsScreen)이 편집 중인 키워드 상태
  var alertKeywordSettingsState = { id: null, category: null, subCategory: '' };

  function renderMyPageTabs() {
    var wrap = document.getElementById('marketMyPageTabs');
    if (!wrap) return;
    var tabs = [
      { key: 'selling', label: '판매', icon: 'my' },
      { key: 'favorites', label: '찜', icon: 'heart' },
      { key: 'alerts', label: '알림', icon: 'notification' },
      { key: 'deals', label: '구매', icon: 'deal' },
    ];
    // 정산 탭은 관리자에게만 노출 — 실제 계좌 이체 여부(settlement_transferred_at)를
    // 기록하는 화면이라 클라이언트 판단(marketIsAdminUser)과 무관하게 서버 RPC도 다시
    // fn_is_admin()으로 막혀 있다(이중 방어).
    if (marketIsAdminUser()) tabs.push({ key: 'settlement', label: '정산', icon: 'won' });
    // 환경 탭(관리자 전용) — 배송조회(Delivery Tracker) 무료 키 21일 만료 재등록 화면.
    if (marketIsAdminUser()) tabs.push({ key: 'env', label: '환경', icon: 'preferences' });
    // 신고 탭은 일반 사용자·관리자 모두에게 노출되지만 내용이 다르다(loadMyPageContent에서
    // marketIsAdminUser()로 분기) — 일반 사용자는 본인이 접수한 신고만, 관리자는 신고
    // 대상자별로 모은 전체 현황을 본다.
    tabs.push({ key: 'reports', label: '신고', icon: 'problem' });
    wrap.innerHTML = tabs.map(function (t) {
      var iconUrl = 'assets/img/' + t.icon + '.svg';
      // 찜 탭에만 키워드 알림 매칭 건수 배지(오렌지 원형 숫자)를 얹는다 — refreshMarketFavoritesAlertBadge가 채운다.
      var badgeHtml = t.key === 'favorites'
        ? '<span class="market-subtab__badge" id="marketFavoritesAlertBadge" style="display:none;"></span>'
        : '';
      return '<button type="button" class="market-subtab' + (myPageState.tab === t.key ? ' active' : '') +
        '" data-tab="' + t.key + '" aria-label="' + t.label + '" title="' + t.label + '">' +
        '<span class="market-subtab__icon-wrap">' +
          '<span class="market-subtab__icon market-subtab__icon--masked" style="-webkit-mask-image:url(\'' + iconUrl + '\');mask-image:url(\'' + iconUrl + '\');"></span>' +
          badgeHtml +
        '</span>' +
        '<span class="market-subtab__label">' + escapeHtml(t.label) + '</span>' +
      '</button>';
    }).join('');
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-tab]'), function (btn) {
      btn.onclick = function () {
        myPageState.tab = btn.getAttribute('data-tab');
        renderMyPageTabs();
        loadMyPageContent();
      };
    });
    // "필드" 버튼은 탭 목록과 같은 줄, 우측에 고정 배치 — 정산 탭일 때만 보인다.
    var fieldSlot = document.getElementById('marketMyPageFieldPickerSlot');
    if (fieldSlot) {
      if (myPageState.tab === 'settlement') {
        fieldSlot.innerHTML = marketSettlementFieldPickerHtml();
        wireMarketSettlementFieldPicker();
      } else {
        fieldSlot.innerHTML = '';
      }
    }
    refreshMarketFavoritesAlertBadge();
  }

  var MARKET_DEALS_RESERVED_STATUSES = ['PENDING', 'PAID'];

  function loadMyPageContent() {
    var grid = document.getElementById('marketMyPageGrid');
    if (!grid) return;
    grid.className = (myPageState.tab === 'deals' || myPageState.tab === 'favorites') ? 'market-deals-list'
      : (myPageState.tab === 'settlement' || myPageState.tab === 'reports' || myPageState.tab === 'alerts' || myPageState.tab === 'env') ? 'market-settlement-wrap'
      : 'market-grid';
    grid.innerHTML = '<div class="market-loading">불러오는 중...</div>';
    loadMarketService()
      .then(function (s) {
        if (myPageState.tab === 'settlement') return renderMySettlementTable(s, grid);
        if (myPageState.tab === 'env') return renderMarketEnvSettings(s, grid);
        if (myPageState.tab === 'reports') return renderMarketReportsTable(s, grid);
        if (myPageState.tab === 'deals') return renderMyDeals(s, grid);
        if (myPageState.tab === 'alerts') return renderMarketAlertKeywords(s, grid);
        if (myPageState.tab === 'favorites') {
          return Promise.all([
            s.getMyFavoriteItemIds().then(function (ids) { return s.getMarketItemsByIds(Array.from(ids)); }),
            s.getMyMarketAlertMatches().catch(function () { return []; }),
          ]).then(function (res) {
            renderMyFavoritesWithAlerts(grid, res[0], res[1]);
          });
        }
        return Promise.all([s.getMyMarketItems(), s.getSellerActiveOrderItemIds().catch(function () { return new Set(); })]).then(function (res) {
          renderMyPageItemGrid(grid, res[0], '등록한 상품이 없습니다.', res[1]);
        });
      })
      .catch(function (err) {
        grid.innerHTML = '<div class="market-empty">불러오지 못했습니다: ' + escapeHtml(err.message || String(err)) + '</div>';
      });
  }

  /** 마이페이지 "환경" 탭(관리자 전용) — 배송조회 Delivery Tracker 키 등록.
   * 무료 플랜 키는 21일마다 콘솔(console.tracker.delivery)에서 수동 재발급해야 하므로, 여기서
   * 붙여넣기 → 브라우저에서 실제 API로 검증 → Vault 저장(fn_admin_set_delivery_tracker_credentials).
   * 만료돼도 배송조회는 기존 deliveryapi로 자동 폴백되어 거래·정산은 멈추지 않는다. */
  function marketFmtKst(iso) {
    if (!iso) return '-';
    try {
      return new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return String(iso); }
  }

  /** "DELIVERY_TRACKER_CLIENT_ID=..." 두 줄을 통째로 붙여넣어도 각 칸에 나눠 넣는다. */
  function marketParseTrackerEnvPaste(text) {
    var out = {};
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*(?:export\s+)?(DELIVERY_TRACKER_CLIENT_ID|DELIVERY_TRACKER_CLIENT_SECRET)\s*=\s*["']?([^"'\s]+)["']?\s*$/);
      if (m) out[m[1] === 'DELIVERY_TRACKER_CLIENT_ID' ? 'id' : 'secret'] = m[2];
    });
    return out;
  }

  function renderMarketEnvSettings(s, grid) {
    return s.getDeliveryTrackerStatus().then(function (st) {
      st = st || {};
      var now = Date.now();
      var expMs = st.expires_at ? new Date(st.expires_at).getTime() : 0;
      var daysLeft = expMs ? Math.ceil((expMs - now) / 86400000) : null;
      var badge, badgeColor;
      if (!st.configured) { badge = '미등록'; badgeColor = '#9ca3af'; }
      else if (st.last_verify_ok === false) { badge = '인증 실패 — 재등록 필요'; badgeColor = '#dc2626'; }
      else if (daysLeft != null && daysLeft <= 0) { badge = '만료됨 — 재등록 필요'; badgeColor = '#dc2626'; }
      else if (daysLeft != null && daysLeft <= 3) { badge = '만료 임박 (D-' + daysLeft + ')'; badgeColor = '#f59e0b'; }
      else { badge = '정상' + (daysLeft != null ? ' (D-' + daysLeft + ')' : ''); badgeColor = '#16a34a'; }
      var row = function (k, v) {
        return '<div style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid #f1f1f1;font-size:13px;">' +
          '<span style="color:#6b7280;">' + escapeHtml(k) + '</span><span style="text-align:right;word-break:break-all;">' + v + '</span></div>';
      };
      var inputStyle = 'width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:14px;margin-top:4px;';
      grid.innerHTML =
        '<div class="market-env-card" style="background:#fff;border-radius:12px;padding:16px;margin:8px 0;box-shadow:0 1px 3px rgba(0,0,0,.08);">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">' +
            '<strong style="font-size:15px;">배송조회 키 (Delivery Tracker)</strong>' +
            '<span style="font-size:12px;font-weight:700;color:#fff;background:' + badgeColor + ';padding:3px 10px;border-radius:999px;white-space:nowrap;">' + escapeHtml(badge) + '</span>' +
          '</div>' +
          row('Client ID', escapeHtml(st.client_id_hint || '-')) +
          row('등록일', escapeHtml(marketFmtKst(st.registered_at))) +
          row('만료 예정', escapeHtml(marketFmtKst(st.expires_at))) +
          row('마지막 확인', escapeHtml(marketFmtKst(st.last_verified_at)) + (st.last_verify_ok === false ? ' <span style="color:#dc2626;">실패</span>' : st.last_verified_at ? ' <span style="color:#16a34a;">정상</span>' : '')) +
          (st.last_error ? row('오류', '<span style="color:#dc2626;">' + escapeHtml(st.last_error) + '</span>') : '') +
          '<p style="font-size:12px;color:#6b7280;line-height:1.6;margin:12px 0;">무료 플랜 키는 <b>21일마다 만료</b>됩니다. ' +
            '<a href="https://console.tracker.delivery" target="_blank" rel="noopener" style="color:#7c3aed;">console.tracker.delivery</a>에서 새 키를 발급받아 아래에 붙여넣고 저장하세요. ' +
            '<code>DELIVERY_TRACKER_CLIENT_ID=…</code> 두 줄을 그대로 붙여넣어도 됩니다. 만료돼도 배송조회는 기존 서비스로 자동 처리되어 거래·정산은 멈추지 않습니다.</p>' +
          '<div style="font-size:12px;color:#374151;line-height:1.7;margin:0 0 12px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">' +
            '<b>API 키 생성 절차</b><br>프로젝트 선택 &gt; Credentials &gt; Create credentials' +
          '</div>' +
          '<label style="font-size:13px;font-weight:600;">Client ID<input id="marketEnvTrackerId" type="text" autocomplete="off" spellcheck="false" style="' + inputStyle + '" placeholder="Client ID"></label>' +
          '<label style="display:block;margin-top:10px;font-size:13px;font-weight:600;">Client Secret<input id="marketEnvTrackerSecret" type="password" autocomplete="new-password" spellcheck="false" style="' + inputStyle + '" placeholder="Client Secret"></label>' +
          '<button type="button" id="marketEnvTrackerSave" style="display:block;width:100%;margin-top:14px;padding:13px 0;border:none;border-radius:10px;background:#ea580c;color:#fff;font-size:15px;font-weight:700;cursor:pointer;">검증 후 저장</button>' +
        '</div>';

      var idEl = document.getElementById('marketEnvTrackerId');
      var secEl = document.getElementById('marketEnvTrackerSecret');
      // 현재 사용 중인 Client ID를 기본값으로 채운다(관리자 RPC가 반환할 때만 — Secret은 반환·표시하지 않음).
      if (st.client_id) idEl.value = String(st.client_id);
      var btn = document.getElementById('marketEnvTrackerSave');
      function onPaste(e) {
        var text = (e.clipboardData || window.clipboardData).getData('text');
        var parsed = marketParseTrackerEnvPaste(text);
        if (parsed.id || parsed.secret) {
          e.preventDefault();
          if (parsed.id) idEl.value = parsed.id;
          if (parsed.secret) secEl.value = parsed.secret;
        }
      }
      idEl.addEventListener('paste', onPaste);
      secEl.addEventListener('paste', onPaste);
      btn.onclick = function () {
        var cid = idEl.value.trim();
        var sec = secEl.value.trim();
        if (!cid || !sec) { toast('Client ID와 Client Secret을 모두 입력해주세요.'); return; }
        btn.disabled = true;
        btn.textContent = '검증 중...';
        s.verifyDeliveryTrackerCredentials(cid, sec)
          .then(function () {
            btn.textContent = '저장 중...';
            return s.setDeliveryTrackerCredentials(cid, sec);
          })
          .then(function () {
            toast('배송조회 키를 저장했습니다. 21일 뒤 만료됩니다.');
            return renderMarketEnvSettings(s, grid);
          })
          .catch(function (err) {
            toast((err && err.message) || String(err));
            btn.disabled = false;
            btn.textContent = '검증 후 저장';
          });
      };
    });
  }

  /** 정산 표 컬럼 정의 — data-field 값과 순서의 단일 소스. 체크박스 on/off로 th/td를
   * 함께 숨기고 보여주는 데 재사용한다. */
  var MARKET_SETTLEMENT_FIELDS = [
    { key: 'seq', label: '순번' },
    { key: 'title', label: '상품명' },
    { key: 'paid', label: '거래발생' },
    { key: 'settled', label: '거래종료' },
    { key: 'buyer', label: '구매자' },
    { key: 'seller', label: '판매자' },
    { key: 'account', label: '계좌정보' },
    { key: 'price', label: '판매금액' },
    { key: 'transferred', label: '정산일' },
  ];
  // 화면을 나갔다 다시 들어와도(탭 전환 등) 선택 유지 — 모듈 스코프에 둔다.
  var marketSettlementVisibleFields = null;
  function getMarketSettlementVisibleFields() {
    if (!marketSettlementVisibleFields) {
      marketSettlementVisibleFields = {};
      MARKET_SETTLEMENT_FIELDS.forEach(function (f) { marketSettlementVisibleFields[f.key] = true; });
    }
    return marketSettlementVisibleFields;
  }

  function applyMarketSettlementFieldVisibility() {
    var visible = getMarketSettlementVisibleFields();
    MARKET_SETTLEMENT_FIELDS.forEach(function (f) {
      var show = visible[f.key] !== false;
      Array.prototype.forEach.call(document.querySelectorAll('#marketMyPageGrid [data-field="' + f.key + '"]'), function (cell) {
        cell.style.display = show ? '' : 'none';
      });
    });
  }

  /** 상품명이 너무 길면 표 안에서 다른 컬럼을 밀어내므로 8자 초과 시 말줄임표로 자른다
   * (CSS 폭 기준 ellipsis 대신 글자 수 기준 — 요청대로 8자까지만 보여준다). */
  function marketTruncateTitle(title, maxLen) {
    var t = String(title || '');
    return t.length > maxLen ? t.slice(0, maxLen) + '...' : t;
  }

  /** 탭 목록과 같은 줄, 우측에 배치되는 "필드 ▾" 버튼 + 드롭다운 마크업. */
  function marketSettlementFieldPickerHtml() {
    return (
      '<div class="market-settlement-field-picker">' +
        '<button type="button" id="marketSettlementFieldBtn" class="market-settlement-field-btn">필드 ▾</button>' +
        '<div class="market-settlement-field-dropdown" id="marketSettlementFieldDropdown" style="display:none;">' +
          MARKET_SETTLEMENT_FIELDS.map(function (f) {
            var checked = getMarketSettlementVisibleFields()[f.key] !== false;
            return '<label><input type="checkbox" data-field-toggle="' + f.key + '"' + (checked ? ' checked' : '') + '> ' + escapeHtml(f.label) + '</label>';
          }).join('') +
        '</div>' +
      '</div>'
    );
  }

  /** "필드 ▾" 버튼 — 클릭하면 체크박스 목록이 펼쳐지고, 각 체크박스를 켜고 끄면 해당
   * 컬럼(th+td)이 즉시 표에서 숨겨지거나 다시 보인다. 버튼은 탭 줄에, 표는 그 아래 그리드에
   * 있어 서로 다른 컨테이너이므로 document 전역에서 셀을 찾아 토글한다. */
  function wireMarketSettlementFieldPicker() {
    var btn = document.getElementById('marketSettlementFieldBtn');
    var dropdown = document.getElementById('marketSettlementFieldDropdown');
    if (!btn || !dropdown) return;
    btn.onclick = function (e) {
      e.stopPropagation();
      dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none';
    };
    dropdown.onclick = function (e) { e.stopPropagation(); };
    Array.prototype.forEach.call(dropdown.querySelectorAll('[data-field-toggle]'), function (cb) {
      cb.onchange = function () {
        var key = cb.getAttribute('data-field-toggle');
        getMarketSettlementVisibleFields()[key] = cb.checked;
        applyMarketSettlementFieldVisibility();
      };
    });
    if (!document.__marketSettlementFieldDropdownCloseBound) {
      document.__marketSettlementFieldDropdownCloseBound = true;
      document.addEventListener('click', function () {
        Array.prototype.forEach.call(document.querySelectorAll('.market-settlement-field-dropdown'), function (dd) {
          dd.style.display = 'none';
        });
      });
    }
  }

  // ── 정산일 선택용 미니 달력(STELVIO 스타일 — AI 스케줄 생성의 한글 달력 팝업과 동일한
  // 보라 그라데이션 헤더/선택일 스타일을 그대로 이식했다, scheduleAIManager.js 참고) ──
  var marketSettlementDatePickerYear = new Date().getFullYear();
  var marketSettlementDatePickerMonth = new Date().getMonth() + 1;
  var marketSettlementDatePickerSelected = '';
  var marketSettlementDatePickerOnSelect = null;

  function marketGetTodayStrLocal() {
    try {
      var formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
      var parts = formatter.formatToParts(new Date());
      var y = parts.find(function (p) { return p.type === 'year'; }).value;
      var m = parts.find(function (p) { return p.type === 'month'; }).value;
      var d = parts.find(function (p) { return p.type === 'day'; }).value;
      return y + '-' + m + '-' + d;
    } catch (e) {
      var n = new Date();
      return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
    }
  }
  function marketSeoulWeekdaySun0FromYmd(ymd) {
    var s = String(ymd || '').trim().substring(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 0;
    try {
      var inst = new Date(s + 'T12:00:00+09:00');
      var w = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', weekday: 'short' }).format(inst);
      var map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      return map[w] !== undefined ? map[w] : 0;
    } catch (e) { return 0; }
  }
  function marketDaysInMonthYearMonthIndex(y, monthIndex0) {
    return new Date(y, monthIndex0 + 1, 0).getDate();
  }
  function marketYmdFromYmdParts(y, monthIndex0, day) {
    return y + '-' + String(monthIndex0 + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }

  function updateMarketSettlementDatePickerTitle() {
    var el = document.getElementById('marketSettlementDatePickerTitle');
    if (el) el.textContent = marketSettlementDatePickerYear + '년 ' + marketSettlementDatePickerMonth + '월';
  }

  function renderMarketSettlementDatePickerGrid() {
    var grid = document.getElementById('marketSettlementDatePickerGrid');
    if (!grid) return;
    var y = marketSettlementDatePickerYear;
    var m0 = marketSettlementDatePickerMonth - 1;
    var dim = marketDaysInMonthYearMonthIndex(y, m0);
    var firstYmd = marketYmdFromYmdParts(y, m0, 1);
    var startPad = marketSeoulWeekdaySun0FromYmd(firstYmd);
    var selected = marketSettlementDatePickerSelected;
    var today = marketGetTodayStrLocal();
    var parts = [];
    var i;
    for (i = 0; i < startPad; i++) parts.push('<div class="market-settlement-date-picker__cell market-settlement-date-picker__cell--empty"></div>');
    for (var day = 1; day <= dim; day++) {
      var cellYmd = marketYmdFromYmdParts(y, m0, day);
      var isSel = cellYmd === selected;
      var isToday = cellYmd === today;
      var dow = marketSeoulWeekdaySun0FromYmd(cellYmd);
      var cls = 'market-settlement-date-picker__day';
      if (dow === 0) cls += ' market-settlement-date-picker__day--sun';
      if (dow === 6) cls += ' market-settlement-date-picker__day--sat';
      if (isSel) cls += ' market-settlement-date-picker__day--selected';
      if (isToday && !isSel) cls += ' market-settlement-date-picker__day--today';
      parts.push('<button type="button" class="' + cls + '" data-ymd="' + cellYmd + '">' + day + '</button>');
    }
    grid.innerHTML = parts.join('');
    grid.onclick = function (ev) {
      var btn = ev.target && ev.target.closest && ev.target.closest('.market-settlement-date-picker__day[data-ymd]');
      if (!btn) return;
      var v = btn.getAttribute('data-ymd');
      var onSelect = marketSettlementDatePickerOnSelect;
      closeMarketSettlementDatePicker();
      if (onSelect) onSelect(v);
    };
  }

  /** "정산" 버튼을 누르면 열리는 팝업 — 날짜를 고르면 onSelect(YYYY-MM-DD)가 호출된다.
   * 기본 선택일은 오늘. */
  function openMarketSettlementDatePicker(triggerEl, onSelect) {
    var root = document.getElementById('marketSettlementDatePickerRoot');
    if (!root) return;
    marketSettlementDatePickerOnSelect = onSelect;
    var t = marketGetTodayStrLocal();
    marketSettlementDatePickerYear = parseInt(t.substring(0, 4), 10);
    marketSettlementDatePickerMonth = parseInt(t.substring(5, 7), 10);
    marketSettlementDatePickerSelected = t;
    updateMarketSettlementDatePickerTitle();
    renderMarketSettlementDatePickerGrid();
    root.style.display = 'flex';
  }

  function closeMarketSettlementDatePicker() {
    var root = document.getElementById('marketSettlementDatePickerRoot');
    if (root) root.style.display = 'none';
    marketSettlementDatePickerOnSelect = null;
  }

  function shiftMarketSettlementDatePickerMonth(delta) {
    marketSettlementDatePickerMonth += delta;
    while (marketSettlementDatePickerMonth > 12) { marketSettlementDatePickerMonth -= 12; marketSettlementDatePickerYear += 1; }
    while (marketSettlementDatePickerMonth < 1) { marketSettlementDatePickerMonth += 12; marketSettlementDatePickerYear -= 1; }
    updateMarketSettlementDatePickerTitle();
    renderMarketSettlementDatePickerGrid();
  }

  /** 정산 팝업의 이전/다음달·닫기·배경클릭 버튼은 정적 마크업(index.html)이라 마이페이지
   * 화면 진입 시 한 번만(재진입해도 onclick 재대입은 안전) 연결한다. */
  function wireMarketSettlementDatePickerChrome() {
    var root = document.getElementById('marketSettlementDatePickerRoot');
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('[data-picker-nav]'), function (btn) {
      btn.onclick = function () { shiftMarketSettlementDatePickerMonth(parseInt(btn.getAttribute('data-picker-nav'), 10) || 0); };
    });
    var backdrop = root.querySelector('.market-settlement-date-picker__backdrop');
    if (backdrop) backdrop.onclick = closeMarketSettlementDatePicker;
    var panel = root.querySelector('.market-settlement-date-picker__panel');
    if (panel) panel.onclick = function (e) { e.stopPropagation(); };
    var closeBtn = document.getElementById('marketSettlementDatePickerCloseBtn');
    if (closeBtn) closeBtn.onclick = closeMarketSettlementDatePicker;
  }

  /** 마이페이지 "정산" 탭(관리자 전용) — 안전거래 입금 확인건을 거래발생(입금일) 최신순으로
   * 표 형식으로 보여준다. 판매금액(item_price)은 주문 생성 시점에 이미 수락된 협의가가
   * 반영돼 있어(협의가 없으면 판매가) 별도 계산이 필요 없다. 정산일이 비어있는 행에는
   * 관리자가 실제 계좌 이체 후 눌러 기록하는 버튼을 둔다. */
  function renderMySettlementTable(s, grid) {
    return s.getMarketSettlementsForAdmin().then(function (rows) {
      if (!rows.length) {
        grid.innerHTML = '<div class="market-empty">정산 대상 거래가 없습니다.</div>';
        return;
      }
      var bodyRows = rows.map(function (r, i) {
        var accountParts = [];
        if (r.bank_name) accountParts.push(r.bank_name);
        if (r.account_number) accountParts.push(r.account_number);
        var accountText = accountParts.length
          ? escapeHtml(accountParts.join(' ')) + (r.holder_name ? ' (' + escapeHtml(r.holder_name) + ')' : '')
          : '-';
        // 정산 버튼은 거래종료(구매확정, settled_at)가 기록된 뒤에만 활성화한다 — 서버(
        // adminMarkMarketOrderSettled)도 CONFIRMED 상태가 아니면 거절하므로, 클릭했다가
        // 에러를 보는 대신 미리 비활성 상태로 보여준다.
        var transferredCellHtml;
        if (r.settlement_transferred_at) {
          transferredCellHtml = escapeHtml(marketFormatDate(r.settlement_transferred_at));
        } else if (r.settled_at) {
          transferredCellHtml = '<button type="button" class="market-settlement-mark-btn" data-order-id="' + escapeHtml(r.order_id) + '">정산</button>';
        } else {
          transferredCellHtml = '<button type="button" class="market-settlement-mark-btn" disabled title="거래종료(구매확정) 후 활성화됩니다">정산</button>';
        }
        return (
          '<tr>' +
            '<td data-field="seq">' + (i + 1) + '</td>' +
            '<td class="market-settlement-table__title" data-field="title" title="' + escapeHtml(r.item_title || '') + '">' + escapeHtml(marketTruncateTitle(r.item_title, 8)) + '</td>' +
            '<td data-field="paid">' + escapeHtml(marketFormatDate(r.paid_at)) + '</td>' +
            '<td data-field="settled">' + escapeHtml(marketFormatDate(r.settled_at)) + '</td>' +
            '<td data-field="buyer">' + escapeHtml(r.buyer_name || '') + '</td>' +
            '<td data-field="seller">' + escapeHtml(r.seller_name || '') + '</td>' +
            '<td data-field="account">' + accountText + '</td>' +
            '<td data-field="price">' + formatPrice(r.item_price) + '</td>' +
            '<td data-field="transferred">' + transferredCellHtml + '</td>' +
          '</tr>'
        );
      }).join('');
      grid.innerHTML =
        '<div class="market-settlement-table-scroll">' +
          '<table class="market-settlement-table">' +
            '<thead><tr>' +
              MARKET_SETTLEMENT_FIELDS.map(function (f) {
                return '<th data-field="' + f.key + '">' + escapeHtml(f.label) + '</th>';
              }).join('') +
            '</tr></thead>' +
            '<tbody>' + bodyRows + '</tbody>' +
          '</table>' +
        '</div>';
      applyMarketSettlementFieldVisibility();
      // 날짜를 고르면 그 값만 저장하고 셀에 날짜만 표시한다 — 다른 정산 로직(구매확정
      // 처리, 목록 전체 재조회 등)은 건드리지 않는다.
      Array.prototype.forEach.call(grid.querySelectorAll('.market-settlement-mark-btn'), function (btn) {
        btn.onclick = function () {
          var orderId = btn.getAttribute('data-order-id');
          var cell = btn.parentNode;
          openMarketSettlementDatePicker(btn, function (isoDate) {
            s.adminMarkMarketOrderSettled(orderId, isoDate).then(function () {
              if (cell) cell.textContent = marketFormatYmdDot(isoDate);
            }).catch(function (err) {
              toast('정산일 저장 실패: ' + (err && err.message ? err.message : err));
            });
          });
        };
      });
    });
  }

  function marketReportReasonLabel(reason, detail) {
    if (reason === 'FRAUD_SUSPECTED') return '사기 피해 의심';
    if (reason === 'FAKE_ITEM') return '가품(짝퉁)/허위매물';
    if (reason === 'OTHER') return '기타: ' + (detail || '');
    return reason || '-';
  }

  /** 마이페이지 "신고" 탭 — 정산 탭과 동일한 표 양식(market-settlement-table*)으로 표시한다.
   * 일반 사용자는 본인이 신고자인 접수(ACTIVE) 건만 보이고(RLS), 관리자는 접수된 전체 건을
   * 본다. "건수"는 같은 신고 대상(target_user_id)에 걸린 활성 신고 수(신고자 기준 distinct,
   * 서버가 이미 그렇게 저장) — 대상이 같으면 모든 행에 동일하게 표시된다. "패널티" 칸은
   * 본인이 접수한 행이면 철회, 관리자면 대상별 강제 해제 버튼을 보여준다(둘 다 해당하면
   * 함께 표시). */
  function renderMarketReportsTable(s, grid) {
    var isAdmin = marketIsAdminUser();
    return Promise.all([
      isAdmin ? s.getAllActiveMarketReportsForAdmin() : s.getMyMarketReports(),
      s.getMySupabaseUserId().catch(function () { return null; }),
    ]).then(function (res) {
      var rows = (res[0] || []).filter(function (r) { return r.status === 'ACTIVE'; });
      var myUserId = res[1];
      if (!rows.length) {
        grid.innerHTML = '<div class="market-empty">접수된 신고가 없습니다.</div>';
        return;
      }
      var countByTarget = {};
      rows.forEach(function (r) { countByTarget[r.target_user_id] = (countByTarget[r.target_user_id] || 0) + 1; });

      var targetIds = Array.from(new Set(rows.map(function (r) { return r.target_user_id; })));
      var reporterIds = Array.from(new Set(rows.map(function (r) { return r.reporter_id; })));
      var allProfileIds = Array.from(new Set(targetIds.concat(reporterIds)));
      var itemIds = Array.from(new Set(rows.filter(function (r) { return r.item_id; }).map(function (r) { return r.item_id; })));
      return Promise.all([
        Promise.all(allProfileIds.map(function (id) { return s.getSellerPublicProfile(id).catch(function () { return null; }); })),
        Promise.all(itemIds.map(function (id) { return s.getMarketItem(id).catch(function () { return null; }); })),
      ]).then(function (res2) {
        var profileMap = {};
        allProfileIds.forEach(function (id, i) { profileMap[id] = res2[0][i]; });
        var itemMap = {};
        itemIds.forEach(function (id, i) { itemMap[id] = res2[1][i]; });

        var bodyRows = rows.map(function (r) {
          var targetName = marketSellerDisplayName(profileMap[r.target_user_id]);
          var reporterName = marketSellerDisplayName(profileMap[r.reporter_id]);
          var itemTitle = (r.item_id && itemMap[r.item_id]) ? itemMap[r.item_id].title : '-';
          var penaltyBtns = '';
          if (myUserId && r.reporter_id === myUserId) {
            penaltyBtns += '<button type="button" class="market-settlement-mark-btn market-report-withdraw-btn" data-report-id="' + escapeHtml(r.id) + '">철회</button>';
          }
          if (isAdmin) {
            penaltyBtns += '<button type="button" class="market-settlement-mark-btn market-report-release-btn" data-target-id="' + escapeHtml(r.target_user_id) + '">해제</button>';
          }
          return (
            '<tr>' +
              '<td class="market-settlement-table__title" title="' + escapeHtml(targetName) + '">' + escapeHtml(targetName) + '</td>' +
              '<td class="market-settlement-table__title" title="' + escapeHtml(itemTitle) + '">' + escapeHtml(marketTruncateTitle(itemTitle, 8)) + '</td>' +
              '<td>' + escapeHtml(marketReportReasonLabel(r.reason, r.detail)) + '</td>' +
              '<td>' + escapeHtml(reporterName) + '</td>' +
              '<td>' + (countByTarget[r.target_user_id] || 1) + '</td>' +
              '<td><div class="market-report-penalty-cell">' + (penaltyBtns || '-') + '</div></td>' +
            '</tr>'
          );
        }).join('');

        grid.innerHTML =
          '<div class="market-settlement-table-scroll">' +
            '<table class="market-settlement-table">' +
              '<thead><tr>' +
                '<th>대상</th><th>상품명</th><th>신고항목</th><th>신고자</th><th>건수</th><th>패널티</th>' +
              '</tr></thead>' +
              '<tbody>' + bodyRows + '</tbody>' +
            '</table>' +
          '</div>';

        Array.prototype.forEach.call(grid.querySelectorAll('.market-report-withdraw-btn'), function (btn) {
          btn.onclick = function () {
            showMarketConfirmPopup('신고를 철회할까요?', function () {
              s.withdrawMarketReport(btn.getAttribute('data-report-id')).then(function () {
                toast('신고를 철회했습니다.');
                loadMyPageContent();
              }).catch(function (err) {
                toast('철회 실패: ' + (err && err.message ? err.message : err));
              });
            }, { okText: '예', cancelText: '아니오' });
          };
        });
        Array.prototype.forEach.call(grid.querySelectorAll('.market-report-release-btn'), function (btn) {
          btn.onclick = function () {
            var targetId = btn.getAttribute('data-target-id');
            showMarketConfirmPopup('이 사용자의 패널티(계정 차단)를 해제할까요?', function () {
              s.releaseMarketUserPenalty(targetId).then(function () {
                toast('패널티를 해제했습니다.');
                loadMyPageContent();
              }).catch(function (err) {
                toast('해제 실패: ' + (err && err.message ? err.message : err));
              });
            }, { okText: '예', cancelText: '아니오' });
          };
        });
      });
    });
  }

  function renderMyPageItemGrid(grid, rows, emptyMessage, activeOrderIds) {
    rows = (rows || []).filter(Boolean);
    grid.innerHTML = rows.length
      ? rows.map(function (item) { return marketItemCardHtml(item, activeOrderIds); }).join('')
      : '<div class="market-empty">' + emptyMessage + '</div>';
    wireMarketGridEvents(grid);
  }

  /** "나의거래내역" — 내가 구매자인 주문을 예약중(PENDING·PAID)/거래완료(CONFIRMED)로 나눠 표시 */
  function renderMyDeals(s, grid) {
    return s.getMyMarketOrders().then(function (orders) {
      orders = orders || [];
      var reserved = orders.filter(function (o) { return MARKET_DEALS_RESERVED_STATUSES.indexOf(o.escrow_status) !== -1; });
      var completed = orders.filter(function (o) { return o.escrow_status === 'CONFIRMED'; });
      // "예약중"에 있는 주문은 정의상 전부 아직 완결되지 않은 진행 중 거래이므로, 판매자
      // 화면의 거래요청 알림 점과 동일한 표시를 구매자 화면에도 준다(예약중 상품 id 전체).
      var reservedItemIds = new Set(reserved.map(function (o) { return o.item.id; }));
      function sectionHtml(title, list, activeIds) {
        var cardsHtml = list.length
          ? '<div class="market-grid">' + list.map(function (o) { return marketItemCardHtml(o.item, activeIds); }).join('') + '</div>'
          : '<div class="market-empty">' + title + ' 내역이 없습니다.</div>';
        return '<p class="market-order-history__title">' + title + '</p>' + cardsHtml;
      }
      grid.innerHTML = sectionHtml('예약중', reserved, reservedItemIds) + sectionHtml('거래완료', completed);
      wireMarketGridEvents(grid);
    });
  }

  /** 찜 탭 — 실제 찜한 상품 + 키워드 알림 조건에 맞는 상품(이미 찜한 상품과 중복 제외)을
   * "예약중/거래완료"와 동일한 2단 섹션으로 나눠 보여준다. */
  function renderMyFavoritesWithAlerts(grid, favoriteRows, alertMatchRows) {
    favoriteRows = (favoriteRows || []).filter(Boolean);
    var favoriteIds = {};
    favoriteRows.forEach(function (it) { favoriteIds[it.id] = true; });
    var alertOnlyRows = (alertMatchRows || []).filter(function (it) { return it && !favoriteIds[it.id]; });
    function sectionHtml(title, list, emptyMessage) {
      var cardsHtml = list.length
        ? '<div class="market-grid">' + list.map(function (item) { return marketItemCardHtml(item); }).join('') + '</div>'
        : '<div class="market-empty">' + emptyMessage + '</div>';
      return '<p class="market-order-history__title">' + title + '</p>' + cardsHtml;
    }
    grid.innerHTML =
      sectionHtml('찜한 상품', favoriteRows, '찜한 상품이 없습니다.') +
      sectionHtml('알림 등록 상품', alertOnlyRows, '알림 조건에 맞는 새 상품이 없습니다.');
    wireMarketGridEvents(grid);
  }

  // "설정" 화면 진입 시 재조회 없이 현재 값을 바로 프리필하기 위한 캐시(알림 탭 렌더할 때마다 갱신)
  var marketAlertKeywordsCache = [];

  /** 알림 탭 — 키워드 빠른 등록(2글자 이상) + 등록된 키워드 목록(설정/삭제) */
  function renderMarketAlertKeywords(s, grid) {
    return s.getMyMarketAlertKeywords().then(function (rows) {
      rows = rows || [];
      marketAlertKeywordsCache = rows;
      var rowsHtml = rows.length
        ? rows.map(function (k) {
            return '<div class="market-alert-keyword-row" data-keyword-id="' + k.id + '">' +
              '<span class="market-alert-keyword-row__text">' + escapeHtml(k.keyword) + '</span>' +
              '<button type="button" class="market-alert-keyword-row__icon-btn market-alert-keyword-settings-btn" data-keyword-id="' + k.id + '" aria-label="설정" title="설정">' +
                '<img src="assets/img/preferences.svg" alt="설정" width="18" height="18" loading="lazy" decoding="async" style="width:18px;height:18px;display:block;" />' +
              '</button>' +
              '<button type="button" class="market-alert-keyword-row__icon-btn market-alert-keyword-delete-btn" data-keyword-id="' + k.id + '" aria-label="삭제" title="삭제">' +
                '<img src="assets/img/delete2.png" alt="삭제" width="18" height="18" loading="lazy" decoding="async" style="width:18px;height:18px;display:block;" />' +
              '</button>' +
            '</div>';
          }).join('')
        : '<div class="market-empty">등록된 알림 키워드가 없습니다.</div>';
      grid.innerHTML =
        '<div class="market-alert-keyword-form">' +
          '<input type="text" id="marketAlertKeywordInput" class="market-form-input" placeholder="알림 받을 키워드를 입력해주세요." maxlength="40" />' +
          '<button type="button" class="market-btn market-btn--primary" id="marketAlertKeywordSubmitBtn">등록</button>' +
        '</div>' +
        '<div class="market-alert-keyword-list">' + rowsHtml + '</div>';
      var input = document.getElementById('marketAlertKeywordInput');
      var submitBtn = document.getElementById('marketAlertKeywordSubmitBtn');
      function submit() { handleMarketAlertKeywordCreate(input); }
      if (submitBtn) submitBtn.onclick = submit;
      if (input) {
        input.onkeydown = function (e) { if (e.key === 'Enter') submit(); };
      }
      Array.prototype.forEach.call(grid.querySelectorAll('.market-alert-keyword-settings-btn'), function (btn) {
        btn.onclick = function () { openMarketAlertKeywordSettings(btn.getAttribute('data-keyword-id')); };
      });
      Array.prototype.forEach.call(grid.querySelectorAll('.market-alert-keyword-delete-btn'), function (btn) {
        btn.onclick = function () { handleMarketAlertKeywordDelete(btn.getAttribute('data-keyword-id')); };
      });
    });
  }

  /** 키워드 입력 후 "등록" — 바로 만들지 않고 알림 조건 설정 화면으로 넘어가 세부 조건을
   * 마저 채우게 한다. 실제 등록은 그 화면의 "완료"(handleMarketAlertKeywordSettingsSubmit)에서 일어난다. */
  function handleMarketAlertKeywordCreate(input) {
    var keyword = (input && input.value || '').trim();
    if (keyword.length < 2) { toast('키워드를 2글자 이상 입력해 주세요.'); return; }
    alertKeywordSettingsState = {
      id: null,
      keyword: keyword,
      category: null,
      subCategory: '',
      priceMin: null,
      priceMax: null,
    };
    if (typeof window.showScreen === 'function') window.showScreen('marketAlertKeywordSettingsScreen');
  }

  function handleMarketAlertKeywordDelete(id) {
    showMarketConfirmPopup(
      '이 알림 키워드를 삭제할까요?',
      function () {
        loadMarketService()
          .then(function (s) { return s.deleteMarketAlertKeyword(id); })
          .then(function () {
            toast('삭제되었습니다.');
            loadMyPageContent();
          })
          .catch(function (err) {
            toast('삭제 실패: ' + (err && err.message ? err.message : err));
          });
      },
      { okText: '삭제' }
    );
  }

  /** "설정" 클릭 — 캐시된 현재 값을 상태에 담아 알림 조건 설정 화면으로 이동 */
  function openMarketAlertKeywordSettings(id) {
    var row = marketAlertKeywordsCache.filter(function (k) { return k.id === id; })[0] || null;
    alertKeywordSettingsState = {
      id: id,
      keyword: row ? row.keyword : '',
      category: row ? (row.category || null) : null,
      subCategory: row ? (row.sub_category || '') : '',
      priceMin: row && row.price_min != null ? row.price_min : null,
      priceMax: row && row.price_max != null ? row.price_max : null,
    };
    if (typeof window.showScreen === 'function') window.showScreen('marketAlertKeywordSettingsScreen');
  }

  function renderMarketAlertSettingsCategoryTabs() {
    var wrap = document.getElementById('marketAlertSettingsCategoryTabs');
    if (!wrap) return;
    var cats = ['CYCLE', 'RUN'];
    wrap.innerHTML = cats.map(function (c) {
      return '<button type="button" class="market-alert-settings-category-btn' +
        (alertKeywordSettingsState.category === c ? ' active' : '') + '" data-category="' + c + '">' + c + '</button>';
    }).join('');
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-category]'), function (btn) {
      btn.onclick = function () {
        var c = btn.getAttribute('data-category');
        // 이미 선택된 카테고리를 다시 누르면 "카테고리 무관"으로 해제
        alertKeywordSettingsState.category = alertKeywordSettingsState.category === c ? null : c;
        alertKeywordSettingsState.subCategory = '';
        renderMarketAlertSettingsCategoryTabs();
        renderMarketAlertSettingsSubCategoryChips();
      };
    });
  }

  function renderMarketAlertSettingsSubCategoryChips() {
    var wrap = document.getElementById('marketAlertSettingsSubCategoryChips');
    if (!wrap) return;
    var cat = alertKeywordSettingsState.category;
    if (!cat) {
      wrap.innerHTML = '<p class="market-form-hint">카테고리를 먼저 선택해 주세요.</p>';
      return;
    }
    var keys = getCanonicalSubCategoryKeys(cat);
    wrap.innerHTML = keys.map(function (label) {
      var display = label || '전체';
      var isActive = (alertKeywordSettingsState.subCategory || '') === label;
      return '<button type="button" class="market-alert-settings-subcategory-chip' + (isActive ? ' active' : '') +
        '" data-value="' + escapeHtml(label) + '">' + escapeHtml(display) + '</button>';
    }).join('');
    Array.prototype.forEach.call(wrap.querySelectorAll('[data-value]'), function (btn) {
      btn.onclick = function () {
        alertKeywordSettingsState.subCategory = btn.getAttribute('data-value');
        renderMarketAlertSettingsSubCategoryChips();
      };
    });
  }

  function handleMarketAlertKeywordSettingsSubmit() {
    var st = alertKeywordSettingsState;
    var keywordInput = document.getElementById('marketAlertSettingsKeywordInput');
    var keyword = (keywordInput && keywordInput.value || '').trim();
    if (keyword.length < 2) { toast('키워드를 2글자 이상 입력해 주세요.'); return; }
    var priceMinInput = document.getElementById('marketAlertSettingsPriceMin');
    var priceMaxInput = document.getElementById('marketAlertSettingsPriceMax');
    var priceMin = priceMinInput && priceMinInput.value ? getMarketFormPriceRaw(priceMinInput) : null;
    var priceMax = priceMaxInput && priceMaxInput.value ? getMarketFormPriceRaw(priceMaxInput) : null;
    if (priceMin != null && priceMax != null && priceMin > priceMax) {
      toast('최소 금액이 최대 금액보다 클 수 없습니다.');
      return;
    }
    var fields = {
      keyword: keyword,
      category: st.category || null,
      subCategory: st.category ? (st.subCategory || null) : null,
      priceMin: priceMin,
      priceMax: priceMax,
    };
    loadMarketService()
      .then(function (s) {
        return st.id ? s.updateMarketAlertKeyword(st.id, fields) : s.createMarketAlertKeyword(fields);
      })
      .then(function () {
        toast(st.id ? '알림 조건이 저장되었습니다.' : '키워드가 등록되었습니다.');
        goToMarketMyPageAlertsTab();
      })
      .catch(function (err) {
        toast('저장 실패: ' + (err && err.message ? err.message : err));
      });
  }

  /** 마이페이지 알림 탭으로 이동 — 설정 화면의 "완료"/"뒤로 가기" 공용. */
  function goToMarketMyPageAlertsTab() {
    if (typeof window.showScreen === 'function') window.showScreen('marketMyPageScreen');
    // marketMyPageScreenInit이 탭을 '판매'로 되돌리므로, 알림 탭으로 온 흐름을 그대로 이어간다.
    myPageState.tab = 'alerts';
    renderMyPageTabs();
    loadMyPageContent();
  }

  window.marketAlertKeywordSettingsGoBack = goToMarketMyPageAlertsTab;

  /** 홈 2 알림 종: 진행 중인 거래(판매 요청·내 구매) 건수와 키워드 알림 매칭 건수 */
  window.stelvioMarketNotiCounts = function () {
    return loadMarketService().then(function (s) {
      return Promise.all([
        s.getMyActiveDealItemIds().catch(function () { return new Set(); }),
        s.getMyMarketAlertMatches().catch(function () { return []; }),
        // 관리자만: 배송조회 키 만료 3일 전(만료·인증 실패 포함)이면 D-day를 알린다. 미등록은 알리지 않음.
        marketIsAdminUser() ? s.getDeliveryTrackerStatus().catch(function () { return null; }) : null
      ]);
    }).then(function (r) {
      var st = r[2], tracker = null;
      if (st && st.configured) {
        var d = st.expires_at ? Math.ceil((new Date(st.expires_at).getTime() - Date.now()) / 86400000) : null;
        if (st.last_verify_ok === false) tracker = '인증 실패';
        else if (d != null && d <= 0) tracker = '만료';
        else if (d != null && d <= 3) tracker = 'D-' + d;
      }
      return { deals: r[0].size || 0, alerts: (r[1] || []).length, tracker: tracker };
    });
  };

  window.marketAlertKeywordSettingsScreenInit = function () {
    var st = alertKeywordSettingsState;
    var keywordInput = document.getElementById('marketAlertSettingsKeywordInput');
    if (keywordInput) keywordInput.value = st.keyword || '';
    renderMarketAlertSettingsCategoryTabs();
    renderMarketAlertSettingsSubCategoryChips();
    var priceMinInput = document.getElementById('marketAlertSettingsPriceMin');
    var priceMaxInput = document.getElementById('marketAlertSettingsPriceMax');
    if (priceMinInput) {
      priceMinInput.value = st.priceMin != null ? Number(st.priceMin).toLocaleString('ko-KR') : '';
      priceMinInput.oninput = function () {
        var digits = priceMinInput.value.replace(/[^0-9]/g, '');
        priceMinInput.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
      };
    }
    if (priceMaxInput) {
      priceMaxInput.value = st.priceMax != null ? Number(st.priceMax).toLocaleString('ko-KR') : '';
      priceMaxInput.oninput = function () {
        var digits = priceMaxInput.value.replace(/[^0-9]/g, '');
        priceMaxInput.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
      };
    }
    var doneBtn = document.getElementById('marketAlertKeywordSettingsDoneBtn');
    if (doneBtn) doneBtn.onclick = handleMarketAlertKeywordSettingsSubmit;
  };

  window.marketMyPageScreenInit = function () {
    syncMarketBottomNav('mypage');
    myPageState.tab = (window.__marketOpenTab === 'env' && marketIsAdminUser()) ? 'env' : 'selling';
    window.__marketOpenTab = null;
    wireMarketSettlementDatePickerChrome();
    loadMarketService()
      .then(function (s) { return s.getMySupabaseUserId(); })
      .then(function (id) { homeState.myUserId = id; })
      .catch(function () {})
      .finally(function () {
        renderMyPageTabs();
        loadMyPageContent();
      });
  };

  /** 홈 2 알림 → 마이페이지 '환경' 탭(배송조회 키 수동 갱신) */
  window.navigateToMarketEnv = function () {
    window.__marketOpenTab = 'env';
    window.navigateToMarketMyPage();
  };

  window.navigateToMarketMyPage = function () {
    if (typeof window.showScreen === 'function') window.showScreen('marketMyPageScreen');
  };

  // ───────────────────────── 하단 네비게이션 ─────────────────────────

  window.marketNavGoHome = function () {
    syncMarketBottomNav(null);
    window.__marketFromHub = false;
    if (typeof window.showScreen === 'function') window.showScreen('sportCategoryScreen'); // 홈 2 로 이동
    else if (typeof window.openCommunityHub === 'function') window.openCommunityHub();
  };
  window.marketNavGoList = function () {
    window.navigateToMarketLand();
  };
  window.marketNavGoRegister = function () {
    window.navigateToMarketForm();
  };
  window.marketNavGoMyPage = function () {
    window.navigateToMarketMyPage();
  };
})();
