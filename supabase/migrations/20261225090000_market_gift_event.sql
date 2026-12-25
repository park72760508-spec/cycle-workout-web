-- 중고랜드 "내 물건 등록하고 선물받기" 이벤트 (2026-12-25)
-- 5개 등록 → 기념품 신청 가능(1개), 10개 등록 → 2개. 계정당 1건, 발송 전까지 본인 수정·취소.
CREATE TABLE IF NOT EXISTS public.market_gift_requests (
  user_id     uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  name        text NOT NULL,
  phone       text NOT NULL,
  zip_code    text NOT NULL,
  address1    text NOT NULL,
  address2    text NOT NULL,
  size        text NOT NULL CHECK (size IN ('XS','S','M','L')),
  qty         integer NOT NULL CHECK (qty BETWEEN 1 AND 2),
  item_count  integer NOT NULL,
  status      text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','SHIPPED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz,
  shipped_at  timestamptz
);
ALTER TABLE public.market_gift_requests ENABLE ROW LEVEL SECURITY; -- 정책 없음: 아래 RPC로만 접근

CREATE OR REPLACE FUNCTION public.fn_market_gift_count(p_uid uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.market_items WHERE user_id = p_uid;
$$;
REVOKE ALL ON FUNCTION public.fn_market_gift_count(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_market_gift_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.market_gift_requests;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.market_gift_requests WHERE user_id = auth.uid();
  RETURN jsonb_build_object('count', public.fn_market_gift_count(auth.uid()), 'request', to_jsonb(r));
END; $$;

CREATE OR REPLACE FUNCTION public.fn_market_gift_apply(
  p_name text, p_phone text, p_zip text, p_address1 text, p_address2 text, p_size text, p_test boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; q integer; r public.market_gift_requests;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_name),'') = '' OR coalesce(btrim(p_phone),'') = '' OR coalesce(btrim(p_zip),'') = ''
     OR coalesce(btrim(p_address1),'') = '' OR coalesce(btrim(p_address2),'') = '' THEN
    RAISE EXCEPTION '받으실 분 정보를 모두 입력해 주세요.';
  END IF;
  c := public.fn_market_gift_count(auth.uid());
  q := least(2, c / 5);
  IF p_test AND public.fn_is_admin() THEN q := greatest(q, 1); END IF; -- 관리자 신청 테스트
  IF q < 1 THEN RAISE EXCEPTION '물건을 5개 이상 등록하면 신청할 수 있습니다. (현재 %개)', c; END IF;
  SELECT * INTO r FROM public.market_gift_requests WHERE user_id = auth.uid() FOR UPDATE;
  IF FOUND THEN
    IF r.status <> 'REQUESTED' THEN RAISE EXCEPTION '배송 처리되어 수정할 수 없습니다.'; END IF;
    UPDATE public.market_gift_requests SET name = btrim(p_name), phone = btrim(p_phone), zip_code = btrim(p_zip),
      address1 = btrim(p_address1), address2 = btrim(p_address2), size = p_size,
      qty = greatest(r.qty, q), item_count = c, updated_at = now() -- 등록을 더 해서 10개가 되면 2개로 올라간다
      WHERE user_id = auth.uid();
  ELSE
    INSERT INTO public.market_gift_requests (user_id, name, phone, zip_code, address1, address2, size, qty, item_count)
      VALUES (auth.uid(), btrim(p_name), btrim(p_phone), btrim(p_zip), btrim(p_address1), btrim(p_address2), p_size, q, c);
  END IF;
  RETURN public.fn_market_gift_status();
END; $$;

CREATE OR REPLACE FUNCTION public.fn_market_gift_cancel()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.market_gift_requests WHERE user_id = auth.uid() AND status = 'REQUESTED';
END; $$;

-- 관리자: 중고랜드 등록 실적(1개 이상 등록한 회원 + 신청자) 전체
CREATE OR REPLACE FUNCTION public.fn_admin_market_gift_list()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_is_admin() THEN RAISE EXCEPTION '관리자만 조회할 수 있습니다.' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(x ORDER BY (x->>'item_count')::int DESC, x->>'name')
    FROM (
      SELECT jsonb_build_object(
        'user_id', u.id, 'name', u.name, 'contact', coalesce(u.contact, u.phone),
        'item_count', coalesce(c.n, 0), 'on_sale', coalesce(c.on_sale, 0), 'sold', coalesce(c.sold, 0),
        'request', to_jsonb(g)) AS x
      FROM public.users u
      LEFT JOIN (SELECT user_id, count(*) n, count(*) FILTER (WHERE status = 'ON_SALE') on_sale,
                        count(*) FILTER (WHERE status = 'SOLD') sold FROM public.market_items GROUP BY user_id) c ON c.user_id = u.id
      LEFT JOIN public.market_gift_requests g ON g.user_id = u.id
      WHERE c.n > 0 OR g.user_id IS NOT NULL
    ) t), '[]'::jsonb);
END; $$;

CREATE OR REPLACE FUNCTION public.fn_admin_market_gift_ship(p_user uuid, p_shipped boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.fn_is_admin() THEN RAISE EXCEPTION '관리자만 처리할 수 있습니다.' USING ERRCODE = '42501'; END IF;
  UPDATE public.market_gift_requests SET status = CASE WHEN p_shipped THEN 'SHIPPED' ELSE 'REQUESTED' END,
    shipped_at = CASE WHEN p_shipped THEN now() ELSE NULL END WHERE user_id = p_user;
END; $$;

REVOKE ALL ON FUNCTION public.fn_market_gift_status(), public.fn_market_gift_cancel(), public.fn_admin_market_gift_list() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_market_gift_apply(text,text,text,text,text,text,boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_admin_market_gift_ship(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_market_gift_status(), public.fn_market_gift_cancel(), public.fn_admin_market_gift_list() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_market_gift_apply(text,text,text,text,text,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_market_gift_ship(uuid, boolean) TO authenticated;
