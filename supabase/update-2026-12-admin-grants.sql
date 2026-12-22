-- 每位管理员分开授权（设置 → 员工账号 → 授权其他管理员）
-- Per-admin permissions. Run update-2026-12-admin-hide.sql before this one (once). Safe to run again; no records are changed.
-- 这里只更新「数据库用量」的检查，让它看每位管理员自己的打勾。
create or replace function public.db_usage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare total bigint; parts jsonb;
begin
  if not (public.is_admin() and public.is_active()) then raise exception 'admins only'; end if;
  -- a tick for this admin wins; without one, the older switch for all admins decides
  if not public.is_owner() and not coalesce((select coalesce(
      (data -> 'by' -> lower(auth.jwt() ->> 'email') ->> 'db')::boolean, data ->> 'db' is distinct from 'true')
    from public.docs where col = 'settings' and id = 'admhide'), true) then raise exception 'hidden'; end if;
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
