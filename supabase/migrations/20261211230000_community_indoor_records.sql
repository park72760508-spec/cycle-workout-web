-- 커뮤니티 허브: 인도어 워크아웃 기록 카드 — 워크아웃 그래프 + 훈련 시간·평균파워·평균심박·TSS·IF
-- 인도어 = rides.workout_id 가 있는 기록(거리 없어도 10분 이상이면 올릴 수 있음).
-- 수치는 서버가 기록에서 복사, 그래프(구간 [초, FTP%] 배열)는 클라이언트가 보내되 형식·길이만 검증.

ALTER TABLE public.community_posts
  ADD COLUMN IF NOT EXISTS indoor boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS avg_watts integer,
  ADD COLUMN IF NOT EXISTS avg_hr integer,
  ADD COLUMN IF NOT EXISTS tss numeric(7, 1),
  ADD COLUMN IF NOT EXISTS intensity_factor numeric(5, 2),
  ADD COLUMN IF NOT EXISTS graph jsonb;

-- 내 최근 기록
CREATE OR REPLACE FUNCTION public.fn_community_my_records(p_limit int DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.activity_date DESC, t.ref_id DESC)
    FROM (
      SELECT * FROM (
        SELECT 'rides'::text AS ref_table, r.id AS ref_id, 'cycle'::text AS sport, coalesce(nullif(btrim(r.title), ''), '라이딩') AS title,
               r.ride_date AS activity_date, r.distance_km, r.elevation_gain_m, r.avg_speed_kmh,
               (EXISTS (SELECT 1 FROM community_posts p WHERE p.user_id = v_uid AND p.ref_table = 'rides' AND p.ref_id = r.id)) AS posted,
               (nullif(btrim(r.workout_id), '') IS NOT NULL) AS indoor, nullif(btrim(r.workout_id), '') AS workout_id,
               r.duration_sec, round(r.avg_watts)::int AS avg_watts, r.avg_hr, r.tss, r.intensity_factor
        FROM rides r
        WHERE r.user_id = v_uid AND r.ride_date >= current_date - 30
          AND (coalesce(r.distance_km, 0) >= 1 OR (nullif(btrim(r.workout_id), '') IS NOT NULL AND coalesce(r.duration_sec, 0) >= 600))
        UNION ALL
        SELECT 'activities', a.id, 'run', coalesce(nullif(btrim(a.title), ''), '러닝'),
               a.activity_date, a.distance_km, coalesce(a.elevation_gain_m, a.total_elevation_gain), a.avg_speed_kmh,
               (EXISTS (SELECT 1 FROM community_posts p WHERE p.user_id = v_uid AND p.ref_table = 'activities' AND p.ref_id = a.id)),
               false, NULL, NULL, NULL, NULL, NULL, NULL
        FROM activities a
        WHERE a.user_id = v_uid AND a.activity_type IN ('Run', 'TrailRun', 'VirtualRun')
          AND a.activity_date >= current_date - 30 AND coalesce(a.distance_km, 0) >= 1
      ) u
      ORDER BY u.activity_date DESC, u.ref_id DESC
      LIMIT greatest(1, least(coalesce(p_limit, 20), 50))
    ) t
  ), '[]'::jsonb));
END $$;

-- 올리기: 그래프 인자 추가 → 기존 3-인자 함수는 지우고 새로 만든다
DROP FUNCTION IF EXISTS public.fn_community_post_record(text, bigint, text);
CREATE OR REPLACE FUNCTION public.fn_community_post_record(p_ref_table text, p_ref_id bigint, p_comment text DEFAULT '', p_graph jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cmt text := left(btrim(coalesce(p_comment, '')), 140);
  v_id bigint;
  v_graph jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  -- 그래프: [[초, FTP%], ...] 최대 120구간, 숫자 쌍이 아니면 버린다
  IF jsonb_typeof(p_graph) = 'array' AND jsonb_array_length(p_graph) BETWEEN 1 AND 120
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_graph) e
                     WHERE jsonb_typeof(e) <> 'array' OR jsonb_array_length(e) <> 2
                        OR jsonb_typeof(e -> 0) <> 'number' OR jsonb_typeof(e -> 1) <> 'number') THEN
    v_graph := p_graph;
  END IF;
  IF p_ref_table = 'rides' THEN
    INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment,
                                 indoor, avg_watts, avg_hr, tss, intensity_factor, graph)
    SELECT v_uid, 'cycle', 'rides', r.id, coalesce(nullif(btrim(r.title), ''), '라이딩'), r.ride_date, r.distance_km, r.duration_sec,
           r.elevation_gain_m, r.avg_speed_kmh, r.summary_polyline, v_cmt,
           (nullif(btrim(r.workout_id), '') IS NOT NULL), round(r.avg_watts)::int, r.avg_hr, r.tss, r.intensity_factor,
           CASE WHEN nullif(btrim(r.workout_id), '') IS NOT NULL THEN v_graph END
    FROM rides r
    WHERE r.id = p_ref_id AND r.user_id = v_uid
      AND (coalesce(r.distance_km, 0) >= 1 OR (nullif(btrim(r.workout_id), '') IS NOT NULL AND coalesce(r.duration_sec, 0) >= 600))
    ON CONFLICT (user_id, ref_table, ref_id) DO NOTHING
    RETURNING id INTO v_id;
  ELSIF p_ref_table = 'activities' THEN
    INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment)
    SELECT v_uid, 'run', 'activities', a.id, coalesce(nullif(btrim(a.title), ''), '러닝'), a.activity_date, a.distance_km, a.duration_sec,
           coalesce(a.elevation_gain_m, a.total_elevation_gain), a.avg_speed_kmh, a.summary_polyline, v_cmt
    FROM activities a
    WHERE a.id = p_ref_id AND a.user_id = v_uid AND a.activity_type IN ('Run', 'TrailRun', 'VirtualRun') AND coalesce(a.distance_km, 0) >= 1
    ON CONFLICT (user_id, ref_table, ref_id) DO NOTHING
    RETURNING id INTO v_id;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', '지원하지 않는 기록 종류입니다.');
  END IF;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '이미 올렸거나 올릴 수 없는 기록입니다.');
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- 피드: 인도어 필드 추가
CREATE OR REPLACE FUNCTION public.fn_community_feed(p_sport text DEFAULT NULL, p_days int DEFAULT 7, p_limit int DEFAULT 12)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.clap_count DESC, t.created_at DESC)
    FROM (
      SELECT p.id, p.sport, p.title, p.activity_date, p.distance_km, p.duration_sec, p.elevation_gain_m, p.avg_speed_kmh,
             p.polyline, p.comment, p.clap_count, p.created_at,
             p.indoor, p.avg_watts, p.avg_hr, p.tss, p.intensity_factor, p.graph,
             left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**' AS owner_name,
             (p.user_id = v_uid) AS is_mine,
             EXISTS (SELECT 1 FROM community_claps c WHERE c.post_id = p.id AND c.user_id = v_uid) AS clapped
      FROM community_posts p
      LEFT JOIN users u ON u.id = p.user_id
      WHERE NOT p.hidden AND p.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 7), 60)))
        AND (p_sport IS NULL OR p_sport = '' OR p.sport = p_sport)
      ORDER BY p.clap_count DESC, p.created_at DESC
      LIMIT greatest(1, least(coalesce(p_limit, 12), 50))
    ) t
  ), '[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.fn_community_post_record(text, bigint, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_post_record(text, bigint, text, jsonb) TO authenticated;
