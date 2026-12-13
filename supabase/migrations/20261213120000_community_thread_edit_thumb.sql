-- 커뮤니티 글 수정(제목·내용·사진, 사진 첫 장 = 대표) + 이야기 목록 대표 사진(thumb)

-- 목록: thumb(= 첫 번째 사진) 추가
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

-- 글 수정: 본인 글만. 사진 주소 검증은 작성 함수와 동일(내 uid/community/ 폴더만)
CREATE OR REPLACE FUNCTION public.fn_community_thread_update(p_id bigint, p_title text, p_body text, p_images text[] DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_imgs text[] := coalesce(p_images, '{}');
  v_img text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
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
  UPDATE community_threads SET title = v_title, body = v_body, images = v_imgs
   WHERE id = p_id AND user_id = v_uid AND NOT hidden;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', '수정할 수 없는 글이에요.'); END IF;
  RETURN jsonb_build_object('success', true);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_thread_update(bigint, text, text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_thread_update(bigint, text, text, text[]) TO authenticated;
