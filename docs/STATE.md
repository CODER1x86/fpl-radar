# STATE — FPL Radar Handoff Log

**Updated:** 2027-01-02 Africa/Cairo · **Branch:** `main` · **HEAD:** after the Cup merge PR (base `bb97e29`)
**Agent guide:** [`CLAUDE.md`](../CLAUDE.md) — read it first; update this file in every PR that changes something.
**Live App:** https://coder1x86.github.io/fpl-radar/
**Proxy Worker:** https://fpl-radar-proxy.ahmedmahdy.workers.dev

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

## Since v4.0-p0
- `5567ba9` (#105): deadline alerts show a rounded-up hour correctly ("2h 60m" → "3h 00m").
- `bb97e29` (#106): `CLAUDE.md` agent guide.
- Cup (#44, merged Dec 31 with conflicts resolved against v4.0-p0): `dashboard/cup.js` adds Planner > Cup: cup ties from the public entry, head-to-head win %, cup captain, transfers balanced against 5-GW season xP, opponent intel, cup context in Ask Radar. `cup.js` added to the SW shell (`fpl-radar-shell-v4`). Not yet checked on a phone against a real tie.
- Structure: `tests` workflow now also runs on PRs to `main`; `.ignore` skips fixtures, images and generated data for agent search; README points to STATE/CLAUDE.

## Review 2 Jan 2027 (draft PR)
- Screenshot reading (Tesseract OCR) was most likely blocked by the CSP: it needs `'wasm-unsafe-eval'` and to fetch language data from jsdelivr. CSP now allows both; Tesseract pinned to 5.1.1 with an integrity hash (was floating `@5`). Not yet tried on the phone.
- RSS intel keeps only http(s) links (Python + dashboard). Push-subscribe issues get their keys removed from the public issue body after they are stored.
- Wrangler pinned in `worker/package.json` + lock (3.114.17, was inline 3.114.0 in the workflow); `.github/dependabot.yml` opens weekly grouped PRs for Actions, pip and the Worker.
- Repo is public, so Actions minutes are free; fork PRs can read the default-branch cache (VAPID key, push subscriptions) only after approval, so keep "require approval for outside contributors" on.

## Runs
- Pipeline: GitHub Actions `radar-pipeline`, dispatched by the Worker cron (every 5 min check) when `schedule.json` is due; quiet between gameweeks (hourly), full updates in the last 36 h before a deadline; daily `validate` 03:23 UTC.

## Verification Status
- Jan 2 (cloud, review PR): `python -m pytest -q` → **24 passed**; node tests **29/29**; `wrangler deploy --dry-run` builds.
- Dec 31 (cloud, on the Cup merge): `node --test tests/js/*.test.js` → **29/29 pass**; `python -m pytest -q` → **23 passed**.
- Python syntax & CI: `tests.yml`, `radar-pipeline`, `deploy-proxy` all green after `7c911f5` (`48b9a55` pushed).
- Note: `config.toml` keeps one historical Oct 2026 override (`id=368`) strictly for the `WC_NOW=2026-10-22` regression test in `tests/test_pipeline.py`.

## Remaining Next Steps (for next agent / after quota reset)
0. **Check Planner > Cup on the phone** with a live Cup tie (English + Arabic).
1. **P1 — Player Inspector Bottom Sheet:** Wire click/Enter on `[data-pid]` elements (already added on pitch tiles in `app.js` and `#plist` rows) to an iOS-style bottom sheet showing 5-GW fixtures, xP breakdown, signal tags, price bar, "Compare in H2H", and "Ask Radar".
2. **P1 — Live SSE Streaming in `dashboard/chat.js`:** Pass `onChunk` into `AI_PROVIDERS.ask(...)` so replies stream token-by-token (backend `worker/src/index.js` and `ai-providers.js` already support it).
3. **P1 — `sessionStorage` toggle checkbox in Ask Radar settings UI** (`dashboard/chat.js`, adapter already supports `sessionOnly`).
4. **P2 — Engine Upgrades (`wc/normalize.py` + `wc/model.py`):**
   - Extract `penalties_order`, `corners_and_indirect_freekicks_order`, `direct_freekicks_order` from `bootstrap-static`.
   - Upgrade `simulate()` to correlated match-level Poisson scoreline Monte-Carlo.
   - Add Multi-GW Beam Search to `planTransfers()`.
   - Add `tests/js/v4.test.js` covering `FREngine.scheduleChips` and `AI_PROVIDERS.consumeSSE`.
