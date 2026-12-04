-- 러닝 테이블 보안: RLS 가 꺼져 있어 anon 키만으로 전 회원의 러닝 기록·GPS 경로 조회/수정/삭제가 가능했다.
-- 읽기·쓰기는 모두 Cloud Functions(service_role, RLS 우회)와 SECURITY DEFINER 함수가 담당한다.
-- rides 와 같은 원칙: 로그인 사용자는 본인 행(+관리자) 조회만.
alter table public.activities enable row level security;
alter table public.run_activity_efforts enable row level security;

revoke all on public.activities, public.run_activity_efforts from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.activities, public.run_activity_efforts from authenticated;

drop policy if exists activities_select_own on public.activities;
create policy activities_select_own on public.activities
  for select to authenticated
  using (user_id = auth.uid() or public.fn_is_admin() or public.fn_is_sub_admin());

drop policy if exists run_activity_efforts_select_own on public.run_activity_efforts;
create policy run_activity_efforts_select_own on public.run_activity_efforts
  for select to authenticated
  using (user_id = auth.uid() or public.fn_is_admin() or public.fn_is_sub_admin());
