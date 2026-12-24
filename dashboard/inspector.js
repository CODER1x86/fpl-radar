// FPL Radar v4.1 — Player Inspector bottom sheet.
// Click / Enter / Space on any [data-pid] element (pitch tiles, player list rows) opens an iOS-style
// sheet: next 5 fixtures with FDR, xP per gameweek, signal tags, set-piece duties, rating + price
// pressure bar, and shortcuts to "Compare in H2H" and "Ask Radar".
// Pure helpers are exported as INSPECTOR for Node unit tests; the DOM part only runs in the browser.

const INSPECTOR = (() => {
  const SIG = {
    home: { en: 'Home', ar: 'على أرضه' },
    away: { en: 'Away', ar: 'برّه أرضه' },
    europe: { en: 'Europe midweek', ar: 'ماتش أوروبي في نص الأسبوع' },
    winter_europe_rot: { en: 'Winter Europe rotation', ar: 'تدوير بسبب أوروبا في الشتا' },
    override: { en: 'Manual override', ar: 'تعديل يدوي' },
  };
  function sigLabel(s, lang) {
    const ar = lang === 'ar', m = /^(short|tight)_rest_(\d+)h$/.exec(String(s));
    if (m) return ar ? `راحة ${m[2]} ساعة بس${m[1] === 'short' ? ' (قصيرة جداً)' : ''}` : `${m[1] === 'short' ? 'Short' : 'Tight'} rest: ${m[2]}h`;
    return SIG[s] ? SIG[s][ar ? 'ar' : 'en'] : String(s).replace(/_/g, ' ');
  }

  // Build the sheet's view model from a dashboard player row, the projection's fixtures and gameweek list.
  function model(p, fixtures, gws, opts = {}) {
    if (!p) return null;
    const FX = (fixtures || {})[p.t] || {};
    const b = Array.isArray(p.b) ? p.b : [];
    const rows = (gws || []).slice(0, 5).map((g, k) => {
      const l = FX[g] || FX[String(g)] || [];
      return {
        gw: g,
        opp: l.length ? l.map(o => o[0] + (o[1] === 'H' ? ' (H)' : ' (A)')).join(' + ') : null,
        fdr: l.length ? Math.max(...l.map(o => +o[2] || 3)) : null,
        n: l.length,
        xp: b[k] != null ? +(+b[k]).toFixed(2) : null,
      };
    });
    const xp5 = +(b.slice(0, 5).reduce((s, x) => s + (+x || 0), 0)).toFixed(2);
    const maxXp = Math.max(1, ...rows.map(r => r.xp || 0));
    const sp = [];
    if (p.pen) sp.push({ k: 'pen', order: p.pen });
    if (p.fk) sp.push({ k: 'fk', order: p.fk });
    if (p.cor) sp.push({ k: 'cor', order: p.cor });
    const rating = opts.rating ? opts.rating(p) : null;
    const price = opts.price ? opts.price(p) : null;
    return {
      id: p.id, n: p.n, t: p.t, pos: p.pos, c: p.c, own: p.own, st: p.st || 'a', ch: p.ch, news: p.news || '',
      mine: !!p.mine, rows, xp5, maxXp, signals: Array.isArray(p.signals) ? p.signals : [], setPieces: sp,
      mins: p.sp != null ? Math.round(+p.sp * 100) : null, conf: p.conf || null, rating, price,
    };
  }

  return { model, sigLabel, SIG };
})();

if (typeof module !== 'undefined') module.exports = { INSPECTOR };
else (() => {
  const L = () => (typeof LANG !== 'undefined' && LANG === 'ar' ? 'ar' : 'en');
  const TX = {
    en: { fx: 'Next 5 gameweeks', xp: 'xP', fdr: 'FDR', blank: 'Blank', dbl: 'Double', sig: 'Signals', none: 'None', sp: 'Set pieces', pen: 'Penalties', fk: 'Direct free kicks', cor: 'Corners / indirect FKs', rate: 'Rating', mins: 'Start probability', price: 'Price pressure (estimate)', h2h: 'Compare in H2H', ask: 'Ask Radar', close: 'Close', mine: 'In your squad', xp5: 'xP next 5', own: 'Owned', askQ: n => `Should I buy, keep or sell ${n}? Compare with the best alternatives at the same price.` },
    ar: { fx: 'الـ 5 جولات الجاية', xp: 'xP', fdr: 'الصعوبة', blank: 'فاضية', dbl: 'مزدوجة', sig: 'إشارات', none: 'مفيش', sp: 'الكرات الثابتة', pen: 'ضربات الجزاء', fk: 'الفاولات المباشرة', cor: 'الكورنرات / الفاولات غير المباشرة', rate: 'التقييم', mins: 'احتمال يبدأ', price: 'ضغط السعر (تقدير)', h2h: 'قارن في H2H', ask: 'اسأل Radar', close: 'إغلاق', mine: 'في تشكيلتك', xp5: 'xP في 5 جولات', own: 'نسبة الامتلاك', askQ: n => `أشتري ولا أخلّي ولا أبيع ${n}؟ قارنه بأحسن بدايل بنفس السعر.` },
  };
  const tx = k => TX[L()][k];
  const ST = { a: '', d: 'warn', i: 'bad', s: 'bad', u: 'bad', n: 'bad' };
  let lastFocus = null;

  function sheet() {
    let el = document.getElementById('pi-sheet');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pi-sheet'; el.className = 'pi-wrap'; el.hidden = true;
    el.innerHTML = '<div class="pi-scrim" data-pi-close></div><div class="pi-sheet" role="dialog" aria-modal="true" aria-labelledby="pi-title" tabindex="-1"><div class="pi-grab"></div><div id="pi-body"></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', e => {
      if (e.target.closest('[data-pi-close]')) return close();
      const b = e.target.closest('[data-pi-act]'); if (!b) return;
      const id = +b.dataset.id;
      if (b.dataset.piAct === 'h2h' && window.fixCompare) { close(); window.fixCompare(id); }
      if (b.dataset.piAct === 'ask' && window.openRadarChat) { const p = D.byId[id]; close(); window.openRadarChat(tx('askQ')(p ? p.n : '#' + id)); }
    });
    // swipe down to dismiss
    let y0 = null; const sh = el.querySelector('.pi-sheet');
    sh.addEventListener('touchstart', e => { if (sh.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
    sh.addEventListener('touchmove', e => { if (y0 == null) return; const dy = Math.max(0, e.touches[0].clientY - y0); sh.style.transform = `translateY(${dy}px)`; }, { passive: true });
    sh.addEventListener('touchend', e => { if (y0 == null) return; const dy = (e.changedTouches[0].clientY - y0); sh.style.transform = ''; y0 = null; if (dy > 90) close(); });
    return el;
  }

  function html(m) {
    const fx = m.rows.map(r => `<div class="pi-fx"><span class="pi-gw">GW${r.gw}</span>
      <span class="pi-opp ${r.fdr ? 'd' + r.fdr : 'd5'}">${r.opp ? esc(r.opp) : tx('blank')}${r.n > 1 ? ` <b>· ${tx('dbl')}</b>` : ''}</span>
      <span class="pi-bar"><i style="width:${r.xp != null ? Math.round((r.xp / m.maxXp) * 100) : 0}%"></i></span>
      <span class="num pi-xp">${r.xp != null ? f1(r.xp) : '—'}</span></div>`).join('');
    const sig = m.signals.length ? m.signals.map(s => `<span class="pill">${esc(INSPECTOR.sigLabel(s, L()))}</span>`).join(' ') : `<span class="small mute">${tx('none')}</span>`;
    const sp = m.setPieces.length ? m.setPieces.map(s => `<div class="row"><span>${tx(s.k)}</span><span class="v num">#${s.order}</span></div>`).join('') : `<div class="small mute">${tx('none')}</div>`;
    const pr = m.price;
    const prBar = pr ? `<div class="pi-pr"><span class="pi-pr-track"><i class="${pr.pct >= 0 ? 'up' : 'dn'}" style="${pr.pct >= 0 ? 'left:50%' : 'right:50%'};width:${Math.min(50, Math.abs(pr.pct) / 2)}%"></i></span><span class="num small">${pr.pct > 0 ? '+' : ''}${pr.pct}%</span></div>` : '';
    return `<div class="pi-head"><div><h2 id="pi-title">${esc(m.n)}</h2>
        <div class="small mute">${esc(m.t)} · ${esc(m.pos)} · £${f1(m.c)}m · ${tx('own')} ${f1(m.own)}%${m.mine ? ` · <b>${tx('mine')}</b>` : ''}</div></div>
        <button class="ch-x" data-pi-close aria-label="${tx('close')}">×</button></div>
      ${m.st !== 'a' || m.news ? `<div class="banner ${ST[m.st] || 'warn'}">${m.ch != null ? m.ch + '% · ' : ''}${esc(m.news || m.st)}</div>` : ''}
      <div class="pi-kpis">
        <div><b class="num">${m.rating != null ? m.rating : '—'}</b><small>${tx('rate')}</small></div>
        <div><b class="num">${f1(m.xp5)}</b><small>${tx('xp5')}</small></div>
        <div><b class="num">${m.mins != null ? m.mins + '%' : '—'}</b><small>${tx('mins')}</small></div>
      </div>
      <h3>${tx('fx')}</h3><div class="pi-fxs">${fx}</div>
      <h3>${tx('sig')}</h3><div>${sig}</div>
      <h3>${tx('sp')}</h3>${sp}
      ${prBar ? `<h3>${tx('price')}</h3>${prBar}` : ''}
      <div class="pi-acts"><button class="mini" data-pi-act="h2h" data-id="${m.id}">⚖️ ${tx('h2h')}</button><button class="mini" data-pi-act="ask" data-id="${m.id}">💬 ${tx('ask')}</button></div>`;
  }

  function open(id) {
    if (!D || !D.byId || !D.byId[id]) return;
    const P = D.projection || {};
    const FS = typeof FIXSUITE !== 'undefined' ? FIXSUITE : null;
    const live = window.RADAR && window.RADAR.allP ? (window.RADAR.allP() || {})[id] : null;
    const m = INSPECTOR.model(D.byId[id], P.fixtures, P.gws, {
      rating: FS ? FS.playerRating : null,
      // price pressure only when live net transfers are known (no invented numbers)
      price: FS && live && live.ni != null ? p => { const r = FS.pricePredictor([{ ...p, ni: live.ni }], 1); return r.risers[0] || r.fallers[0] || null; } : null,
    });
    const el = sheet();
    el.querySelector('#pi-body').innerHTML = html(m);
    lastFocus = document.activeElement;
    el.hidden = false; document.body.classList.add('pi-on');
    requestAnimationFrame(() => { el.classList.add('show'); el.querySelector('.pi-sheet').focus(); });
  }
  function close() {
    const el = document.getElementById('pi-sheet'); if (!el || el.hidden) return;
    el.classList.remove('show'); document.body.classList.remove('pi-on');
    setTimeout(() => { el.hidden = true; }, 180);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.addEventListener('click', e => {
    const t = e.target.closest('[data-pid]'); if (!t || t.closest('#pi-sheet')) return;
    open(+t.dataset.pid);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') return close();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target.closest && e.target.closest('[data-pid]'); if (!t) return;
    e.preventDefault(); open(+t.dataset.pid);
  });
  window.openInspector = open;
})();
