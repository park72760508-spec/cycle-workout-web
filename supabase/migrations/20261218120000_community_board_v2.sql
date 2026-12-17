-- 라운지 개편: 자유 글 좋아요·조회수, 후기(기록 카드) 댓글, 글/후기 페이지 목록(전체 개수 포함)
-- 모든 읽기·쓰기는 RPC(SECURITY DEFINER)로만 — 테이블은 RLS 켜고 정책 없음(기존 community_* 와 동일).

ALTER TABLE public.community_threads ADD COLUMN IF NOT EXISTS view_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.community_threads ADD COLUMN IF NOT EXISTS like_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.community_thread_likes (
  thread_id  bigint NOT NULL REFERENCES public.community_threads(id) ON DELETE CASCADE,
  user_id    uuid   NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.community_post_comments (
  id         bigserial PRIMARY KEY,
  post_id    bigint NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  user_id    uuid   NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       text   NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  hidden     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_post_comments_idx ON public.community_post_comments (post_id, created_at);

ALTER TABLE public.community_thread_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_post_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_thread_likes, public.community_post_comments FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.community_post_comments_id_seq FROM anon, authenticated;

-- 글 목록: 좋아요·조회수·전체 개수(total) 추가
CREATE OR REPLACE FUNCTION public.fn_community_thread_list(p_type text, p_board text DEFAULT NULL, p_sub text DEFAULT NULL, p_limit int DEFAULT 20, p_offset int DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true,
    'total', (SELECT count(*) FROM community_threads th
              WHERE NOT th.hidden AND th.type = p_type
                AND (p_board IS NULL OR p_board = '' OR th.board = p_board)
                AND (p_sub IS NULL OR p_sub = '' OR th.sub = p_sub)),
    'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.last_activity_at DESC)
    FROM (
      SELECT th.id, th.type, th.board, th.sub, th.title, th.comment_count, th.like_count, th.view_count,
             (th.accepted_comment_id IS NOT NULL) AS accepted,
             cardinality(th.images) AS image_count, th.images[1] AS thumb,
             th.created_at, th.last_activity_at, (th.user_id = v_uid) AS is_mine,
             left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**' AS owner_name
      FROM community_threads th
      LEFT JOIN users u ON u.id = th.user_id
      WHERE NOT th.hidden AND th.type = p_type
        AND (p_board IS NULL OR p_board = '' OR th.board = p_board)
        AND (p_sub IS NULL OR p_sub = '' OR th.sub = p_sub)
      ORDER BY th.last_activity_at DESC
      LIMIT greatest(1, least(coalesce(p_limit, 20), 50)) OFFSET greatest(0, coalesce(p_offset, 0))
    ) t
  ), '[]'::jsonb));
END $$;

-- 글 상세: 조회수 +1(작성자 본인 제외), 좋아요 수·내가 누름 여부 포함 → 쓰기가 있으므로 VOLATILE
CREATE OR REPLACE FUNCTION public.fn_community_thread_get(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean := public.fn_is_admin();
  v_thread jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  UPDATE community_threads SET view_count = view_count + 1 WHERE id = p_id AND NOT hidden AND user_id <> v_uid;
  SELECT to_jsonb(t) INTO v_thread FROM (
    SELECT th.id, th.type, th.board, th.sub, th.title, th.body, th.images, th.comment_count, th.like_count, th.view_count,
           th.accepted_comment_id, th.created_at,
           (th.user_id = v_uid) AS is_mine,
           EXISTS (SELECT 1 FROM community_thread_likes l WHERE l.thread_id = th.id AND l.user_id = v_uid) AS liked,
           left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**' AS owner_name
    FROM community_threads th LEFT JOIN users u ON u.id = th.user_id
    WHERE th.id = p_id AND NOT th.hidden
  ) t;
  IF v_thread IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '삭제되었거나 볼 수 없는 글이에요.'); END IF;
  RETURN jsonb_build_object('success', true, 'is_admin', v_admin, 'thread', v_thread, 'comments', coalesce((
    SELECT jsonb_agg(row_to_json(c)::jsonb ORDER BY c.created_at)
    FROM (
      SELECT cm.id, cm.body, cm.created_at, (cm.user_id = v_uid) AS is_mine,
             left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**' AS owner_name
      FROM community_comments cm LEFT JOIN users u ON u.id = cm.user_id
      WHERE cm.thread_id = p_id AND NOT cm.hidden
      ORDER BY cm.created_at
      LIMIT 200
    ) c
  ), '[]'::jsonb));
END $$;

-- 좋아요 토글(내 글도 가능)
CREATE OR REPLACE FUNCTION public.fn_community_thread_like(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_on boolean; v_n int;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF NOT EXISTS (SELECT 1 FROM community_threads WHERE id = p_id AND NOT hidden) THEN
    RETURN jsonb_build_object('success', false, 'error', '삭제되었거나 볼 수 없는 글이에요.');
  END IF;
  DELETE FROM community_thread_likes WHERE thread_id = p_id AND user_id = v_uid;
  IF FOUND THEN v_on := false;
  ELSE INSERT INTO community_thread_likes (thread_id, user_id) VALUES (p_id, v_uid); v_on := true; END IF;
  SELECT count(*) INTO v_n FROM community_thread_likes WHERE thread_id = p_id;
  UPDATE community_threads SET like_count = v_n WHERE id = p_id;
  RETURN jsonb_build_object('success', true, 'liked', v_on, 'count', v_n);
END $$;

-- 후기(기록 카드) 목록: 최신순, 페이지(offset)·전체 개수·댓글 수 포함
CREATE OR REPLACE FUNCTION public.fn_community_review_list(p_sport text DEFAULT NULL, p_limit int DEFAULT 6, p_offset int DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true,
    'total', (SELECT count(*) FROM community_posts p WHERE NOT p.hidden AND (p_sport IS NULL OR p_sport = '' OR p.sport = p_sport)),
    'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.created_at DESC)
    FROM (
      SELECT p.id, p.sport, p.title, p.activity_date, p.distance_km, p.duration_sec, p.elevation_gain_m, p.avg_speed_kmh,
             p.polyline, p.comment, p.clap_count, p.created_at,
             p.indoor, p.avg_watts, p.avg_hr, p.tss, p.intensity_factor, p.graph, p.images,
             coalesce(p.display_name, left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**') AS owner_name,
             (p.user_id = v_uid) AS is_mine,
             EXISTS (SELECT 1 FROM community_claps c WHERE c.post_id = p.id AND c.user_id = v_uid) AS clapped,
             (SELECT count(*) FROM community_post_comments pc WHERE pc.post_id = p.id AND NOT pc.hidden) AS comment_count
      FROM community_posts p
      LEFT JOIN users u ON u.id = p.user_id
      WHERE NOT p.hidden AND (p_sport IS NULL OR p_sport = '' OR p.sport = p_sport)
      ORDER BY p.created_at DESC
      LIMIT greatest(1, least(coalesce(p_limit, 6), 50)) OFFSET greatest(0, coalesce(p_offset, 0))
    ) t
  ), '[]'::jsonb));
END $$;

-- 후기 댓글
CREATE OR REPLACE FUNCTION public.fn_community_post_comments(p_post_id bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'is_admin', public.fn_is_admin(), 'comments', coalesce((
    SELECT jsonb_agg(row_to_json(c)::jsonb ORDER BY c.created_at)
    FROM (
      SELECT cm.id, cm.body, cm.created_at, (cm.user_id = v_uid) AS is_mine,
             left(coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더'), 1) || '**' AS owner_name
      FROM community_post_comments cm LEFT JOIN users u ON u.id = cm.user_id
      WHERE cm.post_id = p_post_id AND NOT cm.hidden
      ORDER BY cm.created_at
      LIMIT 200
    ) c
  ), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.fn_community_post_comment_add(p_post_id bigint, p_body text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_body text := btrim(coalesce(p_body, '')); v_id bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 300 THEN
    RETURN jsonb_build_object('success', false, 'error', '댓글은 1~300자로 적어 주세요.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_posts WHERE id = p_post_id AND NOT hidden) THEN
    RETURN jsonb_build_object('success', false, 'error', '삭제되었거나 볼 수 없는 후기예요.');
  END IF;
  IF (SELECT count(*) FROM community_post_comments WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 60 THEN
    RETURN jsonb_build_object('success', false, 'error', '하루에 쓸 수 있는 댓글은 60개까지예요.');
  END IF;
  INSERT INTO community_post_comments (post_id, user_id, body) VALUES (p_post_id, v_uid, v_body) RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

CREATE OR REPLACE FUNCTION public.fn_community_post_comment_delete(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  DELETE FROM community_post_comments WHERE id = p_id AND (user_id = v_uid OR public.fn_is_admin());
  RETURN jsonb_build_object('success', FOUND);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_thread_list(text, text, text, int, int), public.fn_community_thread_get(bigint),
  public.fn_community_thread_like(bigint), public.fn_community_review_list(text, int, int), public.fn_community_post_comments(bigint),
  public.fn_community_post_comment_add(bigint, text), public.fn_community_post_comment_delete(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_thread_list(text, text, text, int, int), public.fn_community_thread_get(bigint),
  public.fn_community_thread_like(bigint), public.fn_community_review_list(text, int, int), public.fn_community_post_comments(bigint),
  public.fn_community_post_comment_add(bigint, text), public.fn_community_post_comment_delete(bigint) TO authenticated;
