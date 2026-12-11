-- 커뮤니티 허브: (1) 글 사진 첨부(최대 4장) (2) 신고 관리(관리자 복원/삭제)
-- 사진은 기존 market-images 버킷의 "<내 uid>/community/" 폴더에 올린 공개 주소만 허용한다(저장소 정책 추가 없음).

ALTER TABLE public.community_threads ADD COLUMN IF NOT EXISTS images text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.community_threads DROP CONSTRAINT IF EXISTS community_threads_images_max4;
ALTER TABLE public.community_threads ADD CONSTRAINT community_threads_images_max4 CHECK (cardinality(images) <= 4);

-- 글 쓰기: 사진 주소 검증 추가(시그니처가 바뀌므로 기존 함수는 삭제 후 다시 만든다)
DROP FUNCTION IF EXISTS public.fn_community_thread_create(text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.fn_community_thread_create(p_type text, p_board text, p_sub text, p_title text, p_body text, p_images text[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_imgs text[] := coalesce(p_images, '{}');
  v_img text;
  v_id bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF p_type NOT IN ('qna', 'talk') OR p_board NOT IN ('cycle', 'run', 'route') THEN
    RETURN jsonb_build_object('success', false, 'error', '게시판을 선택해 주세요.');
  END IF;
  IF char_length(v_title) < 2 OR char_length(v_title) > 60 THEN
    RETURN jsonb_build_object('success', false, 'error', '제목은 2~60자로 적어 주세요.');
  END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 2000 THEN
    RETURN jsonb_build_object('success', false, 'error', '내용은 1~2000자로 적어 주세요.');
  END IF;
  IF cardinality(v_imgs) > 4 THEN RETURN jsonb_build_object('success', false, 'error', '사진은 4장까지 올릴 수 있어요.'); END IF;
  FOREACH v_img IN ARRAY v_imgs LOOP
    IF v_img !~ '^https://' OR position('/storage/v1/object/public/market-images/' || v_uid::text || '/community/' IN v_img) = 0 OR char_length(v_img) > 400 THEN
      RETURN jsonb_build_object('success', false, 'error', '사진 주소가 올바르지 않아요.');
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM community_threads WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 10 THEN
    RETURN jsonb_build_object('success', false, 'error', '하루에 쓸 수 있는 글은 10개까지예요.');
  END IF;
  INSERT INTO community_threads (user_id, type, board, sub, title, body, images)
  VALUES (v_uid, p_type, p_board,
          CASE WHEN p_type = 'qna' AND p_board = 'route' AND p_sub IN ('course', 'navi', 'transit') THEN p_sub END,
          v_title, v_body, v_imgs)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- 목록: 사진 장수(image_count) 추가
CREATE OR REPLACE FUNCTION public.fn_community_thread_list(p_type text, p_board text DEFAULT NULL, p_sub text DEFAULT NULL, p_limit int DEFAULT 20, p_offset int DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.last_activity_at DESC)
    FROM (
      SELECT th.id, th.type, th.board, th.sub, th.title, th.comment_count, (th.accepted_comment_id IS NOT NULL) AS accepted,
             cardinality(th.images) AS image_count,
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

-- 상세: images 추가
CREATE OR REPLACE FUNCTION public.fn_community_thread_get(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean := public.fn_is_admin();
  v_thread jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT to_jsonb(t) INTO v_thread FROM (
    SELECT th.id, th.type, th.board, th.sub, th.title, th.body, th.images, th.comment_count, th.accepted_comment_id, th.created_at,
           (th.user_id = v_uid) AS is_mine,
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

-- 관리자: 신고가 들어온 글·댓글·자랑 카드 목록(숨김 처리된 것 먼저, 신고 많은 순)
CREATE OR REPLACE FUNCTION public.fn_community_admin_reports()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 볼 수 있어요.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(x)::jsonb ORDER BY x.hidden DESC, x.report_count DESC, x.last_reported DESC)
    FROM (
      SELECT r.target_type, r.target_id, count(*)::int AS report_count, max(r.created_at) AS last_reported,
             coalesce(bool_or(CASE r.target_type WHEN 'thread' THEN th.hidden WHEN 'comment' THEN cm.hidden WHEN 'record' THEN po.hidden END), false) AS hidden,
             left(max(CASE r.target_type WHEN 'thread' THEN th.title || ' — ' || th.body WHEN 'comment' THEN cm.body WHEN 'record' THEN po.title || ' ' || po.comment END), 120) AS snippet,
             coalesce(nullif(btrim(u.display_name), ''), nullif(btrim(u.name), ''), '라이더') AS owner_name
      FROM community_reports r
      LEFT JOIN community_threads th ON r.target_type = 'thread' AND th.id = r.target_id
      LEFT JOIN community_comments cm ON r.target_type = 'comment' AND cm.id = r.target_id
      LEFT JOIN community_posts po ON r.target_type = 'record' AND po.id = r.target_id
      LEFT JOIN users u ON u.id = coalesce(th.user_id, cm.user_id, po.user_id)
      GROUP BY r.target_type, r.target_id, u.display_name, u.name
      HAVING bool_or(coalesce(th.id, cm.id, po.id) IS NOT NULL)
      LIMIT 100
    ) x
  ), '[]'::jsonb));
END $$;

-- 관리자: 복원(숨김 해제 + 신고 기록 삭제) 또는 삭제
CREATE OR REPLACE FUNCTION public.fn_community_admin_resolve(p_target_type text, p_id bigint, p_action text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tid bigint;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있어요.'); END IF;
  IF p_target_type NOT IN ('thread', 'comment', 'record') OR p_action NOT IN ('restore', 'delete') THEN
    RETURN jsonb_build_object('success', false, 'error', '요청을 확인해 주세요.');
  END IF;
  IF p_action = 'restore' THEN
    IF p_target_type = 'thread' THEN UPDATE community_threads SET hidden = false WHERE id = p_id;
    ELSIF p_target_type = 'comment' THEN UPDATE community_comments SET hidden = false WHERE id = p_id;
    ELSE UPDATE community_posts SET hidden = false WHERE id = p_id;
    END IF;
  ELSE
    IF p_target_type = 'thread' THEN DELETE FROM community_threads WHERE id = p_id;
    ELSIF p_target_type = 'comment' THEN
      DELETE FROM community_comments WHERE id = p_id RETURNING thread_id INTO v_tid;
      IF v_tid IS NOT NULL THEN
        UPDATE community_threads SET comment_count = (SELECT count(*) FROM community_comments WHERE thread_id = v_tid AND NOT hidden),
          accepted_comment_id = CASE WHEN accepted_comment_id = p_id THEN NULL ELSE accepted_comment_id END WHERE id = v_tid;
      END IF;
    ELSE DELETE FROM community_posts WHERE id = p_id;
    END IF;
  END IF;
  DELETE FROM community_reports WHERE target_type = p_target_type AND target_id = p_id;
  RETURN jsonb_build_object('success', true);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_thread_create(text, text, text, text, text, text[]), public.fn_community_admin_reports(),
  public.fn_community_admin_resolve(text, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_thread_create(text, text, text, text, text, text[]), public.fn_community_admin_reports(),
  public.fn_community_admin_resolve(text, bigint, text) TO authenticated;
