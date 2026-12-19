// Multi-provider AI adapter for Ask Radar.
// Supports:
//   - Cloudflare Workers AI (free, default — zero key required)
//   - Google Gemini (free tier & paid via Google AI Studio API key)
//   - Antigravity / OpenAI-compatible / OpenRouter / Claude / local Ollama (BYOK)
// Keys are stored strictly in browser localStorage and never leave the user's device except to the chosen provider.

const AI_PROVIDERS = (() => {
  const KEY = 'fr-ai-cfg';

  const CATALOG = [
    {
      id: 'workers-llama-70b',
      provider: 'workers-ai',
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      label: 'Llama 3.3 70B Fast',
      badge: 'FREE',
      providerLabel: 'Cloudflare Workers AI',
      needsKey: false,
    },
    {
      id: 'workers-llama-4-scout',
      provider: 'workers-ai',
      model: '@cf/meta/llama-4-scout-17b-16e-instruct',
      label: 'Llama 4 Scout 17B',
      badge: 'FREE',
      providerLabel: 'Cloudflare Workers AI',
      needsKey: false,
    },
    {
      id: 'workers-llama-8b',
      provider: 'workers-ai',
      model: '@cf/meta/llama-3.1-8b-instruct',
      label: 'Llama 3.1 8B',
      badge: 'FREE',
      providerLabel: 'Cloudflare Workers AI',
      needsKey: false,
    },
    {
      id: 'gemini-2.5-flash',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      label: 'Gemini 2.5 Flash',
      badge: 'FREE/PAID',
      providerLabel: 'Google Gemini',
      needsKey: true,
    },
    {
      id: 'gemini-2.5-flash-lite',
      provider: 'gemini',
      model: 'gemini-2.5-flash-lite',
      label: 'Gemini 2.5 Flash-Lite',
      badge: 'FREE',
      providerLabel: 'Google Gemini',
      needsKey: true,
    },
    {
      id: 'gemini-2.5-pro',
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      label: 'Gemini 2.5 Pro',
      badge: 'PAID',
      providerLabel: 'Google Gemini',
      needsKey: true,
    },
    {
      id: 'custom-openai',
      provider: 'custom',
      model: '',
      label: 'Antigravity / Custom / Claude',
      badge: 'BYOK',
      providerLabel: 'OpenAI-Compatible',
      needsKey: false,
    },
  ];

  const SYSTEM_PROMPT = `You are FPL Radar, an expert Fantasy Premier League assistant for one manager. Use ONLY the CONTEXT block
(Radar model projections "xP", live FPL data: prices, status/news, ownership, transfers, points, form, fixtures, market, competitions)
plus the earlier messages of this chat. Rules:
- Read the whole chat: build on prior decisions; never repeat an earlier answer word for word.
- Player names may be written in Arabic or misspelled; use "PLAYERS NAMED IN THE QUESTION".
- Status: SUSPENDED is a ban (not an injury); doubtful/injured come with a % and official news text. Never invent injuries or stats.
- If the deadline has passed, say so and focus on the next gameweek.
- Highlight the Festive Fixtures League (GW16-GW19 clean slate) and first-half chip deadline (use WC/FH/TC/BB before GW19!) when relevant.
- Compare options with numbers: xP this GW, next 3 GWs, minutes, form, ownership, price trend, fixtures.
- Format: clear recommendation first, then 2-5 concise reasons with numbers, then confidence (high/medium/low). Under 220 words.
- Reply in the user's language and dialect: Egyptian Arabic (عامية مصرية) when asked in Arabic; keep player & club names in Latin letters. NEVER output Chinese, Cyrillic or any other script characters.
- Answer EVERY part of a multi-part question clearly (e.g. if asked about both captaincy AND chips, cover both).`;

  const DEFAULT_CFG = {
    selectedId: 'workers-llama-70b',
    geminiKey: '',
    customUrl: 'https://openrouter.ai/api/v1',
    customModel: 'anthropic/claude-sonnet-4',
    customKey: '',
  };

  function getConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      return raw ? { ...DEFAULT_CFG, ...raw } : { ...DEFAULT_CFG };
    } catch {
      return { ...DEFAULT_CFG };
    }
  }

  function saveConfig(patch) {
    const next = { ...getConfig(), ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { }
    return next;
  }

  function activeEntry(cfg = getConfig()) {
    return CATALOG.find(x => x.id === cfg.selectedId) || CATALOG[0];
  }

  function activeDisplay(cfg = getConfig()) {
    const entry = activeEntry(cfg);
    if (entry.provider === 'custom') {
      const m = (cfg.customModel || '').trim();
      return { label: m ? m.split('/').pop() : entry.label, badge: entry.badge, provider: entry.providerLabel };
    }
    return { label: entry.label, badge: entry.badge, provider: entry.providerLabel };
  }

  function buildMessages(q, context, history) {
    const past = (Array.isArray(history) ? history : []).slice(-10)
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && m.content)
      .map(m => ({ role: m.role, content: String(m.content).slice(0, 1500) }));
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `CONTEXT:\n${String(context || '').slice(0, 30000)}` },
      { role: 'assistant', content: 'Got it. I will answer strictly from this live data and conversation.' },
      ...past,
      { role: 'user', content: `QUESTION: ${String(q || '').slice(0, 800)}` },
    ];
  }

  async function askWorkersAI({ proxy, q, context, history, model, fetchFn }) {
    if (!proxy) throw new Error('Cloudflare proxy URL is not configured');
    const r = await fetchFn(proxy + '/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, context, history, model }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.answer) throw new Error(j.error || `HTTP ${r.status}`);
    return { answer: j.answer, model: j.model || model, provider: 'workers-ai' };
  }

  async function askGemini({ apiKey, model, q, context, history, fetchFn }) {
    if (!apiKey || !apiKey.trim()) throw new Error('Missing Google Gemini API key (open AI settings in Ask Radar)');
    const msgs = buildMessages(q, context, history);
    const systemText = msgs[0].content;
    const contents = msgs.slice(1).map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents,
        generationConfig: { temperature: 0.3, maxOutputTokens: 900 },
      }),
    });
    const j = await r.json().catch(() => ({}));
    const text = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!r.ok || !text) throw new Error(j?.error?.message || `Gemini HTTP ${r.status}`);
    return { answer: text, model, provider: 'gemini' };
  }

  async function askCustom({ baseUrl, apiKey, model, q, context, history, fetchFn }) {
    const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    const cleanModel = String(model || '').trim();
    if (!cleanUrl || !cleanModel) throw new Error('Set Base URL and Model ID in Ask Radar AI settings');
    const endpoint = cleanUrl.endsWith('/chat/completions') ? cleanUrl : `${cleanUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey && apiKey.trim()) headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    const r = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cleanModel,
        messages: buildMessages(q, context, history),
        temperature: 0.3,
        max_tokens: 900,
      }),
    });
    const j = await r.json().catch(() => ({}));
    const text = j?.choices?.[0]?.message?.content || j?.answer || '';
    if (!r.ok || !text) throw new Error(j?.error?.message || j?.error || `HTTP ${r.status}`);
    return { answer: text, model: j.model || cleanModel, provider: 'custom' };
  }

  async function ask({ proxy, q, context, history, cfg = getConfig(), fetchFn = fetch }) {
    const entry = activeEntry(cfg);
    if (entry.provider === 'gemini') {
      return askGemini({ apiKey: cfg.geminiKey, model: entry.model, q, context, history, fetchFn });
    }
    if (entry.provider === 'custom') {
      return askCustom({ baseUrl: cfg.customUrl, apiKey: cfg.customKey, model: cfg.customModel, q, context, history, fetchFn });
    }
    return askWorkersAI({ proxy, q, context, history, model: entry.model, fetchFn });
  }

  return { CATALOG, DEFAULT_CFG, getConfig, saveConfig, activeEntry, activeDisplay, buildMessages, ask };
})();

if (typeof module !== 'undefined') module.exports = { AI_PROVIDERS };
else window.AI_PROVIDERS = AI_PROVIDERS;
