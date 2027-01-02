-- 후기 목록·피드에 인도어 워크아웃 그래프/달성도용 필드 추가(2027-01-02): 원본 기록의 workout_id·ftp_at_time·구간 평균 파워
DO $mig$
DECLARE
  f text; d text; n text;
BEGIN
  FOREACH f IN ARRAY ARRAY['fn_community_review_list', 'fn_community_feed'] LOOP
    d := pg_get_functiondef(('public.' || f)::regproc);
    n := replace(d, 'p.indoor, p.avg_watts,', 'p.indoor, rr.workout_id AS workout_id, rr.ftp_at_time AS ftp_at_time, rr.segment_avg_watts_json AS segment_avg_watts, p.avg_watts,');
    IF n = d THEN RAISE EXCEPTION '% 필드 치환 실패', f; END IF;
    d := n;
    n := replace(d, 'LEFT JOIN users u ON u.id = p.user_id', 'LEFT JOIN users u ON u.id = p.user_id' || E'\n      LEFT JOIN rides rr ON p.ref_table = ''rides'' AND rr.id = p.ref_id');
    IF n = d THEN RAISE EXCEPTION '% 조인 치환 실패', f; END IF;
    EXECUTE n;
  END LOOP;
END
$mig$;
