alter table public.open_rides add column if not exists is_personal_session boolean not null default false;
