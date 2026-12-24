// FPL Radar v3.1 — Fix Suite (clean-room open-data equivalents of Fantasy Football Fix's core tools)
// Strictly uses public FPL API / pipeline data. Zero paywalls, zero scraping.
// Includes:
//   1. Fix-style Player Rating (0–100) + Value Score (xP / £m)
//   2. Price Change Target Estimator (-100%..+100% progress bars based on net transfer velocity)
//   3. Head-to-Head Player Comparator (any 2 players side-by-side)
//   4. Fixture Difficulty Ticker (easiest → hardest club runs across the horizon)
//   5. Squad Effective Ownership (EO) Risk / Differential Scanner vs Top 100
// Exports pure helpers as FIXSUITE for Node unit testing.

const FIXSUITE = (() => {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Composite 0–100 rating from model xP (next 3 GWs), minutes security, ownership/status, and value.
  function playerRating(p) {
    if (!p) return 0;
    const b = Array.isArray(p.b) ? p.b : [];
    const xp3 = b.slice(0, 3).reduce((s, x) => s + (+x || 0), 0);
    const sp = p.sp != null ? +p.sp : (p.st === 'a' ? 0.85 : p.st === 'd' ? 0.5 : 0.1);
    const cost = Math.max(3.5, +p.c || 5.0);
    const xpPart = clamp((xp3 / 22) * 58, 0, 58);
    const minPart = clamp(sp * 24, 0, 24);
    const valPart = clamp(((xp3 / cost) / 3.2) * 18, 0, 18);
    const pen = (p.st === 'i' || p.st === 's' || p.st === 'u' || p.st === 'n') ? 22 : (p.st === 'd' ? 8 : 0);
    return Math.round(clamp(xpPart + minPart + valPart - pen, 0, 100));
  }

  // Price change target estimator (returns -100..+100 target progress & status label).
  // Honest estimate from public net transfer velocity relative to ownership base.
  function pricePredictor(playersList, limit = 12) {
    const scored = (playersList || [])
      .filter(p => p && p.st !== 'u' && p.st !== 'n')
      .map(p => {
        const net = p.ni != null ? +p.ni : (+p.tin || 0) - (+p.tout || 0);
        const base = Math.max(25000, (+p.own || 0) * 115000 * 0.18 + 30000);
        const pct = clamp(Math.round((net / base) * 100), -180, 180);
        const status = pct >= 95 ? 'rising' : pct >= 55 ? 'likely_rise' : pct <= -95 ? 'falling' : pct <= -55 ? 'likely_fall' : 'stable';
        return { id: p.id, n: p.n, t: p.t, c: p.c, own: +p.own || 0, net, pct, status };
      });
    const risers = scored.filter(x => x.net > 0).sort((a, b) => b.pct - a.pct).slice(0, limit);
    const fallers = scored.filter(x => x.net < 0).sort((a, b) => a.pct - b.pct).slice(0, limit);
    return { risers, fallers };
  }

  // Head-to-head comparison metrics between 2 players.
  function comparePlayers(a, b) {
    if (!a || !b) return null;
    const sumN = (p, k) => +((p.b || []).slice(0, k).reduce((s, x) => s + (+x || 0), 0)).toFixed(2);
    const val = (p, k) => +((sumN(p, k)) / Math.max(3.5, +p.c || 5)).toFixed(2);
    return [
      { key: 'rating', a: playerRating(a), b: playerRating(b), fmt: 'int', hi: true },
      { key: 'xp1', a: sumN(a, 1), b: sumN(b, 1), fmt: 'f1', hi: true },
      { key: 'xp3', a: sumN(a, 3), b: sumN(b, 3), fmt: 'f1', hi: true },
      { key: 'xp5', a: sumN(a, 5), b: sumN(b, 5), fmt: 'f1', hi: true },
      { key: 'val3', a: val(a, 3), b: val(b, 3), fmt: 'f2', hi: true },
      { key: 'price', a: +a.c || 0, b: +b.c || 0, fmt: 'gbp', hi: false },
      { key: 'own', a: +a.own || 0, b: +b.own || 0, fmt: 'pct', hi: null },
      { key: 'sp', a: Math.round((+a.sp || 0) * 100), b: Math.round((+b.sp || 0) * 100), fmt: 'pct', hi: true },
      { key: 'p90', a: +(a.u1 || 0), b: +(b.u1 || 0), fmt: 'f1', hi: true },
    ];
  }

  // Club fixture ticker sorted easiest → hardest by sum of FDR across horizon.
  function fixtureTicker(fdrRows) {
    return (fdrRows || []).map(row => {
      const cells = Array.isArray(row.fdr) ? row.fdr : [];
      const total = cells.reduce((s, x) => s + (+x || 3), 0);
      const avg = cells.length ? +(total / cells.length).toFixed(2) : 3;
      return { team: row.team, cells, total, avg };
    }).sort((a, b) => a.avg - b.avg);
  }

  // Effective Ownership (EO) rank-threat scanner comparing user's squad against elite top-100.
  function eoThreats(elitePlayers, mineSet) {
    const threats = [], edges = [];
    for (const r of (elitePlayers || [])) {
      const eo = +r.eo || 0;
      if (!mineSet.has(r.id) && eo >= 15) threats.push({ ...r, delta: -eo });
      else if (mineSet.has(r.id) && eo < 60) edges.push({ ...r, delta: +(100 - eo).toFixed(1) });
    }
    return {
      threats: threats.sort((a, b) => b.eo - a.eo).slice(0, 8),
      edges: edges.sort((a, b) => a.eo - b.eo).slice(0, 8),
    };
  }

  return { playerRating, pricePredictor, comparePlayers, fixtureTicker, eoThreats };
})();

if (typeof module !== 'undefined') module.exports = { FIXSUITE };
else (() => {
  const fmtVal = (v, f) => f === 'int' ? `${v}` : f === 'f1' ? f1(v) : f === 'f2' ? (+v).toFixed(2) : f === 'gbp' ? `£${f1(v)}m` : f === 'pct' ? `${v}%` : `${v}`;
  const state = { a: null, b: null };

  function renderFixSuite() {
    const box = document.querySelector('#fix-suite');
    if (!box || !D) return;
    const P = (D.byId && Object.keys(D.byId).length) ? D.byId : (PJ && window.FREngine ? FREngine.players(PJ) : {});
    const list = Object.values(P).filter(p => p && p.n).sort((a, b) => FIXSUITE.playerRating(b) - FIXSUITE.playerRating(a));
    if (!list.length) { box.innerHTML = `<div class="card empty">${t('none')}</div>`; return; }

    const mine = new Set((D.projection && D.projection.squad) || []);
    if (!state.a || !P[state.a]) state.a = list[0].id;
    if (!state.b || !P[state.b]) state.b = (list.find(x => x.id !== state.a) || list[0]).id;

    // 1. Price Change Predictor
    const pred = FIXSUITE.pricePredictor(list, 8);
    const predRow = r => {
      const w = Math.min(100, Math.abs(r.pct));
      const cls = r.net > 0 ? (r.pct >= 95 ? 'fx-rise' : 'fx-up') : (r.pct <= -95 ? 'fx-fall' : 'fx-dn');
      const badge = r.status === 'rising' ? '🔥 +0.1' : r.status === 'falling' ? '❄️ -0.1' : `${r.pct > 0 ? '+' : ''}${r.pct}%`;
      return `<div class="fx-pr-row">
        <div class="fx-pr-info"><b>${mine.has(r.id) ? '★ ' : ''}${esc(r.n)}</b> <span class="mute small">${esc(r.t)} · £${f1(r.c)}m</span></div>
        <div class="fx-pbar"><i class="${cls}" style="width:${w}%"></i></div>
        <span class="fx-pct num ${cls}">${badge}</span>
      </div>`;
    };

    // 2. Top Fix Ratings
    const topRated = list.slice(0, 10).map(p => {
      const rt = FIXSUITE.playerRating(p);
      const xp3 = ((p.b || []).slice(0, 3).reduce((s, x) => s + (+x || 0), 0));
      return `<div class="row"><span>${mine.has(p.id) ? '★ ' : ''}<b>${esc(p.n)}</b> <span class="mute small">${esc(p.t)} · £${f1(p.c)}m · ${f1(xp3)} xP</span></span>
        <span class="tag ${rt >= 75 ? 'ok' : rt >= 55 ? 'warn' : ''}">${rt}/100</span></div>`;
    }).join('');

    // 3. Head-to-Head Comparator
    const pA = P[state.a], pB = P[state.b];
    const cmp = FIXSUITE.comparePlayers(pA, pB) || [];
    const optHTML = sel => list.slice(0, 120).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.n)} (${esc(p.t)} · £${f1(p.c)}m)</option>`).join('');
    const labelMap = {
      rating: t('fxRating'), xp1: 'xP (GW)', xp3: 'xP (3 GWs)', xp5: 'xP (5 GWs)',
      val3: t('fxVal3'), price: t('sPrice'), own: t('sOwn'), sp: t('fxStartP'), p90: t('sP90'),
    };
    const h2hRows = cmp.map(r => {
      const aWin = r.hi === true ? r.a > r.b : r.hi === false ? r.a < r.b : false;
      const bWin = r.hi === true ? r.b > r.a : r.hi === false ? r.b < r.a : false;
      return `<div class="fx-h2h-row">
        <span class="num ${aWin ? 'ok fx-win' : ''}">${fmtVal(r.a, r.fmt)}</span>
        <span class="k small">${esc(labelMap[r.key] || r.key)}</span>
        <span class="num ${bWin ? 'ok fx-win' : ''}">${fmtVal(r.b, r.fmt)}</span>
      </div>`;
    }).join('');

    // 4. EO Rank-Threat Scanner
    const elite = (D.elite && D.elite.players) || [];
    const eo = FIXSUITE.eoThreats(elite, mine);
    const eoHTML = elite.length
      ? `<div class="small mute" style="margin-bottom:6px">${t('fxEoSub')}</div>
         <div class="fx-k">${t('fxThreats')}</div>
         ${eo.threats.map(x => `<div class="row"><span><b>${esc((P[x.id] || {}).n || '#' + x.id)}</b></span><span class="v num bad">${x.eo}% EO</span></div>`).join('') || `<div class="small mute">—</div>`}
         <div class="fx-k" style="margin-top:8px">${t('fxEdges')}</div>
         ${eo.edges.map(x => `<div class="row"><span><b>${esc((P[x.id] || {}).n || '#' + x.id)}</b></span><span class="v num ok">${x.eo}% EO</span></div>`).join('') || `<div class="small mute">—</div>`}`
      : `<div class="small mute">${t('none')}</div>`;

    box.innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <h2 style="margin:0">📈 ${t('fxPriceTitle')}</h2>
          <span class="tag">${t('fxEstBadge')}</span>
        </div>
        <p class="small mute" style="margin-top:6px">${t('fxPriceSub')}</p>
        <div class="fx-k">${t('prRise')}</div>
        ${pred.risers.length ? pred.risers.map(predRow).join('') : `<div class="small mute">${t('none')}</div>`}
        <div class="fx-k" style="margin-top:10px">${t('prFall')}</div>
        ${pred.fallers.length ? pred.fallers.map(predRow).join('') : `<div class="small mute">${t('none')}</div>`}
      </div>

      <div class="card">
        <h2>⚖️ ${t('fxH2hTitle')}</h2>
        <div class="two" style="margin-bottom:10px">
          <select id="fx-cmp-a" aria-label="Player A">${optHTML(state.a)}</select>
          <select id="fx-cmp-b" aria-label="Player B">${optHTML(state.b)}</select>
        </div>
        <div class="fx-h2h-head"><b>${esc(pA.n)}</b><span class="mute small">VS</span><b>${esc(pB.n)}</b></div>
        ${h2hRows}
      </div>

      <div class="card">
        <h2>⭐ ${t('fxTopTitle')}</h2>
        <p class="small mute">${t('fxTopSub')}</p>
        ${topRated}
      </div>

      <div class="card">
        <h2>🎯 ${t('fxEoTitle')}</h2>
        ${eoHTML}
      </div>
    `;

    const sA = document.querySelector('#fx-cmp-a'), sB = document.querySelector('#fx-cmp-b');
    if (sA) sA.onchange = () => { state.a = +sA.value; renderFixSuite(); };
    if (sB) sB.onchange = () => { state.b = +sB.value; renderFixSuite(); };
  }

  window.renderFixSuite = renderFixSuite;
  // used by the Player Inspector: open the comparator with this player as A
  window.fixCompare = (a, b) => { state.a = +a; if (b) state.b = +b; else if (state.b === state.a) state.b = null; go('explore', 'fix'); renderFixSuite(); };
  const isVisible = () => { const el = document.querySelector('[data-pane="explore:fix"]'); return el && el.classList.contains('on'); };
  const prevOnData = window.onData;
  window.onData = () => { if (prevOnData) prevOnData(); if (isVisible()) renderFixSuite(); };
  const prevOnPane = window.onPane;
  window.onPane = (v, p) => { if (prevOnPane) prevOnPane(v, p); if (v === 'explore' && p === 'fix') renderFixSuite(); };
})();
