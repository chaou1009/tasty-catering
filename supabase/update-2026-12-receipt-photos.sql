-- Tasty Catering update (Dec 2026): keep a photo of each receipt read by AI, so it can be viewed later.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Photos are saved in the collection "rcpimgs". Staff may add them (admins could already).

drop policy if exists "staff can write"  on public.docs;
drop policy if exists "staff can update" on public.docs;
create policy "staff can write" on public.docs for insert to authenticated
  with check (public.is_admin() or col in ('purchases','ingredients','rcpimgs')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
create policy "staff can update" on public.docs for update to authenticated
  using (public.is_admin() or (col in ('purchases','ingredients','rcpimgs') and coalesce(data->>'coId','') = '')
         or (col = 'checks' and public.staff_order_ok(data->>'orderId')))
  with check (public.is_admin() or (col in ('purchases','ingredients','rcpimgs') and coalesce(data->>'coId','') = '')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
