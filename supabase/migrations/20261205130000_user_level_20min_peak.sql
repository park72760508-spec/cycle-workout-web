-- 레벨 표시 기준 변경: 프로필 FTP → 랭킹보드 20분 파워 W/kg (user_ranking_metrics.peak_20min_wkg).
-- 기록이 없으면 NULL(클라이언트가 프로필 값으로 대체). 권한·비공개 처리는 이전과 동일.
create or replace function public.fn_user_wkg_level(p_user_id text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select m.peak_20min_wkg
  from public.users u
  join public.user_ranking_metrics m on m.user_id = u.id
  where auth.uid() is not null
    and (u.firebase_uid = p_user_id or u.id::text = lower(p_user_id))
    and m.peak_20min_wkg > 0
    and (not coalesce(u.is_private, false) or u.id = auth.uid())
  limit 1
$$;

revoke all on function public.fn_user_wkg_level(text) from public, anon;
grant execute on function public.fn_user_wkg_level(text) to authenticated;
