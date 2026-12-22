-- Tasty Catering update (Dec 2026): old records can be saved to a file and then removed from the database
-- (Settings → 账号和备份 → 旧资料档案). Only the main account can use it.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. Running this removes nothing.
-- Needs update-2026-12-payment-mail.sql first.

create or replace function public.archive_check() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_owner() and public.is_active()) then raise exception 'owner only'; end if;
end $$;

-- sizes of the big records (photos, full e-mails), so that the app can fetch them in small portions
create or replace function public.archive_index() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.archive_check();
  return coalesce((select jsonb_agg(jsonb_build_array(c, id, b)) from (
    select col c, id, pg_column_size(data) b from public.docs where col in ('proofs', 'rcpimgs')
    union all select 'mail_store', id, pg_column_size(data) from public.mail_store) x), '[]'::jsonb);
end $$;

-- records with a fingerprint (h); refs = {"orders": ["id", ...], "mail_store": [...]}
create or replace function public.archive_get(refs jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.archive_check();
  return coalesce((select jsonb_agg(jsonb_build_object('c', c, 'id', id, 'h', md5(data::text), 'data', data)) from (
    select d.col c, d.id, d.data from jsonb_each(refs) r cross join lateral jsonb_array_elements_text(r.value) i
      join public.docs d on d.col = r.key and d.id = i
    union all
    select 'mail_store', m.id, m.data from jsonb_array_elements_text(coalesce(refs -> 'mail_store', '[]'::jsonb)) i
      join public.mail_store m on m.id = i) x), '[]'::jsonb);
end $$;

-- removes records that are still exactly as they were saved (same fingerprint); anything changed since then stays.
-- items = [["orders", "id", "fingerprint"], ...]; returns what was removed. Recipes, customers, settings etc. are never touched.
create or replace function public.archive_clear(items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare a jsonb; b jsonb;
begin
  perform public.archive_check();
  with it as (select i ->> 0 c, i ->> 1 id, i ->> 2 h from jsonb_array_elements(items) i),
  gone as (delete from public.docs d using it
    where d.col = it.c and d.id = it.id and md5(d.data::text) = it.h
      and d.col in ('orders', 'purchases', 'checks', 'proofs', 'rcpimgs', 'paymail')
    returning d.col, d.id)
  select coalesce(jsonb_agg(jsonb_build_array(col, id)), '[]'::jsonb) into a from gone;
  -- the full copy of an e-mail goes only when its entry in the list is gone
  with it as (select i ->> 1 id, i ->> 2 h from jsonb_array_elements(items) i where i ->> 0 = 'mail_store'),
  gone as (delete from public.mail_store m using it
    where m.id = it.id and md5(m.data::text) = it.h
      and not exists (select 1 from public.docs d where d.col = 'paymail' and d.id = m.id)
    returning m.id)
  select coalesce(jsonb_agg(jsonb_build_array('mail_store', id)), '[]'::jsonb) into b from gone;
  return a || b;
end $$;

-- after removing: give the free space back, so that the size goes down (runs by itself a few minutes later;
-- saving can pause for some seconds meanwhile)
create or replace function public.archive_tidy() returns void
language plpgsql volatile security definer set search_path = public as $$
declare t timestamp := now() at time zone 'utc';
begin
  perform public.archive_check();
  perform cron.schedule('tasty-archive-1', to_char(t + interval '2 minutes', 'FMMI FMHH24 FMDD FMMM') || ' *', 'vacuum full public.mail_store');
  perform cron.schedule('tasty-archive-2', to_char(t + interval '4 minutes', 'FMMI FMHH24 FMDD FMMM') || ' *', 'vacuum full public.docs');
end $$;

revoke all on function public.archive_check(), public.archive_index(), public.archive_get(jsonb), public.archive_clear(jsonb), public.archive_tidy() from public, anon;
grant execute on function public.archive_index(), public.archive_get(jsonb), public.archive_clear(jsonb), public.archive_tidy() to authenticated;
