const test = require('node:test');
const assert = require('node:assert/strict');
const { AI_PROVIDERS } = require('../../dashboard/ai-providers.js');
const { COMP } = require('../../dashboard/competitions.js');
const { FIXSUITE } = require('../../dashboard/fix-suite.js');

test('AI_PROVIDERS catalog includes free Workers AI, Gemini free/paid, and custom BYOK', () => {
  const providers = new Set(AI_PROVIDERS.CATALOG.map(m => m.provider));
  assert.ok(providers.has('workers-ai'));
  assert.ok(providers.has('gemini'));
  assert.ok(providers.has('custom'));
  assert.ok(AI_PROVIDERS.CATALOG.some(m => m.model === 'gemini-2.5-flash'));
  assert.ok(AI_PROVIDERS.CATALOG.some(m => m.model === 'gemini-2.5-pro'));
});

test('AI_PROVIDERS routes Gemini and OpenAI-compatible requests cleanly', async () => {
  let calledUrl = '';
  const mockGemini = async (url) => {
    calledUrl = url;
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Captain Haaland!' }] } }] }) };
  };
  const r1 = await AI_PROVIDERS.ask({
    q: 'who to captain?',
    context: 'Haaland xP 8.2',
    history: [],
    cfg: { selectedId: 'gemini-2.5-flash', geminiKey: 'test-key' },
    fetchFn: mockGemini,
  });
  assert.match(calledUrl, /generativelanguage\.googleapis\.com/);
  assert.equal(r1.provider, 'gemini');
  assert.equal(r1.answer, 'Captain Haaland!');

  const mockCustom = async (url) => {
    calledUrl = url;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Go Salah!' } }], model: 'anthropic/claude-sonnet-4' }) };
  };
  const r2 = await AI_PROVIDERS.ask({
    q: 'cap?',
    context: 'Salah xP 7.9',
    history: [],
    cfg: { selectedId: 'custom-openai', customUrl: 'https://openrouter.ai/api/v1', customModel: 'anthropic/claude-sonnet-4', customKey: 'sk-x' },
    fetchFn: mockCustom,
  });
  assert.equal(calledUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(r2.provider, 'custom');
  assert.equal(r2.answer, 'Go Salah!');
});

test('COMP.rangeStats computes net points, hits, best and worst GW', () => {
  const hist = [
    { event: 14, points: 62, event_transfers_cost: 0 },
    { event: 15, points: 34, event_transfers_cost: 4 },
    { event: 16, points: 71, event_transfers_cost: 0 },
    { event: 17, points: 55, event_transfers_cost: 4 },
  ];
  const f = COMP.rangeStats(hist, 16, 19);
  assert.equal(f.gws, 2);
  assert.equal(f.gross, 126);
  assert.equal(f.hits, 4);
  assert.equal(f.net, 122);
  assert.equal(f.best.gw, 16);
  assert.equal(f.worst.gw, 17);
});

test('COMP.unusedHalfChips flags urgent expiry before GW19 and schedules 1 chip per GW', () => {
  const s = COMP.unusedHalfChips([{ name: 'wildcard', event: 8 }], 16);
  assert.equal(s.gwsLeft, 4);
  assert.equal(s.urgent, true);
  assert.equal(s.mustPlayEveryGw, false);
  assert.deepEqual(s.unused, ['freehit', 'bboost', '3xc']);
  assert.deepEqual(s.schedule.map(x => [x.gw, x.chip]), [[16, 'bboost'], [17, 'freehit'], [18, '3xc']]);

  const sAll = COMP.unusedHalfChips([], 16);
  assert.equal(sAll.mustPlayEveryGw, true);
  assert.equal(sAll.schedule.length, 4);
  assert.equal(sAll.schedule.find(x => x.chip === 'freehit').gw, 18); // avoids GW19 lock
});

test('COMP.rankTier classifies global percentile tiers', () => {
  assert.equal(COMP.rankTier(50000, 10000000).label, 'Top 1%');
  assert.equal(COMP.rankTier(800000, 10000000).label, 'Top 10%');
});

test('FIXSUITE.playerRating penalizes injured players and rewards high xP', () => {
  const fit = { b: [7, 6, 7], sp: 0.95, c: 8.0, st: 'a' };
  const inj = { b: [7, 6, 7], sp: 0.95, c: 8.0, st: 'i' };
  assert.ok(FIXSUITE.playerRating(fit) > FIXSUITE.playerRating(inj));
  assert.ok(FIXSUITE.playerRating(fit) >= 70);
});

test('FIXSUITE.pricePredictor separates risers and fallers with target %', () => {
  const out = FIXSUITE.pricePredictor([
    { id: 1, n: 'A', t: 'ARS', c: 8, own: 20, tin: 500000, tout: 50000, st: 'a' },
    { id: 2, n: 'B', t: 'MCI', c: 9, own: 25, tin: 20000, tout: 600000, st: 'a' },
  ]);
  assert.equal(out.risers[0].n, 'A');
  assert.ok(out.risers[0].pct > 0);
  assert.equal(out.fallers[0].n, 'B');
  assert.ok(out.fallers[0].pct < 0);
});

test('FIXSUITE.eoThreats splits top-100 threats and user differentials', () => {
  const res = FIXSUITE.eoThreats(
    [{ id: 10, eo: 140 }, { id: 20, eo: 12 }, { id: 30, eo: 55 }],
    new Set([20])
  );
  assert.deepEqual(res.threats.map(x => x.id), [10, 30]);
  assert.deepEqual(res.edges.map(x => x.id), [20]);
});
