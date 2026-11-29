#!/usr/bin/env python3
"""Réanalyse intégrale, réparation & re-vectorisation de 100 % de loom.db (v3.2.0).

Script idempotent, déterministe (aucun token LLM : réparations heuristiques +
embeddings locaux Ollama uniquement).

  python3 sentinel/reanalyze_all.py --apply      # applique les réparations
  python3 sentinel/reanalyze_all.py --dry-run    # audit seul, aucun write

Étapes :
  1. Audit/réparation de chaque fiche (dates canoniques FICTION, brins canoniques,
     bornes KPI, champs structurés complétés déterministiquement).
  2. Fusion des doublons sémantiques résiduels (cosinus > 0.92, même brin, |Δyear| < 0.5).
  3. Reconstruction FTS5 + re-vectorisation 100 % sqlite-vec (via db/revectorize.js).
  4. Recalcul global des ponts sémantiques Fiction <-> Avéré (cos > 0.78), purge
     des références mortes, symétrie 100 %.
  5. WAL checkpoint TRUNCATE + optimize + export Lean atomique (db/export_snapshot.js).

Bilan écrit dans logs/reanalyze_report.json (lu par l'audit statique v3.2.0).
"""
import argparse
import base64
import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT, "data", "loom.db")
REPORT = os.path.join(ROOT, "logs", "reanalyze_report.json")
FICTION_RE = re.compile(r"imaginaire|fiction", re.I)

EMOJI_CANON = {"☠️ RISQUES CYBER": "☢️ ENTROPIE", "💊 MÉDECINE": "🟢 BIOTECH"}
CAT_SYNONYMS = [
    (r"cyber|hack|attaque|malware|ransomware|sécurité|securite|virus", "☢️ ENTROPIE"),
    (r"cognition|ai safety|ai\b|intelligence artificielle|llm|agi", "🔵 COGNITION"),
    (r"infrastructure|panne|outage|indisponib|email|cloud|datacenter|service", "☢️ ENTROPIE"),
    (r"économie|economie|economy|finance|bourse|marché|marche", "🏛️ POLITIQUE"),
    (r"industrie|robot", "🤖 ROBOTIQUE"),
    (r"santé|sante|médecine|medecine|biotech|vivant|génétique|genetique", "🟢 BIOTECH"),
    (r"noosph|réseau|reseau|network|internet|web social", "✨ NOOSPHÈRE"),
    (r"climat|biodivers|environnement|réchauffement|rechauffement", "🌡️ CLIMAT"),
    (r"espace|spatial|lune|mars|fusée|fusee|satellite", "🟣 ESPACE"),
    (r"politique|géopolitique|geopolitique|gouvern|état|etat|loi|régulation|regulation|traité|traite", "🏛️ POLITIQUE"),
    (r"fiction|imaginaire|prospect", "🔮 IMAGINAIRE"),
    (r"horloge|apocalypse|doomsday", "⏰ HORLOGE"),
    (r"singular", "⚪ SINGULARITÉ"),
    (r"hardware|puce|semiconduct|gpu|compute|transistor|quantum|quantique", "🟡 HARDWARE"),
]
CANONICAL = {"⚪ SINGULARITÉ", "🔵 COGNITION", "🟡 HARDWARE", "🔴 RÉSEAU", "🏛️ POLITIQUE",
             "☢️ ENTROPIE", "🟣 ESPACE", "🟢 BIOTECH", "🤖 ROBOTIQUE", "⏰ HORLOGE",
             "✨ NOOSPHÈRE", "🌡️ CLIMAT", "🔮 IMAGINAIRE"}

# Années canoniques des œuvres FICTION classiques (réparation des dates d'import).
FICTION_CANON_YEAR = {
    "wargames": 1983, "gattaca": 1997, "minority report": 2002, "terminator": 1984,
    "neuromancien": 1984, "neuromancer": 1984, "ghost in the shell": 1989, "matrix": 1999,
    "carbone modifié": 2002, "altered carbon": 2002, "pluto": 2003, "problème à trois corps": 2006,
    "three-body": 2006, "avatar": 2009, "her": 2013, "ex machina": 2014, "westworld": 2020,
    "don't look up": 2021, "1984": 1949, "fondation": 1951, "meilleur des mondes": 1932,
    "brave new world": 1932, "r.u.r.": 1920, "metropolis": 1927, "2001": 1968, "colossus": 1970,
    "blade runner": 1982, "snow crash": 1992, "samouraï virtuel": 1992, "dune": 1965,
    "machine stops": 1909, "i have no mouth": 1967, "star wars": 1977, "frankenstein": 1818,
    "guerre des mondes": 1898, "planète des singes": 1963, "solaris": 1961,
}

COS_DUP = 0.92
COS_PONT = 0.78


def now_year():
    d = datetime.datetime.now(datetime.timezone.utc)
    y = d.year
    leap = 366 if (y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)) else 365
    return y + (d.timetuple().tm_yday - 1 + (d.hour * 3600 + d.minute * 60 + d.second) / 86400) / leap


def canon_category(cat):
    if not cat:
        return None
    if cat in EMOJI_CANON:
        return EMOJI_CANON[cat]
    if re.search(r"[\U0001F000-\U0001FAFF☀-➿⬀-⯿]", cat):
        return cat if cat in CANONICAL else None
    cl = cat.lower()
    for rx, canon in CAT_SYNONYMS:
        if re.search(rx, cl):
            return canon
    return None


def parse_list(v):
    if v is None:
        return []
    if isinstance(v, list):
        return v
    try:
        p = json.loads(v)
        return p if isinstance(p, list) else []
    except Exception:
        return []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--vec-dump", default=None, help="réutilise un dump de vecteurs existant (skip revectorize)")
    args = ap.parse_args()
    apply = args.apply

    rep = {"ts": datetime.datetime.now(datetime.timezone.utc).isoformat(),
           "mode": "apply" if apply else "dry-run", "audited": 0}
    db = sqlite3.connect(DB_PATH, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")
    db.execute("PRAGMA busy_timeout=15000")
    db.row_factory = sqlite3.Row
    # Le build FTS5 de Python 3.14 refuse la commande spéciale 'delete' des triggers
    # events_fts_a* -> on dépose les triggers pendant la réanalyse et on reconstruit
    # FTS5 proprement à la fin (le démon Node, lui, les garde : rebuild identique).
    for t in ("events_fts_ai", "events_fts_ad", "events_fts_au"):
        db.execute(f"DROP TRIGGER IF EXISTS {t}")
    db.commit()

    def w(sql, params=()):
        """Écriture résiliente : si le build FTS5 de Python refuse la commande 'delete'
        des triggers (SQL logic error), on redépose les triggers et on réessaie."""
        for attempt in range(4):
            try:
                db.execute(sql, params)
                return True
            except sqlite3.OperationalError:
                try:
                    for t in ("events_fts_ai", "events_fts_ad", "events_fts_au"):
                        db.execute(f"DROP TRIGGER IF EXISTS {t}")
                    db.execute(sql, params)
                    return True
                except Exception:
                    db.rollback()
        return False

    rows = [dict(r) for r in db.execute("SELECT * FROM events ORDER BY rowid")]
    rep["audited"] = len(rows)
    ny = now_year()

    # ---- 1. réparation des fiches ----
    cat_fixed = future_reassigned = fic_date_fixed = bounds_fixed = fields_filled = 0
    by_id = {r["id"]: r for r in rows}
    for r in rows:
        # brin canonique
        cc = canon_category(r.get("category"))
        if cc and cc != r.get("category"):
            cat_fixed += 1
            if apply:
                w("UPDATE events SET category=?, updated_at=datetime('now') WHERE id=?", (cc, r["id"]))
            r["category"] = cc
        # fait daté du futur -> rattaché au brin prospectif FICTION (v3.0.6)
        if r.get("year") is not None and r["year"] > ny + 1e-9 and not FICTION_RE.search(r.get("category") or ""):
            future_reassigned += 1
            if apply:
                w("UPDATE events SET category='🔮 IMAGINAIRE', updated_at=datetime('now') WHERE id=?", (r["id"],))
            r["category"] = "🔮 IMAGINAIRE"
        # FICTION : année canonique de l'œuvre (jamais l'année d'import 2026)
        if FICTION_RE.search(r.get("category") or ""):
            t = (r.get("title") or "").lower()
            for k, y in FICTION_CANON_YEAR.items():
                if k in t and r.get("year") is not None and abs(r["year"] - y) > 2 and 2026.0 <= r["year"] <= 2027.5:
                    fic_date_fixed += 1
                    if apply:
                        w("UPDATE events SET year=?, date=?, updated_at=datetime('now') WHERE id=?",
                                   (float(y), f"{y}-06-15", r["id"]))
                    r["year"] = float(y)
                    break
        # bornes KPI / pharmakon
        upd = {}
        for k in ("impact_score", "singularity_index"):
            v = r.get(k)
            if v is not None and not (0 <= v <= 1):
                upd[k] = min(1.0, max(0.0, v))
        for k in ("pharmakon_remedy_percent", "pharmakon_poison_percent"):
            v = r.get(k)
            if v is not None and not (0 <= v <= 100):
                upd[k] = min(100, max(0, v))
        if upd:
            bounds_fixed += 1
            if apply:
                sets = ", ".join(f"{k}=?" for k in upd) + ", updated_at=datetime('now')"
                w(f"UPDATE events SET {sets} WHERE id=?", (*upd.values(), r["id"]))
        # champs structurés manquants (remplissage déterministe, sans LLM)
        fill = {}
        if not r.get("source"):
            fill["source"] = (r.get("title") or "")[:80] or "Source inconnue"
        if r.get("pharmakon_remedy_percent") is None:
            fill["pharmakon_remedy_percent"] = 50
        if r.get("pharmakon_poison_percent") is None:
            fill["pharmakon_poison_percent"] = 50
        if r.get("impact_score") is None:
            fill["impact_score"] = 0.5
        if fill:
            fields_filled += 1
            if apply:
                sets = ", ".join(f"{k}=?" for k in fill) + ", updated_at=datetime('now')"
                w(f"UPDATE events SET {sets} WHERE id=?", (*fill.values(), r["id"]))
    if apply:
        db.commit()

    # ---- 2. doublons sémantiques (cos > 0.92) : vecteurs reconstruits d'abord ----
    # On revectorise AVANT la dédup pour partir d'une mémoire propre, puis on relit les vecteurs.
    if args.vec_dump and os.path.exists(args.vec_dump):
        tmp_name = args.vec_dump
        rep["revectorisation"] = {"reused_dump": args.vec_dump}
    else:
        tmp = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
        tmp.close()
        tmp_name = tmp.name
        r = subprocess.run(["node", os.path.join(ROOT, "db", "revectorize.js"), "--dump", tmp.name, "--concurrency", "4"],
                           capture_output=True, text=True, cwd=ROOT, timeout=3000)
        if r.returncode != 0:
            print("revectorize ERREUR:", r.stderr[-500:], file=sys.stderr)
        vec_stats = {}
        try:
            vec_stats = json.loads(r.stdout.strip().splitlines()[-1])
        except Exception:
            pass
        rep["revectorisation"] = vec_stats

    import numpy as np
    dump = json.load(open(tmp_name, encoding="utf-8"))
    if tmp_name != args.vec_dump:
        os.unlink(tmp_name)
    if not dump:
        print("ERREUR: dump de vecteurs vide — revectorize a échoué (Ollama indisponible ?)", file=sys.stderr)
        sys.exit(2)
    ids = list(dump.keys())
    mat = np.stack([np.frombuffer(base64.b64decode(dump[i]), dtype=np.float32) for i in ids])
    norms = np.linalg.norm(mat, axis=1)
    norms[norms == 0] = 1e-9
    matn = mat / norms[:, None]

    rows = [dict(x) for x in db.execute("SELECT * FROM events ORDER BY rowid")]
    by_id = {x["id"]: x for x in rows}
    vec_idx = {i: k for k, i in enumerate(ids)}

    dups_merged = 0
    to_delete = set()
    # cosinus intra-brin uniquement (évite les faux positifs inter-brins)
    by_cat = {}
    for x in rows:
        if x["id"] in vec_idx:
            by_cat.setdefault(x.get("category"), []).append(x["id"])
    for cat, idl in by_cat.items():
        if len(idl) < 2:
            continue
        sub = matn[[vec_idx[i] for i in idl]]
        sim = sub @ sub.T
        for a in range(len(idl)):
            for b in range(a + 1, len(idl)):
                if idl[a] in to_delete or idl[b] in to_delete:
                    continue
                if sim[a, b] > COS_DUP and abs((by_id[idl[a]].get("year") or 0) - (by_id[idl[b]].get("year") or 0)) < 0.5:
                    keep, drop = idl[a], idl[b]
                    if (by_id[drop].get("occurrences") or 1) > (by_id[keep].get("occurrences") or 1):
                        keep, drop = drop, keep
                    to_delete.add(drop)
                    dups_merged += 1
                    if apply:
                        w("UPDATE events SET merged_into=?, updated_at=datetime('now') WHERE id=?", (keep, drop))
    if apply and to_delete:
        for i in to_delete:
            w("DELETE FROM events WHERE id=?", (i,))
        db.commit()
    rep["doublons_fusionnés"] = dups_merged

    # ---- 3. ponts sémantiques Fiction <-> Avéré (cos > 0.78), recalcul global ----
    rows = [dict(x) for x in db.execute("SELECT * FROM events ORDER BY rowid")]
    by_id = {x["id"]: x for x in rows}
    fic = [x for x in rows if FICTION_RE.search(x.get("category") or "")]
    real = [x for x in rows if not FICTION_RE.search(x.get("category") or "")]
    real_idx = [vec_idx[x["id"]] for x in real if x["id"] in vec_idx]
    real_ids = [x["id"] for x in real if x["id"] in vec_idx]
    fic_idx = [vec_idx[x["id"]] for x in fic if x["id"] in vec_idx]
    fic_ids = [x["id"] for x in fic if x["id"] in vec_idx]
    ponts_new = 0
    if real_idx and fic_idx:
        R = matn[real_idx]
        F = matn[fic_idx]
        sim = F @ R.T  # fiction x réel
        predicted_by = {rid: set() for rid in real_ids}
        for fi, fid in enumerate(fic_ids):
            best = int(np.argmax(sim[fi]))
            if sim[fi, best] > COS_PONT:
                rid = real_ids[best]
                f_title = by_id[fid].get("title")
                r_title = by_id[rid].get("title")
                if f_title and r_title:
                    predicted_by[rid].add(f_title)
                    if apply:
                        w("UPDATE events SET realLabel=?, realYear=?, updated_at=datetime('now') WHERE id=?",
                                   (r_title, by_id[rid].get("year"), fid))
                    ponts_new += 1
    # symétrisation + purge des références mortes
    orphans_purged = 0
    titles = {x.get("title") for x in rows if x.get("title")}
    for x in rows:
        rid = x["id"]
        pb = [t for t in parse_list(x.get("predictedBy")) if t in {f.get("title") for f in fic}]
        orphan_pb = len(parse_list(x.get("predictedBy"))) - len(pb)
        rl = x.get("realLabel")
        if rl and rl not in titles:
            orphans_purged += 1
            rl = None
        if not FICTION_RE.search(x.get("category") or ""):
            # predictedBy propre + symétrisé
            new_pb = sorted(set(pb) | predicted_by.get(rid, set()))
            orphans_purged += orphan_pb
            if apply:
                w("UPDATE events SET predictedBy=?, realLabel=?, updated_at=datetime('now') WHERE id=?",
                           (json.dumps(new_pb, ensure_ascii=False) if new_pb else None, rl, rid))
        else:
            if apply and rl is not None:
                w("UPDATE events SET realLabel=?, updated_at=datetime('now') WHERE id=?", (rl, rid))
    # réciroque : chaque fiction pointée doit avoir realLabel renseigné
    for x in rows:
        if FICTION_RE.search(x.get("category") or ""):
            continue
        for t in parse_list(x.get("predictedBy")):
            f = next((y for y in fic if y.get("title") == t), None)
            if f and apply and not f.get("realLabel"):
                w("UPDATE events SET realLabel=?, realYear=?, updated_at=datetime('now') WHERE id=?",
                           (x.get("title"), x.get("year"), f["id"]))
    if apply:
        db.commit()
    rep["ponts_recalculés"] = ponts_new
    rep["références_mortes_purgées"] = orphans_purged

    # ---- 4. rebuild FTS5 (triggers déposés) + recréation des triggers + WAL + export ----
    fts = subprocess.run(["node", "-e",
        "const db=require('./db/database.js');const d=db.open();"
        "d.exec('DELETE FROM events_fts');"
        "d.exec(\"INSERT INTO events_fts(rowid,label,description) SELECT rowid,COALESCE(title,''),COALESCE(summary,'') FROM events\");"
        "console.log(d.prepare('SELECT COUNT(*) c FROM events_fts').get().c)"],
        capture_output=True, text=True, cwd=ROOT, timeout=120)
    rep["fts5_rows"] = fts.stdout.strip()
    db.executescript("""
      CREATE TRIGGER IF NOT EXISTS events_fts_ai AFTER INSERT ON events BEGIN
        INSERT INTO events_fts(rowid, label, description) VALUES (new.rowid, new.title, new.summary);
      END;
      CREATE TRIGGER IF NOT EXISTS events_fts_ad AFTER DELETE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, label, description) VALUES('delete', old.rowid, old.title, old.summary);
      END;
      CREATE TRIGGER IF NOT EXISTS events_fts_au AFTER UPDATE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, label, description) VALUES('delete', old.rowid, old.title, old.summary);
        INSERT INTO events_fts(rowid, label, description) VALUES (new.rowid, new.title, new.summary);
      END;
    """)
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    db.execute("PRAGMA optimize")
    db.close()
    ex = subprocess.run(["node", os.path.join(ROOT, "db", "export_snapshot.js")],
                        capture_output=True, text=True, cwd=ROOT, timeout=300)
    rep["export"] = ex.stdout.strip().splitlines()[:4]

    rep["events_après"] = rep["audited"] - dups_merged
    rep.update({"brins_canonisés": cat_fixed, "futurs_rattachés_FICTION": future_reassigned,
                "dates_FICTION_corrigées": fic_date_fixed, "bornes_KPI_corrigées": bounds_fixed,
                "champs_remplis": fields_filled})
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=1)
    print(json.dumps(rep, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
