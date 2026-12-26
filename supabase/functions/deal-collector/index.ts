// 커뮤니티 > 제휴할인 > 할인 정보: 쇼핑 페이지에서 할인 품목 자동 수집(2026-12-12, 12-26 Claude 없이 사이트별 규칙으로 전환)
//
// pg_cron(매일 06:30 KST 에 깨워 사이트별 주기(매일/월요일/1일)에 맞는 것만 + 10분마다 진행 중 탐색 이어서, x-cron-secret) 또는 관리자('할인 수집 관리' > 지금 수집, 로그인 토큰)가 호출
//  → 켜져 있는 수집 사이트(deal_sources) 페이지를 받아 adapters.ts 의 사이트별 규칙으로 할인 품목(상품명·가격·할인율·사진·상품 링크) 추출 (AI 키 불필요)
//  → fn_deal_ingest 가 저장, 게시 기준(deal_settings.min_pct) 이상만 커뮤니티에 노출
// verify_jwt: false — 인증은 아래에서 직접.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { parseDeals, type Deal } from "./adapters.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// 함수 실행 제한(약 150초) 안에서 끝내기 위한 시간 예산: 탐색 55초, 전체 125초
const CRAWL_MS = 55000, TOTAL_MS = 125000;

const HDRS = (u: string) => ({
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
  "Referer": new URL(u).origin + "/",
});
async function getHtml(u: string): Promise<string> {
  const r = await fetch(u, { headers: HDRS(u), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error("페이지를 열지 못했어요(HTTP " + r.status + ")");
  return await r.text();
}

// 전체 상품 탐색: 같은 사이트의 상품 목록(카테고리·브랜드·목록·다음 쪽) 주소만 모음. 상품 상세·장바구니·게시판 등은 제외
const LIST_RE = /(category|list|cate|brand|shop|goods|product|item|collection|catalog|[?&](page|p|pg)=)/i;
const SKIP_RE = /(detail|details|view|cart|login|join|member|board|notice|qna|order|mypage|search|event_view|\.(png|jpe?g|gif|webp|svg|css|js|pdf)(\?|$))/i;
function listLinks(html: string, base: string): string[] {
  const host = new URL(base).hostname.replace(/^www\./, "");
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(m[1].replace(/&amp;/g, "&"), base);
      if (!/^https?:$/.test(u.protocol) || u.hostname.replace(/^www\./, "") !== host) continue;
      const s = u.pathname + u.search;
      if (s === "/" || SKIP_RE.test(s) || !LIST_RE.test(s)) continue;
      out.push(u.href);
    } catch { /* 잘못된 주소 */ }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const cronSecret = req.headers.get("x-cron-secret") || "";
  let ok = false;
  if (cronSecret) {
    const { data } = await admin.rpc("get_market_cron_secret");
    ok = !!data && cronSecret === data;
  } else {
    const auth = req.headers.get("Authorization") || "";
    const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data } = await user.rpc("fn_is_admin");
    ok = data === true;
  }
  if (!ok) return json({ success: false, error: "관리자만 실행할 수 있어요." }, 403);

  let body: { source_id?: number; crawl_pages?: number; continue?: boolean; scheduled?: boolean; force?: boolean } = {};
  try { body = await req.json(); } catch { /* cron 은 {} */ }

  let q = admin.from("deal_sources").select("*").eq("enabled", true);
  if (body.source_id) q = q.eq("id", body.source_id);
  else if (body.continue) q = q.gt("crawl_done", 0); // 10분 주기: 진행 중인 탐색만 이어서
  const { data: all, error } = await q;
  if (error) return json({ success: false, error: error.message }, 500);
  // 매일 06:30 깨우기(scheduled): 진행 중이 아니고 오늘 수집할 차례(매일 / 월요일 / 1일, 한국 날짜)인 사이트만
  const kst = new Date(Date.now() + 9 * 3600e3);
  const due = (f: string) => f === "daily" || (f === "weekly" && kst.getUTCDay() === 1) || (f === "monthly" && kst.getUTCDate() === 1);
  const sources = body.scheduled ? (all || []).filter((s) => !s.crawl_done && due(s.frequency)) : all;

  const T0 = Date.now();
  const results = await Promise.all((sources || []).map(async (s) => {
    let note: string | null = null, moreLeft = false;
    let items: Deal[] = [];
    try {
      const maxPages = Math.min(Math.max(Number(body.crawl_pages ?? s.crawl_pages) || 1, 1), 200);
      const resuming = !!body.continue && s.crawl_done > 0;
      const first = resuming ? "" : await getHtml(s.url);
      const parse = (html: string, u: string) => {
        const r = parseDeals(html, u, s);
        if (!r) throw new Error("이 사이트용 수집 규칙이 아직 없어요(adapters.ts 에 추가 필요)");
        return r;
      };
      if (maxPages <= 1) {
        items = parse(first, s.url);
      } else {
        // 전체 상품 탐색: 시작 페이지 → 목록 링크 → (각 페이지의 다음 쪽 링크 이어서) 최대 maxPages 쪽, 8개씩 동시에.
        // 한 번에 시간 예산(약 55초)만큼만 읽고, 남으면 이어받기 상태(deal_crawl_state)를 저장해 10분 주기 작업이 이어서 처리
        let st: { seen: string[]; queue: string[]; done: number } = { seen: [s.url], queue: [], done: 0 };
        if (body.continue && s.crawl_done > 0) {
          const { data: r } = await admin.from("deal_crawl_state").select("state").eq("source_id", s.id).maybeSingle();
          if (r?.state) st = r.state as typeof st;
        }
        const resume = st.done > 0;
        const seen = new Set<string>(st.seen);
        const queue = st.queue;
        const push = (links: string[]) => { for (const l of links) if (!seen.has(l)) { seen.add(l); queue.push(l); } };
        let tried = 0, pagesRead = 0;
        if (!resume) {
          push(listLinks(first, s.url));
          items = items.concat(parse(first, s.url));
          tried = 1; pagesRead = 1;
        }
        while (queue.length && st.done + tried < maxPages) {
          if (Date.now() - T0 > CRAWL_MS) break;
          const batch = queue.splice(0, Math.min(8, maxPages - st.done - tried));
          tried += batch.length;
          const got = await Promise.all(batch.map(async (u) => { try { return { html: await getHtml(u), url: u }; } catch { return null; } }));
          for (const g of got) if (g) {
            pagesRead++;
            try { items = items.concat(parse(g.html, g.url)); } catch { /* 목록이 아닌 쪽은 건너뜀 */ }
            push(listLinks(g.html, g.url).filter((l) => /[?&](page|p|pg)=/i.test(l)));
          }
        }
        const done = st.done + tried, more = queue.length > 0 && done < maxPages;
        if (more) {
          await admin.from("deal_crawl_state").upsert({ source_id: s.id, state: { seen: [...seen], queue, done }, updated: new Date().toISOString() });
          await admin.from("deal_sources").update({ crawl_done: done }).eq("id", s.id);
        } else {
          await admin.from("deal_crawl_state").delete().eq("source_id", s.id);
          await admin.from("deal_sources").update({ crawl_done: 0 }).eq("id", s.id);
        }
        moreLeft = more;
        note = "탐색 " + pagesRead + "쪽(누적 " + done + "/" + maxPages + ")" + (more ? " · 남은 쪽은 10분 간격으로 자동 이어서 수집" : "");
      }
      const uniq = new Map<string, Deal>();
      for (const i of items) uniq.set(i.url, i); // 같은 상품이 여러 번 나오면 하나로
      items = [...uniq.values()];
    } catch (e) {
      note = (e as Error).message || String(e);
      await admin.from("deal_crawl_state").delete().eq("source_id", s.id); // 오류 나면 이어받기 상태를 비워 다음 차례에 처음부터
      await admin.from("deal_sources").update({ crawl_done: 0 }).eq("id", s.id);
    }
    const { data } = await admin.rpc("fn_deal_ingest", { p_source_id: s.id, p_items: items, p_error: note });
    return { id: s.id, name: s.name, found: items.length, published: (data as { published?: number })?.published ?? 0, more: moreLeft, error: note };
  }));
  return json({ success: true, results });
});
