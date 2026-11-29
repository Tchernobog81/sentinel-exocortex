#!/usr/bin/env python3
"""Arbitre formel FROID (doctrine IASN) — contrat déterministe de The Loom.

Audite `data/loom.db` ET `v2/web/dist/loom_data.json` et prouve 8 invariants
obligatoires (INV-1 .. INV-8). Aucune dépendance LLM, aucun token : exécution
déterministe, code de sortie non nul au moindre écart.

Usage :  python3 sentinel/formal_contract.py [--json]
Sortie : lignes `INV-x PROUVÉ|ÉCHEC ...` puis `N/8 INVARIANTS PROUVÉS (EXIT 0|1)`.

Le contrat de référence Lean 4 est `specs/loom_invariants.lean` ; si le binaire
`lean` est présent, le module est compilé en plus (vérification statique).
"""
import json
import math
import os
import re
import sqlite3
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, "data", "loom.db")
DIST_JSON = os.path.join(ROOT, "v2", "web", "dist", "loom_data.json")
LEAN_SPEC = os.path.join(ROOT, "specs", "loom_invariants.lean")

# 13 brins canoniques validés (v3.1.0 : fin des doublons de légende).
CANONICAL_STRANDS = {
    "⚪ SINGULARITÉ", "🔵 COGNITION", "🟡 HARDWARE", "🔴 RÉSEAU", "🏛️ POLITIQUE",
    "☢️ ENTROPIE", "🟣 ESPACE", "🟢 BIOTECH", "🤖 ROBOTIQUE", "⏰ HORLOGE",
    "✨ NOOSPHÈRE", "🌡️ CLIMAT", "🔮 IMAGINAIRE",
}
FICTION_RE = re.compile(r"imaginaire|fiction", re.I)
IMPORT_DATE = "2026-11-13"  # date d'import seed : jamais une date canonique FICTION


def now_year() -> float:
    import datetime
    d = datetime.datetime.now(datetime.timezone.utc)
    y = d.year
    return y + (d.timetuple().tm_yday - 1 + (d.hour * 3600 + d.minute * 60 + d.second) / 86400) / (
        366 if (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)) else 365)


def load_json_events():
    if not os.path.exists(DIST_JSON):
        return None
    with open(DIST_JSON, encoding="utf-8") as f:
        data = json.load(f)
    return data if isinstance(data, list) else data.get("events", [])


def check_inv1(db, events):
    """INV-1 : chronologie stricte + canonical_year vs ingested_at (FICTION)."""
    problems = []
    if events is None:
        problems.append("dist/loom_data.json absent")
    else:
        # aucune œuvre FICTION datée sur la date d'import 2026-11-13
        n_import = sum(1 for e in events
                       if FICTION_RE.search(e.get("category") or "")
                       and str(e.get("date") or "").startswith(IMPORT_DATE))
        if n_import:
            problems.append(f"{n_import} événement(s) FICTION datés {IMPORT_DATE} (import)")
        # chaque série strictement triée par x_year croissant (non décroissante)
        by_cat = {}
        for e in events:
            by_cat.setdefault(e.get("category"), []).append(e.get("x_year"))
        for cat, xs in by_cat.items():
            xs2 = [x for x in xs if isinstance(x, (int, float))]
            if any(b < a - 1e-9 for a, b in zip(xs2, xs2[1:])):
                problems.append(f"série non triée: {cat}")
    # DB : aucun événement FICTION dont l'année canonique tombe sur l'année d'import
    rows = db.execute(
        "SELECT COUNT(*) FROM events WHERE (category LIKE '%IMAGINAIRE%' OR category LIKE '%FICTION%') "
        "AND year IS NOT NULL AND year >= 2026.5 AND year < 2027.0 "
        "AND date LIKE '" + IMPORT_DATE + "%'").fetchone()[0]
    if rows:
        problems.append(f"{rows} FICTION en DB avec year 2026 + date import {IMPORT_DATE}")
    return problems


def check_inv2(db, events):
    """INV-2 : zéro valeur manquante (x_year nul/NaN, titre vide, catégorie absente)."""
    problems = []
    if events is not None:
        bad = [e for e in events if not isinstance(e.get("x_year"), (int, float))
               or not math.isfinite(e["x_year"])
               or not (e.get("title") or e.get("label"))
               or not (e.get("category") or e.get("strand"))]
        if bad:
            problems.append(f"{len(bad)} événement(s) JSON avec x_year/titre/catégorie manquant")
    rows = db.execute(
        "SELECT COUNT(*) FROM events WHERE year IS NULL OR title IS NULL OR title = '' "
        "OR category IS NULL OR category = ''").fetchone()[0]
    if rows:
        problems.append(f"{rows} événement(s) DB avec year/titre/catégorie manquant")
    return problems


def check_inv3(db, events):
    """INV-3 : 100 % des événements appartiennent aux brins canoniques."""
    problems = []
    rows = db.execute("SELECT DISTINCT category FROM events").fetchall()
    bad_db = [r[0] for r in rows if r[0] not in CANONICAL_STRANDS]
    if bad_db:
        problems.append(f"brins parasites en DB: {bad_db}")
    if events is not None:
        bad_js = sorted({e.get("category") for e in events if e.get("category") not in CANONICAL_STRANDS})
        if bad_js:
            problems.append(f"brins parasites en JSON: {bad_js}")
    return problems


def _parse_list(v):
    if isinstance(v, list):
        return v
    if v is None:
        return []
    try:
        p = json.loads(v)
        return p if isinstance(p, list) else []
    except Exception:
        return []


def check_inv4(db, events):
    """INV-4 : symétrie bidirectionnelle Fiction <-> Avéré, zéro orphelin."""
    problems = []
    if events is None:
        problems.append("dist/loom_data.json absent")
        return problems, 0, 0.0
    ids = {e.get("id") for e in events}
    by_title = {}
    for e in events:
        t = e.get("title") or e.get("label")
        if t and t not in by_title:
            by_title[t] = e
    fic_titles = {e.get("title") or e.get("label") for e in events if FICTION_RE.search(e.get("category") or "")}
    orphan = 0
    ponts = 0
    sym = 0
    for e in events:
        rl = e.get("realLabel")
        if rl:
            ponts += 1
            t = by_title.get(rl)
            if t and abs((t.get("year") or 0) - (e.get("realYear") if e.get("realYear") is not None else (t.get("year") or 0))) <= 2:
                if (e.get("title") or e.get("label")) in (t.get("predictedBy") or []):
                    sym += 1
                else:
                    orphan += 1
            else:
                orphan += 1
        for l in (e.get("predictedBy") or []):
            if l not in fic_titles:
                orphan += 1
        for rid in (e.get("related_ids") or []):
            if rid not in ids:
                orphan += 1
    if orphan:
        problems.append(f"{orphan} lien(s) orphelin/asymétrique")
    sym_pct = round(100.0 * sym / ponts, 1) if ponts else 100.0
    if ponts and sym_pct != 100.0:
        problems.append(f"symétrie {sym_pct}% < 100% ({sym}/{ponts})")
    return problems, ponts, sym_pct


def check_inv5(db, events):
    """INV-5 : bornes KPI [0,1] et pharmakon valides."""
    problems = []
    if events is not None:
        for e in events:
            si = e.get("singularity_index")
            if si is not None and not (0 <= si <= 1):
                problems.append(f"singularity_index hors [0,1]: {e.get('id')} {si}")
                break
        for e in events:
            im = e.get("impact_score")
            if im is not None and not (0 <= im <= 1):
                problems.append(f"impact_score hors [0,1]: {e.get('id')} {im}")
                break
        for e in events:
            for k in ("pharmakon_remedy_percent", "pharmakon_poison_percent"):
                v = e.get(k)
                if v is not None and not (0 <= v <= 100):
                    problems.append(f"{k} hors [0,100]: {e.get('id')} {v}")
                    break
    rows = db.execute(
        "SELECT COUNT(*) FROM events WHERE (singularity_index IS NOT NULL AND (singularity_index < 0 OR singularity_index > 1)) "
        "OR (impact_score IS NOT NULL AND (impact_score < 0 OR impact_score > 1)) "
        "OR (pharmakon_remedy_percent IS NOT NULL AND (pharmakon_remedy_percent < 0 OR pharmakon_remedy_percent > 100)) "
        "OR (pharmakon_poison_percent IS NOT NULL AND (pharmakon_poison_percent < 0 OR pharmakon_poison_percent > 100))"
    ).fetchone()[0]
    if rows:
        problems.append(f"{rows} événement(s) DB hors bornes KPI/pharmakon")
    return problems


def check_inv6(db, events):
    """INV-6 : frontière MAINTENANT — aucun fait après nowYear ; jonction FICTION sans NaN."""
    problems = []
    ny = now_year()
    if events is not None:
        beyond = [e for e in events
                  if not FICTION_RE.search(e.get("category") or "")
                  and isinstance(e.get("x_year"), (int, float)) and e["x_year"] > ny + 1e-9]
        if beyond:
            problems.append(f"{len(beyond)} événement(s) factuels après MAINTENANT ({ny:.3f})")
        nan_pts = [e for e in events if isinstance(e.get("value"), float) and math.isnan(e["value"])]
        if nan_pts:
            problems.append(f"{len(nan_pts)} valeur NaN (jonction FICTION)")
    rows = db.execute(
        "SELECT COUNT(*) FROM events WHERE year IS NOT NULL AND year > ? "
        "AND category NOT LIKE '%IMAGINAIRE%' AND category NOT LIKE '%FICTION%'", (ny + 1e-9,)).fetchone()[0]
    if rows:
        problems.append(f"{rows} fait(s) en DB après MAINTENANT")
    return problems


def check_inv7(db, events):
    """INV-7 : chaque événement a son vecteur Float32 BLOB (sqlite-vec) + entrée FTS5."""
    problems = []
    try:
        # sqlite-vec stocke la colonne auxiliaire +event_id dans vec_events_auxiliary(rowid, value00)
        vec_ids = {r[0] for r in db.execute("SELECT value00 FROM vec_events_auxiliary")}
        all_ids = [r[0] for r in db.execute("SELECT id FROM events")]
        missing_vec = sum(1 for i in all_ids if i not in vec_ids)
        if missing_vec:
            problems.append(f"{missing_vec} événement(s) sans vecteur sqlite-vec")
        # vecteurs non nuls / corrompus : chunks BLOB de 768 float32 = 3072 octets par vecteur
        bad_vec = db.execute(
            "SELECT COUNT(*) FROM vec_events_vector_chunks00 WHERE vectors IS NULL OR length(vectors) % 3072 != 0"
        ).fetchone()[0]
        if bad_vec:
            problems.append(f"{bad_vec} chunk(s) de vecteurs corrompu(s)")
        n_ev = db.execute("SELECT COUNT(*) FROM events").fetchone()[0]
        n_fts = db.execute("SELECT COUNT(*) FROM events_fts").fetchone()[0]
        if n_fts < n_ev:
            problems.append(f"FTS5 désynchronisée: {n_fts} entrées pour {n_ev} événements")
    except sqlite3.Error as e:
        problems.append(f"lecture vec/fts impossible: {e}")
    return problems


LEAN_DROP = {"embedding", "vector", "raw", "raw_html", "summary", "remedy_text", "poison_text",
             "final_note", "img", "source", "source_url", "title", "remedy_percent", "poison_percent"}


def check_inv8(events):
    """INV-8 : compacité Lean du JSON — zéro champ mort, nul ou redondant."""
    problems = []
    if events is None:
        return ["dist/loom_data.json absent"]
    ids = set()
    for e in events:
        if e.get("id") in ids:
            problems.append(f"id dupliqué: {e.get('id')}")
        ids.add(e.get("id"))
        for k, v in e.items():
            if k in LEAN_DROP:
                problems.append(f"champ mort présent: {k} ({e.get('id')})")
                break
        for k in ("label", "category", "date", "x_year", "value"):
            if k in e and e[k] is None:
                problems.append(f"champ présent mais nul: {k} ({e.get('id')})")
                break
    return problems


def lean_compile_status():
    """Si `lean` est installé, compile le module de spec ; sinon contrat de référence."""
    try:
        r = subprocess.run(["lean", "--version"], capture_output=True, text=True, timeout=10)
        if r.returncode == 0 and os.path.exists(LEAN_SPEC):
            c = subprocess.run(["lean", LEAN_SPEC], capture_output=True, text=True, timeout=120)
            return {"lean": r.stdout.strip().splitlines()[0], "compiled": c.returncode == 0,
                    "spec": os.path.relpath(LEAN_SPEC, ROOT)}
    except Exception:
        pass
    return {"lean": "non installé", "compiled": False,
            "spec": os.path.relpath(LEAN_SPEC, ROOT) + " (contrat de référence, prouvé par l'arbitre Python)"}


def main():
    as_json = "--json" in sys.argv
    report = {"invariants": {}, "lean": lean_compile_status()}
    db = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    db.execute("PRAGMA busy_timeout=15000")
    events = load_json_events()

    p1 = check_inv1(db, events)
    p4, ponts, sym_pct = check_inv4(db, events)
    checks = [
        ("INV-1", "Chronologie & canonical_year/ingested_at (FICTION jamais sur 2026-11-13, séries triées)", p1),
        ("INV-2", "Zéro valeur manquante (x_year/titre/catégorie)", check_inv2(db, events)),
        ("INV-3", "Canonisation des brins (13 canoniques, 0 parasite)", check_inv3(db, events)),
        ("INV-4", f"Symétrie Fiction<->Avéré 100% ({ponts} ponts, symétrie={sym_pct}%)", p4),
        ("INV-5", "Bornes KPI [0,1] & pharmakon [0,100]", check_inv5(db, events)),
        ("INV-6", "Frontière MAINTENANT (0 fait au-delà, jonction FICTION sans NaN)", check_inv6(db, events)),
        ("INV-7", "Alignement Vector-RAG sqlite-vec (BLOB Float32) + FTS5", check_inv7(db, events)),
        ("INV-8", "Compacité Lean du JSON (0 champ mort/nul/redondant)", check_inv8(events)),
    ]
    ok = 0
    for code, desc, problems in checks:
        passed = not problems
        ok += passed
        report["invariants"][code] = {"desc": desc, "prouvé": passed,
                                      "détails": problems[:5] if problems else "OK"}
        if as_json:
            continue
        print(f"{code} {'PROUVÉ' if passed else 'ÉCHEC'} — {desc}" + ("" if passed else f" :: {problems[:3]}"))
    db.close()
    report["ok"] = ok
    report["total"] = len(checks)
    if as_json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        print(f"spec Lean: {report['lean']['spec']} — lean: {report['lean']['lean']}")
        print(f"{ok}/{len(checks)} INVARIANTS PROUVÉS (EXIT {0 if ok == len(checks) else 1})")
    sys.exit(0 if ok == len(checks) else 1)


if __name__ == "__main__":
    main()
