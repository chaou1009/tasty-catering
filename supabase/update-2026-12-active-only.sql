-- Tasty Catering update (Dec 2026): a deactivated or deleted account loses access at once.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Before this, a deactivated person could keep working for up to an hour (until their login token expired).

-- true only for a signed-in account that still exists and is not deactivated
create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.users u
                 where u.id = auth.uid()
                   and u.deleted_at is null
                   and (u.banned_until is null or u.banned_until < now()));
$$;
grant execute on function public.is_active() to authenticated;

-- An extra rule on top of all existing ones: every read and write needs an active account.
drop policy if exists "active accounts only" on public.docs;
create policy "active accounts only" on public.docs as restrictive for all to authenticated
  using (public.is_active()) with check (public.is_active());
