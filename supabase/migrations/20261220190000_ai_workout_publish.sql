-- 나의 훈련 목록(Claude 워크아웃) → STELVIO 워크아웃 목록에 공개 (2026-12-20)
ALTER TABLE public.user_ai_workouts ADD COLUMN IF NOT EXISTS published_workout_id bigint;

-- 본인 워크아웃을 공개 목록에 1번만 추가. 공개본이 삭제됐으면 다시 공개할 수 있다
CREATE OR REPLACE FUNCTION public.fn_ai_workout_publish(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  w record;
  v_res jsonb;
BEGIN
  SELECT * INTO w FROM user_ai_workouts WHERE id = p_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', '워크아웃을 찾을 수 없습니다.'); END IF;
  IF EXISTS (SELECT 1 FROM stelvio_workouts s WHERE s.id = w.published_workout_id) THEN
    RETURN jsonb_build_object('success', true, 'workoutId', w.published_workout_id, 'existed', true);
  END IF;
  IF jsonb_array_length(w.segments) = 0 THEN RETURN jsonb_build_object('success', false, 'error', '구간 정보가 없어 공개할 수 없습니다.'); END IF;
  -- author 는 STELVIO 목록의 카테고리 분류값
  v_res := public.fn_stelvio_workout_create(jsonb_build_object(
    'title', coalesce(nullif(btrim(w.title), ''), '맞춤 워크아웃'),
    'description', w.why,
    'author', CASE lower(btrim(w.category))
      WHEN 'recovery' THEN 'Active Recovery(Z1)' WHEN 'active recovery' THEN 'Active Recovery(Z1)'
      WHEN 'endurance' THEN 'Endurance(Z2)' WHEN 'tempo' THEN 'Tempo(Z3)'
      WHEN 'sweet spot' THEN 'Sweet Spot(Z3~Z4)' WHEN 'threshold' THEN 'Threshold(Z4)'
      WHEN 'vo2 max' THEN 'VO2 Max(Z5)' WHEN 'over-under' THEN 'Over-Under(Z4)'
      ELSE w.category END,
    'status', '보이기',
    'publish_date', (now() AT TIME ZONE 'Asia/Seoul')::date::text), w.segments);
  IF (v_res->>'success')::boolean THEN
    UPDATE user_ai_workouts SET published_workout_id = (v_res->>'workoutId')::bigint WHERE id = p_id;
  END IF;
  RETURN v_res;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_ai_workout_publish(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ai_workout_publish(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_ai_workout_list(p_limit integer DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'unauthenticated'); END IF;
  RETURN jsonb_build_object('success', true, 'items', COALESCE((
    SELECT jsonb_agg(x ORDER BY x_date DESC, x_rank) FROM (
      SELECT jsonb_build_object('id', w.id, 'rank', w.rank, 'title', w.title, 'category', w.category, 'why', w.why, 'flow', w.flow,
        'total_seconds', w.total_seconds, 'tss', w.tss, 'segments', w.segments, 'workout_date', w.workout_date,
        'published', EXISTS (SELECT 1 FROM stelvio_workouts s WHERE s.id = w.published_workout_id)) AS x,
        w.workout_date AS x_date, w.rank AS x_rank
      FROM user_ai_workouts w WHERE w.user_id = v_uid
      ORDER BY w.workout_date DESC, w.rank
      LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 60), 200))) t), '[]'::jsonb));
END;
$$;
