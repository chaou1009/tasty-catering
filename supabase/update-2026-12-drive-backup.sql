-- 每天自动备份到 Google Drive / daily backup to Google Drive
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. No existing record is changed.
-- Deploy the Edge Function "backup" as well (supabase/functions/backup/index.ts, "Verify JWT" OFF).
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- the time of the last change is set by the database (same as in update-2026-12-sync.sql): new photos are found by it
create or replace function public.docs_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.docs_touch();

-- all records without pictures, in the format of the app's own backup file
create or replace function public.backup_data() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('app', 'tasty-catering', 'kind', 'data', 'at', now(), 'data', coalesce((
    select jsonb_object_agg(col, d) from (
      select col, jsonb_object_agg(id, data) d from public.docs where col not in ('proofs', 'rcpimgs') group by col) x), '{}'::jsonb));
$$;

-- photos, proofs and full e-mails changed after (a, c, i), oldest first, about 6 MB at a time.
-- The last minute is left for the next time, so that a record still being saved is not skipped.
create or replace function public.backup_photos(a timestamptz, c text, i text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record; d jsonb; ks text[] := '{}'; ids text[] := '{}'; n int := 0; bytes bigint := 0; more boolean := false; nx jsonb;
begin
  for r in
    select * from (
      select x.updated_at as t, x.col as k, x.id as id, length(x.data::text) as len from public.docs x where x.col in ('proofs', 'rcpimgs')
      union all select s.at, 'mail_store', s.id, length(s.data::text) from public.mail_store s) q
    where (q.t, q.k, q.id) > (a, c, i) and q.t < now() - interval '1 minute'
    order by q.t, q.k, q.id
  loop
    if bytes > 6000000 or n >= 500 then more := true; exit; end if;
    ks := ks || r.k; ids := ids || r.id; n := n + 1; bytes := bytes + r.len;
    nx := jsonb_build_object('at', r.t, 'col', r.k, 'id', r.id);
  end loop;
  select jsonb_object_agg(z.k, z.o) into d from (
    select y.k, jsonb_object_agg(y.id, y.data) o from (
      select x.col as k, x.id, x.data from public.docs x join unnest(ks, ids) w(k, id) on x.col = w.k and x.id = w.id
      union all select 'mail_store', s.id, s.data from public.mail_store s join unnest(ks, ids) w(k, id) on w.k = 'mail_store' and s.id = w.id) y
    group by y.k) z;
  return jsonb_build_object('n', n, 'more', more, 'next', nx, 'data', d);
end $$;
revoke all on function public.backup_data(), public.backup_photos(timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.backup_data(), public.backup_photos(timestamptz, text, text) to service_role;

-- secret between the scheduler and the function (made here, never shown anywhere)
insert into public.private_kv (key, value)
  values ('backup_cron', to_jsonb(gen_random_uuid()::text || gen_random_uuid()::text))
  on conflict (key) do nothing;

-- every hour; the function copies once a day and does nothing until Google Drive is connected in the app
select cron.schedule('tasty-backup', '11 * * * *', $job$
  select net.http_post(
    url := 'https://ampvxotudslxdugegpqt.supabase.co/functions/v1/backup',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-key', (select value #>> '{}' from public.private_kv where key = 'backup_cron')),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 20000);
$job$);
