-- Tasty Catering update (Dec 2026): Google Calendar sync + staff accounts + staff only see the main company.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.

-- 1. Private storage for the Google Calendar login. Row level security with NO policies:
--    no signed-in user can read it, only the server function "admin".
create table if not exists public.private_kv (
  key   text primary key,
  value jsonb not null
);
alter table public.private_kv enable row level security;

-- 2. Staff only see records of the main company (orders/purchases with no company set).
--    Admins see everything. Payment proofs are admin-only.
drop policy if exists "staff can read"   on public.docs;
drop policy if exists "staff can update" on public.docs;
drop policy if exists "staff can delete" on public.docs;
create policy "staff can read" on public.docs for select to authenticated
  using (public.is_admin() or (col <> 'proofs' and coalesce(data->>'coId','') = ''));
create policy "staff can update" on public.docs for update to authenticated
  using (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = ''))
  with check (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = ''));
create policy "staff can delete" on public.docs for delete to authenticated
  using (public.is_admin() or (col = 'purchases' and coalesce(data->>'coId','') = ''));
