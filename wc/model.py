"""WildCard.exe projection engine (port of m3.py + build.py; fixtures come from the live API, doubles/blanks supported).

Outputs per player and upcoming GW: baseline xP, conservative xP, Monte-Carlo P90 upside, ceiling probabilities,
start probability and expected minutes. Then squad lineup, captaincy ranking and transfer search.
"""
from __future__ import annotations

import math
from datetime import date, datetime, timezone

import numpy as np

from .normalize import POS

GP = {1: 6, 2: 6, 3: 5, 4: 4}
CSP = {1: 4, 2: 4, 3: 1, 4: 0}
DCT = {1: 99, 2: 10, 3: 12, 4: 12}
PRIOR = {1: (0, 0), 2: (0.05, 0.05), 3: (0.20, 0.15), 4: (0.40, 0.08)}
AM = {1: 1.30, 2: 1.20, 3: 1.0, 4: 0.82, 5: 0.68}
DM = {1: 0.65, 2: 0.75, 3: 1.0, 4: 1.25, 5: 1.5}
VERSION = "m3-cloud-2.0"


def _parse_ko(ko):
    if not ko or not isinstance(ko, str):
        return None
    try:
        return datetime.fromisoformat(ko.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def _rest_hours(ko_dt, prev_kos):
    if not ko_dt or not prev_kos:
        return None
    diffs = [(ko_dt - pk).total_seconds() / 3600.0 for pk in prev_kos if pk < ko_dt]
    return min(diffs) if diffs else None


def _team_kickoffs(fx) -> dict[int, list[datetime]]:
    kos: dict[int, list[datetime]] = {}
    for f in fx or []:
        dt = _parse_ko(f.get("kickoff_time"))
        if not dt:
            continue
        for side in ("team_h", "team_a"):
            tid = f.get(side)
            if tid is not None:
                kos.setdefault(tid, []).append(dt)
    for tid in kos:
        kos[tid].sort()
    return kos


def ptail(mu, k):
    if mu <= 0:
        return 0.0
    s, t = 0.0, math.exp(-mu)
    for j in range(k):
        s += t
        t *= mu / (j + 1)
    return max(0.0, 1 - s)


def team_games_played(fx) -> dict[int, int]:
    n = {t: 0 for t in range(1, 21)}
    for f in fx:
        if f.get("finished"):
            n[f["team_h"]] += 1
            n[f["team_a"]] += 1
    return n


def active_overrides(cfg, today: date) -> dict[int, dict]:
    out = {}
    for o in cfg.get("overrides", []):
        try:
            if date.fromisoformat(o["expires"]) >= today:
                out[o["id"]] = o
        except (KeyError, ValueError):
            continue
    return out


def start_prob(p, g, k, played, europe, ovr, cons):
    PM = 0.95 if cons else 1.0
    n = max(1, played.get(p["team"], 1))
    base = min(0.95, p["starts"] / n) * PM
    if p["team"] in europe and p["pos"] != 1:
        base *= 0.95
    pr = base
    if p["status"] in ("i", "s", "u", "n"):
        pr = [0, 0, .25, .5, .5][min(k, 4)] * base
    if p["status"] == "d" and p["chance"] is not None and k == 0:
        pr = base * p["chance"] / 100
    o = ovr.get(p["id"])
    if o:
        idx = g - o.get("start_gw", g)
        av = o["availability"]
        if 0 <= idx < len(av):
            pr = av[idx] * PM
        elif idx >= len(av):
            pr = av[-1] * PM if av else pr
    return pr


def params(p, g, k, opp_list, played, europe, ovr, cons=False, team_kos=None):
    """List of per-fixture parameter dicts for player p in GW g (empty list = blank).

    Incorporates:
    - Home / away venue split (attack & clean-sheet multipliers)
    - Kickoff congestion / short rest (<72h, <96h) rotation & fatigue haircut
    - Winter festive congestion & early-kickoff away context
    """
    m, pos = p["mins"], p["pos"]
    if pos not in GP or m <= 0:
        return []
    W = 0.5 if cons else 0.75
    BS = 0.5 if cons else 0.7
    mps = min(90, m / p["starts"]) if p["starts"] else min(60, m)
    f = mps / 90
    w = min(1, m / 630) * W
    xg90 = w * (p["xg"] / m * 90) + (1 - w) * PRIOR[pos][0]
    xa90 = w * (p["xa"] / m * 90) + (1 - w) * PRIOR[pos][1]
    xgc90 = p["xgc"] / m * 90
    dcmu = p["dc"] / m * 90 * f
    bon = (p["bonus"] / m * 90 * BS + (1 - BS) * 0.3) * f
    sav = p["saves"] / m * 90
    pr = start_prob(p, g, k, played, europe, ovr, cons)
    prev_kos = (team_kos or {}).get(p["team"], [])
    out = []
    for opp, ha, d, ko in opp_list:
        ko_dt = _parse_ko(ko)
        # Home / away split
        att_ha = 1.07 if ha else 0.93
        def_ha = 0.93 if ha else 1.07
        # Kickoff time & congestion context
        rest_h = _rest_hours(ko_dt, prev_kos)
        rot_mult = 1.0
        early_away = 1.0
        winter_rot = False
        if rest_h is not None:
            if rest_h < 72:
                rot_mult = 0.94 if pos == 1 else 0.87
            elif rest_h < 96:
                rot_mult = 0.97 if pos == 1 else 0.93
        if ko_dt:
            if ko_dt.month in (12, 1) and pos != 1 and p["team"] in europe:
                rot_mult *= 0.96
                winter_rot = True
            if not ha and ko_dt.hour < 13:
                early_away = 0.97
        eff_pr = min(0.98, max(0.0, pr * rot_mult))
        lam = xgc90 * DM[d] * def_ha
        out.append(dict(pr=eff_pr, f=f, mps=mps, eg=xg90 * f * AM[d] * att_ha * early_away,
                        ea=xa90 * f * AM[d] * att_ha * early_away, lam=lam,
                        pdc=ptail(dcmu, DCT[pos]), bon=bon, sav=sav, pos=pos, fdr=d, opp=opp, ha=ha, tm=p["team"],
                        rest_h=round(rest_h, 0) if rest_h is not None else None,
                        ko=ko, winter_rot=winter_rot))
    return out


def xp_of(q):
    pos = q["pos"]
    return q["pr"] * (2 + q["eg"] * GP[pos] + q["ea"] * 3 + CSP[pos] * math.exp(-q["lam"])
                      - (0.5 * q["lam"] if pos <= 2 else 0) + 2 * q["pdc"] + q["bon"]
                      + (q["sav"] / 3 if pos == 1 else 0)) + 0.05


RHO_ATT = 0.55  # copula correlation of a player's goals/assists with his team's attacking output


def norm_cdf(z):
    """Standard normal CDF without scipy (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7)."""
    z = np.asarray(z, dtype=float)
    x = np.abs(z) / math.sqrt(2.0)
    t = 1.0 / (1.0 + 0.3275911 * x)
    y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * np.exp(-x * x)
    return 0.5 * (1.0 + np.sign(z) * y)


def pois_ppf(u, lam, kmax=15):
    """Inverse Poisson CDF, vectorised over u: smallest k with P(X <= k) >= u."""
    u = np.asarray(u, dtype=float)
    k = np.zeros(u.shape, dtype=np.int64)
    if lam <= 0:
        return k
    pk = math.exp(-lam)
    cdf = pk
    for j in range(1, kmax + 1):
        k += u > cdf
        pk *= lam / j
        cdf += pk
    return k


class MatchState:
    """Shared standard-normal draws per (fixture, team): one for the team's attack. A team's goals conceded
    use the opponent's attack draw, so teammates share clean sheets and the two sides of a match are linked."""

    def __init__(self, ns, rng):
        self.ns, self.rng, self.z = ns, rng, {}

    def att(self, ko, team):
        key = (ko, team)
        if key not in self.z:
            self.z[key] = self.rng.standard_normal(self.ns)
        return self.z[key]


def simulate(qs_by_gw, ns, rng, match=None):
    """Per-sample points for one player. With a MatchState, goals/assists are correlated with the team's
    attack (Gaussian copula, marginals unchanged) and goals conceded are shared by the whole team in that
    match (driven by the opponent's attack draw). Without one, players are independent (legacy behaviour)."""
    out = np.zeros((ns, len(qs_by_gw)))
    for k, qs in enumerate(qs_by_gw):
        for q in qs:
            if q["pr"] <= 0:
                continue
            pos = q["pos"]
            plays = rng.random(ns) < q["pr"]
            cameo = (~plays) & (rng.random(ns) < 0.07)
            if match is not None and q.get("tm") is not None and q.get("opp") is not None:
                za, zd = match.att(q.get("ko"), q["tm"]), match.att(q.get("ko"), q["opp"])
                r2 = math.sqrt(1 - RHO_ATT ** 2)
                G = pois_ppf(norm_cdf(RHO_ATT * za + r2 * rng.standard_normal(ns)), q["eg"])
                A = pois_ppf(norm_cdf(RHO_ATT * za + r2 * rng.standard_normal(ns)), q["ea"])
                GC = pois_ppf(norm_cdf(zd), q["lam"])
            else:
                G = rng.poisson(q["eg"], ns)
                A = rng.poisson(q["ea"], ns)
                GC = rng.poisson(q["lam"], ns)
            CS = GC == 0
            DC = rng.random(ns) < q["pdc"]
            ret = 2 * G + A + (CS * (pos <= 2))
            mu = 2 * q["eg"] + q["ea"] + (math.exp(-q["lam"]) if pos <= 2 else 0)
            scale = q["bon"] / mu if mu > 0 else 0
            B = np.minimum(3, np.round(ret * scale + (rng.random(ns) < 0.05)))
            pts = (2 + GP[pos] * G + 3 * A + CSP[pos] * CS - (GC // 2 if pos <= 2 else 0) + 2 * DC + B
                   + ((rng.poisson(q["sav"], ns) // 3) if pos == 1 else 0))
            out[:, k] += np.where(plays, pts, 0) + cameo * 1
    return out


def project(players, fmap, fx, gws, cfg, today: date, squad_ids=()):
    mc = cfg["model"]
    europe = set(mc.get("europe_teams", []))
    ovr = active_overrides(cfg, today)
    played = team_games_played(fx)
    team_kos = _team_kickoffs(fx)
    rng = np.random.default_rng(mc.get("seed", 8))
    ns = int(mc.get("simulations", 6000))
    squad = set(squad_ids)
    match = MatchState(ns, np.random.default_rng(mc.get("seed", 8) + 1)) if mc.get("correlated", True) else None
    res, sims = {}, {}
    for i, p in players.items():
        if p["pos"] not in GP:
            continue
        qb = [params(p, g, k, fmap[g].get(p["team"], []), played, europe, ovr, team_kos=team_kos) for k, g in enumerate(gws)]
        qc = [params(p, g, k, fmap[g].get(p["team"], []), played, europe, ovr, cons=True, team_kos=team_kos) for k, g in enumerate(gws)]
        b = [sum(xp_of(q) for q in qs) if p["mins"] > 0 else 0.0 for qs in qb]
        c = [sum(xp_of(q) for q in qs) if p["mins"] > 0 else 0.0 for qs in qc]
        rec = {"id": i, "b": [round(v, 2) for v in b], "c": [round(v, 2) for v in c]}
        if p["mins"] > 0 and (i in squad or sum(b) >= 8 or p["own"] >= 5):
            sim = simulate(qb, ns, rng, match)
            g1, s3, s5 = sim[:, 0], sim[:, :3].sum(1), sim.sum(1)
            sims[i] = g1
            rec.update(u1=round(float(np.percentile(g1, 90)), 1), u3=round(float(np.percentile(s3, 90)), 1),
                       u5=round(float(np.percentile(s5, 90)), 1), mc1=round(float(g1.mean()), 2),
                       h1=round(float((g1 >= 10).mean()), 3), h3=round(float((s3 >= 25).mean()), 3),
                       h5=round(float((s5 >= 40).mean()), 3), cap20=round(float((2 * g1 >= 20).mean()), 3),
                       blank=round(float((g1 <= 2).mean()), 3), sd1=round(float(g1.std()), 2))
        q0 = qb[0][0] if qb[0] else None
        sigs = []
        if q0:
            if q0.get("ha") is True:
                sigs.append("home")
            elif q0.get("ha") is False:
                sigs.append("away")
            rh = q0.get("rest_h")
            if rh is not None and rh < 72:
                sigs.append(f"short_rest_{int(rh)}h")
            elif rh is not None and rh < 96:
                sigs.append(f"tight_rest_{int(rh)}h")
            if q0.get("winter_rot"):
                sigs.append("winter_europe_rot")
        if p["team"] in europe and p["pos"] != 1:
            sigs.append("europe")
        if i in ovr:
            sigs.append("override")
        rec["sp"] = round(q0["pr"], 2) if q0 else 0.0
        rec["em"] = round(q0["pr"] * q0["mps"] + 0.07 * 20, 0) if q0 else 0.0
        rec["ngw"] = [len(qs) for qs in qb]
        rec["rest_h"] = q0.get("rest_h") if q0 else None
        rec["signals"] = sigs
        rec["conf"] = ("High" if p["mins"] >= 540 and p["status"] == "a" else
                       "Low" if p["mins"] < 270 or p["status"] in ("i", "s", "u", "n") else "Medium")
        rec["ovr"] = ovr[i]["source"] if i in ovr else None
        res[i] = rec
    return res, sims


# ------------------------------------------------------------------ squad decisions
FORMS = [(d, m, 10 - d - m) for d in range(3, 6) for m in range(2, 6) if 1 <= 10 - d - m <= 3]


def best_xi(ids, players, xp_fn):
    by = {1: [], 2: [], 3: [], 4: []}
    for i in ids:
        by[players[i]["pos"]].append(i)
    for k in by:
        by[k].sort(key=lambda i: -xp_fn(i))
    if not by[1]:
        return None
    best = None
    for d, m, f in FORMS:
        if len(by[2]) < d or len(by[3]) < m or len(by[4]) < f:
            continue
        xi = [by[1][0]] + by[2][:d] + by[3][:m] + by[4][:f]
        v = sum(xp_fn(i) for i in xi)
        if best is None or v > best[0]:
            best = (v, xi, f"{d}-{m}-{f}")
    if best is None:
        return None
    v, xi, form = best
    cap = max(xi, key=xp_fn)
    vice = max((i for i in xi if i != cap), key=xp_fn)
    bench_out = sorted((i for i in ids if i not in xi and players[i]["pos"] != 1), key=lambda i: -xp_fn(i))
    gk2 = [i for i in by[1][1:]]
    return {"xi": xi, "formation": form, "captain": cap, "vice": vice, "bench": gk2 + bench_out,
            "xp": round(v + xp_fn(cap), 2)}


def squad_value(ids, players, proj, n):
    tot = 0.0
    for k in range(n):
        r = best_xi(ids, players, lambda i, k=k: proj[i]["b"][k] if i in proj else 0.0)
        tot += r["xp"] if r else 0.0
    return tot


def transfer_search(squad, players, proj, bank, sell, n=3, top=40, ft=1):
    """Single transfers ranked by n-GW gain using baseline xP; then the best pair of distinct singles."""
    cur_val = squad_value(squad, players, proj, n)
    team_count = {}
    for i in squad:
        team_count[players[i]["team"]] = team_count.get(players[i]["team"], 0) + 1
    pool = {}
    for pos in (1, 2, 3, 4):
        c = [i for i, p in players.items() if p["pos"] == pos and i not in squad and i in proj
             and p["status"] not in ("u", "n")]
        c.sort(key=lambda i: -sum(proj[i]["b"][:n]))
        pool[pos] = c[:top]
    singles = []
    for o in squad:
        po = players[o]
        budget = bank + sell.get(o, po["cost"])
        for i in pool[po["pos"]]:
            pi = players[i]
            if pi["cost"] > budget + 1e-9:
                continue
            if pi["team"] != po["team"] and team_count.get(pi["team"], 0) >= 3:
                continue
            new = [x for x in squad if x != o] + [i]
            gain = squad_value(new, players, proj, n) - cur_val
            singles.append({"out": o, "in": i, "gain": round(gain, 2), "bank_after": round(budget - pi["cost"], 1)})
    singles.sort(key=lambda s: -s["gain"])
    seen_out, ranked = set(), []
    for s in singles:
        if s["out"] in seen_out:
            continue
        seen_out.add(s["out"])
        ranked.append(s)
    pairs = []
    cand = singles[:60]
    for a in range(len(cand)):
        for b in range(a + 1, len(cand)):
            s1, s2 = cand[a], cand[b]
            if s1["out"] == s2["out"] or s1["in"] == s2["in"]:
                continue
            outs, ins = {s1["out"], s2["out"]}, [s1["in"], s2["in"]]
            spend = sum(players[i]["cost"] for i in ins)
            funds = bank + sum(sell.get(o, players[o]["cost"]) for o in outs)
            if spend > funds + 1e-9:
                continue
            new = [x for x in squad if x not in outs] + ins
            tc = {}
            for x in new:
                tc[players[x]["team"]] = tc.get(players[x]["team"], 0) + 1
            if max(tc.values()) > 3:
                continue
            gain = squad_value(new, players, proj, n) - cur_val
            hit = 0 if ft >= 2 else 4
            pairs.append({"moves": [[s1["out"], s1["in"]], [s2["out"], s2["in"]]], "gain": round(gain, 2),
                          "net": round(gain - hit, 2), "hit": hit, "bank_after": round(funds - spend, 1)})
    pairs.sort(key=lambda s: -s["net"])
    return {"horizon": n, "current_value": round(cur_val, 2), "best_per_out": ranked[:15], "singles": singles[:25],
            "pairs": pairs[:10]}


def dream_team(players, proj, k=0, per_pos=25, max_club=3):
    """Highest-xP valid XI for GW index k (formation rules, max 3 per club, no budget limit)."""
    pool = {pos: sorted((i for i in proj if players.get(i, {}).get("pos") == pos and players[i]["status"] not in ("u", "n")),
                        key=lambda i: -proj[i]["b"][k])[:per_pos] for pos in (1, 2, 3, 4)}
    best = None
    for d, m, f in FORMS:
        need = {1: 1, 2: d, 3: m, 4: f}
        cand = sorted((i for pos in pool for i in pool[pos]), key=lambda i: -proj[i]["b"][k])
        got, clubs = {1: [], 2: [], 3: [], 4: []}, {}
        for i in cand:
            pos, t = players[i]["pos"], players[i]["team"]
            if len(got[pos]) < need[pos] and clubs.get(t, 0) < max_club:
                got[pos].append(i)
                clubs[t] = clubs.get(t, 0) + 1
        xi = got[1] + got[2] + got[3] + got[4]
        if len(xi) != 11:
            continue
        v = sum(proj[i]["b"][k] for i in xi)
        if best is None or v > best[0]:
            best = (v, xi, f"{d}-{m}-{f}")
    if not best:
        return None
    v, xi, form = best
    cap = max(xi, key=lambda i: proj[i]["b"][k])
    return {"xi": xi, "formation": form, "captain": cap, "xp": round(v + proj[cap]["b"][k], 2),
            "cost": round(sum(players[i]["cost"] for i in xi), 1)}


def team_distribution(xi, captain, proj, sims, k=0, thresholds=(40, 50, 60, 70, 80)):
    """Distribution of a lineup's GW points from the per-player Monte-Carlo draws (captain doubled).
    Draws are correlated within each match (shared team attack and goals conceded), so stacks of teammates
    widen the spread as they do in reality."""
    n = len(next(iter(sims.values()))) if sims else 0
    if not n:
        return None
    tot = np.zeros(n)
    for i in xi + [captain]:
        tot += sims[i] if i in sims else proj.get(i, {"b": [0] * (k + 1)})["b"][k]
    return {"mean": round(float(tot.mean()), 1), "p10": round(float(np.percentile(tot, 10)), 0),
            "p50": round(float(np.percentile(tot, 50)), 0), "p90": round(float(np.percentile(tot, 90)), 0),
            "prob": {str(t): round(float((tot >= t).mean()), 3) for t in thresholds},
            "note": "match-correlated simulation (shared team goals and clean sheets)"}


def free_transfers(history: dict | None, upto_gw: int) -> int | None:
    """Estimate banked free transfers for GW upto_gw from public history (rules: +1 per GW, cap 5;
    WC/FH weeks keep the count). Returns None if history unavailable."""
    if not history or not history.get("current"):
        return None
    chips = {c["event"]: c["name"] for c in history.get("chips", [])}
    rows = {r["event"]: r for r in history["current"]}
    ft = 1
    for g in range(2, upto_gw):
        r = rows.get(g)
        if r is None:
            ft = min(5, ft + 1)
            continue
        if chips.get(g) in ("wildcard", "freehit"):
            pass
        else:
            ft = max(0, ft - r.get("event_transfers", 0))
        ft = min(5, ft + 1)
    return ft


def pos_name(p):
    return POS.get(p["pos"], "?")


# ------------------------------------------------------------------ gameweek plan, chips, scenarios
def weighted_value(ids, players, proj, weights):
    tot = 0.0
    for k, w in enumerate(weights):
        r = best_xi(ids, players, lambda i, k=k: proj[i]["b"][k] if i in proj else 0.0)
        tot += w * (r["xp"] if r else 0.0)
    return tot


def plan_transfers(squad, players, proj, bank, sell, ft, weights, roll_value=1.5, hit=4.0, max_moves=None, top=35):
    """Greedy multi-transfer plan: keep adding the best single move while its weighted xP gain beats the
    cost of making it (a banked free transfer is worth `roll_value`; beyond free transfers each costs a -4 hit)."""
    cur = list(squad)
    sp = {i: sell.get(i, players[i]["cost"]) for i in cur}
    money = bank or 0.0
    base = weighted_value(cur, players, proj, weights)
    start = base
    ft = ft if ft is not None else 1
    max_moves = max_moves if max_moves is not None else ft + 2
    pool = {}
    score = lambda i: sum(w * proj[i]["b"][k] for k, w in enumerate(weights)) if i in proj else 0
    for pos in (1, 2, 3, 4):
        c = [i for i, p in players.items() if p["pos"] == pos and i in proj and p["status"] not in ("u", "n")]
        pool[pos] = sorted(c, key=lambda i: -score(i))[:top]
    moves, stop = [], None
    while len(moves) < max_moves:
        tc = {}
        for x in cur:
            tc[players[x]["team"]] = tc.get(players[x]["team"], 0) + 1
        best = None
        for o in cur:
            po = players[o]
            budget = money + sp[o]
            for i in pool[po["pos"]]:
                if i in cur or players[i]["cost"] > budget + 1e-9:
                    continue
                if players[i]["team"] != po["team"] and tc.get(players[i]["team"], 0) >= 3:
                    continue
                v = weighted_value([x for x in cur if x != o] + [i], players, proj, weights)
                if best is None or v > best[0]:
                    best = (v, o, i)
        if not best:
            stop = "no affordable improvement"
            break
        v, o, i = best
        gain = v - base
        free = len(moves) < ft
        # a free transfer that would otherwise be lost to the 5-transfer cap is (almost) free to use
        need = (0.3 if ft - len(moves) >= 5 else roll_value) if free else hit
        if gain <= need:
            stop = {"next_out": o, "next_in": i, "next_gain": round(gain, 2), "threshold": need,
                    "reason": "next move not worth a free transfer" if free else "next move not worth a -4 hit"}
            break
        money = money + sp[o] - players[i]["cost"]
        cur = [x for x in cur if x != o] + [i]
        sp[i] = players[i]["cost"]
        moves.append({"out": o, "in": i, "gain": round(gain, 2), "type": "free" if free else "hit",
                      "bank_after": round(money, 1)})
        base = v
    hits = sum(1 for m in moves if m["type"] == "hit")
    return {"moves": moves, "squad": cur, "gain": round(base - start, 2), "net": round(base - start - 4 * hits, 2),
            "hits": hits, "ft_used": min(len(moves), ft), "ft_after": None if ft is None else min(5, ft - min(len(moves), ft) + 1),
            "bank_after": round(money, 1), "selling": sp, "stop": stop, "weights": weights}


def budget_xi(players, proj, k, budget, max_club=3):
    """Best XI under a money limit: greedy downgrade from the unconstrained best XI, then a greedy
    upgrade pass that spends what is left. Swaps are scored on XI value including the captain
    (best player counted twice), so a premium captain is not sold just to save money that then
    goes unspent."""
    d = dream_team(players, proj, k)
    if not d:
        return None
    xi = list(d["xi"])
    xp = lambda i: proj[i]["b"][k] if i in proj and len(proj[i]["b"]) > k else 0.0
    cost = lambda ids: sum(players[i]["cost"] for i in ids)
    val = lambda ids: sum(xp(i) for i in ids) + max(xp(i) for i in ids)
    pool = {}
    for pos in (1, 2, 3, 4):
        c = [i for i, p in players.items() if p["pos"] == pos and i in proj and p["status"] not in ("u", "n")]
        pool[pos] = sorted(c, key=lambda i: -xp(i))[:80]

    def swaps(cond):
        tc = {}
        for x in xi:
            tc[players[x]["team"]] = tc.get(players[x]["team"], 0) + 1
        base = val(xi)
        for o in xi:
            po = players[o]
            for i in pool[po["pos"]]:
                p = players[i]
                if i in xi or not cond(po, p):
                    continue
                if p["team"] != po["team"] and tc.get(p["team"], 0) >= max_club:
                    continue
                nxi = [x for x in xi if x != o] + [i]
                yield o, i, val(nxi) - base, po["cost"] - p["cost"]

    guard = 0
    while cost(xi) > budget + 1e-9 and guard < 40:
        guard += 1
        best = None
        for o, i, dv, save in swaps(lambda po, p: p["cost"] < po["cost"]):
            r = -dv / save
            if best is None or r < best[0]:
                best = (r, o, i)
        if not best:
            break
        xi = [x for x in xi if x != best[1]] + [best[2]]
    guard = 0
    while cost(xi) <= budget + 1e-9 and guard < 40:
        guard += 1
        left = budget - cost(xi)
        best = None
        for o, i, dv, save in swaps(lambda po, p: p["cost"] - po["cost"] <= left + 1e-9):
            if dv > 1e-6 and (best is None or dv > best[0]):
                best = (dv, o, i)
        if not best:
            break
        xi = [x for x in xi if x != best[1]] + [best[2]]
    cap = max(xi, key=lambda i: proj[i]["b"][k])
    return {"xi": xi, "captain": cap, "xp": round(sum(proj[i]["b"][k] for i in xi) + proj[cap]["b"][k], 2),
            "cost": round(cost(xi), 1)}


CHIP_NAMES = {"wildcard": "Wildcard", "freehit": "Free Hit", "bboost": "Bench Boost", "3xc": "Triple Captain"}


def wildcard_squad(squad, players, proj, funds, weights):
    """Approximate wildcard: best weighted-horizon XI under budget plus the cheapest valid bench."""
    pseudo = {i: {"b": [sum(w * r["b"][k] for k, w in enumerate(weights))]} for i, r in proj.items()}
    xi = budget_xi(players, pseudo, 0, funds - 16.5)
    if not xi:
        return {"gain": 0.0, "changes": [], "squad": squad}
    have = {1: 0, 2: 0, 3: 0, 4: 0}
    for i in xi["xi"]:
        have[players[i]["pos"]] += 1
    need = {1: 2 - have[1], 2: 5 - have[2], 3: 5 - have[3], 4: 3 - have[4]}
    tc = {}
    for i in xi["xi"]:
        tc[players[i]["team"]] = tc.get(players[i]["team"], 0) + 1
    bench = []
    for pos, n in need.items():
        cands = sorted((i for i, p in players.items() if p["pos"] == pos and i not in xi["xi"] and p["status"] == "a"
                        and p["mins"] > 0), key=lambda i: (players[i]["cost"], -pseudo.get(i, {"b": [0]})["b"][0]))
        for i in cands:
            if n <= 0:
                break
            if tc.get(players[i]["team"], 0) < 3:
                bench.append(i)
                tc[players[i]["team"]] = tc.get(players[i]["team"], 0) + 1
                n -= 1
    new = xi["xi"] + bench
    total_cost = sum(players[i]["cost"] for i in new)
    if len(new) != 15 or total_cost > funds + 1e-9:
        return {"gain": 0.0, "changes": [], "squad": squad}
    gain = weighted_value(new, players, proj, weights) - weighted_value(squad, players, proj, weights)
    return {"gain": round(gain, 2), "changes": sorted(set(new) - set(squad)), "squad": new, "cost": round(total_cost, 1)}


def schedule_chips(chip_rows, gws_in_half, after_wc=None, half_end=None, thresholds=None):
    """Plan the unused chips of the current half: 1 chip per GW, only GWs inside the half.

    A chip is either placed on a projected GW (worth its projected gain) or held (worth its threshold,
    the typical value of a good later use). Chips are forced into the projected window only when the
    GWs left after it cannot hold them all (use-it-or-lose-it). `after_wc[(chip, wc_gw, gw)]` gives
    Bench Boost / Triple Captain values on the wildcard squad when placed after the wildcard.
    Free Hit on GW19 gets a small penalty (it locks FH2 in GW20).
    """
    from itertools import product
    after_wc = after_wc or {}
    thresholds = thresholds or {"3xc": 9.0, "bboost": 10.0, "freehit": 12.0, "wildcard": 15.0}
    avail = [r for r in chip_rows if r.get("available")]
    if not avail or not gws_in_half:
        return []
    slots = list(gws_in_half[:5])
    beyond = max(0, (half_end if half_end is not None else slots[-1]) - slots[-1])
    must = max(0, len(avail) - beyond)
    gains = {}
    for r in avail:
        c = r["chip"]
        smap = {x["gw"]: float(x.get("value") or 0.0) for x in r.get("series", [])}
        for g in slots:
            gains[(c, g)] = smap.get(g, 0.0) - (0.25 if c == "freehit" and g == 19 else 0.0)
    chips = [r["chip"] for r in avail]
    best = None
    for combo in product([None] + slots, repeat=len(chips)):
        placed = [(c, g) for c, g in zip(chips, combo) if g is not None]
        gs = [g for _, g in placed]
        if len(set(gs)) < len(gs) or len(placed) < must:
            continue
        w = dict(placed).get("wildcard")
        score = 0.0
        for c, g in zip(chips, combo):
            if g is None:
                score += thresholds.get(c, 0.0)
            elif w is not None and g > w and (c, w, g) in after_wc:
                score += after_wc[(c, w, g)]
            else:
                score += gains[(c, g)]
        if best is None or score > best[0] + 1e-9:
            best = (score, sorted((g, c) for c, g in placed), w)
    if not best:
        return []
    out = []
    by_chip = {r["chip"]: r for r in avail}
    w = best[2]
    for g, c in best[1]:
        r = by_chip[c]
        smap = {x["gw"]: float(x.get("value") or 0.0) for x in r.get("series", [])}
        on_wc = w is not None and g > w and (c, w, g) in after_wc
        out.append({
            "gw": g, "chip": c, "name": CHIP_NAMES.get(c, c),
            "value": round(after_wc[(c, w, g)] if on_wc else smap.get(g, 0.0), 2),
            "forced": must > 0,
            "note": ("on the wildcard squad" if on_wc else
                     "FH1 on GW19 locks FH2 until GW21" if (c == "freehit" and g == 19) else None),
        })
    return out


def chips_plan(squad, players, proj, gws, history, bank, sell, weights):
    nxt = gws[0]
    half = (1, 19) if nxt <= 19 else (20, 38)
    in_half = [g for g in gws if half[0] <= g <= half[1]]
    used = {}
    for c in (history or {}).get("chips", []):
        if half[0] <= c.get("event", 0) <= half[1]:
            used[c["name"]] = c["event"]
    funds = (bank or 0) + sum(sell.get(i, players[i]["cost"]) for i in squad)
    xpk = lambda k: (lambda i: proj[i]["b"][k] if i in proj else 0.0)

    def bb_tc(ids, k):
        r = best_xi(ids, players, xpk(k))
        if not r:
            return None, None, None
        return (round(proj[r["captain"]]["b"][k], 2), r["captain"],
                round(sum(proj[i]["b"][k] for i in r["bench"] if i in proj), 2))

    per = {"3xc": [], "bboost": [], "freehit": []}
    for k, g in enumerate(gws):
        tc, who, bb = bb_tc(squad, k)
        if tc is None:
            continue
        nxt_set = g > half[1]
        per["3xc"].append({"gw": g, "value": tc, "who": who, **({"next_set": True} if nxt_set else {})})
        per["bboost"].append({"gw": g, "value": bb, **({"next_set": True} if nxt_set else {})})
        r = best_xi(squad, players, xpk(k))
        fh = budget_xi(players, proj, k, funds - 16.5)
        per["freehit"].append({"gw": g, "value": round((fh["xp"] - r["xp"]) if fh else 0, 2), "xi": fh,
                               **({"next_set": True} if nxt_set else {})})

    # Wildcard for every start GW left in the half: gain over the rest of the horizon vs keeping the squad.
    wc_rows, after_wc = [], {}
    for k, g in enumerate(gws):
        if g not in in_half:
            continue
        pk = {i: {**r, "b": r["b"][k:]} for i, r in proj.items()}
        wk = weights[:len(gws) - k]
        wc = wildcard_squad(squad, players, pk, funds, wk)
        wc_rows.append({"gw": g, **wc})
        for j in range(k + 1, len(gws)):
            if gws[j] not in in_half:
                break
            tc, _, bb = bb_tc(wc["squad"], j)
            if tc is not None:
                after_wc[("3xc", g, gws[j])] = tc
                after_wc[("bboost", g, gws[j])] = bb
    wc0 = wc_rows[0] if wc_rows else {"gain": 0.0, "changes": [], "squad": squad}

    thresholds = {"3xc": 9.0, "bboost": 10.0, "freehit": 12.0, "wildcard": 15.0}
    out = []
    gws_left = half[1] - nxt + 1
    for c in ("wildcard", "freehit", "bboost", "3xc"):
        row = {"chip": c, "name": CHIP_NAMES[c], "available": c not in used, "used_gw": used.get(c),
               "expires_gw": half[1], "gws_left_in_half": gws_left, "threshold": thresholds[c]}
        if c == "wildcard":
            row["value_now"] = wc0["gain"]
            # a wildcard can't lose points (you only make the changes you want): clamp at 0
            row["series"] = [{"gw": w["gw"], "value": max(0.0, w["gain"])} for w in wc_rows]
            row["moves"] = len(wc0["changes"])
            row["squad"] = wc0["squad"]
        else:
            s = per[c]
            row["series"] = [{k2: v for k2, v in x.items() if k2 != "xi"} for x in s]
            row["value_now"] = s[0]["value"] if s else None
        # best GW only among GWs before the chip expires (later GWs belong to the next set)
        cand = [x for x in row["series"] if x["gw"] in in_half]
        b = max(cand, key=lambda x: x["value"]) if cand else None
        row["best_gw"] = b["gw"] if b else None
        row["best_value"] = b["value"] if b else None
        out.append(row)

    sched = schedule_chips(out, in_half, after_wc, half_end=half[1], thresholds=thresholds)
    planned = {x["chip"]: x for x in sched}
    for row in out:
        c = row["chip"]
        p = planned.get(c)
        row["planned_gw"] = p["gw"] if p else None
        if not row["available"]:
            row["verdict"] = "used"
        elif p and p["gw"] == nxt:
            row["verdict"] = "use_now" if p["value"] >= thresholds[c] else "use_before_expiry"
        elif p:
            row["verdict"] = "planned"
        else:
            row["verdict"] = "hold"
    return {"half": half, "horizon_last_gw": gws[-1], "chips": out, "schedule": sched,
            "rules": "2026/27: 2 sets of 4 chips (GW1-19 & GW20-38), 1 chip/GW max, unused chips expire, no consecutive Free Hits.",
            "note": "Values are model xP gains within the projected horizon only; doubles/blanks beyond it are not known yet. "
                    "GWs after the half are shown for reference (next set) and never chosen as best GW."}


def scenario(name, xi, players, proj, sims, mine, captain=None, k=0):
    xi = [i for i in xi if i in proj and i in players]
    if not xi:
        return None
    cap = captain if captain in xi else max(xi, key=lambda i: proj[i]["b"][k])
    rest = [i for i in xi if i != cap]
    vice = max(rest, key=lambda i: proj[i]["b"][k]) if rest else None
    xp = sum(proj[i]["b"][k] for i in xi) + proj[cap]["b"][k]
    return {"key": name, "xi": xi, "captain": cap, "vice": vice, "xp": round(xp, 2),
            "cost": round(sum(players[i]["cost"] for i in xi), 1),
            "dist": team_distribution(xi, cap, proj, sims, k),
            "overlap": sorted(set(xi) & set(mine)), "differentials": sorted(set(xi) - set(mine))}
