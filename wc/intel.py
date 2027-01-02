"""Lightweight, fail-open public FPL intelligence collector (RSS/Atom feeds only).

Gathers recent Premier League headlines for:
- Injuries & suspensions
- Press conferences & manager quotes
- Team news / early lineup leaks
- European / domestic cup / international-break fatigue
- Expert picks & captaincy consensus

Strictly read-only public feeds. Never invents news or quotes; every item keeps source, URL, and published date.
"""
from __future__ import annotations

import re
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

FEEDS = [
    ("BBC Sport", "https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml", "high"),
    ("The Guardian", "https://www.theguardian.com/football/premierleague/rss", "high"),
    ("Fantasy Football Scout", "https://www.fantasyfootballscout.co.uk/feed/", "medium"),
]

TAG_RULES = [
    ("injury", re.compile(r"\b(injur|hamstring|knee|ankle|calf|strain|ruled out|sidelined|surgery|fit(?:ness)?|doubt|knock|suspend|ban|red card)\w*", re.I)),
    ("press_conf", re.compile(r"\b(press conference|manager says|arteta|guardiola|slot|maresca|amorim|howe|emery|postecoglou|team news|update on)\b", re.I)),
    ("lineup_leak", re.compile(r"\b(leak|predicted xi|expected xi|early team|starts?|benched|rotated|rotation|rested)\b", re.I)),
    ("europe_cup", re.compile(r"\b(champions league|europa|conference league|carabao|efl cup|fa cup|midweek|fixture congestion)\b", re.I)),
    ("international", re.compile(r"\b(international break|world cup|afcon|nations league|qualif|travel|duty|called up)\b", re.I)),
    ("expert_pick", re.compile(r"\b(captain|differential|wildcard|free hit|bench boost|triple captain|best picks|scout picks|festive)\b", re.I)),
]


def _classify(text: str) -> list[str]:
    tags = [name for name, rx in TAG_RULES if rx.search(text)]
    return tags or ["general"]


def parse_feed(xml_bytes: bytes, source: str, trust: str, limit: int = 12) -> list[dict]:
    items: list[dict] = []
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return items
    for node in root.findall(".//item")[:limit]:
        title = (node.findtext("title") or "").strip()
        link = (node.findtext("link") or "").strip()
        pub = (node.findtext("pubDate") or "").strip()
        desc = re.sub(r"<[^>]+>", " ", node.findtext("description") or "").strip()
        desc = re.sub(r"\s+", " ", desc)[:220]
        if not title:
            continue
        items.append({
            "source": source,
            "trust": trust,
            "title": title,
            "url": link if re.match(r"https?://", link, re.I) else "",  # never a javascript:/data: link
            "published": pub,
            "summary": desc,
            "tags": _classify(f"{title} {desc}"),
        })
    return items


def collect(timeout: int = 10, feeds=FEEDS) -> dict:
    """Fetch public RSS feeds fail-open and return compact intel payload."""
    all_items: list[dict] = []
    sources_ok: list[str] = []
    sources_err: list[dict] = []
    for name, url, trust in feeds:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "FPL-Radar/2.0 (+https://github.com/CODER1x86/fpl-radar)"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read(512_000)
            parsed = parse_feed(raw, name, trust)
            if parsed:
                all_items.extend(parsed)
                sources_ok.append(name)
        except Exception as exc:
            sources_err.append({"source": name, "error": str(exc)[:120]})
    return {
        "ts": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "sources_ok": sources_ok,
        "sources_err": sources_err,
        "items": all_items[:40],
    }
