-- 라이딩 칼로리(kcal) 수집(2026-12-29): Strava(detail.calories)·Garmin(activeKilocalories+bmrKilocalories) 값을 저장하고 내 기록 RPC 로 내려준다.
ALTER TABLE public.rides ADD COLUMN IF NOT EXISTS calories numeric(8,1);
COMMENT ON COLUMN public.rides.calories IS '소모 칼로리 kcal — Strava/Garmin 제공값. 없으면 화면에서 kilojoules 로 대체';

DO $mig$
DECLARE
  d text := pg_get_functiondef('public.fn_my_ride_logs'::regproc);
  n text;
BEGIN
  n := replace(d, 'r.kilojoules, r.earned_points', 'r.kilojoules, r.calories, r.earned_points');
  IF n = d THEN RAISE EXCEPTION 'fn_my_ride_logs 치환 실패'; END IF;
  EXECUTE n;
END
$mig$;
