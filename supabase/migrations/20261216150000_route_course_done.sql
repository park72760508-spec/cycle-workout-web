-- 코스 완주 인증 이력 영구 보관 (2026-12-16)
-- 완주 판정은 클라이언트가 내 기록(summary_polyline)으로 하지만, 기록이 자동 삭제돼도 이력은 남도록
-- 한 번 인증된 (사용자, 코스) 를 서버에 누적 저장한다. 테이블은 직접 접근 차단, SECURITY DEFINER RPC 로만 읽고 쓴다.

CREATE TABLE IF NOT EXISTS public.route_course_done (
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  first_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course_id)
);
ALTER TABLE public.route_course_done ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.route_course_done FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_course_done_list()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'success', auth.uid() IS NOT NULL,
    'ids', coalesce((SELECT jsonb_agg(d.course_id) FROM route_course_done d WHERE d.user_id = auth.uid()), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION public.fn_course_done_mark(p_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.');
  END IF;
  INSERT INTO route_course_done (user_id, course_id)
  SELECT v_uid, c FROM unnest(p_ids[1:500]) AS c
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_course_done_list() FROM public, anon;
REVOKE ALL ON FUNCTION public.fn_course_done_mark(uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.fn_course_done_list() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_course_done_mark(uuid[]) TO authenticated;
