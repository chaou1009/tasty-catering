// Tasty Catering calendar feed (Supabase Edge Function "calendar").
// Google Calendar (or any calendar app) subscribes to:
//   https://<project>.supabase.co/functions/v1/calendar?t=<token>
// The token is created in the app: Settings → Calendar feed. A new token makes the old link stop working.
// Deploy with "Verify JWT" OFF (calendar apps cannot sign in); the token is the protection.
// The feed has no prices: date, time, venue, headcount, menu and requirements only.
const SB = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function rows(q: string) {
  const r = await fetch(`${SB}/rest/v1/docs?${q}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error("database " + r.status);
  return (await r.json()) as { id: string; data: any }[];
}
const txt = (s: unknown) =>
  String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
// fold lines longer than 75 bytes (RFC 5545)
function fold(line: string) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ""; }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}
const pad = (n: number) => String(n).padStart(2, "0");
const utc = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
const num = (v: unknown) => { const n = parseFloat(String(v ?? "").replace(/,/g, "")); return isFinite(n) ? n : null; };

function headcount(o: any) {
  return num(o.pax) || ((num(o.tables) && num(o.paxPerTable)) ? num(o.tables)! * num(o.paxPerTable)! : null);
}
function qtyText(o: any) {
  const hc = headcount(o);
  if (o.service === "packed") return hc ? `${hc} packs` : "";
  if (o.service === "round_table" && num(o.tables)) return `${o.tables} tables` + (num(o.paxPerTable) ? ` × ${o.paxPerTable} pax` : "");
  return hc ? `${hc} pax` : "";
}
const SV: Record<string, string> = { packed: "Packed meals", round_table: "Round table", buffet: "Buffet", other: "Other" };

function event(o: any, now: string) {
  const [y, m, d] = String(o.date).split("-").map(Number);
  const L: string[] = ["BEGIN:VEVENT", `UID:${o.id}@tasty-catering`, `DTSTAMP:${now}`];
  if (o.updatedAt) L.push(`LAST-MODIFIED:${utc(new Date(o.updatedAt))}`);
  const tm = /^(\d{1,2}):(\d{2})/.exec(o.time || "");
  if (tm) {
    // times are Malaysia time (UTC+8)
    const start = new Date(Date.UTC(y, m - 1, d, +tm[1] - 8, +tm[2]));
    L.push(`DTSTART:${utc(start)}`, `DTEND:${utc(new Date(start.getTime() + 2 * 3600e3))}`);
  } else {
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    L.push(`DTSTART;VALUE=DATE:${y}${pad(m)}${pad(d)}`,
      `DTEND;VALUE=DATE:${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}`);
  }
  const q = qtyText(o);
  const st = o.status === "Pending" ? " [Pending]" : "";
  L.push(`SUMMARY:${txt((o.customer || "Order") + (q ? " · " + q : "") + st)}`);
  if (o.venue) L.push(`LOCATION:${txt(o.venue)}`);
  const desc: string[] = [];
  desc.push([o.no, o.event, SV[o.service] || ""].filter(Boolean).join(" · "));
  if (o.contact) desc.push("Contact: " + o.contact);
  const items = (o.items || []).filter((i: any) => i && i.name);
  if (items.length) {
    desc.push("", "Menu:");
    items.forEach((i: any) => desc.push("- " + i.name + (num(i.qty) ? ` (${i.qty}${i.unit ? " " + i.unit : ""})` : "") + (i.kind === "out" ? " [outsourced]" : "")));
  }
  const req: string[] = [];
  if (o.service === "packed" && o.packaging) req.push("Packaging: " + o.packaging);
  if (o.cutleryType === "disposable") req.push("Disposable cutlery");
  if (o.cutleryType === "reusable") req.push("Reusable cutlery");
  if ((o.cutlery || []).length) req.push("Cutlery: " + o.cutlery.join(", "));
  if (o.tableCloth) req.push("Table cloth");
  if (o.setup) req.push("Buffet setup");
  if (o.childPortion) req.push("Children's portion");
  if (o.notes) req.push(String(o.notes));
  if (req.length) desc.push("", "Requirements:", ...req.map((r) => "- " + r));
  L.push(`DESCRIPTION:${txt(desc.join("\n"))}`);
  L.push("END:VEVENT");
  return L.map(fold).join("\r\n");
}

Deno.serve(async (req) => {
  try {
    const t = new URL(req.url).searchParams.get("t") || "";
    const set = await rows("col=eq.settings&id=eq.main&select=data");
    const tok = set[0]?.data?.calToken;
    if (!tok || t.length < 16 || t !== tok) return new Response("Not found", { status: 404 });
    const since = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const orders = (await rows("col=eq.orders&select=id,data")).map((r) => ({ ...r.data, id: r.id }))
      .filter((o) => /^\d{4}-\d\d-\d\d$/.test(o.date || "") && o.date >= since && o.status !== "Cancelled");
    const now = utc(new Date());
    const name = (set[0]?.data?.business || "Tasty Catering") + " orders";
    const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Tasty Catering//Orders//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      fold("X-WR-CALNAME:" + txt(name)), "X-WR-TIMEZONE:Asia/Kuala_Lumpur", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
      ...orders.map((o) => event(o, now)), "END:VCALENDAR"].join("\r\n") + "\r\n";
    return new Response(body, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-cache" } });
  } catch (e) {
    return new Response("Error: " + String((e as Error)?.message || e), { status: 500 });
  }
});
