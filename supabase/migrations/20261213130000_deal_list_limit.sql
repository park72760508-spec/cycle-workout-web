-- 할인 정보 목록 상한 300 → 3000 (수집이 늘어도 할인율 낮은 신규 상품이 잘리지 않게)
CREATE OR REPLACE FUNCTION public.fn_deal_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.discount_pct DESC, t.id DESC) FROM (
      SELECT d.id, d.sport, d.category, d.title, d.brand, d.price, d.orig_price, d.discount_pct, d.image_url, d.url
      FROM deals d, deal_settings s
      WHERE NOT d.hidden AND d.discount_pct >= s.min_pct AND d.last_seen > now() - interval '3 days'
      ORDER BY d.discount_pct DESC, d.id DESC LIMIT 3000
    ) t), '[]'::jsonb));
END $$;
