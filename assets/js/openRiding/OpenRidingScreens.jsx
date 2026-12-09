/**
 * 오픈 라이딩방 UI (메인 달력·설정 / 생성 폼 / 상세)
 * @requires React, window.openRidingBoot(모듈)로 useOpenRiding·openRidingService 로드 후 type="text/babel" 로 본 파일 로드
 */
/* global React, ReactDOM */
var useState = React.useState;
var useEffect = React.useEffect;
var useMemo = React.useMemo;
var useRef = React.useRef;

/* 캘린더 셀 모임 배지 — 오늘 날짜 원(.open-riding-cal-today-num, 32px)과 동일한 정원 크기.
   셀 너비는 grid-cols-7 gap 기반 가변값이라 inset-*로 채우면 폭≠높이가 되어 알약 모양이 되므로,
   고정 32px 정사각형을 셀 중앙에 배치해 항상 완전한 원으로 렌더링한다. */
var openRidingCalBadgeCircleStyle = {
  width: '32px',
  height: '32px',
  top: '50%',
  left: '50%',
  transform: 'translate(-50%, -50%)',
};

/* 날짜 선택 테두리 — 모임 배지(32px)보다 한 단계 큰 원으로 감싸서 배지와 겹치지 않고
   바깥쪽에 별도 테두리로 구분되어 보이도록 한다. */
var openRidingCalSelectRingStyle = {
  width: '40px',
  height: '40px',
  top: '50%',
  left: '50%',
  transform: 'translate(-50%, -50%)',
};

/* 하루에 모임이 2건 이상인 날짜의 건수 — 참석 확정(우상단)·미입금(좌상단) 배지와 같은 원 위 우하단 45도 */
function openRidingCountRidesByDateKey(rides) {
  var counts = {};
  (rides || []).forEach(function (r) {
    if (String(r.rideStatus || 'active') === 'cancelled') return; // 폭파된 모임은 세지 않는다
    var d = r.date && typeof r.date.toDate === 'function' ? r.date.toDate() : null;
    if (!d) return;
    var k = dateKey(d.getFullYear(), d.getMonth(), d.getDate());
    counts[k] = (counts[k] || 0) + 1;
  });
  return counts;
}

function openRidingCalCountBadge(count, isPast) {
  if (!(count > 1)) return null;
  return (
    <span
      className={
        'open-riding-cal-count-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full bg-white border font-bold tabular-nums ' +
        (isPast ? 'border-slate-300 text-slate-400' : 'border-slate-500 text-slate-800 shadow-sm')
      }
      style={{ minWidth: '14px', height: '14px', padding: '0 2px', fontSize: '9px', lineHeight: 1, top: 'calc(50% + 11.31px)', left: 'calc(50% + 11.31px)', transform: 'translate(-50%, -50%)' }}
      title={'모임 ' + count + '건'}
      aria-label={'모임 ' + count + '건'}
    >
      {count > 9 ? '9+' : count}
    </span>
  );
}

/**
 * ₩ 배지를 붙일 날짜: ① 내가 낼 분담금이 미입금, ② 내가 주최한 지난(당일 포함) 모임에 미입금 참가자가 남아 있음.
 */
function openRidingUnpaidSettlementDateKeys(rides, userId, todayYmd) {
  var uid = String(userId || '');
  var s = new Set();
  if (!uid) return s;
  (rides || []).forEach(function (r) {
    if (String(r.rideStatus || 'active') === 'cancelled' || !r.settlement) return;
    var d = r.date && typeof r.date.toDate === 'function' ? r.date.toDate() : null;
    if (!d) return;
    var key = dateKey(d.getFullYear(), d.getMonth(), d.getDate());
    var owed = computeOpenRidingSettlementBreakdown(r.settlement.items).perParticipant;
    var paid = Array.isArray(r.settlement.paidUids) ? r.settlement.paidUids.map(String) : [];
    var unpaid = function (p) { return owed[p] > 0 && paid.indexOf(p) === -1; };
    var parts = Array.isArray(r.participants) ? r.participants.map(String) : [];
    var mine = parts.indexOf(uid) !== -1 && unpaid(uid);
    var hostWaiting = String(r.hostUserId || '') === uid && key <= todayYmd &&
      Object.keys(owed).some(function (p) { return p !== uid && unpaid(p); });
    if (mine || hostWaiting) s.add(key);
  });
  return s;
}

function openRidingCalChevron(dir) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={dir < 0 ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
    </svg>
  );
}

function getOpenRidingHooks() {
  return {
    useOpenRiding: window.useOpenRiding,
    useOpenRideDetail: window.useOpenRideDetail
  };
}

function getOpenRidingServiceFns() {
  var svc = window.openRidingService || {};
  return {
    createRide: svc.createRide,
    uploadRideGpx: svc.uploadRideGpx,
    fetchRideById: svc.fetchRideById,
    updateRideByHost: svc.updateRideByHost,
    normalizePhoneDigits: svc.normalizePhoneDigits,
    isUserPhoneInvitedToRide: svc.isUserPhoneInvitedToRide,
    normalizePackRidingRules: svc.normalizePackRidingRules
  };
}

/** CYCLE 라이딩 모임 / RUN 러닝 크루 — 화면 문구 (베이스캠프 진입 카테고리 기준) */
function getOpenRidingMoimCopy(category) {
  var isRun = String(category || 'CYCLE').trim().toUpperCase() === 'RUN';
  return {
    isRun: isRun,
    screenTitle: isRun ? '러닝 크루' : '라이딩 모임',
    mySectionTitle: isRun ? '나의 러닝' : '나의 라이딩',
    mileageNote: isRun
      ? '* 러닝 모임 생성(100SP) 및 참석(10SP)에 마일리지 포인트 사용'
      : '* 라이딩 모임 생성(100SP) 및 참석(10SP)에 마일리지 포인트 사용',
    navMoimLabel: isRun ? '러닝' : '라이딩',
    navGroupsLabel: isRun ? '크루' : '클럽',
    navMoimAria: isRun ? '러닝 크루 달력' : '라이딩 모임 달력',
    navHomeAria: isRun ? 'RUN 메인으로 이동' : '메인으로 이동',
    navMenuAria: isRun ? '러닝 크루 하단 메뉴' : '라이딩 모임 하단 메뉴',
    homeScreenId: isRun ? 'runBasecampScreen' : 'basecampScreen',
    groupsListTitle: isRun ? '크루 리스트' : '클럽 리스트',
    groupsSearchPlaceholder: isRun ? '크루명 또는 러너 이름으로 검색' : '클럽명 또는 라이더 이름으로 검색',
    groupsLegendJoined: isRun ? '가입 크루' : '가입 클럽',
    groupDetailTitle: isRun ? '크루 상세' : '클럽 상세',
    groupDetailCreateBtn: isRun ? '크루 생성' : '라이딩 생성',
    groupDetailCreateHint: isRun
      ? '크루 생성 시 크루 멤버(전화번호 등록)가 초대「선택된 목록」에 자동으로 채워집니다.'
      : '라이딩 생성 시 클럽 멤버(전화번호 등록)가 초대「선택된 목록」에 자동으로 채워집니다.',
    groupDetailBackAria: isRun ? '크루 상세로 뒤로' : '클럽 상세로 뒤로',
    groupMembersInvitedNote: isRun
      ? '크루 멤버 {count}명이「선택된 목록」에 추가되었습니다. 필요하면 아래에서 수정한 뒤 생성해 주세요.'
      : '클럽 멤버 {count}명이「선택된 목록」에 추가되었습니다. 필요하면 아래에서 수정한 뒤 생성해 주세요.'
  };
}

function openRidingNormalizeMoimCategoryRaw(raw) {
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.normalizeOpenRideCategory === 'function') {
    return svc.normalizeOpenRideCategory(raw);
  }
  if (
    typeof window !== 'undefined' &&
    window.openRidingMoimCategory &&
    typeof window.openRidingMoimCategory.normalizeMoimCategory === 'function'
  ) {
    return window.openRidingMoimCategory.normalizeMoimCategory(raw);
  }
  return String(raw || 'CYCLE').trim().toUpperCase() === 'RUN' ? 'RUN' : 'CYCLE';
}

function openRidingRideMatchesMoimCategory(ride, moimCategory) {
  return openRidingNormalizeMoimCategoryRaw(ride && ride.category) === openRidingNormalizeMoimCategoryRaw(moimCategory);
}

function goOpenRidingMoimHomeScreen() {
  if (typeof window.goOpenRidingMoimHomeBasecamp === 'function') {
    window.goOpenRidingMoimHomeBasecamp();
    return;
  }
  if (typeof showScreen === 'function') showScreen('basecampScreen');
}

/** 팩 라이딩 룰 — 텍스트 필드 placeholder(가이드, 입력 비필수) */
var OPEN_RIDING_PACK_TEXT_PLACEHOLDERS = {
  openSection: '업힐 구간만 오픈 후 정상 대기',
  supplySection:
    '1차(출발 후 1시간 후 10분 보급), 2차(반환점, 10분), 3차(라이딩 3시간 후, 15분)',
  fee: '약 1~2만 원 (식사 및 보급 / 1/N 정산)',
  cancelCondition: '모임 2시간 전 기상청 기준 비 예보 시 자동 취소, 신청 인원 0명 미만 시 취소'
};

/** 팩 라이딩 룰 폼 기본값 (생성 폼) */
function openRidingPackRulesFormDefaults() {
  return {
    packRotation: '',
    packNodrop: '',
    packOpenSectionText: '',
    packSupplySectionText: '',
    packFeeText: '',
    packCancelConditionText: '',
    packGearHelmet: false,
    packGearLights: false,
    packGearPuncture: false,
    packGearWater: false,
    packMinorsAllowed: ''
  };
}

/** 수정 폼: ride 문서 → 폼 필드 (카테고리별 팩 룰) */
function openRidingApplyPackRulesFromRide(ride) {
  var mc = typeof window !== 'undefined' ? window.openRidingMoimCategory : null;
  if (mc && typeof mc.applyPackRulesToFormFromRide === 'function') {
    return mc.applyPackRulesToFormFromRide(ride, {});
  }
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  var n =
    typeof svc.normalizePackRidingRules === 'function'
      ? svc.normalizePackRidingRules(ride && ride.packRidingRules)
      : {
          rotation: '',
          nodrop: '',
          gear: { helmet: false, lights: false, puncture: false, water: false },
          minorsAllowed: '',
          openSectionText: '',
          supplySectionText: '',
          feeText: '',
          cancelConditionText: ''
        };
  return {
    packRotation: n.rotation,
    packNodrop: n.nodrop,
    packOpenSectionText: n.openSectionText != null ? String(n.openSectionText) : '',
    packSupplySectionText: n.supplySectionText != null ? String(n.supplySectionText) : '',
    packFeeText: n.feeText != null ? String(n.feeText) : '',
    packCancelConditionText: n.cancelConditionText != null ? String(n.cancelConditionText) : '',
    packGearHelmet: !!n.gear.helmet,
    packGearLights: !!n.gear.lights,
    packGearPuncture: !!n.gear.puncture,
    packGearWater: !!n.gear.water,
    packMinorsAllowed: n.minorsAllowed
  };
}

/** 상세·폼 공통: packRidingRules 정규화 객체 → 표시용 문구 */
function openRidingPackRulesDisplay(prNorm, category) {
  var pr = prNorm || {};
  var cat =
    typeof window !== 'undefined' &&
    window.openRidingMoimCategory &&
    typeof window.openRidingMoimCategory.normalizeMoimCategory === 'function'
      ? window.openRidingMoimCategory.normalizeMoimCategory(category)
      : String(category || 'CYCLE').toUpperCase() === 'RUN'
        ? 'RUN'
        : 'CYCLE';
  var rot =
    pr.rotation === 'maalseon'
      ? '방장 말선'
      : pr.rotation === 'rotation'
        ? '순환 로테이션(가능한 사람에 한함)'
        : cat === 'RUN' && window.openRidingMoimCategory && typeof window.openRidingMoimCategory.runRotationLabel === 'function'
          ? window.openRidingMoimCategory.runRotationLabel(pr.rotation)
          : '';
  var nd =
    pr.nodrop === 'together'
      ? cat === 'RUN'
        ? '끝까지 함께 달리기'
        : '끝까지 챙겨서 가기'
      : pr.nodrop === 'ownpace'
        ? cat === 'RUN'
          ? '각자 페이스로 목적지 합류'
          : '각자 페이스대로 타고 목적지에 도착'
        : '';
  var g = pr.gear && typeof pr.gear === 'object' ? pr.gear : {};
  var gearLines = [];
  if (cat === 'RUN') {
    if (g.runningShoes) gearLines.push('러닝화 필수 착용');
    if (g.nightSafety) gearLines.push('야간 안전 용품');
    if (g.personalSupply) gearLines.push('개인 식수 및 보급식');
    if (g.capSunglasses) gearLines.push('캡 모자 및 선글라스');
    if (g.spareClothes) gearLines.push('여벌 옷/수건');
  } else {
    if (g.helmet) gearLines.push('헬멧(미착용 참석 불가)');
    if (g.lights) gearLines.push('전/후미등');
    if (g.puncture) gearLines.push('펑크 대비 용품');
    if (g.water) gearLines.push('식수/개인용(파워젤 및 보급)');
  }
  var minors =
    pr.minorsAllowed === 'yes' ? '예' : pr.minorsAllowed === 'no' ? '아니오' : '';
  return {
    rot: rot,
    nodrop: nd,
    gearLines: gearLines,
    minors: minors,
    openSectionText: String(pr.openSectionText != null ? pr.openSectionText : '').trim(),
    supplySectionText: String(pr.supplySectionText != null ? pr.supplySectionText : '').trim(),
    feeText: String(pr.feeText != null ? pr.feeText : '').trim(),
    cancelConditionText: String(pr.cancelConditionText != null ? pr.cancelConditionText : '').trim()
  };
}

/**
 * 전국 시·도→구·군 목록: koreaRegions.js 의 KOREA_REGION_GROUPS 단일 소스
 * — window.getKoreaRegionGroupsForUi() 우선(koreaRegions 부트), 없으면 window 백업
 */
function getKoreaRegionGroupsResolved() {
  var fn = typeof window !== 'undefined' ? window.getKoreaRegionGroupsForUi : null;
  if (typeof fn === 'function') {
    try {
      var fromMod = fn();
      if (fromMod && fromMod.length) return fromMod;
    } catch (e0) {}
  }
  var groups = typeof window !== 'undefined' ? window.KOREA_REGION_GROUPS : null;
  if (groups && groups.length) return groups;
  return [];
}

function getKoreaRegionOptions() {
  return {
    KOREA_SIGUNGU_OPTIONS: window.KOREA_SIGUNGU_OPTIONS || [],
    KOREA_REGION_GROUPS: getKoreaRegionGroupsResolved(),
    RIDING_LEVEL_OPTIONS: window.RIDING_LEVEL_OPTIONS || []
  };
}

/** 랭킹 API byCategory → 분포 차트용 합집합( userId 기준 중복 제거 ) */
function mergePeakRankingEntriesFromByCategory(bc) {
  if (!bc) return [];
  var m = {};
  ['Supremo', 'Assoluto', 'Bianco', 'Rosa', 'Infinito', 'Leggenda'].forEach(function (c) {
    (bc[c] || []).forEach(function (e) {
      if (e && e.userId) m[e.userId] = e;
    });
  });
  return Object.keys(m).map(function (k) {
    return m[k];
  });
}

function readOpenRidingProfileFtpWeight() {
  var u = typeof window !== 'undefined' ? window.currentUser : null;
  if (!u) {
    try {
      u = JSON.parse(localStorage.getItem('currentUser') || 'null');
    } catch (e0) {
      u = null;
    }
  }
  var ftp = u && Number(u.ftp) > 0 ? Number(u.ftp) : 0;
  var w = u && Number(u.weight) > 0 ? Number(u.weight) : 0;
  return { ftp: ftp, weight: w, ok: ftp > 0 && w > 0 };
}

/** 맞춤 필터·라이딩 생성 폼 공통: 시·도·구군 선택값 → 저장용 전체 문자열 */
function resolveOpenRidingFullRegionLabel(sido, districtPick, districtsForSido) {
  var sd = String(sido || '').trim();
  if (!sd) return '';
  var dList = districtsForSido != null && Array.isArray(districtsForSido) ? districtsForSido : [];
  if (!dList.length) return sd;
  var di = String(districtPick || '').trim();
  if (!di) return '';
  var build = typeof window !== 'undefined' ? window.buildFullRegionLabel : null;
  return typeof build === 'function' ? build(sd, di) : sd + ' ' + di;
}

/** 목록 카드용: "서울특별시 강남구" → "강남구". 구·군 없음(세종 등)이면 시·도만 */
function formatOpenRidingRegionShort(regionRaw) {
  var s = String(regionRaw || '').trim();
  if (!s) return '-';
  var groups = getKoreaRegionGroupsResolved();
  var i;
  for (i = 0; i < groups.length; i++) {
    var sido = groups[i].sido;
    if (s === sido) return sido;
    var prefix = sido + ' ';
    if (s.indexOf(prefix) === 0) {
      var rest = s.slice(prefix.length).trim();
      return rest || sido;
    }
  }
  return s;
}

/** 상세 패널: 레벨명 뒤 항속(hint) 괄호 표기 — 값 열은 다른 statRow와 동일 폰트·크기 상속 */
function formatOpenRidingLevelDetailValue(levelStr) {
  if (levelStr == null || String(levelStr).trim() === '') return '-';
  var s = String(levelStr).trim();
  var opts = typeof window !== 'undefined' ? window.RIDING_LEVEL_OPTIONS || [] : [];
  var hint = '';
  var display = s;
  var i;
  for (i = 0; i < opts.length; i++) {
    if (opts[i].value === s) {
      hint = opts[i].hint != null ? String(opts[i].hint) : '';
      if (opts[i].label != null && String(opts[i].label).trim()) display = String(opts[i].label).trim();
      break;
    }
  }
  if (!hint) return s;
  return display + ' (' + hint + ')';
}

/** 상세 패널(RUN): 레벨명 + 페이스(hint) 괄호 표기 */
function formatOpenRidingRunLevelDetailValue(levelStr) {
  if (levelStr == null || String(levelStr).trim() === '') return '-';
  var s = String(levelStr).trim();
  var opts =
    typeof window !== 'undefined' &&
    window.openRidingMoimCategory &&
    window.openRidingMoimCategory.RUN_LEVEL_OPTIONS
      ? window.openRidingMoimCategory.RUN_LEVEL_OPTIONS
      : [];
  var hint = '';
  var i;
  for (i = 0; i < opts.length; i++) {
    if (opts[i].value === s) {
      hint = opts[i].hint != null ? String(opts[i].hint) : '';
      break;
    }
  }
  if (!hint) return s;
  return s + ' (' + hint + ')';
}

/** 상세(RUN): packRidingRules.gear → 5종 준비물 체크 상태 */
function openRidingRunGearDetailItems(gearObj) {
  var g = gearObj && typeof gearObj === 'object' ? gearObj : {};
  return [
    { key: 'runningShoes', label: '러닝화 필수 착용', checked: !!g.runningShoes },
    { key: 'nightSafety', label: '야간 안전 용품', checked: !!g.nightSafety },
    { key: 'personalSupply', label: '개인 식수 및 보급식', checked: !!g.personalSupply },
    { key: 'capSunglasses', label: '캡 모자 및 선글라스', checked: !!g.capSunglasses },
    { key: 'spareClothes', label: '여벌 옷/수건', checked: !!g.spareClothes }
  ];
}

/** 상세: 지역 + 출발 장소 한 줄 (지역 우선, 공백으로 구분) */
function formatOpenRidingDepartureRegionDisplay(ride) {
  if (!ride) return '-';
  var reg = ride.region != null ? String(ride.region).trim() : '';
  var dep = ride.departureLocation != null ? String(ride.departureLocation).trim() : '';
  if (!reg && !dep) return '-';
  if (reg && dep) return reg + ' ' + dep;
  return reg || dep;
}

var OPEN_RIDING_WEATHER_HOURS = [6, 8, 10, 12, 14, 16, 18];

/** Date → "YYYY-MM-DD"(로컬 벽시계 기준, ride.date와 동일 시각대) */
function openRidingWeatherYmd(d) {
  if (!d || isNaN(d.getTime())) return '';
  var mm = String(d.getMonth() + 1).padStart(2, '0');
  var dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + mm + '-' + dd;
}

/**
 * 상세: 출발 지역 날씨 — 모임 당일 06/08/10/12/14/16시 기온·하늘상태(기상청 단기예보).
 * @param {{ region: string, meetupDate: Date }} props
 */
function OpenRidingDepartureWeatherPanel(props) {
  var region = props && props.region ? String(props.region).trim() : '';
  var meetupDate = props && props.meetupDate ? props.meetupDate : null;
  var ymd = meetupDate ? openRidingWeatherYmd(meetupDate) : '';

  var _st = useState({ loading: !!(region && ymd), error: false, hours: null, note: '' });
  var state = _st[0];
  var setState = _st[1];

  useEffect(
    function () {
      if (!region || !ymd) {
        setState({ loading: false, error: false, hours: null, note: '' });
        return undefined;
      }
      var cancelled = false;
      setState({ loading: true, error: false, hours: null, note: '' });
      var params = new URLSearchParams({ region: region, date: ymd });
      fetch(
        'https://asia-northeast3-stelvio-ai.cloudfunctions.net/getOpenRidingDepartureWeather?' + params.toString(),
        { method: 'GET', mode: 'cors' }
      )
        .then(function (res) { return res.json(); })
        .then(function (data) {
          if (cancelled) return;
          if (!data || !data.success) {
            setState({ loading: false, error: true, hours: null, note: '' });
            return;
          }
          setState({
            loading: false,
            error: false,
            hours: Array.isArray(data.hours) ? data.hours : [],
            note: data.note || ''
          });
        })
        .catch(function () {
          if (!cancelled) setState({ loading: false, error: true, hours: null, note: '' });
        });
      return function () { cancelled = true; };
    },
    [region, ymd]
  );

  if (!region || !ymd) {
    return <span className="text-xs text-slate-400">-</span>;
  }
  if (state.loading) {
    return <span className="text-xs text-slate-400">날씨 불러오는 중…</span>;
  }
  if (state.error) {
    return <span className="text-xs text-slate-400">날씨 정보를 불러올 수 없습니다</span>;
  }
  if (state.note || !state.hours || !state.hours.length) {
    return <span className="text-xs text-slate-400">{state.note || '날씨 정보 없음'}</span>;
  }

  return (
    <div className="open-riding-departure-weather-row">
      {OPEN_RIDING_WEATHER_HOURS.map(function (h) {
        var item = state.hours.find(function (x) { return x && x.hour === h; });
        var hasTemp = item && item.tempC != null;
        return (
          <div className="open-riding-departure-weather-cell" key={h}>
            <span className="open-riding-departure-weather-hour">{h}시</span>
            <span className="open-riding-departure-weather-icon" aria-hidden="true">
              {item && item.icon ? item.icon : '–'}
            </span>
            <span className="open-riding-departure-weather-temp">
              {hasTemp ? Math.round(item.tempC) + '°' : '-'}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** 정산 금액 절상 — 10원 단위 */
function openRidingRoundUpTo10(n) {
  return Math.ceil((Number(n) || 0) / 10) * 10;
}

/**
 * 정산 항목별로 대상자(participantUids)에게 1/n 분담(10원 단위 절상) 후 참가자별 합계를 낸다.
 * @param {Array<{id:string,label:string,amount:number,participantUids:string[]}>} items
 * @returns {{ total: number, perParticipant: Record<string, number> }}
 */
function computeOpenRidingSettlementBreakdown(items) {
  var list = Array.isArray(items) ? items : [];
  var total = 0;
  var perParticipant = {};
  list.forEach(function (item) {
    var amount = Number(item && item.amount) || 0;
    total += amount;
    var uids = Array.isArray(item && item.participantUids) ? item.participantUids : [];
    if (!uids.length || amount <= 0) return;
    var share = openRidingRoundUpTo10(amount / uids.length);
    uids.forEach(function (uid) {
      var key = String(uid);
      perParticipant[key] = (perParticipant[key] || 0) + share;
    });
  });
  return { total: total, perParticipant: perParticipant };
}

function openRidingNewSettlementItemId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/**
 * 모임 정산(참가비 등 분담금) — "내 상태" 아래에 표시. 확정 참가자에게만 노출.
 * 방장 또는 정산 등록자(최초 등록한 확정 참가자)만 편집 가능(firestore.rules와 동일 조건).
 */
/* ===== 정산 입금 계좌: 최근 사용 이력(2026-10-03) — 기기(localStorage) + 회원 정보(users.lastSettlementBankAccount) ===== */
function openRidingRecentBankKey(uid) {
  return 'stelvio_settlement_bank_' + String(uid || '');
}
function openRidingNormalizeBank(b) {
  if (!b || typeof b !== 'object') return null;
  var out = {
    bank: String(b.bank || '').trim().slice(0, 40),
    accountNumber: String(b.accountNumber || '').replace(/[^0-9]/g, '').slice(0, 30),
    holderName: String(b.holderName || '').trim().slice(0, 40)
  };
  return out.bank || out.accountNumber || out.holderName ? out : null;
}
function openRidingLoadRecentSettlementBank(uid) {
  if (!uid) return null;
  try { return openRidingNormalizeBank(JSON.parse(localStorage.getItem(openRidingRecentBankKey(uid)) || 'null')); } catch (e) { return null; }
}
function openRidingSaveRecentSettlementBank(uid, bank) {
  var b = openRidingNormalizeBank(bank);
  if (!uid || !b) return;
  try { localStorage.setItem(openRidingRecentBankKey(uid), JSON.stringify(b)); } catch (e) {}
  try {
    // 다른 기기에서도 쓰도록 본인 회원 문서에 기록(본인 문서는 규칙상 수정 가능)
    if (typeof window !== 'undefined' && window.firestore && typeof window.firestore.collection === 'function') {
      window.firestore.collection('users').doc(String(uid)).set({ lastSettlementBankAccount: b }, { merge: true }).catch(function () {});
    }
  } catch (e2) {}
}
function openRidingFetchRecentSettlementBank(uid) {
  if (!uid || typeof window === 'undefined' || !window.firestore || typeof window.firestore.collection !== 'function') return Promise.resolve(null);
  return window.firestore.collection('users').doc(String(uid)).get()
    .then(function (snap) {
      var d = snap && snap.exists ? snap.data() || {} : {};
      var b = openRidingNormalizeBank(d.lastSettlementBankAccount);
      if (b) { try { localStorage.setItem(openRidingRecentBankKey(uid), JSON.stringify(b)); } catch (e) {} }
      return b;
    })
    .catch(function () { return null; });
}

function OpenRidingSettlementFold(props) {
  var ride = props.ride;
  var rideId = props.rideId;
  var firestore = props.firestore;
  var userId = props.userId;
  var isHost = !!props.isHost;
  var reload = props.reload || function () {};

  var settlement = (ride && ride.settlement) || null;
  var confirmedUids = Array.isArray(ride && ride.participants) ? ride.participants.map(String) : [];
  var isParticipant = !!(userId && confirmedUids.indexOf(String(userId)) !== -1);
  var participantDisplay = (ride && ride.participantDisplay) || {};
  var canEdit = isHost || (settlement ? String(settlement.registeredBy) === String(userId) : isParticipant);

  var _exp = useState(false);
  var expanded = _exp[0];
  var setExpanded = _exp[1];
  var _editing = useState(false);
  var editing = _editing[0];
  var setEditing = _editing[1];
  var _draftItems = useState([]);
  var draftItems = _draftItems[0];
  var setDraftItems = _draftItems[1];
  var _draftBank = useState({ bank: '', accountNumber: '', holderName: '' });
  var draftBank = _draftBank[0];
  var setDraftBank = _draftBank[1];
  var _saving = useState(false);
  var saving = _saving[0];
  var setSaving = _saving[1];
  var _err = useState('');
  var errMsg = _err[0];
  var setErrMsg = _err[1];
  var _paidBusy = useState(false);
  var paidToggleBusy = _paidBusy[0];
  var setPaidToggleBusy = _paidBusy[1];
  /* 서버 반영(Supabase 라우팅 지연 포함)을 기다리지 않고 클릭 즉시 화면에 반영하기 위한 낙관적
     업데이트 값 — uid별 override 맵. 값이 없으면 settlement.paidUids를 그대로 신뢰, true/false면
     이 값을 우선한다. 관리자가 타인의 상태를 대리 변경하는 경우도 이 맵으로 처리한다. */
  var _paidOverrideByUid = useState({});
  var paidOverrideByUid = _paidOverrideByUid[0];
  var setPaidOverrideByUid = _paidOverrideByUid[1];
  var _acctCopied = useState(false);
  var accountCopied = _acctCopied[0];
  var setAccountCopied = _acctCopied[1];

  /* 본인이 예전에 등록한 정산 계좌도 최근 이력으로 기억(기능 도입 전 등록분 포함) — 기기에 없을 때만 */
  var myBankSrc = settlement && String(settlement.registeredBy || '') === String(userId || '') ? settlement.bankAccount : null;
  var myBankKey = myBankSrc ? JSON.stringify(myBankSrc) : '';
  useEffect(function () {
    if (!myBankSrc || !userId) return;
    if (!openRidingLoadRecentSettlementBank(userId)) openRidingSaveRecentSettlementBank(userId, myBankSrc);
  }, [myBankKey, userId]);

  if (!isParticipant) return null;

  var _viewerGrade = typeof window !== 'undefined' && typeof window.getLoginUserGrade === 'function' ? window.getLoginUserGrade() : null;
  var isAdminViewer =
    typeof window !== 'undefined' && typeof window.isStelvioAdminGrade === 'function' ? window.isStelvioAdminGrade(_viewerGrade) : false;

  var breakdown = computeOpenRidingSettlementBreakdown(settlement ? settlement.items : []);
  var myAmount = breakdown.perParticipant[String(userId)] || 0;
  var myIsPaid = paidOverrideByUid.hasOwnProperty(String(userId))
    ? paidOverrideByUid[String(userId)]
    : !!(settlement && (settlement.paidUids || []).indexOf(String(userId)) !== -1);

  function displayNameFor(uid) {
    var n = participantDisplay[String(uid)];
    return n ? String(n) : '참가자';
  }

  function startEditing() {
    var src = settlement && Array.isArray(settlement.items) ? settlement.items : [];
    setDraftItems(
      src.map(function (it) {
        return {
          id: it.id || openRidingNewSettlementItemId(),
          label: it.label || '',
          amount: it.amount != null ? String(it.amount) : '',
          participantUids: Array.isArray(it.participantUids) ? it.participantUids.map(String) : []
        };
      })
    );
    var savedBank = settlement && settlement.bankAccount && (settlement.bankAccount.accountNumber || settlement.bankAccount.bank)
      ? settlement.bankAccount
      : null;
    setDraftBank({
      bank: (savedBank && savedBank.bank) || '',
      accountNumber: (savedBank && savedBank.accountNumber) || '',
      holderName: (savedBank && savedBank.holderName) || ''
    });
    /* 2026-10-03: 새 정산 등록이면 최근에 사용한 입금 계좌를 미리 채움(편집 가능) — 기기 저장값 → 회원 정보 순 */
    if (!savedBank) {
      var recent = openRidingLoadRecentSettlementBank(userId);
      if (recent) setDraftBank(recent);
      openRidingFetchRecentSettlementBank(userId).then(function (rb) {
        if (!rb) return;
        setDraftBank(function (cur) {
          // 기기 저장값으로 이미 채웠거나 사용자가 입력을 시작했으면 덮어쓰지 않음
          if (recent) return cur;
          return cur && (cur.bank || cur.accountNumber || cur.holderName) ? cur : rb;
        });
      });
    }
    setErrMsg('');
    setEditing(true);
    setExpanded(true);
  }

  function addDraftItem() {
    if (!editing) {
      startEditing();
    }
    setDraftItems(function (prev) {
      return prev.concat([{ id: openRidingNewSettlementItemId(), label: '', amount: '', participantUids: confirmedUids.slice() }]);
    });
  }

  function removeDraftItem(itemId) {
    setDraftItems(function (prev) {
      return prev.filter(function (it) {
        return it.id !== itemId;
      });
    });
  }

  function updateDraftItem(itemId, patch) {
    setDraftItems(function (prev) {
      return prev.map(function (it) {
        return it.id === itemId ? Object.assign({}, it, patch) : it;
      });
    });
  }

  function toggleDraftItemUid(itemId, uid) {
    setDraftItems(function (prev) {
      return prev.map(function (it) {
        if (it.id !== itemId) return it;
        var has = it.participantUids.indexOf(uid) !== -1;
        var nextUids = has ? it.participantUids.filter(function (u) { return u !== uid; }) : it.participantUids.concat([uid]);
        return Object.assign({}, it, { participantUids: nextUids });
      });
    });
  }

  async function saveSettlement() {
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    if (!firestore || !userId || typeof svc.updateRideSettlement !== 'function') return;
    setSaving(true);
    setErrMsg('');
    try {
      var userProfile = typeof window !== 'undefined' && window.currentUserData ? window.currentUserData : {};
      await svc.updateRideSettlement(firestore, rideId, userId, {
        items: draftItems.map(function (it) {
          return { id: it.id, label: it.label, amount: it.amount, participantUids: it.participantUids };
        }),
        bankAccount: draftBank,
        registeredByName: (userProfile && (userProfile.name || userProfile.displayName)) || ''
      });
      openRidingSaveRecentSettlementBank(userId, draftBank); // 다음 정산 등록 때 자동 채움용
      setEditing(false);
      await reload();
    } catch (e) {
      setErrMsg((e && e.message) || '저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  }

  function deleteSettlement() {
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    if (!firestore || !userId || typeof svc.deleteRideSettlement !== 'function') return;
    var runDelete = function () {
      setSaving(true);
      setErrMsg('');
      svc
        .deleteRideSettlement(firestore, rideId, userId)
        .then(function () {
          setEditing(false);
          return reload();
        })
        .catch(function (e) {
          setErrMsg((e && e.message) || '삭제에 실패했습니다.');
        })
        .finally(function () {
          setSaving(false);
        });
    };
    if (typeof window !== 'undefined' && typeof window.showStelvioExitConfirmPopup === 'function') {
      window.showStelvioExitConfirmPopup(runDelete, {
        message: '정산 내역을 전체 삭제하시겠습니까?',
        okText: '삭제하기',
        cancelText: '취소'
      });
    } else if (typeof window !== 'undefined' && window.confirm && window.confirm('정산 내역을 전체 삭제하시겠습니까?')) {
      runDelete();
    }
  }

  async function togglePaidStatus(targetUid, nextPaid) {
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    var uidStr = String(targetUid);
    var isSelf = uidStr === String(userId);
    var canToggle = isSelf || isAdminViewer;
    if (!firestore || !userId || typeof svc.toggleMySettlementPaid !== 'function' || paidToggleBusy || !canToggle) return;
    // 낙관적 업데이트 — Supabase 읽기 라우팅 지연을 기다리지 않고 클릭 즉시 화면에 반영한다.
    setPaidOverrideByUid(function (prev) {
      var next = Object.assign({}, prev);
      next[uidStr] = nextPaid;
      return next;
    });
    setPaidToggleBusy(true);
    setErrMsg('');
    /* 베이스캠프·모임 화면 하단 네비의 ₩ 배지는 "내" 미입금 여부만 반영한다 — 관리자가 타인의
       상태를 대리 변경하는 경우(!isSelf)는 관리자 본인의 배지와 무관하므로 건드리지 않는다. */
    var affectsBadge = isSelf && myAmount > 0 && typeof window !== 'undefined' && typeof window.stelvioAdjustSettlementUnpaidCount === 'function';
    if (affectsBadge) {
      window.stelvioAdjustSettlementUnpaidCount(ride && ride.category, nextPaid ? -1 : 1);
    }
    try {
      await svc.toggleMySettlementPaid(firestore, rideId, targetUid, nextPaid);
      reload(); // 배경에서 실데이터 동기화(await 불필요 — 화면은 이미 반영됨)
      /* 서버 집계(15초 compute 캐시)가 이 변경을 반영할 시점 이후 한 번 더 재조회해 보정 —
         낙관적 카운트 조정이 놓친 케이스(다른 항목의 분담액 등)를 다음 정기 폴링(최대 90초)보다
         빨리 바로잡는다. app.js의 가드(16초)가 풀린 직후에 호출되도록 약간 더 늦춘다. */
      if (affectsBadge && typeof window.refreshBasecampBadge === 'function') {
        setTimeout(function () { window.refreshBasecampBadge(); }, 16500);
      }
    } catch (e) {
      setPaidOverrideByUid(function (prev) {
        var next = Object.assign({}, prev);
        next[uidStr] = !nextPaid; // 실패 시 되돌림
        return next;
      });
      if (affectsBadge) {
        window.stelvioAdjustSettlementUnpaidCount(ride && ride.category, nextPaid ? 1 : -1);
      }
      setErrMsg((e && e.message) || '입금 상태 변경에 실패했습니다.');
    } finally {
      setPaidToggleBusy(false);
    }
  }

  function copySettlementAccountNumber() {
    var text = String((settlement && settlement.bankAccount && settlement.bankAccount.accountNumber) || '').replace(/-/g, '');
    if (!text) return;
    var done = function () {
      setAccountCopied(true);
      setTimeout(function () { setAccountCopied(false); }, 1500);
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(done);
    } else {
      done();
    }
  }

  return (
    <div className="open-riding-detail-pack-rules-fold open-riding-detail-invite-fold--block w-full min-w-0">
      <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2">
        <span className="open-riding-detail-stat-label shrink-0 pt-0.5">
          <button
            type="button"
            className="m-0 p-0 bg-transparent border-0 cursor-pointer text-left text-sm font-semibold leading-[1.25rem] text-[#6d28d9] hover:text-[#5b21b6] focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 rounded"
            onClick={function () {
              setExpanded(function (v) { return !v; });
            }}
            aria-expanded={expanded}
            id="open-riding-settlement-toggle"
          >
            정산하기{' '}
            <span className="tabular-nums font-semibold text-inherit" aria-hidden>
              {expanded ? '(−)' : '(+)'}
            </span>
          </button>
        </span>
        <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right gap-0.5">
          {!settlement && canEdit ? (
            <button
              type="button"
              className="text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 rounded-full px-3 py-1"
              onClick={startEditing}
            >
              등록하기
            </button>
          ) : (
            <span className={'text-sm font-semibold ' + (myIsPaid ? 'text-emerald-600' : 'text-red-600')}>
              나의 정산금액 {myAmount.toLocaleString()}원
            </span>
          )}
        </div>
      </div>
      {expanded ? (
        <div
          className="m-0 w-full min-w-0 border-t border-slate-100/90 px-3 py-3 space-y-3 text-left"
          role="region"
          aria-labelledby="open-riding-settlement-toggle"
        >
          {canEdit ? (
            <div className="flex items-center justify-end gap-4" role="toolbar" aria-label="정산 관리">
              <button
                type="button"
                className="inline-flex flex-col items-center gap-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                disabled={saving}
                onClick={editing ? saveSettlement : startEditing}
              >
                <img src="assets/img/edit2.png" alt="" width={20} height={20} className="block object-contain" />
                {editing ? (saving ? '저장 중...' : '저장') : '등록/수정'}
              </button>
              <button
                type="button"
                className="inline-flex flex-col items-center gap-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                disabled={saving}
                onClick={addDraftItem}
              >
                <img src="assets/img/copy.png" alt="" width={20} height={20} className="block object-contain" />
                항목추가
              </button>
              {settlement ? (
                <button
                  type="button"
                  className="inline-flex flex-col items-center gap-1 text-[11px] font-medium text-slate-600 disabled:opacity-50"
                  disabled={saving}
                  onClick={deleteSettlement}
                >
                  <img src="assets/img/delete2.png" alt="" width={20} height={20} className="block object-contain" />
                  삭제
                </button>
              ) : null}
            </div>
          ) : null}

          {errMsg ? <p className="text-xs text-red-600 m-0">{errMsg}</p> : null}

          {editing ? (
            <div className="space-y-3">
              {draftItems.length === 0 ? (
                <p className="text-xs text-slate-400 m-0 italic">항목추가를 눌러 정산 항목을 추가하세요.</p>
              ) : (
                draftItems.map(function (it, idx) {
                  return (
                    <div key={it.id} className="rounded-lg border border-slate-200 p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-violet-700 shrink-0">{idx + 1}차</span>
                        <button
                          type="button"
                          className="text-xs text-slate-400 hover:text-red-500"
                          onClick={function () { removeDraftItem(it.id); }}
                        >
                          삭제
                        </button>
                      </div>
                      <input
                        type="text"
                        className="w-full min-w-0 border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm"
                        placeholder="항목명 (예: 식비, 숙소비)"
                        value={it.label}
                        onChange={function (e) { updateDraftItem(it.id, { label: e.target.value }); }}
                      />
                      <input
                        type="text"
                        inputMode="numeric"
                        className="w-full min-w-0 border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm"
                        placeholder="금액 (숫자만)"
                        value={it.amount}
                        onChange={function (e) {
                          updateDraftItem(it.id, { amount: e.target.value.replace(/[^0-9]/g, '') });
                        }}
                      />
                      <div className="flex flex-wrap gap-2">
                        {confirmedUids.map(function (uid) {
                          var checked = it.participantUids.indexOf(uid) !== -1;
                          return (
                            <label
                              key={uid}
                              className={
                                'inline-flex items-center gap-1 text-xs rounded-full px-2 py-1 border cursor-pointer ' +
                                (checked ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-slate-600 border-slate-300')
                              }
                            >
                              <input
                                type="checkbox"
                                className="hidden"
                                checked={checked}
                                onChange={function () { toggleDraftItemUid(it.id, uid); }}
                              />
                              {displayNameFor(uid)}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}

              <div className="pt-2 border-t border-slate-100">
                <p className="text-xs font-semibold text-slate-700 m-0 mb-1.5">입금 계좌 정보</p>
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs col-span-1"
                    placeholder="은행명"
                    value={draftBank.bank}
                    onChange={function (e) { setDraftBank(Object.assign({}, draftBank, { bank: e.target.value })); }}
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs col-span-1"
                    placeholder="계좌번호"
                    value={draftBank.accountNumber}
                    onChange={function (e) {
                      setDraftBank(Object.assign({}, draftBank, { accountNumber: e.target.value.replace(/[^0-9]/g, '') }));
                    }}
                  />
                  <input
                    type="text"
                    className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs col-span-1"
                    placeholder="예금주"
                    value={draftBank.holderName}
                    onChange={function (e) { setDraftBank(Object.assign({}, draftBank, { holderName: e.target.value })); }}
                  />
                </div>
              </div>
            </div>
          ) : settlement ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                {(settlement.items || []).map(function (it, idx) {
                  return (
                    <div key={it.id || idx} className="flex items-center justify-between text-sm">
                      <span className="text-slate-600">{idx + 1}차 · {it.label}</span>
                      <span className="font-semibold text-slate-800">{Number(it.amount || 0).toLocaleString()}원</span>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-between text-sm font-bold border-t border-slate-200 pt-2">
                <span>합계</span>
                <span>{breakdown.total.toLocaleString()}원</span>
              </div>

              <div className="pt-1">
                <p className="text-xs font-semibold text-slate-700 m-0 mb-1.5">세부 정산 내역</p>
                <div className="space-y-1.5">
                  {confirmedUids
                    .filter(function (uid) { return (breakdown.perParticipant[uid] || 0) > 0; })
                    .sort(function (a, b) {
                      var aIsMe = String(a) === String(userId);
                      var bIsMe = String(b) === String(userId);
                      if (aIsMe && !bIsMe) return -1;
                      if (bIsMe && !aIsMe) return 1;
                      return displayNameFor(a).localeCompare(displayNameFor(b), 'ko');
                    })
                    .map(function (uid) {
                      var uidStr = String(uid);
                      var isMe = uidStr === String(userId);
                      var canToggleThis = isMe || isAdminViewer;
                      var isPaid = paidOverrideByUid.hasOwnProperty(uidStr)
                        ? paidOverrideByUid[uidStr]
                        : (settlement.paidUids || []).indexOf(uidStr) !== -1;
                      return (
                        <div key={uid} className="flex items-center justify-between text-xs gap-2">
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="text-slate-600 truncate">{displayNameFor(uid)}</span>
                            <button
                              type="button"
                              className={
                                'text-[10px] font-semibold rounded-full px-2 py-0.5 border shrink-0 ' +
                                (isPaid
                                  ? 'bg-emerald-500 text-white border-emerald-500'
                                  : 'bg-slate-100 text-slate-500 border-slate-300') +
                                (canToggleThis
                                  ? ' cursor-pointer ring-2 ring-orange-400 ring-offset-1'
                                  : ' cursor-default opacity-60 pointer-events-none')
                              }
                              disabled={!canToggleThis || paidToggleBusy}
                              onClick={canToggleThis ? function () { togglePaidStatus(uid, !isPaid); } : undefined}
                              title={canToggleThis ? (isMe ? '탭해서 입금 상태 변경' : '관리자: 탭해서 입금 상태 변경') : undefined}
                            >
                              {isPaid ? '입금완료' : '미입금'}
                            </button>
                          </span>
                          <span className="font-semibold text-slate-800 shrink-0">
                            {(breakdown.perParticipant[uid] || 0).toLocaleString()}원
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>

              {settlement.bankAccount && (settlement.bankAccount.accountNumber || settlement.bankAccount.bank) ? (
                <div className="pt-2 border-t border-slate-100 text-xs text-slate-600 flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    <span className="font-semibold text-slate-700">입금 계좌 </span>
                    {settlement.bankAccount.bank} {settlement.bankAccount.accountNumber} ({settlement.bankAccount.holderName})
                  </span>
                  {settlement.bankAccount.accountNumber ? (
                    <button
                      type="button"
                      className={
                        'shrink-0 text-[11px] font-semibold rounded-full px-2.5 py-1 border ' +
                        (accountCopied
                          ? 'bg-emerald-500 text-white border-emerald-500'
                          : 'bg-white text-violet-700 border-violet-300 hover:bg-violet-50')
                      }
                      onClick={copySettlementAccountNumber}
                    >
                      {accountCopied ? '복사됨' : '복사'}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-slate-400 m-0 italic">아직 등록된 정산 내역이 없습니다.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** 초대 번호 ↔ 저장 연락처 매칭 (openRidingService.normalizePhoneDigits + 뒤 8자리 규칙) */
function openRidingInvitePhoneDigitsMatch(a, b) {
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  var norm =
    typeof svc.normalizePhoneDigits === 'function'
      ? svc.normalizePhoneDigits
      : function (x) {
          return String(x || '').replace(/\D/g, '');
        };
  var u = norm(a);
  var v = norm(b);
  if (!u || !v || u.length < 8 || v.length < 8) return false;
  if (u === v) return true;
  return u.slice(-8) === v.slice(-8);
}

/** 방장 폼 자리표시어 — Firestore에 저장되면 상세에서 실명 대신 이 문자열만 보임 */
function isOpenRidingInvitePlaceholderDisplayName(name) {
  var s = String(name != null ? name : '').trim();
  if (!s) return true;
  if (s === '초대') return true;
  return false;
}

/** 프로필 DB·getUserByUid로 덮어써도 되는 임시 표기(끝자리·폴백 등) */
function isOpenRidingInviteWeakDisplayName(name) {
  if (isOpenRidingInvitePlaceholderDisplayName(name)) return true;
  var s = String(name != null ? name : '').trim();
  if (!s) return true;
  if (s === '초대 회원') return true;
  if (s === '초대 대상') return true;
  if (s.indexOf('초대 대상 ·') === 0) return true;
  if (s.indexOf('끝자리 ') === 0) return true;
  return false;
}

/** inviteDisplayByPhone: 방장·참석 병합 맵에서 행 키로 표시명 (키 표기·앞자리 차이 보정) */
function openRidingResolveInviteDisplayByPhoneKey(idp, rowKey, normFn) {
  if (!idp || typeof idp !== 'object' || !rowKey || String(rowKey).length < 8) return '';
  var rk = String(rowKey);
  var direct =
    idp[rk] != null ? String(idp[rk]).trim() : idp[String(rk)] != null ? String(idp[String(rk)]).trim() : '';
  if (direct && !isOpenRidingInvitePlaceholderDisplayName(direct)) return direct;
  var ik;
  for (ik in idp) {
    if (!Object.prototype.hasOwnProperty.call(idp, ik)) continue;
    var nik = normFn(ik);
    if (nik === rk || (nik.length >= 8 && rk.length >= 8 && nik.slice(-8) === rk.slice(-8))) {
      var lab = String(idp[ik] != null ? idp[ik] : '').trim();
      if (lab && !isOpenRidingInvitePlaceholderDisplayName(lab)) return lab;
    }
  }
  return '';
}

/** inviteDisplayByPhone 저장값 → 목록 표시명 (형식 "주소록/users이름"이면 users이름) */
function openRidingInviteDisplayLabelForUi(storedValue) {
  var s = String(storedValue != null ? storedValue : '').trim();
  if (!s) return '';
  var i = s.indexOf('/');
  if (i >= 0) {
    var after = s.slice(i + 1).trim();
    if (after) return after;
    return s.slice(0, i).trim();
  }
  return s;
}

function openRidingInviteStoredMatchesParticipant(invLabel, pdName) {
  var p = String(pdName || '').trim();
  if (!p) return false;
  var inv = String(invLabel || '').trim();
  if (!inv) return false;
  if (inv === p) return true;
  if (openRidingInviteDisplayLabelForUi(inv) === p) return true;
  var slash = inv.indexOf('/');
  var loc = slash >= 0 ? inv.slice(0, slash).trim() : inv;
  if (loc === p) return true;
  return false;
}

/** 방장 문서 병합: 프로필 조회명을 "주소록/실명" 형태로 맞춤 */
function openRidingComposeInviteDisplayStoredValue(cur, firebaseResolvedName) {
  var nm = String(firebaseResolvedName != null ? firebaseResolvedName : '').trim();
  if (!nm || isOpenRidingInviteWeakDisplayName(nm)) return null;
  var curS = String(cur != null ? cur : '').trim();
  if (!curS || isOpenRidingInvitePlaceholderDisplayName(curS)) return nm.slice(0, 40);
  var slash = curS.indexOf('/');
  if (slash >= 0) {
    var fbPart = curS.slice(slash + 1).trim();
    var locPart = curS.slice(0, slash).trim();
    if (fbPart === nm || curS === nm || locPart === nm) return null;
    return (locPart && locPart !== nm ? locPart + '/' + nm : nm).slice(0, 40);
  }
  if (curS === nm) return null;
  return (curS !== nm ? curS + '/' + nm : curS).slice(0, 40);
}

/**
 * 초대 전화 키 → UID (participantContact + inviteJoinedUidByPhone 통합, 뒤 8자리 보조)
 * 비방장도 문서에 participantContact 전체가 오면 매칭 가능하고, 없으면 inviteJoinedUidByPhone에 의존
 */
function buildOpenRidingPhoneKeyToUidMap(ride, part, wait, pc, normFn) {
  var out = {};
  var i;
  var idx;
  var candUids = [];
  for (i = 0; i < part.length; i++) candUids.push(String(part[i]));
  for (i = 0; i < wait.length; i++) candUids.push(String(wait[i]));
  for (idx = 0; idx < candUids.length; idx++) {
    var uid = candUids[idx];
    var ph = pc[uid] != null ? String(pc[uid]) : '';
    if (!ph) continue;
    var pk = normFn(ph);
    if (pk.length >= 8) out[pk] = uid;
  }
  var iju = ride && ride.inviteJoinedUidByPhone;
  if (iju && typeof iju === 'object') {
    var k2;
    for (k2 in iju) {
      if (!Object.prototype.hasOwnProperty.call(iju, k2)) continue;
      var nk = normFn(k2);
      var u = String(iju[k2] || '').trim();
      if (nk.length >= 8 && u) out[nk] = u;
    }
  }
  return out;
}

function lookupUidFromPhoneKeyMap(map, rowKey) {
  var rk = String(rowKey);
  if (!rk || rk.length < 8) return null;
  if (map[rk]) return map[rk];
  var mk;
  for (mk in map) {
    if (!Object.prototype.hasOwnProperty.call(map, mk)) continue;
    if (mk === rk) return map[mk];
    if (rk.length >= 8 && mk.length >= 8 && mk.slice(-8) === rk.slice(-8)) return map[mk];
  }
  return null;
}

/**
 * 초대 명단 표시용 행 (전화 정규화 키, participantContact + inviteJoinedUidByPhone 통합 UID 매칭)
 * 초대된 전화는 모두 포함; 참석·대기·미응답(none) 구분.
 */
function buildOpenRidingInviteListRows(ride) {
  var raw = ride && Array.isArray(ride.invitedList) ? ride.invitedList : [];
  var part = ride && Array.isArray(ride.participants) ? ride.participants : [];
  var wait = ride && Array.isArray(ride.waitlist) ? ride.waitlist : [];
  var pc =
    ride &&
    ride.participantContact &&
    typeof ride.participantContact === 'object' &&
    !Array.isArray(ride.participantContact)
      ? ride.participantContact
      : {};
  var normFn =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits
      : function (x) {
          return String(x || '').replace(/\D/g, '');
        };
  var phoneKeyToUid = buildOpenRidingPhoneKeyToUidMap(ride, part, wait, pc, normFn);
  var seen = {};
  var rows = [];
  var ii;
  for (ii = 0; ii < raw.length; ii++) {
    var inv = raw[ii];
    var phoneStr = typeof inv === 'string' ? inv : inv != null && inv.phone != null ? String(inv.phone) : '';
    phoneStr = String(phoneStr).trim();
    if (!phoneStr) continue;
    var key = normFn(phoneStr);
    if (!key || seen[key]) continue;
    seen[key] = true;
    var matchedUid = lookupUidFromPhoneKeyMap(phoneKeyToUid, key);
    /** inviteDisplayByPhone 표시명과 participantDisplay 실명 일치로 UID 보정 (맵만으로 부족할 때) */
    if (!matchedUid && ride.inviteDisplayByPhone && typeof ride.inviteDisplayByPhone === 'object') {
      var invLabel = openRidingResolveInviteDisplayByPhoneKey(ride.inviteDisplayByPhone, key, normFn);
      if (invLabel) {
        var pdMap =
          ride.participantDisplay && typeof ride.participantDisplay === 'object' && !Array.isArray(ride.participantDisplay)
            ? ride.participantDisplay
            : {};
        var cand2 = part.concat(wait);
        var cj;
        for (cj = 0; cj < cand2.length; cj++) {
          var cuid2 = String(cand2[cj]);
          var pdName2 = pdMap[cuid2] != null ? String(pdMap[cuid2]).trim() : '';
          if (pdName2 && openRidingInviteStoredMatchesParticipant(invLabel, pdName2)) {
            matchedUid = cuid2;
            break;
          }
        }
      }
    }
    var inPart =
      !!matchedUid &&
      part.some(function (id) {
        return String(id) === String(matchedUid);
      });
    var inWait =
      !!matchedUid &&
      wait.some(function (id) {
        return String(id) === String(matchedUid);
      });
    var inviteStatus = inPart ? 'attended' : inWait ? 'wait' : 'none';
    rows.push({
      phoneKey: key,
      invitePhone: phoneStr,
      matchedUid: matchedUid,
      inviteStatus: inviteStatus
    });
  }
  return rows;
}

/** 초대 명단: 실명 없을 때 행 구분용(끝 4자리) — 일정 지난 뒤에는 번호 일부도 표시하지 않음 */
function formatOpenRidingInviteFallbackLabel(phoneRaw, maskedMode) {
  if (maskedMode) return '초대 대상';
  var d = String(phoneRaw != null ? phoneRaw : '').replace(/\D/g, '');
  if (d.length >= 4) return '초대 대상 · ' + d.slice(-4);
  return '초대 회원';
}

/** 방장 폼 inviteSelected → Firestore inviteDisplayByPhone 맵 */
function buildOpenRidingInviteDisplayMap(inviteSelected) {
  var out = {};
  var norm =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits
      : function (s) {
          return String(s || '').replace(/\D/g, '');
        };
  (inviteSelected || []).forEach(function (x) {
    if (!x) return;
    var k = norm(x.phone);
    var nm = x.name != null ? String(x.name).trim() : '';
    if (isOpenRidingInvitePlaceholderDisplayName(nm)) nm = '';
    if (k.length >= 8 && nm) out[k] = nm.slice(0, 40);
  });
  return out;
}

/** inviteSelected 에서 등록 친구 행만 — 정규화 전화 → 친구 UID (알림톡 수신번호 users 프로필 해석용) */
function buildOpenRidingInviteFriendUidMap(inviteSelected) {
  var out = {};
  var norm =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits
      : function (s) {
          return String(s || '').replace(/\D/g, '');
        };
  (inviteSelected || []).forEach(function (x) {
    if (!x || !x.friendUid) return;
    var k = norm(x.phone);
    var uid = String(x.friendUid).trim().slice(0, 128);
    if (k.length >= 8 && uid) out[k] = uid;
  });
  return out;
}

/** 라이딩 생성 폼 초대 행 { name, phone, key } — 표시명 기준 한글 가나다순 */
function sortOpenRidingInviteRowsByDisplayNameKo(rows) {
  return (rows || []).slice().sort(function (a, b) {
    var na = String(a && a.name != null ? a.name : '').trim();
    var nb = String(b && b.name != null ? b.name : '').trim();
    var cmp = na.localeCompare(nb, 'ko', { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return String((a && a.phone) || '').localeCompare(String((b && b.phone) || ''), 'ko');
  });
}

/** 클럽 상세 멤버 — 방장 1번, 나머지 표시명 가나다순 */
function sortOpenRidingGroupMembersForDisplay(members, hostUid, getDisplayName) {
  var list = Array.isArray(members) ? members.slice() : [];
  if (!list.length) return [];
  var host = null;
  var rest = [];
  var hostId = hostUid != null ? String(hostUid).trim() : '';
  list.forEach(function (m) {
    var uid = String(m.userId || '');
    if (hostId && uid === hostId) {
      host = m;
    } else {
      rest.push(m);
    }
  });
  if (!host) {
    var ownerIdx = rest.findIndex(function (m) {
      return String(m.role || '') === 'owner';
    });
    if (ownerIdx >= 0) host = rest.splice(ownerIdx, 1)[0];
  }
  rest.sort(function (a, b) {
    var na = typeof getDisplayName === 'function' ? getDisplayName(a) : '';
    var nb = typeof getDisplayName === 'function' ? getDisplayName(b) : '';
    var cmp = String(na).localeCompare(String(nb), 'ko', { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return String(a.userId || '').localeCompare(String(b.userId || ''), 'ko');
  });
  return host ? [host].concat(rest) : rest;
}

/**
 * 상세 초대 명단 한 줄 표시명: inviteDisplayByPhone(주소록/users)의 users 측 → 조회 캐시 → 본인 → 폴백
 */
function getOpenRidingInviteRowDisplayName(r, ride, inviteResolvedLabels, maskContacts, myPhoneForInvite, viewerUserId) {
  var key = r.phoneKey;
  var normFnDl =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits
      : function (x) {
          return String(x || '').replace(/\D/g, '');
        };
  var idpMap =
    ride && ride.inviteDisplayByPhone && typeof ride.inviteDisplayByPhone === 'object' && !Array.isArray(ride.inviteDisplayByPhone)
      ? ride.inviteDisplayByPhone
      : null;
  if (idpMap) {
    var rawIdp = openRidingResolveInviteDisplayByPhoneKey(idpMap, key, normFnDl);
    var fromIdpUi = openRidingInviteDisplayLabelForUi(rawIdp);
    if (fromIdpUi && !isOpenRidingInviteWeakDisplayName(fromIdpUi) && !isOpenRidingInvitePlaceholderDisplayName(fromIdpUi)) {
      return fromIdpUi;
    }
  }

  var fromSeed = inviteResolvedLabels[key];
  if (fromSeed && String(fromSeed).trim() && !isOpenRidingInviteWeakDisplayName(fromSeed)) return String(fromSeed).trim();

  var uidStr = viewerUserId != null ? String(viewerUserId) : '';
  if (uidStr && r.matchedUid && String(r.matchedUid) === uidStr) {
    var profUid = getOpenRidingProfileDefaults();
    var selfByUid = profUid.hostName && String(profUid.hostName).trim();
    if (selfByUid) return selfByUid;
  }

  if (myPhoneForInvite && openRidingInvitePhoneDigitsMatch(myPhoneForInvite, r.invitePhone)) {
    var prof = getOpenRidingProfileDefaults();
    var selfName = prof.hostName && String(prof.hostName).trim();
    if (selfName) return selfName;
  }

  return formatOpenRidingInviteFallbackLabel(r.invitePhone, maskContacts);
}

/**
 * 베이스캠프에 로드된 users / userProfiles 에서 UID 또는 연락처로 이름 조회
 */
function resolveOpenRidingInviteNameFromLocalUsers(matchedUid, invitePhone) {
  var uid = matchedUid != null ? String(matchedUid) : '';
  var normSvc =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits
      : function (x) {
          return String(x || '').replace(/\D/g, '');
        };
  var normInvite = normSvc(invitePhone);
  var fmtDb =
    typeof window !== 'undefined' && typeof window.formatPhoneForDB === 'function'
      ? window.formatPhoneForDB(String(invitePhone || '').trim())
      : '';
  var lists = [];
  if (typeof window !== 'undefined') {
    if (Array.isArray(window.users)) lists.push(window.users);
    if (Array.isArray(window.userProfiles)) lists.push(window.userProfiles);
  }
  var li;
  var i;
  var u;
  var nm;
  for (li = 0; li < lists.length; li++) {
    for (i = 0; i < lists[li].length; i++) {
      u = lists[li][i];
      if (!u) continue;
      if (uid && String(u.id) === uid) {
        nm = String(u.name != null ? u.name : u.displayName != null ? u.displayName : '').trim();
        if (nm) return nm;
      }
    }
  }
  for (li = 0; li < lists.length; li++) {
    for (i = 0; i < lists[li].length; i++) {
      u = lists[li][i];
      if (!u) continue;
      var c = String(u.contact != null ? u.contact : '').trim();
      if (!c) continue;
      var nd = normSvc(c);
      var fmtC =
        typeof window.formatPhoneForDB === 'function' ? window.formatPhoneForDB(c) : '';
      var phoneMatch =
        (normInvite &&
          nd &&
          (nd === normInvite ||
            (nd.length >= 8 && normInvite.length >= 8 && nd.slice(-8) === normInvite.slice(-8)))) ||
        (fmtDb && fmtC && fmtDb === fmtC);
      if (phoneMatch) {
        nm = String(u.name != null ? u.name : u.displayName != null ? u.displayName : '').trim();
        if (nm) return nm;
      }
    }
  }
  return '';
}

/** 전화번호 후보(프로필 DB contact·phone 등과 동일 형식으로 맞춤) */
function buildOpenRidingPhoneLookupCandidates(invitePhone) {
  var raw = String(invitePhone != null ? invitePhone : '').trim();
  var norm =
    typeof window !== 'undefined' &&
    window.openRidingService &&
    typeof window.openRidingService.normalizePhoneDigits === 'function'
      ? window.openRidingService.normalizePhoneDigits(invitePhone)
      : String(invitePhone || '').replace(/\D/g, '');
  var candidates = [];
  function add(x) {
    var s = x != null ? String(x).trim() : '';
    if (s && candidates.indexOf(s) < 0) candidates.push(s);
  }
  /** users.contact 등에 흔한 표기(예: "010-9135-4272") — 쿼리 == 일치용 */
  function addKoreanDialVariants(digits) {
    var d = String(digits || '').replace(/\D/g, '');
    if (d.length < 10) return;
    if (d.length === 11 && d.indexOf('010') === 0) {
      add(d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7, 11));
      add(d.slice(0, 3) + ' ' + d.slice(3, 7) + ' ' + d.slice(7, 11));
      var rest11 = d.slice(3);
      add('+82-10-' + rest11.slice(0, 4) + '-' + rest11.slice(4, 8));
      add('+82 10-' + rest11.slice(0, 4) + '-' + rest11.slice(4, 8));
    }
    if (d.length === 11 && d.indexOf('011') === 0) {
      add(d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7, 11));
    }
    if (d.length === 10 && d.charAt(0) === '0') {
      add(d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6, 10));
      add(d.slice(0, 2) + '-' + d.slice(2, 6) + '-' + d.slice(6, 10));
    }
  }
  if (typeof window.formatPhoneForDB === 'function') {
    if (raw) add(window.formatPhoneForDB(raw));
    if (norm) add(window.formatPhoneForDB(norm));
  }
  if (typeof window.formatPhoneNumber === 'function' && norm) {
    add(window.formatPhoneNumber(norm));
  }
  if (norm) {
    add(norm);
    addKoreanDialVariants(norm);
  }
  if (norm && norm.length >= 10 && norm.charAt(0) === '0') {
    add('82' + norm.slice(1));
    add('+82' + norm.slice(1));
  }
  return { norm: norm, candidates: candidates };
}

/**
 * 초대 전화 → 표시 이름: 1) Firestore users (contact·phone·phoneNumber·tel) 2) 메모리 users/userProfiles
 * 규칙상 타인 문서 조회는 전화 필드 일치 문서에 한해 허용됨(docs/firestore.rules).
 */
function lookupOpenRidingUserNameByInvitePhone(firestoreDb, invitePhone) {
  if (!invitePhone) return Promise.resolve('');
  if (!firestoreDb) {
    return Promise.resolve(resolveOpenRidingInviteNameFromLocalUsers('', invitePhone) || '');
  }
  var info = buildOpenRidingPhoneLookupCandidates(invitePhone);
  if (!info.norm || info.norm.length < 8) {
    return Promise.resolve(resolveOpenRidingInviteNameFromLocalUsers('', invitePhone) || '');
  }
  var candidates = info.candidates;
  if (candidates.length === 0) {
    return Promise.resolve(resolveOpenRidingInviteNameFromLocalUsers('', invitePhone) || '');
  }
  return import('/assets/js/vendor/firebasejs/10.14.1/firebase-firestore.js')
    .then(function (mod) {
      var col = mod.collection(firestoreDb, 'users');
      var fields = ['contact', 'phone', 'phoneNumber', 'tel'];

      function tryField(fieldIdx, candIdx) {
        if (fieldIdx >= fields.length) return Promise.resolve('');
        if (candIdx >= candidates.length) return tryField(fieldIdx + 1, 0);
        var field = fields[fieldIdx];
        var q = mod.query(col, mod.where(field, '==', candidates[candIdx]), mod.limit(1));
        return mod
          .getDocs(q)
          .then(function (snap) {
            if (!snap.empty) {
              var data = snap.docs[0].data();
              var nm = String((data && data.name) || (data && data.displayName) || '').trim();
              if (nm) return nm;
            }
            return tryField(fieldIdx, candIdx + 1);
          })
          .catch(function () {
            return tryField(fieldIdx, candIdx + 1);
          });
      }
      return tryField(0, 0);
    })
    .then(function (fromFs) {
      if (fromFs && String(fromFs).trim()) return String(fromFs).trim();
      return resolveOpenRidingInviteNameFromLocalUsers('', invitePhone) || '';
    })
    .catch(function () {
      return resolveOpenRidingInviteNameFromLocalUsers('', invitePhone) || '';
    });
}

/** 로그인·프로필 기준 방장명·연락처 (라이딩 생성·참가 시 표시 이름) */
function getOpenRidingProfileDefaults() {
  try {
    var cu = null;
    if (typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser) {
      cu = window.authV9.currentUser;
    } else if (typeof window !== 'undefined' && window.auth && window.auth.currentUser) {
      cu = window.auth.currentUser;
    }
    var authUid = cu && cu.uid ? String(cu.uid) : '';

    var u = typeof window !== 'undefined' && window.currentUser ? window.currentUser : null;
    if (!u) {
      try { u = JSON.parse(localStorage.getItem('currentUser') || 'null'); } catch (e1) { u = null; }
    }
    if (!u) {
      try { u = JSON.parse(localStorage.getItem('authUser') || 'null'); } catch (e2) { u = null; }
    }

    var profileId = '';
    if (u && u.id != null) profileId = String(u.id);
    else if (u && u.uid != null) profileId = String(u.uid);
    /** Firebase 세션 UID와 로컬 프로필 id가 다르면 로컬 name/contact 무시(이전 계정·방장 번호 혼입 방지) */
    var profileOk = !authUid || !profileId || profileId === authUid;

    var name = '';
    var contact = '';
    if (cu && cu.phoneNumber) {
      contact = String(cu.phoneNumber).trim();
    }
    if (profileOk && u) {
      if ((u.name && String(u.name).trim())) name = String(u.name).trim();
      if (!contact) {
        contact =
          (u.contact && String(u.contact).trim()) ||
          (u.phone && String(u.phone).trim()) ||
          '';
      }
    }
    if (cu) {
      if (!name && cu.displayName) name = String(cu.displayName).trim();
      if (!contact && cu.email) contact = String(cu.email).trim();
    }
    return { hostName: name, contactInfo: contact };
  } catch (e) {
    return { hostName: '', contactInfo: '' };
  }
}

if (typeof window !== 'undefined') {
  window.getOpenRidingProfileDefaults = getOpenRidingProfileDefaults;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateKey(y, m, d) {
  return y + '-' + pad2(m + 1) + '-' + pad2(d);
}

/** 한국(서울) 기준 오늘 YYYY-MM-DD */
function getTodaySeoulYmd() {
  try {
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    var y = '';
    var m = '';
    var d = '';
    parts.forEach(function (p) {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') m = p.value;
      if (p.type === 'day') d = p.value;
    });
    if (y && m && d) return y + '-' + m + '-' + d;
  } catch (e1) {}
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** YYYY-MM-DD → 서울 기준 요일 (일=0 … 토=6) — 달력 기본 일·토 색상용 */
function seoulDowSun0FromYmd(ymd) {
  var s = String(ymd || '').trim().substring(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 0;
  try {
    var inst = new Date(s + 'T12:00:00+09:00');
    var w = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', weekday: 'short' }).format(inst);
    var map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[w] !== undefined ? map[w] : 0;
  } catch (e) {
    return 0;
  }
}

/** Coerce Firestore Timestamp / {seconds} / Date to Date or null */
function openRidingCoerceRideDateToDate(rideDateField) {
  if (rideDateField == null) return null;
  if (rideDateField instanceof Date && !Number.isNaN(rideDateField.getTime())) return rideDateField;
  if (typeof rideDateField.toDate === 'function') {
    try {
      var t = rideDateField.toDate();
      if (t instanceof Date && !Number.isNaN(t.getTime())) return t;
    } catch (eCoerce) {}
  }
  var sec = Number(
    rideDateField.seconds != null
      ? rideDateField.seconds
      : rideDateField._seconds != null
        ? rideDateField._seconds
        : NaN
  );
  if (Number.isFinite(sec)) return new Date(sec * 1000);
  return null;
}

/** Ride date -> Seoul calendar YYYY-MM-DD */
function getRideDateSeoulYmd(ride) {
  var ts = ride && ride.date != null ? openRidingCoerceRideDateToDate(ride.date) : null;
  if (!ts) return null;
  try {
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ts);
    var y = '';
    var m = '';
    var d = '';
    parts.forEach(function (p) {
      if (p.type === 'year') y = p.value;
      if (p.type === 'month') m = p.value;
      if (p.type === 'day') d = p.value;
    });
    if (y && m && d) return y + '-' + m + '-' + d;
  } catch (e0) {}
  return null;
}

/** Normalize YYYY-M-D vs YYYY-MM-DD for compare */
function openRidingNormalizeYmdString(ymd) {
  if (ymd == null) return '';
  var s = String(ymd).trim();
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return s;
  return m[1] + '-' + pad2(parseInt(m[2], 10)) + '-' + pad2(parseInt(m[3], 10));
}

function openRidingYmdEqual(a, b) {
  return openRidingNormalizeYmdString(a) === openRidingNormalizeYmdString(b);
}

/** rides.hostPublicReviewSummary matches ride schedule date */
function rideDocHostSummaryMatchesRideDate(ride, ymd) {
  var h = ride && ride.hostPublicReviewSummary;
  if (!h || !ymd) return false;
  var s = h.summary;
  if (!s || typeof s !== 'object') return false;
  return openRidingYmdEqual(h.rideDateYmd, ymd);
}

/** Stable fingerprint of hostPublicReviewSummary (ignores updatedAt) for effect deps. */
function openRidingHostPublicSummaryStableKey(h) {
  if (!h || typeof h !== 'object') return '';
  var rd = h.rideDateYmd != null ? String(h.rideDateYmd).trim() : '';
  var s = h.summary;
  if (!s || typeof s !== 'object') return rd;
  var dist = s.distance_km != null ? String(Number(s.distance_km)) : '';
  var dur =
    s.duration_sec != null
      ? String(Number(s.duration_sec))
      : s.time != null
        ? String(Number(s.time))
        : '';
  var tss = s.tss != null ? String(Number(s.tss)) : '';
  var spd = s.avg_speed_kmh != null ? String(Number(s.avg_speed_kmh)) : '';
  return [rd, dist, dur, tss, spd].join('|');
}

/** Delegates to openRidingService (single source of truth for ±10% or longer-than-planned rules). */
function openRidingHostSummaryQualifiesAsGroupRideUi(rideData, hostBlock) {
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.openRidingHostSummaryQualifiesAsGroupRide === 'function') {
    return svc.openRidingHostSummaryQualifiesAsGroupRide(rideData, hostBlock);
  }
  if (!rideData || !hostBlock || typeof hostBlock !== 'object') return false;
  var s = hostBlock.summary;
  if (!s || typeof s !== 'object') return false;
  var rideYmd = getRideDateSeoulYmd(rideData);
  if (!rideYmd || !openRidingYmdEqual(hostBlock.rideDateYmd, rideYmd)) return false;
  var logged = Number(s.distance_km != null ? s.distance_km : 0) || 0;
  if (!(logged > 0)) return false;
  var planned = Number(rideData.distance != null ? rideData.distance : 0) || 0;
  if (planned > 0) {
    var lo = planned * 0.9;
    var hi = planned * 1.1;
    return (logged >= lo && logged <= hi) || logged > planned;
  }
  return logged >= 12;
}

/** 방장 공개 후기가 해당 일정일에 기록됨(참석·취소 잠금). 서비스 미로드 시 로컬 폴백. */
function openRidingHostPublicReviewWrittenUi(rideData, hostBlock) {
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.openRidingHostPublicReviewWritten === 'function') {
    return svc.openRidingHostPublicReviewWritten(rideData, hostBlock);
  }
  if (!rideData || !hostBlock || typeof hostBlock !== 'object') return false;
  var s = hostBlock.summary;
  if (!s || typeof s !== 'object') return false;
  var rideYmd = getRideDateSeoulYmd(rideData);
  if (!rideYmd || !openRidingYmdEqual(hostBlock.rideDateYmd, rideYmd)) return false;
  var logged = Number(s.distance_km != null ? s.distance_km : 0) || 0;
  return logged > 0;
}

function openRidingIsJoinClosedByScheduleUi(ride) {
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.isOpenRidingScheduleEnded === 'function') {
    return svc.isOpenRidingScheduleEnded(ride);
  }
  if (typeof svc.isRideJoinClosedBySchedule === 'function') {
    return svc.isRideJoinClosedBySchedule(ride);
  }
  if (!ride) return false;
  if (String(ride.rideStatus || 'active') === 'cancelled') return true;
  var ry = getRideDateSeoulYmd(ride);
  if (!ry) return false;
  var today = getTodaySeoulYmd();
  if (ry < today) return true;
  if (ry > today) return false;
  var h = ride.hostPublicReviewSummary;
  return !!(h && typeof h === 'object' && openRidingHostPublicReviewWrittenUi(ride, h));
}

/** Training log date → Seoul YYYY-MM-DD (journal / open-riding review sync) */
function openRidingLogYmdSeoul(log) {
  if (!log || log.date == null) return '';
  var d = log.date;
  if (typeof d === 'string') return d.length >= 10 ? d.slice(0, 10) : '';
  if (d && typeof d.toDate === 'function') {
    var dt = d.toDate();
    try {
      var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(dt);
      var y = '';
      var m = '';
      var day = '';
      parts.forEach(function (p) {
        if (p.type === 'year') y = p.value;
        if (p.type === 'month') m = p.value;
        if (p.type === 'day') day = p.value;
      });
      if (y && m && day) return y + '-' + m + '-' + day;
    } catch (e1) {}
  }
  return '';
}

function openRidingLogIsStrava(log) {
  var s = log && log.source != null ? String(log.source).toLowerCase().trim() : '';
  return s === 'strava';
}

function openRidingReviewLogDedupeKey(log) {
  if (!log || typeof log !== 'object') return '';
  var id = log.activity_id != null ? String(log.activity_id).trim() : log.id != null ? String(log.id).trim() : '';
  if (id) return 'id:' + id;
  return [
    String(log.source || '').trim().toLowerCase(),
    openRidingLogYmdSeoul(log),
    String(log.title || '').trim(),
    String(Number(log.distance_km || 0)),
    String(Number(log.duration_sec != null ? log.duration_sec : log.time != null ? log.time : 0))
  ].join('|');
}

function openRidingMergeReviewLogs(primaryLogs, secondaryLogs) {
  var out = [];
  var seen = {};
  [primaryLogs || [], secondaryLogs || []].forEach(function (list) {
    (list || []).forEach(function (log) {
      if (!log || typeof log !== 'object') return;
      var key = openRidingReviewLogDedupeKey(log);
      if (key && seen[key]) return;
      if (key) seen[key] = true;
      out.push(log);
    });
  });
  return out;
}

function openRidingFetchReviewTrainingLogs(userId, year, month, db) {
  var base = typeof window.getTrainingLogsByDateRange === 'function' ? window.getTrainingLogsByDateRange : null;
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  var sb =
    typeof svc.fetchTrainingLogsByDateRangeForReview === 'function'
      ? svc.fetchTrainingLogsByDateRangeForReview
      : null;
  if (!base && !sb) return Promise.resolve([]);
  var jobs = [];
  jobs.push(
    base
      ? base(userId, year, month, db).catch(function () {
          return [];
        })
      : Promise.resolve([])
  );
  jobs.push(
    sb
      ? sb(userId, year, month).catch(function () {
          return [];
        })
      : Promise.resolve([])
  );
  return Promise.all(jobs).then(function (parts) {
    return openRidingMergeReviewLogs(parts[0], parts[1]);
  });
}

/**
 * Host Strava logs same day: activities within ±10% of ride.distance (km), or distance > planned.
 * Among matches, pick the one closest to planned km (avoids picking a random ultra when a ~P ride exists).
 * If ride.distance unset: use single longest activity.
 * @param {object[]} dayLogs filtered same-day Strava logs
 * @param {object} ride
 */
function openRidingPickStravaLogsForHostReview(dayLogs, ride) {
  if (!dayLogs || dayLogs.length === 0) return [];
  var p = Number(ride && ride.distance != null ? ride.distance : 0) || 0;
  var tol = 0.1;
  if (!(p > 0)) {
    if (dayLogs.length === 1) return dayLogs;
    var sortedFallback = dayLogs.slice().sort(function (a, b) {
      return (Number(b.distance_km) || 0) - (Number(a.distance_km) || 0);
    });
    return [sortedFallback[0]];
  }
  var lo = p * (1 - tol);
  var hi = p * (1 + tol);
  var candidates = dayLogs.filter(function (l) {
    var d = Number(l.distance_km != null ? l.distance_km : 0) || 0;
    return (d >= lo && d <= hi) || d > p;
  });
  if (candidates.length === 0) {
    var sameDaySorted = dayLogs.slice().sort(function (a, b) {
      return (Number(b.distance_km) || 0) - (Number(a.distance_km) || 0);
    });
    return sameDaySorted[0] ? [sameDaySorted[0]] : [];
  }
  candidates.sort(function (a, b) {
    var da = Math.abs((Number(a.distance_km) || 0) - p);
    var db = Math.abs((Number(b.distance_km) || 0) - p);
    return da - db;
  });
  return [candidates[0]];
}

function openRidingReviewFormatDuration(sec) {
  if (sec == null || sec === '' || Number.isNaN(Number(sec))) return '-';
  var s = Math.floor(Number(sec));
  var m = Math.floor(s / 60);
  var h = Math.floor(m / 60);
  s = s % 60;
  m = m % 60;
  if (h > 0) return h + '시간 ' + m + '분 ' + s + '초';
  return m + '분 ' + s + '초';
}

function openRidingReviewAvgSpeedKmh(distanceKm, durationSec) {
  var d = Number(distanceKm) || 0;
  var t = Number(durationSec) || 0;
  if (d <= 0 || t <= 0) return null;
  return Math.round((d / (t / 3600)) * 100) / 100;
}

function openRidingReviewFormatSpeedKmh(v) {
  if (v == null || !Number.isFinite(Number(v)) || Number(v) <= 0) return '-';
  return Number(v).toFixed(1) + ' km/h';
}

function openRidingReviewFormatElevationM(v) {
  if (v == null || !Number.isFinite(Number(v)) || Number(v) <= 0) return '-';
  return Math.round(Number(v)) + ' m';
}

function openRidingReviewFormatCadenceRpm(v) {
  if (v == null || !Number.isFinite(Number(v)) || Number(v) <= 0) return '-';
  return Math.round(Number(v)) + ' rpm';
}

function openRidingReviewFormatWatts(v) {
  if (v == null || !Number.isFinite(Number(v)) || Number(v) <= 0) return '-';
  return Math.round(Number(v)) + ' W';
}

/**
 * 일지 JournalDetailBottomSheet.mergeLogsForDetail 와 동일 규칙 — Summary 탭용 단일 로그
 * @param {object[]} logs 해당 일·STRAVA만 필터된 배열
 */
function openRidingMergeLogsForReviewSummary(logs) {
  if (!logs || logs.length === 0) return null;
  if (logs.length === 1) {
    var log = logs[0];
    var sec = Number(log.duration_sec != null ? log.duration_sec : (log.time != null ? log.time : log.duration)) || 0;
    var dist0 = log.distance_km != null ? Number(log.distance_km) : 0;
    var spdStored0 = log.avg_speed_kmh != null ? Number(log.avg_speed_kmh) : null;
    var spd0 = spdStored0 != null && spdStored0 > 0 ? spdStored0 : openRidingReviewAvgSpeedKmh(dist0, sec);
    return {
      date: log.date,
      distance_km: log.distance_km,
      duration_sec: sec,
      tss: log.tss,
      if: log.if,
      kilojoules: log.kilojoules,
      elevation_gain: log.elevation_gain != null ? Number(log.elevation_gain) : null,
      avg_speed_kmh: spd0,
      avg_cadence: log.avg_cadence,
      avg_hr: log.avg_hr,
      max_hr: log.max_hr,
      avg_watts: log.avg_watts,
      weighted_watts: log.weighted_watts,
      max_watts: log.max_watts,
      time_in_zones: log.time_in_zones,
      source: log.source
    };
  }
  var totalSec = 0;
  var totalTSS = 0;
  var totalDist = 0;
  var totalKj = 0;
  var sumElev = 0;
  var sumCadSec = 0;
  var cadDur = 0;
  var sumNpSec = 0;
  var sumApSec = 0;
  var sumHrSec = 0;
  var maxHr = 0;
  var maxW = 0;
  var aggPower = {};
  var aggHr = {};
  var i;
  for (i = 0; i < logs.length; i++) {
    var l = logs[i];
    var s = Number(l.duration_sec != null ? l.duration_sec : (l.time != null ? l.time : l.duration)) || 0;
    totalSec += s;
    totalTSS += Number(l.tss || 0);
    totalDist += Number(l.distance_km || 0);
    totalKj += Number(l.kilojoules || 0);
    sumElev += Number(l.elevation_gain || 0);
    var c0 = l.avg_cadence != null ? Number(l.avg_cadence) : 0;
    if (c0 > 0 && s > 0) {
      sumCadSec += c0 * s;
      cadDur += s;
    }
    var np = l.weighted_watts != null ? Number(l.weighted_watts) : (l.avg_watts != null ? Number(l.avg_watts) : 0);
    var ap = l.avg_watts != null ? Number(l.avg_watts) : 0;
    var hr = l.avg_hr != null ? Number(l.avg_hr) : 0;
    sumNpSec += np * s;
    sumApSec += ap * s;
    sumHrSec += hr * s;
    maxHr = Math.max(maxHr, Number(l.max_hr || 0));
    maxW = Math.max(maxW, Number(l.max_watts || 0));
    var tiz = l.time_in_zones;
    if (tiz && tiz.power) {
      ['z0', 'z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7'].forEach(function (k) {
        aggPower[k] = (aggPower[k] || 0) + (Number(tiz.power[k]) || 0);
      });
    }
    if (tiz && tiz.hr) {
      ['z1', 'z2', 'z3', 'z4', 'z5'].forEach(function (k) {
        aggHr[k] = (aggHr[k] || 0) + (Number(tiz.hr[k]) || 0);
      });
    }
  }
  var mergedTiz = null;
  if (Object.keys(aggPower).length > 0 || Object.keys(aggHr).length > 0) {
    mergedTiz = { power: aggPower, hr: aggHr };
  } else if (logs[0].time_in_zones) {
    mergedTiz = logs[0].time_in_zones;
  }
  return {
    date: logs[0].date,
    distance_km: totalDist,
    duration_sec: totalSec,
    tss: totalTSS,
    if: null,
    kilojoules: totalKj,
    elevation_gain: sumElev > 0 ? sumElev : null,
    avg_speed_kmh: openRidingReviewAvgSpeedKmh(totalDist, totalSec),
    avg_cadence: cadDur > 0 ? sumCadSec / cadDur : null,
    avg_hr: totalSec > 0 ? sumHrSec / totalSec : null,
    max_hr: maxHr || null,
    avg_watts: totalSec > 0 ? sumApSec / totalSec : null,
    weighted_watts: totalSec > 0 ? sumNpSec / totalSec : null,
    max_watts: maxW || null,
    time_in_zones: mergedTiz,
    source: logs[0].source
  };
}

/** rides.hostPublicReviewSummary.summary → 후기 UI용 log 객체 */
function openRidingReviewLogFromStoredSummary(stored, rideDateYmd) {
  if (!stored || typeof stored !== 'object') return null;
  var sec = Number(stored.duration_sec != null ? stored.duration_sec : stored.time) || 0;
  var dist0 = stored.distance_km != null ? Number(stored.distance_km) : 0;
  var spdStored0 = stored.avg_speed_kmh != null ? Number(stored.avg_speed_kmh) : null;
  var spd0 = spdStored0 != null && spdStored0 > 0 ? spdStored0 : openRidingReviewAvgSpeedKmh(dist0, sec);
  return {
    date: stored.date != null ? stored.date : rideDateYmd,
    distance_km: stored.distance_km,
    duration_sec: sec,
    tss: stored.tss,
    if: stored.if,
    kilojoules: stored.kilojoules,
    elevation_gain: stored.elevation_gain != null ? Number(stored.elevation_gain) : null,
    avg_speed_kmh: spd0,
    avg_cadence: stored.avg_cadence,
    avg_hr: stored.avg_hr,
    max_hr: stored.max_hr,
    zone_ref_max_hr: stored.zone_ref_max_hr,
    zone_ref_year: stored.zone_ref_year,
    zone_ref_window: stored.zone_ref_window,
    avg_watts: stored.avg_watts,
    weighted_watts: stored.weighted_watts,
    max_watts: stored.max_watts,
    time_in_zones: stored.time_in_zones,
    source: stored.source != null ? stored.source : 'strava'
  };
}

function getOpenRidingJournalUserProfileForCharts() {
  var u = typeof window !== 'undefined' && window.currentUser ? window.currentUser : null;
  if (!u) {
    try {
      u = JSON.parse(localStorage.getItem('currentUser') || 'null');
    } catch (eU) {
      u = null;
    }
  }
  var uid = u && (u.id != null ? String(u.id) : u.uid != null ? String(u.uid) : '');
  return {
    id: uid,
    uid: uid,
    ftp: Number(u && u.ftp) || 200,
    max_hr: Number(u && (u.max_hr != null ? u.max_hr : u.maxHr)) || 190
  };
}

/** Firestore hostPublicReviewSummary.chartProfile → DailyTimeInZonesCharts용 */
function openRidingNormalizeChartProfileFromFirestore(cp) {
  if (!cp || typeof cp !== 'object') return null;
  var uid = String(cp.uid != null ? cp.uid : cp.id != null ? cp.id : '').trim();
  if (!uid) return null;
  return {
    id: uid,
    uid: uid,
    ftp: Number(cp.ftp) > 0 ? Number(cp.ftp) : 200,
    max_hr: Number(cp.max_hr) > 0 ? Number(cp.max_hr) : 190
  };
}

/**
 * Host-public review: zone charts use the host (review owner), not the viewer.
 * @param {object|null} log
 * @param {'self'|'host_public'|'host_fallback'|null} reviewMergedLogSource
 * @param {object|null} ride
 */
function openRidingResolveReviewChartUserProfile(log, reviewMergedLogSource, ride) {
  if (reviewMergedLogSource === 'host_public' || reviewMergedLogSource === 'host_fallback') {
    var h = ride && ride.hostPublicReviewSummary;
    var zoneRef = log && Number(log.zone_ref_max_hr) > 0 ? Number(log.zone_ref_max_hr) : 0;
    if (zoneRef <= 0 && h && h.summary && Number(h.summary.zone_ref_max_hr) > 0) {
      zoneRef = Number(h.summary.zone_ref_max_hr);
    }
    var cp = h && openRidingNormalizeChartProfileFromFirestore(h.chartProfile);
    if (zoneRef > 0) {
      if (cp) {
        return { id: cp.id, uid: cp.uid, ftp: cp.ftp, max_hr: zoneRef };
      }
      var hostUidZ = ride && ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
      if (hostUidZ) {
        return { id: hostUidZ, uid: hostUidZ, ftp: 200, max_hr: zoneRef };
      }
    }
    if (cp) return cp;
    var hostUid = ride && ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
    if (hostUid) {
      return {
        id: hostUid,
        uid: hostUid,
        ftp: 200,
        max_hr: log && Number(log.max_hr) > 0 ? Number(log.max_hr) : 190
      };
    }
  }
  return getOpenRidingJournalUserProfileForCharts();
}

/** 서울 기준 라이딩일 → M/D (요일) 예: 4/7 (화) */
function formatRideDateMdDowSeoul(ride) {
  var ts = ride && ride.date != null ? openRidingCoerceRideDateToDate(ride.date) : null;
  if (!ts) return '';
  try {
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Seoul',
      month: 'numeric',
      day: 'numeric'
    }).formatToParts(ts);
    var mo = '';
    var da = '';
    parts.forEach(function (p) {
      if (p.type === 'month') mo = p.value;
      if (p.type === 'day') da = p.value;
    });
    var w = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'narrow' }).format(ts);
    if (!mo || !da) return '';
    return mo + '/' + da + ' (' + w + ')';
  } catch (eFmt) {
    return '';
  }
}

/** YYYY-MM-DD(서울 정오) → M/D (요일) — 달력 선택일 제목 등 */
function formatMdDowFromYmdSeoul(ymd) {
  if (!ymd || String(ymd).trim().length < 8) return '';
  try {
    var ts = new Date(String(ymd).trim() + 'T12:00:00+09:00');
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Seoul',
      month: 'numeric',
      day: 'numeric'
    }).formatToParts(ts);
    var mo = '';
    var da = '';
    parts.forEach(function (p) {
      if (p.type === 'month') mo = p.value;
      if (p.type === 'day') da = p.value;
    });
    var w = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', weekday: 'narrow' }).format(ts);
    if (!mo || !da) return '';
    return mo + '/' + da + ' (' + w + ')';
  } catch (e0) {
    return '';
  }
}

/** 월간 목록: 일시 오름차순 정렬 */
/** 출발 시각 "9:00"·"09:00"·"14:00" → 비교용 "0900"·"1400" (없으면 맨 뒤) */
function openRidingDepartureSortKey(t) {
  var m = /(\d{1,2})\s*:\s*(\d{2})/.exec(String(t || ''));
  return m ? ('0' + m[1]).slice(-2) + m[2] : '9999';
}

/** 2026-11-03: 날짜(서울 기준) → 출발 시각 순 */
function sortOpenRidingListByDateTime(rides) {
  return rides.slice().sort(function (a, b) {
    var ya = getRideDateSeoulYmd(a) || '';
    var yb = getRideDateSeoulYmd(b) || '';
    if (ya !== yb) return ya < yb ? -1 : 1;
    var ka = openRidingDepartureSortKey(a && a.departureTime);
    var kb = openRidingDepartureSortKey(b && b.departureTime);
    if (ka !== kb) return ka < kb ? -1 : 1;
    return 0;
  });
}

/** 목록 행 날짜 "11/2"(서울 기준) */
function formatOpenRidingMdShort(ride) {
  var ymd = getRideDateSeoulYmd(ride);
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? Number(m[2]) + '/' + Number(m[3]) : '';
}

/**
 * 초대 목록 표시용 전화(동기만). auth / localStorage / window.currentUser
 * (prof.contactInfo 제외 — 참가 신청과 동일하게 오탐 방지)
 */
function getOpenRidingInvitePhoneSync(userId) {
  var uid = String(userId || '').trim();
  if (!uid) return '';
  var phone = '';
  var cuJoin =
    typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser
      ? window.authV9.currentUser
      : typeof window !== 'undefined' && window.auth && window.auth.currentUser
        ? window.auth.currentUser
        : null;
  if (cuJoin && String(cuJoin.uid) === uid && cuJoin.phoneNumber) {
    phone = String(cuJoin.phoneNumber).trim().slice(0, 80);
  }
  try {
    if (typeof window !== 'undefined') {
      var au2 = null;
      try {
        au2 = JSON.parse(localStorage.getItem('authUser') || 'null');
      } catch (eA2) {
        au2 = null;
      }
      if (au2 && String(au2.id != null ? au2.id : au2.uid != null ? au2.uid : '') === uid) {
        if (!phone) {
          phone = (
            String(au2.contact != null ? au2.contact : '').trim() ||
            String(au2.phone != null ? au2.phone : '').trim()
          ).slice(0, 80);
        }
      }
      if (
        !phone &&
        window.currentUser &&
        String(window.currentUser.id != null ? window.currentUser.id : window.currentUser.uid != null ? window.currentUser.uid : '') ===
          uid
      ) {
        var c2 = window.currentUser;
        phone = (
          String(c2.contact != null ? c2.contact : '').trim() || String(c2.phone != null ? c2.phone : '').trim()
        ).slice(0, 80);
      }
    }
  } catch (eLoc) {}
  return phone;
}

/** 한국(서울) 달력 기준으로 라이딩일이 오늘보다 이전인지 (당일·미래는 false) */
function isOpenRidingPastBySeoulDate(ride) {
  var rideYmd = getRideDateSeoulYmd(ride);
  if (!rideYmd) return false;
  return getTodaySeoulYmd() > rideYmd;
}

function parseOpenRidingDepartureHm(str) {
  var s = String(str || '').trim();
  var m = s.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return { h: 0, mi: 0 };
  var h = parseInt(m[1], 10);
  var mi = parseInt(m[2], 10);
  if (!Number.isFinite(h) || h < 0) h = 0;
  if (!Number.isFinite(mi) || mi < 0) mi = 0;
  h = Math.min(23, h);
  mi = Math.min(59, mi);
  return { h: h, mi: mi };
}

function getSeoulClockHourMinuteNow() {
  try {
    var parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Seoul',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    var h = 0;
    var mi = 0;
    parts.forEach(function (p) {
      if (p.type === 'hour') h = parseInt(p.value, 10) || 0;
      if (p.type === 'minute') mi = parseInt(p.value, 10) || 0;
    });
    return { h: h, mi: mi };
  } catch (e) {
    var d = new Date();
    return { h: d.getHours(), mi: d.getMinutes() };
  }
}

/** 거리 기반 예상 라이딩 소요(분): 그룹 라이딩 가정 + 여유 버퍼 */
function openRidingEstimatedRideDurationMinutes(ride) {
  var km = Number(ride != null ? ride.distance : 0) || 0;
  if (!(km > 0)) return 180;
  var rideMin = Math.ceil((km / 22) * 60);
  return Math.min(780, Math.max(45, rideMin + 30));
}

/**
 * [나의 라이딩] 주최 행 보라 배지: 연한 보라 = 당일 일정상 종료(출발+예상 소요 경과 등).
 * — 취소된 라이딩은 취소 아이콘만 사용
 */
function isHostedRideScheduleEndedForListIcon(ride) {
  if (!ride || String(ride.rideStatus || 'active') === 'cancelled') return false;
  var ry = getRideDateSeoulYmd(ride);
  if (!ry) return false;
  if (!openRidingYmdEqual(ry, getTodaySeoulYmd())) return false;
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.isOpenRidingScheduleEnded === 'function' && svc.isOpenRidingScheduleEnded(ride)) return true;
  var dep = parseOpenRidingDepartureHm(ride.departureTime);
  var depMin = dep.h * 60 + dep.mi;
  var now = getSeoulClockHourMinuteNow();
  var nowMin = now.h * 60 + now.mi;
  var dur = openRidingEstimatedRideDurationMinutes(ride);
  var endMin = depMin + dur;
  if (endMin < 24 * 60) return nowMin >= endMin;
  return nowMin >= depMin || nowMin < endMin - 24 * 60;
}


/**
 * Seoul calendar: ride YMD <= today YMD (today included). Host review for non-participants.
 */
function isOpenRidingRideDayOnOrBeforeTodaySeoul(ride) {
  var rideYmd = getRideDateSeoulYmd(ride);
  if (!rideYmd) return false;
  return rideYmd <= getTodaySeoulYmd();
}

/** Ride schedule date is today (Seoul) */
function openRidingIsRideScheduleDayTodaySeoul(ride) {
  var ry = getRideDateSeoulYmd(ride);
  return !!ry && openRidingYmdEqual(ry, getTodaySeoulYmd());
}


/** 서울 달력상 라이딩일이 지난 경우(다음날부터) 상세 연락처 마스킹 */
function shouldMaskOpenRidingContacts(ride) {
  return isOpenRidingPastBySeoulDate(ride);
}

/** 전화 등 연락처 표시용 마스킹 (숫자 위주, 이메일은 일부 가림) */
/** 참가자 명단: 끝 4자리 마스킹 (010-1234-****) */
function maskPhoneLastFourDisplay(raw) {
  var d = String(raw || '').replace(/\D/g, '');
  if (d.length >= 10) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-****';
  if (d.length >= 7) return d.slice(0, 3) + '-****-' + d.slice(-4);
  return '****';
}

function maskContactForDisplay(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  var digits = s.replace(/\D/g, '');
  if (digits.length >= 11) {
    return digits.slice(0, 3) + '-****-' + digits.slice(-4);
  }
  if (digits.length >= 10) {
    return digits.slice(0, 3) + '-****-' + digits.slice(-4);
  }
  if (digits.length >= 7) {
    return '***-' + digits.slice(-4);
  }
  if (digits.length >= 4) {
    return '****';
  }
  if (s.indexOf('@') >= 0) {
    var at = s.indexOf('@');
    var local = s.slice(0, at);
    var dom = s.slice(at + 1);
    var domParts = dom.split('.');
    var tld = domParts.length ? domParts[domParts.length - 1] : '';
    return (local.length ? local[0] : '*') + '***@***.' + (tld || '*');
  }
  return '***';
}

/** 연락처 행에서 전화번호 필드 추출 (iOS CNContact / Android ContentResolver 등 편차 흡수) */
function openRidingExtractPhoneFromContactRow(row) {
  if (!row || typeof row !== 'object') return '';
  var p =
    row.phone != null
      ? row.phone
      : row.phoneNumber != null
        ? row.phoneNumber
        : row.phone_number != null
          ? row.phone_number
          : row.tel != null
            ? row.tel
            : row.mobile != null
              ? row.mobile
              : row.number != null
                ? row.number
                : row.mobilePhone != null
                  ? row.mobilePhone
                  : '';
  if (!p && Array.isArray(row.phoneNumbers) && row.phoneNumbers.length) {
    var pn0 = row.phoneNumbers[0];
    p = typeof pn0 === 'string' ? pn0 : pn0 && (pn0.number != null ? pn0.number : pn0.value != null ? pn0.value : pn0.stringValue);
  }
  return String(p != null ? p : '').trim();
}

/** Firestore users / 로컬 프로필 — contact·contactInfo 우선 (앱 기본 필드) */
function openRidingPhoneFromUserProfileRow(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.contact != null && String(row.contact).trim()) return String(row.contact).trim();
  if (row.contactInfo != null && String(row.contactInfo).trim()) return String(row.contactInfo).trim();
  return openRidingExtractPhoneFromContactRow(row);
}

/** 연락처 행에서 표시 이름 */
function openRidingExtractNameFromContactRow(row) {
  if (!row || typeof row !== 'object') return '';
  var n =
    row.name != null
      ? row.name
      : row.displayName != null
        ? row.displayName
        : row.fullName != null
          ? row.fullName
          : '';
  if (!String(n).trim() && (row.givenName != null || row.familyName != null)) {
    n = [row.familyName, row.givenName].filter(Boolean).join(' ').trim();
  }
  return String(n != null ? n : '').trim();
}

/**
 * 네이티브 주소록에서 전달하는 data → { name, phone }[]
 * - JSON 문자열(JSON.parse)
 * - 단일 객체 또는 { contacts | items | selected }
 * - phoneNumbers[] (iOS)
 */
function parseNativeAddressBookData(data) {
  if (data == null) return [];
  if (typeof data === 'string') {
    var s = String(data).trim();
    if (!s) return [];
    try {
      data = JSON.parse(s);
    } catch (e0) {
      return [];
    }
  }
  var raw;
  if (Array.isArray(data)) {
    raw = data;
  } else if (data && typeof data === 'object') {
    raw = data.contacts || data.items || data.selected || data.results || data.data;
    if (!Array.isArray(raw)) {
      if (data.phone != null || data.phoneNumber != null || data.phoneNumbers || data.tel || data.mobile) {
        raw = [data];
      } else {
        raw = [];
      }
    }
  } else {
    raw = [];
  }
  var out = [];
  raw.forEach(function (row) {
    if (!row || typeof row !== 'object') return;
    var phoneRaw = openRidingExtractPhoneFromContactRow(row);
    var digits = String(phoneRaw).replace(/\D/g, '');
    if (digits.length < 8) return;
    var name = openRidingExtractNameFromContactRow(row) || '이름 없음';
    out.push({
      name: name,
      phone: phoneRaw
    });
  });
  return out;
}

/** 초대 목록 병합(setForm은 OpenRidingCreateForm의 setter) */
function openRidingMergeAddressBookIntoInvitePending(data, setForm) {
  var rows = parseNativeAddressBookData(data);
  if (rows.length === 0) return;
  setForm(function (f) {
    var _svc = getOpenRidingServiceFns();
    var norm =
      typeof _svc.normalizePhoneDigits === 'function'
        ? _svc.normalizePhoneDigits
        : function (s) {
            return String(s || '').replace(/\D/g, '');
          };
    var pending = (f.invitePending || []).slice();
    var keysSel = {};
    (f.inviteSelected || []).forEach(function (x) {
      keysSel[x.key] = true;
    });
    rows.forEach(function (row) {
      var key = norm(row.phone);
      if (!key || key.length < 8) return;
      if (keysSel[key]) return;
      if (pending.some(function (p) { return p.key === key; })) return;
      var displayPhone = row.phone;
      pending.push({ name: row.name, phone: displayPhone, key: key });
    });
    var n = {};
    for (var k in f) n[k] = f[k];
    n.invitePending = pending;
    return n;
  });
}

/** 클럽 멤버 → 라이딩 생성 폼「선택된 목록」행 (전화번호 있는 멤버만, 방장 본인 제외) */
function buildOpenRidingInviteSelectedFromGroupMembers(members, memberProfiles, excludeUserId) {
  var _svc = getOpenRidingServiceFns();
  var norm =
    typeof _svc.normalizePhoneDigits === 'function'
      ? _svc.normalizePhoneDigits
      : function (s) {
          return String(s || '').replace(/\D/g, '');
        };
  var out = [];
  var seen = {};
  var exUid = excludeUserId != null ? String(excludeUserId).trim() : '';
  (members || []).forEach(function (m) {
    var uid = String(m.userId || '').trim();
    if (!uid || uid === exUid) return;
    var prof = memberProfiles && memberProfiles[uid] ? memberProfiles[uid] : null;
    var phoneRaw = prof ? openRidingPhoneFromUserProfileRow(prof) : '';
    if (!phoneRaw && m.contact != null) phoneRaw = String(m.contact).trim();
    if (!phoneRaw && m.phone != null) phoneRaw = String(m.phone).trim();
    if (!phoneRaw && m.contactInfo != null) phoneRaw = String(m.contactInfo).trim();
    var key = norm(phoneRaw);
    if (!key || key.length < 8 || seen[key]) return;
    seen[key] = true;
    var name = prof ? openRidingFirestoreUserDisplayName(prof) : '';
    if (!name) name = m.displayName != null ? String(m.displayName).trim() : '';
    if (!name && key.length >= 4) name = '끝자리 ' + key.slice(-4);
    if (!name) name = '초대 대상';
    out.push({
      name: name,
      phone: phoneRaw,
      key: key,
      friendUid: uid
    });
  });
  return out;
}

/** 클럽 멤버 uid별 users 프로필 조회 후 선택 목록 행 구성 */
function loadOpenRidingInviteSelectedFromGroupMembersAsync(firestore, members, memberProfiles, excludeUserId) {
  var exUid = excludeUserId != null ? String(excludeUserId).trim() : '';
  var uids = [];
  (members || []).forEach(function (m) {
    var uid = String(m.userId || '').trim();
    if (!uid || uid === exUid) return;
    if (uids.indexOf(uid) < 0) uids.push(uid);
  });
  if (!uids.length) {
    return Promise.resolve([]);
  }
  var profiles = Object.assign({}, memberProfiles || {});
  var getFn =
    typeof window !== 'undefined' && typeof window.getUserByUid === 'function'
      ? window.getUserByUid
      : null;
  var needFetch = uids.filter(function (uid) {
    return !profiles[uid] || !openRidingPhoneFromUserProfileRow(profiles[uid]);
  });
  if (!getFn || !needFetch.length) {
    return Promise.resolve(buildOpenRidingInviteSelectedFromGroupMembers(members, profiles, excludeUserId));
  }
  return Promise.all(
    needFetch.map(function (uid) {
      return getFn(uid)
        .then(function (row) {
          return { uid: uid, row: row };
        })
        .catch(function () {
          return { uid: uid, row: null };
        });
    })
  ).then(function (pairs) {
    pairs.forEach(function (p) {
      if (p && p.row) profiles[p.uid] = p.row;
    });
    return buildOpenRidingInviteSelectedFromGroupMembers(members, profiles, excludeUserId);
  });
}

/**
 * Firebase Storage 다운로드 URL → 객체 경로 (예: open_riding_gpx/ride/file.gpx)
 * @param {string} url
 */
function firebaseStorageDownloadUrlToObjectPath(url) {
  var u = String(url || '').trim();
  var m = u.match(/\/v0\/b\/[^/]+\/o\/([^?#]+)/);
  if (!m || !m[1]) return null;
  try {
    return decodeURIComponent(m[1].replace(/\+/g, ' '));
  } catch (e1) {
    return null;
  }
}

/**
 * GPX 원격 URL → 텍스트 (Firebase Storage URL은 fetch CORS 회피를 위해 SDK ref + getBytes 사용)
 * 참고: firebase-storage.js v9.23 공개 export에 refFromURL 없음 → URL에서 경로 파싱 후 ref(storage, path).
 * @param {string} url
 * @param {import('firebase/storage').FirebaseStorage | null | undefined} storage
 * @param {() => boolean} isCancelled
 */
/** 로컬 File(GPX) → 텍스트, Promise 래핑 — 제출 시 기존 코스 라이브러리와 지오메트리 중복 비교용 */
function openRidingReadFileAsText(file) {
  return new Promise(function (resolve, reject) {
    if (!file) {
      reject(new Error('파일이 없습니다.'));
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      resolve(String(reader.result || ''));
    };
    reader.onerror = function () {
      reject(new Error('파일을 읽을 수 없습니다.'));
    };
    reader.readAsText(file, 'UTF-8');
  });
}

function loadGpxTextFromUrl(url, storage, isCancelled) {
  var u = String(url || '').trim();
  if (!u) return Promise.reject(new Error('URL 없음'));
  var looksFirebase =
    u.indexOf('firebasestorage.googleapis.com') !== -1 ||
    (u.indexOf('googleapis.com') !== -1 && u.indexOf('/v0/b/') !== -1);
  var st =
    storage ||
    (typeof window !== 'undefined' && window.firebaseStorageV9 ? window.firebaseStorageV9 : null);

  if (st && looksFirebase) {
    var objectPath = firebaseStorageDownloadUrlToObjectPath(u);
    if (!objectPath) {
      return Promise.reject(new Error('Storage 다운로드 URL 형식을 읽을 수 없습니다.'));
    }
    var ready =
      typeof window !== 'undefined' && window._firebaseStorageModReady
        ? window._firebaseStorageModReady
        : Promise.reject(new Error('Storage 모듈 선로드 대기열 없음'));

    return ready
      .then(function (mod) {
        if (isCancelled()) return '';
        var api = mod || (typeof window !== 'undefined' ? window.firebaseStorageModV9API : null);
        if (!api || typeof api.ref !== 'function' || typeof api.getBytes !== 'function') {
          throw new Error('Storage 모듈 API 없음 (ref/getBytes, index.html 선로드 확인)');
        }
        // Firestore에 저장된 전체 다운로드 URL(토큰 포함)이 있으면 ref(storage, url) 우선 — SDK가 권한 처리에 유리
        var r =
          u.indexOf('https://firebasestorage.googleapis.com') === 0
            ? api.ref(st, u)
            : api.ref(st, objectPath);
        return api.getBytes(r);
      })
      .then(function (bytes) {
        if (isCancelled()) return '';
        if (!bytes || !bytes.byteLength) return '';
        return new TextDecoder('utf-8').decode(bytes);
      })
      .catch(function (err) {
        var msg = (err && err.message) ? String(err.message) : 'GPX 다운로드 실패';
        var code = err && err.code ? String(err.code) : '';
        if (code) msg = code + ': ' + msg;
        msg +=
          ' · 브라우저에서 getBytes/fetch로 Storage를 읽으려면 GCS 버킷 CORS가 필요합니다. ' +
          '예: gsutil cors set docs/storage.cors.json gs://<Firebase Console Storage에 표시된 버킷명>';
        return Promise.reject(new Error(msg));
      });
  }

  return fetch(u, { mode: 'cors', credentials: 'omit', cache: 'no-store' }).then(function (res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.text();
  });
}

/** 모바일·터치·절약 모드: 타일·폴리라인 부하를 줄여 발열 완화 */
function openRidingPreferLowPowerMap() {
  try {
    if (typeof window === 'undefined') return false;
    var c = navigator.connection;
    if (c && c.saveData) return true;
    if (window.matchMedia) {
      if (window.matchMedia('(max-width: 900px)').matches) return true;
      if (window.matchMedia('(pointer: coarse)').matches) return true;
    }
  } catch (e) {}
  return false;
}

/** 지도 표시용 좌표만 순 번호로 축소(고도 그래프는 원본 유지) */
function openRidingDownsampleLatLngs(latlngs, maxPts) {
  if (!latlngs || latlngs.length <= maxPts) return latlngs;
  var n = latlngs.length;
  var step = Math.ceil(n / maxPts);
  var out = [];
  var i;
  for (i = 0; i < n; i += step) out.push(latlngs[i]);
  if (out[out.length - 1] !== latlngs[n - 1]) out.push(latlngs[n - 1]);
  return out;
}

/** GPX 지도: 스크롤 가능한 조상(페이지 본문 등) — veil 위 휠 시 전달 */
function openRidingFindScrollableAncestor(el) {
  var p = el;
  var i;
  for (i = 0; i < 32 && p; i++) {
    if (p === document.body || p === document.documentElement) {
      return document.scrollingElement || document.documentElement;
    }
    try {
      var st = window.getComputedStyle(p);
      var oy = st.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && p.scrollHeight > p.clientHeight + 1) return p;
    } catch (e0) {}
    p = p.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}

var OPEN_RIDING_GPX_VEIL_CLASS = 'open-riding-gpx-map-interact-veil';

/**
 * GPX 파일(선택) 클릭 시 뜨는 1차 팝업 — 코스 폴더(기존 파일탐색기) vs 즐겨찾기 코스(내 모임 재사용)
 */
/**
 * body로 포털 렌더 — open-riding 화면 루트에 스크롤/transform 컨테이너가 있어
 * position:fixed 자식이 뷰포트가 아니라 그 컨테이너 기준으로 갇히는 문제 회피
 * (하단 글래스 네비 OpenRidingGlassNavPortal과 동일한 이유·동일 패턴).
 */
function openRidingRenderModalPortal(el) {
  var rd = typeof ReactDOM !== 'undefined' ? ReactDOM : typeof window !== 'undefined' ? window.ReactDOM : undefined;
  if (typeof document !== 'undefined' && rd && typeof rd.createPortal === 'function') {
    return rd.createPortal(el, document.body);
  }
  return el;
}

function OpenRidingGpxSourcePickerModal(props) {
  var onClose = props.onClose || function () {};
  var onPickFolder = props.onPickFolder || function () {};
  var onPickFavorite = props.onPickFavorite || function () {};

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 z-[100100] flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-[calc(100%-32px)] sm:w-96 bg-white rounded-2xl p-4 space-y-2"
        onClick={function (e) { e.stopPropagation(); }}
      >
        <p className="text-sm font-semibold text-slate-800 m-0 mb-1">GPX 파일 선택</p>
        <button
          type="button"
          className="w-full flex items-center gap-3 border border-slate-200 rounded-xl px-4 py-3 text-left hover:bg-slate-50"
          onClick={onPickFolder}
        >
          <span className="text-2xl leading-none">📁</span>
          <span>
            <span className="block text-sm font-medium text-slate-800">코스 폴더에서 선택</span>
            <span className="block text-xs text-slate-500">내 기기에서 GPX 파일을 직접 선택합니다</span>
          </span>
        </button>
        <button
          type="button"
          className="w-full flex items-center gap-3 border border-slate-200 rounded-xl px-4 py-3 text-left hover:bg-slate-50"
          onClick={onPickFavorite}
        >
          <span className="text-2xl leading-none">⭐</span>
          <span>
            <span className="block text-sm font-medium text-slate-800">즐겨찾기 코스에서 선택</span>
            <span className="block text-xs text-slate-500">내가 만든 모임의 코스 GPX를 다시 사용합니다</span>
          </span>
        </button>
        <button
          type="button"
          className="w-full text-center text-sm text-slate-500 py-2"
          onClick={onClose}
        >
          취소
        </button>
      </div>
    </div>
  );
}

/**
 * 즐겨찾기 코스 리스트 팝업 — 내가 host로 만든 모임 중 GPX가 있는 것들을 gpxUrl 기준 중복 제외 후,
 * 라이딩 기록 상세 Summary 탭과 동일한 JournalCourseMapPreview로 각 코스를 지도 썸네일로 나열.
 * @param {{ uid: string, category: 'CYCLE'|'RUN', storage: any, onClose: Function, onSelect: (course: object)=>void }} props
 */
function OpenRidingFavoriteCourseModal(props) {
  var uid = props.uid;
  var category = props.category === 'RUN' ? 'RUN' : 'CYCLE';
  var storage = props.storage || null;
  var onClose = props.onClose || function () {};
  var onSelect = props.onSelect || function () {};

  var _st = useState({ status: 'loading', courses: [], err: '' });
  var state = _st[0];
  var setState = _st[1];

  useEffect(
    function () {
      var cancelled = false;
      var client = typeof window !== 'undefined' ? window.openRidingReadClient : null;
      if (!uid || !client || typeof client.fetchMyGpxCoursesRouted !== 'function') {
        setState({ status: 'err', courses: [], err: '즐겨찾기 코스를 불러올 수 없습니다.' });
        return undefined;
      }
      client
        .fetchMyGpxCoursesRouted(uid, category)
        .then(function (courses) {
          if (cancelled) return;
          setState({ status: 'ok', courses: Array.isArray(courses) ? courses : [], err: '' });
        })
        .catch(function (e) {
          if (cancelled) return;
          setState({
            status: 'err',
            courses: [],
            err: (e && e.message) ? String(e.message) : '즐겨찾기 코스를 불러올 수 없습니다.'
          });
        });
      return function () {
        cancelled = true;
      };
    },
    [uid, category]
  );

  var navClearance =
    'calc(16px + env(safe-area-inset-bottom, 0px) + var(--open-riding-glass-nav-inner-pad-y, 8px) * 2 + var(--open-riding-glass-nav-row-min, 47px) + 20px)';

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-x-0 top-0 z-[100100] flex items-end sm:items-center justify-center bg-black/40"
      style={{ bottom: navClearance }}
      onClick={onClose}
    >
      <div
        className="w-full sm:w-[440px] max-h-full bg-white rounded-t-2xl sm:rounded-2xl flex flex-col"
        onClick={function (e) { e.stopPropagation(); }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 shrink-0">
          <p className="text-sm font-semibold text-slate-800 m-0">즐겨찾기 코스</p>
          <button type="button" className="text-slate-400 text-xl leading-none px-1" onClick={onClose} aria-label="닫기">×</button>
        </div>
        <div className="overflow-y-auto px-4 py-3 space-y-3">
          {state.status === 'loading' ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10">
              <div className="stelvio-group-members-loading-spinner" />
              <p className="text-xs text-slate-500 m-0">코스 불러오는 중…</p>
            </div>
          ) : null}
          {state.status === 'err' ? (
            <p className="text-xs text-rose-600 text-center py-10 m-0">{state.err}</p>
          ) : null}
          {state.status === 'ok' && !state.courses.length ? (
            <p className="text-xs text-slate-500 text-center py-10 m-0">GPX가 등록된 내 모임이 아직 없습니다.</p>
          ) : null}
          {state.status === 'ok'
            ? state.courses.map(function (c) {
                return (
                  <OpenRidingFavoriteCourseCard
                    key={c.gpxUrl}
                    course={c}
                    storage={storage}
                    onSelect={function () { onSelect(c); }}
                  />
                );
              })
            : null}
        </div>
      </div>
    </div>
  );
}

/** 즐겨찾기 코스 카드 1건 — GPX 로드/파싱 후 지도 썸네일 + 코스 설명 + 선택 버튼 */
function OpenRidingFavoriteCourseCard(props) {
  var course = props.course || {};
  var storage = props.storage || null;
  var onSelect = props.onSelect || function () {};

  var _mst = useState({ status: 'loading', latlngs: null });
  var mapState = _mst[0];
  var setMapState = _mst[1];

  useEffect(
    function () {
      var cancelled = false;
      if (!course.gpxUrl) {
        setMapState({ status: 'err', latlngs: null });
        return undefined;
      }
      loadGpxTextFromUrl(course.gpxUrl, storage, function () { return cancelled; })
        .then(function (text) {
          if (cancelled) return;
          var mod = typeof window !== 'undefined' ? window.openRidingGpx : null;
          var parse = mod && typeof mod.parseGpxToTrack === 'function' ? mod.parseGpxToTrack : null;
          if (!parse) throw new Error('GPX 모듈(openRidingGpx)이 로드되지 않았습니다.');
          var track = parse(String(text || ''));
          if (cancelled) return;
          setMapState({
            status: 'ok',
            latlngs: track && track.latlngs && track.latlngs.length >= 2 ? track.latlngs : null
          });
        })
        .catch(function () {
          if (!cancelled) setMapState({ status: 'err', latlngs: null });
        });
      return function () {
        cancelled = true;
      };
    },
    [course.gpxUrl, storage]
  );

  var MapPreview = typeof window !== 'undefined' ? window.JournalCourseMapPreview : null;

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden">
      {mapState.status === 'loading' ? (
        <div className="flex items-center justify-center bg-slate-50" style={{ height: 140 }}>
          <div className="stelvio-group-members-loading-spinner" style={{ width: 28, height: 28, borderWidth: 3 }} />
        </div>
      ) : null}
      {mapState.status === 'ok' && mapState.latlngs && MapPreview ? (
        <MapPreview routeProfile={{ segments: [mapState.latlngs] }} mapHeight={140} dateKey={course.gpxUrl} />
      ) : null}
      {mapState.status === 'err' ? (
        <div className="flex items-center justify-center bg-slate-50 text-xs text-slate-400" style={{ height: 140 }}>
          지도를 불러올 수 없습니다
        </div>
      ) : null}
      <div className="p-3 space-y-2">
        <p className="text-sm font-semibold text-slate-800 m-0 truncate">
          {course.title || '(제목 없음)'}
          {course.distanceKm != null && isFinite(Number(course.distanceKm)) ? (
            <span className="font-normal text-slate-500"> · {Number(course.distanceKm).toFixed(1).replace(/\.0$/, '')}km</span>
          ) : null}
          {course.elevGainM != null && isFinite(Number(course.elevGainM)) ? (
            <span className="font-normal text-slate-500"> · ↑{Math.round(Number(course.elevGainM))}m</span>
          ) : null}
        </p>
        {course.course ? (
          <p className="text-xs text-slate-600 m-0 whitespace-pre-wrap">{course.course}</p>
        ) : null}
        <button
          type="button"
          className="w-full text-sm font-medium text-white bg-violet-600 hover:bg-violet-700 rounded-lg py-2"
          onClick={onSelect}
        >
          선택
        </button>
      </div>
    </div>
  );
}

/**
 * GPX URL 또는 로컬 File → Leaflet 지도 + Chart.js 고도표 (코스 설명 블록 하단용)
 * @param {{ gpxUrl?: string|null, file?: File|null, showEmptyMessage?: boolean, storage?: import('firebase/storage').FirebaseStorage | null }} props
 */
/** STELVIO Live(2026-12-09): 참석자 목록 '위치 ON' 스위치 — 모임 당일(서울)에만 켤 수 있고 켜면 1분마다 내 위치가 저장된다 */
function OpenRidingLivePosSwitch(props) {
  var rid = String(props.rideId || '');
  var _s = useState(0);
  var bump = _s[1];
  var _b = useState(false);
  var busy = _b[0];
  var setBusy = _b[1];
  useEffect(function () {
    var h = function () { bump(function (n) { return n + 1; }); };
    window.addEventListener('stelvio-live-share', h);
    return function () { window.removeEventListener('stelvio-live-share', h); };
  }, []);
  var api = typeof window !== 'undefined' ? window.StelvioLive : null;
  var isDay = !!props.ymd && props.ymd === getTodaySeoulYmd();
  var on = !!(api && api.isSharing(rid));
  function toggle() {
    if (!api) return;
    if (!isDay && !on) { window.alert('위치 공유는 모임 당일에만 켤 수 있어요.'); return; }
    if (on) { api.stopShare(true); return; }
    setBusy(true);
    api.startShare({ rideId: rid, ymd: props.ymd, name: props.name }).catch(function (e) {
      window.alert((e && e.message) || '위치를 켜지 못했어요.');
    }).then(function () { setBusy(false); });
  }
  return (
    <span className={'stl-pos' + (isDay || on ? '' : ' is-off')} title="켜면 1분마다 내 위치가 STELVIO Live 지도에 표시돼요(모임 당일만)">
      위치
      <button type="button" className={on ? 'is-on' : ''} role="switch" aria-checked={on} disabled={busy} onClick={toggle} aria-label="내 위치 공유"><i /></button>
    </span>
  );
}

function OpenRidingGpxCoursePanel(props) {
  var gpxUrl = props.gpxUrl != null ? String(props.gpxUrl) : '';
  var file = props.file || null;
  var storage = props.storage || null;
  var showEmpty =
    props.showEmptyMessage === undefined || props.showEmptyMessage === null ? true : !!props.showEmptyMessage;

  var mapRef = useRef(null);
  var chartRef = useRef(null);
  var mapInstRef = useRef(null);
  var chartInstRef = useRef(null);
  var mapPausedByVisibilityRef = useRef(false);
  /* 2026-12-10: 모임 상세 코스맵은 카카오맵(불러오기 실패 시에만 기존 OSM) — null=확인 중 */
  var kakaoMapRef = useRef(null);
  var _kk = useState(null);
  var kakaoOk = _kk[0];
  var setKakaoOk = _kk[1];
  useEffect(function () {
    var api = typeof window !== 'undefined' ? window.stelvioRouteApi : null;
    if (!api || typeof api.loadKakao !== 'function') { setKakaoOk(false); return; }
    var dead = false;
    api.loadKakao().then(function () { if (!dead) setKakaoOk(true); }).catch(function () { if (!dead) setKakaoOk(false); });
    return function () { dead = true; };
  }, []);

  var _st = useState({ status: 'idle', track: null, err: '' });
  var loadState = _st[0];
  var setLoadState = _st[1];
  var _mk = useState(0);
  var mapRemountKey = _mk[0];
  var setMapRemountKey = _mk[1];
  /** false = OFF(기본): 지도 고정 · 페이지 스크롤 우선 / true = ON: 이동·휠·터치 줌 허용 */
  var _mi = useState(false);
  var mapInteractOn = _mi[0];
  var setMapInteractOn = _mi[1];

  useEffect(
    function () {
      var cancelled = false;
      var hasFile = !!(file && file.name);
      var hasUrl = !!(gpxUrl && String(gpxUrl).trim());

      if (!hasFile && !hasUrl) {
        setLoadState({ status: 'empty', track: null, err: '' });
        return;
      }

      setLoadState({ status: 'loading', track: null, err: '' });

      function applyTrack(text) {
        var mod = typeof window !== 'undefined' ? window.openRidingGpx : null;
        var parse = mod && typeof mod.parseGpxToTrack === 'function' ? mod.parseGpxToTrack : null;
        if (!parse) throw new Error('GPX 모듈(openRidingGpx)이 로드되지 않았습니다.');
        return parse(String(text || ''));
      }

      if (hasFile) {
        var reader = new FileReader();
        reader.onload = function () {
          if (cancelled) return;
          try {
            var track = applyTrack(reader.result);
            setLoadState({ status: 'ok', track: track, err: '' });
          } catch (e) {
            setLoadState({ status: 'err', track: null, err: (e && e.message) ? String(e.message) : '파싱 실패' });
          }
        };
        reader.onerror = function () {
          if (!cancelled) setLoadState({ status: 'err', track: null, err: '파일을 읽을 수 없습니다.' });
        };
        reader.readAsText(file, 'UTF-8');
        return function () {
          cancelled = true;
        };
      }

      loadGpxTextFromUrl(String(gpxUrl).trim(), storage, function () {
        return cancelled;
      })
        .then(function (text) {
          if (cancelled) return;
          try {
            var track = applyTrack(text);
            setLoadState({ status: 'ok', track: track, err: '' });
          } catch (e2) {
            setLoadState({ status: 'err', track: null, err: (e2 && e2.message) ? String(e2.message) : '파싱 실패' });
          }
        })
        .catch(function (e3) {
          if (!cancelled) {
            setLoadState({
              status: 'err',
              track: null,
              err: (e3 && e3.message) ? String(e3.message) : 'GPX를 가져올 수 없습니다.'
            });
          }
        });
      return function () {
        cancelled = true;
      };
    },
    [gpxUrl, file, storage]
  );

  useEffect(
    function () {
      function onVis() {
        if (typeof document === 'undefined') return;
        if (document.visibilityState === 'hidden') {
          if (mapInstRef.current) {
            mapPausedByVisibilityRef.current = true;
            try {
              mapInstRef.current.remove();
            } catch (eH) {}
            mapInstRef.current = null;
          }
        } else if (
          mapPausedByVisibilityRef.current &&
          loadState.status === 'ok' &&
          loadState.track &&
          loadState.track.latlngs &&
          loadState.track.latlngs.length >= 2
        ) {
          mapPausedByVisibilityRef.current = false;
          setMapRemountKey(function (k) {
            return k + 1;
          });
        }
      }
      document.addEventListener('visibilitychange', onVis);
      return function () {
        document.removeEventListener('visibilitychange', onVis);
      };
    },
    [loadState.status, loadState.track]
  );

  useEffect(
    function () {
      if (loadState.status !== 'ok' || !loadState.track || !loadState.track.latlngs || loadState.track.latlngs.length < 2) {
        if (mapInstRef.current) {
          try {
            mapInstRef.current.remove();
          } catch (e0) {}
          mapInstRef.current = null;
        }
        return;
      }
      if (kakaoOk !== false) return;
      var L = typeof window !== 'undefined' ? window.L : null;
      if (!L || !mapRef.current) return;

      try {
        if (mapInstRef.current) {
          try {
            mapInstRef.current.remove();
          } catch (e1) {}
          mapInstRef.current = null;
        }
        var lowPower = openRidingPreferLowPowerMap();
        var tileCap = lowPower ? 16 : 19;
        var latlngsDraw = openRidingDownsampleLatLngs(loadState.track.latlngs, lowPower ? 420 : 1100);

        var map = L.map(mapRef.current, {
          zoomControl: true,
          attributionControl: true,
          fadeAnimation: false,
          zoomAnimation: false,
          trackResize: false,
          inertia: !lowPower,
          maxZoom: tileCap
        });
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: tileCap,
          maxNativeZoom: 19,
          updateWhenIdle: true,
          updateWhenZooming: false,
          keepBuffer: lowPower ? 0 : 1,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(map);
        var poly = L.polyline(latlngsDraw, {
          color: '#7c3aed',
          weight: 4,
          opacity: 0.92,
          smoothFactor: lowPower ? 2 : 1
        }).addTo(map);
        map.fitBounds(poly.getBounds(), { padding: [18, 18], maxZoom: tileCap });
        mapInstRef.current = map;
        var t0 = setTimeout(function () {
          try {
            map.invalidateSize();
          } catch (e2) {}
        }, 240);
        return function () {
          clearTimeout(t0);
          try {
            if (mapInstRef.current) {
              mapInstRef.current.remove();
              mapInstRef.current = null;
            }
          } catch (e3) {}
        };
      } catch (e4) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[OpenRiding GPX] map', e4);
      }
    },
    [loadState.status, loadState.track, mapRemountKey, kakaoOk]
  );

  /* 카카오맵 코스: 보라 코스선 + 출발·도착 점. OFF 에서는 지도 이동·확대를 막아 페이지 스크롤이 우선 */
  useEffect(
    function () {
      if (kakaoOk !== true || loadState.status !== 'ok' || !loadState.track || !loadState.track.latlngs || loadState.track.latlngs.length < 2 || !mapRef.current) return;
      var K = window.kakao && window.kakao.maps;
      if (!K) return;
      var el = mapRef.current, map;
      try {
        var pts = openRidingDownsampleLatLngs(loadState.track.latlngs, 900);
        var path = pts.map(function (q) { return new K.LatLng(q[0], q[1]); });
        map = new K.Map(el, { center: path[0], level: 7, draggable: false, scrollwheel: false });
        map.setZoomable(false);
        new K.Polyline({ map: map, path: path, strokeWeight: 8, strokeColor: '#ffffff', strokeOpacity: 0.95, zIndex: 1 });
        new K.Polyline({ map: map, path: path, strokeWeight: 4, strokeColor: '#7c3aed', strokeOpacity: 0.95, zIndex: 2 });
        var dot = function (pos, color) {
          var d = document.createElement('i');
          d.style.cssText = 'display:block;width:14px;height:14px;border-radius:50%;background:' + color + ';border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.4)';
          new K.CustomOverlay({ map: map, position: pos, content: d, zIndex: 3 });
        };
        dot(path[0], '#16181d'); dot(path[path.length - 1], '#ff4b2b');
        var fit = function () {
          try {
            map.relayout();
            var b = new K.LatLngBounds();
            path.forEach(function (x) { b.extend(x); });
            map.setBounds(b, 24, 24, 24, 24);
          } catch (e) {}
        };
        fit();
        var t1 = setTimeout(fit, 260);
        kakaoMapRef.current = { map: map, K: K, ctl: null };
        return function () {
          clearTimeout(t1);
          kakaoMapRef.current = null;
          try { el.innerHTML = ''; } catch (e2) {}
        };
      } catch (e3) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[OpenRiding GPX] kakao', e3);
      }
    },
    [kakaoOk, loadState.status, loadState.track, mapRemountKey]
  );
  useEffect(
    function () {
      var k = kakaoMapRef.current;
      if (!k) return;
      try {
        k.map.setDraggable(!!mapInteractOn);
        k.map.setZoomable(!!mapInteractOn);
        if (mapInteractOn && !k.ctl) { k.ctl = new k.K.ZoomControl(); k.map.addControl(k.ctl, k.K.ControlPosition.RIGHT); }
        else if (!mapInteractOn && k.ctl) { k.map.removeControl(k.ctl); k.ctl = null; }
      } catch (e) {}
    },
    [mapInteractOn, kakaoOk, loadState.status, loadState.track, mapRemountKey]
  );

  /**
   * OFF: Leaflet 핸들러는 건드리지 않고 투명 veil로 이벤트 차단(타일 유지).
   * z-index 2000 > 타일·벡터·Leaflet +/-(~1000) → OFF에서 지도 클릭·드래그·휠·핀치·줌 버튼 모두 차단.
   * ON/OFF 토글은 leaflet 밖 형제 노드(z-index 1000)라 계속 클릭 가능.
   */
  useEffect(
    function () {
      var map = mapInstRef.current;
      var container = map && map.getContainer ? map.getContainer() : null;
      if (!container) return undefined;

      function removeAllVeils() {
        var found = container.querySelectorAll('.' + OPEN_RIDING_GPX_VEIL_CLASS);
        var fi;
        for (fi = 0; fi < found.length; fi++) {
          try {
            found[fi].remove();
          } catch (er) {}
        }
      }

      removeAllVeils();

      if (!mapInteractOn) {
        var veil = document.createElement('div');
        veil.className = OPEN_RIDING_GPX_VEIL_CLASS;
        veil.setAttribute('aria-hidden', 'true');
        veil.style.cssText =
          'position:absolute;left:0;top:0;right:0;bottom:0;z-index:2000;' +
          'touch-action:none;cursor:default;background:transparent;pointer-events:auto;';
        var scrollEl = openRidingFindScrollableAncestor(container);

        function stopBubble(ev) {
          ev.stopPropagation();
        }

        var blockTypes = ['pointerdown', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu', 'mousedown', 'mouseup'];
        var bi;
        for (bi = 0; bi < blockTypes.length; bi++) {
          veil.addEventListener(blockTypes[bi], stopBubble, true);
        }

        var onWheel = function (ev) {
          ev.stopPropagation();
          if (scrollEl) scrollEl.scrollTop += ev.deltaY;
        };
        veil.addEventListener('wheel', onWheel, { passive: true });

        var lastTouchY = null;
        function onTouchStart(ev) {
          stopBubble(ev);
          if (ev.touches.length === 1) lastTouchY = ev.touches[0].clientY;
          else lastTouchY = null;
        }
        function onTouchMove(ev) {
          stopBubble(ev);
          if (ev.touches.length >= 2) {
            try {
              ev.preventDefault();
            } catch (ep) {}
            return;
          }
          if (!scrollEl || ev.touches.length !== 1 || lastTouchY == null) return;
          var y = ev.touches[0].clientY;
          var dy = lastTouchY - y;
          lastTouchY = y;
          scrollEl.scrollTop += dy;
        }
        function onTouchEnd(ev) {
          stopBubble(ev);
          if (!ev.touches || ev.touches.length === 0) lastTouchY = null;
          else if (ev.touches.length === 1) lastTouchY = ev.touches[0].clientY;
        }
        veil.addEventListener('touchstart', onTouchStart, { passive: false, capture: true });
        veil.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
        veil.addEventListener('touchend', onTouchEnd, { passive: false, capture: true });
        veil.addEventListener('touchcancel', onTouchEnd, { passive: false, capture: true });

        function onGestureBlock(ev) {
          try {
            ev.preventDefault();
          } catch (eg) {}
        }
        if (typeof veil.addEventListener === 'function') {
          try {
            veil.addEventListener('gesturestart', onGestureBlock, { passive: false });
            veil.addEventListener('gesturechange', onGestureBlock, { passive: false });
            veil.addEventListener('gestureend', onGestureBlock, { passive: false });
          } catch (eg2) {}
        }

        container.appendChild(veil);
        return function () {
          var bj;
          for (bj = 0; bj < blockTypes.length; bj++) {
            try {
              veil.removeEventListener(blockTypes[bj], stopBubble, true);
            } catch (e1) {}
          }
          try {
            veil.removeEventListener('wheel', onWheel);
          } catch (ew) {}
          try {
            veil.removeEventListener('touchstart', onTouchStart, true);
            veil.removeEventListener('touchmove', onTouchMove, true);
            veil.removeEventListener('touchend', onTouchEnd, true);
            veil.removeEventListener('touchcancel', onTouchEnd, true);
            veil.removeEventListener('gesturestart', onGestureBlock);
            veil.removeEventListener('gesturechange', onGestureBlock);
            veil.removeEventListener('gestureend', onGestureBlock);
          } catch (et) {}
          removeAllVeils();
        };
      }

      return function () {
        removeAllVeils();
      };
    },
    [mapInteractOn, loadState.status, loadState.track, mapRemountKey]
  );

  useEffect(
    function () {
      var Chart = typeof window !== 'undefined' ? window.Chart : null;
      if (chartInstRef.current) {
        try {
          chartInstRef.current.destroy();
        } catch (e0) {}
        chartInstRef.current = null;
      }
      if (loadState.status !== 'ok' || !loadState.track || !Chart || !chartRef.current) return;
      var tr = loadState.track;
      if (!tr.distancesKm || !tr.elevs || tr.distancesKm.length < 2) return;

      try {
        var pts = [];
        var iPt;
        var nKm = tr.distancesKm.length;
        for (iPt = 0; iPt < nKm; iPt++) {
          pts.push({ x: Number(tr.distancesKm[iPt]), y: Number(tr.elevs[iPt]) });
        }
        var xMax = pts[pts.length - 1] && pts[pts.length - 1].x != null ? Number(pts[pts.length - 1].x) : 0;

        var lowPowerCh = openRidingPreferLowPowerMap();
        var decimateChart = lowPowerCh || pts.length > 700;
        var chartPlugins = { legend: { display: false } };
        if (decimateChart) {
          chartPlugins.decimation = {
            enabled: true,
            algorithm: 'lttb',
            samples: lowPowerCh ? 320 : 480
          };
        }

        var ctx = chartRef.current.getContext('2d');
        chartInstRef.current = new Chart(ctx, {
          type: 'line',
          data: {
            datasets: [
              {
                label: '고도',
                data: pts,
                borderColor: '#7c3aed',
                backgroundColor: 'rgba(124, 58, 237, 0.22)',
                fill: true,
                tension: lowPowerCh ? 0.2 : 0.25,
                pointRadius: 0,
                borderWidth: 2
              }
            ]
          },
          options: {
            parsing: false,
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            layout: {
              padding: { right: 18, left: 2, top: 4, bottom: 2 }
            },
            interaction: { mode: 'nearest', axis: 'x', intersect: false },
            scales: {
              x: {
                type: 'linear',
                display: true,
                min: 0,
                max: xMax,
                title: { display: true, text: '누적 거리 (km)', font: { size: 11 } },
                grid: { display: false },
                afterBuildTicks: function (scale) {
                  var ticks = scale.ticks;
                  if (!ticks || !ticks.length || xMax <= 0) return;
                  var last = ticks[ticks.length - 1];
                  var lastV = last && last.value != null ? Number(last.value) : NaN;
                  if (!Number.isFinite(lastV) || Math.abs(lastV - xMax) > Math.max(1e-6, xMax * 1e-5)) {
                    ticks.push({ value: xMax });
                  }
                },
                ticks: {
                  maxTicksLimit: 7,
                  font: { size: 10 },
                  callback: function (value) {
                    return String(Math.round(Number(value)));
                  }
                }
              },
              y: {
                display: true,
                title: { display: false },
                grid: { color: 'rgba(0,0,0,0.06)' },
                ticks: {
                  font: { size: 10 },
                  callback: function (val) {
                    var n = Math.round(Number(val));
                    return n === 0 ? '0m' : String(n);
                  }
                }
              }
            },
            plugins: chartPlugins
          }
        });
      } catch (e1) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[OpenRiding GPX] chart', e1);
      }
      return function () {
        if (chartInstRef.current) {
          try {
            chartInstRef.current.destroy();
          } catch (e2) {}
          chartInstRef.current = null;
        }
      };
    },
    [loadState.status, loadState.track]
  );

  if (loadState.status === 'empty' || loadState.status === 'idle') {
    if (!showEmpty) return null;
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/90 px-3 py-6 text-center open-riding-gpx-empty-hint space-y-1.5">
        <p className="m-0">등록된 코스가 없습니다.</p>
        <p className="m-0">GPX파일을 업로드하면 지도와 고도표가 표시됩니다.</p>
      </div>
    );
  }
  if (loadState.status === 'loading') {
    return <div className="text-sm text-slate-500 py-4 text-center">코스 불러오는 중…</div>;
  }
  if (loadState.status === 'err') {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-3 text-sm text-amber-900 leading-snug">
        코스를 표시할 수 없습니다. {loadState.err}
      </div>
    );
  }
  return (
    <div className="open-riding-gpx-panel w-full max-w-full space-y-3">
      <div
        className="relative w-full rounded-xl overflow-hidden border border-violet-200/80 bg-slate-100 shadow-sm open-riding-gpx-map-wrap"
        style={{ height: 'clamp(220px, 42vh, 300px)', width: '100%' }}
      >
        {/*
          z-index:0 wrapper → 독립 stacking context 생성.
          veil(z-2000)은 이 wrapper 안에 갇혀, 외부 toggle(z-10)이 항상 위에 위치.
        */}
        <div style={{ position: 'absolute', inset: 0, zIndex: 0 }}>
          <div ref={mapRef} className="open-riding-gpx-map-inner w-full h-full" style={{ height: '100%', minHeight: '220px' }} />
        </div>
        {props.overlayTopRight ? (
          <div className="absolute" style={{ top: '10px', right: '10px', zIndex: 12 }}>{props.overlayTopRight}</div>
        ) : null}
        {/* toggle: 외부 stacking context z-10 → Leaflet wrapper(z-0) 전체보다 위 */}
        <div
          className="absolute pointer-events-none flex flex-col gap-1 open-riding-gpx-map-interact-toggle-wrap"
          style={{ top: '4.75rem', left: '10px', zIndex: 10 }}
        >
          <div
            className="pointer-events-auto flex rounded-md border border-slate-300/90 bg-white shadow-md overflow-hidden text-[11px] font-bold select-none"
            role="group"
            aria-label="지도 확대·이동 허용"
          >
            <button
              type="button"
              aria-pressed={!mapInteractOn}
              className={
                'px-2.5 py-1 min-w-[2.25rem] transition ' +
                (!mapInteractOn ? 'bg-violet-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50')
              }
              onClick={function () {
                setMapInteractOn(false);
              }}
            >
              OFF
            </button>
            <button
              type="button"
              aria-pressed={mapInteractOn}
              className={
                'px-2.5 py-1 min-w-[2.25rem] border-l border-slate-200 transition ' +
                (mapInteractOn ? 'bg-violet-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50')
              }
              onClick={function () {
                setMapInteractOn(true);
              }}
            >
              ON
            </button>
          </div>
        </div>
      </div>
      <div
        className="w-full rounded-xl border border-violet-200/80 bg-white p-2 shadow-sm open-riding-gpx-chart-wrap"
        style={{ height: 'clamp(150px, 28vh, 200px)', width: '100%' }}
      >
        <canvas ref={chartRef} className="block w-full h-full max-w-full" />
      </div>
    </div>
  );
}

function openRidingDeliverAddressBookPayload(data) {
  var handlers = [
    typeof window !== 'undefined' ? window.onOpenRidingAddressBookSelected : null,
    typeof window !== 'undefined' ? window.onAddressBookSelected : null,
    typeof window !== 'undefined' ? window.stelvioAddressBookPicked : null
  ];
  for (var i = 0; i < handlers.length; i++) {
    if (typeof handlers[i] !== 'function') continue;
    try {
      handlers[i](data);
      return true;
    } catch (eH) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[오픈라이딩] 주소록 콜백 실패:', eH);
      }
    }
  }
  return false;
}

/** Android @JavascriptInterface — typeof function이 아닌 JSObject도 호출 */
function openRidingTryInvokeNativeMethod(host, methodName) {
  if (!host || !(methodName in host) || host[methodName] == null) return false;
  try {
    var m = host[methodName];
    if (typeof m === 'function') {
      m.call(host);
    } else {
      host[methodName]();
    }
    return true;
  } catch (eInvoke) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[오픈라이딩] ' + methodName + ' 호출 실패:', eInvoke);
    }
    return false;
  }
}

/**
 * Stelvio 앱 WebView 주소록 — Universal Master Key (Sync Only, User Activation Call Stack)
 */
function openRidingBridgeOpenAddressBook() {
  try {
    var and = window.AndroidBridge || window.Android;
    if (and && and.openAddressBook) {
      and.openAddressBook();
      return;
    }
  } catch (e) {}

  if (window.webkit && window.webkit.messageHandlers) {
    var h = window.webkit.messageHandlers;
    if (h.openAddressBook) {
      try { h.openAddressBook.postMessage('STELVIO_COMMAND:OPEN_ADDRESS_BOOK'); } catch (e) {}
      try { h.openAddressBook.postMessage({ type: 'OPEN_ADDRESS_BOOK' }); } catch (e) {}
    }
    if (h.Stelvio) {
      try { h.Stelvio.postMessage('STELVIO_COMMAND:OPEN_ADDRESS_BOOK'); } catch (e) {}
    }
    if (h.message) {
      try { h.message.postMessage('STELVIO_COMMAND:OPEN_ADDRESS_BOOK'); } catch (e) {}
    }
  }

  try {
    window.location.href = 'stelvio://openAddressBook';
  } catch (e) {}
}

if (typeof window !== 'undefined') {
  window.openRidingBridgeOpenAddressBook = openRidingBridgeOpenAddressBook;
}

function daysInGregorianMonth(year, month1) {
  return new Date(year, month1, 0).getDate();
}

function seoulFirstDayOfWeekSun0(year, month1) {
  var iso = year + '-' + pad2(month1) + '-01T12:00:00+09:00';
  var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', weekday: 'short' }).formatToParts(new Date(iso));
  var w = '';
  for (var i = 0; i < parts.length; i++) {
    if (parts[i].type === 'weekday') w = parts[i].value;
  }
  var map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return map[w] !== undefined ? map[w] : 0;
}

function formatKoreanDateLabelFromYmd(ymd) {
  if (!ymd || String(ymd).length < 8) return '';
  try {
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'short'
    }).format(new Date(String(ymd).trim() + 'T12:00:00+09:00'));
  } catch (e) {
    return ymd;
  }
}

/**
 * 아래 함수들은 원래 OpenRidingCalendarMain 내부 클로저였다 — 클럽/크루 상세 화면의 모임
 * 캘린더(OpenRidingGroupCalendarSection)에도 "라이딩 모임 화면과 동일한" 날짜 선택 목록·
 * 참석 가능/내가 주최/구경하기/참석 확정 배지 표시를 그대로 쓰기 위해 모듈 레벨로 뽑아내고
 * userId 등 필요한 값을 인자로 받게 했다(2026-08). OpenRidingCalendarMain 쪽은 기존 로컬
 * 함수 이름을 그대로 둔 채 내부에서 이 함수들을 호출하도록만 바꿔 동작은 완전히 동일하다.
 */
function openRidingMetaSep() {
  return (
    <span
      className="open-riding-list-meta-sep inline-flex shrink-0 items-center justify-center text-slate-400 px-1.5 text-[11px] leading-none select-none"
      aria-hidden
    >
      ·
    </span>
  );
}

function openRidingIdsFromFirestoreListFieldShared(v) {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.keys(v);
  return [];
}

function openRidingSpectatorBadgeGradeOk() {
  if (typeof window === 'undefined') return true;
  if (typeof window.getLoginUserGrade !== 'function') return true;
  var g = window.getLoginUserGrade();
  if (g == null || g === '') return true;
  var s = String(g).trim();
  var n = Number(s);
  return s === '1' || s === '2' || s === '3' || n === 1 || n === 2 || n === 3;
}

function openRidingIsParticipantConfirmedShared(r, userId) {
  var uid = String(userId || '');
  if (!uid) return false;
  if (String(r.rideStatus || 'active') === 'cancelled') return false;
  var parts = openRidingIdsFromFirestoreListFieldShared(r.participants);
  return parts.some(function (p) {
    return String(p) === uid;
  });
}

function openRidingIsWaitlistedShared(r, userId) {
  var uid = String(userId || '');
  if (!uid) return false;
  if (String(r.rideStatus || 'active') === 'cancelled') return false;
  var waits = openRidingIdsFromFirestoreListFieldShared(r.waitlist);
  return waits.some(function (w) {
    return String(w) === uid;
  });
}

/** 날짜 선택 패널: 참석 신청 가능(공개·초대·입장 비번) — 등급과 무관 */
function openRidingCanApplyDayListShared(ride, userId, inviteCheckPhone) {
  if (!ride || String(ride.rideStatus || 'active') === 'cancelled') return false;
  var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  if (typeof svc.isOpenRidingScheduleEnded === 'function' && svc.isOpenRidingScheduleEnded(ride)) return false;
  if (!userId) return false;
  if (openRidingIsParticipantConfirmedShared(ride, userId)) return false;
  if (openRidingIsWaitlistedShared(ride, userId)) return false;
  if (!ride.isPrivate) return true;
  var phone = String(inviteCheckPhone || '').trim();
  if (phone && typeof svc.isUserPhoneInvitedToRide === 'function' && svc.isUserPhoneInvitedToRide(phone, ride.invitedList)) {
    return true;
  }
  var pwd = String(ride.rideJoinPassword != null ? ride.rideJoinPassword : '')
    .replace(/\D/g, '')
    .slice(0, 4);
  return pwd.length === 4;
}

/** 라이딩 모임 > 날짜 선택 목록 전용 — 아이콘만 (취소·참석확정·참석가능·구경) */
function openRidingRenderSelectedDayListPanelTitleIconsShared(ride, userId, inviteCheckPhone) {
  var isCancelled = String(ride.rideStatus || 'active') === 'cancelled';
  var isPast = isOpenRidingPastBySeoulDate(ride);
  var fade = isPast ? ' opacity-45' : '';
  var fadeLock = isPast ? ' opacity-45' : '';
  var chkSvg = (
    <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 6L5 8.5L9.5 3.5" />
    </svg>
  );
  if (isCancelled) {
    return (
      <span
        className={
          'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-red-600 text-white shadow-sm ring-1 ring-red-900/30' +
          fade
        }
        title="취소된 라이딩"
        aria-label="취소된 라이딩"
      >
        <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
          <path d="M3 3l6 6M9 3L3 9" />
        </svg>
      </span>
    );
  }
  var stIcon;
  if (openRidingIsParticipantConfirmedShared(ride, userId)) {
    stIcon = (
      <span
        className={
          'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-green-800 text-white shadow-sm ring-1 ring-green-900/40' +
          fade
        }
        title="참석 확정"
        aria-label="참석 확정"
      >
        {chkSvg}
      </span>
    );
  } else if (openRidingIsWaitlistedShared(ride, userId)) {
    stIcon = (
      <span
        className={
          'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-red-600 text-white shadow-sm ring-1 ring-red-700/30' +
          fade
        }
        title="대기열 신청"
        aria-label="대기열 신청"
      >
        {chkSvg}
      </span>
    );
  } else if (openRidingCanApplyDayListShared(ride, userId, inviteCheckPhone)) {
    stIcon = (
      <span
        className={
          'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-orange-500 text-white shadow-sm ring-1 ring-orange-600/30' +
          fade
        }
        title="참석 가능"
        aria-label="참석 가능"
      >
        {chkSvg}
      </span>
    );
  } else {
    stIcon = (
      <span
        className={
          'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-slate-300/90 text-slate-700 shadow-sm ring-1 ring-slate-400/35' +
          fade
        }
        title="구경 하기"
        aria-label="구경 하기"
      >
        {chkSvg}
      </span>
    );
  }
  return (
    <>
      {ride.isPrivate ? (
        <img
          src="assets/img/lock.png"
          alt=""
          className={'w-4 h-4 shrink-0 object-contain' + fadeLock}
          width={16}
          height={16}
          decoding="async"
        />
      ) : null}
      {stIcon}
    </>
  );
}

function openRidingRideParticipantRatioShared(r) {
  var p = Array.isArray(r.participants) ? r.participants.length : 0;
  var max = Math.max(1, Number(r.maxParticipants) || 10);
  return p + '/' + max;
}

function openRidingRideDistanceKmShared(r) {
  var n = Number(r.distance);
  if (isNaN(n) || n <= 0) return '-';
  return n + 'km';
}

/**
 * 날짜 선택 목록의 모임 한 행 — 라이딩 모임 화면과 완전히 동일한 마크업.
 * ctx: { userId, onSelectRide, inviteCheckPhone }
 */
/** 개인세션 상세 START → 세션 워크아웃을 훈련 준비 화면에 올리고, 몸상태(RPE) 선택 모달 → 훈련 준비 화면 */
async function openRidingStartPersonalSession(workout) {
  if (typeof window === 'undefined' || !workout) return;
  try {
    if (typeof window.selectWorkoutForTrainingReady === 'function') await window.selectWorkoutForTrainingReady(workout, { skipToast: true });
    else window.currentWorkout = workout;
  } catch (e) {
    window.showToast && window.showToast('워크아웃을 불러올 수 없습니다.');
    return;
  }
  if (typeof window.showRPEModalForSoloTraining === 'function') window.showRPEModalForSoloTraining();
  else if (typeof window.showScreen === 'function') window.showScreen('trainingReadyScreen');
}
function openRidingRenderMonthRideListRowShared(r, extra, ctx) {
  var ex = extra || {};
  var userId = ctx.userId || '';
  var onSelectRide = ctx.onSelectRide || function () {};
  var inviteCheckPhone = ctx.inviteCheckPhone || '';
  var groupPhotoByGroupId = ctx.groupPhotoByGroupId || {};
  var groupBadgeUrl = r.groupId ? groupPhotoByGroupId[String(r.groupId).trim()] || '' : '';
  var isCancelled = String(r.rideStatus || 'active') === 'cancelled';
  var isMine = !!(userId && String(r.hostUserId || '') === String(userId));
  var isCompactHostListRow = !!(ex.hostedListSection || (ex.myRidesUnifiedList && ex.myRideKind === 'host'));
  var titleRowClass = 'font-medium text-sm flex items-center gap-1.5 min-w-0 ';
  var hostedCancelledMine = !!(isCompactHostListRow && isMine && isCancelled);
  if (isCancelled) {
    titleRowClass += hostedCancelledMine
      ? 'text-slate-600'
      : isMine
        ? 'open-riding-list-title-cancelled-mine'
        : 'open-riding-list-title-cancelled';
  } else if (isMine && isCompactHostListRow) {
    titleRowClass += 'text-black';
  } else if (isMine) {
    titleRowClass += 'open-riding-list-title-mine';
  } else if (r.isPrivate) {
    titleRowClass += 'open-riding-list-title-private-black';
  } else {
    titleRowClass += 'text-slate-800';
  }
  var isSelectedDayListPanel = !!ex.selectedDayListPanel;
  var isPastDayListFade = isSelectedDayListPanel && isOpenRidingPastBySeoulDate(r);
  if (isPastDayListFade) {
    titleRowClass += ' opacity-[0.72]';
  }
  var rideYmd = getRideDateSeoulYmd(r);
  var useInviteHostedRow = !!(ex.compactInviteOrHostedList || ex.myRidesUnifiedList);
  // 2026-11-03: 나의 라이딩·러닝 목록 — 날짜를 출발 시각 왼쪽에 "11/2 14:00"
  var rideMdShort = ex.showRideDate ? formatOpenRidingMdShort(r) : '';
  var dateLabel = '';
  if (ex.showRideDate) {
    dateLabel = useInviteHostedRow ? formatRideDateMdDowSeoul(r) : rideYmd && formatKoreanDateLabelFromYmd(rideYmd);
  }
  var regionFull = r.region != null && String(r.region).trim() ? String(r.region).trim() : '';
  var regionShort = formatOpenRidingRegionShort(regionFull);
  var placeLabel = regionShort;
  var regionTitleAttr = regionFull ? regionFull : undefined;
  var showParticipantConfirmedIcon = false;
  var attendeeCheckTitle = '참석 확정';
  var attendeeCheckAria = '참석 확정';
  var showMyRidePurpleHost = false;
  var myRidePurpleMuted = false;
  var showMyRideInvitedGreen = false;
  var showMyRideRed = false;
  if (ex.myRidesUnifiedList && ex.myRideKind && !isCancelled) {
    if (ex.myRideKind === 'host') {
      showMyRidePurpleHost = true;
      myRidePurpleMuted = isHostedRideScheduleEndedForListIcon(r);
    } else if (ex.myRideKind === 'invited') {
      if (openRidingIsParticipantConfirmedShared(r, userId)) {
        showMyRideRed = true;
      } else {
        showMyRideInvitedGreen = true;
      }
    } else if (ex.myRideKind === 'other') {
      showMyRideRed = true;
    }
  } else if (!isSelectedDayListPanel) {
    showParticipantConfirmedIcon = openRidingIsParticipantConfirmedShared(r, userId);
  }
  var attendeeCheckCircleClass =
    'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-green-800 text-white shadow-sm ring-1 ring-green-900/40';
  var spectatorBrowseCircleClass =
    'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-slate-300/90 text-slate-700 shadow-sm ring-1 ring-slate-400/35';
  var showSpectatorBrowseIcon = false;
  if (
    !ex.myRidesUnifiedList &&
    !isSelectedDayListPanel &&
    userId &&
    !isCancelled &&
    openRidingSpectatorBadgeGradeOk()
  ) {
    var appliedJoin = openRidingIsParticipantConfirmedShared(r, userId) || openRidingIsWaitlistedShared(r, userId);
    if (!appliedJoin) {
      showSpectatorBrowseIcon = true;
    }
  }
  return (
    <li key={r.id}>
      <button
        type="button"
        className="w-full text-left py-2.5 hover:bg-slate-50 px-2 rounded-lg"
        onClick={function () { onSelectRide(r.id); }}
      >
        <div className={titleRowClass}>
          {isSelectedDayListPanel ? (
            openRidingRenderSelectedDayListPanelTitleIconsShared(r, userId, inviteCheckPhone)
          ) : (
            <>
          {isCancelled ? (
            <img src="assets/img/rcancel.svg" alt="" className="w-4 h-4 shrink-0 object-contain" width={16} height={16} decoding="async" />
          ) : r.isPrivate ? (
            <img src="assets/img/lock.png" alt="" className="w-4 h-4 shrink-0 object-contain" width={16} height={16} decoding="async" />
          ) : null}
          {showMyRidePurpleHost ? (
            <span
              className={
                myRidePurpleMuted
                  ? 'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-violet-200 text-violet-900 shadow-sm ring-1 ring-violet-400/55'
                  : 'inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-violet-600 text-white shadow-sm ring-1 ring-violet-800/35'
              }
              title={myRidePurpleMuted ? '라이딩 일정이 종료되었습니다' : '내가 주최한 라이딩'}
              aria-label={myRidePurpleMuted ? '라이딩 일정 종료' : '내가 주최한 라이딩'}
            >
              <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
          ) : null}
          {showMyRideInvitedGreen ? (
            <span
              className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-orange-500 text-white shadow-sm ring-1 ring-orange-600/30"
              title="초대받은 라이딩 · 참석 미확정"
              aria-label="초대받은 라이딩 · 참석 미확정"
            >
              <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
          ) : null}
          {showMyRideRed ? (
            <span
              className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-green-800 text-white shadow-sm ring-1 ring-green-900/40"
              title="참석 확정"
              aria-label="참석 확정"
            >
              <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
          ) : null}
          {showParticipantConfirmedIcon ? (
            <span
              className={attendeeCheckCircleClass}
              title={attendeeCheckTitle}
              aria-label={attendeeCheckAria}
            >
              <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
          ) : null}
          {showSpectatorBrowseIcon ? (
            <span
              className={spectatorBrowseCircleClass}
              title="구경 하기"
              aria-label="참석·대기 신청 전, 구경 하기"
            >
              <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
          ) : null}
            </>
          )}
          <span className="truncate">{r.title}</span>
          {groupBadgeUrl ? (
            /* 클럽/크루에서 생성된 모임 — 제목 끝 글자 뒤에 그 클럽/크루의 원형 아바타를
               글자와 수평으로(코너 오버레이가 아니라 인라인으로) 배치한다. 크기는 제목 앞
               상태 아이콘(범례, 18px)과 동일하게 맞춘다(2026-08). */
            <span
              className="shrink-0 h-[18px] w-[18px] rounded-full overflow-hidden ring-1 ring-white shadow-sm bg-slate-100"
              title="클럽·크루 모임"
              aria-hidden
            >
              <img src={groupBadgeUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
            </span>
          ) : null}
        </div>
        {r.isGroupSession ? (
        <div
          className={
            'text-xs mt-1 flex flex-wrap items-center gap-y-0.5 ' +
            (isCancelled ? 'text-slate-400' : 'text-slate-600')
          }
        >
          <span className="shrink-0 min-w-0 truncate max-w-[min(100%,12rem)]">
            {(function () {
              var w = ctx.workoutInfoById ? ctx.workoutInfoById[String(r.workoutId)] : null;
              if (!w) return '워크아웃 정보 없음';
              var mins = Math.round((Number(w.total_seconds) || 0) / 60) || 0;
              return (w.title || '워크아웃') + '(' + mins + '분)';
            })()}
          </span>
          {openRidingMetaSep()}
          <span className="shrink-0">
            {ex.showRideDate && rideMdShort ? <span className="font-semibold text-slate-700 mr-1">{rideMdShort}</span> : null}
            {r.departureTime != null && String(r.departureTime).trim() ? r.departureTime : '-'}
          </span>
          {openRidingMetaSep()}
          <span className={'font-semibold tabular-nums shrink-0 ' + (isCancelled ? 'text-slate-400' : 'text-emerald-700')}>
            {openRidingRideParticipantRatioShared(r)}
          </span>
        </div>
        ) : (
        <div
          className={
            'text-xs mt-1 flex flex-wrap items-center gap-y-0.5 ' +
            (hostedCancelledMine ? 'text-slate-600' : isCancelled ? 'text-slate-400' : 'text-slate-600') +
            (isPastDayListFade ? ' opacity-60' : '')
          }
        >
          {ex.showRideDate && dateLabel && !rideMdShort ? (
            <>
              <span className={'shrink-0 ' + (useInviteHostedRow ? 'text-slate-600' : 'text-slate-500')}>{dateLabel}</span>
              {openRidingMetaSep()}
            </>
          ) : null}
          <span className={'shrink-0 min-w-0 ' + (useInviteHostedRow ? 'truncate max-w-[min(100%,12rem)]' : '')} title={regionTitleAttr}>
            {placeLabel}
          </span>
          {openRidingMetaSep()}
          <span className="shrink-0">
            {r.level != null && String(r.level).trim()
              ? typeof window !== 'undefined' && typeof window.ridingLevelDisplayNameForStorageValue === 'function'
                ? window.ridingLevelDisplayNameForStorageValue(r.level)
                : r.level
              : '-'}
          </span>
          {openRidingMetaSep()}
          <span className="shrink-0">
            {ex.showRideDate && rideMdShort ? <span className="font-semibold text-slate-700 mr-1">{rideMdShort}</span> : null}
            {r.departureTime != null && String(r.departureTime).trim() ? r.departureTime : '-'}
          </span>
          {openRidingMetaSep()}
          <span className="shrink-0">{openRidingRideDistanceKmShared(r)}</span>
          {openRidingMetaSep()}
          <span
            className={
              'font-semibold tabular-nums shrink-0 ' +
              (hostedCancelledMine ? 'text-slate-600' : isCancelled ? 'text-slate-400' : 'text-violet-700')
            }
          >
            {openRidingRideParticipantRatioShared(r)}
          </span>
        </div>
        )}
      </button>
    </li>
  );
}

function parseHmFromDeparture(s) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return { h: 7, mi: 0 };
  var h = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  var mi = Math.min(59, Math.max(0, parseInt(m[2], 10)));
  mi = Math.round(mi / 5) * 5;
  if (mi === 60) {
    mi = 0;
    h = Math.min(23, h + 1);
  }
  return { h: h, mi: mi };
}

function openRidingGlassNavBtnClass(isActive) {
  return (
    'open-riding-bottom-glass-nav__btn rounded-xl border-0 bg-transparent' +
    (isActive ? ' open-riding-bottom-glass-nav__btn--active' : '')
  );
}

/** 라이딩 모임 하단 네비 가로 스크롤 — 좌·우 더 스크롤 가능 힌트(랭킹 허브 네비와 동일 규칙) */
function openRidingMoimNavUpdateScrollEdgeHints(root) {
  if (!root) return;
  var sc = root.querySelector('.global-hub-glass-nav-scroll');
  var left = root.querySelector('.global-hub-glass-nav-edge--left');
  var right = root.querySelector('.global-hub-glass-nav-edge--right');
  if (!sc || !left || !right) return;
  var epsilon = 3;
  var maxScroll = sc.scrollWidth - sc.clientWidth;
  if (maxScroll <= epsilon) {
    left.classList.remove('global-hub-glass-nav-edge--visible');
    right.classList.remove('global-hub-glass-nav-edge--visible');
    return;
  }
  if (sc.scrollLeft <= epsilon) left.classList.remove('global-hub-glass-nav-edge--visible');
  else left.classList.add('global-hub-glass-nav-edge--visible');
  if (sc.scrollLeft >= maxScroll - epsilon) right.classList.remove('global-hub-glass-nav-edge--visible');
  else right.classList.add('global-hub-glass-nav-edge--visible');
}

function openRidingMoimNavScrollActiveIntoView(root, activeBtn) {
  if (!root || !activeBtn) return;
  var sc = root.querySelector('.global-hub-glass-nav-scroll');
  if (!sc) return;
  requestAnimationFrame(function () {
    try {
      var br = activeBtn.getBoundingClientRect();
      var sr = sc.getBoundingClientRect();
      var btnCx = br.left + br.width / 2;
      var scCx = sr.left + sr.width / 2;
      var delta = btnCx - scCx;
      var maxScroll = Math.max(0, sc.scrollWidth - sc.clientWidth);
      sc.scrollLeft = Math.max(0, Math.min(sc.scrollLeft + delta, maxScroll));
      openRidingMoimNavUpdateScrollEdgeHints(root);
    } catch (err) {}
  });
}

/** iOS 휴대폰(Android 제외). 포털 네비 하단 추가 오프셋·본문 패딩 보정용 */
function openRidingIsIOSPhoneUA() {
  if (typeof navigator === 'undefined') return false;
  var ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return false;
  if (/iPhone|iPod/.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return true;
  return false;
}

function OpenRidingGlassNavSlot(p) {
  return <div className="open-riding-bottom-glass-nav__slot">{p.children}</div>;
}

/** 라이딩 모임 호스트 화면(#openRidingRoomScreen)이 지금 보이는지 */
function openRidingHostScreenVisible() {
  if (typeof document === 'undefined') return true;
  var host = document.getElementById('openRidingRoomScreen');
  if (!host) return true;
  if (host.hidden) return false;
  var disp = host.style && host.style.display;
  if (disp === 'none') return false;
  if (disp) return true;
  try {
    return window.getComputedStyle(host).display !== 'none';
  } catch (e) {
    return true;
  }
}

/** body 포털 + 동일 글래스 DOM — 터치 레이어 규칙은 style.css(#openRidingBottomGlassNavRoot)에 일괄 정의 */
function OpenRidingGlassNavPortal(p) {
  var innerContent = p.innerContent;
  var ariaLabel = p.ariaLabel || '하단 메뉴';
  var enableScrollStrip = !!p.enableScrollStrip;
  var scrollSyncKey = p.scrollSyncKey;
  var navRef = useRef(null);
  /*
   * body 포털이라 #openRidingRoomScreen 이 숨겨져도(미션 워크아웃 → 훈련 준비·훈련 화면 등) 남아 보이던 문제 —
   * 호스트 화면이 실제로 보일 때만 렌더한다(showScreen 이 바꾸는 style·class 를 감시).
   */
  var _hostVisible = useState(openRidingHostScreenVisible);
  var hostVisible = _hostVisible[0];
  var setHostVisible = _hostVisible[1];
  useEffect(function () {
    var host = typeof document !== 'undefined' ? document.getElementById('openRidingRoomScreen') : null;
    if (!host || typeof MutationObserver === 'undefined') return undefined;
    var sync = function () { setHostVisible(openRidingHostScreenVisible()); };
    var mo = new MutationObserver(sync);
    mo.observe(host, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
    sync();
    return function () { mo.disconnect(); };
  }, []);

  useEffect(
    function () {
      if (!openRidingIsIOSPhoneUA()) return undefined;
      var el = document.documentElement;
      el.classList.add('open-riding-glass-nav-ios-phone');
      return function () {
        el.classList.remove('open-riding-glass-nav-ios-phone');
      };
    },
    []
  );

  useEffect(
    function () {
      if (!enableScrollStrip) return undefined;
      var root = navRef.current;
      if (!root) return undefined;
      if (root.getAttribute('data-open-riding-scroll-hint') === '1') return undefined;
      root.setAttribute('data-open-riding-scroll-hint', '1');
      var sc = root.querySelector('.global-hub-glass-nav-scroll');
      if (!sc) return undefined;
      var onScroll = function () {
        openRidingMoimNavUpdateScrollEdgeHints(root);
      };
      sc.addEventListener('scroll', onScroll, { passive: true });
      var onResize = function () {
        openRidingMoimNavUpdateScrollEdgeHints(root);
      };
      window.addEventListener('resize', onResize);
      var ro = null;
      if (typeof ResizeObserver !== 'undefined') {
        try {
          ro = new ResizeObserver(function () {
            openRidingMoimNavUpdateScrollEdgeHints(root);
          });
          ro.observe(sc);
        } catch (eRo) {}
      }
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          openRidingMoimNavUpdateScrollEdgeHints(root);
        });
      });
      return function () {
        sc.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onResize);
        if (ro) {
          try {
            ro.disconnect();
          } catch (eD) {}
        }
        root.removeAttribute('data-open-riding-scroll-hint');
      };
    },
    [enableScrollStrip, hostVisible]
  );

  useEffect(
    function () {
      if (!enableScrollStrip) return;
      var root = navRef.current;
      if (!root) return;
      var activeBtn = root.querySelector('.open-riding-bottom-glass-nav__btn--active');
      openRidingMoimNavScrollActiveIntoView(root, activeBtn);
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          openRidingMoimNavUpdateScrollEdgeHints(root);
        });
      });
    },
    [enableScrollStrip, scrollSyncKey, hostVisible]
  );

  var edgeLeft = (
    <span className="global-hub-glass-nav-edge global-hub-glass-nav-edge--left" aria-hidden="true">
      <span className="global-hub-glass-nav-edge__blob">
        <svg
          className="global-hub-glass-nav-edge__svg"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </span>
    </span>
  );
  var edgeRight = (
    <span className="global-hub-glass-nav-edge global-hub-glass-nav-edge--right" aria-hidden="true">
      <span className="global-hub-glass-nav-edge__blob">
        <svg
          className="global-hub-glass-nav-edge__svg"
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M9 18l6-6-6-6" />
        </svg>
      </span>
    </span>
  );

  var surfaceInner = enableScrollStrip ? (
    <div className="global-hub-glass-nav-scroll-wrap">
      <div className="global-hub-glass-nav-scroll">
        <div className="open-riding-bottom-glass-nav__inner global-hub-glass-nav-inner global-hub-glass-nav-inner--scroll">{innerContent}</div>
      </div>
      {edgeLeft}
      {edgeRight}
    </div>
  ) : (
    <div className="open-riding-bottom-glass-nav__inner">{innerContent}</div>
  );

  if (!hostVisible) return null;

  var navEl = (
    <nav
      ref={navRef}
      id="openRidingBottomGlassNavRoot"
      className={'open-riding-bottom-glass-nav' + (enableScrollStrip ? ' open-riding-moim-glass-nav--scroll' : '')}
      role="navigation"
      aria-label={ariaLabel}
    >
      <div className="open-riding-bottom-glass-nav__pill">
        <div className="open-riding-bottom-glass-nav__pill-bg" aria-hidden="true" />
        <div className="open-riding-bottom-glass-nav__pill-surface">{surfaceInner}</div>
      </div>
    </nav>
  );
  var rd = typeof ReactDOM !== 'undefined' ? ReactDOM : typeof window !== 'undefined' ? window.ReactDOM : undefined;
  if (typeof document !== 'undefined' && rd && typeof rd.createPortal === 'function') {
    return rd.createPortal(navEl, document.body);
  }
  return navEl;
}

/**
 * 라이딩 모임 하단 네비: 홈·모임·클럽·친구·맞춤 (가로 스크롤 + 허브와 동일 좌우 힌트)
 */
function OpenRidingBottomGlassNav(props) {
  var nv = props.navVariant || 'main';
  var navVariant =
    nv === 'filter' || nv === 'friends' || nv === 'groups' ? nv : 'main';
  var moimActive = navVariant === 'main';
  var filterActive = navVariant === 'filter';
  var groupsActive = navVariant === 'groups';
  var onHome = props.onHome || function () {};
  var onMoim = props.onMoim || function () {};
  var onFilter = props.onFilter || function () {};
  var onCreate = props.onCreate || function () {};
  var onGroups = props.onGroups || function () {};
  var onFriends = props.onFriends || function () {};
  var pendingIncomingCount = typeof props.pendingIncomingCount === 'number' ? props.pendingIncomingCount : 0;
  var pendingGroupJoinCount = typeof props.pendingGroupJoinCount === 'number' ? props.pendingGroupJoinCount : 0;
  var crewInviteCount = typeof props.crewInviteCount === 'number' ? props.crewInviteCount : 0;
  var hostedInCrewCount = typeof props.hostedInCrewCount === 'number' ? props.hostedInCrewCount : 0;
  var pendingInvitedRidesCount = typeof props.pendingInvitedRidesCount === 'number' ? props.pendingInvitedRidesCount : 0;
  var hostedRidesCount = typeof props.hostedRidesCount === 'number' ? props.hostedRidesCount : 0;
  var settlementUnpaidCount = typeof props.settlementUnpaidCount === 'number' ? props.settlementUnpaidCount : 0;
  var userId = props.userId || '';
  var moimCopy = props.moimCopy || getOpenRidingMoimCopy('CYCLE');
  var navMoimLabel = moimCopy.navMoimLabel || '라이딩';
  var navGroupsLabel = moimCopy.navGroupsLabel || '클럽';
  var navMoimAria = moimCopy.navMoimAria || '라이딩 모임 달력';
  var navHomeAria = moimCopy.navHomeAria || '메인으로 이동';
  var navMenuAria = moimCopy.navMenuAria || '라이딩 모임 하단 메뉴';

  function iconHome() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
    );
  }

  function iconMoim() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    );
  }

  function iconFilter() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
      </svg>
    );
  }

  function iconJuchey() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
      </svg>
    );
  }

  function renderFriendsButton(isActive) {
    if (!userId) {
      return (
        <OpenRidingGlassNavSlot>
          <button type="button" className={openRidingGlassNavBtnClass(false)} disabled aria-disabled="true" title="로그인 후 이용 가능합니다">
            <img src="assets/img/friends.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" onError={function (e) { e.currentTarget.src = 'assets/img/friends.svg'; e.currentTarget.onerror = null; }} />
            <span className="open-riding-bottom-glass-nav__label">친구</span>
          </button>
        </OpenRidingGlassNavSlot>
      );
    }
    return (
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(isActive)} onClick={onFriends} aria-current={isActive ? 'page' : undefined} aria-label={'친구' + (pendingIncomingCount > 0 ? ' (새 요청 ' + pendingIncomingCount + '건)' : '')}>
          <span className="open-riding-bottom-glass-nav__icon-wrap relative inline-flex items-center justify-center">
            <img src="assets/img/friends.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" onError={function (e) { e.currentTarget.src = 'assets/img/friends.svg'; e.currentTarget.onerror = null; }} />
            {pendingIncomingCount > 0 ? (
              <span className="open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full bg-violet-600 text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none" style={{ minWidth: '17px', height: '17px', fontSize: pendingIncomingCount > 9 ? 9 : 10, paddingLeft: pendingIncomingCount > 9 ? 3 : 4, paddingRight: pendingIncomingCount > 9 ? 3 : 4, top: 0, right: 0, transform: 'translate(45%, -40%)' }} aria-hidden="true">
                {pendingIncomingCount > 99 ? '99+' : pendingIncomingCount}
              </span>
            ) : null}
          </span>
          <span className="open-riding-bottom-glass-nav__label">친구</span>
        </button>
      </OpenRidingGlassNavSlot>
    );
  }

  var friendsActive = navVariant === 'friends';

  function renderGroupsButton(isActive) {
    var groupsBadgeTotal = pendingGroupJoinCount + crewInviteCount;
    /* 모임 초대가 하나라도 섞여 있으면 녹색, 순수 가입신청 대기뿐이면 기존 보라색 유지 */
    var groupsBadgeColorClass = crewInviteCount > 0 ? 'bg-emerald-600' : 'bg-violet-600';
    var groupsAriaExtra =
      (pendingGroupJoinCount > 0 ? ' (가입 요청 ' + pendingGroupJoinCount + '건)' : '') +
      (crewInviteCount > 0 ? ' (모임 초대 ' + crewInviteCount + '건)' : '') +
      (hostedInCrewCount > 0 ? ' (내가 주최 ' + hostedInCrewCount + '건)' : '');
    return (
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(isActive)}
          onClick={onGroups}
          aria-current={isActive ? 'page' : undefined}
          aria-label={navGroupsLabel + groupsAriaExtra}
        >
          <span className="open-riding-bottom-glass-nav__icon-wrap relative inline-flex items-center justify-center">
            <img
              src="assets/img/people.png"
              alt=""
              width={20}
              height={20}
              className="open-riding-bottom-glass-nav__friend-img block object-contain"
              decoding="async"
              onError={function (e) {
                e.currentTarget.src = 'assets/img/user.png';
                e.currentTarget.onerror = function () { e.currentTarget.style.display = 'none'; };
              }}
            />
            {groupsBadgeTotal > 0 ? (
              <span
                className={'open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none ' + groupsBadgeColorClass}
                style={{ minWidth: '17px', height: '17px', fontSize: groupsBadgeTotal > 9 ? 9 : 10, paddingLeft: groupsBadgeTotal > 9 ? 3 : 4, paddingRight: groupsBadgeTotal > 9 ? 3 : 4, top: 0, left: 0, transform: 'translate(-45%, -40%)' }}
                aria-hidden="true"
              >
                {groupsBadgeTotal > 99 ? '99+' : groupsBadgeTotal}
              </span>
            ) : null}
            {hostedInCrewCount > 0 ? (
              <span
                className="open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full bg-violet-600 text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none"
                style={{
                  minWidth: '17px',
                  height: '17px',
                  fontSize: hostedInCrewCount > 9 ? 9 : 10,
                  paddingLeft: hostedInCrewCount > 9 ? 3 : 4,
                  paddingRight: hostedInCrewCount > 9 ? 3 : 4,
                  top: 0,
                  left: 0,
                  transform: groupsBadgeTotal > 0 ? 'translate(-78%, -12%) scale(0.82)' : 'translate(-45%, -40%)',
                  zIndex: groupsBadgeTotal > 0 ? 1 : undefined
                }}
                aria-hidden="true"
              >
                {hostedInCrewCount > 99 ? '99+' : hostedInCrewCount}
              </span>
            ) : null}
          </span>
          <span className="open-riding-bottom-glass-nav__label">{navGroupsLabel}</span>
        </button>
      </OpenRidingGlassNavSlot>
    );
  }

  var innerContent = (
    <>
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(false)} onClick={onHome} aria-label={navHomeAria}>
          {iconHome()}
          <span className="open-riding-bottom-glass-nav__label">메인</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(moimActive)}
          onClick={onMoim}
          aria-current={moimActive ? 'page' : undefined}
          aria-label={
            navMoimAria +
            (pendingInvitedRidesCount > 0 ? ' (초대 ' + pendingInvitedRidesCount + '건)' : '') +
            (hostedRidesCount > 0 ? ' (내가 주최 ' + hostedRidesCount + '건)' : '')
          }
        >
          <span className="open-riding-bottom-glass-nav__icon-wrap relative inline-flex items-center justify-center">
            {iconMoim()}
            {pendingInvitedRidesCount > 0 ? (
              <span className="open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full bg-orange-500 text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none" style={{ minWidth: '17px', height: '17px', fontSize: pendingInvitedRidesCount > 9 ? 9 : 10, paddingLeft: pendingInvitedRidesCount > 9 ? 3 : 4, paddingRight: pendingInvitedRidesCount > 9 ? 3 : 4, top: 0, left: 0, transform: 'translate(-45%, -40%)' }} aria-hidden="true">
                {pendingInvitedRidesCount > 99 ? '99+' : pendingInvitedRidesCount}
              </span>
            ) : null}
            {hostedRidesCount > 0 ? (
              <span
                className="open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full bg-violet-600 text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none"
                style={{
                  minWidth: '17px',
                  height: '17px',
                  fontSize: hostedRidesCount > 9 ? 9 : 10,
                  paddingLeft: hostedRidesCount > 9 ? 3 : 4,
                  paddingRight: hostedRidesCount > 9 ? 3 : 4,
                  top: 0,
                  left: 0,
                  transform: pendingInvitedRidesCount > 0 ? 'translate(-78%, -12%) scale(0.82)' : 'translate(-45%, -40%)',
                  zIndex: pendingInvitedRidesCount > 0 ? 1 : undefined
                }}
                aria-hidden="true"
              >
                {hostedRidesCount > 99 ? '99+' : hostedRidesCount}
              </span>
            ) : null}
            {settlementUnpaidCount > 0 ? (
              <span
                className="open-riding-bottom-glass-nav__badge absolute flex items-center justify-center rounded-full bg-red-600 text-white font-bold leading-none border-2 border-white shadow-sm pointer-events-none"
                style={{ width: '17px', height: '17px', fontSize: 10, top: 0, right: 0, transform: 'translate(45%, -40%)' }}
                aria-hidden="true"
              >
                ₩
              </span>
            ) : null}
          </span>
          <span className="open-riding-bottom-glass-nav__label">{navMoimLabel}</span>
        </button>
      </OpenRidingGlassNavSlot>
      {renderGroupsButton(groupsActive)}
      {/* 2026-10-24: '네비'(아웃도어 라이딩) 메뉴 삭제 — 카테고리 화면 '루트맵' 버튼으로 진입 */}
      {renderFriendsButton(friendsActive)}
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(filterActive)} onClick={onFilter} aria-current={filterActive ? 'page' : undefined} aria-label="맞춤 필터">
          {iconFilter()}
          <span className="open-riding-bottom-glass-nav__label">맞춤</span>
        </button>
      </OpenRidingGlassNavSlot>
    </>
  );

  return (
    <OpenRidingGlassNavPortal
      innerContent={innerContent}
      ariaLabel={navMenuAria}
      enableScrollStrip={true}
      scrollSyncKey={navVariant}
    />
  );
}

/** 상세 화면 하단: 홈·모임·수정·복사·폭파·삭제 (기존 툴바 아이콘 재사용) */
function OpenRidingDetailGlassNav(props) {
  var onHome = props.onHome || function () {};
  var onMoim = props.onMoim || function () {};
  var onEdit = props.onEdit || function () {};
  var onCopy = props.onCopy || function () {};
  var onCancel = props.onCancel || function () {};
  var onDelete = props.onDelete || function () {};
  var hostToolbarLocked = !!props.hostToolbarLocked;
  var showHostActions = !!props.showHostActions;

  function iconHomeNav() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
    );
  }

  function iconMoimNav() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    );
  }

  var innerContent = (
    <>
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(false)} onClick={onHome} aria-label="메인으로 이동">
          {iconHomeNav()}
          <span className="open-riding-bottom-glass-nav__label">메인</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(false)} onClick={onMoim} aria-label="라이딩 모임 달력으로">
          {iconMoimNav()}
          <span className="open-riding-bottom-glass-nav__label">모임</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(false)}
          onClick={onEdit}
          disabled={!showHostActions || hostToolbarLocked}
          aria-label="라이딩 수정"
          title={
            !showHostActions
              ? '방장 또는 관리자만 이용할 수 있습니다.'
              : hostToolbarLocked
                ? '라이딩 일정일이 지나 수정할 수 없습니다.'
                : undefined
          }
        >
          <img src="assets/img/edit2.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">수정</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(false)}
          onClick={onCopy}
          disabled={!showHostActions}
          aria-label="라이딩 복사"
          title={!showHostActions ? '방장 또는 관리자만 이용할 수 있습니다.' : '새 모임으로 복사 (날짜·시간·초대 목록은 비움)'}
        >
          <img src="assets/img/copy.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">복사</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(false)}
          onClick={onCancel}
          disabled={!showHostActions || hostToolbarLocked}
          aria-label="모임 취소"
          title={
            !showHostActions
              ? '방장 또는 관리자만 이용할 수 있습니다.'
              : hostToolbarLocked
                ? '모임 일정일이 지나 취소할 수 없습니다.'
                : undefined
          }
        >
          <img src="assets/img/cancel01.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">취소</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(false)}
          onClick={onDelete}
          disabled={!showHostActions || hostToolbarLocked}
          aria-label="라이딩 삭제"
          title={
            !showHostActions
              ? '방장 또는 관리자만 이용할 수 있습니다.'
              : hostToolbarLocked
                ? '라이딩 일정일이 지나 삭제할 수 없습니다.'
                : undefined
          }
        >
          <img src="assets/img/delete2.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">삭제</span>
        </button>
      </OpenRidingGlassNavSlot>
    </>
  );

  return <OpenRidingGlassNavPortal innerContent={innerContent} ariaLabel="라이딩 상세 하단 메뉴" />;
}

/** 세부 내용 본문 하단: 수정·폭파·삭제 — 단일 블록·이미지 버튼(폭파/삭제와 동일 크기) */
function OpenRidingDetailHostActions(props) {
  var onEdit = props.onEdit || function () {};
  var onCopy = props.onCopy || function () {};
  var onCancel = props.onCancel || function () {};
  var onDelete = props.onDelete || function () {};
  var hostToolbarLocked = !!props.hostToolbarLocked;
  var dis = hostToolbarLocked;
  var hostActionImgSize = 20;

  function permTitle(kind) {
    if (kind === 'copy') {
      return undefined;
    }
    if (kind === 'edit') {
      return dis ? '라이딩 일정일이 지나 수정할 수 없습니다.' : undefined;
    }
    if (kind === 'cancel') {
      return dis ? '모임 일정일이 지나 취소할 수 없습니다.' : undefined;
    }
    return dis ? '라이딩 일정일이 지나 삭제할 수 없습니다.' : undefined;
  }

  function hostActionImg(src, alt) {
    return (
      <img
        src={src}
        alt={alt}
        width={hostActionImgSize}
        height={hostActionImgSize}
        className="open-riding-detail-host-action-img block object-contain shrink-0"
        decoding="async"
      />
    );
  }

  function actionIconBtn(caption, kind, imgNode) {
    var btnDisabled = kind === 'copy' ? false : dis;
    return (
      <button
        key={caption}
        type="button"
        className="open-riding-action-btn open-riding-detail-host-icon-btn inline-flex flex-col items-center justify-center gap-1 disabled:opacity-50"
        disabled={btnDisabled}
        aria-label={'라이딩 ' + caption}
        title={permTitle(kind)}
        onClick={
          kind === 'edit'
            ? onEdit
            : kind === 'copy'
              ? onCopy
              : kind === 'cancel'
                ? onCancel
                : onDelete
        }
      >
        {imgNode}
        <span className="open-riding-detail-host-action-caption open-riding-bottom-glass-nav__label">{caption}</span>
      </button>
    );
  }

  return (
    <div className="open-riding-detail-host-actions open-riding-bottom-actions mt-4" role="toolbar" aria-label="라이딩 관리">
      <div className="open-riding-detail-host-actions-block">
        {actionIconBtn('수정', 'edit', hostActionImg('assets/img/edit2.png', ''))}
        {actionIconBtn('복사', 'copy', hostActionImg('assets/img/copy.png', ''))}
        {actionIconBtn('취소', 'cancel', hostActionImg('assets/img/cancel01.png', ''))}
        {actionIconBtn('삭제', 'delete', hostActionImg('assets/img/delete2.png', ''))}
      </div>
    </div>
  );
}

/** 수정 폼 하단: 모임·수정(상세)·삭제·저장 */
function OpenRidingEditGlassNav(props) {
  var onMoim = props.onMoim || function () {};
  var onEdit = props.onEdit || function () {};
  var onDelete = props.onDelete || function () {};
  var onSave = props.onSave || function () {};
  var isBusy = !!props.isBusy;
  var hostToolbarLocked = !!props.hostToolbarLocked;

  function iconMoimNav() {
    return (
      <svg className="open-riding-bottom-glass-nav__icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    );
  }
  var innerContent = (
    <>
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(false)} onClick={onMoim} aria-label="라이딩 모임 달력으로">
          {iconMoimNav()}
          <span className="open-riding-bottom-glass-nav__label">모임</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(true)}
          onClick={onEdit}
          aria-current="page"
          aria-label="세부 내용 화면으로"
        >
          <OpenRidingDashboardEditIcon className="open-riding-bottom-glass-nav__icon text-violet-600 shrink-0" />
          <span className="open-riding-bottom-glass-nav__label">수정</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button
          type="button"
          className={openRidingGlassNavBtnClass(false)}
          onClick={onDelete}
          disabled={hostToolbarLocked}
          aria-label="라이딩 삭제"
          title={hostToolbarLocked ? '라이딩 일정일이 지나 삭제할 수 없습니다.' : undefined}
        >
          <img src="assets/img/delete2.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">삭제</span>
        </button>
      </OpenRidingGlassNavSlot>
      <OpenRidingGlassNavSlot>
        <button type="button" className={openRidingGlassNavBtnClass(false)} onClick={onSave} disabled={isBusy} aria-label="저장">
          <img src="assets/img/save3.png" alt="" width={20} height={20} className="open-riding-bottom-glass-nav__friend-img block object-contain" decoding="async" />
          <span className="open-riding-bottom-glass-nav__label">저장</span>
        </button>
      </OpenRidingGlassNavSlot>
    </>
  );

  return <OpenRidingGlassNavPortal innerContent={innerContent} ariaLabel="라이딩 수정 하단 메뉴" />;
}

/** 달력 그리드 + 녹색 마커(맞춤 필터 일치 일자) */
function OpenRidingCalendarMain(props) {
  var firestore = props.firestore;
  var storage = props.storage;
  var userId = props.userId || '';
  var userLabel = props.userLabel || '라이더';
  var onOpenCreate = props.onOpenCreate || function () {};
  var onSelectRide = props.onSelectRide || function () {};
  var compact = !!props.compact;
  var filterPageOpen = !!props.filterPageOpen;
  var onOpenFilterPage = props.onOpenFilterPage || function () {};
  var onCloseFilterPage = props.onCloseFilterPage || function () {};
  var moimCopy = props.moimCopy || getOpenRidingMoimCopy('CYCLE');
  var moimCategory = props.moimCategory || 'CYCLE';

  var _m = useState(function () { return new Date(); });
  var viewMonth = _m[0];
  var setViewMonth = _m[1];

  var _hooks = getOpenRidingHooks();
  var useOpenRidingFn = _hooks.useOpenRiding;
  if (typeof useOpenRidingFn !== 'function') {
    return (
      <div className="p-4 text-center text-sm text-amber-800">
        오픈 라이딩 모듈이 로드되지 않았습니다. 페이지를 새로고침해 주세요.
      </div>
    );
  }

  var hook = useOpenRidingFn(firestore, userId || null, viewMonth, moimCategory);
  var prefs = hook.prefs;
  var savePrefs = hook.savePrefs;
  var ridesMonthRaw = hook.ridesMonth;
  var ridesMyListRaw = hook.ridesMyList || [];
  var loadingRides = hook.loadingRides;
  /** 내가 가입한 클럽/크루 id — 그 클럽의 그룹세션(인도어 훈련 모임)도 이 달력에 보여 주기 위해 1회 조회(2026-10-17).
      (subscribeMyRidingGroupsAsMember 는 폴링 구독이라 첫 응답을 받으면 바로 해제한다) */
  var _myGroupIds = useState(null);
  var myGroupIds = _myGroupIds[0];
  var setMyGroupIds = _myGroupIds[1];
  useEffect(
    function () {
      if (!userId) {
        setMyGroupIds(null);
        return undefined;
      }
      var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
      if (typeof gs.subscribeMyRidingGroupsAsMember !== 'function') return undefined;
      var done = false;
      var unsub = null;
      try {
        unsub = gs.subscribeMyRidingGroupsAsMember(firestore, userId, function (rows) {
          if (done) return;
          done = true;
          var ids = {};
          (rows || []).forEach(function (g) {
            var gid = g && g.id != null ? String(g.id).trim() : '';
            if (gid) ids[gid] = true;
          });
          setMyGroupIds(ids);
          if (unsub) {
            try { unsub(); } catch (e) {}
            unsub = null;
          }
        });
        if (done && unsub) {
          try { unsub(); } catch (e) {}
          unsub = null;
        }
      } catch (e) {}
      return function () {
        done = true;
        if (unsub) {
          try { unsub(); } catch (e) {}
        }
      };
    },
    [firestore, userId]
  );
  /** 그룹세션은 공개 모임이 아니므로 내가 가입한 클럽의 것만 표시(그 외 클럽 그룹세션은 클럽 상세 캘린더에서만) */
  function isVisibleInMainCalendar(r) {
    if (!openRidingRideMatchesMoimCategory(r, moimCategory)) return false;
    if (!r.isGroupSession) return true;
    var gid = r.groupId != null ? String(r.groupId).trim() : '';
    return !!(gid && myGroupIds && myGroupIds[gid]);
  }
  var ridesMonth = useMemo(
    function () {
      return (ridesMonthRaw || []).filter(isVisibleInMainCalendar);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ridesMonthRaw, moimCategory, myGroupIds]
  );
  var ridesMyList = useMemo(
    function () {
      return (ridesMyListRaw || []).filter(isVisibleInMainCalendar);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ridesMyListRaw, moimCategory, myGroupIds]
  );

  /** 그룹세션 목록 행의 "워크아웃명(훈련시간)" — 클럽 상세 캘린더(OpenRidingGroupCalendarSection)와 같은 방식으로 조회 */
  var _workoutInfoMain = useState({});
  var workoutInfoById = _workoutInfoMain[0];
  var setWorkoutInfoById = _workoutInfoMain[1];
  var groupSessionWorkoutKey = useMemo(
    function () {
      return ridesMonth
        .filter(function (r) { return r.isGroupSession && r.workoutId; })
        .map(function (r) { return String(r.workoutSource || '') + ':' + String(r.groupId || '') + ':' + String(r.workoutId); })
        .sort()
        .join('|');
    },
    [ridesMonth]
  );
  useEffect(
    function () {
      if (!groupSessionWorkoutKey) return undefined;
      var cancelled = false;
      var clubGroupIds = {};
      var gasIds = {};
      groupSessionWorkoutKey.split('|').forEach(function (k) {
        var parts = k.split(':');
        if (parts[0] === 'club') {
          if (parts[1]) clubGroupIds[parts[1]] = true;
        } else if (parts[2]) {
          gasIds[parts[2]] = true;
        }
      });
      var svcGroup = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
      var clubPromise =
        typeof svcGroup.fetchClubWorkouts === 'function'
          ? Promise.all(Object.keys(clubGroupIds).map(function (gid) {
              return svcGroup.fetchClubWorkouts(gid).catch(function () { return []; });
            }))
          : Promise.resolve([]);
      var gasPromise =
        typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function'
          ? Promise.all(Object.keys(gasIds).map(function (id) {
              return window.apiGetWorkout(id).then(function (r) { return r && r.success && r.item ? r.item : null; }).catch(function () { return null; });
            }))
          : Promise.resolve([]);
      Promise.all([clubPromise, gasPromise]).then(function (results) {
        if (cancelled) return;
        var map = {};
        (results[0] || []).forEach(function (list) {
          (list || []).forEach(function (w) { if (w && w.id != null) map[String(w.id)] = w; });
        });
        (results[1] || []).forEach(function (w) { if (w && w.id != null) map[String(w.id)] = w; });
        setWorkoutInfoById(map);
      });
      return function () {
        cancelled = true;
      };
    },
    [groupSessionWorkoutKey]
  );

  /** 클럽/크루에서 생성된 모임인 경우 날짜 목록 행에 그 그룹 아바타 배지를 보여주기 위해,
      이번 달에 등장하는 groupId들의 사진을 조회해둔다(2026-08). */
  var _groupPhotos = useState({});
  var groupPhotoByGroupId = _groupPhotos[0];
  var setGroupPhotoByGroupId = _groupPhotos[1];
  var monthGroupIds = useMemo(
    function () {
      var s = new Set();
      ridesMonth.forEach(function (r) {
        var gid = r && r.groupId ? String(r.groupId).trim() : '';
        if (gid) s.add(gid);
      });
      return Array.from(s);
    },
    [ridesMonth]
  );
  var monthGroupIdsKey = monthGroupIds.slice().sort().join(' ');
  useEffect(
    function () {
      var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
      if (typeof gs.fetchRidingGroupById !== 'function') return undefined;
      var missing = monthGroupIds.filter(function (gid) {
        return !Object.prototype.hasOwnProperty.call(groupPhotoByGroupId, gid);
      });
      if (!missing.length) return undefined;
      var cancelled = false;
      Promise.all(
        missing.map(function (gid) {
          return gs.fetchRidingGroupById(firestore, gid).then(
            function (g) {
              return [gid, g && g.photoUrl ? String(g.photoUrl) : ''];
            },
            function () {
              return [gid, ''];
            }
          );
        })
      ).then(function (pairs) {
        if (cancelled) return;
        setGroupPhotoByGroupId(function (prev) {
          var next = Object.assign({}, prev);
          pairs.forEach(function (pair) {
            next[pair[0]] = pair[1];
          });
          return next;
        });
      });
      return function () {
        cancelled = true;
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [monthGroupIdsKey, firestore]
  );
  var matchingDateKeys = useMemo(
    function () {
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.computeMatchingRideDates === 'function') {
        return svc.computeMatchingRideDates(ridesMonth, prefs);
      }
      return hook.matchingDateKeys;
    },
    [ridesMonth, prefs, hook.matchingDateKeys]
  );
  var hostDateKeys = useMemo(
    function () {
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.computeHostRideDateKeys === 'function') {
        return svc.computeHostRideDateKeys(ridesMonth, userId);
      }
      return hook.hostDateKeys || new Set();
    },
    [ridesMonth, userId, hook.hostDateKeys]
  );

  var _invitePh = useState('');
  var inviteCheckPhone = _invitePh[0];
  var setInviteCheckPhone = _invitePh[1];

  useEffect(
    function () {
      if (!userId) {
        setInviteCheckPhone('');
        return undefined;
      }
      var sync = getOpenRidingInvitePhoneSync(userId);
      setInviteCheckPhone(sync);
      var cancelled = false;
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function') {
        window
          .getUserByUid(String(userId))
          .then(function (row) {
            if (cancelled || !row || typeof row !== 'object') return;
            var ph = (
              String(row.contact != null ? row.contact : '').trim() ||
              String(row.phone != null ? row.phone : '').trim()
            ).slice(0, 80);
            if (ph) setInviteCheckPhone(ph);
          })
          .catch(function () {});
      }
      return function () {
        cancelled = true;
      };
    },
    [userId]
  );

  /** 주최 목록의 종료(연한 보라) 표시가 출발+예상 시각 경과 시 갱신되도록 1분마다 리렌더 */
  var _hostedClock = useState(0);
  var hostedListClockBump = _hostedClock[0];
  var setHostedListClockBump = _hostedClock[1];
  useEffect(
    function () {
      var id = typeof window !== 'undefined' ? window.setInterval(function () {
        setHostedListClockBump(function (n) {
          return n + 1;
        });
      }, 60000) : 0;
      return function () {
        if (id) window.clearInterval(id);
      };
    },
    []
  );
  void hostedListClockBump;

  /** 해당 월에서 내가 참석 확정(participants)인 라이딩이 있는 날짜 */
  var participantConfirmedDateKeys = useMemo(function () {
    var uid = String(userId || '');
    if (!uid) return new Set();
    var s = new Set();
    ridesMonth.forEach(function (r) {
      if (String(r.rideStatus || 'active') === 'cancelled') return;
      var parts = Array.isArray(r.participants) ? r.participants : [];
      var inPart = parts.some(function (p) {
        return String(p) === uid;
      });
      if (!inPart) return;
      var ts = r.date;
      var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
      if (!d) return;
      s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
    });
    return s;
  }, [ridesMonth, userId]);

  var settlementUnpaidDateKeys = useMemo(function () {
    return openRidingUnpaidSettlementDateKeys(ridesMonth, userId, getTodaySeoulYmd());
  }, [ridesMonth, userId]);

  /**
   * 컴팩트 라이딩 모임 [나의 라이딩]: 주최 · 전화 초대 · 그 외 참석 확정(비초대 경로)
   * — 행별 kind로 원 체크 색 구분(보라/녹/빨)
   */
  var myRidesUnifiedRows = useMemo(
    function () {
      var uid = String(userId || '');
      if (!uid) return [];
      var phone = String(inviteCheckPhone || '').trim();
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var isInv =
        typeof svc.isUserPhoneInvitedToRide === 'function'
          ? svc.isUserPhoneInvitedToRide
          : function () {
              return false;
            };
      var rows = [];
      var seen = Object.create(null);
      function addRow(r, kind) {
        if (!r || r.id == null) return;
        var id = String(r.id);
        if (seen[id]) return;
        if (isOpenRidingPastBySeoulDate(r)) return;
        seen[id] = true;
        rows.push({ r: r, kind: kind });
      }
      ridesMyList.forEach(function (r) {
        if (String(r.hostUserId || '') === uid) {
          addRow(r, 'host');
        }
      });
      if (phone) {
        ridesMyList.forEach(function (r) {
          if (String(r.hostUserId || '') === uid) return;
          var il = Array.isArray(r.invitedList) ? r.invitedList : [];
          if (!il.length) return;
          if (!isInv(phone, r.invitedList)) return;
          addRow(r, 'invited');
        });
      }
      ridesMyList.forEach(function (r) {
        if (isOpenRidingPastBySeoulDate(r)) return;
        if (String(r.hostUserId || '') === uid) return;
        var id = r != null && r.id != null ? String(r.id) : '';
        if (!id || seen[id]) return;
        if (String(r.rideStatus || 'active') === 'cancelled') return;
        var parts = openRidingIdsFromFirestoreListFieldShared(r.participants);
        var inPart = parts.some(function (p) {
          return String(p) === uid;
        });
        if (!inPart) return;
        var il = Array.isArray(r.invitedList) ? r.invitedList : [];
        if (phone && il.length && isInv(phone, r.invitedList)) return;
        addRow(r, 'other');
      });
      var sorted = sortOpenRidingListByDateTime(rows.map(function (x) {
        return x.r;
      }));
      var kindById = Object.create(null);
      rows.forEach(function (x) {
        kindById[String(x.r.id)] = x.kind;
      });
      return sorted.map(function (r) {
        return { r: r, kind: kindById[String(r.id)] };
      });
    },
    [ridesMyList, userId, inviteCheckPhone]
  );

  /* 하단 네비 라이딩/러닝 배지 = [나의 라이딩] 리스트에 실제로 "초대됨"/"내가 주최"로 표시된 항목 수.
     서버 별도 집계 대신 화면에 보이는 리스트와 항상 일치하도록 그대로 보고한다. */
  useEffect(
    function () {
      if (typeof props.onInvitedRidesCountChange === 'function') {
        var invitedCount = myRidesUnifiedRows.filter(function (row) {
          return row.kind === 'invited';
        }).length;
        props.onInvitedRidesCountChange(invitedCount);
      }
      if (typeof props.onHostedRidesCountChange === 'function') {
        var hostedCount = myRidesUnifiedRows.filter(function (row) {
          return row.kind === 'host';
        }).length;
        props.onHostedRidesCountChange(hostedCount);
      }
    },
    [myRidesUnifiedRows]
  );

  var _sel = useState(null);
  var selectedKey = _sel[0];
  var setSelectedKey = _sel[1];

  var year = viewMonth.getFullYear();
  var month = viewMonth.getMonth();
  var firstDow = new Date(year, month, 1).getDay();
  var lastDate = new Date(year, month + 1, 0).getDate();

  /** 이전/다음달 여백 칸도 실제 날짜(흐리게 표시)로 채운다 — 빈 칸(null) 대신 {day,y,m,adjacent} 객체 */
  var days = useMemo(function () {
    var cells = [];
    var i;
    var prevMonthDate = new Date(year, month, 0);
    var prevY = prevMonthDate.getFullYear();
    var prevM = prevMonthDate.getMonth();
    var prevLastDate = prevMonthDate.getDate();
    for (i = firstDow - 1; i >= 0; i--) {
      cells.push({ day: prevLastDate - i, y: prevY, m: prevM, adjacent: 'prev' });
    }
    for (i = 1; i <= lastDate; i++) {
      cells.push({ day: i, y: year, m: month, adjacent: null });
    }
    var nextMonthDate = new Date(year, month + 1, 1);
    var nextY = nextMonthDate.getFullYear();
    var nextM = nextMonthDate.getMonth();
    var nextDay = 1;
    while (cells.length % 7 !== 0) {
      cells.push({ day: nextDay, y: nextY, m: nextM, adjacent: 'next' });
      nextDay++;
    }
    return cells;
  }, [year, month, firstDow, lastDate]);

  var ridesForDay = useMemo(function () {
    if (!selectedKey) return [];
    // 2026-11-03: 달력에서 고른 날짜 목록 = 출발 시각 순(14:00 → 19:00)
    return sortOpenRidingListByDateTime(ridesMonth.filter(function (r) {
      var ts = r.date;
      var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
      if (!d) return false;
      var k = dateKey(d.getFullYear(), d.getMonth(), d.getDate());
      return k === selectedKey;
    }));
  }, [ridesMonth, selectedKey]);

  /** 해당 월에 라이딩이 하나라도 있는 모든 날짜(필터 무관) */
  var rideCountByDateKey = useMemo(function () { return openRidingCountRidesByDateKey(ridesMonth); }, [ridesMonth]);

  var allRideDateKeys = useMemo(function () {
    var s = new Set();
    ridesMonth.forEach(function (r) {
      var ts = r.date;
      var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
      if (!d) return;
      s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
    });
    return s;
  }, [ridesMonth]);

  var _koOpts = getKoreaRegionOptions();
  var RIDING_LEVEL_OPTIONS = _koOpts.RIDING_LEVEL_OPTIONS;
  /** 부트·캐시 타이밍에도 최신 그룹을 읽기 위한 시그니처 */
  var openRidingRegionDataSig =
    getKoreaRegionGroupsResolved().length * 100000 + (window.KOREA_SIGUNGU_OPTIONS || []).length;

  var _filterSidoPick = useState('');
  var filterSidoPick = _filterSidoPick[0];
  var setFilterSidoPick = _filterSidoPick[1];
  var _filterDistrictPick = useState('');
  var filterDistrictPick = _filterDistrictPick[0];
  var setFilterDistrictPick = _filterDistrictPick[1];

  useEffect(
    function () {
      setFilterDistrictPick('');
    },
    [filterSidoPick]
  );

  var filterDistrictsForSido = useMemo(
    function () {
      var groups = getKoreaRegionGroupsResolved();
      var fn = typeof window !== 'undefined' ? window.getDistrictsForSido : null;
      if (typeof fn === 'function') return fn(filterSidoPick);
      var i;
      for (i = 0; i < groups.length; i++) {
        if (groups[i].sido === filterSidoPick) {
          return Array.isArray(groups[i].districts) ? groups[i].districts.slice() : [];
        }
      }
      return [];
    },
    [filterSidoPick, openRidingRegionDataSig]
  );

  var koreaRegionGroupsForFilterUi = getKoreaRegionGroupsResolved();

  var _rankFetch = useState({
    loading: false,
    error: false,
    byCategory: null,
    entries: null,
    currentUser: null,
    myRankSupremo: null,
    startStr: null,
    endStr: null
  });
  var openRidingFilterRankDist = _rankFetch[0];
  var setOpenRidingFilterRankDist = _rankFetch[1];
  var filterRankFetchStartedRef = useRef(false);

  useEffect(
    function () {
      filterRankFetchStartedRef.current = false;
    },
    [userId]
  );

  useEffect(
    function () {
      if (filterPageOpen) {
        filterRankFetchStartedRef.current = false;
      }
    },
    [filterPageOpen]
  );

  useEffect(
    function () {
      if (!filterPageOpen) return undefined;
      if (filterRankFetchStartedRef.current) return undefined;
      filterRankFetchStartedRef.current = true;
      var cancelled = false;
      setOpenRidingFilterRankDist(function (s) {
        return Object.assign({}, s, { loading: true, error: false });
      });
      var uid = String(userId || '');
      var params = new URLSearchParams({
        period: 'rolling6m',
        duration: '60min',
        gender: 'all'
      });
      if (uid) params.set('uid', uid);
      var url =
        'https://us-central1-stelvio-ai.cloudfunctions.net/getPeakPowerRanking?' + params.toString();
      fetch(url, { method: 'GET', mode: 'cors' })
        .then(function (res) {
          return res.json();
        })
        .then(function (data) {
          if (cancelled) return;
          if (!data || !data.success || !data.byCategory) {
            setOpenRidingFilterRankDist({
              loading: false,
              error: true,
              byCategory: null,
              entries: null,
              currentUser: null,
              myRankSupremo: null,
              startStr: null,
              endStr: null
            });
            return;
          }
          var merged = mergePeakRankingEntriesFromByCategory(data.byCategory);
          setOpenRidingFilterRankDist({
            loading: false,
            error: false,
            byCategory: data.byCategory,
            entries: merged,
            currentUser: data.currentUser || null,
            myRankSupremo: data.myRankSupremo || null,
            startStr: data.startStr != null ? String(data.startStr) : null,
            endStr: data.endStr != null ? String(data.endStr) : null
          });
        })
        .catch(function () {
          if (!cancelled) {
            setOpenRidingFilterRankDist({
              loading: false,
              error: true,
              byCategory: null,
              entries: null,
              currentUser: null,
              myRankSupremo: null,
              startStr: null,
              endStr: null
            });
          }
        });
      return function () {
        cancelled = true;
      };
    },
    [filterPageOpen, userId]
  );

  /** 러닝 크루 맞춤 필터 — 관심 레벨(10k 페이스 기준) 참석 가능 체크용 나의 피크 페이스 */
  var _runPaceFetch = useState({
    loading: false,
    error: false,
    paceSec: null,
    display: null,
    source: null,
    paceLabel: null,
    referenceNote: null,
    inferred: false
  });
  var openRidingFilterRunPace = _runPaceFetch[0];
  var setOpenRidingFilterRunPace = _runPaceFetch[1];
  var filterRunPaceFetchStartedRef = useRef(false);

  useEffect(
    function () {
      filterRunPaceFetchStartedRef.current = false;
    },
    [userId]
  );

  useEffect(
    function () {
      if (filterPageOpen) {
        filterRunPaceFetchStartedRef.current = false;
      }
    },
    [filterPageOpen]
  );

  useEffect(
    function () {
      if (!filterPageOpen || moimCategory !== 'RUN' || !userId) return undefined;
      if (filterRunPaceFetchStartedRef.current) return undefined;
      filterRunPaceFetchStartedRef.current = true;
      var cancelled = false;
      var resolvePaceFn =
        typeof window !== 'undefined' &&
        window.runDashboardPace &&
        typeof window.runDashboardPace.resolveRunCrewLevelPaceFromEfforts === 'function'
          ? window.runDashboardPace.resolveRunCrewLevelPaceFromEfforts
          : null;
      var fetchEffortsFn =
        typeof window !== 'undefined' && typeof window.getUserRunEfforts === 'function'
          ? window.getUserRunEfforts
          : null;
      if (!resolvePaceFn || !fetchEffortsFn) {
        setOpenRidingFilterRunPace(function (s) {
          return Object.assign({}, s, { loading: false, error: true });
        });
        return undefined;
      }
      setOpenRidingFilterRunPace(function (s) {
        return Object.assign({}, s, { loading: true, error: false });
      });
      var today = new Date();
      today.setHours(0, 0, 0, 0);
      var cutoff = new Date(today);
      cutoff.setDate(cutoff.getDate() - 90);
      var cutoffStr =
        cutoff.getFullYear() +
        '-' +
        String(cutoff.getMonth() + 1).padStart(2, '0') +
        '-' +
        String(cutoff.getDate()).padStart(2, '0');
      fetchEffortsFn(String(userId), { limit: 600 })
        .then(function (efforts) {
          if (cancelled) return;
          var res = resolvePaceFn(efforts, cutoffStr) || {};
          var paceSec = res.secPerKm != null && res.secPerKm > 0 ? res.secPerKm : null;
          setOpenRidingFilterRunPace({
            loading: false,
            error: false,
            paceSec: paceSec,
            display: res.display || null,
            source: res.source || null,
            paceLabel: res.paceLabel || null,
            referenceNote: res.referenceNote || null,
            inferred: !!res.inferred
          });
        })
        .catch(function () {
          if (!cancelled) {
            setOpenRidingFilterRunPace(function (s) {
              return Object.assign({}, s, { loading: false, error: true });
            });
          }
        });
      return function () {
        cancelled = true;
      };
    },
    [filterPageOpen, moimCategory, userId]
  );

  /** 러닝 크루 맞춤 필터 — 전체 사용자 10k 페이스 분포 차트용 */
  var _runDistFetch = useState({ loading: false, error: false, payload: null });
  var openRidingFilterRunDist = _runDistFetch[0];
  var setOpenRidingFilterRunDist = _runDistFetch[1];
  var filterRunDistFetchStartedRef = useRef(false);

  useEffect(
    function () {
      if (filterPageOpen) {
        filterRunDistFetchStartedRef.current = false;
      }
    },
    [filterPageOpen]
  );

  useEffect(
    function () {
      if (!filterPageOpen || moimCategory !== 'RUN') return undefined;
      if (filterRunDistFetchStartedRef.current) return undefined;
      filterRunDistFetchStartedRef.current = true;
      var cancelled = false;
      var api = typeof window !== 'undefined' ? window.runningRankingApi : null;
      var dataApi = typeof window !== 'undefined' ? window.runningRankingData : null;
      if (!api || !dataApi || typeof dataApi.buildPaceDistributionPayload !== 'function') {
        setOpenRidingFilterRunDist({ loading: false, error: true, payload: null });
        return undefined;
      }
      setOpenRidingFilterRunDist(function (s) {
        return Object.assign({}, s, { loading: true, error: false });
      });
      Promise.resolve()
        .then(function () {
          var cached = typeof api.getCachedRows === 'function' ? api.getCachedRows() : null;
          if (cached && cached.length) return { success: true, rows: cached };
          if (typeof api.fetchLeaderboard === 'function') return api.fetchLeaderboard();
          return { success: false, rows: [] };
        })
        .then(function (res) {
          if (cancelled) return;
          if (!res || !res.success || !Array.isArray(res.rows) || !res.rows.length) {
            setOpenRidingFilterRunDist({ loading: false, error: true, payload: null });
            return;
          }
          var payload = dataApi.buildPaceDistributionPayload(res.rows, {
            paceDistance: '10k',
            gender: 'all',
            category: 'Supremo'
          });
          setOpenRidingFilterRunDist({ loading: false, error: false, payload: payload });
        })
        .catch(function () {
          if (!cancelled) {
            setOpenRidingFilterRunDist({ loading: false, error: true, payload: null });
          }
        });
      return function () {
        cancelled = true;
      };
    },
    [filterPageOpen, moimCategory]
  );

  var cellH = compact ? 'h-8' : 'h-10';

  function addRegionFromSelect() {
    var t = resolveOpenRidingFullRegionLabel(filterSidoPick, filterDistrictPick, filterDistrictsForSido);
    if (!t) return;
    if (prefs.activeRegions.indexOf(t) >= 0) {
      setFilterSidoPick('');
      setFilterDistrictPick('');
      return;
    }
    savePrefs({
      activeRegions: prefs.activeRegions.concat([t]),
      preferredLevels: prefs.preferredLevels
    });
    setFilterSidoPick('');
    setFilterDistrictPick('');
  }

  function removeRegion(r) {
    savePrefs({
      activeRegions: prefs.activeRegions.filter(function (x) { return x !== r; }),
      preferredLevels: prefs.preferredLevels
    });
  }

  function toggleLevel(lvl) {
    var next = prefs.preferredLevels.slice();
    var i = next.indexOf(lvl);
    if (i >= 0) next.splice(i, 1);
    else next.push(lvl);
    savePrefs({ activeRegions: prefs.activeRegions, preferredLevels: next });
  }

  /** 맞춤 필터: 지역·관심 레벨(참석 판정 배지) / 능력 패널 분리 — 전체 화면에서는 확인 버튼이 중간에 옴 */
  function renderFilterSettingsBodyParts() {
    var prof = readOpenRidingProfileFtpWeight();
    var ev =
      typeof window !== 'undefined' && typeof window.evaluateGroupRideEligibility === 'function'
        ? window.evaluateGroupRideEligibility
        : null;
    var StelvioDistChart =
      typeof window !== 'undefined' ? window.StelvioRankingDistributionChart : null;
    var baseStats = prof.ok && ev ? ev(prof.ftp, prof.weight, 0) : null;

    var rankPeakEntry = null;
    if (openRidingFilterRankDist.entries && userId) {
      var uidPeak = String(userId);
      var pi;
      for (pi = 0; pi < openRidingFilterRankDist.entries.length; pi++) {
        if (openRidingFilterRankDist.entries[pi].userId === uidPeak) {
          rankPeakEntry = openRidingFilterRankDist.entries[pi];
          break;
        }
      }
    }
    var cuRank = openRidingFilterRankDist.currentUser || rankPeakEntry;
    var peakWeightKg =
      cuRank && Number(cuRank.weightKg) > 0 ? Number(cuRank.weightKg) : prof.weight > 0 ? prof.weight : 0;
    /* 60분 피크 보드(Supabase MV)는 W/kg 만 내려주고 watts=0·weightKg=null 이다 —
       W/kg × 체중으로 60분 파워를 복원해야 FTP 미입력 사용자도 60분 피크 기준 판별이 된다 */
    var peak60Wkg = cuRank && Number(cuRank.wkg) > 0 ? Number(cuRank.wkg) : 0;
    var peak60Watts =
      cuRank && Number(cuRank.watts) > 0
        ? Number(cuRank.watts)
        : peak60Wkg > 0 && peakWeightKg > 0
          ? Math.round(peak60Wkg * peakWeightKg)
          : 0;
    var realisticStats =
      ev && peak60Watts > 0 && peakWeightKg > 0 ? ev(peak60Watts, peakWeightKg, 0) : null;
    var rangePeak =
      openRidingFilterRankDist.startStr && openRidingFilterRankDist.endStr
        ? openRidingFilterRankDist.startStr + ' ~ ' + openRidingFilterRankDist.endStr
        : '';
    var chartRefWkg = realisticStats ? realisticStats.wkg : baseStats ? baseStats.wkg : null;
    var chartRefBadgeTitle = realisticStats ? '나의 60분' : '나의 FTP';
    var chartRefValueNote = realisticStats ? ' (최근 6개월)' : ' (프로필)';

    var isRunMoim = moimCategory === 'RUN';
    var moimCatApiForFilter = typeof window !== 'undefined' ? window.openRidingMoimCategory || {} : {};
    var RUN_LEVEL_OPTIONS_FOR_FILTER =
      moimCatApiForFilter.RUN_LEVEL_OPTIONS && moimCatApiForFilter.RUN_LEVEL_OPTIONS.length
        ? moimCatApiForFilter.RUN_LEVEL_OPTIONS
        : [];
    var runClsFn =
      typeof window !== 'undefined' && typeof window.classifyOpenRidingRunLevelFilter === 'function'
        ? window.classifyOpenRidingRunLevelFilter
        : null;
    var runTierLabelFn =
      typeof window !== 'undefined' && typeof window.getOpenRidingRunTierLevelLabelFromPaceSec === 'function'
        ? window.getOpenRidingRunTierLevelLabelFromPaceSec
        : null;
    var runPaceSec = openRidingFilterRunPace.paceSec;
    var levelOptionsForFilter = isRunMoim ? RUN_LEVEL_OPTIONS_FOR_FILTER : RIDING_LEVEL_OPTIONS;

    var regionAndLevels = (
      <div className="space-y-4 text-left">
        <div>
          <label className="text-xs text-slate-500 block mb-1">활동 지역 추가</label>
          <div className="flex gap-1 flex-wrap items-center" data-open-riding-label="활동지역-시도-구군-선택">
            <select
              className="flex-1 min-w-[120px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
              aria-label="활동 지역 시·도"
              value={filterSidoPick}
              onChange={function (e) { setFilterSidoPick(e.target.value); }}
            >
              <option value="">시·도</option>
              {koreaRegionGroupsForFilterUi.map(function (g) {
                return (
                  <option key={g.sido} value={g.sido}>{g.sido}</option>
                );
              })}
            </select>
            <select
              className="flex-1 min-w-[120px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
              aria-label="활동 지역 구·군"
              value={filterDistrictPick}
              disabled={!filterSidoPick || !filterDistrictsForSido.length}
              onChange={function (e) { setFilterDistrictPick(e.target.value); }}
            >
              <option value="">
                {!filterSidoPick
                  ? '시·도 먼저'
                  : !filterDistrictsForSido.length
                    ? '구·군 없음'
                    : '구·군'}
              </option>
              {filterDistrictsForSido.map(function (d) {
                return <option key={d} value={d}>{d}</option>;
              })}
            </select>
            <button type="button" className="rounded-lg bg-violet-600 text-white px-3 py-1 text-sm shrink-0 hover:bg-violet-700" onClick={addRegionFromSelect}>추가</button>
          </div>
          <ul className="mt-2 flex flex-wrap gap-1">
            {prefs.activeRegions.map(function (r) {
              return (
                <li key={r}>
                  <button type="button" className="text-xs bg-white border border-slate-200 rounded-full px-2 py-0.5" onClick={function () { removeRegion(r); }}>
                    {r} ×
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <span className="text-xs text-slate-500 block mb-1">관심 레벨</span>
          {levelOptionsForFilter.map(function (opt) {
            var on = prefs.preferredLevels.indexOf(opt.value) >= 0;
            var part;
            var badgeTitle;
            if (isRunMoim) {
              part = runClsFn && runPaceSec != null && runPaceSec > 0 ? runClsFn(runPaceSec, opt.value) : null;
              badgeTitle = part
                ? part.comment
                : openRidingFilterRunPace.loading
                  ? '10k 피크 페이스를 불러오는 중입니다.'
                  : '최근 90일 러닝 기록(10k/7k/5k 구간 피크)이 있으면 참석 가능 여부를 표시합니다.';
            } else {
              var wLv = peak60Watts > 0 && peakWeightKg > 0 ? peakWeightKg : prof.weight;
              var refSoloFn =
                typeof window !== 'undefined' && typeof window.getFilterInterestReferenceSoloSpeedKmH === 'function'
                  ? window.getFilterInterestReferenceSoloSpeedKmH
                  : null;
              var intClsFn =
                typeof window !== 'undefined' && typeof window.classifyOpenRidingInterestLevelFilter === 'function'
                  ? window.classifyOpenRidingInterestLevelFilter
                  : null;
              var refSolo =
                refSoloFn && (prof.ok || peak60Watts > 0) && wLv > 0 ? refSoloFn(peak60Watts, prof.ftp, wLv) : null;
              part =
                intClsFn && refSolo != null && refSolo > 0 ? intClsFn(refSolo, opt.value) : null;
              badgeTitle = part
                ? part.comment
                : !prof.ok && !(peak60Watts > 0)
                  ? 'FTP·체중을 입력하면 참조 평지 개인 평속(60분 피크, 없으면 FTP 평속×93%)으로 관심 레벨을 판별합니다.'
                  : '';
            }
            var badgeCls =
              part && part.tier === 'go'
                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300/90'
                : part && part.tier === 'caution'
                  ? 'bg-orange-50 text-orange-900 border border-orange-200/90'
                  : part && part.tier === 'stop'
                    ? 'bg-red-50 text-red-800 border border-red-200/90'
                    : 'bg-slate-100 text-slate-500 border border-slate-200';
            return (
              <div
                key={opt.value}
                className="flex items-center justify-between gap-2 text-sm py-1 pr-0.5"
              >
                <label className="flex items-center gap-2 cursor-pointer min-w-0 flex-1">
                  <input
                    type="checkbox"
                    className="open-riding-filter-level-checkbox h-4 w-4 shrink-0 rounded border-slate-300 accent-violet-600 focus:ring-2 focus:ring-violet-500/35 focus:ring-offset-0 cursor-pointer"
                    checked={on}
                    onChange={function () { toggleLevel(opt.value); }}
                  />
                  <span className="min-w-0">
                    {(opt.label != null && String(opt.label).trim() ? opt.label : opt.value) + ' '}
                    <span className="text-xs text-slate-400">({opt.hint})</span>
                  </span>
                </label>
                <span
                  className={
                    'shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums ' + badgeCls
                  }
                  title={badgeTitle}
                >
                  {part ? part.label : '—'}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );

    var abilityPanel = isRunMoim ? (
      <div className="rounded-xl border border-violet-100 bg-violet-50/40 px-3 py-3 space-y-3 open-riding-filter-ability-panel">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-semibold text-violet-900">나의 페이스 능력 레벨</span>
        </div>
        {openRidingFilterRunPace.loading ? (
          <p className="text-xs text-slate-500 m-0 py-2 text-center">페이스 데이터 불러오는 중…</p>
        ) : openRidingFilterRunPace.error ? (
          <p className="text-xs text-amber-700 m-0 py-2 text-center">
            최근 90일 러닝 기록을 불러오지 못했습니다. 네트워크 후 다시 열어 주세요.
          </p>
        ) : runPaceSec != null ? (
          <>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5 col-span-2 open-riding-filter-ftp-solo-highlight">
                <div className="text-violet-900 text-[10px] font-semibold">
                  {openRidingFilterRunPace.paceLabel || '나의 10k 피크 페이스'}
                </div>
                <div className="font-bold text-violet-950 tabular-nums text-sm">
                  {openRidingFilterRunPace.display || '-'}
                </div>
              </div>
              <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5 col-span-2">
                <div className="text-slate-500 text-[10px]">나의 관심 레벨 구간</div>
                <div className="font-semibold text-slate-800 tabular-nums">
                  {runTierLabelFn ? runTierLabelFn(runPaceSec) : '-'}
                </div>
              </div>
            </div>
            {openRidingFilterRunPace.referenceNote ? (
              <p className="text-[10px] text-slate-500 m-0 leading-snug">
                {openRidingFilterRunPace.referenceNote}
              </p>
            ) : null}
          </>
        ) : (
          <p className="text-xs text-slate-600 m-0 leading-relaxed">
            최근 90일 이내 러닝 기록(10k/7k/5k 구간 피크)이 있으면, 관심 레벨 배지가
            <strong> 10k 피크 페이스</strong> 기준으로 참석 가능 여부를 알려드립니다.
          </p>
        )}
        {openRidingFilterRunDist.loading ? (
          <p className="text-xs text-slate-500 m-0 py-2 text-center">분포 데이터 불러오는 중…</p>
        ) : openRidingFilterRunDist.error ? (
          <p className="text-xs text-amber-700 m-0 py-2 text-center">
            전체 사용자 분포를 불러오지 못했습니다. 네트워크 후 다시 열어 주세요.
          </p>
        ) : StelvioDistChart &&
          openRidingFilterRunDist.payload &&
          openRidingFilterRunDist.payload.entries &&
          openRidingFilterRunDist.payload.entries.length ? (
          <StelvioDistChart
            {...openRidingFilterRunDist.payload}
            runPaceTierBandEnabled={true}
            titleOverride="전체 사용자 10k 페이스 분포"
            pillLabelOverride="전체 · 10k 페이스"
            chartSubNoteOverride={false}
          />
        ) : (
          <p className="text-xs text-slate-500 m-0 py-2 text-center">표시할 분포 데이터가 없습니다.</p>
        )}
      </div>
    ) : (
      <div className="rounded-xl border border-violet-100 bg-violet-50/40 px-3 py-3 space-y-3 open-riding-filter-ability-panel">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-violet-900">나의 항속 능력 레벨</span>
            <span className="text-[10px] text-slate-500 leading-tight text-right">
              관심 레벨 판별: 평지 개인 평속(60분 피크 우선, 없으면 FTP×93%) · 구간은 입문~상급 항속 기준
            </span>
          </div>
          {!prof.ok ? (
            <p className="text-xs text-slate-600 m-0 leading-relaxed">
              {realisticStats ? (
                <>
                  프로필에 <strong>FTP</strong>{prof.weight > 0 ? '' : <>와 <strong>체중</strong></>}을 입력하면 <strong>최대 능력치</strong>가 표시됩니다.
                  관심 레벨 배지는 아래 <strong>60분 피크 평지 평속</strong>으로 판별합니다.
                </>
              ) : (
                <>
                  프로필에 <strong>FTP</strong>와 <strong>체중</strong>을 입력하면, 관심 레벨 배지는
                  <strong> 평지 개인 평속(60분 피크·없으면 FTP 평속×93%)</strong>으로 입문~상급 항속 구간과 비교합니다.
                  아래 분포·그룹 평속은 참고용입니다.
                </>
              )}
            </p>
          ) : null}
          {prof.ok || realisticStats ? (
            <>
              {prof.ok ? (
              <>
              <p className="text-[10px] font-semibold text-violet-800 m-0">최대 능력치 (프로필 FTP·체중)</p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5">
                  <div className="text-slate-500 text-[10px]">FTP</div>
                  <div className="font-semibold text-slate-800 tabular-nums">{prof.ftp} W</div>
                </div>
                <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5">
                  <div className="text-slate-500 text-[10px]">체중</div>
                  <div className="font-semibold text-slate-800 tabular-nums">{prof.weight} kg</div>
                </div>
                <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5 col-span-2 sm:col-span-1">
                  <div className="text-slate-500 text-[10px]">W/kg (FTP)</div>
                  <div className="font-semibold text-violet-800 tabular-nums">
                    {baseStats ? baseStats.wkg.toFixed(2) : '-'}
                  </div>
                </div>
                <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5 col-span-2 sm:col-span-3 open-riding-filter-ftp-solo-highlight">
                  <div className="text-violet-900 text-[10px] font-semibold">
                    평지 개인 평속 (FTP 투입) — 최대 능력치 핵심
                  </div>
                  <div className="font-bold text-violet-950 tabular-nums text-sm">
                    {baseStats ? baseStats.soloSpeed + ' km/h' : '-'}
                  </div>
                </div>
                <div className="rounded-lg bg-white/90 border border-violet-100 px-2 py-1.5 col-span-2 sm:col-span-3">
                  <div className="text-slate-500 text-[10px]">예상 그룹 평속 (×1.2 드래프팅)</div>
                  <div className="font-semibold text-slate-800 tabular-nums">
                    {baseStats ? baseStats.estimatedGroupSpeed + ' km/h' : '-'}
                  </div>
                </div>
              </div>

              </>
              ) : null}
              <p className={'text-[10px] font-semibold text-slate-800 m-0' + (prof.ok ? ' pt-1 border-t border-violet-100/80' : '')}>
                현실 지표 (최근 6개월 · 60분 최대 평균 파워·체중, 랭킹보드와 동일 산출)
                {rangePeak ? (
                  <span className="font-normal text-slate-500"> · {rangePeak}</span>
                ) : null}
              </p>
              {realisticStats ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5">
                    <div className="text-slate-500 text-[10px]">60분 최고 평균 파워</div>
                    <div className="font-semibold text-slate-800 tabular-nums">{peak60Watts} W</div>
                  </div>
                  <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5">
                    <div className="text-slate-500 text-[10px]">체중 (랭킹 산출)</div>
                    <div className="font-semibold text-slate-800 tabular-nums">{peakWeightKg} kg</div>
                  </div>
                  <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5 col-span-2 sm:col-span-1">
                    <div className="text-slate-500 text-[10px]">W/kg (60분 피크)</div>
                    <div className="font-semibold text-indigo-700 tabular-nums">
                      {realisticStats.wkg.toFixed(2)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5 col-span-2 sm:col-span-3 open-riding-filter-realistic-solo-highlight">
                    <div className="text-slate-700 text-[10px] font-semibold">평지 개인 평속 (60분 피크 투입) — 현실 지표 핵심</div>
                    <div className="font-bold text-slate-900 tabular-nums text-sm">
                      {realisticStats.soloSpeed + ' km/h'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/90 border border-slate-200 px-2 py-1.5 col-span-2 sm:col-span-3">
                    <div className="text-slate-500 text-[10px]">예상 그룹 평속 (×1.2)</div>
                    <div className="font-semibold text-slate-800 tabular-nums">
                      {realisticStats.estimatedGroupSpeed + ' km/h'}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500 m-0 leading-snug">
                  이 구간에 반영된 60분 최고 평균 파워 기록이 없거나, 아직 랭킹 데이터에 포함되지 않았습니다.
                  라이딩 로그를 동기화한 뒤 맞춤 설정을 다시 여세요.
                </p>
              )}
              <p className="text-[10px] text-slate-500 m-0 leading-snug">
                관심 레벨 배지는 <strong className="text-slate-600">60분 피크 평지 평속</strong>이 없을 때만
                <strong className="text-slate-600"> FTP 평지 평속의 93%</strong>를 참조 속도로 씁니다.
              </p>
            </>
          ) : null}

          {openRidingFilterRankDist.loading ? (
            <p className="text-xs text-slate-500 m-0 py-2 text-center">분포 데이터 불러오는 중…</p>
          ) : openRidingFilterRankDist.error ? (
            <p className="text-xs text-amber-700 m-0 py-2 text-center">
              전체 사용자 분포를 불러오지 못했습니다. 네트워크 후 다시 열어 주세요.
            </p>
          ) : StelvioDistChart &&
            openRidingFilterRankDist.byCategory &&
            openRidingFilterRankDist.entries &&
            openRidingFilterRankDist.entries.length ? (
            <StelvioDistChart
              entries={openRidingFilterRankDist.entries}
              byCategory={openRidingFilterRankDist.byCategory}
              activeCategory="Supremo"
              duration="60min"
              currentUserId={userId || ''}
              currentUser={openRidingFilterRankDist.currentUser}
              myRankSupremo={openRidingFilterRankDist.myRankSupremo}
              overrideMyWkg={chartRefWkg != null ? chartRefWkg : null}
              overrideReferenceBadgeTitle={chartRefBadgeTitle}
              overrideReferenceValueNote={chartRefValueNote}
              openRidingTierBandWeightKg={
                peakWeightKg > 0 ? peakWeightKg : Number(prof.weight) > 0 ? Number(prof.weight) : null
              }
              titleOverride="전체 사용자 60분 W/kg 분포"
              pillLabelOverride="전체 · 60분 W/kg · 최근 6개월"
              chartSubNoteOverride={false}
            />
          ) : (
            <p className="text-xs text-slate-500 m-0 py-2 text-center">표시할 분포 데이터가 없습니다.</p>
          )}
        </div>
    );

    return { regionAndLevels: regionAndLevels, abilityPanel: abilityPanel };
  }

  function rideParticipantRatio(r) {
    return openRidingRideParticipantRatioShared(r);
  }

  function rideDistanceKm(r) {
    return openRidingRideDistanceKmShared(r);
  }

  function rideListMetaSep() {
    return openRidingMetaSep();
  }

  function openRidingMoimSpectatorBadgeGradeOk() {
    return openRidingSpectatorBadgeGradeOk();
  }

  function isUserParticipantConfirmedForRide(r) {
    return openRidingIsParticipantConfirmedShared(r, userId);
  }

  function isUserWaitlistedForRide(r) {
    return openRidingIsWaitlistedShared(r, userId);
  }

  function canUserApplyOpenRidingDayList(ride) {
    return openRidingCanApplyDayListShared(ride, userId, inviteCheckPhone);
  }

  function renderSelectedDayListPanelTitleIcons(ride) {
    return openRidingRenderSelectedDayListPanelTitleIconsShared(ride, userId, inviteCheckPhone);
  }

  function renderMonthRideListRow(r, extra) {
    return openRidingRenderMonthRideListRowShared(r, extra, {
      userId: userId,
      onSelectRide: onSelectRide,
      inviteCheckPhone: inviteCheckPhone,
      groupPhotoByGroupId: groupPhotoByGroupId,
      workoutInfoById: workoutInfoById
    });
  }

  function renderListSection() {
    return (
      <section
        className={
          (compact ? 'rounded-xl p-3 ' : 'rounded-2xl p-4 ') +
          'border-2 border-slate-400 bg-slate-50/80 shadow-sm open-riding-selected-day-list-panel'
        }
      >
        <h2 className="text-sm font-semibold text-slate-800 mb-2">
          {selectedKey ? formatMdDowFromYmdSeoul(selectedKey) || selectedKey : '날짜를 선택하세요'}
        </h2>
        {!selectedKey ? (
          <p className="text-sm text-slate-400">달력에서 날짜를 탭하면 목록이 표시됩니다.</p>
        ) : ridesForDay.length === 0 ? (
          <p className="text-sm text-slate-400">이 날 등록된 라이딩이 없습니다.</p>
        ) : (
          <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
            {ridesForDay.map(function (r) {
              return renderMonthRideListRow(r, { selectedDayListPanel: true });
            })}
          </ul>
        )}
      </section>
    );
  }

  function renderMyRidesUnifiedSection() {
    var phoneMissing = !!(userId && !String(inviteCheckPhone || '').trim());
    return (
      <>
        <section
          className="rounded-2xl p-3 border-2 border-violet-600 bg-white shadow-sm open-riding-my-rides-panel"
          aria-labelledby="open-riding-my-rides-heading"
        >
          <div className="flex items-center justify-start gap-2 mb-2 flex-wrap">
            <span
              id="open-riding-my-rides-heading"
              role="heading"
              aria-level={2}
              className="text-xs font-bold px-3 py-1.5 rounded-xl border border-violet-200 bg-white text-violet-900 shadow-sm shrink-0 tracking-tight open-riding-my-rides-title-pill"
            >
              [{moimCopy.mySectionTitle}]
            </span>
          </div>
          {!userId ? (
            <p className="text-sm text-slate-400 m-0">
              {moimCopy.isRun
                ? '로그인 후 나의 러닝(주최·초대·참석 확정)을 확인할 수 있습니다.'
                : '로그인 후 나의 라이딩(주최·초대·참석 확정)을 확인할 수 있습니다.'}
            </p>
          ) : (
            <>
              {phoneMissing ? (
                <p className="text-[11px] text-slate-500 m-0 mb-2 leading-snug">
                  프로필·계정에 전화번호를 등록하면 초대받은 라이딩이 목록에 포함됩니다. (내가 주최한 라이딩·초대 없이 참석 확정한 라이딩은 연락처 없이도 표시됩니다.)
                </p>
              ) : null}
              {myRidesUnifiedRows.length === 0 ? (
                <p className="text-sm text-slate-400 m-0">
                  {moimCopy.isRun ? '이번 달 표시할 나의 러닝이 없습니다.' : '이번 달 표시할 나의 라이딩이 없습니다.'}
                </p>
              ) : (
                <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto rounded-lg bg-white">
                  {myRidesUnifiedRows.map(function (row) {
                    return renderMonthRideListRow(row.r, {
                      showRideDate: true,
                      myRidesUnifiedList: true,
                      myRideKind: row.kind,
                    });
                  })}
                </ul>
              )}
            </>
          )}
          <div
            className="mt-2 pt-2 border-t border-slate-200 flex flex-wrap items-center justify-start gap-x-1.5 gap-y-1 text-[10px] sm:text-[11px] text-slate-600 leading-tight open-riding-my-rides-legend"
            role="note"
          >
          <span className="inline-flex items-center gap-1 shrink-0">
            <span className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-orange-500 text-white shadow-sm ring-1 ring-orange-600/30">
              <svg className="h-2 w-2" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
            <span className="text-slate-500">초대됨</span>
          </span>
          <span className="text-slate-300 shrink-0 px-1 select-none" aria-hidden="true">
            |
          </span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <span className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-green-800 text-white shadow-sm ring-1 ring-green-900/40">
              <svg className="h-2 w-2" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
            <span className="text-slate-500">참석확정</span>
          </span>
          <span className="text-slate-300 shrink-0 px-1 select-none" aria-hidden="true">
            |
          </span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <span className="inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-violet-600 text-white shadow-sm ring-1 ring-violet-800/35">
              <svg className="h-2 w-2" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 6L5 8.5L9.5 3.5" />
              </svg>
            </span>
            <span className="text-slate-500">내가주최</span>
          </span>
          </div>
        </section>
        <p className="mt-1.5 ml-1 text-[11px] sm:text-xs text-slate-500 leading-snug">
          {moimCopy.mileageNote}
        </p>
      </>
    );
  }

  if (compact && filterPageOpen) {
    var _filterParts = renderFilterSettingsBodyParts();
    return (
      <div className="open-riding-filter-full-page w-full max-w-lg mx-auto text-left relative z-0">
        <div className="open-riding-create-form-root w-full max-w-lg mx-auto space-y-3 pb-1 text-sm text-slate-700 relative z-0">
          {_filterParts.regionAndLevels}
          <div className="open-riding-bottom-actions">
            <button
              type="button"
              className="open-riding-create-submit open-riding-action-btn h-11 inline-flex items-center justify-center w-full flex-1 px-4 bg-violet-600 text-white rounded-xl font-medium leading-none hover:bg-violet-700"
              onClick={onCloseFilterPage}
            >
              확인
            </button>
          </div>
          {_filterParts.abilityPanel}
        </div>
      </div>
    );
  }

  var calendarTodayYmd = getTodaySeoulYmd();

  return (
    <div className={compact ? 'open-riding-compact w-full max-w-full space-y-3 text-left' : 'open-riding-main max-w-4xl mx-auto p-4 space-y-6'}>
      {!compact ? (
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="open-riding-main-screen-title">{moimCopy.screenTitle}</h1>
          <p className="text-sm text-slate-500">지역·레벨 맞춤 모임 — {userLabel}</p>
        </div>
        <button
          type="button"
          className="rounded-xl bg-violet-600 text-white px-4 py-2 text-sm font-medium shadow hover:bg-violet-700"
          onClick={onOpenCreate}
        >
          라이딩 주최 (+)
        </button>
      </header>
      ) : null}

      <div className={compact ? 'flex flex-col gap-3' : 'grid grid-cols-1 md:grid-cols-3 gap-4'}>
        <section className={(compact ? 'rounded-xl p-3 ' : 'md:col-span-2 rounded-2xl p-4 ') + 'border border-slate-200 bg-white shadow-sm'}>
          <div className="flex items-center justify-between mb-3 gap-2">
            <button type="button" className="open-riding-calendar-nav-btn shrink-0" onClick={function () { setViewMonth(new Date(year, month - 1, 1)); }} aria-label="이전 달">{openRidingCalChevron(-1)}</button>
            <span className="font-semibold text-sm sm:text-base">{year}년 {month + 1}월</span>
            <button type="button" className="open-riding-calendar-nav-btn shrink-0" onClick={function () { setViewMonth(new Date(year, month + 1, 1)); }} aria-label="다음 달">{openRidingCalChevron(1)}</button>
          </div>
          {loadingRides ? (
            <div className="open-riding-loading-wrap">
              <div className="open-riding-loading-spinner" />
              <p className="open-riding-loading-text">모임 로딩 중...</p>
            </div>
          ) : null}
          <div className="grid grid-cols-7 gap-1 text-center text-xs mb-1 font-semibold">
            {['일', '월', '화', '수', '목', '금', '토'].map(function (w) {
              var wc =
                w === '일' ? 'text-red-600' : w === '토' ? 'text-blue-600' : 'text-slate-500';
              return (
                <div key={w} className={wc}>
                  {w}
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-7 gap-1 overflow-visible pt-0.5 open-riding-calendar-grid">
            {days.map(function (cell, idx) {
              var day = cell.day;
              var isNextAdjacent = cell.adjacent === 'next';
              var key = dateKey(cell.y, cell.m, day);
              var isHostDay = hostDateKeys.has(key);
              var hasMatch = matchingDateKeys.has(key);
              var hasAnyRide = allRideDateKeys.has(key);
              var showOtherOnly = !isHostDay && !hasMatch && hasAnyRide;

              /* 다음달 여백 날짜 — 흐리게 표시(클릭하면 모임 목록 표시 + 선택 테두리). 이전달 여백 날짜는
                 아래 일반 셀 로직을 그대로 타서 "이번달 지나간 날짜"와 동일한 디자인으로 표시된다. */
              if (isNextAdjacent) {
                var isSelNext = selectedKey === key;
                var isConfirmedNext = participantConfirmedDateKeys.has(key);
                var hasUnpaidNext = settlementUnpaidDateKeys.has(key);
                return (
                  <button
                    type="button"
                    key={key}
                    onClick={function () { setSelectedKey(key); }}
                    className={
                      cellH + ' rounded-lg text-sm flex items-center justify-center relative overflow-visible opacity-40 transition hover:opacity-60 ' +
                      (isSelNext ? 'font-semibold opacity-100 ' : '')
                    }
                  >
                    {isHostDay ? (
                      <span className="absolute z-[1] rounded-full pointer-events-none border bg-violet-600 border-violet-700/45" style={openRidingCalBadgeCircleStyle} aria-hidden />
                    ) : hasMatch ? (
                      <span className="absolute z-[1] rounded-full pointer-events-none border bg-emerald-400/80 border-emerald-600/40" style={openRidingCalBadgeCircleStyle} aria-hidden />
                    ) : showOtherOnly ? (
                      <span className="absolute z-[1] rounded-full bg-slate-200/60 border border-slate-400/35 pointer-events-none" style={openRidingCalBadgeCircleStyle} aria-hidden />
                    ) : null}
                    {isSelNext ? (
                      <span className="absolute z-[15] rounded-full border-2 border-violet-500 pointer-events-none" style={openRidingCalSelectRingStyle} aria-hidden />
                    ) : null}
                    {isConfirmedNext ? (
                      /* 다음달 여백 날짜도 이번달 날짜와 동일하게 참석 확정 배지를 보여준다 — 데이터는
                         이미 있는데(모임 배지 자체가 이미 표시됨) 이 조기 return 블록에서만 빠져 있던
                         것이라, 이번달 셀과 동일한 배지 위치·크기로 추가한다. */
                      <span
                        className="open-riding-cal-participant-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white/90 bg-green-800"
                        style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% + 11.31px)', transform: 'translate(-50%, -50%)' }}
                        title="참석 확정"
                        aria-hidden
                      >
                        <svg className="block" width={7} height={7} viewBox="0 0 12 12" fill="none" aria-hidden>
                          <path
                            d="M2.5 6L5 8.5L9.5 3.5"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </span>
                    ) : null}
                    {hasUnpaidNext ? (
                      <span
                        className="open-riding-cal-settlement-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white/90 bg-red-600"
                        style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% - 11.31px)', transform: 'translate(-50%, -50%)', fontSize: '8px', fontWeight: 700, lineHeight: 1 }}
                        title="미입금 정산 있음"
                        aria-hidden
                      >
                        ₩
                      </span>
                    ) : null}
                    {openRidingCalCountBadge(rideCountByDateKey[key], false)}
                    <span className={'relative z-10 tabular-nums ' + (isHostDay || hasMatch ? 'text-white font-medium' : 'text-slate-400')}>
                      {day}
                    </span>
                  </button>
                );
              }

              var isPrevAdjacent = cell.adjacent === 'prev';
              var isPastCell = key < calendarTodayYmd;
              var isSel = selectedKey === key;
              var isConfirmedDay = participantConfirmedDateKeys.has(key);
              var hasUnpaidSettlement = settlementUnpaidDateKeys.has(key);
              var isTodayCell = key === calendarTodayYmd;
              /* 오늘 표시(주황 원)가 모임 배지(보라·초록·회색 원)와 같은 셀에서 겹치는 경우 —
                 오늘 표시가 모임 색을 완전히 가리지 않도록 평소보다 30% 더 투명하게 표시한다. */
              var isTodayWithRide = isTodayCell && (isHostDay || hasMatch || showOtherOnly);
              var dayNumClass = 'relative z-10 tabular-nums ';
              if (isPrevAdjacent) {
                /* 이전달 여백 날짜 — 다음달 여백 날짜는 버튼 전체에 opacity-40이 적용되어 숫자도 함께
                   흐려지므로, 색상 클래스만 같으면 실제로는 더 진하게 보인다. 동일한 opacity-40을
                   숫자에도 적용해 육안상 톤을 맞춘다. 모임 색깔 표시(배경)는 그대로 유지.
                   숫자 폰트색은 모임(호스트·매칭) 유무와 무관하게 동일한 톤(slate-400 opacity-40) —
                   구분은 배경 배지 색으로만 표시. */
                dayNumClass += 'text-slate-400 opacity-40';
              } else if (isHostDay) {
                dayNumClass += isPastCell ? 'text-violet-800/55 font-medium' : 'text-white font-semibold drop-shadow-[0_1px_0_rgba(0,0,0,0.2)]';
              } else if (hasMatch) {
                dayNumClass += isPastCell ? 'text-emerald-800/50 font-medium' : 'text-emerald-950 font-semibold';
              } else if (showOtherOnly) {
                dayNumClass += 'text-slate-500 font-medium';
              } else {
                var dowPlain = seoulDowSun0FromYmd(key);
                if (dowPlain === 0) {
                  dayNumClass += isPastCell ? 'text-red-600/55 font-medium' : 'text-red-600 font-semibold';
                } else if (dowPlain === 6) {
                  dayNumClass += isPastCell ? 'text-blue-600/55 font-medium' : 'text-blue-600 font-semibold';
                } else {
                  dayNumClass += 'text-slate-800';
                }
              }
              return (
                <button
                  key={key}
                  type="button"
                  onClick={function () { setSelectedKey(key); }}
                  className={
                    'open-riding-cal-day relative overflow-visible ' + cellH + ' rounded-lg text-sm flex items-center justify-center transition ' +
                    (isTodayCell ? 'open-riding-cal-day--today ' : '') +
                    (isTodayWithRide ? 'open-riding-cal-day--today-with-ride ' : '') +
                    (isSel ? 'font-semibold ' : '') +
                    ' hover:bg-slate-50'
                  }
                >
                  {isSel ? (
                    <span className="absolute z-[15] rounded-full border-2 border-violet-500 pointer-events-none" style={openRidingCalSelectRingStyle} aria-hidden />
                  ) : null}
                  {isHostDay ? (
                    <span
                      className={
                        'absolute z-[1] rounded-full pointer-events-none border ' +
                        (isPastCell
                          ? 'bg-violet-200/45 border-violet-300/40'
                          : 'bg-violet-600 border-violet-700/45')
                      }
                      style={openRidingCalBadgeCircleStyle}
                      aria-hidden
                    />
                  ) : hasMatch ? (
                    <span
                      className={
                        'absolute z-[1] rounded-full pointer-events-none border ' +
                        (isPastCell
                          ? 'bg-emerald-200/45 border-emerald-400/35'
                          : 'bg-emerald-400/80 border-emerald-600/40')
                      }
                      style={openRidingCalBadgeCircleStyle}
                      aria-hidden
                    />
                  ) : showOtherOnly ? (
                    <span
                      className="absolute z-[1] rounded-full bg-slate-200/60 border border-slate-400/35 pointer-events-none"
                      style={openRidingCalBadgeCircleStyle}
                      aria-hidden
                    />
                  ) : null}
                  {isConfirmedDay ? (
                    /* 32px 모임 배지 원(반지름 16px)의 12시~3시 사이 45도 지점 위에 배지 중심을 얹어
                       테두리 선에 절반씩 걸치도록 배치: offset = 16 * cos(45°) ≈ 11.31px */
                    <span
                      className={
                        'open-riding-cal-participant-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white/90 ' +
                        (isPastCell ? 'bg-green-700/60 opacity-90' : 'bg-green-800')
                      }
                      style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% + 11.31px)', transform: 'translate(-50%, -50%)' }}
                      title="참석 확정"
                      aria-hidden
                    >
                      <svg className="block" width={7} height={7} viewBox="0 0 12 12" fill="none" aria-hidden>
                        <path
                          d="M2.5 6L5 8.5L9.5 3.5"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                  ) : null}
                  {hasUnpaidSettlement ? (
                    /* 참석 확정 배지(우상단 45도)와 대칭으로 좌상단 45도 지점에 배치 */
                    <span
                      className={
                        'open-riding-cal-settlement-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white/90 ' +
                        (isPastCell ? 'bg-red-400/75 opacity-90' : 'bg-red-600')
                      }
                      style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% - 11.31px)', transform: 'translate(-50%, -50%)', fontSize: '8px', fontWeight: 700, lineHeight: 1 }}
                      title="미입금 정산 있음"
                      aria-hidden
                    >
                      ₩
                    </span>
                  ) : null}
                  {openRidingCalCountBadge(rideCountByDateKey[key], isPastCell)}
                  <span className={dayNumClass + (isTodayCell ? ' open-riding-cal-today-num' : '')}>{day}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-[10px] sm:text-[11px] text-slate-600 leading-snug open-riding-calendar-legend">
            <div className="flex gap-2 items-center min-w-0">
              <span className="inline-block w-3.5 h-3.5 rounded-full shrink-0 bg-emerald-400/90 border border-emerald-600/25" aria-hidden />
              <span className="font-semibold text-slate-700 min-w-0">참석 가능</span>
            </div>
            <div className="flex gap-2 items-center min-w-0">
              <span className="inline-block w-3.5 h-3.5 rounded-full shrink-0 bg-violet-600 border border-violet-800/30" aria-hidden />
              <span className="font-semibold text-slate-700 min-w-0">내가 주최</span>
            </div>
            <div className="flex gap-2 items-center min-w-0">
              <span className="inline-block w-3.5 h-3.5 rounded-full shrink-0 bg-slate-300/90 border border-slate-400/35" aria-hidden />
              <span className="font-semibold text-slate-700 min-w-0">구경 하기</span>
            </div>
            <div className="flex gap-2 items-center min-w-0">
              <span
                className="open-riding-cal-legend-badge shrink-0 inline-flex items-center justify-center rounded-full bg-green-800 text-white ring-1 ring-white/90 shadow-sm"
                style={{ width: '12px', height: '12px' }}
                aria-hidden
              >
                <svg className="block" width={8} height={8} viewBox="0 0 12 12" fill="none">
                  <path d="M2.5 6L5 8.5L9.5 3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span className="font-semibold text-slate-700 min-w-0 leading-tight">참석 확정</span>
            </div>
            <div className="flex gap-2 items-center min-w-0">
              <span
                className="open-riding-cal-legend-badge shrink-0 inline-flex items-center justify-center rounded-full bg-red-600 text-white ring-1 ring-white/90 shadow-sm"
                style={{ width: '12px', height: '12px', fontSize: '8px', fontWeight: 700, lineHeight: 1 }}
                aria-hidden
              >
                ₩
              </span>
              <span className="font-semibold text-slate-700 min-w-0 leading-tight">미입금 정산</span>
            </div>
          </div>
        </section>

        {compact ? renderListSection() : null}
        {compact ? renderMyRidesUnifiedSection() : null}

        {!compact ? (
        <aside className="rounded-2xl p-4 border border-slate-200 bg-slate-50/80 space-y-4">
          <h2 className="text-sm font-semibold text-slate-700">맞춤 필터 설정</h2>
          {function () {
            var fp = renderFilterSettingsBodyParts();
            return (
              <>
                {fp.regionAndLevels}
                {fp.abilityPanel}
              </>
            );
          }()}
        </aside>
        ) : null}
      </div>

      {!compact ? renderListSection() : null}

      {/* 생성(+) 버튼은 상단 헤더 제목 우측(OpenRidingRoomApp)으로 이동 (2026-10) */}
    </div>
  );
}

/**
 * 클럽/크루 상세 — 이 그룹에서 생성된 모임만 보여주는 캘린더 (관리자 메뉴 박스가 있던 자리).
 * 메인 달력(OpenRidingCalendarMain)과 동일한 그리드·오늘 표시 CSS 클래스를 그대로 재사용해
 * 동일 디자인을 유지하되, 필터·초대·내 라이딩 목록 등 다른 관심사는 들고 오지 않는다.
 */
/* ========== 클럽 챌린지 미션 (클럽 상세 > 라이딩 모임 캘린더 카드 "미션" 탭, 2026-09) ==========
 * - 클럽당 진행 중 미션 1개, 순서대로 수행. 완료는 훈련 저장 직후 서버가 로그로 검증
 *   (assets/js/trainingResultService.js completePendingClubMissionAfterSave · functions/clubMissions.js).
 * - START 시 아래 키로 대기 정보를 남겨 두면 훈련 저장 후 자동 완료 요청이 나간다. */
var CLUB_MISSION_PENDING_KEY = 'stelvio_club_mission_pending';
/** 개인레슨 상세 > START 시 저장 — 훈련 저장 직후 레슨 완료·쿠폰 차감(trainingResultService.js 와 동일 키) */
var CLUB_PT_PENDING_KEY = 'stelvio_club_pt_pending';

/** 개인레슨(PT) Supabase RPC — 로그인 사용자 JWT(권한은 RPC 가 확인) */
function clubPtRpc(fnName, args) {
  var rpcP = typeof window !== 'undefined' && typeof window.stelvioSupabaseRpc === 'function'
    ? Promise.resolve(window.stelvioSupabaseRpc)
    : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
  return rpcP.then(function (rpc) { return rpc(fnName, args || {}); });
}

/** 개인레슨 날짜/시간 입력 — iOS Safari datetime-local 의 기본 최소 폭 때문에 블럭 밖으로 넘치지 않게 폭 고정, 연한 하늘색 바탕 */
var CLUB_PT_DATETIME_INPUT_STYLE = {
  display: 'block',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  background: '#e0f2fe',
  color: '#0f172a',
  WebkitAppearance: 'none',
  appearance: 'none',
  minHeight: '40px'
};

function clubPtYmdSeoul(iso) {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }); } catch (e) { return ''; }
}

function clubPtHmSeoul(iso) {
  try {
    return new Date(iso).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (e) { return ''; }
}

/** 'YYYY-MM-DD' → '2026.11.1' */
function formatClubMissionDate(ymd) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  return m[1] + '.' + Number(m[2]) + '.' + Number(m[3]);
}

function clubMissionTodayYmd() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function clubMissionWorkoutMinutes(w) {
  return Math.round((Number(w && (w.total_seconds || w.totalSeconds || ((w.totalMinutes || 0) * 60))) || 0) / 60);
}

/** 미션 단계의 워크아웃 상세(세그먼트 포함) — STELVIO: apiGetWorkout, 클럽 전용: 클럽 워크아웃 목록에서 */
function loadClubMissionStepWorkout(groupId, step) {
  if (!step) return Promise.resolve(null);
  var wid = String(step.workoutId || '');
  if (step.workoutSource === 'club') {
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    if (typeof svc.fetchClubWorkouts !== 'function') return Promise.resolve(null);
    return svc.fetchClubWorkouts(groupId).then(function (items) {
      return (items || []).find(function (w) { return String(w.id) === wid; }) || null;
    }).catch(function () { return null; });
  }
  if (typeof window === 'undefined' || typeof window.apiGetWorkout !== 'function') return Promise.resolve(null);
  return window.apiGetWorkout(wid).then(function (r) {
    return r && r.success && r.item ? r.item : null;
  }).catch(function () { return null; });
}

/** 번호 칸 색상: 완료 녹색 · 수행할 미션(다음 순서) 오렌지 · 미수행 하늘색 */
/** 미션 워크아웃 난이도 별(1~5) — assets/js/workoutDifficulty.js (아마추어 FTP 2.0~4.0 W/kg 기준) */
function clubMissionStepDifficulty(step) {
  var api = typeof window !== 'undefined' ? window.stelvioWorkoutDifficulty : null;
  if (!api || !step || !Array.isArray(step.segments) || !step.segments.length) return null;
  var r = api.computeWorkoutDifficulty(step.segments);
  return r ? r.stars : null;
}

/** 둥근 모서리 별 — 난이도 개수만큼 채운 별만 표시(빈 별 없음). 색은 미션 번호 색과 동일 */
function ClubMissionDifficultyStars(props) {
  var n = Math.max(0, Math.min(5, Number(props.stars) || 0));
  var color = props.color || '#0369a1';
  var size = props.size || 8;
  var items = [];
  for (var i = 1; i <= n; i++) {
    items.push(
      <svg key={i} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ display: 'block' }}>
        <path
          d="M12 2.8l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 16.8l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"
          fill={color}
          stroke={color}
          strokeWidth="2.4"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <span className="inline-flex items-center mt-0.5" style={{ gap: '1px' }} title={'난이도 ' + n + ' / 5'} aria-label={'난이도 별 ' + n + '개'}>
      {items}
    </span>
  );
}

/** 미션 상태 배지 색 */
function clubMissionPhaseBadge(phase) {
  if (phase === 'current') return { label: '진행 중', bg: '#dcfce7', color: '#15803d', border: '#86efac' };
  if (phase === 'upcoming') return { label: '예정', bg: '#e0f2fe', color: '#0369a1', border: '#7dd3fc' };
  if (phase === 'ended') return { label: '종료', bg: '#f1f5f9', color: '#64748b', border: '#cbd5e1' };
  return null;
}

/** 클럽 미션명 선택 — STELVIO 보라 그라데이션 헤더·둥근 카드형 펼침 목록
 * (카드 section 이 overflow-hidden 이라 떠 있는 드롭다운은 잘릴 수 있어, 아래로 펼쳐 내용을 밀어내는 방식) */
function ClubMissionPicker(props) {
  var missions = props.missions || [];
  var selectedId = String(props.selectedId || '');
  var onSelect = props.onSelect || function () {};
  var _open = useState(false);
  var open = _open[0];
  var setOpen = _open[1];
  var wrapRef = useRef(null);
  useEffect(function () {
    if (!open) return undefined;
    function onDoc(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('touchstart', onDoc, { passive: true });
    return function () {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('touchstart', onDoc);
    };
  }, [open]);
  var sel = missions.find(function (m) { return String(m.id) === selectedId; }) || missions[0] || {};
  function badgeEl(b) {
    return b ? (
      <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: b.bg, color: b.color, border: '1px solid ' + b.border }}>{b.label}</span>
    ) : null;
  }
  return (
    <div ref={wrapRef} className="relative min-w-0 flex-1">
      <button
        type="button"
        className="w-full min-w-0 flex items-center gap-2 rounded-xl bg-white px-3 py-1.5 text-left"
        style={{ border: '1.5px solid #a78bfa', boxShadow: open ? '0 0 0 3px rgba(124,58,237,0.15)' : 'none' }}
        onClick={function () { setOpen(!open); }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {/* 닫힌 상태는 미션명만(상태 배지는 펼친 목록에서만 표시) */}
        <strong className="min-w-0 flex-1 truncate text-slate-800 text-sm">{sel.title || ''}</strong>
        <svg className="shrink-0" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#7c3aed" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <div
          className="mt-1.5 rounded-2xl bg-white overflow-hidden"
          style={{ border: '1px solid #ddd6fe', boxShadow: '0 8px 20px rgba(76, 29, 149, 0.14)' }}
          role="listbox"
        >
          <div className="px-3 py-2 text-[11px] font-bold text-white" style={{ background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)' }}>
            미션 목록
          </div>
          <div className="max-h-64 overflow-y-auto py-1">
            {missions.map(function (m) {
              var isSel = String(m.id) === selectedId;
              var b = clubMissionPhaseBadge(m.phase);
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  className={'w-full text-left px-3 py-2.5 flex items-center gap-2 ' + (isSel ? 'bg-violet-50' : 'bg-white hover:bg-slate-50')}
                  onClick={function () { setOpen(false); if (!isSel) onSelect(m.id); }}
                >
                  <span className="shrink-0 w-4 text-violet-600 font-bold text-sm" aria-hidden="true">{isSel ? '✓' : ''}</span>
                  <span className="min-w-0 flex-1">
                    <span className={'block truncate text-sm ' + (isSel ? 'font-bold text-violet-900' : 'font-medium text-slate-800')}>{m.title}</span>
                    {m.startDate ? (
                      <span className="block text-[11px] text-slate-500 mt-0.5">{formatClubMissionDate(m.startDate)} ~ {formatClubMissionDate(m.endDate)}</span>
                    ) : null}
                  </span>
                  {badgeEl(b)}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function clubMissionStepStyle(state) {
  if (state === 'done') return { background: '#22c55e', color: '#ffffff', border: '1px solid #16a34a' };
  if (state === 'doneLow') return { background: '#d9f99d', color: '#3f6212', border: '1px solid #a3e635' }; // 통과·90~95점 미만: 연한 연두
  if (state === 'failed') return { background: '#fde047', color: '#713f12', border: '1px solid #eab308' }; // 미달성·90점 미만: 노랑(재도전 필요)
  if (state === 'next') return { background: '#f97316', color: '#ffffff', border: '1px solid #ea580c' };
  return { background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd' };
}

/** 워크아웃 요약 문자열(예: WU 10m(55→70%) | 12m@68% | 3 X (6m@80% + 3m@60%) | CD 6m(60→40%)).
 * ftp > 0 이면 % 값을 W 로 환산, 1분 미만은 초(s)로 표기. */
function openRidingFlowSummaryText(workout, ftp) {
  return typeof window !== 'undefined' && typeof window.buildWorkoutFlowSummary === 'function' ? window.buildWorkoutFlowSummary(workout, ftp) : '';
}

/** 그룹세션 워크아웃 요약 + 아령 아이콘(클릭 시 % ↔ 내 FTP W 환산 전환) */
function OpenRidingWorkoutFlowSummary(props) {
  var wkKey = props.workout && props.workout.id != null ? String(props.workout.id) : '';
  var _w = useState(function () {
    return !!(typeof window !== 'undefined' && window.__workoutFlowW && wkKey && window.__workoutFlowW[wkKey]);
  });
  var showW = _w[0];
  var setShowW = _w[1];
  var ftp = typeof window !== 'undefined' && window.currentUser ? Number(window.currentUser.ftp) || 0 : 0;
  var text = openRidingFlowSummaryText(props.workout, showW ? ftp : 0);
  if (!text) return null;
  return (
    <div className="flex items-start gap-2 px-1 pt-1">
      <p className="m-0 flex-1 text-xs text-slate-600 leading-relaxed break-words" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
        {text}
      </p>
      <button
        type="button"
        className="shrink-0 w-7 h-7 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white"
        style={showW ? { background: '#ede9fe', borderColor: '#8b5cf6', color: '#6d28d9' } : { color: '#64748b' }}
        title={ftp > 0 ? (showW ? '% 값으로 보기' : '내 FTP(' + ftp + 'W) 기준 W 값으로 보기') : 'FTP 정보가 없습니다'}
        aria-pressed={showW}
        disabled={!(ftp > 0)}
        onClick={function () {
          var nv = !showW;
          if (typeof window !== 'undefined' && wkKey) { window.__workoutFlowW = window.__workoutFlowW || {}; window.__workoutFlowW[wkKey] = nv; }
          setShowW(nv);
        }}
      >
        <img src={showW ? 'assets/img/power_b.png' : 'assets/img/power_i.png'} alt="파워미터" width="20" height="20" style={{ width: 20, height: 20, objectFit: 'contain' }} />
      </button>
    </div>
  );
}

/**
 * 워크아웃 선택기 — 그룹세션 라이딩 생성 화면의 "STELVIO 워크아웃 / 클럽 전용 워크아웃" 선택기와 동일 마크업.
 * 목록 로드·세그먼트 캐시는 부모(미션 생성 폼)가 한 번만 수행하고 여러 미션 단계가 공유한다.
 */
function ClubMissionWorkoutPicker(props) {
  var lists = props.lists || { gas: [], club: [], loading: false };
  var gasSegs = props.gasSegs || {};
  var selected = props.selected || null;
  var onSelect = props.onSelect || function () {};
  /* 선택된 워크아웃이 없으면 props.defaultTab(미션: 'club') → 없으면 STELVIO */
  var _tab = useState(
    selected && selected.workoutSource ? (selected.workoutSource === 'club' ? 'club' : 'gas') : props.defaultTab === 'club' ? 'club' : 'gas'
  );
  var tab = _tab[0];
  var setTab = _tab[1];
  var items = tab === 'gas' ? lists.gas : lists.club;
  return (
    <div className="mt-2">
      <div className="flex gap-2 mb-2">
        <button
          type="button"
          className={'flex-1 px-3 py-2 rounded-xl border text-sm font-semibold ' + (tab === 'gas' ? 'border-violet-500 bg-violet-50 text-violet-900' : 'border-slate-200 bg-white text-slate-600')}
          onClick={function () { setTab('gas'); }}
        >
          STELVIO 워크아웃
        </button>
        <button
          type="button"
          className={'flex-1 px-3 py-2 rounded-xl border text-sm font-semibold ' + (tab === 'club' ? 'border-violet-500 bg-violet-50 text-violet-900' : 'border-slate-200 bg-white text-slate-600')}
          onClick={function () { setTab('club'); }}
        >
          클럽 전용 워크아웃
        </button>
      </div>
      {lists.loading ? (
        <p className="text-sm text-slate-500 text-center py-4 m-0">불러오는 중…</p>
      ) : (
        <div className="space-y-1 max-h-56 overflow-y-auto border border-slate-200 rounded-xl p-2">
          {items.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-3 m-0">
              {tab === 'gas' ? '등록된 워크아웃이 없습니다.' : '이 클럽에 등록된 전용 워크아웃이 없습니다.'}
            </p>
          ) : (
            items.map(function (w) {
              var wid = String(w.id);
              var isSel = !!selected && selected.workoutId === wid && selected.workoutSource === tab;
              var segsLoading = tab === 'gas' && isSel && gasSegs[wid] === undefined;
              var segs = tab === 'gas' ? gasSegs[wid] || (Array.isArray(w.segments) ? w.segments : []) : Array.isArray(w.segments) ? w.segments : [];
              return (
                <div key={wid} className={'rounded-lg border ' + (isSel ? 'border-violet-500' : 'border-slate-200')}>
                  <button
                    type="button"
                    className={'w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 rounded-lg ' + (isSel ? 'bg-violet-50 text-violet-900 font-semibold' : 'bg-white text-slate-700 hover:bg-slate-50')}
                    onClick={function () { onSelect(w, tab); }}
                  >
                    <span className="truncate">{w.title}</span>
                    <span className="shrink-0 text-xs text-slate-500">{clubMissionWorkoutMinutes(w)}분</span>
                  </button>
                  {isSel ? (
                    <div className="px-2 pb-2">
                      {segsLoading ? (
                        <p className="text-xs text-slate-400 text-center py-3 m-0">그래프 불러오는 중…</p>
                      ) : segs.length > 0 ? (
                        <div
                          className="workout-card__graph"
                          ref={function (el) {
                            if (el && typeof window !== 'undefined' && typeof window.renderSegmentedWorkoutGraph === 'function') {
                              window.renderSegmentedWorkoutGraph(el, segs, { maxHeight: 100 });
                            }
                          }}
                        />
                      ) : (
                        <p className="segmented-workout-graph-empty text-xs text-slate-400 m-0">세그먼트 없음</p>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 클럽 미션 AI 추천 설정 패널 (2026-11-28) — 미션 생성 팝업의 "AI 추천" 모드에서 표시.
 * 설정(챌린지 타겟·적용 대상·난이도 등)을 Claude 에 보내 미션 N개를 설계하고, 확정하면 클럽 전용 워크아웃으로 저장해
 * 미션 단계로 채운다(onApply). 이후 달성·진행은 기존 미션과 동일. 로직: assets/js/clubMissionAi.js
 */
var CLUB_MISSION_AI_TARGETS = [
  { id: 'event', label: '대회·이벤트 완주' },
  { id: 'ftp', label: 'FTP 갱신' },
  { id: 'fitness', label: '체력 향상' },
  { id: 'endurance', label: '장거리 지구력' },
  { id: 'climb', label: '업힐·클라임' },
  { id: 'diet', label: '다이어트' },
  { id: 'custom', label: '직접 입력' }
];
var CLUB_MISSION_AI_FOCUS = ['지구력(Z2)', '템포·스위트스팟', '역치', 'VO2max', '변속·서지'];
var CLUB_MISSION_AI_THEMES = ['윈터챌린지 30', '겨울 FTP 빌드업', '그란폰도 D-30', '봄맞이 체력 다지기'];

function ClubMissionAiPanel(props) {
  var groupId = props.groupId || '';
  var title = props.title || '';
  var startDate = props.startDate || '';
  var endDate = props.endDate || '';
  var count = props.count || 1;
  var onApply = props.onApply || function () {};
  var ai = (typeof window !== 'undefined' && window.stelvioClubMissionAi) || null;
  var prof = ai ? ai.myProfile() : { ftp: 0, weight: 0, wkg: 0, gradeName: '' };

  var _target = useState('fitness');
  var target = _target[0];
  var setTarget = _target[1];
  var _custom = useState('');
  var customText = _custom[0];
  var setCustomText = _custom[1];
  var _evName = useState('');
  var evName = _evName[0];
  var setEvName = _evName[1];
  var _evDate = useState('');
  var evDate = _evDate[0];
  var setEvDate = _evDate[1];
  var _evPick = useState(false);
  var evPick = _evPick[0];
  var setEvPick = _evPick[1];
  var _ftpPct = useState('10');
  var ftpPct = _ftpPct[0];
  var setFtpPct = _ftpPct[1];
  var _scope = useState('group');
  var scope = _scope[0];
  var setScope = _scope[1];
  var _wMin = useState(2.5);
  var wkgMin = _wMin[0];
  var setWkgMin = _wMin[1];
  var _wMax = useState(3.5);
  var wkgMax = _wMax[0];
  var setWkgMax = _wMax[1];
  var _diff = useState('보통');
  var difficulty = _diff[0];
  var setDifficulty = _diff[1];
  var _maxMin = useState(90);
  var maxMin = _maxMin[0];
  var setMaxMin = _maxMin[1];
  var _focus = useState([]);
  var focus = _focus[0];
  var setFocus = _focus[1];
  var _note = useState('');
  var note = _note[0];
  var setNote = _note[1];
  var _busy = useState('');
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _err = useState('');
  var err = _err[0];
  var setErr = _err[1];
  var _draft = useState(null);
  var draft = _draft[0];
  var setDraft = _draft[1];

  function chipCls(on) {
    return 'px-3 py-1.5 rounded-full border text-xs font-semibold ' + (on ? 'border-violet-600 bg-violet-600 text-white' : 'border-slate-200 bg-white text-slate-600');
  }
  function toggleFocus(f) {
    setFocus(function (prev) { return prev.indexOf(f) >= 0 ? prev.filter(function (x) { return x !== f; }) : prev.concat([f]); });
  }
  function targetText() {
    var t = CLUB_MISSION_AI_TARGETS.filter(function (x) { return x.id === target; })[0];
    if (target === 'event') return '대회·이벤트 완주' + (evName.trim() ? ' — ' + evName.trim() : '') + (evDate ? ' (이벤트 날짜 ' + evDate + ')' : '');
    if (target === 'ftp') return 'FTP 약 ' + (Number(ftpPct) || 10) + '% 향상(현재 FTP 기준 단계적 과부하)';
    if (target === 'custom') return customText.trim() || '체력 향상';
    return t ? t.label : '체력 향상';
  }
  function validate() {
    var p = [];
    if (!title.trim()) p.push('위쪽 "테마(미션명)"을 입력해 주세요.');
    if (!startDate || !endDate) p.push('미션 기간을 선택해 주세요.');
    else if (endDate < startDate) p.push('종료일은 시작일 이후여야 합니다.');
    if (target === 'custom' && !customText.trim()) p.push('챌린지 타겟을 직접 입력해 주세요.');
    if (target === 'event' && !evDate) p.push('이벤트 날짜를 선택해 주세요.');
    if (scope === 'personal' && !(prof.ftp > 0)) p.push('내 FTP 가 없습니다. 프로필에서 FTP 를 먼저 입력해 주세요.');
    return p;
  }
  function run() {
    var p = validate();
    if (p.length) { setErr(p.join('\n')); return; }
    setErr('');
    setBusy('설계 준비 중…');
    ai.generate({
      theme: title.trim(), startDate: startDate, endDate: endDate, count: Math.min(count, ai.MAX_STEPS),
      targetText: targetText(), difficulty: difficulty, maxMin: maxMin, focus: focus, note: note.trim(),
      scope: scope, wkgMin: Math.min(wkgMin, wkgMax), wkgMax: Math.max(wkgMin, wkgMax)
    }, function (m) { setBusy(m); })
      .then(function (d) { setDraft(d); })
      .catch(function (e) { setErr((e && e.message) || 'AI 미션 생성에 실패했습니다.'); })
      .then(function () { setBusy(''); });
  }
  function apply() {
    if (!draft) return;
    setErr('');
    setBusy('워크아웃 저장 중…');
    ai.saveAsClubWorkouts(groupId, draft, title.trim(), function (i, n) { setBusy('워크아웃 저장 중 ' + i + '/' + n); })
      .then(function (steps) {
        onApply(steps);
        setDraft(null);
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast('AI 미션 ' + steps.length + '개를 채웠어요. 확인 후 저장해 주세요.', 'success');
      })
      .catch(function (e) { setErr((e && e.message) || '워크아웃 저장에 실패했습니다.'); })
      .then(function () { setBusy(''); });
  }

  var overCap = ai && count > ai.MAX_STEPS;
  var disabled = !!busy;
  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/60 p-3 space-y-3">
      <div>
        <span className="block font-medium text-slate-700 mb-1.5">챌린지 타겟</span>
        <div className="flex flex-wrap gap-1.5">
          {CLUB_MISSION_AI_TARGETS.map(function (t) {
            return <button key={t.id} type="button" className={chipCls(target === t.id)} disabled={disabled} onClick={function () { setTarget(t.id); }}>{t.label}</button>;
          })}
        </div>
        {target === 'custom' ? (
          <input type="text" className="mt-2 w-full border border-slate-300 rounded-lg px-3 py-2 bg-white" maxLength={80} value={customText} placeholder="예: 마라톤 대비 크로스 트레이닝" onChange={function (e) { setCustomText(e.target.value); }} />
        ) : null}
        {target === 'ftp' ? (
          <label className="mt-2 flex items-center gap-2 text-slate-600">
            <span>목표 향상률</span>
            <input type="number" min="1" max="30" inputMode="numeric" className="w-16 border border-slate-300 rounded-lg px-2 py-1.5 bg-white" value={ftpPct} onChange={function (e) { setFtpPct(e.target.value.replace(/[^0-9]/g, '').slice(0, 2)); }} />
            <span>%</span>
          </label>
        ) : null}
        {target === 'event' ? (
          <div className="mt-2 flex items-center gap-2">
            <input type="text" className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-2 bg-white" maxLength={40} value={evName} placeholder="이벤트명 (예: 설악 그란폰도)" onChange={function (e) { setEvName(e.target.value); }} />
            <div className="w-32 shrink-0">
              <StelvioDateFieldButton ymd={evDate} placeholder="이벤트 날짜" ariaLabel="이벤트 날짜" onClick={function () { setEvPick(true); }} />
            </div>
            {evPick ? (
              <StelvioDateTimePickerModal title="이벤트 날짜" ymd={evDate || endDate} minYmd="" onPick={function (y) { setEvDate(y); }} onClose={function () { setEvPick(false); }} />
            ) : null}
          </div>
        ) : null}
      </div>

      <div>
        <span className="block font-medium text-slate-700 mb-1.5">적용 대상</span>
        <div className="flex gap-1.5">
          <button type="button" className={'flex-1 ' + chipCls(scope === 'group')} disabled={disabled} onClick={function () { setScope('group'); }}>그룹</button>
          <button type="button" className={'flex-1 ' + chipCls(scope === 'personal')} disabled={disabled} onClick={function () { setScope('personal'); }}>개인</button>
        </div>
        {scope === 'group' ? (
          <div className="mt-2 rounded-lg bg-white border border-slate-200 p-2.5">
            <div className="flex items-baseline justify-between text-slate-700">
              <span className="text-xs">그룹 W/kg 범위</span>
              <b className="text-sm">{Math.min(wkgMin, wkgMax).toFixed(1)} ~ {Math.max(wkgMin, wkgMax).toFixed(1)}</b>
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span className="text-[11px] text-slate-400 w-6">하한</span>
              <input type="range" min="2" max="4" step="0.1" value={wkgMin} className="flex-1" aria-label="W/kg 하한" onChange={function (e) { setWkgMin(Number(e.target.value)); }} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 w-6">상한</span>
              <input type="range" min="2" max="4" step="0.1" value={wkgMax} className="flex-1" aria-label="W/kg 상한" onChange={function (e) { setWkgMax(Number(e.target.value)); }} />
            </div>
            <p className="m-0 mt-1 text-[11px] text-slate-500">범위 안의 회원이 모두 완주할 수 있게 강도를 맞춥니다(하한 기준). 달성 판정은 각자의 FTP 로 계산돼요.</p>
          </div>
        ) : (
          <div className="mt-2 rounded-lg bg-white border border-slate-200 p-2.5 text-slate-700">
            {prof.ftp > 0 ? (
              <p className="m-0 text-sm">
                내 FTP <b>{prof.ftp}W</b>
                {prof.weight > 0 ? <span> · {prof.weight}kg · <b>{prof.wkg.toFixed(2)} W/kg</b>{prof.gradeName ? ' (' + prof.gradeName + ')' : ''}</span> : null}
              </p>
            ) : (
              <p className="m-0 text-sm text-red-600">FTP 가 설정되어 있지 않아요. 프로필에서 입력해 주세요.</p>
            )}
            <p className="m-0 mt-1 text-[11px] text-slate-500">생성할 때 최근 30일 라이딩 기록(부하·피로 추정)을 분석해 반영합니다.</p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <span className="block font-medium text-slate-700 mb-1.5">난이도</span>
          <div className="flex gap-1">
            {['쉬움', '보통', '도전'].map(function (d) {
              return <button key={d} type="button" className={'flex-1 ' + chipCls(difficulty === d)} disabled={disabled} onClick={function () { setDifficulty(d); }}>{d}</button>;
            })}
          </div>
        </div>
        <div>
          <span className="block font-medium text-slate-700 mb-1.5">1회 최대 시간</span>
          <select className="w-full border border-slate-300 rounded-lg px-2 py-1.5 bg-white" value={maxMin} disabled={disabled} onChange={function (e) { setMaxMin(Number(e.target.value)); }}>
            {[60, 90, 120, 150, 180].map(function (m) { return <option key={m} value={m}>{m}분 이내</option>; })}
          </select>
        </div>
      </div>

      <div>
        <span className="block font-medium text-slate-700 mb-1.5">중점 훈련 <span className="text-xs font-normal text-slate-400">(선택 · 비우면 AI가 판단)</span></span>
        <div className="flex flex-wrap gap-1.5">
          {CLUB_MISSION_AI_FOCUS.map(function (f) {
            return <button key={f} type="button" className={chipCls(focus.indexOf(f) >= 0)} disabled={disabled} onClick={function () { toggleFocus(f); }}>{f}</button>;
          })}
        </div>
        <textarea className="mt-2 w-full border border-slate-300 rounded-lg px-3 py-2 bg-white text-sm" rows={2} maxLength={200} value={note} placeholder="추가 요청 (예: 주말 회차는 길게, 마지막은 가볍게)" onChange={function (e) { setNote(e.target.value); }} />
      </div>

      {overCap ? <p className="m-0 text-xs text-amber-700">AI 추천은 한 번에 최대 {ai.MAX_STEPS}개까지 만들어요. 초과분은 직접 추가해 주세요.</p> : null}
      {err ? <p className="m-0 text-sm text-red-600 whitespace-pre-line">{err}</p> : null}

      {draft ? (
        <div className="space-y-2">
          <p className="m-0 text-sm text-slate-700 leading-relaxed">{draft.summary}</p>
          <div className="max-h-64 overflow-y-auto space-y-1.5 pr-0.5">
            {draft.workouts.map(function (wk, i) {
              return (
                <div key={i} className="rounded-lg bg-white border border-slate-200 p-2">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 w-6 h-6 rounded-md bg-violet-100 text-violet-800 text-xs font-bold inline-flex items-center justify-center">{i + 1}</span>
                    <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800">{wk.name}</span>
                    <span className="shrink-0 text-xs text-slate-500">{Math.round(wk.seconds / 60)}분 · TSS {wk.tss}</span>
                  </div>
                  <div className="workout-card__graph mt-1" ref={function (el) { if (el && typeof window !== 'undefined' && typeof window.renderSegmentedWorkoutGraph === 'function') window.renderSegmentedWorkoutGraph(el, wk.segments, { maxHeight: 56 }); }} />
                  <p className="m-0 mt-1 text-[11px] text-slate-500 break-words">{wk.flow}</p>
                </div>
              );
            })}
          </div>
          <div className="flex gap-2">
            <button type="button" className="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold" disabled={disabled} onClick={run}>다시 생성</button>
            <button type="button" className="flex-1 px-3 py-2 rounded-xl bg-violet-600 text-white text-sm font-bold disabled:opacity-60" disabled={disabled} onClick={apply}>{busy && busy.indexOf('저장') >= 0 ? busy : '이 구성으로 적용'}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="w-full px-3 py-2.5 rounded-xl bg-violet-600 text-white text-sm font-bold disabled:opacity-60" disabled={disabled} onClick={run}>
          {busy ? busy : '✦ AI로 미션 ' + Math.min(count, ai ? ai.MAX_STEPS : count) + '개 만들기'}
        </button>
      )}
    </div>
  );
}

/** 미션 생성·수정 팝업 — 미션명, 기간(시작일·종료일), 미션 개수만큼 워크아웃 선택 */
function ClubMissionFormModal(props) {
  var groupId = props.groupId || '';
  var initial = props.mission || null;
  var onClose = props.onClose || function () {};
  var onSaved = props.onSaved || function () {};

  var _title = useState(initial ? initial.title : '');
  var title = _title[0];
  var setTitle = _title[1];
  var _start = useState(initial ? initial.startDate : '');
  var startDate = _start[0];
  var setStartDate = _start[1];
  var _end = useState(initial ? initial.endDate : '');
  var endDate = _end[0];
  var setEndDate = _end[1];
  /** 미션 기간 캘린더 팝업: 'start' | 'end' | '' */
  var _mdp = useState('');
  var missionDatePick = _mdp[0];
  var setMissionDatePick = _mdp[1];
  var _steps = useState(function () {
    return initial && Array.isArray(initial.steps) && initial.steps.length
      ? initial.steps.map(function (s) { return Object.assign({}, s); })
      : [null];
  });
  var steps = _steps[0];
  var setSteps = _steps[1];
  var _openIdx = useState(-1);
  var openIdx = _openIdx[0];
  var setOpenIdx = _openIdx[1];
  var _lists = useState({ gas: [], club: [], loading: true });
  var lists = _lists[0];
  var setLists = _lists[1];
  var _gasSegs = useState({});
  var gasSegs = _gasSegs[0];
  var setGasSegs = _gasSegs[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _err = useState('');
  var err = _err[0];
  var setErr = _err[1];
  /** 작성 방식: 'manual'(기존) | 'ai'(Claude 추천 — 환경설정에 Claude API 키가 있을 때만) */
  var _mmode = useState('manual');
  var missionMode = _mmode[0];
  var setMissionMode = _mmode[1];
  var _aiKey = useState(false);
  var aiKeyOk = _aiKey[0];
  var setAiKeyOk = _aiKey[1];
  useEffect(function () {
    var ai = typeof window !== 'undefined' && window.stelvioClubMissionAi;
    if (!ai) return undefined;
    var alive = true;
    ai.ready().then(function () { if (alive) setAiKeyOk(ai.hasKey()); });
    return function () { alive = false; };
  }, []);

  useEffect(function () {
    var cancelled = false;
    var gasPromise =
      typeof window !== 'undefined' && typeof window.apiGetWorkouts === 'function'
        ? window.apiGetWorkouts().then(function (r) { return r && r.success && Array.isArray(r.items) ? r.items : []; }).catch(function () { return []; })
        : Promise.resolve([]);
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    var clubPromise =
      groupId && typeof svc.fetchClubWorkouts === 'function'
        ? svc.fetchClubWorkouts(groupId).catch(function () { return []; })
        : Promise.resolve([]);
    Promise.all([gasPromise, clubPromise]).then(function (res) {
      /* 클럽 전용은 서버가 최신 작성순(created_at DESC) — 미션 선택기에서는 최신 작성이 맨 뒤로 */
      if (!cancelled) setLists({ gas: res[0] || [], club: (res[1] || []).slice().reverse(), loading: false });
    });
    return function () { cancelled = true; };
  }, [groupId]);

  /** 미션 개수 입력 중 문자열 — 빈 칸(모든 자리 삭제)도 허용하고, 칸을 벗어나면 실제 개수로 되돌린다 */
  var _countDraft = useState(null);
  var countDraft = _countDraft[0];
  var setCountDraft = _countDraft[1];

  function onCountInput(v) {
    var raw = String(v == null ? '' : v).replace(/[^0-9]/g, '').slice(0, 2);
    if (raw !== '' && Number(raw) > 60) raw = '60';
    setCountDraft(raw);
    if (raw !== '' && Number(raw) >= 1) setCount(raw);
  }

  /*
   * 개수를 줄였다 늘려도(예: 15 → 입력 중 "3" → "30") 이미 지정한 워크아웃이 사라지지 않도록
   * 지정 내역을 보관해 두고, 늘어난 칸은 보관분 → 없으면 빈 칸(워크아웃 선택)으로 채운다.
   */
  var stepsBankRef = useRef([]);
  useEffect(function () {
    var bank = stepsBankRef.current.slice();
    for (var bi = 0; bi < steps.length; bi++) bank[bi] = steps[bi];
    stepsBankRef.current = bank;
  }, [steps]);

  function setCount(nRaw) {
    var n = Math.max(1, Math.min(60, Math.floor(Number(nRaw) || 1)));
    setSteps(function (prev) {
      var bank = stepsBankRef.current.slice();
      for (var pi = 0; pi < prev.length; pi++) bank[pi] = prev[pi];
      stepsBankRef.current = bank;
      var next = [];
      for (var i = 0; i < n; i++) next.push(bank[i] != null ? bank[i] : null);
      return next;
    });
    setOpenIdx(-1);
  }

  function selectWorkout(idx, w, source) {
    var wid = String(w.id);
    setSteps(function (prev) {
      var next = prev.slice();
      next[idx] = {
        workoutId: wid,
        workoutSource: source,
        title: String(w.title || ''),
        totalSeconds: Math.round(Number(w.total_seconds || w.totalSeconds || ((w.totalMinutes || 0) * 60)) || 0)
      };
      return next;
    });
    if (source === 'gas' && gasSegs[wid] === undefined && typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function') {
      window.apiGetWorkout(wid).then(function (r) {
        var segs = r && r.success && r.item && Array.isArray(r.item.segments) ? r.item.segments : [];
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = segs; return o; });
      }).catch(function () {
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = []; return o; });
      });
    }
  }

  function submit() {
    var problems = [];
    if (!title.trim()) problems.push('미션명을 입력해 주세요.');
    if (!startDate || !endDate) problems.push('미션 기간(시작일·종료일)을 선택해 주세요.');
    else if (endDate < startDate) problems.push('종료일은 시작일 이후여야 합니다.');
    var missing = [];
    steps.forEach(function (s, i) { if (!s) missing.push(i + 1); });
    if (missing.length) problems.push(missing.join(', ') + '번 미션의 워크아웃을 선택해 주세요.');
    if (problems.length) {
      setErr(problems.join('\n'));
      return;
    }
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    if (typeof svc.saveClubMission !== 'function') {
      setErr('미션을 저장할 수 없습니다. 잠시 후 다시 시도해 주세요.');
      return;
    }
    setBusy(true);
    setErr('');
    var savePayload = { title: title.trim(), startDate: startDate, endDate: endDate, steps: steps };
    if (initial && initial.id) savePayload.missionId = String(initial.id); // 수정 — 없으면 새 미션 생성
    svc.saveClubMission(groupId, savePayload)
      .then(function (res) { onSaved(res); })
      .catch(function (e) { setErr((e && e.message) || '미션 저장에 실패했습니다.'); })
      .then(function () { setBusy(false); });
  }

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 flex items-end sm:items-center justify-center"
      style={{ zIndex: 100001 /* 하단 글래스 네비(99999) 위 */, background: 'rgba(15, 23, 42, 0.55)' }}
      role="dialog"
      aria-modal="true"
      onClick={function (e) { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col" style={{ maxHeight: '92vh' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-base font-bold text-slate-800 m-0">{initial ? '미션 수정' : '미션 생성'}</h3>
          <button type="button" className="text-2xl leading-none text-slate-400 px-2" onClick={onClose} disabled={busy} aria-label="닫기">&times;</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4 text-sm">
          {!initial ? (
            <div>
              <div className="flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="미션 작성 방식">
                <button type="button" role="tab" aria-selected={missionMode === 'manual'} className={'flex-1 px-3 py-1.5 rounded-lg text-sm font-semibold ' + (missionMode === 'manual' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500')} onClick={function () { setMissionMode('manual'); }}>기존 방식</button>
                <button type="button" role="tab" aria-selected={missionMode === 'ai'} disabled={!aiKeyOk} className={'flex-1 px-3 py-1.5 rounded-lg text-sm font-semibold ' + (missionMode === 'ai' ? 'bg-violet-600 text-white shadow-sm' : aiKeyOk ? 'text-violet-700' : 'text-slate-400 cursor-not-allowed')} onClick={function () { if (aiKeyOk) setMissionMode('ai'); }}>✦ AI 추천</button>
              </div>
              {!aiKeyOk ? (
                <p className="m-0 mt-1.5 text-xs text-slate-500">
                  AI 추천은 환경설정에 Claude API 키를 저장하면 켜져요.{' '}
                  <button type="button" className="underline text-violet-700" onClick={function () { if (typeof window.openSettingsModal === 'function') { onClose(); window.openSettingsModal(); } }}>환경설정 열기</button>
                </p>
              ) : null}
            </div>
          ) : null}
          <label className="block">
            <span className="block font-medium text-slate-700 mb-1">{missionMode === 'ai' ? '테마(미션명) *' : '미션명 *'}</span>
            <input
              type="text"
              className="w-full border border-slate-300 rounded-lg px-3 py-2"
              value={title}
              maxLength={100}
              placeholder="예: 겨울 FTP 빌드업 챌린지"
              onChange={function (e) { setTitle(e.target.value); }}
            />
          {missionMode === 'ai' ? (
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {CLUB_MISSION_AI_THEMES.map(function (t) {
                  return <button key={t} type="button" className="px-2.5 py-1 rounded-full border border-slate-200 bg-white text-xs text-slate-600" onClick={function () { setTitle(t); }}>{t}</button>;
                })}
              </div>
            ) : null}
          </label>
          <div>
            <span className="block font-medium text-slate-700 mb-1">미션 기간 *</span>
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <StelvioDateFieldButton ymd={startDate} placeholder="시작일" ariaLabel="시작일" onClick={function () { setMissionDatePick('start'); }} />
              </div>
              <span className="text-slate-400">~</span>
              <div className="flex-1 min-w-0">
                <StelvioDateFieldButton ymd={endDate} placeholder="종료일" ariaLabel="종료일" onClick={function () { setMissionDatePick('end'); }} />
              </div>
            </div>
            {missionDatePick ? (
              <StelvioDateTimePickerModal
                title={missionDatePick === 'start' ? '미션 시작일' : '미션 종료일'}
                ymd={missionDatePick === 'start' ? startDate : endDate || startDate}
                minYmd={missionDatePick === 'end' ? startDate : ''}
                onPick={function (ymd) {
                  if (missionDatePick === 'start') {
                    setStartDate(ymd);
                    if (endDate && endDate < ymd) setEndDate(ymd);
                  } else {
                    setEndDate(ymd);
                  }
                }}
                onClose={function () { setMissionDatePick(''); }}
              />
            ) : null}
          </div>
          <label className="block">
            <span className="block font-medium text-slate-700 mb-1">미션 개수 *</span>
            <input
              type="number"
              min="1"
              max="60"
              inputMode="numeric"
              className="w-24 border border-slate-300 rounded-lg px-3 py-2"
              value={countDraft != null ? countDraft : String(steps.length)}
              onChange={function (e) { onCountInput(e.target.value); }}
              onBlur={function () { setCountDraft(null); }}
            />
          </label>
          {missionMode === 'ai' ? (
            <ClubMissionAiPanel
              groupId={groupId}
              title={title}
              startDate={startDate}
              endDate={endDate}
              count={steps.length}
              onApply={function (newSteps) { setSteps(newSteps); setOpenIdx(-1); setCountDraft(null); }}
            />
          ) : null}
          <div className="space-y-2" style={missionMode === 'ai' && !steps.some(function (x) { return !!x; }) ? { display: 'none' } : undefined}>
            {steps.map(function (s, i) {
              var open = openIdx === i;
              return (
                <div key={i} className="rounded-xl border border-slate-200 p-2">
                  <button
                    type="button"
                    className="w-full flex items-center gap-2 text-left"
                    onClick={function () { setOpenIdx(open ? -1 : i); }}
                  >
                    <span className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center text-sm font-bold" style={clubMissionStepStyle(s ? 'done' : 'todo')}>{i + 1}</span>
                    <span className={'flex-1 truncate ' + (s ? 'text-slate-800 font-medium' : 'text-slate-400')}>
                      {s ? s.title + ' (' + Math.round((s.totalSeconds || 0) / 60) + '분)' : '워크아웃 선택'}
                    </span>
                    <span className="shrink-0 text-slate-400 text-xs">{open ? '닫기 ▲' : '선택 ▼'}</span>
                  </button>
                  {open ? (
                    <ClubMissionWorkoutPicker
                      lists={lists}
                      gasSegs={gasSegs}
                      selected={s}
                      defaultTab="club"
                      onSelect={function (w, source) { selectWorkout(i, w, source); }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
          {err ? <p className="text-sm text-red-600 whitespace-pre-line m-0">{err}</p> : null}
        </div>
        <div className="flex gap-2 px-4 py-3 border-t border-slate-200">
          <button type="button" className="flex-1 h-11 rounded-xl border border-slate-300 text-slate-700 font-medium" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button type="button" className="flex-1 h-11 rounded-xl bg-violet-600 text-white font-medium disabled:opacity-50" onClick={submit} disabled={busy}>
            {busy ? '저장 중…' : initial ? '저장' : '생성'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 개인레슨 지정 팝업 (미션 생성 화면 방식) — 사용자(PT 쿠폰 > 0 멤버) 선택, 일정 개수(≤ 보유 쿠폰),
 * 일정마다 워크아웃(STELVIO/클럽 전용) + 날짜/시간 선택. 저장: RPC fn_save_club_pt_lessons.
 */
function ClubPtLessonFormModal(props) {
  var groupId = props.groupId || '';
  var onClose = props.onClose || function () {};
  var onSaved = props.onSaved || function () {};

  var _members = useState({ list: [], loading: true, error: '' });
  var members = _members[0];
  var setMembers = _members[1];
  var _memberUid = useState('');
  var memberUid = _memberUid[0];
  var setMemberUid = _memberUid[1];
  var _slots = useState([{ workout: null, at: '' }]);
  var slots = _slots[0];
  var setSlots = _slots[1];
  var _countDraft = useState(null);
  var countDraft = _countDraft[0];
  var setCountDraft = _countDraft[1];
  var _openIdx = useState(-1);
  var openIdx = _openIdx[0];
  var setOpenIdx = _openIdx[1];
  var _lists = useState({ gas: [], club: [], loading: true });
  var lists = _lists[0];
  var setLists = _lists[1];
  var _gasSegs = useState({});
  var gasSegs = _gasSegs[0];
  var setGasSegs = _gasSegs[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _err = useState('');
  var err = _err[0];
  var setErr = _err[1];

  useEffect(function () {
    var cancelled = false;
    clubPtRpc('fn_club_pt_coupons', { p_group_id: String(groupId) })
      .then(function (res) {
        if (cancelled) return;
        if (!res || res.success !== true) throw new Error((res && res.error) || '멤버 목록을 불러오지 못했습니다.');
        var list = (res.members || []).filter(function (m) { return Number(m.coupons) > 0; });
        setMembers({ list: list, loading: false, error: '' });
      })
      .catch(function (e) {
        if (!cancelled) setMembers({ list: [], loading: false, error: (e && e.message) || '멤버 목록을 불러오지 못했습니다.' });
      });
    var gasPromise =
      typeof window !== 'undefined' && typeof window.apiGetWorkouts === 'function'
        ? window.apiGetWorkouts().then(function (r) { return r && r.success && Array.isArray(r.items) ? r.items : []; }).catch(function () { return []; })
        : Promise.resolve([]);
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    var clubPromise =
      groupId && typeof svc.fetchClubWorkouts === 'function'
        ? svc.fetchClubWorkouts(groupId).catch(function () { return []; })
        : Promise.resolve([]);
    Promise.all([gasPromise, clubPromise]).then(function (r) {
      /* 클럽 전용: 최신 작성이 맨 뒤로(서버는 created_at DESC) */
      if (!cancelled) setLists({ gas: r[0] || [], club: (r[1] || []).slice().reverse(), loading: false });
    });
    return function () { cancelled = true; };
  }, [groupId]);

  var selectedMember = members.list.find(function (m) { return String(m.userId) === String(memberUid); }) || null;
  var maxCount = selectedMember ? Math.max(1, Math.min(60, Number(selectedMember.coupons) || 1)) : 60;

  function setCount(nRaw) {
    var n = Math.max(1, Math.min(maxCount, Math.floor(Number(nRaw) || 1)));
    setSlots(function (prev) {
      var next = prev.slice(0, n);
      while (next.length < n) next.push({ workout: null, at: '' });
      return next;
    });
    setOpenIdx(-1);
  }

  function onCountInput(v) {
    var raw = String(v == null ? '' : v).replace(/[^0-9]/g, '').slice(0, 2);
    if (raw !== '' && Number(raw) > maxCount) raw = String(maxCount);
    setCountDraft(raw);
    if (raw !== '' && Number(raw) >= 1) setCount(raw);
  }

  function onMemberChange(uid) {
    setMemberUid(uid);
    var m = members.list.find(function (x) { return String(x.userId) === String(uid); });
    var cap = m ? Math.max(1, Number(m.coupons) || 1) : 60;
    setSlots(function (prev) { return prev.length > cap ? prev.slice(0, cap) : prev; });
  }

  function selectWorkout(idx, w, source) {
    var wid = String(w.id);
    setSlots(function (prev) {
      var next = prev.slice();
      next[idx] = Object.assign({}, next[idx], {
        workout: {
          workoutId: wid,
          workoutSource: source,
          title: String(w.title || ''),
          totalSeconds: Math.round(Number(w.total_seconds || w.totalSeconds || ((w.totalMinutes || 0) * 60)) || 0)
        }
      });
      return next;
    });
    setOpenIdx(-1);
    if (source === 'gas' && gasSegs[wid] === undefined && typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function') {
      window.apiGetWorkout(wid).then(function (r) {
        var segs = r && r.success && r.item && Array.isArray(r.item.segments) ? r.item.segments : [];
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = segs; return o; });
      }).catch(function () {
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = []; return o; });
      });
    }
  }

  /** 날짜/시간 선택 팝업이 열린 일정 번호(-1: 닫힘) */
  var _datePick = useState(-1);
  var datePickIdx = _datePick[0];
  var setDatePickIdx = _datePick[1];

  function setSlotAt(idx, v) {
    setSlots(function (prev) {
      var next = prev.slice();
      next[idx] = Object.assign({}, next[idx], { at: v });
      return next;
    });
  }

  function submit() {
    var problems = [];
    if (!selectedMember) problems.push('사용자를 선택해 주세요.');
    var missingW = [];
    var missingT = [];
    slots.forEach(function (sl, i) {
      if (!sl.workout) missingW.push(i + 1);
      if (!sl.at) missingT.push(i + 1);
    });
    if (missingW.length) problems.push(missingW.join(', ') + '번 일정의 워크아웃을 선택해 주세요.');
    if (missingT.length) problems.push(missingT.join(', ') + '번 일정의 날짜/시간을 선택해 주세요.');
    if (problems.length) {
      setErr(problems.join('\n'));
      return;
    }
    var lessons = slots.map(function (sl) {
      var d = new Date(sl.at);
      return {
        workoutId: sl.workout.workoutId,
        workoutSource: sl.workout.workoutSource,
        title: sl.workout.title,
        totalSeconds: sl.workout.totalSeconds,
        scheduledAt: isNaN(d.getTime()) ? sl.at : d.toISOString()
      };
    });
    setBusy(true);
    setErr('');
    clubPtRpc('fn_save_club_pt_lessons', { p_group_id: String(groupId), p_user_uid: String(memberUid), p_lessons: lessons })
      .then(function (res) {
        if (!res || res.success !== true) throw new Error((res && res.error) || '개인레슨 저장에 실패했습니다.');
        onSaved();
      })
      .catch(function (e) { setErr((e && e.message) || '개인레슨 저장에 실패했습니다.'); })
      .then(function () { setBusy(false); });
  }

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 flex items-end sm:items-center justify-center"
      style={{ zIndex: 100001 /* 하단 글래스 네비(99999) 위 */, background: 'rgba(15, 23, 42, 0.55)' }}
      role="dialog"
      aria-modal="true"
      onClick={function (e) { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col" style={{ maxHeight: '92vh' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-base font-bold text-slate-800 m-0">개인레슨 지정</h3>
          <button type="button" className="text-2xl leading-none text-slate-400 px-2" onClick={onClose} disabled={busy} aria-label="닫기">&times;</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4 text-sm">
          <label className="block">
            <span className="block font-medium text-slate-700 mb-1">사용자 선택 *</span>
            {members.loading ? (
              <p className="text-slate-400 m-0">멤버 불러오는 중…</p>
            ) : members.error ? (
              <p className="text-red-600 m-0">{members.error}</p>
            ) : members.list.length === 0 ? (
              <p className="text-slate-500 m-0">개인PT 쿠폰이 있는 멤버가 없습니다. 멤버 프로필 팝업에서 쿠폰 수를 입력해 주세요.</p>
            ) : (
              <select
                className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white"
                value={memberUid}
                onChange={function (e) { onMemberChange(e.target.value); }}
              >
                <option value="">멤버를 선택하세요</option>
                {members.list.map(function (m) {
                  return <option key={m.userId} value={m.userId}>{m.name} (쿠폰 {m.coupons}개)</option>;
                })}
              </select>
            )}
          </label>
          <label className="block">
            <span className="block font-medium text-slate-700 mb-1">
              일정수립 개수 *{selectedMember ? <span className="text-slate-400 font-normal"> (최대 {maxCount}개 · 보유 쿠폰)</span> : null}
            </span>
            <input
              type="number"
              min="1"
              max={maxCount}
              inputMode="numeric"
              className="w-24 border border-slate-300 rounded-lg px-3 py-2"
              value={countDraft != null ? countDraft : String(slots.length)}
              onChange={function (e) { onCountInput(e.target.value); }}
              onBlur={function () { setCountDraft(null); }}
            />
          </label>
          <div className="space-y-2">
            {slots.map(function (sl, i) {
              var open = openIdx === i;
              var w = sl.workout;
              return (
                <div key={i} className="rounded-xl border border-slate-200 p-2 space-y-2 min-w-0 overflow-hidden">
                  <button
                    type="button"
                    className="w-full flex items-center gap-2 text-left"
                    onClick={function () { setOpenIdx(open ? -1 : i); }}
                  >
                    <span className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center text-sm font-bold" style={{ background: w ? '#0ea5e9' : '#e0f2fe', color: w ? '#fff' : '#0369a1' }}>{i + 1}</span>
                    <span className={'flex-1 truncate ' + (w ? 'text-slate-800 font-medium' : 'text-slate-400')}>
                      {w ? w.title + ' (' + Math.round((w.totalSeconds || 0) / 60) + '분)' : '워크아웃 선택'}
                    </span>
                    <span className="shrink-0 text-slate-400 text-xs">{open ? '닫기 ▲' : '선택 ▼'}</span>
                  </button>
                  {open ? (
                    <ClubMissionWorkoutPicker
                      lists={lists}
                      gasSegs={gasSegs}
                      selected={w}
                      defaultTab="club"
                      onSelect={function (wk, source) { selectWorkout(i, wk, source); }}
                    />
                  ) : null}
                  <StelvioDateFieldButton
                    tone="sky"
                    ymd={sl.at ? sl.at.slice(0, 10) : ''}
                    hm={sl.at ? sl.at.slice(11, 16) : ''}
                    placeholder="날짜와 시간 선택"
                    ariaLabel={(i + 1) + '번 일정 날짜/시간'}
                    onClick={function () { setDatePickIdx(i); }}
                  />
                </div>
              );
            })}
          </div>
          {datePickIdx >= 0 && slots[datePickIdx] ? (
            <StelvioDateTimePickerModal
              withTime
              title={(datePickIdx + 1) + '번 일정 날짜와 시간'}
              ymd={slots[datePickIdx].at ? slots[datePickIdx].at.slice(0, 10) : ''}
              hm={slots[datePickIdx].at ? slots[datePickIdx].at.slice(11, 16) : ''}
              onPick={function (ymd, hm) { setSlotAt(datePickIdx, ymd + 'T' + hm); }}
              onClose={function () { setDatePickIdx(-1); }}
            />
          ) : null}
          {err ? <p className="text-sm text-red-600 whitespace-pre-line m-0">{err}</p> : null}
        </div>
        <div className="flex gap-2 px-4 py-3 border-t border-slate-200">
          <button type="button" className="flex-1 h-11 rounded-xl border border-slate-300 text-slate-700 font-medium" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button type="button" className="flex-1 h-11 rounded-xl bg-sky-500 text-white font-medium disabled:opacity-50" onClick={submit} disabled={busy}>
            {busy ? '저장 중…' : '저장'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 스텔비오 스타일 날짜(+시간) 선택 팝업 — 라이딩 생성 > 날짜 선택 캘린더와 같은 디자인.
 * withTime: 시·분(5분 단위) 선택 + 확인 버튼, 아니면 날짜를 누르는 즉시 선택.
 * @param {{ ymd: string, hm?: string, withTime?: boolean, minYmd?: string, title?: string,
 *   onPick: (ymd: string, hm: string) => void, onClose: () => void }} props
 */
function StelvioDateTimePickerModal(props) {
  var withTime = !!props.withTime;
  var minYmd = props.minYmd || '';
  var onClose = props.onClose || function () {};
  var onPick = props.onPick || function () {};
  var todayYmd = getTodaySeoulYmd();
  var initYmd = /^\d{4}-\d{2}-\d{2}$/.test(String(props.ymd || '')) ? String(props.ymd) : '';
  var baseParts = (initYmd || todayYmd).split('-');
  var _y = useState(parseInt(baseParts[0], 10));
  var pickerY = _y[0];
  var setPickerY = _y[1];
  var _m = useState(parseInt(baseParts[1], 10));
  var pickerM = _m[0];
  var setPickerM = _m[1];
  var _sel = useState(initYmd);
  var selYmd = _sel[0];
  var setSelYmd = _sel[1];
  var hmInit = parseHmFromDeparture(props.hm || '19:00');
  var _h = useState(hmInit.h);
  var hour = _h[0];
  var setHour = _h[1];
  var _mi = useState(Math.round(hmInit.mi / 5) * 5 % 60);
  var minute = _mi[0];
  var setMinute = _mi[1];

  function shiftMonth(delta) {
    var y = pickerY;
    var m = pickerM + delta;
    while (m < 1) { m += 12; y -= 1; }
    while (m > 12) { m -= 12; y += 1; }
    setPickerY(y);
    setPickerM(m);
  }

  var firstDow = seoulFirstDayOfWeekSun0(pickerY, pickerM);
  var dim = daysInGregorianMonth(pickerY, pickerM);
  var cells = [];
  var ci;
  for (ci = 0; ci < firstDow; ci++) cells.push(null);
  for (ci = 1; ci <= dim; ci++) cells.push(ci);
  while (cells.length % 7 !== 0) cells.push(null);
  var hours = [];
  for (ci = 0; ci < 24; ci++) hours.push(ci);
  var minutes = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

  function pickDay(key) {
    if (withTime) {
      setSelYmd(key);
      return;
    }
    onPick(key, '');
    onClose();
  }

  function confirm() {
    if (!selYmd) return;
    onPick(selYmd, pad2(hour) + ':' + pad2(minute));
    onClose();
  }

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 z-[200060] flex items-end sm:items-center justify-center bg-black/45 p-3"
      role="dialog"
      aria-modal="true"
      aria-label={props.title || (withTime ? '날짜와 시간 선택' : '날짜 선택')}
      onClick={onClose}
    >
      <div className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden" onClick={function (e) { e.stopPropagation(); }}>
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 bg-slate-50">
          <button type="button" className="p-2 text-slate-600 text-base" onClick={function () { shiftMonth(-1); }} aria-label="이전 달">‹</button>
          <span className="font-semibold text-slate-800 text-sm">{pickerY}년 {pickerM}월</span>
          <button type="button" className="p-2 text-slate-600 text-base" onClick={function () { shiftMonth(1); }} aria-label="다음 달">›</button>
        </div>
        <div className="p-3">
          {props.title ? <p className="text-xs font-semibold text-slate-500 m-0 mb-2 text-center">{props.title}</p> : null}
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500 mb-1">
            {['일', '월', '화', '수', '목', '금', '토'].map(function (w, wi) {
              return <div key={w} className={wi === 0 ? 'text-red-500' : wi === 6 ? 'text-blue-500' : ''}>{w}</div>;
            })}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map(function (cell, idx) {
              if (cell == null) return <div key={'e' + idx} className="h-9" />;
              var key = dateKey(pickerY, pickerM - 1, cell);
              var isToday = key === todayYmd;
              var isSel = selYmd === key;
              var disabled = !!minYmd && key < minYmd;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={disabled}
                  onClick={function () { pickDay(key); }}
                  className={
                    'h-9 rounded-lg text-sm ' +
                    (disabled
                      ? 'text-slate-300 cursor-not-allowed '
                      : isSel
                        ? 'bg-violet-600 text-white font-semibold '
                        : 'hover:bg-violet-50 text-slate-800 ') +
                    (isToday && !isSel ? ' ring-2 ring-violet-400 ring-inset ' : '')
                  }
                >
                  {cell}
                </button>
              );
            })}
          </div>
          {withTime ? (
            <div className="mt-3">
              <span className="block text-xs font-semibold text-slate-600 mb-1">시간</span>
              <div className="flex gap-2 items-stretch">
                <select className="open-riding-time-dial flex-1 min-w-0 text-sm" value={hour} aria-label="시" onChange={function (e) { setHour(Number(e.target.value)); }}>
                  {hours.map(function (h) { return <option key={h} value={h}>{pad2(h)}시</option>; })}
                </select>
                <select className="open-riding-time-dial flex-1 min-w-0 text-sm" value={minute} aria-label="분" onChange={function (e) { setMinute(Number(e.target.value)); }}>
                  {minutes.map(function (m) { return <option key={m} value={m}>{pad2(m)}분</option>; })}
                </select>
              </div>
            </div>
          ) : null}
          <div className="mt-3 mb-1 flex gap-2">
            <button
              type="button"
              className="flex-1 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 bg-slate-50 hover:bg-slate-100"
              onClick={onClose}
            >
              닫기
            </button>
            {withTime ? (
              <button
                type="button"
                className="flex-1 py-2 rounded-xl text-sm font-semibold text-white bg-violet-600 disabled:opacity-40"
                disabled={!selYmd}
                onClick={confirm}
              >
                확인
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 날짜(+시간) 입력 버튼 — 라이딩 생성의 날짜 버튼과 같은 모양(개인레슨은 연한 하늘색 바탕) */
function StelvioDateFieldButton(props) {
  var ymd = props.ymd || '';
  var hm = props.hm || '';
  var label = ymd ? formatKoreanDateLabelFromYmd(ymd) + (hm ? ' ' + hm : '') : props.placeholder || '날짜 선택';
  return (
    <button
      type="button"
      className={
        'w-full text-left border rounded-lg px-3 py-2 text-sm inline-flex items-center justify-between gap-2 min-w-0 ' +
        (props.tone === 'sky' ? 'border-sky-200 bg-sky-100 hover:bg-sky-50 ' : 'border-slate-300 bg-white hover:bg-slate-50 ') +
        (ymd ? 'text-slate-800' : 'text-slate-400')
      }
      onClick={props.onClick}
      aria-label={props.ariaLabel || label}
    >
      <span className="truncate">{label}</span>
      <img src="assets/img/event.svg" alt="" width="16" height="16" style={{ opacity: 0.6, flexShrink: 0 }} />
    </button>
  );
}

/** ISO → datetime-local 입력값(서울 기준 'YYYY-MM-DDTHH:mm') */
function clubPtLocalInputValue(iso) {
  try {
    return new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(' ', 'T').slice(0, 16);
  } catch (e) {
    return '';
  }
}

/** 개인레슨 수정 팝업(방장·관리자·부관리자) — 완료 전 레슨의 워크아웃·날짜/시간 변경 */
function ClubPtLessonEditModal(props) {
  var groupId = props.groupId || '';
  var lesson = props.lesson;
  var onClose = props.onClose || function () {};
  var onSaved = props.onSaved || function () {};
  var _w = useState({
    workoutId: String(lesson.workoutId),
    workoutSource: lesson.workoutSource === 'club' ? 'club' : 'gas',
    title: lesson.title || '',
    totalSeconds: Number(lesson.totalSeconds) || 0
  });
  var workout = _w[0];
  var setWorkout = _w[1];
  var _at = useState(clubPtLocalInputValue(lesson.scheduledAt));
  var at = _at[0];
  var setAt = _at[1];
  var _open = useState(false);
  var pickerOpen = _open[0];
  var setPickerOpen = _open[1];
  var _atPick = useState(false);
  var atPickerOpen = _atPick[0];
  var setAtPickerOpen = _atPick[1];
  var _lists = useState({ gas: [], club: [], loading: true });
  var lists = _lists[0];
  var setLists = _lists[1];
  var _gasSegs = useState({});
  var gasSegs = _gasSegs[0];
  var setGasSegs = _gasSegs[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _err = useState('');
  var err = _err[0];
  var setErr = _err[1];

  useEffect(function () {
    var cancelled = false;
    var gasPromise =
      typeof window !== 'undefined' && typeof window.apiGetWorkouts === 'function'
        ? window.apiGetWorkouts().then(function (r) { return r && r.success && Array.isArray(r.items) ? r.items : []; }).catch(function () { return []; })
        : Promise.resolve([]);
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    var clubPromise =
      groupId && typeof svc.fetchClubWorkouts === 'function'
        ? svc.fetchClubWorkouts(groupId).catch(function () { return []; })
        : Promise.resolve([]);
    Promise.all([gasPromise, clubPromise]).then(function (r) {
      /* 클럽 전용: 최신 작성이 맨 뒤로(서버는 created_at DESC) */
      if (!cancelled) setLists({ gas: r[0] || [], club: (r[1] || []).slice().reverse(), loading: false });
    });
    return function () { cancelled = true; };
  }, [groupId]);

  function selectWorkout(w, source) {
    var wid = String(w.id);
    setWorkout({
      workoutId: wid,
      workoutSource: source,
      title: String(w.title || ''),
      totalSeconds: Math.round(Number(w.total_seconds || w.totalSeconds || ((w.totalMinutes || 0) * 60)) || 0)
    });
    setPickerOpen(false);
    if (source === 'gas' && gasSegs[wid] === undefined && typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function') {
      window.apiGetWorkout(wid).then(function (r) {
        var segs = r && r.success && r.item && Array.isArray(r.item.segments) ? r.item.segments : [];
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = segs; return o; });
      }).catch(function () {
        setGasSegs(function (prev) { var o = Object.assign({}, prev); o[wid] = []; return o; });
      });
    }
  }

  function submit() {
    if (!workout || !workout.workoutId || !at) {
      setErr('워크아웃과 날짜/시간을 선택해 주세요.');
      return;
    }
    var d = new Date(at);
    setBusy(true);
    setErr('');
    clubPtRpc('fn_update_club_pt_lesson', {
      p_group_id: String(groupId),
      p_lesson_id: String(lesson.id),
      p_workout_id: workout.workoutId,
      p_workout_source: workout.workoutSource,
      p_title: workout.title,
      p_total_seconds: workout.totalSeconds,
      p_scheduled_at: isNaN(d.getTime()) ? at : d.toISOString()
    })
      .then(function (res) {
        if (!res || res.success !== true) throw new Error((res && res.error) || '개인레슨을 수정하지 못했습니다.');
        onSaved();
      })
      .catch(function (e) { setErr((e && e.message) || '개인레슨을 수정하지 못했습니다.'); })
      .then(function () { setBusy(false); });
  }

  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 flex items-end sm:items-center justify-center"
      style={{ zIndex: 100001, background: 'rgba(15, 23, 42, 0.55)' }}
      role="dialog"
      aria-modal="true"
      onClick={function (e) { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col" style={{ maxHeight: '92vh' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-base font-bold text-slate-800 m-0">개인레슨 수정</h3>
          <button type="button" className="text-2xl leading-none text-slate-400 px-2" onClick={onClose} disabled={busy} aria-label="닫기">&times;</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-sm">
          <p className="m-0 text-slate-600">
            <strong className="text-slate-800">{lesson.name || ''}</strong> · {lesson.ord}회차
          </p>
          <div className="rounded-xl border border-slate-200 p-2 space-y-2">
            <button type="button" className="w-full flex items-center gap-2 text-left" onClick={function () { setPickerOpen(!pickerOpen); }}>
              <span className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center text-sm font-bold" style={{ background: '#0ea5e9', color: '#fff' }}>{lesson.ord}</span>
              <span className="flex-1 truncate text-slate-800 font-medium">
                {workout.title || '워크아웃'} ({Math.round((workout.totalSeconds || 0) / 60)}분)
              </span>
              <span className="shrink-0 text-slate-400 text-xs">{pickerOpen ? '닫기 ▲' : '변경 ▼'}</span>
            </button>
            {pickerOpen ? (
              <ClubMissionWorkoutPicker lists={lists} gasSegs={gasSegs} selected={workout} defaultTab="club" onSelect={selectWorkout} />
            ) : null}
            <StelvioDateFieldButton
              tone="sky"
              ymd={at ? at.slice(0, 10) : ''}
              hm={at ? at.slice(11, 16) : ''}
              placeholder="날짜와 시간 선택"
              ariaLabel="날짜/시간"
              onClick={function () { setAtPickerOpen(true); }}
            />
          </div>
          {atPickerOpen ? (
            <StelvioDateTimePickerModal
              withTime
              title="레슨 날짜와 시간"
              ymd={at ? at.slice(0, 10) : ''}
              hm={at ? at.slice(11, 16) : ''}
              onPick={function (ymd, hm) { setAt(ymd + 'T' + hm); }}
              onClose={function () { setAtPickerOpen(false); }}
            />
          ) : null}
          {err ? <p className="text-sm text-red-600 whitespace-pre-line m-0">{err}</p> : null}
        </div>
        <div className="flex gap-2 px-4 py-3 border-t border-slate-200">
          <button type="button" className="flex-1 h-11 rounded-xl border border-slate-300 text-slate-700 font-medium" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button type="button" className="flex-1 h-11 rounded-xl bg-sky-500 text-white font-medium disabled:opacity-50" onClick={submit} disabled={busy}>
            {busy ? '저장 중…' : '저장'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 미션 상세 팝업 — 훈련 스케줄 > 훈련 상세 디자인(워크아웃명·운동시간·예상 TSS·그래프 위 START) */
function ClubMissionDetailModal(props) {
  var groupId = props.groupId || '';
  var mission = props.mission;
  var step = props.step;
  var state = props.state; // 'done' | 'next' | 'todo'
  var canStart = !!props.canStart;
  var blockedReason = props.blockedReason || '';
  var result = props.result || null; // 완료 단계의 { score, intervalAchievement, wkg }
  var onClose = props.onClose || function () {};

  var _w = useState(null);
  var workout = _w[0];
  var setWorkout = _w[1];
  var _loading = useState(true);
  var loading = _loading[0];
  var setLoading = _loading[1];
  var graphRef = useRef(null);

  useEffect(function () {
    var cancelled = false;
    setLoading(true);
    loadClubMissionStepWorkout(groupId, step).then(function (w) {
      if (cancelled) return;
      setWorkout(w);
      setLoading(false);
    });
    return function () { cancelled = true; };
  }, [groupId, step && step.workoutId]);

  /* 완료한 미션: 라이딩 기록 워크아웃 그래프처럼 세그먼트별 달성 파워 표시 — 본인 완료 기록의 구간 평균 파워·FTP */
  var _actual = useState(null);
  var actual = _actual[0];
  var setActual = _actual[1];
  useEffect(function () {
    setActual(null);
    if (state !== 'done' || props.ptLessonId || !mission || !mission.id || !step) return undefined;
    var cancelled = false;
    clubPtRpc('fn_my_mission_step_actual_power', { p_mission_id: String(mission.id), p_step_ord: Number(step.ord) })
      .then(function (res) {
        if (cancelled || !res) return;
        var hasWatts = Array.isArray(res.segmentAvgWatts) && res.segmentAvgWatts.length > 0;
        if (!hasWatts && !res.completedDateKst) return;
        setActual({
          watts: hasWatts ? res.segmentAvgWatts : null,
          ftp: Number(res.ftp) || null,
          completedDate: res.completedDateKst || ''
        });
      })
      .catch(function () {});
    return function () { cancelled = true; };
  }, [state, mission && mission.id, step && step.ord, props.ptLessonId]);

  useEffect(function () {
    if (!graphRef.current) return;
    graphRef.current.innerHTML = '';
    var segs = workout && Array.isArray(workout.segments) ? workout.segments : [];
    if (segs.length && typeof window !== 'undefined' && typeof window.renderSegmentedWorkoutGraph === 'function') {
      var gopts = { maxHeight: 200 };
      if (actual && actual.watts) {
        gopts.actualSegmentAvgWatts = actual.watts;
        gopts.actualFtp = actual.ftp;
      }
      window.renderSegmentedWorkoutGraph(graphRef.current, segs, gopts);
    } else if (!loading) {
      graphRef.current.innerHTML = '<div class="segmented-workout-graph-empty">그래프를 표시할 수 없습니다</div>';
    }
  }, [workout, loading, actual]);

  var minutes = workout ? clubMissionWorkoutMinutes(workout) : Math.round((Number(step && step.totalSeconds) || 0) / 60);
  var tss = workout && typeof window !== 'undefined' && typeof window.estimateWorkoutTSS === 'function' ? window.estimateWorkoutTSS(workout) : null;
  /* 완료: "(9/29 완료)" — 완료일은 fn_my_mission_step_actual_power 의 completedDateKst */
  var doneDateLabel = '';
  if (state === 'done' && actual && actual.completedDate) {
    var dp = String(actual.completedDate).split('-');
    if (dp.length === 3) doneDateLabel = Number(dp[1]) + '/' + Number(dp[2]) + ' ';
  }
  var stateLabel = props.failed && state === 'next' ? '재도전' : state === 'done' ? doneDateLabel + '완료' : state === 'next' ? '수행할 미션' : '대기';

  function start() {
    if (!canStart || !workout) return;
    var wid = String(step.workoutId);
    var w = Object.assign({}, workout, { id: wid });
    try {
      if (props.ptLessonId) {
        // 개인레슨: 훈련 저장 직후 fn_complete_club_pt_lesson(레슨 완료 + 쿠폰 1개 차감)
        localStorage.setItem(CLUB_PT_PENDING_KEY, JSON.stringify({
          lessonId: String(props.ptLessonId),
          groupId: groupId,
          workoutId: wid,
          setAt: Date.now()
        }));
      } else {
        localStorage.setItem(CLUB_MISSION_PENDING_KEY, JSON.stringify({
          groupId: groupId,
          missionId: mission.id,
          stepOrd: step.ord,
          workoutId: wid,
          setAt: Date.now()
        }));
      }
    } catch (e) {}
    window.currentWorkout = w;
    try { localStorage.setItem('currentWorkout', JSON.stringify(w)); } catch (e2) {}
    onClose();
    window.rpeModalSource = 'solo';
    if (typeof window.showRPEModal === 'function') window.showRPEModal('solo');
    else if (typeof window.showRPEModalForSoloTraining === 'function') window.showRPEModalForSoloTraining();
    else if (typeof window.showScreen === 'function') window.showScreen('trainingReadyScreen');
  }

  return openRidingRenderModalPortal(
    <div className="modal" style={{ display: 'flex', zIndex: 100001 /* 하단 글래스 네비(99999) 위 */ }}>
      <div className="modal-overlay" onClick={onClose} />
      <div className="modal-content schedule-detail-modal-content" style={{ maxWidth: '420px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header schedule-detail-modal-header">
          <h3 className="schedule-detail-modal-title">{props.titleText || '미션 상세'}</h3>
          <button type="button" className="modal-close" onClick={onClose}>&times;</button>
        </div>
        <div className="modal-body">
          <div className="schedule-detail-info">
            <div className="schedule-detail-workout-row">
              <p className="schedule-detail-workout-name"><strong>{(workout && workout.title) || (step && step.title) || '워크아웃'}</strong></p>
            </div>
            <p>운동 시간: {minutes}분 | 예상 TSS: {tss != null ? tss : '—'}</p>
            <p>{props.subtitleText || mission.title + ' · ' + step.ord + '번 미션 (' + stateLabel + ')'}</p>
            {props.failed && result && result.score != null ? (
              <p style={{ color: '#a16207', fontWeight: 700 }}>
                미달성 {Math.floor(result.score)}점 — {props.passScore || 90}점 이상이어야 통과합니다. 다시 도전해 주세요.
                <span style={{ color: '#64748b', fontWeight: 400 }}>
                  {' '}(인터벌 달성률 {result.intervalAchievement != null ? result.intervalAchievement + '%' : '—'})
                </span>
              </p>
            ) : null}
            {state === 'done' && result && result.score != null ? (
              <p style={{ color: Number(result.score) >= 95 ? '#16a34a' : '#4d7c0f', fontWeight: 700 }}>
                달성 점수 {result.score}점
                <span style={{ color: '#64748b', fontWeight: 400 }}>
                  {' '}(인터벌 달성률 {result.intervalAchievement != null ? result.intervalAchievement + '%' : '—'})
                </span>
              </p>
            ) : null}
            {!canStart && blockedReason ? <p style={{ color: '#ea580c' }}>{blockedReason}</p> : null}
          </div>
          {/* 완료한 미션은 다시 수행할 수 없으므로 그래프 위 START 버튼을 표시하지 않음 */}
          <div className={'schedule-detail-graph' + (state === 'done' ? '' : ' schedule-detail-graph-with-start')}>
            {state === 'done' ? null : (
              <button
                type="button"
                className="btn btn-schedule-start btn-schedule-start-on-graph"
                disabled={!canStart || !workout}
                onClick={start}
                title={props.ptLessonId ? '개인레슨 훈련 시작' : '미션 훈련 시작'}
              >
                <img src="assets/img/start.png" alt="훈련 시작" />
              </button>
            )}
            {/* graphRef 안은 renderSegmentedWorkoutGraph가 innerHTML로 직접 그리므로 React 자식을 두지 않는다
                (React 자식을 함께 두면 innerHTML 초기화 후 언마운트 시 removeChild NotFoundError 발생) */}
            {loading ? <div className="segmented-workout-graph-empty">불러오는 중…</div> : null}
            <div className="schedule-detail-graph-inner" ref={graphRef} />
          </div>
          {/* 2026-12-01 라이딩 모임 > 인도어 세션 상세와 같은 훈련 요약 + 파워값(W) 환산 전환 */}
          {workout ? <OpenRidingWorkoutFlowSummary workout={workout} /> : null}
        </div>
      </div>
    </div>
  );
}

/** 미션 탭 본문 — 미션명·기간·번호 칸 목록(완료 녹색 / 수행할 미션 오렌지 / 미수행 하늘색) */
function ClubMissionPanel(props) {
  var groupId = props.groupId || '';
  var data = props.data;
  var loading = !!props.loading;
  var error = props.error || '';
  var canPerform = !!props.canPerform;
  var onCreateOrEdit = props.onCreateOrEdit || function () {};
  var onCreateNew = props.onCreateNew || onCreateOrEdit;
  var onSelectMission = props.onSelectMission || function () {};
  var onDelete = props.onDelete || function () {};
  var _detail = useState(null);
  var detailOrd = _detail[0];
  var setDetailOrd = _detail[1];

  if (loading) {
    return (
      <div className="open-riding-loading-wrap">
        <div className="open-riding-loading-spinner" />
        <p className="open-riding-loading-text">미션 불러오는 중...</p>
      </div>
    );
  }
  if (error) return <p className="text-sm text-red-600 text-center py-6 m-0">{error}</p>;

  var mission = data && data.mission;
  var canManage = !!(data && data.canManage);
  if (!mission) {
    return (
      <div className="text-center py-8">
        <p className="text-sm text-slate-500 m-0">진행 중인 미션이 없습니다.</p>
        {canManage ? (
          <button type="button" className="mt-3 px-4 py-2 rounded-xl bg-violet-600 text-white text-sm font-medium" onClick={onCreateNew}>
            미션 만들기
          </button>
        ) : null}
      </div>
    );
  }

  var done = new Set((data.completedOrds || []).map(Number));
  /* 90점 미만 미달성 단계 — 완료가 아니라 다시 수행해야 하는 미션(노랑) */
  var failed = new Set((data.failedOrds || []).map(Number));
  var passScore = Number(data.passScore) || 90;
  var myResults = data.myResults || {};
  /* 진도(완료 n / N) 옆 굵게: 내 누적 순위 점수(진도 40 + 달성 60)·순위 — 서버 leaderboard 의 내 행 */
  var myBoardRow = (data.leaderboard || []).find(function (r) { return r && r.isMe; }) || null;
  var ords = mission.steps.map(function (s) { return Number(s.ord); }).sort(function (a, b) { return a - b; });
  var nextOrd = ords.find(function (o) { return !done.has(o); });
  var today = clubMissionTodayYmd();
  var inPeriod = today >= mission.startDate && today <= mission.endDate;
  var detailStep = detailOrd != null ? mission.steps.find(function (s) { return Number(s.ord) === detailOrd; }) : null;
  var detailState = detailStep ? (done.has(detailOrd) ? 'done' : detailOrd === nextOrd ? 'next' : 'todo') : null;
  var blockedReason = '';
  if (detailStep) {
    if (detailState === 'done') blockedReason = '이미 완료한 미션입니다.';
    else if (failed.has(detailOrd) && detailState !== 'next') blockedReason = '앞 번호 미션을 먼저 완료해 주세요.';
    else if (detailState === 'todo') blockedReason = '앞 번호 미션을 먼저 완료해 주세요.';
    else if (!canPerform) blockedReason = '클럽 회원(멤버십 유효)만 미션을 수행할 수 있습니다.';
    else if (!inPeriod) blockedReason = today < mission.startDate ? '미션 시작일 전입니다.' : '미션 기간이 끝났습니다.';
  }
  var canStart = detailState === 'next' && canPerform && inPeriod;

  return (
    <div>
      <div className="flex items-start justify-between gap-2 mb-1">
        <div className="text-sm m-0 min-w-0 flex items-center gap-1 flex-1">
          <span className="text-slate-500 shrink-0">미션명 :</span>
          {/* 미션 목록 — STELVIO 스타일 펼침 목록(오늘 기준 진행 중 미션 기본, 이전·예정 미션 선택) */}
          <ClubMissionPicker
            missions={Array.isArray(data.missions) && data.missions.length ? data.missions : [{ id: mission.id, title: mission.title, startDate: mission.startDate, endDate: mission.endDate, phase: '' }]}
            selectedId={String(mission.id)}
            onSelect={onSelectMission}
          />
        </div>
        {canManage ? (
          <div className="shrink-0 flex items-center gap-1">
            <button
              type="button"
              className="inline-flex items-center justify-center rounded-lg border-0 bg-transparent p-1.5 hover:bg-violet-50"
              onClick={onCreateOrEdit}
              title="미션 수정"
              aria-label="미션 수정"
            >
              <img src="assets/img/edit2.png" alt="" style={{ width: '18px', height: '18px', objectFit: 'contain' }} />
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center rounded-lg border-0 bg-transparent p-1.5 hover:bg-red-50"
              onClick={function () { onDelete(mission); }}
              title="미션 삭제"
              aria-label="미션 삭제"
            >
              <img src="assets/img/delete2.png" alt="" style={{ width: '18px', height: '18px', objectFit: 'contain' }} />
            </button>
          </div>
        ) : null}
      </div>
      <p className="text-sm m-0 mb-1">
        <span className="text-slate-500">미션 기간 : </span>
        <span className="text-slate-800">{formatClubMissionDate(mission.startDate)} ~ {formatClubMissionDate(mission.endDate)}</span>
      </p>
      <p className="text-xs text-slate-500 m-0 mb-3">
        완료 {done.size} / {ords.length}
        {myBoardRow ? (
          <strong className="text-slate-900 font-extrabold ml-2" style={{ fontSize: '13px' }}>
            {myBoardRow.total != null ? Number(myBoardRow.total).toFixed(1) + '점' : ''}
            {data.myRank ? ' · ' + data.myRank + '위' : ''}
          </strong>
        ) : null}
        {nextOrd == null ? ' · 모든 미션을 완료했습니다! 🎉' : ''}
      </p>
      <div className="grid grid-cols-6 sm:grid-cols-8 gap-2">
        {ords.map(function (o) {
          var st = done.has(o) ? 'done' : o === nextOrd ? 'next' : 'todo';
          var res = myResults[o];
          var isFailed = failed.has(o);
          var scoreTxt = (st === 'done' || isFailed) && res && res.score != null ? String(Math.floor(res.score)) : '';
          /* 색 구분(2026-10-14): 95점 이상 녹색 / 90~95점 미만 연한 연두 / 90점 미만 노랑(미달성·재도전) — 점수 없으면 녹색 유지 */
          var styleKey = isFailed
            ? 'failed'
            : st === 'done' && res && res.score != null && Number(res.score) < 95
              ? 'doneLow'
              : st;
          var stepObj = mission.steps.find(function (x) { return Number(x.ord) === o; });
          var diffStars = clubMissionStepDifficulty(stepObj);
          var numColor = clubMissionStepStyle(styleKey).color;
          return (
            <button
              key={o}
              type="button"
              className="aspect-square rounded-xl inline-flex flex-col items-center justify-center font-bold leading-none"
              style={clubMissionStepStyle(styleKey)}
              onClick={function () { setDetailOrd(o); }}
              aria-label={o + '번 미션 ' + (isFailed ? '미달성 ' + scoreTxt + '점 · 다시 도전' : st === 'done' ? '완료' + (scoreTxt ? ' ' + scoreTxt + '점' : '') : st === 'next' ? '수행할 미션' : '미수행')}
            >
              <span className="text-sm">{o}</span>
              {diffStars ? <ClubMissionDifficultyStars stars={diffStars} color={numColor} size={7} /> : null}
              {scoreTxt ? <span className="text-[10px] font-semibold mt-0.5" style={{ opacity: 0.9 }}>{scoreTxt}점</span> : null}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-3 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded" style={clubMissionStepStyle('next')} />수행할 미션</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded" style={clubMissionStepStyle('failed')} />미달성({passScore}↓)</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded" style={clubMissionStepStyle('doneLow')} />{passScore}~95</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded" style={clubMissionStepStyle('done')} />95↑</span>
        <span className="inline-flex items-center gap-1"><span className="w-3 h-3 rounded" style={clubMissionStepStyle('todo')} />미수행</span>
      </div>
      <p className="text-[11px] text-slate-500 m-0 mt-3 leading-snug">
        {data.myRank ? '내 달성도 순위 ' + data.myRank + '위 · ' : ''}
        달성도 순위는 아래 멤버 목록의 항목을 「미션」으로 선택하면 볼 수 있습니다.
      </p>
      {detailStep ? (
        <ClubMissionDetailModal
          groupId={groupId}
          mission={mission}
          step={detailStep}
          state={detailState}
          canStart={canStart}
          blockedReason={blockedReason}
          result={myResults[detailOrd] || null}
          failed={failed.has(detailOrd)}
          passScore={passScore}
          onClose={function () { setDetailOrd(null); }}
        />
      ) : null}
    </div>
  );
}

function OpenRidingGroupCalendarSection(props) {
  var firestore = props.firestore;
  var userId = props.userId || '';
  var groupId = props.groupId || '';
  var moimCopy = props.moimCopy || getOpenRidingMoimCopy('CYCLE');
  var onSelectRide = props.onSelectRide || function () {};
  var canCreate = !!props.canCreate;
  var createBusy = !!props.createBusy;
  var onCreateClick = props.onCreateClick || function () {};
  /** 클럽 상세가 아는 방장·관리자·부관리자 여부 — 미션 정보를 불러오는 동안에도 + 버튼 유지 */
  var canManageMissionHint = !!props.canManageMission;

  /** 헤더 탭: 'calendar'(기존 캘린더) | 'mission'(클럽 챌린지 미션) */
  var _panelTab = useState('calendar');
  var panelTab = _panelTab[0];
  var setPanelTab = _panelTab[1];
  var _mission = useState({ data: null, loading: false, error: '', loaded: false });
  var missionState = _mission[0];
  var setMissionState = _mission[1];
  var _missionForm = useState(false);
  var missionFormOpen = _missionForm[0];
  var setMissionFormOpen = _missionForm[1];

  /** 클럽 미션 삭제 — 확인 후 Supabase RPC fn_delete_club_mission(방장·관리자·부관리자) */
  function deleteMission(mission) {
    if (!mission || !mission.id || !groupId) return;
    if (!window.confirm("'" + (mission.title || '미션') + "' 미션을 삭제할까요?\n회원들의 미션 완료 기록과 점수도 함께 삭제되며 되돌릴 수 없습니다.")) return;
    var rpcP = typeof window.stelvioSupabaseRpc === 'function'
      ? Promise.resolve(window.stelvioSupabaseRpc)
      : import('/assets/js/supabaseDualWrite.js').then(function (m) { return m.callSupabaseRpcAsUser; });
    rpcP
      .then(function (rpc) { return rpc('fn_delete_club_mission', { p_group_id: String(groupId), p_mission_id: String(mission.id) }); })
      .then(function (res) {
        if (!res || res.success !== true) throw new Error((res && res.error) || '미션을 삭제하지 못했습니다.');
        if (typeof window.showToast === 'function') window.showToast('미션이 삭제되었습니다.');
        selectedMissionIdRef.current = '';
        reloadMission();
      })
      .catch(function (e) {
        if (typeof window.showToast === 'function') window.showToast((e && e.message) || '미션을 삭제하지 못했습니다.');
      });
  }

  /* 미션 선택(이전·진행 중·예정) — 빈 값이면 오늘 기준 현재 미션 */
  var selectedMissionIdRef = useRef('');
  var _missionFormMode = useState('edit');
  var missionFormMode = _missionFormMode[0];
  var setMissionFormMode = _missionFormMode[1];
  function selectMission(id) {
    selectedMissionIdRef.current = id ? String(id) : '';
    reloadMission();
  }

  function reloadMission() {
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    if (!groupId || typeof svc.fetchClubMission !== 'function') {
      setMissionState({ data: null, loading: false, error: '미션 정보를 불러올 수 없습니다.', loaded: true });
      return;
    }
    setMissionState(function (prev) { return Object.assign({}, prev, { loading: !prev.loaded, error: '' }); });
    svc.fetchClubMission(groupId, selectedMissionIdRef.current || '')
      .then(function (res) { setMissionState({ data: res || null, loading: false, error: '', loaded: true }); })
      .catch(function (e) {
        setMissionState({ data: null, loading: false, error: (e && e.message) || '미션 정보를 불러오지 못했습니다.', loaded: true });
      });
  }

  useEffect(
    function () {
      if (panelTab === 'mission') reloadMission();
    },
    [panelTab, groupId]
  );

  var _m = useState(function () { return new Date(); });
  var viewMonth = _m[0];
  var setViewMonth = _m[1];
  var _sel = useState('');
  var selectedKey = _sel[0];
  var setSelectedKey = _sel[1];

  /** 라이딩 모임 화면과 동일한 참석 가능(초대·비번) 판정을 위해 필요 */
  var _invitePh = useState('');
  var inviteCheckPhone = _invitePh[0];
  var setInviteCheckPhone = _invitePh[1];
  useEffect(
    function () {
      if (!userId) {
        setInviteCheckPhone('');
        return undefined;
      }
      var sync = getOpenRidingInvitePhoneSync(userId);
      setInviteCheckPhone(sync);
      var cancelled = false;
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function') {
        window.getUserByUid(String(userId)).then(function (row) {
          if (cancelled || !row || typeof row !== 'object') return;
          var ph = (
            String(row.contact != null ? row.contact : '').trim() ||
            String(row.phone != null ? row.phone : '').trim()
          ).slice(0, 80);
          if (ph) setInviteCheckPhone(ph);
        }).catch(function () {});
      }
      return function () {
        cancelled = true;
      };
    },
    [userId]
  );

  var _hooks = getOpenRidingHooks();
  var useOpenRidingFn = _hooks.useOpenRiding;
  var moimCategory = moimCopy.isRun ? 'RUN' : 'CYCLE';
  var hook =
    typeof useOpenRidingFn === 'function'
      ? useOpenRidingFn(firestore, userId || null, viewMonth, moimCategory)
      : { ridesMonth: [], loadingRides: false, prefs: { activeRegions: [], preferredLevels: [] } };
  var ridesMonthRaw = hook.ridesMonth || [];
  var loadingRides = hook.loadingRides;
  var prefs = hook.prefs || { activeRegions: [], preferredLevels: [] };

  var groupRides = useMemo(
    function () {
      var gid = String(groupId || '');
      if (!gid) return [];
      return (ridesMonthRaw || []).filter(function (r) {
        return r && String(r.groupId || '') === gid;
      });
    },
    [ridesMonthRaw, groupId]
  );

  var year = viewMonth.getFullYear();
  var month = viewMonth.getMonth();
  var firstDow = new Date(year, month, 1).getDay();
  var lastDate = new Date(year, month + 1, 0).getDate();
  var todayYmd = getTodaySeoulYmd();

  var days = useMemo(
    function () {
      var cells = [];
      var i;
      var prevMonthDate = new Date(year, month, 0);
      var prevY = prevMonthDate.getFullYear();
      var prevM = prevMonthDate.getMonth();
      var prevLastDate = prevMonthDate.getDate();
      for (i = firstDow - 1; i >= 0; i--) {
        cells.push({ day: prevLastDate - i, y: prevY, m: prevM, adjacent: 'prev' });
      }
      for (i = 1; i <= lastDate; i++) {
        cells.push({ day: i, y: year, m: month, adjacent: null });
      }
      var nextMonthDate = new Date(year, month + 1, 1);
      var nextY = nextMonthDate.getFullYear();
      var nextM = nextMonthDate.getMonth();
      var nextDay = 1;
      while (cells.length % 7 !== 0) {
        cells.push({ day: nextDay, y: nextY, m: nextM, adjacent: 'next' });
        nextDay++;
      }
      return cells;
    },
    [year, month, firstDow, lastDate]
  );

  /** 라이딩 모임 화면과 동일한 3단 배지 로직(내가 주최·참석 가능·구경하기) — 대상을
      groupRides(이 그룹의 모임)로만 한정한다. */
  var hostDateKeys = useMemo(
    function () {
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.computeHostRideDateKeys === 'function') {
        return svc.computeHostRideDateKeys(groupRides, userId);
      }
      return new Set();
    },
    [groupRides, userId]
  );
  var matchingDateKeys = useMemo(
    function () {
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.computeMatchingRideDates === 'function') {
        return svc.computeMatchingRideDates(groupRides, prefs);
      }
      return new Set();
    },
    [groupRides, prefs]
  );
  var allRideDateKeys = useMemo(
    function () {
      var s = new Set();
      groupRides.forEach(function (r) {
        var ts = r.date;
        var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
        if (!d) return;
        s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
      });
      return s;
    },
    [groupRides]
  );
  var rideCountByDateKey = useMemo(function () { return openRidingCountRidesByDateKey(groupRides); }, [groupRides]);
  var settlementUnpaidDateKeys = useMemo(function () {
    return openRidingUnpaidSettlementDateKeys(groupRides, userId, getTodaySeoulYmd());
  }, [groupRides, userId]);
  /** 그룹세션(인도어 훈련 모임)이 있는 날짜 — 캘린더에 녹색으로 표시(2026-09) */
  var groupSessionDateKeys = useMemo(
    function () {
      var s = new Set();
      groupRides.forEach(function (r) {
        if (!r.isGroupSession || r.isPersonalSession) return;
        var ts = r.date;
        var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
        if (!d) return;
        s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
      });
      return s;
    },
    [groupRides]
  );
  /** 개인세션이 있는 날 — 클럽 미션 '미수행' 번호 칸 색(연한 하늘색)으로 표시 */
  var personalSessionDateKeys = useMemo(
    function () {
      var s = new Set();
      groupRides.forEach(function (r) {
        if (!r.isPersonalSession) return;
        var ts = r.date;
        var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
        if (!d) return;
        s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
      });
      return s;
    },
    [groupRides]
  );
  var participantConfirmedDateKeys = useMemo(
    function () {
      var uid = String(userId || '');
      if (!uid) return new Set();
      var s = new Set();
      groupRides.forEach(function (r) {
        if (String(r.rideStatus || 'active') === 'cancelled') return;
        var parts = Array.isArray(r.participants) ? r.participants : [];
        var inPart = parts.some(function (p) {
          return String(p) === uid;
        });
        if (!inPart) return;
        var ts = r.date;
        var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
        if (!d) return;
        s.add(dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
      });
      return s;
    },
    [groupRides, userId]
  );

  var ridesForSelectedDay = useMemo(
    function () {
      if (!selectedKey) return [];
      // 2026-11-03: 고른 날짜 목록도 출발 시각 순(14:00 → 19:00)
      return sortOpenRidingListByDateTime(groupRides.filter(function (r) {
        var ts = r.date;
        var d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
        if (!d) return false;
        return dateKey(d.getFullYear(), d.getMonth(), d.getDate()) === selectedKey;
      }));
    },
    [groupRides, selectedKey]
  );

  /** 그룹세션 목록 행에 "워크아웃명(훈련시간)"을 표시하기 위한 워크아웃 정보 조회 —
   * 이번 달에 로드된 그룹세션들의 workoutId를 모아 한 번에 조회한다(2026-09). */
  var _workoutInfoById = useState({});
  var workoutInfoById = _workoutInfoById[0];
  var setWorkoutInfoById = _workoutInfoById[1];
  useEffect(
    function () {
      var sessions = groupRides.filter(function (r) { return r.isGroupSession && r.workoutId; });
      if (!sessions.length) return undefined;
      var cancelled = false;
      var clubIds = [];
      var gasIds = [];
      sessions.forEach(function (r) {
        if (r.workoutSource === 'club') clubIds.push(String(r.workoutId));
        else gasIds.push(String(r.workoutId));
      });
      var svcGroup = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
      var clubPromise =
        clubIds.length && typeof svcGroup.fetchClubWorkouts === 'function' && groupId
          ? svcGroup.fetchClubWorkouts(groupId).catch(function () { return []; })
          : Promise.resolve([]);
      var gasPromise =
        gasIds.length && typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function'
          ? Promise.all(gasIds.map(function (id) {
              return window.apiGetWorkout(id).then(function (r) { return r && r.success && r.item ? r.item : null; }).catch(function () { return null; });
            }))
          : Promise.resolve([]);
      Promise.all([clubPromise, gasPromise]).then(function (results) {
        if (cancelled) return;
        var map = {};
        (results[0] || []).forEach(function (w) { if (w && w.id != null) map[String(w.id)] = w; });
        (results[1] || []).forEach(function (w) { if (w && w.id != null) map[String(w.id)] = w; });
        setWorkoutInfoById(map);
      });
      return function () {
        cancelled = true;
      };
    },
    [groupRides, groupId]
  );

  /* ---------- 개인레슨(PT) 탭 ---------- */
  var _pt = useState({ lessons: [], canManage: false, loading: false, error: '' });
  var ptState = _pt[0];
  var setPtState = _pt[1];
  var _ptTick = useState(0);
  var ptReloadTick = _ptTick[0];
  var setPtReloadTick = _ptTick[1];
  var _ptForm = useState(false);
  var ptFormOpen = _ptForm[0];
  var setPtFormOpen = _ptForm[1];
  var _ptDetail = useState(null);
  var ptDetail = _ptDetail[0];
  var setPtDetail = _ptDetail[1];

  useEffect(
    function () {
      // 개인레슨 탭 + 일반 캘린더 탭(개인레슨 하늘색 원 우선 표시)에서 조회, 미션 탭은 제외
      if (panelTab === 'mission' || !groupId) return undefined;
      var cancelled = false;
      // 보이는 달 앞뒤 1주 포함(달력 앞·뒤 칸)
      var from = new Date(year, month, 1 - 7);
      var to = new Date(year, month + 1, 1 + 7);
      setPtState(function (prev) { return Object.assign({}, prev, { loading: true, error: '' }); });
      clubPtRpc('fn_club_pt_lessons', { p_group_id: String(groupId), p_from: from.toISOString(), p_to: to.toISOString() })
        .then(function (res) {
          if (cancelled) return;
          if (!res || res.success !== true) throw new Error((res && res.error) || '개인레슨을 불러오지 못했습니다.');
          setPtState({ lessons: res.lessons || [], canManage: !!res.canManage, loading: false, error: '' });
        })
        .catch(function (e) {
          if (!cancelled) setPtState({ lessons: [], canManage: false, loading: false, error: (e && e.message) || '개인레슨을 불러오지 못했습니다.' });
        });
      return function () { cancelled = true; };
    },
    [panelTab, groupId, year, month, ptReloadTick]
  );

  var ptDateKeys = new Set(ptState.lessons.map(function (l) { return clubPtYmdSeoul(l.scheduledAt); }));
  var ptLessonsForSelectedDay = selectedKey
    ? ptState.lessons.filter(function (l) { return clubPtYmdSeoul(l.scheduledAt) === selectedKey; })
    : [];

  function deletePtLesson(lesson) {
    if (!window.confirm((lesson.name ? lesson.name + ' · ' : '') + (lesson.title || '레슨') + ' 개인레슨 일정을 삭제할까요?')) return;
    clubPtRpc('fn_delete_club_pt_lesson', { p_group_id: String(groupId), p_lesson_id: String(lesson.id) })
      .then(function (res) {
        if (!res || res.success !== true) throw new Error((res && res.error) || '삭제하지 못했습니다.');
        if (typeof window.showToast === 'function') window.showToast('개인레슨 일정을 삭제했습니다.');
        setPtReloadTick(function (n) { return n + 1; });
      })
      .catch(function (e) {
        if (typeof window.showToast === 'function') window.showToast((e && e.message) || '삭제하지 못했습니다.');
      });
  }

  var _ptEdit = useState(null);
  var ptEdit = _ptEdit[0];
  var setPtEdit = _ptEdit[1];

  /** 개인레슨 목록 한 줄 — 개인레슨 탭·일반 캘린더 탭 공통 */
  function renderPtLessonRow(l) {
    var done = !!l.completedAt;
    return (
      <li key={'pt-' + l.id} className="flex items-center gap-2 py-2">
        <button
          type="button"
          className="flex-1 min-w-0 flex items-center gap-2 text-left bg-transparent border-0 p-0"
          onClick={function () { setPtDetail(l); }}
        >
          <span className="shrink-0 w-2.5 h-2.5 rounded-full" style={{ background: done ? '#94a3b8' : '#38bdf8' }} aria-hidden />
          <span className="shrink-0 text-xs font-semibold text-sky-700 tabular-nums">{clubPtHmSeoul(l.scheduledAt)}</span>
          <span className="flex-1 min-w-0 truncate text-sm text-slate-800">
            <span className="text-sky-700 font-semibold">개인레슨 · </span>
            {ptState.canManage && l.name ? <strong className="font-semibold">{l.name} · </strong> : null}
            {l.title || '워크아웃'} ({Math.round((Number(l.totalSeconds) || 0) / 60)}분)
          </span>
          {done ? <span className="shrink-0 text-[11px] text-slate-500 border border-slate-300 rounded px-1">완료</span> : null}
        </button>
        {ptState.canManage && !done ? (
          <>
            <button
              type="button"
              className="shrink-0 inline-flex items-center justify-center rounded-lg border-0 bg-transparent p-1 hover:bg-sky-50"
              onClick={function () { setPtEdit(l); }}
              title="개인레슨 수정"
              aria-label="개인레슨 수정"
            >
              <img src="assets/img/edit2.png" alt="" style={{ width: '16px', height: '16px', objectFit: 'contain' }} />
            </button>
            <button
              type="button"
              className="shrink-0 inline-flex items-center justify-center rounded-lg border-0 bg-transparent p-1 hover:bg-red-50"
              onClick={function () { deletePtLesson(l); }}
              title="개인레슨 삭제"
              aria-label="개인레슨 삭제"
            >
              <img src="assets/img/delete2.png" alt="" style={{ width: '16px', height: '16px', objectFit: 'contain' }} />
            </button>
          </>
        ) : null}
      </li>
    );
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden stelvio-category-card mt-4">
      <div className="bg-violet-100 border-b border-violet-200/60 px-3 py-2.5 stelvio-category-header flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800 m-0 min-w-0 truncate">
          {panelTab === 'mission' ? '클럽 미션' : panelTab === 'pt' ? '개인레슨' : moimCopy.screenTitle + ' 캘린더'}
        </h3>
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          {[
            { key: 'calendar', icon: 'assets/img/gt.svg', label: '캘린더' },
            // 개인레슨: 관리자(방장·관리자·부관리자)는 전체, 멤버는 본인 레슨만
            canManageMissionHint || canCreate ? { key: 'pt', icon: 'assets/img/pt.svg', label: '개인레슨' } : null,
            { key: 'mission', icon: 'assets/img/mission.svg', label: '미션' }
          ].filter(Boolean).map(function (t) {
            var active = panelTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                className="shrink-0 inline-flex items-center justify-center rounded-full"
                style={{
                  width: '32px',
                  height: '32px',
                  background: active ? '#ffffff' : 'rgba(255,255,255,0.55)',
                  border: active ? '2px solid #7c3aed' : '1px solid rgba(124,58,237,0.25)',
                  boxShadow: active ? '0 1px 4px rgba(124,58,237,0.35)' : 'none'
                }}
                onClick={function () { setPanelTab(t.key); }}
                title={t.label}
                aria-label={t.label}
                aria-pressed={active}
              >
                <img src={t.icon} alt="" style={{ width: '18px', height: '18px', opacity: active ? 1 : 0.6 }} />
              </button>
            );
          })}
        {panelTab === 'pt' ? (
          ptState.canManage || canManageMissionHint ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex items-center justify-center rounded-full border-0 text-white"
              style={{
                background: 'linear-gradient(135deg, #38bdf8 0%, #0284c7 100%)',
                width: '32px',
                height: '32px',
                minWidth: '32px',
                minHeight: '32px'
              }}
              onClick={function () { setPtFormOpen(true); }}
              title="개인레슨 지정"
              aria-label="개인레슨 지정"
            >
              <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.6" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          ) : null
        ) : panelTab === 'mission' ? (
          (missionState.data ? missionState.data.canManage : canManageMissionHint) ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex items-center justify-center rounded-full border-0 text-white"
              style={{
                background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
                width: '32px',
                height: '32px',
                minWidth: '32px',
                minHeight: '32px'
              }}
              onClick={function () { if (missionState.data) { setMissionFormMode('create'); setMissionFormOpen(true); } }}
              title="새 미션 만들기"
              aria-label="새 미션 만들기"
            >
              <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.6" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          ) : null
        ) : canCreate ? (
          <button
            type="button"
            className="open-riding-action-btn shrink-0 inline-flex items-center justify-center rounded-full border-0 text-white disabled:opacity-50"
            /* .open-riding-action-btn에 min-width/min-height:48px가 걸려 있어 Tailwind 크기
               클래스로는 안 줄어든다 — 인라인 스타일로 덮어써서 캘린더 모임 배지 원(32px,
               openRidingCalBadgeCircleStyle)과 동일한 크기로 맞춘다(2026-08). */
            style={{
              background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
              width: '32px',
              height: '32px',
              minWidth: '32px',
              minHeight: '32px'
            }}
            disabled={createBusy}
            onClick={onCreateClick}
            title={moimCopy.groupDetailCreateBtn}
            aria-label={moimCopy.groupDetailCreateBtn}
          >
            <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.6" d="M12 4v16m8-8H4" />
            </svg>
          </button>
        ) : null}
        </div>
      </div>
      <div className="stelvio-category-body p-3">
        {panelTab === 'mission' ? (
          <ClubMissionPanel
            groupId={groupId}
            data={missionState.data}
            loading={missionState.loading}
            error={missionState.error}
            canPerform={canCreate}
            onCreateOrEdit={function () { setMissionFormMode('edit'); setMissionFormOpen(true); }}
            onCreateNew={function () { setMissionFormMode('create'); setMissionFormOpen(true); }}
            onSelectMission={selectMission}
            onDelete={deleteMission}
          />
        ) : (
        <React.Fragment>
        <div className="flex items-center justify-between mb-3 gap-2">
          <button
            type="button"
            className="open-riding-calendar-nav-btn shrink-0"
            onClick={function () { setViewMonth(new Date(year, month - 1, 1)); }}
            aria-label="이전 달"
          >
            {openRidingCalChevron(-1)}
          </button>
          <span className="font-semibold text-sm sm:text-base">{year}년 {month + 1}월</span>
          <button
            type="button"
            className="open-riding-calendar-nav-btn shrink-0"
            onClick={function () { setViewMonth(new Date(year, month + 1, 1)); }}
            aria-label="다음 달"
          >
            {openRidingCalChevron(1)}
          </button>
        </div>
        {(panelTab === 'pt' ? ptState.loading : loadingRides) ? (
          <div className="open-riding-loading-wrap">
            <div className="open-riding-loading-spinner" />
            <p className="open-riding-loading-text">{panelTab === 'pt' ? '개인레슨 로딩 중...' : '모임 로딩 중...'}</p>
          </div>
        ) : null}
        <div className="grid grid-cols-7 gap-1 text-center text-xs mb-1 font-semibold">
          {['일', '월', '화', '수', '목', '금', '토'].map(function (w) {
            var wc = w === '일' ? 'text-red-600' : w === '토' ? 'text-blue-600' : 'text-slate-500';
            return (
              <div key={w} className={wc}>
                {w}
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-7 gap-1 overflow-visible pt-0.5 open-riding-calendar-grid">
          {days.map(function (cell, idx) {
            var key = dateKey(cell.y, cell.m, cell.day);
            var isHostDay = hostDateKeys.has(key);
            var hasMatch = matchingDateKeys.has(key);
            var hasAnyRide = allRideDateKeys.has(key);
            var showOtherOnly = !isHostDay && !hasMatch && hasAnyRide;
            var hasGroupSession = groupSessionDateKeys.has(key);
            var hasPersonalSession = !hasGroupSession && personalSessionDateKeys.has(key);
            var isConfirmedDay = participantConfirmedDateKeys.has(key);
            // 개인레슨 탭: 모임 표시 대신 개인레슨 있는 날만 하늘색 원
            // 개인레슨 있는 날: 개인레슨 탭·일반 캘린더 모두 하늘색 원(그룹세션 등보다 우선)
            var hasPt = panelTab !== 'mission' && ptDateKeys.has(key);
            if (panelTab === 'pt') {
              isHostDay = false;
              hasMatch = false;
              hasAnyRide = false;
              showOtherOnly = false;
              hasGroupSession = false;
              hasPersonalSession = false;
              isConfirmedDay = false;
            }
            var isTodayCell = key === todayYmd;
            var isTodayWithRide = isTodayCell && (hasGroupSession || hasPersonalSession || isHostDay || hasMatch || showOtherOnly || hasPt);
            var isSel = selectedKey === key;
            var isOutside = cell.adjacent != null;
            /* 이전/다음달 여백 날짜도 라이딩 모임 화면과 동일하게 모임 배지를 표시한다(2026-11).
               이전달 여백은 지난 날짜 톤 그대로, 다음달 여백은 버튼 전체를 흐리게(클릭하면 선택·진하게). */
            var isNextAdj = cell.adjacent === 'next';
            var isPastCell = key < todayYmd;
            var dayNumClass = 'relative z-10 tabular-nums ';
            if (isOutside) {
              /* 다음달 여백은 버튼 전체가 opacity-40 이라 숫자까지 또 흐리면 이중으로 옅어진다 —
                 모임이 있으면 흰 숫자(배지 위), 없으면 slate-400. 이전달 여백은 숫자에만 opacity-40. */
              dayNumClass += isNextAdj
                ? ((hasPt || hasGroupSession || isHostDay || hasMatch) ? 'text-white font-medium' : hasPersonalSession ? 'text-sky-700 font-medium' : 'text-slate-400')
                : 'text-slate-400 opacity-40';
            } else if (hasPt) {
              dayNumClass += isPastCell ? 'text-sky-800/55 font-medium' : 'text-white font-semibold drop-shadow-[0_1px_0_rgba(0,0,0,0.2)]';
            } else if (hasGroupSession) {
              /* 그룹세션(인도어 훈련 모임)이 있는 날 — 방장·매칭 여부와 무관하게 항상 녹색으로
                 우선 표시(2026-09 요청). */
              dayNumClass += isPastCell ? 'text-emerald-800/55 font-medium' : 'text-white font-semibold drop-shadow-[0_1px_0_rgba(0,0,0,0.2)]';
            } else if (hasPersonalSession) {
              dayNumClass += isPastCell ? 'text-sky-700/55 font-medium' : 'text-sky-700 font-semibold';
            } else if (isHostDay) {
              dayNumClass += isPastCell ? 'text-violet-800/55 font-medium' : 'text-white font-semibold drop-shadow-[0_1px_0_rgba(0,0,0,0.2)]';
            } else if (hasMatch) {
              dayNumClass += isPastCell ? 'text-emerald-800/50 font-medium' : 'text-emerald-950 font-semibold';
            } else if (showOtherOnly) {
              dayNumClass += 'text-slate-500 font-medium';
            } else {
              var dowPlain = seoulDowSun0FromYmd(key);
              if (dowPlain === 0) {
                dayNumClass += isPastCell ? 'text-red-600/55 font-medium' : 'text-red-600 font-semibold';
              } else if (dowPlain === 6) {
                dayNumClass += isPastCell ? 'text-blue-600/55 font-medium' : 'text-blue-600 font-semibold';
              } else {
                dayNumClass += 'text-slate-800';
              }
            }
            return (
              <button
                type="button"
                key={key + '-' + idx}
                onClick={function () { setSelectedKey(key); }}
                className={
                  'open-riding-cal-day relative overflow-visible h-9 rounded-lg text-sm flex items-center justify-center transition hover:bg-slate-50 ' +
                  (isNextAdj ? 'opacity-40 hover:opacity-60 ' : '') +
                  (isNextAdj && isSel ? 'font-semibold opacity-100 ' : '') +
                  (isTodayCell ? 'open-riding-cal-day--today ' : '') +
                  (isTodayWithRide ? 'open-riding-cal-day--today-with-ride ' : '')
                }
              >
                {isSel ? (
                  <span
                    className="absolute z-[15] rounded-full border-2 border-violet-500 pointer-events-none"
                    style={openRidingCalSelectRingStyle}
                    aria-hidden
                  />
                ) : null}
                {hasPt ? (
                  <span
                    className={
                      'absolute z-[1] rounded-full pointer-events-none border ' +
                      (isPastCell ? 'bg-sky-200/60 border-sky-300/50' : 'bg-sky-400 border-sky-500/50')
                    }
                    style={openRidingCalBadgeCircleStyle}
                    title="개인레슨 있음"
                    aria-hidden
                  />
                ) : hasGroupSession ? (
                  <span
                    className={
                      'absolute z-[1] rounded-full pointer-events-none border ' +
                      (isPastCell ? 'bg-emerald-300/55 border-emerald-400/40' : 'bg-emerald-600 border-emerald-700/45')
                    }
                    style={openRidingCalBadgeCircleStyle}
                    title="그룹세션 있음"
                    aria-hidden
                  />
                ) : hasPersonalSession ? (
                  <span
                    className="absolute z-[1] rounded-full pointer-events-none"
                    style={Object.assign({}, openRidingCalBadgeCircleStyle, clubMissionStepStyle('todo'), { opacity: isPastCell ? 0.6 : 1 })}
                    title="개인세션 있음"
                    aria-hidden
                  />
                ) : isHostDay ? (
                  <span
                    className={
                      'absolute z-[1] rounded-full pointer-events-none border ' +
                      (isPastCell ? 'bg-violet-200/45 border-violet-300/40' : 'bg-violet-600 border-violet-700/45')
                    }
                    style={openRidingCalBadgeCircleStyle}
                    aria-hidden
                  />
                ) : hasMatch ? (
                  <span
                    className={
                      'absolute z-[1] rounded-full pointer-events-none border ' +
                      (isPastCell ? 'bg-emerald-200/45 border-emerald-400/35' : 'bg-emerald-400/80 border-emerald-600/40')
                    }
                    style={openRidingCalBadgeCircleStyle}
                    aria-hidden
                  />
                ) : showOtherOnly ? (
                  <span
                    className="absolute z-[1] rounded-full bg-slate-200/60 border border-slate-400/35 pointer-events-none"
                    style={openRidingCalBadgeCircleStyle}
                    aria-hidden
                  />
                ) : null}
                {isConfirmedDay ? (
                  <span
                    className={
                      'open-riding-cal-participant-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white/90 ' +
                      (isPastCell ? 'bg-green-700/60 opacity-90' : 'bg-green-800')
                    }
                    style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% + 11.31px)', transform: 'translate(-50%, -50%)' }}
                    title="참석 확정"
                    aria-hidden
                  >
                    <svg className="block" width={7} height={7} viewBox="0 0 12 12" fill="none" aria-hidden>
                      <path d="M2.5 6L5 8.5L9.5 3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </span>
                ) : null}
                {panelTab !== 'pt' && settlementUnpaidDateKeys.has(key) ? (
                  <span
                    className={'open-riding-cal-settlement-badge absolute z-[20] pointer-events-none flex items-center justify-center rounded-full text-white shadow-sm ring-1 ring-white ' + (isPastCell ? 'bg-red-400/75 opacity-90' : 'bg-red-600')}
                    style={{ width: '11px', height: '11px', top: 'calc(50% - 11.31px)', left: 'calc(50% - 11.31px)', transform: 'translate(-50%, -50%)', fontSize: '8px', lineHeight: 1, fontWeight: 700 }}
                    title="미입금 정산 있음"
                    aria-hidden
                  >
                    ₩
                  </span>
                ) : null}
                {panelTab === 'pt' ? null : openRidingCalCountBadge(rideCountByDateKey[key], isPastCell)}
                <span className={dayNumClass + (isTodayCell ? ' open-riding-cal-today-num' : '')}>{cell.day}</span>
              </button>
            );
          })}
        </div>
        <div
          className="mt-3 rounded-xl p-3 border-2 border-slate-400 bg-slate-50/80 shadow-sm open-riding-selected-day-list-panel"
        >
          <h4 className="text-sm font-semibold text-slate-800 mb-2 m-0">
            {selectedKey ? formatMdDowFromYmdSeoul(selectedKey) || selectedKey : '날짜를 선택하세요'}
          </h4>
          {panelTab === 'pt' ? (
            ptState.error ? (
              <p className="text-sm text-red-600 m-0">{ptState.error}</p>
            ) : !selectedKey ? (
              <p className="text-sm text-slate-400 m-0">달력에서 날짜를 탭하면 개인레슨이 표시됩니다.</p>
            ) : ptLessonsForSelectedDay.length === 0 ? (
              <p className="text-sm text-slate-400 m-0">이 날 지정된 개인레슨이 없습니다.</p>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto m-0 p-0 list-none">
                {ptLessonsForSelectedDay.map(renderPtLessonRow)}
              </ul>
            )
          ) : !selectedKey ? (
            <p className="text-sm text-slate-400 m-0">달력에서 날짜를 탭하면 목록이 표시됩니다.</p>
          ) : ridesForSelectedDay.length === 0 && ptLessonsForSelectedDay.length === 0 ? (
            <p className="text-sm text-slate-400 m-0">이 날 등록된 모임이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-56 overflow-y-auto m-0 p-0 list-none">
              {ptLessonsForSelectedDay.map(renderPtLessonRow)}
              {ridesForSelectedDay.map(function (r) {
                return openRidingRenderMonthRideListRowShared(
                  r,
                  { selectedDayListPanel: true },
                  { userId: userId, onSelectRide: onSelectRide, inviteCheckPhone: inviteCheckPhone, workoutInfoById: workoutInfoById }
                );
              })}
            </ul>
          )}
        </div>
        </React.Fragment>
        )}
      </div>
      {ptFormOpen ? (
        <ClubPtLessonFormModal
          groupId={groupId}
          onClose={function () { setPtFormOpen(false); }}
          onSaved={function () {
            setPtFormOpen(false);
            setPtReloadTick(function (n) { return n + 1; });
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast('개인레슨을 저장했습니다.', 'success');
          }}
        />
      ) : null}
      {ptEdit ? (
        <ClubPtLessonEditModal
          groupId={groupId}
          lesson={ptEdit}
          onClose={function () { setPtEdit(null); }}
          onSaved={function () {
            setPtEdit(null);
            setPtReloadTick(function (n) { return n + 1; });
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast('개인레슨을 수정했습니다.', 'success');
          }}
        />
      ) : null}
      {ptDetail ? (function () {
        var mine = String(ptDetail.userId || '') === String(userId || '');
        var done = !!ptDetail.completedAt;
        return (
          <ClubMissionDetailModal
            groupId={groupId}
            mission={{ id: null, title: '개인레슨' }}
            step={{ ord: ptDetail.ord, workoutId: ptDetail.workoutId, workoutSource: ptDetail.workoutSource, title: ptDetail.title, totalSeconds: ptDetail.totalSeconds }}
            state={done ? 'done' : 'next'}
            canStart={mine && !done}
            blockedReason={done ? '이미 완료한 개인레슨입니다.' : !mine ? '본인에게 지정된 레슨만 시작할 수 있습니다.' : ''}
            result={null}
            titleText="개인레슨 상세"
            subtitleText={(ptDetail.name ? ptDetail.name + ' · ' : '') + ptDetail.ord + '회차 · ' + (formatMdDowFromYmdSeoul(clubPtYmdSeoul(ptDetail.scheduledAt)) || '') + ' ' + clubPtHmSeoul(ptDetail.scheduledAt) + (done ? ' (완료)' : '')}
            ptLessonId={ptDetail.id}
            onClose={function () { setPtDetail(null); }}
          />
        );
      })() : null}
      {missionFormOpen ? (
        <ClubMissionFormModal
          groupId={groupId}
          mission={missionFormMode === 'create' ? null : missionState.data && missionState.data.mission}
          onClose={function () { setMissionFormOpen(false); }}
          onSaved={function (res) {
            setMissionFormOpen(false);
            if (res && res.id) selectedMissionIdRef.current = String(res.id); // 저장한 미션을 선택
            reloadMission();
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') window.showToast('미션을 저장했습니다.', 'success');
          }}
        />
      ) : null}
    </section>
  );
}

/** 라이딩 생성(그룹세션) > 클럽 전용 워크아웃 > "새 클럽 전용 워크아웃 만들기" — 워크아웃 작성
 * 화면(workoutBuilderScreen, 전역 DOM 화면)을 재사용한다. 그 화면으로 이동하려면 openRidingRoomScreen을
 * 벗어나야 하는데, app.js가 그 화면을 벗어날 때 destroyOpenRidingRoomReact()로 React 트리를
 * 통째로 언마운트해버려서 이 폼의 state가 사라진다 — sessionStorage에 폼 스냅샷을 남겨두고
 * 워크아웃 작성 화면에서 돌아와 재마운트될 때 복원한다(5분 지나면 만료 취급, 2026-09). */
var OPEN_RIDING_CLUB_WORKOUT_DRAFT_KEY = 'stelvio_openRiding_groupSessionWorkoutDraft';
var OPEN_RIDING_CLUB_WORKOUT_DRAFT_MAX_AGE_MS = 5 * 60 * 1000;

function peekOpenRidingClubWorkoutDraftForResume() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    var raw = sessionStorage.getItem(OPEN_RIDING_CLUB_WORKOUT_DRAFT_KEY);
    if (!raw) return null;
    var draft = JSON.parse(raw);
    if (!draft || !draft.groupId || !draft.createdAt) return null;
    if (Date.now() - Number(draft.createdAt) > OPEN_RIDING_CLUB_WORKOUT_DRAFT_MAX_AGE_MS) return null;
    return draft;
  } catch (e) {
    return null;
  }
}

function readOpenRidingClubWorkoutDraft(groupId, editRideId) {
  var draft = peekOpenRidingClubWorkoutDraftForResume();
  if (!draft) return null;
  if (String(draft.groupId || '') !== String(groupId || '')) return null;
  if (String(draft.editRideId || '') !== String(editRideId || '')) return null;
  return draft;
}

function writeOpenRidingClubWorkoutDraft(draft) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(
      OPEN_RIDING_CLUB_WORKOUT_DRAFT_KEY,
      JSON.stringify(Object.assign({ createdAt: Date.now() }, draft))
    );
  } catch (e) {}
}

function clearOpenRidingClubWorkoutDraft() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(OPEN_RIDING_CLUB_WORKOUT_DRAFT_KEY);
  } catch (e) {}
}

/** 생성·수정 폼 — editRideId 있으면 수정 모드 */
function OpenRidingCreateForm(props) {
  var _svcForm = getOpenRidingServiceFns();
  var createRide = _svcForm.createRide;
  var uploadRideGpx = _svcForm.uploadRideGpx;
  var fetchRideById = _svcForm.fetchRideById;
  var updateRideByHost = _svcForm.updateRideByHost;
  var _koForm = getKoreaRegionOptions();
  var RIDING_LEVEL_OPTIONS = _koForm.RIDING_LEVEL_OPTIONS;

  var firestore = props.firestore;
  var storage = props.storage;
  var hostUserId = props.hostUserId;
  var editRideId = props.editRideId || null;
  var copyFromRideId = props.copyFromRideId || null;
  var sourceRideId = editRideId || copyFromRideId;
  var isCopyMode = !!copyFromRideId && !editRideId;
  var initialInviteSelected = props.initialInviteSelected || null;
  var presetGroupId = String(props.presetGroupId || '').trim();
  var onCreated = props.onCreated || function () {};
  var onEditSaved = props.onEditSaved || function () {};
  var onEditNavMoim = props.onEditNavMoim;
  var onEditNavDetail = props.onEditNavDetail;
  var onEditNavDelete = props.onEditNavDelete;
  var onCopyCancel = props.onCopyCancel || function () {};
  var moimCategoryProp = props.moimCategory || '';
  var moimCopy = props.moimCopy || getOpenRidingMoimCopy(moimCategoryProp || 'CYCLE');
  var moimCatApi = typeof window !== 'undefined' ? window.openRidingMoimCategory || {} : {};
  var initialFormCategory =
    typeof moimCatApi.resolveInitialMoimCategory === 'function'
      ? moimCatApi.resolveInitialMoimCategory({ moimCategory: moimCategoryProp })
      : 'CYCLE';

  var formRef = useRef(null);
  var initialInviteAppliedRef = useRef(false);
  var gpxFileInputRef = useRef(null);

  var _gpxSrcModal = useState(false);
  var showGpxSourceModal = _gpxSrcModal[0];
  var setShowGpxSourceModal = _gpxSrcModal[1];
  var _favCourseModal = useState(false);
  var showFavoriteCourseModal = _favCourseModal[0];
  var setShowFavoriteCourseModal = _favCourseModal[1];

  var st = useState(function () {
    var prof = getOpenRidingProfileDefaults();
    var runPack =
      typeof moimCatApi.runPackFormDefaults === 'function' ? moimCatApi.runPackFormDefaults() : {};
    var defaults = Object.assign(
      {
        category: initialFormCategory,
        title: '',
        date: getTodaySeoulYmd(),
        departureTime: '07:00',
        departureLocation: '',
        distance: 40,
        course: '',
        level: '중급',
        maxParticipants: 10,
        hostName: prof.hostName || '',
        contactInfo: prof.contactInfo || '',
        isContactPublic: true,
        region: '',
        gpxFile: null,
        gpxUrlExisting: null,
        isPrivate: false,
        invitePending: [],
        inviteSelected: [],
        rideJoinPassword: '',
        /** 그룹세션(인도어 훈련 모임) — CYCLE 클럽 상세에서 생성할 때만 선택 가능 */
        isGroupSession: false,
        /** 개인세션 — isGroupSession 과 함께 true(표시·클럽 전용 워크아웃 동일), 달력 클릭 시 개인훈련 화면으로 이동 */
        isPersonalSession: false,
        sessionTimes: ['07:00'],
        workoutId: '',
        workoutSource: ''
      },
      openRidingPackRulesFormDefaults(),
      runPack
    );
    var draft = readOpenRidingClubWorkoutDraft(presetGroupId, editRideId);
    return draft && draft.form && typeof draft.form === 'object' ? Object.assign({}, defaults, draft.form) : defaults;
  });
  var form = st[0];
  var setForm = st[1];
  /** 수정 모드의 그룹세션 소속 클럽 — 생성 때는 props.presetGroupId, 수정 때는 불러온 모임의 groupId */
  var _rideGid = useState('');
  var rideGroupId = _rideGid[0];
  var setRideGroupId = _rideGid[1];
  var groupSessionGroupId = presetGroupId || rideGroupId;
  var _workoutPicker = useState(function () {
    var draft = readOpenRidingClubWorkoutDraft(presetGroupId, editRideId);
    return { tab: (draft && draft.workoutPickerTab) || 'gas', gas: [], club: [], loading: false };
  });
  var workoutPicker = _workoutPicker[0];
  var setWorkoutPicker = _workoutPicker[1];
  /** STELVIO 워크아웃 목록(apiGetWorkouts)에는 세그먼트가 없다(제목·시간 등 요약 정보만) —
   * 그래프 표시를 위해 선택된 항목만 apiGetWorkout(id)로 상세(세그먼트 포함)를 따로 받아온다. */
  var _gasSegCache = useState({});
  var gasWorkoutSegmentsCache = _gasSegCache[0];
  var setGasWorkoutSegmentsCache = _gasSegCache[1];

  useEffect(
    function () {
      if (form.workoutSource !== 'gas' || !form.workoutId) return undefined;
      var wid = String(form.workoutId);
      if (gasWorkoutSegmentsCache[wid] !== undefined) return undefined;
      if (typeof window === 'undefined' || typeof window.apiGetWorkout !== 'function') return undefined;
      var cancelled = false;
      window.apiGetWorkout(wid).then(function (r) {
        if (cancelled) return;
        var segs = r && r.success && r.item && Array.isArray(r.item.segments) ? r.item.segments : [];
        setGasWorkoutSegmentsCache(function (prev) {
          return Object.assign({}, prev, { [wid]: segs });
        });
      }).catch(function () {
        if (!cancelled) {
          setGasWorkoutSegmentsCache(function (prev) {
            return Object.assign({}, prev, { [wid]: [] });
          });
        }
      });
      return function () {
        cancelled = true;
      };
    },
    [form.workoutSource, form.workoutId]
  );

  /** 그룹세션 모드 진입 시 워크아웃 선택기용 목록(기존/클럽 전용)을 로드.
   * 워크아웃 작성 화면에서 새 클럽 전용 워크아웃을 만들고 돌아온 경우, 이 목록을 받아온 직후
   * 그 워크아웃을 자동 선택하고 드래프트를 소비(삭제)한다. */
  useEffect(
    function () {
      if (!form.isGroupSession) return undefined;
      var cancelled = false;
      setWorkoutPicker(function (prev) { return Object.assign({}, prev, { loading: true }); });
      var gasPromise =
        typeof window !== 'undefined' && typeof window.apiGetWorkouts === 'function'
          ? window.apiGetWorkouts().then(function (r) {
              return r && r.success && Array.isArray(r.items) ? r.items : [];
            }).catch(function () { return []; })
          : Promise.resolve([]);
      var svcGroup = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
      var clubPromise =
        groupSessionGroupId && typeof svcGroup.fetchClubWorkouts === 'function'
          ? svcGroup.fetchClubWorkouts(groupSessionGroupId).catch(function () { return []; })
          : Promise.resolve([]);
      Promise.all([gasPromise, clubPromise]).then(function (results) {
        if (cancelled) return;
        setWorkoutPicker(function (prev) {
          return Object.assign({}, prev, { gas: results[0] || [], club: results[1] || [], loading: false });
        });
        var resumedDraft = readOpenRidingClubWorkoutDraft(groupSessionGroupId, editRideId);
        if (resumedDraft) {
          if (resumedDraft.newWorkout && resumedDraft.newWorkout.id) {
            set('workoutId', String(resumedDraft.newWorkout.id));
            set('workoutSource', 'club');
            setWorkoutPicker(function (prev) { return Object.assign({}, prev, { tab: 'club' }); });
          }
          clearOpenRidingClubWorkoutDraft();
        }
      });
      return function () {
        cancelled = true;
      };
    },
    [form.isGroupSession, groupSessionGroupId]
  );

  var formCategory =
    typeof moimCatApi.normalizeMoimCategory === 'function'
      ? moimCatApi.normalizeMoimCategory(form.category)
      : String(form.category || 'CYCLE').toUpperCase() === 'RUN'
        ? 'RUN'
        : 'CYCLE';
  var isRunMoimForm = formCategory === 'RUN';
  var RUN_LEVEL_OPTIONS =
    moimCatApi.RUN_LEVEL_OPTIONS && moimCatApi.RUN_LEVEL_OPTIONS.length
      ? moimCatApi.RUN_LEVEL_OPTIONS
      : [];
  var RUN_ROTATION_OPTIONS =
    moimCatApi.RUN_ROTATION_OPTIONS && moimCatApi.RUN_ROTATION_OPTIONS.length
      ? moimCatApi.RUN_ROTATION_OPTIONS
      : [];
  var RUN_GEAR_FIELDS =
    moimCatApi.RUN_GEAR_FIELDS && moimCatApi.RUN_GEAR_FIELDS.length ? moimCatApi.RUN_GEAR_FIELDS : [];
  var _busy = useState(false);
  var isBusy = _busy[0];
  var setBusy = _busy[1];

  var _valDlg = useState({ open: false, text: '' });
  var validationDlg = _valDlg[0];
  var setValidationDlg = _valDlg[1];
  var _hostChargeDlg = useState({ open: false, remaining: null });
  var hostChargeDlg = _hostChargeDlg[0];
  var setHostChargeDlg = _hostChargeDlg[1];

  var _rideSido = useState('');
  var rideFormSidoPick = _rideSido[0];
  var setRideFormSidoPick = _rideSido[1];
  var _rideGu = useState('');
  var rideFormDistrictPick = _rideGu[0];
  var setRideFormDistrictPick = _rideGu[1];

  useEffect(
    function () {
      setRideFormDistrictPick('');
    },
    [rideFormSidoPick]
  );

  var openRidingRideFormRegionSig =
    getKoreaRegionGroupsResolved().length * 100000 + (window.KOREA_SIGUNGU_OPTIONS || []).length;

  var rideFormDistrictsForSido = useMemo(
    function () {
      var groups = getKoreaRegionGroupsResolved();
      var fn = typeof window !== 'undefined' ? window.getDistrictsForSido : null;
      if (typeof fn === 'function') return fn(rideFormSidoPick);
      var ri;
      for (ri = 0; ri < groups.length; ri++) {
        if (groups[ri].sido === rideFormSidoPick) {
          return Array.isArray(groups[ri].districts) ? groups[ri].districts.slice() : [];
        }
      }
      return [];
    },
    [rideFormSidoPick, openRidingRideFormRegionSig]
  );

  var rideFormRegionGroupsUi = getKoreaRegionGroupsResolved();

  function applyRideFormRegionFromPicker() {
    var t = resolveOpenRidingFullRegionLabel(rideFormSidoPick, rideFormDistrictPick, rideFormDistrictsForSido);
    if (!t) return;
    set('region', t);
    setRideFormSidoPick('');
    setRideFormDistrictPick('');
  }

  function clearRideFormRegion() {
    set('region', '');
  }

  useEffect(function () {
    if (typeof window === 'undefined') return undefined;

    function onAddressBookPayload(data) {
      openRidingMergeAddressBookIntoInvitePending(data, setForm);
    }

    var prevMain = window.onAddressBookSelected;
    var prevAlt = window.onOpenRidingAddressBookSelected;
    var prevPick = window.stelvioAddressBookPicked;

    window.onAddressBookSelected = function (data) {
      if (typeof prevMain === 'function') {
        try {
          prevMain(data);
        } catch (e0) {}
      }
      onAddressBookPayload(data);
    };
    window.onOpenRidingAddressBookSelected = onAddressBookPayload;
    window.stelvioAddressBookPicked = onAddressBookPayload;

    function onMessage(ev) {
      var d = ev && ev.data;
      if (typeof d === 'string') {
        var s = String(d).trim();
        if (!s) return;
        try {
          d = JSON.parse(s);
        } catch (_eParse) {
          return;
        }
      }
      if (Array.isArray(d) && d.length) {
        onAddressBookPayload(d);
        return;
      }
      if (d == null || typeof d !== 'object') return;
      var t = d.type != null ? String(d.type) : '';
      if (
        t === 'OPEN_RIDING_ADDRESS_BOOK' ||
        t === 'OPEN_RIDING_ADDRESS_BOOK_SELECTED' ||
        t === 'OPEN_RIDING_OPEN_ADDRESS_BOOK_RESULT' ||
        t === 'OPEN_ADDRESS_BOOK_RESULT' ||
        t === 'OPEN_ADDRESS_BOOK_SELECTED' ||
        t === 'addressBookSelected' ||
        t === 'ADDRESS_BOOK_SELECTED' ||
        t === 'stelvio.addressBook'
      ) {
        onAddressBookPayload(
          d.payload != null
            ? d.payload
            : d.contacts != null
              ? d.contacts
              : d.items != null
                ? d.items
                : d.data != null
                  ? d.data
                  : d
        );
      }
    }

    function onAddressBookDomEvent(ev) {
      var detail = ev && ev.detail != null ? ev.detail : null;
      if (detail == null) return;
      onAddressBookPayload(detail);
    }
    window.addEventListener('addressBookSelected', onAddressBookDomEvent);
    window.addEventListener('openRidingAddressBookSelected', onAddressBookDomEvent);
    window.addEventListener('message', onMessage);

    return function () {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('addressBookSelected', onAddressBookDomEvent);
      window.removeEventListener('openRidingAddressBookSelected', onAddressBookDomEvent);
      window.onAddressBookSelected = prevMain;
      window.onOpenRidingAddressBookSelected = prevAlt;
      window.stelvioAddressBookPicked = prevPick;
    };
  }, []);

  /** 클럽 상세 → 라이딩 생성: 멤버를 선택된 목록에 미리 채움 */
  useEffect(
    function () {
      if (initialInviteAppliedRef.current) return;
      if (!Array.isArray(initialInviteSelected) || !initialInviteSelected.length) return;
      initialInviteAppliedRef.current = true;
      setForm(function (f) {
        var seedKeys = {};
        initialInviteSelected.forEach(function (row) {
          if (row && row.key) seedKeys[row.key] = true;
        });
        var n = {};
        for (var k in f) n[k] = f[k];
        n.inviteSelected = initialInviteSelected.slice();
        n.invitePending = (f.invitePending || []).filter(function (p) {
          return !p || !p.key || !seedKeys[p.key];
        });
        return n;
      });
    },
    [initialInviteSelected]
  );

  /** Firestore 친구 목록 → 초대 후보(invitePending)에 병합 */
  useEffect(
    function () {
      if (!firestore || !hostUserId) return undefined;
      var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
      if (typeof fr.loadFriendsForInviteMerge !== 'function') return undefined;
      var cancelled = false;
      fr.loadFriendsForInviteMerge(firestore, String(hostUserId).trim())
        .then(function (rows) {
          if (cancelled || !rows || !rows.length) return;
          setForm(function (f) {
            var pending = (f.invitePending || []).slice();
            var keysP = {};
            pending.forEach(function (p) {
              keysP[p.key] = true;
            });
            (f.inviteSelected || []).forEach(function (s) {
              keysP[s.key] = true;
            });
            var added = false;
            rows.forEach(function (row) {
              if (!row || !row.key || keysP[row.key]) return;
              keysP[row.key] = true;
              pending.push({
                name: row.name,
                phone: row.phone,
                key: row.key,
                friendUid: row.friendUid != null ? String(row.friendUid).trim() : undefined
              });
              added = true;
            });
            if (!added) return f;
            var n = {};
            for (var k in f) n[k] = f[k];
            n.invitePending = pending;
            return n;
          });
        })
        .catch(function () {});
      return function () {
        cancelled = true;
      };
    },
    [firestore, hostUserId]
  );

  var _hyd = useState(!sourceRideId);
  var editHydrated = _hyd[0];
  var setEditHydrated = _hyd[1];

  useEffect(
    function () {
      if (!sourceRideId || !firestore || typeof fetchRideById !== 'function') {
        setEditHydrated(true);
        return;
      }
      var cancelled = false;
      setEditHydrated(false);
      fetchRideById(firestore, sourceRideId)
        .then(function (ride) {
          if (cancelled) return;
          if (!ride) {
            setEditHydrated(true);
            return;
          }
          var ts = ride.date != null ? openRidingCoerceRideDateToDate(ride.date) : null;
          var ymd = ts ? dateKey(ts.getFullYear(), ts.getMonth(), ts.getDate()) : getTodaySeoulYmd();
          var prof = getOpenRidingProfileDefaults();
          var _svcN = getOpenRidingServiceFns();
          var normFn =
            typeof _svcN.normalizePhoneDigits === 'function'
              ? _svcN.normalizePhoneDigits
              : function (s) {
                  return String(s || '').replace(/\D/g, '');
                };
          var il = Array.isArray(ride.invitedList) ? ride.invitedList : [];
          var idp =
            ride.inviteDisplayByPhone &&
            typeof ride.inviteDisplayByPhone === 'object' &&
            !Array.isArray(ride.inviteDisplayByPhone)
              ? ride.inviteDisplayByPhone
              : {};
          var fuidMap =
            ride.inviteFriendUidByPhone &&
            typeof ride.inviteFriendUidByPhone === 'object' &&
            !Array.isArray(ride.inviteFriendUidByPhone)
              ? ride.inviteFriendUidByPhone
              : {};
          function lookupInviteFriendUid(normKey) {
            if (!normKey || normKey.length < 8) return undefined;
            if (fuidMap[normKey] != null && String(fuidMap[normKey]).trim()) {
              return String(fuidMap[normKey]).trim();
            }
            var w8 = normKey.slice(-8);
            var fk = Object.keys(fuidMap);
            for (var fi = 0; fi < fk.length; fi++) {
              var nk = normFn(String(fk[fi]));
              if (
                nk === normKey ||
                (nk.length >= 8 && nk.slice(-8) === w8)
              ) {
                return String(fuidMap[fk[fi]]).trim();
              }
            }
            return undefined;
          }
          var inviteSelected = isCopyMode
            ? []
            : il.map(function (phone) {
                var p = String(phone != null ? phone : '');
                var k = normFn(p);
                var nm = idp[k] && String(idp[k]).trim() ? String(idp[k]).trim() : '';
                if (isOpenRidingInvitePlaceholderDisplayName(nm)) nm = '';
                if (!nm && k.length >= 4) {
                  nm = '끝자리 ' + k.slice(-4);
                } else if (!nm) {
                  nm = '초대 대상';
                }
                var fUid = lookupInviteFriendUid(k);
                var rowOut = { name: nm, phone: p, key: k };
                if (fUid) rowOut.friendUid = fUid;
                return rowOut;
              });
          /* 그룹세션(인도어 훈련 모임) 수정 — 생성 화면과 같은 항목(세션명·날짜·시간·참가 인원·워크아웃)으로 열기 위해
             그룹세션 필드도 채운다. 수정은 모임 1건이라 시간대는 그 모임의 출발 시각 1개. */
          var gsEdit = !!ride.isGroupSession && !isCopyMode;
          var gsExtra = gsEdit
            ? {
                isGroupSession: true,
                isPersonalSession: !!ride.isPersonalSession,
                sessionTimes: [String(ride.departureTime || '07:00')],
                workoutId: ride.workoutId != null ? String(ride.workoutId) : '',
                workoutSource: ride.workoutSource ? String(ride.workoutSource) : 'gas'
              }
            : {};
          if (gsEdit) {
            setRideGroupId(String(ride.groupId || '').trim());
            setWorkoutPicker(function (prev) {
              return Object.assign({}, prev, { tab: gsExtra.workoutSource === 'club' ? 'club' : 'gas' });
            });
          }
          setForm(
            Object.assign(
              {
                category:
                  typeof moimCatApi.normalizeMoimCategory === 'function'
                    ? moimCatApi.normalizeMoimCategory(ride.category)
                    : 'CYCLE',
                title: String(ride.title || ''),
                date: isCopyMode ? '' : ymd,
                departureTime: isCopyMode ? '07:00' : String(ride.departureTime || '07:00'),
                departureLocation: String(ride.departureLocation || ''),
                distance: Number(ride.distance) || 40,
                course: String(ride.course || ''),
                level: String(ride.level || '중급'),
                maxParticipants: Math.max(1, Number(ride.maxParticipants) || 10),
                hostName: String(ride.hostName || prof.hostName || ''),
                contactInfo: String(ride.contactInfo || prof.contactInfo || ''),
                isContactPublic: isCopyMode ? true : ride.isContactPublic !== false,
                region: String(ride.region || ''),
                gpxFile: null,
                gpxUrlExisting: ride.gpxUrl != null ? String(ride.gpxUrl) : null,
                isPrivate: !!ride.isPrivate,
                invitePending: [],
                inviteSelected: inviteSelected,
                rideJoinPassword: isCopyMode
                  ? ''
                  : String(ride.rideJoinPassword != null ? ride.rideJoinPassword : '')
                      .replace(/\D/g, '')
                      .slice(0, 4)
              },
              openRidingApplyPackRulesFromRide(ride),
              gsExtra
            )
          );
          setEditHydrated(true);
        })
        .catch(function () {
          if (!cancelled) setEditHydrated(true);
        });
      return function () {
        cancelled = true;
      };
    },
    [sourceRideId, isCopyMode, firestore]
  );

  var _cph = useState(null);
  var createFormPeakHint = _cph[0];
  var setCreateFormPeakHint = _cph[1];

  useEffect(
    function () {
      if (isRunMoimForm) {
        setCreateFormPeakHint(null);
        return undefined;
      }
      if (!hostUserId) {
        setCreateFormPeakHint(null);
        return undefined;
      }
      setCreateFormPeakHint({ loading: true });
      var cancelled = false;
      var prof = readOpenRidingProfileFtpWeight();
      var uid = String(hostUserId);
      var levelVals = RIDING_LEVEL_OPTIONS.map(function (o) {
        return o.value;
      });

      function applyHint(peakW, wKg, usedPeak) {
        var pw = Number(peakW) > 0 ? Number(peakW) : prof.ok ? prof.ftp : 0;
        var ww =
          Number(peakW) > 0 && Number(wKg) > 0 ? Number(wKg) : prof.ok ? prof.weight : 0;
        var calcFn = typeof window !== 'undefined' ? window.calculateSpeedOnFlat : null;
        var spd =
          calcFn && pw > 0 && ww > 0 ? Math.round(calcFn(pw, ww) * 10) / 10 : 0;
        var summ =
          typeof window !== 'undefined' &&
          typeof window.getMaxRidingLevelsForPeakParticipation === 'function'
            ? window.getMaxRidingLevelsForPeakParticipation(pw, ww, levelVals)
            : { maxGoLevel: null, maxCautionLevel: null };
        if (!cancelled) {
          setCreateFormPeakHint({
            loading: false,
            soloSpeedKmh: spd,
            usedPeak: !!(usedPeak && Number(peakW) > 0),
            maxGoLevel: summ.maxGoLevel,
            maxCautionLevel: summ.maxCautionLevel,
            profileOk: prof.ok
          });
        }
      }

      var params = new URLSearchParams({
        period: 'rolling6m',
        duration: '60min',
        gender: 'all'
      });
      params.set('uid', uid);
      fetch(
        'https://us-central1-stelvio-ai.cloudfunctions.net/getPeakPowerRanking?' + params.toString(),
        { mode: 'cors' }
      )
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          if (cancelled) return;
          if (!data || !data.success || !data.byCategory) {
            applyHint(0, 0, false);
            return;
          }
          var merged = mergePeakRankingEntriesFromByCategory(data.byCategory);
          var entry =
            merged.filter(function (e) {
              return e.userId === uid;
            })[0] || data.currentUser;
          var peakW = entry && Number(entry.watts) > 0 ? Number(entry.watts) : 0;
          var wKg = entry && Number(entry.weightKg) > 0 ? Number(entry.weightKg) : 0;
          applyHint(peakW, wKg, peakW > 0);
        })
        .catch(function () {
          if (!cancelled) applyHint(0, 0, false);
        });

      return function () {
        cancelled = true;
      };
    },
    [hostUserId, RIDING_LEVEL_OPTIONS.length, isRunMoimForm]
  );

  var createFormPeakHintLoading =
    !!hostUserId && (!createFormPeakHint || createFormPeakHint.loading === true);

  var _dm = useState(false);
  var dateModalOpen = _dm[0];
  var setDateModalOpen = _dm[1];
  var _py = useState(new Date().getFullYear());
  var pickerY = _py[0];
  var setPickerY = _py[1];
  var _pm = useState(1);
  var pickerM = _pm[0];
  var setPickerM = _pm[1];

  function set(k, v) {
    setForm(function (prev) {
      var n = {};
      for (var key in prev) n[key] = prev[key];
      n[k] = v;
      return n;
    });
  }

  function openKoreanDateModal() {
    var p = String(form.date || '').split('-');
    var y = parseInt(p[0], 10);
    var mo = parseInt(p[1], 10);
    if (!isNaN(y) && !isNaN(mo)) {
      setPickerY(y);
      setPickerM(mo);
    } else {
      var t = getTodaySeoulYmd().split('-');
      setPickerY(parseInt(t[0], 10));
      setPickerM(parseInt(t[1], 10));
    }
    setDateModalOpen(true);
  }

  function shiftPickerMonth(delta) {
    var y = pickerY;
    var m = pickerM + delta;
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    while (m > 12) {
      m -= 12;
      y += 1;
    }
    setPickerY(y);
    setPickerM(m);
  }

  var hmPick = parseHmFromDeparture(form.departureTime);
  var minuteOptions = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
  var hourOptions = [];
  for (var hi = 0; hi < 24; hi++) hourOptions.push(hi);

  var seoulTodayYmd = getTodaySeoulYmd();
  var firstDow = seoulFirstDayOfWeekSun0(pickerY, pickerM);
  var dim = daysInGregorianMonth(pickerY, pickerM);
  var pickerCells = [];
  var ci;
  for (ci = 0; ci < firstDow; ci++) pickerCells.push(null);
  for (ci = 1; ci <= dim; ci++) pickerCells.push(ci);
  while (pickerCells.length % 7 !== 0) pickerCells.push(null);

  function closeFormValidationDialog() {
    setValidationDlg({ open: false, text: '' });
  }

  function openFormValidationDialog(text) {
    setValidationDlg({ open: true, text: text });
  }

  /** 스텔비오 종료 확인 팝업과 유사한 단일 확인 알림 (모바일 WebView에서 native validation 무반응 대비) */
  function showFormValidationMessages(errors) {
    var list = Array.isArray(errors) ? errors.filter(function (s) { return s && String(s).trim(); }) : [];
    if (!list.length) return;
    var body =
      list.length === 1
        ? list[0]
        : '다음 내용을 확인해 주세요.\n\n' + list.map(function (line) { return '· ' + line; }).join('\n');
    openFormValidationDialog(body);
  }

  async function fetchUserAccPointsForOpenRiding(uid) {
    var key = String(uid != null ? uid : '').trim();
    if (!key) return null;
    try {
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function') {
        var row = await window.getUserByUid(key);
        var n = Number(row && row.acc_points != null ? row.acc_points : NaN);
        if (Number.isFinite(n)) return n;
      }
    } catch (_e) {}
    try {
      if (typeof window !== 'undefined' && window.currentUser) {
        var n2 = Number(window.currentUser.acc_points != null ? window.currentUser.acc_points : NaN);
        if (Number.isFinite(n2)) return n2;
      }
    } catch (_e2) {}
    return null;
  }

  async function submitCore(skipHostChargeConfirm) {
    var distParsed = form.distance === '' || form.distance === null || form.distance === undefined ? NaN : Number(form.distance);
    var maxParsed =
      form.maxParticipants === '' || form.maxParticipants === null || form.maxParticipants === undefined
        ? NaN
        : Number(form.maxParticipants);

    var checkList = [];
    if (!firestore || !hostUserId) {
      checkList.push('라이딩을 저장할 수 없습니다. 로그인 상태와 네트워크를 확인해 주세요.');
    }
    if (!String(form.title || '').trim()) {
      checkList.push('모임명을 입력해 주세요.');
    }
    if (!String(form.date || '').trim() || String(form.date).length < 10) {
      checkList.push('날짜를 선택해 주세요.');
    }
    if (!String(form.region || '').trim()) {
      checkList.push('지역이 선택되지 않았습니다. 시·도·구·군을 선택한 뒤 「추가」를 눌러 주세요.');
    }
    if (!String(form.departureLocation || '').trim()) {
      checkList.push('출발 장소를 입력해 주세요.');
    }
    if (!Number.isFinite(distParsed) || distParsed < 1) {
      checkList.push('거리(km)를 1 이상 입력해 주세요.');
    }
    if (!Number.isFinite(maxParsed) || maxParsed < 1) {
      checkList.push('최대 인원을 1 이상 입력해 주세요.');
    }
    if (!String(form.hostName || '').trim()) {
      checkList.push('방장명을 입력해 주세요.');
    }
    if (!String(form.contactInfo || '').trim()) {
      checkList.push('연락처를 입력해 주세요.');
    }
    if (
      typeof moimCatApi.isValidLevelForCategory === 'function' &&
      !moimCatApi.isValidLevelForCategory(form.level, formCategory)
    ) {
      checkList.push(isRunMoimForm ? '러닝 레벨을 선택해 주세요.' : '레벨을 선택해 주세요.');
    }
    if (checkList.length) {
      showFormValidationMessages(checkList);
      return;
    }
    if (!editRideId && !skipHostChargeConfirm) {
      var hostAcc = await fetchUserAccPointsForOpenRiding(hostUserId);
      if (Number.isFinite(hostAcc) && hostAcc < 100 && !openRidingIsPointExemptViewer()) {
        showFormValidationMessages(['누적 포인트가 부족합니다. 모임 주최에는 100SP가 필요합니다.']);
        return;
      }
      var remain = Number.isFinite(hostAcc) ? Math.max(0, Math.floor(hostAcc - 100)) : null;
      setHostChargeDlg({ open: true, remaining: remain });
      return;
    }

    setBusy(true);
    try {
      var gpxUrl = form.gpxUrlExisting != null ? form.gpxUrlExisting : null;
      if (storage && form.gpxFile && typeof uploadRideGpx === 'function') {
        var reusedExistingCourse = null;
        var matchClient = typeof window !== 'undefined' ? window.openRidingReadClient : null;
        if (matchClient && typeof matchClient.matchExistingGpxCourseRouted === 'function') {
          try {
            var gpxTextForMatch = await openRidingReadFileAsText(form.gpxFile);
            reusedExistingCourse = await matchClient.matchExistingGpxCourseRouted(
              hostUserId,
              formCategory,
              gpxTextForMatch
            );
          } catch (eMatch) {
            reusedExistingCourse = null;
          }
        }
        if (reusedExistingCourse && reusedExistingCourse.gpxUrl) {
          // 기존 코스 라이브러리에 지오메트리상 동일한 코스가 이미 있음 — 새로 업로드하지 않고 재사용
          gpxUrl = reusedExistingCourse.gpxUrl;
        } else {
          var draftPrefix = editRideId ? String(editRideId) : 'draft/' + hostUserId;
          var draftId = draftPrefix + '/' + Date.now();
          gpxUrl = await uploadRideGpx(storage, form.gpxFile, draftId);
        }
      }
      var d = new Date(form.date + 'T12:00:00+09:00');
      var packRidingRulesPayload =
        typeof moimCatApi.buildPackRidingRulesPayloadFromForm === 'function'
          ? moimCatApi.buildPackRidingRulesPayloadFromForm(form, formCategory)
          : {
              rotation: form.packRotation,
              nodrop: form.packNodrop,
              gear: {
                helmet: !!form.packGearHelmet,
                lights: !!form.packGearLights,
                puncture: !!form.packGearPuncture,
                water: !!form.packGearWater
              },
              minorsAllowed: form.packMinorsAllowed,
              openSectionText: form.packOpenSectionText,
              supplySectionText: form.packSupplySectionText,
              feeText: form.packFeeText,
              cancelConditionText: form.packCancelConditionText
            };
      var ridePayloadBase = {
          title: form.title,
          date: d,
          departureTime: form.departureTime,
          departureLocation: form.departureLocation,
          distance: distParsed,
          course: form.course,
          level: form.level,
          maxParticipants: Math.max(1, Math.floor(maxParsed)),
          hostName: form.hostName,
          contactInfo: form.contactInfo,
          isContactPublic: !!form.isContactPublic,
          /* 클럽/크루 상세의 "모임 생성"으로 들어온 경우에만 채워짐(수정 시에는 항상 빈 문자열이라
             updateRideByHost가 무시함 — createRide에서만 실제로 저장됨). */
          groupId: presetGroupId,
          region: form.region,
          gpxUrl: gpxUrl,
          isPrivate: !!form.isPrivate,
          invitedList: (form.inviteSelected || []).map(function (x) { return x.phone; }),
          inviteDisplayByPhone: buildOpenRidingInviteDisplayMap(form.inviteSelected),
          inviteFriendUidByPhone: buildOpenRidingInviteFriendUidMap(form.inviteSelected),
          rideJoinPassword: form.isPrivate ? String(form.rideJoinPassword || '').replace(/\D/g, '').slice(0, 4) : '',
          packRidingRules: packRidingRulesPayload,
          category: formCategory
        };
      if (editRideId && typeof updateRideByHost === 'function') {
        await updateRideByHost(firestore, editRideId, hostUserId, ridePayloadBase);
        try {
          var svcEn0 = typeof window !== 'undefined' ? window.openRidingService || {} : {};
          if (
            typeof svcEn0.enrichInviteDisplayByPhoneFromUsers === 'function' &&
            ((form.inviteSelected && form.inviteSelected.length) || 0) > 0
          ) {
            await svcEn0.enrichInviteDisplayByPhoneFromUsers(firestore, editRideId, String(hostUserId).trim());
          }
        } catch (eEn0) {
          console.warn('[OpenRiding] 초대 표시 users 병합(수정) 실패:', eEn0 && eEn0.message ? eEn0.message : eEn0);
        }
        onEditSaved();
        return;
      }
      if (typeof createRide !== 'function') {
        showFormValidationMessages(['라이딩 저장 기능을 불러오지 못했습니다. 페이지를 새로고침해 주세요.']);
        return;
      }
      var rideId = await createRide(firestore, hostUserId, Object.assign({}, ridePayloadBase, {
        /** createRide 내부와 동일하게 명시(캐시·구버전 서비스 대비) */
        participants: hostUserId ? [String(hostUserId).trim()] : []
      }));
      /** 생성 직후 방장을 참석 확정으로 한 번 더 보장(Transaction, 비공개 방도 hostUid 예외) */
      if (rideId && hostUserId) {
        var svcJoin = typeof window !== 'undefined' ? window.openRidingService || {} : {};
        if (typeof svcJoin.joinRideTransaction === 'function') {
          try {
            await svcJoin.joinRideTransaction(
              firestore,
              rideId,
              String(hostUserId).trim(),
              String(form.hostName || '').trim().slice(0, 80) || '라이더',
              String(form.contactInfo || '').trim().slice(0, 80),
              { contactPublicToParticipants: !!form.isContactPublic, joinPasswordAttempt: '' }
            );
          } catch (eJoin) {
            console.warn('[OpenRiding] 생성 직후 방장 참석 명단 보정 실패:', eJoin && eJoin.message ? eJoin.message : eJoin);
          }
        }
        try {
          if (
            typeof svcJoin.enrichInviteDisplayByPhoneFromUsers === 'function' &&
            ((form.inviteSelected && form.inviteSelected.length) || 0) > 0
          ) {
            await svcJoin.enrichInviteDisplayByPhoneFromUsers(firestore, rideId, String(hostUserId).trim());
          }
        } catch (eEn1) {
          console.warn('[OpenRiding] 초대 표시 users 병합(생성) 실패:', eEn1 && eEn1.message ? eEn1.message : eEn1);
        }
      }
      onCreated(rideId);
    } catch (err) {
      var rawMsg = err && err.message ? String(err.message) : '';
      if (rawMsg === 'INSUFFICIENT_ACC_POINTS_HOST') {
        showFormValidationMessages(['누적 포인트가 부족합니다. 모임 주최에는 100SP가 필요합니다.']);
      } else {
        showFormValidationMessages([rawMsg || '모임 생성 처리 중 오류가 발생했습니다.']);
      }
    } finally {
      setBusy(false);
    }
  }

  /** 그룹세션(인도어 훈련 모임) 생성 — 일반 라이딩 생성과 달리 지역·GPX·초대·운영방식 등은
   * 관여하지 않고, 추가된 시간대 개수만큼 라이딩을 각각 생성한다(기존 createRide 재사용,
   * 그룹세션은 방장 SP 차감 없음 — createRide 내부에서 isGroupSession 플래그로 분기). */
  async function submitGroupSessionCore() {
    var checkList = [];
    if (!firestore || !hostUserId) checkList.push('그룹세션을 저장할 수 없습니다. 로그인 상태와 네트워크를 확인해 주세요.');
    if (!presetGroupId) checkList.push('클럽 상세 화면에서만 그룹세션을 만들 수 있습니다.');
    if (!String(form.title || '').trim()) checkList.push('세션명을 입력해 주세요.');
    if (!String(form.date || '').trim() || String(form.date).length < 10) checkList.push('날짜를 선택해 주세요.');
    var times = (form.sessionTimes || []).map(function (t) { return String(t || '').trim(); }).filter(Boolean);
    if (!times.length) checkList.push('시간을 1개 이상 추가해 주세요.');
    var maxParsed =
      form.maxParticipants === '' || form.maxParticipants === null || form.maxParticipants === undefined
        ? NaN
        : Number(form.maxParticipants);
    if (!Number.isFinite(maxParsed) || maxParsed < 1) checkList.push('참가 인원을 1 이상 입력해 주세요.');
    if (!form.workoutId) checkList.push('워크아웃을 선택해 주세요.');
    if (checkList.length) {
      showFormValidationMessages(checkList);
      return;
    }
    setBusy(true);
    try {
      var d = new Date(form.date + 'T12:00:00+09:00');
      var lastRideId = null;
      for (var i = 0; i < times.length; i++) {
        lastRideId = await createRide(firestore, hostUserId, {
          title: form.title,
          date: d,
          departureTime: times[i],
          departureLocation: '',
          distance: 0,
          course: '',
          level: '',
          maxParticipants: Math.max(1, Math.floor(maxParsed)),
          hostName: form.hostName,
          contactInfo: form.contactInfo,
          isContactPublic: false,
          groupId: presetGroupId,
          region: '',
          gpxUrl: null,
          isPrivate: false,
          invitedList: [],
          inviteDisplayByPhone: {},
          inviteFriendUidByPhone: {},
          rideJoinPassword: '',
          packRidingRules: {},
          category: 'CYCLE',
          /* 그룹세션은 생성자(코치 등)를 1번 참석자로 자동 확정하지 않는다 — 본인도 참가하려면
             일반 참석자와 동일하게 "참석 신청" 버튼으로 직접 신청해야 한다(2026-09 요청). */
          participants: [],
          isGroupSession: true,
          isPersonalSession: !!form.isPersonalSession,
          workoutId: form.workoutId,
          workoutSource: form.workoutSource || 'gas'
        });
      }
      onCreated(lastRideId);
    } catch (err) {
      var rawMsg = err && err.message ? String(err.message) : '';
      showFormValidationMessages([rawMsg || '그룹세션 생성 처리 중 오류가 발생했습니다.']);
    } finally {
      setBusy(false);
    }
  }

  /** 그룹세션 수정 — 생성 화면과 같은 항목만 검증·저장(updateRideByHost 가 그룹세션이면 해당 필드만 갱신) */
  async function submitGroupSessionEdit() {
    var checkList = [];
    if (!firestore || !hostUserId) checkList.push('그룹세션을 저장할 수 없습니다. 로그인 상태와 네트워크를 확인해 주세요.');
    if (!String(form.title || '').trim()) checkList.push('세션명을 입력해 주세요.');
    if (!String(form.date || '').trim() || String(form.date).length < 10) checkList.push('날짜를 선택해 주세요.');
    var time = String((form.sessionTimes || [])[0] || '').trim();
    if (!time) checkList.push('시간을 입력해 주세요.');
    var maxParsed =
      form.maxParticipants === '' || form.maxParticipants === null || form.maxParticipants === undefined
        ? NaN
        : Number(form.maxParticipants);
    if (!Number.isFinite(maxParsed) || maxParsed < 1) checkList.push('참가 인원을 1 이상 입력해 주세요.');
    if (!form.workoutId) checkList.push('워크아웃을 선택해 주세요.');
    if (checkList.length) {
      showFormValidationMessages(checkList);
      return;
    }
    setBusy(true);
    try {
      await updateRideByHost(firestore, editRideId, hostUserId, {
        title: form.title,
        date: new Date(form.date + 'T12:00:00+09:00'),
        departureTime: time,
        maxParticipants: Math.max(1, Math.floor(maxParsed)),
        hostName: form.hostName,
        contactInfo: form.contactInfo,
        isGroupSession: true,
        workoutId: form.workoutId,
        workoutSource: form.workoutSource || 'gas'
      });
      onEditSaved();
    } catch (err) {
      var rawMsg = err && err.message ? String(err.message) : '';
      showFormValidationMessages([rawMsg || '그룹세션 수정 처리 중 오류가 발생했습니다.']);
    } finally {
      setBusy(false);
    }
  }

  async function submit(e) {
    e.preventDefault();
    if (form.isGroupSession) {
      if (editRideId) await submitGroupSessionEdit();
      else await submitGroupSessionCore();
      return;
    }
    await submitCore(false);
  }

  if (sourceRideId && !editHydrated) {
    return <div className="py-12 text-center text-sm text-slate-500">불러오는 중…</div>;
  }

  var _loginGrForm =
    typeof window !== 'undefined' && typeof window.getLoginUserGrade === 'function' ? window.getLoginUserGrade() : null;
  var _isAdmin1Form =
    typeof window !== 'undefined' && typeof window.isStelvioAdminGrade === 'function'
      ? window.isStelvioAdminGrade(_loginGrForm)
      : false;
  var editGlassNavPastLocked =
    !!editRideId &&
    !!form.date &&
    String(form.date) < getTodaySeoulYmd() &&
    !_isAdmin1Form;

  /* 폼 루트 z-0, 하단 CTA는 style.css에서 z-5(고정 로고바 10000 미만)로 본문보다만 위 — 스크롤 시 고정바 뒤로 가려짐 */
  return (
    <>
    <form
      ref={formRef}
      id="open-riding-ride-form"
      className={
        'open-riding-create-form-root w-full max-w-lg mx-auto space-y-3 text-sm text-slate-700 relative z-0 ' +
        (editRideId ? 'pb-28 ' : 'pb-1 ')
      }
      onSubmit={submit}
      noValidate
    >
      {!storage ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50/95 text-amber-900 text-xs px-3 py-2 leading-snug m-0">
          Firebase Storage에 연결되지 않았습니다. GPX 파일은 업로드·저장되지 않습니다. 페이지를 새로고침한 뒤에도 동일하면 Firebase Console에서 Storage 사용 여부와 보안 규칙(쓰기 허용)을 확인해 주세요.
        </p>
      ) : null}
      {isCopyMode ? (
        <p className="rounded-lg border border-violet-200 bg-violet-50/95 text-violet-900 text-xs px-3 py-2 leading-snug m-0">
          기존 모임 내용을 복사했습니다. 날짜·출발 시간·초대「선택된 목록」은 비워 두었으니 새 일정을 지정한 뒤 생성해 주세요. GPX는 등록된 파일을 그대로 사용합니다.
        </p>
      ) : null}
      {!isCopyMode &&
      Array.isArray(initialInviteSelected) &&
      initialInviteSelected.length > 0 ? (
        <p className="rounded-lg border border-violet-200 bg-violet-50/95 text-violet-900 text-xs px-3 py-2 leading-snug m-0">
          {moimCopy.groupMembersInvitedNote.replace('{count}', String(initialInviteSelected.length))}
        </p>
      ) : null}
      <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2" disabled={!!editRideId}>
        <legend className="text-sm font-semibold text-slate-800 px-1">카테고리 *</legend>
        <div className="flex flex-wrap gap-2">
          <label className={'inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-sm cursor-pointer ' + (formCategory === 'CYCLE' ? 'border-violet-500 bg-violet-50 text-violet-900 font-semibold' : 'border-slate-200 bg-white text-slate-700') + (editRideId ? ' opacity-80 cursor-not-allowed' : '')}>
            <input
              type="radio"
              name="openRidingMoimCategory"
              className="shrink-0 accent-violet-600"
              checked={formCategory === 'CYCLE'}
              disabled={!!editRideId}
              onChange={function () {
                if (editRideId) return;
                setForm(function (prev) {
                  return Object.assign({}, prev, { category: 'CYCLE', level: '중급' });
                });
              }}
            />
            <span>CYCLE</span>
          </label>
          <label className={'inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-sm cursor-pointer ' + (formCategory === 'RUN' ? 'border-violet-500 bg-violet-50 text-violet-900 font-semibold' : 'border-slate-200 bg-white text-slate-700') + (editRideId ? ' opacity-80 cursor-not-allowed' : '')}>
            <input
              type="radio"
              name="openRidingMoimCategory"
              className="shrink-0 accent-violet-600"
              checked={formCategory === 'RUN'}
              disabled={!!editRideId}
              onChange={function () {
                if (editRideId) return;
                setForm(function (prev) {
                  return Object.assign({}, prev, { category: 'RUN', level: '중급', isGroupSession: false, isPersonalSession: false });
                });
              }}
            />
            <span>RUN</span>
          </label>
        </div>
        {editRideId ? (
          <p className="text-[11px] text-slate-500 m-0 leading-snug">저장된 모임 카테고리는 수정할 수 없습니다.</p>
        ) : null}
        {formCategory === 'CYCLE' && editRideId && form.isGroupSession ? (
          <label className="flex items-center gap-2 pt-1">
            <input type="checkbox" className="h-4 w-4 accent-violet-600" checked disabled readOnly />
            <span className="text-sm text-slate-800">{form.isPersonalSession ? '개인세션 (개인훈련 연결)' : '그룹세션 (인도어 훈련 모임)'}</span>
          </label>
        ) : null}
        {formCategory === 'CYCLE' && !editRideId && presetGroupId ? (
          <>
            <label className="flex items-center gap-2 pt-1 cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 accent-violet-600"
                checked={!!form.isGroupSession && !form.isPersonalSession}
                onChange={function (e) {
                  setForm(function (prev) { return Object.assign({}, prev, { isGroupSession: e.target.checked, isPersonalSession: false }); });
                }}
              />
              <span className="text-sm text-slate-800">그룹세션 (인도어 훈련 모임)</span>
            </label>
            <label className="flex items-center gap-2 pt-1 cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 accent-violet-600"
                checked={!!form.isPersonalSession}
                onChange={function (e) {
                  setForm(function (prev) { return Object.assign({}, prev, { isGroupSession: e.target.checked, isPersonalSession: e.target.checked }); });
                }}
              />
              <span className="text-sm text-slate-800">개인세션 (달력에서 개인훈련 화면으로 연결)</span>
            </label>
          </>
        ) : null}
      </fieldset>

      <label className="block font-medium text-slate-700">
        {form.isGroupSession ? '세션명' : '모임명'}
        <input className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm" value={form.title} onChange={function (e) { set('title', e.target.value); }} />
      </label>

      {form.isGroupSession ? null : (
      <>
      <div className="block font-medium text-slate-700">
        <span className="block mb-1">지역</span>
        <span className="text-xs font-normal text-slate-500 block mb-1">
          시·도를 고른 뒤 구·군을 고르고 「추가」를 누르면 아래에 반영됩니다.
        </span>
        <div className="flex gap-1 flex-wrap items-center mt-1" data-open-riding-label="라이딩폼-지역-시도-구군">
          <select
            className="flex-1 min-w-[120px] border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white"
            aria-label="라이딩 지역 시·도"
            value={rideFormSidoPick}
            onChange={function (e) { setRideFormSidoPick(e.target.value); }}
          >
            <option value="">시·도</option>
            {rideFormRegionGroupsUi.map(function (g) {
              return <option key={g.sido} value={g.sido}>{g.sido}</option>;
            })}
          </select>
          <select
            className="flex-1 min-w-[120px] border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white"
            aria-label="라이딩 지역 구·군"
            value={rideFormDistrictPick}
            disabled={!rideFormSidoPick || !rideFormDistrictsForSido.length}
            onChange={function (e) { setRideFormDistrictPick(e.target.value); }}
          >
            <option value="">
              {!rideFormSidoPick
                ? '시·도 먼저'
                : !rideFormDistrictsForSido.length
                  ? '구·군 없음'
                  : '구·군'}
            </option>
            {rideFormDistrictsForSido.map(function (d) {
              return <option key={d} value={d}>{d}</option>;
            })}
          </select>
          <button
            type="button"
            className="rounded-lg bg-violet-600 text-white px-3 py-1.5 text-sm shrink-0 hover:bg-violet-700"
            onClick={applyRideFormRegionFromPicker}
          >
            추가
          </button>
        </div>
        {String(form.region || '').trim() ? (
          <div className="mt-2 flex flex-wrap gap-1">
            <button
              type="button"
              className="text-xs bg-white border border-slate-200 rounded-full px-2 py-0.5 font-normal"
              onClick={clearRideFormRegion}
            >
              {String(form.region).trim()} ×
            </button>
          </div>
        ) : (
          <p className="mt-1.5 text-xs text-amber-700/90">선택된 지역 없음 — 제출하려면 위에서 추가해 주세요.</p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <span className="block font-medium text-slate-700 mb-1">날짜</span>
          <button
            type="button"
            className="w-full text-left border border-slate-300 rounded-lg px-2 py-1.5 bg-white hover:bg-slate-50 text-sm text-slate-800 inline-flex items-center"
            onClick={openKoreanDateModal}
          >
            {formatKoreanDateLabelFromYmd(form.date) || '날짜 선택'}
          </button>
        </div>
        <div className="min-w-0">
          <span className="block font-medium text-slate-700 mb-1">출발 시간</span>
          <div className="flex gap-2 items-stretch">
            <select
              className="open-riding-time-dial flex-1 min-w-0 text-sm"
              value={hmPick.h}
              aria-label="시"
              onChange={function (e) {
                var nh = Number(e.target.value);
                set('departureTime', pad2(nh) + ':' + pad2(hmPick.mi));
              }}
            >
              {hourOptions.map(function (h) {
                return (
                  <option key={h} value={h}>{pad2(h)}시</option>
                );
              })}
            </select>
            <select
              className="open-riding-time-dial flex-1 min-w-0 text-sm"
              value={hmPick.mi}
              aria-label="분"
              onChange={function (e) {
                var nm = Number(e.target.value);
                set('departureTime', pad2(hmPick.h) + ':' + pad2(nm));
              }}
            >
              {minuteOptions.map(function (m) {
                return (
                  <option key={m} value={m}>{pad2(m)}분</option>
                );
              })}
            </select>
          </div>
        </div>
      </div>

      <label className="block font-medium text-slate-700">
        출발 장소
        <input
          type="text"
          className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
          value={form.departureLocation}
          disabled={isBusy}
          placeholder="예: 한강공원 여의도 출발"
          maxLength={120}
          onChange={function (e) { set('departureLocation', e.target.value); }}
        />
      </label>

      <div className="grid grid-cols-2 gap-2">
        <label className="block font-medium text-slate-700">
          거리(km)
          <input
            type="number"
            inputMode="numeric"
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
            value={form.distance === '' || form.distance === null || form.distance === undefined ? '' : form.distance}
            onChange={function (e) {
              var v = e.target.value;
              if (v === '') {
                set('distance', '');
                return;
              }
              var n = Number(v);
              if (!Number.isNaN(n)) set('distance', n);
            }}
          />
        </label>
        <label className="block font-medium text-slate-700">
          최대 인원
          <input
            type="number"
            inputMode="numeric"
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
            value={
              form.maxParticipants === '' || form.maxParticipants === null || form.maxParticipants === undefined
                ? ''
                : form.maxParticipants
            }
            onChange={function (e) {
              var v = e.target.value;
              if (v === '') {
                set('maxParticipants', '');
                return;
              }
              var n = Number(v);
              if (!Number.isNaN(n)) set('maxParticipants', n);
            }}
          />
        </label>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <span className="block font-medium text-slate-700">라이딩 모임 공개/비공개 설정</span>
        <div className="device-connection-switch-container flex flex-col items-stretch sm:items-center">
          <div
            role="switch"
            aria-checked={!form.isPrivate}
            aria-label={form.isPrivate ? '비공개 모임' : '공개 모임'}
            className={'device-connection-switch open-riding-visibility-switch open-riding-visibility-switch-v2 mx-auto ' + (form.isPrivate ? 'active-ant' : 'active-bluetooth')}
            onClick={function () {
              var next = !form.isPrivate;
              setForm(function (f) {
                var n = {};
                for (var k in f) n[k] = f[k];
                n.isPrivate = next;
                if (!next) {
                  n.rideJoinPassword = '';
                }
                return n;
              });
            }}
          >
            <div className="switch-option switch-option-left">
              <span>공개</span>
            </div>
            <div className="switch-option switch-option-right">
              <span>비공개</span>
            </div>
            <div className="switch-slider" />
          </div>
          <div className="switch-label-container open-riding-visibility-switch-labels mx-auto !w-[200px] max-w-full">
            <span className={!form.isPrivate ? 'font-semibold open-riding-vlabel-on' : 'open-riding-vlabel-off'}>공개</span>
            <span className={form.isPrivate ? 'font-semibold open-riding-vlabel-on' : 'open-riding-vlabel-off'}>비공개</span>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-violet-200/80 bg-violet-50/40 p-3 space-y-3">
        <h3 className="text-sm font-semibold text-violet-900">친구 초대 목록</h3>
        <button
          type="button"
          className="open-riding-action-btn w-full rounded-lg border-2 border-violet-600 bg-white py-2 text-sm font-semibold text-violet-700 shadow-sm hover:bg-violet-50"
          onClick={function (e) {
            if (typeof window.openRidingBridgeOpenAddressBook === 'function') {
              window.openRidingBridgeOpenAddressBook();
            }
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          주소록에서 초대하기
        </button>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-2">
            <p className="text-xs font-semibold text-slate-600 mb-2">초대 목록</p>
            {(form.invitePending || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-2">주소록에서 추가하거나, 친구목록에서 추가하세요.</p>
            ) : (
              <ul className="space-y-1 max-h-36 overflow-y-auto">
                {sortOpenRidingInviteRowsByDisplayNameKo(form.invitePending).map(function (row) {
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        className="w-full text-left rounded-md px-2 py-1.5 text-sm bg-slate-50 hover:bg-violet-100 border border-transparent hover:border-violet-200"
                        onClick={function () {
                          setForm(function (f) {
                            var pend = (f.invitePending || []).filter(function (p) { return p.key !== row.key; });
                            var picked = (f.invitePending || []).filter(function (p) { return p.key === row.key; })[0];
                            var sel = (f.inviteSelected || []).slice();
                            if (picked && !sel.some(function (s) { return s.key === row.key; })) sel.push(picked);
                            var n = {};
                            for (var k in f) n[k] = f[k];
                            n.invitePending = pend;
                            n.inviteSelected = sel;
                            return n;
                          });
                        }}
                      >
                        <span className="block min-w-0 truncate">
                          <span className="font-medium text-slate-800">{row.name}</span>
                          <span className="text-xs text-slate-500"> {row.phone}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="min-w-0 rounded-lg border border-violet-200 bg-white p-2">
            <p className="text-xs font-semibold text-violet-800 mb-2">선택된 목록 ({(form.inviteSelected || []).length}명)</p>
            {(form.inviteSelected || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-2">모임에 초대할 사람을 초대 목록에서 추가하세요</p>
            ) : (
              <ul className="space-y-1 max-h-36 overflow-y-auto">
                {sortOpenRidingInviteRowsByDisplayNameKo(form.inviteSelected).map(function (row) {
                  return (
                    <li key={row.key} className="flex items-start gap-2 rounded-md bg-violet-50/80 px-2 py-1.5 text-sm">
                      <div className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-slate-800">{row.name}</span>
                        <span className="text-xs text-slate-600"> {row.phone}</span>
                      </div>
                      <button
                        type="button"
                        className="shrink-0 text-xs text-red-600 font-medium px-1"
                        onClick={function () {
                          setForm(function (f) {
                            var sel = (f.inviteSelected || []).filter(function (s) { return s.key !== row.key; });
                            var removed = (f.inviteSelected || []).filter(function (s) { return s.key === row.key; })[0];
                            var pend = (f.invitePending || []).slice();
                            if (removed && !pend.some(function (p) { return p.key === row.key; })) pend.push(removed);
                            var n = {};
                            for (var k in f) n[k] = f[k];
                            n.inviteSelected = sel;
                            n.invitePending = pend;
                            return n;
                          });
                        }}
                      >
                        빼기
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
        {form.isPrivate ? (
          <>
            {(form.inviteSelected || []).length === 0 ? (
              <p className="text-xs text-amber-700">
                초대 목록이 비어 있으면, 아래 비밀번호(4자리)를 설정해야 비초대자도 입장할 수 있습니다.
              </p>
            ) : null}
            <label className="block font-medium text-slate-700 mt-2">
              비공개 입장 비밀번호 (숫자 4자리, 선택)
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                autoComplete="off"
                className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm tracking-widest"
                placeholder="예: 1234"
                value={form.rideJoinPassword}
                onChange={function (e) {
                  var v = String(e.target.value || '').replace(/\D/g, '').slice(0, 4);
                  set('rideJoinPassword', v);
                }}
              />
            </label>
            <p className="text-xs text-slate-500">초대된 전화번호 또는 올바른 비밀번호를 입력한 사용자만 참석 신청할 수 있습니다.</p>
          </>
        ) : (
          <>
            {(form.inviteSelected || []).length === 0 ? (
              <p className="text-xs text-amber-700">
                초대 목록이 비어 있어도 공개 모임이므로, 입장 비밀번호(4자리) 없이 누구나 참석 신청할 수 있습니다.
              </p>
            ) : (
              <p className="text-xs text-slate-600">
                지정한 전화번호(뒤 8자리 일치)로 로그인한 친구는 「나의 라이딩」에서 이 모임을 바로 볼 수 있습니다.
              </p>
            )}
          </>
        )}
      </div>

      <label className="block font-medium text-slate-700">코스 설명<textarea className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm" rows={3} value={form.course} onChange={function (e) { set('course', e.target.value); }} /></label>

      <div className="rounded-xl border border-violet-100/90 bg-violet-50/25 p-3 space-y-3">
        <p className="text-xs font-semibold text-violet-900 m-0">코스 지도 · 고도표 (GPX)</p>
        <OpenRidingGpxCoursePanel
          gpxUrl={form.gpxUrlExisting}
          file={form.gpxFile}
          storage={storage}
          showEmptyMessage={!!(form.gpxUrlExisting || form.gpxFile)}
        />
        <div className="block text-sm font-medium text-slate-700">
          GPX 파일 (선택)
          <input
            ref={gpxFileInputRef}
            type="file"
            accept=".gpx,application/gpx+xml"
            className="hidden"
            onChange={function (e) {
              var f = e.target.files && e.target.files[0];
              set('gpxFile', f || null);
              if (f) set('gpxUrlExisting', null);
            }}
          />
          <button
            type="button"
            className="mt-1 w-full text-left text-sm border border-slate-300 rounded-lg px-3 py-1.5 bg-white hover:bg-slate-50 truncate"
            onClick={function () { setShowGpxSourceModal(true); }}
          >
            {form.gpxFile
              ? form.gpxFile.name
              : form.gpxUrlExisting
                ? '등록된 GPX 있음 · 탭하여 변경'
                : '파일 선택'}
          </button>
        </div>
        {form.gpxUrlExisting && !form.gpxFile ? (
          <p className="text-xs text-slate-600 m-0">이미 등록된 GPX가 있습니다. 새 파일을 선택하면 저장 시 교체됩니다.</p>
        ) : null}
      </div>
      {showGpxSourceModal ? (
        <OpenRidingGpxSourcePickerModal
          onClose={function () { setShowGpxSourceModal(false); }}
          onPickFolder={function () {
            setShowGpxSourceModal(false);
            if (gpxFileInputRef.current) gpxFileInputRef.current.click();
          }}
          onPickFavorite={function () {
            setShowGpxSourceModal(false);
            setShowFavoriteCourseModal(true);
          }}
        />
      ) : null}
      {showFavoriteCourseModal ? (
        <OpenRidingFavoriteCourseModal
          uid={hostUserId}
          category={formCategory}
          storage={storage}
          onClose={function () { setShowFavoriteCourseModal(false); }}
          onSelect={function (courseItem) {
            set('gpxFile', null);
            set('gpxUrlExisting', courseItem.gpxUrl);
            setShowFavoriteCourseModal(false);
          }}
        />
      ) : null}

      {!isRunMoimForm ? (
      <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
        <legend className="text-sm font-semibold text-slate-800 px-1">레벨</legend>
        {RIDING_LEVEL_OPTIONS.map(function (opt) {
          return (
            <label key={opt.value} className="flex items-center gap-2 cursor-pointer py-1 rounded-lg hover:bg-slate-50 text-sm">
              <input type="radio" name="lvl" className="shrink-0" value={opt.value} checked={form.level === opt.value} onChange={function () { set('level', opt.value); }} />
              <span className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0 leading-snug">
                <span className="font-medium text-slate-800">
                  {opt.label != null && String(opt.label).trim() ? opt.label : opt.value}
                </span>
                <span className="text-xs text-slate-500">({opt.hint})</span>
              </span>
            </label>
          );
        })}
        {createFormPeakHintLoading ? (
          <div
            className="open-riding-create-level-peak-loading mt-2 flex min-h-[4.5rem] items-center justify-center rounded-lg border border-emerald-200/65 bg-emerald-50/45 px-2.5 py-3"
            role="status"
            aria-live="polite"
            aria-label="레벨 참고 지표 불러오는 중"
          >
            <span
              className="inline-block h-7 w-7 shrink-0 rounded-full border-2 border-emerald-200 border-t-emerald-600 animate-spin motion-reduce:animate-none"
              aria-hidden
            />
          </div>
        ) : createFormPeakHint && createFormPeakHint.soloSpeedKmh > 0 ? (
          <div className="open-riding-create-level-peak-hint mt-2 rounded-lg border border-emerald-200/70 bg-emerald-50/55 px-2.5 py-2 space-y-1.5 text-[11px] sm:text-xs text-emerald-900 leading-snug">
            <p className="m-0 font-semibold">
              평지 개인 평속 (60분 피크 투입)
              {!createFormPeakHint.usedPeak ? (
                <span className="font-normal text-emerald-800/95"> — 프로필 FTP 반영</span>
              ) : null}
              :{' '}
              <span className="tabular-nums font-bold text-emerald-950">{createFormPeakHint.soloSpeedKmh} km/h</span>
            </p>
            <p className="m-0 text-emerald-900">
              {createFormPeakHint.maxGoLevel ? (
                <>
                  최대 참석 가능 레벨:{' '}
                  <strong className="text-emerald-950">
                    {typeof window !== 'undefined' && typeof window.ridingLevelDisplayNameForStorageValue === 'function'
                      ? window.ridingLevelDisplayNameForStorageValue(createFormPeakHint.maxGoLevel)
                      : createFormPeakHint.maxGoLevel}
                  </strong>
                </>
              ) : createFormPeakHint.maxCautionLevel ? (
                <>
                  참석 가능(안정) 구간 없음 · 주의 수준 최고:{' '}
                  <strong className="text-emerald-950">
                    {typeof window !== 'undefined' && typeof window.ridingLevelDisplayNameForStorageValue === 'function'
                      ? window.ridingLevelDisplayNameForStorageValue(createFormPeakHint.maxCautionLevel)
                      : createFormPeakHint.maxCautionLevel}
                  </strong>
                </>
              ) : (
                <span className="text-emerald-800/95">
                  여유가 큰 참석 가능 레벨이 없습니다. 입문·하위 모임을 권장합니다.
                </span>
              )}
            </p>
          </div>
        ) : hostUserId && createFormPeakHint && createFormPeakHint.profileOk === false ? (
          <p className="m-0 mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500 leading-snug">
            프로필에 FTP·체중을 저장하면 평지 개인 평속과 권장 레벨이 표시됩니다.
          </p>
        ) : null}
      </fieldset>
      ) : (
      <fieldset className="border border-slate-200 rounded-xl p-3 space-y-2">
        <legend className="text-sm font-semibold text-slate-800 px-1">레벨 *</legend>
        {RUN_LEVEL_OPTIONS.map(function (opt) {
          return (
            <label key={'run-lv-' + opt.value} className="flex items-center gap-2 cursor-pointer py-1 rounded-lg hover:bg-slate-50 text-sm">
              <input type="radio" name="runLvl" className="shrink-0" value={opt.value} checked={form.level === opt.value} onChange={function () { set('level', opt.value); }} />
              <span className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0 leading-snug">
                <span className="font-medium text-slate-800">{opt.value}</span>
                <span className="text-xs text-slate-500">({opt.hint})</span>
              </span>
            </label>
          );
        })}
        {function () {
          var tp =
            typeof moimCatApi.readRunThresholdPaceDisplay === 'function'
              ? moimCatApi.readRunThresholdPaceDisplay()
              : null;
          if (!tp) {
            return (
              <p className="m-0 mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500 leading-snug">
                프로필에 10k 역치 페이스 기록을 저장하면 개인 목표 페이스가 표시됩니다.
              </p>
            );
          }
          return (
            <div className="open-riding-create-level-peak-hint mt-2 rounded-lg border border-emerald-200/70 bg-emerald-50/55 px-2.5 py-2 text-[11px] sm:text-xs text-emerald-900 leading-snug">
              <p className="m-0 font-semibold">
                개인 목표 역치 페이스 (10k 역치) —{' '}
                <span className="tabular-nums font-bold text-emerald-950">{tp}</span> /km
              </p>
            </div>
          );
        }()}
      </fieldset>
      )}

      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-800 m-0">{isRunMoimForm ? '운영 방식 (그룹 러닝 룰)' : '운영 방식 (팩 라이딩 룰)'}</h3>
          <p className="text-xs text-slate-500 m-0 mt-1 leading-relaxed">
            아래 운영 방식은 필수 조건은 아니며 옵션 조건으로 빈 값 허용 됩니다.
          </p>
        </div>

        {!isRunMoimForm ? (
        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">로테이션 방식</span>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackRot"
              className="mt-0.5 shrink-0"
              checked={form.packRotation === ''}
              onChange={function () { set('packRotation', ''); }}
            />
            <span>선택 안 함</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackRot"
              className="mt-0.5 shrink-0"
              checked={form.packRotation === 'maalseon'}
              onChange={function () { set('packRotation', 'maalseon'); }}
            />
            <span>방장 말선</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackRot"
              className="mt-0.5 shrink-0"
              checked={form.packRotation === 'rotation'}
              onChange={function () { set('packRotation', 'rotation'); }}
            />
            <span>순환 로테이션(가능한 사람에 한함)</span>
          </label>
        </div>
        ) : (
        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">그룹 러닝 방식</span>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackRunRot"
              className="mt-0.5 shrink-0"
              checked={form.packRunRotation === ''}
              onChange={function () { set('packRunRotation', ''); }}
            />
            <span>선택 안 함</span>
          </label>
          {RUN_ROTATION_OPTIONS.map(function (opt) {
            return (
              <label key={opt.value} className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  name="openRidingPackRunRot"
                  className="mt-0.5 shrink-0"
                  checked={form.packRunRotation === opt.value}
                  onChange={function () { set('packRunRotation', opt.value); }}
                />
                <span>{opt.label}</span>
              </label>
            );
          })}
        </div>
        )}

        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">{isRunMoimForm ? '노드랍 팩런 여부' : '노드랍 팩라이딩'}</span>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackNd"
              className="mt-0.5 shrink-0"
              checked={form.packNodrop === ''}
              onChange={function () { set('packNodrop', ''); }}
            />
            <span>선택 안 함</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackNd"
              className="mt-0.5 shrink-0"
              checked={form.packNodrop === 'together'}
              onChange={function () { set('packNodrop', 'together'); }}
            />
            <span>{isRunMoimForm ? '끝까지 함께 달리기' : '끝까지 챙겨서 가기'}</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackNd"
              className="mt-0.5 shrink-0"
              checked={form.packNodrop === 'ownpace'}
              onChange={function () { set('packNodrop', 'ownpace'); }}
            />
            <span>{isRunMoimForm ? '각자 페이스로 목적지 합류' : '각자 페이스대로 타고 목적지에 도착'}</span>
          </label>
        </div>

        <label className="block text-xs font-semibold text-slate-700">
          오픈(Open) 구간
          <textarea
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 placeholder:font-normal"
            rows={2}
            placeholder={OPEN_RIDING_PACK_TEXT_PLACEHOLDERS.openSection}
            value={form.packOpenSectionText}
            onChange={function (e) { set('packOpenSectionText', e.target.value); }}
          />
        </label>
        <label className="block text-xs font-semibold text-slate-700">
          보급 구간
          <textarea
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 placeholder:font-normal"
            rows={2}
            placeholder={OPEN_RIDING_PACK_TEXT_PLACEHOLDERS.supplySection}
            value={form.packSupplySectionText}
            onChange={function (e) { set('packSupplySectionText', e.target.value); }}
          />
        </label>
        <label className="block text-xs font-semibold text-slate-700">
          회비
          <input
            type="text"
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 placeholder:font-normal"
            placeholder={OPEN_RIDING_PACK_TEXT_PLACEHOLDERS.fee}
            value={form.packFeeText}
            onChange={function (e) { set('packFeeText', e.target.value); }}
          />
        </label>

        {!isRunMoimForm ? (
        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">필수 준비물 (체크)</span>
          <label className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 accent-violet-600"
              checked={!!form.packGearHelmet}
              onChange={function (e) { set('packGearHelmet', e.target.checked); }}
            />
            <span>헬멧(미착용 참석 불가)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 accent-violet-600"
              checked={!!form.packGearLights}
              onChange={function (e) { set('packGearLights', e.target.checked); }}
            />
            <span>전/후미등</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 accent-violet-600"
              checked={!!form.packGearPuncture}
              onChange={function (e) { set('packGearPuncture', e.target.checked); }}
            />
            <span>펑크 대비 용품</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 accent-violet-600"
              checked={!!form.packGearWater}
              onChange={function (e) { set('packGearWater', e.target.checked); }}
            />
            <span>식수/개인용(파워젤 및 보급)</span>
          </label>
        </div>
        ) : (
        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">필수 준비물 (체크)</span>
          {RUN_GEAR_FIELDS.map(function (gf) {
            return (
              <label key={gf.key} className="flex items-center gap-2 cursor-pointer text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 accent-violet-600"
                  checked={!!form[gf.key]}
                  onChange={function (e) { set(gf.key, e.target.checked); }}
                />
                <span>{gf.label}</span>
              </label>
            );
          })}
        </div>
        )}

        <label className="block text-xs font-semibold text-slate-700">
          모임 취소 조건
          <textarea
            className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 placeholder:font-normal"
            rows={2}
            placeholder={OPEN_RIDING_PACK_TEXT_PLACEHOLDERS.cancelCondition}
            value={form.packCancelConditionText}
            onChange={function (e) { set('packCancelConditionText', e.target.value); }}
          />
        </label>

        <div className="space-y-2">
          <span className="text-xs font-semibold text-slate-700 block">미성년자 참석 가능 여부</span>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackMinors"
              className="mt-0.5 shrink-0"
              checked={form.packMinorsAllowed === ''}
              onChange={function () { set('packMinorsAllowed', ''); }}
            />
            <span>선택 안 함</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackMinors"
              className="mt-0.5 shrink-0"
              checked={form.packMinorsAllowed === 'yes'}
              onChange={function () { set('packMinorsAllowed', 'yes'); }}
            />
            <span>예</span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name="openRidingPackMinors"
              className="mt-0.5 shrink-0"
              checked={form.packMinorsAllowed === 'no'}
              onChange={function () { set('packMinorsAllowed', 'no'); }}
            />
            <span>아니오</span>
          </label>
        </div>
      </div>

      <label className="block font-medium text-slate-700">
        방장명
        <input
          className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
          value={form.hostName}
          onChange={function (e) { set('hostName', e.target.value); }}
          placeholder="방장명"
        />
      </label>
      <label className="block font-medium text-slate-700">
        <div className="flex items-center justify-between gap-2">
          <span>연락처</span>
          <div className="flex gap-1" role="group" aria-label="연락처 공개 여부">
            <button
              type="button"
              className={
                'px-2.5 py-1 rounded-lg text-xs font-semibold border transition ' +
                (form.isContactPublic
                  ? 'bg-violet-600 border-violet-600 text-white'
                  : 'bg-white border-slate-300 text-slate-500')
              }
              onClick={function () { set('isContactPublic', true); }}
            >
              공개
            </button>
            <button
              type="button"
              className={
                'px-2.5 py-1 rounded-lg text-xs font-semibold border transition ' +
                (!form.isContactPublic
                  ? 'bg-violet-600 border-violet-600 text-white'
                  : 'bg-white border-slate-300 text-slate-500')
              }
              onClick={function () { set('isContactPublic', false); }}
            >
              비공개
            </button>
          </div>
        </div>
        <input
          className="mt-1 w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
          value={form.contactInfo}
          onChange={function (e) { set('contactInfo', e.target.value); }}
          placeholder="연락처"
        />
      </label>
      <p className="text-xs text-slate-500 -mt-1">
        {form.isContactPublic
          ? '연락처는 참석 신청 후 확정된 참가자에게 공개됩니다.'
          : '비공개로 설정하면 정원 목록·연락처 항목에 전화번호가 표시되지 않습니다.'}
      </p>
      </>
      )}

      {form.isGroupSession ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0">
              <span className="block font-medium text-slate-700 mb-1">날짜</span>
              <button
                type="button"
                className="w-full text-left border border-slate-300 rounded-lg px-2 py-1.5 bg-white hover:bg-slate-50 text-sm text-slate-800 inline-flex items-center"
                onClick={openKoreanDateModal}
              >
                {formatKoreanDateLabelFromYmd(form.date) || '날짜 선택'}
              </button>
            </div>
            <div className="min-w-0">
              <span className="block font-medium text-slate-700 mb-1">참가 인원</span>
              <input
                type="number"
                min="1"
                className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
                value={form.maxParticipants}
                onChange={function (e) { set('maxParticipants', e.target.value); }}
              />
            </div>
          </div>

          <div>
            <span className="block font-medium text-slate-700 mb-1">시간대</span>
            <div className="space-y-2">
              {(form.sessionTimes || []).map(function (t, idx) {
                return (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="time"
                      className="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 text-sm"
                      value={t}
                      onChange={function (e) {
                        var next = (form.sessionTimes || []).slice();
                        next[idx] = e.target.value;
                        set('sessionTimes', next);
                      }}
                    />
                    {!editRideId && (form.sessionTimes || []).length > 1 ? (
                      <button
                        type="button"
                        className="shrink-0 w-8 h-8 rounded-lg border border-slate-300 text-slate-500 hover:bg-slate-50"
                        aria-label="시간 삭제"
                        onClick={function () {
                          var next = (form.sessionTimes || []).slice();
                          next.splice(idx, 1);
                          set('sessionTimes', next);
                        }}
                      >
                        ✕
                      </button>
                    ) : null}
                  </div>
                );
              })}
              {editRideId ? null : (
              <button
                type="button"
                className="w-full py-2 rounded-lg border border-dashed border-violet-300 text-violet-700 text-sm font-medium hover:bg-violet-50"
                onClick={function () {
                  var next = (form.sessionTimes || []).slice();
                  next.push('19:00');
                  set('sessionTimes', next);
                }}
              >
                + 시간 추가
              </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 m-0 leading-snug">
              {editRideId ? '이 그룹세션의 시간을 수정합니다.' : '추가한 시간대마다 별도의 그룹세션이 각각 생성됩니다.'}
            </p>
          </div>

          <div>
            <span className="block font-medium text-slate-700 mb-1">워크아웃 선택 *</span>
            <div className="flex gap-2 mb-2">
              <button
                type="button"
                className={'flex-1 px-3 py-2 rounded-xl border text-sm font-semibold ' + (workoutPicker.tab === 'gas' ? 'border-violet-500 bg-violet-50 text-violet-900' : 'border-slate-200 bg-white text-slate-600')}
                onClick={function () { setWorkoutPicker(function (prev) { return Object.assign({}, prev, { tab: 'gas' }); }); }}
              >
                STELVIO 워크아웃
              </button>
              <button
                type="button"
                className={'flex-1 px-3 py-2 rounded-xl border text-sm font-semibold ' + (workoutPicker.tab === 'club' ? 'border-violet-500 bg-violet-50 text-violet-900' : 'border-slate-200 bg-white text-slate-600')}
                onClick={function () { setWorkoutPicker(function (prev) { return Object.assign({}, prev, { tab: 'club' }); }); }}
              >
                클럽 전용 워크아웃
              </button>
            </div>
            {workoutPicker.loading ? (
              <p className="text-sm text-slate-500 text-center py-4 m-0">불러오는 중…</p>
            ) : (
              <div className="space-y-1 max-h-56 overflow-y-auto border border-slate-200 rounded-xl p-2">
                {(workoutPicker.tab === 'gas' ? workoutPicker.gas : workoutPicker.club).length === 0 ? (
                  <p className="text-sm text-slate-500 text-center py-3 m-0">
                    {workoutPicker.tab === 'gas' ? '등록된 워크아웃이 없습니다.' : '이 클럽에 등록된 전용 워크아웃이 없습니다.'}
                  </p>
                ) : (
                  (workoutPicker.tab === 'gas' ? workoutPicker.gas : workoutPicker.club).map(function (w) {
                    var wid = String(w.id);
                    var selected = form.workoutId === wid && form.workoutSource === workoutPicker.tab;
                    var mins = Math.round((Number(w.total_seconds || w.totalSeconds || ((w.totalMinutes || 0) * 60)) || 0) / 60);
                    return (
                      <div key={wid} className={'rounded-lg border ' + (selected ? 'border-violet-500' : 'border-slate-200')}>
                        <button
                          type="button"
                          className={'w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 rounded-lg ' + (selected ? 'bg-violet-50 text-violet-900 font-semibold' : 'bg-white text-slate-700 hover:bg-slate-50')}
                          onClick={function () {
                            set('workoutId', wid);
                            set('workoutSource', workoutPicker.tab);
                          }}
                        >
                          <span className="truncate">{w.title}</span>
                          <span className="shrink-0 text-xs text-slate-500">{mins}분</span>
                        </button>
                        {selected ? (function () {
                          /* STELVIO 워크아웃 목록에는 세그먼트가 안 실려와 선택 시 apiGetWorkout으로 따로
                           * 받아온다(가스Cache) — 클럽 전용 워크아웃은 목록 응답에 이미 포함돼 있음. */
                          var segsLoading = workoutPicker.tab === 'gas' && gasWorkoutSegmentsCache[wid] === undefined;
                          var segs =
                            workoutPicker.tab === 'gas'
                              ? gasWorkoutSegmentsCache[wid] || (Array.isArray(w.segments) ? w.segments : [])
                              : Array.isArray(w.segments) ? w.segments : [];
                          return (
                            <div className="px-2 pb-2">
                              {segsLoading ? (
                                <p className="text-xs text-slate-400 text-center py-3 m-0">그래프 불러오는 중…</p>
                              ) : segs.length > 0 ? (
                                <div
                                  className="workout-card__graph"
                                  ref={function (el) {
                                    if (el && typeof window !== 'undefined' && typeof window.renderSegmentedWorkoutGraph === 'function') {
                                      window.renderSegmentedWorkoutGraph(el, segs, { maxHeight: 100 });
                                    }
                                  }}
                                />
                              ) : (
                                <p className="segmented-workout-graph-empty text-xs text-slate-400 m-0">세그먼트 없음</p>
                              )}
                            </div>
                          );
                        })() : null}
                      </div>
                    );
                  })
                )}
              </div>
            )}
            {workoutPicker.tab === 'club' ? (
              <button
                type="button"
                className="mt-2 w-full py-2 rounded-lg border border-dashed border-violet-300 text-violet-700 text-sm font-medium hover:bg-violet-50"
                onClick={function () {
                  if (!groupSessionGroupId || !hostUserId) return;
                  writeOpenRidingClubWorkoutDraft({
                    groupId: groupSessionGroupId,
                    editRideId: editRideId || null,
                    clubCategory: moimCategoryProp,
                    form: form,
                    workoutPickerTab: 'club'
                  });
                  if (typeof window !== 'undefined' && typeof window.openClubWorkoutBuilder === 'function') {
                    window.openClubWorkoutBuilder({
                      groupId: groupSessionGroupId,
                      hostUserId: hostUserId,
                      returnScreen: 'openRidingRoomScreen',
                      onCreated: function (workout) {
                        var raw = null;
                        try {
                          raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(OPEN_RIDING_CLUB_WORKOUT_DRAFT_KEY) : null;
                        } catch (eRead) {}
                        var draft = null;
                        try {
                          draft = raw ? JSON.parse(raw) : null;
                        } catch (eParse) {}
                        if (draft) {
                          draft.newWorkout = workout;
                          writeOpenRidingClubWorkoutDraft(draft);
                        }
                      }
                    });
                  } else {
                    clearOpenRidingClubWorkoutDraft();
                    showFormValidationMessages(['워크아웃 작성 화면을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.']);
                  }
                }}
              >
                + 새 클럽 전용 워크아웃 만들기
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!editRideId ? (
        <div className="open-riding-bottom-actions">
          <button type="submit" className="open-riding-create-submit open-riding-action-btn h-11 inline-flex items-center justify-center w-full flex-1 px-4 bg-violet-600 text-white rounded-xl font-medium leading-none disabled:opacity-50" disabled={isBusy}>
            {isBusy ? '저장 중…' : '생성'}
          </button>
        </div>
      ) : (
        <div className="open-riding-bottom-actions open-riding-group-form-footer open-riding-edit-form-footer fixed left-0 right-0 pt-2 bg-[rgba(255,255,255,0.97)] border-t border-slate-200/90 backdrop-blur-[6px]">
          <div className="w-[94%] mx-auto flex gap-2">
            <button
              type="button"
              className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl border border-slate-300 bg-white text-slate-800 font-medium"
              disabled={isBusy}
              onClick={function () {
                if (typeof onEditNavDetail === 'function') onEditNavDetail();
              }}
            >
              취소
            </button>
            <button
              type="submit"
              className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl bg-violet-600 text-white font-medium hover:bg-violet-700 disabled:opacity-50"
              disabled={isBusy || editGlassNavPastLocked}
              title={editGlassNavPastLocked ? '라이딩 일정일이 지나 수정·저장할 수 없습니다.' : undefined}
            >
              {isBusy ? '저장 중…' : '저장'}
            </button>
          </div>
        </div>
      )}

      {dateModalOpen ? (
        <div
          className="fixed inset-0 z-[200060] flex items-end sm:items-center justify-center bg-black/45 p-3"
          role="dialog"
          aria-modal="true"
          aria-label="날짜 선택"
          onClick={function () { setDateModalOpen(false); }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden" onClick={function (e) { e.stopPropagation(); }}>
            <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 bg-slate-50">
              <button type="button" className="p-2 text-slate-600 text-base" onClick={function () { shiftPickerMonth(-1); }} aria-label="이전 달">‹</button>
              <span className="font-semibold text-slate-800 text-sm">{pickerY}년 {pickerM}월</span>
              <button type="button" className="p-2 text-slate-600 text-base" onClick={function () { shiftPickerMonth(1); }} aria-label="다음 달">›</button>
            </div>
            <div className="p-3">
              <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500 mb-1">
                {['일', '월', '화', '수', '목', '금', '토'].map(function (w) { return <div key={w}>{w}</div>; })}
              </div>
              <div className="grid grid-cols-7 gap-1">
                {pickerCells.map(function (cell, idx) {
                  if (cell == null) return <div key={'e' + idx} className="h-9" />;
                  var cellKey = dateKey(pickerY, pickerM - 1, cell);
                  var isToday = cellKey === seoulTodayYmd;
                  var isSel = form.date === cellKey;
                  return (
                    <button
                      key={cellKey}
                      type="button"
                      onClick={function () {
                        set('date', cellKey);
                        setDateModalOpen(false);
                      }}
                      className={
                        'h-9 rounded-lg text-sm ' +
                        (isSel ? 'bg-violet-600 text-white font-semibold ' : 'hover:bg-violet-50 text-slate-800 ') +
                        (isToday && !isSel ? ' ring-2 ring-violet-400 ring-inset ' : '')
                      }
                    >
                      {cell}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="mt-3 w-full py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 mb-3"
                onClick={function () { setDateModalOpen(false); }}
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {validationDlg.open ? (
        <div
          className="fixed inset-0 z-[200070] flex items-center justify-center p-4"
          style={{ fontFamily: 'inherit' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-form-val-title"
        >
          <button
            type="button"
            className="absolute inset-0 w-full h-full border-0 p-0 cursor-default bg-black/45 backdrop-blur-[4px]"
            style={{ WebkitBackdropFilter: 'blur(4px)' }}
            aria-label="닫기"
            onClick={closeFormValidationDialog}
          />
          <div
            className="relative z-[1] w-full max-w-[min(90vw,360px)] rounded-2xl border border-violet-300/40 bg-[rgba(255,255,255,0.98)] shadow-[0_16px_48px_rgba(102,126,234,0.2),0_0_0_1px_rgba(118,75,162,0.1)] text-center px-6 sm:px-8 py-7 box-border"
            onClick={function (e) { e.stopPropagation(); }}
          >
            <h2 id="open-riding-form-val-title" className="sr-only">
              입력 확인
            </h2>
            <p className="m-0 text-base font-semibold text-slate-700 leading-snug whitespace-pre-line text-left">
              {validationDlg.text}
            </p>
            <button
              type="button"
              className="open-riding-action-btn mt-6 w-full rounded-[10px] py-3 text-[15px] font-semibold text-white border-0 shadow-[0_2px_8px_rgba(102,126,234,0.35)] cursor-pointer active:translate-y-0 hover:-translate-y-px transition-transform"
              style={{
                background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'
              }}
              onClick={closeFormValidationDialog}
            >
              확인
            </button>
          </div>
        </div>
      ) : null}
      {hostChargeDlg.open ? (
        <div className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200073] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="open-riding-host-charge-title">
          <div className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center" onClick={function (e) { e.stopPropagation(); }}>
            <div className="flex items-center justify-center gap-2.5 mb-4 pb-4 border-b border-slate-200">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-violet-50 text-violet-700 text-sm font-bold border border-violet-200" aria-hidden>SP</span>
              <h2 id="open-riding-host-charge-title" className="text-base font-bold text-slate-800 m-0 leading-tight">라이딩 모임 주최</h2>
            </div>
            <p className="stelvio-exit-confirm-message text-center m-0">라이딩 모임 주최 시 TSS 마일리지 누적 포인트에서 100SP 차감됩니다.</p>
            <p className="text-xs text-slate-500 mt-2 mb-5 leading-snug text-center">
              {hostChargeDlg.remaining == null ? '(차감 후 잔여 포인트는 생성 후 반영됩니다.)' : '(차감후 잔여 포인트는 ' + hostChargeDlg.remaining + ' SP)'}
            </p>
            <div className="stelvio-exit-confirm-buttons">
              <button type="button" className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-cancel inline-flex items-center justify-center" onClick={function () { setHostChargeDlg({ open: false, remaining: null }); }}>
                취소
              </button>
              <button type="button" className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center" onClick={function () { setHostChargeDlg({ open: false, remaining: null }); submitCore(true); }}>
                생성
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </form>
    {editRideId && isBusy ? (
      <div
        className="fixed left-1/2 z-[99990] flex -translate-x-1/2 flex-col items-center gap-1.5 px-4 pointer-events-none"
        style={{
          bottom:
            'calc(16px + env(safe-area-inset-bottom, 0px) + var(--open-riding-glass-nav-inner-fixed-height, 66px) + 72px)'
        }}
      >
        <div className="flex flex-col items-center gap-1 rounded-2xl border border-emerald-200/90 bg-white/95 px-4 py-3 shadow-lg">
          <span
            className="inline-block h-9 w-9 rounded-full border-[3px] border-emerald-200 border-t-emerald-600 animate-spin"
            style={{ animationDuration: '0.85s' }}
            role="status"
            aria-live="polite"
            aria-label="저장 중"
          />
          <span className="text-[11px] font-semibold text-emerald-800">저장 중…</span>
        </div>
      </div>
    ) : null}
    </>
  );
}

/** 대시보드 상단 우측 수정 아이콘과 동일 SVG */
function OpenRidingDashboardEditIcon(props) {
  var p = props || {};
  var cls = typeof p.className === 'string' && p.className.trim() ? p.className.trim() : 'w-6 h-6 text-gray-600';
  return (
    <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
    </svg>
  );
}

/** 라이딩 상세 후기: 일지 Summary 탭과 동일 지표 + 존 차트(가능 시) */
function OpenRidingRideReviewSummaryContent(props) {
  var log = props.log;
  var chartUserProfile = props.chartUserProfile;
  var participantsStravaCumulativeKm = props.participantsStravaCumulativeKm;
  if (!log) return null;
  var spd =
    log.avg_speed_kmh != null && Number(log.avg_speed_kmh) > 0
      ? Number(log.avg_speed_kmh)
      : openRidingReviewAvgSpeedKmh(log.distance_km, log.duration_sec);
  var cumRow = null;
  if (participantsStravaCumulativeKm !== undefined) {
    var ckm = Number(participantsStravaCumulativeKm);
    cumRow = {
      label: '참석자 합산 거리',
      value:
        participantsStravaCumulativeKm != null && Number.isFinite(ckm)
          ? ckm.toFixed(1) + ' km'
          : '-'
    };
  }
  var rows = [
    ...(cumRow ? [cumRow] : []),
    { label: '거리', value: log.distance_km != null && log.distance_km > 0 ? log.distance_km.toFixed(1) + ' km' : '-' },
    { label: '라이딩 시간', value: openRidingReviewFormatDuration(log.duration_sec) },
    { label: '평균 속도', value: openRidingReviewFormatSpeedKmh(spd) },
    { label: '평균 파워', value: openRidingReviewFormatWatts(log.avg_watts) },
    { label: 'NP', value: openRidingReviewFormatWatts(log.weighted_watts) },
    { label: '최대 파워', value: openRidingReviewFormatWatts(log.max_watts) },
    { label: '상승고도', value: openRidingReviewFormatElevationM(log.elevation_gain) },
    { label: '평균 케이던스', value: openRidingReviewFormatCadenceRpm(log.avg_cadence) },
    { label: 'TSS', value: log.tss != null && log.tss > 0 ? String(Math.round(log.tss)) : '-' },
    { label: 'IF', value: log.if != null && log.if > 0 ? log.if.toFixed(2) : '-' },
    { label: 'KJ', value: log.kilojoules != null && log.kilojoules > 0 ? Math.round(log.kilojoules) + ' KJ' : '-' }
  ];
  var DailyCharts = typeof window !== 'undefined' ? window.DailyTimeInZonesCharts : null;
  var up =
    chartUserProfile && typeof chartUserProfile === 'object' && (chartUserProfile.uid || chartUserProfile.id)
      ? chartUserProfile
      : getOpenRidingJournalUserProfileForCharts();
  var tizEl = null;
  if (log.time_in_zones && DailyCharts) {
    tizEl = (
      <div className="journal-detail-time-in-zones-wrap mt-3">
        <DailyCharts
          log={log}
          userProfile={up}
          sectionTitleClassName="text-sm font-semibold text-gray-800 mb-2 text-center w-full"
        />
      </div>
    );
  }
  return (
    <div className="journal-tab-content border border-slate-200 rounded-xl overflow-hidden bg-white">
      <table className="w-full text-sm border-collapse">
        <tbody>
          {rows.map(function (r) {
            return (
              <tr key={r.label} className="border-b border-slate-100 last:border-b-0">
                <th className="text-left py-2 px-3 font-medium text-slate-600 align-middle whitespace-nowrap w-[48%]">{r.label}</th>
                <td className="py-2 px-3 text-slate-800 font-semibold text-right tabular-nums align-middle">{r.value}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {tizEl}
      {String(log.source || '').toLowerCase() === 'strava' ? (
        <div className="px-3 py-2 border-t border-slate-100 flex justify-center bg-slate-50/50">
          <img src="assets/img/api_strava.png" alt="Powered by Strava" style={{ height: 12 }} />
        </div>
      ) : null}
    </div>
  );
}

/** 상세 + 참석/취소 (Transaction) */
/** 관리자(grade=1)·부관리자(grade=3)는 포인트 보유와 관계없이 모임 참석·생성 가능(차감은 그대로) — 서버 트랜잭션도 같은 규칙 */
function openRidingIsPointExemptViewer() {
  try {
    var cu = (typeof window !== 'undefined' && window.currentUser) || JSON.parse(localStorage.getItem('currentUser') || 'null');
    var g = cu ? String(cu.grade != null ? cu.grade : '').trim() : '';
    return g === '1' || g === '3';
  } catch (e) {
    return false;
  }
}

/** 2026-10-12: 참석자 Garmin LiveTrack 링크 서비스(openRidingLiveTrack.js) 지연 로드 */
var OPEN_RIDING_LIVETRACK_MODULE_URL = '/assets/js/openRiding/openRidingLiveTrack.js?v=20261012d';
var __openRidingLiveTrackModP = null;
function loadOpenRidingLiveTrackModule() {
  if (!__openRidingLiveTrackModP) {
    __openRidingLiveTrackModP = import(OPEN_RIDING_LIVETRACK_MODULE_URL).catch(function (e) {
      __openRidingLiveTrackModP = null;
      throw e;
    });
  }
  return __openRidingLiveTrackModP;
}

function openRidingOpenLiveTrackUrl(url) {
  if (!url) return;
  if (typeof window !== 'undefined' && typeof window.openStelvioExternalUrl === 'function') {
    window.openStelvioExternalUrl(url);
  } else if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

/**
 * LiveTrack 링크가 해당 라이딩에 유효한지:
 * - 개인 고정 주소(Connect+ 등, /session/ 이 없는 주소): 항상 유효
 * - 일반 세션 링크(/session/…): 활동마다 새로 발급 — 라이딩 당일(서울 0시) 이후 등록된 것만 유효
 */
function openRidingLiveTrackIsSessionUrl(url) {
  return /\/session\//i.test(String(url || ''));
}
function openRidingLiveTrackFreshForRide(link, rideYmd) {
  if (!link || !link.url) return false;
  if (!openRidingLiveTrackIsSessionUrl(link.url)) return true;
  var dayStart = rideYmd ? Date.parse(String(rideYmd) + 'T00:00:00+09:00') : NaN;
  if (!isFinite(dayStart)) return false;
  return Number(link.updatedAtMs || 0) >= dayStart;
}

/** Garmin LiveTrack 아이콘(위치 핀 + 전파) */
function OpenRidingLiveTrackIcon(props) {
  var size = props.size || 14;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 21s-6-5.6-6-10a6 6 0 1 1 12 0c0 4.4-6 10-6 10z" fill="currentColor" opacity="0.9" />
      <circle cx="12" cy="11" r="2.2" fill="#fff" />
      <path d="M3.5 7.5a9.5 9.5 0 0 1 3-4M20.5 7.5a9.5 9.5 0 0 0-3-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 본인 LiveTrack 링크 등록·변경·삭제 모달 */
function OpenRidingLiveTrackModal(props) {
  var _v = useState(props.initialUrl || '');
  var val = _v[0];
  var setVal = _v[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _err = useState('');
  var err = _err[0];
  var setErr = _err[1];
  /** 창이 열린 동안 맨 위로(Top) 버튼 숨김 — body 클래스 + 1회 주입 스타일 */
  useEffect(function () {
    if (typeof document === 'undefined') return undefined;
    if (!document.getElementById('or-livetrack-modal-style')) {
      var st = document.createElement('style');
      st.id = 'or-livetrack-modal-style';
      st.textContent =
        'body.or-livetrack-modal-open .global-back-to-top-btn,body.or-livetrack-modal-open .stelvio-back-to-top-btn,' +
        'body.or-livetrack-modal-open .market-back-to-top-btn,body.or-livetrack-modal-open [class*="back-to-top"]{display:none!important}';
      document.head.appendChild(st);
    }
    document.body.classList.add('or-livetrack-modal-open');
    return function () {
      document.body.classList.remove('or-livetrack-modal-open');
    };
  }, []);
  /** 자동 연결: Garmin LiveTrack 이메일 초대 수신 주소(사용자 전용) */
  var _inbox = useState(null);
  var inbox = _inbox[0];
  var setInbox = _inbox[1];
  var _inboxCopied = useState(false);
  var inboxCopied = _inboxCopied[0];
  var setInboxCopied = _inboxCopied[1];
  useEffect(function () {
    var cancelled = false;
    var db = props.firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
    loadOpenRidingLiveTrackModule()
      .then(function (m) {
        return m && db && typeof m.getOrCreateMyLiveTrackInboxAddress === 'function'
          ? m.getOrCreateMyLiveTrackInboxAddress(db, props.userId)
          : null;
      })
      .then(function (r) {
        if (!cancelled && r && r.address) setInbox(r);
      })
      .catch(function (e) {
        if (typeof console !== 'undefined' && console.warn) console.warn('[openRiding] LiveTrack 자동 수신 주소', e);
      });
    return function () {
      cancelled = true;
    };
  }, []);
  function copyInboxAddress() {
    if (!inbox || !inbox.address) return;
    var done = function () {
      setInboxCopied(true);
      setTimeout(function () {
        setInboxCopied(false);
      }, 2000);
    };
    try {
      navigator.clipboard.writeText(inbox.address).then(done, function () {
        setErr('복사하지 못했습니다. 주소를 길게 눌러 복사해 주세요.');
      });
    } catch (e) {
      setErr('복사하지 못했습니다. 주소를 길게 눌러 복사해 주세요.');
    }
  }
  function run(fnName, textOverride) {
    var db = props.firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
    setBusy(true);
    setErr('');
    loadOpenRidingLiveTrackModule()
      .then(function (m) {
        if (!db) throw new Error('로그인 정보를 확인할 수 없습니다.');
        return fnName === 'save'
          ? m.saveMyLiveTrackLink(db, props.userId, textOverride != null ? textOverride : val)
          : m.deleteMyLiveTrackLink(db, props.userId);
      })
      .then(function (url) {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(fnName === 'save' ? 'LiveTrack 링크를 등록했습니다.' : 'LiveTrack 링크를 삭제했습니다.');
        }
        props.onDone(fnName === 'save' ? url : '');
      })
      .catch(function (e) {
        var msg = (e && e.message) || '';
        setErr(/permission/i.test(msg) ? 'LiveTrack 주소 형식을 확인해 주세요.' : msg || '처리하지 못했습니다.');
        setBusy(false);
      });
  }
  return openRidingRenderModalPortal(
    <div
      className="fixed inset-0 flex items-start justify-center overflow-y-auto bg-black/40 px-4"
      style={{
        zIndex: 100050,
        overscrollBehavior: 'contain',
        WebkitOverflowScrolling: 'touch',
        paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))',
        /* 하단 네비게이션 바(약 72px)에 버튼이 가리지 않도록 아래 여백 확보 + 스크롤 */
        paddingBottom: 'calc(120px + env(safe-area-inset-bottom, 0px))'
      }}
      onClick={function (e) {
        if (e.target === e.currentTarget && !busy) props.onClose();
      }}
    >
      <div className="my-auto w-full max-w-sm shrink-0 rounded-2xl bg-white p-4 shadow-xl text-left">
        <p className="m-0 text-base font-bold text-slate-800">Garmin LiveTrack 연결</p>
        <div className="mt-2 text-xs leading-relaxed text-slate-700">
          <p className="m-0 font-semibold">
            Garmin Connect 앱 &gt; 홈 &gt; 자세히 &gt; 안전 및 추적 &gt; LiveTrack
          </p>
          <p className="mt-0.5 mb-0">- 공유 기능 설정 &gt; 이메일(켜기) &gt; 수신자에 아래 링크를 추가</p>
        </div>
        {inbox && inbox.address ? (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 break-all rounded-md border border-emerald-200 bg-white px-2 py-1.5 text-[12px] text-slate-800 select-all">
                {inbox.address}
              </code>
              <button
                type="button"
                className="shrink-0 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white"
                onClick={copyInboxAddress}
              >
                {inboxCopied ? '복사됨' : '복사'}
              </button>
            </div>
            {inbox.lastReceivedAtMs ? (
              <p className="mt-1.5 mb-0 text-[11px] text-emerald-700">
                ✓ 자동 연결 동작 중 · 마지막 수신 {new Date(inbox.lastReceivedAtMs).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </p>
            ) : (
              <p className="mt-1.5 mb-0 text-[11px] text-slate-500">아직 수신된 LiveTrack 메일이 없습니다.</p>
            )}
          </div>
        ) : null}
        <textarea
          className="mt-3 w-full rounded-lg border border-slate-300 p-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-400"
          rows={3}
          placeholder="https://livetrack.garmin.com/session/…"
          value={val}
          disabled={busy}
          onChange={function (e) {
            setVal(e.target.value);
          }}
        />
        {err ? <p className="mt-1 mb-0 text-xs text-red-600">{err}</p> : null}
        {props.initialUrl ? (
          <button
            type="button"
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm font-bold text-sky-700"
            onClick={function () {
              openRidingOpenLiveTrackUrl(props.initialUrl);
            }}
          >
            <OpenRidingLiveTrackIcon size={15} />
            등록된 내 LiveTrack 열어 보기
          </button>
        ) : null}
        <div className="mt-3 flex items-center gap-2">
          {props.initialUrl ? (
            <button
              type="button"
              disabled={busy}
              className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-600 disabled:opacity-50"
              onClick={function () {
                run('delete');
              }}
            >
              삭제
            </button>
          ) : null}
          <span className="flex-1" />
          <button
            type="button"
            disabled={busy}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 disabled:opacity-50"
            onClick={props.onClose}
          >
            취소
          </button>
          <button
            type="button"
            disabled={busy || !String(val).trim()}
            className="rounded-lg bg-violet-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            onClick={function () {
              run('save');
            }}
          >
            {busy ? '처리 중…' : '등록'}
          </button>
        </div>
      </div>
    </div>
  );
}

function OpenRidingDetail(props) {
  var firestore = props.firestore;
  var storage = props.storage || null;
  var rideId = props.rideId;
  var userId = props.userId;
  var onBack = props.onBack || function () {};
  var onOpenEdit = props.onOpenEdit || function () {};
  var onOpenCopy = props.onOpenCopy || function () {};
  var onHome = props.onHome || function () {};
  var _hooksD = getOpenRidingHooks();
  var useOpenRideDetailFn = _hooksD.useOpenRideDetail;
  if (typeof useOpenRideDetailFn !== 'function') {
    return <div className="p-4 text-center text-sm text-amber-800">모듈 로드 오류</div>;
  }
  var h = useOpenRideDetailFn(firestore, rideId, userId);
  var ride = h.ride;
  var loading = h.loading;
  var join = h.join;
  var leave = h.leave;
  var reload = h.reload;
  var role = h.role;
  var actionErr = h.actionError;
  /** hooks·초대 명단 동기화에서 사용 (조건부 return 이전에 계산) */
  var isHost = !!(
    userId &&
    ride &&
    String(ride.hostUserId != null ? ride.hostUserId : '').trim() === String(userId != null ? userId : '').trim()
  );
  /*
   * 2026-09-30 멤버십 클럽 그룹세션: 미가입자(멤버십 만료 포함)는 참석 신청 불가, 회원은 10SP 차감 없이 신청.
   * (최종 판단은 joinRideTransaction 이 Firestore 로 다시 확인) — 일반 라이딩 모임은 기존 동작 유지.
   */
  var _clubAccess = useState({ checked: false, paid: false, member: false });
  var clubAccess = _clubAccess[0];
  var setClubAccess = _clubAccess[1];
  var clubSessionGid = ride && ride.isGroupSession ? String(ride.groupId || '').trim() : '';
  useEffect(function () {
    if (!clubSessionGid) { setClubAccess({ checked: true, paid: false, member: false }); return undefined; }
    var cancelled = false;
    var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
    var gP = typeof svc.fetchRidingGroupById === 'function' ? svc.fetchRidingGroupById(firestore, clubSessionGid).catch(function () { return null; }) : Promise.resolve(null);
    var mP = typeof svc.fetchRidingGroupMembersList === 'function' ? svc.fetchRidingGroupMembersList(firestore, clubSessionGid).catch(function () { return []; }) : Promise.resolve([]);
    Promise.all([gP, mP]).then(function (res) {
      if (cancelled) return;
      var g = res[0] || {};
      var paid = g.isPaid === true;
      var me = (res[1] || []).find(function (m) { return m && String(m.userId || m.uid || '') === String(userId || ''); });
      var today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      var exp = me && me.membershipExpiresAt ? String(me.membershipExpiresAt).slice(0, 10) : '';
      setClubAccess({ checked: true, paid: paid, member: !!me && (!exp || exp >= today) });
    });
    return function () { cancelled = true; };
  }, [clubSessionGid, userId]);
  var clubSessionFree = !!(clubSessionGid && clubAccess.paid && clubAccess.member);
  var clubSessionBlocked = !!(clubSessionGid && clubAccess.paid && !clubAccess.member && !isHost);
  var hostIdpSyncTmRef = useRef(null);

  /** 그룹세션(인도어 훈련 모임) 상세 — 워크아웃 정보(제목·세그먼트)를 workoutId/workoutSource로
   * 조회해 "등록된 코스가 없습니다" 대신 워크아웃 그래프·시간·TSS·카테고리를 표시한다. */
  var _gsWorkout = useState(null);
  var groupSessionWorkout = _gsWorkout[0];
  var setGroupSessionWorkout = _gsWorkout[1];
  var _gsWorkoutLoading = useState(false);
  var groupSessionWorkoutLoading = _gsWorkoutLoading[0];
  var setGroupSessionWorkoutLoading = _gsWorkoutLoading[1];
  var groupSessionGraphRef = useRef(null);

  useEffect(
    function () {
      if (!ride || !ride.isGroupSession || !ride.workoutId) {
        setGroupSessionWorkout(null);
        return undefined;
      }
      var cancelled = false;
      setGroupSessionWorkoutLoading(true);
      var lookup =
        ride.workoutSource === 'club'
          ? (function () {
              var svcGroup = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
              if (typeof svcGroup.fetchClubWorkouts !== 'function' || !ride.groupId) return Promise.resolve(null);
              return svcGroup.fetchClubWorkouts(ride.groupId).then(function (list) {
                return (list || []).find(function (w) { return String(w.id) === String(ride.workoutId); }) || null;
              }).catch(function () { return null; });
            })()
          : (typeof window !== 'undefined' && typeof window.apiGetWorkout === 'function'
              ? window.apiGetWorkout(ride.workoutId).then(function (r) {
                  return r && r.success && r.item ? r.item : null;
                }).catch(function () { return null; })
              : Promise.resolve(null));
      lookup.then(function (w) {
        if (!cancelled) setGroupSessionWorkout(w);
      }).finally(function () {
        if (!cancelled) setGroupSessionWorkoutLoading(false);
      });
      return function () {
        cancelled = true;
      };
    },
    [ride && ride.isGroupSession, ride && ride.workoutId, ride && ride.workoutSource, ride && ride.groupId]
  );

  useEffect(
    function () {
      if (!groupSessionWorkout || !groupSessionGraphRef.current) return undefined;
      if (typeof window !== 'undefined' && typeof window.renderSegmentedWorkoutGraph === 'function') {
        window.renderSegmentedWorkoutGraph(groupSessionGraphRef.current, groupSessionWorkout.segments || [], { maxHeight: 200 });
      }
      return undefined;
    },
    [groupSessionWorkout]
  );

  /** 그룹세션이 속한 클럽에 연결된 Live Training Room 코드 — 워크아웃 그래프 클릭 시
   * 바로 입장하기 위해 필요(2026-09). */
  var _liveRoomCodeDetail = useState('');
  var groupSessionLiveRoomCode = _liveRoomCodeDetail[0];
  var setGroupSessionLiveRoomCode = _liveRoomCodeDetail[1];
  useEffect(
    function () {
      if (!ride || !ride.isGroupSession || !ride.groupId) {
        setGroupSessionLiveRoomCode('');
        return undefined;
      }
      var cancelled = false;
      var svcGroup = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
      if (typeof svcGroup.fetchRidingGroupById !== 'function') return undefined;
      svcGroup.fetchRidingGroupById(firestore, ride.groupId).then(function (grp) {
        if (cancelled || !grp) return;
        setGroupSessionLiveRoomCode(grp.liveTrainingRoomCode != null ? String(grp.liveTrainingRoomCode) : '');
      }).catch(function () {});
      return function () {
        cancelled = true;
      };
    },
    [ride && ride.isGroupSession, ride && ride.groupId, firestore]
  );

  var _actBusy = useState(false);
  var isActionBusy = _actBusy[0];
  var setBusy = _actBusy[1];
  /* 참석 신청/취소 후 버튼 라벨이 실제로 바뀔 때까지 스피너를 유지하기 위한 상태.
     join()/leave() 내부에서 reload()를 이미 한 번 await하지만, Supabase 라우팅 읽기는
     dual-write 반영에 지연이 있어 그 reload()가 아직 예전 상태를 반환할 수 있다 — 그 경우
     라벨이 안 바뀐 채 스피너만 먼저 사라져 보이는 문제가 있었다(2026-08). 요청한 role 값이
     실제로 뒤바뀔 때까지 짧은 간격으로 reload()를 재시도하며 스피너를 계속 표시한다. */
  var pendingRoleTargetRef = useRef(null);
  var pendingRolePollRef = useRef(null);
  var pendingRoleTimeoutRef = useRef(null);
  var _bomb = useState(false);
  var bombOpen = _bomb[0];
  var setBombOpen = _bomb[1];
  var _delM = useState(false);
  var deleteModalOpen = _delM[0];
  var setDeleteModalOpen = _delM[1];
  var _delBusy = useState(false);
  var deleteBusy = _delBusy[0];
  var setDeleteBusy = _delBusy[1];
  var _cancelBusy = useState(false);
  var cancelBusy = _cancelBusy[0];
  var setCancelBusy = _cancelBusy[1];
  var _hostRefundRemain = useState(null);
  var hostRefundRemain = _hostRefundRemain[0];
  var setHostRefundRemain = _hostRefundRemain[1];
  var _jpw = useState('');
  var joinPasswordInput = _jpw[0];
  var setJoinPasswordInput = _jpw[1];
  var _jsm = useState(false);
  var joinShareModalOpen = _jsm[0];
  var setJoinShareModalOpen = _jsm[1];
  var _joinChargeRemain = useState(null);
  var joinChargeRemain = _joinChargeRemain[0];
  var setJoinChargeRemain = _joinChargeRemain[1];
  var _leaveRefundModal = useState(false);
  var leaveRefundModalOpen = _leaveRefundModal[0];
  var setLeaveRefundModalOpen = _leaveRefundModal[1];
  var _leaveRefundRemain = useState(null);
  var leaveRefundRemain = _leaveRefundRemain[0];
  var setLeaveRefundRemain = _leaveRefundRemain[1];
  var _lvlPart = useState(null);
  var levelParticipation = _lvlPart[0];
  var setLevelParticipation = _lvlPart[1];
  var _dlph = useState(null);
  var detailLevelPeakHint = _dlph[0];
  var setDetailLevelPeakHint = _dlph[1];
  var _lvlLd = useState(false);
  var levelAnalysisLoading = _lvlLd[0];
  var setLevelAnalysisLoading = _lvlLd[1];
  var _invListExp = useState(false);
  var inviteListExpanded = _invListExp[0];
  var setInviteListExpanded = _invListExp[1];
  var _opRulesExp = useState(false);
  var operationRulesExpanded = _opRulesExp[0];
  var setOperationRulesExpanded = _opRulesExp[1];
  var _partListExp = useState(false);
  var participantListExpanded = _partListExp[0];
  var setParticipantListExpanded = _partListExp[1];
  /** 2026-10-12: 참석자별 Garmin LiveTrack 링크(uid → { url }) — 정원(+) 펼칠 때 조회 */
  var _liveTrack = useState({});
  var liveTrackLinks = _liveTrack[0];
  var setLiveTrackLinks = _liveTrack[1];
  var _liveTrackTick = useState(0);
  var liveTrackTick = _liveTrackTick[0];
  var setLiveTrackTick = _liveTrackTick[1];
  var liveTrackUidsKey = ride && Array.isArray(ride.participants)
    ? ride.participants.map(function (x) { return String(x || '').trim(); }).filter(Boolean).sort().join(',')
    : '';
  var _liveTrackModal = useState(false);
  var liveTrackModalOpen = _liveTrackModal[0];
  var setLiveTrackModalOpen = _liveTrackModal[1];
  useEffect(
    function () {
      if (!participantListExpanded || !rideId || !liveTrackUidsKey) return undefined;
      var cancelled = false;
      var db = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      loadOpenRidingLiveTrackModule()
        .then(function (m) {
          return m && db ? m.fetchLiveTrackLinksForUids(db, liveTrackUidsKey ? liveTrackUidsKey.split(',') : []) : {};
        })
        .then(function (links) {
          if (!cancelled) setLiveTrackLinks(links || {});
        })
        .catch(function (e) {
          if (typeof console !== 'undefined' && console.warn) console.warn('[openRiding] LiveTrack 링크 조회', e);
        });
      /* 라이딩 중 새로 등록된 링크 반영 — 펼쳐 둔 동안 1분마다 다시 조회 */
      var tm = setInterval(function () {
        if (typeof document !== 'undefined' && document.hidden) return;
        setLiveTrackTick(function (n) {
          return n + 1;
        });
      }, 60000);
      return function () {
        cancelled = true;
        clearInterval(tm);
      };
    },
    [participantListExpanded, rideId, liveTrackTick, liveTrackUidsKey]
  );
  var _revExp = useState(false);
  var reviewExpanded = _revExp[0];
  var setReviewExpanded = _revExp[1];
  var _revMerged = useState(null);
  var reviewMergedLog = _revMerged[0];
  var setReviewMergedLog = _revMerged[1];
  /** 'self' | 'host_public' | 'host_fallback' — who the merged review log represents */
  var _revSrc = useState(null);
  var reviewMergedLogSource = _revSrc[0];
  var setReviewMergedLogSource = _revSrc[1];
  var _revLd = useState(false);
  var reviewLogsLoading = _revLd[0];
  var setReviewLogsLoading = _revLd[1];
  var _revCum = useState(null);
  var reviewParticipantsStravaCumulativeKm = _revCum[0];
  var setReviewParticipantsStravaCumulativeKm = _revCum[1];

  /* 참석 검증 결과 맵: ride.attendanceResults 에서 직접 읽음 (별도 쿼리 불필요) */

  /** Snapshot updates change ride reference; review fetch effect deps use primitives only. */
  var rideYmdRv = ride ? getRideDateSeoulYmd(ride) : '';
  var rideStatusRv = ride ? String(ride.rideStatus || 'active') : '';
  var rideHostRv = ride && ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
  var rideParticipantsKeyRv =
    ride && Array.isArray(ride.participants)
      ? ride.participants
          .map(function (p) {
            return String(p != null ? p : '').trim();
          })
          .filter(Boolean)
          .sort()
          .join('|')
      : '';
  var rideDistRv =
    ride && ride.distance != null && Number.isFinite(Number(ride.distance)) ? Number(ride.distance) : null;
  var hStableRv = openRidingHostPublicSummaryStableKey(ride && ride.hostPublicReviewSummary);
  var todayRv = getTodaySeoulYmd();
  /* 참석 검증 완료 여부 (primitive — useEffect deps 안정) */
  var attVerRan = !!(ride && ride.attendanceVerificationRan === true);

  useEffect(
    function () {
      setJoinPasswordInput('');
      setJoinShareModalOpen(false);
      setDeleteModalOpen(false);
      setInviteListExpanded(false);
      setOperationRulesExpanded(false);
      setParticipantListExpanded(false);
      setReviewExpanded(false);
      setReviewMergedLog(null);
      setReviewMergedLogSource(null);
      setReviewParticipantsStravaCumulativeKm(null);
    },
    [rideId]
  );

  useEffect(
    function () {
      if (!reviewExpanded || !rideId) {
        setReviewParticipantsStravaCumulativeKm(null);
        return undefined;
      }
      var db = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var ymd = rideYmdRv;
      if (!db || !ymd) {
        setReviewParticipantsStravaCumulativeKm(null);
        return undefined;
      }
      var svcOr = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var subFn =
        typeof svcOr.subscribeParticipantStravaReviewSumKm === 'function'
          ? svcOr.subscribeParticipantStravaReviewSumKm
          : null;
      if (!subFn) {
        setReviewParticipantsStravaCumulativeKm(null);
        return undefined;
      }
      setReviewParticipantsStravaCumulativeKm(null);
      var hostUidForCum = rideHostRv && String(rideHostRv).trim() ? String(rideHostRv).trim() : '';
      var unsub = subFn(
        db,
        String(rideId).trim(),
        ymd,
        hostUidForCum,
        function (sum) {
          var s = Number(sum);
          setReviewParticipantsStravaCumulativeKm(Number.isFinite(s) ? s : 0);
        },
        function () {
          setReviewParticipantsStravaCumulativeKm(null);
        }
      );
      return function () {
        if (typeof unsub === 'function') unsub();
      };
    },
    [reviewExpanded, rideId, rideYmdRv, rideHostRv, firestore]
  );

  /**
   * 상세 화면 진입만 한 참가자도 후기 (+)를 펼치지 않아도 일지→participantStravaReview 동기화.
   * (이전에는 후기 로드 effect와 겹치지만, 펼침 전·로딩 타이밍 누락을 보강)
   */
  useEffect(
    function () {
      if (!userId || !ride || loading || !rideId) return undefined;
      if (String(ride.rideStatus || 'active') === 'cancelled') return undefined;
      var ymd = getRideDateSeoulYmd(ride);
      if (!ymd || !isOpenRidingRideDayOnOrBeforeTodaySeoul(ride)) return undefined;
      var uid = String(userId).trim();
      var parts = Array.isArray(ride.participants) ? ride.participants : [];
      var inParts = parts.some(function (p) {
        return String(p != null ? p : '').trim() === uid;
      });
      if (!inParts) return undefined;
      var db = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var getRng = openRidingFetchReviewTrainingLogs;
      var svcPart = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var syncPartFn =
        typeof svcPart.syncParticipantStravaReviewContribution === 'function'
          ? svcPart.syncParticipantStravaReviewContribution
          : null;
      if (!db || !getRng || !syncPartFn) return undefined;
      var yParts = String(ymd).split('-');
      var year = parseInt(yParts[0], 10);
      var month = parseInt(yParts[1], 10) - 1;
      if (!Number.isFinite(year) || !Number.isFinite(month)) return undefined;
      var hostUid = ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
      var cancelled = false;
      getRng(uid, year, month, db)
        .then(function (logs) {
          if (cancelled) return;
          var dayLogs = (logs || []).filter(function (log) {
            return openRidingYmdEqual(openRidingLogYmdSeoul(log), ymd) && openRidingLogIsStrava(log);
          });
          if (hostUid && uid === hostUid) {
            dayLogs = openRidingPickStravaLogsForHostReview(dayLogs, ride);
          }
          var merged = openRidingMergeLogsForReviewSummary(dayLogs);
          if (!merged || String(merged.source || '').toLowerCase() !== 'strava') return;
          var dist = Number(merged.distance_km);
          if (!Number.isFinite(dist) || dist <= 0) return;
          syncPartFn(db, String(rideId).trim(), uid, ymd, merged).catch(function (e) {
            if (typeof console !== 'undefined' && console.warn) {
              console.warn('[openRiding] syncParticipantStravaReviewContribution (상세 진입)', e);
            }
          });
        })
        .catch(function () {});
      return function () {
        cancelled = true;
      };
    },
    [
      userId,
      rideId,
      loading,
      firestore,
      rideYmdRv,
      rideParticipantsKeyRv,
      rideStatusRv,
      rideHostRv,
      rideDistRv
    ]
  );

  /**
   * 후기에 표시된 본인 STRAVA 병합 로그가 있으면 항상 participantStravaReview에 기록해
   * '함께 달린 거리'에 반영. 합계는 방장 공개 후기(ride.hostPublicReviewSummary) 거리 + 서브컬렉션 참석자 합(서비스에서 병합).
   */
  useEffect(
    function () {
      if (!reviewMergedLog || typeof reviewMergedLog !== 'object') return undefined;
      if (reviewMergedLogSource !== 'self') return undefined;
      if (String(reviewMergedLog.source || '').toLowerCase() !== 'strava') return undefined;
      var dist = Number(reviewMergedLog.distance_km);
      if (!Number.isFinite(dist) || dist <= 0) return undefined;
      if (!rideId || !userId || !ride) return undefined;
      if (String(ride.rideStatus || 'active') === 'cancelled') return undefined;
      var ymd = getRideDateSeoulYmd(ride);
      if (!ymd) return undefined;
      var db = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      if (!db) return undefined;
      var uid = String(userId).trim();
      var parts = Array.isArray(ride.participants) ? ride.participants : [];
      var inParts = parts.some(function (p) {
        return String(p).trim() === uid;
      });
      if (!inParts) return undefined;
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var fn = svc.syncParticipantStravaReviewContribution;
      if (typeof fn !== 'function') return undefined;
      fn(db, String(rideId).trim(), uid, ymd, reviewMergedLog).catch(function (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[openRiding] syncParticipantStravaReviewContribution (후기 표시 동기화)', e);
        }
      });
      return undefined;
    },
    [
      reviewMergedLog,
      reviewMergedLogSource,
      rideId,
      userId,
      firestore,
      rideYmdRv,
      rideStatusRv,
      rideParticipantsKeyRv
    ]
  );

  useEffect(
    function () {
      setReviewMergedLog(null);
      setReviewMergedLogSource(null);
      if (!userId || !ride || loading) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var ymd = getRideDateSeoulYmd(ride);
      if (!ymd) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var yParts = String(ymd).split('-');
      var year = parseInt(yParts[0], 10);
      var month = parseInt(yParts[1], 10) - 1;
      if (!Number.isFinite(year) || !Number.isFinite(month)) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var getRng = openRidingFetchReviewTrainingLogs;
      var db = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var svcOr = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var fetchRideByIdFn = typeof svcOr.fetchRideById === 'function' ? svcOr.fetchRideById : null;
      if (!db) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var rideCancelled = String(ride.rideStatus || 'active') === 'cancelled';
      var hostReviewPublicWindow = !rideCancelled && isOpenRidingRideDayOnOrBeforeTodaySeoul(ride);
      var hostUid = ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
      var uidTrim = String(userId != null ? userId : '').trim();
      var hostViewingOwnRide = !!hostUid && uidTrim === hostUid;
      var useOwnOrHostTrainingLogs =
        role === 'participant' || (hostReviewPublicWindow && hostViewingOwnRide);
      if (!useOwnOrHostTrainingLogs) {
        if (!hostReviewPublicWindow || !hostUid || !rideId || !fetchRideByIdFn) {
          setReviewLogsLoading(false);
          return undefined;
        }
        var hProp = ride.hostPublicReviewSummary;
        var summaryFromRideProp =
          rideDocHostSummaryMatchesRideDate(ride, ymd) && openRidingHostPublicReviewWrittenUi(ride, hProp)
            ? openRidingReviewLogFromStoredSummary(hProp.summary, ymd)
            : null;
        if (summaryFromRideProp) {
          setReviewMergedLog(summaryFromRideProp);
          setReviewMergedLogSource('host_public');
        }
        var cancelledPub = false;
        setReviewLogsLoading(true);
        fetchRideByIdFn(db, rideId)
          .then(function (fresh) {
            if (cancelledPub) return;
            var h = fresh && fresh.hostPublicReviewSummary;
            var s = h && h.summary;
            var d = h && h.rideDateYmd != null ? String(h.rideDateYmd).trim() : '';
            if (
              s &&
              typeof s === 'object' &&
              openRidingYmdEqual(d, ymd) &&
              openRidingHostPublicReviewWrittenUi(fresh, { rideDateYmd: d, summary: s })
            ) {
              setReviewMergedLog(openRidingReviewLogFromStoredSummary(s, ymd));
              setReviewMergedLogSource('host_public');
            } else if (summaryFromRideProp) {
              setReviewMergedLog(summaryFromRideProp);
              setReviewMergedLogSource('host_public');
            } else {
              setReviewMergedLog(null);
              setReviewMergedLogSource(null);
            }
          })
          .catch(function () {
            if (!cancelledPub) {
              if (summaryFromRideProp) {
                setReviewMergedLog(summaryFromRideProp);
                setReviewMergedLogSource('host_public');
              } else {
                setReviewMergedLog(null);
                setReviewMergedLogSource(null);
              }
            }
          })
          .finally(function () {
            if (!cancelledPub) setReviewLogsLoading(false);
          });
        return function () {
          cancelledPub = true;
        };
      }
      if (!getRng) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var reviewLogUserId = role === 'participant' ? String(userId) : hostUid;
      if (!reviewLogUserId) {
        setReviewLogsLoading(false);
        return undefined;
      }
      var cancelled = false;
      setReviewLogsLoading(true);
      function applyHostPublicSummaryDoc(rideDoc, summaryPropFallback) {
        if (cancelled) return;
        var h0 = rideDoc && rideDoc.hostPublicReviewSummary;
        var s0 = h0 && h0.summary;
        var d0 = h0 && h0.rideDateYmd != null ? String(h0.rideDateYmd).trim() : '';
        if (
          s0 &&
          typeof s0 === 'object' &&
          openRidingYmdEqual(d0, ymd) &&
          openRidingHostPublicReviewWrittenUi(rideDoc, { rideDateYmd: d0, summary: s0 })
        ) {
          setReviewMergedLog(openRidingReviewLogFromStoredSummary(s0, ymd));
          if (role === 'participant' && !hostViewingOwnRide) {
            setReviewMergedLogSource('host_fallback');
          } else {
            setReviewMergedLogSource('self');
          }
          return;
        }
        if (summaryPropFallback) {
          setReviewMergedLog(summaryPropFallback);
          if (role === 'participant' && !hostViewingOwnRide) {
            setReviewMergedLogSource('host_fallback');
          } else {
            setReviewMergedLogSource('self');
          }
          return;
        }
        setReviewMergedLog(null);
        setReviewMergedLogSource(null);
      }
      getRng(reviewLogUserId, year, month, db)
        .then(function (logs) {
          if (cancelled) return;
          var dayLogs = (logs || []).filter(function (log) {
            return openRidingYmdEqual(openRidingLogYmdSeoul(log), ymd) && openRidingLogIsStrava(log);
          });
          if (String(reviewLogUserId) === String(hostUid) && hostUid) {
            dayLogs = openRidingPickStravaLogsForHostReview(dayLogs, ride);
          }
          var merged = openRidingMergeLogsForReviewSummary(dayLogs);
          if (merged) {
            setReviewMergedLog(merged);
            setReviewMergedLogSource('self');
            if (
              !cancelled &&
              hostViewingOwnRide &&
              hostReviewPublicWindow &&
              rideId &&
              db
            ) {
              var svcSync = typeof window !== 'undefined' ? window.openRidingService || {} : {};
              var syncFn0 =
                typeof svcSync.syncHostPublicReviewSummary === 'function' ? svcSync.syncHostPublicReviewSummary : null;
              if (syncFn0) {
                var chartProfBase = getOpenRidingJournalUserProfileForCharts();
                syncFn0(db, rideId, ymd, merged, chartProfBase).catch(function (e) {
                  if (typeof console !== 'undefined' && console.warn) {
                    console.warn('[openRiding] syncHostPublicReviewSummary', e);
                  }
                });
              }
            }
            if (!cancelled && rideId && db && !rideCancelled) {
              var svcPart = typeof window !== 'undefined' ? window.openRidingService || {} : {};
              var syncPartFn =
                typeof svcPart.syncParticipantStravaReviewContribution === 'function'
                  ? svcPart.syncParticipantStravaReviewContribution
                  : null;
              if (syncPartFn) {
                var partsForCum = Array.isArray(ride.participants) ? ride.participants : [];
                var uidInParticipants = partsForCum.some(function (p) {
                  return String(p).trim() === String(reviewLogUserId).trim();
                });
                if (uidInParticipants) {
                  syncPartFn(db, rideId, reviewLogUserId, ymd, merged).catch(function (e) {
                    if (typeof console !== 'undefined' && console.warn) {
                      console.warn('[openRiding] syncParticipantStravaReviewContribution', e);
                    }
                  });
                }
              }
            }
            if (!cancelled) setReviewLogsLoading(false);
            return;
          }
          if (!hostReviewPublicWindow || !fetchRideByIdFn || !rideId) {
            setReviewMergedLog(null);
            setReviewMergedLogSource(null);
            if (!cancelled) setReviewLogsLoading(false);
            return;
          }
          var hProp2 = ride.hostPublicReviewSummary;
          var summaryFromRideProp2 =
            rideDocHostSummaryMatchesRideDate(ride, ymd) && openRidingHostPublicReviewWrittenUi(ride, hProp2)
              ? openRidingReviewLogFromStoredSummary(hProp2.summary, ymd)
              : null;
          fetchRideByIdFn(db, rideId)
            .then(function (fresh) {
              applyHostPublicSummaryDoc(fresh || ride, summaryFromRideProp2);
            })
            .catch(function () {
              applyHostPublicSummaryDoc(ride, summaryFromRideProp2);
            })
            .finally(function () {
              if (!cancelled) setReviewLogsLoading(false);
            });
        })
        .catch(function () {
          if (!cancelled) {
            setReviewMergedLog(null);
            setReviewMergedLogSource(null);
            setReviewLogsLoading(false);
          }
        });
      return function () {
        cancelled = true;
      };
    },
    [
      firestore,
      userId,
      rideId,
      loading,
      role,
      rideYmdRv,
      rideStatusRv,
      rideHostRv,
      rideDistRv,
      hStableRv,
      todayRv
    ]
  );

  /** Non-participants: refetch rides when expanding review (host may have just synced summary). */
  useEffect(
    function () {
      if (!reviewExpanded) return undefined;
      if (!userId || !ride || loading) return undefined;
      var ymd2 = getRideDateSeoulYmd(ride);
      if (!ymd2) return undefined;
      var db2 = firestore || (typeof window !== 'undefined' ? window.firestoreV9 : null);
      var svcOr2 = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      var fetchRideByIdFn2 = typeof svcOr2.fetchRideById === 'function' ? svcOr2.fetchRideById : null;
      var rideCancelled2 = String(ride.rideStatus || 'active') === 'cancelled';
      var hostReviewPublicWindow2 = !rideCancelled2 && isOpenRidingRideDayOnOrBeforeTodaySeoul(ride);
      var hostUid2 = ride.hostUserId != null ? String(ride.hostUserId).trim() : '';
      var uidTrim2 = String(userId != null ? userId : '').trim();
      var hostViewingOwnRide2 = !!hostUid2 && uidTrim2 === hostUid2;
      var useOwnOrHostTrainingLogs2 =
        role === 'participant' || (hostReviewPublicWindow2 && hostViewingOwnRide2);
      if (useOwnOrHostTrainingLogs2 || !hostReviewPublicWindow2 || !rideId || !fetchRideByIdFn2 || !db2) {
        return undefined;
      }
      var hProp2 = ride.hostPublicReviewSummary;
      var summaryFromRideProp2 =
        rideDocHostSummaryMatchesRideDate(ride, ymd2) && openRidingHostPublicReviewWrittenUi(ride, hProp2)
          ? openRidingReviewLogFromStoredSummary(hProp2.summary, ymd2)
          : null;
      var cancelledEx = false;
      fetchRideByIdFn2(db2, rideId)
        .then(function (fresh) {
          if (cancelledEx) return;
          var h = fresh && fresh.hostPublicReviewSummary;
          var s = h && h.summary;
          var d = h && h.rideDateYmd != null ? String(h.rideDateYmd).trim() : '';
          if (
            s &&
            typeof s === 'object' &&
            openRidingYmdEqual(d, ymd2) &&
            openRidingHostPublicReviewWrittenUi(fresh, { rideDateYmd: d, summary: s })
          ) {
            setReviewMergedLog(openRidingReviewLogFromStoredSummary(s, ymd2));
            setReviewMergedLogSource('host_public');
          } else if (summaryFromRideProp2) {
            setReviewMergedLog(summaryFromRideProp2);
            setReviewMergedLogSource('host_public');
          }
        })
        .catch(function () {});
      return function () {
        cancelledEx = true;
      };
    },
    [
      reviewExpanded,
      firestore,
      userId,
      rideId,
      loading,
      role,
      rideYmdRv,
      rideStatusRv,
      rideHostRv,
      rideDistRv,
      hStableRv,
      todayRv
    ]
  );

  useEffect(
    function () {
      if (!ride || !userId) {
        setLevelParticipation(null);
        setDetailLevelPeakHint(null);
        setLevelAnalysisLoading(false);
        return undefined;
      }
      var rideCatNorm =
        typeof window !== 'undefined' &&
        window.openRidingMoimCategory &&
        typeof window.openRidingMoimCategory.normalizeMoimCategory === 'function'
          ? window.openRidingMoimCategory.normalizeMoimCategory(ride.category)
          : String(ride.category || 'CYCLE').trim().toUpperCase() === 'RUN'
            ? 'RUN'
            : 'CYCLE';
      if (rideCatNorm === 'RUN') {
        setLevelAnalysisLoading(true);
        var cancelledRun = false;
        var levelStrRun = ride.level != null ? String(ride.level) : '';
        var uidRun = String(userId);
        var runClsFn =
          typeof window !== 'undefined' && typeof window.classifyOpenRidingRunLevelFilter === 'function'
            ? window.classifyOpenRidingRunLevelFilter
            : null;
        var runTierFn =
          typeof window !== 'undefined' && typeof window.getOpenRidingRunTierLevelLabelFromPaceSec === 'function'
            ? window.getOpenRidingRunTierLevelLabelFromPaceSec
            : null;
        var resolvePaceFn =
          typeof window !== 'undefined' &&
          window.runDashboardPace &&
          typeof window.runDashboardPace.resolveRunCrewLevelPaceFromEfforts === 'function'
            ? window.runDashboardPace.resolveRunCrewLevelPaceFromEfforts
            : null;

        function finishRunPaceResolved(paceResult) {
          var res = paceResult || {};
          var paceSec = res.secPerKm != null && res.secPerKm > 0 ? res.secPerKm : null;
          var part =
            runClsFn && paceSec != null && levelStrRun ? runClsFn(paceSec, levelStrRun) : null;
          var myTier = runTierFn && paceSec != null ? runTierFn(paceSec) : null;
          if (!cancelledRun) {
            setLevelParticipation(part);
            setDetailLevelPeakHint({
              peak10kPaceSec: paceSec,
              peak10kPaceDisplay: res.display || null,
              paceSource: res.source || null,
              paceLabel: res.paceLabel || null,
              referenceNote: res.referenceNote || null,
              inferred: !!res.inferred,
              myTierLabel: myTier,
              usedPeak: paceSec != null
            });
            setLevelAnalysisLoading(false);
          }
        }

        if (typeof window.getUserRunEfforts !== 'function' || !resolvePaceFn) {
          finishRunPaceResolved(null);
          return function () {
            cancelledRun = true;
          };
        }

        var todayRun = new Date();
        todayRun.setHours(0, 0, 0, 0);
        var cutoffRun = new Date(todayRun);
        cutoffRun.setDate(cutoffRun.getDate() - 90);
        var cutoffRunStr =
          cutoffRun.getFullYear() +
          '-' +
          String(cutoffRun.getMonth() + 1).padStart(2, '0') +
          '-' +
          String(cutoffRun.getDate()).padStart(2, '0');

        window
          .getUserRunEfforts(uidRun, { limit: 600 })
          .then(function (efforts) {
            if (cancelledRun) return;
            finishRunPaceResolved(resolvePaceFn(efforts, cutoffRunStr));
          })
          .catch(function () {
            if (!cancelledRun) finishRunPaceResolved(null);
          });

        return function () {
          cancelledRun = true;
        };
      }
      setLevelAnalysisLoading(true);
      var cancelled = false;
      var prof = readOpenRidingProfileFtpWeight();
      var uid = String(userId);
      var levelStr = ride.level != null ? String(ride.level) : '';

      function applyRefSolo(refSolo, usedPeak, usedFtpFallback) {
        var intClsFn =
          typeof window !== 'undefined' && typeof window.classifyOpenRidingInterestLevelFilter === 'function'
            ? window.classifyOpenRidingInterestLevelFilter
            : null;
        var tierLblFn =
          typeof window !== 'undefined' && typeof window.getOpenRidingSoloTierLevelLabelFromKmH === 'function'
            ? window.getOpenRidingSoloTierLevelLabelFromKmH
            : null;
        var part =
          intClsFn && refSolo != null && refSolo > 0 && levelStr
            ? intClsFn(refSolo, levelStr)
            : null;
        var myTier =
          tierLblFn && refSolo != null && refSolo > 0 ? tierLblFn(refSolo) : null;
        if (!cancelled) {
          setLevelParticipation(part);
          setDetailLevelPeakHint({
            refSoloKmh: refSolo,
            usedPeak: !!usedPeak,
            usedFtpFallback: !!usedFtpFallback,
            myTierLabel: myTier,
            profileOk: prof.ok
          });
          setLevelAnalysisLoading(false);
        }
      }

      function finishWithPeak(peakW, wKg) {
        var ww =
          Number(peakW) > 0 && Number(wKg) > 0 ? Number(wKg) : prof.ok ? prof.weight : 0;
        var usedPeak = Number(peakW) > 0;
        var refSoloFn =
          typeof window !== 'undefined' && typeof window.getFilterInterestReferenceSoloSpeedKmH === 'function'
            ? window.getFilterInterestReferenceSoloSpeedKmH
            : null;
        var refSolo =
          refSoloFn && prof.ok && ww > 0 ? refSoloFn(Number(peakW) > 0 ? Number(peakW) : 0, prof.ftp, ww) : null;
        applyRefSolo(refSolo, usedPeak, !!(prof.ok && !usedPeak && Number(prof.ftp) > 0 && refSolo != null));
      }

      /**
       * 최근 로그를 매번 다시 받아 재계산하는 대신, rides 저장 트리거가 이미 계산해 둔
       * user_ranking_metrics(=랭킹보드 독주 탭과 동일 90일 60분 MMP 산출)를 먼저 조회한다.
       * 값이 있으면(90일 내 기록 존재) 그대로 쓰고, 없으면(신규 유저 등) 기존 로그
       * 재계산 경로로 폴백한다 — 세부 내용의 '나의 평지 항속 능력'은 최근 90일 중 60분
       * 최고 평균 파워(피크)를 투입한 평속으로 표시.
       */
      function recomputeFromLogs() {
        var getLogsFn =
          typeof window !== 'undefined' && typeof window.getUserTrainingLogs === 'function'
            ? window.getUserTrainingLogs
            : null;
        var computeAbilityFn =
          typeof window !== 'undefined' &&
          typeof window.stelvioComputeOneHourAbilityFromLogs === 'function'
            ? window.stelvioComputeOneHourAbilityFromLogs
            : null;
        if (!getLogsFn || !computeAbilityFn) {
          finishWithPeak(0, 0);
          return;
        }
        getLogsFn(uid, { limit: 400 })
          .then(function (logs) {
            if (cancelled) return;
            var metrics = computeAbilityFn(Array.isArray(logs) ? logs : [], {
              ftp: prof.ftp,
              weight: prof.weight,
              windowDays: 90
            });
            var peakW = metrics && Number(metrics.peak60minWatts) > 0 ? Number(metrics.peak60minWatts) : 0;
            finishWithPeak(peakW, prof.ok ? prof.weight : 0);
          })
          .catch(function () {
            if (!cancelled) finishWithPeak(0, 0);
          });
      }

      var getSoloSpeedFn =
        typeof window !== 'undefined' && typeof window.getUserSoloSpeedMetrics === 'function'
          ? window.getUserSoloSpeedMetrics
          : null;
      if (!getSoloSpeedFn) {
        recomputeFromLogs();
        return function () {
          cancelled = true;
        };
      }
      getSoloSpeedFn(uid)
        .then(function (stored) {
          if (cancelled) return;
          if (stored && Number(stored.speedKmh) > 0) {
            applyRefSolo(Number(stored.speedKmh), Number(stored.peak60Watts) > 0, false);
            return;
          }
          recomputeFromLogs();
        })
        .catch(function () {
          if (!cancelled) recomputeFromLogs();
        });

      return function () {
        cancelled = true;
      };
    },
    [rideId, userId, ride && ride.level, ride && ride.category]
  );

  var inviteRows = useMemo(
    function () {
      return ride ? buildOpenRidingInviteListRows(ride) : [];
    },
    [rideId, ride]
  );

  var inviteAttendedCount = useMemo(
    function () {
      var n = 0;
      var i;
      for (i = 0; i < inviteRows.length; i++) {
        if (inviteRows[i].inviteStatus === 'attended') n++;
      }
      return n;
    },
    [inviteRows]
  );
  var inviteTotalCount = inviteRows.length;

  var packRulesNorm = useMemo(
    function () {
      if (!ride) return null;
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.normalizePackRidingRules === 'function') {
        return svc.normalizePackRidingRules(ride.packRidingRules);
      }
      return {
        rotation: '',
        nodrop: '',
        gear: { helmet: false, lights: false, puncture: false, water: false },
        minorsAllowed: '',
        openSectionText: '',
        supplySectionText: '',
        feeText: '',
        cancelConditionText: ''
      };
    },
    [rideId, ride]
  );

  var packRulesDisp = useMemo(
    function () {
      var cat = ride && ride.category != null ? ride.category : 'CYCLE';
      return packRulesNorm ? openRidingPackRulesDisplay(packRulesNorm, cat) : null;
    },
    [packRulesNorm, ride && ride.category]
  );

  var _invLab = useState({});
  var inviteResolvedLabels = _invLab[0];
  var setInviteResolvedLabels = _invLab[1];

  useEffect(
    function () {
      var hasAppliedForInvite =
        role === 'participant' || (role && typeof role === 'object' && role.type === 'waitlist');
      /** 참가 미신청·비방장은 초대 명단 미표시 — 조회·시드 생략 */
      if (!ride || !inviteRows.length || (!isHost && !hasAppliedForInvite)) {
        setInviteResolvedLabels({});
        return undefined;
      }
      var cancelled = false;
      /** 시드: 메모리 캐시만(빠른 1프레임). 본 이름은 getUserByUid·Firestore users 전화 조회로 덮어씀 */
      var seed = {};
      inviteRows.forEach(function (r) {
        var nm = resolveOpenRidingInviteNameFromLocalUsers(r.matchedUid, r.invitePhone);
        if (nm) seed[r.phoneKey] = nm;
      });
      setInviteResolvedLabels(seed);

      function mergeInviteName(phoneKey, nm) {
        if (cancelled || !nm || !String(nm).trim()) return;
        var finalNm = String(nm).trim();
        setInviteResolvedLabels(function (prev) {
          var o = {};
          for (var ks in prev) o[ks] = prev[ks];
          o[phoneKey] = finalNm;
          return o;
        });
      }

      inviteRows.forEach(function (r) {
        if (cancelled) return;

        function tryUidFallback() {
          if (!r.matchedUid || typeof window === 'undefined' || typeof window.getUserByUid !== 'function') return;
          window
            .getUserByUid(String(r.matchedUid))
            .then(function (row) {
              if (cancelled) return;
              var nm = row
                ? String(row.name != null ? row.name : row.displayName != null ? row.displayName : '').trim()
                : '';
              if (nm) mergeInviteName(r.phoneKey, nm);
            })
            .catch(function () {});
        }

        /** 1) users.contact·phone 등 형식(하이픈 포함)으로 Firestore 조회 → name 우선 */
        if (firestore) {
          lookupOpenRidingUserNameByInvitePhone(firestore, r.invitePhone).then(function (nm) {
            if (cancelled) return;
            if (nm && String(nm).trim()) mergeInviteName(r.phoneKey, nm);
            else tryUidFallback();
          });
        } else {
          tryUidFallback();
        }
      });

      return function () {
        cancelled = true;
      };
    },
    [rideId, ride, firestore, inviteRows, role, isHost]
  );

  /**
   * 방장만: 프로필 조회로 채워진 inviteResolvedLabels(실명)을 rides.inviteDisplayByPhone에 병합 저장.
   * 초대받은 사용자는 users 컬렉션 쿼리가 불가하므로 문서의 inviteDisplayByPhone으로 동일 표기.
   */
  useEffect(
    function () {
      if (!isHost || !firestore || !rideId || !userId || !ride || !inviteRows.length) return undefined;
      var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
      if (typeof svc.mergeInviteDisplayByPhoneForHost !== 'function') return undefined;

      var normFn =
        typeof window !== 'undefined' &&
        window.openRidingService &&
        typeof window.openRidingService.normalizePhoneDigits === 'function'
          ? window.openRidingService.normalizePhoneDigits
          : function (x) {
              return String(x || '').replace(/\D/g, '');
            };
      var idp =
        ride.inviteDisplayByPhone && typeof ride.inviteDisplayByPhone === 'object' && !Array.isArray(ride.inviteDisplayByPhone)
          ? ride.inviteDisplayByPhone
          : {};

      var patch = {};
      var i;
      for (i = 0; i < inviteRows.length; i++) {
        var r = inviteRows[i];
        var nm = inviteResolvedLabels[r.phoneKey];
        if (!nm || isOpenRidingInviteWeakDisplayName(nm)) continue;
        var cur = openRidingResolveInviteDisplayByPhoneKey(idp, r.phoneKey, normFn);
        var composed = openRidingComposeInviteDisplayStoredValue(cur, nm);
        if (!composed || composed === cur) continue;
        patch[r.phoneKey] = composed;
      }
      if (Object.keys(patch).length === 0) return undefined;

      if (hostIdpSyncTmRef.current) clearTimeout(hostIdpSyncTmRef.current);
      hostIdpSyncTmRef.current = setTimeout(function () {
        hostIdpSyncTmRef.current = null;
        svc
          .mergeInviteDisplayByPhoneForHost(firestore, rideId, userId, patch)
          .then(function () {
            if (typeof reload === 'function') reload();
          })
          .catch(function () {});
      }, 900);

      return function () {
        if (hostIdpSyncTmRef.current) {
          clearTimeout(hostIdpSyncTmRef.current);
          hostIdpSyncTmRef.current = null;
        }
      };
    },
    [isHost, firestore, rideId, userId, ride, inviteRows, inviteResolvedLabels, reload]
  );

  function stopPendingRoleWait() {
    pendingRoleTargetRef.current = null;
    if (pendingRolePollRef.current) {
      clearInterval(pendingRolePollRef.current);
      pendingRolePollRef.current = null;
    }
    if (pendingRoleTimeoutRef.current) {
      clearTimeout(pendingRoleTimeoutRef.current);
      pendingRoleTimeoutRef.current = null;
    }
  }
  /** expectJoined: true = 참석 신청 후 role이 생기길 대기, false = 참석 취소 후 role이 사라지길 대기 */
  function beginPendingRoleWait(expectJoined) {
    stopPendingRoleWait();
    pendingRoleTargetRef.current = expectJoined;
    /* Supabase 라우팅 읽기는 최대 15초 폴링이라 자연 갱신만 기다리면 스피너가 오래 떠 있게
       된다 — 짧은 간격으로 직접 reload()를 재시도해 라벨이 바뀌는 즉시 스피너도 사라지게 한다. */
    pendingRolePollRef.current = setInterval(function () {
      if (typeof reload === 'function') reload();
    }, 900);
    pendingRoleTimeoutRef.current = setTimeout(function () {
      stopPendingRoleWait();
      setBusy(false);
    }, 12000);
  }
  useEffect(function () {
    if (pendingRoleTargetRef.current === null) return undefined;
    if (!!role === pendingRoleTargetRef.current) {
      stopPendingRoleWait();
      setBusy(false);
    }
    return undefined;
  }, [role]);
  useEffect(function () {
    return stopPendingRoleWait;
  }, []);

  async function confirmJoinWithContactShare(contactPublic) {
    setBusy(true);
    var joinedOk = false;
    try {
      var jres = await join({
        contactPublicToParticipants: !!contactPublic,
        joinPasswordAttempt: joinPasswordInput
      });
      if (jres && jres.status) {
        setJoinShareModalOpen(false);
        joinedOk = true;
      }
    } finally {
      if (joinedOk) beginPendingRoleWait(true);
      else setBusy(false);
    }
  }
  async function openJoinChargeConfirmModal() {
    if (clubSessionBlocked) {
      if (typeof window !== 'undefined' && typeof window.alert === 'function') window.alert('멤버십 클럽 회원만 그룹세션에 참석 신청할 수 있습니다.');
      return;
    }
    if (clubSessionFree) {
      setJoinChargeRemain(null);
      setJoinShareModalOpen(true);
      return;
    }
    var acc = null;
    try {
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function' && userId) {
        var row = await window.getUserByUid(String(userId).trim());
        var n = Number(row && row.acc_points != null ? row.acc_points : NaN);
        if (Number.isFinite(n)) acc = n;
      }
    } catch (_e) {}
    if (acc == null) {
      try {
        if (typeof window !== 'undefined' && window.currentUser) {
          var n2 = Number(window.currentUser.acc_points != null ? window.currentUser.acc_points : NaN);
          if (Number.isFinite(n2)) acc = n2;
        }
      } catch (_e2) {}
    }
    // 초기 활성화: -100SP 까지 외상 참석 허용(차감 후 -100 미만이면 불가)
    if (Number.isFinite(acc) && acc - 10 < -100 && !openRidingIsPointExemptViewer()) {
      if (typeof window !== 'undefined' && typeof window.alert === 'function') {
        window.alert('누적 포인트가 부족합니다. 참석 신청은 차감 후 -100SP까지 가능합니다.');
      }
      return;
    }
    setJoinChargeRemain(Number.isFinite(acc) ? Math.floor(acc - 10) : null);
    setJoinShareModalOpen(true);
  }
  async function onLeave() {
    setBusy(true);
    var leftOk = false;
    try {
      /* leave()는 실패해도 throw하지 않고 내부에서 actionError만 세팅한 뒤 undefined를
         반환한다 — 반환값으로 성공 여부를 판단해야 한다(예외 발생 여부로 판단하면 항상
         "성공"으로 오판해 실패 시에도 스피너가 role 변화를 기다리며 멈춰버린다). */
      var lres = await leave();
      if (lres) leftOk = true;
    } finally {
      if (leftOk) beginPendingRoleWait(false);
      else setBusy(false);
    }
  }
  async function openLeaveRefundConfirmModal() {
    var acc = null;
    try {
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function' && userId) {
        var row = await window.getUserByUid(String(userId).trim());
        var n = Number(row && row.acc_points != null ? row.acc_points : NaN);
        if (Number.isFinite(n)) acc = n;
      }
    } catch (_e) {}
    if (acc == null) {
      try {
        if (typeof window !== 'undefined' && window.currentUser) {
          var n2 = Number(window.currentUser.acc_points != null ? window.currentUser.acc_points : NaN);
          if (Number.isFinite(n2)) acc = n2;
        }
      } catch (_e2) {}
    }
    setLeaveRefundRemain(Number.isFinite(acc) ? Math.floor(acc + 10) : null); // 외상(-) 잔액도 그대로 표시
    setLeaveRefundModalOpen(true);
  }

  async function confirmBombRide() {
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    if (!firestore || !userId || typeof svc.cancelRideByHost !== 'function') return;
    setCancelBusy(true);
    try {
      var res = await svc.cancelRideByHost(firestore, rideId, userId);
      setBombOpen(false);
      if (res && res.deleted) {
        if (typeof onBack === 'function') onBack();
      } else if (typeof reload === 'function') {
        await reload();
      }
    } catch (err) {
      console.warn('[openRiding] cancelRideByHost', err);
      if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
        window.showToast('모임 취소에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      }
    } finally {
      setCancelBusy(false);
    }
  }

  async function confirmDeleteRide() {
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    if (!firestore || !userId || typeof svc.deleteRideByHost !== 'function') return;
    setDeleteBusy(true);
    try {
      await svc.deleteRideByHost(firestore, rideId, userId);
      setDeleteModalOpen(false);
      if (typeof onBack === 'function') onBack();
    } catch (err) {
      /* RIDE_NOT_FOUND: 이전 시도에서 Firestore 삭제 자체는 이미 성공했는데(예: Secondary
         반영 지연으로 화면에는 아직 남아 보여서) 사용자가 다시 삭제를 시도한 경우 — 이미 삭제된
         상태이므로 실패로 취급하지 않고 정상 종료(모달 닫고 뒤로가기)한다. 예전엔 여기서 그냥
         콘솔 경고만 찍고 아무 반응도 없어 "두 번째 예 버튼이 안 먹는다"처럼 보이던 버그(2026-08).
         이 경우는 정상 흐름이라 console.warn을 찍지 않는다(진짜 실패만 경고). */
      var msg = (err && err.message) || '';
      if (msg === 'RIDE_NOT_FOUND') {
        setDeleteModalOpen(false);
        if (typeof onBack === 'function') onBack();
      } else {
        console.warn('[openRiding] deleteRideByHost', err);
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast('모임 삭제에 실패했습니다. 잠시 후 다시 시도해 주세요.');
        }
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  async function prepareHostRefundPreviewAndOpen(kind) {
    var acc = null;
    try {
      if (typeof window !== 'undefined' && typeof window.getUserByUid === 'function' && userId) {
        var row = await window.getUserByUid(String(userId).trim());
        var n = Number(row && row.acc_points != null ? row.acc_points : NaN);
        if (Number.isFinite(n)) acc = n;
      }
    } catch (_e) {}
    if (acc == null) {
      try {
        if (typeof window !== 'undefined' && window.currentUser) {
          var n2 = Number(window.currentUser.acc_points != null ? window.currentUser.acc_points : NaN);
          if (Number.isFinite(n2)) acc = n2;
        }
      } catch (_e2) {}
    }
    setHostRefundRemain(Number.isFinite(acc) ? Math.floor(acc + 100) : null);
    if (kind === 'delete') setDeleteModalOpen(true);
    else setBombOpen(true);
  }

  if (loading) {
    return (
      <div className="open-riding-loading-wrap">
        <div className="open-riding-loading-spinner" />
        <p className="open-riding-loading-text">불러오는 중…</p>
      </div>
    );
  }
  if (!ride) {
    return (
      <div className="max-w-lg mx-auto py-8 px-4 text-center space-y-4">
        <p className="text-sm text-slate-600 leading-relaxed m-0">
          라이딩을 찾을 수 없거나 삭제되었습니다.
        </p>
        <div className="open-riding-bottom-actions flex justify-center">
          <button
            type="button"
            className="open-riding-action-btn inline-flex items-center justify-center rounded-xl bg-violet-600 text-white font-semibold text-sm px-6 py-2.5 shadow"
            onClick={function () {
              if (typeof onBack === 'function') onBack();
            }}
          >
            목록으로
          </button>
        </div>
      </div>
    );
  }

  var ts = ride.date != null ? openRidingCoerceRideDateToDate(ride.date) : null;
  var dateStr = ts ? ts.toLocaleDateString('ko-KR') : '';

  var moimCatApiDetail =
    typeof window !== 'undefined' && window.openRidingMoimCategory ? window.openRidingMoimCategory : {};
  var detailCategory =
    typeof moimCatApiDetail.normalizeMoimCategory === 'function'
      ? moimCatApiDetail.normalizeMoimCategory(ride.category)
      : String(ride.category || 'CYCLE').trim().toUpperCase() === 'RUN'
        ? 'RUN'
        : 'CYCLE';
  var isRunDetail = detailCategory === 'RUN';
  var detailMoimCopy = getOpenRidingMoimCopy(detailCategory);
  var runGearDetailItems =
    isRunDetail && packRulesNorm
      ? openRidingRunGearDetailItems(packRulesNorm.gear)
      : [];

  var isCancelled = String(ride.rideStatus || 'active') === 'cancelled';
  var hasApplied = role === 'participant' || (role && typeof role === 'object' && role.type === 'waitlist');
  /** 초대 명단·인원 수: 방장 또는 참석/대기 신청한 사용자만 열람 */
  var viewerCanSeeInviteFold = isHost || hasApplied;
  var showHostContactRow = !!(isHost || hasApplied);

  var isPrivateRide = !!ride.isPrivate;
  var invitedListArr = Array.isArray(ride.invitedList) ? ride.invitedList : [];
  var myPhoneForInvite = String(getOpenRidingProfileDefaults().contactInfo || '').trim();
  var _svcInv = typeof window !== 'undefined' ? window.openRidingService || {} : {};
  var phoneInvited = !!(
    typeof _svcInv.isUserPhoneInvitedToRide === 'function' && _svcInv.isUserPhoneInvitedToRide(myPhoneForInvite, invitedListArr)
  );
  /** (+) 펼침: 방장 또는 (전화 초대 대상이면서 참석·대기 신청 완료) */
  var inviteListToggleEnabled = isHost || (!!userId && phoneInvited && hasApplied);
  var pwdStored = String(ride.rideJoinPassword != null ? ride.rideJoinPassword : '')
    .replace(/\D/g, '')
    .slice(0, 4);
  var joinPwdNorm = String(joinPasswordInput || '')
    .replace(/\D/g, '')
    .slice(0, 4);
  var passwordGateOk = pwdStored.length === 4 && joinPwdNorm === pwdStored;
  var joinInviteOk = !isPrivateRide || isHost || phoneInvited || passwordGateOk;
  var showJoinPasswordField = isPrivateRide && !isHost && !phoneInvited && !role;

  var roleLabel = !role ? '미신청' : role === 'participant' ? '참석 확정' : '대기 ' + role.position + '번';

  var pd =
    ride.participantDisplay && typeof ride.participantDisplay === 'object' && !Array.isArray(ride.participantDisplay)
      ? ride.participantDisplay
      : {};
  var pc =
    ride.participantContact && typeof ride.participantContact === 'object' && !Array.isArray(ride.participantContact)
      ? ride.participantContact
      : {};
  var pcp =
    ride.participantContactPublic && typeof ride.participantContactPublic === 'object' && !Array.isArray(ride.participantContactPublic)
      ? ride.participantContactPublic
      : {};
  var parts = Array.isArray(ride.participants) ? ride.participants : [];
  var waits = Array.isArray(ride.waitlist) ? ride.waitlist : [];
  var maskContacts = shouldMaskOpenRidingContacts(ride);
  var joinApplyClosedBySchedule = openRidingIsJoinClosedByScheduleUi(ride);
  /** Non-participant host review: from ride day (Seoul, today inclusive), not cancelled. */
  var hostPublicReviewWindow = !isCancelled && isOpenRidingRideDayOnOrBeforeTodaySeoul(ride);
  var rideYmdHint = getRideDateSeoulYmd(ride);
  /** Garmin LiveTrack LIVE 아이콘 표시일 — 라이딩 당일(서울) */
  var liveTrackRideDay = !!rideYmdHint && rideYmdHint === getTodaySeoulYmd();
  /** 그룹세션 START 버튼(Live Training Room 바로 입장) 활성화 조건 —
   * 참석 확정 + 훈련 당일. 단, 사이트 관리자(grade=1)는 일자·참석 여부와 무관하게 상시 활성(2026-09 요청).
   * 연결된 Live Training Room이 없으면 누구에게나 비활성. */
  var isConfirmedParticipant = !!(userId && parts.some(function (p) { return String(p) === String(userId); }));
  var isGroupSessionAdminGrade1 = openRidingGroupsIsAdminGrade();
  var isPersonalSession = !!ride.isPersonalSession;
  var isPersonalSessionStart = isPersonalSession && isConfirmedParticipant;
  var isGroupSessionLiveClickable =
    isPersonalSessionStart ||
    !!(
      !isPersonalSession &&
      ride.isGroupSession &&
      groupSessionLiveRoomCode &&
      (isGroupSessionAdminGrade1 ||
        (isConfirmedParticipant && rideYmdHint && rideYmdHint === getTodaySeoulYmd()))
    );
  var guestHostSummaryOnRide =
    role !== 'participant' &&
    !!rideYmdHint &&
    openRidingHostPublicReviewWrittenUi(ride, ride.hostPublicReviewSummary);
  /** 서울 기준 일정일이 지난 뒤에는 방장도 수정/취소/삭제 불가 — grade=1 관리자는 예외 */
  var _loginGr =
    typeof window !== 'undefined' && typeof window.getLoginUserGrade === 'function' ? window.getLoginUserGrade() : null;
  var _isAdmin1 =
    typeof window !== 'undefined' && typeof window.isStelvioAdminGrade === 'function'
      ? window.isStelvioAdminGrade(_loginGr)
      : false;
  var hostToolbarPastLocked = isOpenRidingPastBySeoulDate(ride) && !_isAdmin1;

  function participantRowName(uid, fallbackLabel) {
    var n = pd[String(uid)];
    if (n && String(n).trim()) return String(n).trim();
    return fallbackLabel;
  }

  function participantListPhoneSuffix(uid) {
    var ph = pc[String(uid)];
    if (!ph || !String(ph).trim()) return null;
    var rawStr = String(ph).trim();
    var uk = String(uid);
    var shareToPeers = !Object.prototype.hasOwnProperty.call(pcp, uk) || pcp[uk] === true;
    var attendeeViewer = isHost || hasApplied;
    var isConfirmedParticipant = parts.some(function (id) {
      return String(id) === uk;
    });
    /** 일정 지난 뒤 정원·참석자 목록에서는 전화번호 자체를 표시하지 않음 */
    if (maskContacts) return null;
    /** 참가자가 연락처를 비공개로 설정했다면 방장·본인 포함 그 누구에게도 표시하지 않는다(2026-08) —
        예전에는 방장이거나 확정 참가자끼리는 이 설정과 무관하게 항상 전체 번호가 보이던 예외가 있어
        "비공개"를 선택해도 실제로는 공개되던 버그였다. */
    if (!shareToPeers) return null;
    if (!attendeeViewer) return ' (' + maskPhoneLastFourDisplay(rawStr) + ')';
    /** 방장·참석(대기) 신청자는 공개로 설정한 확정자 연락처 전체를 볼 수 있다 */
    if (isHost || (hasApplied && isConfirmedParticipant)) return ' (' + rawStr + ')';
    return ' (' + maskPhoneLastFourDisplay(rawStr) + ')';
  }

  var detailMuted = isCancelled ? ' open-riding-detail-muted' : '';

  function statRow(label, valueNode) {
    return (
      <div className="open-riding-detail-stat-row">
        <span className="open-riding-detail-stat-label">{label}</span>
        <div className="open-riding-detail-stat-value min-w-0">{valueNode}</div>
      </div>
    );
  }

  /* 상세 본문 루트 z-0, 방장 수정/폭파/삭제는 하단 글래스 네비(OpenRidingDetailGlassNav) */
  return (
    <>
    <div
      className={
        'open-riding-detail-content-root max-w-lg mx-auto w-full relative z-0 ' +
        (isHost && !isCancelled ? 'open-riding-detail-content-root--host' : 'open-riding-detail-content-root--guest')
      }
    >
      {isCancelled ? (
        <p className="text-sm font-medium text-red-500 px-1 rounded-lg bg-red-50 border border-red-100 py-2 px-2 m-0">
          이 모임은 방장에 의해 취소되었습니다. 참가자 개별 안내(알림톡 등)는 추후 연동 예정입니다.
        </p>
      ) : null}

      <div className={'open-riding-detail-stat-panel rounded-xl overflow-hidden' + detailMuted}>
        {isRunDetail ? (
          <div className="px-3 pt-2.5 pb-0 border-b border-slate-100/90">
            <span className="inline-flex items-center rounded-lg border border-emerald-200/90 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 tracking-tight">
              {detailMoimCopy.screenTitle || '러닝 크루'}
            </span>
            <span className="ml-1.5 inline-flex items-center rounded-md border border-emerald-300/80 bg-white px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 tabular-nums tracking-wide">
              RUN
            </span>
          </div>
        ) : null}
        {statRow(
          ride.isGroupSession ? '세션명' : '모임명',
          <span className={'font-bold text-slate-900 block min-w-0 break-words text-sm leading-[1.25rem] text-left ' + (isCancelled ? 'open-riding-detail-title-cancelled' : '')}>
            {ride.title}
          </span>
        )}
        {statRow('일시', (
          <span>
            {dateStr} {ride.departureTime != null ? ride.departureTime : ''}
          </span>
        ))}
        {ride.isGroupSession ? (
          statRow(
            '워크아웃명',
            groupSessionWorkoutLoading ? '불러오는 중…' : (groupSessionWorkout && groupSessionWorkout.title) || '-'
          )
        ) : (
        <>
        {statRow('출발 지역', formatOpenRidingDepartureRegionDisplay(ride))}
        <div className="open-riding-detail-stat-row open-riding-detail-stat-row--weather">
          <span className="open-riding-detail-stat-label">날씨 정보</span>
          <OpenRidingDepartureWeatherPanel region={ride.region} meetupDate={ts} />
        </div>
        {statRow(
          '레벨',
          isRunDetail ? (
            <div className="min-w-0 w-full space-y-1.5 text-right">
              <div>{formatOpenRidingRunLevelDetailValue(ride.level)}</div>
              {userId && levelAnalysisLoading ? (
                <div
                  className="mt-1 flex w-full max-w-[17rem] flex-col items-end gap-1.5 self-end text-left"
                  role="status"
                  aria-live="polite"
                  aria-label="레벨 분석 중"
                >
                  <span
                    className="inline-block h-4 w-4 shrink-0 rounded-full border-2 border-emerald-200 border-t-emerald-600 animate-spin motion-reduce:animate-none"
                    aria-hidden
                  />
                  <span className="text-[11px] font-medium text-emerald-800">레벨 분석 중 ...</span>
                </div>
              ) : levelParticipation ||
                (detailLevelPeakHint &&
                  detailLevelPeakHint.peak10kPaceDisplay) ? (
                <div
                  className={
                    'open-riding-level-participation-hint' +
                    (levelParticipation
                      ? ' open-riding-level-participation-hint--' + levelParticipation.tier
                      : '')
                  }
                >
                  {levelParticipation ? (
                    <span
                      className="open-riding-level-participation-label"
                      title={levelParticipation.comment || ''}
                    >
                      {levelParticipation.label}
                    </span>
                  ) : null}
                  {detailLevelPeakHint && detailLevelPeakHint.peak10kPaceDisplay ? (
                    <div className="open-riding-create-level-peak-hint mt-1 w-full max-w-[17rem] ml-auto rounded-lg border border-emerald-200/70 bg-emerald-50/55 px-2.5 py-2 space-y-1.5 text-[11px] sm:text-xs text-emerald-900 leading-snug text-right">
                      <p className="m-0 font-semibold">
                        {(detailLevelPeakHint.paceLabel || '나의 10k 피크 페이스 (최근 90일)') + ' : '}
                        <span className="tabular-nums font-bold text-emerald-950">
                          {detailLevelPeakHint.peak10kPaceDisplay}
                        </span>
                      </p>
                      {detailLevelPeakHint.myTierLabel ? (
                        <p className="m-0 text-emerald-900">
                          나의 레벨 :{' '}
                          <strong className="text-emerald-950">{detailLevelPeakHint.myTierLabel}</strong>
                        </p>
                      ) : null}
                      {detailLevelPeakHint.referenceNote ? (
                        <p className="m-0 text-[10px] text-emerald-800/90">
                          {detailLevelPeakHint.referenceNote}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : userId ? (
                <p className="m-0 text-[11px] text-slate-500 leading-snug text-right">
                  최근 90일 10k·7k·5k 페이스 기록이 있으면 피크/역치(TP) 페이스와 참석 가능 여부가 표시됩니다.
                </p>
              ) : null}
            </div>
          ) : (
          <div className="min-w-0 w-full space-y-1.5 text-right">
            <div>{formatOpenRidingLevelDetailValue(ride.level)}</div>
            {userId && levelAnalysisLoading ? (
              <div
                className="mt-1 flex w-full max-w-[17rem] flex-col items-end gap-1.5 self-end text-left"
                role="status"
                aria-live="polite"
                aria-label="레벨 분석 중"
              >
                <span
                  className="inline-block h-4 w-4 shrink-0 rounded-full border-2 border-emerald-200 border-t-emerald-600 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
                <span className="text-[11px] font-medium text-emerald-800">레벨 분석 중 ...</span>
              </div>
            ) : levelParticipation ||
              (detailLevelPeakHint &&
                detailLevelPeakHint.refSoloKmh != null &&
                Number(detailLevelPeakHint.refSoloKmh) > 0) ? (
              <div
                className={
                  'open-riding-level-participation-hint' +
                  (levelParticipation
                    ? ' open-riding-level-participation-hint--' + levelParticipation.tier
                    : '')
                }
              >
                {levelParticipation ? (
                  <span
                    className="open-riding-level-participation-label"
                    title={levelParticipation.comment || ''}
                  >
                    {levelParticipation.label}
                  </span>
                ) : null}
                {detailLevelPeakHint &&
                detailLevelPeakHint.refSoloKmh != null &&
                Number(detailLevelPeakHint.refSoloKmh) > 0 ? (
                  <div className="open-riding-create-level-peak-hint mt-1 w-full max-w-[17rem] ml-auto rounded-lg border border-emerald-200/70 bg-emerald-50/55 px-2.5 py-2 space-y-1.5 text-[11px] sm:text-xs text-emerald-900 leading-snug text-right">
                    <p className="m-0 font-semibold">
                      나의 평지 항속 능력 :{' '}
                      <span className="tabular-nums font-bold text-emerald-950">
                        {detailLevelPeakHint.refSoloKmh} km/h
                      </span>
                    </p>
                    {detailLevelPeakHint.myTierLabel ? (
                      <p className="m-0 text-emerald-900">
                        나의 레벨 :{' '}
                        <strong className="text-emerald-950">{detailLevelPeakHint.myTierLabel}</strong>
                      </p>
                    ) : null}
                    {detailLevelPeakHint.usedFtpFallback ? (
                      <p className="m-0 text-[10px] text-emerald-800/90">
                        참조: 최근 90일 60분 피크 없음 · FTP 평지 평속 × 93%
                      </p>
                    ) : detailLevelPeakHint.usedPeak ? (
                      <p className="m-0 text-[10px] text-emerald-800/90">
                        참조: 최근 90일 60분 최고 평균 파워·체중 (현실 지표)
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : userId && detailLevelPeakHint && detailLevelPeakHint.profileOk === false ? (
              <p className="m-0 text-[11px] text-slate-500 leading-snug text-right">
                프로필에 FTP·체중을 저장하면 평지 개인 평속·레벨 안내와 참석 가능 여부가 표시됩니다.
              </p>
            ) : null}
          </div>
          )
        )}
        {statRow(
          '거리',
          ride.distance != null && String(ride.distance).trim() !== ''
            ? (function () {
                var n = Number(ride.distance);
                return isNaN(n) ? '-' : String(Math.round(n)) + 'km';
              })()
            : '-'
        )}
        </>
        )}
        {ride.isGroupSession ? (
          <div
            className={
              'w-full border-t border-slate-100/90 border-b border-slate-300/90 px-3 py-3 space-y-2 bg-violet-50/25' +
              detailMuted
            }
          >
            {groupSessionWorkoutLoading ? (
              <p className="text-sm text-slate-500 text-center py-4 m-0">워크아웃 불러오는 중…</p>
            ) : groupSessionWorkout ? (
              <>
                <div className="schedule-detail-graph-with-start">
                  <button
                    type="button"
                    className="btn btn-schedule-start btn-schedule-start-on-graph"
                    disabled={!isGroupSessionLiveClickable}
                    title={
                      isPersonalSessionStart
                        ? '개인훈련 화면으로 이동'
                        : isPersonalSession
                        ? '참석 확정자만 시작할 수 있습니다'
                        : isGroupSessionLiveClickable
                        ? 'Live Training Room 입장'
                        : !groupSessionLiveRoomCode
                          ? '연결된 Live Training Room이 없습니다'
                          : '훈련 당일 참석자만 입장할 수 있습니다'
                    }
                    onClick={function () {
                      if (!isGroupSessionLiveClickable) return;
                      if (isPersonalSessionStart) { openRidingStartPersonalSession(groupSessionWorkout); return; }
                      if (typeof window !== 'undefined' && typeof window.enterTrainingRoomSessionById === 'function') {
                        window.enterTrainingRoomSessionById(groupSessionLiveRoomCode);
                      }
                    }}
                  >
                    <img src="assets/img/start.png" alt="훈련 시작" />
                  </button>
                  <div className="workout-card__graph" ref={groupSessionGraphRef} />
                </div>
                <div className="workout-card__footer">
                  <span className="workout-card__meta">
                    <span className="workout-card__meta-icon">⏱</span>{' '}
                    {Math.round((Number(groupSessionWorkout.total_seconds) || 0) / 60) || 0}분
                  </span>
                  <span className="workout-card__meta">
                    <img src="assets/img/tss.png" alt="TSS" className="workout-card__meta-icon-img" /> TSS{' '}
                    {typeof window !== 'undefined' && typeof window.estimateWorkoutTSS === 'function'
                      ? window.estimateWorkoutTSS(groupSessionWorkout)
                      : 0}
                  </span>
                  {typeof window !== 'undefined' && typeof window.getWorkoutCategoryId === 'function' && window.getWorkoutCategoryId(groupSessionWorkout) ? (
                    <span className="workout-card__category">{window.getWorkoutCategoryId(groupSessionWorkout)}</span>
                  ) : null}
                </div>
                <OpenRidingWorkoutFlowSummary workout={groupSessionWorkout} />
              </>
            ) : (
              <p className="m-0">등록된 워크아웃 정보를 불러올 수 없습니다.</p>
            )}
          </div>
        ) : (
        <div
          className={
            'w-full border-t border-slate-100/90 border-b border-slate-300/90 px-3 py-3 space-y-3 bg-violet-50/25' +
            detailMuted
          }
        >
          {ride.course ? <p className="text-sm text-slate-800 whitespace-pre-wrap m-0">{ride.course}</p> : null}
          <OpenRidingGpxCoursePanel gpxUrl={ride.gpxUrl != null ? String(ride.gpxUrl) : ''} file={null} storage={storage} showEmptyMessage={true}
            overlayTopRight={ride.gpxUrl && !isCancelled && isConfirmedParticipant && typeof window !== 'undefined' ? (
            <button
              type="button"
              className={'stl-livebtn' + (liveTrackRideDay ? '' : ' is-off')}
              onClick={function () {
                if (!liveTrackRideDay) { window.alert('STELVIO Live는 모임 당일에만 열려요.'); return; }
                var nm = {};
                parts.forEach(function (u) { nm[String(u)] = participantRowName(u, '참가자'); });
                window.StelvioLive && window.StelvioLive.open({
                  rideId: rideId, ymd: rideYmdHint, title: ride.title || '', gpxUrl: String(ride.gpxUrl),
                  participants: parts.map(String), names: nm, myName: userId ? participantRowName(userId, '나') : ''
                });
              }}
            >
              <i aria-hidden />STELVIO Live
            </button>
          ) : null} />
          {ride.gpxUrl ? (
            <a
              className={
                'inline-flex items-center gap-1 text-violet-600 text-sm font-semibold hover:underline' +
                (isCancelled ? ' opacity-50 pointer-events-none' : '')
              }
              href={ride.gpxUrl}
              target="_blank"
              rel="noreferrer"
              download
            >
              GPX 파일 다운로드
            </a>
          ) : null}
          {/* 2026-10-19: 이 코스로 아웃도어 라이딩(GPS 속도·거리 + 코스 실시간 안내) — 라이딩(CYCLE) 모임 코스만 */}
          {ride.gpxUrl && !isRunDetail && !isCancelled && typeof window !== 'undefined' && typeof window.openOutdoorRide === 'function' ? (
            <button
              type="button"
              className="mt-2 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold px-4 py-2.5 shadow-sm"
              onClick={function () {
                window.openOutdoorRide({ gpxUrl: String(ride.gpxUrl), title: ride.title || '', rideId: rideId });
              }}
            >
              <span aria-hidden>🚴</span> 이 코스로 아웃도어 라이딩
            </button>
          ) : null}
        </div>
        )}
        <div className="open-riding-detail-participant-fold open-riding-detail-invite-fold--block w-full min-w-0">
          <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2 px-3 py-2">
            <span className="open-riding-detail-stat-label shrink-0 pt-0.5">
              <button
                type="button"
                className="m-0 p-0 bg-transparent border-0 cursor-pointer text-left text-sm font-semibold leading-[1.25rem] text-[#6d28d9] hover:text-[#5b21b6] focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 rounded"
                onClick={function () {
                  setParticipantListExpanded(function (v) {
                    return !v;
                  });
                }}
                aria-expanded={participantListExpanded}
                id="open-riding-participant-toggle"
              >
                참석자{' '}
                <span className="tabular-nums font-semibold text-inherit" aria-hidden>
                  {participantListExpanded ? '(−)' : '(+)'}
                </span>
              </button>
            </span>
            <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right gap-0.5">
              <span className="tabular-nums text-sm leading-[1.25rem]">
                {parts.length} / {ride.maxParticipants != null ? ride.maxParticipants : '-'}
              </span>
            </div>
          </div>
          {participantListExpanded ? (
            <div
              className="open-riding-detail-participant-list-expanded m-0 w-full min-w-0 border-t border-slate-100/90 px-3 py-3 space-y-3 text-left"
              role="region"
              aria-labelledby="open-riding-participant-toggle"
            >
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">
                  참석 확정 ({parts.length}명)
                  {attVerRan ? (
                    <span className="ml-1.5 text-[10px] font-normal text-slate-400">· Strava 참석 검증 완료</span>
                  ) : null}
                </p>
                {parts.length === 0 ? (
                  <p className="text-xs text-slate-400">아직 없습니다.</p>
                ) : (
                  <ol className="list-none text-sm text-slate-700 space-y-1.5 pl-0">
                    {parts.map(function (uid, idx) {
                      var suf = participantListPhoneSuffix(uid);
                      /* ride.attendanceResults 맵에서 직접 읽기 (별도 쿼리 불필요) */
                      var attResultsMap = attVerRan && ride.attendanceResults && typeof ride.attendanceResults === 'object'
                        ? ride.attendanceResults : null;
                      var attStatus = attResultsMap ? (attResultsMap[String(uid)] || null) : null;
                      /* attVerRan이고 맵은 있는데 이 uid 결과가 없으면 → SKIPPED */
                      var attSkipped = attVerRan && attResultsMap !== null && attStatus === null;
                      /* 다른 참석자의 LIVE 아이콘은 라이딩 당일(서울)에만 — 본인은 언제든 등록·변경 */
                      var ltSaved = liveTrackLinks[String(uid)] || null;
                      var ltLink = liveTrackRideDay && openRidingLiveTrackFreshForRide(ltSaved, rideYmdHint) ? ltSaved : null;
                      /* 일반 세션 링크가 지난 활동 것이면 당일 본인에게 "오늘 링크 등록" 강조 */
                      var ltNeedsToday = !!(liveTrackRideDay && ltSaved && !ltLink);
                      /* LiveTrack 이 시작돼 바로 볼 수 있는 상태: 당일 LIVE 표시 조건 충족, 또는 최근 12시간 내 받은 세션 링크 */
                      var ltLiveNow = !!(
                        ltLink ||
                        (ltSaved && openRidingLiveTrackIsSessionUrl(ltSaved.url) && Date.now() - Number(ltSaved.updatedAtMs || 0) <= 12 * 3600 * 1000)
                      );
                      var ltMine = !!(userId && String(uid) === String(userId));
                      return (
                        <li key={String(uid) + '-p'} className="flex items-center gap-1 flex-wrap">
                          <span className="font-semibold text-violet-700">{idx + 1}번</span>{' '}
                          <span>{participantRowName(uid, '참가자')}</span>
                          {suf ? <span className="text-slate-600">{suf}</span> : null}
                          {attStatus === 'ATTENDED' ? (
                            <span
                              className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0 text-[10px] font-medium text-emerald-700 leading-4"
                              title="Strava 활동으로 참석이 확인되었습니다"
                            >
                              ✅ 참석
                            </span>
                          ) : attStatus === 'MISSED' ? (
                            <span
                              className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-red-50 border border-red-200 px-1.5 py-0 text-[10px] font-medium text-red-600 leading-4"
                              title="Strava 활동으로 참석이 확인되지 않았습니다"
                            >
                              ❌ 미참석
                            </span>
                          ) : attSkipped ? (
                            <span
                              className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-slate-50 border border-slate-200 px-1.5 py-0 text-[10px] font-medium text-slate-400 leading-4"
                              title="Strava 연동 없음 또는 토큰 만료로 확인 불가"
                            >
                              ❓ 미확인
                            </span>
                          ) : null}
                          {ltMine && !isCancelled ? (
                            <span className="ml-1">
                              <OpenRidingLivePosSwitch rideId={rideId} ymd={rideYmdHint} name={participantRowName(uid, '나')} />
                            </span>
                          ) : null}
                          {ltLink || (ltMine && !isCancelled) || (!ltMine && ltSaved) ? (
                            <span className="ml-auto inline-flex items-center gap-1 shrink-0">
                              {!ltMine && ltSaved ? (
                                ltLink ? (
                                  /* 라이딩 당일·LiveTrack 시작됨: 녹색 — 눌러서 실시간 위치 보기 */
                                  <button
                                    type="button"
                                    className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 leading-4 hover:bg-emerald-200"
                                    title="Garmin LiveTrack 실시간 위치 보기"
                                    aria-label={participantRowName(uid, '참가자') + ' LiveTrack 보기'}
                                    onClick={function () {
                                      openRidingOpenLiveTrackUrl(ltLink.url);
                                    }}
                                  >
                                    <span className="relative inline-flex h-1.5 w-1.5">
                                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                    </span>
                                    LiveTrack 연결
                                  </button>
                                ) : (
                                  /* LiveTrack 등록자이나 라이딩 당일이 아니거나 아직 시작 전: 회색 표시만 */
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-400 leading-4"
                                    title="라이딩 당일 LiveTrack이 시작되면 실시간 위치를 볼 수 있습니다"
                                  >
                                    <span className="inline-flex h-1.5 w-1.5 rounded-full bg-slate-400" />
                                    LiveTrack
                                  </span>
                                )
                              ) : null}
                              {ltMine && ltLink ? (
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700 leading-4 hover:bg-sky-100"
                                  title="Garmin LiveTrack 실시간 위치 보기"
                                  aria-label={participantRowName(uid, '참가자') + ' LiveTrack 보기'}
                                  onClick={function () {
                                    openRidingOpenLiveTrackUrl(ltLink.url);
                                  }}
                                >
                                  <span className="relative inline-flex h-1.5 w-1.5">
                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
                                  </span>
                                  <OpenRidingLiveTrackIcon size={13} />
                                  LIVE
                                </button>
                              ) : null}
                              {ltMine && !isCancelled ? (
                                <button
                                  type="button"
                                  className={
                                    ltLiveNow
                                      ? 'inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 leading-4'
                                      : ltNeedsToday
                                      ? 'inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700 leading-4'
                                      : ltLink
                                        ? 'inline-flex items-center rounded-full border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 leading-4'
                                        : 'inline-flex items-center gap-1 rounded-full border border-dashed border-sky-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-sky-700 leading-4'
                                  }
                                  title={ltLink ? '내 LiveTrack 링크 변경·삭제' : '내 Garmin LiveTrack 링크 등록'}
                                  onClick={function () {
                                    setLiveTrackModalOpen(true);
                                  }}
                                >
                                  {ltNeedsToday ? <><OpenRidingLiveTrackIcon size={13} />오늘 링크 등록</> : <><OpenRidingLiveTrackIcon size={13} />LiveTrack 연결</>}
                                </button>
                              ) : null}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
              {liveTrackModalOpen && userId ? (
                <OpenRidingLiveTrackModal
                  firestore={firestore}
                  rideId={String(rideId)}
                  userId={String(userId)}
                  initialUrl={(liveTrackLinks[String(userId)] && liveTrackLinks[String(userId)].url) || ''}
                  onClose={function () {
                    setLiveTrackModalOpen(false);
                  }}
                  onDone={function (url) {
                    setLiveTrackModalOpen(false);
                    setLiveTrackLinks(function (prev) {
                      var next = Object.assign({}, prev);
                      if (url) next[String(userId)] = { url: url, updatedAtMs: Date.now() };
                      else delete next[String(userId)];
                      return next;
                    });
                  }}
                />
              ) : null}
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1">대기 ({waits.length}명)</p>
                {waits.length === 0 ? (
                  <p className="text-xs text-slate-400">없습니다.</p>
                ) : (
                  <ol className="list-none text-sm text-slate-700 space-y-1.5 pl-0">
                    {waits.map(function (uid, idx) {
                      var suf = participantListPhoneSuffix(uid);
                      return (
                        <li key={String(uid) + '-w'}>
                          <span className="font-semibold text-amber-700">{idx + 1}번</span>{' '}
                          <span>{participantRowName(uid, '대기')}</span>
                          {suf ? <span className="text-slate-600">{suf}</span> : null}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          ) : null}
        </div>
        {/* 그룹세션: 참석자(+) 바로 아래에 라이딩 모임과 같은 정산하기(+) (2026-10-18). 일반 모임은 '내 상태' 아래 기존 위치 */}
        {ride.isGroupSession ? (
          <OpenRidingSettlementFold
            ride={ride}
            rideId={rideId}
            firestore={firestore}
            userId={userId}
            isHost={isHost}
            reload={reload}
          />
        ) : null}
        {ride.isGroupSession ? null : (
        <>
        {viewerCanSeeInviteFold && (isHost || inviteRows.length > 0) ? (
          <div className="open-riding-detail-invite-fold open-riding-detail-invite-fold--block w-full min-w-0">
            <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2">
              <span className="open-riding-detail-stat-label shrink-0 pt-0.5">
                <button
                  type="button"
                  disabled={!inviteListToggleEnabled}
                  title={
                    !inviteListToggleEnabled && !isHost
                      ? '초대받은 뒤 참석(또는 대기) 신청을 완료한 경우에만 펼칠 수 있습니다.'
                      : undefined
                  }
                  className={
                    'm-0 p-0 bg-transparent border-0 text-left text-sm font-semibold leading-[1.25rem] rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ' +
                    (inviteListToggleEnabled
                      ? 'cursor-pointer text-[#6d28d9] hover:text-[#5b21b6]'
                      : 'cursor-not-allowed text-slate-400 opacity-70')
                  }
                  onClick={function () {
                    if (!inviteListToggleEnabled) return;
                    setInviteListExpanded(function (v) {
                      return !v;
                    });
                  }}
                  aria-expanded={inviteListExpanded}
                  id="open-riding-invite-toggle"
                >
                  초대 명단{' '}
                  <span className="tabular-nums font-semibold text-inherit" aria-hidden>
                    {inviteListExpanded ? '(−)' : '(+)'}
                  </span>
                </button>
              </span>
              <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right gap-0.5">
                <span className="tabular-nums text-sm leading-[1.25rem]">{inviteAttendedCount} / {inviteTotalCount}</span>
                <span className="text-xs text-slate-500 leading-tight font-medium">참석 / 초대</span>
              </div>
            </div>
            {inviteListExpanded ? (
              <ul
                id="open-riding-detail-invite-listbox"
                role="region"
                aria-labelledby="open-riding-invite-toggle"
                className="open-riding-detail-invite-list open-riding-detail-invite-list--in-fold m-0 w-full min-w-0 list-none space-y-2 border-t border-slate-100/90"
              >
                {inviteRows.map(function (r) {
                  var named = getOpenRidingInviteRowDisplayName(
                    r,
                    ride,
                    inviteResolvedLabels,
                    maskContacts,
                    myPhoneForInvite,
                    userId
                  );
                  var st =
                    r.inviteStatus === 'attended'
                      ? '참석'
                      : r.inviteStatus === 'wait'
                        ? '대기'
                        : '미응답';
                  var stCls =
                    r.inviteStatus === 'attended'
                      ? 'text-emerald-700'
                      : r.inviteStatus === 'wait'
                        ? 'text-amber-700'
                        : 'text-slate-500';
                  return (
                    <li key={r.phoneKey} className="break-words">
                      <span className="open-riding-detail-invite-name">{named}</span>
                      <span className={'open-riding-detail-invite-status ml-1 ' + stCls}>({st})</span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : userId && invitedListArr.length > 0 ? (
          <div className="open-riding-detail-invite-fold open-riding-detail-invite-fold--teaser w-full min-w-0">
            <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2">
              <span className="open-riding-detail-stat-label shrink-0 pt-0.5 text-sm font-semibold text-slate-700">초대 명단</span>
              <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right">
                <span className="text-sm text-slate-500 leading-snug">참가 신청 후 확인 가능</span>
              </div>
            </div>
          </div>
        ) : null}
        {ride && packRulesNorm ? (
          <div className="open-riding-detail-pack-rules-fold open-riding-detail-invite-fold--block w-full min-w-0">
            <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2">
              <span className="open-riding-detail-stat-label shrink-0 pt-0.5">
                <button
                  type="button"
                  className="m-0 p-0 bg-transparent border-0 cursor-pointer text-left text-sm font-semibold leading-[1.25rem] text-[#6d28d9] hover:text-[#5b21b6] focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 rounded"
                  onClick={function () {
                    setOperationRulesExpanded(function (v) {
                      return !v;
                    });
                  }}
                  aria-expanded={operationRulesExpanded}
                  id="open-riding-pack-rules-toggle"
                >
                  운영방식{' '}
                  <span className="tabular-nums font-semibold text-inherit" aria-hidden>
                    {operationRulesExpanded ? '(−)' : '(+)'}
                  </span>
                </button>
              </span>
              <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right gap-0.5">
                <span className="text-xs text-slate-500 leading-tight font-medium">
                  {isRunDetail ? '그룹 러닝 룰' : '팩 라이딩 룰'}
                </span>
              </div>
            </div>
            {operationRulesExpanded && packRulesDisp ? (
              <div
                className="open-riding-pack-rules-expanded m-0 w-full min-w-0 border-t border-slate-100/90 pt-3 text-left"
                role="region"
                aria-labelledby="open-riding-pack-rules-toggle"
              >
                <div className="rounded-2xl border border-violet-200/50 bg-gradient-to-b from-white via-violet-50/[0.35] to-slate-50/50 shadow-[0_2px_12px_-2px_rgba(109,40,217,0.08)] ring-1 ring-violet-100/30 overflow-hidden">
                  <div className="divide-y divide-slate-100/90">
                    {packRulesDisp.rot ? (
                      <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                        <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                          {isRunDetail ? '그룹 러닝 방식' : '로테이션 방식'}
                        </p>
                        <div className="ml-1 border-l-[3px] border-violet-400/85 pl-3.5 pr-1">
                          <p className="text-sm text-slate-800 m-0 leading-relaxed font-medium">{packRulesDisp.rot}</p>
                        </div>
                      </div>
                    ) : null}
                    {packRulesDisp.nodrop ? (
                      <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                        <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                          {isRunDetail ? '노드랍 팩런 여부' : '노드랍 팩라이딩'}
                        </p>
                        <div className="ml-1 border-l-[3px] border-violet-400/85 pl-3.5 pr-1">
                          <p className="text-sm text-slate-800 m-0 leading-relaxed font-medium">{packRulesDisp.nodrop}</p>
                        </div>
                      </div>
                    ) : null}
                    {isRunDetail && !packRulesDisp.openSectionText ? null : (
                    <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                      <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                        오픈(Open) 구간
                      </p>
                      <div className="ml-1 border-l-[3px] border-slate-300/90 pl-3.5 pr-1 min-h-[1.25rem]">
                        {packRulesDisp.openSectionText ? (
                          <p className="text-sm text-slate-700 m-0 leading-relaxed whitespace-pre-wrap">{packRulesDisp.openSectionText}</p>
                        ) : (
                          <p className="text-xs text-slate-400 m-0 italic">{isRunDetail ? '선택 안 함' : '입력 없음'}</p>
                        )}
                      </div>
                    </div>
                    )}
                    {isRunDetail && !packRulesDisp.supplySectionText ? null : (
                    <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                      <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                        보급 구간
                      </p>
                      <div className="ml-1 border-l-[3px] border-slate-300/90 pl-3.5 pr-1 min-h-[1.25rem]">
                        {packRulesDisp.supplySectionText ? (
                          <p className="text-sm text-slate-700 m-0 leading-relaxed whitespace-pre-wrap">{packRulesDisp.supplySectionText}</p>
                        ) : (
                          <p className="text-xs text-slate-400 m-0 italic">{isRunDetail ? '선택 안 함' : '입력 없음'}</p>
                        )}
                      </div>
                    </div>
                    )}
                    {isRunDetail && !packRulesDisp.feeText ? null : (
                    <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                      <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                        회비
                      </p>
                      <div className="ml-1 border-l-[3px] border-slate-300/90 pl-3.5 pr-1 min-h-[1.25rem]">
                        {packRulesDisp.feeText ? (
                          <p className="text-sm text-slate-700 m-0 leading-relaxed whitespace-pre-wrap">{packRulesDisp.feeText}</p>
                        ) : (
                          <p className="text-xs text-slate-400 m-0 italic">{isRunDetail ? '없음' : '입력 없음'}</p>
                        )}
                      </div>
                    </div>
                    )}
                    <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                      <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                        필수 준비물
                      </p>
                      <div className="ml-1 border-l-[3px] border-slate-300/90 pl-3.5 pr-1 min-h-[1.25rem]">
                        {isRunDetail ? (
                          <ul className="m-0 pl-0 list-none space-y-1.5 text-sm leading-snug">
                            {runGearDetailItems.map(function (item) {
                              return (
                                <li key={item.key} className="flex gap-2 items-start">
                                  <span
                                    className={
                                      'mt-0.5 shrink-0 inline-flex h-4 w-4 items-center justify-center rounded border text-[10px] font-bold leading-none ' +
                                      (item.checked
                                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                        : 'border-slate-200 bg-slate-50 text-slate-400')
                                    }
                                    aria-hidden
                                  >
                                    {item.checked ? '✓' : '—'}
                                  </span>
                                  <span className={'min-w-0 flex-1 ' + (item.checked ? 'text-slate-700' : 'text-slate-400')}>
                                    {item.label}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        ) : packRulesDisp.gearLines.length ? (
                          <ul className="m-0 pl-0 list-none space-y-1.5 text-sm text-slate-700 leading-snug">
                            {packRulesDisp.gearLines.map(function (line, ix) {
                              return (
                                <li key={ix} className="flex gap-2 items-start">
                                  <span
                                    className="mt-2 h-1 w-1 shrink-0 rounded-full bg-violet-400/80"
                                    aria-hidden
                                  />
                                  <span className="min-w-0 flex-1">{line}</span>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <p className="text-xs text-slate-400 m-0 italic">선택된 항목 없음</p>
                        )}
                      </div>
                    </div>
                    {isRunDetail && !packRulesDisp.cancelConditionText ? null : (
                    <div className="px-3 py-3.5 sm:px-4 sm:py-4">
                      <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                        모임 취소 조건
                      </p>
                      <div className="ml-1 border-l-[3px] border-slate-300/90 pl-3.5 pr-1 min-h-[1.25rem]">
                        {packRulesDisp.cancelConditionText ? (
                          <p className="text-sm text-slate-700 m-0 leading-relaxed whitespace-pre-wrap">{packRulesDisp.cancelConditionText}</p>
                        ) : (
                          <p className="text-xs text-slate-400 m-0 italic">{isRunDetail ? '선택 안 함' : '입력 없음'}</p>
                        )}
                      </div>
                    </div>
                    )}
                    {packRulesDisp.minors ? (
                      <div className="px-3 py-3.5 sm:px-4 sm:py-4 bg-violet-50/40">
                        <p className="text-sm font-semibold text-violet-900 m-0 mb-2 tracking-tight">
                          미성년자 참석 가능 여부
                        </p>
                        <div className="ml-1 border-l-[3px] border-violet-400/85 pl-3.5 pr-1">
                          <p className="text-sm text-slate-800 m-0 leading-relaxed font-semibold">
                            {packRulesDisp.minors}
                          </p>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        {statRow('방장', ride.hostName != null ? ride.hostName : '-')}
        {statRow(
          '연락처',
          !ride.contactInfo ? (
            '-'
          ) : ride.isContactPublic === false ? (
            /* 방장이 생성 시 연락처를 비공개로 설정한 경우 — 방장 본인 화면에도 동일하게
               "비공개"만 표시한다(정원 목록과 동일 원칙, 2026-08 요청). */
            <span className="text-slate-400">비공개</span>
          ) : isHost ? (
            maskContacts ? maskPhoneLastFourDisplay(ride.contactInfo) : ride.contactInfo
          ) : showHostContactRow ? (
            maskContacts ? maskPhoneLastFourDisplay(ride.contactInfo) : ride.contactInfo
          ) : (
            <span className="text-amber-600">참석 신청 후 방장 연락처가 표시됩니다.</span>
          )
        )}
        {statRow('공개 여부', isPrivateRide ? '비공개 · 초대 또는 입장 비밀번호로 신청' : '공개')}
        {statRow('내 상태', roleLabel)}
        <OpenRidingSettlementFold
          ride={ride}
          rideId={rideId}
          firestore={firestore}
          userId={userId}
          isHost={isHost}
          reload={reload}
        />
        <div className="open-riding-detail-pack-rules-fold open-riding-detail-invite-fold--block w-full min-w-0">
          <div className="open-riding-detail-stat-row open-riding-detail-stat-row--invite items-start gap-2">
            <span className="open-riding-detail-stat-label shrink-0 pt-0.5">
              <button
                type="button"
                className="m-0 p-0 bg-transparent border-0 cursor-pointer text-left text-sm font-semibold leading-[1.25rem] text-[#6d28d9] hover:text-[#5b21b6] focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 rounded"
                onClick={function () {
                  setReviewExpanded(function (v) {
                    return !v;
                  });
                }}
                aria-expanded={reviewExpanded}
                id="open-riding-review-toggle"
              >
                후기{' '}
                <span className="tabular-nums font-semibold text-inherit" aria-hidden>
                  {reviewExpanded ? '(−)' : '(+)'}
                </span>
              </button>
            </span>
            <div className="open-riding-detail-stat-value min-w-0 flex flex-col items-end text-right gap-0.5">
              <span className="text-xs text-slate-500 leading-tight font-medium">
                {reviewMergedLog
                  ? '펼치어보기 하면 라이딩 후기를 확인하실 수 있습니다.'
                  : role === 'participant' && hostPublicReviewWindow
                    ? joinApplyClosedBySchedule
                      ? "종료된 일정입니다. (+)를 눌러 후기 요약을 확인하세요."
                      : openRidingIsRideScheduleDayTodaySeoul(ride) &&
                          !rideDocHostSummaryMatchesRideDate(ride, rideYmdHint) &&
                          !isOpenRidingPastBySeoulDate(ride)
                        ? "오늘 일정입니다. 훈련일지에 라이딩이 반영되면 종료·후기 요약이 표시될 수 있습니다. (+)를 다시 눌러 최신 상태를 불러오세요."
                        : "해당 일정일 STRAVA 기록이 훈련일지에 반영되면 본인 후기가 표시되고, 없으면 방장 후기가 표시됩니다."
                    : role !== 'participant' && hostPublicReviewWindow
                      ? joinApplyClosedBySchedule
                        ? '종료된 일정입니다. (+)를 눌러 방장 후기 요약을 확인하세요.'
                        : openRidingIsRideScheduleDayTodaySeoul(ride) &&
                            !guestHostSummaryOnRide &&
                            !isOpenRidingPastBySeoulDate(ride)
                          ? "오늘 일정입니다. 방장의 훈련일지에 라이딩이 반영되면 종료로 보고 방장 후기 요약이 표시됩니다. (+)를 다시 눌러 최신 상태를 불러오세요."
                          : "방장 후기가 등록되면 요약이 표시됩니다."
                      : "라이딩이 종료되면 후기가 자동 작성됩니다."}
              </span>
            </div>
          </div>
          {reviewExpanded ? (
            <div
              className="m-0 w-full min-w-0 border-t border-slate-100/90 px-3 py-3 space-y-2 text-left"
              role="region"
              aria-labelledby="open-riding-review-toggle"
            >
              {role === 'participant' ? (
                reviewLogsLoading ? (
                  <p className="text-xs text-slate-500 m-0">불러오는 중…</p>
                ) : reviewMergedLog ? (
                  <div className="w-full min-w-0 space-y-2">
                    {reviewMergedLogSource === 'host_fallback' ? (
                      <p className="text-xs text-slate-600 m-0 font-semibold">방장 후기 (본인 STRAVA 기록 없음)</p>
                    ) : null}
                    <OpenRidingRideReviewSummaryContent
                      log={reviewMergedLog}
                      chartUserProfile={openRidingResolveReviewChartUserProfile(
                        reviewMergedLog,
                        reviewMergedLogSource,
                        ride
                      )}
                      participantsStravaCumulativeKm={reviewParticipantsStravaCumulativeKm}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 m-0 leading-relaxed">
                    이 일정일에 본인 STRAVA 라이딩 기록이 없고, 방장 공개 후기도 아직 없거나 종료 조건에 해당하지 않습니다.
                  </p>
                )
              ) : hostPublicReviewWindow ? (
                reviewLogsLoading ? (
                  <p className="text-xs text-slate-500 m-0">불러오는 중…</p>
                ) : reviewMergedLog ? (
                  <div className="w-full min-w-0 space-y-2">
                    <p className="text-xs text-slate-600 m-0 font-semibold">방장 후기(공개)</p>
                    <OpenRidingRideReviewSummaryContent
                      log={reviewMergedLog}
                      chartUserProfile={openRidingResolveReviewChartUserProfile(
                        reviewMergedLog,
                        reviewMergedLogSource,
                        ride
                      )}
                      participantsStravaCumulativeKm={reviewParticipantsStravaCumulativeKm}
                    />
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 m-0 leading-relaxed">
                    {openRidingIsRideScheduleDayTodaySeoul(ride)
                      ? '오늘 일정입니다. 방장의 STRAVA 라이딩 기록이 훈련일지에 반영되면 방장 후기 요약이 여기에 표시됩니다. 이미 반영되었다면 후기 (+)를 다시 눌러 최신 내용을 불러오세요.'
                      : '방장 후기가 아직 등록되지 않았습니다. 해당 일정일(서울 기준)에 방장의 STRAVA 라이딩 기록이 훈련일지에 반영되면 여기에 표시됩니다.'}
                  </p>
                )
              ) : (
                <p className="text-xs text-slate-500 m-0 leading-relaxed">
                  참석 확정인 경우, 해당 일정일(서울 기준)에 STRAVA로 수집된 라이딩 기록이 훈련일지에 반영되어 있으면 아래에 요약이 표시됩니다. 모임 일정일이 도래한 날부터는 방장 후기가 등록되면 요약을 확인할 수 있습니다.
                </p>
              )}
            </div>
          ) : null}
        </div>
        </>
        )}
      </div>
      {maskContacts ? (
        <p className="text-xs text-slate-500 px-1 leading-snug">
          라이딩 일정일이 지나 참가자 연락처는 표시하지 않으며, 방장 연락처는 끝 네 자리가 가려집니다.
        </p>
      ) : null}

      {actionErr ? <p className="text-sm text-red-600">{actionErr}</p> : null}

      {!isCancelled ? (
        <div className="space-y-2">
          {!maskContacts && showJoinPasswordField ? (
            <label className="block text-sm font-medium text-slate-700">
              비공개 입장 비밀번호 (숫자 4자리)
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                autoComplete="off"
                className="mt-1 w-full border border-violet-200 rounded-xl px-3 py-2 text-sm tracking-[0.4em] text-center"
                placeholder="••••"
                value={joinPasswordInput}
                onChange={function (e) {
                  setJoinPasswordInput(String(e.target.value || '').replace(/\D/g, '').slice(0, 4));
                }}
              />
            </label>
          ) : null}
          {!maskContacts && isPrivateRide && !isHost && !role && !joinInviteOk ? (
            <p className="text-xs text-amber-800 text-center leading-snug px-1">
              초대된 전화번호와 프로필 연락처가 일치하거나, 방장이 설정한 4자리 비밀번호를 입력해야 참석 신청할 수 있습니다.
            </p>
          ) : null}
          {!maskContacts ? (
            <div className="open-riding-bottom-actions">
              <div className="open-riding-bottom-actions-row flex gap-2">
                {/* 그룹세션은 생성자를 참석 확정 처리하지 않으므로, 방장이어도 일반 참석자와
                   동일하게 참석 신청/취소 버튼을 볼 수 있어야 한다(2026-09 요청). */}
                {role && !(isHost && !ride.isGroupSession) ? (
                  <button
                    type="button"
                    className="open-riding-action-btn h-11 inline-flex items-center justify-center flex-1 px-4 border border-red-200 text-red-700 rounded-xl font-medium leading-none disabled:opacity-50"
                    disabled={isActionBusy || joinApplyClosedBySchedule}
                    title={
                      joinApplyClosedBySchedule
                        ? '일정이 지났거나 방장 후기가 등록되어 참석 신청·취소가 마감되었습니다'
                        : undefined
                    }
                    onClick={function () {
                      if (joinApplyClosedBySchedule || isActionBusy) return;
                      openLeaveRefundConfirmModal();
                    }}
                  >
                    {joinApplyClosedBySchedule ? '참석 변경 마감' : '참석 취소'}
                  </button>
                ) : !role && !(isHost && !ride.isGroupSession) ? (
                  <button
                    type="button"
                    className="open-riding-action-btn h-11 inline-flex items-center justify-center flex-1 px-4 bg-violet-600 text-white rounded-xl font-medium leading-none disabled:opacity-50"
                    disabled={isActionBusy || !userId || !joinInviteOk || joinApplyClosedBySchedule || clubSessionBlocked}
                    title={
                      clubSessionBlocked
                        ? '멤버십 클럽 회원만 참석 신청할 수 있습니다'
                        : joinApplyClosedBySchedule
                        ? '일정이 지났거나 방장 후기가 등록되어 참석 신청·취소가 마감되었습니다'
                        : !joinInviteOk
                          ? '초대된 연락처 또는 입장 비밀번호가 필요합니다'
                          : undefined
                    }
                    onClick={function () {
                      if (!joinInviteOk || joinApplyClosedBySchedule) return;
                      openJoinChargeConfirmModal();
                    }}
                  >
                    {clubSessionBlocked
                      ? '멤버십 회원 전용'
                      : joinApplyClosedBySchedule
                      ? '참석 신청 마감'
                      : joinInviteOk
                        ? '참석 신청'
                        : '참석 신청 (입장 조건)'}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 mt-2 space-y-2 text-left">
            <h3 className="text-xs font-bold text-slate-800 m-0 tracking-tight">[안전 및 주의사항 (필독)]</h3>
            <p className="text-xs text-slate-600 m-0 leading-relaxed">
              스텔비오 모임은 자발적인 친목 모임으로, 활동(라이딩 및 러닝) 중 발생하는 모든 사고, 부상 및 장비 손상에 대한 책임은 참석자 본인에게 있습니다.
            </p>
            <p className="text-xs text-slate-600 m-0 leading-relaxed">
              참석 신청을 하시는 것은 위 면책 조항에 동의하는 것으로 간주합니다.
            </p>
            <p className="text-xs text-slate-600 m-0 leading-relaxed">
              그룹 활동 안전 수칙(라이딩 수신호 및 러닝 매너 등)을 반드시 숙지하시고, 선두 및 진행자의 지시에 잘 따라주시기 바랍니다.
            </p>
            <p className="text-xs text-slate-600 m-0 leading-relaxed">
              개인 자전거 보험 또는 스포츠·레저 보험 가입을 적극 권장합니다.
            </p>
          </div>
        </div>
      ) : null}

      {!isCancelled && (isHost || _isAdmin1) ? (
        <OpenRidingDetailHostActions
          onEdit={onOpenEdit}
          onCopy={onOpenCopy}
          onCancel={function () {
            prepareHostRefundPreviewAndOpen('cancel');
          }}
          onDelete={function () {
            prepareHostRefundPreviewAndOpen('delete');
          }}
          hostToolbarLocked={hostToolbarPastLocked}
        />
      ) : null}

      {joinShareModalOpen ? (
        <div
          className="fixed inset-0 z-[200075] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-share-contact-title"
          onClick={function () {
            if (!isActionBusy) setJoinShareModalOpen(false);
          }}
        >
          <div
            className="open-riding-share-contact-panel w-full max-w-sm rounded-2xl border border-violet-200 bg-white shadow-xl overflow-hidden"
            onClick={function (e) { e.stopPropagation(); }}
          >
            <div className="open-riding-share-contact-header px-4 py-3 border-b border-violet-100 flex items-center justify-between gap-2">
              <h2 id="open-riding-share-contact-title" className="text-base font-bold text-violet-900 m-0">
                라이딩 모임 참석 신청
              </h2>
              <button
                type="button"
                className="text-violet-400 text-xl leading-none px-1 disabled:opacity-50"
                disabled={isActionBusy}
                onClick={function () { setJoinShareModalOpen(false); }}
                aria-label="닫기"
              >
                &times;
              </button>
            </div>
            <div className="p-4 space-y-3">
              {clubSessionFree ? (
                <p className="text-sm text-slate-800 font-medium m-0">멤버십 클럽 회원은 포인트 차감 없이 그룹세션에 참석 신청됩니다.</p>
              ) : (
                <>
                  <p className="text-sm text-slate-800 font-medium m-0">라이딩 모임 참석 시 TSS 마일리지 누적 포인트에서 10SP 차감됩니다.</p>
                  <p className="text-xs text-slate-500 m-0 leading-relaxed">
                    {joinChargeRemain == null ? '(차감 후 잔여 포인트는 신청 후 반영됩니다.)' : '(차감후 잔여 포인트는 ' + joinChargeRemain + ' SP)'}
                  </p>
                </>
              )}
              <p className="text-xs text-slate-500 m-0 leading-relaxed">(참석자에게 연락처를 공개할지 선택해 주세요.)</p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  className="open-riding-action-btn h-11 flex-1 inline-flex items-center justify-center rounded-xl border-2 border-violet-300 bg-white text-violet-800 font-semibold text-sm disabled:opacity-50"
                  disabled={isActionBusy}
                  onClick={function () {
                    confirmJoinWithContactShare(false);
                  }}
                >
                  비공개
                </button>
                <button
                  type="button"
                  className="open-riding-action-btn h-11 flex-1 inline-flex items-center justify-center rounded-xl bg-violet-600 text-white font-semibold text-sm shadow-md disabled:opacity-50"
                  disabled={isActionBusy}
                  onClick={function () {
                    confirmJoinWithContactShare(true);
                  }}
                >
                  공개
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {leaveRefundModalOpen ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200076] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-leave-refund-title"
          onClick={function () {
            if (!isActionBusy) setLeaveRefundModalOpen(false);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center"
            onClick={function (e) { e.stopPropagation(); }}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4 pb-4 border-b border-slate-200">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-violet-50 text-violet-700 text-sm font-bold border border-violet-200" aria-hidden>SP</span>
              <h2 id="open-riding-leave-refund-title" className="text-base font-bold text-slate-800 m-0 leading-tight">
                참석 취소
              </h2>
            </div>
            {clubSessionFree ? (
              <p className="stelvio-exit-confirm-message text-center m-0 mb-5">그룹세션 참석을 취소하시겠습니까?</p>
            ) : (
              <>
                <p className="stelvio-exit-confirm-message text-center m-0">참석 취소 시 차감된 누적 포인트 10SP가 환급 처리됩니다.</p>
                <p className="text-xs text-slate-500 mt-2 mb-5 leading-snug text-center">
                  {leaveRefundRemain == null ? '(환급 후 포인트는 처리 후 반영됩니다.)' : '(환급 후 누적 포인트는 ' + leaveRefundRemain + ' SP)'}
                </p>
              </>
            )}
            <div className="stelvio-exit-confirm-buttons">
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-cancel inline-flex items-center justify-center disabled:opacity-50"
                disabled={isActionBusy}
                onClick={function () { setLeaveRefundModalOpen(false); }}
              >
                취소
              </button>
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center disabled:opacity-50"
                disabled={isActionBusy}
                onClick={function () {
                  setLeaveRefundModalOpen(false);
                  onLeave();
                }}
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isActionBusy ? (
        /* 참석 신청/취소 확인 후 서버 반영이 끝날 때까지의 공백 구간 — 특히 참석 취소는 모달이
           즉시 닫히고 나면 이 오버레이가 뜨기 전까지 아무 피드백도 없어 "먹통"처럼 보이던
           지점이라, 전체 화면을 덮는 오버레이 + 큰 녹색 원형 스피너로 진행 중임을 표시한다. */
        <div className="open-riding-action-busy-overlay fixed inset-0 z-[200090] flex items-center justify-center" aria-live="polite" aria-busy="true">
          <div className="open-riding-action-busy-spinner" aria-hidden />
        </div>
      ) : null}

      {bombOpen ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200070] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-bomb-title"
          onClick={function () {
            if (!cancelBusy) setBombOpen(false);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4 pb-4 border-b border-slate-200">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 text-sm font-bold border border-indigo-100"
                aria-hidden
              >
                !
              </span>
              <h2 id="open-riding-bomb-title" className="text-base font-bold text-slate-800 m-0 leading-tight">
                모임 취소
              </h2>
            </div>
            <p className="stelvio-exit-confirm-message text-center">정말 모임을 취소하시겠습니까?</p>
            <p className="text-xs text-slate-500 mt-2 leading-snug m-0 text-center">
              모임 생성 시 차감되었던 100SP가 환급 처리됩니다.
            </p>
            <p className="text-xs text-slate-500 mb-5 leading-snug m-0 text-center">
              {hostRefundRemain == null ? '(환급 후 포인트는 처리 후 반영됩니다.)' : '(환급 후 누적 포인트는 ' + hostRefundRemain + ' SP)'}
            </p>
            <div className="stelvio-exit-confirm-buttons">
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-cancel inline-flex items-center justify-center disabled:opacity-50"
                disabled={cancelBusy}
                onClick={function () {
                  setBombOpen(false);
                }}
              >
                아니오
              </button>
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center disabled:opacity-50"
                disabled={cancelBusy}
                onClick={confirmBombRide}
              >
                {cancelBusy ? '처리 중…' : '예'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteModalOpen ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200071] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-delete-title"
          onClick={function () {
            if (!deleteBusy) setDeleteModalOpen(false);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4 pb-4 border-b border-slate-200">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600 text-sm font-bold border border-red-100"
                aria-hidden
              >
                !
              </span>
              <h2 id="open-riding-delete-title" className="text-base font-bold text-slate-800 m-0 leading-tight">
                라이딩 삭제
              </h2>
            </div>
            <p className="stelvio-exit-confirm-message text-center m-0">등록한 라이딩을 삭제하시겠습니까?</p>
            <p className="text-xs text-slate-500 mt-2 leading-snug m-0 text-center">
              모임 생성 시 차감되었던 100SP가 환급 처리됩니다.
            </p>
            <p className="text-xs text-slate-500 mb-5 leading-snug m-0 text-center">
              {hostRefundRemain == null ? '(환급 후 포인트는 처리 후 반영됩니다.)' : '(환급 후 누적 포인트는 ' + hostRefundRemain + ' SP)'}
            </p>
            <div className="stelvio-exit-confirm-buttons">
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-cancel inline-flex items-center justify-center disabled:opacity-50"
                disabled={deleteBusy}
                onClick={function () {
                  setDeleteModalOpen(false);
                }}
              >
                아니오
              </button>
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center disabled:opacity-50"
                disabled={deleteBusy}
                onClick={confirmDeleteRide}
              >
                {deleteBusy ? '처리 중…' : '예'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
    </>
  );
}

/** 친구 관리 (맞춤 필터 전체 화면 레이아웃과 동일) */
function OpenRidingFriendsManage(props) {
  var firestore = props.firestore;
  var userId = props.userId || '';

  var _b = useState({
    friends: [],
    outgoing: [],
    incoming: [],
    loading: true,
    err: ''
  });
  var bundle = _b[0];
  var setBundle = _b[1];
  var _s = useState('');
  var searchTerm = _s[0];
  var setSearchTerm = _s[1];
  var _c = useState([]);
  var searchCandidates = _c[0];
  var setSearchCandidates = _c[1];
  var _diag = useState({
    done: false,
    lastTerm: '',
    errors: [],
    hints: [],
    rowCount: 0
  });
  var searchDiag = _diag[0];
  var setSearchDiag = _diag[1];
  var _sBusy = useState(false);
  var searchBusy = _sBusy[0];
  var setSearchBusy = _sBusy[1];
  var _busy = useState(false);
  var actionBusy = _busy[0];
  var setActionBusy = _busy[1];
  var _fe = useState(true);
  var friendsExpanded = _fe[0];
  var setFriendsExpanded = _fe[1];
  /** 친구 수락: native alert 대신 STELVIO 모달 — success는 확인 시 목록 반영 */
  var _fad = useState(null);
  var friendAcceptDialog = _fad[0];
  var setFriendAcceptDialog = _fad[1];
  /** 등록 친구 삭제 확인 */
  var _frc = useState(null);
  var friendRemoveConfirm = _frc[0];
  var setFriendRemoveConfirm = _frc[1];

  function refresh() {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (!firestore || !userId || typeof fr.fetchFriendManagementSnapshot !== 'function') {
      setBundle(function (x) {
        return Object.assign({}, x, { loading: false });
      });
      return Promise.resolve();
    }
    setBundle(function (x) {
      return Object.assign({}, x, { loading: true, err: '' });
    });
    return fr.fetchFriendManagementSnapshot(firestore, userId).then(function (data) {
      setBundle({
        friends: data.friends || [],
        outgoing: data.outgoing || [],
        incoming: data.incoming || [],
        loading: false,
        err: ''
      });
    }).catch(function (e) {
      setBundle(function (x) {
        return Object.assign({}, x, {
          loading: false,
          err: e && e.message ? String(e.message) : '불러오기 실패'
        });
      });
    });
  }

  useEffect(
    function () {
      refresh();
    },
    [firestore, userId]
  );

  /** 수락 API 성공 직후: 받은 요청에서 해당 건 제거·친구 목록에 반영, 이어서 refresh로 서버와 일치 */
  function applyLocalStateAfterAccept(row, fromUid) {
    var from = String(fromUid || '');
    var rowId = row && row.id != null ? String(row.id) : '';
    setBundle(function (x) {
      var incoming = (x.incoming || []).filter(function (r) {
        if (rowId && String(r.id) === rowId) return false;
        if (!rowId && String(r.fromUid || '') === from && String(r.status || '') === 'pending') return false;
        return true;
      });
      var friends = (x.friends || []).slice();
      var exists = friends.some(function (f) {
        return String(f.friendUid || f.id || '') === from;
      });
      if (!exists) {
        var nm = row && row.fromDisplayName != null ? String(row.fromDisplayName) : '회원';
        var ct = row && row.fromContact != null ? String(row.fromContact) : '';
        friends.push({
          id: from,
          friendUid: from,
          displayName: nm,
          contact: ct
        });
        friends.sort(function (a, b) {
          return String(a.displayName || '').localeCompare(String(b.displayName || ''), 'ko');
        });
      }
      return Object.assign({}, x, { incoming: incoming, friends: friends });
    });
  }

  function runSearch() {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (!firestore || typeof fr.searchUsersForFriendRequest !== 'function') return;
    var termTrim = String(searchTerm || '').trim();
    setSearchBusy(true);
    fr.searchUsersForFriendRequest(firestore, searchTerm, userId)
      .then(function (res) {
        var rows = [];
        var errors = [];
        var hints = [];
        if (res && Array.isArray(res.rows)) {
          rows = res.rows || [];
          errors = res.errors || [];
          hints = res.hints || [];
        } else if (Array.isArray(res)) {
          rows = res;
        } else {
          errors.push('검색 응답 형식을 알 수 없습니다.');
        }
        setSearchCandidates(rows);
        setSearchDiag({
          done: true,
          lastTerm: termTrim,
          errors: errors,
          hints: hints,
          rowCount: rows.length
        });
      })
      .catch(function (e) {
        setSearchCandidates([]);
        setSearchDiag({
          done: true,
          lastTerm: termTrim,
          errors: [e && e.message ? String(e.message) : '검색 실패'],
          hints: [],
          rowCount: 0
        });
      })
      .finally(function () {
        setSearchBusy(false);
      });
  }

  function profForSend() {
    var p = getOpenRidingProfileDefaults();
    return {
      fromDisplayName: String(p.hostName || '').trim() || '라이더',
      fromContact: String(p.contactInfo || '').trim()
    };
  }

  function sendFriendRequestToCandidate(c) {
    if (!c || !c.uid) return;
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    var pr = profForSend();
    if (!pr.fromContact) {
      alert('프로필에 연락처를 등록한 뒤 친구 요청을 보낼 수 있습니다.');
      return;
    }
    setActionBusy(true);
    var accepter = { toDisplayName: pr.fromDisplayName, toContact: pr.fromContact };
    var preview = { targetName: c.name, targetContact: c.contact };
    var chain;
    if (c.theyHaveMe && typeof fr.tryCompleteMutualFriend === 'function') {
      chain = fr.tryCompleteMutualFriend(firestore, userId, c.uid, accepter, preview);
    } else if (typeof fr.sendFriendRequest === 'function') {
      chain = fr.sendFriendRequest(firestore, userId, c.uid, pr, preview);
    } else {
      setActionBusy(false);
      return;
    }
    chain
      .then(function () {
        return refresh();
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '처리 실패');
      })
      .finally(function () {
        setActionBusy(false);
      });
  }

  function searchRowStatus(c) {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (typeof fr.getFriendSearchRowStatus !== 'function') return '—';
    var opts = c && c.theyHaveMe ? { theyHaveMe: true } : undefined;
    return fr.getFriendSearchRowStatus(c.uid, bundle.friends, bundle.outgoing, bundle.incoming, opts);
  }

  function privacyMask(contact) {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (typeof fr.maskContactPrivacy === 'function') {
      return fr.maskContactPrivacy(contact);
    }
    return String(contact || '').trim() ? '****' : '-';
  }

  /** 검색 표시: 이미 친구면 DB friends 연락처, 아니면 마스킹 */
  function searchContactDisplay(c) {
    if (searchRowStatus(c) === '이미 친구') {
      var uid = String(c.uid || '');
      var fi;
      for (fi = 0; fi < bundle.friends.length; fi++) {
        var fd = bundle.friends[fi];
        if (String(fd.friendUid || fd.id || '') === uid) {
          var n = fd.contact != null ? String(fd.contact).trim() : '';
          if (n) return n;
          break;
        }
      }
      return c.contact != null ? String(c.contact).trim() || '-' : '-';
    }
    return privacyMask(c.contact);
  }

  /** 보낸 요청: 상대 번호는 수락 전까지 비공개 */
  function outgoingContactForDisplay(row) {
    return privacyMask(outgoingContact(row));
  }

  /** 받은 요청: 상대(보낸 사람) 번호는 수락 전까지 비공개 */
  function incomingContactForDisplay(row) {
    return privacyMask(row.fromContact != null ? row.fromContact : '');
  }

  function canClickFriendRequest(c) {
    var st = searchRowStatus(c);
    return (
      st === '친구 요청 가능' ||
      st === '거절됨' ||
      st === '요청 취소됨' ||
      st === '바로 친구 추가'
    );
  }

  function searchStatusDisplay(st) {
    var s = String(st || '');
    if (s === '이미 친구') return '친구';
    if (s === '바로 친구 추가') return '상대 등록됨';
    if (s === '친구 요청 가능') return '요청 가능';
    return s || '—';
  }

  function outgoingDisplayName(row) {
    var nm = row.targetPreviewName != null ? String(row.targetPreviewName).trim() : '';
    if (nm) return nm;
    return row.toDisplayName != null ? String(row.toDisplayName).trim() : '상대';
  }

  /** 4글자 이상은 앞 2글자 + .., 1~3글자는 그대로 (한 줄 표기용) */
  function truncateNameThreeDots(name) {
    var s = String(name != null ? name : '').trim();
    if (s.length >= 4) return s.slice(0, 2) + '..';
    return s || '-';
  }

  function outgoingContact(row) {
    var c = row.targetPreviewContact != null ? String(row.targetPreviewContact).trim() : '';
    if (c) return c;
    return row.toContact != null ? String(row.toContact).trim() : '-';
  }

  function statusKo(st) {
    var s = String(st || '');
    if (s === 'pending') return '대기 중';
    if (s === 'rejected') return '거절';
    if (s === 'cancelled') return '취소됨';
    if (s === 'accepted') return '수락됨';
    return s || '-';
  }

  /** 전화번호처럼 보이는 문자열인지 판별 (숫자·하이픈·공백으로만 구성, 7자리 이상) */
  function looksLikePhone(s) {
    var clean = String(s || '').replace(/[\s\-\(\)]/g, '');
    return /^\+?[\d]{7,15}$/.test(clean);
  }

  /** tel: 링크용 번호 생성 (숫자·+만 남김) */
  function toTelHref(s) {
    return 'tel:' + String(s || '').replace(/[^\d+]/g, '');
  }

  /** 내가 보낸 요청 목록용 짧은 상태 문구 */
  function outgoingStatusShort(st) {
    var s = String(st || '');
    if (s === 'pending') return '대기';
    if (s === 'rejected') return '거절';
    if (s === 'cancelled') return '취소됨';
    return statusKo(s);
  }

  var outgoingList = bundle.outgoing.filter(function (r) {
    return String(r.status) !== 'accepted';
  });
  var incomingList = bundle.incoming.filter(function (r) {
    return String(r.status) !== 'accepted';
  });

  var acceptProfMemo = {
    toDisplayName: String(getOpenRidingProfileDefaults().hostName || '').trim() || '라이더',
    toContact: String(getOpenRidingProfileDefaults().contactInfo || '').trim()
  };

  var friendActionSpinnerVisible = searchBusy || actionBusy;

  return (
    <div className="open-riding-filter-full-page w-full max-w-lg mx-auto text-left relative z-0">
      {friendActionSpinnerVisible ? (
        <div
          className="fixed inset-0 z-[200050] flex items-center justify-center bg-slate-900/30 pointer-events-auto"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-white px-8 py-6 shadow-xl border border-slate-200">
            <div
              className="h-11 w-11 rounded-full border-[3px] border-emerald-100 border-t-emerald-600 animate-spin shrink-0"
              style={{ animationDuration: '0.7s' }}
            />
            <p className="text-sm font-medium text-slate-700 m-0">동작 진행 중…</p>
          </div>
        </div>
      ) : null}
      <div className="open-riding-create-form-root w-full max-w-lg mx-auto space-y-3 pb-4 text-sm text-slate-700 relative z-0">
        {/* 1. 친구 요청 대상자 검색 */}
        <section className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm space-y-2">
          <h2 className="text-sm font-semibold text-slate-800 m-0">친구 요청 대상자 검색</h2>
          <p className="text-xs text-slate-500 m-0 leading-snug">
            검색 결과·보낸/받은 요청에서는 상대 전화번호가 수락되기 전까지 마스킹(예: 010-4017-****)되어 표시됩니다.
          </p>
          <div className="flex flex-row flex-nowrap gap-2 items-stretch">
            <input
              type="text"
              className="min-w-0 flex-1 border border-slate-300 rounded-lg px-2 py-2 text-sm"
              placeholder="이름 또는 전화 뒤 4자리"
              value={searchTerm}
              onChange={function (e) {
                setSearchTerm(e.target.value);
              }}
            />
            <button
              type="button"
              className="shrink-0 rounded-lg border-0 px-3 py-2 text-sm font-semibold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40 disabled:cursor-not-allowed"
              disabled={actionBusy || searchBusy}
              onClick={runSearch}
            >
              검색
            </button>
          </div>
          {searchBusy || searchDiag.done ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50/90 p-2.5 space-y-1.5 text-xs">
              {searchBusy ? (
                <p className="text-slate-600 m-0 font-medium">검색 중…</p>
              ) : (
                <p className="text-slate-800 m-0">
                  <span className="font-semibold">검색어:</span>{' '}
                  <span className="text-slate-700">{searchDiag.lastTerm || '(없음)'}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="font-semibold text-slate-700">
                    {searchDiag.rowCount > 0 ? searchDiag.rowCount + '건' : '결과 없음'}
                  </span>
                </p>
              )}
              {!searchBusy && searchDiag.errors && searchDiag.errors.length > 0
                ? searchDiag.errors.map(function (msg, i) {
                    return (
                      <p key={'se-' + i} className="text-red-600 m-0 leading-snug">
                        {msg}
                      </p>
                    );
                  })
                : null}
              {!searchBusy && searchDiag.hints && searchDiag.hints.length > 0
                ? searchDiag.hints.map(function (h, i) {
                    return (
                      <p key={'sh-' + i} className="text-slate-500 m-0 leading-snug">
                        {h}
                      </p>
                    );
                  })
                : null}
            </div>
          ) : null}
          {searchDiag.done && !searchBusy ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-600 m-0">검색 대상</p>
              {searchCandidates.length === 0 ? (
                <p className="text-xs text-slate-500 m-0">표시할 사용자가 없습니다. 조건을 바꿔 다시 검색해 주세요.</p>
              ) : (
                <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-lg border border-slate-200 -mx-0.5">
                  <table className="w-full text-xs text-left border-collapse min-w-[320px]">
                    <thead>
                      <tr className="text-slate-500 bg-slate-50 border-b border-slate-200 sticky top-0">
                        <th className="py-2 px-2 font-medium">이름</th>
                        <th className="py-2 px-2 font-medium w-[5.5rem] text-center">친구 요청</th>
                        <th className="py-2 px-2 font-medium w-[3.5rem] text-center">삭제</th>
                        <th className="py-2 px-2 font-medium">상태</th>
                      </tr>
                    </thead>
                    <tbody>
                      {searchCandidates.map(function (c) {
                        var rowSt = searchRowStatus(c);
                        var canReq = canClickFriendRequest(c);
                        var reqLabel = rowSt === '바로 친구 추가' ? '친구 추가' : '친구 요청';
                        return (
                          <tr key={c.uid} className="border-b border-slate-100 align-top">
                            <td className="py-2 px-2">
                              <span className="font-medium text-slate-800 block">{c.name}</span>
                              <span className="text-[11px] text-slate-500 break-all">{searchContactDisplay(c)}</span>
                            </td>
                            <td className="py-2 px-1 text-center">
                              <button
                                type="button"
                                className="text-[11px] font-semibold px-2 py-1.5 rounded-md bg-violet-600 text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-violet-700"
                                disabled={actionBusy || !canReq}
                                onClick={function () {
                                  sendFriendRequestToCandidate(c);
                                }}
                              >
                                {reqLabel}
                              </button>
                            </td>
                            <td className="py-2 px-1 text-center">
                              <button
                                type="button"
                                className="text-[11px] font-semibold px-2 py-1.5 rounded-md border border-slate-300 text-slate-600 bg-white hover:bg-slate-50"
                                disabled={actionBusy}
                                title="이 검색 결과 목록에서만 제거합니다"
                                onClick={function () {
                                  setSearchCandidates(function (prev) {
                                    var next = prev.filter(function (x) {
                                      return x.uid !== c.uid;
                                    });
                                    setSearchDiag(function (d) {
                                      return Object.assign({}, d, { rowCount: next.length });
                                    });
                                    return next;
                                  });
                                }}
                              >
                                삭제
                              </button>
                            </td>
                            <td className="py-2 px-2 text-slate-700 leading-snug">{searchStatusDisplay(rowSt)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </section>

        {/* 2. 등록된 친구 */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <button
            type="button"
            aria-expanded={friendsExpanded}
            className="w-full text-left bg-violet-100 border-0 border-b border-violet-200/60 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 cursor-pointer hover:bg-violet-100/90"
            onClick={function () {
              setFriendsExpanded(function (v) {
                return !v;
              });
            }}
          >
            <span className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5">
              등록된 친구
              <span className="text-violet-700 tabular-nums" aria-hidden="true">
                {friendsExpanded ? '(−)' : '(+)'}
              </span>
            </span>
            <span className="text-sm text-slate-700 font-medium tabular-nums shrink-0">
              {bundle.loading ? '…' : bundle.friends.length + '명'}
            </span>
          </button>
          {friendsExpanded ? (
            <div className="p-3 space-y-2">
              {bundle.loading ? (
                <p className="text-sm text-slate-500 m-0">불러오는 중…</p>
              ) : bundle.friends.length === 0 ? (
                <p className="text-sm text-slate-500 m-0">등록된 친구가 없습니다. 요청이 수락되면 여기에 표시됩니다.</p>
              ) : (
                <div className="overflow-x-auto -mx-0.5">
                  <table className="w-full table-fixed text-sm leading-snug text-left border-collapse border border-slate-100 rounded-lg overflow-hidden">
                    <thead>
                      <tr className="text-slate-600 bg-violet-50 border-b border-slate-100">
                        <th className="py-2 pl-2 pr-1 font-medium w-[10%] whitespace-nowrap">순번</th>
                        <th className="py-2 px-1 font-medium w-[20%] whitespace-nowrap">이름</th>
                        <th className="py-2 px-1 font-medium w-[38%] whitespace-nowrap">연락처</th>
                        <th className="py-2 pr-2 pl-1 font-medium w-[14%] text-center whitespace-nowrap">삭제</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bundle.friends.map(function (row, idx) {
                        var disp = row.displayName != null ? String(row.displayName) : '-';
                        var cont = row.contact != null ? String(row.contact) : '-';
                        var fUid = String(row.friendUid != null ? row.friendUid : row.id != null ? row.id : '');
                        return (
                          <tr key={String(row.id || row.friendUid || idx)} className="border-b border-slate-50 last:border-b-0 align-middle">
                            <td className="py-2 pl-2 pr-1 text-slate-600 tabular-nums whitespace-nowrap align-middle">{idx + 1}</td>
                            <td
                              className="py-2 px-1 font-medium text-slate-800 whitespace-nowrap overflow-hidden text-ellipsis align-middle min-w-0"
                              title={disp}
                            >
                              {disp}
                            </td>
                            <td
                              className="py-2 px-1 text-slate-700 tabular-nums whitespace-nowrap overflow-hidden text-ellipsis align-middle min-w-0"
                              title={cont}
                            >
                              {looksLikePhone(cont) ? (
                                <a
                                  href={toTelHref(cont)}
                                  className="inline-flex items-center gap-1 text-violet-700 hover:text-violet-900 hover:underline active:text-violet-900 transition-colors"
                                  aria-label={disp + ' 전화 걸기 ' + cont}
                                  onClick={function(e) { e.stopPropagation(); }}
                                >
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{flexShrink:0}}>
                                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.27h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.91a16 16 0 0 0 6 6l.91-.91a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7a2 2 0 0 1 1.72 2.03z"/>
                                  </svg>
                                  {cont}
                                </a>
                              ) : cont}
                            </td>
                            <td className="py-2 pr-2 pl-1 text-center align-middle">
                              <button
                                type="button"
                                className="text-sm font-semibold px-2 py-1 rounded border border-red-200 text-red-700 bg-white hover:bg-red-50 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                disabled={actionBusy || !fUid}
                                onClick={function () {
                                  setFriendRemoveConfirm({ friendUid: fUid, displayName: disp });
                                }}
                              >
                                삭제
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </section>

        {/* 3. 내가 보낸 요청 */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="bg-violet-100 border-b border-violet-200/60 px-3 py-2.5">
            <h2 className="text-sm font-semibold text-slate-800 m-0">내가 보낸 요청</h2>
          </div>
          <div className="p-3 space-y-2">
            {outgoingList.length === 0 ? (
              <p className="text-sm text-slate-500 m-0">보낸 요청이 없습니다.</p>
            ) : (
              <div className="overflow-x-auto -mx-0.5">
                <table className="w-full table-fixed text-sm leading-snug text-left border-collapse border border-slate-100 rounded-lg overflow-hidden">
                  <thead>
                    <tr className="text-slate-600 bg-violet-50 border-b border-slate-100">
                      <th className="py-2 pl-2 pr-1 font-medium w-[18%]">이름</th>
                      <th className="py-2 px-1 font-medium w-[36%]">연락처</th>
                      <th className="py-2 px-1 font-medium w-[14%]">상태</th>
                      <th className="py-2 pr-2 pl-1 font-medium text-center align-middle w-[32%]">요청</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outgoingList.map(function (row) {
                      var st = String(row.status || '');
                      var to = String(row.toUid || '');
                      return (
                        <tr key={String(row.id || 'out-' + to)} className="border-b border-slate-50 last:border-b-0 align-middle">
                          <td className="py-2 pl-2 pr-1 font-medium text-slate-800 whitespace-nowrap overflow-hidden text-ellipsis align-middle" title={outgoingDisplayName(row)}>
                            {truncateNameThreeDots(outgoingDisplayName(row))}
                          </td>
                          <td className="py-2 px-1 text-slate-600 tabular-nums whitespace-nowrap align-middle">{outgoingContactForDisplay(row)}</td>
                          <td className="py-2 px-1 text-slate-600 whitespace-nowrap align-middle">{outgoingStatusShort(st)}</td>
                          <td className="py-2 pr-2 pl-1 text-center align-middle">
                            <div className="inline-flex flex-nowrap items-center justify-center gap-0.5 max-w-full">
                              {st === 'pending' ? (
                                <button
                                  type="button"
                                  className="text-sm font-semibold px-2 py-1 rounded border border-amber-200 text-amber-800 bg-white hover:bg-amber-50 whitespace-nowrap shrink-0"
                                disabled={actionBusy}
                                onClick={function () {
                                  var fr = window.openRidingFriendsService || {};
                                  if (typeof fr.cancelFriendRequest !== 'function') return;
                                  setActionBusy(true);
                                  fr.cancelFriendRequest(firestore, userId, to).then(function () {
                                    return refresh();
                                  }).catch(function (e) {
                                    alert(e && e.message ? e.message : '취소 실패');
                                  }).finally(function () {
                                    setActionBusy(false);
                                  });
                                }}
                              >
                                취소
                              </button>
                            ) : null}
                            {st === 'rejected' || st === 'cancelled' ? (
                              <button
                                type="button"
                                className="text-sm font-semibold px-2 py-1 rounded border border-violet-200 text-violet-800 bg-white hover:bg-violet-50 whitespace-nowrap shrink-0"
                                disabled={actionBusy}
                                onClick={function () {
                                  var fr = window.openRidingFriendsService || {};
                                  if (typeof fr.sendFriendRequest !== 'function') return;
                                  var pr = profForSend();
                                  if (!pr.fromContact) {
                                    alert('프로필 연락처를 등록해 주세요.');
                                    return;
                                  }
                                  setActionBusy(true);
                                  fr.sendFriendRequest(firestore, userId, to, pr, {
                                    targetName: outgoingDisplayName(row),
                                    targetContact: outgoingContact(row)
                                  }).then(function () {
                                    return refresh();
                                  }).catch(function (e) {
                                    alert(e && e.message ? e.message : '재요청 실패');
                                  }).finally(function () {
                                    setActionBusy(false);
                                  });
                                }}
                              >
                                다시 요청
                              </button>
                            ) : null}
                            {st === 'rejected' || st === 'cancelled' ? (
                              <button
                                type="button"
                                className="text-sm font-semibold px-2 py-1 rounded border border-slate-300 text-slate-600 bg-white hover:bg-slate-50 whitespace-nowrap shrink-0"
                                disabled={actionBusy}
                                onClick={function () {
                                  var fr = window.openRidingFriendsService || {};
                                  if (typeof fr.deleteFriendRequestForSender !== 'function') return;
                                  setActionBusy(true);
                                  fr.deleteFriendRequestForSender(firestore, userId, to).then(function () {
                                    return refresh();
                                  }).catch(function (e) {
                                    alert(e && e.message ? e.message : '삭제 실패');
                                  }).finally(function () {
                                    setActionBusy(false);
                                  });
                                }}
                              >
                                삭제
                              </button>
                            ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* 4. 나에게 온 요청 */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="bg-violet-100 border-b border-violet-200/60 px-3 py-2.5">
            <h2 className="text-sm font-semibold text-slate-800 m-0">나에게 온 요청</h2>
          </div>
          <div className="p-3 space-y-2">
            {incomingList.length === 0 ? (
              <p className="text-sm text-slate-500 m-0">새 요청이 없습니다.</p>
            ) : (
              <div className="overflow-x-auto -mx-0.5">
                <table className="w-full text-sm text-left border-collapse border border-slate-100 rounded-lg overflow-hidden min-w-[280px]">
                  <thead>
                    <tr className="text-slate-600 bg-violet-50 border-b border-slate-100">
                      <th className="py-2 px-2 font-medium whitespace-nowrap">이름</th>
                      <th className="py-2 px-2 font-medium min-w-[6rem]">연락처</th>
                      <th className="py-2 px-2 font-medium text-center whitespace-nowrap w-[1%]">처리</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incomingList.map(function (row) {
                      var st = String(row.status || '');
                      var from = String(row.fromUid || '');
                      return (
                        <tr key={String(row.id || 'in-' + from)} className="border-b border-slate-50 last:border-b-0 align-middle">
                          <td className="py-2 px-2 font-medium text-slate-800 align-middle">
                            {row.fromDisplayName != null ? String(row.fromDisplayName) : '회원'}
                          </td>
                          <td className="py-2 px-2 text-slate-600 break-all tabular-nums align-middle">{incomingContactForDisplay(row)}</td>
                          <td className="py-2 px-2 text-center align-middle whitespace-nowrap">
                            <div className="inline-flex flex-row flex-nowrap items-center justify-center gap-1 max-w-full">
                              {st === 'pending' || st === 'rejected' ? (
                                <button
                                  type="button"
                                  className="text-sm font-semibold px-2 py-1.5 rounded-md bg-violet-600 text-white hover:bg-violet-700 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                disabled={actionBusy}
                                onClick={function () {
                                  if (!acceptProfMemo.toContact) {
                                    setFriendAcceptDialog({ type: 'needContact' });
                                    return;
                                  }
                                  var fr = window.openRidingFriendsService || {};
                                  if (typeof fr.acceptFriendRequest !== 'function') return;
                                  setActionBusy(true);
                                  fr.acceptFriendRequest(firestore, from, userId, acceptProfMemo)
                                    .then(function () {
                                      setFriendAcceptDialog({ type: 'success', row: row, fromUid: from });
                                    })
                                    .catch(function (e) {
                                      setFriendAcceptDialog({
                                        type: 'error',
                                        message: e && e.message ? String(e.message) : '수락 실패'
                                      });
                                    })
                                    .finally(function () {
                                      setActionBusy(false);
                                    });
                                }}
                              >
                                수락
                              </button>
                            ) : null}
                            {st === 'pending' ? (
                              <button
                                type="button"
                                className="text-sm font-semibold px-2 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                disabled={actionBusy}
                                onClick={function () {
                                  var fr = window.openRidingFriendsService || {};
                                  if (typeof fr.rejectFriendRequest !== 'function') return;
                                  setActionBusy(true);
                                  fr.rejectFriendRequest(firestore, from, userId).then(function () {
                                    return refresh();
                                  }).catch(function (e) {
                                    alert(e && e.message ? e.message : '거절 실패');
                                  }).finally(function () {
                                    setActionBusy(false);
                                  });
                                }}
                              >
                                거절
                              </button>
                            ) : null}
                            {st !== 'pending' && st !== 'rejected' ? (
                              <span className="text-sm text-slate-600">{statusKo(st)}</span>
                            ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {bundle.err ? <p className="text-xs text-red-600 m-0 px-1">{bundle.err}</p> : null}
      </div>

      {friendAcceptDialog ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200060] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-friend-accept-dialog-title"
          onClick={function (ev) {
            if (ev.target !== ev.currentTarget) return;
            if (friendAcceptDialog && friendAcceptDialog.type === 'success') return;
            setFriendAcceptDialog(null);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4 pb-4 border-b border-slate-200">
              <span
                className={
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold border ' +
                  (friendAcceptDialog.type === 'success'
                    ? 'bg-violet-50 text-violet-700 border-violet-200'
                    : 'bg-amber-50 text-amber-700 border-amber-100')
                }
                aria-hidden
              >
                {friendAcceptDialog.type === 'success' ? '✓' : '!'}
              </span>
              <h2
                id="open-riding-friend-accept-dialog-title"
                className="text-base font-bold text-slate-800 m-0 leading-tight"
              >
                {friendAcceptDialog.type === 'success'
                  ? '친구 수락'
                  : friendAcceptDialog.type === 'needContact'
                    ? '안내'
                    : '알림'}
              </h2>
            </div>
            <p className="stelvio-exit-confirm-message text-center m-0">
              {friendAcceptDialog.type === 'success'
                ? '친구수락이 완료되었습니다.'
                : friendAcceptDialog.type === 'needContact'
                  ? '수락 시 상대에게 공개할 연락처가 필요합니다. 프로필에서 등록해 주세요.'
                  : friendAcceptDialog.message || '수락에 실패했습니다.'}
            </p>
            <div className="mt-6 flex justify-center">
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center min-w-[8rem] px-6"
                onClick={function () {
                  setFriendAcceptDialog(function (prev) {
                    if (prev && prev.type === 'success' && prev.row && prev.fromUid) {
                      applyLocalStateAfterAccept(prev.row, prev.fromUid);
                      setFriendsExpanded(true);
                      refresh();
                    }
                    return null;
                  });
                }}
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {friendRemoveConfirm ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200060] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-friend-remove-dialog-title"
          onClick={function (ev) {
            if (ev.target !== ev.currentTarget) return;
            if (actionBusy) return;
            setFriendRemoveConfirm(null);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-7 px-8 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <h2 id="open-riding-friend-remove-dialog-title" className="text-base font-bold text-slate-800 m-0 mb-4 leading-tight">
              친구 삭제
            </h2>
            <p className="stelvio-exit-confirm-message text-center m-0">
              정말 삭제 하시겠습니까?
            </p>
            <div className="mt-6 flex flex-row flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-cancel inline-flex items-center justify-center min-w-[6rem] px-5"
                disabled={actionBusy}
                onClick={function () {
                  if (actionBusy) return;
                  setFriendRemoveConfirm(null);
                }}
              >
                취소
              </button>
              <button
                type="button"
                className="open-riding-action-btn stelvio-exit-confirm-btn stelvio-exit-confirm-btn-ok inline-flex items-center justify-center min-w-[6rem] px-5"
                disabled={actionBusy}
                onClick={function () {
                  if (!friendRemoveConfirm || !friendRemoveConfirm.friendUid) return;
                  var fr = window.openRidingFriendsService || {};
                  if (typeof fr.removeRegisteredFriend !== 'function') return;
                  setActionBusy(true);
                  fr.removeRegisteredFriend(firestore, userId, friendRemoveConfirm.friendUid)
                    .then(function () {
                      setFriendRemoveConfirm(null);
                      return refresh();
                    })
                    .catch(function (e) {
                      alert(e && e.message ? e.message : '삭제 실패');
                    })
                    .finally(function () {
                      setActionBusy(false);
                    });
                }}
              >
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 사이트 전체 관리자(grade=1) 판정 — 모든 클럽에서 블랭킷으로 관리자. 클럽 목록 화면처럼
 * 특정 클럽 하나로 좁힐 수 없는 컨텍스트(전체 대기 목록 노출 등)는 이 판정만 쓴다. */
function openRidingGroupsIsAdminGrade() {
  var g =
    typeof window !== 'undefined' && typeof window.getLoginUserGrade === 'function' ? window.getLoginUserGrade() : null;
  return !!(typeof window !== 'undefined' && typeof window.isStelvioAdminGrade === 'function' && window.isStelvioAdminGrade(g));
}

/** 클럽 부관리자(grade=3) 판정 — 해당 클럽에 본인이 가입(members에 존재)돼 있을 때만 관리자로
 * 취급한다(가입하지 않은 클럽에서는 비활성). members 배열이 있는 클럽 상세 화면 전용 헬퍼.
 * @param {Array} members 클럽 members 목록
 * @param {string} userId 현재 로그인 uid
 */
function openRidingGroupsIsSubAdminForMembers(members, userId) {
  var uid = String(userId || '').trim();
  if (!uid) return false;
  var g =
    typeof window !== 'undefined' && typeof window.getLoginUserGrade === 'function' ? window.getLoginUserGrade() : null;
  if (String(g == null ? '' : g).trim() !== '3') return false;
  return (members || []).some(function (m) {
    return String((m && m.userId) || '') === uid;
  });
}

/** 클럽 상세 화면에서 쓰는 관리자 판정 — 사이트 관리자(grade=1, 모든 클럽) 또는 클럽 부관리자
 * (grade=3, 본인이 가입된 클럽에 한함) 둘 중 하나면 관리자로 취급. */
function openRidingGroupsIsAdminForGroup(members, userId) {
  return openRidingGroupsIsAdminGrade() || openRidingGroupsIsSubAdminForMembers(members, userId);
}

/** 소모임(그룹) 목록 — 승인/대기 필터·좌측 생성 FAB(맨 위로 버튼과 동일 bottom, 항상 표시) */
function OpenRidingGroupsList(props) {
  var firestore = props.firestore;
  var userId = props.userId || '';
  var clubCategory = props.clubCategory || 'CYCLE';
  var joinRequestCountMap = props.joinRequestCountMap || {};
  var crewInviteCountMap = props.crewInviteCountMap || {};
  var hostedInCrewCountMap = props.hostedInCrewCountMap || {};
  var onOpenDetail = props.onOpenDetail || function () {};
  var onCreate = props.onCreate || function () {};
  var _rows = useState([]);
  var rows = _rows[0];
  var setRows = _rows[1];
  var _loading = useState(true);
  var loading = _loading[0];
  var setLoading = _loading[1];
  var _filterText = useState('');
  var filterText = _filterText[0];
  var setFilterText = _filterText[1];
  var _owp = useState({});
  var ownerProfiles = _owp[0];
  var setOwnerProfiles = _owp[1];
  /* 내가 실제 멤버(수락 완료)로 가입된 그룹 ID 집합 */
  var _myMemberIds = useState(new Set());
  var myMemberGroupIds = _myMemberIds[0];
  var setMyMemberGroupIds = _myMemberIds[1];
  var isAdmin = openRidingGroupsIsAdminGrade();
  var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
  var GROUP_ST = gs.GROUP_STATUS || { PENDING: 'PENDING', APPROVED: 'APPROVED' };
  var moimCopy = getOpenRidingMoimCopy(clubCategory);

  var ownerUidsKey = useMemo(
    function () {
      var u = {};
      rows.forEach(function (g) {
        var o = String(g.createdBy || '').trim();
        if (o) u[o] = true;
      });
      return Object.keys(u)
        .sort()
        .join('\u0000');
    },
    [rows]
  );

  useEffect(
    function () {
      if (!ownerUidsKey) {
        setOwnerProfiles({});
        return;
      }
      var uids = ownerUidsKey.split('\u0000').filter(Boolean);
      if (typeof window === 'undefined' || typeof window.getUserByUid !== 'function') {
        setOwnerProfiles({});
        return;
      }
      var cancelled = false;
      Promise.all(
        uids.map(function (uid) {
          return window
            .getUserByUid(uid)
            .then(function (row) {
              return { uid: uid, row: row };
            })
            .catch(function () {
              return { uid: uid, row: null };
            });
        })
      ).then(function (pairs) {
        if (cancelled) return;
        var next = {};
        pairs.forEach(function (p) {
          next[p.uid] = p.row;
        });
        setOwnerProfiles(next);
      });
      return function () {
        cancelled = true;
      };
    },
    [ownerUidsKey]
  );

  var filteredRows = useMemo(
    function () {
      var base = rows;
      if (typeof gs.filterRidingGroupsByCategory === 'function') {
        base = gs.filterRidingGroupsByCategory(rows, clubCategory, isAdmin);
      } else {
        var want = String(clubCategory || 'CYCLE').toUpperCase() === 'RUN' ? 'RUN' : 'CYCLE';
        var rgCat =
          typeof window !== 'undefined' &&
          window.ridingGroupCategory &&
          typeof window.ridingGroupCategory.filterRidingGroupsByBoardCategory === 'function';
        if (rgCat) {
          base = window.ridingGroupCategory.filterRidingGroupsByBoardCategory(rows, want);
        } else {
          base = (rows || []).filter(function (g) {
            var gc = g && g.category != null ? String(g.category).trim().toUpperCase() : 'CYCLE';
            return (gc || 'CYCLE') === want;
          });
        }
      }
      var q = String(filterText || '')
        .trim()
        .toLowerCase();
      if (!q) return base;
      return base.filter(function (g) {
        if (String(g.name || '').toLowerCase().indexOf(q) >= 0) return true;
        var ouid = String(g.createdBy || '').toLowerCase();
        if (ouid.indexOf(q) >= 0) return true;
        var op = ownerProfiles[String(g.createdBy || '')];
        var oname = op ? openRidingFirestoreUserDisplayName(op).toLowerCase() : '';
        return oname.indexOf(q) >= 0;
      });
    },
    [rows, filterText, ownerProfiles, clubCategory, isAdmin, gs]
  );

  /* 목록 정렬: 1) 내가 방장인 클럽/크루 2) 내가 가입한 클럽/크루 3) 나머지 — 각 구간 내에서는 가나다순 */
  var sortedFilteredRows = useMemo(
    function () {
      var uid = String(userId || '');
      function tier(g) {
        if (uid && String(g.createdBy || '') === uid) return 0;
        var gid = String(g.id || g.groupId || '');
        if (gid && myMemberGroupIds.has(gid)) return 1;
        return 2;
      }
      return filteredRows.slice().sort(function (a, b) {
        var ta = tier(a);
        var tb = tier(b);
        if (ta !== tb) return ta - tb;
        return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
      });
    },
    [filteredRows, myMemberGroupIds, userId]
  );

  useEffect(
    function () {
      if (!firestore || typeof gs.subscribeRidingGroups !== 'function') return;
      setLoading(true);
      return gs.subscribeRidingGroups(firestore, isAdmin, function (list) {
        setRows(Array.isArray(list) ? list : []);
        setLoading(false);
      }, userId);
    },
    [firestore, isAdmin, userId]
  );

  /*
   * 각 그룹의 members/{userId} 문서를 직접 구독 → 수락 완료 여부 판별
   * joinRequests(신청 대기)는 members 문서가 없으므로 false 반환
   * 탈퇴 후에는 members 문서가 삭제되므로 즉시 false로 업데이트
   */
  var rowsIdsKey = useMemo(
    function () {
      return rows.map(function (g) { return String(g.id || ''); }).filter(Boolean).sort().join('\0');
    },
    [rows]
  );

  useEffect(
    function () {
      var groupIds = rows.map(function (g) { return String(g.id || ''); }).filter(Boolean);
      if (!firestore || !userId || !groupIds.length) {
        setMyMemberGroupIds(new Set());
        return;
      }
      if (typeof gs.subscribeUserGroupMemberships !== 'function') {
        setMyMemberGroupIds(new Set());
        return;
      }
      return gs.subscribeUserGroupMemberships(firestore, userId, groupIds, function (memberIds) {
        setMyMemberGroupIds(memberIds instanceof Set ? memberIds : new Set());
      });
    },
    [firestore, userId, rowsIdsKey]
  );

  useEffect(
    function () {
      var scrollEl = document.querySelector('#openRidingRoomScreen .open-riding-app-body');
      if (!scrollEl) return;
      function onScroll() {
        if (typeof window.refreshGlobalBackToTopState === 'function') window.refreshGlobalBackToTopState();
      }
      onScroll();
      scrollEl.addEventListener('scroll', onScroll, { passive: true });
      return function () {
        scrollEl.removeEventListener('scroll', onScroll);
      };
    },
    []
  );

  function regionLine(regions) {
    var arr = Array.isArray(regions) ? regions : [];
    if (!arr.length) return '-';
    return arr
      .map(function (r) {
        return formatOpenRidingRegionShort(r);
      })
      .join(' · ');
  }

  return (
    <div
      className="relative w-full max-w-lg mx-auto text-left box-border"
      style={{
        /* 스크롤 끝에서도 + 버튼·하단 네비에 가리지 않도록 (FAB bottom과 동일 토큰) */
        paddingBottom:
          'calc(4.5rem + (2 * var(--open-riding-glass-nav-inner-fixed-height)) + env(safe-area-inset-bottom, 0px))'
      }}
    >
      <div className="w-full mb-3 box-border">
        <input
          type="search"
          enterKeyHint="search"
          className="open-riding-group-search-input w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm box-border"
          placeholder={moimCopy.groupsSearchPlaceholder}
          value={filterText}
          onChange={function (e) {
            setFilterText(e.target.value);
          }}
        />
      </div>
      <ul className="space-y-2">
        {!firestore ? (
          <li className="text-sm text-slate-500">연결 오류</li>
        ) : loading && rows.length === 0 ? (
          <li>
            <div className="open-riding-loading-wrap">
              <div className="open-riding-loading-spinner" />
              <p className="open-riding-loading-text">{moimCopy.groupsListTitle} 불러오는 중...</p>
            </div>
          </li>
        ) : sortedFilteredRows.length === 0 ? (
          <li className="text-sm text-slate-500 rounded-xl border border-slate-200 bg-white px-3 py-6 text-center">
            {rows.length === 0 ? '표시할 클럽이 없습니다.' : '검색 결과가 없습니다.'}
          </li>
        ) : (
          sortedFilteredRows.map(function (g) {
            var st = String(g.status || '');
            var pending = st === GROUP_ST.PENDING;
            var name = g.name != null ? String(g.name) : '';
            var photo = g.photoUrl != null ? String(g.photoUrl) : '';
            var isHost = userId && String(g.createdBy || '') === String(userId);
            /* 수락 완료된 가입 멤버 (방장 제외, 가입 신청만 한 경우 해당 없음) */
            var isApprovedMember = !isHost && userId && myMemberGroupIds.has(String(g.id));
            var groupIsPublic = g.isPublic !== false;
            return (
              <li key={g.id}>
                <button
                  type="button"
                  className="open-riding-action-btn open-riding-group-list-row-btn w-full flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-3 text-left shadow-sm hover:bg-slate-50/90 transition box-border"
                  onClick={function () {
                    onOpenDetail(g.id);
                  }}
                >
                  <span className="relative shrink-0 inline-flex">
                    <span className="inline-flex h-14 w-14 shrink-0 aspect-square items-center justify-center rounded-full ring-2 ring-violet-200 overflow-hidden bg-gradient-to-br from-violet-50 to-slate-100 box-border">
                      {photo ? (
                        <img src={photo} alt="" className="h-full w-full object-cover object-center" loading="lazy" decoding="async" />
                      ) : (
                        <span className="text-lg font-bold text-violet-700">{name ? name.charAt(0) : 'G'}</span>
                      )}
                    </span>
                    {pending && (isAdmin || isHost) ? (
                      <span
                        className="absolute -bottom-0.5 -right-0.5 z-[1] box-border flex flex-col items-center justify-center rounded-full bg-amber-500 text-white font-extrabold border-2 border-white shadow leading-none pointer-events-none select-none"
                        style={{
                          width: '2.625rem',
                          height: '2.625rem',
                          fontSize: 'clamp(8px, 2.4vw, 10px)',
                          lineHeight: 1.05,
                          paddingTop: 1,
                          paddingBottom: 1
                        }}
                        role="status"
                        aria-label="승인 대기"
                      >
                        <span className="block">승인</span>
                        <span className="block">대기</span>
                      </span>
                    ) : null}
                    {/* 우측 상단(2시 방향): 가입 요청 + 모임 초대 합산 — 모임 초대가 하나라도 있으면
                        녹색, 순수 가입신청 대기뿐이면 보라색(네비바 클럽 탭 배지와 동일한 로직) */}
                    {(function () {
                      var joinCnt = joinRequestCountMap[g.id] || 0;
                      var inviteCnt = crewInviteCountMap[g.id] || 0;
                      var total = joinCnt + inviteCnt;
                      if (total <= 0) return null;
                      var isWide = total >= 10;
                      var colorClass = inviteCnt > 0 ? 'bg-emerald-600' : 'bg-violet-600';
                      var label =
                        (joinCnt > 0 ? '가입 요청 ' + joinCnt + '건 ' : '') +
                        (inviteCnt > 0 ? '모임 초대 ' + inviteCnt + '건' : '');
                      return (
                        <span
                          className={'absolute flex items-center justify-center rounded-full text-white font-bold border-4 border-white shadow pointer-events-none leading-none ' + colorClass}
                          style={{
                            width: isWide ? 'auto' : '32px',
                            minWidth: '32px',
                            height: '32px',
                            fontSize: total > 99 ? 9 : (total > 9 ? 11 : 13),
                            paddingLeft: isWide ? 4 : 0,
                            paddingRight: isWide ? 4 : 0,
                            top: '2px',
                            right: '0px',
                            transform: 'translate(30%, -20%)'
                          }}
                          aria-label={label.trim()}
                        >
                          {total > 99 ? '99+' : total}
                        </span>
                      );
                    })()}
                    {/* 4시 방향: 이 크루 상세에서 내가 주최한 모임 건수(보라색 원) */}
                    {(function () {
                      var hostedCnt = hostedInCrewCountMap[g.id];
                      if (!hostedCnt || hostedCnt <= 0) return null;
                      var isWide = hostedCnt >= 10;
                      return (
                        <span
                          className="absolute flex items-center justify-center rounded-full bg-violet-600 text-white font-bold border-4 border-white shadow pointer-events-none leading-none"
                          style={{
                            width: isWide ? 'auto' : '32px',
                            minWidth: '32px',
                            height: '32px',
                            fontSize: hostedCnt > 99 ? 9 : (hostedCnt > 9 ? 11 : 13),
                            paddingLeft: isWide ? 4 : 0,
                            paddingRight: isWide ? 4 : 0,
                            bottom: '2px',
                            right: '0px',
                            transform: 'translate(30%, 20%)'
                          }}
                          aria-label={'내가 주최한 모임 ' + hostedCnt + '건'}
                        >
                          {hostedCnt > 99 ? '99+' : hostedCnt}
                        </span>
                      );
                    })()}
                    {/* 10시 방향: 내 역할 (방장 / 수락 완료 가입) */}
                    {(isHost || isApprovedMember) ? (
                      <span
                        className={'absolute flex items-center justify-center rounded-full text-white border-4 border-white shadow pointer-events-none ' + (isHost ? 'bg-violet-600' : 'bg-emerald-600')}
                        style={{ width: '32px', height: '32px', top: '2px', left: '0px', transform: 'translate(-30%, -20%)' }}
                        aria-label={isHost ? '내가 방장' : moimCopy.groupsLegendJoined}
                      >
                        <svg className="block" width={18} height={18} viewBox="0 0 12 12" fill="none" aria-hidden="true">
                          <path d="M2.5 6L5 8.5L9.5 3.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-slate-900 text-[15px] min-w-0">
                      <span className="inline-flex items-center gap-0.5 max-w-full min-w-0 align-middle">
                        <span className="truncate min-w-0">{name || '이름 없음'}</span>
                        {!groupIsPublic ? (
                          <img
                            src="assets/img/private.svg"
                            alt=""
                            className="open-riding-group-private-badge shrink-0 object-contain"
                            aria-hidden="true"
                            decoding="async"
                          />
                        ) : null}
                      </span>
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5 truncate">
                      {regionLine(g.regions)}
                      <span className="text-slate-300 mx-1">·</span>
                      {g.memberCount != null ? String(g.memberCount) : '0'}명
                      <span className="text-slate-300 mx-1">·</span>
                      <span className={groupIsPublic ? 'text-emerald-600' : 'text-slate-400'}>
                        {groupIsPublic ? '공개' : '비공개'}
                      </span>
                      {g.isPaid ? (
                        <>
                          <span className="text-slate-300 mx-1">·</span>
                          <span className="text-amber-600 font-semibold">멤버쉽</span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
              </li>
            );
          })
        )}
      </ul>

      {userId ? (
        <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[10px] sm:text-[11px] text-slate-600 leading-snug px-1">
          <div className="flex gap-2 items-center min-w-0">
            <span className="inline-flex items-center justify-center rounded-full bg-violet-600 text-white ring-1 ring-white/90 shadow-sm shrink-0" style={{ width: '13px', height: '13px' }} aria-hidden="true">
              <svg className="block" width={8} height={8} viewBox="0 0 12 12" fill="none">
                <path d="M2.5 6L5 8.5L9.5 3.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="font-semibold text-slate-700 min-w-0">내가 방장</span>
          </div>
          <div className="flex gap-2 items-center min-w-0">
            <span className="inline-flex items-center justify-center rounded-full bg-emerald-600 text-white ring-1 ring-white/90 shadow-sm shrink-0" style={{ width: '13px', height: '13px' }} aria-hidden="true">
              <svg className="block" width={8} height={8} viewBox="0 0 12 12" fill="none">
                <path d="M2.5 6L5 8.5L9.5 3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="font-semibold text-slate-700 min-w-0">{moimCopy.groupsLegendJoined}</span>
          </div>
        </div>
      ) : null}

      {/* 클럽·크루 생성(+) 버튼은 상단 헤더 제목 우측(OpenRidingRoomApp)으로 이동 (2026-10) */}
    </div>
  );
}

/** 소모임 생성·수정 폼 */
function OpenRidingGroupForm(props) {
  var firestore = props.firestore;
  var storage = props.storage;
  var userId = props.userId || '';
  var editGroupId = props.editGroupId || '';
  var clubCategoryProp = props.clubCategory || '';
  var onCancel = props.onCancel || function () {};
  var onSaved = props.onSaved || function () {};
  var isEdit = !!editGroupId;
  var koreaList = getKoreaRegionGroupsResolved();
  var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
  var defaultCategory =
    typeof gs.normalizeRidingGroupCategory === 'function'
      ? gs.normalizeRidingGroupCategory(clubCategoryProp)
      : String(clubCategoryProp || '').toUpperCase() === 'RUN'
        ? 'RUN'
        : typeof gs.resolveRidingGroupCategoryFromActiveSport === 'function'
          ? gs.resolveRidingGroupCategoryFromActiveSport()
          : 'CYCLE';
  var _cat = useState(defaultCategory);
  var category = _cat[0];
  var setCategory = _cat[1];
  var _sido = useState('');
  var sidoPick = _sido[0];
  var setSidoPick = _sido[1];
  var _dist = useState('');
  var distPick = _dist[0];
  var setDistPick = _dist[1];
  var _regions = useState([]);
  var regions = _regions[0];
  var setRegions = _regions[1];
  var _name = useState('');
  var name = _name[0];
  var setName = _name[1];
  var _intro = useState('');
  var intro = _intro[0];
  var setIntro = _intro[1];
  var _pub = useState(true);
  var isPublic = _pub[0];
  var setPublic = _pub[1];
  var _paid = useState(false);
  var isPaid = _paid[0];
  var setPaid = _paid[1];
  var _liveRoomCode = useState('');
  var liveTrainingRoomCode = _liveRoomCode[0];
  var setLiveTrainingRoomCode = _liveRoomCode[1];
  var _liveRoomName = useState('');
  var liveTrainingRoomName = _liveRoomName[0];
  var setLiveTrainingRoomName = _liveRoomName[1];
  var _liveRoomList = useState({ items: [], loading: false, loaded: false });
  var liveRoomList = _liveRoomList[0];
  var setLiveRoomList = _liveRoomList[1];
  var _pw = useState('');
  var joinPw = _pw[0];
  var setJoinPw = _pw[1];
  var _photoUrl = useState('');
  var photoUrl = _photoUrl[0];
  var setPhotoUrl = _photoUrl[1];
  var _photoFile = useState(null);
  var photoFile = _photoFile[0];
  var setPhotoFile = _photoFile[1];
  var _photoPreview = useState('');
  var photoPreview = _photoPreview[0];
  var setPhotoPreview = _photoPreview[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  var _loaded = useState(!isEdit);
  var loaded = _loaded[0];
  var setLoaded = _loaded[1];
  var _editCreatedBy = useState('');
  var editGroupCreatedBy = _editCreatedBy[0];
  var setEditGroupCreatedBy = _editCreatedBy[1];

  useEffect(
    function () {
      if (!isEdit) {
        setCategory(defaultCategory);
      }
    },
    [defaultCategory, isEdit]
  );

  var districtsForSido = useMemo(
    function () {
      var i;
      for (i = 0; i < koreaList.length; i++) {
        if (koreaList[i].sido === sidoPick) return koreaList[i].districts || [];
      }
      return [];
    },
    [koreaList, sidoPick]
  );

  useEffect(
    function () {
      if (!photoFile) {
        setPhotoPreview('');
        return;
      }
      var u = URL.createObjectURL(photoFile);
      setPhotoPreview(u);
      return function () {
        URL.revokeObjectURL(u);
      };
    },
    [photoFile]
  );

  useEffect(
    function () {
      if (!isEdit || !firestore || !editGroupId) {
        setLoaded(true);
        return;
      }
      setLoaded(false);
      var cancelled = false;
      if (typeof gs.fetchRidingGroupById !== 'function') {
        setLoaded(true);
        return;
      }
      gs
        .fetchRidingGroupById(firestore, editGroupId)
        .then(function (doc) {
          if (cancelled || !doc) return;
          setName(doc.name != null ? String(doc.name) : '');
          setIntro(doc.intro != null ? String(doc.intro) : '');
          setPublic(doc.isPublic !== false);
          setPaid(doc.isPaid === true);
          setLiveTrainingRoomCode(doc.liveTrainingRoomCode != null ? String(doc.liveTrainingRoomCode) : '');
          setLiveTrainingRoomName(doc.liveTrainingRoomName != null ? String(doc.liveTrainingRoomName) : '');
          setJoinPw(doc.joinPassword != null ? String(doc.joinPassword) : '');
          setRegions(Array.isArray(doc.regions) ? doc.regions.map(function (x) { return String(x); }) : []);
          setPhotoUrl(doc.photoUrl != null ? String(doc.photoUrl) : '');
          setPhotoFile(null);
          setCategory(
            typeof gs.normalizeRidingGroupCategory === 'function'
              ? gs.normalizeRidingGroupCategory(doc.category)
              : doc.category != null && String(doc.category).trim().toUpperCase() === 'RUN'
                ? 'RUN'
                : 'CYCLE'
          );
          setEditGroupCreatedBy(doc.createdBy != null ? String(doc.createdBy) : '');
        })
        .catch(function () {})
        .finally(function () {
          if (!cancelled) setLoaded(true);
        });
      return function () {
        cancelled = true;
      };
    },
    [firestore, editGroupId, isEdit]
  );

  /** Live Training Rooms 목록(그룹 훈련 > Live Training Rooms = Firestore training_rooms) —
   * 클럽에 연결할 방을 고를 때 사용. trainingRoomManager.js의 전역 조회 함수를 재사용. */
  function loadLiveTrainingRoomList() {
    if (typeof window === 'undefined' || typeof window.fetchTrainingRoomsForClubPicker !== 'function') {
      setLiveRoomList({ items: [], loading: false, loaded: true });
      return;
    }
    setLiveRoomList(function (prev) { return Object.assign({}, prev, { loading: true }); });
    window.fetchTrainingRoomsForClubPicker().then(function (rooms) {
      setLiveRoomList({ items: Array.isArray(rooms) ? rooms : [], loading: false, loaded: true });
    }).catch(function () {
      setLiveRoomList({ items: [], loading: false, loaded: true });
    });
  }

  useEffect(
    function () {
      loadLiveTrainingRoomList();
    },
    []
  );

  function addRegion() {
    var label = resolveOpenRidingFullRegionLabel(sidoPick, distPick, districtsForSido);
    if (!label) return;
    if (regions.indexOf(label) >= 0) {
      setSidoPick('');
      setDistPick('');
      return;
    }
    setRegions(regions.concat([label]));
    setSidoPick('');
    setDistPick('');
  }

  function removeRegion(r) {
    setRegions(regions.filter(function (x) {
      return x !== r;
    }));
  }

  function payloadFromForm(urlOverride) {
    var url = urlOverride != null ? urlOverride : photoUrl;
    return {
      name: name.trim(),
      regions: regions,
      intro: intro.trim(),
      isPublic: isPublic,
      isPaid: isPaid,
      liveTrainingRoomCode: liveTrainingRoomCode,
      liveTrainingRoomName: liveTrainingRoomName,
      joinPassword: joinPw,
      photoUrl: url || null,
      category:
        typeof gs.normalizeRidingGroupCategory === 'function'
          ? gs.normalizeRidingGroupCategory(category)
          : String(category || 'CYCLE').toUpperCase() === 'RUN'
            ? 'RUN'
            : 'CYCLE'
    };
  }

  function submitCreate() {
    if (!firestore || !userId) return;
    if (!window.confirm('관리자 승인 후 리스트에 노출됩니다. 지금 저장할까요?')) return;
    if (typeof gs.createRidingGroupPending !== 'function') return;
    setBusy(true);
    gs
      .createRidingGroupPending(firestore, userId, payloadFromForm(null))
      .then(function (newId) {
        var chain = Promise.resolve();
        if (photoFile && storage && typeof gs.uploadRidingGroupCover === 'function') {
          chain = gs.uploadRidingGroupCover(storage, newId, photoFile).then(function (url) {
            return gs.updateRidingGroupByOwner(firestore, userId, newId, payloadFromForm(url));
          });
        }
        return chain.then(function () {
          alert('저장되었습니다. 관리자 승인 후 목록에 노출됩니다.');
          onSaved(newId);
        });
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '저장 실패');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function submitEdit() {
    if (!firestore || !userId || !editGroupId) return;
    if (typeof gs.updateRidingGroupByOwner !== 'function') return;
    setBusy(true);
    var id = editGroupId;
    var asAdmin =
      openRidingGroupsIsAdminGrade() &&
      editGroupCreatedBy &&
      String(editGroupCreatedBy) !== String(userId);
    var updateFn =
      asAdmin && typeof gs.updateRidingGroupByAdmin === 'function'
        ? gs.updateRidingGroupByAdmin
        : gs.updateRidingGroupByOwner;
    var chain = Promise.resolve();
    if (photoFile && storage && typeof gs.uploadRidingGroupCover === 'function') {
      chain = gs.uploadRidingGroupCover(storage, id, photoFile).then(function (url) {
        return updateFn(firestore, userId, id, payloadFromForm(url));
      });
    } else {
      chain = updateFn(firestore, userId, id, payloadFromForm());
    }
    chain
      .then(function () {
        onSaved(id);
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '수정 실패');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  if (!loaded) {
    return (
      <div className="flex justify-center py-16">
        <span
          className="inline-block h-10 w-10 rounded-full border-[3px] border-violet-200 border-t-violet-600 animate-spin"
          style={{ animationDuration: '0.85s' }}
          role="status"
          aria-label="불러오는 중"
        />
      </div>
    );
  }

  return (
    <div className="open-riding-create-form-root w-full max-w-lg mx-auto space-y-3 pb-28 text-sm text-slate-700">
      <div>
        <label className="text-xs text-slate-500 block mb-1">그룹명 (최대 24자)</label>
        <input
          type="text"
          className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
          maxLength={24}
          value={name}
          onChange={function (e) {
            setName(e.target.value);
          }}
        />
      </div>
      <div>
        <label className="text-xs text-slate-500 block mb-1">카테고리</label>
        <div className="flex gap-2" role="radiogroup" aria-label="클럽 카테고리">
          {['CYCLE', 'RUN'].map(function (cat) {
            var active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                role="radio"
                aria-checked={active}
                className={
                  'flex-1 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors ' +
                  (active
                    ? 'border-violet-500 bg-violet-50 text-violet-800 shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-violet-200')
                }
                onClick={function () {
                  setCategory(cat);
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <label className="text-xs text-slate-500 block mb-1">활동 지역</label>
        <div className="flex gap-1 flex-wrap items-center">
          <select
            className="flex-1 min-w-[120px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
            aria-label="시·도"
            value={sidoPick}
            onChange={function (e) {
              setSidoPick(e.target.value);
              setDistPick('');
            }}
          >
            <option value="">시·도</option>
            {koreaList.map(function (g) {
              return (
                <option key={g.sido} value={g.sido}>
                  {g.sido}
                </option>
              );
            })}
          </select>
          <select
            className="flex-1 min-w-[120px] rounded-lg border border-slate-200 px-2 py-1 text-sm bg-white"
            aria-label="구·군"
            value={distPick}
            disabled={!sidoPick || !districtsForSido.length}
            onChange={function (e) {
              setDistPick(e.target.value);
            }}
          >
            <option value="">{!sidoPick ? '시·도 먼저' : !districtsForSido.length ? '구·군 없음' : '구·군'}</option>
            {districtsForSido.map(function (d) {
              return (
                <option key={d} value={d}>
                  {d}
                </option>
              );
            })}
          </select>
          <button type="button" className="rounded-lg bg-violet-600 text-white px-3 py-1 text-sm shrink-0 hover:bg-violet-700" onClick={addRegion}>
            추가
          </button>
        </div>
        <ul className="mt-2 flex flex-wrap gap-1">
          {regions.map(function (r) {
            return (
              <li key={r}>
                <button
                  type="button"
                  className="text-xs bg-white border border-slate-200 rounded-full px-2 py-0.5"
                  onClick={function () {
                    removeRegion(r);
                  }}
                >
                  {r} ×
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div>
        <label className="text-xs text-slate-500 block mb-1">그룹 사진</label>
        <div className="flex items-center gap-3 flex-wrap">
          <span className="inline-flex h-20 w-20 rounded-full ring-2 ring-violet-200 overflow-hidden bg-slate-100 items-center justify-center shrink-0">
            {photoFile && photoPreview ? (
              <img src={photoPreview} alt="" className="h-full w-full object-cover" />
            ) : photoUrl ? (
              <img src={photoUrl} alt="" className="h-full w-full object-cover" decoding="async" />
            ) : (
              <span className="text-xs text-slate-400">없음</span>
            )}
          </span>
          <input
            type="file"
            accept="image/*"
            className="text-xs max-w-[12rem]"
            onChange={function (e) {
              var f = e.target.files && e.target.files[0];
              setPhotoFile(f || null);
            }}
          />
        </div>
      </div>
      <div>
        <label className="text-xs text-slate-500 block mb-1">소개 (최대 500자)</label>
        <textarea
          className="w-full min-h-[120px] rounded-xl border border-slate-200 px-3 py-2 text-sm resize-y"
          maxLength={500}
          value={intro}
          onChange={function (e) {
            setIntro(e.target.value);
          }}
        />
      </div>
      <div className="flex items-center gap-2">
        <label className="text-sm text-slate-800">공개 그룹</label>
        <input
          type="checkbox"
          className="h-4 w-4 accent-violet-600"
          checked={isPublic}
          onChange={function (e) {
            setPublic(e.target.checked);
          }}
        />
      </div>
      <div className="flex items-center gap-2">
        <label className="text-sm text-slate-800">멤버쉽 그룹</label>
        <input
          type="checkbox"
          className="h-4 w-4 accent-violet-600"
          checked={isPaid}
          onChange={function (e) {
            setPaid(e.target.checked);
          }}
        />
      </div>
      {isPaid ? (
        <p className="text-[11px] text-slate-500 -mt-2">
          멤버쉽 그룹으로 설정하면 가입 승인 시 만료일(가입 기간)을 지정해야 하며, 기간이 지난 회원은
          모임 생성 등 클럽 콘텐츠 이용이 제한됩니다. 체크하지 않으면 기간 제한 없는 자유로운 클럽으로
          동작합니다.
        </p>
      ) : null}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-xs text-slate-500">Live Training Room 선택</label>
          <button
            type="button"
            className="text-[11px] font-semibold text-violet-700 disabled:opacity-40"
            disabled={liveRoomList.loading}
            onClick={loadLiveTrainingRoomList}
          >
            {liveRoomList.loading ? '불러오는 중…' : '목록 새로고침'}
          </button>
        </div>
        <select
          className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm bg-white"
          value={liveTrainingRoomCode}
          onChange={function (e) {
            var code = e.target.value;
            setLiveTrainingRoomCode(code);
            var picked = liveRoomList.items.find(function (r) {
              return String(r.id) === code;
            });
            setLiveTrainingRoomName(picked ? String(picked.title || '') : '');
          }}
        >
          <option value="">선택 안 함</option>
          {liveTrainingRoomCode &&
          !liveRoomList.items.some(function (r) { return String(r.id) === liveTrainingRoomCode; }) ? (
            <option value={liveTrainingRoomCode}>{liveTrainingRoomName || liveTrainingRoomCode}</option>
          ) : null}
          {liveRoomList.items.map(function (r) {
            return (
              <option key={r.id} value={r.id}>
                {r.title || '(이름 없음)'}
              </option>
            );
          })}
        </select>
        {liveRoomList.loaded && liveRoomList.items.length === 0 ? (
          <p className="text-[11px] text-slate-400 mt-1 m-0">등록된 Live Training Room이 없습니다.</p>
        ) : null}
        {liveTrainingRoomCode ? (
          <button
            type="button"
            className="mt-2 w-full py-2 rounded-lg border border-violet-300 text-violet-700 text-sm font-medium hover:bg-violet-50"
            onClick={function () {
              if (typeof window !== 'undefined' && typeof window.enterTrainingRoomSessionById === 'function') {
                window.enterTrainingRoomSessionById(liveTrainingRoomCode);
              }
            }}
          >
            지금 입장하기 — {liveTrainingRoomName || liveTrainingRoomCode}
          </button>
        ) : null}
        <p className="text-[11px] text-slate-500 mt-1 m-0 leading-snug">
          선택한 방은 이 클럽의 그룹세션 상세 화면에서 워크아웃 그래프를 클릭했을 때(참석자·오늘
          날짜인 경우) 바로 연결됩니다.
        </p>
      </div>
      {!isPublic ? (
        <div>
          <label className="text-xs text-slate-500 block mb-1">가입 비밀번호 (4자 이상)</label>
          <input
            type="password"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            maxLength={32}
            value={joinPw}
            placeholder="비공개 시 필수"
            autoComplete="new-password"
            onChange={function (e) {
              setJoinPw(e.target.value);
            }}
          />
        </div>
      ) : null}

      <div className="open-riding-bottom-actions open-riding-group-form-footer fixed left-0 right-0 pt-2 bg-[rgba(255,255,255,0.97)] border-t border-slate-200/90 backdrop-blur-[6px]">
        <div className="w-[94%] mx-auto flex gap-2">
          {isEdit ? (
            <>
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl border border-slate-300 bg-white text-slate-800 font-medium"
                disabled={busy}
                onClick={onCancel}
              >
                취소
              </button>
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl bg-violet-600 text-white font-medium hover:bg-violet-700"
                disabled={busy}
                onClick={submitEdit}
              >
                {busy ? '처리 중…' : '수정'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl border border-slate-300 bg-white text-slate-800 font-medium"
                disabled={busy}
                onClick={onCancel}
              >
                취소
              </button>
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-w-0 h-11 rounded-xl bg-violet-600 text-white font-medium hover:bg-violet-700"
                disabled={busy}
                onClick={submitCreate}
              >
                {busy ? '처리 중…' : '클럽 생성'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function openRidingFirestoreUserDisplayName(userRow) {
  if (!userRow || typeof userRow !== 'object') return '';
  var n = userRow.name != null ? String(userRow.name).trim() : '';
  if (n) return n;
  var d = userRow.displayName != null ? String(userRow.displayName).trim() : '';
  return d || '';
}

function openRidingFirestoreUserProfileImageUrl(userRow) {
  if (!userRow || typeof userRow !== 'object') return '';
  var u = userRow.profileImageUrl || userRow.photoURL || userRow.avatarUrl || '';
  return String(u || '').trim();
}

function openRidingDefaultProfileImg() {
  return (typeof window !== 'undefined' &&
    typeof window.STELVIO_DEFAULT_PROFILE_IMAGE_URL === 'string' &&
    window.STELVIO_DEFAULT_PROFILE_IMAGE_URL)
    ? window.STELVIO_DEFAULT_PROFILE_IMAGE_URL
    : 'assets/img/profile-placeholder.svg';
}

/** 소모임 상세 + 멤버 + 가입·승인 */
function OpenRidingGroupDetailView(props) {
  var firestore = props.firestore;
  var userId = props.userId || '';
  var groupId = props.groupId || '';
  var onBack = props.onBack || function () {};
  var onEdit = props.onEdit || function () {};
  var onCreateRide = props.onCreateRide || function () {};
  var moimCopy = props.moimCopy || getOpenRidingMoimCopy('CYCLE');
  var _g = useState(null);
  var grp = _g[0];
  var setGrp = _g[1];
  var _mem = useState([]);
  var members = _mem[0];
  var setMembers = _mem[1];
  var _busy = useState(false);
  var busy = _busy[0];
  var setBusy = _busy[1];
  /** 탈퇴 처리 중 — 멤버 리스트가 새로고침되어 탈퇴가 반영될 때까지 버튼에 진행 중 스피너 표시 */
  var _leaving = useState(false);
  var leaving = _leaving[0];
  var setLeaving = _leaving[1];
  var _pw = useState('');
  var joinPw = _pw[0];
  var setJoinPw = _pw[1];
  var _detailReady = useState(false);
  var detailReady = _detailReady[0];
  var setDetailReady = _detailReady[1];
  var _mp = useState({});
  var memberProfiles = _mp[0];
  var setMemberProfiles = _mp[1];
  var _to = useState(false);
  var transferOpen = _to[0];
  var setTransferOpen = _to[1];
  var _ts = useState('');
  var transferSearch = _ts[0];
  var setTransferSearch = _ts[1];
  var _tsb = useState(false);
  var transferSearchBusy = _tsb[0];
  var setTransferSearchBusy = _tsb[1];
  var _tcand = useState([]);
  var transferCandidates = _tcand[0];
  var setTransferCandidates = _tcand[1];
  var _terr = useState('');
  var transferErr = _terr[0];
  var setTransferErr = _terr[1];
  var _jr = useState([]);
  var joinRequests = _jr[0];
  var setJoinRequests = _jr[1];
  var _mjr = useState(null);
  var myJoinRequest = _mjr[0];
  var setMyJoinRequest = _mjr[1];
  /** 가입 신청 수락/거절 확인 모달 (WebView에서 window.confirm 미동작 대비) */
  var _jConfirm = useState(null);
  var joinActionConfirm = _jConfirm[0];
  var setJoinActionConfirm = _jConfirm[1];
  /** 수락/거절 처리 중인 신청 건 — 멤버 리스트가 새로고침될 때까지 해당 행 버튼에 진행 중 스피너 표시 */
  var _jabItem = useState(null);
  var joinActionBusyItem = _jabItem[0];
  var setJoinActionBusyItem = _jabItem[1];
  var _deleteConfirmOpen = useState(false);
  var deleteConfirmOpen = _deleteConfirmOpen[0];
  var setDeleteConfirmOpen = _deleteConfirmOpen[1];
  var _avatarZoom = useState(null);
  var avatarZoom = _avatarZoom[0];
  var setAvatarZoom = _avatarZoom[1];
  /** 가입 기간(만료일) 설정 캘린더 모달 — target: {mode:'joinRequest'|'directEdit', uid} */
  var _expModal = useState(null);
  var expiryModalTarget = _expModal[0];
  var setExpiryModalTarget = _expModal[1];
  var _expY = useState(function () { return new Date().getFullYear(); });
  var expiryModalYear = _expY[0];
  var setExpiryModalYear = _expY[1];
  var _expM = useState(function () { return new Date().getMonth() + 1; });
  var expiryModalMonth = _expM[0];
  var setExpiryModalMonth = _expM[1];
  /** 가입 신청별로 "기간" 버튼에서 미리 골라둔 만료일(수락 시 서버가 이 값을 요구) */
  var _jrExp = useState({});
  var joinRequestExpiryPick = _jrExp[0];
  var setJoinRequestExpiryPick = _jrExp[1];
  var _expBusy = useState(false);
  var expiryModalBusy = _expBusy[0];
  var setExpiryModalBusy = _expBusy[1];
  var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};

  function joinRequestApplicantUid(j) {
    return String((j && (j.userId || j.id)) || '').trim();
  }

  function getGroupService() {
    return (typeof window !== 'undefined' && window.openRidingGroupService) || gs || {};
  }

  function refreshGroupDetailListsAfterJoinModeration() {
    var svc = getGroupService();
    var tasks = [];
    if (typeof svc.fetchRidingGroupMembersList === 'function') {
      tasks.push(
        svc.fetchRidingGroupMembersList(firestore, groupId).then(function (list) {
          setMembers(Array.isArray(list) ? list : []);
        })
      );
    }
    if (typeof svc.fetchRidingGroupJoinRequestsList === 'function') {
      tasks.push(
        svc.fetchRidingGroupJoinRequestsList(firestore, groupId).then(function (list) {
          setJoinRequests(Array.isArray(list) ? list : []);
        })
      );
    }
    if (typeof svc.fetchRidingGroupById === 'function') {
      tasks.push(
        svc.fetchRidingGroupById(firestore, groupId).then(function (doc) {
          if (doc) setGrp(doc);
        })
      );
    }
    return Promise.all(tasks);
  }
  var GROUP_ST = gs.GROUP_STATUS || { PENDING: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED' };
  // 사이트 관리자(grade=1)는 모든 클럽에서, 클럽 부관리자(grade=3)는 본인이 가입된 이 클럽에서만 관리자.
  var isAdmin = openRidingGroupsIsAdminForGroup(members, userId);

  var memberUidsKey = useMemo(
    function () {
      var set = {};
      members.forEach(function (m) {
        var u = String(m.userId || '').trim();
        if (u) set[u] = true;
      });
      joinRequests.forEach(function (j) {
        var u = joinRequestApplicantUid(j);
        if (u) set[u] = true;
      });
      return Object.keys(set)
        .sort()
        .join('\u0000');
    },
    [members, joinRequests]
  );

  var memberUidSet = useMemo(
    function () {
      var set = {};
      members.forEach(function (m) {
        var u = String(m.userId || '').trim();
        if (u) set[u] = true;
      });
      return set;
    },
    [members]
  );

  useEffect(
    function () {
      if (!memberUidsKey) {
        setMemberProfiles({});
        return;
      }
      var uids = memberUidsKey.split('\u0000').filter(Boolean);
      if (typeof window === 'undefined' || typeof window.getUserByUid !== 'function') {
        setMemberProfiles({});
        return;
      }
      var cancelled = false;
      setMemberProfiles({});
      /* 크루 전체 인원의 프로필을 Promise.all로 한 번에 기다렸다가 반영하면, 그중 한 명만
         네트워크가 느려도(또는 인원이 많아도) 전원의 사진 갱신이 가장 느린 그 사람만큼
         지연됐다(체감 ~10초) — 완료되는 즉시 개별 반영해서 먼저 끝난 멤버부터 바로 최신
         사진이 보이게 한다(2026-08). */
      uids.forEach(function (uid) {
        window
          .getUserByUid(uid)
          .then(function (row) {
            if (cancelled) return;
            setMemberProfiles(function (prev) {
              var next = Object.assign({}, prev);
              next[uid] = row;
              return next;
            });
          })
          .catch(function () {
            if (cancelled) return;
            setMemberProfiles(function (prev) {
              var next = Object.assign({}, prev);
              next[uid] = null;
              return next;
            });
          });
      });
      return function () {
        cancelled = true;
      };
    },
    [memberUidsKey]
  );

  /* 상세 문서·멤버·가입신청은 예전엔 각각 독립된 15초 폴링이었다 — 셋 다 사실상
   * getRidingGroupForRead 한 응답 안의 필드일 뿐이라, 매 tick마다 같은 데이터를 최대 3번
   * 중복 요청하고 있었다(휴대폰 발열 점검, 2026-09). 그룹ID가 바뀔 때만 화면을 초기화하고,
   * 실제 폴링은 하나로 합친 subscribeRidingGroupDetailBundle 한 곳에서만 수행한다. */
  useEffect(
    function () {
      setDetailReady(false);
      setGrp(null);
      setMembers([]);
      setJoinRequests([]);
    },
    [groupId]
  );

  var grpJoinReqSig = grp ? String(grp.status || '') + ':' + String(grp.createdBy || '') : '';
  var wantGroupJoinRequestsInBundle = !!(
    grp &&
    String(grp.status || '') === GROUP_ST.APPROVED &&
    (String(grp.createdBy || '') === String(userId) || isAdmin)
  );

  useEffect(
    function () {
      if (!firestore || !groupId || typeof gs.subscribeRidingGroupDetailBundle !== 'function') return undefined;
      return gs.subscribeRidingGroupDetailBundle(firestore, groupId, wantGroupJoinRequestsInBundle, function (payload) {
        setGrp(payload && payload.group != null ? payload.group : null);
        setMembers(payload && Array.isArray(payload.members) ? payload.members : []);
        setJoinRequests(payload && Array.isArray(payload.joinRequests) ? payload.joinRequests : []);
        setDetailReady(true);
      });
    },
    [firestore, groupId, wantGroupJoinRequestsInBundle]
  );

  useEffect(
    function () {
      if (!firestore || !groupId || !userId || typeof gs.subscribeRidingGroupMyJoinRequest !== 'function') {
        return undefined;
      }
      if (!grp || String(grp.status || '') !== GROUP_ST.APPROVED) {
        setMyJoinRequest(null);
        return undefined;
      }
      return gs.subscribeRidingGroupMyJoinRequest(firestore, groupId, userId, function (row) {
        setMyJoinRequest(row);
      });
    },
    [firestore, groupId, userId, grpJoinReqSig]
  );

  var isMember = useMemo(
    function () {
      var uid = String(userId);
      return members.some(function (m) {
        return String(m.userId || '') === uid;
      });
    },
    [members, userId]
  );

  var isOwner = grp && String(grp.createdBy || '') === String(userId);
  var isMember = !!(
    userId &&
    members.some(function (m) {
      return String((m && m.userId) || '') === String(userId);
    })
  );

  /** 개인PT 쿠폰 수(멤버 uid → 개수) — 방장·관리자·부관리자만 조회·수정(아바타 팝업) */
  var _ptCoupons = useState({});
  var ptCouponMap = _ptCoupons[0];
  var setPtCouponMap = _ptCoupons[1];
  var canManagePtCoupons = !!(isOwner || isAdmin);
  useEffect(
    function () {
      if (!canManagePtCoupons || !groupId) return undefined;
      var cancelled = false;
      clubPtRpc('fn_club_pt_coupons', { p_group_id: String(groupId) })
        .then(function (res) {
          if (cancelled || !res || res.success !== true) return;
          var map = {};
          (res.members || []).forEach(function (m) { if (m && m.userId) map[String(m.userId)] = Number(m.coupons) || 0; });
          setPtCouponMap(map);
        })
        .catch(function () {});
      return function () { cancelled = true; };
    },
    [canManagePtCoupons, groupId]
  );

  function changePtCoupons(uid, next) {
    var key = String(uid);
    var prev = Number(ptCouponMap[key]) || 0;
    var value = Math.max(0, Math.min(9999, Math.floor(Number(next) || 0)));
    if (value === prev) return;
    setPtCouponMap(function (m) { var o = Object.assign({}, m); o[key] = value; return o; });
    clubPtRpc('fn_set_club_pt_coupons', { p_group_id: String(groupId), p_user_uid: key, p_coupons: value })
      .then(function (res) {
        if (!res || res.success !== true) throw new Error((res && res.error) || '쿠폰 수를 저장하지 못했습니다.');
      })
      .catch(function (e) {
        setPtCouponMap(function (m) { var o = Object.assign({}, m); o[key] = prev; return o; });
        if (typeof window.showToast === 'function') window.showToast((e && e.message) || '쿠폰 수를 저장하지 못했습니다.');
      });
  }

  /** 가입 기간(만료일) 게이팅 — 만료된 회원은 모임 생성 등 클럽 콘텐츠 이용 제한, 하단에 "연장하기" 노출 */
  var myMembership = useMemo(
    function () {
      if (!userId) return null;
      return (
        members.find(function (m) {
          return String((m && m.userId) || '') === String(userId);
        }) || null
      );
    },
    [members, userId]
  );
  /** 무료(공개) 클럽은 기간 개념이 없는 자유로운 클럽 — 멤버쉽 그룹만 만료일로 게이팅한다. */
  var isGroupPaid = !!(grp && grp.isPaid);
  var isMembershipActive = !!(
    !isGroupPaid ||
    !myMembership ||
    !myMembership.membershipExpiresAt ||
    String(myMembership.membershipExpiresAt).slice(0, 10) >= getTodaySeoulYmd()
  );
  var createdByUid = grp ? String(grp.createdBy || '') : '';
  var nonOwnerMemberCount = useMemo(
    function () {
      if (!createdByUid) return 0;
      return members.filter(function (m) {
        return String(m.userId || '') !== createdByUid;
      }).length;
    },
    [members, createdByUid]
  );
  var applicantCountExcludingMembers = useMemo(
    function () {
      if (!grp || String(grp.status || '') !== GROUP_ST.APPROVED) return 0;
      return joinRequests.length;
    },
    [grp, joinRequests]
  );
  var ownerHasMemberDoc = useMemo(
    function () {
      if (!userId || !createdByUid) return false;
      return members.some(function (m) {
        return String(m.userId || '') === String(userId) && String(m.userId || '') === createdByUid;
      });
    },
    [members, userId, createdByUid]
  );
  var canDeletePendingGroup = useMemo(
    function () {
      if (!isOwner) return false;
      if (!grp || String(grp.status || '') !== GROUP_ST.PENDING) return false;
      if (nonOwnerMemberCount !== 0) return false;
      if (applicantCountExcludingMembers !== 0) return false;
      if (!ownerHasMemberDoc) return false;
      return true;
    },
    [grp, isOwner, nonOwnerMemberCount, applicantCountExcludingMembers, ownerHasMemberDoc]
  );

  function displayNameForMember(m) {
    var uid = String(m.userId || '');
    var row = memberProfiles[uid];
    var fromProf = row ? openRidingFirestoreUserDisplayName(row) : '';
    if (fromProf) return fromProf;
    var n = m.displayName != null ? String(m.displayName).trim() : '';
    if (n) return n;
    return uid.length > 4 ? '라이더 …' + uid.slice(-4) : '라이더';
  }

  /** 비공개 설정 사용자인지 — 랭킹보드 stelvioRankingIsPrivateRow와 동일한 판정(true/'true'/1/'1' 허용) */
  function isPrivateGroupMember(uid) {
    var row = memberProfiles[String(uid || '')];
    if (!row) return false;
    var v = row.is_private;
    return v === true || v === 'true' || v === 1 || v === '1';
  }

  /** 첫 글자 + '**' 마스킹 — 랭킹보드 stelvioRankingPrivateMaskedDisplayName과 동일 규칙 */
  function maskPrivateMemberName(raw) {
    if (typeof window.stelvioRankingPrivateMaskedDisplayName === 'function') {
      return window.stelvioRankingPrivateMaskedDisplayName(raw);
    }
    return raw && raw.length >= 2 ? raw.charAt(0) + '**' : '**';
  }

  function photoForMember(m) {
    var uid = String(m.userId || '');
    var row = memberProfiles[uid];
    var u = row ? openRidingFirestoreUserProfileImageUrl(row) : '';
    if (u) return u;
    var mimg = m.profileImageUrl != null ? String(m.profileImageUrl).trim() : '';
    return mimg || openRidingDefaultProfileImg();
  }

  var sortedMembersForDisplay = useMemo(
    function () {
      return sortOpenRidingGroupMembersForDisplay(members, createdByUid, displayNameForMember);
    },
    [members, memberProfiles, createdByUid]
  );

  /* 멤버 리스트 순위 필터(항목·성별·카테고리) — 러닝 크루는 랭킹보드와 동일한 데이터 함수
     (window.runningRankingCrewTab, window.runningRankingApi)를 재사용한다. 클럽(CYCLE)은
     랭킹보드 클럽탭 로직(stelvioGroupTabBuildMergedForGid 등)이 화면 전용 module-private
     상태에 강하게 결합돼 있어 재사용이 불가능해, 동일한 항목→값 매핑을 따르는 독립 로직
     (window.openRidingCycleClubRanking)을 새로 작성했다. 둘 다 화면·탭 상태와는 완전히
     분리된 순수 fetch/계산 함수라 여기서 독립적으로 호출 가능하다. */
  var isRunGroup = !!moimCopy.isRun;
  var isCycleGroup = !isRunGroup;
  var showRankFilter = isRunGroup || isCycleGroup;
  var rankMetricOptions = isRunGroup
    ? (window.runningRankingConfig && window.runningRankingConfig.CREW_METRIC_OPTIONS) || []
    : [
        /* 클럽 챌린지 미션 달성도 순위(수행률 40% + 달성 점수 60%) — 클럽 상세 전용 항목, 맨 위 + 기본 선택 */
        { value: 'mission', label: '미션' }
      ].concat((window.openRidingCycleClubRanking && window.openRidingCycleClubRanking.METRIC_OPTIONS) || []);
  var _missionBoard = useState(null);
  var missionBoard = _missionBoard[0];
  var setMissionBoard = _missionBoard[1];
  /* 기본 항목: 멤버십 클럽 = 미션, 일반 클럽 = GC (2026-10-03). 클럽 정보가 늦게 오면 그때 맞추되, 사용자가 고른 뒤에는 유지 */
  var _rankMetric = useState(function () { return isRunGroup ? 'overall' : isGroupPaid ? 'mission' : 'gc'; });
  var rankMetric = _rankMetric[0];
  var setRankMetric = _rankMetric[1];
  var rankMetricUserPickedRef = useRef(false);
  useEffect(function () {
    if (isRunGroup || rankMetricUserPickedRef.current || !grp) return;
    setRankMetric(isGroupPaid ? 'mission' : 'gc');
  }, [isGroupPaid, !!grp, isRunGroup]);
  var _rankGender = useState('all');
  var rankGender = _rankGender[0];
  var setRankGender = _rankGender[1];
  var _rankCategory = useState('Supremo');
  var rankCategory = _rankCategory[0];
  var setRankCategory = _rankCategory[1];
  var _rankPaceDistance = useState('1k');
  var rankPaceDistance = _rankPaceDistance[0];
  var setRankPaceDistance = _rankPaceDistance[1];
  var _leaderboardRows = useState([]);
  var rankLeaderboardRows = _leaderboardRows[0];
  var setRankLeaderboardRows = _leaderboardRows[1];
  var _rankMovement = useState(null);
  var rankMovementInfo = _rankMovement[0];
  var setRankMovementInfo = _rankMovement[1];
  var _rankByCategory = useState(null);
  var rankByCategory = _rankByCategory[0];
  var setRankByCategory = _rankByCategory[1];
  /** 아바타 오버레이(GC·주간TSS·최근 30일 거리·독주) — 4개 항목 각각 별도 fetch 결과 */
  var _rankAllMetrics = useState(null);
  var rankAllMetricsByCategory = _rankAllMetrics[0];
  var setRankAllMetricsByCategory = _rankAllMetrics[1];
  var _rankLoading = useState(false);
  var rankLoading = _rankLoading[0];
  var setRankLoading = _rankLoading[1];
  /* 랭킹보드 종합탭과 동일 — 항목이 '종합'일 때만 멤버별 1k~20k 구간 페이스 펼쳐보기 토글 */
  var _showOverallSegments = useState(false);
  var showOverallSegments = _showOverallSegments[0];
  var setShowOverallSegments = _showOverallSegments[1];

  useEffect(
    function () {
      if (!isRunGroup) return undefined;
      var api = typeof window !== 'undefined' ? window.runningRankingApi : null;
      if (!api || typeof api.fetchLeaderboard !== 'function') return undefined;
      var cancelled = false;
      setRankLoading(true);
      api.fetchLeaderboard({}).then(
        function (res) {
          if (cancelled) return;
          setRankLoading(false);
          if (!res || !res.success) return;
          setRankLeaderboardRows(Array.isArray(res.rows) ? res.rows : []);
          setRankMovementInfo({
            rankMovementByKey: res.rankMovementByKey || {},
            rankMovementSource: res.rankMovementSource || '',
            rankMovementAsOfSeoul: res.rankMovementAsOfSeoul || '',
            leaderboardSource: res.leaderboardSource || '',
            leaderboardAsOfSeoul: res.leaderboardAsOfSeoul || ''
          });
        },
        function () {
          if (!cancelled) setRankLoading(false);
        }
      );
      return function () {
        cancelled = true;
      };
    },
    [isRunGroup]
  );

  useEffect(
    function () {
      if (!isCycleGroup || rankMetric === 'mission') return undefined;
      var api = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
      if (!api || typeof api.fetchClubRanking !== 'function') return undefined;
      var cancelled = false;
      setRankLoading(true);
      api.fetchClubRanking({ metric: rankMetric, gender: rankGender }).then(
        function (json) {
          if (cancelled) return;
          setRankLoading(false);
          if (!json) return;
          setRankByCategory(json.byCategory || null);
        },
        function () {
          if (!cancelled) setRankLoading(false);
        }
      );
      return function () {
        cancelled = true;
      };
    },
    [isCycleGroup, rankMetric, rankGender]
  );

  /* 항목 '미션' — 진행 중 클럽 미션의 달성도 순위(서버 getClubMission leaderboard) */
  useEffect(
    function () {
      if (!isCycleGroup || rankMetric !== 'mission') return undefined;
      var svc = (typeof window !== 'undefined' && window.openRidingGroupService) || {};
      if (!groupId || typeof svc.fetchClubMission !== 'function') return undefined;
      var cancelled = false;
      setRankLoading(true);
      svc.fetchClubMission(groupId).then(
        function (res) {
          if (cancelled) return;
          setRankLoading(false);
          setMissionBoard(res || { mission: null, leaderboard: [] });
        },
        function () {
          if (cancelled) return;
          setRankLoading(false);
          setMissionBoard({ mission: null, leaderboard: [], error: true });
        }
      );
      return function () {
        cancelled = true;
      };
    },
    [isCycleGroup, rankMetric, groupId]
  );

  /* 아바타 확대 오버레이용 — GC·주간TSS·최근 30일 거리·독주 4개 항목을 선택된 탭과 무관하게 병렬로
     받아둔다. getPeakPowerRanking은 duration(항목)별 응답이 분리돼 있어 한 번의 fetch로는 이 4개를
     동시에 얻을 수 없다(2026-08). */
  useEffect(
    function () {
      if (!isCycleGroup) return undefined;
      var api = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
      if (!api || typeof api.fetchClubRanking !== 'function') return undefined;
      var cancelled = false;
      var metrics = ['gc', 'tss', 'personal_dist', 'personal_speed'];
      Promise.all(
        metrics.map(function (m) {
          return api.fetchClubRanking({ metric: m, gender: rankGender }).then(
            function (json) {
              return json && json.byCategory ? json.byCategory : null;
            },
            function () {
              return null;
            }
          );
        })
      ).then(function (results) {
        if (cancelled) return;
        var next = {};
        metrics.forEach(function (m, idx) {
          next[m] = results[idx];
        });
        setRankAllMetricsByCategory(next);
      });
      return function () {
        cancelled = true;
      };
    },
    [isCycleGroup, rankGender]
  );

  var memberRankedList = useMemo(
    function () {
      var ranked;
      if (isRunGroup) {
        var crewApi = typeof window !== 'undefined' ? window.runningRankingCrewTab : null;
        if (!crewApi || typeof crewApi.buildCrewMemberRankedList !== 'function') return null;
        var mv = rankMovementInfo || {};
        ranked = crewApi.buildCrewMemberRankedList(rankLeaderboardRows, members, {
          metric: rankMetric,
          gender: rankGender,
          category: rankCategory,
          paceDistance: rankPaceDistance,
          movement: mv
        });
      } else if (isCycleGroup && rankMetric === 'mission') {
        if (!missionBoard) return null;
        var memberByUid = {};
        (members || []).forEach(function (m) {
          var mid = m && (m.userId || m.uid || m.id) ? String(m.userId || m.uid || m.id) : '';
          if (mid) memberByUid[mid] = m;
        });
        ranked = [];
        (missionBoard.leaderboard || []).forEach(function (row) {
          var m = row && row.uid ? memberByUid[String(row.uid)] : null;
          if (!m) return; // 탈퇴 등으로 현재 멤버가 아닌 기록은 멤버 리스트에 표시하지 않음
          ranked.push(
            Object.assign({}, m, {
              firebaseUid: String(row.uid),
              socialUserId: String(row.uid),
              value: Number(row.total) || 0,
              /* 성장 보너스(FTP W/kg 향상)가 있으면 점수 옆에 함께 표시 */
              valueLabel: (Number(row.total) || 0).toFixed(1) + (Number(row.growthBonus) > 0 ? ' (성장+' + Number(row.growthBonus).toFixed(1) + ')' : ''),
              missionGrowthBonus: Number(row.growthBonus) || 0,
              missionCompleted: row.completed,
              missionCompletionRate: row.completionRate,
              boardRank: row.rank,
              rank: row.rank,
              rankChange: null,
              _groupRole: m.role || 'member'
            })
          );
        });
        /* 서버 순위(동점 규칙 포함) 순서를 유지하고, 현재 멤버끼리 1위부터 다시 매김 */
        ranked.forEach(function (item, idx) { item._crewRank = idx + 1; });
        /* 아바타 상세의 GC·주간TSS·최근 30일 거리·독주 값(다른 항목 목록과 동일) */
        var cycleApiM = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
        if (cycleApiM && typeof cycleApiM.attachAllMetricsToItems === 'function') {
          cycleApiM.attachAllMetricsToItems(ranked, rankAllMetricsByCategory, rankCategory);
        }
      } else if (isCycleGroup) {
        var cycleApi = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
        if (!cycleApi || typeof cycleApi.buildClubMemberRankedList !== 'function' || !rankByCategory) return null;
        ranked = cycleApi.buildClubMemberRankedList(rankByCategory, members, {
          metric: rankMetric,
          category: rankCategory,
          allMetricsByCategory: rankAllMetricsByCategory
        });
      } else {
        return null;
      }
      /* buildCrewMemberRankedList/buildClubMemberRankedList는 선택한 필터에 해당하는 유효
         점수가 없는 멤버를 목록에서 아예 제외한다 — 요청대로 "숨기지 않고 맨 후순위에 -로
         표기"하려면 빠진 멤버를 직접 찾아 순위·항목값을 '-'로 채운 플레이스홀더로 뒤에 붙여야
         한다. */
      var rankedUidSet = {};
      ranked.forEach(function (it) {
        if (!it) return;
        if (it.userId != null) rankedUidSet[String(it.userId)] = true;
        if (it.firebaseUid != null) rankedUidSet[String(it.firebaseUid)] = true;
        if (it.socialUserId != null) rankedUidSet[String(it.socialUserId)] = true;
      });
      var leftover = (members || []).filter(function (m) {
        var mid = m && (m.userId || m.uid || m.id) ? String(m.userId || m.uid || m.id) : '';
        return mid && !rankedUidSet[mid];
      });
      var placeholders = leftover.map(function (m) {
        var mid = String(m.userId || m.uid || m.id);
        return {
          userId: mid,
          firebaseUid: mid,
          socialUserId: mid,
          name: displayNameForMember(m),
          profileUrl: photoForMember(m),
          value: -1,
          valueLabel: '-',
          rank: null,
          boardRank: null,
          rankChange: null,
          _groupRole: m.role || 'member',
          _crewRank: null
        };
      });
      /* 미션 항목: 미션 기록이 없는 멤버도 아바타 상세에 GC 등 값 표시 */
      if (isCycleGroup && rankMetric === 'mission') {
        var cycleApiP = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
        if (cycleApiP && typeof cycleApiP.attachAllMetricsToItems === 'function') {
          cycleApiP.attachAllMetricsToItems(placeholders, rankAllMetricsByCategory, rankCategory);
        }
      }
      /* 값 없는 멤버(플레이스홀더)는 순위 없이 맨 뒤에 붙되, 그 안에서는 이름 가나다순 정렬 */
      placeholders.sort(function (a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
      });
      return ranked.concat(placeholders);
    },
    [
      isRunGroup,
      isCycleGroup,
      rankLeaderboardRows,
      rankByCategory,
      rankAllMetricsByCategory,
      members,
      rankMetric,
      rankGender,
      rankCategory,
      rankPaceDistance,
      rankMovementInfo,
      missionBoard
    ]
  );

  function openGroupDetailAvatarZoom(src, name, rankInfo, memberUid) {
    var s = src != null ? String(src).trim() : '';
    if (!s) return;
    setAvatarZoom({
      src: s,
      name: name != null ? String(name).trim() : '',
      rank: rankInfo || null,
      uid: memberUid ? String(memberUid).trim() : ''
    });
  }

  function renderGroupDetailClickableAvatar(photo, displayName, btnClass, rankInfo, memberUid) {
    var src = photo != null ? String(photo).trim() : '';
    if (!src) return null;
    var nm = displayName != null ? String(displayName).trim() : '';
    var isHeader =
      btnClass && String(btnClass).indexOf('open-riding-group-detail-avatar-btn') >= 0;
    var btnCls = isHeader
      ? 'open-riding-action-btn open-riding-group-avatar-btn open-riding-group-detail-avatar-btn stelvio-rank-avatar-btn shrink-0 ' +
        btnClass
      : 'open-riding-action-btn open-riding-group-member-avatar-btn inline-flex shrink-0 rounded-full overflow-hidden ring-1 ring-indigo-300/90 bg-slate-100';
    return (
      <button
        type="button"
        className={btnCls}
        aria-label={nm ? nm + ' 프로필 사진 보기' : '프로필 사진 보기'}
        onClick={function (e) {
          e.preventDefault();
          e.stopPropagation();
          openGroupDetailAvatarZoom(src, nm, rankInfo, memberUid);
        }}
      >
        <img
          className="stelvio-rank-avatar-img"
          src={src}
          alt=""
          decoding="async"
          onError={function (e) {
            e.currentTarget.onerror = null;
            var def = openRidingDefaultProfileImg();
            if (e.currentTarget.src !== def) e.currentTarget.src = def;
          }}
        />
      </button>
    );
  }

  useEffect(
    function () {
      if (!avatarZoom) return undefined;
      function onKey(ev) {
        if (ev.key === 'Escape') setAvatarZoom(null);
      }
      document.addEventListener('keydown', onKey);
      return function () {
        document.removeEventListener('keydown', onKey);
      };
    },
    [avatarZoom]
  );

  /* 아바타 확대 오버레이는 #openRidingRoomScreen 내부(position:relative; z-index:0 스택 컨텍스트)에서
     렌더되는데, 전역 맨 위로 가기 버튼(#globalBackToTopBtn, z-index:9999)은 그 스택 컨텍스트
     바깥의 형제 요소라 오버레이의 z-index가 아무리 커도 버튼이 그 위에 그대로 떠 보인다(2026-08).
     오버레이가 열려 있는 동안만 버튼을 직접 숨긴다. */
  useEffect(
    function () {
      var btn = document.getElementById('globalBackToTopBtn');
      if (!btn) return undefined;
      if (avatarZoom) {
        btn.classList.add('stelvio-hidden-for-avatar-zoom');
        return function () {
          btn.classList.remove('stelvio-hidden-for-avatar-zoom');
        };
      }
      return undefined;
    },
    [avatarZoom]
  );

  function displayNameForJoinRequest(j) {
    var uid = joinRequestApplicantUid(j);
    var row = memberProfiles[uid];
    var fromProf = row ? openRidingFirestoreUserDisplayName(row) : '';
    if (fromProf) return fromProf;
    var n = j.displayName != null ? String(j.displayName).trim() : '';
    if (n) return n;
    return uid.length > 4 ? '라이더 …' + uid.slice(-4) : '라이더';
  }

  function photoForJoinRequest(j) {
    var uid = joinRequestApplicantUid(j);
    var row = memberProfiles[uid];
    var u = row ? openRidingFirestoreUserProfileImageUrl(row) : '';
    if (u) return u;
    var mimg = j.profileImageUrl != null ? String(j.profileImageUrl).trim() : '';
    return mimg || openRidingDefaultProfileImg();
  }

  function maskTransferContact(contact) {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (typeof fr.maskContactPrivacy === 'function') {
      return fr.maskContactPrivacy(contact);
    }
    return String(contact || '').trim() ? '****' : '-';
  }

  function openTransferModal() {
    setTransferSearch('');
    setTransferCandidates([]);
    setTransferErr('');
    setTransferOpen(true);
  }

  function runTransferSearch() {
    var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
    if (!firestore || typeof fr.searchUsersForFriendRequest !== 'function') {
      setTransferErr('검색을 사용할 수 없습니다.');
      return;
    }
    var term = String(transferSearch || '').trim();
    if (!term) {
      setTransferErr('이름 또는 연락처를 입력해 주세요.');
      return;
    }
    setTransferSearchBusy(true);
    setTransferErr('');
    fr
      .searchUsersForFriendRequest(firestore, term, userId)
      .then(function (res) {
        var rows = (res && Array.isArray(res.rows) && res.rows) || [];
        var my = String(userId);
        var filtered = rows.filter(function (r) {
          var u = String(r.uid || '').trim();
          return u && u !== my && memberUidSet[u];
        });
        setTransferCandidates(filtered);
        if (!filtered.length) {
          setTransferErr('검색된 회원 중 이 그룹에 속한 다른 멤버가 없습니다.');
        }
      })
      .catch(function (e) {
        setTransferCandidates([]);
        setTransferErr(e && e.message ? String(e.message) : '검색 실패');
      })
      .finally(function () {
        setTransferSearchBusy(false);
      });
  }

  function confirmTransferToCandidate(c) {
    if (!c || !c.uid || !firestore || !userId || !groupId) return;
    if (!memberUidSet[String(c.uid)]) {
      alert('이 그룹 멤버에게만 방장을 이관할 수 있습니다.');
      return;
    }
    var nm = c.name != null ? String(c.name).trim() : '해당 회원';
    if (!window.confirm(nm + '님에게 방장 권한을 이관할까요?\n확인 후에는 새 방장만 그룹 정보를 수정할 수 있습니다.')) return;
    if (typeof gs.transferRidingGroupOwnership !== 'function') {
      alert('이관 기능을 사용할 수 없습니다. 앱을 새로고침한 뒤 다시 시도해 주세요.');
      return;
    }
    setBusy(true);
    gs
      .transferRidingGroupOwnership(firestore, String(userId), String(groupId), String(c.uid))
      .then(function () {
        setTransferOpen(false);
        setTransferCandidates([]);
        setTransferSearch('');
        setTransferErr('');
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '이관에 실패했습니다.');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function profileHintsForJoin() {
    var pr = getOpenRidingProfileDefaults();
    var cu =
      typeof window !== 'undefined' && window.currentUser
        ? window.currentUser
        : (function () {
            try {
              return JSON.parse(localStorage.getItem('currentUser') || 'null');
            } catch (e) {
              return null;
            }
          })();
    var img = '';
    if (cu) {
      img =
        (cu.profileImageUrl && String(cu.profileImageUrl)) ||
        (cu.photoURL && String(cu.photoURL)) ||
        (cu.avatarUrl && String(cu.avatarUrl)) ||
        '';
    }
    return { displayName: pr.hostName || '', profileImageUrl: img || null };
  }

  function doJoin() {
    if (!firestore || !userId || !groupId) return;
    if (typeof gs.joinRidingGroup !== 'function') return;
    setBusy(true);
    gs
      .joinRidingGroup(firestore, userId, groupId, joinPw, profileHintsForJoin())
      .then(function () {
        setJoinPw('');
        /* 실제 가입신청 구독(subscribeRidingGroupMyJoinRequest)이 반영되기 전까지 버튼이
           잠깐 다시 활성화되어 보이는 깜빡임을 막기 위해, 성공 즉시 낙관적으로 표시 전환 —
           구독이 갱신되면 실제 row로 덮어써진다. */
        setMyJoinRequest(function (prev) {
          return prev || { optimistic: true };
        });
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '가입 실패');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function doLeave() {
    if (!firestore || !userId || !groupId) return;
    if (!window.confirm('이 그룹에서 탈퇴할까요?')) return;
    if (typeof gs.leaveRidingGroup !== 'function') return;
    setBusy(true);
    setLeaving(true);
    gs
      .leaveRidingGroup(firestore, userId, groupId)
      .then(function () {
        if (typeof gs.fetchRidingGroupMembersList !== 'function') return undefined;
        return gs.fetchRidingGroupMembersList(firestore, groupId).then(function (list) {
          setMembers(Array.isArray(list) ? list : []);
        });
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '탈퇴 실패');
      })
      .finally(function () {
        setBusy(false);
        setLeaving(false);
      });
  }

  function openJoinActionConfirm(action, applicantUid, displayName) {
    var uid = String(applicantUid || '').trim();
    if (!uid) {
      alert('신청자 정보를 확인할 수 없습니다.');
      return;
    }
    setJoinActionConfirm({
      action: action === 'reject' ? 'reject' : 'approve',
      uid: uid,
      name: displayName != null ? String(displayName) : '신청자'
    });
  }

  function runJoinActionConfirm() {
    var pending = joinActionConfirm;
    if (!pending || !pending.uid) return;
    setJoinActionConfirm(null);
    if (pending.action === 'reject') doRejectJoinRequest(pending.uid);
    else doApproveJoinRequest(pending.uid);
  }

  /** "기간" 버튼(가입 신청)·아바타 팝업 아이콘(기존 멤버) 공용 — 캘린더 모달을 연다 */
  function openExpiryModalFor(mode, uid, currentYmd) {
    var base = currentYmd ? new Date(String(currentYmd).slice(0, 10) + 'T12:00:00') : new Date();
    if (isNaN(base.getTime())) base = new Date();
    setExpiryModalYear(base.getFullYear());
    setExpiryModalMonth(base.getMonth() + 1);
    setExpiryModalTarget({ mode: mode, uid: uid });
  }

  function closeExpiryModal() {
    if (expiryModalBusy) return;
    setExpiryModalTarget(null);
  }

  /** 캘린더에서 날짜 선택 — mode에 따라 "가입 신청 기간 미리 지정" 또는 "기존 멤버 기간 즉시 수정" */
  function handleExpiryDateSelect(ymd) {
    if (!expiryModalTarget) return;
    var mode = expiryModalTarget.mode;
    var uid = expiryModalTarget.uid;
    if (mode === 'joinRequest') {
      setJoinRequestExpiryPick(function (prev) {
        var next = Object.assign({}, prev);
        next[uid] = ymd;
        return next;
      });
      setExpiryModalTarget(null);
      var svc = getGroupService();
      if (typeof svc.setRidingGroupJoinRequestExpiry === 'function' && firestore && userId && groupId) {
        // 새로고침해도 유지되도록 서버에도 즉시 반영 — 실패해도 로컬 상태로 수락 진행은 가능.
        svc.setRidingGroupJoinRequestExpiry(firestore, String(userId), String(groupId), uid, ymd).catch(function () {});
      }
      return;
    }
    setExpiryModalBusy(true);
    var svc2 = getGroupService();
    if (typeof svc2.updateRidingGroupMemberExpiry !== 'function' || !firestore || !userId || !groupId) {
      setExpiryModalBusy(false);
      setExpiryModalTarget(null);
      return;
    }
    svc2
      .updateRidingGroupMemberExpiry(firestore, String(userId), String(groupId), uid, ymd)
      .then(function () {
        /* 서버(getRidingGroupForRead)에는 8초 TTL 캐시가 있어 방금 쓴 값이 재조회에 바로 안 보일
           수 있음(2026-09 버그) — 재조회 결과를 기다리지 않고 로컬 members를 즉시 갱신해 아바타
           팝업의 만료일 라벨이 지연 없이 반영되게 한다. 재조회는 다른 필드 동기화를 위해 계속 진행. */
        setMembers(function (prev) {
          return (prev || []).map(function (m) {
            if (String((m && m.userId) || (m && m.id) || '') !== uid) return m;
            var next = Object.assign({}, m);
            next.membershipExpiresAt = ymd;
            return next;
          });
        });
        if (typeof gs.fetchRidingGroupMembersList === 'function') {
          return gs.fetchRidingGroupMembersList(firestore, groupId).then(function (list) {
            setMembers(Array.isArray(list) ? list : []);
          });
        }
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '기간 저장에 실패했습니다.');
      })
      .finally(function () {
        setExpiryModalBusy(false);
        setExpiryModalTarget(null);
      });
  }

  function doApproveJoinRequest(applicantUid) {
    var appUid = String(applicantUid || '').trim();
    if (!firestore || !userId || !groupId || !appUid) {
      alert('수락할 수 없습니다. 로그인·연결 상태를 확인해 주세요.');
      return;
    }
    var svc = getGroupService();
    if (typeof svc.approveRidingGroupJoinRequest !== 'function') {
      alert('가입 수락 기능을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.');
      return;
    }
    setBusy(true);
    setJoinActionBusyItem({ uid: appUid, action: 'approve' });
    svc
      .approveRidingGroupJoinRequest(firestore, String(userId), String(groupId), appUid)
      .then(function () {
        return refreshGroupDetailListsAfterJoinModeration();
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '수락 처리에 실패했습니다.');
      })
      .finally(function () {
        setBusy(false);
        setJoinActionBusyItem(null);
      });
  }

  function doRejectJoinRequest(applicantUid) {
    var appUid = String(applicantUid || '').trim();
    if (!firestore || !userId || !groupId || !appUid) {
      alert('거절할 수 없습니다. 로그인·연결 상태를 확인해 주세요.');
      return;
    }
    var svc = getGroupService();
    if (typeof svc.rejectRidingGroupJoinRequest !== 'function') {
      alert('가입 거절 기능을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.');
      return;
    }
    setBusy(true);
    svc
      .rejectRidingGroupJoinRequest(firestore, String(userId), String(groupId), appUid)
      .then(function () {
        return refreshGroupDetailListsAfterJoinModeration();
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '거절 처리에 실패했습니다.');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  /** 승인 대기 중인 내 가입 신청을 방장 승인 전에 스스로 취소 — 거절과 동일한 삭제 경로를
   * 재사용하되, 신청 당사자 본인이 호출하면 서버가 권한을 허용한다(reject 핸들러 참고). */
  function doCancelMyJoinRequest() {
    if (!firestore || !userId || !groupId) {
      alert('취소할 수 없습니다. 로그인·연결 상태를 확인해 주세요.');
      return;
    }
    if (!window.confirm('가입 신청을 취소할까요?')) return;
    var svc = getGroupService();
    if (typeof svc.rejectRidingGroupJoinRequest !== 'function') {
      alert('가입 신청 취소 기능을 불러오지 못했습니다. 잠시 후 새로고침해 주세요.');
      return;
    }
    setBusy(true);
    svc
      .rejectRidingGroupJoinRequest(firestore, String(userId), String(groupId), String(userId))
      .then(function () {
        setMyJoinRequest(null);
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '가입 신청 취소에 실패했습니다.');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function doApprove() {
    if (!firestore || !userId || !groupId) return;
    if (!window.confirm('이 그룹을 승인하고 목록에 공개할까요?')) return;
    if (typeof gs.setRidingGroupStatusByAdmin !== 'function') return;
    setBusy(true);
    gs
      .setRidingGroupStatusByAdmin(firestore, userId, groupId, GROUP_ST.APPROVED)
      .catch(function (e) {
        alert(e && e.message ? e.message : '처리 실패');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function doReject() {
    if (!firestore || !userId || !groupId) return;
    if (!window.confirm('이 그룹을 반려할까요? 목록에서 제외됩니다.')) return;
    if (typeof gs.setRidingGroupStatusByAdmin !== 'function') return;
    setBusy(true);
    gs
      .setRidingGroupStatusByAdmin(firestore, userId, groupId, GROUP_ST.REJECTED)
      .then(function () {
        onBack();
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '처리 실패');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  function requestDeleteGroup() {
    setDeleteConfirmOpen(true);
  }

  function confirmDeleteGroup() {
    if (!firestore || !userId || !groupId) return;
    setDeleteConfirmOpen(false);
    setBusy(true);
    var promise;
    if (isAdmin && typeof gs.deleteRidingGroupByAdmin === 'function') {
      promise = gs.deleteRidingGroupByAdmin(firestore, String(userId), String(groupId));
    } else if (canDeletePendingGroup && typeof gs.deleteRidingGroupByOwner === 'function') {
      promise = gs.deleteRidingGroupByOwner(firestore, String(userId), String(groupId));
    } else {
      alert('삭제 기능을 사용할 수 없습니다. 앱을 새로고침한 뒤 다시 시도해 주세요.');
      setBusy(false);
      return;
    }
    promise
      .then(function () {
        onBack();
      })
      .catch(function (e) {
        alert(e && e.message ? e.message : '삭제에 실패했습니다.');
      })
      .finally(function () {
        setBusy(false);
      });
  }

  var detailShellClass = 'w-full max-w-lg mx-auto';

  /* 수정·그룹 삭제 버튼을 화면 상단 제목과 같은 줄에 두기 위해, 표시 여부·권한 판단은
     여기(자식)만 알고 있으니 매 렌더 부모(화면 헤더)에게 올려보낸다. 조건부 return
     (!detailReady, !grp) 이전에 선언해야 훅 호출 순서가 매 렌더 동일하게 유지된다. */
  useEffect(
    function () {
      if (typeof props.onHeaderActionsChange !== 'function') return undefined;
      if (!grp) {
        props.onHeaderActionsChange(null);
        return undefined;
      }
      var stEarly = String(grp.status || '');
      var approvedEarly = stEarly === GROUP_ST.APPROVED;
      var pendingEarly = stEarly === GROUP_ST.PENDING;
      var canEdit = false;
      var canDelete = false;
      if (pendingEarly && isOwner) {
        canEdit = true;
        canDelete = canDeletePendingGroup;
      } else if ((isOwner || isAdmin) && approvedEarly) {
        canEdit = true;
        canDelete = isAdmin || canDeletePendingGroup;
      } else if (isAdmin && !approvedEarly && !isOwner) {
        canEdit = true;
        canDelete = true;
      }
      if (!canEdit) {
        props.onHeaderActionsChange(null);
        return undefined;
      }
      props.onHeaderActionsChange({
        onEdit: onEdit,
        onDelete: requestDeleteGroup,
        canDelete: canDelete,
        busy: busy
      });
      return undefined;
    },
    [grp, isOwner, isAdmin, canDeletePendingGroup, busy]
  );
  useEffect(function () {
    return function () {
      if (typeof props.onHeaderActionsChange === 'function') props.onHeaderActionsChange(null);
    };
  }, []);

  if (!detailReady) {
    return (
      <div className={detailShellClass}>
        <div className="flex flex-col items-center justify-center py-16 gap-3">
        <span
          className="inline-block h-10 w-10 rounded-full border-[3px] border-violet-200 border-t-violet-600 animate-spin"
          style={{ animationDuration: '0.85s' }}
          role="status"
          aria-label="불러오는 중"
        />
        <span className="text-xs text-slate-500">그룹 정보를 불러오는 중…</span>
        </div>
      </div>
    );
  }

  if (!grp) {
    return (
      <div className={detailShellClass}>
        <div className="text-sm text-slate-500 py-8 text-center">
        불러오는 중이거나 볼 수 없는 그룹입니다.
        <div className="mt-4">
          <button type="button" className="text-violet-700 font-medium underline" onClick={onBack}>
            목록으로
          </button>
        </div>
        </div>
      </div>
    );
  }

  var st = String(grp.status || '');
  var approved = st === GROUP_ST.APPROVED;
  var pending = st === GROUP_ST.PENDING;
  var regLine = regionLineFromRegions(grp.regions);
  var canModerateJoin = approved && (isOwner || isAdmin);

  function handleCreateRideFromGroup() {
    if (busy) return;
    setBusy(true);
    loadOpenRidingInviteSelectedFromGroupMembersAsync(firestore, members, memberProfiles, userId)
      .then(function (rows) {
        if (typeof onCreateRide === 'function') {
          onCreateRide(rows, grp && grp.name ? String(grp.name) : '', groupId);
        }
      })
      .catch(function () {
        if (typeof onCreateRide === 'function') {
          onCreateRide([], grp && grp.name ? String(grp.name) : '', groupId);
        }
      })
      .finally(function () {
        setBusy(false);
      });
  }

  return (
    <div className={detailShellClass + ' space-y-4 pb-6 text-left'}>
      <div className="rounded-2xl border border-slate-200 shadow-sm overflow-hidden relative isolate bg-white">
        {grp.photoUrl ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 bg-cover bg-center bg-no-repeat opacity-50"
              style={{
                backgroundImage: 'url(' + JSON.stringify(String(grp.photoUrl)) + ')'
              }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-white/75 via-white/86 to-white/95"
            />
          </>
        ) : null}
        <div className="relative z-[1] p-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full ring-2 ring-violet-200 overflow-hidden bg-gradient-to-br from-violet-50 to-slate-100">
              {grp.photoUrl ? (
                renderGroupDetailClickableAvatar(
                  String(grp.photoUrl),
                  grp.name != null ? String(grp.name) : '',
                  'open-riding-group-detail-avatar-btn inline-flex h-16 w-16'
                )
              ) : (
                <span className="text-xl font-bold text-violet-700">{(grp.name || 'G').charAt(0)}</span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-bold text-slate-900 m-0 truncate">{grp.name != null ? String(grp.name) : ''}</h2>
              <p className="text-xs text-slate-500 m-0 mt-1">
                {regLine}
                <span className="text-slate-300 mx-1">·</span>
                {grp.memberCount != null ? String(grp.memberCount) : '0'}명
                {grp.isPublic === false ? (
                  <span className="ml-2 rounded-full bg-slate-200 text-slate-700 text-[10px] px-2 py-0.5">비공개</span>
                ) : (
                  <span className="ml-2 rounded-full bg-emerald-50 text-emerald-800 text-[10px] px-2 py-0.5 border border-emerald-200">공개</span>
                )}
                {grp.isPaid ? (
                  <span className="ml-1 rounded-full bg-amber-50 text-amber-800 text-[10px] px-2 py-0.5 border border-amber-200">멤버쉽</span>
                ) : null}
              </p>
              {pending && (isAdmin || isOwner) ? (
                <span className="inline-block mt-2 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200">
                  승인 대기
                </span>
              ) : null}
            </div>
          </div>
          {grp.intro ? (
            <p className="text-sm text-slate-700 mt-3 whitespace-pre-wrap m-0 leading-relaxed">{String(grp.intro)}</p>
          ) : (
            <p className="text-sm text-slate-400 mt-3 m-0">등록된 소개가 없습니다.</p>
          )}
          {pending && isOwner ? (
            /* 수정·그룹 삭제 버튼은 화면 상단 제목 우측으로 이동(2026-08) — 여기는 안내 문구만 남긴다. */
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-3 space-y-2">
              <p className="text-xs text-amber-950 m-0 leading-snug">
                관리자 승인 전입니다. 상단의 <strong>수정</strong> 버튼으로 내용을 바꾸거나, 조건을 만족하면{' '}
                <strong>삭제</strong> 버튼으로 그룹을 삭제할 수 있습니다.
              </p>
              {!canDeletePendingGroup ? (
                <p className="text-[11px] text-amber-900/85 m-0 leading-snug">
                  삭제는 방장(본인) 멤버만 있는 상태이고, 다른 멤버·가입 신청 대기자가 없을 때만 가능합니다.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {approved ? (
        <OpenRidingGroupCalendarSection
          firestore={firestore}
          userId={userId}
          groupId={groupId}
          moimCopy={moimCopy}
          canCreate={isMember && isMembershipActive}
          canManageMission={isOwner || isAdmin}
          createBusy={busy}
          onCreateClick={handleCreateRideFromGroup}
          onSelectRide={function (rideId) {
            if (typeof props.onSelectGroupRide === 'function') props.onSelectGroupRide(rideId);
          }}
        />
      ) : null}
      {approved && isMember && !isMembershipActive ? (
        <div className="mx-3 mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-center">
          <p className="m-0 mb-2 text-[13px] font-semibold text-amber-900">
            가입 기간이 만료되어 모임 생성 등 클럽 콘텐츠 이용이 제한됩니다.
          </p>
          <button
            type="button"
            className="open-riding-action-btn w-full py-2 rounded-lg font-semibold text-sm text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50"
            disabled={busy}
            onClick={function () {
              if (!firestore || !userId || !groupId || typeof gs.joinRidingGroup !== 'function') return;
              setBusy(true);
              gs
                .joinRidingGroup(firestore, userId, groupId, '', profileHintsForJoin(), true)
                .then(function () {
                  alert('연장 신청이 접수되었습니다. 관리자 승인 후 반영됩니다.');
                })
                .catch(function (e) {
                  alert(e && e.message ? e.message : '연장 신청에 실패했습니다.');
                })
                .finally(function () {
                  setBusy(false);
                });
            }}
          >
            {busy ? '처리 중…' : '연장하기'}
          </button>
        </div>
      ) : null}

      {showRankFilter ? (
        /* 랭킹보드 크루탭·클럽탭과 동일한 항목·성별·카테고리 드롭다운 디자인(2026-08) */
        <div className="stelvio-ranking-filter-row flex items-center justify-center gap-2 flex-wrap">
          <div className="stelvio-metric-dropdown">
            <span className="stelvio-dropdown-caption">항목</span>
            <span className="stelvio-dropdown-label">
              {(function () {
                var found = rankMetricOptions.filter(function (o) { return o.value === rankMetric; })[0];
                return found ? found.label : (isRunGroup ? '종합' : 'GC');
              })()}
            </span>
            <span className="stelvio-dropdown-chevron">▾</span>
            <select
              className="stelvio-dropdown-select"
              value={rankMetric}
              aria-label="멤버 순위 항목 필터"
              onChange={function (e) { rankMetricUserPickedRef.current = true; setRankMetric(e.target.value); }}
            >
              {rankMetricOptions.map(function (o) {
                return <option key={o.value} value={o.value}>{o.label}</option>;
              })}
            </select>
          </div>
          {rankMetric === 'mission' ? null : (
          <React.Fragment>
          <div className="stelvio-gender-dropdown">
            <span className="stelvio-dropdown-caption">성별</span>
            <span className="stelvio-dropdown-label">
              {(function () {
                var opts = (window.runningRankingConfig && window.runningRankingConfig.GENDER_OPTIONS) || [];
                var found = opts.filter(function (o) { return o.value === rankGender; })[0];
                return found ? found.label : '전체';
              })()}
            </span>
            <span className="stelvio-dropdown-chevron">▾</span>
            <select
              className="stelvio-dropdown-select"
              value={rankGender}
              aria-label="멤버 순위 성별 필터"
              onChange={function (e) { setRankGender(e.target.value); }}
            >
              {((window.runningRankingConfig && window.runningRankingConfig.GENDER_OPTIONS) || []).map(function (o) {
                return <option key={o.value} value={o.value}>{o.label}</option>;
              })}
            </select>
          </div>
          <div className="stelvio-category-dropdown">
            <span className="stelvio-dropdown-caption">카테고리</span>
            <span className="stelvio-dropdown-label">
              {(function () {
                var opts = (window.runningRankingConfig && window.runningRankingConfig.CATEGORY_OPTIONS) || [];
                var found = opts.filter(function (o) { return o.value === rankCategory; })[0];
                return found ? found.label : '전체';
              })()}
            </span>
            <span className="stelvio-dropdown-chevron">▾</span>
            <select
              className="stelvio-dropdown-select"
              value={rankCategory}
              aria-label="멤버 순위 카테고리 필터"
              onChange={function (e) { setRankCategory(e.target.value); }}
            >
              {((window.runningRankingConfig && window.runningRankingConfig.CATEGORY_OPTIONS) || []).map(function (o) {
                return <option key={o.value} value={o.value}>{o.label}</option>;
              })}
            </select>
          </div>
          </React.Fragment>
          )}
        </div>
      ) : null}

      {isCycleGroup && rankMetric === 'mission' && missionBoard && !rankLoading ? (
        /* 미션 순위 기준 안내 — 진행 중 미션이 없으면 그 사실을 알린다 */
        <p className="text-[11px] text-slate-500 text-center m-0 px-3 leading-snug">
          {missionBoard.mission
            ? '「' + missionBoard.mission.title + '」 달성도 순위 · 점수 = 전체 미션 수행률 40% + 미션 달성 점수 60% (인터벌 달성률 × FTP W/kg 가중치 95~100%) + FTP 성장 보너스(향상 1%당 0.5점, 최대 5점)'
            : missionBoard.error
              ? '미션 순위를 불러오지 못했습니다.'
              : '진행 중인 클럽 미션이 없습니다.'}
        </p>
      ) : null}

      {isRunGroup && rankMetric === 'pace' ? (
        /* 랭킹보드 페이스(구간) 탭과 동일 — 1k~42k 거리 칩(2026-08) */
        <div className="stelvio-group-metric-filter running-ranking-pace-filter">
          <div className="stelvio-group-metric-chips">
            {((window.runningRankingConfig && window.runningRankingConfig.PACE_DISTANCES) || []).map(function (d) {
              return (
                <button
                  key={d.key}
                  type="button"
                  className={'stelvio-group-metric-chip' + (rankPaceDistance === d.key ? ' active' : '')}
                  onClick={function () { setRankPaceDistance(d.key); }}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {showRankFilter && rankLoading ? (
        /* 콤보 선택 직후 재조회 중임을 알리는 스피너 — 멤버 블럭을 덮지 않고 콤보 목록
           바로 아래에 스피너 크기만큼 공간을 확보해 그 안에 표시한다 */
        <div className="flex flex-col items-center justify-center gap-2 py-3" aria-live="polite" aria-busy="true">
          <div className="open-riding-action-busy-spinner" aria-hidden />
          <p className="open-riding-loading-text m-0">순위 집계 중....</p>
        </div>
      ) : null}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden stelvio-category-card">
        <div className="bg-violet-100 border-b border-violet-200/60 px-2 sm:px-3 py-2.5 stelvio-category-header flex items-center justify-between gap-2">
          <span className="flex items-center">
            <h3 className="text-sm font-semibold text-slate-800 m-0 inline-flex items-center gap-1">
              멤버
              {isGroupPaid && isMember && myMembership && myMembership.membershipExpiresAt ? (
                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-700">
                  <img src="assets/img/event1.svg" alt="" width="12" height="12" />
                  {String(myMembership.membershipExpiresAt).slice(0, 10)}
                </span>
              ) : null}
            </h3>
            {isRunGroup && rankMetric === 'overall' ? (
              <button
                type="button"
                className="running-ranking-segment-toggle-btn"
                aria-pressed={showOverallSegments}
                aria-label={showOverallSegments ? '구간 페이스 접기' : '구간 페이스 펼치기'}
                title={showOverallSegments ? '구간 페이스 접기' : '구간 페이스 펼치기'}
                onClick={function () { setShowOverallSegments(function (prev) { return !prev; }); }}
              >
                {showOverallSegments ? '▲' : '▼'}
              </button>
            ) : null}
          </span>
          <span className="flex items-center gap-2">
            {isMember && isOwner ? (
              <button
                type="button"
                className="open-riding-action-btn shrink-0 text-[11px] font-semibold px-2 rounded-md border border-violet-400 text-violet-800 bg-violet-50 hover:bg-violet-100 disabled:opacity-40"
                style={{ height: '24px', minHeight: '24px', lineHeight: '1' }}
                disabled={busy}
                onClick={openTransferModal}
              >
                이관
              </button>
            ) : isMember ? (
              <button
                type="button"
                className="open-riding-action-btn shrink-0 text-[11px] font-semibold px-2 rounded-md border border-slate-300 text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center justify-center gap-1"
                style={{ height: '24px', minHeight: '24px', lineHeight: '1' }}
                disabled={busy}
                onClick={doLeave}
              >
                {leaving ? (
                  <>
                    <span
                      className="inline-block h-3 w-3 shrink-0 rounded-full border-2 border-slate-400/40 border-t-slate-600 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    처리 중…
                  </>
                ) : (
                  '탈퇴'
                )}
              </button>
            ) : null}
            {showRankFilter ? (
              <span className="stelvio-category-header-unit">
                {(function () {
                  if (isRunGroup) {
                    var ct = typeof window !== 'undefined' ? window.runningRankingCrewTab : null;
                    return ct && typeof ct.crewMetricUnit === 'function' ? ct.crewMetricUnit(rankMetric) : 'pt';
                  }
                  if (rankMetric === 'mission') return '점';
                  var cycleCt = typeof window !== 'undefined' ? window.openRidingCycleClubRanking : null;
                  return cycleCt && typeof cycleCt.metricUnit === 'function' ? cycleCt.metricUnit(rankMetric) : '점';
                })()}
              </span>
            ) : null}
          </span>
        </div>
        <div className="stelvio-category-body px-2 sm:px-3 py-1 open-riding-group-member-rank-list">
          {(function () {
            var useRanked = showRankFilter && !!memberRankedList;
            var listSource = useRanked ? memberRankedList : sortedMembersForDisplay;
            if (!listSource || listSource.length === 0) {
              return <p className="text-sm text-slate-500 m-0 px-1 py-2">멤버 정보를 불러오는 중입니다.</p>;
            }
            return (
              <div className="space-y-0">
                {listSource.map(function (m, idx) {
                  /* 랭킹 목록 항목의 userId는 보드(Supabase) id일 수 있어 실제 그룹 멤버 식별에는
                     firebaseUid를 우선 사용 — 아니면 본인/방장 판정이 어긋나 이관·탈퇴 버튼이 잘못 표시된다 */
                  var uid = String((useRanked && m.firebaseUid) || m.userId || '');
                  var self = uid && uid === String(userId);
                  var isRowOwner = String(m.role || m._groupRole || '') === 'owner';
                  var rank = useRanked ? (m._crewRank || m.rank || null) : idx + 1;
                  var nm = useRanked ? (m.name || displayNameForMember(m)) : displayNameForMember(m);
                  var isPrivateMember = isPrivateGroupMember(uid);
                  /* 방장(뷰어)·관리자·본인만 비공개 실명 확인 가능 — 그 외에는 마스킹 */
                  var canSeeFullMember = self || isOwner || isAdmin;
                  var nmDisplay = isPrivateMember && !canSeeFullMember ? maskPrivateMemberName(nm) : nm;
                  var photo = useRanked ? (m.profileUrl || photoForMember(m)) : photoForMember(m);
                  var initial = nmDisplay.charAt(0) || '·';
                  var rankMetaHtml = '';
                  if (useRanked) {
                    var metaFn = typeof window !== 'undefined' && window.runningRankingCrewTab
                      ? window.runningRankingCrewTab.buildCrewMemberRankMetaHtml
                      : null;
                    rankMetaHtml = typeof metaFn === 'function' ? metaFn(m) : '';
                    /* 미션 순위: 이름(순위) 대신 이름(미션 달성 건수/전체) — 예: 홍길동(2/30) */
                    if (rankMetric === 'mission' && missionBoard && missionBoard.mission) {
                      var mTotal = Array.isArray(missionBoard.mission.steps) ? missionBoard.mission.steps.length : 0;
                      rankMetaHtml = '<span class="stelvio-rank-name-meta">(' + (Number(m.missionCompleted) || 0) + '/' + mTotal + ')</span>';
                    }
                    /* 보드 순위가 없는(플레이스홀더) 멤버는 전체순위를 '-'로 표기 */
                    if (!rankMetaHtml) {
                      rankMetaHtml = '<span class="stelvio-rank-name-meta">(-)</span>';
                    }
                  }
                  var showRowSegments =
                    useRanked &&
                    isRunGroup &&
                    rankMetric === 'overall' &&
                    showOverallSegments &&
                    Array.isArray(m.segments) &&
                    m.segments.length > 0;
                  /* 아바타 확대 오버레이 — 랭킹보드 아바타 확대 형식(구간별 전체 순위/페이스 · 주간
                     TSS·최근 30일 거리)과 동일하게 표시. 순위는 크루 내 순위가 아니라 전체
                     랭킹보드 기준(buildSegmentRankMaps)이다(2026-08). 구간 값은 '종합' 탭에서
                     계산된 m.segments가 있을 때만 채워진다(다른 탭 선택 시에는 이 줄만 비어 보인다). */
                  var overlaySegmentsLine = '';
                  var overlayBottomLine = '';
                  if (useRanked) {
                    if (isRunGroup) {
                      if (Array.isArray(m.segments) && m.segments.length > 0) {
                        overlaySegmentsLine = m.segments
                          .map(function (seg) {
                            var rp = seg.rank != null && seg.rank >= 1 ? seg.rank + '위' : '-';
                            var pp = seg.pace && String(seg.pace).trim() ? String(seg.pace).trim() : '-';
                            return seg.label + '(' + rp + '/' + pp + ')';
                          })
                          .join(' · ');
                      }
                      var runFmtApi = (typeof window !== 'undefined' && window.runningRankingFormat) || {};
                      var wkTssTxt =
                        m.weeklyTss > 0 && typeof runFmtApi.formatTss === 'function' ? runFmtApi.formatTss(m.weeklyTss) : '-';
                      var dist30Txt =
                        m.distance30dKm > 0 && typeof runFmtApi.formatDistanceKm === 'function'
                          ? runFmtApi.formatDistanceKm(m.distance30dKm) + 'km'
                          : '-';
                      overlayBottomLine = '주간 TSS : ' + wkTssTxt + ' · 최근 30일 거리 : ' + dist30Txt;
                    } else {
                      var cycleFmtApi = (typeof window !== 'undefined' && window.openRidingCycleClubRanking) || {};
                      var fmtMetric =
                        typeof cycleFmtApi.formatMetricValue === 'function'
                          ? cycleFmtApi.formatMetricValue
                          : function (metric, v) {
                              return v != null ? String(v) : '-';
                            };
                      /* 항목 : 값(순위) 형식 — 예) GC : 544점(34위) (2026-08) */
                      var rankValueTxt = function (rank, valueTxt) {
                        return valueTxt + (rank != null && rank >= 1 ? '(' + rank + '위)' : '');
                      };
                      var gcTxt =
                        m.gcScore != null && m.gcScore > 0
                          ? rankValueTxt(m.gcRank, fmtMetric('gc', m.gcScore) + '점')
                          : '-';
                      var tssTxt =
                        m.weeklyTss != null && m.weeklyTss > 0
                          ? rankValueTxt(m.weeklyTssRank, fmtMetric('tss', m.weeklyTss))
                          : '-';
                      var distTxt =
                        m.distance30dKm != null && m.distance30dKm > 0
                          ? rankValueTxt(m.distance30dRank, fmtMetric('personal_dist', m.distance30dKm) + 'km')
                          : '-';
                      var speedTxt =
                        m.personalSpeedKmh != null && m.personalSpeedKmh > 0
                          ? rankValueTxt(m.personalSpeedRank, fmtMetric('personal_speed', m.personalSpeedKmh) + 'km/h')
                          : '-';
                      overlayBottomLine =
                        'GC : ' + gcTxt + ' · 주간TSS : ' + tssTxt + ' · 최근 30일 거리 : ' + distTxt + ' · 독주 능력 : ' + speedTxt;
                    }
                  }
                  return (
                    <div
                      key={uid || idx}
                      className={
                        'stelvio-rank-row open-riding-group-rank-row' +
                        (isRunGroup ? ' open-riding-group-rank-row--run' : '') +
                        (showRowSegments ? ' open-riding-group-rank-row--segments-on' : '') +
                        (self ? ' stelvio-rank-current' : '')
                      }
                    >
                      <span className="stelvio-rank-pos open-riding-group-seq tabular-nums">{rank || '-'}</span>
                      <span className="stelvio-rank-name">
                        {photo ? (
                          renderGroupDetailClickableAvatar(
                            photo,
                            nmDisplay,
                            null,
                            useRanked
                              ? {
                                  groupLabel: isRunGroup ? '크루' : '클럽',
                                  rank: rank || null,
                                  metaHtml: rankMetaHtml,
                                  line2Text: rankMetric === 'mission' && missionBoard && missionBoard.mission
                                    ? '미션 수행 달성 : ' + (Number(m.missionCompleted) || 0) + '/' + (Array.isArray(missionBoard.mission.steps) ? missionBoard.mission.steps.length : 0)
                                    : '',
                                  segmentsLine: overlaySegmentsLine,
                                  bottomLine: overlayBottomLine
                                }
                              : null,
                            uid
                          )
                        ) : (
                          <span className="open-riding-group-member-avatar-fallback inline-flex shrink-0 items-center justify-center rounded-full ring-1 ring-indigo-300/90 bg-gradient-to-br from-violet-50 to-slate-100 text-[10px] font-bold text-violet-800">
                            {initial}
                          </span>
                        )}
                        <span className="stelvio-rank-name-text" title={nmDisplay}>
                          <span className="truncate min-w-0">{nmDisplay}</span>
                          {isRowOwner ? (
                            <span className="shrink-0 text-[10px] font-semibold text-violet-600">방장</span>
                          ) : null}
                          {isPrivateMember && canSeeFullMember ? (
                            <span className="ranking-private-badge ranking-private-badge-admin shrink-0" title="비공개">비</span>
                          ) : null}
                          {useRanked && rankMetaHtml ? (
                            <span
                              className="stelvio-rank-meta shrink-0 text-slate-400"
                              dangerouslySetInnerHTML={{ __html: rankMetaHtml }}
                            />
                          ) : null}
                        </span>
                      </span>
                      <span className="stelvio-rank-wkg open-riding-group-rank-actions text-right">
                        {useRanked ? (
                          <span className="text-[14.4px] font-semibold text-slate-700 tabular-nums">
                            {m.valueLabel != null ? m.valueLabel : '-'}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </span>
                      {showRowSegments ? (
                        <div className="running-ranking-segments" role="group" aria-label="거리별 페이스">
                          {m.segments.map(function (seg) {
                            var paceLabel = seg.pace && String(seg.pace).trim() ? String(seg.pace).trim() : '—';
                            var hasPace = paceLabel !== '—' && paceLabel !== '-' && paceLabel.toLowerCase() !== 'null';
                            var zc = (typeof window !== 'undefined' && window.runDistanceZoneColors) || {};
                            var titlePrefix = typeof zc.segmentTitlePrefix === 'function' ? zc.segmentTitlePrefix(seg.key) : seg.label;
                            var titleParts = [titlePrefix + ' · 페이스 ' + paceLabel];
                            if (seg.score != null) titleParts.push('순위점수 ' + seg.score + 'pt');
                            var chipClass =
                              (typeof zc.segmentChipClass === 'function'
                                ? zc.segmentChipClass(seg.key)
                                : 'running-ranking-segment-chip running-ranking-segment-chip--' + seg.key) +
                              (hasPace ? '' : ' running-ranking-segment-chip--empty');
                            return (
                              <span key={seg.key} className={chipClass} title={titleParts.join(' · ')}>
                                <span className="running-ranking-segment-dist">{seg.label}</span>
                                <span className="running-ranking-segment-pace">{paceLabel}</span>
                              </span>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
        {(approved && !isMember) || (pending && isAdmin) ? (
          <div className="open-riding-group-member-cta-slot open-riding-bottom-actions border-t border-slate-200/90 bg-[rgba(255,255,255,0.98)] px-3 pt-2 pb-3 space-y-2 box-border">
            {approved && !isMember ? (
              myJoinRequest ? (
                <>
                  <p className="text-sm text-center text-slate-600 m-0 py-2 font-medium">가입 신청이 접수되었습니다. 방장 승인을 기다려 주세요.</p>
                  <button
                    type="button"
                    className="open-riding-action-btn w-full min-h-[2.75rem] rounded-xl border border-slate-300 bg-white text-slate-700 font-medium hover:bg-slate-50 disabled:opacity-50"
                    disabled={busy}
                    onClick={doCancelMyJoinRequest}
                  >
                    {busy ? '처리 중…' : '가입 신청 취소'}
                  </button>
                </>
              ) : (
                <>
                  {grp.isPublic === false ? (
                    <input
                      type="password"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm box-border"
                      placeholder="가입 비밀번호"
                      value={joinPw}
                      onChange={function (e) {
                        setJoinPw(e.target.value);
                      }}
                    />
                  ) : null}
                  <p className="text-xs text-slate-500 text-center m-0 pb-1 leading-snug">
                    그룹 가입 시 멤버들에게 내 프로필이 공개됩니다
                  </p>
                  <button
                    type="button"
                    className="open-riding-action-btn w-full min-h-[clamp(2.75rem,10vw,3.5rem)] rounded-xl bg-violet-600 text-white font-medium hover:bg-violet-700 disabled:opacity-50 text-[clamp(0.8125rem,3.8vw,0.9375rem)] px-3 box-border inline-flex items-center justify-center gap-2"
                    disabled={busy}
                    aria-busy={busy}
                    onClick={doJoin}
                  >
                    {busy ? (
                      <span
                        className="inline-block h-4 w-4 shrink-0 rounded-full border-2 border-white/30 border-t-white animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : null}
                    {busy ? '가입 처리 중…' : '그룹 가입하기'}
                  </button>
                </>
              )
            ) : null}
            {pending && isAdmin ? (
              <div className="open-riding-group-admin-footer-row flex gap-1.5 sm:gap-2 w-full max-w-full min-w-0 box-border">
                <button
                  type="button"
                  className="open-riding-action-btn open-riding-group-admin-cta-hitbox flex-1 min-w-0 max-w-full flex flex-col justify-end items-stretch p-0 m-0 bg-transparent border-0 shadow-none rounded-none min-h-0 ring-0 outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                  disabled={busy}
                  onClick={doApprove}
                >
                  <span className="open-riding-group-admin-cta-face min-h-[clamp(2.75rem,10vw,3.5rem)] rounded-xl border border-emerald-500 bg-emerald-600 text-white font-medium text-[clamp(0.8125rem,3.8vw,0.9375rem)] px-2 sm:px-2.5 box-border inline-flex items-center justify-center w-full max-w-full">
                    승인
                  </span>
                </button>
                <button
                  type="button"
                  className="open-riding-action-btn open-riding-group-admin-cta-hitbox flex-1 min-w-0 max-w-full flex flex-col justify-end items-stretch p-0 m-0 bg-transparent border-0 shadow-none rounded-none min-h-0 ring-0 outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2"
                  disabled={busy}
                  onClick={doReject}
                >
                  <span className="open-riding-group-admin-cta-face min-h-[clamp(2.75rem,10vw,3.5rem)] rounded-xl border border-red-300 bg-white text-red-700 font-medium text-[clamp(0.8125rem,3.8vw,0.9375rem)] px-2 sm:px-2.5 box-border inline-flex items-center justify-center w-full max-w-full">
                    반려
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {canModerateJoin ? (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden stelvio-category-card">
          <div className="bg-amber-50 border-b border-amber-200/70 px-3 py-2.5 stelvio-category-header">
            <h3 className="text-sm font-semibold text-slate-800 m-0">가입 신청</h3>
          </div>
          <div className="stelvio-category-body px-2 sm:px-3 py-1 open-riding-group-member-rank-list">
            {joinRequests.length === 0 ? (
              <p className="text-sm text-slate-500 m-0 px-1 py-3 text-center">대기 중인 가입 신청이 없습니다.</p>
            ) : (
              <div className="space-y-0">
                {joinRequests.map(function (j, idx) {
                  var uid = joinRequestApplicantUid(j);
                  var rank = idx + 1;
                  var nm = displayNameForJoinRequest(j);
                  var photo = photoForJoinRequest(j);
                  var initial = nm.charAt(0) || '·';
                  var pickedExpiry = joinRequestExpiryPick[uid] || j.requestedExpiresAt || '';
                  return (
                    <div key={uid || idx} className="stelvio-rank-row open-riding-group-rank-row open-riding-group-join-request-row">
                      <span className="stelvio-rank-pos open-riding-group-seq tabular-nums">{rank}</span>
                      <span className="stelvio-rank-name">
                        {photo ? (
                          renderGroupDetailClickableAvatar(photo, nm)
                        ) : (
                          <span className="open-riding-group-member-avatar-fallback inline-flex shrink-0 items-center justify-center rounded-full ring-1 ring-indigo-300/90 bg-gradient-to-br from-amber-50 to-slate-100 text-[10px] font-bold text-amber-900">
                            {initial}
                          </span>
                        )}
                        <span className="stelvio-rank-name-text truncate" title={nm}>
                          {nm}
                        </span>
                      </span>
                      <span className="stelvio-rank-wkg open-riding-group-rank-actions open-riding-group-join-request-actions inline-flex flex-row flex-nowrap items-center justify-end gap-1.5 shrink-0 whitespace-nowrap">
                        {isGroupPaid ? (
                          <button
                            type="button"
                            title={pickedExpiry ? '기간: ' + pickedExpiry : '가입 기간(만료일)을 먼저 설정하세요'}
                            className={
                              'open-riding-action-btn open-riding-group-join-request-btn shrink-0 text-[11px] font-semibold px-2.5 py-1.5 rounded-md border disabled:opacity-40 ' +
                              (pickedExpiry
                                ? 'border-violet-500 bg-violet-50 text-violet-900 hover:bg-violet-100'
                                : 'border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100')
                            }
                            disabled={busy || !uid}
                            onClick={function (ev) {
                              ev.preventDefault();
                              ev.stopPropagation();
                              openExpiryModalFor('joinRequest', uid, pickedExpiry);
                            }}
                          >
                            {pickedExpiry ? formatKoreanDateLabelFromYmd(pickedExpiry) || pickedExpiry : '기간'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          title={isGroupPaid && !pickedExpiry ? '기간을 먼저 설정하세요' : ''}
                          className="open-riding-action-btn open-riding-group-join-request-btn shrink-0 text-[11px] font-semibold px-2.5 py-1.5 rounded-md border border-emerald-500 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 disabled:opacity-40"
                          disabled={busy || !uid || (isGroupPaid && !pickedExpiry)}
                          onClick={function (ev) {
                            ev.preventDefault();
                            ev.stopPropagation();
                            openJoinActionConfirm('approve', uid, nm);
                          }}
                        >
                          {joinActionBusyItem && joinActionBusyItem.action === 'approve' && joinActionBusyItem.uid === uid ? (
                            <span className="inline-flex items-center gap-1">
                              <span
                                className="inline-block h-3 w-3 shrink-0 rounded-full border-2 border-emerald-900/30 border-t-emerald-900 animate-spin motion-reduce:animate-none"
                                aria-hidden="true"
                              />
                              진행 중…
                            </span>
                          ) : (
                            '수락'
                          )}
                        </button>
                        <button
                          type="button"
                          className="open-riding-action-btn open-riding-group-join-request-btn shrink-0 text-[11px] font-semibold px-2.5 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                          disabled={busy || !uid}
                          onClick={function (ev) {
                            ev.preventDefault();
                            ev.stopPropagation();
                            openJoinActionConfirm('reject', uid, nm);
                          }}
                        >
                          거절
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {transferOpen ? (
        <div
          className="fixed inset-0 z-[100100] flex items-center justify-center p-3 sm:p-4 bg-black/40 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-transfer-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden max-h-[min(85vh,100%)] flex flex-col my-auto">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
              <h4 id="open-riding-transfer-title" className="text-sm font-semibold text-slate-900 m-0">
                방장 이관
              </h4>
              <button
                type="button"
                className="text-xs font-medium text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg"
                onClick={function () {
                  setTransferOpen(false);
                }}
              >
                닫기
              </button>
            </div>
            <div className="p-4 space-y-3 overflow-y-auto flex-1">
              <p className="text-xs text-slate-600 m-0 leading-relaxed">
                이름 또는 연락처로 검색한 뒤, <strong>이 그룹에 이미 참여 중인 멤버</strong>만 선택할 수 있습니다.
              </p>
              <div className="flex gap-2">
                <input
                  type="search"
                  className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  placeholder="이름 또는 연락처"
                  value={transferSearch}
                  onChange={function (e) {
                    setTransferSearch(e.target.value);
                  }}
                  onKeyDown={function (e) {
                    if (e.key === 'Enter') runTransferSearch();
                  }}
                />
                <button
                  type="button"
                  className="shrink-0 rounded-xl bg-violet-600 text-white text-sm font-medium px-4 py-2 disabled:opacity-50"
                  disabled={transferSearchBusy}
                  onClick={runTransferSearch}
                >
                  {transferSearchBusy ? '검색…' : '검색'}
                </button>
              </div>
              {transferErr ? <p className="text-xs text-amber-800 m-0">{transferErr}</p> : null}
              {transferCandidates.length ? (
                <ul className="list-none m-0 p-0 space-y-2">
                  {transferCandidates.map(function (c) {
                    var cuid = String(c.uid || '');
                    return (
                      <li
                        key={cuid}
                        className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-800 truncate">{c.name || '회원'}</div>
                          <div className="text-[11px] text-slate-500 truncate">
                            연락처 {maskTransferContact(c.contact)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="shrink-0 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border border-violet-500 text-violet-800 bg-white hover:bg-violet-50 disabled:opacity-40"
                          disabled={busy}
                          onClick={function () {
                            confirmTransferToCandidate(c);
                          }}
                        >
                          이관하기
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {deleteConfirmOpen ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200061] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-group-delete-dialog-title"
          onClick={function (ev) {
            if (ev.target !== ev.currentTarget || busy) return;
            setDeleteConfirmOpen(false);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-6 px-6 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <h4 id="open-riding-group-delete-dialog-title" className="text-base font-bold text-slate-900 m-0 mb-2">
              클럽 삭제
            </h4>
            <p className="text-sm text-slate-600 m-0 mb-5 leading-relaxed">
              {grp && grp.name ? '「' + String(grp.name) + '」' : '이'} 클럽을 완전히 삭제할까요?
              <br />
              삭제 후에는 복구할 수 없습니다.
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-slate-700 font-medium text-sm disabled:opacity-50"
                disabled={busy}
                onClick={function () {
                  setDeleteConfirmOpen(false);
                }}
              >
                취소
              </button>
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-h-[44px] rounded-xl bg-red-600 hover:bg-red-700 font-medium text-sm text-white disabled:opacity-50"
                disabled={busy}
                onClick={confirmDeleteGroup}
              >
                {busy ? '처리 중…' : '삭제'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {joinActionConfirm ? (
        <div
          className="open-riding-bomb-modal-backdrop fixed inset-0 z-[200060] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="open-riding-join-action-dialog-title"
          onClick={function (ev) {
            if (ev.target !== ev.currentTarget || busy) return;
            setJoinActionConfirm(null);
          }}
        >
          <div
            className="open-riding-bomb-modal-panel w-full max-w-sm py-6 px-6 text-center"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <h4 id="open-riding-join-action-dialog-title" className="text-base font-bold text-slate-900 m-0 mb-2">
              {joinActionConfirm.action === 'reject' ? '가입 거절' : '가입 수락'}
            </h4>
            <p className="text-sm text-slate-600 m-0 mb-5 leading-relaxed">
              {joinActionConfirm.action === 'reject'
                ? (joinActionConfirm.name || '신청자') + '님의 가입 신청을 거절하고 목록에서 삭제할까요?'
                : (joinActionConfirm.name || '신청자') + '님을 멤버로 수락할까요?'}
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                className="open-riding-action-btn flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-slate-700 font-medium text-sm disabled:opacity-50"
                disabled={busy}
                onClick={function () {
                  setJoinActionConfirm(null);
                }}
              >
                취소
              </button>
              <button
                type="button"
                className={
                  'open-riding-action-btn flex-1 min-h-[44px] rounded-xl font-medium text-sm text-white disabled:opacity-50 ' +
                  (joinActionConfirm.action === 'reject' ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700')
                }
                disabled={busy}
                onClick={runJoinActionConfirm}
              >
                {busy ? '처리 중…' : joinActionConfirm.action === 'reject' ? '거절' : '수락'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {avatarZoom ? (
        <div
          className="stelvio-rank-avatar-zoom-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={avatarZoom.name ? avatarZoom.name + ' 프로필 사진' : '프로필 사진'}
          onClick={function () {
            setAvatarZoom(null);
          }}
        >
          <div
            className="stelvio-rank-avatar-zoom-card"
            onClick={function (e) {
              e.stopPropagation();
            }}
          >
            <button
              type="button"
              className="stelvio-rank-avatar-zoom-close"
              aria-label="닫기"
              onClick={function () {
                setAvatarZoom(null);
              }}
            >
              ✕
            </button>
            <div className="stelvio-rank-avatar-zoom-photo-wrap">
              <div className="stelvio-rank-avatar-zoom-inner">
                <img
                  className="stelvio-rank-avatar-zoom-img"
                  src={avatarZoom.src}
                  alt=""
                  decoding="async"
                  onError={function (e) {
                    e.currentTarget.onerror = null;
                    var def = openRidingDefaultProfileImg();
                    if (e.currentTarget.src !== def) e.currentTarget.src = def;
                  }}
                />
              </div>
              {avatarZoom.uid && String(avatarZoom.uid) === String(userId) ? (
                <button
                  type="button"
                  className="stelvio-rank-avatar-zoom-camera-btn"
                  aria-label="프로필 사진 변경"
                  onClick={function () {
                    var targetUid = avatarZoom.uid;
                    setAvatarZoom(null);
                    if (typeof window.stelvioOpenProfilePhotoPicker === 'function') {
                      window.stelvioOpenProfilePhotoPicker(targetUid);
                    }
                  }}
                />
              ) : null}
            </div>
            {/* 가입 기간(멤버쉽) 설정 아이콘은 랭킹 데이터(avatarZoom.rank) 로딩 여부와 무관하게
                항상 열려야 한다 — 예전엔 avatarZoom.rank가 없으면(랭킹 미로딩·API 실패 등) 이
                블록 자체가 렌더되지 않아 관리자가 "기간" 아이콘을 아예 클릭할 수 없었다(2026-09
                버그: 만료일이 한 번도 저장되지 않는 원인이었음). 이제 랭킹 정보가 없어도 관리자
                +유료(멤버쉽) 그룹이면 이 블록이 렌더되고, 랭킹 관련 줄(순위·랭킹보드 등)만
                avatarZoom.rank가 있을 때 추가로 표시한다. */}
            {avatarZoom.rank || ((isOwner || isAdmin) && avatarZoom.uid) ? (function () {
              var avatarZoomMember = avatarZoom.uid
                ? (members || []).find(function (mm2) {
                    return String((mm2 && (mm2.userId || mm2.id)) || '') === avatarZoom.uid;
                  })
                : null;
              var avatarZoomExpiry = avatarZoomMember && avatarZoomMember.membershipExpiresAt;
              return (
              <div className="stelvio-rank-avatar-zoom-profile">
                <p className="stelvio-rank-avatar-zoom-line1">
                  <span>
                    {avatarZoom.rank
                      ? (avatarZoom.name ? avatarZoom.name + ' · ' : '') +
                        avatarZoom.rank.groupLabel +
                        ' 순위 ' +
                        (avatarZoom.rank.rank ? avatarZoom.rank.rank + '위' : '-')
                      : avatarZoom.name || ''}
                  </span>
                  {(isOwner || isAdmin) && avatarZoom.uid && isGroupPaid ? (
                    <span className="stelvio-rank-avatar-zoom-period-wrap">
                      {avatarZoomExpiry ? (
                        <span className="stelvio-rank-avatar-zoom-expiry-label">
                          {String(avatarZoomExpiry).slice(0, 10)}까지
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="stelvio-rank-avatar-zoom-period-btn"
                        aria-label="가입 기간 설정"
                        title="가입 기간(만료일) 설정"
                        onClick={function (e) {
                          e.preventDefault();
                          e.stopPropagation();
                          openExpiryModalFor('directEdit', avatarZoom.uid, avatarZoomExpiry);
                        }}
                      >
                        <img src="assets/img/event.svg" alt="" width="14" height="14" />
                      </button>
                    </span>
                  ) : null}
                </p>
                {canManagePtCoupons && avatarZoom.uid && avatarZoomMember ? (
                  <p className="stelvio-rank-avatar-zoom-line2 stelvio-pt-coupon-row">
                    <span>개인PT 쿠폰</span>
                    <button
                      type="button"
                      className="stelvio-pt-coupon-btn"
                      aria-label="쿠폰 1개 줄이기"
                      onClick={function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        changePtCoupons(avatarZoom.uid, (Number(ptCouponMap[avatarZoom.uid]) || 0) - 1);
                      }}
                    >
                      −
                    </button>
                    <strong className="stelvio-pt-coupon-count">{Number(ptCouponMap[avatarZoom.uid]) || 0}</strong>
                    <button
                      type="button"
                      className="stelvio-pt-coupon-btn"
                      aria-label="쿠폰 1개 늘리기"
                      onClick={function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        changePtCoupons(avatarZoom.uid, (Number(ptCouponMap[avatarZoom.uid]) || 0) + 1);
                      }}
                    >
                      +
                    </button>
                    <span>개</span>
                  </p>
                ) : null}
                {avatarZoom.rank ? (
                  <>
                    {avatarZoom.rank.line2Text ? (
                      <p className="stelvio-rank-avatar-zoom-line2">{avatarZoom.rank.line2Text}</p>
                    ) : (
                    <p className="stelvio-rank-avatar-zoom-line2">
                      전체 랭킹보드{' '}
                      {avatarZoom.rank.metaHtml ? (
                        <span dangerouslySetInnerHTML={{ __html: avatarZoom.rank.metaHtml }} />
                      ) : (
                        '-'
                      )}
                    </p>
                    )}
                    {avatarZoom.rank.segmentsLine ? (
                      <p className="stelvio-rank-avatar-zoom-line2">{avatarZoom.rank.segmentsLine}</p>
                    ) : null}
                    <p className="stelvio-rank-avatar-zoom-line3">{avatarZoom.rank.bottomLine || null}</p>
                  </>
                ) : null}
              </div>
              );
            })() : null}
          </div>
        </div>
      ) : null}
      {expiryModalTarget ? (function () {
        var firstDow = seoulFirstDayOfWeekSun0(expiryModalYear, expiryModalMonth);
        var dim = daysInGregorianMonth(expiryModalYear, expiryModalMonth);
        var cells = [];
        var ci;
        for (ci = 0; ci < firstDow; ci++) cells.push(null);
        for (ci = 1; ci <= dim; ci++) cells.push(ci);
        while (cells.length % 7 !== 0) cells.push(null);
        var seoulTodayYmd = getTodaySeoulYmd();
        var selectedYmd =
          expiryModalTarget.mode === 'joinRequest'
            ? joinRequestExpiryPick[expiryModalTarget.uid] || ''
            : '';
        return (
          <div
            className="fixed inset-0 flex items-end sm:items-center justify-center bg-black/45 p-3"
            style={{ zIndex: 2147483001 }}
            role="dialog"
            aria-modal="true"
            aria-label="가입 기간(만료일) 선택"
            onClick={closeExpiryModal}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden relative"
              onClick={function (e) { e.stopPropagation(); }}
            >
              <button
                type="button"
                className="absolute top-2 right-2 w-7 h-7 inline-flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800 text-base leading-none disabled:opacity-40"
                aria-label="닫기"
                disabled={expiryModalBusy}
                onClick={closeExpiryModal}
              >
                ✕
              </button>
              <div className="px-3 pt-3 text-center text-sm font-semibold text-slate-700">
                {expiryModalTarget.mode === 'joinRequest' ? '가입 기간(만료일) 선택' : '가입 기간(만료일) 수정'}
              </div>
              <div className="flex items-center justify-center gap-2 px-3 py-2 border-b border-slate-200 bg-slate-50 mt-2">
                <select
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm font-semibold text-slate-800"
                  aria-label="연도 선택"
                  value={expiryModalYear}
                  onChange={function (e) {
                    setExpiryModalYear(Number(e.target.value));
                  }}
                >
                  {(function () {
                    var baseYear = Number(seoulTodayYmd.slice(0, 4));
                    var opts = [];
                    var y;
                    for (y = baseYear; y <= baseYear + 3; y++) opts.push(y);
                    if (opts.indexOf(expiryModalYear) < 0) opts.push(expiryModalYear);
                    return opts.map(function (y2) {
                      return (
                        <option key={y2} value={y2}>
                          {y2}년
                        </option>
                      );
                    });
                  })()}
                </select>
                <select
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm font-semibold text-slate-800"
                  aria-label="월 선택"
                  value={expiryModalMonth}
                  onChange={function (e) {
                    setExpiryModalMonth(Number(e.target.value));
                  }}
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (m) {
                    return (
                      <option key={m} value={m}>
                        {m}월
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="p-3">
                <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500 mb-1">
                  {['일', '월', '화', '수', '목', '금', '토'].map(function (w) { return <div key={w}>{w}</div>; })}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {cells.map(function (cell, idx) {
                    if (cell == null) return <div key={'e' + idx} className="h-9" />;
                    var cellKey = dateKey(expiryModalYear, expiryModalMonth - 1, cell);
                    var isToday = cellKey === seoulTodayYmd;
                    var isSel = selectedYmd === cellKey;
                    return (
                      <button
                        key={cellKey}
                        type="button"
                        disabled={expiryModalBusy}
                        onClick={function () { handleExpiryDateSelect(cellKey); }}
                        className={
                          'h-9 rounded-lg text-sm disabled:opacity-40 ' +
                          (isSel ? 'bg-violet-600 text-white font-semibold ' : 'hover:bg-violet-50 text-slate-800 ') +
                          (isToday && !isSel ? ' ring-2 ring-violet-400 ring-inset ' : '')
                        }
                      >
                        {cell}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="mt-3 w-full py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 mb-3 disabled:opacity-40"
                  disabled={expiryModalBusy}
                  onClick={closeExpiryModal}
                >
                  닫기
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}
    </div>
  );
}

function regionLineFromRegions(regions) {
  var arr = Array.isArray(regions) ? regions : [];
  if (!arr.length) return '-';
  return arr
    .map(function (r) {
      return formatOpenRidingRegionShort(r);
    })
    .join(' · ');
}

/** 오픈 라이딩방 단일 앱: 컴팩트 달력·목록 ↔ 생성 ↔ 상세 */
function OpenRidingRoomApp(props) {
  var storage = props.storage;
  var userLabel = props.userLabel || '라이더';
  var gsEarly = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
  var clubCategory = useMemo(
    function () {
      if (props.clubCategory) {
        return typeof gsEarly.normalizeRidingGroupCategory === 'function'
          ? gsEarly.normalizeRidingGroupCategory(props.clubCategory)
          : String(props.clubCategory).toUpperCase() === 'RUN'
            ? 'RUN'
            : 'CYCLE';
      }
      if (
        typeof window !== 'undefined' &&
        typeof window.resolveOpenRidingMoimCategory === 'function'
      ) {
        return window.resolveOpenRidingMoimCategory();
      }
      if (typeof gsEarly.resolveRidingGroupCategoryFromActiveSport === 'function') {
        return gsEarly.resolveRidingGroupCategoryFromActiveSport();
      }
      if (
        typeof window !== 'undefined' &&
        window.sportCategoryRoutes &&
        typeof window.sportCategoryRoutes.getActiveSport === 'function'
      ) {
        return window.sportCategoryRoutes.getActiveSport() === 'run' ? 'RUN' : 'CYCLE';
      }
      return 'CYCLE';
    },
    [props.clubCategory]
  );

  var moimCopy = useMemo(
    function () {
      return getOpenRidingMoimCopy(clubCategory);
    },
    [clubCategory]
  );

  /**
   * 모바일(특히 안드로이드)에서 gstatic CDN에서 Firebase SDK를 내려받는 시간이 4초를 넘기면
   * stelvioDeferredModules.js의 초기 대기가 firestoreV9를 못 잡은 채 넘어가 props.firestore가
   * null로 고정되고, 이 컴포넌트는 그 mount 동안 계속 null을 들고 있어 달력 조회(useOpenRiding)가
   * "db 없음"으로 조용히 스킵되며 빈 달력만 보이는 문제가 있었다. userId와 동일하게 firestore도
   * 로컬 상태로 들고 있다가 window.firestoreV9가 뒤늦게 준비되면 재동기화한다.
   */
  var _fsEff = useState(function () {
    return props.firestore || (typeof window !== 'undefined' ? window.firestoreV9 || null : null);
  });
  var firestore = _fsEff[0];
  var setFirestore = _fsEff[1];

  useEffect(
    function () {
      if (firestore) return undefined;
      function syncFirestore() {
        if (typeof window !== 'undefined' && window.firestoreV9) {
          setFirestore(window.firestoreV9);
        }
      }
      syncFirestore();
      var onReady = function () {
        syncFirestore();
      };
      try {
        if (typeof window !== 'undefined') {
          window.addEventListener('stelvio-firestoreV9-ready', onReady);
        }
      } catch (eL0) {}
      // 이벤트를 놓쳤을 가능성(리스너 등록 전에 이미 dispatch됨)에 대비한 폴백 폴링 — 최대 20초
      var start = Date.now();
      var pollId = setInterval(function () {
        if (typeof window === 'undefined') return;
        if (window.firestoreV9) {
          setFirestore(window.firestoreV9);
          clearInterval(pollId);
        } else if (Date.now() - start > 20000) {
          clearInterval(pollId);
        }
      }, 500);
      return function () {
        try {
          if (typeof window !== 'undefined') {
            window.removeEventListener('stelvio-firestoreV9-ready', onReady);
          }
        } catch (eU0) {}
        clearInterval(pollId);
      };
    },
    [firestore]
  );

  /** 2026-11-03 Firestore 내부 오류로 새 인스턴스가 만들어지면(stelvioRecoverFirestoreV9) 새 db로 교체 */
  useEffect(function () {
    if (typeof window === 'undefined') return undefined;
    var onRecovered = function () {
      if (window.firestoreV9) setFirestore(window.firestoreV9);
    };
    window.addEventListener('stelvio-firestoreV9-recovered', onRecovered);
    return function () { window.removeEventListener('stelvio-firestoreV9-recovered', onRecovered); };
  }, []);

  /** PC/모바일: Firebase 세션 복원 전에는 Firestore가 permission-denied — UID를 auth와 동기화 */
  var _uidEff = useState(function () {
    return String(props.userId || '').trim();
  });
  var effectiveUserId = _uidEff[0];
  var setEffectiveUserId = _uidEff[1];

  useEffect(
    function () {
      function syncUid() {
        var id = '';
        try {
          if (typeof window !== 'undefined' && typeof window.getOpenRidingUserId === 'function') {
            id = String(window.getOpenRidingUserId() || '').trim();
          }
        } catch (e0) {}
        if (id) setEffectiveUserId(id);
      }
      syncUid();
      var unsub = null;
      try {
        if (
          typeof window !== 'undefined' &&
          window.authV9 &&
          typeof window.authV9.onAuthStateChanged === 'function'
        ) {
          unsub = window.authV9.onAuthStateChanged(syncUid);
        }
      } catch (e1) {}
      return function () {
        if (typeof unsub === 'function') {
          try {
            unsub();
          } catch (e2) {}
        }
      };
    },
    []
  );

  /** 라이딩 생성(그룹세션) > 클럽 전용 워크아웃 > "새 클럽 전용 워크아웃 만들기"로 워크아웃
   * 작성 화면에 다녀오면 openRidingRoomScreen이 통째로 재마운트되므로, 남겨둔 드래프트가
   * 있으면 처음부터 그 생성/수정 폼으로 바로 돌아간다(OpenRidingCreateForm이 나머지
   * 필드값·새 워크아웃 자동 선택을 이어서 복원). */
  var _v = useState(function () {
    var resumeDraft = peekOpenRidingClubWorkoutDraftForResume();
    if (resumeDraft) return resumeDraft.editRideId ? 'edit' : 'create';
    return props.initialView === 'groups' ? 'groups' : 'main';
  });
  var view = _v[0];
  var setView = _v[1];
  var _rid = useState(function () {
    var resumeDraft = peekOpenRidingClubWorkoutDraftForResume();
    return resumeDraft && resumeDraft.editRideId ? String(resumeDraft.editRideId) : null;
  });
  var detailRideId = _rid[0];
  var setDetailRideId = _rid[1];
  var _copyFrom = useState(null);
  var copyFromRideId = _copyFrom[0];
  var setCopyFromRideId = _copyFrom[1];
  var _groupInviteSeed = useState(null);
  var groupInviteSeed = _groupInviteSeed[0];
  var setGroupInviteSeed = _groupInviteSeed[1];
  /** 클럽/크루 상세 "모임 생성"으로 만들 때만 채움 — 생성 시 rides.groupId로 저장돼 그 그룹
      상세의 캘린더가 자신의 모임만 필터링해서 보여줄 수 있게 한다. */
  var _createFromGroupId = useState(function () {
    var resumeDraft = peekOpenRidingClubWorkoutDraftForResume();
    return resumeDraft && !resumeDraft.editRideId ? String(resumeDraft.groupId || '') : '';
  });
  var createFromGroupId = _createFromGroupId[0];
  var setCreateFromGroupId = _createFromGroupId[1];
  /** 클럽/크루 상세 화면이 자신의 수정·삭제 권한 상태를 화면 상단 제목 라인 버튼에 올려보내는 곳 */
  var _groupHeaderActions = useState(null);
  var groupDetailHeaderActions = _groupHeaderActions[0];
  var setGroupDetailHeaderActions = _groupHeaderActions[1];
  var _gfd = useState(null);
  var detailGroupId = _gfd[0];
  var setDetailGroupId = _gfd[1];
  var _pic = useState(0);
  var pendingIncomingCount = _pic[0];
  var setPendingIncomingCount = _pic[1];

  var _pgj = useState(0);
  var pendingGroupJoinCount = _pgj[0];
  var setPendingGroupJoinCount = _pgj[1];

  var _gjm = useState({});
  var groupJoinCountMap = _gjm[0];
  var setGroupJoinCountMap = _gjm[1];

  useEffect(
    function () {
      if (!firestore || !effectiveUserId) {
        setPendingIncomingCount(0);
        return;
      }
      var fr = typeof window !== 'undefined' ? window.openRidingFriendsService || {} : {};
      if (typeof fr.countPendingIncomingFriendRequests !== 'function') return;
      var cancelled = false;
      fr.countPendingIncomingFriendRequests(firestore, effectiveUserId).then(function (n) {
        if (!cancelled) setPendingIncomingCount(typeof n === 'number' ? n : 0);
      }).catch(function () {
        if (!cancelled) setPendingIncomingCount(0);
      });
      return function () {
        cancelled = true;
      };
    },
    [firestore, effectiveUserId, view]
  );

  useEffect(
    function () {
      if (!firestore || !effectiveUserId) {
        setPendingGroupJoinCount(0);
        setGroupJoinCountMap({});
        return;
      }
      var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
      if (typeof gs.subscribeMyManagedGroupsJoinRequestCounts !== 'function') return;
      var unsub = gs.subscribeMyManagedGroupsJoinRequestCounts(firestore, effectiveUserId, function (total, countMap) {
        setPendingGroupJoinCount(typeof total === 'number' ? total : 0);
        setGroupJoinCountMap(countMap || {});
      });
      return function () {
        if (typeof unsub === 'function') unsub();
      };
    },
    [firestore, effectiveUserId]
  );

  var _pir = useState(0);
  var pendingInvitedRidesCount = _pir[0];
  var setPendingInvitedRidesCount = _pir[1];

  var _hrc = useState(0);
  var hostedRidesCount = _hrc[0];
  var setHostedRidesCount = _hrc[1];

  var _cic = useState(0);
  var crewInviteCount = _cic[0];
  var setCrewInviteCount = _cic[1];

  var _cim = useState({});
  var crewInviteMap = _cim[0];
  var setCrewInviteMap = _cim[1];

  var _hicm = useState({});
  var hostedInCrewMap = _hicm[0];
  var setHostedInCrewMap = _hicm[1];

  var _hicc = useState(0);
  var hostedInCrewCount = _hicc[0];
  var setHostedInCrewCount = _hicc[1];

  /* 미입금 정산 배지(빨강 원 + ₩) — app.js의 베이스캠프 배지 폴링 결과(window.stelvioBasecampBadgeCounts)를
     재사용한다(별도 조회 없음). app.js가 90초 폴링/포그라운드 복귀마다 갱신하며 'stelvio-badge-counts-updated'
     이벤트로 통지한다. */
  var _sus = useState(function () {
    var c = (typeof window !== 'undefined' && window.stelvioBasecampBadgeCounts) || null;
    if (!c) return 0;
    return clubCategory === 'RUN' ? Number(c.settlementUnpaidRun) || 0 : Number(c.settlementUnpaidCycle) || 0;
  });
  var settlementUnpaidCount = _sus[0];
  var setSettlementUnpaidCount = _sus[1];

  useEffect(
    function () {
      function applyFromCounts(c) {
        if (!c) return;
        setSettlementUnpaidCount(clubCategory === 'RUN' ? Number(c.settlementUnpaidRun) || 0 : Number(c.settlementUnpaidCycle) || 0);
      }
      applyFromCounts(typeof window !== 'undefined' ? window.stelvioBasecampBadgeCounts : null);
      function onBadgeCountsUpdated(e) {
        applyFromCounts((e && e.detail) || (typeof window !== 'undefined' ? window.stelvioBasecampBadgeCounts : null));
      }
      if (typeof window !== 'undefined') window.addEventListener('stelvio-badge-counts-updated', onBadgeCountsUpdated);
      return function () {
        if (typeof window !== 'undefined') window.removeEventListener('stelvio-badge-counts-updated', onBadgeCountsUpdated);
      };
    },
    [clubCategory]
  );

  /* pendingInvitedRidesCount(하단 네비 라이딩/러닝 배지)는 이제 서버 폴링이 아니라
     OpenRidingCalendarMain의 [나의 라이딩] 리스트(초대됨 항목 수)에서 직접 보고받는다
     (onInvitedRidesCountChange) — 화면에 실제 표시되는 개수와 배지 숫자를 일치시키기 위함.
     이 폴링은 크루(그룹) 관련 배지(crewInviteCount/Map, hostedInCrewMap/Count)만 계속 공급한다. */
  useEffect(
    function () {
      if (!effectiveUserId) {
        setCrewInviteCount(0);
        setCrewInviteMap({});
        setHostedInCrewMap({});
        setHostedInCrewCount(0);
        return;
      }
      var gs = typeof window !== 'undefined' ? window.openRidingGroupService || {} : {};
      if (typeof gs.subscribeMyInvitedRidesCount !== 'function') return;
      var unsub = gs.subscribeMyInvitedRidesCount(effectiveUserId, clubCategory, function (n, crewN, crewMap, hostedMap) {
        setCrewInviteCount(typeof crewN === 'number' ? crewN : 0);
        setCrewInviteMap(crewMap && typeof crewMap === 'object' ? crewMap : {});
        var hMap = hostedMap && typeof hostedMap === 'object' ? hostedMap : {};
        setHostedInCrewMap(hMap);
        var total = 0;
        Object.keys(hMap).forEach(function (k) {
          total += Number(hMap[k]) || 0;
        });
        setHostedInCrewCount(total);
      });
      return function () {
        if (typeof unsub === 'function') unsub();
      };
    },
    [effectiveUserId, clubCategory]
  );

  function handleEditNavDeleteRide() {
    if (!firestore || !effectiveUserId || !detailRideId) return;
    var svc = typeof window !== 'undefined' ? window.openRidingService || {} : {};
    if (typeof svc.deleteRideByHost !== 'function') return;
    if (!window.confirm('등록한 라이딩을 삭제하시겠습니까? 삭제 후에는 복구할 수 없습니다.')) return;
    svc
      .deleteRideByHost(firestore, detailRideId, effectiveUserId)
      .then(function () {
        setDetailRideId(null);
        setView('main');
      })
      .catch(function (err) {
        /* RIDE_NOT_FOUND: confirmDeleteRide와 동일 — 이미 삭제된 상태라 정상 종료 처리. */
        var msg = (err && err.message) || '';
        if (msg === 'RIDE_NOT_FOUND') {
          setDetailRideId(null);
          setView('main');
          return;
        }
        console.warn('[openRiding] deleteRideByHost', err);
        alert('삭제에 실패했습니다.');
      });
  }

  var headerTitle =
    view === 'create' || view === 'copy'
      ? clubCategory === 'RUN'
        ? '러닝 모임 생성'
        : '라이딩 생성'
      : view === 'edit'
        ? clubCategory === 'RUN'
          ? '러닝 모임 수정'
          : '라이딩 수정'
        : view === 'detail'
          ? '세부 내용'
          : view === 'filter'
            ? '맞춤 필터 설정'
            : view === 'friends'
              ? '친구 관리'
              : view === 'groups'
                ? moimCopy.groupsListTitle
                : view === 'groupCreate'
                  ? '클럽 만들기'
                  : view === 'groupEdit'
                    ? '클럽 수정'
                    : view === 'groupDetail'
                      ? moimCopy.groupDetailTitle
                      : moimCopy.screenTitle;

  var useGlassBottomNavSpacer = !!(
    firestore &&
    (view === 'main' ||
      view === 'filter' ||
      view === 'create' ||
      view === 'copy' ||
      view === 'friends' ||
      view === 'groups' ||
      view === 'groupCreate' ||
      view === 'groupEdit' ||
      (view === 'groupDetail' && detailGroupId) ||
      (view === 'detail' && detailRideId) ||
      (view === 'edit' && detailRideId))
  );

  var inner = null;
  if (!firestore) {
    inner = (
      <div className="p-4 text-center text-sm text-amber-900 rounded-xl border border-amber-200 bg-amber-50">
        Firestore에 연결되지 않았습니다. 네트워크 또는 로그인 상태를 확인한 뒤 다시 시도해 주세요.
      </div>
    );
  } else if (view === 'groupDetail' && detailGroupId) {
    inner = (
      <OpenRidingGroupDetailView
        firestore={firestore}
        userId={effectiveUserId}
        groupId={detailGroupId}
        moimCopy={moimCopy}
        onHeaderActionsChange={setGroupDetailHeaderActions}
        onBack={function () {
          setGroupDetailHeaderActions(null);
          setDetailGroupId(null);
          setView('groups');
        }}
        onEdit={function () {
          setView('groupEdit');
        }}
        onCreateRide={function (inviteRows, groupName, groupIdForRide) {
          setGroupInviteSeed(Array.isArray(inviteRows) ? inviteRows : []);
          setCreateFromGroupId(String(groupIdForRide || '').trim());
          setCopyFromRideId(null);
          setDetailRideId(null);
          setView('create');
        }}
        onSelectGroupRide={function (rideId) {
          setGroupDetailHeaderActions(null);
          setDetailRideId(rideId);
          setView('detail');
        }}
      />
    );
  } else if (view === 'groupEdit' && detailGroupId) {
    inner = (
      <OpenRidingGroupForm
        firestore={firestore}
        storage={storage}
        userId={effectiveUserId}
        editGroupId={detailGroupId}
        clubCategory={clubCategory}
        onCancel={function () {
          setView('groupDetail');
        }}
        onSaved={function () {
          setView('groupDetail');
        }}
      />
    );
  } else if (view === 'groupCreate') {
    inner = (
      <OpenRidingGroupForm
        firestore={firestore}
        storage={storage}
        userId={effectiveUserId}
        clubCategory={clubCategory}
        onCancel={function () {
          setView('groups');
        }}
        onSaved={function () {
          setView('groups');
        }}
      />
    );
  } else if (view === 'groups') {
    inner = (
      <OpenRidingGroupsList
        firestore={firestore}
        userId={effectiveUserId}
        clubCategory={clubCategory}
        joinRequestCountMap={groupJoinCountMap}
        crewInviteCountMap={crewInviteMap}
        hostedInCrewCountMap={hostedInCrewMap}
        onOpenDetail={function (id) {
          setDetailGroupId(id);
          setView('groupDetail');
        }}
        onCreate={function () {
          setView('groupCreate');
        }}
      />
    );
  } else if (view === 'create') {
    inner = (
      <OpenRidingCreateForm
        firestore={firestore}
        storage={storage}
        hostUserId={effectiveUserId}
        moimCategory={clubCategory}
        moimCopy={moimCopy}
        initialInviteSelected={groupInviteSeed}
        presetGroupId={createFromGroupId}
        onCreated={function () {
          // 클럽 상세 > 라이딩 생성(그룹세션 포함)으로 만든 경우 → 그 클럽 상세로 복귀
          var returnGroupId = String(createFromGroupId || '').trim();
          setGroupInviteSeed(null);
          setCreateFromGroupId('');
          if (returnGroupId) {
            setDetailGroupId(returnGroupId);
            setView('groupDetail');
          } else {
            setView('main');
          }
        }}
      />
    );
  } else if (view === 'copy' && copyFromRideId) {
    inner = (
      <OpenRidingCreateForm
        firestore={firestore}
        storage={storage}
        hostUserId={effectiveUserId}
        moimCategory={clubCategory}
        copyFromRideId={copyFromRideId}
        onCreated={function () {
          setCopyFromRideId(null);
          setView('main');
        }}
        onCopyCancel={function () {
          setCopyFromRideId(null);
          setView('detail');
        }}
      />
    );
  } else if (view === 'edit' && detailRideId) {
    inner = (
      <OpenRidingCreateForm
        firestore={firestore}
        storage={storage}
        hostUserId={effectiveUserId}
        moimCategory={clubCategory}
        editRideId={detailRideId}
        onCreated={function () { setView('main'); }}
        onEditSaved={function () { setView('detail'); }}
        onEditNavDetail={function () {
          setView('detail');
        }}
      />
    );
  } else if (view === 'detail' && detailRideId) {
    inner = (
      <OpenRidingDetail
        firestore={firestore}
        storage={storage}
        rideId={detailRideId}
        userId={effectiveUserId}
        onBack={function () { setView('main'); }}
        onOpenEdit={function () { setView('edit'); }}
        onOpenCopy={function () {
          setCopyFromRideId(detailRideId);
          setView('copy');
        }}
        onHome={goOpenRidingMoimHomeScreen}
      />
    );
  } else if (view === 'friends') {
    inner = (
      <OpenRidingFriendsManage
        firestore={firestore}
        userId={effectiveUserId}
        onBack={function () { setView('main'); }}
      />
    );
  } else {
    inner = (
      <OpenRidingCalendarMain
        firestore={firestore}
        storage={storage}
        userId={effectiveUserId}
        userLabel={userLabel}
        compact={true}
        filterPageOpen={view === 'filter'}
        onOpenFilterPage={function () { setView('filter'); }}
        onCloseFilterPage={function () { setView('main'); }}
        onOpenCreate={function () {
          setDetailGroupId(null);
          setView('create');
        }}
        onSelectRide={function (id) {
          setDetailGroupId(null);
          setDetailRideId(id);
          setView('detail');
        }}
        moimCopy={moimCopy}
        moimCategory={clubCategory}
        onInvitedRidesCountChange={setPendingInvitedRidesCount}
        onHostedRidesCountChange={setHostedRidesCount}
      />
    );
  }

  /* 스크롤/.open-riding-app-body 터치: style.css — html/body overflow 미적용, 스크롤 래퍼에 pointer-events 미무력화 */
  return (
    <div className="open-riding-app-root relative z-0">
      <div className="open-riding-inner-header">
        <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center w-full min-w-0 flex-1 gap-x-1">
          {view === 'groupDetail' && detailGroupId ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100/90 -ml-0.5"
              onClick={function () {
                setDetailGroupId(null);
                setView('groups');
              }}
              aria-label="클럽 관리로 뒤로"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : view === 'detail' && detailRideId ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100/90 -ml-0.5"
              onClick={function () {
                setDetailRideId(null);
                /* 클럽/크루 상세의 모임 캘린더에서 들어온 세부 내용이면(onSelectGroupRide가
                   detailGroupId를 지우지 않고 유지) 원래 있던 그 클럽/크루 상세로 돌아간다 —
                   메인 캘린더에서 들어온 경우(onSelectRide가 detailGroupId를 null로 지움)에는
                   기존처럼 라이딩 모임 화면으로 돌아간다(2026-08). */
                if (detailGroupId) {
                  setView('groupDetail');
                  return;
                }
                setView('main');
              }}
              aria-label={detailGroupId ? moimCopy.groupDetailBackAria : '라이딩 모임으로 뒤로'}
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : view === 'edit' && detailRideId ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100/90 -ml-0.5"
              onClick={function () {
                setView('detail');
              }}
              aria-label="세부 내용으로 뒤로"
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : view === 'create' || view === 'copy' ? (
            <button
              type="button"
              className="open-riding-action-btn shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100/90 -ml-0.5"
              onClick={function () {
                if (view === 'copy') {
                  setCopyFromRideId(null);
                  setView('detail');
                  return;
                }
                setGroupInviteSeed(null);
                setCreateFromGroupId('');
                if (detailGroupId) {
                  setView('groupDetail');
                  return;
                }
                setView('main');
              }}
              aria-label={
                view === 'copy'
                  ? '세부 내용으로 뒤로'
                  : detailGroupId && groupInviteSeed
                    ? moimCopy.groupDetailBackAria
                    : '라이딩 모임으로 뒤로'
              }
            >
              <svg
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          ) : (
            <span className="shrink-0 inline-block w-9 h-9" aria-hidden="true" />
          )}
          <h1 className="open-riding-screen-title m-0 min-w-0 px-0.5 text-center truncate" title={headerTitle}>
            {headerTitle}
          </h1>
          {view === 'groupDetail' && groupDetailHeaderActions ? (
            /* justify-end라 삭제 아이콘은 우측 끝에 그대로 고정되고, gap을 늘리면 수정 아이콘만
               좌측으로 밀려난다. 아이콘 확대(17px→22px)가 좁은 뷰포트에서 육안으로 잘 구분되지
               않는다는 피드백이 있어 28px로 더 키우고, width/height 속성만으로는 혹시 모를 외부
               CSS(가능성은 낮지만) 간섭을 완전히 배제하기 위해 style로도 명시적으로 고정했다
               (2026-08). 상단 헤더는 grid-cols-[2.25rem_1fr_2.25rem] 고정 폭(우측 칸 36px)이지만
               그리드 셀이 overflow를 clip하지 않아 초과분은 시각적으로 그대로 유지된다. */
            <div className="shrink-0 flex items-center justify-end gap-2">
              <button
                type="button"
                className="p-0 m-0 border-0 bg-transparent inline-flex items-center justify-center disabled:opacity-50"
                disabled={!!groupDetailHeaderActions.busy}
                onClick={groupDetailHeaderActions.onEdit}
                aria-label={moimCopy.groupDetailTitle + ' 수정'}
                title="수정"
              >
                <img
                  src="assets/img/edit2.png"
                  alt=""
                  width={23}
                  height={23}
                  style={{ width: '23px', height: '23px', minWidth: '23px', minHeight: '23px', maxWidth: 'none' }}
                  className="block object-contain"
                  decoding="async"
                />
              </button>
              <button
                type="button"
                className="p-0 m-0 border-0 bg-transparent inline-flex items-center justify-center disabled:opacity-50"
                disabled={!!groupDetailHeaderActions.busy || !groupDetailHeaderActions.canDelete}
                onClick={groupDetailHeaderActions.onDelete}
                aria-label="그룹 삭제"
                title="그룹 삭제"
              >
                <img
                  src="assets/img/delete2.png"
                  alt=""
                  width={23}
                  height={23}
                  style={{ width: '23px', height: '23px', minWidth: '23px', minHeight: '23px', maxWidth: 'none' }}
                  className="block object-contain"
                  decoding="async"
                />
              </button>
            </div>
          ) : (view === 'main' || view === 'groups') && firestore && effectiveUserId ? (
            /* 생성(+) — 예전 좌하단 플로팅 버튼을 제목과 같은 수평선 우측으로 이동.
               main: 라이딩 모임·러닝 크루 생성 / groups: 클럽·크루 생성 */
            <button
              type="button"
              className="open-riding-action-btn open-riding-header-create-btn shrink-0 inline-flex h-9 w-9 items-center justify-center rounded-full border-0 text-white box-border justify-self-end"
              style={{
                background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
                boxShadow: '0 2px 8px rgba(102, 126, 234, 0.4)'
              }}
              title={view === 'groups' ? (clubCategory === 'RUN' ? '크루 생성' : '클럽 생성') : clubCategory === 'RUN' ? '러닝 모임 생성' : '라이딩 생성'}
              aria-label={view === 'groups' ? (clubCategory === 'RUN' ? '크루 생성' : '클럽 생성') : clubCategory === 'RUN' ? '러닝 모임 생성' : '라이딩 생성'}
              onClick={function () {
                if (view === 'groups') {
                  setView('groupCreate');
                  return;
                }
                setDetailGroupId(null);
                setView('create');
              }}
            >
              <svg width="22" height="22" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" d="M12 4v16m8-8H4" />
              </svg>
            </button>
          ) : (
            <span className="shrink-0 inline-block w-9 h-9" aria-hidden="true" />
          )}
        </div>
      </div>
      {/* 스크롤 전용 본문: pseudo는 pointer-events:none. 메인·필터는 글래스 하단 네비만큼 하단 여백(style.css) */}
      <div
        className={
          'open-riding-app-body flex-1 min-h-0 overflow-y-auto px-1 w-full box-border ' +
          (view === 'groupDetail' && detailGroupId ? 'open-riding-app-body--group-detail-no-scrollbar ' : '') +
          (view === 'groups' ? 'open-riding-app-body--groups-no-scrollbar ' : '') +
          ((view === 'detail' && detailRideId) || (view === 'groupDetail' && detailGroupId)
            ? 'open-riding-app-body--riding-detail '
            : 'pt-2 ') +
          (useGlassBottomNavSpacer
            ? 'open-riding-app-body--glass-nav-spacer' +
              (view === 'edit' && detailRideId ? ' open-riding-app-body--ride-edit' : '')
            : 'pb-[calc(1rem+env(safe-area-inset-bottom,0px))]')
        }
      >
        {inner}
      </div>
      {firestore &&
      (view === 'main' ||
        view === 'filter' ||
        view === 'create' ||
        view === 'copy' ||
        view === 'friends' ||
        view === 'groups' ||
        view === 'groupCreate' ||
        view === 'groupEdit' ||
        (view === 'groupDetail' && detailGroupId) ||
        (view === 'detail' && detailRideId) ||
        (view === 'edit' && detailRideId)) ? (
        <OpenRidingBottomGlassNav
          navVariant={
            view === 'filter'
              ? 'filter'
              : view === 'friends'
                ? 'friends'
                : view === 'groups' ||
                    view === 'groupCreate' ||
                    view === 'groupEdit' ||
                    (view === 'groupDetail' && detailGroupId)
                  ? 'groups'
                  : 'main'
          }
          onHome={goOpenRidingMoimHomeScreen}
          onMoim={function () {
            setDetailGroupId(null);
            setDetailRideId(null);
            setView('main');
          }}
          onFilter={function () {
            setView('filter');
          }}
          onCreate={function () {
            setDetailGroupId(null);
            setGroupInviteSeed(null);
            setCreateFromGroupId('');
            setView('create');
          }}
          onGroups={function () {
            setDetailRideId(null);
            setDetailGroupId(null);
            setView('groups');
          }}
          onFriends={function () {
            setDetailGroupId(null);
            setView('friends');
          }}
          pendingIncomingCount={pendingIncomingCount}
          pendingGroupJoinCount={pendingGroupJoinCount}
          crewInviteCount={crewInviteCount}
          hostedInCrewCount={hostedInCrewCount}
          pendingInvitedRidesCount={pendingInvitedRidesCount}
          hostedRidesCount={hostedRidesCount}
          settlementUnpaidCount={settlementUnpaidCount}
          userId={effectiveUserId}
          moimCopy={moimCopy}
        />
      ) : null}
    </div>
  );
}

if (typeof window !== 'undefined') {
  window.OpenRidingCalendarMain = OpenRidingCalendarMain;
  window.OpenRidingCreateForm = OpenRidingCreateForm;
  window.OpenRidingDetail = OpenRidingDetail;
  window.OpenRidingFriendsManage = OpenRidingFriendsManage;
  window.OpenRidingRoomApp = OpenRidingRoomApp;
  window.openRidingBridgeOpenAddressBook = openRidingBridgeOpenAddressBook;
  /* GPX → 지도·고도표(ON/OFF 상호작용 토글 포함) 재사용 위젯 — 대회 코스맵(competitionAdminForm.js·
     competitionBottomSheet.js)에서 동일 컴포넌트를 별도 React 루트로 마운트해 재사용한다 */
  window.OpenRidingGpxCoursePanel = OpenRidingGpxCoursePanel;
  window.openRidingLoadGpxText = loadGpxTextFromUrl;
}
