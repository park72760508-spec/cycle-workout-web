/**
 * 친구 초대 이벤트 (2026-10-15)
 *
 * - 추천인 코드: 사용자별 고유 6자리(대문자·숫자) — referralCodes/{code} { uid } 를 생성 전용으로 만들어 소유를 보장하고,
 *   users/{uid}.referral_code 에 저장해 이후 계속 같은 코드를 쓴다.
 * - 초대 링크: https://stelvio.ai.kr/?ref=CODE → 접속 시 코드를 기억했다가 사용자 등록 화면 추천인 코드 칸에 자동 입력.
 * - 추천 인정: 신규 가입 시 users/{uid} 생성과 같은 묶음 쓰기(batch)로만 referralClaims/{신규 uid} 를 만들 수 있다
 *   (보안 규칙: 가입 전 문서 없음 + 가입 후 문서 있음 + 코드 소유자 일치 + 본인 코드 불가) → 기존 회원·재가입은 인정 안 됨.
 * - 카운트: referralClaims 중 referrerUid == 나 인 문서 수. 10명 이상이면 기념품 신청(구글 폼) 활성.
 * - 기념품 신청(2026-10-16): 구글 폼 대신 자체 신청 화면 — referralGiftRequests/{uid} 문서 1개(생성 전용)로
 *   계정당 1건(발송 전까지 본인 수정·취소 가능). 관리자는 마이 화면 '기념품 신청' 탭에서 목록 확인·CSV(배송 파일) 다운로드.
 * - 공유: 카카오 JavaScript 키(window.STELVIO_KAKAO_JS_KEY)가 있으면 카카오톡 공유, 없으면 기기 공유 시트 → 링크 복사.
 */
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  runTransaction,
  deleteField,
  collection,
  query,
  where,
  getCountFromServer,
  getDocs,
  writeBatch,
  serverTimestamp
} from '/assets/js/vendor/firebasejs/10.14.1/firebase-firestore.js';

export const REFERRAL_GOAL = 10;
export const GIFT_SIZES = [
  { value: 'XS', label: 'XS', range: '225~240mm', stock: 30 },
  { value: 'S', label: 'S', range: '240~255mm', stock: 40 },
  { value: 'M', label: 'M', range: '255~270mm', stock: 80 },
  { value: 'L', label: 'L', range: '270~285mm', stock: 50 }
];
const GIFT_REQ_COLLECTION = 'referralGiftRequests';
/* 사이즈별 신청(사용) 수량 — referralGiftStock/sizes { XS, S, M, L }.
 * 신청 1건 = 2개. 신청·사이즈 변경·취소 때 신청 문서와 같은 트랜잭션으로 ±2 하고, 보안 규칙이 짝과 한도(stock)를 검증한다. */
const GIFT_STOCK_COLLECTION = 'referralGiftStock';
/** 신청 1건당 소진 수량 — 친구 10명 달성 시 양말 2개 증정 */
export const GIFT_PER_REQUEST = 2;

/** 신청 문서에 기록된 소진 수량 — qty 필드가 없는 초기(재고 기능 이전 테스트) 신청은 1개로 본다 */
function reqQty(r) {
  const q = r && typeof r.get === 'function' ? r.get('qty') : r && r.qty;
  return Number(q) > 0 ? Number(q) : 1;
}
const GIFT_STOCK_DOC = 'sizes';

function stockRef() {
  return doc(db(), GIFT_STOCK_COLLECTION, GIFT_STOCK_DOC);
}

function zeroStock() {
  const z = {};
  GIFT_SIZES.forEach((sz) => { z[sz.value] = 0; });
  return z;
}

/* 사이즈별 할당(총) 수량 — 관리자가 '기념품 신청' 탭에서 조정(referralGiftStock/caps). 문서가 없으면 GIFT_SIZES.stock 기본값 */
const GIFT_CAPS_DOC = 'caps';

function capsRef() {
  return doc(db(), GIFT_STOCK_COLLECTION, GIFT_CAPS_DOC);
}

function defaultCaps() {
  const c = {};
  GIFT_SIZES.forEach((sz) => { c[sz.value] = sz.stock; });
  return c;
}

function capsFromSnap(snap) {
  const c = defaultCaps();
  if (snap && snap.exists()) {
    GIFT_SIZES.forEach((sz) => {
      const v = Number(snap.get(sz.value));
      if (Number.isFinite(v) && v >= 0) c[sz.value] = v;
    });
  }
  return c;
}

export async function getGiftCaps() {
  return capsFromSnap(await getDoc(capsRef()));
}

function stockCap(size, caps) {
  return Number((caps || defaultCaps())[size]) || 0;
}

/** 신규 신청이 가능한 사이즈가 하나라도 남았는지 */
function anyGiftSizeAvailable(used, caps) {
  return GIFT_SIZES.some((sz) => stockCap(sz.value, caps) - (Number(used[sz.value]) || 0) >= GIFT_PER_REQUEST);
}

/** 사이즈별 사용 수량 { XS: n, ... } — 문서가 없으면 0으로 만들어 둔다 */
export async function getGiftStockUsed() {
  const snap = await getDoc(stockRef());
  if (snap.exists()) return Object.assign(zeroStock(), snap.data());
  try {
    await setDoc(stockRef(), zeroStock()); // 규칙: 전부 0일 때만 생성 가능
  } catch (e) {
    /* 다른 사용자가 먼저 만들었을 수 있음 */
  }
  const again = await getDoc(stockRef());
  return Object.assign(zeroStock(), again.exists() ? again.data() : {});
}

class GiftStockError extends Error {}
export const GIFT_IMAGE_URL = 'https://stelvio.ai.kr/assets/img/stelviogift_v2_720.jpg';
const SITE_URL = 'https://stelvio.ai.kr/';
const LS_REF_KEY = 'stelvioPendingReferralCode';
const CODE_RE = /^[A-Z0-9]{6}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 혼동 문자(0·O·1·I) 제외

function db() {
  return typeof window !== 'undefined' ? window.firestoreV9 : null;
}

function currentUid() {
  try {
    return (window.authV9 && window.authV9.currentUser && window.authV9.currentUser.uid) || '';
  } catch (e) {
    return '';
  }
}

export function normalizeReferralCode(v) {
  const s = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CODE_RE.test(s) ? s : '';
}

function randomCode() {
  const buf = new Uint8Array(6);
  window.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

export function inviteUrl(code) {
  return SITE_URL + '?ref=' + encodeURIComponent(code);
}

/**
 * 내 추천인 코드 — 2026-10-15 수정:
 *  기준은 referralCodes 중 내 uid 로 가장 먼저 만들어진 코드(어느 기기·화면에서 불러도 같은 코드).
 *  이전 버전은 팝업·프로필·초대 버튼이 동시에 호출하거나 기존 코드 확인이 한 번 실패하면 새 코드를 또 만들어
 *  화면마다 다른 코드가 보였다 → ① 같은 페이지 안에서는 한 번만 조회(single-flight)
 *  ② 조회가 실패하면 새로 만들지 않고 오류 ③ 내 코드가 하나도 없을 때만 발급.
 *  이미 만들어진 다른 코드들도 소유자가 나이므로 그 코드로 가입한 친구는 그대로 집계된다.
 */
const myCodePromises = new Map();

async function readMyCanonicalCode(fs, uid) {
  const snap = await getDocs(query(collection(fs, 'referralCodes'), where('uid', '==', uid)));
  let best = null;
  snap.forEach((d) => {
    const ts = d.get('createdAt');
    const ms = ts && typeof ts.toMillis === 'function' ? ts.toMillis() : Number.MAX_SAFE_INTEGER;
    if (!best || ms < best.ms || (ms === best.ms && d.id < best.code)) best = { code: d.id, ms };
  });
  return best ? best.code : '';
}

async function ensureMyReferralCodeOnce(fs, uid) {
  const userRef = doc(fs, 'users', uid);
  let code = await readMyCanonicalCode(fs, uid); // 실패하면 그대로 throw — 새 코드를 만들지 않는다
  if (!code) {
    for (let i = 0; i < 6 && !code; i++) {
      const cand = randomCode();
      try {
        await setDoc(doc(fs, 'referralCodes', cand), { uid, createdAt: serverTimestamp() }); // 생성 전용(중복이면 거부)
        code = cand;
      } catch (e) {
        if (i === 5) throw e;
      }
    }
    // 다른 기기에서 동시에 만들었을 수 있으니 다시 읽어 가장 먼저 만든 코드로 맞춘다
    code = (await readMyCanonicalCode(fs, uid).catch(() => '')) || code;
  }
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists() || snap.get('referral_code') !== code) await updateDoc(userRef, { referral_code: code });
  } catch (e) {
    /* 표시용 사본 — 실패해도 무방 */
  }
  return code;
}

export function ensureMyReferralCode(uidArg) {
  const fs = db();
  const uid = uidArg || currentUid();
  if (!fs || !uid) return Promise.reject(new Error('로그인 후 이용해 주세요.'));
  if (!myCodePromises.has(uid)) {
    const p = ensureMyReferralCodeOnce(fs, uid).catch((e) => {
      myCodePromises.delete(uid); // 실패는 캐시하지 않음(다음 호출에서 재시도)
      throw e;
    });
    myCodePromises.set(uid, p);
  }
  return myCodePromises.get(uid);
}

/** 코드 → 추천인 uid (없으면 '') — 가입 전(비로그인)에도 조회 가능 */
export async function lookupReferralCode(codeRaw) {
  const code = normalizeReferralCode(codeRaw);
  const fs = db();
  if (!code || !fs) return '';
  const snap = await getDoc(doc(fs, 'referralCodes', code));
  return snap.exists() ? String(snap.get('uid') || '') : '';
}

/**
 * 신규 가입 저장 — 사용자 문서 + 추천 기록을 한 번에(batch). allowFallback 이면 추천 기록이 규칙에 막힐 때 사용자 문서만 저장.
 * @returns {Promise<{ referred: boolean }>}
 */
export async function saveNewUserWithReferral(uid, userData, codeRaw, referrerUid, allowFallback = true) {
  const fs = db();
  const code = normalizeReferralCode(codeRaw);
  if (!fs) throw new Error('Firestore V9가 초기화되지 않았습니다.');
  const userRef = doc(fs, 'users', uid);
  if (code && referrerUid && referrerUid !== uid) {
    try {
      const batch = writeBatch(fs);
      batch.set(userRef, Object.assign({}, userData, { referred_by_code: code }));
      batch.set(doc(fs, 'referralClaims', uid), { code, referrerUid, createdAt: serverTimestamp() });
      await batch.commit();
      return { referred: true };
    } catch (e) {
      // 가입 직후 토큰 전파 지연으로도 권한 오류가 날 수 있어, 마지막 시도 전까지는 그대로 실패시켜 재시도한다
      if (!allowFallback) throw e;
      console.warn('[referral] 추천 기록 저장 실패 — 회원 정보만 저장:', e && e.message);
    }
  }
  await setDoc(userRef, userData);
  return { referred: false };
}

/** 나를 추천인으로 가입한 회원 수 */
export async function countMyReferrals(uidArg) {
  const fs = db();
  const uid = uidArg || currentUid();
  if (!fs || !uid) return 0;
  const snap = await getCountFromServer(query(collection(fs, 'referralClaims'), where('referrerUid', '==', uid)));
  return Number(snap.data().count) || 0;
}

function toast(msg, type) {
  if (typeof window.showToast === 'function') window.showToast(msg, type);
  else alert(msg);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

let kakaoSdkP = null;
function loadKakaoSdk(key) {
  if (!key) return Promise.resolve(null);
  if (window.Kakao && window.Kakao.Share) {
    if (!window.Kakao.isInitialized()) window.Kakao.init(key);
    return Promise.resolve(window.Kakao);
  }
  if (!kakaoSdkP) {
    kakaoSdkP = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.2/kakao.min.js';
      s.crossOrigin = 'anonymous';
      s.onload = () => {
        try {
          if (!window.Kakao.isInitialized()) window.Kakao.init(key);
          resolve(window.Kakao);
        } catch (e) {
          resolve(null);
        }
      };
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
  }
  return kakaoSdkP;
}

function isAndroidAppWebView() {
  try {
    const ua = navigator.userAgent || '';
    if (!/Android/i.test(ua)) return false;
    return !!window.ReactNativeWebView || window.StelvioAppChannel === 'webview-native' || /; wv\)/i.test(ua);
  } catch (e) {
    return false;
  }
}

/** 친구 초대하기 — 카카오톡 공유(키 설정 시) → 기기 공유 시트 → 링크·코드 복사 */
export async function shareInvite() {
  let code;
  try {
    code = await ensureMyReferralCode();
  } catch (e) {
    toast((e && e.message) || '로그인 후 이용해 주세요.', 'error');
    return;
  }
  const url = inviteUrl(code);
  // 링크를 본문 위쪽에 넣어 "위에 링크로 가입" 안내와 순서를 맞춘다(공유 앱마다 url 위치가 달라 text 에 포함)
  const text =
    'STELVIO에서 함께 훈련해요! 🚴🏃\n' + url + '\n위에 링크로 가입하고 사용자 등록 화면에 추천인 코드를 입력해 주세요.\n추천인 코드: ' + code;

  // 카카오톡 공유 카드는 일반 브라우저에서만. STELVIO 앱(WebView) 안에서는 SDK 가 카카오톡을 여는 이동(kakaolink/intent)이
  // 막히는 경우가 있어, 기기 공유 시트(카카오톡 선택 가능)를 쓴다(2026-10-20).
  const inAppWebView = !!(window.ReactNativeWebView || window.StelvioAppChannel === 'webview-native' || window.StelvioInApp);
  const kakaoKey = inAppWebView ? '' : window.STELVIO_KAKAO_JS_KEY || '';
  const Kakao = await loadKakaoSdk(kakaoKey);
  if (Kakao && Kakao.Share) {
    try {
      Kakao.Share.sendDefault({
        objectType: 'feed',
        content: {
          title: 'STELVIO 친구 초대 · 추천인 코드 ' + code,
          description: '링크로 가입하고 사용자 등록 화면에 추천인 코드 ' + code + ' 를 입력해 주세요.',
          imageUrl: GIFT_IMAGE_URL,
          link: { mobileWebUrl: url, webUrl: url }
        },
        buttons: [{ title: 'STELVIO 가입하기', link: { mobileWebUrl: url, webUrl: url } }]
      });
      return;
    } catch (e) {
      console.warn('[referral] 카카오 공유 실패 — 기기 공유로 전환:', e && e.message);
    }
  }
  if (navigator.share) {
    try {
      await navigator.share({ title: 'STELVIO 친구 초대', text });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  // 앱(Android WebView)은 navigator.share 가 없다 → 앱 공유 시트(SHARE_TEXT, 앱 1.0.6+)
  if (window.StelvioNativeShare && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'SHARE_TEXT', title: 'STELVIO 친구 초대', text }));
      return;
    } catch (e) {}
  }
  // 이전 버전 Android 앱: 시스템 브라우저(Chrome)에서 공유 전용 페이지를 열어 공유 시트를 띄운다(링크·코드도 미리 복사)
  if (isAndroidAppWebView()) {
    await copyText(text);
    const shareUrl = SITE_URL + 'share.html?ref=' + encodeURIComponent(code);
    if (typeof window.openStelvioExternalUrl === 'function') window.openStelvioExternalUrl(shareUrl);
    else window.open(shareUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  const ok = await copyText(text);
  toast(ok ? '초대 링크와 추천인 코드를 복사했습니다. 카카오톡 대화방에 붙여넣어 보내 주세요.' : '추천인 코드: ' + code + '\n' + url, ok ? 'success' : 'info');
}

/** 내 초대 실적·기념품 신청 상태 (2026-11-01 이벤트 안내 팝업 '10명 달성' 칸) */
export async function getMyReferralStatus(uidArg) {
  const uid = uidArg || currentUid();
  if (!uid) return null;
  const count = await countMyReferrals(uid);
  let applied = false;
  let shipped = false;
  if (count >= REFERRAL_GOAL) {
    const myReq = await getMyGiftRequest(uid).catch(() => null);
    applied = !!myReq;
    shipped = !!myReq && myReq.status === 'SHIPPED';
  }
  return { uid, count, goal: REFERRAL_GOAL, done: count >= REFERRAL_GOAL, applied, shipped };
}

/** 프로필 카드 아바타 줄 아래 — 추천인 코드·카운트·기념품 신청 */
export async function hydrateProfileReferralRow(uid) {
  const els = document.querySelectorAll('[data-stelvio-referral-row="' + uid + '"]');
  if (!els.length) return;
  let code = '';
  let count = 0;
  let applied = false;
  let shipped = false;
  try {
    [code, count] = await Promise.all([ensureMyReferralCode(uid), countMyReferrals(uid)]);
    if (count >= REFERRAL_GOAL) {
      const myReq = await getMyGiftRequest(uid).catch(() => null);
      applied = !!myReq;
      shipped = !!myReq && myReq.status === 'SHIPPED';
    }
  } catch (e) {
    console.warn('[referral] 프로필 표시 실패:', e && e.message);
    return;
  }
  const done = count >= REFERRAL_GOAL;
  els.forEach((el) => {
    el.innerHTML =
      '<span class="stelvio-referral-code" title="내 추천인 코드">추천인 코드 <b>' + code + '</b></span>' +
      '<span class="stelvio-referral-count' + (done ? ' is-done' : '') + '" title="나를 추천인으로 가입한 친구 수">🎁 ' +
      count + ' / ' + REFERRAL_GOAL + '</span>' +
      '<button type="button" class="stelvio-referral-gift-btn' + (applied ? ' is-applied' : '') + '" ' + (done ? '' : 'disabled ') +
      'title="' + (done ? (applied ? '신청 내역 보기' : '기념품 신청서 작성') : '친구 ' + REFERRAL_GOAL + '명 가입 시 신청할 수 있습니다') + '">' +
      (shipped ? '🚚 배송 처리' : applied ? '신청 완료' : '기념품 신청') + '</button>';
    el.hidden = false;
    const btn = el.querySelector('.stelvio-referral-gift-btn');
    if (btn && done) {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openGiftRequestModal(uid);
      });
    }
  });
}

/* ===== 기념품 신청 (2026-10-16) ===== */

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatPhone(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11) return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7);
  if (d.length === 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
  return d;
}

function sizeLabel(v) {
  const s = GIFT_SIZES.find((x) => x.value === v);
  return s ? s.label + ' (' + s.range + ')' : String(v || '');
}

function tsToDate(ts) {
  if (ts && typeof ts.toDate === 'function') return ts.toDate();
  if (typeof ts === 'string') { const d = new Date(ts); return isNaN(d) ? null : d; } // Supabase 시각
  return null;
}

function fmtDateTime(d) {
  if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

export async function getMyGiftRequest(uidArg) {
  const fs = db();
  const uid = uidArg || currentUid();
  if (!fs || !uid) return null;
  const snap = await getDoc(doc(fs, GIFT_REQ_COLLECTION, uid));
  return snap.exists() ? snap.data() : null;
}

/** 주소 검색 — 중고랜드(marketScreen.js openDaumPostcode)와 동일: .embed()로 오버레이 안에 렌더링(iOS 팝업 차단 회피) */
function openDaumPostcode(onComplete) {
  function launch() {
    const overlay = document.createElement('div');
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
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };
    overlay.querySelector('.competition-postcode-close').addEventListener('click', remove);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) remove();
    });
    new window.daum.Postcode({
      oncomplete: (data) => {
        let addr = data.userSelectedType === 'R' ? data.roadAddress : data.jibunAddress;
        let extra = '';
        if (data.userSelectedType === 'R') {
          if (data.bname) extra += data.bname;
          if (data.buildingName) extra += extra ? ', ' + data.buildingName : data.buildingName;
          if (extra) addr += ' (' + extra + ')';
        }
        remove();
        onComplete({ zonecode: data.zonecode, address: addr });
      },
      width: '100%',
      height: '100%'
    }).embed(overlay.querySelector('.competition-postcode-embed'));
  }
  if (window.daum && window.daum.Postcode) {
    launch();
    return;
  }
  const script = document.createElement('script');
  script.src = '//t1.daumcdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
  script.onload = launch;
  script.onerror = () => alert('우편번호 서비스를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
  document.body.appendChild(script);
}

function closeGiftModal() {
  const m = document.getElementById('stelvioGiftRequestModal');
  if (m && m.parentNode) m.parentNode.removeChild(m);
}

function showGiftModal(innerHtml) {
  closeGiftModal();
  const m = document.createElement('div');
  m.id = 'stelvioGiftRequestModal';
  m.className = 'stelvio-gift-modal';
  m.innerHTML =
    '<div class="stelvio-gift-modal__overlay" data-gift-close></div>' +
    '<div class="stelvio-gift-modal__card" role="dialog" aria-modal="true" aria-labelledby="stelvioGiftTitle">' + innerHtml + '</div>';
  m.addEventListener('click', (e) => {
    if (e.target.closest('[data-gift-close]')) closeGiftModal();
  });
  document.body.appendChild(m);
  return m;
}

function giftSummaryHtml(req) {
  const rows = [
    ['성명', req.name],
    ['연락처', req.phone],
    ['주소', '(' + req.zipCode + ') ' + req.address1 + ' ' + req.address2],
    ['사이즈', sizeLabel(req.size)],
    ['신청일', fmtDateTime(tsToDate(req.createdAt))]
  ];
  if (req.updatedAt) rows.push(['수정일', fmtDateTime(tsToDate(req.updatedAt))]);
  if (req.status === 'SHIPPED') rows.push(['배송', '🚚 배송 처리됨' + (req.shippedAt ? ' (' + fmtDateTime(tsToDate(req.shippedAt)) + ')' : '')]);
  return (
    '<dl class="stelvio-gift-summary">' +
    rows.map((r) => '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>').join('') +
    '</dl>'
  );
}

/* 현재 열린 신청 화면의 옵션 — test: 관리자 신청 테스트(초대 인원 조건 생략), onChange: 신청·수정·취소 후 호출 */
let giftOpts = {};

function afterGiftChange(uid) {
  hydrateProfileReferralRow(uid);
  if (typeof giftOpts.onChange === 'function') giftOpts.onChange();
}

/** 기념품 신청 화면 — 이미 신청했으면 신청 내역(수정·신청 취소 가능)을 보여 준다(계정당 1건) */
export async function openGiftRequestModal(uidArg, opts) {
  giftOpts = opts || {};
  const uid = uidArg || currentUid();
  if (!uid || uid !== currentUid()) {
    toast('로그인한 본인 계정에서만 신청할 수 있습니다.', 'error');
    return;
  }
  let existing = null;
  let count = 0;
  try {
    [existing, count] = await Promise.all([getMyGiftRequest(uid), countMyReferrals(uid)]);
  } catch (e) {
    toast('신청 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    return;
  }
  if (existing) {
    showGiftRequestDetail(uid, existing, count);
    return;
  }
  if (count < REFERRAL_GOAL && !giftOpts.test) {
    toast('친구 ' + REFERRAL_GOAL + '명 가입 시 신청할 수 있습니다. (현재 ' + count + '명)', 'info');
    return;
  }
  showGiftRequestForm(uid, count, null);
}

/** 신청 내역 — 접수 상태(REQUESTED)일 때만 본인이 수정·신청 취소 가능 */
function showGiftRequestDetail(uid, req, count) {
  const editable = req.status === 'REQUESTED';
  const m = showGiftModal(
    '<h3 class="stelvio-gift-modal__title" id="stelvioGiftTitle">기념품 신청 내역</h3>' +
    '<p class="stelvio-gift-modal__desc">기념품 신청이 접수되었습니다. 기념품은 계정당 1건만 신청할 수 있습니다.</p>' +
    giftSummaryHtml(req) +
    '<p class="stelvio-gift-modal__note">배송비 수신자 부담' +
    (editable ? ' · 발송 전까지 수정하거나 신청을 취소할 수 있습니다.' : ' · 배송 처리되어 수정·취소할 수 없습니다. 변경은 STELVIO 관리자에게 문의해 주세요.') + '</p>' +
    '<div class="stelvio-gift-modal__actions">' +
    (editable
      ? '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--danger" data-gift-cancel>신청 취소</button>' +
        '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-edit>수정</button>'
      : '') +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--primary" data-gift-close>확인</button>' +
    '</div>'
  );
  const editBtn = m.querySelector('[data-gift-edit]');
  if (editBtn) editBtn.addEventListener('click', () => showGiftRequestForm(uid, count, req));
  const cancelBtn = m.querySelector('[data-gift-cancel]');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', async () => {
      if (!window.confirm('기념품 신청을 취소할까요?')) return;
      cancelBtn.disabled = true;
      try {
        const ref = doc(db(), GIFT_REQ_COLLECTION, uid);
        await runTransaction(db(), async (tx) => {
          const [reqSnap, stSnap] = await Promise.all([tx.get(ref), tx.get(stockRef())]);
          if (!reqSnap.exists()) return;
          if (!stSnap.exists()) throw new GiftStockError('NO_STOCK');
          const sz = reqSnap.get('size');
          const st = Object.assign(zeroStock(), stSnap.data());
          tx.delete(ref);
          tx.update(stockRef(), { [sz]: (Number(st[sz]) || 0) - reqQty(reqSnap) }); // 신청 때 소진한 수량 반환
        });
        closeGiftModal();
        toast('기념품 신청을 취소했습니다.', 'success');
        afterGiftChange(uid);
      } catch (e) {
        cancelBtn.disabled = false;
        toast(
          e instanceof GiftStockError && e.message === 'NO_STOCK'
            ? '사이즈 재고 집계가 아직 없습니다. 관리자 기념품 신청 탭을 먼저 열어 주세요.'
            : '신청 취소에 실패했습니다. 잠시 후 다시 시도해 주세요.',
          'error'
        );
      }
    });
  }
}

/** 신청서 — prev 가 있으면 수정 모드(기존 값 채움, 신청일 유지) */
async function showGiftRequestForm(uid, count, prev) {
  const isEdit = !!prev;
  let used;
  let caps;
  try {
    [used, caps] = await Promise.all([getGiftStockUsed(), getGiftCaps()]);
  } catch (e) {
    toast('사이즈 재고를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    return;
  }
  if (isEdit && count < REFERRAL_GOAL && !giftOpts.test) {
    toast('친구 ' + REFERRAL_GOAL + '명 이상일 때만 수정할 수 있습니다. (현재 ' + count + '명)', 'info');
    return;
  }
  if (!isEdit && !anyGiftSizeAvailable(used, caps)) {
    toast('기념품이 모두 소진되어 신청이 마감되었습니다.', 'info');
    return;
  }
  let me = null;
  try {
    me = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null');
  } catch (e) {}
  const mine = me && String(me.id) === uid;
  const v = prev || {
    name: mine ? me.name || '' : '',
    phone: mine ? formatPhone(me.contact || '') : '',
    zipCode: '',
    address1: '',
    address2: '',
    size: ''
  };

  const m = showGiftModal(
    '<h3 class="stelvio-gift-modal__title" id="stelvioGiftTitle">' + (isEdit ? '기념품 신청 수정' : '기념품 신청') +
    (giftOpts.test ? ' <span class="stelvio-gift-test-badge">관리자 테스트</span>' : '') + '</h3>' +
    '<p class="stelvio-gift-modal__desc">STELVIO 기념 양말 2개를 보내 드립니다. 받으실 정보를 정확히 입력해 주세요.</p>' +
    '<form class="stelvio-gift-form" novalidate>' +
    '  <label class="stelvio-gift-label">성명<input type="text" class="stelvio-gift-input" name="name" maxlength="30" autocomplete="name" value="' + esc(v.name) + '" /></label>' +
    '  <label class="stelvio-gift-label">연락처<input type="tel" class="stelvio-gift-input" name="phone" maxlength="13" inputmode="numeric" autocomplete="tel" placeholder="010-0000-0000" value="' + esc(v.phone) + '" /></label>' +
    '  <div class="stelvio-gift-label">주소' +
    '    <div class="stelvio-gift-zip-row">' +
    '      <input type="text" class="stelvio-gift-input" name="zipCode" placeholder="우편번호" readonly value="' + esc(v.zipCode) + '" />' +
    '      <button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-zip>주소 검색</button>' +
    '    </div>' +
    '    <input type="text" class="stelvio-gift-input" name="address1" placeholder="주소" readonly value="' + esc(v.address1) + '" />' +
    '    <input type="text" class="stelvio-gift-input" name="address2" maxlength="100" placeholder="상세주소" value="' + esc(v.address2) + '" />' +
    '  </div>' +
    '  <div class="stelvio-gift-label">사이즈 <small class="stelvio-gift-label__hint">1인 ' + GIFT_PER_REQUEST + '켤레 · 잔여/총 수량</small>' +
    '    <div class="stelvio-gift-sizes">' +
    GIFT_SIZES.map((sz) => {
      const cap = stockCap(sz.value, caps);
      const remain = Math.max(0, cap - (Number(used[sz.value]) || 0));
      const mine = isEdit && prev.size === sz.value; // 내가 이미 받은 수량(수정 시 유지 가능)
      const soldOut = remain < (isEdit ? reqQty(prev) : GIFT_PER_REQUEST) && !mine;
      return (
        '<label class="stelvio-gift-size' + (soldOut ? ' is-soldout' : '') + '"><input type="radio" name="size" value="' + sz.value + '"' +
        (v.size === sz.value && !soldOut ? ' checked' : '') + (soldOut ? ' disabled' : '') + ' />' +
        '<span><b>' + sz.label + '</b><small>' + sz.range + '</small>' +
        '<em class="stelvio-gift-size__stock">' + (soldOut ? '소진' : remain + '/' + cap) + '</em></span></label>'
      );
    }).join('') +
    '    </div>' +
    '  </div>' +
    '  <p class="stelvio-gift-modal__note">배송비 수신자 부담 · 기념품은 계정당 1건만 신청할 수 있으며, 발송 전까지 수정·취소할 수 있습니다.</p>' +
    '  <div class="stelvio-gift-modal__actions">' +
    '    <button type="button" class="stelvio-gift-btn stelvio-gift-btn--ghost" data-gift-back>취소</button>' +
    '    <button type="submit" class="stelvio-gift-btn stelvio-gift-btn--primary">' + (isEdit ? '수정하기' : '신청하기') + '</button>' +
    '  </div>' +
    '</form>'
  );
  const form = m.querySelector('form');
  const f = (n) => form.elements[n];
  m.querySelector('[data-gift-back]').addEventListener('click', () => {
    if (isEdit) showGiftRequestDetail(uid, prev, count);
    else closeGiftModal();
  });
  f('phone').addEventListener('input', () => {
    f('phone').value = formatPhone(f('phone').value);
  });
  m.querySelector('[data-gift-zip]').addEventListener('click', () => {
    openDaumPostcode((r) => {
      f('zipCode').value = r.zonecode;
      f('address1').value = r.address;
      f('address2').value = '';
      f('address2').focus();
    });
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = f('name').value.trim();
    const phone = formatPhone(f('phone').value);
    const zipCode = f('zipCode').value.trim();
    const address1 = f('address1').value.trim();
    const address2 = f('address2').value.trim();
    const sizeEl = form.querySelector('input[name="size"]:checked');
    const size = sizeEl ? sizeEl.value : '';
    if (!name) return toast('성명을 입력해 주세요.', 'error');
    if (!/^\d{2,3}-\d{3,4}-\d{4}$/.test(phone)) return toast('연락처를 정확히 입력해 주세요.', 'error');
    if (!zipCode || !address1) return toast('주소 검색으로 받으실 주소를 입력해 주세요.', 'error');
    if (!address2) return toast('상세주소를 입력해 주세요.', 'error');
    if (!size) return toast('사이즈를 선택해 주세요.', 'error');
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    submitBtn.textContent = isEdit ? '수정 중…' : '신청 중…';
    const ref = doc(db(), GIFT_REQ_COLLECTION, uid);
    try {
      await runTransaction(db(), async (tx) => {
        const [reqSnap, stSnap, capSnap] = await Promise.all([tx.get(ref), tx.get(stockRef()), tx.get(capsRef())]);
        const st = Object.assign(zeroStock(), stSnap.exists() ? stSnap.data() : {});
        const txCaps = capsFromSnap(capSnap);
        const oldSize = reqSnap.exists() ? reqSnap.get('size') : '';
        if (!isEdit && reqSnap.exists()) throw new GiftStockError('ALREADY');
        if (isEdit && !reqSnap.exists()) throw new GiftStockError('GONE');
        const sizeChanged = oldSize !== size;
        const qty = isEdit ? reqQty(reqSnap) : GIFT_PER_REQUEST; // 수정 시에는 신청 때 수량 그대로 이동
        if (sizeChanged && !stSnap.exists()) throw new GiftStockError('NO_STOCK');
        if (sizeChanged && (Number(st[size]) || 0) + qty > stockCap(size, txCaps)) throw new GiftStockError('SOLDOUT');
        if (isEdit) {
          // 본인 수정: 접수 상태일 때만, 신청일·상태는 그대로(보안 규칙에서 검증)
          tx.update(ref, { name, phone, zipCode, address1, address2, size, referralCount: count, updatedAt: serverTimestamp() });
          if (sizeChanged) {
            tx.update(stockRef(), {
              [oldSize]: (Number(st[oldSize]) || 0) - qty,
              [size]: (Number(st[size]) || 0) + qty
            });
          }
        } else {
          // 문서 ID = 내 uid, 생성은 문서가 없을 때만 가능 → 계정당 1건
          tx.set(ref, {
            uid, name, phone, zipCode, address1, address2, size,
            referralCount: count,
            qty,
            status: 'REQUESTED',
            createdAt: serverTimestamp()
          });
          tx.update(stockRef(), { [size]: (Number(st[size]) || 0) + qty });
        }
      });
      closeGiftModal();
      toast(isEdit ? '기념품 신청 정보를 수정했습니다.' : '기념품 신청이 접수되었습니다.', 'success');
      afterGiftChange(uid);
    } catch (e) {
      if (e instanceof GiftStockError && e.message === 'NO_STOCK') {
        toast('사이즈 재고 집계가 아직 없습니다. 관리자 기념품 신청 탭을 먼저 열어 주세요.', 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = isEdit ? '수정하기' : '신청하기';
        return;
      }
      if (e instanceof GiftStockError && e.message === 'SOLDOUT') {
        toast(size + ' 사이즈가 방금 소진되었습니다. 다른 사이즈를 선택해 주세요.', 'error');
        showGiftRequestForm(uid, count, prev);
        return;
      }
      const cur = await getMyGiftRequest(uid).catch(() => null);
      if (!isEdit && cur) {
        toast('이미 기념품을 신청하셨습니다.', 'error');
        closeGiftModal();
        afterGiftChange(uid);
        return;
      }
      if (isEdit && cur && cur.status !== 'REQUESTED') {
        toast('배송 처리되어 수정할 수 없습니다. STELVIO 관리자에게 문의해 주세요.', 'error');
        closeGiftModal();
        return;
      }
      toast((isEdit ? '수정' : '신청') + '에 실패했습니다. 잠시 후 다시 시도해 주세요.', 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = isEdit ? '수정하기' : '신청하기';
    }
  });
}

/* ----- 관리자: 마이 화면 '기념품 신청' 탭 ----- */

let adminGiftRows = [];
/** 추천인 uid → 추천 실적(가입 인원) */
let adminReferralCounts = null;

async function loadReferralCounts() {
  const snap = await getDocs(collection(db(), 'referralClaims'));
  const m = new Map();
  snap.forEach((d) => {
    const ref = d.get('referrerUid');
    if (ref) m.set(ref, (m.get(ref) || 0) + 1);
  });
  return m;
}

function adminUserName(uid, fallback) {
  try {
    const base = window._profileScreenUsersBase || [];
    const u = base.find((x) => String(x.id) === String(uid));
    if (u) {
      const n = typeof window.getProfileUserDisplayName === 'function' ? window.getProfileUserDisplayName(u) : u.name;
      if (n) return n;
    }
  } catch (e) {}
  return fallback || '(이름 없음 · ' + String(uid).slice(0, 6) + ')';
}

/** 친구 초대 실적이 1건 이상인 회원 목록(실적 많은 순) */
function referrerListHtml(nameQuery) {
  if (!adminReferralCounts) return '';
  const reqByUid = new Map(adminGiftRows.map((r) => [r.uid || r.id, r]));
  let list = Array.from(adminReferralCounts.entries()).map(([uid, count]) => {
    const req = reqByUid.get(uid);
    return { uid, count, name: adminUserName(uid, req && req.name), req };
  });
  const totalJoined = list.reduce((a, x) => a + x.count, 0);
  const achieved = list.filter((x) => x.count >= REFERRAL_GOAL).length;
  if (nameQuery) list = list.filter((x) => String(x.name).indexOf(nameQuery) >= 0);
  list.sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name), 'ko'));
  let html =
    '<div class="stelvio-gift-referrers">' +
    '<div class="stelvio-gift-referrers__title">친구 초대 실적 <small>(추천인 ' + adminReferralCounts.size + '명 · 초대 가입 ' + totalJoined + '명 · 10명 달성 ' + achieved + '명)</small></div>';
  if (!list.length) {
    html += '<p class="stelvio-gift-admin__empty">' + (nameQuery ? '검색 결과가 없습니다.' : '아직 추천 실적이 없습니다.') + '</p>';
  } else {
    html += '<div class="stelvio-gift-referrers__list">';
    list.forEach((x) => {
      const done = x.count >= REFERRAL_GOAL;
      const st = x.req ? (x.req.status === 'SHIPPED' ? '🚚 배송' : '신청') : done ? '미신청' : '';
      html +=
        '<div class="stelvio-gift-referrer' + (done ? ' is-done' : '') + '">' +
        '<span class="stelvio-gift-referrer__name">' + esc(x.name) + '</span>' +
        (st ? '<span class="stelvio-gift-referrer__status' + (x.req ? ' is-applied' : '') + '">' + st + '</span>' : '') +
        '<span class="stelvio-gift-referrer__count" title="나를 추천인으로 가입한 친구 수">🎁 ' + x.count + ' / ' + REFERRAL_GOAL + '</span>' +
        '</div>';
    });
    html += '</div>';
  }
  return html + '</div>';
}
let adminGiftStock = null;
let adminGiftCaps = null;

function giftDupKeys(r) {
  const phone = String(r.phone || '').replace(/\D/g, '');
  const addr = (String(r.zipCode || '') + String(r.address1 || '') + String(r.address2 || '')).replace(/[\s,.()-]/g, '');
  return { phone, addr };
}

async function loadAdminGiftRows() {
  const fs = db();
  const snap = await getDocs(collection(fs, GIFT_REQ_COLLECTION));
  const rows = [];
  snap.forEach((d) => rows.push(Object.assign({ id: d.id }, d.data())));
  rows.sort((a, b) => {
    const ta = tsToDate(a.createdAt);
    const tb = tsToDate(b.createdAt);
    return (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
  });
  // 현재 초대 인원(신청 당시 값과 별개로 서버 집계) — 관리자만 referralClaims 전체 조회 가능
  const counts = await loadReferralCounts().catch((e) => {
    console.warn('[referral] 추천 실적 집계 실패:', e && e.message);
    return null;
  });
  adminReferralCounts = counts;
  rows.forEach((r) => {
    r.liveCount = counts ? counts.get(r.uid || r.id) || 0 : null;
  });
  // 다른 계정이 같은 연락처·주소로 신청한 경우 표시
  const phoneMap = new Map();
  const addrMap = new Map();
  rows.forEach((r) => {
    const k = giftDupKeys(r);
    if (k.phone) phoneMap.set(k.phone, (phoneMap.get(k.phone) || 0) + 1);
    if (k.addr) addrMap.set(k.addr, (addrMap.get(k.addr) || 0) + 1);
  });
  rows.forEach((r) => {
    const k = giftDupKeys(r);
    r.dupPhone = !!k.phone && phoneMap.get(k.phone) > 1;
    r.dupAddr = !!k.addr && addrMap.get(k.addr) > 1;
  });
  return rows;
}

function adminGiftMatches(r, nameQuery, contactDigits) {
  if (nameQuery && String(r.name || '').indexOf(nameQuery) < 0) return false;
  if (contactDigits && String(r.phone || '').replace(/\D/g, '').indexOf(contactDigits) < 0) return false;
  return true;
}

/**
 * 관리자 마이 화면 '기념품 신청' 탭 — 신청 목록 + CSV 다운로드
 * @param {HTMLElement} container
 * @param {{ name?: string, contact?: string, reload?: boolean }} [opts]
 */
export async function renderAdminGiftRequests(container, opts) {
  if (!container) return;
  opts = opts || {};
  if (!adminGiftRows.length || opts.reload !== false) {
    container.innerHTML = '<div class="stelvio-gift-admin"><p class="stelvio-gift-admin__empty">기념품 신청 목록을 불러오는 중…</p></div>';
    try {
      let stSnap;
      [adminGiftRows, stSnap, adminGiftCaps] = await Promise.all([
        loadAdminGiftRows(),
        getDoc(stockRef()).catch(() => null),
        getGiftCaps().catch(() => defaultCaps())
      ]);
      adminGiftStock = stSnap && stSnap.exists() ? Object.assign(zeroStock(), stSnap.data()) : null;
      if (stSnap && !stSnap.exists()) {
        // 재고 집계 문서가 아직 없으면 실제 신청 수로 처음 만든다(관리자만 임의 값 생성 가능)
        const init = zeroStock();
        adminGiftRows.forEach((r) => { if (r.size in init) init[r.size] += reqQty(r); });
        try {
          await setDoc(stockRef(), init);
          adminGiftStock = init;
        } catch (e2) {
          console.warn('[referral] 재고 집계 초기화 실패:', e2 && e2.message);
        }
      }
    } catch (e) {
      container.innerHTML =
        '<div class="stelvio-gift-admin"><p class="stelvio-gift-admin__empty">신청 목록을 불러오지 못했습니다. (' + esc(e && e.message) + ')</p></div>';
      return;
    }
  }
  const nameQuery = String(opts.name || '').trim();
  const contactDigits = String(opts.contact || '').replace(/\D/g, '');
  const rows = adminGiftRows.filter((r) => adminGiftMatches(r, nameQuery, contactDigits));
  const dupCount = adminGiftRows.filter((r) => r.dupPhone || r.dupAddr).length;

  // 사이즈별 신청 수(실제 신청 문서 기준)와 재고 집계 문서가 다르면 '재고 맞추기'로 바로잡는다
  const actual = zeroStock();
  adminGiftRows.forEach((r) => { if (r.size in actual) actual[r.size] += reqQty(r); });
  const stockMismatch = !adminGiftStock || GIFT_SIZES.some((sz) => (Number(adminGiftStock[sz.value]) || 0) !== actual[sz.value]);
  // 사이즈별 수량 할당 — 할당(총) 수량을 바꾸면 신청 화면 잔여/총·소진 여부에 즉시 반영
  const caps = adminGiftCaps || defaultCaps();
  const capTotal = GIFT_SIZES.reduce((a, sz) => a + stockCap(sz.value, caps), 0);
  const usedTotal = GIFT_SIZES.reduce((a, sz) => a + actual[sz.value], 0);
  const sizeCounts =
    '<div class="stelvio-gift-caps">' +
    '<div class="stelvio-gift-caps__title">사이즈별 수량 할당 <small>(신청 1건 = ' + GIFT_PER_REQUEST + '개 · 잔여 ' + (capTotal - usedTotal) + ' / 총 ' + capTotal + '개)</small></div>' +
    GIFT_SIZES.map((sz) => {
      const cap = stockCap(sz.value, caps);
      const remain = cap - actual[sz.value];
      return (
        '<div class="stelvio-gift-caps__row' + (remain < GIFT_PER_REQUEST ? ' is-soldout' : '') + '">' +
        '<b class="stelvio-gift-caps__size">' + sz.label + '</b>' +
        '<span class="stelvio-gift-caps__range">' + sz.range + '</span>' +
        '<span class="stelvio-gift-caps__used">사용 ' + actual[sz.value] + '</span>' +
        '<span class="stelvio-gift-caps__stepper">' +
        '<button type="button" class="stelvio-gift-caps__step" data-gift-cap-step="-' + GIFT_PER_REQUEST + '" data-size="' + sz.value + '" aria-label="' + sz.label + ' 줄이기">−</button>' +
        '<input type="number" class="stelvio-gift-caps__input" data-gift-cap="' + sz.value + '" min="0" max="10000" step="1" inputmode="numeric" value="' + cap + '" />' +
        '<button type="button" class="stelvio-gift-caps__step" data-gift-cap-step="' + GIFT_PER_REQUEST + '" data-size="' + sz.value + '" aria-label="' + sz.label + ' 늘리기">+</button>' +
        '</span>' +
        '<span class="stelvio-gift-caps__remain">' + (remain < GIFT_PER_REQUEST ? '소진 ' : '') + Math.max(0, remain) + '/' + cap + '</span>' +
        '</div>'
      );
    }).join('') +
    '<div class="stelvio-gift-caps__actions"><button type="button" class="stelvio-gift-btn stelvio-gift-btn--primary" data-gift-caps-save disabled>수량 적용</button></div>' +
    '</div>';
  let html =
    '<div class="stelvio-gift-admin">' +
    '<div class="stelvio-gift-admin__head">' +
    '<div class="stelvio-gift-admin__stat">신청 <b>' + adminGiftRows.length + '</b>건' +
    (dupCount ? ' <span class="stelvio-gift-dup">중복 의심 ' + dupCount + '건</span>' : '') +
    sizeCounts +
    (stockMismatch
      ? '<div class="stelvio-gift-stock-warn">재고 집계(' + GIFT_SIZES.map((sz) => sz.label + ' ' + (adminGiftStock ? Number(adminGiftStock[sz.value]) || 0 : '-')).join(' · ') +
        ')가 실제 신청 수와 다릅니다. <button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-admin-fixstock>재고 맞추기</button></div>'
      : '') +
    '</div>' +
    '<div class="stelvio-gift-admin__btns">' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--ghost" data-gift-admin-test title="관리자 본인 계정으로 신청 화면 테스트(초대 인원 조건 생략)">신청 테스트</button>' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-admin-reload>새로고침</button>' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--primary" data-gift-admin-csv' + (adminGiftRows.length ? '' : ' disabled') + '>CSV 다운로드</button>' +
    '</div></div>';
  if (!rows.length) {
    html += '<p class="stelvio-gift-admin__empty">' + (nameQuery || contactDigits ? '검색 결과가 없습니다.' : '아직 기념품 신청이 없습니다.') + '</p>';
  } else {
    const myUid = currentUid();
    html += '<div class="stelvio-gift-admin__list">';
    rows.forEach((r) => {
      const cnt = r.liveCount == null ? (r.referralCount != null ? r.referralCount : '-') : r.liveCount;
      const short = typeof cnt === 'number' && cnt < REFERRAL_GOAL;
      const shipped = r.status === 'SHIPPED';
      html +=
        '<div class="stelvio-gift-row' + (r.dupPhone || r.dupAddr ? ' is-dup' : '') + (shipped ? ' is-shipped' : '') + ((r.uid || r.id) === myUid ? ' is-mine" data-gift-mine role="button" tabindex="0" title="내 신청 내역 보기' : '') + '">' +
        '<div class="stelvio-gift-row__top">' +
        '<b class="stelvio-gift-row__name">' + esc(r.name) + '</b>' +
        '<span class="stelvio-gift-row__phone' + (r.dupPhone ? ' is-dup' : '') + '">' + esc(r.phone) + '</span>' +
        '<span class="stelvio-gift-row__size">' + esc(r.size) + '</span>' +
        '<span class="stelvio-gift-row__count' + (short ? ' is-short' : '') + '" title="' + (shipped ? '배송 처리됨 · ' : '') + '현재 초대 인원">' + (shipped ? '🚚 ' : '🎁 ') + esc(cnt) + '</span>' +
        '</div>' +
        '<div class="stelvio-gift-row__addr' + (r.dupAddr ? ' is-dup' : '') + '">(' + esc(r.zipCode) + ') ' + esc(r.address1) + ' ' + esc(r.address2) + '</div>' +
        '<div class="stelvio-gift-row__meta">' + esc(fmtDateTime(tsToDate(r.createdAt))) +
        (r.dupPhone ? ' · <span class="stelvio-gift-dup">연락처 중복</span>' : '') +
        (r.dupAddr ? ' · <span class="stelvio-gift-dup">주소 중복</span>' : '') +
        (shipped && r.shippedAt ? ' · 배송 ' + esc(fmtDateTime(tsToDate(r.shippedAt))) : '') +
        '<label class="stelvio-gift-ship" title="배송 처리하면 사용자는 수정·취소할 수 없습니다">' +
        '<input type="checkbox" data-gift-ship="' + esc(r.uid || r.id) + '"' + (shipped ? ' checked' : '') + ' /> 배송</label>' +
        '</div>' +
        '</div>';
    });
    html += '</div>';
  }
  html += referrerListHtml(nameQuery);
  html += '</div>';
  container.innerHTML = html;
  const reloadBtn = container.querySelector('[data-gift-admin-reload]');
  if (reloadBtn) reloadBtn.addEventListener('click', () => renderAdminGiftRequests(container, Object.assign({}, opts, { reload: true })));
  // 수량 할당: ± 버튼·직접 입력 → '수량 적용'으로 저장
  const capsSaveBtn = container.querySelector('[data-gift-caps-save]');
  const capInputs = Array.from(container.querySelectorAll('[data-gift-cap]'));
  const markCapsDirty = () => {
    if (!capsSaveBtn) return;
    capsSaveBtn.disabled = !capInputs.some((inp) => Number(inp.value) !== stockCap(inp.getAttribute('data-gift-cap'), caps));
  };
  capInputs.forEach((inp) => inp.addEventListener('input', markCapsDirty));
  container.querySelectorAll('[data-gift-cap-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = container.querySelector('[data-gift-cap="' + btn.getAttribute('data-size') + '"]');
      if (!inp) return;
      inp.value = String(Math.max(0, (parseInt(inp.value, 10) || 0) + Number(btn.getAttribute('data-gift-cap-step'))));
      markCapsDirty();
    });
  });
  if (capsSaveBtn) {
    capsSaveBtn.addEventListener('click', async () => {
      const next = {};
      for (const inp of capInputs) {
        const v = Number(inp.value);
        if (!Number.isInteger(v) || v < 0 || v > 10000) {
          toast('수량은 0~10000 사이 정수로 입력해 주세요.', 'error');
          inp.focus();
          return;
        }
        next[inp.getAttribute('data-gift-cap')] = v;
      }
      const under = GIFT_SIZES.filter((sz) => next[sz.value] < actual[sz.value]);
      if (under.length &&
        !window.confirm(under.map((sz) => sz.label + ' ' + next[sz.value] + '개 < 이미 신청 ' + actual[sz.value] + '개').join('\n') +
          '\n\n이미 신청된 수량보다 적게 설정합니다. 기존 신청은 유지되고 해당 사이즈의 신규 신청만 막힙니다. 적용할까요?')) {
        return;
      }
      capsSaveBtn.disabled = true;
      try {
        await setDoc(capsRef(), Object.assign({}, next, { updatedAt: serverTimestamp(), updatedBy: currentUid() }));
        toast('사이즈별 수량을 적용했습니다. 신청 화면에 바로 반영됩니다.', 'success');
      } catch (e) {
        toast('수량 적용에 실패했습니다: ' + ((e && e.message) || e), 'error');
      }
      renderAdminGiftRequests(container, Object.assign({}, opts, { reload: true }));
    });
  }
  const fixBtn = container.querySelector('[data-gift-admin-fixstock]');
  if (fixBtn) {
    fixBtn.addEventListener('click', async () => {
      fixBtn.disabled = true;
      try {
        await setDoc(stockRef(), actual); // 관리자만 임의 값으로 쓸 수 있음(규칙)
        toast('사이즈별 재고 집계를 실제 신청 수에 맞췄습니다.', 'success');
      } catch (e) {
        toast('재고 맞추기에 실패했습니다: ' + ((e && e.message) || e), 'error');
      }
      renderAdminGiftRequests(container, Object.assign({}, opts, { reload: true }));
    });
  }
  // 신청 테스트 버튼·내 신청 행 → 신청 화면(이미 신청했으면 신청 내역: 수정·신청 취소)
  const openMine = () =>
    openGiftRequestModal(currentUid(), {
      test: true,
      onChange: () => renderAdminGiftRequests(container, Object.assign({}, opts, { reload: true }))
    });
  const testBtn = container.querySelector('[data-gift-admin-test]');
  if (testBtn) testBtn.addEventListener('click', openMine);
  // 배송 체크 — SHIPPED 이면 보안 규칙상 본인 수정·취소 불가(관리자만 변경)
  container.querySelectorAll('.stelvio-gift-ship').forEach((label) => {
    label.addEventListener('click', (e) => e.stopPropagation()); // 내 신청 행 클릭(내역 열기)과 분리
  });
  container.querySelectorAll('[data-gift-ship]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      const id = cb.getAttribute('data-gift-ship');
      const on = cb.checked;
      cb.disabled = true;
      try {
        await updateDoc(doc(db(), GIFT_REQ_COLLECTION, id), on
          ? { status: 'SHIPPED', shippedAt: serverTimestamp(), shippedBy: currentUid() }
          : { status: 'REQUESTED', shippedAt: deleteField(), shippedBy: deleteField() }); // 필드 제거(본인 수정 규칙 키 목록 유지)
        const row = adminGiftRows.find((x) => (x.uid || x.id) === id);
        if (row) {
          row.status = on ? 'SHIPPED' : 'REQUESTED';
          row.shippedAt = on ? { toDate: () => new Date() } : null;
        }
        toast(on ? '배송 처리했습니다. 사용자는 더 이상 수정·취소할 수 없습니다.' : '배송 처리를 해제했습니다.', 'success');
        renderAdminGiftRequests(container, Object.assign({}, opts, { reload: false }));
      } catch (e) {
        cb.checked = !on;
        cb.disabled = false;
        toast('배송 처리 변경에 실패했습니다: ' + ((e && e.message) || e), 'error');
      }
    });
  });
  const mineRow = container.querySelector('[data-gift-mine]');
  if (mineRow) {
    mineRow.addEventListener('click', openMine);
    mineRow.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMine();
      }
    });
  }
  const csvBtn = container.querySelector('[data-gift-admin-csv]');
  if (csvBtn) csvBtn.addEventListener('click', () => downloadGiftCsv(adminGiftRows));
}

function downloadGiftCsv(rows) {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const header = ['신청일시', '성명', '연락처', '우편번호', '주소', '상세주소', '전체주소', '사이즈', '사이즈(mm)', '초대 인원', '중복 의심', '배송', '배송일시', '회원ID'];
  const lines = [header.map(q).join(',')];
  rows
    .slice()
    .reverse() // 신청 순서대로
    .forEach((r) => {
      const sz = GIFT_SIZES.find((x) => x.value === r.size);
      const dup = [r.dupPhone ? '연락처' : '', r.dupAddr ? '주소' : ''].filter(Boolean).join('/');
      lines.push(
        [
          fmtDateTime(tsToDate(r.createdAt)),
          r.name,
          r.phone,
          r.zipCode,
          r.address1,
          r.address2,
          r.address1 + ' ' + r.address2,
          r.size,
          sz ? sz.range : '',
          r.liveCount == null ? r.referralCount : r.liveCount,
          dup,
          r.status === 'SHIPPED' ? 'Y' : '',
          r.status === 'SHIPPED' ? fmtDateTime(tsToDate(r.shippedAt)) : '',
          r.uid || r.id
        ].map(q).join(',')
      );
    });
  // 엑셀에서 한글이 깨지지 않도록 UTF-8 BOM 추가
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'STELVIO_기념품신청_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.csv';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

/** 초대 링크(?ref=)로 접속하면 코드를 기억해 두고 사용자 등록 화면에 자동 입력 */
function capturePendingReferral() {
  try {
    const p = new URLSearchParams(window.location.search);
    const code = normalizeReferralCode(p.get('ref'));
    if (code) localStorage.setItem(LS_REF_KEY, code);
  } catch (e) {}
}

export function pendingReferralCode() {
  try {
    return normalizeReferralCode(localStorage.getItem(LS_REF_KEY));
  } catch (e) {
    return '';
  }
}

export function clearPendingReferralCode() {
  try {
    localStorage.removeItem(LS_REF_KEY);
  } catch (e) {}
}


/* ===== 중고랜드 "내 물건 등록하고 선물받기" (2026-12-25) — Supabase RPC(fn_market_gift_*) =====
   5개 등록 → 기념 양말 1개 신청 가능, 10개 등록 → 2개. 계정당 1건, 발송 전까지 수정·취소. 사이즈 재고 집계는 하지 않는다. */
export const MARKET_GIFT_GOAL = 5;
export const MARKET_GIFT_MAX = 10;

async function marketRpc(fn, args) {
  const svc = await import('/assets/js/market/marketService.js?v=20261212status');
  const supabase = await svc.ensureMarketSupabaseSession();
  const { data, error } = await supabase.rpc(fn, args || {});
  if (error) throw error;
  return data;
}

/** 내 등록 수·신청 내역 — 로그인 전/오류면 null */
export async function getMyMarketGiftStatus() {
  try {
    const d = await marketRpc('fn_market_gift_status');
    const req = d && d.request ? d.request : null;
    const count = Number(d && d.count) || 0;
    return {
      count,
      goal: MARKET_GIFT_GOAL,
      max: MARKET_GIFT_MAX,
      qty: Math.min(2, Math.floor(count / MARKET_GIFT_GOAL)),
      done: count >= MARKET_GIFT_GOAL,
      closed: !!(d && d.closed),
      totalQty: Number(d && d.total_qty) || 0,
      request: req,
      applied: !!req,
      shipped: !!req && req.status === 'SHIPPED'
    };
  } catch (e) {
    return null;
  }
}

function marketReqView(r) {
  return { name: r.name, phone: r.phone, zipCode: r.zip_code, address1: r.address1, address2: r.address2, size: r.size,
    status: r.status, createdAt: r.created_at, updatedAt: r.updated_at, shippedAt: r.shipped_at };
}

function marketGiftErr(e) {
  return (e && e.message ? String(e.message) : '').replace(/^.*?:\s*/, '') || '잠시 후 다시 시도해 주세요.';
}

export async function openMarketGiftModal(opts) {
  opts = opts || {};
  const st = await getMyMarketGiftStatus();
  if (!st) return toast('신청 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error');
  if (st.request) return showMarketGiftDetail(st, opts);
  if (st.closed) return toast('기념품이 모두 소진되어 이벤트가 종료되었습니다.', 'info');
  if (!st.done && !opts.test) return toast('물건을 ' + st.goal + '개 이상 등록하면 신청할 수 있습니다. (현재 ' + st.count + '개)', 'info');
  showMarketGiftForm(st, null, opts);
}

function showMarketGiftDetail(st, opts) {
  const req = st.request;
  const editable = req.status === 'REQUESTED';
  const m = showGiftModal(
    '<h3 class="stelvio-gift-modal__title" id="stelvioGiftTitle">기념품 신청 내역</h3>' +
    '<p class="stelvio-gift-modal__desc">STELVIO 기념 양말 ' + req.qty + '개 신청이 접수되었습니다. 계정당 1건만 신청할 수 있습니다.' +
    (editable && st.qty > req.qty ? ' 등록 ' + MARKET_GIFT_MAX + '개를 달성했습니다. [수정]을 누르면 2개로 변경됩니다.' : '') + '</p>' +
    giftSummaryHtml(marketReqView(req)) +
    '<p class="stelvio-gift-modal__note">배송비 수신자 부담' +
    (editable ? ' · 발송 전까지 수정하거나 신청을 취소할 수 있습니다.' : ' · 배송 처리되어 수정·취소할 수 없습니다.') + '</p>' +
    '<div class="stelvio-gift-modal__actions">' +
    (editable ? '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--danger" data-gift-cancel>신청 취소</button>' +
      '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-edit>수정</button>' : '') +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--primary" data-gift-close>확인</button></div>'
  );
  const editBtn = m.querySelector('[data-gift-edit]');
  if (editBtn) editBtn.addEventListener('click', () => showMarketGiftForm(st, req, opts));
  const cancelBtn = m.querySelector('[data-gift-cancel]');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', async () => {
      if (!window.confirm('기념품 신청을 취소할까요?')) return;
      cancelBtn.disabled = true;
      try {
        await marketRpc('fn_market_gift_cancel');
        closeGiftModal();
        toast('기념품 신청을 취소했습니다.', 'success');
        if (typeof opts.onChange === 'function') opts.onChange();
      } catch (e) {
        cancelBtn.disabled = false;
        toast('신청 취소에 실패했습니다. ' + marketGiftErr(e), 'error');
      }
    });
  }
}

function showMarketGiftForm(st, prev, opts) {
  const isEdit = !!prev;
  let me = null;
  try { me = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null'); } catch (e) {}
  const v = prev
    ? marketReqView(prev)
    : { name: (me && me.name) || '', phone: formatPhone((me && me.contact) || ''), zipCode: '', address1: '', address2: '', size: '' };
  const qty = Math.max(st.qty, prev ? prev.qty : 1);
  const m = showGiftModal(
    '<h3 class="stelvio-gift-modal__title" id="stelvioGiftTitle">' + (isEdit ? '기념품 신청 수정' : '기념품 신청') + '</h3>' +
    '<p class="stelvio-gift-modal__desc">STELVIO 기념 양말 ' + qty + '개를 보내 드립니다. 받으실 정보를 정확히 입력해 주세요.</p>' +
    '<form class="stelvio-gift-form" novalidate>' +
    '  <label class="stelvio-gift-label">성명<input type="text" class="stelvio-gift-input" name="name" maxlength="30" autocomplete="name" value="' + esc(v.name) + '" /></label>' +
    '  <label class="stelvio-gift-label">연락처<input type="tel" class="stelvio-gift-input" name="phone" maxlength="13" inputmode="numeric" autocomplete="tel" placeholder="010-0000-0000" value="' + esc(v.phone) + '" /></label>' +
    '  <div class="stelvio-gift-label">주소<div class="stelvio-gift-zip-row">' +
    '      <input type="text" class="stelvio-gift-input" name="zipCode" placeholder="우편번호" readonly value="' + esc(v.zipCode) + '" />' +
    '      <button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-gift-zip>주소 검색</button></div>' +
    '    <input type="text" class="stelvio-gift-input" name="address1" placeholder="주소" readonly value="' + esc(v.address1) + '" />' +
    '    <input type="text" class="stelvio-gift-input" name="address2" maxlength="100" placeholder="상세주소" value="' + esc(v.address2) + '" /></div>' +
    '  <div class="stelvio-gift-label">사이즈<div class="stelvio-gift-sizes">' +
    GIFT_SIZES.map((sz) =>
      '<label class="stelvio-gift-size"><input type="radio" name="size" value="' + sz.value + '"' + (v.size === sz.value ? ' checked' : '') + ' />' +
      '<span><b>' + sz.label + '</b><small>' + sz.range + '</small></span></label>').join('') +
    '</div></div>' +
    '  <p class="stelvio-gift-modal__note">배송비 수신자 부담 · 기념품은 계정당 1건만 신청할 수 있으며, 발송 전까지 수정·취소할 수 있습니다.</p>' +
    '  <div class="stelvio-gift-modal__actions">' +
    '    <button type="button" class="stelvio-gift-btn stelvio-gift-btn--ghost" data-gift-back>취소</button>' +
    '    <button type="submit" class="stelvio-gift-btn stelvio-gift-btn--primary">' + (isEdit ? '수정하기' : '신청하기') + '</button></div>' +
    '</form>'
  );
  const form = m.querySelector('form');
  const f = (n) => form.elements[n];
  m.querySelector('[data-gift-back]').addEventListener('click', () => (isEdit ? showMarketGiftDetail(st, opts) : closeGiftModal()));
  f('phone').addEventListener('input', () => { f('phone').value = formatPhone(f('phone').value); });
  m.querySelector('[data-gift-zip]').addEventListener('click', () => {
    openDaumPostcode((r) => { f('zipCode').value = r.zonecode; f('address1').value = r.address; f('address2').value = ''; f('address2').focus(); });
  });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const a = { name: f('name').value.trim(), phone: formatPhone(f('phone').value), zip: f('zipCode').value.trim(),
      a1: f('address1').value.trim(), a2: f('address2').value.trim() };
    const sizeEl = form.querySelector('input[name="size"]:checked');
    if (!a.name) return toast('성명을 입력해 주세요.', 'error');
    if (!/^\d{2,3}-\d{3,4}-\d{4}$/.test(a.phone)) return toast('연락처를 정확히 입력해 주세요.', 'error');
    if (!a.zip || !a.a1) return toast('주소 검색으로 받으실 주소를 입력해 주세요.', 'error');
    if (!a.a2) return toast('상세주소를 입력해 주세요.', 'error');
    if (!sizeEl) return toast('사이즈를 선택해 주세요.', 'error');
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await marketRpc('fn_market_gift_apply', { p_name: a.name, p_phone: a.phone, p_zip: a.zip, p_address1: a.a1, p_address2: a.a2, p_size: sizeEl.value, p_test: !!opts.test });
      closeGiftModal();
      toast(isEdit ? '기념품 신청 정보를 수정했습니다.' : '기념품 신청이 접수되었습니다.', 'success');
      if (typeof opts.onChange === 'function') opts.onChange();
    } catch (e) {
      btn.disabled = false;
      toast((isEdit ? '수정' : '신청') + '에 실패했습니다. ' + marketGiftErr(e), 'error');
    }
  });
}

/* ----- 관리자: 마이 화면 '중고랜드 실적' 탭 ----- */
let adminMarketRows = [];
export async function renderAdminMarketGift(container, opts) {
  if (!container) return;
  opts = opts || {};
  if (!adminMarketRows.length || opts.reload) {
    container.innerHTML = '<div class="stelvio-gift-admin"><p class="stelvio-gift-admin__empty">중고랜드 실적을 불러오는 중…</p></div>';
    try {
      adminMarketRows = (await marketRpc('fn_admin_market_gift_list')) || [];
    } catch (e) {
      container.innerHTML = '<div class="stelvio-gift-admin"><p class="stelvio-gift-admin__empty">실적을 불러오지 못했습니다. (' + esc(marketGiftErr(e)) + ')</p></div>';
      return;
    }
  }
  const nameQ = String(opts.name || '').trim();
  const digits = String(opts.contact || '').replace(/\D/g, '');
  const rows = adminMarketRows.filter((r) =>
    (!nameQ || String(r.name || '').includes(nameQ) || String((r.request && r.request.name) || '').includes(nameQ)) &&
    (!digits || String(r.contact || '').replace(/\D/g, '').includes(digits)));
  const reqs = adminMarketRows.filter((r) => r.request);
  const total = adminMarketRows.reduce((a, r) => a + (r.item_count || 0), 0);
  const addrKey = (r) => (r.request ? (r.request.zip_code + r.request.address1 + r.request.address2).replace(/\s/g, '') : '');
  const dupOf = (k, fn) => !!k && reqs.filter((x) => fn(x) === k).length > 1;
  let html =
    '<div class="stelvio-gift-admin"><div class="stelvio-gift-admin__head"><div class="stelvio-gift-admin__stat">' +
    '등록 회원 <b>' + adminMarketRows.filter((r) => r.item_count > 0).length + '</b>명 · 등록 물건 <b>' + total + '</b>개 · ' +
    MARKET_GIFT_GOAL + '개 달성 <b>' + adminMarketRows.filter((r) => r.item_count >= MARKET_GIFT_GOAL).length + '</b>명 · 신청 <b>' + reqs.length +
    '</b>건 (양말 ' + reqs.reduce((a, r) => a + (r.request.qty || 0), 0) + ' / 200개) · 집계 시작 12/25 17:13</div>' +
    '<div class="stelvio-gift-admin__btns">' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--ghost" data-mg-test title="관리자 본인 계정으로 신청 화면 테스트(등록 수 조건 생략)">신청 테스트</button>' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--outline" data-mg-reload>새로고침</button>' +
    '<button type="button" class="stelvio-gift-btn stelvio-gift-btn--primary" data-mg-csv' + (reqs.length ? '' : ' disabled') + '>CSV 다운로드</button></div></div>';
  if (!rows.length) {
    html += '<p class="stelvio-gift-admin__empty">' + (nameQ || digits ? '검색 결과가 없습니다.' : '아직 중고랜드 등록 실적이 없습니다.') + '</p>';
  } else {
    html += '<div class="stelvio-gift-admin__list">';
    rows.forEach((r) => {
      const q = r.request;
      const shipped = q && q.status === 'SHIPPED';
      const dupP = q && dupOf(q.phone, (x) => x.request.phone);
      const dupA = q && dupOf(addrKey(r), addrKey);
      html +=
        '<div class="stelvio-gift-row' + (dupP || dupA ? ' is-dup' : '') + (shipped ? ' is-shipped' : '') + '">' +
        '<div class="stelvio-gift-row__top"><b class="stelvio-gift-row__name">' + esc(r.name) + '</b>' +
        '<span class="stelvio-gift-row__phone' + (dupP ? ' is-dup' : '') + '">' + esc((q && q.phone) || formatPhone(r.contact || '')) + '</span>' +
        (q ? '<span class="stelvio-gift-row__size">' + esc(q.size) + ' × ' + q.qty + '</span>' : '') +
        '<span class="stelvio-gift-row__count' + (r.item_count < MARKET_GIFT_GOAL ? ' is-short' : '') + '" title="등록 물건 수(판매중 ' + r.on_sale + ' · 판매완료 ' + r.sold + ')">' + (shipped ? '🚚 ' : '🛍 ') + r.item_count + '</span></div>' +
        (q ? '<div class="stelvio-gift-row__addr' + (dupA ? ' is-dup' : '') + '">(' + esc(q.zip_code) + ') ' + esc(q.address1) + ' ' + esc(q.address2) + '</div>' : '') +
        '<div class="stelvio-gift-row__meta">' + (q ? esc(fmtDateTime(tsToDate(q.created_at))) : '미신청') +
        (dupP ? ' · <span class="stelvio-gift-dup">연락처 중복</span>' : '') + (dupA ? ' · <span class="stelvio-gift-dup">주소 중복</span>' : '') +
        (q ? '<label class="stelvio-gift-ship" title="배송 처리하면 사용자는 수정·취소할 수 없습니다"><input type="checkbox" data-mg-ship="' + esc(r.user_id) + '"' + (shipped ? ' checked' : '') + ' /> 배송</label>' : '') +
        '</div></div>';
    });
    html += '</div>';
  }
  html += '</div>';
  container.innerHTML = html;
  const again = () => renderAdminMarketGift(container, Object.assign({}, opts, { reload: true }));
  container.querySelector('[data-mg-reload]').addEventListener('click', again);
  container.querySelector('[data-mg-test]').addEventListener('click', () => openMarketGiftModal({ test: true, onChange: again }));
  container.querySelectorAll('[data-mg-ship]').forEach((cb) => cb.addEventListener('change', async () => {
    cb.disabled = true;
    try {
      await marketRpc('fn_admin_market_gift_ship', { p_user: cb.getAttribute('data-mg-ship'), p_shipped: cb.checked });
      again();
    } catch (e) {
      cb.checked = !cb.checked;
      cb.disabled = false;
      toast('배송 처리에 실패했습니다. ' + marketGiftErr(e), 'error');
    }
  }));
  const csvBtn = container.querySelector('[data-mg-csv]');
  csvBtn.addEventListener('click', () => {
    const cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [['성명', '연락처', '우편번호', '주소', '상세주소', '사이즈', '수량', '등록수', '상태', '신청일'].map(cell).join(',')];
    reqs.forEach((r) => { const q = r.request;
      lines.push([q.name, q.phone, q.zip_code, q.address1, q.address2, q.size, q.qty, r.item_count, q.status === 'SHIPPED' ? '배송' : '접수', fmtDateTime(tsToDate(q.created_at))].map(cell).join(',')); });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'market_gift_requests.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });
}

capturePendingReferral();

window.stelvioReferral = {
  REFERRAL_GOAL,
  GIFT_SIZES,
  GIFT_PER_REQUEST,
  getGiftStockUsed,
  getGiftCaps,
  normalizeReferralCode,
  ensureMyReferralCode,
  lookupReferralCode,
  saveNewUserWithReferral,
  countMyReferrals,
  shareInvite,
  hydrateProfileReferralRow,
  getMyReferralStatus,
  openGiftRequestModal,
  getMyGiftRequest,
  renderAdminGiftRequests,
  MARKET_GIFT_GOAL,
  MARKET_GIFT_MAX,
  getMyMarketGiftStatus,
  openMarketGiftModal,
  renderAdminMarketGift,
  pendingReferralCode,
  clearPendingReferralCode
};
