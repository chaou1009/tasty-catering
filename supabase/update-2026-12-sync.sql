-- 只载入有变动的资料 / load only what changed
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again. No existing record is changed.
-- The app keeps a copy of the records in the browser and uses these to see which ones are new, changed or gone.

-- the time of the last change is set by the database, not by the clock of a phone
create or replace function public.docs_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before insert or update on public.docs for each row execute function public.docs_touch();

-- both run with the rights of the person asking, so they show only what that person may read
create or replace function public.docs_state() returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(col, h), '{}'::jsonb) from (
    select col, md5(string_agg(id || ' ' || extract(epoch from updated_at)::text, ',' order by id)) h
    from public.docs where col not in ('proofs', 'rcpimgs') group by col) x;
$$;
create or replace function public.docs_index(c text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(id, floor(extract(epoch from updated_at) * 1000))), '[]'::jsonb)
  from public.docs where col = c;
$$;
revoke all on function public.docs_state(), public.docs_index(text) from public, anon;
grant execute on function public.docs_state(), public.docs_index(text) to authenticated;
