-- Tasty Catering update (Dec 2026): the main account can hide profit, the AI balance and the database size from the other
-- admins (Settings → 员工账号). This makes sure that only the main account can use those switches, and stops the database
-- from telling other admins its size while that is hidden.
-- It also keeps the time each account last used the app, shown only to the main account (Settings → 员工账号).
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. Changes no records.
-- Needs update-2026-12-payment-mail.sql first. Run it after update-2026-12-db-usage.sql.
drop policy if exists "admin hide insert" on public.docs;
drop policy if exists "admin hide update" on public.docs;
drop policy if exists "admin hide delete" on public.docs;
create policy "admin hide insert" on public.docs as restrictive for insert to authenticated
  with check (not (col = 'settings' and id = 'admhide') or public.is_owner());
create policy "admin hide update" on public.docs as restrictive for update to authenticated
  using (not (col = 'settings' and id = 'admhide') or public.is_owner())
  with check (not (col = 'settings' and id = 'admhide') or public.is_owner());
create policy "admin hide delete" on public.docs as restrictive for delete to authenticated
  using (not (col = 'settings' and id = 'admhide') or public.is_owner());

create or replace function public.db_usage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare total bigint; parts jsonb;
begin
  if not (public.is_admin() and public.is_active()) then raise exception 'admins only'; end if;
  if not public.is_owner() and exists (select 1 from public.docs
    where col = 'settings' and id = 'admhide' and data ->> 'db' = 'true') then raise exception 'hidden'; end if;
  select sum(pg_database_size(oid)) into total from pg_database;
  select jsonb_object_agg(k, b) into parts from (
    select k, sum(b)::bigint b from (
      select case col when 'paymail' then 'mail' when 'proofs' then 'proofs' when 'rcpimgs' then 'receipts' else 'data' end k,
             pg_column_size(data)::bigint b from public.docs
      union all select 'mail', pg_column_size(data) from public.mail_store) x
    group by k) y;
  return jsonb_build_object('total', total, 'parts', coalesce(parts, '{}'::jsonb));
end $$;
revoke all on function public.db_usage() from public, anon;
grant execute on function public.db_usage() to authenticated;

-- time of last use: one line per account, only the newest time. No policies: nobody can read or write the table directly.
create table if not exists public.staff_seen (uid uuid primary key references auth.users(id) on delete cascade, at timestamptz not null default now());
alter table public.staff_seen enable row level security;
create or replace function public.seen_touch() returns void
language sql volatile security definer set search_path = public as $$
  insert into public.staff_seen (uid, at) select auth.uid(), now() where public.is_active()
  on conflict (uid) do update set at = excluded.at where staff_seen.at < now() - interval '1 minute';
$$;
create or replace function public.seen_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() and public.is_active()) then raise exception 'owner only'; end if;
  return coalesce((select jsonb_object_agg(uid, floor(extract(epoch from at) * 1000)) from public.staff_seen), '{}'::jsonb);
end $$;
revoke all on function public.seen_touch(), public.seen_list() from public, anon;
grant execute on function public.seen_touch(), public.seen_list() to authenticated;
