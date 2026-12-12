-- 커뮤니티 코스 리스트: '출발지(시/구/군) > 도착지(시/구/군)' 표시를 위해 출발·도착 좌표도 내려준다
CREATE OR REPLACE FUNCTION public.fn_route_course_list(p_scope text DEFAULT 'mine'::text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.');
  END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.updated_at DESC)
    FROM (
      SELECT s.id, s.ride_id, s.gpx_url, s.title, s.description, s.is_public, s.distance_m, s.updated_at, s.start_sido, s.start_sigungu, s.hidden,
             s.start_lat, s.start_lng, s.end_lat, s.end_lng,
             (s.user_id = v_uid) AS is_mine,
             CASE WHEN p_scope = 'public' THEN coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더') END AS owner_name
      FROM route_course_shares s
      LEFT JOIN users u ON u.id = s.user_id
      WHERE CASE WHEN p_scope = 'public' THEN (s.is_public AND NOT s.hidden) ELSE s.user_id = v_uid END
      ORDER BY s.updated_at DESC
      LIMIT 300
    ) t
  ), '[]'::jsonb));
END;
$function$;
