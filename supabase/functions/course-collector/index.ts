// 커뮤니티 > 루트맵 > 코스 수집(관리자): 너구리 바이크랩(nugoori.com) 코스 목록·GPX 를 브라우저 대신 받아 전달
// (상대 사이트가 CORS 를 열어 두지 않아 브라우저에서 직접 못 읽음). 관리자(fn_is_admin)만 호출 가능, 허용 사이트는 nugoori.com 뿐.
// action: list {url} → 코스 목록 / gpx {url} → GPX 글자. 저장은 브라우저가 기존 '코스 올리기' 경로(스토리지 + fn_route_course_save)로 한다.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const okHost = (u: URL) => u.protocol === "https:" && /^(www\.)?nugoori\.com$/.test(u.hostname);
const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36" };
const get = async (u: string) => {
  const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "POST only" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: adm } = await user.rpc("fn_is_admin");
  if (adm !== true) return json({ success: false, error: "관리자만 실행할 수 있어요." }, 403);

  let body: { action?: string; url?: string } = {};
  try { body = await req.json(); } catch { /* 빈 본문 */ }
  try {
    const page = new URL(String(body.url || ""));
    if (!okHost(page)) return json({ success: false, error: "너구리 바이크랩(nugoori.com) 주소만 수집할 수 있어요." });

    if (body.action === "gpx") {
      if (!/\.gpx$/i.test(page.pathname)) return json({ success: false, error: "GPX 주소가 아니에요." });
      const t = await (await get(page.href)).text();
      if (t.length > 8 * 1024 * 1024 || !/<(trkpt|rtept)\b/.test(t)) return json({ success: false, error: "GPX 내용을 읽지 못했어요." });
      return json({ success: true, gpx: t });
    }

    // list: 페이지가 읽는 courses-data.js 를 찾아 코스 자료를 받는다
    const html = await (await get(page.href)).text();
    const m = /<script[^>]+src=["']([^"']*courses-data\.js[^"']*)["']/i.exec(html);
    if (!m) return json({ success: false, error: "이 페이지에서 코스 자료를 찾지 못했어요." });
    const dataUrl = new URL(m[1], page.href);
    if (!okHost(dataUrl)) return json({ success: false, error: "허용되지 않은 자료 주소예요." });
    const js = await (await get(dataUrl.href)).text();
    const data = JSON.parse(js.slice(js.indexOf("{"), js.lastIndexOf("}") + 1));
    const items = (data.courses || []).filter((c: Record<string, unknown>) => c.gpx && c.name).map((c: Record<string, any>) => {
      const reg = String(c.region_sigungu || "");
      const parts = reg.split("~").map((x) => x.trim()).filter(Boolean);
      const wp = Array.isArray(c.waypoints) ? c.waypoints : [];
      return {
        id: String(c.id),
        name: String(c.name),
        sido: String(c.region_sido || ""),
        start: parts[0] || (wp[0]?.name || ""),
        end: parts.length > 1 ? parts[parts.length - 1] : (c.loop ? parts[0] || "" : (wp.length > 1 ? wp[wp.length - 1].name : parts[0] || "")),
        km: Number(c.distance_km) || 0,
        gpx: new URL(String(c.gpx), page.href).href,
      };
    });
    return json({ success: true, items });
  } catch (e) {
    return json({ success: false, error: "가져오지 못했어요: " + ((e as Error).message || e) });
  }
});
