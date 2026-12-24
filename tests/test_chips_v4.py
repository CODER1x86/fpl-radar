"""Chip planner regressions (Dec 2026): best GW past expiry, wildcard carry, unspent wildcard budget."""
from wc import model as M


def _world():
    """15-man squad + a market. Club ids 1..20, prices and flat xP per GW over 5 GWs (17..21)."""
    players, proj, pid = {}, {}, [0]

    def add(pos, team, cost, b, status="a"):
        pid[0] += 1
        i = pid[0]
        players[i] = {"id": i, "name": f"P{i}", "team": team, "pos": pos, "cost": cost, "status": status,
                      "mins": 900, "own": 5.0}
        proj[i] = {"b": list(b)}
        return i

    sq = [add(1, 1, 4.5, [3] * 5), add(1, 2, 4.0, [1] * 5)]
    sq += [add(2, 3 + k, 4.5, [3] * 5) for k in range(5)]
    sq += [add(3, 8 + k, 6.0, [4] * 5) for k in range(5)]
    sq += [add(4, 13 + k, 7.0, [4] * 5) for k in range(2)]
    star = add(4, 15, 15.0, [9] * 5)             # premium captain already owned
    sq.append(star)
    for k in range(6):                            # cheap market fodder and some upgrades
        add(1, 16, 4.0, [2] * 5); add(2, 17, 4.0, [2] * 5); add(3, 18, 4.5, [2] * 5); add(4, 19, 4.5, [2] * 5)
    add(3, 20, 8.0, [7, 7, 7, 7, 7])
    return players, proj, sq, star


def test_budget_xi_keeps_premium_captain_and_spends_budget():
    players, proj, sq, star = _world()
    budget = sum(players[i]["cost"] for i in sq) - 16.5
    r = M.budget_xi(players, proj, 0, budget)
    cost = sum(players[i]["cost"] for i in r["xi"])
    assert star in r["xi"]
    assert budget - cost < 4.0, "upgrade pass spends the money that downgrades freed"


def test_best_gw_never_after_the_chip_expires():
    players, proj, sq, star = _world()
    proj[star]["b"] = [9, 9, 9, 20, 20]           # GW20/21 look huge but belong to the next set
    sell = {i: players[i]["cost"] for i in sq}
    c = M.chips_plan(sq, players, proj, [17, 18, 19, 20, 21], {"chips": []}, 0.5, sell, [1, .9, .8, .7, .6])
    for row in c["chips"]:
        if row["best_gw"] is not None:
            assert row["best_gw"] <= 19, row
        assert all(x["gw"] <= 19 or x.get("next_set") for x in row["series"])
    assert {s["gw"] for s in c["schedule"]} <= {17, 18, 19}
    assert len({s["gw"] for s in c["schedule"]}) == len(c["schedule"])


def test_wildcard_series_is_per_start_gw_and_verdicts_match_schedule():
    players, proj, sq, star = _world()
    sell = {i: players[i]["cost"] for i in sq}
    c = M.chips_plan(sq, players, proj, [17, 18, 19, 20, 21], {"chips": [{"name": "freehit", "event": 16}]},
                     0.5, sell, [1, .9, .8, .7, .6])
    wc = next(r for r in c["chips"] if r["chip"] == "wildcard")
    assert [x["gw"] for x in wc["series"]] == [17, 18, 19]
    planned = {s["chip"]: s["gw"] for s in c["schedule"]}
    for row in c["chips"]:
        if not row["available"]:
            assert row["verdict"] == "used"
        elif planned.get(row["chip"]) == 17:
            assert row["verdict"] in ("use_now", "use_before_expiry")
        elif row["chip"] in planned:
            assert row["verdict"] == "planned" and row["planned_gw"] == planned[row["chip"]]


def test_schedule_prefers_bench_boost_after_wildcard_when_wc_squad_is_better():
    rows = [
        {"chip": "wildcard", "available": True, "series": [{"gw": 17, "value": 2.0}, {"gw": 18, "value": 2.0}]},
        {"chip": "bboost", "available": True, "series": [{"gw": 17, "value": 4.0}, {"gw": 18, "value": 4.0}]},
    ]
    s = M.schedule_chips(rows, [17, 18])
    assert len(s) == 2
    s2 = M.schedule_chips(rows, [17, 18], after_wc={("bboost", 17, 18): 9.0})
    assert [(x["gw"], x["chip"]) for x in s2] == [(17, "wildcard"), (18, "bboost")]
    assert s2[1]["value"] == 9.0 and s2[1]["note"] == "on the wildcard squad"


def test_chips_are_held_when_plenty_of_gameweeks_remain():
    rows = [{"chip": "bboost", "available": True, "series": [{"gw": g, "value": 6.0} for g in range(8, 13)]},
            {"chip": "3xc", "available": True, "series": [{"gw": g, "value": 11.0 if g == 10 else 6.0} for g in range(8, 13)]}]
    s = M.schedule_chips(rows, [8, 9, 10, 11, 12], half_end=19)
    assert [(x["gw"], x["chip"]) for x in s] == [(10, "3xc")]   # only the one above its threshold
    s = M.schedule_chips(rows, [17, 18, 19], half_end=19)
    assert len(s) == 2 and all(x["forced"] for x in s)           # end of half: use them or lose them
