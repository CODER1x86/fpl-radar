// FPL Radar read-only proxy: lets the FPL Radar web app read PUBLIC FPL endpoints for any team id.
// Only an allowlist of GET endpoints is forwarded; nothing that needs a login is reachable; responses are cached.
const FPL = "https://fantasy.premierleague.com/api";
const ROUTES = [
  [/^\/entry\/\d{1,9}\/$/, 300],
  [/^\/entry\/\d{1,9}\/history\/$/, 600],
  [/^\/entry\/\d{1,9}\/transfers\/$/, 600],
  [/^\/entry\/\d{1,9}\/event\/\d{1,2}\/picks\/$/, 600],
  [/^\/leagues-classic\/\d{1,9}\/standings\/$/, 300],
  [/^\/event\/\d{1,2}\/live\/$/, 60],
  [/^\/fixtures\/$/, 1800],
  [/^\/bootstrap-static\/$/, 300],
];

function cors(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim());
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin || "");
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Vary": "Origin",
  };
}

async function kick(env) {
  if (!env.GH_TOKEN) return "no GH_TOKEN";
  const r = await fetch("https://api.github.com/repos/CODER1x86/fpl-radar/actions/workflows/pipeline.yml/dispatches", {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.GH_TOKEN}`, "Accept": "application/vnd.github+json",
               "User-Agent": "fpl-radar-cron", "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { mode: "auto" } }),
  });
  return `dispatch ${r.status}`;
}

// Cadence gate: the pipeline publishes data/schedule.json (quiet = hourly, last 36 h before a deadline = every
// 5-10 min). The cron fires every 5 min but only starts a run when one is due. No schedule yet -> run.
async function due(env) {
  const base = (env.PAGES_URL || "https://coder1x86.github.io/fpl-radar/").replace(/\/$/, "");
  try {
    const r = await fetch(`${base}/data/schedule.json?ts=${Date.now()}`, { cf: { cacheTtl: 0 } });
    if (!r.ok) return [true, `schedule ${r.status}`];
    const s = await r.json();
    const ok = Date.now() >= Date.parse(s.next_due) - 90 * 1000;
    return [ok, `${s.phase} next ${s.next_due}`];
  } catch (e) { return [true, `schedule error ${e}`]; }
}

// Ask Radar: free Workers AI (10,000 Neurons/day on the Free plan; over the limit calls fail, nothing is billed).
// The app sends the question plus a compact summary of the user's own projections; the model answers ONLY from it.
// Optional `body.model` selects a preferred Workers AI model (falls back to the remaining models on error).
const MODELS = ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/meta/llama-3.1-8b-instruct"];
const MODEL_META = [
  { id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", label: "Llama 3.3 70B Fast", tier: "free", provider: "workers-ai" },
  { id: "@cf/meta/llama-4-scout-17b-16e-instruct", label: "Llama 4 Scout 17B", tier: "free", provider: "workers-ai" },
  { id: "@cf/meta/llama-3.1-8b-instruct", label: "Llama 3.1 8B", tier: "free", provider: "workers-ai" },
];
const SYSTEM = `You are FPL Radar, an expert Fantasy Premier League assistant for one manager. Use ONLY the CONTEXT block
(Radar model projections "xP", live FPL data: prices, status/news, ownership, transfers, points, form, fixtures, market)
plus the earlier messages of this chat. Rules:
- Read the whole chat: if the user already told you a decision (e.g. transfers they made), build on it; never repeat an
  earlier answer word for word. A short follow-up ("so?", "search", "ما تدور", "طب و...") refers to the previous topic.
- Player names may be written in Arabic or misspelled; the context lists how they were matched ("PLAYERS NAMED IN THE
  QUESTION"). Use those players' lines. If a named player really is not in the context, say which name you could not find.
- Status: SUSPENDED is a ban (not an injury); doubtful/injured come with a % and the official news text. Never invent
  injuries, news, quotes or statistics. You cannot browse news sites: if asked to search, say you used the live FPL data
  (give its time from DATA AS OF) and answer from it.
- If the deadline has passed, say so and talk about the next gameweek.
- Compare options with numbers: xP this GW, next 3 GWs, minutes, form, ownership, price trend, fixtures.
- Format: a clear recommendation first, then 2-5 short reasons with numbers, then confidence (high/medium/low) and
  what would change it. Under 220 words.
- Reply in the user's language and dialect: Egyptian Arabic (عامية مصرية) when the question is in Arabic; keep player
  and club names in Latin letters. NEVER output Chinese, Cyrillic or any other script characters.
- Answer EVERY part of a multi-part question clearly (e.g. if asked about both captaincy AND chips, give a clear call on both).
The CONTEXT may include SCREENSHOT SQUADS the user attached (read on their phone): a squad from a screenshot replaces the
public squad; "SCOUT SQUAD" is a rival's or a scouted team. When a scout squad is present, compare it with the user's
squad: shared players, the rival's differentials (threats) and the user's differentials (edges), with xP numbers.`;
// Lightweight edge per-IP sliding-window rate limiter using caches.default (25 req / 10 min / IP).
async function checkAiRateLimit(req, ctx, limit = 25, windowSec = 600) {
  try {
    const ip = req.headers.get("CF-Connecting-IP") || "anon";
    const bucket = Math.floor(Date.now() / (windowSec * 1000));
    const key = new Request(`https://rate.fpl-radar.internal/ai/${encodeURIComponent(ip)}/${bucket}`);
    const cache = caches.default;
    const hit = await cache.match(key);
    const count = hit ? (parseInt(await hit.text(), 10) || 0) : 0;
    if (count >= limit) return false;
    const next = new Response(String(count + 1), { headers: { "Cache-Control": `public, max-age=${windowSec}` } });
    if (ctx && ctx.waitUntil) ctx.waitUntil(cache.put(key, next));
    return true;
  } catch (_) {
    return true;
  }
}

async function ask(req, env, h, origin, ctx) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim());
  if (!allowed.includes(origin) && !/^http:\/\/localhost(:\d+)?$/.test(origin)) return Response.json({ error: "origin not allowed" }, { status: 403, headers: h });
  if (!env.AI) return Response.json({ error: "AI binding missing" }, { status: 503, headers: h });
  if (!(await checkAiRateLimit(req, ctx))) {
    return Response.json({ error: "rate limit reached (max 25 questions / 10 min) — wait a few minutes or switch to your own Gemini/Custom key" }, { status: 429, headers: h });
  }
  let body;
  try { body = await req.json(); } catch (e) { return Response.json({ error: "bad json" }, { status: 400, headers: h }); }
  const q = String(body.q || "").slice(0, 500), context = String(body.context || "").slice(0, 30000);
  if (!q.trim()) return Response.json({ error: "empty question" }, { status: 400, headers: h });
  // chat memory: the last few turns, text only (images never leave the phone)
  const past = (Array.isArray(body.history) ? body.history : []).slice(-10)
    .filter(m => m && (m.role === "user" || m.role === "assistant") && m.content)
    .map(m => ({ role: m.role, content: String(m.content).slice(0, 1500) }));
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: `CONTEXT:\n${context}` },
    { role: "assistant", content: "Got it. I will answer only from this data and the chat so far." }, ...past, { role: "user", content: `QUESTION: ${q}` }];
  const preferred = typeof body.model === "string" && MODELS.includes(body.model) ? body.model : null;
  const order = preferred ? [preferred, ...MODELS.filter(m => m !== preferred)] : MODELS;
  const wantStream = body.stream === true;
  let last = "";
  for (const m of order) {
    try {
      if (wantStream) {
        const stream = await env.AI.run(m, { messages, max_tokens: 700, temperature: 0.3, stream: true });
        if (stream) {
          return new Response(stream, {
            headers: { ...h, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Radar-Model": m },
          });
        }
      } else {
        const r = await env.AI.run(m, { messages, max_tokens: 700, temperature: 0.3 });
        const text = (r && (r.response || (r.result && r.result.response))) || "";
        if (text) return Response.json({ answer: text, model: m, provider: "workers-ai" }, { headers: h });
      }
    } catch (e) { last = String(e && e.message || e); }
  }
  const quota = /neuron|quota|limit|429/i.test(last);
  return Response.json({ error: quota ? "daily free limit reached — try again after 02:00 Cairo" : "AI unavailable", detail: last.slice(0, 200) }, { status: quota ? 429 : 502, headers: h });
}

// Cached upstream helper used by both /api/* and /bundle/:id
async function cachedFpl(path, ttl, ctx) {
  const target = FPL + path;
  const cache = caches.default;
  const key = new Request(target, { method: "GET" });
  let res = await cache.match(key);
  if (!res) {
    const up = await fetch(target, { headers: { "User-Agent": "FPL-Radar/4.0 (+https://github.com/CODER1x86/fpl-radar)", "Accept": "application/json" } });
    const ct = up.headers.get("Content-Type") || "";
    if (!up.ok || !ct.includes("json")) {
      return { ok: false, status: up.ok ? 503 : up.status, res: null };
    }
    res = new Response(up.body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` } });
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  return { ok: true, status: 200, res };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(due(env).then(async ([ok, why]) => console.log(why, ok ? await kick(env) : "skip")));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const origin = req.headers.get("Origin") || "";
    const h = cors(origin, env);
    if (req.method === "OPTIONS") return new Response(null, { headers: h });
    if (req.method === "POST" && url.pathname === "/ai") return ask(req, env, h, origin, ctx);
    if (req.method !== "GET") return new Response("method not allowed", { status: 405, headers: h });
    if (url.pathname === "/health") return Response.json({ ok: true }, { headers: h });
    if (url.pathname === "/ai/models") return Response.json({ models: MODEL_META }, { headers: h });
    // Single-round-trip team bundle: /bundle/{teamId}?gw={cur}
    const bm = url.pathname.match(/^\/bundle\/(\d{1,9})\/?$/);
    if (bm) {
      const tid = bm[1], gwHint = parseInt(url.searchParams.get("gw") || "0", 10);
      const [eR, hR, tR, pR] = await Promise.all([
        cachedFpl(`/entry/${tid}/`, 300, ctx),
        cachedFpl(`/entry/${tid}/history/`, 600, ctx),
        cachedFpl(`/entry/${tid}/transfers/`, 600, ctx),
        gwHint > 0 && gwHint <= 38 ? cachedFpl(`/entry/${tid}/event/${gwHint}/picks/`, 600, ctx) : Promise.resolve({ ok: false }),
      ]);
      if (!eR.ok || !hR.ok) return Response.json({ error: `upstream ${!eR.ok ? eR.status : hR.status}` }, { status: !eR.ok ? eR.status : hR.status, headers: h });
      const [entry, history, transfers] = await Promise.all([
        eR.res.json(), hR.res.json(), tR.ok ? tR.res.json().catch(() => []) : Promise.resolve([]),
      ]);
      let picks = pR.ok ? await pR.res.json().catch(() => null) : null;
      const ev = entry.current_event || gwHint;
      if (!picks && ev && ev !== gwHint) {
        const p2 = await cachedFpl(`/entry/${tid}/event/${ev}/picks/`, 600, ctx);
        if (p2.ok) picks = await p2.res.json().catch(() => null);
      }
      return Response.json({ entry, history, transfers, picks }, {
        headers: { ...h, "Cache-Control": "public, max-age=120" },
      });
    }
    const path = url.pathname.replace(/^\/api/, "");
    const route = ROUTES.find(([re]) => re.test(path));
    if (!route) return Response.json({ error: "endpoint not allowed" }, { status: 404, headers: h });
    const qs = path.startsWith("/leagues-classic/") ? (url.searchParams.get("page_standings") ? `?page_standings=${parseInt(url.searchParams.get("page_standings"), 10) || 1}` : "") : "";
    const got = await cachedFpl(path + qs, route[1], ctx);
    if (!got.ok) {
      return Response.json({ error: `upstream ${got.status}`, hint: got.status === 503 ? "FPL may be updating" : undefined }, { status: got.status, headers: h });
    }
    const out = new Response(got.res.body, got.res);
    for (const [k, v] of Object.entries(h)) out.headers.set(k, v);
    return out;
  },
};
