-- 수집 토큰 절약: 페이지 본문 해시가 지난번과 같으면 Claude 호출을 건너뜀. item_urls 는 그 페이지에서 나온 할인 상품 주소(건너뛸 때 last_seen 갱신용)
CREATE TABLE IF NOT EXISTS public.collector_page_cache (
  page_url  text PRIMARY KEY,
  hash      text NOT NULL,
  item_urls text[] NOT NULL DEFAULT '{}',
  updated   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.collector_page_cache ENABLE ROW LEVEL SECURITY; -- 정책 없음: service_role 만 접근
