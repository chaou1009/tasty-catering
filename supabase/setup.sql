-- Tasty Catering: run once in Supabase → SQL Editor → New query → Run.
-- One table holds every record (orders, recipes, ingredients, purchases, settings) as JSON.
create table if not exists public.docs (
  col        text not null,
  id         text not null,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (col, id)
);

-- Only signed-in staff can read or write. Nobody else (anon key alone) can see anything.
alter table public.docs enable row level security;
drop policy if exists "staff can read"   on public.docs;
drop policy if exists "staff can write"  on public.docs;
drop policy if exists "staff can update" on public.docs;
drop policy if exists "staff can delete" on public.docs;
create policy "staff can read"   on public.docs for select to authenticated using (true);
create policy "staff can write"  on public.docs for insert to authenticated with check (true);
create policy "staff can update" on public.docs for update to authenticated using (true) with check (true);
create policy "staff can delete" on public.docs for delete to authenticated using (true);

-- Live sync between phones and computers.
alter table public.docs replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;
