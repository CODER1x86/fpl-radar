// FPL Radar v3 — Competitions Hub
// Covers:
//   1. Festive Fixtures League (GW16–GW19, clean slate starting Dec 19, 2026) + Best XI Optimizer + Chip Expiry Advisor
//   2. Second Chance League (GW6+ cumulative tracker)
//   3. FPL Challenge (weekly mode helper + Top single-GW XI)
//   4. Overall Cup & Global Rank Tier badges
// Exports pure helpers as COMP for Node unit testing.

const COMP = (() => {
  const FESTIVE_START = 16;
  const FESTIVE_END = 19;
  const SECOND_CHANCE_START = 6;
  const ALL_CHIPS = ['wildcard', 'freehit', 'bboost', '3xc'];
  const FORMS = [[3, 4, 3], [3, 5, 2], [4, 4, 2], [4, 3, 3], [4, 5, 1], [5, 3, 2], [5, 4, 1]];

  function rangeStats(historyCurrent, fromGw, toGw = 38) {
    const rows = (historyCurrent || []).filter(r => r && r.event >= fromGw && r.event <= toGw);
    if (!rows.length) {
      return { gws: 0, gross: 0, hits: 0, net: 0, avg: 0, best: null, worst: null, rows: [] };
    }
    const enriched = rows.map(r => ({
      gw: r.event,
      points: +r.points || 0,
      hits: +r.event_transfers_cost || 0,
      net: (+r.points || 0) - (+r.event_transfers_cost || 0),
      rank: r.overall_rank || null,
    }));
    const gross = enriched.reduce((s, r) => s + r.points, 0);
    const hits = enriched.reduce((s, r) => s + r.hits, 0);
    const net = gross - hits;
    const best = enriched.reduce((a, b) => (b.net > a.net ? b : a));
    const worst = enriched.reduce((a, b) => (b.net < a.net ? b : a));
    return {
      gws: enriched.length,
      gross,
      hits,
      net,
      avg: +(net / enriched.length).toFixed(1),
      best,
      worst,
      rows: enriched,
    };
  }

  function unusedHalfChips(chipsUsed, nextGw) {
    const lo = nextGw <= 19 ? 1 : 20;
    const hi = nextGw <= 19 ? 19 : 38;
    const used = new Set((chipsUsed || []).filter(c => c && c.event >= lo && c.event <= hi).map(c => c.name));
    const unused = ALL_CHIPS.filter(c => !used.has(c));
    const gwsLeft = Math.max(0, hi - nextGw + 1);
    const mustPlayEveryGw = unused.length >= gwsLeft && gwsLeft > 0;
    const schedule = buildChipSchedule(unused, nextGw, hi);
    return { half: [lo, hi], used: [...used], unused, gwsLeft, mustPlayEveryGw, urgent: unused.length > 0 && gwsLeft <= 4, schedule };
  }

  // Optimal rule-safe GW-by-GW chip order for the current half (2026/27: 1 chip/GW max, use-it-or-lose-it,
  // avoid Free Hit on GW19 so second-half FH2 stays unlocked right at GW20).
  function buildChipSchedule(unused, nextGw, hi) {
    if (!unused || !unused.length || nextGw > hi) return [];
    const order = ['wildcard', 'bboost', 'freehit', '3xc'].filter(c => unused.includes(c));
    const slots = [];
    for (let g = nextGw; g <= hi && slots.length < order.length; g++) slots.push(g);
    const out = order.map((chip, idx) => {
      const gw = slots[idx];
      const warn = chip === 'freehit' && gw === 19 ? 'Locks FH2 until GW21' : null;
      return { gw, chip, warn };
    });
    return out;
  }

  function festiveIndices(gws) {
    const out = [];
    (gws || []).forEach((g, idx) => {
      if (g >= FESTIVE_START && g <= FESTIVE_END) out.push(idx);
    });
    return out;
  }

  function sumWindowXP(player, idxs) {
    if (!player || !Array.isArray(player.b)) return 0;
    if (!idxs.length) return +player.b.slice(0, 4).reduce((s, x) => s + (+x || 0), 0).toFixed(2);
    return +idxs.reduce((s, i) => s + (+player.b[i] || 0), 0).toFixed(2);
  }

  // Greedy max-xP valid XI (max 3 per club, no budget limit — ideal for Festive ceiling & FPL Challenge).
  function bestWindowXI(playersMap, idxs, mineSet = new Set()) {
    const list = Object.values(playersMap || {})
      .filter(p => p && p.posn >= 1 && p.posn <= 4 && p.st !== 'u' && p.st !== 'n')
      .map(p => ({ ...p, wxp: sumWindowXP(p, idxs) }))
      .sort((a, b) => b.wxp - a.wxp);
    if (list.length < 15) return null;

    let best = null;
    for (const [d, m, f] of FORMS) {
      const need = { 1: 1, 2: d, 3: m, 4: f };
      const got = { 1: [], 2: [], 3: [], 4: [] };
      const clubs = {};
      for (const p of list) {
        if (got[p.posn].length >= need[p.posn]) continue;
        if ((clubs[p.t] || 0) >= 3) continue;
        got[p.posn].push(p);
        clubs[p.t] = (clubs[p.t] || 0) + 1;
      }
      const xi = [].concat(got[1], got[2], got[3], got[4]);
      if (xi.length !== 11) continue;
      const cap = xi.reduce((a, b) => (b.wxp > a.wxp ? b : a));
      const xp = +(xi.reduce((s, p) => s + p.wxp, 0) + cap.wxp).toFixed(1);
      const cost = +xi.reduce((s, p) => s + (+p.c || 0), 0).toFixed(1);
      if (!best || xp > best.xp) {
        best = { xi, formation: `${d}-${m}-${f}`, captain: cap, xp, cost };
      }
    }
    const targets = list.filter(p => !mineSet.has(p.id) && p.st === 'a').slice(0, 6);
    return best ? { ...best, targets } : null;
  }

  function rankTier(rank, totalPlayers) {
    if (!rank || !totalPlayers || totalPlayers <= 0) return null;
    const pct = (rank / totalPlayers) * 100;
    if (pct <= 1) return { label: 'Top 1%', pct: +pct.toFixed(2), cls: 'ok' };
    if (pct <= 5) return { label: 'Top 5%', pct: +pct.toFixed(2), cls: 'ok' };
    if (pct <= 10) return { label: 'Top 10%', pct: +pct.toFixed(1), cls: 'ok' };
    if (pct <= 25) return { label: 'Top 25%', pct: +pct.toFixed(1), cls: 'warn' };
    return { label: `Top ${Math.ceil(pct)}%`, pct: +pct.toFixed(1), cls: '' };
  }

  return { FESTIVE_START, FESTIVE_END, SECOND_CHANCE_START, rangeStats, unusedHalfChips, buildChipSchedule, festiveIndices, sumWindowXP, bestWindowXI, rankTier };
})();

if (typeof module !== 'undefined') module.exports = { COMP };
else (() => {
  const CHIP_LABEL = { wildcard: 'Wildcard', freehit: 'Free Hit', bboost: 'Bench Boost', '3xc': 'Triple Captain' };
  const PN = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };

  function renderCompetitions() {
    const box = document.querySelector('#competitions');
    if (!box || !D) return;
    const hist = (TEAMDATA && TEAMDATA.history && TEAMDATA.history.current) || [];
    const chipsUsed = (TEAMDATA && TEAMDATA.history && TEAMDATA.history.chips) || [];
    const entry = (TEAMDATA && TEAMDATA.entry) || {};
    const nextGw = (D.gw && D.gw.next) || 16;
    const gws = (D.projection && D.projection.gws) || [];
    const P = (D.byId && Object.keys(D.byId).length) ? D.byId : (PJ && window.FREngine ? FREngine.players(PJ) : {});
    const mine = new Set((D.projection && D.projection.squad) || []);

    // Normalize posn on P entries if needed
    const normP = {};
    const POSN = { GKP: 1, DEF: 2, MID: 3, FWD: 4 };
    for (const id in P) {
      const p = P[id];
      normP[id] = p.posn ? p : { ...p, posn: POSN[p.pos] || 0 };
    }

    const festive = COMP.rangeStats(hist, COMP.FESTIVE_START, COMP.FESTIVE_END);
    const secondChance = COMP.rangeStats(hist, COMP.SECOND_CHANCE_START, 38);
    const chipState = COMP.unusedHalfChips(chipsUsed, nextGw);
    const fIdxs = COMP.festiveIndices(gws);
    const fBest = COMP.bestWindowXI(normP, fIdxs, mine);
    const cBest = COMP.bestWindowXI(normP, [0], mine);
    const tier = COMP.rankTier(entry.summary_overall_rank, D.status && D.status.total_players ? D.status.total_players : 11500000);
    const cup = entry.leagues && entry.leagues.cup && entry.leagues.cup.matches ? entry.leagues.cup.matches : [];

    const wNote = secondChance.worst
      ? `<div class="notice small"><b>${t('cpWorstGw')}:</b> GW${secondChance.worst.gw} (${secondChance.worst.net} pts${secondChance.worst.hits ? `, -${secondChance.worst.hits} hit` : ''}) · <b>${t('cpBestGw')}:</b> GW${secondChance.best.gw} (${secondChance.best.net} pts)</div>`
      : '';

    const schedHTML = chipState.urgent && chipState.schedule.length
      ? `<div class="small" style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">${chipState.schedule.map(s => `<span class="tag ok">GW${s.gw}: ${CHIP_LABEL[s.chip] || s.chip}${s.warn ? ' ⚠️' : ''}</span>`).join('')}</div>`
      : '';
    const chipBanner = chipState.urgent
      ? `<div class="banner">⚠️ <b>${t('cpChipUrgent', { n: chipState.gwsLeft, g: chipState.half[1] })}</b>
          <div class="small" style="font-weight:500;margin-top:4px">${chipState.unused.map(c => `<span class="tag warn">${CHIP_LABEL[c] || c}</span>`).join(' ')}</div>
          ${schedHTML}</div>`
      : chipState.unused.length
        ? `<div class="small mute">${t('cpChipLeft', { g: chipState.half[1] })}: ${chipState.unused.map(c => `<span class="tag">${CHIP_LABEL[c] || c}</span>`).join(' ')}</div>`
        : `<div class="small ok">✓ ${t('cpAllChipsUsed')}</div>`;

    const xiList = (best, label) => best
      ? `<div class="comp-xi">
          <div class="small mute" style="margin-bottom:6px">${esc(label)} · <b>${best.formation}</b> · <span class="num"><b>${best.xp}</b> xP</span> · £${best.cost}m</div>
          <div class="comp-chips">${best.xi.map(p => `<span class="pchip ${mine.has(p.id) ? 'edg' : ''}">${p.id === best.captain.id ? '<b>©</b> ' : ''}${esc(p.n)} <i>${esc(p.t)} · ${f1(p.wxp)}</i></span>`).join('')}</div>
        </div>`
      : `<div class="empty small">${t('none')}</div>`;

    const targetsHTML = fBest && fBest.targets.length
      ? fBest.targets.map(p => `<div class="row"><span><b>${esc(p.n)}</b> <span class="mute small">${PN[p.posn]} · ${esc(p.t)} · £${p.c}m</span></span><span class="v num ok">${f1(p.wxp)} xP</span></div>`).join('')
      : `<div class="empty small">${t('none')}</div>`;

    box.innerHTML = `
      <div class="card comp-hero">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <span class="tag ok">🎄 NEW · GW16–GW19</span>
          <span class="small mute">${t('cpCleanSlate')}</span>
        </div>
        <h2 style="margin-top:8px">${t('cpFestiveTitle')}</h2>
        <p class="small mute">${t('cpFestiveSub')}</p>
        <div class="kpis comp-kpis">
          <div><b class="num">${festive.gws ? festive.net : 0}</b><span>${t('cpFestivePts')}</span></div>
          <div><b class="num">${festive.gws}/4</b><span>${t('cpGwsPlayed')}</span></div>
          <div><b class="num">${festive.avg || '—'}</b><span>${t('cpAvgGw')}</span></div>
          <div><b class="num">${festive.hits}</b><span>${t('hits')}</span></div>
        </div>
        <div style="margin-top:10px">${chipBanner}</div>
        <div style="margin-top:10px">${xiList(fBest, t('cpFestiveBestXI'))}</div>
        <h2 style="margin-top:12px">${t('cpFestiveTargets')}</h2>
        ${targetsHTML}
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <h2 style="margin:0">🔄 ${t('cpSecondTitle')}</h2>
          <span class="tag">GW6+</span>
        </div>
        <div class="kpis comp-kpis" style="margin-top:8px">
          <div><b class="num">${secondChance.net}</b><span>${t('kPts')} (GW6+)</span></div>
          <div><b class="num">${secondChance.avg || '—'}</b><span>${t('cpAvgGw')}</span></div>
          <div><b class="num">${secondChance.gws}</b><span>${t('cpGwsPlayed')}</span></div>
          <div><b class="num">${secondChance.hits}</b><span>${t('hits')}</span></div>
        </div>
        <div style="margin-top:10px">${wNote}</div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <h2 style="margin:0">⚡ ${t('cpChallengeTitle')}</h2>
          <a class="mini" href="https://fplchallenge.premierleague.com/" target="_blank" rel="noopener">${t('cpOpen')} ↗</a>
        </div>
        <p class="small mute" style="margin-top:6px">${t('cpChallengeSub')}</p>
        ${xiList(cBest, `GW${gws[0] || nextGw} Challenge XI`)}
      </div>

      <div class="card">
        <h2>🏆 ${t('cpCupTitle')}</h2>
        <div class="row"><span class="k">${t('cpTier')}</span><span class="v">${tier ? `<span class="tag ${tier.cls}">${tier.label}</span>` : '—'}</span></div>
        <div class="row"><span class="k">${t('cpCupMatches')}</span><span class="v num">${cup.length ? cup.length : t('cpCupWait')}</span></div>
      </div>
    `;
  }

  window.renderCompetitions = renderCompetitions;
  const isVisible = () => { const el = document.querySelector('[data-pane="live:competitions"]'); return el && el.classList.contains('on'); };
  const origOnData = window.onData;
  window.onData = () => { if (origOnData) origOnData(); if (isVisible()) renderCompetitions(); };
  const origOnPane = window.onPane;
  window.onPane = (v, p) => { if (origOnPane) origOnPane(v, p); if (v === 'live' && p === 'competitions') renderCompetitions(); };
})();
