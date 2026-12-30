# Tasty Catering 订单系统

One web app, three ways to run it:

| Folder | Runs on | Data | AI |
|---|---|---|---|
| `index.html` | Claude artifact (claude.ai) | Claude artifact database | Viewer's Claude plan |
| `cloud/` | Cloudflare Pages + Supabase (free tiers) | Shared Supabase database, staff log in | Your API key, kept on the server (Supabase Edge Function) |
| `standalone/` | Any host or opened as a file | This browser only | Your API key, kept in the browser |

`index.html` is the source. After changing it, rebuild the other two:

    python3 cloud/build.py
    python3 standalone/build.py

Setup guide for the shared cloud version (Chinese): [`cloud/README.md`](cloud/README.md).
Database setup: [`supabase/setup.sql`](supabase/setup.sql). AI proxy: [`supabase/functions/ai/index.ts`](supabase/functions/ai/index.ts).

Payment e-mails from Gmail (cloud version): Edge Function [`supabase/functions/mail/index.ts`](supabase/functions/mail/index.ts) + [`supabase/update-2026-12-payment-mail.sql`](supabase/update-2026-12-payment-mail.sql) (scheduler, tables), [`supabase/update-2026-12-mail-purge.sql`](supabase/update-2026-12-mail-purge.sql) (deleted ones removed after 15 days), [`supabase/update-2026-12-mail-share.sql`](supabase/update-2026-12-mail-share.sql) (who may view them); both are also part of the first file. Guide (Chinese): [`cloud/付款邮件设置.md`](cloud/付款邮件设置.md). Database usage display: [`supabase/update-2026-12-db-usage.sql`](supabase/update-2026-12-db-usage.sql).

Old data files (cloud version, main account): Settings → 账号和备份 saves all records or a period to one `.tasty` file, checks it, and can then remove those records from the database; needs [`supabase/update-2026-12-archive.sql`](supabase/update-2026-12-archive.sql). The file can be opened later, read only.

Staff management (attendance from the fingerprint machine's export, overtime, payroll, KPI): a separate area, opened with the switch on top of the menu. Records are the collections starting with `hr`; only the main account and admins it ticks can read them, enforced by [`supabase/update-2026-12-hr.sql`](supabase/update-2026-12-hr.sql). Guide (Chinese): [`cloud/员工管理设置.md`](cloud/员工管理设置.md).
