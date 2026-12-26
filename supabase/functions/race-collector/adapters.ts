// 사이트별 대회 일정 해석(Claude 없이). 사이트 구조가 바뀌면 여기만 고치면 됨.
export type Race = { title: string; sport: string; race_date: string; region: string; reg_open: string; reg_close: string; url: string };
type Src = { sport: string };
export type Parsed = { items: Race[]; follow: string[] };

const ENT: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&middot;": "·", "&ldquo;": "“", "&rdquo;": "”" };
const dec = (s: string) => s.replace(/&(amp|quot|#39|lt|gt|nbsp|middot|ldquo|rdquo);/g, (m) => ENT[m] || m);
const strip = (s: string) => dec(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const abs = (h: string | undefined, base: string) => { try { return h ? new URL(dec(h), base).href : ""; } catch { return ""; } };
const p2 = (n: number | string) => String(n).padStart(2, "0");
const ymd = (y: number | string, m: number | string, d: number | string) => `${y}-${p2(m)}-${p2(d)}`;
const cells = (row: string) => [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1]);
const rows = (html: string) => [...html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((m) => m[0]);
const sportOf = (src: Src, t: string) => src.sport === "cycle" || src.sport === "run" ? src.sport : /사이클|자전거|그란폰도|라이딩|MTB/i.test(t) ? "cycle" : "run";

// 러닝위키: 표 행 = 날짜 | 대회명(링크)+코스 | 지역 | 접수(data-start/data-deadline). 연도는 주소(/entry/2026-...)에서
function runningwiki(html: string, base: string, src: Src): Parsed {
  const year = /\/entry\/(20\d\d)-/.exec(base)?.[1] || /(20\d\d)\s*(?:년)?\s*마라톤/.exec(html)?.[1];
  const items: Race[] = [];
  if (year) for (const r of rows(html)) {
    const c = cells(r);
    const d = /(\d{1,2})월\s*(\d{1,2})일/.exec(strip(c[0] || ""));
    const a = /<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(c[1] || "");
    if (!d || !a) continue;
    const st = /data-start="([\d-]*)"[^>]*data-deadline="([\d-]*)"/.exec(c[3] || "");
    items.push({ title: strip(a[2]), sport: "run", race_date: ymd(year, d[1], d[2]), region: strip(c[2] || ""), reg_open: st?.[1] || "", reg_close: st?.[2] || "", url: abs(a[1], base) });
  }
  // 허브 글이면 올해 이후 연도의 전체 일정 글을 따라감
  const nowY = new Date(Date.now() + 9 * 3600e3).getUTCFullYear();
  const follow = [...new Set([...html.matchAll(/href="(https:\/\/runningwikii?\.com\/entry\/(20\d\d)-marathon-running-schedule\/?)"/g)].filter((m) => +m[2] >= nowY).map((m) => m[1]))].filter((u) => u !== base);
  return { items, follow };
}

// jab-guyver: 표 헤더에 '2026 일정'이 있는 표만. 대회 | 권역 | 날짜 | 비고 | 상태(확정/미정/미개최…)
function jabGuyver(html: string, base: string, src: Src): Parsed {
  const items: Race[] = [];
  for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
    const rs = rows(t);
    const head = rs[0] ? cells(rs[0]).map(strip) : [];
    const di = head.findIndex((h) => /20\d\d\s*일정/.test(h));
    if (di < 0) continue;
    const year = /(20\d\d)/.exec(head[di])![1];
    for (const r of rs.slice(1)) {
      const c = cells(r).map(strip);
      const d = /(\d{1,2})월\s*(\d{1,2})/.exec(c[di] || "");
      if (!d || !c[0] || /미개최|취소|폐지/.test(c.join(" "))) continue;
      items.push({ title: c[0], sport: sportOf(src, c[0]), race_date: ymd(year, d[1], d[2]), region: c[1] || "", reg_open: "", reg_close: "", url: base });
    }
  }
  return { items, follow: [] };
}

// 더바이크: <h4 class="entry-titles">대회명 …</h4> 뒤에 '일시: YYYY-MM-DD', '장소:', '접수시작: YYYY. M. D'
function thebike(html: string, base: string, src: Src): Parsed {
  const items: Race[] = [];
  const idx = [...html.matchAll(/<h4 class="entry-titles">/g)].map((m) => m.index!);
  idx.forEach((s, i) => {
    const c = html.slice(s, idx[i + 1] ?? s + 6000);
    const title = strip((/<h4[^>]*>([\s\S]*?)<span/.exec(c)?.[1]) || "");
    const d = /일시:\s*(\d{4})-(\d{2})-(\d{2})/.exec(c);
    if (!title || !d) return;
    const open = /접수시작:\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/.exec(strip(c));
    const place = /장소:\s*([^<]*)/.exec(c)?.[1]?.trim() || "";
    items.push({ title, sport: sportOf(src, title), race_date: `${d[1]}-${d[2]}-${d[3]}`, region: place.split(/\s+/).slice(0, 2).join(" "),
      reg_open: open ? ymd(open[1], open[2], open[3]) : "", reg_close: "", url: abs(/href="(view\?r_idx=\d+)"/.exec(c)?.[1], base) || base });
  });
  return { items, follow: [] };
}

// MCT(마스터즈 사이클): <h2 class="tourTitle">대회명</h2> 아래 '기간 | 2026.05.16~16', '장소 |', '접수 | 2026.04.14~16'
function mct(html: string, base: string, src: Src): Parsed {
  const items: Race[] = [];
  const idx = [...html.matchAll(/<h2 class="tourTitle/g)].map((m) => m.index!);
  idx.forEach((s, i) => {
    const c = html.slice(s, idx[i + 1] ?? s + 3000);
    const title = strip(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(c)?.[1] || "");
    const d = /기간\s*\|<\/strong>\s*(\d{4})\.(\d{2})\.(\d{2})/.exec(c);
    if (!title || !d) return;
    const reg = /접수\s*\|<\/strong>\s*(\d{4})\.(\d{2})\.(\d{2})(?:~(\d{2})(?:\.(\d{2}))?)?/.exec(c);
    const place = strip(/장소\s*\|<\/strong>([^<]*)/.exec(c)?.[1] || "");
    items.push({ title, sport: "cycle", race_date: `${d[1]}-${d[2]}-${d[3]}`, region: place.split(/\s+/).slice(0, 2).join(" "),
      reg_open: reg ? ymd(reg[1], reg[2], reg[3]) : "", reg_close: reg?.[4] ? (reg[5] ? ymd(reg[1], reg[4], reg[5]) : ymd(reg[1], reg[2], reg[4])) : "", url: base });
  });
  return { items, follow: [] };
}

// null = 이 사이트용 규칙이 없음
export function parseRaces(html: string, url: string, src: Src): Parsed | null {
  const host = new URL(url).hostname.replace(/^www\./, "");
  if (/runningwikii?\.com$/.test(host)) return runningwiki(html, url, src);
  if (host.endsWith("jab-guyver.co.kr")) return jabGuyver(html, url, src);
  if (host.endsWith("thebike.co.kr")) return thebike(html, url, src);
  if (host.endsWith("mct.cycling.or.kr")) return mct(html, url, src);
  return null;
}
