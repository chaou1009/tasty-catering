-- Tasty Catering update (Dec 2026): chef accounts.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- A chef sees what staff see plus the recipes. A chef's recipe changes are saved only as
-- requests (collection "recreq"); an admin approves or rejects them in the app.
-- Chefs may write only their own requests that are still waiting for review.

-- allow the role "chef" (the first setup only allowed admin / staff)
alter table public.staff_roles drop constraint if exists staff_roles_role_check;
alter table public.staff_roles add constraint staff_roles_role_check check (role in ('admin','staff','chef'));

create or replace function public.is_chef() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles
                 where lower(email) = lower(auth.jwt() ->> 'email') and role = 'chef');
$$;

create or replace function public.chef_req_ok(d jsonb) returns boolean
language sql stable as $$
  select public.is_chef()
     and lower(coalesce(d -> 'by' ->> 'email','')) = lower(auth.jwt() ->> 'email')
     and coalesce(d ->> 'status','') = 'pending';
$$;

drop policy if exists "staff can write"  on public.docs;
drop policy if exists "staff can update" on public.docs;
create policy "staff can write" on public.docs for insert to authenticated
  with check (public.is_admin() or col in ('purchases','ingredients','rcpimgs')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId'))
              or (col = 'recreq' and public.chef_req_ok(data)));
create policy "staff can update" on public.docs for update to authenticated
  using (public.is_admin() or (col in ('purchases','ingredients','rcpimgs') and coalesce(data->>'coId','') = '')
         or (col = 'checks' and public.staff_order_ok(data->>'orderId'))
         or (col = 'recreq' and public.chef_req_ok(data)))
  with check (public.is_admin() or (col in ('purchases','ingredients','rcpimgs') and coalesce(data->>'coId','') = '')
              or (col = 'checks' and public.staff_order_ok(data->>'orderId'))
              or (col = 'recreq' and public.chef_req_ok(data)));
