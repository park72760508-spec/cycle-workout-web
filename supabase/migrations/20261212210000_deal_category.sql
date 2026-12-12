-- 할인 정보: 품목 카테고리(필터용) — Claude 가 수집할 때 분류, 목록에 함께 내려 줌
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other';

CREATE OR REPLACE FUNCTION public.fn_deal_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.discount_pct DESC, t.id DESC) FROM (
      SELECT d.id, d.sport, d.category, d.title, d.brand, d.price, d.orig_price, d.discount_pct, d.image_url, d.url
      FROM deals d, deal_settings s
      WHERE NOT d.hidden AND d.discount_pct >= s.min_pct AND d.last_seen > now() - interval '3 days'
      ORDER BY d.discount_pct DESC, d.id DESC LIMIT 300
    ) t), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.fn_deal_ingest(p_source_id bigint, p_items jsonb, p_error text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE e jsonb; v_sport text; v_title text; v_url text; v_price int; v_orig int; v_pct int; v_n int := 0; v_min int; v_cat text;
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
      v_cat := CASE WHEN e->>'category' IN ('bike','helmet','eyewear','apparel','shoes','wheels','parts','tools','accessory','electronics') THEN e->>'category' ELSE 'other' END;
      IF v_pct IS NULL AND v_price IS NOT NULL AND v_orig IS NOT NULL AND v_orig > v_price THEN
        v_pct := round((v_orig - v_price) * 100.0 / v_orig);
      END IF;
      CONTINUE WHEN v_title = '' OR v_sport NOT IN ('cycle', 'run') OR v_url !~ '^https?://' OR v_pct IS NULL OR v_pct < 1 OR v_pct > 95;
      INSERT INTO deals (sport, category, title, brand, price, orig_price, discount_pct, image_url, url, source_id)
      VALUES (v_sport, v_cat, v_title, left(coalesce(e->>'brand', ''), 40), v_price, v_orig, v_pct,
              CASE WHEN coalesce(e->>'image_url', '') ~ '^https?://' THEN left(e->>'image_url', 600) ELSE '' END,
              left(v_url, 800), p_source_id)
      ON CONFLICT (url) DO UPDATE SET
        category = EXCLUDED.category, title = EXCLUDED.title, brand = EXCLUDED.brand, price = EXCLUDED.price, orig_price = EXCLUDED.orig_price,
        discount_pct = EXCLUDED.discount_pct, image_url = CASE WHEN EXCLUDED.image_url <> '' THEN EXCLUDED.image_url ELSE deals.image_url END,
        last_seen = now();
      IF v_pct >= v_min THEN v_n := v_n + 1; END IF;
    EXCEPTION WHEN others THEN CONTINUE;
    END;
  END LOOP;
  UPDATE deal_sources SET last_run_at = now(), last_found = v_n, last_error = left(p_error, 300) WHERE id = p_source_id;
  RETURN jsonb_build_object('success', true, 'published', v_n);
END $$;

REVOKE ALL ON FUNCTION public.fn_deal_ingest(bigint, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_deal_ingest(bigint, jsonb, text) TO service_role;
