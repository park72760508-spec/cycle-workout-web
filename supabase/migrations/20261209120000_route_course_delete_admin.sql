-- 루트맵 즐겨찾기 코스 삭제 + 관리자 수정·삭제 (2026-12-09)
--
-- 내 즐겨찾기 삭제: 코스맵 그리기로 만든 코스(ride_id 없음)는 행을 지워 내 즐겨찾기·공개 코스 양쪽에서 사라진다.
--   모임 GPX 에서 온 코스(ride_id 있음)는 원본(모임)을 지울 수 없으니 hidden=true + 비공개로 바꿔 내 즐겨찾기에서 숨기고 공개 코스에서도 내린다.
-- 관리자(fn_is_admin): 공개 코스의 제목·설명 수정, 삭제(그린 코스는 행 삭제, 모임 코스는 비공개로 내림).

ALTER TABLE public.route_course_shares ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false;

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

-- 내 코스 삭제 (p: gpx_url, ride_id, title)
CREATE OR REPLACE FUNCTION public.fn_route_course_delete(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_url text := btrim(coalesce(p ->> 'gpx_url', ''));
  v_rid text := left(nullif(btrim(p ->> 'ride_id'), ''), 80);
  v_title text := left(coalesce(nullif(btrim(p ->> 'title'), ''), '코스'), 40);
  v_old route_course_shares;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.');
  END IF;
  IF char_length(v_url) < 8 THEN
    RETURN jsonb_build_object('success', false, 'error', '코스 주소가 올바르지 않습니다.');
  END IF;
  SELECT * INTO v_old FROM route_course_shares WHERE user_id = v_uid AND gpx_url = v_url;
  IF v_old.id IS NULL THEN
    IF v_rid IS NULL THEN
      RETURN jsonb_build_object('success', true, 'mode', 'none');
    END IF;
    INSERT INTO route_course_shares (user_id, ride_id, gpx_url, title, is_public, hidden) VALUES (v_uid, v_rid, v_url, v_title, false, true);
    RETURN jsonb_build_object('success', true, 'mode', 'hidden', 'was_public', false);
  END IF;
  IF coalesce(v_old.ride_id, '') = '' THEN
    DELETE FROM route_course_shares WHERE id = v_old.id;
    RETURN jsonb_build_object('success', true, 'mode', 'deleted', 'was_public', v_old.is_public);
  END IF;
  UPDATE route_course_shares SET hidden = true, is_public = false, updated_at = now() WHERE id = v_old.id;
  RETURN jsonb_build_object('success', true, 'mode', 'hidden', 'was_public', v_old.is_public);
END;
$function$;

-- 관리자: 공개 코스 제목·설명 수정 (p: id, title, description)
CREATE OR REPLACE FUNCTION public.fn_route_course_admin_update(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_title text := left(btrim(coalesce(p ->> 'title', '')), 40);
  v_desc text := nullif(left(btrim(coalesce(p ->> 'description', '')), 300), '');
  v_n int;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', '관리자만 사용할 수 있습니다.');
  END IF;
  IF v_title = '' THEN
    RETURN jsonb_build_object('success', false, 'error', '제목을 입력해 주세요.');
  END IF;
  UPDATE route_course_shares SET title = v_title, description = v_desc, updated_at = now() WHERE id = (p ->> 'id')::uuid;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RETURN jsonb_build_object('success', false, 'error', '코스를 찾지 못했습니다.'); END IF;
  RETURN jsonb_build_object('success', true);
END;
$function$;

-- 관리자: 공개 코스 삭제 (그린 코스는 행 삭제, 모임 코스는 공개만 내림)
CREATE OR REPLACE FUNCTION public.fn_route_course_admin_delete(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_old route_course_shares;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', '관리자만 사용할 수 있습니다.');
  END IF;
  SELECT * INTO v_old FROM route_course_shares WHERE id = p_id;
  IF v_old.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '코스를 찾지 못했습니다.'); END IF;
  IF coalesce(v_old.ride_id, '') = '' THEN
    DELETE FROM route_course_shares WHERE id = p_id;
    RETURN jsonb_build_object('success', true, 'mode', 'deleted');
  END IF;
  UPDATE route_course_shares SET is_public = false, updated_at = now() WHERE id = p_id;
  RETURN jsonb_build_object('success', true, 'mode', 'unpublished');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_route_course_delete(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_route_course_admin_update(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_route_course_admin_delete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_route_course_delete(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_route_course_admin_update(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_route_course_admin_delete(uuid) TO authenticated;
