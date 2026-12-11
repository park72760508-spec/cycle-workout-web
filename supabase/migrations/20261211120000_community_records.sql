-- 커뮤니티 허브 2단계: 기록 자랑 카드 + 박수(👏)
-- 설계: docs/superpowers/specs/2026-12-11-community-hub-design.md
-- 직접 접근 차단(RLS 켜고 정책 없음) — 모든 읽기·쓰기는 아래 RPC(SECURITY DEFINER, auth.uid())로만.

CREATE TABLE IF NOT EXISTS public.community_posts (
  id               bigserial PRIMARY KEY,
  user_id          uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind             text NOT NULL DEFAULT 'record' CHECK (kind IN ('record')),
  sport            text NOT NULL CHECK (sport IN ('cycle', 'run')),
  ref_table        text NOT NULL CHECK (ref_table IN ('rides', 'activities')),
  ref_id           bigint NOT NULL,
  title            text NOT NULL DEFAULT '',
  activity_date    date,
  distance_km      numeric(10, 3),
  duration_sec     integer,
  elevation_gain_m numeric(8, 1),
  avg_speed_kmh    numeric(6, 2),
  polyline         text,
  comment          text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 140),
  clap_count       integer NOT NULL DEFAULT 0,
  hidden           boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, ref_table, ref_id)
);
CREATE INDEX IF NOT EXISTS community_posts_feed_idx ON public.community_posts (created_at DESC) WHERE NOT hidden;

CREATE TABLE IF NOT EXISTS public.community_claps (
  post_id    bigint NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

ALTER TABLE public.community_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_claps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_posts, public.community_claps FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.community_posts_id_seq FROM anon, authenticated;

-- 내 최근 기록(최근 30일, 최대 p_limit건) — 이미 올린 건 posted=true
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
               (EXISTS (SELECT 1 FROM community_posts p WHERE p.user_id = v_uid AND p.ref_table = 'rides' AND p.ref_id = r.id)) AS posted
        FROM rides r
        WHERE r.user_id = v_uid AND r.ride_date >= current_date - 30 AND coalesce(r.distance_km, 0) >= 1
        UNION ALL
        SELECT 'activities', a.id, 'run', coalesce(nullif(btrim(a.title), ''), '러닝'),
               a.activity_date, a.distance_km, coalesce(a.elevation_gain_m, a.total_elevation_gain), a.avg_speed_kmh,
               (EXISTS (SELECT 1 FROM community_posts p WHERE p.user_id = v_uid AND p.ref_table = 'activities' AND p.ref_id = a.id))
        FROM activities a
        WHERE a.user_id = v_uid AND a.activity_type IN ('Run', 'TrailRun', 'VirtualRun')
          AND a.activity_date >= current_date - 30 AND coalesce(a.distance_km, 0) >= 1
      ) u
      ORDER BY u.activity_date DESC, u.ref_id DESC
      LIMIT greatest(1, least(coalesce(p_limit, 20), 50))
    ) t
  ), '[]'::jsonb));
END $$;

-- 기록 자랑 올리기 — 본인 기록만, 값은 서버가 기록에서 직접 복사(클라이언트 값 불신)
CREATE OR REPLACE FUNCTION public.fn_community_post_record(p_ref_table text, p_ref_id bigint, p_comment text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cmt text := left(btrim(coalesce(p_comment, '')), 140);
  v_id bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF p_ref_table = 'rides' THEN
    INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment)
    SELECT v_uid, 'cycle', 'rides', r.id, coalesce(nullif(btrim(r.title), ''), '라이딩'), r.ride_date, r.distance_km, r.duration_sec,
           r.elevation_gain_m, r.avg_speed_kmh, r.summary_polyline, v_cmt
    FROM rides r WHERE r.id = p_ref_id AND r.user_id = v_uid AND coalesce(r.distance_km, 0) >= 1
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

-- 이번 주 자랑 피드(최근 p_days일, 박수 많은 순 → 최신순). p_sport: 'cycle'|'run'|null(전체)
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

-- 박수 토글(내 글 제외) — 개수는 실제 행 수로 다시 센다
CREATE OR REPLACE FUNCTION public.fn_community_clap_toggle(p_post_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_on boolean;
  v_n int;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT user_id INTO v_owner FROM community_posts WHERE id = p_post_id AND NOT hidden;
  IF v_owner IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '글을 찾을 수 없습니다.'); END IF;
  IF v_owner = v_uid THEN RETURN jsonb_build_object('success', false, 'error', '내 기록에는 박수를 칠 수 없어요.'); END IF;
  IF EXISTS (SELECT 1 FROM community_claps WHERE post_id = p_post_id AND user_id = v_uid) THEN
    DELETE FROM community_claps WHERE post_id = p_post_id AND user_id = v_uid;
    v_on := false;
  ELSE
    INSERT INTO community_claps (post_id, user_id) VALUES (p_post_id, v_uid) ON CONFLICT DO NOTHING;
    v_on := true;
  END IF;
  SELECT count(*) INTO v_n FROM community_claps WHERE post_id = p_post_id;
  UPDATE community_posts SET clap_count = v_n WHERE id = p_post_id;
  RETURN jsonb_build_object('success', true, 'clapped', v_on, 'count', v_n);
END $$;

-- 내 글 내리기
CREATE OR REPLACE FUNCTION public.fn_community_post_delete(p_post_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  DELETE FROM community_posts WHERE id = p_post_id AND user_id = v_uid;
  RETURN jsonb_build_object('success', FOUND);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_my_records(int), public.fn_community_post_record(text, bigint, text),
  public.fn_community_feed(text, int, int), public.fn_community_clap_toggle(bigint), public.fn_community_post_delete(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_my_records(int), public.fn_community_post_record(text, bigint, text),
  public.fn_community_feed(text, int, int), public.fn_community_clap_toggle(bigint), public.fn_community_post_delete(bigint) TO authenticated;
