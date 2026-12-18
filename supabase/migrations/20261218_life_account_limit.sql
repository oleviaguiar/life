-- LIFE: reserve at most ten Supabase Auth accounts, including existing and unconfirmed accounts.
-- Review the existing life_data schema and policies before applying.
-- Install with new registration closed; enable it only after Auth and email delivery are verified.
begin;

-- Serializes installation with any concurrent Auth user inserts/deletes.
lock table auth.users in share row exclusive mode;

create schema if not exists life_internal;
revoke all on schema life_internal from public, anon, authenticated;
create table if not exists life_internal.account_quota (
  singleton boolean primary key default true check (singleton),
  occupied integer not null check (occupied between 0 and 10),
  signup_enabled boolean not null default false
);
alter table life_internal.account_quota enable row level security;
revoke all on table life_internal.account_quota from public, anon, authenticated;

-- Count existing Auth accounts without modifying their records or credentials.
do $$
declare total integer;
begin
  select count(*)::integer into total from auth.users;
  if total > 10 then
    raise exception 'LIFE currently has more than 10 Auth users. Review the count before applying the limit.';
  end if;
  insert into life_internal.account_quota(singleton,occupied,signup_enabled)
    values (true,total,false)
    on conflict (singleton) do update set occupied=excluded.occupied,signup_enabled=false;
end;
$$;

create or replace function life_internal.track_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if TG_OP = 'INSERT' then
    -- A single row update is atomic: concurrent signups wait for the previous
    -- transaction and re-check the predicate, so two cannot claim the last slot.
    update life_internal.account_quota
    set occupied = occupied + 1
    where singleton and signup_enabled and occupied < 10;
    if not found then
      raise exception using errcode='P0001', message='LIFE_SIGNUP_UNAVAILABLE';
    end if;
    -- Initialize new accounts server-side; no data is copied from another account or device.
    insert into public.life_data(user_id, data, updated_at)
      values (
        NEW.id,
        pg_catalog.jsonb_build_object('state',pg_catalog.jsonb_build_object(
          'tasks','[]'::jsonb,'projects','[]'::jsonb,'money','[]'::jsonb,'lists','[]'::jsonb
        )),
        pg_catalog.now()
      )
      on conflict (user_id) do nothing;
    return NEW;
  elsif TG_OP = 'DELETE' then
    update life_internal.account_quota set occupied=occupied-1 where singleton and occupied>0;
    if not found then
      raise exception 'LIFE account quota inconsistent; contact administrator';
    end if;
    return OLD;
  end if;
  return null;
end;
$$;
revoke all on function life_internal.track_auth_user() from public, anon, authenticated;

drop trigger if exists life_reserve_account on auth.users;
create trigger life_reserve_account
  after insert or delete on auth.users
  for each row execute function life_internal.track_auth_user();

-- The unauthenticated UI may read only the aggregate number of available slots,
-- never identities, email addresses, or contents of accounts. NULL means closed.
create or replace function public.life_signup_capacity()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when signup_enabled then 10-occupied else null end
  from life_internal.account_quota where singleton
$$;
revoke all on function public.life_signup_capacity() from public;
grant execute on function public.life_signup_capacity() to anon, authenticated;

-- Add an independent restrictive policy so broader legacy permissive policies
-- cannot expose another account's data. Preserve existing users and records.
alter table public.life_data enable row level security;
drop policy if exists life_account_isolation on public.life_data;
create policy life_account_isolation on public.life_data
  as restrictive for all to authenticated
  using ((select auth.uid())=user_id)
  with check ((select auth.uid())=user_id);

-- Explicit owner-only policies cover the three operations the application needs.
drop policy if exists life_owner_select on public.life_data;
create policy life_owner_select on public.life_data for select to authenticated
  using ((select auth.uid())=user_id);
drop policy if exists life_owner_insert on public.life_data;
create policy life_owner_insert on public.life_data for insert to authenticated
  with check ((select auth.uid())=user_id);
drop policy if exists life_owner_update on public.life_data;
create policy life_owner_update on public.life_data for update to authenticated
  using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);

-- An anonymous browser must never read or write user data.
revoke all on table public.life_data from public, anon;
grant select,insert,update on table public.life_data to authenticated;

commit;

-- Deliberately not activated here. Once email confirmation and SMTP are tested:
-- update life_internal.account_quota set signup_enabled=true where singleton;
-- To close registration without affecting existing accounts:
-- update life_internal.account_quota set signup_enabled=false where singleton;
