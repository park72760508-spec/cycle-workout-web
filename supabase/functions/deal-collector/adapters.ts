// 사이트별 상품 목록 해석(Claude 없이). 사이트가 바뀌면 여기만 고치면 됨.
export type Deal = { title: string; brand: string; sport: string; category: string; price: number; orig_price: number; discount_pct: number; image_url: string; url: string };
type Src = { sport: string };

const ENT: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&middot;": "·" };
const dec = (s: string) => s.replace(/&(amp|quot|#39|lt|gt|nbsp|middot);/g, (m) => ENT[m] || m);
const strip = (s: string) => dec(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const num = (s: string | undefined) => Number(String(s || "").replace(/[^\d]/g, "")) || 0;
const abs = (h: string | undefined, base: string) => { try { return h ? new URL(dec(h), base).href : ""; } catch { return ""; } };
const m1 = (s: string, re: RegExp) => re.exec(s)?.[1];
// 정규식이 시작하는 곳마다 잘라 카드 조각으로 만듦
function chunks(html: string, re: RegExp): string[] {
  const idx = [...html.matchAll(re)].map((m) => m.index!);
  return idx.map((s, i) => html.slice(s, idx[i + 1] ?? Math.min(html.length, s + 20000)));
}
const CAT_RE: [string, RegExp][] = [["helmet", /헬멧|helmet/i], ["eyewear", /선글라스|고글|오버글래스|eyewear|glasses|sunglasses/i], ["shoes", /슈즈|신발|shoe/i],
  ["wheels", /휠|타이어|wheel|tire/i], ["apparel", /져지|저지|자켓|재킷|바지|빕|양말|장갑|apparel|jersey|jacket|bib|shirt|vest|조끼/i],
  ["bike", /자전거|바이크|완성차|프레임|bike|frameset/i], ["electronics", /파워미터|컴퓨터|라이트|가민|garmin|power ?meter|computer/i]];
const cat = (name: string, dflt = "other") => CAT_RE.find(([, re]) => re.test(name))?.[0] || dflt;

function make(src: Src, base: string, title: string, price: number, orig: number, image: string, url: string, brand = "", dflt = "other"): Deal | null {
  title = title.trim();
  if (!title || !(price > 0) || !(orig > price) || !url) return null;
  return { title, brand, sport: src.sport === "run" ? "run" : "cycle", category: cat(title, dflt), price, orig_price: orig,
    discount_pct: Math.round((orig - price) * 100 / orig), image_url: abs(image, base), url };
}

// 카페24 쇼핑몰(아프로바이크·마이바이크·NSR 등): <li id="anchorBoxId_N"> 안에 소비자가(취소선)와 판매가
function cafe24(html: string, base: string, src: Src) {
  const out: (Deal | null)[] = [];
  for (const c of chunks(html, /<li[^>]+id="anchorBoxId_\d+"/g)) {
    const price = num(m1(c, /ec-data-price="(\d+)"/)) || num(m1(c, /판매가[\s\S]*?([\d,]{3,})\s*원/));
    const orig = num(m1(c, /ec-data-custom="(\d+)"/)) || num(m1(c, /소비자가[\s\S]*?([\d,]{3,})\s*원/));
    const a = /class="name"[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(c);
    const img = m1(c, /<img[^>]+src="([^"]+)"[^>]*(?:id="eListPrdImage|class="thumb)/) || m1(c, /<img[^>]+src="([^"]+)"/);
    if (!a) continue;
    out.push(make(src, base, strip(a[2]).replace(/^상품명\s*:\s*/, ""), price, orig, img || "", abs(a[1], base)));
  }
  return out;
}

function rapha(html: string, base: string, src: Src) {
  return chunks(html, /data-track="product-card"/g).map((c) => {
    const m = /<a[^>]+href="(\/kr\/ko\/product\/[^"]+)"[^>]*><h2[^>]*>([\s\S]*?)<\/h2><\/a><span[^>]*><span>(₩[\d,]+)<\/span>(?:<span[^>]*>(₩[\d,]+)<\/span>)?/.exec(c);
    return m ? make(src, base, strip(m[2]), num(m[3]), num(m[4]), m1(c, /<img[^>]+src="([^"]+)"/) || "", abs(m[1], base), "Rapha", "apparel") : null;
  });
}

function canyon(html: string, base: string, src: Src) {
  return chunks(html, /<li class="productGrid__listItem/g).map((c) => make(src, base,
    dec(m1(c, /&quot;productName&quot;:&quot;(.*?)&quot;/) || ""), num(m1(c, /productTile__priceSale">\s*₩\s*([\d,]+)/)), num(m1(c, /productTile__priceOriginal">\s*₩\s*([\d,]+)/)),
    m1(c, /&quot;xs&quot;:&quot;(https[^&]+)&quot;/) || "", abs(m1(c, /href="((?:https:\/\/www\.canyon\.com)?\/ko-kr\/[^"]+\.html[^"]*)"/), base), "Canyon", "bike"));
}

function specialized(html: string, base: string, src: Src) {
  return chunks(html, /<article[^>]+data-component="product-tile"/g).map((c) => {
    const a = /<a[^>]+title="([^"]*)"[^>]*href="([^"]+)"/.exec(c);
    const p = [...(m1(c, /pricingWrapper">([\s\S]*?)<\/div><\/div>/) || "").matchAll(/₩\s?([\d,]+)/g)].map((x) => num(x[1]));
    return a ? make(src, base, dec(a[1]), p[0], p[1], m1(c, /<img[^>]+src="([^"]+)"/) || "", abs(a[2], base), "Specialized") : null;
  });
}

function scott(html: string, base: string, src: Src) {
  return chunks(html, /<div class="item-c">/g).map((c) => {
    const m = /([\d,]+)원(?:&nbsp;|\s)*<em[^>]*>\(([\d.]+)%\)<\/em>\s*<br>\s*<em class="line-through">([\d,]+)원/.exec(c);
    return m ? make(src, base, dec(m1(c, /item_title">([^<]*)/) || ""), num(m[1]), num(m[3]), m1(c, /<img[^>]+src="([^"]+)"/) || "", abs(m1(c, /href="([^"]+)"/), base), "SCOTT") : null;
  });
}

function cephas(html: string, base: string, src: Src) {
  return chunks(html, /<article class="cs-card"/g).map((c) => make(src, base, dec(m1(c, /data-name="([^"]*)"/) || ""),
    num(m1(c, /cs-price__now">([\d,]+)/)), num(m1(c, /cs-price__was">([\d,]+)/)), m1(c, /cs-card__img"[^>]*src="([^"]+)"/) || "",
    abs(m1(c, /cs-card__link"[^>]*href="([^"]+)"/), base), strip(m1(c, /cs-card__brand">([^<]*)/) || "")));
}

// null = 이 사이트용 규칙이 없음(관리자에게 알림), [] = 규칙은 있으나 할인 상품 없음
export function parseDeals(html: string, pageUrl: string, src: Src): Deal[] | null {
  const host = new URL(pageUrl).hostname.replace(/^www\./, "");
  let r: (Deal | null)[] | null = null;
  if (html.includes("anchorBoxId_")) r = cafe24(html, pageUrl, src);
  else if (host.endsWith("rapha.cc")) r = rapha(html, pageUrl, src);
  else if (host.endsWith("canyon.com")) r = canyon(html, pageUrl, src);
  else if (host.endsWith("specialized.com")) r = specialized(html, pageUrl, src);
  else if (host.endsWith("scott-korea.com")) r = scott(html, pageUrl, src);
  else if (host.endsWith("cephas.kr")) r = cephas(html, pageUrl, src);
  else if (host.endsWith("40192.co.kr")) r = []; // 목록에 정가(할인) 표시가 없는 사이트
  return r && (r.filter(Boolean) as Deal[]);
}
