-- 커뮤니티 > 대회 신청: 국내 대회 정보 자동 수집(Claude) + 관리자 승인 + 접수 시작 알림
-- 흐름: pg_cron(매일 06:00 KST) → Edge Function race-collector → 수집 사이트(race_sources) 본문을 Claude 로 대회 목록 추출
--      → external_races(pending) → 관리자가 커뮤니티에서 승인 → 대회 목록(월별 카드)에 표시
-- Claude 키: 루트맵 메뉴 'API 인증키'에서 'Anthropic Claude' 항목으로 저장(Vault apikey_anthropic)
-- 모든 표는 RLS 켜고 정책 없음 — 읽기·쓰기는 아래 RPC(SECURITY DEFINER)로만.

INSERT INTO public.api_key_registry (name, label) VALUES ('anthropic', 'Anthropic Claude(대회 정보 수집)')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.race_sources (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  url         text NOT NULL UNIQUE CHECK (url ~ '^https?://'),
  sport       text NOT NULL DEFAULT 'all' CHECK (sport IN ('cycle', 'run', 'all')),
  enabled     boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_found  integer,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.external_races (
  id          bigserial PRIMARY KEY,
  sport       text NOT NULL CHECK (sport IN ('cycle', 'run')),
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  race_date   date NOT NULL,
  region      text NOT NULL DEFAULT '',
  reg_open    date,
  reg_close   date,
  url         text NOT NULL DEFAULT '',
  source_id   bigint REFERENCES public.race_sources(id) ON DELETE SET NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  dedupe_key  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid
);
CREATE INDEX IF NOT EXISTS external_races_list_idx ON public.external_races (race_date) WHERE status = 'approved';

CREATE TABLE IF NOT EXISTS public.race_alarms (
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  race_id     bigint NOT NULL REFERENCES public.external_races(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  PRIMARY KEY (user_id, race_id)
);

ALTER TABLE public.race_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_races ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_alarms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.race_sources, public.external_races, public.race_alarms FROM anon, authenticated;

-- 같은 대회 판별: 종목 + 대회일 + 이름(한글·영숫자만, 연도·회차 표기 제거)
CREATE OR REPLACE FUNCTION public._race_dedupe_key(p_sport text, p_date date, p_title text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT p_sport || '|' || p_date::text || '|' ||
         regexp_replace(regexp_replace(lower(coalesce(p_title, '')), '(19|20)\d{2}|제?\d+회', '', 'g'), '[^가-힣a-z0-9]', '', 'g');
$$;

-- 기본 수집 사이트(운영 중 관리자 화면에서 추가·삭제·끄기)
INSERT INTO public.race_sources (name, url, sport) VALUES
  ('러닝위키 마라톤 전체 일정', 'https://runningwikii.com/entry/2026-marathon-running-schedule/', 'run'),
  ('러닝위키 마라톤 일정 모음', 'https://runningwikii.com/entry/marathon-schedule-hub/', 'run'),
  ('자전거 대회 일정 정리(jab-guyver)', 'https://jab-guyver.co.kr/613', 'cycle')
ON CONFLICT (url) DO NOTHING;

-- ── 사용자 ─────────────────────────────────────────────
-- 승인된 다가오는 외부 대회 + 내 알림 여부
CREATE OR REPLACE FUNCTION public.fn_race_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.race_date, t.id) FROM (
      SELECT r.id, r.sport, r.title, r.race_date, r.region, r.reg_open, r.reg_close, r.url,
             EXISTS (SELECT 1 FROM race_alarms a WHERE a.race_id = r.id AND a.user_id = v_uid) AS alarm
      FROM external_races r
      WHERE r.status = 'approved' AND r.race_date >= current_date
      ORDER BY r.race_date, r.id LIMIT 400
    ) t), '[]'::jsonb));
END $$;

-- 접수 시작 알림 켜기/끄기(접수 시작일이 있는 대회만)
CREATE OR REPLACE FUNCTION public.fn_race_alarm_toggle(p_race_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '로그인이 필요합니다.'); END IF;
  IF EXISTS (SELECT 1 FROM race_alarms WHERE user_id = v_uid AND race_id = p_race_id) THEN
    DELETE FROM race_alarms WHERE user_id = v_uid AND race_id = p_race_id;
    RETURN jsonb_build_object('success', true, 'alarm', false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM external_races WHERE id = p_race_id AND status = 'approved' AND reg_open IS NOT NULL) THEN
    RETURN jsonb_build_object('success', false, 'error', '접수 시작일이 정해진 대회만 알림을 받을 수 있어요.');
  END IF;
  INSERT INTO race_alarms (user_id, race_id) VALUES (v_uid, p_race_id) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('success', true, 'alarm', true);
END $$;

-- 오늘 접수가 열려 있는 알림 대회(아직 보여주지 않은 것) — 돌려주면서 보여줌 처리
CREATE OR REPLACE FUNCTION public.fn_race_alarm_due()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_items jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false); END IF;
  WITH due AS (
    UPDATE race_alarms a SET notified_at = now()
    FROM external_races r
    WHERE a.user_id = v_uid AND a.race_id = r.id AND a.notified_at IS NULL AND r.status = 'approved'
      AND r.reg_open <= current_date AND coalesce(r.reg_close, r.race_date) >= current_date
    RETURNING r.id, r.title, r.race_date, r.reg_close, r.url
  )
  SELECT coalesce(jsonb_agg(row_to_json(due)::jsonb), '[]'::jsonb) INTO v_items FROM due;
  RETURN jsonb_build_object('success', true, 'items', v_items);
END $$;

-- ── 관리자 ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_race_admin_pending()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 볼 수 있습니다.'); END IF;
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(row_to_json(t)::jsonb ORDER BY t.race_date, t.id) FROM (
      SELECT r.id, r.sport, r.title, r.race_date, r.region, r.reg_open, r.reg_close, r.url, s.name AS source_name
      FROM external_races r LEFT JOIN race_sources s ON s.id = r.source_id
      WHERE r.status = 'pending' AND r.race_date >= current_date
      ORDER BY r.race_date, r.id LIMIT 200
    ) t), '[]'::jsonb));
END $$;

-- 승인/거절(승인 때 고친 값 p_patch: title, race_date, sport, region, reg_open, reg_close, url)
CREATE OR REPLACE FUNCTION public.fn_race_admin_review(p_id bigint, p_approve boolean, p_patch jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE p jsonb := coalesce(p_patch, '{}'::jsonb);
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  UPDATE external_races SET
    title     = coalesce(nullif(btrim(p->>'title'), ''), title),
    race_date = coalesce(nullif(p->>'race_date', '')::date, race_date),
    sport     = CASE WHEN p->>'sport' IN ('cycle', 'run') THEN p->>'sport' ELSE sport END,
    region    = coalesce(p->>'region', region),
    reg_open  = CASE WHEN p ? 'reg_open' THEN nullif(p->>'reg_open', '')::date ELSE reg_open END,
    reg_close = CASE WHEN p ? 'reg_close' THEN nullif(p->>'reg_close', '')::date ELSE reg_close END,
    url       = CASE WHEN coalesce(p->>'url', '') ~ '^https?://' THEN p->>'url' ELSE url END,
    status    = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    reviewed_at = now(), reviewed_by = auth.uid()
  WHERE id = p_id;
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- 승인했던 대회 내리기(목록에서 숨김)
CREATE OR REPLACE FUNCTION public.fn_race_admin_hide(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  UPDATE external_races SET status = 'rejected', reviewed_at = now(), reviewed_by = auth.uid() WHERE id = p_id;
  RETURN jsonb_build_object('success', FOUND);
END $$;

CREATE OR REPLACE FUNCTION public.fn_race_sources_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 볼 수 있습니다.'); END IF;
  RETURN jsonb_build_object('success', true,
    'claude_key', EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'apikey_anthropic'),
    'items', coalesce((SELECT jsonb_agg(row_to_json(s)::jsonb ORDER BY s.id) FROM race_sources s), '[]'::jsonb));
END $$;

-- 추가(p.id 없음) / 수정(p.id) — name, url, sport, enabled
CREATE OR REPLACE FUNCTION public.fn_race_source_save(p jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint := nullif(p->>'id', '')::bigint;
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  IF v_id IS NULL THEN
    IF coalesce(p->>'url', '') !~ '^https?://' THEN RETURN jsonb_build_object('success', false, 'error', '주소는 http(s):// 로 시작해야 합니다.'); END IF;
    INSERT INTO race_sources (name, url, sport)
    VALUES (left(coalesce(nullif(btrim(p->>'name'), ''), p->>'url'), 60), btrim(p->>'url'),
            CASE WHEN p->>'sport' IN ('cycle', 'run') THEN p->>'sport' ELSE 'all' END)
    ON CONFLICT (url) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', '이미 등록된 주소입니다.'); END IF;
  ELSE
    UPDATE race_sources SET
      name    = coalesce(left(nullif(btrim(p->>'name'), ''), 60), name),
      sport   = CASE WHEN p->>'sport' IN ('cycle', 'run', 'all') THEN p->>'sport' ELSE sport END,
      enabled = coalesce((p->>'enabled')::boolean, enabled)
    WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('success', true, 'id', v_id);
END $$;

CREATE OR REPLACE FUNCTION public.fn_race_source_delete(p_id bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT fn_is_admin() THEN RETURN jsonb_build_object('success', false, 'error', '관리자만 할 수 있습니다.'); END IF;
  DELETE FROM race_sources WHERE id = p_id;
  RETURN jsonb_build_object('success', FOUND);
END $$;

-- ── 수집 작업(Edge Function, service_role 전용) ─────────────────
-- p_items: [{title, sport, race_date, region, reg_open, reg_close, url}] — 지난 대회·형식 오류는 버리고 새 대회만 대기열에
CREATE OR REPLACE FUNCTION public.fn_race_ingest(p_source_id bigint, p_items jsonb, p_error text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE e jsonb; v_date date; v_sport text; v_new int := 0; v_title text; v_id bigint;
BEGIN
  FOR e IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) LOOP
    BEGIN
      v_date := (e->>'race_date')::date;
      v_sport := e->>'sport';
      v_title := left(btrim(coalesce(e->>'title', '')), 120);
      CONTINUE WHEN v_date IS NULL OR v_date < current_date OR v_date > current_date + 400 OR v_sport NOT IN ('cycle', 'run') OR v_title = '';
      INSERT INTO external_races (sport, title, race_date, region, reg_open, reg_close, url, source_id, dedupe_key)
      VALUES (v_sport, v_title, v_date, left(coalesce(e->>'region', ''), 40),
              nullif(e->>'reg_open', '')::date, nullif(e->>'reg_close', '')::date,
              CASE WHEN coalesce(e->>'url', '') ~ '^https?://' THEN left(e->>'url', 500) ELSE '' END,
              p_source_id, _race_dedupe_key(v_sport, v_date, v_title))
      ON CONFLICT (dedupe_key) DO NOTHING RETURNING id INTO v_id;
      IF v_id IS NOT NULL THEN v_new := v_new + 1; v_id := NULL; END IF;
    EXCEPTION WHEN others THEN CONTINUE; -- 날짜 형식 오류 등 한 건만 건너뜀
    END;
  END LOOP;
  UPDATE race_sources SET last_run_at = now(), last_found = v_new, last_error = left(p_error, 300) WHERE id = p_source_id;
  RETURN jsonb_build_object('success', true, 'new', v_new);
END $$;

REVOKE ALL ON FUNCTION public.fn_race_list(), public.fn_race_alarm_toggle(bigint), public.fn_race_alarm_due(),
  public.fn_race_admin_pending(), public.fn_race_admin_review(bigint, boolean, jsonb), public.fn_race_admin_hide(bigint),
  public.fn_race_sources_list(), public.fn_race_source_save(jsonb), public.fn_race_source_delete(bigint),
  public.fn_race_ingest(bigint, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_race_list(), public.fn_race_alarm_toggle(bigint), public.fn_race_alarm_due(),
  public.fn_race_admin_pending(), public.fn_race_admin_review(bigint, boolean, jsonb), public.fn_race_admin_hide(bigint),
  public.fn_race_sources_list(), public.fn_race_source_save(jsonb), public.fn_race_source_delete(bigint) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_race_ingest(bigint, jsonb, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fn_race_ingest(bigint, jsonb, text) TO service_role;

-- 매일 06:00 KST(21:00 UTC) 수집 — 인증은 중고랜드 배송 조회와 같은 cron 비밀값(x-cron-secret)
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'race-collector-daily';
SELECT cron.schedule('race-collector-daily', '0 21 * * *', $cmd$
  SELECT net.http_post(
    url := 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/race-collector',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'market_cron_auth_token' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
$cmd$);
