-- 전체 상품 탐색 쪽수 상한 40 → 200 (100·200쪽 옵션)
ALTER TABLE public.deal_sources DROP CONSTRAINT IF EXISTS deal_sources_crawl_pages_check;
ALTER TABLE public.deal_sources ADD CONSTRAINT deal_sources_crawl_pages_check CHECK (crawl_pages BETWEEN 1 AND 200);

CREATE OR REPLACE FUNCTION public.fn_deal_source_save(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint := nullif(p->>'id', '')::bigint;
        v_cp int := least(greatest(coalesce(nullif(p->>'crawl_pages', '')::int, 1), 1), 200);
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  IF v_id IS NULL THEN
    IF coalesce(p->>'url', '') !~ '^https?://' THEN RETURN jsonb_build_object('success', false, 'error', '주소는 http(s):// 로 시작해야 합니다.'); END IF;
    INSERT INTO deal_sources (name, url, sport, crawl_pages)
    VALUES (left(coalesce(nullif(btrim(p->>'name'), ''), p->>'url'), 60), btrim(p->>'url'),
            CASE WHEN p->>'sport' IN ('cycle', 'run') THEN p->>'sport' ELSE 'all' END, v_cp)
    ON CONFLICT (url) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '이미 등록된 주소입니다.'); END IF;
  ELSE
    UPDATE deal_sources SET
      name        = coalesce(left(nullif(btrim(p->>'name'), ''), 60), name),
      sport       = CASE WHEN p->>'sport' IN ('cycle', 'run', 'all') THEN p->>'sport' ELSE sport END,
      enabled     = coalesce((p->>'enabled')::boolean, enabled),
      crawl_pages = CASE WHEN p ? 'crawl_pages' THEN v_cp ELSE crawl_pages END
    WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;
REVOKE ALL ON FUNCTION public.fn_deal_source_save(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_deal_source_save(jsonb) TO authenticated;
