-- 중고랜드 선물 이벤트 보강 (2026-12-25): 시작 시각 이후 등록분만 실적 집계 + 기념품 200개 소진 시 마감
CREATE OR REPLACE FUNCTION public.fn_market_gift_start() RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$ SELECT timestamptz '2026-12-25 08:13:00+00' $$; -- 2026-12-25 17:13 KST

CREATE OR REPLACE FUNCTION public.fn_market_gift_count(p_uid uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM public.market_items WHERE user_id = p_uid AND created_at >= public.fn_market_gift_start();
$$;
REVOKE ALL ON FUNCTION public.fn_market_gift_count(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_market_gift_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.market_gift_requests; t integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.market_gift_requests WHERE user_id = auth.uid();
  SELECT coalesce(sum(qty), 0)::int INTO t FROM public.market_gift_requests;
  RETURN jsonb_build_object('count', public.fn_market_gift_count(auth.uid()), 'request', to_jsonb(r),
                            'total_qty', t, 'closed', t >= 200);
END; $$;

CREATE OR REPLACE FUNCTION public.fn_market_gift_apply(
  p_name text, p_phone text, p_zip text, p_address1 text, p_address2 text, p_size text, p_test boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c integer; q integer; r public.market_gift_requests; t integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다.' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_name),'') = '' OR coalesce(btrim(p_phone),'') = '' OR coalesce(btrim(p_zip),'') = ''
     OR coalesce(btrim(p_address1),'') = '' OR coalesce(btrim(p_address2),'') = '' THEN
    RAISE EXCEPTION '받으실 분 정보를 모두 입력해 주세요.';
  END IF;
  LOCK TABLE public.market_gift_requests IN SHARE ROW EXCLUSIVE MODE; -- 200개 한도 동시 신청 방지
  c := public.fn_market_gift_count(auth.uid());
  q := least(2, c / 5);
  IF p_test AND public.fn_is_admin() THEN q := greatest(q, 1); END IF;
  IF q < 1 THEN RAISE EXCEPTION '이벤트 시작(12/25 17:13) 이후 물건을 5개 이상 등록하면 신청할 수 있습니다. (현재 %개)', c; END IF;
  SELECT coalesce(sum(qty), 0)::int INTO t FROM public.market_gift_requests;
  SELECT * INTO r FROM public.market_gift_requests WHERE user_id = auth.uid() FOR UPDATE;
  IF FOUND THEN
    IF r.status <> 'REQUESTED' THEN RAISE EXCEPTION '배송 처리되어 수정할 수 없습니다.'; END IF;
    IF greatest(r.qty, q) > r.qty AND t + (greatest(r.qty, q) - r.qty) > 200 THEN
      RAISE EXCEPTION '기념품이 모두 소진되어 수량을 늘릴 수 없습니다.';
    END IF;
    UPDATE public.market_gift_requests SET name = btrim(p_name), phone = btrim(p_phone), zip_code = btrim(p_zip),
      address1 = btrim(p_address1), address2 = btrim(p_address2), size = p_size,
      qty = greatest(r.qty, q), item_count = c, updated_at = now()
      WHERE user_id = auth.uid();
  ELSE
    IF t >= 200 THEN RAISE EXCEPTION '기념품이 모두 소진되어 이벤트가 종료되었습니다.'; END IF;
    INSERT INTO public.market_gift_requests (user_id, name, phone, zip_code, address1, address2, size, qty, item_count)
      VALUES (auth.uid(), btrim(p_name), btrim(p_phone), btrim(p_zip), btrim(p_address1), btrim(p_address2), p_size, q, c);
  END IF;
  RETURN public.fn_market_gift_status();
END; $$;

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
                        count(*) FILTER (WHERE status = 'SOLD') sold
                 FROM public.market_items WHERE created_at >= public.fn_market_gift_start() GROUP BY user_id) c ON c.user_id = u.id
      LEFT JOIN public.market_gift_requests g ON g.user_id = u.id
      WHERE c.n > 0 OR g.user_id IS NOT NULL
    ) t), '[]'::jsonb);
END; $$;
