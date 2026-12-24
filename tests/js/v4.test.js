const test = require('node:test');
const assert = require('node:assert/strict');
const { FREngine } = require('../../dashboard/engine.js');
const { AI_PROVIDERS } = require('../../dashboard/ai-providers.js');
const { INSPECTOR } = require('../../dashboard/inspector.js');

// ---- FREngine.scheduleChips --------------------------------------------------------------
test('scheduleChips assigns at most one chip per GW and each chip to its best free slot', () => {
  const rows = [
    { chip: 'bboost', available: true, value_now: 4, series: [{ gw: 17, value: 4 }, { gw: 18, value: 9 }, { gw: 19, value: 5 }] },
    { chip: '3xc', available: true, value_now: 5, series: [{ gw: 17, value: 5 }, { gw: 18, value: 8 }, { gw: 19, value: 6 }] },
    { chip: 'freehit', available: false, used_gw: 16 },
  ];
  const s = FREngine.scheduleChips(rows, [17, 18, 19]);
  const gws = s.map(x => x.gw);
  assert.equal(new Set(gws).size, gws.length, 'one chip per gameweek');
  assert.equal(s.length, 2, 'only available chips are scheduled');
  const bb = s.find(x => x.chip === 'bboost'), tc = s.find(x => x.chip === '3xc');
  assert.equal(bb.gw, 18); // 9 + 6 (TC GW19) = 15 beats 8 + 5 = 13
  assert.equal(tc.gw, 19);
});

test('scheduleChips nudges Free Hit away from GW19 so FH2 stays unlocked at GW20', () => {
  const rows = [{ chip: 'freehit', available: true, value_now: 3, series: [{ gw: 18, value: 3 }, { gw: 19, value: 3.1 }] }];
  const s = FREngine.scheduleChips(rows, [18, 19]);
  assert.equal(s[0].gw, 18);
});

// ---- AI_PROVIDERS.consumeSSE ---------------------------------------------------------------
function sseBody(chunks) {
  const enc = new TextEncoder(); let i = 0;
  return { getReader: () => ({ read: async () => i < chunks.length ? { value: enc.encode(chunks[i++]), done: false } : { value: undefined, done: true } }) };
}
test('consumeSSE reads Workers AI, OpenAI and Gemini tokens across split chunks', async () => {
  const seen = [];
  const text = await AI_PROVIDERS.consumeSSE(sseBody([
    'data: {"response":"Capt"}\n', 'data: {"response":"ain "}\n\ndata: {"choices":[{"delta":{"content":"Haa"}}]}\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"land"}]}}]}', '\ndata: [DONE]\n',
  ]), (acc) => seen.push(acc));
  assert.equal(text, 'Captain Haaland');
  assert.deepEqual(seen, ['Capt', 'Captain ', 'Captain Haa', 'Captain Haaland']);
});

test('ask() streams Workers AI replies through onChunk when the proxy returns SSE', async () => {
  const chunks = [];
  const fetchFn = async () => ({ ok: true, status: 200, body: sseBody(['data: {"response":"Hold "}\n', 'data: {"response":"Wirtz"}\n']),
    headers: { get: k => (k === 'Content-Type' ? 'text/event-stream' : k === 'X-Radar-Model' ? '@cf/meta/llama' : null) } });
  const r = await AI_PROVIDERS.ask({ proxy: 'https://p', q: 'x', context: '', history: [], cfg: { ...AI_PROVIDERS.DEFAULT_CFG }, fetchFn, onChunk: a => chunks.push(a) });
  assert.equal(r.answer, 'Hold Wirtz');
  assert.deepEqual(chunks, ['Hold ', 'Hold Wirtz']);
});

test('saveConfig with sessionOnly keeps API keys out of localStorage', () => {
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };
  global.localStorage = store(); global.sessionStorage = store();
  try {
    AI_PROVIDERS.saveConfig({ sessionOnly: true, geminiKey: 'AIza-secret', selectedId: 'gemini-flash' });
    const persisted = [...global.localStorage.m.values()].join('');
    assert.ok(!persisted.includes('AIza-secret'), 'key not in localStorage');
    assert.equal(AI_PROVIDERS.getConfig().geminiKey, 'AIza-secret', 'key readable from sessionStorage');
    AI_PROVIDERS.saveConfig({ sessionOnly: false });
    assert.equal(global.sessionStorage.m.size, 0, 'session copy removed when toggled off');
  } finally { delete global.localStorage; delete global.sessionStorage; }
});

// ---- FREngine.beamPlan -------------------------------------------------------------------------
function toyPlayers() {
  const P = {}; let id = 1;
  const add = (posn, team, c, b) => { P[id] = { id, posn, pos: ['', 'GKP', 'DEF', 'MID', 'FWD'][posn], team, t: 'T' + team, c, st: 'a', b }; return id++; };
  const sq = [];
  sq.push(add(1, 1, 4.5, [4, 4, 4]), add(1, 2, 4.0, [1, 1, 1]));
  for (let k = 0; k < 5; k++) sq.push(add(2, 3 + k, 4.5, [3, 3, 3]));
  for (let k = 0; k < 5; k++) sq.push(add(3, 8 + k, 6, [4, 4, 4]));
  for (let k = 0; k < 3; k++) sq.push(add(4, 13 + k, 7, [4, 4, 4]));
  const weak = sq[7]; P[weak].b = [0, 0, 0]; // a midfielder who stops scoring
  const late = add(3, 16, 6, [1, 1, 12]);   // a midfielder who only explodes in GW3
  const steady = add(3, 17, 6, [6, 6, 6]);
  return { P, sq, weak, late, steady };
}
test('beamPlan returns a valid multi-GW path that beats holding', () => {
  const { P, sq, weak } = toyPlayers();
  const b = FREngine.beamPlan(sq, P, 0, {}, 1, [1, 0.9, 0.8]);
  assert.equal(b.path.length, 3);
  assert.equal(b.squad.length, 15);
  assert.ok(!b.squad.includes(weak), 'the zero-xP player is sold');
  assert.ok(b.gain_vs_hold > 0);
  b.path.forEach(s => assert.ok(s.moves.length <= 2));
});
test('beamPlan respects the 3-per-club and budget rules', () => {
  const { P, sq } = toyPlayers();
  const b = FREngine.beamPlan(sq, P, 0.0, {}, 2, [1, 0.9, 0.8]);
  const clubs = {}; b.squad.forEach(i => { clubs[P[i].team] = (clubs[P[i].team] || 0) + 1; });
  assert.ok(Object.values(clubs).every(n => n <= 3));
  assert.ok(b.bank_after >= -1e-9);
  assert.ok(Number.isFinite(b.pts));
});

// ---- INSPECTOR.model ---------------------------------------------------------------------------
test('INSPECTOR.model builds fixtures, xP bars, set pieces and signal labels', () => {
  const p = { id: 7, n: 'Saka', t: 'ARS', pos: 'MID', c: 10.1, own: 30, st: 'd', ch: 75, news: 'Knock', b: [6.2, 0, 11.4], sp: 0.8,
    pen: 1, cor: 2, fk: null, signals: ['home', 'short_rest_60h', 'europe'] };
  const fixtures = { ARS: { 17: [['CRY', 'A', 2, 'x']], 19: [['IPS', 'H', 2, 'y'], ['BRE', 'A', 4, 'z']] } };
  const m = INSPECTOR.model(p, fixtures, [17, 18, 19], { rating: () => 77 });
  assert.equal(m.rows[0].opp, 'CRY (A)');
  assert.equal(m.rows[1].opp, null, 'GW18 blank');
  assert.equal(m.rows[2].n, 2, 'GW19 double');
  assert.equal(m.rows[2].fdr, 4, 'hardest leg drives FDR colour');
  assert.equal(m.xp5, 17.6);
  assert.deepEqual(m.setPieces.map(s => s.k), ['pen', 'cor']);
  assert.equal(m.mins, 80);
  assert.equal(m.rating, 77);
  assert.equal(INSPECTOR.sigLabel('short_rest_60h', 'en'), 'Short rest: 60h');
  assert.match(INSPECTOR.sigLabel('short_rest_60h', 'ar'), /60/);
  assert.equal(INSPECTOR.model(null), null);
});

// ---- chip planner regressions (best GW past expiry, wildcard carry, WC -> BB order) --------------
test('chipsPlan never picks a best GW after the half and aligns verdicts with the schedule', () => {
  const P = {}; let id = 1;
  const add = (posn, team, c, b) => { P[id] = { id, posn, pos: ['', 'GKP', 'DEF', 'MID', 'FWD'][posn], team, t: 'T' + team, c, st: 'a', b }; return id++; };
  const sq = [add(1, 1, 4.5, [3, 3, 3, 3, 3]), add(1, 2, 4, [1, 1, 1, 1, 1])];
  for (let k = 0; k < 5; k++) sq.push(add(2, 3 + k, 4.5, [3, 3, 3, 3, 3]));
  for (let k = 0; k < 5; k++) sq.push(add(3, 8 + k, 6, [4, 4, 4, 4, 4]));
  for (let k = 0; k < 2; k++) sq.push(add(4, 13 + k, 7, [4, 4, 4, 4, 4]));
  const star = add(4, 15, 15, [9, 9, 9, 20, 20]); sq.push(star);
  for (let k = 0; k < 6; k++) { add(1, 16, 4, [2, 2, 2, 2, 2]); add(2, 17, 4, [2, 2, 2, 2, 2]); add(3, 18, 4.5, [2, 2, 2, 2, 2]); add(4, 19, 4.5, [2, 2, 2, 2, 2]); }
  const sell = Object.fromEntries(sq.map(i => [i, P[i].c]));
  const c = FREngine.chipsPlan(sq, P, [17, 18, 19, 20, 21], { chips: [] }, 0.5, sell, [1, 0.9, 0.8, 0.7, 0.6]);
  for (const r of c.chips) { if (r.best_gw != null) assert.ok(r.best_gw <= 19, r.chip); }
  const wc = c.chips.find(r => r.chip === 'wildcard');
  assert.deepEqual(wc.series.map(x => x.gw), [17, 18, 19]);
  const planned = Object.fromEntries(c.schedule.map(s => [s.chip, s.gw]));
  for (const r of c.chips) {
    if (planned[r.chip] === 17) assert.ok(['use_now', 'use_before_expiry'].includes(r.verdict));
    else if (planned[r.chip]) assert.equal(r.verdict, 'planned');
  }
});
test('scheduleChips uses wildcard-squad values for chips placed after the wildcard', () => {
  const rows = [{ chip: 'wildcard', available: true, series: [{ gw: 17, value: 2 }, { gw: 18, value: 2 }] },
    { chip: 'bboost', available: true, series: [{ gw: 17, value: 4 }, { gw: 18, value: 4 }] }];
  const s = FREngine.scheduleChips(rows, [17, 18], { 'bboost|17|18': 9 });
  assert.deepEqual(s.map(x => [x.gw, x.chip]), [[17, 'wildcard'], [18, 'bboost']]);
  assert.equal(s[1].value, 9);
});
test('scheduleChips holds low-value chips when plenty of GWs remain, forces them at the end of the half', () => {
  const rows = [{ chip: 'bboost', available: true, series: [8, 9, 10, 11, 12].map(g => ({ gw: g, value: 6 })) },
    { chip: '3xc', available: true, series: [8, 9, 10, 11, 12].map(g => ({ gw: g, value: g === 10 ? 11 : 6 })) }];
  assert.deepEqual(FREngine.scheduleChips(rows, [8, 9, 10, 11, 12], {}, 19).map(x => [x.gw, x.chip]), [[10, '3xc']]);
  const s = FREngine.scheduleChips(rows, [17, 18, 19], {}, 19);
  assert.equal(s.length, 2); assert.ok(s.every(x => x.forced));
});
