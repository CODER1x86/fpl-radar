import copy
import csv
import json

import pytest

import wc.core as core
from wc import alerts as AL
from wc import run as R
from wc import validate as V
from tests.fakefpl import Fake, SQ


@pytest.fixture
def env(tmp_path, monkeypatch):
    fake = Fake()
    monkeypatch.setattr(core, "DATA", tmp_path / "data")
    monkeypatch.setattr(core, "FPL", fake.url)
    monkeypatch.setattr(core.time, "sleep", lambda s: None)
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:00:00Z")   # 14:00 Cairo, outside quiet hours
    for k in ("GITHUB_TOKEN", "NTFY_TOPIC", "TELEGRAM_BOT_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    yield fake, tmp_path / "data"
    fake.close()


def status(d):
    return json.loads((d / "state" / "status.json").read_text())


# 1 + 4: retrieval and normalisation
def test_ingest_and_normalise(env):
    fake, d = env
    assert R.main(["auto", "--dry-notify"]) == 0
    st = status(d)
    assert st["health"] == "ok" and st["sources"]["bootstrap"]["last_status"] == 200
    players = json.loads((d / "latest" / "players.json").read_text())
    assert players["411"]["name"] == "Haaland" and players["411"]["cost"] == pytest.approx(15.6, abs=0.3)
    gw = json.loads((d / "latest" / "gw.json").read_text())
    assert gw["next"] == 8 and gw["current"] == 7


# 2: schema and timestamp validation rejects malformed data
def test_schema_rejections():
    from tests.fakefpl import bootstrap, fixtures
    b = bootstrap()
    V.bootstrap(b)
    bad = copy.deepcopy(b); del bad["elements"][0]["now_cost"]
    with pytest.raises(V.SchemaError, match="missing field"):
        V.bootstrap(bad)
    bad = copy.deepcopy(b); bad["elements"] = bad["elements"][:100]
    with pytest.raises(V.SchemaError, match="truncated"):
        V.bootstrap(bad)
    bad = copy.deepcopy(b); bad["events"][3]["deadline_time"] = "soon"
    with pytest.raises(V.SchemaError, match="deadline"):
        V.bootstrap(bad)
    bad = copy.deepcopy(b); bad["elements"][5]["expected_goals"] = "n/a"
    with pytest.raises(V.SchemaError, match="not numeric"):
        V.bootstrap(bad)
    fx = fixtures()
    V.fixtures(fx)
    fx[0]["team_h_difficulty"] = 9
    with pytest.raises(V.SchemaError, match="FDR"):
        V.fixtures(fx)


# 3: storage writes/reads + idempotency (same snapshot twice -> no duplicate history)
def test_idempotent_history(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    fake.mutate(411, now_cost=158)
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:10:00Z")
    R.main(["auto", "--dry-notify"])
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:20:00Z")
    R.main(["auto", "--dry-notify"])           # unchanged snapshot
    rows = list(csv.reader(open(d / "history" / "prices.csv")))
    assert rows[0] == ["ts", "id", "name", "old", "new"]
    assert len(rows) == 2 and rows[1][1] == "411" and rows[1][3] == "15.7" and rows[1][4] == "15.8"
    runs = [json.loads(l) for l in open(d / "state" / "runs.jsonl")]
    assert len(runs) == 3


# 5 + 6: projection engine and dashboard payload
def test_model_and_dashboard(env):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    dash = json.loads((d / "public" / "dashboard.json").read_text())
    pr = dash["projection"]
    assert pr["gws"] == [8, 9, 10, 11, 12]
    assert sorted(pr["squad"]) == sorted(SQ)
    lu = pr["lineups"][0]
    assert len(lu["xi"]) == 11 and len(lu["bench"]) == 4 and lu["captain"] in lu["xi"]
    hal = next(p for p in pr["players"] if p["id"] == 411)
    assert 4 < hal["b"][0] < 15 and hal["u1"] >= hal["b"][0] and 0 <= hal["h1"] <= 1
    szo = next(p for p in pr["players"] if p["id"] == 368)
    assert szo["b"][0] == pytest.approx(0.05, abs=0.01) and szo["ovr"]   # override applied, labelled
    assert dash["status"]["freshness"] == "current"
    assert pr["free_transfers_est"] == 5   # 1 for GW2, +1 per GW, -1 in GW3 and GW5 -> 5 (cap) for GW8
    assert pr["transfers"]["best_per_out"], "transfer search returned nothing"


# 7: alert generation and de-duplication
def test_alerts_and_dedup(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    fake.mutate(411, status="d", chance_of_playing_next_round=75, news="Knock - 75% chance of playing")
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:10:00Z")
    R.main(["auto", "--dry-notify"])
    sent = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    hal = [a for a in sent if a["type"] == "availability" and a["player"] == "Haaland"]
    assert len(hal) == 1 and hal[0]["severity"] == "critical"     # squad player, deadline < 48h
    for f in ("severity", "what", "club", "source", "observed_at", "impact", "action", "deadline", "confidence"):
        assert hal[0].get(f), f
    # same observation again -> no duplicate alert
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:20:00Z")
    R.main(["auto", "--dry-notify"])
    sent2 = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    assert len([a for a in sent2 if a["type"] == "availability" and a["player"] == "Haaland"]) == 1


def test_quiet_hours_hold_noncritical():
    cfg = core.load_config()
    now = core.parse_iso("2026-10-23T01:00:00Z")   # 04:00 Cairo
    a = [AL._alert("x|1", "info", "price", "t", "w"), AL._alert("x|2", "critical", "availability", "t", "w")]
    send, held, st = AL.dedup_and_schedule(a, {}, now, cfg)
    assert [x["key"] for x in send] == ["x|2"] and [x["key"] for x in held] == ["x|1"]
    later = core.parse_iso("2026-10-23T07:00:00Z")  # 10:00 Cairo -> digest released
    send2, held2, st = AL.dedup_and_schedule([], st, later, cfg)
    assert [x["key"] for x in send2] == ["x|1"] and not st["held"]


# 9: failure handling — source down keeps last-known-good, marks stale, counts failures, recovers
def test_failure_and_recovery(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    before = (d / "public" / "dashboard.json").read_text()
    fake.fail.add("/bootstrap-static/")
    for k, t in enumerate(["13:00", "13:10", "13:20"]):
        monkeypatch.setenv("WC_NOW", f"2026-10-22T{t}:00Z")
        rc = R.main(["auto", "--dry-notify"])
    st = status(d)
    assert st["consecutive_failures"] == 3 and st["health"] == "failing" and rc == 2
    assert st["freshness"] == "stale"
    assert "HTTP 503" in st["sources"]["bootstrap"]["last_error"]
    dash = json.loads((d / "public" / "dashboard.json").read_text())
    assert dash["projection"]["players"], "last-known-good projection must survive the outage"
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    assert any(a["type"] == "health" and "failing" in a["title"] for a in al)
    fake.fail.clear()
    fake.html.add("/bootstrap-static/")   # FPL "game is updating" page must be rejected, not parsed
    monkeypatch.setenv("WC_NOW", "2026-10-22T13:30:00Z")
    R.main(["auto", "--dry-notify"])
    assert "non-JSON" in status(d)["sources"]["bootstrap"]["last_error"]
    fake.html.clear()
    monkeypatch.setenv("WC_NOW", "2026-10-22T13:40:00Z")
    assert R.main(["auto", "--dry-notify"]) == 0
    st = status(d)
    assert st["consecutive_failures"] == 0 and st["freshness"] == "current"
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    assert any(a["title"] == "Pipeline recovered" for a in al)


def test_schema_change_does_not_corrupt(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    good = (d / "latest" / "players.json").read_text()
    for e in fake.boot["elements"]:
        e.pop("expected_goals")
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:10:00Z")
    R.main(["auto", "--dry-notify"])
    st = status(d)
    assert "schema" in st["sources"]["bootstrap"]["last_error"]
    assert (d / "latest" / "players.json").read_text() == good   # model inputs untouched


def test_conditional_request_304(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:10:00Z")
    R.main(["auto", "--dry-notify"])
    assert status(d)["sources"]["bootstrap"]["not_modified"] is True


# validation mode: forecast vs actual + consistency
def test_validate_mode(env, monkeypatch):
    fake, d = env
    R.main(["validate", "--dry-notify"])
    st = status(d)
    assert st["last_validate_ok"] and all(c["ok"] for c in st["consistency"]), st["consistency"]


# 10: notification formatting (delivery itself is exercised in CI with real channels)
def test_notification_dry_run(env, monkeypatch):
    monkeypatch.setenv("GITHUB_TOKEN", "x"); monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    from wc import notify as NT
    recs = NT.send([AL._alert("k", "high", "t", "Title", "What")], dry=True)
    assert recs == [{"channel": "github_issue", "ok": True, "dry_run": True}]
    assert "Recommended action" in NT.fmt(AL._alert("k", "high", "t", "Title", "What"))


def test_export(env):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    from wc.export import export
    out = export(d.parent / "export")
    assert out["rows"]["runs"] == 1


# ---- deadline-aware timing (real 2026 deadlines; Europe DST ends 25 Oct, Egypt DST ends night of 29/30 Oct)
def _plan(gw, dl, now="2026-10-20T00:00:00Z", tz=None):
    cfg = core.load_config()
    if tz:
        cfg["manager"]["timezone"] = tz
    return {r["label"]: r for r in AL.deadline_plan(gw, dl, core.parse_iso(now), cfg)}


def test_plan_gw8_before_dst_change():
    p = _plan(8, "2026-10-23T17:30:00Z")
    assert p["T-24h"]["at"] == "2026-10-22T17:30:00Z" and "20:30 EEST" in p["T-24h"]["local"]
    assert p["final"]["at"] == "2026-10-23T16:15:00Z" and "19:15 EEST" in p["final"]["local"]
    assert not any(r["moved"] for r in p.values())
    assert "20:30 EEST" in AL.when_text("2026-10-23T17:30:00Z", core.load_config())
    assert "18:30 BST UK" in AL.when_text("2026-10-23T17:30:00Z", core.load_config())


def test_plan_gw9_after_both_dst_changes_and_quiet_shift():
    p = _plan(9, "2026-10-31T11:00:00Z")
    # deadline is 13:00 Cairo (EET, UTC+2) and 11:00 UK (GMT)
    assert "13:00 EET" in AL.when_text("2026-10-31T11:00:00Z", core.load_config())
    assert "11:00 GMT UK" in AL.when_text("2026-10-31T11:00:00Z", core.load_config())
    # T-6h = 07:00 Cairo falls in quiet hours (01-08) -> moved to 00:30 Cairo = 22:30Z the evening before
    assert p["T-6h"]["moved"] and p["T-6h"]["at"] == "2026-10-30T22:30:00Z"
    assert p["T-2h"]["at"] == "2026-10-31T09:00:00Z" and "11:00 EET" in p["T-2h"]["local"]
    assert p["final"]["at"] == "2026-10-31T09:45:00Z"


def test_plan_is_location_independent():
    a = _plan(9, "2026-10-31T11:00:00Z", tz="Africa/Cairo")
    b = _plan(9, "2026-10-31T11:00:00Z", tz="Asia/Dubai")
    assert a["final"]["at"] == b["final"]["at"] == "2026-10-31T09:45:00Z"   # instants never depend on location
    assert "13:45" in b["final"]["local"]                                   # only the displayed clock differs


def test_deadline_reminder_and_quiet_override(env, monkeypatch):
    fake, d = env
    monkeypatch.setenv("WC_NOW", "2026-10-23T14:00:00Z")    # 17:00 Cairo, 3.5h before GW8 deadline -> T-6h due
    R.main(["auto", "--dry-notify"])
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    dl = [a for a in al if a["type"] == "deadline"]
    assert len(dl) == 1 and dl[0]["key"].endswith("|T-6h") and "20:30 EEST" in dl[0]["title"]
    monkeypatch.setenv("WC_NOW", "2026-10-23T16:20:00Z")    # final check window; squad has flagged players
    R.main(["auto", "--dry-notify"])
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    fin = [a for a in al if a["key"].endswith("|final")]
    assert len(fin) == 1 and fin[0]["severity"] == "critical" and "Flagged" in fin[0]["what"]
    st = status(d)
    assert st["deadline_plan"] and st["next_deadline_text"].startswith("Fri 23 Oct 20:30 EEST")
    # quiet hours ignored within 12h of a deadline
    cfg = core.load_config()
    s, h, _ = AL.dedup_and_schedule([AL._alert("q|1", "info", "price", "t", "w")], {},
                                    core.parse_iso("2026-10-30T23:30:00Z"), cfg, "2026-10-31T11:00:00Z")
    assert [x["key"] for x in s] == ["q|1"] and not h


def test_deadline_moved_alert(env, monkeypatch):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    fake.boot["events"][8]["deadline_time"] = "2026-11-01T13:30:00Z"   # GW9 rescheduled
    monkeypatch.setenv("WC_NOW", "2026-10-22T12:10:00Z")
    R.main(["auto", "--dry-notify"])
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    mv = [a for a in al if a["key"].startswith("deadline-moved|9|")]
    assert len(mv) == 1 and "15:30 EET" in mv[0]["title"]


def test_best_xi_distribution_and_elite(env):
    fake, d = env
    R.main(["auto", "--dry-notify"])
    pr = json.loads((d / "public" / "dashboard.json").read_text())["projection"]
    dr = pr["dream"]
    assert len(dr["xi"]) == 11 and dr["captain"] in dr["xi"] and dr["xp"] > pr["lineups"][0]["xp"]
    from collections import Counter
    teams = Counter(p["t"] for p in pr["players"] if p["id"] in dr["xi"])
    assert max(teams.values()) <= 3
    dist = pr["lineups"][0]["dist"]
    assert dist["p10"] <= dist["p50"] <= dist["p90"] and 0 <= dist["prob"]["60"] <= dist["prob"]["40"] <= 1
    el = pr["elite"]
    assert el["sample"] == 12 and el["players"][0]["id"] == 411 and el["players"][0]["eo"] == 200.0
    assert len(el["template"]["xi"]) == 11


def test_news_triggers_plan_update_alert(env, monkeypatch):
    fake, d = env
    monkeypatch.setenv("WC_NOW", "2026-10-23T09:00:00Z")      # 12:00 Cairo, 8.5 h before the GW8 deadline
    R.main(["auto", "--dry-notify"])
    fake.mutate(411, status="i", chance_of_playing_next_round=0, news="Hamstring injury - Unknown return date")
    monkeypatch.setenv("WC_NOW", "2026-10-23T09:10:00Z")
    R.main(["auto", "--dry-notify"])
    al = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    inj = [a for a in al if a["type"] == "availability" and a["player"] == "Haaland"]
    plan = [a for a in al if a["type"] == "plan"]
    assert inj and inj[0]["severity"] == "critical"
    assert plan and "Captain" in plan[0]["what"] and "Haaland, " not in plan[0]["what"].split("XI")[1].split("Bench")[0]


# cadence: quiet between gameweeks, focus window in the last 36 h
def test_cadence_phases():
    from wc import cadence as CD
    cfg = core.load_config()
    gw = {"current": 7, "current_finished": True, "next": 8, "next_deadline": "2026-10-23T17:30:00Z"}
    q = CD.phase(gw, core.parse_iso("2026-10-20T12:00:00Z"), cfg)
    assert q["phase"] == "quiet" and q["interval_minutes"] == 60 and q["focus_from"] == "2026-10-22T05:30:00Z"
    edge = CD.phase(gw, core.parse_iso("2026-10-22T05:00:00Z"), cfg)
    assert edge["phase"] == "quiet" and edge["next_due"] == "2026-10-22T05:30:00Z"   # never skips the window start
    f = CD.phase(gw, core.parse_iso("2026-10-22T06:00:00Z"), cfg)
    assert f["phase"] == "focus" and f["interval_minutes"] == 10
    assert CD.phase(gw, core.parse_iso("2026-10-23T16:00:00Z"), cfg)["interval_minutes"] == 5
    live = CD.phase({**gw, "current": 8, "current_finished": False, "next": 9,
                     "next_deadline": "2026-10-31T11:00:00Z"}, core.parse_iso("2026-10-24T15:00:00Z"), cfg)
    assert live["phase"] == "live" and live["interval_minutes"] == 120


def test_quiet_phase_only_confirmed_absences(env, monkeypatch):
    fake, d = env
    monkeypatch.setenv("WC_NOW", "2026-10-20T12:00:00Z")          # 77.5 h before the GW8 deadline -> quiet
    R.main(["auto", "--dry-notify"])
    st = status(d)
    assert st["cadence"]["phase"] == "quiet"
    sched = json.loads((d / "public" / "schedule.json").read_text())
    assert sched["next_due"] == "2026-10-20T13:00:00Z"
    model_ts = st["last_model_ok"]
    # price move + doubtful flag: recorded, but no alert and no new plan between gameweeks
    fake.mutate(1, now_cost=fake.boot["elements"][0]["now_cost"] + 1)
    fake.mutate(427, status="d", chance_of_playing_next_round=75, news="Knock - 75% chance of playing")
    monkeypatch.setenv("WC_NOW", "2026-10-20T13:00:00Z")
    R.main(["auto", "--dry-notify"])
    assert status(d)["last_model_ok"] == model_ts
    sent = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")] if (d / "state" / "alerts.jsonl").exists() else []
    assert not [a for a in sent if a["type"] in ("price", "availability", "plan", "model")]
    # confirmed injury in the squad: immediate alert with the best replacement, plan recomputed
    fake.mutate(411, status="i", chance_of_playing_next_round=0, transfers_out_event=90000,
                news="Hamstring injury - Unknown return date")
    monkeypatch.setenv("WC_NOW", "2026-10-20T14:00:00Z")
    R.main(["auto", "--dry-notify"])
    sent = [json.loads(l) for l in open(d / "state" / "alerts.jsonl")]
    inj = [a for a in sent if a["type"] == "availability"]
    assert len(inj) == 1 and inj[0]["player"] == "Haaland" and "Best replacement" in inj[0]["what"]
    assert "-90,000" in inj[0]["what"] and inj[0]["replacement"]
    assert status(d)["last_model_ok"] != model_ts


def test_quiet_phase_refreshes_stale_or_rolled_model(env, monkeypatch):
    fake, d = env
    monkeypatch.setenv("WC_NOW", "2026-10-20T12:00:00Z")          # quiet phase before GW8
    R.main(["auto", "--dry-notify"])
    model_ts = status(d)["last_model_ok"]
    # unchanged inputs 13 h later: no recompute
    monkeypatch.setenv("WC_NOW", "2026-10-21T01:00:00Z")
    R.main(["auto", "--dry-notify"])
    assert status(d)["last_model_ok"] == model_ts
    # inputs changed and model older than quiet_model_max_age_minutes: recompute
    fake.mutate(1, now_cost=fake.boot["elements"][0]["now_cost"] + 1)
    monkeypatch.setenv("WC_NOW", "2026-10-21T02:00:00Z")
    R.main(["auto", "--dry-notify"])
    assert status(d)["last_model_ok"] != model_ts
    # plan still for a past gameweek: recompute even with unchanged inputs
    dec = json.loads((d / "latest" / "decision.json").read_text())
    dec["gw"] = 7
    (d / "latest" / "decision.json").write_text(json.dumps(dec))
    ts2 = status(d)["last_model_ok"]
    monkeypatch.setenv("WC_NOW", "2026-10-21T03:00:00Z")
    R.main(["auto", "--dry-notify"])
    assert status(d)["last_model_ok"] != ts2


# Free Hit: the squad for the next GW is the one from before the Free Hit, not the Free Hit team
def test_free_hit_squad_reverts_to_previous_gameweek(env, monkeypatch):
    import tests.fakefpl as F
    fake, d = env
    fh = [1, 497, 4, 175, 204, 304, 423, 427, 124, 368, 426, 571, 411, 346, 165][:]
    fh[0] = next(e["id"] for e in fake.boot["elements"] if e["element_type"] == 1 and e["id"] not in F.SQ)
    monkeypatch.setattr(F, "FH_SQ", fh)
    assert R.main(["auto", "--dry-notify"]) == 0
    pj = json.loads((d / "public" / "dashboard.json").read_text())["projection"]
    assert sorted(pj["squad"]) == sorted(F.SQ)
    assert "Free Hit" in pj["squad_source"] and "GW6" in pj["squad_source"]
    assert pj["bank"] == 0.4
