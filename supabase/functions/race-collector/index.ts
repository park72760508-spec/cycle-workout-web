// 커뮤니티 > 대회 신청: 수집 사이트 본문 가져오기(2026-12-12)
// 관리자 브라우저가 호출 → 켜진 수집 사이트(race_sources)의 페이지 글을 받아 돌려줌(브라우저는 CORS 로 못 읽음).
// 대회 추출은 관리자가 환경설정에 저장한 Claude 키로 브라우저에서 하고, fn_race_admin_ingest 로 검토 대기에 저장.
// verify_jwt: false — 관리자 여부는 아래에서 fn_is_admin 으로 확인.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MAX_CHARS = 80000; // 본문 상한(대략 5만 토큰) — 넘으면 앞부분만 돌려주고 note 로 알림

// HTML → 읽을 수 있는 글(링크 주소는 '글 (주소)'로 남겨 공식 링크를 찾게 함)
function pageText(html: string, base: string): string {
  let t = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ");
  t = t.replace(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
    let abs = "";
    try { abs = new URL(href, base).href; } catch { /* 잘못된 주소 */ }
    return " " + inner + (abs.startsWith("http") ? " (" + abs + ") " : " ");
  });
  t = t.replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ");
  t = t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&middot;/g, "·");
  return t.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const auth = req.headers.get("Authorization") || "";
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: isAdmin } = await user.rpc("fn_is_admin");
  if (isAdmin !== true) return json({ success: false, error: "관리자만 실행할 수 있어요." }, 403);

  let body: { source_id?: number } = {};
  try { body = await req.json(); } catch { /* 빈 본문 */ }

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let q = admin.from("race_sources").select("id,name,url,sport").eq("enabled", true);
  if (body.source_id) q = q.eq("id", body.source_id);
  const { data: sources, error } = await q;
  if (error) return json({ success: false, error: error.message }, 500);

  // 사이트별로 동시에 받기(한 곳이 실패해도 나머지는 계속)
  const pages = await Promise.all((sources || []).map(async (s) => {
    try {
      const r = await fetch(s.url, { headers: { "User-Agent": "Mozilla/5.0 (STELVIO race calendar)" }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error("페이지를 열지 못했어요(HTTP " + r.status + ")");
      let text = pageText(await r.text(), s.url);
      if (text.length < 200) throw new Error("페이지에서 읽을 글이 거의 없어요");
      let note: string | null = null;
      if (text.length > MAX_CHARS) { text = text.slice(0, MAX_CHARS); note = "본문이 길어 앞부분만 읽었어요"; }
      return { ...s, text, note, error: null };
    } catch (e) {
      return { ...s, text: "", note: null, error: (e as Error).message || String(e) };
    }
  }));
  return json({ success: true, pages });
});
