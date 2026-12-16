-- 할인 정보 목록 노출 기간을 수집 주기에 맞춤 (2026-12-16)
-- 기존: 모든 품목을 "최근 3일 안에 다시 확인된 것"만 노출 → 매주 월요일 수집하는(기본값 weekly) 사이트의 품목이
--       수집 후 3일이 지나면 전부 사라져 목록이 500여 개 → 170여 개로 줄었다(매일 수집 사이트만 남음).
-- 변경: 수집 주기 + 여유 이틀 동안 노출. daily 3일, weekly 9일, monthly 33일. 출처가 지워진 품목은 3일.
CREATE OR REPLACE FUNCTION public.fn_deal_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.discount_pct DESC, t.id DESC) FROM (
      SELECT d.id, d.sport, d.category, d.title, d.brand, d.price, d.orig_price, d.discount_pct, d.image_url, d.url
      FROM deals d
      JOIN deal_settings s ON true
      LEFT JOIN deal_sources src ON src.id = d.source_id
      WHERE NOT d.hidden AND d.discount_pct >= s.min_pct
        AND d.last_seen > now() - CASE src.frequency WHEN 'monthly' THEN interval '33 days' WHEN 'weekly' THEN interval '9 days' ELSE interval '3 days' END
      ORDER BY d.discount_pct DESC, d.id DESC LIMIT 3000
    ) t), '[]'::jsonb));
END $$;
