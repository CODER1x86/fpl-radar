"""v4.1: match-correlated Monte-Carlo and set-piece extraction."""
import math

import numpy as np

from wc import model as M
from wc import normalize as N


def _q(**kw):
    q = dict(pr=1.0, f=1, mps=90, eg=0.05, ea=0.05, lam=1.1, pdc=0.3, bon=0.3, sav=0, pos=2, fdr=3,
             opp=7, ha=True, tm=3, ko="2026-12-26T15:00:00Z")
    q.update(kw)
    return q


def test_pois_ppf_matches_poisson_moments():
    u = np.random.default_rng(1).random(200_000)
    for lam in (0.2, 1.3, 2.7):
        x = M.pois_ppf(u, lam)
        assert abs(x.mean() - lam) < 0.02
        assert abs(x.var() - lam) < 0.05
    assert M.pois_ppf(u[:10], 0).sum() == 0


def test_norm_cdf_accuracy():
    assert abs(float(M.norm_cdf(0.0)) - 0.5) < 1e-7
    assert abs(float(M.norm_cdf(1.96)) - 0.9750021) < 1e-6
    assert abs(float(M.norm_cdf(-1.0)) - 0.1586553) < 1e-6


def test_teammates_share_clean_sheets_and_means_are_unchanged():
    ns = 60_000
    rng = np.random.default_rng(3)
    match = M.MatchState(ns, np.random.default_rng(4))
    a = M.simulate([[_q()]], ns, rng, match)[:, 0]
    b = M.simulate([[_q()]], ns, rng, match)[:, 0]
    c = M.simulate([[_q()]], ns, rng, None)[:, 0]
    assert np.corrcoef(a, b)[0, 1] > 0.4          # same back line, same match
    assert abs(np.corrcoef(a, c)[0, 1]) < 0.03     # independent draw
    assert abs(a.mean() - c.mean()) < 0.06         # marginals preserved


def test_opponents_are_linked():
    ns = 60_000
    rng = np.random.default_rng(5)
    match = M.MatchState(ns, np.random.default_rng(6))
    fwd_a = M.simulate([[_q(pos=4, eg=0.7, ea=0.2, tm=3, opp=7)]], ns, rng, match)[:, 0]
    def_b = M.simulate([[_q(pos=2, tm=7, opp=3)]], ns, rng, match)[:, 0]
    assert np.corrcoef(fwd_a, def_b)[0, 1] < -0.05  # team 3 scoring costs team 7 its clean sheet


def test_team_distribution_note_reflects_correlation():
    sims = {1: np.ones(100) * 5, 2: np.ones(100) * 3}
    d = M.team_distribution([1, 2], 1, {}, sims)
    assert "correlated" in d["note"]
    assert math.isclose(d["mean"], 13.0)


def test_normalize_extracts_set_piece_orders():
    boot = {"elements": [{
        "id": 9, "web_name": "Rice", "team": 1, "element_type": 3, "now_cost": 74, "status": "a",
        "chance_of_playing_next_round": None, "news": "", "news_added": None, "selected_by_percent": "11.5",
        "total_points": 60, "minutes": 1300, "starts": 15, "expected_goals": "2.1", "expected_assists": "3.4",
        "expected_goals_conceded": "12.0", "defensive_contribution": 40, "bonus": 6, "saves": 0, "clean_sheets": 6,
        "transfers_in_event": 10, "transfers_out_event": 20, "cost_change_event": 0,
        "penalties_order": None, "corners_and_indirect_freekicks_order": 1, "direct_freekicks_order": 2}]}
    r = N.players(boot)[9]
    assert r["cor"] == 1 and r["fk"] == 2 and r["pen"] is None
