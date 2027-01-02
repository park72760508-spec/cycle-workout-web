-- 라운지 후기 자동 등록(2027-01-02): 라이딩 기록(rides)이 수집되면 community_posts 에 자동으로 올린다.
-- 수동 등록(fn_community_post_record)과 같은 자격(거리 1km 이상, 또는 워크아웃 훈련 10분 이상)·같은 필드.
-- 같은 사람·같은 날 시간이 비슷한(±max(5분,10%)) 후기가 이미 있으면 중복(STELVIO·Strava·Garmin 이중 저장)으로 보고 건너뛴다.
-- 삭제한 후기가 되살아나지 않도록 INSERT, 또는 UPDATE 로 '자격 없음 → 있음' 이 될 때만 동작.
CREATE OR REPLACE FUNCTION public.fn_auto_post_ride(r public.rides, p_created timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
  IF r.ride_date IS NULL OR r.ride_date < DATE '2027-01-02' THEN RETURN; END IF; -- 오늘(2027-01-02) 기록부터
  IF NOT (coalesce(r.distance_km, 0) >= 1 OR (nullif(btrim(r.workout_id), '') IS NOT NULL AND coalesce(r.duration_sec, 0) >= 600)) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM community_posts p
             WHERE p.user_id = r.user_id AND p.sport = 'cycle' AND p.activity_date = r.ride_date
               AND abs(coalesce(p.duration_sec, 0) - coalesce(r.duration_sec, 0)) <= greatest(300, coalesce(r.duration_sec, 0) * 0.1)) THEN
    RETURN;
  END IF;
  INSERT INTO community_posts (user_id, sport, ref_table, ref_id, title, activity_date, distance_km, duration_sec, elevation_gain_m, avg_speed_kmh, polyline, comment,
                               indoor, avg_watts, avg_hr, tss, intensity_factor, images, created_at)
  VALUES (r.user_id, 'cycle', 'rides', r.id, coalesce(nullif(btrim(r.title), ''), '라이딩'), r.ride_date, r.distance_km, r.duration_sec,
          r.elevation_gain_m, r.avg_speed_kmh, r.summary_polyline, '',
          (nullif(btrim(r.workout_id), '') IS NOT NULL), round(r.avg_watts)::int, r.avg_hr, r.tss, r.intensity_factor, '{}', p_created)
  ON CONFLICT (user_id, ref_table, ref_id) DO NOTHING;
END $fn$;

CREATE OR REPLACE FUNCTION public.trg_rides_auto_post() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $t$
DECLARE old_ok boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_ok := coalesce(OLD.distance_km, 0) >= 1 OR (nullif(btrim(OLD.workout_id), '') IS NOT NULL AND coalesce(OLD.duration_sec, 0) >= 600);
    IF old_ok THEN RETURN NEW; END IF;
  END IF;
  BEGIN
    PERFORM public.fn_auto_post_ride(NEW);
  EXCEPTION WHEN OTHERS THEN
    NULL; -- 후기 자동 등록 실패가 기록 저장을 막지 않게
  END;
  RETURN NEW;
END $t$;

DROP TRIGGER IF EXISTS rides_auto_post ON public.rides;
CREATE TRIGGER rides_auto_post AFTER INSERT OR UPDATE OF distance_km, duration_sec, workout_id ON public.rides
  FOR EACH ROW EXECUTE FUNCTION public.trg_rides_auto_post();

-- 오늘(2027-01-02) 이미 수집된 기록 — 수집 시각 순으로 올려 최신이 맨 위
DO $b$
DECLARE r public.rides;
BEGIN
  FOR r IN SELECT * FROM public.rides WHERE ride_date >= DATE '2027-01-02' ORDER BY created_at LOOP
    PERFORM public.fn_auto_post_ride(r, r.created_at);
  END LOOP;
END $b$;
