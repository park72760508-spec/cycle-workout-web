-- 이번 주 자랑: 사진 첨부(최대 4장) + 표시 이름(기본 실명, 직접 수정 가능) + 한마디 최대 300자
ALTER TABLE public.community_posts ADD COLUMN IF NOT EXISTS images text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.community_posts ADD COLUMN IF NOT EXISTS display_name text;
ALTER TABLE public.community_posts DROP CONSTRAINT IF EXISTS community_posts_comment_check;
ALTER TABLE public.community_posts ADD CONSTRAINT community_posts_comment_check CHECK (char_length(comment) <= 300);

-- 올리기 팝업의 이름 칸 기본값(실명)
CREATE OR REPLACE FUNCTION public.fn_community_my_name()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(nullif(btrim(name), ''), nullif(btrim(display_name), ''), '') FROM users WHERE id = auth.uid();
$$;
REVOKE ALL ON FUNCTION public.fn_community_my_name() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_my_name() TO authenticated;

DROP FUNCTION IF EXISTS public.fn_community_post_record(text, bigint, text, jsonb);
CREATE OR REPLACE FUNCTION public.fn_community_post_record(p_ref_table text, p_ref_id bigint, p_comment text DEFAULT '', p_graph jsonb DEFAULT NULL,
                                                          p_images jsonb DEFAULT '[]', p_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cmt text := left(btrim(coalesce(p_comment, '')), 300);
  v_name text := left(nullif(btrim(coalesce(p_name, '')), ''), 20);
  v_imgs text[] := '{}';
  v_id bigint;
  v_graph jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  -- 사진: 내 폴더(<uid>/community/)에 올린 https 주소만 최대 4장
  IF jsonb_typeof(p_images) = 'array' THEN
    SELECT coalesce(array_agg(x), '{}') INTO v_imgs FROM (
      SELECT e #>> '{}' AS x FROM jsonb_array_elements(p_images) e
      WHERE jsonb_typeof(e) = 'string' AND (e #>> '{}') ~ '^https://' AND (e #>> '{}') LIKE '%/' || v_uid::text || '/community/%' LIMIT 4) s;
  END IF;
  IF jsonb_typeof(p_graph) = 'array' AND jsonb_array_length(p_graph) BETWEEN 1 AND 120
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_graph) e
                     WHERE jsonb_typeof(e) <> 'array' OR jsonb_array_length(e) <> 2
                        OR jsonb_typeof(e -> 0) <> 'number' OR jsonb_typeof(e -> 1) <> 'number') THEN
    v_graph := p_graph;
  END IF;
  IF p_ref_table = 'rides' THEN
    INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment,
                                 indoor, avg_watts, avg_hr, tss, intensity_factor, graph, images, display_name)
    SELECT v_uid, 'cycle', 'rides', r.id, coalesce(nullif(btrim(r.title), ''), '라이딩'), r.ride_date, r.distance_km, r.duration_sec,
           r.elevation_gain_m, r.avg_speed_kmh, r.summary_polyline, v_cmt,
           (nullif(btrim(r.workout_id), '') IS NOT NULL), round(r.avg_watts)::int, r.avg_hr, r.tss, r.intensity_factor,
           CASE WHEN nullif(btrim(r.workout_id), '') IS NOT NULL THEN v_graph END, v_imgs, v_name
    FROM rides r
    WHERE r.id = p_ref_id AND r.user_id = v_uid
      AND (coalesce(r.distance_km, 0) >= 1 OR (nullif(btrim(r.workout_id), '') IS NOT NULL AND coalesce(r.duration_sec, 0) >= 600))
    ON CONFLICT (user_id, ref_table, ref_id) DO NOTHING
    RETURNING id INTO v_id;
  ELSIF p_ref_table = 'activities' THEN
    INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment, images, display_name)
    SELECT v_uid, 'run', 'activities', a.id, coalesce(nullif(btrim(a.title), ''), '러닝'), a.activity_date, a.distance_km, a.duration_sec,
           coalesce(a.elevation_gain_m, a.total_elevation_gain), a.avg_speed_kmh, a.summary_polyline, v_cmt, v_imgs, v_name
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
REVOKE ALL ON FUNCTION public.fn_community_post_record(text, bigint, text, jsonb, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_post_record(text, bigint, text, jsonb, jsonb, text) TO authenticated;

-- 피드: 사진 + 직접 정한 표시 이름(없으면 기존처럼 첫 글자만)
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
             p.indoor, p.avg_watts, p.avg_hr, p.tss, p.intensity_factor, p.graph, p.images,
             coalesce(p.display_name, left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**') AS owner_name,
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
