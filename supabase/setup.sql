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

-- Who is an admin. Anyone who can sign in but is not listed here as admin is ordinary staff.
create table if not exists public.staff_roles (
  email text primary key,
  role  text not null check (role in ('admin','staff','chef'))
);
alter table public.staff_roles enable row level security;
drop policy if exists "read own role" on public.staff_roles;
create policy "read own role" on public.staff_roles for select to authenticated
  using (lower(email) = lower(auth.jwt() ->> 'email'));

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles
                 where lower(email) = lower(auth.jwt() ->> 'email') and role = 'admin');
$$;

-- >>> CHANGE THIS to your own login email before running <<<
insert into public.staff_roles (email, role) values (lower('admin@example.com'), 'admin')
  on conflict (email) do update set role = 'admin';

-- Signed-in users can read everything. Admins can change everything.
-- Staff can only add or change purchases and ingredients (receipt entry).
alter table public.docs enable row level security;
drop policy if exists "staff can read"   on public.docs;
drop policy if exists "staff can write"  on public.docs;
drop policy if exists "staff can update" on public.docs;
drop policy if exists "staff can delete" on public.docs;
-- Staff only see the main company's records (no coId); payment proofs are admin-only.
create policy "staff can read"   on public.docs for select to authenticated
  using (public.is_admin() or (col <> 'proofs' and coalesce(data->>'coId','') = ''));
-- Staff can also tick the packing checklist ("checks") of main-company orders.
create or replace function public.staff_order_ok(oid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.docs
                 where col = 'orders' and id = oid and coalesce(data->>'coId','') = '');
$$;
create policy "staff can write"  on public.docs for insert to authenticated
  with check (public.is_admin() or col in ('purchases','ingredients')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
create policy "staff can update" on public.docs for update to authenticated
  using (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = '')
         or (col = 'checks' and public.staff_order_ok(data->>'orderId')))
  with check (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = '')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
create policy "staff can delete" on public.docs for delete to authenticated
  using (public.is_admin() or (col = 'purchases' and coalesce(data->>'coId','') = ''));

-- Private server-only storage (Google Calendar login). RLS on, no policies: no user can read it.
create table if not exists public.private_kv (key text primary key, value jsonb not null);
alter table public.private_kv enable row level security;

-- Live sync between phones and computers.
alter table public.docs replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- A deactivated or deleted account loses access at once (not only when its login token expires).
create or replace function public.is_active() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.users u
                 where u.id = auth.uid()
                   and u.deleted_at is null
                   and (u.banned_until is null or u.banned_until < now()));
$$;
grant execute on function public.is_active() to authenticated;
drop policy if exists "active accounts only" on public.docs;
create policy "active accounts only" on public.docs as restrictive for all to authenticated
  using (public.is_active()) with check (public.is_active());
