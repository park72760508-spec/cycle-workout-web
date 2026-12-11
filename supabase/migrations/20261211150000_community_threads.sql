-- 커뮤니티 허브 3단계: 질문(Q&A)·이야기 글, 댓글, 신고
-- 모든 읽기·쓰기는 RPC(SECURITY DEFINER)로만 — 테이블은 RLS 켜고 정책 없음.
-- board: 종목 게시판(cycle|run|route). route 의 질문은 sub(course|navi|transit)를 가질 수 있다.

CREATE TABLE IF NOT EXISTS public.community_threads (
  id                  bigserial PRIMARY KEY,
  user_id             uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type                text NOT NULL CHECK (type IN ('qna', 'talk')),
  board               text NOT NULL CHECK (board IN ('cycle', 'run', 'route')),
  sub                 text CHECK (sub IN ('course', 'navi', 'transit')),
  title               text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 60),
  body                text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  comment_count       integer NOT NULL DEFAULT 0,
  accepted_comment_id bigint,
  hidden              boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_activity_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_threads_list_idx ON public.community_threads (type, board, last_activity_at DESC) WHERE NOT hidden;

CREATE TABLE IF NOT EXISTS public.community_comments (
  id         bigserial PRIMARY KEY,
  thread_id  bigint NOT NULL REFERENCES public.community_threads(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  hidden     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_comments_thread_idx ON public.community_comments (thread_id, created_at);

CREATE TABLE IF NOT EXISTS public.community_reports (
  id          bigserial PRIMARY KEY,
  target_type text NOT NULL CHECK (target_type IN ('thread', 'comment', 'record')),
  target_id   bigint NOT NULL,
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reason      text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (target_type, target_id, user_id)
);

ALTER TABLE public.community_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_threads, public.community_comments, public.community_reports FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.community_threads_id_seq, public.community_comments_id_seq, public.community_reports_id_seq FROM anon, authenticated;

-- 글 쓰기 (하루 10건 제한)
CREATE OR REPLACE FUNCTION public.fn_community_thread_create(p_type text, p_board text, p_sub text, p_title text, p_body text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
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
  IF (SELECT count(*) FROM community_threads WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 10 THEN
    RETURN jsonb_build_object('success', false, 'error', '하루에 쓸 수 있는 글은 10개까지예요.');
  END IF;
  INSERT INTO community_threads (user_id, type, board, sub, title, body)
  VALUES (v_uid, p_type, p_board,
          CASE WHEN p_type = 'qna' AND p_board = 'route' AND p_sub IN ('course', 'navi', 'transit') THEN p_sub END,
          v_title, v_body)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- 목록 (최근 활동 순). p_board null=전체, p_sub null=전체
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

-- 상세 + 댓글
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
    SELECT th.id, th.type, th.board, th.sub, th.title, th.body, th.comment_count, th.accepted_comment_id, th.created_at,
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

-- 댓글 쓰기 (하루 60건 제한)
CREATE OR REPLACE FUNCTION public.fn_community_comment_add(p_thread_id bigint, p_body text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''));
  v_id bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', '댓글은 1~500자로 적어 주세요.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM community_threads WHERE id = p_thread_id AND NOT hidden) THEN
    RETURN jsonb_build_object('success', false, 'error', '삭제되었거나 볼 수 없는 글이에요.');
  END IF;
  IF (SELECT count(*) FROM community_comments WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 60 THEN
    RETURN jsonb_build_object('success', false, 'error', '하루에 쓸 수 있는 댓글은 60개까지예요.');
  END IF;
  INSERT INTO community_comments (thread_id, user_id, body) VALUES (p_thread_id, v_uid, v_body) RETURNING id INTO v_id;
  UPDATE community_threads SET comment_count = comment_count + 1, last_activity_at = now() WHERE id = p_thread_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- 질문 작성자가 답변 채택(다시 누르면 해제)
CREATE OR REPLACE FUNCTION public.fn_community_accept(p_thread_id bigint, p_comment_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cur bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT accepted_comment_id INTO v_cur FROM community_threads WHERE id = p_thread_id AND user_id = v_uid AND type = 'qna' AND NOT hidden;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', '내 질문에서만 채택할 수 있어요.'); END IF;
  IF NOT EXISTS (SELECT 1 FROM community_comments WHERE id = p_comment_id AND thread_id = p_thread_id AND NOT hidden) THEN
    RETURN jsonb_build_object('success', false, 'error', '댓글을 찾을 수 없어요.');
  END IF;
  UPDATE community_threads SET accepted_comment_id = CASE WHEN v_cur = p_comment_id THEN NULL ELSE p_comment_id END WHERE id = p_thread_id;
  RETURN jsonb_build_object('success', true, 'accepted_comment_id', CASE WHEN v_cur = p_comment_id THEN NULL ELSE p_comment_id END);
END $$;

-- 삭제: 본인 또는 관리자. target_type: thread|comment
CREATE OR REPLACE FUNCTION public.fn_community_delete(p_target_type text, p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean := public.fn_is_admin();
  v_tid bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF p_target_type = 'thread' THEN
    DELETE FROM community_threads WHERE id = p_id AND (user_id = v_uid OR v_admin);
  ELSIF p_target_type = 'comment' THEN
    DELETE FROM community_comments WHERE id = p_id AND (user_id = v_uid OR v_admin) RETURNING thread_id INTO v_tid;
    IF v_tid IS NOT NULL THEN
      UPDATE community_threads SET comment_count = (SELECT count(*) FROM community_comments WHERE thread_id = v_tid AND NOT hidden),
        accepted_comment_id = CASE WHEN accepted_comment_id = p_id THEN NULL ELSE accepted_comment_id END WHERE id = v_tid;
    END IF;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', '지원하지 않는 대상입니다.');
  END IF;
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- 신고: 서로 다른 3명이 신고하면 자동으로 숨김(관리자가 확인 후 삭제/복원). 자기 글 신고 불가.
CREATE OR REPLACE FUNCTION public.fn_community_report(p_target_type text, p_id bigint, p_reason text DEFAULT '')
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_n int;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF p_target_type = 'thread' THEN SELECT user_id INTO v_owner FROM community_threads WHERE id = p_id;
  ELSIF p_target_type = 'comment' THEN SELECT user_id INTO v_owner FROM community_comments WHERE id = p_id;
  ELSIF p_target_type = 'record' THEN SELECT user_id INTO v_owner FROM community_posts WHERE id = p_id;
  ELSE RETURN jsonb_build_object('success', false, 'error', '지원하지 않는 대상입니다.');
  END IF;
  IF v_owner IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '대상을 찾을 수 없어요.'); END IF;
  IF v_owner = v_uid THEN RETURN jsonb_build_object('success', false, 'error', '내 글은 신고할 수 없어요.'); END IF;
  INSERT INTO community_reports (target_type, target_id, user_id, reason) VALUES (p_target_type, p_id, v_uid, left(btrim(coalesce(p_reason, '')), 200))
  ON CONFLICT DO NOTHING;
  SELECT count(*) INTO v_n FROM community_reports WHERE target_type = p_target_type AND target_id = p_id;
  IF v_n >= 3 THEN
    IF p_target_type = 'thread' THEN UPDATE community_threads SET hidden = true WHERE id = p_id;
    ELSIF p_target_type = 'comment' THEN UPDATE community_comments SET hidden = true WHERE id = p_id;
    ELSE UPDATE community_posts SET hidden = true WHERE id = p_id;
    END IF;
  END IF;
  RETURN jsonb_build_object('success', true);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_thread_create(text, text, text, text, text), public.fn_community_thread_list(text, text, text, int, int),
  public.fn_community_thread_get(bigint), public.fn_community_comment_add(bigint, text), public.fn_community_accept(bigint, bigint),
  public.fn_community_delete(text, bigint), public.fn_community_report(text, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_thread_create(text, text, text, text, text), public.fn_community_thread_list(text, text, text, int, int),
  public.fn_community_thread_get(bigint), public.fn_community_comment_add(bigint, text), public.fn_community_accept(bigint, bigint),
  public.fn_community_delete(text, bigint), public.fn_community_report(text, bigint, text) TO authenticated;
