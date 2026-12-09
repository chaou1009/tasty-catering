-- Tasty Catering update (Dec 2026): staff tick the packing / dispatch checklist on their phone.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Ticks are saved as records in the collection "checks" (one record per order + item).
-- Staff may write them only for main-company orders (orders with no company set).

create or replace function public.staff_order_ok(oid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.docs
                 where col = 'orders' and id = oid and coalesce(data->>'coId','') = '');
$$;

drop policy if exists "staff can write"  on public.docs;
drop policy if exists "staff can update" on public.docs;
create policy "staff can write" on public.docs for insert to authenticated
  with check (public.is_admin() or col in ('purchases','ingredients')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
create policy "staff can update" on public.docs for update to authenticated
  using (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = '')
         or (col = 'checks' and public.staff_order_ok(data->>'orderId')))
  with check (public.is_admin() or (col in ('purchases','ingredients') and coalesce(data->>'coId','') = '')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId')));
