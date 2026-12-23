// Tasty Catering daily backup to Google Drive (Supabase Edge Function "backup").
// The database scheduler (pg_cron, see supabase/update-2026-12-drive-backup.sql) calls it every hour; the first call
// of each day (Malaysia time) copies everything into a folder of the connected Google Drive:
//   tasty-data-YYYY-MM-DD.json    all records without pictures; the app's "Import" button reads it
//   tasty-photos-….json           receipt photos, payment proofs and full payment e-mails, only those that are new or changed
// Data files are kept 30 days, plus the first of each month for a year. Photo files are never deleted.
// The app asks Google only for "drive.file": it can see the files it made itself, nothing else in that Drive.
//
// Deploy with "Verify JWT" OFF: the scheduler has no login. The code checks every call itself:
//   - the scheduler sends the secret stored in private_kv 'backup_cron'
//   - connecting and disconnecting need the main account; "back up now" also works for admins it allowed (settings/admhide .backup)
// Secrets (already there from the calendar setup): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const GSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER = "Tasty Catering 备份 Backup";

const BUDGET_MS = 90_000;   // stop starting new files after this time; the next hourly call continues
const MAX_FILES = 6;        // photo files in one call (about 6 MB each)
const LOCK_MS = 180_000;
const KEEP_DAYS = 30;
const KEEP_MONTHS = 12;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Fail extends Error {
  status: number;
  constructor(msg: string, status = 400) { super(msg); this.status = status; }
}

/* ---------- database (service role) ---------- */
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
async function raw(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  if (!r.ok) throw new Fail("database: " + (await r.text()), 500);
  return r;
}
async function rest(path: string, init: RequestInit = {}) {
  const t = await (await raw(path, init)).text();
  return t ? JSON.parse(t) : null;
}
const upsert = (table: string, row: unknown) =>
  rest(table, { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(row) });
async function kvGet(key: string) {
  const r = await rest(`private_kv?key=eq.${encodeURIComponent(key)}&select=value`);
  return r && r[0] ? r[0].value : null;
}
const kvSet = (key: string, value: unknown) => upsert("private_kv", { key, value });
const kvDel = (key: string) => rest(`private_kv?key=eq.${encodeURIComponent(key)}`, { method: "DELETE" });
async function docGet(id: string) {
  const r = await rest(`docs?col=eq.settings&id=eq.${encodeURIComponent(id)}&select=data`);
  return r && r[0] ? r[0].data : null;
}
/* shown in the app: { on, account, folder, at: last complete copy, size, err } */
async function setStatus(p: Record<string, unknown>) {
  const data = { ...((await docGet("gdrive")) || {}), ...p, updatedAt: Date.now() };
  await upsert("docs", { col: "settings", id: "gdrive", data, updated_at: new Date().toISOString(), updated_by: "server" });
  return data;
}

/* ---------- who is calling ---------- */
async function caller(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { Authorization: auth, apikey: KEY } });
  if (!auth || !u.ok) throw new Fail("not signed in", 401);
  const user = await u.json();
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) throw new Fail("account deactivated", 401);
  const email = String(user.email || "").toLowerCase();
  const roles = await rest(`staff_roles?email=eq.${encodeURIComponent(email)}&select=role`);
  if (!email || roles?.[0]?.role !== "admin") throw new Fail("admins only", 403);
  const owner = String((await kvGet("owner"))?.email || "").toLowerCase() === email;
  return { owner, may: owner || (await docGet("admhide"))?.by?.[email]?.backup === true };
}

/* ---------- Google ---------- */
async function token(form: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: GID, client_secret: GSECRET, ...form }),
  });
  const j = await r.json();
  if (!r.ok) throw new Fail(j.error === "invalid_grant" ? "reauth" : "Google: " + (j.error_description || j.error || r.status), j.error === "invalid_grant" ? 409 : 502);
  return j;
}
async function drive(at: string, path: string, init: RequestInit = {}) {
  const r = await fetch("https://www.googleapis.com/" + path, { ...init, headers: { Authorization: "Bearer " + at, "Content-Type": "application/json", ...(init.headers || {}) } });
  if (r.status === 404) return null;
  if (!r.ok) {
    const j = await r.json().catch(() => ({})), why = j.error?.errors?.[0]?.reason || "";
    if (why === "storageQuotaExceeded") throw new Fail("drive_full", 507);
    if (why === "accessNotConfigured") throw new Fail("no_api", 502);
    throw new Fail("Google Drive: " + (j.error?.message || r.status), 502);
  }
  return r;
}
async function folder(at: string, id?: string) {
  if (id) {
    const r = await drive(at, `drive/v3/files/${id}?fields=id,trashed`);
    if (r && !(await r.json()).trashed) return id;
  }
  const r = await drive(at, "drive/v3/files?fields=id", { method: "POST", body: JSON.stringify({ name: FOLDER, mimeType: "application/vnd.google-apps.folder" }) });
  return (await r!.json()).id as string;
}
/* upload one file and check that Drive has all of it */
async function upload(at: string, parent: string, name: string, body: Uint8Array) {
  const s = await drive(at, "upload/drive/v3/files?uploadType=resumable&fields=id,size", {
    method: "POST", headers: { "X-Upload-Content-Type": "application/json", "X-Upload-Content-Length": String(body.length) },
    body: JSON.stringify({ name, parents: [parent], mimeType: "application/json" }),
  });
  const to = s?.headers.get("location");
  if (!to) throw new Fail("Google Drive: no upload address", 502);
  const r = await fetch(to, { method: "PUT", headers: { "Content-Type": "application/json" }, body });
  if (!r.ok) throw new Fail(r.status === 403 && /quota/i.test(await r.text()) ? "drive_full" : "Google Drive: upload " + r.status, 502);
  const f = await r.json();
  if (Number(f.size) !== body.length) throw new Fail("Google Drive: file is incomplete", 502);
  return f.id as string;
}
/* data files older than 30 days go, except the first of each month (one year) */
async function prune(at: string, parent: string, today: string) {
  const files: { id: string; name: string }[] = [];
  let page = "";
  do {
    const q = new URLSearchParams({ q: `'${parent}' in parents and trashed = false and name contains 'tasty-data-'`, fields: "nextPageToken,files(id,name)", pageSize: "1000", ...(page ? { pageToken: page } : {}) });
    const j = await (await drive(at, "drive/v3/files?" + q))!.json();
    files.push(...(j.files || []));
    page = j.nextPageToken || "";
  } while (page);
  const age = (d: string) => (Date.parse(today) - Date.parse(d)) / 864e5, months = new Set<string>();
  let n = 0;
  for (const f of files.sort((a, b) => a.name < b.name ? -1 : 1)) {
    const d = /^tasty-data-(\d{4}-\d\d-\d\d)/.exec(f.name)?.[1];
    if (!d) continue;
    const first = !months.has(d.slice(0, 7));
    months.add(d.slice(0, 7));
    if (age(d) <= KEEP_DAYS || (first && age(d) <= KEEP_MONTHS * 31)) continue;
    await drive(at, "drive/v3/files/" + f.id, { method: "DELETE" });
    if (++n >= 40) break; // the rest tomorrow
  }
}

/* ---------- the backup ---------- */
const local = () => new Date(Date.now() + 8 * 3600e3).toISOString(); // Malaysia time
const enc = new TextEncoder();
async function run(force: boolean) {
  const g = await kvGet("gdrive");
  if (!g) return { off: true };
  const now = local(), day = now.slice(0, 10);
  if (!force && g.day === day && !g.more) return { done: true };
  const lock = await kvGet("gdrive_lock");
  if (lock && Date.now() - lock.at < LOCK_MS) return { busy: true };
  await kvSet("gdrive_lock", { at: Date.now() });
  const t0 = Date.now();
  /* a disconnect or a new connection made meanwhile must not be overwritten */
  const save = async (p: Record<string, unknown>) => {
    const c = await kvGet("gdrive");
    if (!c || c.refresh_token !== g.refresh_token) throw new Fail("stopped", 409);
    Object.assign(g, p); await kvSet("gdrive", g);
  };
  try {
    const at = (await token({ grant_type: "refresh_token", refresh_token: g.refresh_token })).access_token;
    const dir = await folder(at, g.folder);
    if (dir !== g.folder) await save({ folder: dir, mark: null }); // folder deleted in Drive: copy all photos again
    let size = 0;
    if (force || g.day !== day) {
      const body = new Uint8Array(await (await raw("rpc/backup_data", { method: "POST", body: "{}" })).arrayBuffer());
      if (body.length < 100) throw new Fail("database: nothing to copy", 500);
      await upload(at, dir, `tasty-data-${day}${g.day === day ? "-" + now.slice(11, 19).replace(/:/g, "") : ""}.json`, body);
      size = body.length;
      await save({ day, more: true });
      await prune(at, dir, day);
    }
    let more = true;
    for (let k = 0; more && k < MAX_FILES && Date.now() - t0 < BUDGET_MS; k++) {
      const m = g.mark || {};
      const r = await rest("rpc/backup_photos", { method: "POST", body: JSON.stringify({ a: m.at || "epoch", c: m.col || "", i: m.id || "" }) });
      if (r.n) {
        await upload(at, dir, `tasty-photos-${day}-${local().slice(11, 19).replace(/:/g, "")}-${k + 1}.json`, enc.encode(JSON.stringify({ app: "tasty-catering", kind: "photos", at: new Date().toISOString(), data: r.data })));
        await save({ mark: r.next });
      }
      more = r.more;
    }
    await save({ more });
    await setStatus({ on: true, account: g.account, folder: dir, more, err: "", ...(size ? { size, at: Date.now() } : {}) });
    return { ok: true, more, size, folder: dir, at: Date.now() };
  } catch (e) {
    const msg = String((e as Error).message || e).slice(0, 300);
    if (msg !== "stopped") await setStatus({ err: msg });
    throw e;
  } finally {
    await kvDel("gdrive_lock").catch(() => {});
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json().catch(() => ({}));
    if (b.action === "run") {
      const k = await kvGet("backup_cron"), got = req.headers.get("x-cron-key") || "";
      if (!k || got !== k) throw new Fail("not allowed", 401);
      const job = run(false).catch((e) => console.error("backup", e));
      // answer the scheduler at once and finish in the background
      const rt = (globalThis as any).EdgeRuntime;
      if (rt?.waitUntil) rt.waitUntil(job); else await job;
      return reply({ ok: true });
    }
    const me = await caller(req);
    if (b.action === "now") {
      if (!me.may) throw new Fail("owner_only", 403);
      return reply(await run(true));
    }
    if (!me.owner) throw new Fail("owner_only", 403);
    switch (b.action) {
      case "auth_url": {
        if (!GID || !GSECRET) throw new Fail("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set on the server", 500);
        const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        u.search = new URLSearchParams({
          client_id: GID, redirect_uri: String(b.redirect), response_type: "code", scope: SCOPE,
          access_type: "offline", prompt: "consent select_account", state: String(b.state || ""),
        }).toString();
        return reply({ url: u.toString() });
      }
      case "exchange": {
        const tk = await token({ grant_type: "authorization_code", code: String(b.code), redirect_uri: String(b.redirect) });
        if (!String(tk.scope || "").includes(SCOPE)) throw new Fail("no_scope");
        if (!tk.refresh_token) throw new Fail("Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and connect again.");
        const account = (await (await drive(tk.access_token, "drive/v3/about?fields=user(emailAddress)"))!.json()).user?.emailAddress || "?";
        const old = (await kvGet("gdrive")) || (await kvGet("gdrive_last")), same = old?.account === account;
        await kvSet("gdrive", { account, refresh_token: tk.refresh_token, ...(same ? { folder: old.folder, mark: old.mark } : {}) });
        await setStatus({ on: true, account, err: "", ...(same ? {} : { at: 0, size: 0, folder: "" }) });
        return reply({ ok: true, account });
      }
      case "disconnect": {
        // the permission itself is not revoked: Google would drop calendar and Gmail of the same account too
        const g = await kvGet("gdrive");
        if (g) await kvSet("gdrive_last", { account: g.account, folder: g.folder, mark: g.mark });
        await kvDel("gdrive");
        await setStatus({ on: false, err: "" });
        return reply({ ok: true });
      }
    }
    throw new Fail("unknown action");
  } catch (e) {
    return reply({ error: String((e as Error).message || e) }, e instanceof Fail ? e.status : 500);
  }
});
