# FPL Radar v5: one app for every manager

**Status:** approved, 25 Dec 2026 (decisions in §9). **Build starts after the GW17 deadline (Sat 26 Dec 11:00 UTC).**
**Owner:** Ahmed Mahdy · **Repo:** `CODER1x86/fpl-radar` · **Supersedes:** the split described in ADR-001 (pipeline + private Command Center).

---

## 1. Goal

Anyone who opens https://coder1x86.github.io/fpl-radar/ and enters an FPL team ID gets everything that today only Ahmed gets, computed for **their** team:

| Today, only Ahmed gets | v5, every manager gets |
|---|---|
| Daily brief (Claude), FINAL CALL rules (`THIRD-MAN.md`) | **FINAL CALL card** for their squad: captain, transfers, chip, XI, with confidence and "what flips it" |
| News labelled CONFIRMED / RELIABLE REPORT / RUMOUR | News badges on **their** players, with sources and times |
| Market Watch (owned, risers/fallers, most transferred) | Market Watch with **their** players and targets flagged |
| Post-mortem (model vs experts vs final call) | **"Last GW scorecard"** for their team |
| Command Center artifact (17 tabs) | The same views inside the app, then the artifact becomes a read-only archive |

### Principles
1. **Zero cost, zero credentials.** Public FPL endpoints only, public repo, free runners, GitHub Pages, Cloudflare free tier. Nobody logs in to FPL through us.
2. **One brain, two runtimes.** The decision rules live in one shared JSON config and one set of test vectors. They're implemented twice: in the browser (any team) and in Python (owner brief, backtests). Tests keep the two identical.
3. **Model, experts and news are inputs; the FINAL CALL is the output.** Never show a raw model pick as "the recommendation".
4. **Sanity before advice.** Free Hit revert, chip expiry, data freshness and the 3-per-club limit are checked before any FINAL CALL is shown.
5. **Never invent.** Every editorial item (news, expert pick) has a source URL, a time and a label. Missing data shows as "unknown" and never gets a guessed value.

---

## 2. Where everything lives today (25 Dec 2026)

| Piece | Where | Who can use it |
|---|---|---|
| Ingest + model + alerts (`wc/*.py`) | GitHub Actions, every 5 min | Everyone (output is public) |
| History (prices, market, decisions, projections) | `data` branch | Everyone |
| App (planner, chips, live, compare, Ask Radar) | GitHub Pages, `dashboard/*.js` | Everyone, by team ID |
| Per-team engine (`FREngine`) | Browser | Everyone |
| Proxy + Workers AI + `/bundle` | Cloudflare Worker | Everyone (rate-limited) |
| Expert consensus | `data/experts/latest.json`, written by the Claude daily task | Everyone (Experts tab) |
| FINAL CALL, labelled news, post-mortem, market summary | Claude daily brief + Command Center artifact | **Ahmed only** |
| Decision log | Artifact db collection `decisions` | Ahmed only |

v5 closes the last two rows.

---

## 3. Target architecture

```mermaid
flowchart LR
  subgraph Sources
    FPL[(FPL public API)]
    WEB[(Press, PL.com, FFS, Hub...)]
  end
  subgraph GitHub
    PIPE[radar-pipeline<br/>Actions, every 5 min<br/>wc/*.py]
    DATA[(data branch<br/>history + projections + editorial)]
    PAGES[GitHub Pages<br/>app + public JSON]
  end
  subgraph Claude
    EDIT[Daily editorial task<br/>08:31 Cairo]
  end
  subgraph Cloudflare
    W[Worker<br/>/entry /bundle /ai /push]
    KV[(KV: push subs)]
  end
  subgraph Browser["Browser: any manager"]
    APP[App UI]
    ENG[FREngine<br/>per-team plan]
    TM[ThirdMan engine<br/>FINAL CALL]
    AI[AI chain<br/>Claude, then Gemini, then free]
  end
  FPL --> PIPE --> DATA --> PAGES
  WEB --> EDIT -->|experts.json, news.json| DATA
  PIPE -->|validates editorial schema| PAGES
  PAGES --> APP
  APP --> W --> FPL
  W --> KV
  APP --> ENG --> TM --> APP
  TM --> AI
```

### 3.1 Data products (public JSON on Pages)
| File | Producer | Refresh | Content |
|---|---|---|---|
| `data/status.json` | pipeline | 5 min | health, freshness, deadlines, cadence |
| `data/players.json` | pipeline | 5 min (focus) / 60 min (quiet) | every player: price, status, ownership, net transfers, xP per GW, upside, start prob, set pieces |
| `data/dashboard.json` | pipeline | as above | owner projection (kept for the owner and for backtests) |
| `data/fixtures.json` | pipeline | 3 h | fixtures + FDR + blanks/doubles + kickoffs |
| `data/elite.json` | pipeline | per GW | top-100 ownership, captaincy, EO, chips |
| `data/experts.json` | editorial | daily + T-24h | consensus XI, captain, sources (schema §5.3) |
| `data/news.json` **(new)** | editorial | daily + T-24h + T-6h | labelled news items per player (schema §5.4) |
| `data/thirdman.json` **(new)** | repo config | on change | rule thresholds (schema §5.5), shared by JS and Python |
| `data/tiers.json` **(new)** | pipeline | per GW | points at ranks 1, 100, 1k, 10k, 100k, 1M (risk mode) |
| `data/scorecard.json` **(new)** | pipeline | after each GW | per GW: model-only vs experts-only vs FINAL CALL rule results on reference squads |

### 3.2 Pipeline (`wc/`), changes only
- **Squad sanity:** Free Hit revert (done in `94ae3d5`). Also check that chip verdicts stay inside the half, the squad has 15 players and 3 per club, and the bank is ≥ 0.
- **Editorial validation:** before copying `experts.json` / `news.json` to Pages, validate the schema. Ids must exist, URLs must be https, `published` must be within 7 days and labels must be in the allowed set. Anything invalid is dropped with a warning in `status.json`. Nothing is guessed.
- **Scorecard:** after each GW, recompute for the owner and for the top-100 template squad what the model-only, experts-only and FINAL CALL rules would have scored. Points come from the market snapshots, as in the post-mortem. Append to `history/scorecard.jsonl`.
- **Decisions log:** `history/decisions.jsonl` gains `final_call` (the rule output) next to the raw model decision, so every GW can be audited.

### 3.3 Editorial layer (Claude daily task)
The scheduled task becomes an **editor**, not a page publisher:
1. Research news and expert picks (as now).
2. Write `experts/latest.json` and `news/latest.json` on the `data` branch, using the schemas below.
3. Send Ahmed his personal brief. It is now rendered from the same `thirdman` rules on his squad, plus anything editorial.

The artifact refresh step is dropped once phase P3 is live.

### 3.4 Decision engine: "Third Man"
One function, two runtimes: `dashboard/thirdman.js` (browser) and `wc/thirdman.py` (pipeline and backtests).

**Inputs:** squad (after the Free Hit revert), bank, FT estimate, selling prices (estimated for others, real for synced squads), projections (`players.json`), experts consensus, elite EO, news flags, chip state and schedule, rank mode.

**Rules** (thresholds in `thirdman.json`):
- **Captain:** consensus captain = experts' pick weighted with top-100 captaincy share. Deviate only if the model edge is ≥ 1.0 xP **and** ≥ 15%, the minutes are secure (start prob ≥ 0.85), and there's no negative news label. The other candidate becomes vice when a rest risk exists.
- **Transfers:** accept moves from the plan (greedy or beam) only if the 3-GW gain is ≥ 1.5 per free transfer, ≥ 5.5 for a hit, or ≥ 2.5 when the experts unanimously keep the player being sold. In a Bench Boost GW, bench xP counts. When a selling price is estimated, show a money check and a cheaper alternative.
- **Chips:** above threshold, or forced at the end of the half (the place-or-hold scheduler from 25 Dec). Never a Free Hit without a blank or double or ≥ 12 xP. A Wildcard can't be negative.
- **Risk mode:** protect, balanced or chase, decided by the points gap per remaining GW to the next rank tier (§3.7). The mode sets how many differential decisions are allowed and how big a model edge must be before leaving the consensus captain.

**Output:** `FinalCall[]` (schema §5.6) with decision, confidence, model view, experts view, rationale, swing (points if wrong) and flips. Rendered on Home and fed to Ask Radar as context, so the AI explains the call and doesn't invent a new one.

**Parity:** `tests/vectors/thirdman/*.json` holds input/expected-output cases. Both `node --test` and `pytest` run them. CI fails if the two runtimes disagree.

### 3.5 App (`dashboard/`)
| Area | v5 change |
|---|---|
| Home | **FINAL CALL card** (captain / transfers / chip / XI), deadline countdown, sanity banner (e.g. "GW16 was a Free Hit: squad restored") |
| Squad | news badge per player (label colour, tap for source); Player Inspector shows that player's news |
| Planner | moves marked "passes / fails the third-man rule" with the reason; beam path; money check |
| Chips | schedule with forced/optional marks; why now and why not later |
| Market (new tab, from Command Center) | owned / points / in / out / risers / fallers, user's players and targets flagged |
| Scorecard (new) | last GW: FINAL CALL vs model vs experts for this team, and the season running total |
| Ask Radar | context includes the FinalCalls, the news items and the scorecard; Auto chain Claude, then Gemini, then free |

Per-user state stays in the browser (localStorage, wrapped in try/catch): team ID, synced squad, done transfers, AI keys (session-only option). Nothing per-user is stored on our side except opt-in push subscriptions.

### 3.6 Worker
- Keep: `/entry/*` proxy, `/bundle/:id`, `/ai` (Workers AI), per-IP rate limit, security headers.
- Add `/entry/:id/history` to `/bundle` for **rank mode** (overall rank, chips used, FTs).
- Add **push** (phase P3, approved 25 Dec): `POST /push/subscribe {team, sub}` into KV (free tier). A cron trigger in the Worker reads `status.json` deadlines and `news.json`, then sends deadline reminders and "your player X is now doubtful" to subscribers. Opt-in, and unsubscribe deletes the KV entry.
- Never: store API keys, call Anthropic or Gemini on behalf of users (BYOK stays browser-side).

---

### 3.7 Risk mode: how much risk to take (decided 25 Dec)
**Basis: the points you need per remaining gameweek to reach the next rank tier.** The current rank alone and the GW number alone aren't enough. A rank of 1M is safe in GW35 if you only need 1M, but it is far behind in GW5 if you want the top 10k.

1. **Ladder of tiers:** #1, top 100, top 1k, top 10k, top 100k, top 1M. The **target** is the first tier above the current overall rank. A user can pin a different target or league in settings (P3: Egypt, Arsenal fans, beIN, a mini-league).
2. **Points of the tier:** read the target tier's cut-off from the public overall standings once per GW. This takes one request per tier (`/leagues-classic/314/standings/?page_standings=N`, rank r → page ⌈r/50⌉). It is cached in `data/tiers.json`.
3. **Gap per GW:** `g = (tier_points − my_points) / GWs_remaining`.
4. **Mode:**

| Mode | When | Differentials per GW | Captain leaves consensus if model edge ≥ | Chips |
|---|---|---|---|---|
| **Protect** | g ≤ 0 (at or above target) | 0 | 1.5 xP and 20% | standard thresholds, prefer high-EO picks |
| **Balanced** | 0 < g ≤ 3 | 1 | 1.0 xP and 15% | standard thresholds |
| **Chase** | g > 3 | 2 | 0.6 xP and 10% | thresholds −20% when the chip targets a low-EO pick |

**Why 3 points per GW:** a normal week's score spread versus the template is about ±8–10 points. A deficit of up to about 3 per GW tends to close through normal variance and better decisions, with no extra risk. Above that, the field's template can't be caught by copying it, so differentials become worth their downside.

**Guards:** never chase in the last 3 GWs of a half without a chip reason; never more than one differential captain in a row; mode changes at most once per GW. Without rank data (cloud blocks, new team), use balanced and say so.

**Calibration:** the scorecard tracks mode-by-mode results. Thresholds are reviewed after GW22 and logged in `thirdman.json` history.

## 4. Command Center migration map

| Command Center tab | v5 home | Phase |
|---|---|---|
| Command | Home: FINAL CALL card + actions | P1 |
| My squad | Squad (pitch + badges) | done / P2 badges |
| Player explorer, Rankings | Explore → Players (sortable, filters) | done |
| Upside lab | Player Inspector (u1/h1/cap20) + Explore sort by upside | P2 |
| Transfer lab | Planner (greedy + beam + rule marks) | P1 |
| Captaincy | FINAL CALL captain + "captain roles" list (primary, safe, upside, differential) | P1 |
| Price exchange | Explore → Fix Suite price bars | done |
| Transfer market | Market tab | P2 |
| Manager intel | Live → Elite (top-100 EO) + rank mode | done / P3 |
| News radar | news badges + News list | P2 |
| Fixture lab | Explore → Fixtures | done |
| Differentials & traps | Market tab section "low EO, high xP" / "high EO, low xP" | P2 |
| Chips | Planner → Chips | done (fixed 25 Dec) |
| Deadline mode | Home checklist in the last 24 h | P1 |
| Performance & audit | Scorecard tab | P1 |
| Sources & health | Explore → System | done |
| Decision log (db) | `history/decisions.jsonl` + Scorecard | P1 |

**Decision (25 Dec): archive + backlog.** When every row is done, the artifact becomes a read-only archive and the daily task stops republishing it (P3). Every tab without an app home yet is tracked as a backlog item (`docs/BACKLOG.md`, created in P1), so nothing in the Command Center is lost.

---

## 5. Data contracts

### 5.1 Common rules
UTC ISO timestamps; element ids from bootstrap; every editorial record carries `source`, `url`, `published`; unknown values are `null`.

### 5.2 `players.json` (existing, extended)
`cols` adds `cor`, `fk` (set-piece orders) and `newsId` (key into `news.json`, or `null`).

### 5.3 `experts.json`
```json
{"ts":"2026-12-24T06:33:00Z","gw":17,"xi":[{"id":115,"name":"De Cuyper","mentions":5}],
 "captain_id":411,"captain_votes":{"411":6,"426":2},"notes":"…",
 "sources":[{"name":"Premier League — Scout Selection","url":"https://…","published":"2026-12-23"}]}
```

### 5.4 `news.json` (new)
```json
{"ts":"2026-12-25T06:40:00Z","gw":17,"items":[
 {"id":"n-411-20261223","player":411,"club":"MCI","label":"RELIABLE_REPORT",
  "kind":"rotation","text":"Maresca: rest needed, timing unknown.","impact":"captain",
  "source":"Metro","url":"https://…","published":"2026-12-23T13:21:00Z","expires":"2026-12-30T00:00:00Z"}]}
```
`label` ∈ {CONFIRMED, RELIABLE_REPORT, RUMOUR, SPECULATION}; `kind` ∈ {injury, suspension, rotation, transfer, role, other}.

### 5.5 `thirdman.json` (new)
```json
{"version":1,"captain":{"min_edge_xp":1.0,"min_edge_pct":0.15,"min_start_prob":0.85},
 "transfers":{"free_min_gain_3gw":1.5,"hit_min_gain_3gw":5.5,"unanimous_keep_min_gain":2.5},
 "chips":{"thresholds":{"3xc":9,"bboost":10,"freehit":12,"wildcard":15},"freehit_requires_blank_or_double":true},
 "risk":{"basis":"points_gap_per_remaining_gw_to_next_tier","tiers":[1,100,1000,10000,100000,1000000],
   "protect":{"max_gap":0,"differentials":0,"captain_min_edge_xp":1.5,"captain_min_edge_pct":0.20},
   "balanced":{"max_gap":3,"differentials":1,"captain_min_edge_xp":1.0,"captain_min_edge_pct":0.15},
   "chase":{"differentials":2,"captain_min_edge_xp":0.6,"captain_min_edge_pct":0.10,"chip_threshold_factor":0.8},
   "guards":{"no_chase_last_gws_of_half":3,"max_consecutive_diff_captains":1}}}
```

### 5.6 `FinalCall`
```json
{"kind":"captain","decision":{"captain":411,"vice":426},"confidence":6,
 "model":"B.Fernandes 5.89","experts":"Haaland (6/8)","rationale":"edge 0.43 xP (8%) inside noise",
 "swing":"±4","flips":["Haaland benched"],"passes_rules":true}
```

---

## 6. Quality and operations
- **Tests:** JS (`node --test`) + Python (`pytest`) + shared third-man vectors + editorial schema tests. CI on every push to `main`. Today: JS 41/41, Python 34/34.
- **Sanity guards** (pipeline and client, same list): Free Hit revert; chip best_gw inside the half; bank ≥ 0; ≤ 3 per club; data older than 60 min shows a stale banner and no FINAL CALL.
- **Scorecard as the KPI:** after every GW, did FINAL CALL beat model-only and experts-only? Three bad GWs in a row trigger a threshold review (documented in `thirdman.json` history).
- **Observability:** `status.json.warnings` for dropped editorial items and sanity failures. The daily task reports Actions failures (as now).
- **Backups:** unchanged (data branch + SQLite export).

## 7. Security, privacy, cost
- Public repo and public data only. No FPL credentials anywhere.
- AI keys: browser only (localStorage or sessionStorage); the CSP allows only listed API origins.
- Worker: rate limits per IP; push subscriptions are the only per-user data on our side, opt-in and deletable.
- Cost: 0 with the current plans. Possible costs only if the repo goes private or Cloudflare limits are exceeded (Workers AI daily neurons, KV writes). Both are visible in `status.json.quota`.

---

## 8. Roadmap (all after the GW17 deadline)

| Phase | When | Scope | Done when |
|---|---|---|---|
| **P0** | Sat 26 Dec, after deadline | Merge `feat/v4-p1-p2` → `main` (Inspector, streaming, Claude + Auto chain, chip fixes, Free Hit revert, beam search). Watch 2 pipeline runs. | Pipeline green; owner `squad_source` says "restored"; chips schedule sane |
| **P1** | GW18 week (27 Dec – 2 Jan) | `thirdman.json` + `thirdman.js` + `wc/thirdman.py` with parity vectors; Home FINAL CALL card; captain roles; rule marks in Planner; deadline checklist; decisions log with `final_call`; Scorecard v1 | Any team ID shows a FINAL CALL; parity tests green; GW17 scorecard published |
| **P2** | GW19 week (3 – 9 Jan) | `news.json` contract + editorial task writes it; schema validation in pipeline; news badges; Market tab; differentials/traps; Upside in Inspector | News for squad players visible for any team; invalid items dropped with warning |
| **P3** | GW20 – 22 (10 – 24 Jan) | Rank mode via `/bundle` history + `tiers.json` (§3.7); push for any manager (Worker cron + KV); Command Center parity → archive; daily task becomes editor only | Artifact read-only; daily brief generated from app data + editorial |
| **P4** | Later | Set pieces into xP (`params()`); server-side beam search; threshold calibration from the scorecard; second-half chip planning (GW20–38) | Calibration report after GW22 |

---

## 9. Decisions (Ahmed, 25 Dec 2026)
1. **Risk basis:** left to Claude. Decided: points gap per remaining GW to the next rank tier, with thresholds 0 and 3 (§3.7). It gets recalibrated from the scorecard after GW22.
2. **Push for everyone:** approved. Opt-in subscriptions are stored in Cloudflare KV, deleted on unsubscribe, and are the only per-user data on our side.
3. **Command Center:** archive (read-only) after P3. Every tab not yet in the app is tracked in `docs/BACKLOG.md`.
4. **Language:** FINAL CALL and the whole app follow the browser language by default (Arabic → Egyptian Arabic, otherwise English). There is a visible switch that is remembered per browser; it builds on the existing `fr-lang` toggle.
