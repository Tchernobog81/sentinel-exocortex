#!/usr/bin/env python3
"""Purge le bruit déjà ingéré (sport, petites annonces, copypastas CJK sportifs...) :
marque `verified=false` (le flux du dashboard n'affiche que verified != false) les événements
existant dont label/description matchent la blacklist dure `is_noise` du sentinel.

Sources parcourues : loom.db via GET /api/events (serveur Node 127.0.0.1:8787) + loom_data.json
local. Les mises à jour sont postées à POST /api/events (upsert par id) et écrites en local
(lock fcntl, atomique). Rejouable, idempotent.
"""
import fcntl
import json
import re
import sys
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "loom_data.json"
EVENTS_URL = "http://127.0.0.1:8787/api/events"

sys.path.insert(0, str(ROOT / "sentinel"))
from sentinel import is_noise  # blacklist dure centralisée


def main():
    purged = []
    # 1) loom.db
    try:
        r = requests.get(EVENTS_URL, timeout=30)
        r.raise_for_status()
        db = r.json()
        events = db.get("events", db) if isinstance(db, dict) else db
        for e in events:
            if e.get("verified") is False or e.get("merged_into"):
                continue
            if is_noise((e.get("label") or "") + " " + (e.get("description") or "")):
                e["verified"] = False
                purged.append(e)
    except Exception as ex:
        print(f"[PURGE] loom.db indisponible ({ex}) -> local seul")
    # 2) POST upsert vers loom.db
    if purged:
        try:
            r = requests.post(EVENTS_URL, json=purged, timeout=60)
            r.raise_for_status()
            print(f"[PURGE] API: {r.json()}")
        except Exception as ex:
            print(f"[PURGE] POST /api/events en échec ({ex})")
    # 3) loom_data.json local
    lock = open(str(DATA) + ".lock", "a+")
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        data = json.loads(DATA.read_text(encoding="utf-8"))
        n = 0
        for e in data:
            if e.get("verified") is False or e.get("merged_into"):
                continue
            if is_noise((e.get("label") or "") + " " + (e.get("description") or "")):
                e["verified"] = False
                n += 1
        if n:
            tmp = DATA.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(DATA)
        print(f"[PURGE] {len(purged)} événement(s) marqués verified=false côté loom.db, {n} côté loom_data.json")
        for e in purged[:20]:
            print("  -", (e.get("timestamp") or "")[:10], "|", (e.get("label") or "")[:80])
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()


if __name__ == "__main__":
    main()
