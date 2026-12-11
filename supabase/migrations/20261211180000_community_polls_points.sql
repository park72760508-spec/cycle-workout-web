-- 커뮤니티 허브 4단계: 오늘의 질문(투표, 관리자 작성) + 활동 점수·뱃지(기존 활동에서 계산, 별도 테이블 없음)
-- 모든 읽기·쓰기는 RPC(SECURITY DEFINER)로만 — 테이블은 RLS 켜고 정책 없음.

CREATE TABLE IF NOT EXISTS public.community_polls (
  id         bigserial PRIMARY KEY,
  question   text NOT NULL CHECK (char_length(question) BETWEEN 2 AND 80),
  options    jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 4),
  closes_at  timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.community_poll_votes (
  poll_id    bigint NOT NULL REFERENCES public.community_polls(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  option_idx integer NOT NULL CHECK (option_idx BETWEEN 0 AND 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, user_id)
);

ALTER TABLE public.community_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_poll_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_polls, public.community_poll_votes FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.community_polls_id_seq FROM anon, authenticated;

-- 진행 중인 가장 최근 투표(없으면 poll=null). is_admin 은 관리자 작성 버튼 표시용.
CREATE OR REPLACE FUNCTION public.fn_community_poll_today()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_poll record;
  v_counts jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT * INTO v_poll FROM community_polls WHERE closes_at > now() ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', true, 'poll', NULL, 'is_admin', public.fn_is_admin()); END IF;
  SELECT coalesce(jsonb_agg(coalesce(c.n, 0) ORDER BY g.i), '[]'::jsonb) INTO v_counts
  FROM generate_series(0, jsonb_array_length(v_poll.options) - 1) AS g(i)
  LEFT JOIN (SELECT option_idx, count(*) AS n FROM community_poll_votes WHERE poll_id = v_poll.id GROUP BY option_idx) c ON c.option_idx = g.i;
  RETURN jsonb_build_object('success', true, 'is_admin', public.fn_is_admin(), 'poll', jsonb_build_object(
    'id', v_poll.id, 'question', v_poll.question, 'options', v_poll.options, 'closes_at', v_poll.closes_at,
    'counts', v_counts,
    'my_vote', (SELECT option_idx FROM community_poll_votes WHERE poll_id = v_poll.id AND user_id = v_uid)));
END $$;

-- 투표(1인 1표, 마감 전 한 번만 — 바꾸기 불가)
CREATE OR REPLACE FUNCTION public.fn_community_poll_vote(p_poll_id bigint, p_idx int)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_poll record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT * INTO v_poll FROM community_polls WHERE id = p_poll_id AND closes_at > now();
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', '마감되었거나 없는 투표예요.'); END IF;
  IF p_idx IS NULL OR p_idx < 0 OR p_idx >= jsonb_array_length(v_poll.options) THEN
    RETURN jsonb_build_object('success', false, 'error', '선택지를 확인해 주세요.');
  END IF;
  INSERT INTO community_poll_votes (poll_id, user_id, option_idx) VALUES (p_poll_id, v_uid, p_idx) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('success', true);
END $$;

-- 관리자: 오늘의 질문 올리기. p_days = 마감까지 일수(1~14)
CREATE OR REPLACE FUNCTION public.fn_community_poll_create(p_question text, p_options jsonb, p_days int DEFAULT 1)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := btrim(coalesce(p_question, ''));
  v_opts jsonb;
  v_id bigint;
BEGIN
  IF v_uid IS NULL OR NOT public.fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 올릴 수 있어요.'); END IF;
  IF char_length(v_q) < 2 OR char_length(v_q) > 80 THEN RETURN jsonb_build_object('success', false, 'error', '질문은 2~80자로 적어 주세요.'); END IF;
  IF jsonb_typeof(p_options) <> 'array' THEN RETURN jsonb_build_object('success', false, 'error', '선택지를 확인해 주세요.'); END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(left(btrim(x), 40))), '[]'::jsonb) INTO v_opts
  FROM jsonb_array_elements_text(p_options) AS x WHERE btrim(x) <> '';
  IF jsonb_array_length(v_opts) < 2 OR jsonb_array_length(v_opts) > 4 THEN
    RETURN jsonb_build_object('success', false, 'error', '선택지는 2~4개로 적어 주세요.');
  END IF;
  INSERT INTO community_polls (question, options, closes_at, created_by)
  VALUES (v_q, v_opts, now() + make_interval(days => greatest(1, least(coalesce(p_days, 1), 14))), v_uid)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

-- 관리자: 진행 중인 투표 바로 마감
CREATE OR REPLACE FUNCTION public.fn_community_poll_close(p_poll_id bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있어요.'); END IF;
  UPDATE community_polls SET closes_at = now() WHERE id = p_poll_id AND closes_at > now();
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- 내 활동 점수·뱃지: 자랑 카드 5 + 글 5 + 댓글 1 + 받은 박수 1(최대 100점까지만 인정). 뱃지: 새내기 0 · 단골 10 · 에이스 50 · 레전드 150
CREATE OR REPLACE FUNCTION public.fn_community_my_stats()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rec int; v_thr int; v_cm int; v_cl int; v_pts int;
  v_badge text; v_next int; v_next_name text; v_floor int;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  SELECT count(*) INTO v_rec FROM community_posts WHERE user_id = v_uid AND NOT hidden;
  SELECT count(*) INTO v_thr FROM community_threads WHERE user_id = v_uid AND NOT hidden;
  SELECT count(*) INTO v_cm FROM community_comments WHERE user_id = v_uid AND NOT hidden;
  SELECT least(coalesce(sum(clap_count), 0), 100)::int INTO v_cl FROM community_posts WHERE user_id = v_uid AND NOT hidden;
  v_pts := v_rec * 5 + v_thr * 5 + v_cm + v_cl;
  IF v_pts >= 150 THEN v_badge := '레전드'; v_floor := 150; v_next := NULL; v_next_name := NULL;
  ELSIF v_pts >= 50 THEN v_badge := '에이스'; v_floor := 50; v_next := 150; v_next_name := '레전드';
  ELSIF v_pts >= 10 THEN v_badge := '단골'; v_floor := 10; v_next := 50; v_next_name := '에이스';
  ELSE v_badge := '새내기'; v_floor := 0; v_next := 10; v_next_name := '단골';
  END IF;
  RETURN jsonb_build_object('success', true, 'points', v_pts, 'badge', v_badge, 'floor', v_floor, 'next_at', v_next, 'next_badge', v_next_name,
    'records', v_rec, 'threads', v_thr, 'comments', v_cm, 'claps', v_cl);
END $$;

REVOKE ALL ON FUNCTION public.fn_community_poll_today(), public.fn_community_poll_vote(bigint, int), public.fn_community_poll_create(text, jsonb, int),
  public.fn_community_poll_close(bigint), public.fn_community_my_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_community_poll_today(), public.fn_community_poll_vote(bigint, int), public.fn_community_poll_create(text, jsonb, int),
  public.fn_community_poll_close(bigint), public.fn_community_my_stats() TO authenticated;
