// Tasty Catering AI proxy (Supabase Edge Function "ai").
// Keeps the AI provider's API key on the server. Only signed-in staff can call it
// The code below checks the user's login token itself, so "Verify JWT" can be on or off.
// Secrets (Supabase → Edge Functions → Secrets):
//   AI_PROVIDER = openai | gemini | anthropic
//   AI_KEY      = the provider's API key
//   AI_MODEL    = optional, overrides the default model below
const DEFAULTS: Record<string, string> = {
  openai: "gpt-6-luna",
  gemini: "gemini-3.6-flash",
  anthropic: "claude-sonnet-5-5",
};
const SYS = "Reply with one valid JSON value only. No markdown, no commentary.";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Img = { mime: string; data: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") || "";
    const u = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", {
      headers: { Authorization: auth, apikey: req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "" },
    });
    if (!auth || !u.ok) return reply({ error: "not signed in" }, 401);
    const who = await u.json();
    if (who.banned_until && new Date(who.banned_until).getTime() > Date.now()) return reply({ error: "account deactivated" }, 401);
    const provider = (Deno.env.get("AI_PROVIDER") || "openai").toLowerCase();
    const key = Deno.env.get("AI_KEY");
    if (!key) return reply({ error: "AI_KEY is not set on the server" }, 500);
    const model = Deno.env.get("AI_MODEL") || DEFAULTS[provider];
    const { prompt, images = [] } = (await req.json()) as { prompt: string; images?: Img[] };
    if (!prompt) return reply({ error: "missing prompt" }, 400);
    if (images.length > 4) return reply({ error: "too many images" }, 400);
    let r: Response, j: any, text = "";
    if (provider === "openai") {
      r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({
          model,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYS },
            { role: "user", content: [{ type: "text", text: prompt + "\n\nReturn JSON." },
              ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.data}` } }))] },
          ],
        }),
      });
      j = await r.json();
      if (!r.ok) return reply({ error: j.error?.message || String(r.status) }, 502);
      text = j.choices?.[0]?.message?.content || "";
    } else if (provider === "gemini") {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYS }] },
          contents: [{ role: "user", parts: [...images.map((i) => ({ inline_data: { mime_type: i.mime, data: i.data } })), { text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      });
      j = await r.json();
      if (!r.ok) return reply({ error: j.error?.message || String(r.status) }, 502);
      text = (j.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    } else {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model, max_tokens: 8000, system: SYS,
          messages: [{ role: "user", content: [
            ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
            { type: "text", text: prompt }] }],
        }),
      });
      j = await r.json();
      if (!r.ok) return reply({ error: j.error?.message || String(r.status) }, 502);
      text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    }
    return reply({ text });
  } catch (e) {
    return reply({ error: String((e as Error)?.message || e) }, 500);
  }
});
