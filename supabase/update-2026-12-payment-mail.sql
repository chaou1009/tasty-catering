-- Tasty Catering update (Dec 2026): payment e-mails from Gmail are copied into the system automatically.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Deploy the Edge Function "mail" as well (supabase/functions/mail/index.ts, "Verify JWT" OFF).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1. Full copies of payment e-mails (text, layout, attachments). Only admins can read them; only the server writes.
create table if not exists public.mail_store (
  id   text primary key,
  data jsonb not null,
  at   timestamptz not null default now()
);
alter table public.mail_store enable row level security;
drop policy if exists "admins read mail" on public.mail_store;
create policy "admins read mail" on public.mail_store for select to authenticated
  using (public.is_admin() and public.is_active());

-- 2. Which messages were already checked. No policies: only the server uses it.
create table if not exists public.mail_seen (
  id     text primary key,
  ok     boolean not null default true,
  tries  int not null default 0,
  result text,
  at     timestamptz not null default now()
);
alter table public.mail_seen enable row level security;

-- 3. The list of payment e-mails (collection "paymail"): admins can read it, only the main account (owner) can
--    change it, and nobody can really delete a record: "delete" in the app only hides it. The server removes it 15 days later (6).
--    The owner is the earliest admin account (same rule as Settings → Staff accounts).
insert into public.private_kv (key, value)
  select 'owner', jsonb_build_object('email', lower(u.email), 'delegates', '[]'::jsonb)
  from auth.users u join public.staff_roles r on lower(r.email) = lower(u.email) and r.role = 'admin'
  where u.deleted_at is null order by u.created_at limit 1
  on conflict (key) do nothing;
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() and exists (select 1 from public.private_kv
    where key = 'owner' and lower(value ->> 'email') = lower(auth.jwt() ->> 'email'));
$$;
grant execute on function public.is_owner() to authenticated;
drop policy if exists "payment mail admin only" on public.docs;
drop policy if exists "payment mail read"   on public.docs;
drop policy if exists "payment mail insert" on public.docs;
drop policy if exists "payment mail update" on public.docs;
drop policy if exists "payment mail delete" on public.docs;
create policy "payment mail read" on public.docs as restrictive for select to authenticated
  using (col <> 'paymail' or public.is_admin());
create policy "payment mail insert" on public.docs as restrictive for insert to authenticated
  with check (col <> 'paymail' or public.is_owner());
create policy "payment mail update" on public.docs as restrictive for update to authenticated
  using (col <> 'paymail' or public.is_owner()) with check (col <> 'paymail' or public.is_owner());
create policy "payment mail delete" on public.docs as restrictive for delete to authenticated
  using (col <> 'paymail');

-- 4. Secret between the scheduler and the function (made here, never shown anywhere).
insert into public.private_kv (key, value)
  values ('mail_cron', to_jsonb(gen_random_uuid()::text || gen_random_uuid()::text))
  on conflict (key) do nothing;

-- 5. Check the mailbox every 2 minutes, day and night. Does nothing until Gmail is connected in the app.
select cron.schedule('tasty-mail', '*/2 * * * *', $job$
  select net.http_post(
    url := 'https://ampvxotudslxdugegpqt.supabase.co/functions/v1/mail',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-key', (select value #>> '{}' from public.private_kv where key = 'mail_cron')),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 20000);
$job$);
-- weekly clean-up of old log lines (does not touch the e-mail copies)
select cron.schedule('tasty-mail-clean', '17 19 * * 0', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  delete from public.mail_seen where ok and at < now() - interval '400 days';
$job$);

-- 6. E-mails in "Deleted" are removed for good after 15 days, with their attachments (checked every hour).
create or replace function public.purge_deleted_mail() returns void
language sql security definer set search_path = public as $$
  with gone as (
    delete from public.docs
    where col = 'paymail' and jsonb_typeof(data -> 'del' -> 'at') = 'number'
      and (data -> 'del' ->> 'at')::numeric < extract(epoch from now() - interval '15 days') * 1000
    returning id)
  delete from public.mail_store s using gone where s.id = gone.id;
$$;
revoke all on function public.purge_deleted_mail() from public, anon, authenticated;
select cron.schedule('tasty-mail-purge', '23 * * * *', 'select public.purge_deleted_mail()');

-- 7. Other admins can view payment e-mails only while the main account allows it (switch on the 付款来信 page).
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
