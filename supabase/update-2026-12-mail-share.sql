-- Tasty Catering update (Dec 2026): only the main account sees the payment e-mails; other admins can view them only
-- while the main account switches on "其他管理员可以查看" on the 付款来信 page. Only the main account can use that switch.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Needs update-2026-12-payment-mail.sql first.
create or replace function public.can_see_mail() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_owner() or (public.is_admin() and exists (select 1 from public.docs
    where col = 'settings' and id = 'pmshare' and data ->> 'on' = 'true'));
$$;
revoke all on function public.can_see_mail() from public, anon;
grant execute on function public.can_see_mail() to authenticated;
drop policy if exists "admins read mail" on public.mail_store;
create policy "admins read mail" on public.mail_store for select to authenticated
  using ((select public.can_see_mail()) and public.is_active());
drop policy if exists "payment mail read" on public.docs;
create policy "payment mail read" on public.docs as restrictive for select to authenticated
  using (col <> 'paymail' or (select public.can_see_mail()));
drop policy if exists "payment mail share insert" on public.docs;
drop policy if exists "payment mail share update" on public.docs;
drop policy if exists "payment mail share delete" on public.docs;
create policy "payment mail share insert" on public.docs as restrictive for insert to authenticated
  with check (not (col = 'settings' and id = 'pmshare') or public.is_owner());
create policy "payment mail share update" on public.docs as restrictive for update to authenticated
  using (not (col = 'settings' and id = 'pmshare') or public.is_owner())
  with check (not (col = 'settings' and id = 'pmshare') or public.is_owner());
create policy "payment mail share delete" on public.docs as restrictive for delete to authenticated
  using (not (col = 'settings' and id = 'pmshare') or public.is_owner());
