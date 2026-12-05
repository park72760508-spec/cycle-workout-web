-- 랭킹 프로필 팝업의 레벨 표시용: FTP·체중 원본은 내주지 않고 W/kg 값 하나만 반환.
-- 로그인 사용자만, 비공개(is_private) 회원은 본인 외에는 NULL.
create or replace function public.fn_user_wkg_level(p_user_id text)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select round((u.ftp / u.weight_kg)::numeric, 2)
  from public.users u
  where auth.uid() is not null
    and (u.firebase_uid = p_user_id or u.id::text = lower(p_user_id))
    and u.ftp > 0
    and u.weight_kg > 0
    and (not coalesce(u.is_private, false) or u.id = auth.uid())
  limit 1
$$;

revoke all on function public.fn_user_wkg_level(text) from public, anon;
grant execute on function public.fn_user_wkg_level(text) to authenticated;
