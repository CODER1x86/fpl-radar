// Multi-provider AI adapter for Ask Radar (v4.0).
// Supports:
//   - Cloudflare Workers AI (free, default — zero key required, supports SSE streaming)
//   - Google Gemini (free tier & paid via x-goog-api-key header — never in URL query string!, supports SSE streaming)
//   - Antigravity / OpenAI-compatible / OpenRouter / Claude / local Ollama (BYOK, supports SSE streaming)
// Keys live strictly in browser storage (user chooses sessionStorage vs localStorage) and never touch GitHub or our servers.

const AI_PROVIDERS = (() => {
  const KEY = 'fr-ai-cfg';
  const SKEY = 'fr-ai-keys-session';

  const CATALOG = [
    { id: 'auto', provider: 'auto', model: '', label: 'Auto: Claude → Gemini → Free', badge: 'AUTO', providerLabel: 'Fallback chain', needsKey: false },
    { id: 'claude-opus-5-6', provider: 'anthropic', model: 'claude-opus-5-6', label: 'Claude Opus 5.6', badge: 'PAID', providerLabel: 'Anthropic Claude', needsKey: true },
    { id: 'claude-sonnet-5-6', provider: 'anthropic', model: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', badge: 'PAID', providerLabel: 'Anthropic Claude', needsKey: true },
    { id: 'claude-haiku-5-5', provider: 'anthropic', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', badge: 'PAID', providerLabel: 'Anthropic Claude', needsKey: true },
    { id: 'workers-llama-70b', provider: 'workers-ai', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', label: 'Llama 3.3 70B Fast', badge: 'FREE', providerLabel: 'Cloudflare Workers AI', needsKey: false },
    { id: 'workers-llama-4-scout', provider: 'workers-ai', model: '@cf/meta/llama-4-scout-17b-16e-instruct', label: 'Llama 4 Scout 17B', badge: 'FREE', providerLabel: 'Cloudflare Workers AI', needsKey: false },
    { id: 'workers-llama-8b', provider: 'workers-ai', model: '@cf/meta/llama-3.1-8b-instruct', label: 'Llama 3.1 8B', badge: 'FREE', providerLabel: 'Cloudflare Workers AI', needsKey: false },
    { id: 'gemini-2.5-flash', provider: 'gemini', model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', badge: 'FREE/PAID', providerLabel: 'Google Gemini', needsKey: true },
    { id: 'gemini-2.5-flash-lite', provider: 'gemini', model: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', badge: 'FREE', providerLabel: 'Google Gemini', needsKey: true },
    { id: 'gemini-2.5-pro', provider: 'gemini', model: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', badge: 'PAID', providerLabel: 'Google Gemini', needsKey: true },
    { id: 'custom-openai', provider: 'custom', model: '', label: 'Antigravity / Custom / Claude', badge: 'BYOK', providerLabel: 'OpenAI-Compatible', needsKey: false },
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

  // Strongest first inside each family: Claude, then Gemini, then the free Workers AI models.
  const DEFAULT_CHAIN = ['claude-sonnet-5-6', 'claude-haiku-5-5', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite',
    'workers-llama-70b', 'workers-llama-4-scout', 'workers-llama-8b'];

  const DEFAULT_CFG = {
    selectedId: 'auto',
    chain: DEFAULT_CHAIN.slice(),
    sessionOnly: false,
    anthropicKey: '',
    geminiKey: '',
    customUrl: 'https://openrouter.ai/api/v1',
    customModel: 'anthropic/claude-sonnet-4',
    customKey: '',
  };

  function getConfig() {
    try {
      const raw = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || 'null');
      const cfg = raw ? { ...DEFAULT_CFG, ...raw } : { ...DEFAULT_CFG };
      // v4.2 migration: people still on the old default (free Llama) move to the Auto chain once
      if (raw && !raw.chain && raw.selectedId === 'workers-llama-70b') cfg.selectedId = 'auto';
      if (!Array.isArray(cfg.chain) || !cfg.chain.length) cfg.chain = DEFAULT_CHAIN.slice();
      if (cfg.sessionOnly && typeof sessionStorage !== 'undefined') {
        const sk = JSON.parse(sessionStorage.getItem(SKEY) || 'null');
        if (sk) {
          cfg.geminiKey = sk.geminiKey || '';
          cfg.customKey = sk.customKey || '';
          cfg.anthropicKey = sk.anthropicKey || '';
        }
      }
      return cfg;
    } catch {
      return { ...DEFAULT_CFG };
    }
  }

  function saveConfig(patch) {
    const next = { ...getConfig(), ...patch };
    try {
      if (next.sessionOnly) {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(SKEY, JSON.stringify({ geminiKey: next.geminiKey || '', customKey: next.customKey || '', anthropicKey: next.anthropicKey || '' }));
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(KEY, JSON.stringify({ ...next, geminiKey: '', customKey: '', anthropicKey: '' }));
        }
      } else {
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SKEY);
        if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(next));
      }
    } catch { }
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

  // Generic SSE reader that extracts tokens from Workers AI (`{"response":"..."}`), OpenAI (`choices[0].delta.content`), or Gemini (`candidates[0].content.parts[0].text`).
  async function consumeSSE(body, onChunk) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '', acc = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const ln of lines) {
        const t = ln.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          if (j?.type === 'error') throw Object.assign(new Error(j.error?.message || 'stream error'), { status: j.error?.type === 'overloaded_error' ? 529 : 500, streamed: !!acc });
          const tok = (j?.type === 'content_block_delta' ? (j.delta?.text || '') : null) ?? j?.response ?? j?.choices?.[0]?.delta?.content ?? j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') ?? '';
          if (tok) { acc += tok; if (onChunk) onChunk(acc, tok); }
        } catch (e) { if (e && e.status) throw e; }
      }
    }
    return acc.trim();
  }

  async function askWorkersAI({ proxy, q, context, history, model, fetchFn, onChunk }) {
    if (!proxy) throw new Error('Cloudflare proxy URL is not configured');
    const wantStream = typeof onChunk === 'function';
    const r = await fetchFn(proxy + '/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': wantStream ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify({ q, context, history, model, stream: wantStream }),
    });
    const ct = (r.headers && r.headers.get && r.headers.get('Content-Type')) || '';
    if (r.ok && wantStream && r.body && ct.includes('text/event-stream')) {
      const text = await consumeSSE(r.body, onChunk);
      const usedModel = (r.headers.get && r.headers.get('X-Radar-Model')) || model;
      if (text) return { answer: text, model: usedModel, provider: 'workers-ai' };
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.answer) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    if (onChunk) onChunk(j.answer, j.answer);
    return { answer: j.answer, model: j.model || model, provider: 'workers-ai' };
  }

  async function askGemini({ apiKey, model, q, context, history, fetchFn, onChunk }) {
    if (!apiKey || !apiKey.trim()) throw new Error('Missing Google Gemini API key (open AI settings in Ask Radar)');
    const msgs = buildMessages(q, context, history);
    const systemText = msgs[0].content;
    const contents = msgs.slice(1).map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
    const wantStream = typeof onChunk === 'function';
    const action = wantStream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    // API key sent strictly via x-goog-api-key header (never in URL query string!)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:${action}`;
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents,
        generationConfig: { temperature: 0.3, maxOutputTokens: 900 },
      }),
    });
    const ct = (r.headers && r.headers.get && r.headers.get('Content-Type')) || '';
    if (r.ok && wantStream && r.body && ct.includes('text/event-stream')) {
      const text = await consumeSSE(r.body, onChunk);
      if (text) return { answer: text, model, provider: 'gemini' };
    }
    const j = await r.json().catch(() => ({}));
    const text = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!r.ok || !text) throw Object.assign(new Error(j?.error?.message || `Gemini HTTP ${r.status}`), { status: r.status });
    if (onChunk) onChunk(text, text);
    return { answer: text, model, provider: 'gemini' };
  }

  async function askCustom({ baseUrl, apiKey, model, q, context, history, fetchFn, onChunk }) {
    const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    const cleanModel = String(model || '').trim();
    if (!cleanUrl || !cleanModel) throw new Error('Set Base URL and Model ID in Ask Radar AI settings');
    const endpoint = cleanUrl.endsWith('/chat/completions') ? cleanUrl : `${cleanUrl}/chat/completions`;
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey && apiKey.trim()) headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    const wantStream = typeof onChunk === 'function';
    const r = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cleanModel,
        messages: buildMessages(q, context, history),
        temperature: 0.3,
        max_tokens: 900,
        stream: wantStream,
      }),
    });
    const ct = (r.headers && r.headers.get && r.headers.get('Content-Type')) || '';
    if (r.ok && wantStream && r.body && ct.includes('text/event-stream')) {
      const text = await consumeSSE(r.body, onChunk);
      if (text) return { answer: text, model: cleanModel, provider: 'custom' };
    }
    const j = await r.json().catch(() => ({}));
    const text = j?.choices?.[0]?.message?.content || j?.answer || '';
    if (!r.ok || !text) throw Object.assign(new Error(j?.error?.message || j?.error || `HTTP ${r.status}`), { status: r.status });
    if (onChunk) onChunk(text, text);
    return { answer: text, model: j.model || cleanModel, provider: 'custom' };
  }

  async function askAnthropic({ apiKey, model, q, context, history, fetchFn, onChunk }) {
    if (!apiKey || !apiKey.trim()) throw new Error('Missing Anthropic API key (open AI settings in Ask Radar)');
    const msgs = buildMessages(q, context, history);
    // Claude wants alternating turns: merge consecutive messages from the same side
    const turns = [];
    for (const m of msgs.slice(1)) {
      const last = turns[turns.length - 1];
      if (last && last.role === m.role) last.content += '\n\n' + m.content; else turns.push({ role: m.role, content: m.content });
    }
    const wantStream = typeof onChunk === 'function';
    const r = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey.trim(), 'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model, system: msgs[0].content, messages: turns, max_tokens: 900, temperature: 0.3, stream: wantStream }),
    });
    const ct = (r.headers && r.headers.get && r.headers.get('Content-Type')) || '';
    if (r.ok && wantStream && r.body && ct.includes('text/event-stream')) {
      const text = await consumeSSE(r.body, onChunk);
      if (text) return { answer: text, model, provider: 'anthropic' };
    }
    const j = await r.json().catch(() => ({}));
    const text = (j?.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    if (!r.ok || !text) throw Object.assign(new Error(j?.error?.message || `HTTP ${r.status}`), { status: r.status });
    if (onChunk) onChunk(text, text);
    return { answer: text, model: j.model || model, provider: 'anthropic' };
  }

  function askOne(entry, { proxy, q, context, history, cfg, fetchFn, onChunk }) {
    if (entry.provider === 'anthropic') return askAnthropic({ apiKey: cfg.anthropicKey, model: entry.model, q, context, history, fetchFn, onChunk });
    if (entry.provider === 'gemini') return askGemini({ apiKey: cfg.geminiKey, model: entry.model, q, context, history, fetchFn, onChunk });
    if (entry.provider === 'custom') return askCustom({ baseUrl: cfg.customUrl, apiKey: cfg.customKey, model: cfg.customModel, q, context, history, fetchFn, onChunk });
    return askWorkersAI({ proxy, q, context, history, model: entry.model, fetchFn, onChunk });
  }

  // Which chain entries can run now: Claude needs an Anthropic key, Gemini a Google key, free models the proxy.
  function usableChain(cfg = getConfig(), proxy = '') {
    const ids = (Array.isArray(cfg.chain) && cfg.chain.length ? cfg.chain : DEFAULT_CHAIN);
    return ids.map(id => CATALOG.find(x => x.id === id)).filter(Boolean).filter(e =>
      e.provider === 'anthropic' ? !!(cfg.anthropicKey || '').trim() :
      e.provider === 'gemini' ? !!(cfg.geminiKey || '').trim() :
      e.provider === 'custom' ? !!(cfg.customUrl && cfg.customModel) :
      e.provider === 'workers-ai' ? !!proxy : false);
  }

  // Try each model in order; move on when one fails before streaming anything (quota 429, overloaded 529,
  // 5xx, bad key, network). Once tokens have been shown, the error is returned instead of restarting.
  async function askChain({ proxy, q, context, history, cfg, fetchFn, onChunk }) {
    const chain = usableChain(cfg, proxy), skipped = [];
    if (!chain.length) throw new Error('No model available: add an Anthropic or Gemini key, or set the proxy');
    for (const entry of chain) {
      let streamed = false;
      const oc = onChunk ? (acc, tok) => { streamed = true; onChunk(acc, tok); } : null;
      try {
        const r = await askOne(entry, { proxy, q, context, history, cfg, fetchFn, onChunk: oc });
        return { ...r, model: r.model || entry.model, entry: entry.id, fallbackFrom: skipped };
      } catch (e) {
        if (streamed || (e && e.streamed)) throw e;
        skipped.push({ id: entry.id, label: entry.label, error: String((e && e.message) || e).slice(0, 120), status: e && e.status });
      }
    }
    throw Object.assign(new Error('All models failed: ' + skipped.map(x => `${x.label} (${x.error})`).join('; ')), { skipped });
  }

  async function ask({ proxy, q, context, history, cfg = getConfig(), fetchFn = fetch, onChunk = null }) {
    const entry = activeEntry(cfg);
    if (entry.provider === 'auto') return askChain({ proxy, q, context, history, cfg, fetchFn, onChunk });
    if (entry.provider === 'anthropic') return askOne(entry, { proxy, q, context, history, cfg, fetchFn, onChunk });
    if (entry.provider === 'gemini') {
      return askGemini({ apiKey: cfg.geminiKey, model: entry.model, q, context, history, fetchFn, onChunk });
    }
    if (entry.provider === 'custom') {
      return askCustom({ baseUrl: cfg.customUrl, apiKey: cfg.customKey, model: cfg.customModel, q, context, history, fetchFn, onChunk });
    }
    return askWorkersAI({ proxy, q, context, history, model: entry.model, fetchFn, onChunk });
  }

  return { CATALOG, DEFAULT_CFG, DEFAULT_CHAIN, getConfig, saveConfig, activeEntry, activeDisplay, buildMessages, consumeSSE, usableChain, ask };
})();

if (typeof module !== 'undefined') module.exports = { AI_PROVIDERS };
else window.AI_PROVIDERS = AI_PROVIDERS;
