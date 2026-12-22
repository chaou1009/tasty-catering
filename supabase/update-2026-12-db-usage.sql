-- Tasty Catering update (Dec 2026): lets the app show how full the database is (admins only, reads sizes, changes nothing).
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Needs update-2026-12-payment-mail.sql first. Total = all databases of the project, the way Supabase counts it.
create or replace function public.db_usage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare total bigint; parts jsonb;
begin
  if not (public.is_admin() and public.is_active()) then raise exception 'admins only'; end if;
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
