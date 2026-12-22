-- Tasty Catering update (Dec 2026): payment e-mails in "删除记录" (Deleted) are removed for good after 15 days.
-- Run once in Supabase → SQL Editor → New query → paste everything → Run. Safe to run again.
-- Needs update-2026-12-payment-mail.sql first. Checked every hour. Removes the list entry and the full copy with its
-- attachments; e-mails that were not deleted, or were restored, are never touched. The line in mail_seen stays, so the
-- same message is not taken in again.
create or replace function public.purge_deleted_mail() returns void
language sql security definer set search_path = public as $$
  with gone as (
    delete from public.docs
    where col = 'paymail' and jsonb_typeof(data -> 'del' -> 'at') = 'number'
      and (data -> 'del' ->> 'at')::numeric < extract(epoch from now() - interval '15 days') * 1000
    returning id)
  delete from public.mail_store s using gone where s.id = gone.id;
$$;
revoke all on function public.purge_deleted_mail() from public, anon, authenticated;
select cron.schedule('tasty-mail-purge', '23 * * * *', 'select public.purge_deleted_mail()');
