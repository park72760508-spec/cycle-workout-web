// 커뮤니티 > 대회 일정: 대회 정보 자동 수집(2026-12-12, 12-26 Claude 없이 사이트별 규칙으로 전환)
// pg_cron(매주 월요일 06:00 KST, x-cron-secret) 또는 관리자(커뮤니티 '대회 수집 관리' > 지금 수집, 로그인 토큰)가 호출
//  → 켜져 있는 수집 사이트(race_sources) 페이지를 받아 adapters.ts 의 사이트별 규칙으로 대회 목록 추출 (AI 키 불필요) → fn_race_ingest 가 저장
// verify_jwt: false — 인증은 아래에서 직접.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { parseRaces, type Race } from "./adapters.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // 인증: cron 비밀값 또는 관리자 로그인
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

  let body: { source_id?: number; text?: string } = {};
  try { body = await req.json(); } catch { /* cron 은 {} */ }

  let q = admin.from("race_sources").select("id,name,url,sport").eq("enabled", true);
  if (body.source_id) q = q.eq("id", body.source_id);
  const { data: sources, error } = await q;
  if (error) return json({ success: false, error: error.message }, 500);

  const HDRS = (u: string) => ({
    // 일부 사이트(thebike.co.kr 등)는 봇 UA 를 403 으로 막아 일반 브라우저처럼 요청
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
    "Referer": new URL(u).origin + "/",
  });
  const getHtml = async (u: string) => {
    const r = await fetch(u, { headers: HDRS(u), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("페이지를 열지 못했어요(HTTP " + r.status + ")");
    return await r.text();
  };

  // 사이트별로 동시에 처리(한 곳이 실패해도 나머지는 계속)
  const results = await Promise.all((sources || []).map(async (s) => {
    let note: string | null = null;
    let items: Race[] = [];
    try {
      // 관리자가 붙여넣은 페이지 소스가 있으면(사이트가 서버 접속을 막을 때) 받지 않고 그대로 사용
      const pasted = body.source_id === s.id && typeof body.text === "string" ? body.text.trim() : "";
      const html = pasted || await getHtml(s.url);
      const first = parseRaces(html, s.url, s);
      if (!first) throw new Error("이 사이트용 수집 규칙이 아직 없어요(adapters.ts 에 추가 필요)");
      items = first.items;
      for (const f of first.follow.slice(0, 3)) { // 허브 글이면 안내된 일정 글을 따라감
        try { items = items.concat(parseRaces(await getHtml(f), f, s)?.items || []); } catch { /* 한 쪽 실패는 건너뜀 */ }
      }
      items = items.map((i) => ({ ...i, url: i.url || s.url })); // 대회별 링크가 없으면 수집 페이지로 연결
      if (!items.length) note = "읽을 수 있는 대회가 없어요(사이트 구조가 바뀌었을 수 있어요)";
    } catch (e) {
      note = (e as Error).message || String(e);
    }
    const { data } = await admin.rpc("fn_race_ingest", { p_source_id: s.id, p_items: items, p_error: note });
    return { id: s.id, name: s.name, found: items.length, new: (data as { new?: number })?.new ?? 0, error: note };
  }));
  return json({ success: true, results });
});
