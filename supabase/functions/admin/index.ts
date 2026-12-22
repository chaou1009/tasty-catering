// Tasty Catering admin tools (Supabase Edge Function "admin").
//  1. Google Calendar sync: orders are written to the shared Google Calendar automatically.
//  2. Staff accounts: add, deactivate, reactivate, reset password, make admin — from inside the app.
//  3. OpenAI balance: an estimate, so the app can warn before the AI credit runs out.
// Only signed-in ADMINS can use it (checked below against public.staff_roles).
// Secrets (Supabase → Edge Functions → Secrets):
//   GOOGLE_CLIENT_ID      = OAuth client ID from Google Cloud (Web application)
//   GOOGLE_CLIENT_SECRET  = its client secret
//   OPENAI_ADMIN_KEY      = optional, for the balance: an OpenAI *Admin* key with "Read only" permission (sk-admin-…)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
// The Google login (refresh token) is kept in table public.private_kv, which no user can read.

const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GID = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const GSECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") || "";
const SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const TZ = "Asia/Kuala_Lumpur";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
class Fail extends Error { constructor(msg: string, public status = 400) { super(msg); } }

/* ---------- database (service role) ---------- */
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  if (!r.ok) throw new Fail("database: " + (await r.text()), 500);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
async function kvGet(key: string) {
  const r = await rest(`private_kv?key=eq.${encodeURIComponent(key)}&select=value`);
  return r && r[0] ? r[0].value : null;
}
const kvSet = (key: string, value: unknown) =>
  rest("private_kv", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ key, value }) });
const kvDel = (key: string) => rest(`private_kv?key=eq.${encodeURIComponent(key)}`, { method: "DELETE" });
// non-secret status the app shows (Settings → Google Calendar); every signed-in user can read it
const setStatus = (data: Record<string, unknown>) =>
  rest("docs", {
    method: "POST", headers: { Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify({ col: "settings", id: "gcal", data: { ...data, updatedAt: Date.now() }, updated_at: new Date().toISOString(), updated_by: "server" }),
  });

/* ---------- who is calling ---------- */
async function caller(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const u = await fetch(`${SB}/auth/v1/user`, { headers: { Authorization: auth, apikey: KEY } });
  if (!auth || !u.ok) throw new Fail("not signed in", 401);
  const user = await u.json();
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) throw new Fail("account deactivated", 401);
  const email = String(user.email || "").toLowerCase();
  const roles = await rest(`staff_roles?email=eq.${encodeURIComponent(email)}&select=role`);
  if (!roles?.[0] || roles[0].role !== "admin") throw new Fail("admins only", 403);
  return { id: user.id as string, email };
}

/* ---------- Google ---------- */
async function token(form: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: GID, client_secret: GSECRET, ...form }),
  });
  const j = await r.json();
  if (!r.ok) throw new Fail("Google: " + (j.error_description || j.error || r.status), j.error === "invalid_grant" ? 409 : 502);
  return j;
}
async function access() {
  const g = await kvGet("gcal");
  if (!g?.refresh_token) throw new Fail("Google Calendar is not connected", 409);
  try {
    return { g, at: (await token({ grant_type: "refresh_token", refresh_token: g.refresh_token })).access_token as string };
  } catch (e) {
    if (e instanceof Fail && e.status === 409) {
      // the authorization was removed or expired: ask the admin to connect again
      await setStatus({ on: false, calName: g.calName || "", err: "reauth" });
    }
    throw e;
  }
}
async function gapi(at: string, path: string, init: RequestInit = {}) {
  return await fetch("https://www.googleapis.com/calendar/v3/" + path, {
    ...init, headers: { Authorization: "Bearer " + at, "Content-Type": "application/json", ...(init.headers || {}) },
  });
}
async function calendars(at: string) {
  const r = await gapi(at, "users/me/calendarList?minAccessRole=writer&maxResults=250");
  const j = await r.json();
  if (!r.ok) throw new Fail("Google: " + (j.error?.message || r.status), 502);
  return (j.items || []).map((c: any) => ({ id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary }));
}
// Google event ids may only use 0-9 and a-v: hex of the order id fits
const eventId = (orderId: string) =>
  "tc" + [...new TextEncoder().encode(orderId)].map((b) => b.toString(16).padStart(2, "0")).join("");

type Ev = { id: string; del?: boolean; title?: string; details?: string; location?: string; start?: string; end?: string };
async function syncOne(at: string, cal: string, e: Ev) {
  const eid = eventId(e.id);
  const base = `calendars/${encodeURIComponent(cal)}/events`;
  if (e.del) {
    const r = await gapi(at, `${base}/${eid}`, { method: "DELETE" });
    if (r.ok || r.status === 404 || r.status === 410) return { id: e.id, ok: true };
    return { id: e.id, ok: false, error: (await r.json().catch(() => ({}))).error?.message || String(r.status) };
  }
  if (!e.start || !e.end) return { id: e.id, ok: false, error: "no date" };
  const body = {
    summary: String(e.title || "Order").slice(0, 300),
    description: String(e.details || "").slice(0, 8000),
    location: String(e.location || "").slice(0, 500),
    start: { dateTime: e.start, timeZone: TZ },
    end: { dateTime: e.end, timeZone: TZ },
    status: "confirmed",
    reminders: { useDefault: true }, // each person's own "event notifications" for this calendar
    extendedProperties: { private: { tasty: "1", orderId: e.id } },
  };
  let r = await gapi(at, `${base}/${eid}`, { method: "PUT", body: JSON.stringify(body) });
  if (r.status === 404) r = await gapi(at, base, { method: "POST", body: JSON.stringify({ ...body, id: eid }) });
  if (r.ok) return { id: e.id, ok: true };
  return { id: e.id, ok: false, error: (await r.json().catch(() => ({}))).error?.message || String(r.status) };
}

/* ---------- staff accounts (Supabase Auth admin API) ---------- */
async function authAdmin(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/auth/v1/admin/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Fail(j.msg || j.message || j.error_description || j.error || String(r.status), r.status === 422 ? 400 : 502);
  return j;
}
// roles: admin = everything, chef = staff + recipe change requests, staff = orders/purchases
const normRole = (r: unknown) => (r === "admin" || r === "chef" ? r : "staff");
const setRole = (email: string, role: string) =>
  rest("staff_roles", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ email: email.toLowerCase(), role }) });
/* main account (owner): other admins cannot demote, deactivate, delete or reset it
   unless the owner has allowed them (delegates). Set once to the earliest admin account. */
type Owner = { email: string; delegates: string[] };
async function ownerInfo(users?: any[]): Promise<Owner | null> {
  const o = await kvGet("owner");
  if (o?.email) return { email: String(o.email).toLowerCase(), delegates: (o.delegates || []).map((x: string) => String(x).toLowerCase()) };
  const list = users || (await authAdmin("users?per_page=1000")).users || [];
  const admins = new Set(((await rest("staff_roles?role=eq.admin&select=email")) || []).map((r: any) => String(r.email).toLowerCase()));
  const first = list.filter((u: any) => admins.has(String(u.email || "").toLowerCase()))
    .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)))[0];
  if (!first) return null;
  const v = { email: String(first.email).toLowerCase(), delegates: [] as string[] };
  await kvSet("owner", v);
  return v;
}
const mayTouchOwner = (o: Owner | null, email: string) => !o || o.email === email || o.delegates.includes(email);
const guardOwner = (o: Owner | null, targetEmail: string, me: { email: string }) => {
  if (o && String(targetEmail || "").toLowerCase() === o.email && !mayTouchOwner(o, me.email)) throw new Fail("owner_protected", 403);
};
const okPw = (p: unknown) => { if (typeof p !== "string" || p.length < 8) throw new Fail("password must be at least 8 characters"); return p; };

/* ---------- OpenAI balance ----------
   OpenAI has no API for the remaining credit, only for daily costs (whole organization, UTC days).
   So an admin types in the balance shown on OpenAI's billing page once (and again after each top-up),
   and what was spent since then is subtracted. Costs can arrive at OpenAI with some delay. */
type Bal = { amount: number; low: number; at: number; day: number; spent0: number; by: string; spent?: number; checked?: number };
const OKEY = Deno.env.get("OPENAI_ADMIN_KEY") || "";
const BAL_CACHE_MS = 5 * 60_000;
async function openaiSpent(day: number) {
  let sum = 0, page = "";
  do {
    const q = new URLSearchParams({ start_time: String(day), bucket_width: "1d", limit: "180", ...(page ? { page } : {}) });
    const r = await fetch("https://api.openai.com/v1/organization/costs?" + q, { headers: { Authorization: "Bearer " + OKEY }, signal: AbortSignal.timeout(20_000) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) throw new Fail("openai_key", 502);
    if (!r.ok) throw new Fail("OpenAI: " + (j.error?.message || r.status), 502);
    for (const b of j.data || []) for (const x of b.results || []) {
      const v = Number(x.amount?.value ?? 0);
      if (!isFinite(v)) throw new Fail("OpenAI: unexpected cost data", 502);
      sum += v;
    }
    page = j.has_more ? j.next_page || "" : "";
  } while (page);
  return sum;
}
const balView = (b: Bal | null, err = "") => ({
  ready: !!OKEY, err,
  ...(b ? { set: true, left: b.amount - Math.max(0, (b.spent ?? b.spent0) - b.spent0), amount: b.amount, low: b.low, at: b.at, checked: b.checked || b.at } : { set: false }),
});

/* ---------- actions ---------- */
// calendar connection and staff accounts: the main account, and admins it allowed in the app
// (docs settings/admhide, by[email].cal / .staff; only the main account can write that record).
// gcal_sync stays open to every admin: their browsers send order changes to the calendar.
const NEEDS: Record<string, "cal" | "staff" | "owner"> = {
  gcal_status: "cal", gcal_auth_url: "cal", gcal_exchange: "cal", gcal_calendars: "cal", gcal_use: "cal", gcal_disconnect: "cal",
  staff_list: "staff", staff_add: "staff", staff_update: "staff", staff_delete: "staff",
  staff_delegate: "owner", ai_bal_set: "owner",
};
async function allowed(action: string, email: string) {
  const need = NEEDS[action];
  if (!need) return true;
  const own = await ownerInfo();
  if (own?.email === email) return true;
  if (!own || need === "owner") return false;
  const d = await rest("docs?col=eq.settings&id=eq.admhide&select=data");
  return d?.[0]?.data?.by?.[email]?.[need] === true;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const me = await caller(req);
    const b = await req.json().catch(() => ({}));
    if (!(await allowed(String(b.action), me.email))) throw new Fail("owner_only", 403);
    switch (b.action) {
      /* Google Calendar */
      case "gcal_status": {
        const g = await kvGet("gcal");
        return reply({ clientId: GID, ready: !!(GID && GSECRET), connected: !!g?.refresh_token, account: g?.account || "", calId: g?.calId || "", calName: g?.calName || "" });
      }
      case "gcal_auth_url": {
        if (!GID || !GSECRET) throw new Fail("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set on the server", 500);
        const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        u.search = new URLSearchParams({
          client_id: GID, redirect_uri: String(b.redirect), response_type: "code", scope: SCOPES,
          access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: String(b.state || ""),
        }).toString();
        return reply({ url: u.toString() });
      }
      case "gcal_exchange": {
        const tk = await token({ grant_type: "authorization_code", code: String(b.code), redirect_uri: String(b.redirect) });
        if (!tk.refresh_token) throw new Fail("Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and connect again.");
        const cals = await calendars(tk.access_token);
        const prim = cals.find((c: any) => c.primary);
        await kvSet("gcal", { refresh_token: tk.refresh_token, account: prim?.id || "", by: me.email, at: Date.now() });
        await setStatus({ on: false, account: prim?.id || "" });
        return reply({ calendars: cals });
      }
      case "gcal_calendars": {
        const { at } = await access();
        return reply({ calendars: await calendars(at) });
      }
      case "gcal_use": {
        const g = await kvGet("gcal");
        if (!g?.refresh_token) throw new Fail("Google Calendar is not connected", 409);
        if (!b.calId) throw new Fail("pick a calendar");
        await kvSet("gcal", { ...g, calId: String(b.calId), calName: String(b.calName || "") });
        await setStatus({ on: true, calName: String(b.calName || ""), account: g.account || "", since: Date.now() });
        return reply({ ok: true });
      }
      case "gcal_sync": {
        const { g, at } = await access();
        if (!g.calId) throw new Fail("no calendar chosen", 409);
        const evs: Ev[] = (Array.isArray(b.events) ? b.events : []).slice(0, 60);
        const results = [];
        for (const e of evs) if (e && e.id) results.push(await syncOne(at, g.calId, e));
        let removed = 0;
        if (b.full) {
          // remove events of orders that no longer exist (or moved / older than 60 days are left alone)
          const keep = new Set((Array.isArray(b.keep) ? b.keep : []).map((x: unknown) => eventId(String(x))));
          const since = new Date(Date.now() - 60 * 864e5).toISOString();
          let page = "";
          do {
            const r = await gapi(at, `calendars/${encodeURIComponent(g.calId)}/events?privateExtendedProperty=tasty%3D1&timeMin=${encodeURIComponent(since)}&maxResults=250&showDeleted=false${page ? "&pageToken=" + page : ""}`);
            const j = await r.json();
            if (!r.ok) throw new Fail("Google: " + (j.error?.message || r.status), 502);
            for (const ev of j.items || []) {
              if (!keep.has(ev.id)) {
                const d = await gapi(at, `calendars/${encodeURIComponent(g.calId)}/events/${ev.id}`, { method: "DELETE" });
                if (d.ok) removed++;
              }
            }
            page = j.nextPageToken || "";
          } while (page);
        }
        return reply({ results, removed });
      }
      case "gcal_disconnect": {
        const g = await kvGet("gcal");
        if (g?.refresh_token) await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(g.refresh_token), { method: "POST" }).catch(() => {});
        await kvDel("gcal");
        await setStatus({ on: false });
        return reply({ ok: true });
      }

      /* OpenAI balance */
      case "ai_bal": {
        const b0: Bal | null = await kvGet("ai_bal");
        if (!OKEY || !b0) return reply(balView(b0));
        if (!b.force && Date.now() - (b0.checked || 0) < BAL_CACHE_MS) return reply(balView(b0));
        try {
          const nb = { ...b0, spent: await openaiSpent(b0.day), checked: Date.now() };
          // a new balance may have been typed in meanwhile: keep that one
          const now: Bal | null = await kvGet("ai_bal");
          if (now && now.at !== b0.at) return reply(balView(now));
          await kvSet("ai_bal", nb);
          return reply(balView(nb));
        } catch (e) { return reply(balView(b0, String((e as Error)?.message || e))); } // last known number + the reason
      }
      case "ai_bal_set": {
        if (!OKEY) throw new Fail("OPENAI_ADMIN_KEY is not set on the server", 500);
        const amount = Number(b.amount), low = Number(b.low);
        if (b.amount === "" || b.amount == null || !isFinite(amount) || amount < 0 || amount > 1e5) throw new Fail("invalid amount");
        if (b.low === "" || b.low == null || !isFinite(low) || low < 0 || low > 1e5) throw new Fail("invalid amount");
        const day = Math.floor(Date.now() / 864e5) * 86400;
        const spent0 = await openaiSpent(day);
        const nb: Bal = { amount, low, at: Date.now(), day, spent0, spent: spent0, checked: Date.now(), by: me.email };
        await kvSet("ai_bal", nb);
        return reply(balView(nb));
      }

      /* staff accounts */
      case "staff_list": {
        const j = await authAdmin("users?per_page=1000");
        const own = await ownerInfo(j.users || []);
        const roles: { email: string; role: string }[] = (await rest("staff_roles?select=email,role")) || [];
        const rm = new Map(roles.map((r) => [r.email.toLowerCase(), r.role]));
        const users = (j.users || []).map((u: any) => ({
          id: u.id, email: u.email, name: u.user_metadata?.name || "",
          role: normRole(rm.get(String(u.email || "").toLowerCase())),
          banned: !!(u.banned_until && new Date(u.banned_until).getTime() > Date.now()),
          lastIn: u.last_sign_in_at || null, created: u.created_at, me: u.id === me.id,
          owner: !!own && String(u.email || "").toLowerCase() === own.email,
          delegate: !!own && own.delegates.includes(String(u.email || "").toLowerCase()),
        }));
        return reply({ users, iAmOwner: !!own && own.email === me.email, mayTouchOwner: mayTouchOwner(own, me.email) });
      }
      case "staff_add": {
        const email = String(b.email || "").trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Fail("invalid email");
        const u = await authAdmin("users", {
          method: "POST",
          body: JSON.stringify({ email, password: okPw(b.password), email_confirm: true, user_metadata: { name: String(b.name || "").slice(0, 80) } }),
        });
        await setRole(email, normRole(b.role));
        return reply({ ok: true, id: u.id });
      }
      case "staff_update": {
        const id = String(b.id || "");
        if (!id) throw new Fail("missing user");
        const u = await authAdmin(`users/${id}`);
        const self = id === me.id;
        const own = await ownerInfo();
        if (!self) guardOwner(own, u.email, me);
        const patch: Record<string, unknown> = {};
        if (b.password != null) patch.password = okPw(b.password);
        if (b.name != null) patch.user_metadata = { ...(u.user_metadata || {}), name: String(b.name).slice(0, 80) };
        if (b.banned != null) {
          if (self) throw new Fail("you cannot deactivate your own account");
          patch.ban_duration = b.banned ? "876000h" : "none";
        }
        if (Object.keys(patch).length) await authAdmin(`users/${id}`, { method: "PUT", body: JSON.stringify(patch) });
        if (b.role != null) {
          if (self && b.role !== "admin") throw new Fail("you cannot remove your own admin role");
          await setRole(u.email, normRole(b.role));
        }
        return reply({ ok: true });
      }
      case "staff_delete": {
        const id = String(b.id || "");
        if (!id || id === me.id) throw new Fail("you cannot delete your own account");
        const u = await authAdmin(`users/${id}`);
        guardOwner(await ownerInfo(), u.email, me);
        await authAdmin(`users/${id}`, { method: "DELETE" });
        const o2 = await ownerInfo();
        if (o2?.delegates.includes(String(u.email || "").toLowerCase())) await kvSet("owner", { email: o2.email, delegates: o2.delegates.filter((x) => x !== String(u.email).toLowerCase()) });
        await rest(`staff_roles?email=eq.${encodeURIComponent(String(u.email || "").toLowerCase())}`, { method: "DELETE" });
        return reply({ ok: true });
      }
      case "staff_delegate": {
        // only the owner decides which admins may manage the owner account
        const own = await ownerInfo();
        if (!own || own.email !== me.email) throw new Fail("owner_only", 403);
        const u = await authAdmin(`users/${String(b.id || "")}`);
        const em = String(u.email || "").toLowerCase();
        const set = new Set(own.delegates);
        if (b.allow) set.add(em); else set.delete(em);
        set.delete(own.email);
        await kvSet("owner", { email: own.email, delegates: [...set] });
        return reply({ ok: true });
      }
      default:
        throw new Fail("unknown action");
    }
  } catch (e) {
    const f = e instanceof Fail ? e : new Fail(String((e as Error)?.message || e), 500);
    return reply({ error: f.message }, f.status);
  }
});
