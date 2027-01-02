// FPL Radar v2 tools: Squad Sync (screenshot), What-If review, live gameweek, price pressure, Ask Radar.
// Uses the globals of app.js (D, PJ, TEAM, TEAMDATA, PROXY, prox, t, esc, when, f1, getSync, setSync).

// ------------------------------------------------------------------ shared: points with FPL auto-subs
const RV = (() => {
  const valid = (xi, pos) => { const c = { 1: 0, 2: 0, 3: 0, 4: 0 }; xi.forEach(i => c[pos[i]] = (c[pos[i]] || 0) + 1); return c[1] === 1 && c[2] >= 3 && c[3] >= 2 && c[4] >= 1; };
  // o: {xi, bench (GK first), cap, vice, chip, live:{id:{p,m}}, pos:{id:1..4}, done:id=>bool (match finished)}
  function scoreGW(o) {
    const L = o.live || {}, pts = i => (L[i] || {}).p || 0, played = i => ((L[i] || {}).m || 0) > 0, fin = o.done || (() => true);
    let xi = o.xi.slice(); const subs = [];
    if (o.chip === 'bboost') xi = o.xi.concat(o.bench);
    else {
      const bench = o.bench.slice();
      for (let k = 0; k < xi.length; k++) {
        const out = xi[k]; if (played(out) || !fin(out)) continue;
        for (let j = 0; j < bench.length; j++) {
          const inn = bench[j]; if (inn == null || !played(inn)) continue;
          const gk = o.pos[out] === 1; if (gk !== (o.pos[inn] === 1)) continue;
          const nx = xi.slice(); nx[k] = inn; if (!valid(nx, o.pos)) continue;
          xi = nx; bench[j] = null; subs.push([out, inn]); break;
        }
      }
    }
    let cap = o.cap; const mult = o.chip === '3xc' ? 3 : 2;
    if (cap != null && !played(cap) && fin(cap)) cap = (o.vice != null && played(o.vice) && xi.includes(o.vice)) ? o.vice : null;
    const mul = {}; xi.forEach(i => mul[i] = i === cap ? mult : 1);
    return { total: xi.reduce((s, i) => s + pts(i) * mul[i], 0), xi, subs, cap, mul };
  }
  // What-if over finished gameweeks. A = keep the squad of GW `from` (no transfers after it); B = today's squad.
  function compare(o) { // o: {mode, from, gws, base:{xi,bench,cap,vice}, picks:{g:picks}, live:{g:map}, hist:{g:row}, chips:{g:name}, pos}
    const set = new Set(o.base.xi.concat(o.base.bench)), out = [];
    for (const g of o.gws) {
      const h = o.hist[g]; if (!h) continue;
      const actual = h.points - (h.event_transfers_cost || 0), chip = o.chips[g];
      let alt;
      if (chip === 'freehit') alt = h.points;
      else {
        let cap = o.base.cap, vice = o.base.vice;
        if (o.mode === 'A' && o.picks[g]) {
          const ac = (o.picks[g].picks.find(x => x.is_captain) || {}).element, av = (o.picks[g].picks.find(x => x.is_vice_captain) || {}).element;
          cap = [ac, av, o.base.cap].find(x => set.has(x));
          vice = [av, o.base.vice, o.base.cap].find(x => set.has(x) && x !== cap);
        }
        alt = scoreGW({ ...o.base, cap, vice, chip: chip === 'bboost' || chip === '3xc' ? chip : null, live: o.live[g], pos: o.pos }).total;
      }
      out.push({ g, actual, alt, diff: actual - alt, hits: h.event_transfers_cost || 0 });
    }
    return out;
  }
  function ledger(transfers, from, last, live) {
    const sumPts = (i, a) => { let s = 0; for (let g = a; g <= last; g++) s += ((live[g] || {})[i] || {}).p || 0; return s; };
    return (transfers || []).filter(x => x.event > from && x.event <= last).map(x => ({ g: x.event, out: x.element_out, in: x.element_in, v: sumPts(x.element_in, x.event) - sumPts(x.element_out, x.event) }))
      .sort((a, b) => b.g - a.g || b.v - a.v);
  }
  const liveMap = lv => { const m = {}; (lv.elements || []).forEach(e => m[e.id] = { p: e.stats.total_points, m: e.stats.minutes }); return m; };
  const lineup = pk => { const s = pk.picks.slice().sort((a, b) => a.position - b.position);
    return { xi: s.slice(0, 11).map(x => x.element), bench: s.slice(11).map(x => x.element), cap: (s.find(x => x.is_captain) || {}).element, vice: (s.find(x => x.is_vice_captain) || {}).element }; };
  return { scoreGW, compare, ledger, liveMap, lineup, valid };
})();

// ------------------------------------------------------------------ OCR name matching for Squad Sync
const SYNC = (() => {
  const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  function lev(a, b) { if (Math.abs(a.length - b.length) > 1) return 9; const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length]; }
  // P: {id:{n,posn,own}}; prior: current squad ids. Returns {squad:[15 ids], seen:Set}
  function match(text, P, prior) {
    const words = String(text).split(/[\s|,:;()]+/).map(norm).filter(w => w.length >= 3), grams = new Set();
    words.forEach((w, i) => { grams.add(w); if (words[i + 1]) grams.add(w + words[i + 1]); });
    const byKey = {}; Object.values(P).forEach(p => { const k = norm(p.n); if (k.length >= 3) (byKey[k] = byKey[k] || []).push(p); });
    const pri = new Set(prior), hits = new Map();
    const add = (k, exact) => { const c = byKey[k].slice().sort((a, b) => (pri.has(b.id) - pri.has(a.id)) || (b.own - a.own))[0]; if (!hits.has(c.id)) hits.set(c.id, { p: c, exact }); };
    for (const g of grams) if (byKey[g]) add(g, true);
    for (const k in byKey) { if (k.length < 6 || [...hits.values()].some(h => norm(h.p.n) === k)) continue;
      for (const g of grams) if (lev(g, k) <= 1) { add(k, false); break; } }
    const quota = { 1: 2, 2: 5, 3: 5, 4: 3 }, got = { 1: [], 2: [], 3: [], 4: [] };
    [...hits.values()].sort((a, b) => (pri.has(b.p.id) - pri.has(a.p.id)) || (b.exact - a.exact) || (b.p.own - a.p.own))
      .forEach(h => { if (got[h.p.posn].length < quota[h.p.posn]) got[h.p.posn].push(h.p.id); });
    const seen = new Set([].concat(got[1], got[2], got[3], got[4]));
    for (const i of prior) { const q = P[i] && P[i].posn; if (q && got[q].length < quota[q] && !seen.has(i) && !got[q].includes(i)) got[q].push(i); }
    return { squad: [].concat(got[1], got[2], got[3], got[4]), seen };
  }
  function money(text) { const m = String(text).match(/(?:money\s*remaining|in\s*the\s*bank|bank|itb)[^0-9\-]{0,12}(-?\d{1,3}\.\d)/i); return m ? +m[1] : null; }
  function freeT(text) { const m = String(text).match(/free\s*transfers?[^0-9]{0,12}(\d)/i); return m ? +m[1] : null; }
  // Name labels on the FPL pitch are light boxes with dark text on a dark/green background, which confuses the reader.
  // Binarise (Otsu), then paint every dark area that touches the image edge white: only text inside labels stays dark.
  function labels(g, w, h) {
    const hist = new Array(256).fill(0); for (let i = 0; i < g.length; i++) hist[g[i]]++;
    let sum = 0; for (let v = 0; v < 256; v++) sum += v * hist[v];
    let sB = 0, wB = 0, best = 0, th = 128;
    for (let v = 0; v < 256; v++) { wB += hist[v]; if (!wB) continue; const wF = g.length - wB; if (!wF) break; sB += v * hist[v];
      const mB = sB / wB, mF = (sum - sB) / wF, b = wB * wF * (mB - mF) ** 2; if (b > best) { best = b; th = v; } }
    const out = new Uint8Array(g.length); for (let i = 0; i < g.length; i++) out[i] = g[i] > th ? 255 : 0;
    const st = []; const push = i => { if (out[i] === 0) { out[i] = 255; st.push(i); } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); } for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (st.length) { const i = st.pop(), x = i % w; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < g.length - w) push(i + w); }
    return out;
  }
  return { match, money, freeT, norm, labels };
})();

if (typeof module !== 'undefined') { module.exports = { RV, SYNC }; }
else {
  // ---------------------------------------------------------------- browser wiring
  let _pj = null, _all = {};
  const ALLP = () => { if (PJ && PJ !== _pj) { _pj = PJ; _all = FREngine.players(PJ); } return PJ ? _all : {}; };
  const nm = i => { const p = (D && D.byId && D.byId[i]) || ALLP()[i]; return p ? p.n : '#' + i; };
  const signed = v => (v > 0 ? '+' : '') + v;
  const posOf = P => { const o = {}; for (const id in P) o[id] = P[id].posn; return o; };
  const lastFinished = () => { const G = D.gw || {}; return G.current ? (G.current_finished ? G.current : G.current - 1) : 0; };

  // ---- Squad Sync -------------------------------------------------------------------------
  const SS = { reasons: new Set(), res: null, busy: false, msg: '' };
  function renderSync() {
    const box = $('#sync'); if (!box || !D) return;
    const act = getSync(), pub = TEAMDATA && TEAMDATA.picks ? TEAMDATA.picks.picks.map(x => x.element) : [];
    let h = '';
    if (act) h += `<div class="card"><div class="big-line ok">✓ ${t('syncActive', { t: when(act.ts) })}</div>${(act.reasons || []).map(r => `<span class="tag">${t(r)}</span> `).join('')}<button class="btn sec" id="sy-clear">${t('syncClear')}</button></div>`;
    h += `<div class="card"><h2>${t('syncTitle')}</h2><p class="small">${t('syncIntro')}</p>
      <div class="small" style="font-weight:700">${t('syncWhy')}</div><div class="rsn">${['rPrice', 'rPending', 'rCant', 'rChip', 'rOther'].map(r => `<button data-r="${r}" class="${SS.reasons.has(r) ? 'on' : ''}">${t(r)}</button>`).join('')}</div>
      <label class="btn file">${t('syncPick')}<input type="file" accept="image/*" id="sy-file"></label>
      <div id="sy-prog" class="small mute" style="margin-top:8px">${esc(SS.msg)}</div>
      <p class="mute small">${t('syncPrivacy')}</p></div>`;
    if (SS.res) {
      const P = ALLP(), r = SS.res, by = { 1: [], 2: [], 3: [], 4: [] }; r.squad.forEach(i => P[i] && by[P[i].posn].push(i));
      const opts = (q, sel) => Object.values(P).filter(p => p.posn === q).sort((a, b) => a.n.localeCompare(b.n)).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.n)} · ${esc(p.t)} · £${p.c}</option>`).join('');
      const PN = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
      const notSeen = r.squad.filter(i => !r.seen.has(i)).length;
      h += `<div class="card"><h2>${t('syncFound', { n: r.seen.size })}</h2>${notSeen ? `<p class="small warn">${t('syncCheck')}</p>` : ''}
        <div class="small mute" style="margin-bottom:4px">${t('syncAll')}</div>
        ${[1, 2, 3, 4].map(q => by[q].map(i => `<div class="srow"><span class="pos">${PN[q]}</span><select data-i="${i}" aria-label="${PN[q]}">${opts(q, i)}</select><span class="tag ${r.seen.has(i) ? 'ok' : 'warn'}">${t(r.seen.has(i) ? 'seen' : 'kept')}</span></div>`).join('')).join('')}
        <div class="two" style="margin-top:10px"><label class="small">${t('syncBank')}<input id="sy-bank" inputmode="decimal" value="${r.bank ?? ''}"></label><label class="small">${t('syncFT')}<input id="sy-ft" inputmode="numeric" value="${r.ft ?? ''}"></label></div>
        <div class="small" style="font-weight:700;margin-top:12px">${t('syncDiff')}</div><div id="sy-diff" class="small"></div>
        <div class="bad small" id="sy-err"></div><button class="btn" id="sy-use">${t('syncUse')}</button></div>`;
    }
    box.innerHTML = h;
    box.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { SS.reasons.has(b.dataset.r) ? SS.reasons.delete(b.dataset.r) : SS.reasons.add(b.dataset.r); b.classList.toggle('on') });
    const clr = $('#sy-clear'); if (clr) clr.onclick = () => { SS.res = null; setSync(null) };
    $('#sy-file').onchange = e => { const f = e.target.files[0]; if (f) readShot(f, pub) };
    if (SS.res) {
      const cur = () => [...box.querySelectorAll('select[data-i]')].map(s => +s.value);
      const diff = () => { const now = cur(), outs = pub.filter(i => !now.includes(i)), ins = now.filter(i => !pub.includes(i));
        $('#sy-diff').innerHTML = outs.length ? outs.map((o, k) => `<div class="row"><span class="bad">▼ ${esc(nm(o))}</span><span class="ok">▲ ${esc(nm(ins[k]))}</span></div>`).join('') : `<span class="mute">${t('syncNone')}</span>`; };
      box.querySelectorAll('select[data-i]').forEach(s => s.onchange = diff); diff();
      $('#sy-use').onclick = () => { const sq = cur(), P = ALLP(), c = { 1: 0, 2: 0, 3: 0, 4: 0 }; sq.forEach(i => c[P[i].posn]++);
        if (new Set(sq).size !== 15 || c[1] !== 2 || c[2] !== 5 || c[3] !== 5 || c[4] !== 3) { $('#sy-err').textContent = t('syncBad'); return; }
        const bank = parseFloat($('#sy-bank').value), ft = parseInt($('#sy-ft').value, 10);
        setSync({ ts: new Date().toISOString(), gw: D.gw.next, squad: sq, bank: isFinite(bank) ? bank : (TEAMDATA.picks.entry_history.bank / 10), ft: isFinite(ft) ? ft : null, reasons: [...SS.reasons] });
        SS.res = null; go('planner', 'plan'); };
    }
  }
  function loadTess() { return window.Tesseract ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement('script');
    // exact version + integrity hash: a changed or hijacked CDN file is refused instead of running with the user's keys
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'; s.integrity = 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F'; s.crossOrigin = 'anonymous'; s.onload = res; s.onerror = () => rej(new Error('download failed')); document.head.appendChild(s); }); }
  async function prep(file) { // grayscale + 2x upscale helps the reader with small labels; also returns a labels-only copy
    const img = await createImageBitmap(file), k = img.width < 1400 ? 2 : 1, c = document.createElement('canvas');
    c.width = img.width * k; c.height = img.height * k; const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height), a = d.data, g = new Uint8Array(a.length / 4);
    for (let i = 0, j = 0; i < a.length; i += 4, j++) { g[j] = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; a[i] = a[i + 1] = a[i + 2] = g[j]; }
    x.putImageData(d, 0, 0);
    const L = SYNC.labels(g, c.width, c.height), c2 = document.createElement('canvas'); c2.width = c.width; c2.height = c.height;
    const x2 = c2.getContext('2d'), d2 = x2.createImageData(c.width, c.height);
    for (let j = 0, i = 0; j < L.length; j++, i += 4) { d2.data[i] = d2.data[i + 1] = d2.data[i + 2] = L[j]; d2.data[i + 3] = 255; }
    x2.putImageData(d2, 0, 0); return { gray: c, lab: c2 }; }
  // on-device OCR, shared by Squad Sync and the Ask Radar chat
  async function ocrText(file, onP) {
    await loadTess();
    const w = await Tesseract.createWorker('eng', 1, { logger: m => { if (m.status === 'recognizing text' && onP) onP(m.progress) } });
    try { // FPL screenshots are sparse name labels on a pitch: "sparse text" mode finds them; then a normal pass for lists
      const src = await prep(file).catch(() => ({ gray: file, lab: null })); let out = '';
      if (src.lab) { await w.setParameters({ tessedit_pageseg_mode: '11' }); out += (await w.recognize(src.lab)).data.text + '\n'; }
      await w.setParameters({ tessedit_pageseg_mode: '3' }); out += (await w.recognize(src.gray)).data.text;
      return out; }
    finally { await w.terminate(); }
  }
  function syncResult(text, prior) {
    const P = ALLP(), r = SYNC.match(text, P, prior);
    r.bank = SYNC.money(text) ?? (TEAMDATA && TEAMDATA.picks ? TEAMDATA.picks.entry_history.bank / 10 : null);
    r.ft = SYNC.freeT(text) ?? (D.projection ? D.projection.free_transfers_est : null);
    return r;
  }
  async function readShot(file, prior) {
    if (SS.busy) return; SS.busy = true; const pg = p => { SS.msg = t('syncReading', { p: Math.round(p * 100) }); const e = $('#sy-prog'); if (e) e.textContent = SS.msg; };
    try { pg(0); SS.res = syncResult(await ocrText(file, pg), prior); SS.msg = ''; }
    catch (e) { SS.msg = t('syncLoadErr', { e: e.message || e }); }
    SS.busy = false; renderSync(); }

  // ---- What-If review --------------------------------------------------------------------
  const RS = { mode: 'A', from: null, out: '' };
  function renderReview() {
    const box = $('#review'); if (!box || !D || !TEAMDATA || !TEAMDATA.history) return;
    const last = lastFinished(), lo = 1, hi = RS.mode === 'A' ? last - 1 : last;
    if (RS.from == null || RS.from > hi) RS.from = Math.max(1, last - 5);
    box.innerHTML = `<div class="card"><h2>${t('rvTitle')}</h2>
      <div class="rsn"><button data-m="A" class="${RS.mode === 'A' ? 'on' : ''}">${t('rvModeA')}</button><button data-m="B" class="${RS.mode === 'B' ? 'on' : ''}">${t('rvModeB')}</button></div>
      <div class="two"><label class="small">${t('rvFrom')}<select id="rv-from">${Array.from({ length: Math.max(0, hi - lo + 1) }, (_, k) => lo + k).map(g => `<option value="${g}" ${g === RS.from ? 'selected' : ''}>GW${g}</option>`).join('')}</select></label>
      <button class="btn" id="rv-run" ${hi < lo ? 'disabled' : ''}>${t('rvRun')}</button></div></div><div id="rv-out">${RS.out}</div>`;
    box.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { RS.mode = b.dataset.m; RS.out = ''; renderReview() });
    $('#rv-from').onchange = e => { RS.from = +e.target.value };
    $('#rv-run').onclick = runReview;
  }
  async function runReview() {
    const out = $('#rv-out'), last = lastFinished(), from = RS.from, mode = RS.mode, H = TEAMDATA.history;
    const gws = []; for (let g = mode === 'A' ? from + 1 : from; g <= last; g++) gws.push(g);
    if (!gws.length) { out.innerHTML = `<div class="card empty">${t('rvNone')}</div>`; return; }
    const picks = {}, live = {};
    try {
      for (const g of (mode === 'A' ? [from] : []).concat(gws)) {
        out.innerHTML = `<div class="card empty">${t('rvLoading', { g })}</div>`;
        if (!picks[g]) picks[g] = await prox(`/entry/${TEAM}/event/${g}/picks/`);
        if (gws.includes(g) && !live[g]) live[g] = RV.liveMap(await prox(`/event/${g}/live/`));
      }
    } catch (e) { out.innerHTML = `<div class="card empty">${t('nodata')}</div>`; return; }
    const P = ALLP(), base = RV.lineup(mode === 'A' ? picks[from] : TEAMDATA.picks), hist = {}, chips = {};
    H.current.forEach(r => hist[r.event] = r); (H.chips || []).forEach(c => chips[c.event] = c.name);
    const rows = RV.compare({ mode, from, gws, base, picks, live, hist, chips, pos: posOf(P) });
    const A = rows.reduce((s, r) => s + r.actual, 0), B = rows.reduce((s, r) => s + r.alt, 0), diff = A - B, won = rows.filter(r => r.diff > 0).length;
    const mx = Math.max(4, ...rows.map(r => Math.abs(r.diff)));
    let h = `<div class="card"><div class="small" style="font-weight:700">${t(mode === 'A' ? 'rvSumA' : 'rvSumB', { v: signed(diff), a: gws[0], b: last })}</div>
      <div class="h2h"><div><span class="small mute">${t('rvActual')}</span><b class="num">${A}</b></div><span class="vs ${diff >= 0 ? 'pos' : 'neg'} num">${signed(diff)}</span><div><span class="small mute">${t('rvAlt')}</span><b class="num">${B}</b></div></div>
      <div class="small mute" style="text-align:center">${t('rvWon', { w: won, n: rows.length })}</div>
      <div class="dbars" role="img" aria-label="${t('rvTitle')}">${rows.map(r => { const hgt = Math.round(Math.abs(r.diff) / mx * 50);
        return `<div title="GW${r.g}: ${r.actual} vs ${r.alt}"><span class="u" style="height:${r.diff > 0 ? hgt : 0}%"></span><span class="d" style="height:${r.diff < 0 ? hgt : 0}%"></span></div>`; }).join('')}</div>
      <div class="dlab">${rows.map(r => `<span>${r.g}</span>`).join('')}</div>
      <div class="key"><span><i style="background:#1f5fbf"></i>${t('helped')}</span><span><i style="background:#d9741c"></i>${t('hurt')}</span></div>
      <div class="tbl" style="margin-top:8px"><table><tr><th>GW</th><th>${t('rvActual')}</th><th>${t('rvAlt')}</th><th></th><th>${t('hits')}</th></tr>${rows.map(r => `<tr><td>${r.g}</td><td class="num">${r.actual}</td><td class="num">${r.alt}</td><td class="num ${r.diff >= 0 ? 'pos-v' : 'neg-v'}">${signed(r.diff)}</td><td class="num">${r.hits ? '-' + r.hits : ''}</td></tr>`).join('')}</table></div></div>`;
    if (mode === 'A') { const L = RV.ledger(TEAMDATA.transfers, from, last, live);
      if (L.length) h += `<div class="card"><h2>${t('rvLedger')}</h2>${L.slice(0, 20).map(x => `<div class="move"><span class="mn num">${x.g}</span><span>${esc(nm(x.out))} → <b>${esc(nm(x.in))}</b></span><span class="g num ${x.v >= 0 ? 'pos-v' : 'neg-v'}">${signed(x.v)}</span></div>`).join('')}</div>`; }
    h += `<p class="mute small">${t('rvRules')}</p>`;
    RS.out = h; out.innerHTML = h;
  }

  // ---- Live gameweek ---------------------------------------------------------------------
  let LV_T = 0;
  async function renderLive(force) {
    const box = $('#live'); if (!box || !D || !TEAM) return;
    const G = D.gw || {}, cur = G.current; if (!cur) { box.innerHTML = `<div class="card empty">${t('lvNone')}</div>`; return; }
    if (!force && Date.now() - LV_T < 60000 && box.innerHTML) return; LV_T = Date.now();
    let pk, lv, fx;
    try { [pk, lv, fx] = await Promise.all([prox(`/entry/${TEAM}/event/${cur}/picks/`), prox(`/event/${cur}/live/`), prox('/fixtures/').catch(() => [])]); }
    catch (e) { box.innerHTML = `<div class="card empty">${t('nodata')}</div>`; return; }
    const P = ALLP(), teams = (PJ && PJ.teams) || {}, doneT = {};
    (fx || []).filter(f => f.event === cur).forEach(f => [f.team_h, f.team_a].forEach(tm => { const k = teams[tm] || tm; doneT[k] = (doneT[k] ?? true) && !!(f.finished || f.finished_provisional); }));
    const L = RV.liveMap(lv), base = RV.lineup(pk), chip = pk.active_chip;
    const r = RV.scoreGW({ ...base, chip, live: L, pos: posOf(P), done: i => doneT[P[i] && P[i].t] !== false });
    const hit = (pk.entry_history || {}).event_transfers_cost || 0, subIn = new Set(r.subs.map(s => s[1])), subOut = new Set(r.subs.map(s => s[0]));
    const all = base.xi.concat(base.bench);
    const row = i => { const p = L[i] || { p: 0, m: 0 }, on = r.xi.includes(i), mul = r.mul[i] || 0;
      return `<div class="lv ${on ? '' : 'out'}"><span class="n">${esc(nm(i))}${i === r.cap ? ' <span class="pill">C</span>' : ''}${subIn.has(i) ? ` <span class="tag ok">${t('subIn')}</span>` : ''}${subOut.has(i) ? ` <span class="tag warn">${t('subOut')}</span>` : ''}</span><span class="m">${p.m}${t('lvMin')}</span><span class="p">${on ? p.p * mul : p.p}</span></div>`; };
    let h = `<div class="card hero"><div class="mute small">${t(G.current_finished ? 'lvFinal' : 'lvTitle', { g: cur })}${chip ? ' · ' + (CHIPN[chip] || chip) : ''}</div>
      <div class="xp num">${r.total - hit}<small> ${t('lvPts')}</small></div><div class="small mute">${hit ? '−' + hit + ' ' + t('hits') + ' · ' : ''}${t('lvSub')}</div></div>
      <div class="card">${all.map(row).join('')}</div>`;
    const E = D.projection && D.projection.elite;
    if (E && E.gw === cur) { const eo = {}; E.players.forEach(x => eo[x.id] = x.eo);
      const ids = new Set(r.xi.concat(E.players.filter(x => x.eo >= 10).map(x => x.id)));
      const mv = [...ids].map(i => ({ i, p: (L[i] || {}).p || 0, eo: eo[i] || 0, v: ((r.mul[i] || 0) * 100 - (eo[i] || 0)) / 100 * ((L[i] || {}).p || 0) }))
        .filter(x => x.p).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 6);
      if (mv.length) h += `<div class="card"><h2>${t('lvMovers')}</h2>${mv.map(x => `<div class="lv"><span class="n">${esc(nm(x.i))}</span><span class="m" style="width:auto">${x.p} pts · EO ${Math.round(x.eo)}%</span><span class="p ${x.v >= 0 ? 'pos-v' : 'neg-v'}">${signed(+x.v.toFixed(1))}</span></div>`).join('')}</div>`; }
    box.innerHTML = h;
  }

  // ---- Price pressure ----------------------------------------------------------------------
  function renderPressure() {
    const box = $('#pressure'); if (!box || !PJ || !D || !D.projection) return;
    const P = Object.values(ALLP()).filter(p => p.ni != null); if (!P.length) { box.innerHTML = `<div class="empty">${t('none')}</div>`; return; }
    const mine = new Set(D.projection.squad), mx = Math.max(...P.map(p => Math.abs(p.ni)), 1);
    const row = p => `<div class="lv"><span class="n">${esc(p.n)} <span class="mute small">${esc(p.t)} · £${p.c}</span></span><span class="pbar"><i style="width:${Math.round(Math.abs(p.ni) / mx * 100)}%;background:${p.ni >= 0 ? '#1f5fbf' : '#d9741c'}"></i></span><span class="p ${p.ni >= 0 ? 'pos-v' : 'neg-v'}" style="width:72px">${p.ni >= 0 ? '+' : ''}${fmtN(p.ni)}</span></div>`;
    const sorted = P.slice().sort((a, b) => b.ni - a.ni);
    box.innerHTML = `<div class="small" style="font-weight:700">${t('prMine')}</div>${P.filter(p => mine.has(p.id)).sort((a, b) => b.ni - a.ni).map(row).join('')}
      <div class="small" style="font-weight:700;margin-top:12px">${t('prRise')}</div>${sorted.slice(0, 8).map(row).join('')}
      <div class="small" style="font-weight:700;margin-top:12px">${t('prFall')}</div>${sorted.slice(-8).reverse().map(row).join('')}`;
  }

  // ---- Live FPL data (bootstrap-static through the read-only proxy, cached 5 min by the worker) ----------
  // Gives the chat and the Market Watch card prices, status/news, ownership, transfers in/out, form and the
  // official "most captained" between pipeline runs. Falls back to the pipeline's players.json when offline.
  const LIVE = { at: 0, data: null, busy: null, pjAt: Date.now() };
  async function refreshPJ() { // re-read the pipeline's all-player table when it is older than 5 minutes
    if (Date.now() - LIVE.pjAt < 5 * 6e4) return;
    try { const j = await fetch('data/players.json?ts=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.json() : null); if (j && j.rows) { PJ = j; LIVE.pjAt = Date.now(); } } catch (e) { }
  }
  async function liveData(force) {
    if (!force && LIVE.data && Date.now() - LIVE.at < 5 * 6e4) return LIVE.data;
    if (!PROXY) return null;
    if (LIVE.busy) return LIVE.busy;
    LIVE.busy = (async () => {
      try {
        const b = await prox('/bootstrap-static/');
        const T = {}; b.teams.forEach(x => T[x.id] = x.short_name);
        const PS = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' }, el = {};
        b.elements.forEach(e => el[e.id] = { id: e.id, n: e.web_name, fn: e.first_name, sn: e.second_name, t: T[e.team], pos: PS[e.element_type],
          c: e.now_cost / 10, st: e.status, ch: e.chance_of_playing_next_round, news: e.news, own: +e.selected_by_percent, pts: e.total_points,
          form: +e.form, tin: e.transfers_in_event, tout: e.transfers_out_event, cce: e.cost_change_event / 10, mins: e.minutes,
          xgi: +e.expected_goal_involvements, yc: e.yellow_cards, ppg: +e.points_per_game });
        const ev = b.events.map(e => ({ id: e.id, deadline: e.deadline_time, finished: e.finished, cur: e.is_current, next: e.is_next,
          avg: e.average_entry_score, hi: e.highest_score, cap: e.most_captained, vc: e.most_vice_captained, sel: e.most_selected,
          tin: e.most_transferred_in, top: e.top_element, chips: (e.chip_plays || []).map(c => `${c.chip_name} ${c.num_played}`).join(', ') }));
        LIVE.data = { ts: new Date().toISOString(), el, ev }; LIVE.at = Date.now();
      } catch (e) { /* keep the last good copy */ }
      LIVE.busy = null; return LIVE.data;
    })();
    return LIVE.busy;
  }
  // rows for market lists: live when available, else the pipeline table
  const marketRows = () => LIVE.data ? Object.values(LIVE.data.el) : Object.values(ALLP()).map(p => ({ ...p, pos: ({ 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' })[p.posn] || p.pos }));
  const fmtK = v => (Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + 'k' : String(v));

  // ---- Market watch card (Explore → Prices) --------------------------------------------------
  function renderMarket() {
    const box = $('#market'); if (!box || !D || !D.projection) return;
    const rows = marketRows(); if (!rows.length) { box.innerHTML = `<div class="empty">${t('none')}</div>`; return; }
    const M = CHAT.market(rows), mine = new Set(D.projection.squad || []), L = LIVE.data;
    const r = (p, v) => `<div class="lv ${mine.has(p.id) ? 'mine-r' : ''}"><span class="n">${mine.has(p.id) ? '★ ' : ''}${esc(p.n)} <span class="mute small">${esc(p.t || '')} · £${p.c}</span></span><span class="p num" style="width:auto">${v}</span></div>`;
    const blk = (k, list, v) => `<details ${k === 'mkOwn' ? 'open' : ''}><summary class="small" style="font-weight:700">${t(k)}</summary>${list.map(p => r(p, v(p))).join('')}</details>`;
    let cap = '';
    if (L) { const nmL = i => (L.el[i] || {}).n || '—', last = L.ev.filter(e => e.finished).slice(-1)[0], cur = L.ev.find(e => e.cur && !e.finished) || null;
      const line = e => `GW${e.id}: ${t('mkCap')} <b>${esc(nmL(e.cap))}</b> · ${t('mkVc')} ${esc(nmL(e.vc))} · ${t('mkSel')} ${esc(nmL(e.sel))} · ${t('mkTin')} ${esc(nmL(e.tin))}${e.avg ? ` · ${t('mkAvg')} ${e.avg}` : ''}`;
      cap = `<div class="small">${cur && cur.cap ? line(cur) + '<br>' : ''}${last && last.cap ? line(last) : ''}</div>`;
      if (!cur || !cur.cap) cap += `<div class="small mute">${t('mkCapWait')}</div>`; }
    box.innerHTML = `${cap}<div class="small mute">${L ? t('mkLive', { t: when(L.ts) }) : t('mkPipe')}</div>
      ${blk('mkOwn', M.own, p => p.own + '%')}${blk('mkPts', M.pts, p => p.pts)}
      ${blk('mkIn', M.tin, p => '+' + fmtK(p.tin != null ? p.tin : p.net))}${blk('mkOut', M.tout, p => '−' + fmtK(Math.abs(p.tout != null ? p.tout : p.net)))}
      ${blk('mkRise', M.rise, p => '+' + fmtK(p.net))}${blk('mkFall', M.fall, p => fmtK(p.net))}
      <div class="small mute" style="margin-top:6px">${t('mkNote')}</div>`;
  }

  // ---- Ask Radar (free Workers AI through the proxy) -----------------------------------------
  // Everything the model may use: squad, plan, players named in the question (Arabic or Latin), a table of the
  // relevant players with live status, the market, fixtures and the data timestamps.
  function askContext(q = '', squadOverride = null) {
    const P = D.projection, by = D.byId, g = P.gws || [], pl = P.plan || { moves: [] }, L = (pl.lineups || [])[0] || P.lineups[0] || {};
    const LV = LIVE.data, live = i => (LV && LV.el[i]) || {};
    const squad = squadOverride || P.squad || [];
    const FX = P.fixtures || {}, fx = tm => g.slice(0, 3).map(w => ((FX[tm] || {})[w] || []).map(o => `${o[0]}(${o[1]})`).join('+') || 'blank').join(', ');
    const ST = { a: 'available', d: 'doubtful', i: 'injured', s: 'SUSPENDED', u: 'unavailable', n: 'not in squad' };
    const line = (p, full) => { const l = live(p.id), st = l.st || p.st, ch = l.ch != null ? l.ch : p.ch, news = l.news != null ? l.news : p.news;
      const b = p.b || [];
      return `${p.n} [${p.t} ${p.pos} £${l.c || p.c}] ${st && st !== 'a' ? ST[st] + (ch != null ? ' ' + ch + '%' : '') + (news ? ' "' + news + '"' : '') + ' | ' : ''}xP GW${g[0]} ${f1(b[0])}, next3 ${f1(b.slice(0, 3).reduce((s, x) => s + (x || 0), 0))}, next${g.length} ${f1(b.reduce((s, x) => s + (x || 0), 0))} | own ${l.own != null ? l.own : p.own}% | pts ${l.pts != null ? l.pts : p.pts}${Number.isFinite(l.form) ? ' form ' + l.form : ''}${Number.isFinite(l.mins) ? ' mins ' + l.mins : ''}${Number.isFinite(l.xgi) ? ' xGI ' + l.xgi : ''}${l.yc ? ' YC ' + l.yc : ''}${full ? ' | next: ' + fx(p.t) : ''}`; };
    const pick = i => by[i] || ALLP()[i];
    const sq = squad.map(pick).filter(Boolean);
    // names in the question, including Arabic spellings
    const names = {}; Object.values(by).forEach(p => names[p.id] = { n: p.n, own: p.own, fn: live(p.id).fn, sn: live(p.id).sn });
    const hits = CHAT.matchNames(q, names), hitIds = hits.map(h => h.id);
    // table: squad + named + top by xP (next 3) per position + market movers
    const all = Object.values(by).filter(p => p.b), x3 = p => p.b.slice(0, 3).reduce((s, v) => s + (v || 0), 0);
    const M = CHAT.market(marketRows());
    const tbl = new Set([...['GKP', 'DEF', 'MID', 'FWD'].flatMap(pos => all.filter(p => p.pos === pos).sort((a, b) => x3(b) - x3(a)).slice(0, pos === 'GKP' ? 6 : 14).map(p => p.id)),
      ...M.own.slice(0, 15).map(p => p.id), ...M.tin.slice(0, 10).map(p => p.id), ...M.tout.slice(0, 10).map(p => p.id)]);
    squad.concat(hitIds).forEach(i => tbl.delete(i));
    const done = (typeof getDone === 'function' ? getDone() : []).map(([o, i]) => `${nm(o)} -> ${nm(i)}`);
    const C = ((P.chips || {}).chips || []).map(c => `${c.name}: ${c.available ? c.verdict + (c.best_gw ? ' best GW' + c.best_gw : '') : 'used'}`).join('; ');
    const G = D.gw || {}, ms = Date.parse(G.next_deadline) - Date.now();
    const mk = (lab, list, v) => `${lab}: ` + list.map(p => `${p.n}${squad.includes(p.id) ? '*' : ''} ${v(p)}`).join(', ');
    let ev = '';
    if (LV) { const n = i => (LV.el[i] || {}).n || '?'; ev = LV.ev.filter(e => (e.finished || e.cur) && e.cap).slice(-2).map(e => `GW${e.id}${e.finished ? '' : ' (in progress)'}: most captained ${n(e.cap)}, vice ${n(e.vc)}, most selected ${n(e.sel)}, most transferred in ${n(e.tin)}, average ${e.avg}, highest ${e.hi}${e.chips ? ', chips ' + e.chips : ''}`).join('\n'); }
    const recentPrices = (D.prices || []).slice(-15).map(r => `${r.name} ${r.old}->${r.new} (${String(r.ts).slice(0, 10)})`).join(', ');
    return [
      `DATA AS OF: Radar model ${(D.status || {}).last_model_ok || '?'}; pipeline player table ${PJ && PJ.ts || '?'}; live FPL API ${LV ? LV.ts : 'not loaded'}; now ${new Date().toISOString()}.`,
      `GAMEWEEK: next GW${G.next}, deadline ${G.next_deadline} (${ms > 0 ? Math.round(ms / 6e4) + ' minutes from now' : 'PASSED — GW' + G.next + ' is being played; transfers now count for the following GW'}). Projected GWs: ${g.join(', ')}. Bank £${P.bank}m, free transfers ${P.free_transfers_est}.`,
      `MY SQUAD (public FPL picks from the last deadline${squadOverride ? '; replaced by a screenshot' : ''}; status codes: SUSPENDED is a ban, not an injury):\n${sq.map(p => line(p, true)).join('\n')}`,
      done.length ? `TRANSFERS I ALREADY MADE THIS GW (marked in the app): ${done.join(', ')}` : '',
      `RADAR PLAN: transfers ${pl.moves.map(m => m.out_n + ' -> ' + m.in_n + (m.gain != null ? ` (+${f1(m.gain)} xP)` : '')).join(', ') || 'none (roll)'}; captain ${L.captain_n || '?'}, vice ${L.vice_n || '?'}; XI ${(L.xi_n || []).join(', ')}.`,
      hits.length ? `PLAYERS NAMED IN THE QUESTION (matched from the user's spelling): ${hits.map(h => `"${h.word}" = ${nm(h.id)}`).join(', ')}\n${hitIds.map(pick).filter(Boolean).map(p => line(p, true)).join('\n')}` : '',
      `CHIPS: ${C}`,
      `OTHER RELEVANT PLAYERS (top xP per position, most owned, most traded):\n${[...tbl].map(pick).filter(Boolean).map(p => line(p)).join('\n')}`,
      `MARKET (${LV ? 'live FPL' : 'pipeline'}; * = in my squad):\n${mk('Most owned', M.own, p => p.own + '%')}\n${mk('Most points', M.pts, p => p.pts)}\n${mk('Most transferred in this GW', M.tin, p => '+' + fmtK(p.tin != null ? p.tin : p.net))}\n${mk('Most transferred out this GW', M.tout, p => '-' + fmtK(Math.abs(p.tout != null ? p.tout : p.net)))}\n${mk('Price rise pressure (estimate)', M.rise, p => '+' + fmtK(p.net))}\n${mk('Price fall pressure (estimate)', M.fall, p => fmtK(p.net))}${ev ? '\n' + ev : ''}${recentPrices ? '\nRecent price changes: ' + recentPrices : ''}`,
    ].filter(Boolean).join('\n\n');
  }
  // shared with chat.js
  window.RADAR = { ocrText, syncResult, allP: ALLP, askContext, nm, liveData, refreshPJ, renderMarket,
    useSync: r => { SS.res = r; SS.msg = ''; go('squad', 'sync'); renderSync(); } };

  // ---- hooks called by app.js --------------------------------------------------------------
  window.onPane = (view, p) => {
    if (!D || !D.projection) return;
    if (view === 'squad' && p === 'sync') renderSync();
    if (view === 'squad' && p === 'review') renderReview();
    if (view === 'live' && p === 'live') renderLive();
    if (view === 'explore' && (p === 'prices' || p === 'fix')) { renderPressure(); renderMarket(); liveData().then(renderMarket); }
    if (view === 'planner' && p === 'cup' && window.onCupPane) window.onCupPane();
  };
  window.onData = () => {
    if (window.onChatData) window.onChatData();
    if (window.onCupData) window.onCupData();
    const on = document.querySelector('.view.on'); if (!on) return;
    const v = on.id.slice(2), b = document.querySelector(`[data-seg="${v}"] button.on`); if (b) window.onPane(v, b.dataset.p);
    if (v === 'live') renderLive(true);
  };
}
