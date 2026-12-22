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

-- 3. The list of payment e-mails (collection "paymail") is for admins only.
drop policy if exists "payment mail admin only" on public.docs;
create policy "payment mail admin only" on public.docs as restrictive for all to authenticated
  using (col <> 'paymail' or public.is_admin())
  with check (col <> 'paymail' or public.is_admin());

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
-- weekly clean-up of old log lines (the e-mail copies are never deleted)
select cron.schedule('tasty-mail-clean', '17 19 * * 0', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  delete from public.mail_seen where ok and at < now() - interval '400 days';
$job$);
