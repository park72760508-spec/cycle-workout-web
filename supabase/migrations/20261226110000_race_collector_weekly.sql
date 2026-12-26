-- 대회 수집을 매일 → 매주 월요일 06:00 KST(일요일 21:00 UTC)로
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'race-collector-daily';
SELECT cron.schedule('race-collector-daily', '0 21 * * 0', $cmd$
  SELECT net.http_post(
    url := 'https://eacrwhtbdqanaxpicqsm.supabase.co/functions/v1/race-collector',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'market_cron_auth_token' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000
  );
$cmd$);
