/**
 * 중고랜드(Market Land) — Supabase 데이터 계층 + 이미지 최적화/중복검사 + Toss 안전결제 연동.
 * market_items/market_favorites는 Supabase RLS(auth.uid())로 직접 read/write, 결제(가상계좌
 * 발급·구매확정)는 Toss 시크릿 키가 필요해 Cloud Functions를 거친다.
 */
import { getMintedSupabaseSession } from '../supabaseDualWrite.js';

const MARKET_IMAGE_MAX_WIDTH = 800;
const MARKET_IMAGE_QUALITY = 0.7;
const MARKET_IMAGE_BUCKET = 'market-images';
/*
 * 목록용 썸네일(2026-10-23, 전송량 절감): 목록 카드는 130px 정사각형인데 원본(가로 800px, 평균 113KB)을 받았다.
 * 올릴 때 짧은 변 360px(휴대폰 3배 화면 기준) 썸네일을 같은 경로에 '_t.jpg' 로 함께 저장 — DB 구조 변경 없음.
 * Supabase 이미지 자동 변환(유료)은 쓰지 않는다. 경로에 시각이 들어가 내용이 바뀌지 않으므로 캐시 1년.
 */
const MARKET_THUMB_SHORT_SIDE = 360;
const MARKET_THUMB_SINCE_MS = 1792711740000; // 썸네일 저장 시작 시각(2026-10-23 배포)
const MARKET_THUMB_QUALITY = 0.72;
const MARKET_IMAGE_CACHE_SECONDS = '31536000';
const MARKET_BUMP_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const SUPABASE_JS_URL = 'https://esm.sh/@supabase/supabase-js@2.49.1';

function functionsBaseUrl(region) {
  const projectId =
    (typeof window !== 'undefined' &&
      window.authV9 &&
      window.authV9.app &&
      window.authV9.app.options &&
      window.authV9.app.options.projectId) ||
    'stelvio-ai';
  return 'https://' + (region || 'us-central1') + '-' + projectId + '.cloudfunctions.net';
}

async function getFirebaseIdToken() {
  const user =
    (typeof window !== 'undefined' && window.authV9 && window.authV9.currentUser) ||
    (typeof window !== 'undefined' && window.auth && window.auth.currentUser) ||
    null;
  if (!user || typeof user.getIdToken !== 'function') {
    throw new Error('로그인이 필요합니다.');
  }
  return user.getIdToken();
}

async function callMarketFunction(name, body, region) {
  const idToken = await getFirebaseIdToken();
  const res = await fetch(functionsBaseUrl(region) + '/' + name, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idToken },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error('서버 응답을 읽을 수 없습니다.');
  }
  if (!res.ok || !data || data.success !== true) {
    throw new Error((data && data.error) || 'HTTP ' + res.status);
  }
  return data;
}

/** Supabase Edge Function 호출 — 중고랜드 세션(getFreshMarketAccessToken)이 발급한 커스텀 JWT를
 * 그대로 Authorization으로 붙인다. PostgREST의 auth.uid() 추출은 이 JWT로 잘 되지만, Edge
 * Function 플랫폼 게이트웨이의 verify_jwt는 별개 검증기라 이 커스텀 JWT를 통과시키지 못한다
 * (실제로 market-set-tracking에서 전량 401로 확인됨) — 그래서 사용자 인증이 필요한 Edge
 * Function은 반드시 verify_jwt: false로 배포하고, 함수 코드 안에서 supabase.auth.getUser(token)
 * 으로 직접 검증해야 한다. */
async function callMarketEdgeFunction(name, body) {
  const cfg = (typeof window !== 'undefined' && window.STELVIO_SUPABASE_CONFIG) || {};
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('STELVIO_SUPABASE_CONFIG 미설정');
  const token = await getFreshMarketAccessToken();
  const res = await fetch(cfg.supabaseUrl + '/functions/v1/' + name, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      apikey: cfg.supabaseAnonKey,
    },
    body: JSON.stringify(body || {}),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error('서버 응답을 읽을 수 없습니다.');
  }
  if (!res.ok || !data || data.success !== true) {
    throw new Error((data && data.error) || 'HTTP ' + res.status);
  }
  return data;
}

/**
 * 중고랜드 전용 Supabase 클라이언트 — supabase.auth.setSession()을 쓰지 않는다.
 * mintSupabaseSessionHttp가 발급하는 토큰은 GoTrue가 실제로 추적하는 세션이 아니라 RLS
 * auth.uid() 추출용으로만 서명된 커스텀 JWT라, setSession()을 부르면 내부적으로 GoTrue
 * 자체 세션 검증 엔드포인트(/auth/v1/user)를 호출하는데 거기서 이 session_id를 모르니
 * 403이 나고 결국 "Auth session missing!"으로 이어진다(2026-08 콘솔 스택트레이스로 확인:
 * GoTrueClient._setSession → _getUser → /auth/v1/user 403).
 * 대신 supabase-js의 accessToken 콜백(서드파티 인증용 공식 옵션)으로 토큰을 직접 붙여
 * PostgREST/Storage 요청에만 사용하고 GoTrue 세션 엔드포인트는 아예 건드리지 않는다.
 */
let marketSupabaseClientPromise = null;
let marketTokenCache = { token: null, expiresAtSec: 0, supabaseUserId: null };

/**
 * 로그아웃 후 다른 계정으로 로그인해도(앱을 완전히 재시작하지 않는 한) marketTokenCache가
 * 만료 전까지 이전 사용자의 토큰을 그대로 재사용해 중고랜드가 이전 계정으로 계속 접속되는
 * 문제가 있었다. Firebase UID 변경을 직접 감지해 캐시를 무효화한다(앱 재시작 시에는 모듈이
 * 새로 로드되며 캐시도 자연히 초기화되므로 그동안은 증상이 없었음).
 */
let marketLastSeenFirebaseUid = undefined; // undefined = 아직 관찰 전(최초 로드)
function invalidateMarketTokenCacheOnAuthChange(user) {
  const uid = (user && user.uid) || null;
  if (marketLastSeenFirebaseUid === undefined) {
    marketLastSeenFirebaseUid = uid;
    return;
  }
  if (uid !== marketLastSeenFirebaseUid) {
    marketLastSeenFirebaseUid = uid;
    marketTokenCache = { token: null, expiresAtSec: 0, supabaseUserId: null };
  }
}
(function bindMarketAuthChangeListener() {
  if (typeof window === 'undefined') return;
  if (window.__marketAuthChangeListenerBound) return;
  window.__marketAuthChangeListenerBound = true;
  var tries = 0;
  (function attach() {
    tries++;
    var bound = false;
    if (window.authV9 && typeof window.authV9.onAuthStateChanged === 'function') {
      try { window.authV9.onAuthStateChanged(invalidateMarketTokenCacheOnAuthChange); bound = true; } catch (e) {}
    }
    if (typeof firebase !== 'undefined' && firebase.auth && typeof firebase.auth === 'function') {
      try { firebase.auth().onAuthStateChanged(invalidateMarketTokenCacheOnAuthChange); bound = true; } catch (e2) {}
    }
    if (!bound && tries < 20) setTimeout(attach, 300);
  })();
})();

async function getFreshMarketAccessToken() {
  const nowSec = Math.floor(Date.now() / 1000);
  if (marketTokenCache.token && marketTokenCache.expiresAtSec > nowSec + 120) {
    return marketTokenCache.token;
  }
  const minted = await getMintedSupabaseSession(); // 앱 전체 공유 캐시·발급 1회(supabaseDualWrite)
  marketTokenCache = {
    token: minted.access_token,
    expiresAtSec: nowSec + (Number(minted.expires_in) || 3600),
    supabaseUserId: minted.supabase_user_id || null,
  };
  return marketTokenCache.token;
}

function getMarketSupabaseClient() {
  if (!marketSupabaseClientPromise) {
    marketSupabaseClientPromise = (async () => {
      const cfg = (typeof window !== 'undefined' && window.STELVIO_SUPABASE_CONFIG) || {};
      if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
        throw new Error('STELVIO_SUPABASE_CONFIG 미설정');
      }
      const { createClient } = await import(SUPABASE_JS_URL);
      return createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        accessToken: getFreshMarketAccessToken,
      });
    })();
  }
  return marketSupabaseClientPromise;
}

/** 로그인된 Supabase 클라이언트를 반환 — market_items/favorites RLS(user_id=auth.uid()) 전제 */
export async function ensureMarketSupabaseSession() {
  await getFreshMarketAccessToken();
  return getMarketSupabaseClient();
}

/** 현재 로그인 사용자의 Supabase UUID — mintSupabaseSessionHttp 응답에 이미 포함되어 있어
 *  supabase.auth.getUser()/getSession() 없이도 바로 알 수 있다. */
export async function getMySupabaseUserId() {
  await getFreshMarketAccessToken();
  return marketTokenCache.supabaseUserId;
}

/** 네트워크 오류 등 일시적 실패에 대비한 단순 1회 재시도(비-GoTrue 경로라 인증 자체는 안정적). */
async function withMarketAuthRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    const msg = err && err.message ? String(err.message) : String(err || '');
    if (!/auth|jwt|token/i.test(msg)) throw err;
    marketTokenCache = { token: null, expiresAtSec: 0, supabaseUserId: null };
    await getFreshMarketAccessToken();
    return await fn();
  }
}

/**
 * 이미지 리사이즈+압축 — expo-image-manipulator의 웹 등가물(Canvas). 가로 최대 800px, JPEG 0.7.
 * @param {File} file
 * @returns {Promise<Blob>}
 */
export function resizeAndCompressImage(file) {
  return resizeImageFile(file, { maxWidth: MARKET_IMAGE_MAX_WIDTH, quality: MARKET_IMAGE_QUALITY });
}

/** 목록용 썸네일 — 짧은 변을 360px 로(작으면 그대로) */
export function makeMarketThumbnail(file) {
  return resizeImageFile(file, { shortSide: MARKET_THUMB_SHORT_SIDE, quality: MARKET_THUMB_QUALITY });
}

/** 원본 사진 주소 → 썸네일 주소(같은 경로 '_t.jpg'). 썸네일이 없는 예전 사진은 화면에서 원본으로 대체 */
export function marketThumbUrl(url) {
  const u = String(url || '');
  if (u.indexOf('/' + MARKET_IMAGE_BUCKET + '/') < 0 || /_t\.jpg$/i.test(u)) return u;
  const m = /_(\d{13})\.jpg$/i.exec(u);
  if (!m || Number(m[1]) < MARKET_THUMB_SINCE_MS) return u; // 썸네일 기능 이전 사진
  return u.replace(/\.jpg$/i, '_t.jpg');
}

function resizeImageFile(file, opt) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const scale = opt.shortSide
          ? Math.min(1, opt.shortSide / Math.min(img.naturalWidth, img.naturalHeight))
          : Math.min(1, opt.maxWidth / img.naturalWidth);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob) {
              reject(new Error('이미지 압축에 실패했습니다.'));
              return;
            }
            resolve(blob);
          },
          'image/jpeg',
          opt.quality
        );
      } catch (e) {
        URL.revokeObjectURL(objectUrl);
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('이미지를 불러올 수 없습니다.'));
    };
    img.src = objectUrl;
  });
}

/** 리사이즈된 이미지의 SHA-256 서명 해시 — 동일 이미지 재등록(도배) 감지용 */
export async function hashImageBlob(blob) {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 이미 등록된 상품 중 동일 이미지 해시가 있는지 검사 — 있으면 그 상품 정보를 반환 */
export async function findDuplicateImageItem(hash) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_items')
      .select('id, title, user_id')
      .contains('image_hashes', [hash])
      .limit(1);
    if (error) throw error;
    return data && data.length ? data[0] : null;
  });
}

/**
 * 이미지 업로드 — 리사이즈+해시 계산 후 중복 검사, 통과하면 Storage 업로드.
 * @param {File} file
 * @param {string} userId - Supabase auth.uid()
 * @param {string} itemDraftId - 등록 중인 상품의 임시/실제 id (경로 구분용)
 * @param {number} index
 * @returns {Promise<{url:string, hash:string}>}
 */
export async function processAndUploadMarketImage(file, userId, itemDraftId, index) {
  const blob = await resizeAndCompressImage(file);
  const hash = await hashImageBlob(blob);
  const dup = await findDuplicateImageItem(hash);
  if (dup) {
    const err = new Error('이미 등록된 상품과 동일한 사진입니다. 중복 등록은 제한됩니다.');
    err.code = 'DUPLICATE_IMAGE';
    err.duplicateItem = dup;
    throw err;
  }
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const path = userId + '/' + itemDraftId + '/img' + index + '_' + Date.now() + '.jpg';
    const { error: upErr } = await supabase.storage
      .from(MARKET_IMAGE_BUCKET)
      .upload(path, blob, { contentType: 'image/jpeg', upsert: true, cacheControl: MARKET_IMAGE_CACHE_SECONDS });
    if (upErr) throw upErr;
    // 썸네일은 실패해도 등록은 계속(목록은 원본으로 대체 표시)
    try {
      const thumb = await makeMarketThumbnail(file);
      await supabase.storage
        .from(MARKET_IMAGE_BUCKET)
        .upload(path.replace(/\.jpg$/, '_t.jpg'), thumb, { contentType: 'image/jpeg', upsert: true, cacheControl: MARKET_IMAGE_CACHE_SECONDS });
    } catch (e) {
      console.warn('[market] 썸네일 업로드 실패(원본으로 표시):', e && e.message);
    }
    const { data: pub } = supabase.storage.from(MARKET_IMAGE_BUCKET).getPublicUrl(path);
    return { url: pub.publicUrl, hash };
  });
}

/** PostgREST .or() 필터 문자열에 섞이면 안 되는 문자(%,(),")를 제거 — ILIKE 와일드카드·필터 구문 보호 */
function sanitizeMarketSearchKeyword(raw) {
  return String(raw || '')
    .trim()
    .replace(/[%,()"]/g, '')
    .slice(0, 60);
}

/**
 * 공백으로 구분된 여러 단어를 "전부 붙어있는 한 구문"이 아니라 "단어 중 하나라도 포함"으로
 * 매칭되게 OR 필터를 구성한다. 예: "로드바이크 프레임" → 로드바이크만 있거나 프레임만 있어도
 * 매칭(기존에는 두 단어가 그 순서 그대로 붙어있어야만 매칭되어 검색 결과가 거의 안 나왔음).
 * 특히 이미지 검색(사진→키워드)에서 Gemini가 여러 단어를 반환할 때 이 완화가 필수적이다.
 */
function buildMarketSearchOrFilter(kw) {
  const terms = kw.split(/\s+/).filter(Boolean).slice(0, 4);
  if (!terms.length) return '';
  return terms.map((t) => `title.ilike.%${t}%,description.ilike.%${t}%`).join(',');
}

/**
 * 상품 목록 조회 — 최신 등록/끌어올린 순(bumped_at desc), 60개(20줄×3개) 단위 페이지네이션.
 * keyword가 있으면 상품명·상품 설명에 포함된 경우만(대소문자 무관) 조회한다.
 * @param {{category?:string, subCategory?:string, keyword?:string, offset?:number, limit?:number}} opts
 */
export async function listMarketItems(opts) {
  return withMarketAuthRetry(async () => {
    opts = opts || {};
    const supabase = await ensureMarketSupabaseSession();
    const offset = opts.offset || 0;
    const limit = opts.limit || 60;
    // 목록 카드(marketItemCardHtml)가 실제로 쓰는 컬럼만 요청한다 — 이전에는 select('*')로
    // description(최대 1000자)·image_hashes·정산계좌 등 카드에 쓰이지 않는 필드까지 60건씩
    // 매번 내려받아 파싱했다.
    let q = supabase
      .from('market_items')
      .select('id, user_id, title, price, purchase_price, condition, images, status, view_count, created_at')
      .eq('hidden', false)
      .order('bumped_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (opts.status) q = q.eq('status', opts.status);
    if (opts.category) q = q.eq('category', opts.category);
    if (opts.subCategory) q = q.eq('sub_category', opts.subCategory);
    const kw = sanitizeMarketSearchKeyword(opts.keyword);
    if (kw) {
      const orFilter = buildMarketSearchOrFilter(kw);
      if (orFilter) q = q.or(orFilter);
    }
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  });
}

export async function getMarketItem(id) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.from('market_items').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  });
}

/** 마이페이지 "찜한 상품" 등 — 여러 상품을 한 번의 쿼리로 배치 조회(id별 개별 조회 시 N+1 방지). */
export async function getMarketItemsByIds(itemIds) {
  return withMarketAuthRetry(async () => {
    const ids = Array.from(new Set(itemIds || [])).filter(Boolean);
    if (!ids.length) return [];
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.from('market_items').select('*').in('id', ids);
    if (error) throw error;
    return data || [];
  });
}

export async function createMarketItem(item) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) throw new Error('Supabase 로그인 세션이 없습니다.');
    const row = Object.assign({}, item, { user_id: userId });
    const { data, error } = await supabase.from('market_items').insert(row).select().single();
    if (error) throw error;
    return data;
  });
}

export async function updateMarketItem(id, patch) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_items')
      .update(Object.assign({}, patch, { updated_at: new Date().toISOString() }))
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  });
}

export async function deleteMarketItem(id) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.from('market_items').delete().eq('id', id);
    if (error) throw error;
  });
}

/** 관리자 본인 상품(구매확정 완료) 목록·검색 노출 토글 — RLS가 hidden=true 상품을
 * 소유자·관리자 외에는 조회조차 못 하게 강제하므로, 여기서는 컬럼만 갱신하면 된다. */
export async function setMarketItemHidden(id, hidden) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase
      .from('market_items')
      .update({ hidden: !!hidden, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
  });
}

/** 수동 거래완료 — 앱 내 주문(안전결제·직거래) 없이 판매자가 직접 판매완료 상태로 전환한다.
 * (여러 사이트에 동시 등록해 다른 곳에서 먼저 판매된 경우 등을 위한 수동 보정 기능) */
export async function manualCompleteMarketSale(id) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase
      .from('market_items')
      .update({ status: 'SOLD', updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
  });
}

/** 끌어올리기 — 최근 24시간 이내에 이미 끌어올렸으면 남은 시간을 담아 거절 */
export async function bumpMarketItem(id) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data: item, error: fetchErr } = await supabase
      .from('market_items')
      .select('bumped_at, user_id')
      .eq('id', id)
      .maybeSingle();
    if (fetchErr || !item) throw new Error('상품을 찾을 수 없습니다.');
    const lastBumpMs = item.bumped_at ? new Date(item.bumped_at).getTime() : 0;
    const elapsed = Date.now() - lastBumpMs;
    if (elapsed < MARKET_BUMP_COOLDOWN_MS) {
      const remainMin = Math.ceil((MARKET_BUMP_COOLDOWN_MS - elapsed) / 60000);
      const err = new Error('끌어올리기는 24시간에 한 번만 가능합니다. (' + Math.ceil(remainMin / 60) + '시간 후 다시 시도)');
      err.code = 'BUMP_COOLDOWN';
      err.remainMs = MARKET_BUMP_COOLDOWN_MS - elapsed;
      throw err;
    }
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('market_items')
      .update({ bumped_at: nowIso, updated_at: nowIso })
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  });
}

export async function toggleMarketFavorite(itemId, nextFavorited) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) throw new Error('Supabase 로그인 세션이 없습니다.');
    if (nextFavorited) {
      const { error } = await supabase
        .from('market_favorites')
        .upsert({ user_id: userId, item_id: itemId }, { onConflict: 'user_id,item_id' });
      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('market_favorites')
        .delete()
        .eq('user_id', userId)
        .eq('item_id', itemId);
      if (error) throw error;
    }
  });
}

export async function getMyFavoriteItemIds() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return new Set();
    const { data, error } = await supabase
      .from('market_favorites')
      .select('item_id')
      .eq('user_id', userId);
    if (error) throw error;
    return new Set((data || []).map((r) => r.item_id));
  });
}

/** 원하는 물건 키워드 알림 — 빠른 등록은 키워드만 채워 넣고(카테고리·서브카테고리·가격 무관),
 * "설정" 화면에서 나머지 필드를 좁힐 수 있다. */
export async function getMyMarketAlertKeywords() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return [];
    const { data, error } = await supabase
      .from('market_alert_keywords')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** fields: { keyword, category?, subCategory?, priceMin?, priceMax? } — 문자열 하나만
 * 넘기던 예전 빠른 등록 호출부와도 호환되도록 string도 받는다. */
export async function createMarketAlertKeyword(fields) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) throw new Error('로그인이 필요합니다.');
    const f = typeof fields === 'string' ? { keyword: fields } : (fields || {});
    const { data, error } = await supabase
      .from('market_alert_keywords')
      .insert({
        user_id: userId,
        keyword: String(f.keyword || '').trim(),
        category: f.category || null,
        sub_category: f.subCategory || null,
        price_min: f.priceMin != null ? Number(f.priceMin) : null,
        price_max: f.priceMax != null ? Number(f.priceMax) : null,
      })
      .select()
      .single();
    if (error) throw error;
    return data;
  });
}

export async function updateMarketAlertKeyword(id, fields) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const patch = { updated_at: new Date().toISOString() };
    if (fields.keyword != null) patch.keyword = String(fields.keyword).trim();
    if ('category' in fields) patch.category = fields.category || null;
    if ('subCategory' in fields) patch.sub_category = fields.subCategory || null;
    if ('priceMin' in fields) patch.price_min = fields.priceMin != null ? Number(fields.priceMin) : null;
    if ('priceMax' in fields) patch.price_max = fields.priceMax != null ? Number(fields.priceMax) : null;
    const { data, error } = await supabase
      .from('market_alert_keywords')
      .update(patch)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  });
}

export async function deleteMarketAlertKeyword(id) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.from('market_alert_keywords').delete().eq('id', id);
    if (error) throw error;
  });
}

/** 내 키워드 조건에 맞는 활성 매물 — Postgres 함수(get_my_market_alert_matches)가 auth.uid()
 * 기준으로 카테고리·서브카테고리·가격 조건을 모두 동시에 만족하면서, 상품명·상품 설명 중
 * 어느 한쪽에라도 키워드가 포함되는 매물을 서버에서 직접 ILIKE 매칭으로 찾는다. */
export async function getMyMarketAlertMatches() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_my_market_alert_matches');
    if (error) throw error;
    return data || [];
  });
}

export async function getMyMarketItems() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return [];
    const { data, error } = await supabase
      .from('market_items')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** 마이페이지 "나의거래내역" — 내가 구매자인 주문을 상품 정보와 함께 조회 */
/** 상품 상세 화면 — 판매자 아바타 클릭 시 "판매 상품 리스트" 팝업. 목록 카드(marketItemCardHtml)가
 * 쓰는 컬럼만 조회하고, 홈 목록과 동일하게 관리자 숨김(hidden) 상품은 제외한다(판매완료 건수
 * 집계에는 필요하므로 status는 필터하지 않고 그대로 내려보낸다). */
export async function getPublicMarketItemsBySeller(sellerId) {
  return withMarketAuthRetry(async () => {
    if (!sellerId) return [];
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_items')
      .select('id, user_id, title, price, purchase_price, condition, images, status, view_count, created_at')
      .eq('user_id', sellerId)
      .eq('hidden', false)
      .order('bumped_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

export async function getMyMarketOrders() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return [];
    const { data, error } = await supabase
      .from('market_orders')
      .select('*, item:market_items(*)')
      .eq('buyer_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** 하단 네비 마이페이지 배지·"내 상품" 카드 알림 점 — 내가 판매자인 상품 중 아직 완결되지
 * 않은(입금대기·예약·입금완료) 거래 요청, 또는 아직 결정하지 않은(PENDING) 가격 조정 제안이
 * 걸려 있는 상품 id 집합을 조회한다(market_orders와 market_nego_requests 둘 다 확인). */
export async function getSellerActiveOrderItemIds() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return new Set();
    const [ordersRes, negoRes] = await Promise.all([
      supabase
        .from('market_orders')
        .select('item_id')
        .eq('seller_id', userId)
        .in('escrow_status', ['PENDING', 'RESERVED', 'PAID']),
      supabase
        .from('market_nego_requests')
        .select('item_id')
        .eq('seller_id', userId)
        .eq('status', 'PENDING'),
    ]);
    if (ordersRes.error) throw ordersRes.error;
    if (negoRes.error) throw negoRes.error;
    const ids = (ordersRes.data || []).map((o) => o.item_id)
      .concat((negoRes.data || []).map((n) => n.item_id));
    return new Set(ids);
  });
}

/** 하단 네비 마이페이지 배지·목록 화면 카드 알림 점 — 판매자 요청(getSellerActiveOrderItemIds)에
 * 더해, 내가 구매자로서 아직 완결되지 않은(입금대기·예약·입금완료 = "예약중") 주문을 가진
 * 상품도 함께 포함한다. 판매자 쪽 신호만 보던 기존 로직은 구매자 본인의 진행 중인 거래에는
 * 반응하지 않아, 예약중 상태로 바뀌어도(=거래완료 전인데도) 알림이 사라지는 문제가 있었다.
 * 거래완료(CONFIRMED)·취소·환불이 되어야만 비로소 알림에서 빠진다. */
export async function getMyActiveDealItemIds() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return new Set();
    const [sellerIds, buyerOrdersRes] = await Promise.all([
      getSellerActiveOrderItemIds(),
      supabase
        .from('market_orders')
        .select('item_id')
        .eq('buyer_id', userId)
        .in('escrow_status', ['PENDING', 'RESERVED', 'PAID']),
    ]);
    if (buyerOrdersRes.error) throw buyerOrdersRes.error;
    const ids = Array.from(sellerIds).concat((buyerOrdersRes.data || []).map((o) => o.item_id));
    return new Set(ids);
  });
}

/** 구매 요청 — 가상계좌(안전결제) 발급. Cloud Function이 Toss 시크릿 키로 발급을 대행한다.
 *  createMarketOrder/confirmMarketPurchase는 다른 대회 결제 함수와 동일하게 asia-northeast3에 배포됨. */
/** 안전결제 구매 — address(zipCode/address1/address2)는 물품을 받으실 배송 주소로, 결제 확인
 * 팝업(대회 참가신청과 동일한 Daum 우편번호 검색 폼)에서 입력받아 주문 생성 시 함께 저장한다. */
export async function requestMarketPurchase(itemId, address) {
  const body = { itemId };
  if (address) {
    body.zipCode = address.zipCode;
    body.address1 = address.address1;
    body.address2 = address.address2;
  }
  return callMarketFunction('createMarketOrder', body, 'asia-northeast3');
}

/** 직거래 요청 — 안전결제(Toss 가상계좌) 없이 예약(escrow_status=RESERVED)만 한다. */
export async function requestMarketDirectDeal(itemId) {
  return callMarketFunction('requestMarketDirectDeal', { itemId }, 'asia-northeast3');
}

/** 판매자가 입금완료 주문에 택배사/송장번호를 등록 — 등록과 함께 배송 조회가 시작된다. */
export async function setMarketOrderTracking(orderId, courierCode, trackingNumber) {
  return callMarketEdgeFunction('market-set-tracking', { orderId, courierCode, trackingNumber });
}

/** 구매 확정 — 물품 수령 확인. */
export async function confirmMarketPurchase(orderId) {
  return callMarketFunction('confirmMarketPurchase', { orderId }, 'asia-northeast3');
}

/** 입금 전(PENDING) 주문 자기 취소 — Toss 호출 없이 즉시 처리됨. */
export async function cancelMarketOrder(orderId) {
  return callMarketFunction('cancelMarketOrder', { orderId }, 'asia-northeast3');
}

/** 입금 완료(PAID, 구매확정 전) 주문 환불 요청 — 본인 명의 환불 계좌 필요. */
export async function requestMarketOrderRefund(orderId, refundAccount) {
  return callMarketFunction('requestMarketOrderRefund', { orderId, refundAccount }, 'asia-northeast3');
}

/** 구매자 — 배송완료 상품 반품 신청. 환불 받을 계좌 정보를 함께 등록한다. */
export async function requestMarketReturn(orderId, refundAccount) {
  return callMarketEdgeFunction('market-request-return', {
    orderId,
    bank: refundAccount.bank,
    accountNumber: refundAccount.accountNumber,
    holderName: refundAccount.holderName,
  });
}

/** 판매자 — "반품 확인" 클릭 후 반품받을 주소 등록. */
export async function setMarketReturnAddress(orderId, zipCode, address1, address2) {
  return callMarketEdgeFunction('market-set-return-address', { orderId, zipCode, address1, address2 });
}

/** 구매자 — 반품 택배사/송장번호 등록. */
export async function setMarketReturnTracking(orderId, courierCode, trackingNumber) {
  return callMarketEdgeFunction('market-set-return-tracking', { orderId, courierCode, trackingNumber });
}

/** 판매자 — 반품 배송완료 상태에서 "반품완료" 클릭. 즉시 환불 처리됨. */
export async function completeMarketReturn(orderId) {
  return callMarketFunction('completeMarketReturn', { orderId }, 'asia-northeast3');
}

/** 판매자 — 반품 배송완료 상태에서 "이의제기" 클릭. 대금 지급이 정지되고 합의 대기 상태로 전환됨. */
export async function disputeMarketReturn(orderId) {
  return callMarketFunction('disputeMarketReturn', { orderId }, 'asia-northeast3');
}

/** 구매자 또는 판매자 — 이의제기 상태에서 "합의완료" 클릭. 양측 모두 합의하면 즉시 환불됨. */
export async function agreeMarketReturnDispute(orderId) {
  return callMarketFunction('agreeMarketReturnDispute', { orderId }, 'asia-northeast3');
}

export async function getMarketOrderForItem(itemId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const userId = await getMySupabaseUserId();
    if (!userId) return null;
    const { data, error } = await supabase
      .from('market_orders')
      .select('*')
      .eq('item_id', itemId)
      .eq('buyer_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  });
}

/** 조회수 증가 — RLS를 우회하는 SECURITY DEFINER RPC. 실패해도 상세 화면 표시에 영향 없어야 하므로
 *  호출부에서 결과를 기다리지 않고 흘려보내는 형태로 쓴다(fire-and-forget). */
export async function incrementMarketItemView(itemId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('increment_market_item_view', { p_item_id: itemId });
    if (error) throw error;
  });
}

/** 관심상품(하트) 클릭 수 — market_favorites의 RLS 정책(market_favorites_own)이 본인 행만
 * 조회 가능하도록 되어 있어(찜 개인정보 보호 목적), 테이블을 직접 SELECT하면 "전체 사용자
 * 합산"이 아니라 "본인이 찜했는지(0/1)"만 세어지는 버그가 있었다(2026-09 실사례). RLS를
 * 우회해 집계만 반환하는 SECURITY DEFINER RPC(get_market_favorite_counts)를 대신 쓴다. */
export async function getMarketFavoriteCount(itemId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_market_favorite_counts', { p_item_ids: [itemId] });
    if (error) throw error;
    const row = (data || [])[0];
    return row ? Number(row.favorite_count) || 0 : 0;
  });
}

/** 목록 화면용 — 여러 상품의 관심수를 한 번의 쿼리로 배치 조회(N+1 방지). get_market_favorite_counts
 * RPC가 이미 item_id별로 GROUP BY해서 돌려주므로 클라이언트는 결과를 맵으로 옮기기만 하면 된다
 * (개수가 0인 상품은 RPC 결과에 행 자체가 없음 — 아래에서 || 0으로 처리). */
export async function getMarketFavoriteCountsForItems(itemIds) {
  return withMarketAuthRetry(async () => {
    const ids = Array.from(new Set(itemIds || [])).filter(Boolean);
    if (!ids.length) return {};
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_market_favorite_counts', { p_item_ids: ids });
    if (error) throw error;
    const counts = {};
    (data || []).forEach((row) => {
      counts[row.item_id] = Number(row.favorite_count) || 0;
    });
    return counts;
  });
}

/** 목록 화면용 — 여러 판매자의 만족도 평균을 한 번의 쿼리로 배치 조회(N+1 방지). */
export async function getSellerRatingAggregatesForSellers(sellerIds) {
  return withMarketAuthRetry(async () => {
    const ids = Array.from(new Set(sellerIds || [])).filter(Boolean);
    if (!ids.length) return {};
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_seller_ratings')
      .select('seller_id, score')
      .in('seller_id', ids)
      .gte('score', 2);
    if (error) throw error;
    const bySeller = {};
    (data || []).forEach((row) => {
      const cur = bySeller[row.seller_id] || { sum: 0, count: 0 };
      cur.sum += Number(row.score) || 0;
      cur.count += 1;
      bySeller[row.seller_id] = cur;
    });
    const result = {};
    Object.keys(bySeller).forEach((sellerId) => {
      const { sum, count } = bySeller[sellerId];
      result[sellerId] = { avg: count > 0 ? sum / count : 0, count };
    });
    return result;
  });
}

/** 판매자 공개 프로필(v_user_public_profile) — RLS상 users 테이블은 본인 것만 보이므로 반드시
 *  이 공개 뷰를 통해서만 다른 사용자(판매자)의 이름·프로필 사진을 읽을 수 있다. */
/** v_user_public_profile.display_name은 비공개(is_private) 사용자를 '비공개' 문자열로
 * 마스킹해서 내려준다(랭킹보드 등 공통 정책). 중고랜드는 실거래 상대를 식별해야 하므로,
 * 정당한 거래 관계에 한해 실명을 조회하는 get_market_display_name으로 덮어쓴다. */
export async function getSellerPublicProfile(sellerId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('v_user_public_profile')
      .select('id, display_name, profile_image_url, is_private')
      .eq('id', sellerId)
      .maybeSingle();
    if (error) throw error;
    if (data && data.is_private) {
      const { data: realName } = await supabase.rpc('get_market_display_name', { p_user_id: sellerId });
      if (realName) data.display_name = realName;
    }
    return data;
  });
}

/** 판매자 연락처(전화번호) — 실제 상품을 등록한 판매자에 한해 서버 함수(get_market_seller_contact)로만 노출 */
export async function getSellerPhone(sellerId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_market_seller_contact', { p_seller_id: sellerId });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return row && row.phone ? row.phone : '';
  });
}

/** 구매자 연락처(전화번호) — 입금 확인(PAID) 이후 그 주문의 판매자에 한해서만 노출 */
export async function getBuyerPhone(buyerId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_market_buyer_contact', { p_buyer_id: buyerId });
    if (error) throw error;
    return data || '';
  });
}

/** 판매자 상세화면 "거래내역" — 해당 상품의 전체 주문(RLS가 알아서 범위를 좁혀준다:
 * 판매자는 전체, 구매자는 본인 주문만) */
export async function getMarketOrdersForItem(itemId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_orders')
      .select('*')
      .eq('item_id', itemId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** 가격 네고 제안 — 재제안 시 서버에서 upsert(status는 항상 PENDING으로 리셋) */
export async function submitMarketNegoRequest(itemId, price) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('submit_market_nego_request', { p_item_id: itemId, p_price: price });
    if (error) throw error;
  });
}

/** 가격 조정 요청 알림톡(UK_6794, 판매자 수신) — submitMarketNegoRequest 성공 이후 별도 호출.
 * Supabase RPC가 아니라 Firebase Cloud Function(Firebase ID 토큰 인증)을 쓴다 — 알리고 발송에
 * VPC egress(고정 IP)가 필요해 Cloud Functions 쪽에서만 처리 가능하기 때문. */
export async function notifyMarketNegoRequest(itemId, requestedPrice) {
  return callMarketFunction('notifyMarketNegoRequest', { itemId, requestedPrice }, 'asia-northeast3');
}

/** 직거래 요청 접수 알림톡(UK_6794, 판매자 수신) — requestMarketDirectDeal 성공 이후 별도 호출. */
export async function notifyMarketDirectDealRequest(itemId) {
  return callMarketFunction('notifyMarketDirectDealRequest', { itemId }, 'asia-northeast3');
}

/** 가격 조정 수락/거절 알림톡(UK_6794, 판매자 수신) — decideMarketNegoRequest 성공 이후 별도 호출.
 * 호출자(판매자) 본인만 허용 — 서버가 requestId로 최종 상태를 재조회해 문구를 결정한다. */
export async function notifyMarketNegoDecision(itemId, requestId) {
  return callMarketFunction('notifyMarketNegoDecision', { itemId, requestId }, 'asia-northeast3');
}

/** 판매자의 수락/거절 결정 — 본인 상품에 들어온 PENDING 제안만 가능(서버에서 검증) */
export async function decideMarketNegoRequest(requestId, accept) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('decide_market_nego_request', { p_request_id: requestId, p_accept: accept });
    if (error) throw error;
  });
}

/** 수락된 가격 조정을 구매자·판매자 누구든 취소 — 변심 등으로 더 이상 그 가격으로 거래하지
 * 않기로 한 경우. 이미 그 가격으로 진행 중인 실제 주문이 있으면 서버(RPC)에서 거부한다
 * (그 경우엔 주문 자체를 취소해야 함 — cancelMarketOrder). */
export async function cancelMarketNegoRequest(requestId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('cancel_market_nego_request', { p_request_id: requestId });
    if (error) throw error;
  });
}

/** 상품에 대한 네고 제안 목록 — RLS가 알아서 범위를 좁혀준다(판매자: 전체, 구매자: 본인 제안만) */
export async function getMarketNegoRequestsForItem(itemId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_nego_requests')
      .select('*')
      .eq('item_id', itemId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** 판매자 만족도 평균 — 제휴사와 동일하게 2점 이상만 집계에 포함(1점·미평가 제외) */
export async function getSellerRatingAggregate(sellerId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_seller_ratings')
      .select('score')
      .eq('seller_id', sellerId)
      .gte('score', 2);
    if (error) throw error;
    const rows = data || [];
    const count = rows.length;
    const sum = rows.reduce((acc, r) => acc + (Number(r.score) || 0), 0);
    return { avg: count > 0 ? sum / count : 0, count };
  });
}

export async function getMyRatingForOrder(orderId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_seller_ratings')
      .select('score')
      .eq('order_id', orderId)
      .maybeSingle();
    if (error) throw error;
    return data ? Number(data.score) || 0 : 0;
  });
}

/** 구매확정된 주문 1건당 판매자 평가 등록/수정 — 같은 별 재클릭 시 clearSellerRating으로 초기화 */
export async function submitSellerRating(orderId, sellerId, score) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const buyerId = await getMySupabaseUserId();
    if (!buyerId) throw new Error('로그인이 필요합니다.');
    const { error } = await supabase
      .from('market_seller_ratings')
      .upsert(
        { order_id: orderId, seller_id: sellerId, buyer_id: buyerId, score, updated_at: new Date().toISOString() },
        { onConflict: 'order_id' }
      );
    if (error) throw error;
  });
}

export async function clearSellerRating(orderId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.from('market_seller_ratings').delete().eq('order_id', orderId);
    if (error) throw error;
  });
}

/** 이미지 검색 — 브라우저에서 계산한 CLIP 임베딩으로 유사 상품을 찾는다. 임베딩 계산은
 * 클라이언트(WASM/WebGPU)에서 직접 하고, 계산된 벡터로 Postgres RPC를 바로 호출하므로
 * 서버 왕복이 없다(marketScreen.js의 computeMarketImageEmbeddingFromBlob 참고). */
export async function matchMarketItemsByImage(embedding, opts) {
  opts = opts || {};
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('match_products_by_image', {
      p_embedding: embedding,
      p_match_threshold: opts.threshold != null ? opts.threshold : 0.68,
      p_match_count: opts.limit != null ? opts.limit : 20,
      p_filter_category: opts.category || null,
    });
    if (error) throw error;
    return data || [];
  });
}

/** 상품 등록/수정 후 첫 이미지로 서버(Cloud Function)에서 CLIP 임베딩을 계산해 저장(색인)한다.
 * 검색 정확도에만 영향을 주는 부가 작업이라, 호출부에서는 best-effort로(실패해도 등록/수정
 * 자체는 막지 않도록) 사용해야 한다. */
export async function indexMarketItemImage(itemId) {
  return callMarketFunction('indexMarketItemEmbedding', { itemId }, 'asia-northeast3');
}

/** 마이페이지 "정산" 탭(관리자 전용) — 안전거래로 입금 확인된 주문의 정산 내역을 조회한다.
 * market_orders를 새 테이블 없이 그대로 조회하되, 구매자·판매자 이름은 관리자 우회가 있는
 * RPC(get_market_settlements_for_admin)를 통해서만 가져올 수 있다. */
/** 신고 접수 — 사기 피해 의심/가품·허위매물/기타(30자 이내). 동일 신고자가 동일 대상을
 * 이미 신고(ACTIVE)한 상태면 서버(RPC)가 ALREADY_REPORTED로 거부한다. 신고자 기준 distinct
 * 3건 이상 누적되면 서버가 대상 계정을 자동 차단(market_blocked)한다. */
export async function submitMarketReport(targetUserId, itemId, reason, detail) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('submit_market_report', {
      p_target_user_id: targetUserId,
      p_item_id: itemId || null,
      p_reason: reason,
      p_detail: detail || null,
    });
    if (error) throw error;
  });
}

/** 본인이 접수한 신고 철회 — 철회 후 대상의 활성 신고 수가 3건 미만이 되면 서버가 자동으로
 * 차단을 해제한다(관리자의 강제 해제와는 별개 경로). */
export async function withdrawMarketReport(reportId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('withdraw_market_report', { p_report_id: reportId });
    if (error) throw error;
  });
}

/** 관리자 전용 — 신고 수와 무관하게 대상 계정의 차단을 즉시 강제 해제(fn_is_admin() 서버 검증). */
export async function releaseMarketUserPenalty(targetUserId) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('release_market_user_penalty', { p_target_user_id: targetUserId });
    if (error) throw error;
  });
}

/** 목록 카드에 "사기 피해 접수" 배지를 표시하기 위한 차단된 판매자 id 집합 — 다른 사용자
 * 필드 노출 없이 market_blocked=true인 user_id만 공개하는 뷰(market_blocked_sellers)를 쓴다. */
export async function getBlockedSellerIds() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.from('market_blocked_sellers').select('user_id');
    if (error) throw error;
    return new Set((data || []).map((r) => r.user_id));
  });
}

/** 마이페이지 "신고" 탭(일반 사용자) — 본인이 신고자인 건만 RLS로 조회된다. */
export async function getMyMarketReports() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_reports')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

/** 마이페이지 "신고" 탭(관리자) — 활성 신고 전체(RLS가 관리자에게 전체 조회를 허용). */
export async function getAllActiveMarketReportsForAdmin() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase
      .from('market_reports')
      .select('*')
      .eq('status', 'ACTIVE')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  });
}

export async function getMarketSettlementsForAdmin() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('get_market_settlements_for_admin');
    if (error) throw error;
    return data || [];
  });
}

/** 관리자가 판매자 계좌로 실제 이체를 완료한 뒤 정산일(settlement_transferred_at)을 기록한다.
 * us-central1에 배포되어 있어(다른 market 함수들과 달리 지역을 지정하지 않고 배포됨) 지역
 * 인자를 생략한다(callMarketFunction의 기본값과 일치). */
export async function adminMarkMarketOrderSettled(orderId, settlementDate) {
  return callMarketFunction('adminMarkMarketOrderSettled', { orderId, settlementDate: settlementDate || undefined });
}

/** 관리자 "환경" 탭 — Delivery Tracker(배송조회) 키 상태. 키 원문은 반환하지 않는다(fn_is_admin() 서버 검증). */
export async function getDeliveryTrackerStatus() {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { data, error } = await supabase.rpc('fn_admin_get_delivery_tracker_status');
    if (error) throw error;
    return (data && data[0]) || null;
  });
}

/** 저장 전 브라우저에서 실제 API로 키를 검증한다(Delivery Tracker는 CORS 허용).
 * 성공 시 true, 인증 실패 시 사유를 담은 Error를 던진다. */
export async function verifyDeliveryTrackerCredentials(clientId, clientSecret) {
  const res = await fetch('https://apis.tracker.delivery/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'TRACKQL-API-KEY ' + String(clientId).trim() + ':' + String(clientSecret).trim(),
    },
    body: JSON.stringify({ query: '{ carriers(first: 1) { edges { node { id } } } }' }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || (json && json.errors && json.errors.length) || !(json && json.data && json.data.carriers)) {
    const e = json && json.errors && json.errors[0];
    const code = (e && e.extensions && e.extensions.code) || ('HTTP ' + res.status);
    throw new Error('키 검증 실패(' + code + ')' + (e && e.message ? ': ' + e.message : ''));
  }
  return true;
}

/** 관리자 — 검증된 새 키를 Vault에 저장(등록일 갱신 → 21일 만료 카운트 재시작). */
export async function setDeliveryTrackerCredentials(clientId, clientSecret) {
  return withMarketAuthRetry(async () => {
    const supabase = await ensureMarketSupabaseSession();
    const { error } = await supabase.rpc('fn_admin_set_delivery_tracker_credentials', {
      p_client_id: String(clientId).trim(),
      p_client_secret: String(clientSecret).trim(),
    });
    if (error) throw error;
  });
}

if (typeof window !== 'undefined') {
  window.marketService = {
    ensureMarketSupabaseSession,
    resizeAndCompressImage,
    hashImageBlob,
    findDuplicateImageItem,
    processAndUploadMarketImage,
    listMarketItems,
    getMarketItem,
    createMarketItem,
    updateMarketItem,
    deleteMarketItem,
    setMarketItemHidden,
    bumpMarketItem,
    toggleMarketFavorite,
    getMyFavoriteItemIds,
    getMySupabaseUserId,
    getMyMarketItems,
    getPublicMarketItemsBySeller,
    getMyMarketOrders,
    getSellerActiveOrderItemIds,
    getMyActiveDealItemIds,
    requestMarketPurchase,
    requestMarketDirectDeal,
    setMarketOrderTracking,
    confirmMarketPurchase,
    cancelMarketOrder,
    requestMarketOrderRefund,
    requestMarketReturn,
    setMarketReturnAddress,
    setMarketReturnTracking,
    completeMarketReturn,
    disputeMarketReturn,
    agreeMarketReturnDispute,
    getMarketOrderForItem,
    getMarketOrdersForItem,
    incrementMarketItemView,
    getMarketFavoriteCount,
    getMarketFavoriteCountsForItems,
    getSellerRatingAggregatesForSellers,
    getSellerPublicProfile,
    getSellerPhone,
    getBuyerPhone,
    submitMarketNegoRequest,
    notifyMarketNegoRequest,
    notifyMarketDirectDealRequest,
    notifyMarketNegoDecision,
    decideMarketNegoRequest,
    cancelMarketNegoRequest,
    getMarketNegoRequestsForItem,
    getSellerRatingAggregate,
    getMyRatingForOrder,
    submitSellerRating,
    clearSellerRating,
    matchMarketItemsByImage,
    indexMarketItemImage,
    submitMarketReport,
    withdrawMarketReport,
    releaseMarketUserPenalty,
    getBlockedSellerIds,
    getMyMarketReports,
    getAllActiveMarketReportsForAdmin,
    getMarketSettlementsForAdmin,
    adminMarkMarketOrderSettled,
    getDeliveryTrackerStatus,
    verifyDeliveryTrackerCredentials,
    setDeliveryTrackerCredentials,
  };
}
