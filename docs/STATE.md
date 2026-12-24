# STATE — FPL Radar Handoff Log

**Updated:** 2026-12-25 Africa/Cairo · **Branch:** `feat/v4-p1-p2` (not merged yet) · **Base:** `main` @ `9d88868`
**Live App:** https://coder1x86.github.io/fpl-radar/
**Proxy Worker:** https://fpl-radar-proxy.ahmedmahdy.workers.dev

## v4.1 on `feat/v4-p1-p2` (all P1 + P2 items from the v4.0-p0 list)
- **Player Inspector bottom sheet (`dashboard/inspector.js`, new):** click / Enter / Space on any `[data-pid]` (pitch tiles, player rows) opens an iOS-style sheet with next 5 GWs (opponent, FDR colour, blank/double), xP bar per GW, rating, start probability, signal tags (EN/AR), set-piece duties, price-pressure bar (only when live net transfers are known), and "Compare in H2H" (`window.fixCompare`) / "Ask Radar" (`window.openRadarChat`). Esc, scrim tap or swipe-down closes; focus returns to the tile. Added to `index.html` and the SW shell (cache bumped to `fpl-radar-shell-v4`).
- **Live SSE streaming in Ask Radar (`dashboard/chat.js`):** `onChunk` passed to `AI_PROVIDERS.ask`; one bubble grows token by token (redraw once per frame); partial text is kept if the stream fails, with the error appended.
- **Session-only key toggle (`dashboard/chat.js`, `i18n.js`):** checkbox in the model settings drives `sessionOnly`; keys then live in `sessionStorage` only and are blanked from `localStorage`.
- **Set pieces (`wc/normalize.py`, `wc/run.py`):** `corners_and_indirect_freekicks_order` → `cor`, `direct_freekicks_order` → `fk` (plus existing `pen`) now exported on every dashboard player row.
- **Match-correlated Monte-Carlo (`wc/model.py`):** `MatchState` shares one attack draw per (fixture, team); goals/assists use a Gaussian copula (ρ = 0.55) so marginals and xP are unchanged; goals conceded use the opponent's attack draw, so teammates share clean sheets and opponents are linked. `model.correlated = false` in config restores the independent sampler. No scipy dependency (own `norm_cdf` / `pois_ppf`).
- **Multi-GW beam search (`dashboard/engine.js` `beamPlan`):** per GW chooses roll / 1 move / 2 moves, carries FTs (cap 5), −4 per extra move, width 5, dedupes identical squads; shown on demand in Planner → Transfers ("Multi-GW transfer path"). ~0.2 s on the real 2026/27 squad; on the 23 Dec data it agrees with the greedy plan (Wirtz → Mbeumo now, then roll).
- **Tests:** `tests/js/v4.test.js` (scheduleChips, consumeSSE, streaming `ask`, sessionOnly storage, beamPlan, INSPECTOR.model) and `tests/test_model_v4.py` (Poisson/normal helpers, teammate and opponent correlation, set-piece extraction). JS 31/31, Python 28/28.

## Chip planner fixes (25 Dec, same branch)
Bugs found in the live GW17 output (`projections/2026-12-24T1845Z`):
1. **Best GW after expiry:** Bench Boost / Triple Captain showed "best GW21" although the first set expires after GW19 (GW20–21 belong to the second set). Now `best_gw` only looks inside the half; later GWs are marked `next_set` and drawn faded.
2. **Wildcard had one value for every GW:** the scheduler reused the GW17 value for GW18/19, so its placement was arbitrary and never considered Wildcard → Bench Boost. Now the wildcard is valued per start GW, and Bench Boost / Triple Captain placed after it use the wildcard squad (`after_wc`).
3. **Wildcard / Free Hit squads left ~£10m unspent:** `budget_xi` only downgraded (and ignored captaincy), so the GW17 wildcard sold Haaland and spent £90.0m of £99.7m → WC gain looked like +1.0. Now swaps are scored with the captain counted twice and an upgrade pass spends what is left (£99.4m, Haaland kept, gain +3.4).
4. **Chips forced too early:** with 12 GWs left the planner still crammed all chips into the next 5 GWs and said "use Bench Boost now". Now a chip is held (worth its threshold) unless it beats it, and only forced when the GWs after the projected window cannot hold the remaining chips.
5. **Contradictory UI:** the card said "use before expiry · best GW21" while Home said "use BB now". Verdicts now follow the schedule: `use_now` / `use_before_expiry` (this GW), `planned` (GW shown), `hold`, `used`.

Result on the 24 Dec 18:45 data (Python and JS identical): **GW17 Wildcard (+3.4) → GW18 Bench Boost on the wildcard squad (+6.0) → GW19 Triple Captain Haaland (+5.5)** = 14.9 xP, vs 14.5 for the old BB17 / WC18 / TC19. Tests: `tests/test_chips_v4.py` + 3 JS tests (JS 34/34, Python 33/33).

## Ask Radar v4.2: Claude + Auto fallback chain (25 Dec, same branch)
- New **Auto** mode, now the default: **Claude Sonnet 5.6 → Claude Haiku 5.5 → Gemini 2.5 Pro → Gemini 2.5 Flash → Gemini 2.5 Flash-Lite → Llama 3.3 70B → Llama 4 Scout → Llama 3.1 8B** (Workers AI, free). Strongest first inside each family. Claude Opus 5.6 is in the list, unticked by default because of its cost.
- **Direct Claude:** Anthropic Messages API from the browser (`x-api-key`, `anthropic-version`, `anthropic-dangerous-direct-browser-access`), with SSE streaming and consecutive turns merged. CSP `connect-src` allows `https://api.anthropic.com`. The key is stored like the other keys: session-only toggle, never sent to GitHub or the Worker.
- **Fallback:** the next model takes over on any failure before text appears: 429 quota, 529 overloaded, 5xx, bad key or network. Models without a key are skipped. A reply that has already started streaming is not restarted. Each answer shows the model that replied and "fallback after …".
- **Settings:** Anthropic key field, and a chain editor (tick to use, ↑↓ to reorder). The panel scrolls on phones. Old saved configs still on the free default move to Auto once.
- **Tests:** 7 new JS tests. JS 41/41, Python 34/34.

## Next steps
0. **v5 architecture (any manager gets FINAL CALL, news, market, scorecard):** `docs/ARCHITECTURE-v5.md`. Build starts after the GW17 deadline (P0 = merge this branch).
1. Merge `feat/v4-p1-p2` into `main` (deploys the app and pipeline).
2. Optional: use `pen` / `cor` / `fk` as small xP inputs in `params()` (now only shown, not modelled).
3. Optional: run the beam search server-side in `wc/model.py` so the owner's plan and the daily brief use it too.
4. PR #44 (`feat/cup`) is still open and 13 commits behind `main`.

## Completed & Live (v3.0 → v4.0-p0)
- **Competitions Hub (`dashboard/competitions.js`):** Festive Fixtures League (`GW16–19`), Second Chance (`GW6+`), interactive 6-a-side FPL Challenge rule builder, Overall Cup & Rank Tiers, Live FPL Intel RSS news card.
- **2026/27 Two-Set Chip Scheduler (`wc/model.py` + `dashboard/engine.js`):** 2 sets × 4 chips (`GW1–19` & `GW20–38`), 1 chip/GW max, use-it-or-lose-it, avoids `Free Hit 1` on `GW19` (keeps `FH2` unlocked at `GW20`), surfaced on `Home` & `Planner`.
- **Upgraded Projection Model (`wc/model.py` v2.0):** Home/Away split, kickoff short-rest congestion haircuts (`<72h` / `<96h`), winter Europe rotation, signal tags.
- **Live Intel RSS Collector (`wc/intel.py` → `wc/run.py`):** Pulls BBC Sport, The Guardian, Fantasy Football Scout every 3h (fail-open, skipped under `WC_NOW` tests).
- **Fix Suite (`dashboard/fix-suite.js`):** 0–100 ratings, price change target bars, H2H comparator, Top-100 EO threat scanner (merged with `Prices` inside `Explore → Fix Suite`).
- **Multi-Provider Ask Radar (`dashboard/ai-providers.js`, `dashboard/chat.js`, `worker/src/index.js`):**
  - Cloudflare Workers AI (free, default) + Google Gemini (free/paid via `x-goog-api-key` header) + Antigravity / Custom OpenAI-Compatible / Claude (BYOK).
  - Optional `sessionStorage` key mode, per-IP Worker rate limit (`25 req / 10 min`), SSE streaming adapter (`consumeSSE`), Arabic multi-part prompt hardening, Festive/chip context injection.
- **Performance & Security (`48b9a55`):** Instant SWR local snapshot boot, parallel `loadTeam()` + Worker `GET /bundle/:id`, strict CSP (no `'unsafe-inline'` in `script-src`), Worker security headers, SW offline app-shell cache + scope-checked push URLs, lazy rendering, smart `Get my Team ID` helper (`Paste ID / URL`, `?team=` deep-link), Theme Toggle, iPhone PWA + desktop sidebar.

## Verification Status
- JS tests: `node --test tests/js/*.test.js` → **23/23 pass**.
- Python syntax & CI: `tests.yml`, `radar-pipeline`, `deploy-proxy` all green after `7c911f5` (`48b9a55` pushed).
- Note: `config.toml` keeps one historical Oct 2026 override (`id=368`) strictly for the `WC_NOW=2026-10-22` regression test in `tests/test_pipeline.py`.

## Previous next-step list (v4.0-p0, now done on `feat/v4-p1-p2`)
1. **P1 — Player Inspector Bottom Sheet:** Wire click/Enter on `[data-pid]` elements (already added on pitch tiles in `app.js` and `#plist` rows) to an iOS-style bottom sheet showing 5-GW fixtures, xP breakdown, signal tags, price bar, "Compare in H2H", and "Ask Radar".
2. **P1 — Live SSE Streaming in `dashboard/chat.js`:** Pass `onChunk` into `AI_PROVIDERS.ask(...)` so replies stream token-by-token (backend `worker/src/index.js` and `ai-providers.js` already support it).
3. **P1 — `sessionStorage` toggle checkbox in Ask Radar settings UI** (`dashboard/chat.js`, adapter already supports `sessionOnly`).
4. **P2 — Engine Upgrades (`wc/normalize.py` + `wc/model.py`):**
   - Extract `penalties_order`, `corners_and_indirect_freekicks_order`, `direct_freekicks_order` from `bootstrap-static`.
   - Upgrade `simulate()` to correlated match-level Poisson scoreline Monte-Carlo.
   - Add Multi-GW Beam Search to `planTransfers()`.
   - Add `tests/js/v4.test.js` covering `FREngine.scheduleChips` and `AI_PROVIDERS.consumeSSE`.
