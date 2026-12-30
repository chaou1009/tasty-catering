-- 员工管理（考勤、加班、KPI）/ staff management: attendance, overtime, KPI
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. No existing record is changed.
-- Needs update-2026-12-payment-mail.sql first (is_owner).
-- Staff management records are the collections whose name starts with "hr". Only the main account may see or change them,
-- and the admins the main account ticks in Settings → 员工账号 (settings/admhide, by[email].hr). Staff and chefs never can.
create or replace function public.hr_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_active() and (public.is_owner() or (public.is_admin() and coalesce(
    (select data -> 'by' -> lower(auth.jwt() ->> 'email') ->> 'hr' from public.docs where col = 'settings' and id = 'admhide'), '') = 'true'));
$$;
revoke all on function public.hr_ok() from public, anon;
grant execute on function public.hr_ok() to authenticated;

-- restrictive: comes on top of the rules that are already there
drop policy if exists "hr only" on public.docs;
create policy "hr only" on public.docs as restrictive for all to authenticated
  using (left(col, 2) <> 'hr' or (select public.hr_ok()))
  with check (left(col, 2) <> 'hr' or (select public.hr_ok()));

-- the ticks themselves can be changed only by the main account (same rules as in update-2026-12-admin-hide.sql)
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
