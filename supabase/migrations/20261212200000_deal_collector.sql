-- 커뮤니티 > 제휴할인 > 할인 정보: 쇼핑 페이지에서 할인 품목 자동 수집(Claude) — 할인율 기준 이상이면 자동 게시
-- 흐름: pg_cron(매일 06:30 KST) → Edge Function deal-collector → deal_sources 페이지 본문을 Claude 로 품목 추출
--      → fn_deal_ingest(service_role) → deals → 커뮤니티에서 fn_deal_list 로 CYCLE/RUN 탭별 표시
-- 게시 기준: deal_settings.min_pct 이상(관리자가 '할인 수집 관리'에서 변경). 모든 표는 RLS 켜고 정책 없음 — 읽기·쓰기는 RPC 로만.
-- Claude 키: 대회 수집과 같은 Vault apikey_anthropic(루트맵 'API 인증키').

CREATE TABLE IF NOT EXISTS public.deal_settings (
  id      int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  min_pct int NOT NULL DEFAULT 30 CHECK (min_pct BETWEEN 1 AND 90)
);
INSERT INTO public.deal_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.deal_sources (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  url         text NOT NULL UNIQUE CHECK (url ~ '^https?://'),
  sport       text NOT NULL DEFAULT 'all' CHECK (sport IN ('cycle', 'run', 'all')),
  enabled     boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_found  integer,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.deals (
  id           bigserial PRIMARY KEY,
  sport        text NOT NULL CHECK (sport IN ('cycle', 'run')),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  brand        text NOT NULL DEFAULT '',
  price        integer,
  orig_price   integer,
  discount_pct integer NOT NULL CHECK (discount_pct BETWEEN 1 AND 95),
  image_url    text NOT NULL DEFAULT '',
  url          text NOT NULL CHECK (url ~ '^https?://'),
  source_id    bigint REFERENCES public.deal_sources(id) ON DELETE SET NULL,
  hidden       boolean NOT NULL DEFAULT false,
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS deals_url_uq ON public.deals (url);
CREATE INDEX IF NOT EXISTS deals_list_idx ON public.deals (sport, discount_pct DESC) WHERE NOT hidden;

ALTER TABLE public.deal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deal_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deal_settings, public.deal_sources, public.deals FROM anon, authenticated;

-- ── 사용자: 기준 이상 + 최근 3일 안에 다시 확인된 품목(할인 끝난 품목은 자연히 빠짐)
CREATE OR REPLACE FUNCTION public.fn_deal_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.discount_pct DESC, t.id DESC) FROM (
      SELECT d.id, d.sport, d.title, d.brand, d.price, d.orig_price, d.discount_pct, d.image_url, d.url
      FROM deals d, deal_settings s
      WHERE NOT d.hidden AND d.discount_pct >= s.min_pct AND d.last_seen > now() - interval '3 days'
      ORDER BY d.discount_pct DESC, d.id DESC LIMIT 120
    ) t), '[]'::jsonb));
END $$;

-- ── 관리자
CREATE OR REPLACE FUNCTION public.fn_deal_sources_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 볼 수 있습니다.'); END IF;
  RETURN jsonb_build_object('success', true,
    'min_pct', (SELECT min_pct FROM deal_settings WHERE id = 1),
    'claude_key', EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'apikey_anthropic'),
    'shown', (SELECT count(*) FROM deals d, deal_settings s WHERE NOT d.hidden AND d.discount_pct >= s.min_pct AND d.last_seen > now() - interval '3 days'),
    'items', coalesce((SELECT jsonb_agg(row_to_json(s)::jsonb ORDER BY s.id) FROM deal_sources s), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.fn_deal_set_min(p_min int)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  IF p_min IS NULL OR p_min < 1 OR p_min > 90 THEN RETURN jsonb_build_object('success', false, 'error', '할인율은 1~90 사이로 입력해 주세요.'); END IF;
  UPDATE deal_settings SET min_pct = p_min WHERE id = 1;
  RETURN jsonb_build_object('success', true);
END $$;

CREATE OR REPLACE FUNCTION public.fn_deal_source_save(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint := nullif(p->>'id', '')::bigint;
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  IF v_id IS NULL THEN
    IF coalesce(p->>'url', '') !~ '^https?://' THEN RETURN jsonb_build_object('success', false, 'error', '주소는 http(s):// 로 시작해야 합니다.'); END IF;
    INSERT INTO deal_sources (name, url, sport)
    VALUES (left(coalesce(nullif(btrim(p->>'name'), ''), p->>'url'), 60), btrim(p->>'url'),
            CASE WHEN p->>'sport' IN ('cycle', 'run') THEN p->>'sport' ELSE 'all' END)
    ON CONFLICT (url) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '이미 등록된 주소입니다.'); END IF;
  ELSE
    UPDATE deal_sources SET
      name    = coalesce(left(nullif(btrim(p->>'name'), ''), 60), name),
      sport   = CASE WHEN p->>'sport' IN ('cycle', 'run', 'all') THEN p->>'sport' ELSE sport END,
      enabled = coalesce((p->>'enabled')::boolean, enabled)
    WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

CREATE OR REPLACE FUNCTION public.fn_deal_source_delete(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  DELETE FROM deal_sources WHERE id = p_id;
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- 잘못 올라온 품목 숨기기(다음 수집에서도 다시 나오지 않음)
CREATE OR REPLACE FUNCTION public.fn_deal_hide(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  UPDATE deals SET hidden = true WHERE id = p_id;
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- ── 수집 저장(Edge Function, service_role 전용)
-- p_items: [{title, brand, sport, price, orig_price, discount_pct, image_url, url}] — 할인율이 없으면 가격으로 계산, 형식 오류는 건너뜀
CREATE OR REPLACE FUNCTION public.fn_deal_ingest(p_source_id bigint, p_items jsonb, p_error text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE e jsonb; v_sport text; v_title text; v_url text; v_price int; v_orig int; v_pct int; v_n int := 0; v_min int;
BEGIN
  SELECT min_pct INTO v_min FROM deal_settings WHERE id = 1;
  FOR e IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) LOOP
    BEGIN
      v_sport := e->>'sport';
      v_title := left(btrim(coalesce(e->>'title', '')), 160);
      v_url := btrim(coalesce(e->>'url', ''));
      v_price := nullif(e->>'price', '')::int;
      v_orig := nullif(e->>'orig_price', '')::int;
      v_pct := nullif(e->>'discount_pct', '')::int;
      IF v_pct IS NULL AND v_price IS NOT NULL AND v_orig IS NOT NULL AND v_orig > v_price THEN
        v_pct := round((v_orig - v_price) * 100.0 / v_orig);
      END IF;
      CONTINUE WHEN v_title = '' OR v_sport NOT IN ('cycle', 'run') OR v_url !~ '^https?://' OR v_pct IS NULL OR v_pct < 1 OR v_pct > 95;
      INSERT INTO deals (sport, title, brand, price, orig_price, discount_pct, image_url, url, source_id)
      VALUES (v_sport, v_title, left(coalesce(e->>'brand', ''), 40), v_price, v_orig, v_pct,
              CASE WHEN coalesce(e->>'image_url', '') ~ '^https?://' THEN left(e->>'image_url', 600) ELSE '' END,
              left(v_url, 800), p_source_id)
      ON CONFLICT (url) DO UPDATE SET
        title = EXCLUDED.title, brand = EXCLUDED.brand, price = EXCLUDED.price, orig_price = EXCLUDED.orig_price,
        discount_pct = EXCLUDED.discount_pct, image_url = CASE WHEN EXCLUDED.image_url <> '' THEN EXCLUDED.image_url ELSE deals.image_url END,
        last_seen = now();
      IF v_pct >= v_min THEN v_n := v_n + 1; END IF;
    EXCEPTION WHEN others THEN CONTINUE; -- 숫자 형식 오류 등 한 건만 건너뜀
    END;
  END LOOP;
  UPDATE deal_sources SET last_run_at = now(), last_found = v_n, last_error = left(p_error, 300) WHERE id = p_source_id;
  RETURN jsonb_build_object('success', true, 'published', v_n);
END $$;

REVOKE ALL ON FUNCTION public.fn_deal_list(), public.fn_deal_sources_list(), public.fn_deal_set_min(int),
  public.fn_deal_source_save(jsonb), public.fn_deal_source_delete(bigint), public.fn_deal_hide(bigint),
  public.fn_deal_ingest(bigint, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_deal_list(), public.fn_deal_sources_list(), public.fn_deal_set_min(int),
  public.fn_deal_source_save(jsonb), public.fn_deal_source_delete(bigint), public.fn_deal_hide(bigint) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_deal_ingest(bigint, jsonb, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fn_deal_ingest(bigint, jsonb, text) TO service_role;

-- 매일 06:30 KST(21:30 UTC) 수집 — 인증은 대회 수집과 같은 cron 비밀값(x-cron-secret)
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'deal-collector-daily';
SELECT cron.schedule('deal-collector-daily', '30 21 * * *', $cmd$
  SELECT net.http_post(
    url := 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/deal-collector',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'market_cron_auth_token' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
$cmd$);
