// 사이트별 상품 목록 해석(Claude 없이). 사이트가 바뀌면 여기만 고치면 됨.
export type Deal = { title: string; brand: string; sport: string; category: string; price: number; orig_price: number; discount_pct: number; image_url: string; url: string };
type Src = { sport: string };

const ENT: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&middot;": "·" };
const dec = (s: string) => s.replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|quot|lt|gt|nbsp|middot);/gi, (m, h, d) => h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(+d) : ENT[m.toLowerCase()] || m);
const strip = (s: string) => dec(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const num = (s: string | undefined) => Number(String(s || "").replace(/[^\d]/g, "")) || 0;
const abs = (h: string | undefined, base: string) => { try { return h ? new URL(dec(h), base).href : ""; } catch { return ""; } };
const m1 = (s: string, re: RegExp) => re.exec(s)?.[1];
// 정규식이 시작하는 곳마다 잘라 카드 조각으로 만듦
function chunks(html: string, re: RegExp): string[] {
  const idx = [...html.matchAll(re)].map((m) => m.index!);
  return idx.map((s, i) => html.slice(s, idx[i + 1] ?? Math.min(html.length, s + 20000)));
}
// 품목 분류: 위에서부터 먼저 맞는 것이 이긴다(예: '클릿 슈즈'는 부품이 아니라 신발). 이름·브랜드·사이트 분류 힌트를 합쳐 검사
const CAT_RE: [string, RegExp][] = [
  ["bike", /^(?!.*(헬멧|신발|슈즈|캐리어|완차 ?분리|분리)).*(로드 ?자전거|드림바이크|\btcr\b.*(어드밴스|프로)|완성차)/i],
  ["apparel", /슈즈 ?커버|오버슈즈|shoe ?cover|toe ?cover/i],
  ["tools", /co2|canister|펌프|\bpump\b|공구|멀티툴|multi.?tool|렌치|wrench|타이어 ?레버|tire ?lever|lube|루브|체인 ?오일|세차|클리너|cleaner|degreaser|실란트|sealant|패치 ?키트|토크|torque|워크스탠드|work ?stand|정비|왁스|\bwax\b/i],
  ["electronics", /파워 ?미터|power ?meter|속도계|\bgps\b|computer|컴퓨터|가민|garmin|wahoo|karoo|트레이너|trainer|스마트 ?롤러|센서|\bsensor|케이던스|cadence|심박|heart ?rate|스마트 ?워치|smart ?watch|레이더|radar|헤드 ?유닛|kickr|네오스|\bneos\b/i],
  ["helmet", /헬멧|helmet|\bmips\b|에어브레이커|airbreaker|게임 ?체인저|game ?changer|신테시|synthe\b|와사비|wasabi|카스크|\bkask\b|evade|prevail|propero|chamonix|ambush|gambit|valegro|protone|mojito/i],
  ["eyewear", /선글라스|고글|오버글래스|goggle|sunglass|eyewear|\blens\b|mirror|\bmr\b|스펙트로|spectro|cosmo|alibi|norvik|valnor|norg\b|snowcraft|demos|데모스|안경/i],
  ["apparel", /져지|저지|jersey|자켓|재킷|jacket|vest|조끼|\b빕|bib\b|타이즈|tights?\b|팬츠|pants|바지|반바지|\bshorts?\b|빕숏|티셔츠|\btee\b|t-?shirt|shirt|후디|hoodie|zip-?up|양말|삭스|socks?\b|장갑|글러브|gloves?\b|워머|warmer|넥 ?게이터|gaiter|\bneck\b|bandana|bandit|밴디트|mullet|멀렛|\bcap\b|캡모자|모자|비니|beanie|버프|\bbuff\b|슬리브|sleeve|메리노|merino|레이어|base ?layer|스킨슈트|skinsuit|레인|rain ?(jacket|cape)|윈드|wind(stopper|breaker)|바라클라바|balaclava|토시|플리스|fleece|파카|패딩|의류|상의|하의|이너웨어|\bhat\b|쇼츠|스누드|snood|베스트|wedges?|insole|인솔/i],
  ["accessory", /(?<![가-힣])라이트(?!웨이트)|lights?\b|headlight|taillight|램프|\bbell\b|벨\b|보틀|bottle|케이지|\bcage\b|\bbag\b|백팩|가방|파우치|pouch|drybag|dry ?bag|새들 ?백|프레임 ?백|\block\b|자물쇠|거치대|\bmount\b|마운트|펜더|fender|mudguard|\brack\b|캐리어|키링|스티커|물통|바구니|basket|카메라|camera|케이스|\bcase\b|액세서리|accessor|악세|거울|\bmirror\b(?!.*lens)/i],
  ["shoes", /슈즈|\bshoes?\b|신발|러닝화|트레일화|infinito|인피니토|stabilita|vento (proxy|ferox|omnia|powerstrap)|\b(road|mtb|gravel) ?shoe/i],
  ["wheels", /휠|wheel|타이어|\btires?\b|tyre|이너 ?튜브|inner ?tube|튜브리스|tubeless|\brim\b|림\b|허브|\bhubs?\b|스포크|pirelli|피렐리|p ?zero|cinturato|schwalbe|700c|650b|2bliss|tailwind|butcher|\bgrid\b|renegade|\bturbo (cotton|rapid)/i],
  ["parts", /페달|pedal|클릿|cleat|안장|saddle|argo|antares|aliante|시트 ?포스트|seat ?post|\bpost\b|핸들 ?바|handle ?bars?|\bstem\b|스템|바 ?테이프|bar ?tape|\btape\b|그립|\bgrips?\b|체인|\bchain|스프라켓|sprocket|카세트|cassette|크랭크|crank|변속|derailleur|디레일러|드레일러|브레이크|brake|패드|\bpads?\b|로터|rotor|비비\b|bottom ?bracket|\bbb\d*-|헤드셋|headset|포크|\bfork\b|서스펜션|suspension|드롭퍼|dropper|시프터|shifter|케이블|cable|체인링|chainring|그룹셋|groupset|베어링|bearing|프레스핏|press ?fit|스큐어|skewer|액슬|\baxle|킥스탠드|kickstand|스프링|spring|부싱|bushing|핸들|\bcleats?\b|샤프트|shaft/i],
  ["bike", /프레임|frame ?set|frameset|완성차|자전거|바이크|\bbikes?\b|e-?mtb|\bmtb\b|ebike|e-bike|미니벨로|브롬톤|터보|\bturbo\b|levo|creo|vado|tarmac|타막|roubaix|루베|aethos|에이토스|allez|diverge|crux|\bepic\b|에픽|stumpjumper|chisel|rockhopper|sirrus|venge|riprock|kenevo|addict|\bfoil\b|contessa|aspero|solace|ransom|speedster|\bspark\b|\bspk\b|genius|\bscale\b|soloist|\br5\b|\bp5\b|\bs5\b|\bmy2\d\b|ultimate|endurace|aeroad|grail|grizl|neuron|spectral|strive|speedmax|inflite|exceed|tcr|propel|defy|contend|revolt|trance|reign|anthem|talon|\bxtc\b|fathom|gravel|그래블|로드|\bwild\b/i],
];
const BRAND_DEFAULT: [RegExp, string][] = [[/scott|스캇|canyon|캐니언|orbea|오베아|cervelo|써벨로|giant|자이언트/i, "bike"], [/rapha|라파|sportful|스포츠풀|castelli/i, "apparel"], [/fizik|피직/i, "shoes"], [/pirelli|피렐리/i, "wheels"], [/muc-?off|먹오프/i, "tools"]];
const cat = (name: string, dflt = "other", brand = "", hint = "") => {
  const t = name + " " + hint;
  return CAT_RE.find(([, re]) => re.test(t))?.[0] || BRAND_DEFAULT.find(([re]) => re.test(brand + " " + name))?.[1] || dflt;
};

function make(src: Src, base: string, title: string, price: number, orig: number, image: string, url: string, brand = "", dflt = "other", hint = ""): Deal | null {
  title = title.trim();
  if (!title || !(price > 0) || !(orig > price) || !url) return null;
  return { title, brand, sport: src.sport === "run" ? "run" : "cycle", category: cat(title, dflt, brand, hint), price, orig_price: orig,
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
    abs(m1(c, /cs-card__link"[^>]*href="([^"]+)"/), base), strip(m1(c, /cs-card__brand">([^<]*)/) || ""), "other", strip(m1(c, /cs-card__category">([^<]*)/) || "")));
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
