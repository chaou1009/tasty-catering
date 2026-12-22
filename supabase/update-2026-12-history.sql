-- 订单回收站和修改记录 / recycle bin and change history
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. No existing record is changed.
-- Before a record is changed or deleted by someone who is signed in, the version before it is kept here:
--   deleted records 30 days, earlier versions 90 days. Only admins can look at them, through the functions below.
create table if not exists public.docs_log (
  n    bigint generated always as identity primary key,
  col  text not null,
  id   text not null,
  op   text not null check (op in ('edit', 'delete')),
  at   timestamptz not null default now(),
  who  text,
  data jsonb not null
);
create index if not exists docs_log_doc on public.docs_log (col, id, n desc);
create index if not exists docs_log_op on public.docs_log (op, at);
alter table public.docs_log enable row level security; -- no policies: nobody reads or changes the table directly
revoke all on public.docs_log from anon, authenticated;

create or replace function public.docs_log_add() returns trigger
language plpgsql security definer set search_path = public as $$
declare me text := lower(auth.jwt() ->> 'email'); l public.docs_log;
  skip text[] := array['updatedAt', 'calAt', 'buyAt', 'chg', 'est'];
begin
  if tg_op = 'UPDATE' then
    if old.data - skip = new.data - skip then return null; end if; -- nothing a person would look for
    -- several saves by the same person within 10 minutes count as one change: keep the version before the first
    select x.* into l from public.docs_log x where x.col = old.col and x.id = old.id order by x.n desc limit 1;
    if found and l.op = 'edit' and l.who is not distinct from me and l.at > now() - interval '10 minutes' then return null; end if;
  end if;
  insert into public.docs_log (col, id, op, who, data)
    values (old.col, old.id, case tg_op when 'DELETE' then 'delete' else 'edit' end, me, old.data);
  return null;
exception when others then -- keeping the history must never stop someone from saving
  raise warning 'docs_log: %', sqlerrm;
  return null;
end $$;
revoke all on function public.docs_log_add() from public, anon, authenticated;
-- current_user is 'authenticated' only for changes made in the app; "旧资料档案" clearing and the server's own writes are not kept
drop trigger if exists docs_log_edit on public.docs;
create trigger docs_log_edit after update on public.docs for each row
  when (current_user = 'authenticated' and old.data is distinct from new.data
        and old.col in ('orders', 'purchases', 'recipes', 'customers', 'ingredients', 'menus', 'pricebook'))
  execute function public.docs_log_add();
drop trigger if exists docs_log_delete on public.docs;
create trigger docs_log_delete after delete on public.docs for each row
  when (current_user = 'authenticated'
        and old.col in ('orders', 'purchases', 'recipes', 'customers', 'ingredients', 'menus', 'pricebook', 'proofs'))
  execute function public.docs_log_add();

create or replace function public.log_check() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_admin() and public.is_active()) then raise exception 'admins only'; end if;
end $$;

-- earlier versions of one record, newest first
create or replace function public.log_list(c text, i text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.log_check();
  return coalesce((select jsonb_agg(jsonb_build_object('n', n, 'op', op, 'by', who, 'at', round(extract(epoch from at) * 1000), 'data', data) order by n desc)
    from (select * from public.docs_log l where l.col = c and l.id = i order by n desc limit 60) x), '[]'::jsonb);
end $$;

-- deleted records that are not back yet
create or replace function public.log_trash() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.log_check();
  return coalesce((select jsonb_agg(jsonb_build_object('n', n, 'col', col, 'id', id, 'by', who, 'at', round(extract(epoch from at) * 1000), 'data', data) order by n desc)
    from (select * from (select distinct on (l.col, l.id) l.* from public.docs_log l
            where l.op = 'delete' and l.col <> 'proofs' and l.at > now() - interval '30 days' order by l.col, l.id, l.n desc) y
          where not exists (select 1 from public.docs d where d.col = y.col and d.id = y.id)
          order by n desc limit 300) x), '[]'::jsonb);
end $$;

-- put a deleted record back, or put a record back to an earlier version (the present version is kept first)
create or replace function public.log_restore(k bigint) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare r public.docs_log; cur jsonb; d jsonb; me text := lower(auth.jwt() ->> 'email');
begin
  perform public.log_check();
  select * into r from public.docs_log where n = k;
  if not found then raise exception 'gone'; end if;
  select data into cur from public.docs where col = r.col and id = r.id for update;
  if r.op = 'delete' and cur is not null then raise exception 'already there'; end if;
  if cur is not null then
    insert into public.docs_log (col, id, op, who, data) values (r.col, r.id, 'edit', me, cur);
  end if;
  d := r.data || jsonb_build_object('updatedAt', round(extract(epoch from clock_timestamp()) * 1000));
  insert into public.docs (col, id, data, updated_at, updated_by) values (r.col, r.id, d, now(), me)
    on conflict (col, id) do update set data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  -- payment proofs that this version of the order still lists
  if r.col = 'orders' and jsonb_typeof(d -> 'payments') = 'array' then
    insert into public.docs (col, id, data, updated_at, updated_by)
      select distinct on (l.id) 'proofs', l.id, l.data, now(), me from public.docs_log l
      where l.col = 'proofs' and l.id in (select p ->> 'proof' from jsonb_array_elements(d -> 'payments') p)
      order by l.id, l.n desc
    on conflict (col, id) do nothing;
  end if;
  return jsonb_build_object('col', r.col, 'id', r.id, 'data', d);
end $$;
revoke all on function public.log_check(), public.log_list(text, text), public.log_trash(), public.log_restore(bigint) from public, anon;
grant execute on function public.log_list(text, text), public.log_trash(), public.log_restore(bigint) to authenticated;

create or replace function public.log_purge() returns void
language sql security definer set search_path = public as $$
  delete from public.docs_log where at < now() - case op when 'delete' then interval '30 days' else interval '90 days' end;
$$;
revoke all on function public.log_purge() from public, anon, authenticated;
select cron.schedule('tasty-log-purge', '41 19 * * *', 'select public.log_purge()');
