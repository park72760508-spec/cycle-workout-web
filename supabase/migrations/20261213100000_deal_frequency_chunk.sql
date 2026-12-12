-- 할인 수집: ① 사이트별 수집 주기(매일/매주 월요일/매월 1일) ② 100·200쪽 같은 큰 탐색을 여러 번에 나눠 이어서 수집
-- (20261212240000_deal_crawl_200.sql 의 쪽수 상한 200 도 여기에 포함 — 둘 다 실행해도 무방)
ALTER TABLE public.deal_sources DROP CONSTRAINT IF EXISTS deal_sources_crawl_pages_check;
ALTER TABLE public.deal_sources ADD CONSTRAINT deal_sources_crawl_pages_check CHECK (crawl_pages BETWEEN 1 AND 200);
ALTER TABLE public.deal_sources ADD COLUMN IF NOT EXISTS frequency text NOT NULL DEFAULT 'weekly' CHECK (frequency IN ('daily', 'weekly', 'monthly'));
ALTER TABLE public.deal_sources ADD COLUMN IF NOT EXISTS crawl_done integer NOT NULL DEFAULT 0; -- 0 = 대기, >0 = 탐색 진행 중(지금까지 읽은 쪽수)

-- 진행 중인 탐색의 이어받기 상태(이미 본 주소·남은 주소). Edge Function(service_role)만 읽고 씀
CREATE TABLE IF NOT EXISTS public.deal_crawl_state (
  source_id bigint PRIMARY KEY REFERENCES public.deal_sources(id) ON DELETE CASCADE,
  state     jsonb NOT NULL,
  updated   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.deal_crawl_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deal_crawl_state FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_deal_source_save(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint := nullif(p->>'id', '')::bigint;
        v_cp int := least(greatest(coalesce(nullif(p->>'crawl_pages', '')::int, 1), 1), 200);
        v_fq text := CASE WHEN p->>'frequency' IN ('daily', 'weekly', 'monthly') THEN p->>'frequency' ELSE 'weekly' END;
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  IF v_id IS NULL THEN
    IF coalesce(p->>'url', '') !~ '^https?://' THEN RETURN jsonb_build_object('success', false, 'error', '주소는 http(s):// 로 시작해야 합니다.'); END IF;
    INSERT INTO deal_sources (name, url, sport, crawl_pages, frequency)
    VALUES (left(coalesce(nullif(btrim(p->>'name'), ''), p->>'url'), 60), btrim(p->>'url'),
            CASE WHEN p->>'sport' IN ('cycle', 'run') THEN p->>'sport' ELSE 'all' END, v_cp, v_fq)
    ON CONFLICT (url) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '이미 등록된 주소입니다.'); END IF;
  ELSE
    UPDATE deal_sources SET
      name        = coalesce(left(nullif(btrim(p->>'name'), ''), 60), name),
      sport       = CASE WHEN p->>'sport' IN ('cycle', 'run', 'all') THEN p->>'sport' ELSE sport END,
      enabled     = coalesce((p->>'enabled')::boolean, enabled),
      crawl_pages = CASE WHEN p ? 'crawl_pages' THEN v_cp ELSE crawl_pages END,
      frequency   = CASE WHEN p ? 'frequency' THEN v_fq ELSE frequency END
    WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;
REVOKE ALL ON FUNCTION public.fn_deal_source_save(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_deal_source_save(jsonb) TO authenticated;

-- 매일 06:30 KST 에 깨워서 '오늘 수집할 차례인 사이트'만 수집(함수가 주기를 판단), 10분마다 진행 중인 탐색을 이어서 수집
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('deal-collector-daily', 'deal-collector-continue');
SELECT cron.schedule('deal-collector-daily', '30 21 * * *', $cmd$
  SELECT net.http_post(
    url := 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/deal-collector',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'market_cron_auth_token' LIMIT 1)),
    body := '{"scheduled":true}'::jsonb,
    timeout_milliseconds := 300000
  );
$cmd$);
SELECT cron.schedule('deal-collector-continue', '*/10 * * * *', $cmd$
  SELECT net.http_post(
    url := 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/deal-collector',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'market_cron_auth_token' LIMIT 1)),
    body := '{"continue":true}'::jsonb,
    timeout_milliseconds := 300000
  );
$cmd$);
