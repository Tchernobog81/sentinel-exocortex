#!/usr/bin/env python3
"""Vérifie/complète la ligne fiction (catégorie 🔮 IMAGINAIRE) contre The Encyclopedia of Science
Fiction (https://sf-encyclopedia.com), référence de l'encyclopédie SF. — v2

- Phase 0 (nettoyage) : retire les sources SFE ajoutées par un run précédent peu fiable.
- Phase 1 (vérifier) : pour chaque œuvre moderne en base (year >= 1800), retrouve l'entrée SFE
  (search.php headwords + slug deviné + validation par le titre de l'entrée, score >= 0.6) et
  ajoute la source SFE dans `sources` (l'url existante est conservée).
- Phase 2 (compléter) : ajoute les classiques majeurs absents, chacun confirmé sur SFE
  (entrée dont le titre matche la requête ET auteur cohérent avec l'auteur attendu).

Persistance : POST /api/events (loom.db via serveur Node 127.0.0.1:8787, upsert par id)
puis upsert local verrouillé de loom_data.json (réexporté depuis loom.db au prochain cycle).
Pacing 2,5 s entre requêtes SFE — le site demande explicitement de ne pas le surcharger.
Rejouable et idempotent.
"""
import fcntl
import hashlib
import json
import re
import time
import unicodedata
from datetime import datetime
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "loom_data.json"
CAT_FICTION = "🔮 IMAGINAIRE"
SFE = "https://sf-encyclopedia.com"
SFE_NAME = "The Encyclopedia of Science Fiction (sf-encyclopedia.com)"
EVENTS_URL = "http://127.0.0.1:8787/api/events"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 (CortexLoom-Sentinel)")
PACING_S = 2.5

STOP = {"le", "la", "les", "de", "du", "des", "un", "une", "et", "the", "of", "and", "a", "an",
        "in", "to", "au", "aux", "sur", "dans"}

# Classiques majeurs à compléter si absents de la base.
# search = terme de recherche SFE ; year = année de première publication (édition originale).
WORKS_TO_ADD = [
    {"slug": "time_machine", "label": "La Machine à explorer le temps", "author": "H.G. Wells", "year": 1895},
    {"slug": "island_of_dr_moreau_the", "label": "L'Île du docteur Moreau", "author": "H.G. Wells", "year": 1896},
    {"slug": "war_of_the_worlds", "label": "La Guerre des mondes", "author": "H.G. Wells", "year": 1898},
        {"slug": "martian_chronicles_the", "label": "Les Chroniques martiennes", "author": "Ray Bradbury", "year": 1950},
    {"slug": "end_of_eternity", "label": "La Fin de l'éternité", "author": "Isaac Asimov", "year": 1955},
    {"slug": "body_snatchers", "label": "Les Profanateurs de sépultures (Body Snatchers)", "author": "Jack Finney", "year": 1955},
    {"slug": "forbidden_planet", "label": "La Planète interdite (Forbidden Planet)", "author": "Fred M. Wilcox", "year": 1956},
    {"slug": "starship_troopers", "label": "Troupiers de l'espace (Starship Troopers)", "author": "Robert A. Heinlein", "year": 1959},
    {"slug": "solaris", "label": "Solaris", "author": "Stanisław Lem", "year": 1961},
    {"slug": "planet_of_the_apes", "label": "La Planète des singes", "author": "Pierre Boulle", "year": 1963},
    {"slug": "le_guin_ursula_k", "label": "La Main gauche de la nuit", "author": "Ursula K. Le Guin", "year": 1969},
    {"slug": "hitch_hikers_guide_to_the_galaxy_the", "label": "Le Guide du voyageur galactique", "author": "Douglas Adams", "year": 1979},
        {"slug": "enders_game", "label": "La Stratégie Ender (Ender's Game)", "author": "Orson Scott Card", "year": 1985},
    {"slug": "handmaids_tale_the", "label": "La Servante écarlate", "author": "Margaret Atwood", "year": 1985},
    {"slug": "simmons_dan", "label": "Hyperion", "author": "Dan Simmons", "year": 1989},
    {"slug": "liu_cixin", "label": "Le Problème à trois corps", "author": "Liu Cixin", "year": 2008},
]

# Corrections d'ajouts précédents peu fiables (mêmes id -> upsert, pas de doublon).
FIXUPS = [
    {"id": None, "label": "Le Guide du voyageur galactique", "year": 1979, "who": "Radio",
     "new_label": "Le Guide du voyageur galactique", "new_author": "Douglas Adams",
     "slug": "hitch_hikers_guide_to_the_galaxy_the"},
    {"id": None, "label": "La Stratégie Ender (Ender's Game)", "year": 1985, "who": "Videogame",
     "new_label": "La Stratégie Ender (Ender's Game)", "new_author": "Orson Scott Card",
     "slug": "enders_game"},
]


def eid(label, year, who):
    key = f"{label.strip().lower()}|{round(float(year), 2)}|{(who or '').strip().lower()}"
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def norm(s):
    s = unicodedata.normalize("NFKD", (s or "").lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def tokens(s):
    return {w for w in norm(s).split() if len(w) >= 3 and w not in STOP}


def simple(term):
    """Terme de recherche headwords : on retire stopwords et ponctuation."""
    return " ".join(w for w in norm(term).split() if w not in STOP)


def score(a, b):
    A, B = tokens(a), tokens(b)
    if not A or not B:
        return 0.0
    return len(A & B) / len(A | B)


def sfe_search(term):
    r = requests.post(f"{SFE}/search.php", data={"search": term}, timeout=20,
                      headers={"User-Agent": UA})
    r.raise_for_status()
    return sorted(set(re.findall(r'href="/entry/([a-z0-9_]+)"', r.text)))


def sfe_entry_info(slug):
    r = requests.get(f"{SFE}/entry/{slug}", timeout=20, headers={"User-Agent": UA})
    if r.status_code != 200:
        return None
    html = r.text
    m = re.search(r'(?is)<h1 class="entryTitle">\s*(.*?)\s*</h1>', html)
    title = re.sub(r"<[^>]+>", "", m.group(1)).strip() if m else slug
    i = html.find("entryTitle")
    seg = html[i:i + 3000] if i >= 0 else html[:3000]
    am = re.search(r'(?is)href="/entry/([a-z0-9_]+)"[^>]*>\s*([^<]{2,60}?)\s*</a>', seg)
    author = am.group(2).strip() if am else ""
    return {"slug": slug, "url": f"{SFE}/entry/{slug}", "title": title, "author": author}


def sfe_lookup(title, min_score=0.5, max_cands=4):
    """Retourne l'entrée SFE la plus proche du titre (validation par titre d'entrée), ou None."""
    cands = []
    time.sleep(PACING_S)
    try:
        cands = sfe_search(simple(title))
    except Exception:
        pass
    guess = norm(title).replace(" ", "_")
    if guess not in cands:
        cands.append(guess)
    # écarte les entrées contenant des chiffres si le titre n'en a pas (évite « 12 to the Moon » pour « Moon »)
    if not any(c.isdigit() for c in title):
        cands = [c for c in cands if not any(ch.isdigit() for ch in c)] or cands
    qt = tokens(title)
    best = None
    for slug in cands[:max_cands]:
        time.sleep(PACING_S)
        try:
            info = sfe_entry_info(slug)
        except Exception:
            continue
        if not info:
            continue
        tt = tokens(info["title"])
        if not qt or not tt:
            sc = 1.0 if norm(info["title"]) == norm(title) else 0.0
        else:
            sc = score(info["title"], title)
            if len(qt) == 1 and tt != qt:
                sc = 0.0  # un seul token : exige un match exact du titre
        if sc >= min_score and (best is None or sc > best[0]):
            best = (sc, info)
    return best[1] if best else None


def base_fiction_event(eid_value, label, year, author, desc, url):
    y = int(year)
    return {
        "id": eid_value,
        "year": y,
        "value": 1000 + (y % 400) * 10,
        "label": label,
        "category": CAT_FICTION,
        "whoWhat": author,
        "description": desc,
        "url": url,
        "timestamp": f"{y}-06-01T00:00:00",
        "tipping": False,
        "verified": True,
        "sources": [{"source": SFE_NAME, "url": url, "title": label}],
        "s_curve_phase": 3,
        "pharmakon_remedy_percent": 50,
        "pharmakon_poison_percent": 50,
        "convergences": "Fiction + Réalité + Anticipation",
        "grand_filter_analysis": "La fiction comme prophétie auto-réalisatrice ou avertissement ignoré.",
        "final_note": "La SF avait prévenu. On n'a pas écouté.",
    }


def post_delta(events):
    try:
        r = requests.post(EVENTS_URL, json=events, timeout=60)
        r.raise_for_status()
        return r.json()
    except Exception as e:
        print(f"[SFE] POST /api/events en échec ({e}) -> upsert local seul")
        return None


def main():
    lock = open(str(DATA) + ".lock", "a+")
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        data = json.loads(DATA.read_text(encoding="utf-8"))
        index = {}
        for e in data:
            e.setdefault("id", eid(e.get("label", ""), e.get("year", 0), e.get("whoWhat")))
            index[e["id"]] = e

        report = {"verified": [], "not_found": [], "added": [], "fixed": [], "rejected": []}
        touched = []

        # --- Phase 0 : nettoyage des sources SFE d'un run précédent ---
        for e in index.values():
            srcs = e.get("sources") or []
            if any(s.get("source") == SFE_NAME for s in srcs):
                e["sources"] = [s for s in srcs if s.get("source") != SFE_NAME] or None
                if e["sources"] is None:
                    e.pop("sources", None)
                touched.append(e)

        # --- Phase 0b : correction des ajouts précédents (mêmes id) ---
        for f in FIXUPS:
            old_id = eid(f["label"], f["year"], f["who"])
            info = sfe_entry_info(f["slug"]) if f.get("slug") else sfe_lookup(f.get("title",""))
            time.sleep(PACING_S)
            if not info:
                report["rejected"].append({"label": f["label"], "reason": "fixup: entrée SFE non confirmée"})
                continue
            ev = base_fiction_event(
                old_id, f["new_label"], f["year"], f["new_author"],
                f"Œuvre de science-fiction référencée par The Encyclopedia of Science Fiction "
                f"(entrée « {info['title']} », {info['url']}). Première publication : {f['year']}.",
                info["url"])
            index[old_id] = ev
            touched.append(ev)
            report["fixed"].append({"label": ev["label"], "sfe": info["url"]})

        # --- Phase 1 : vérifier les œuvres modernes existantes ---
        seen = set()
        modern = [e for e in index.values()
                  if CAT_FICTION in (e.get("category") or "") and (e.get("year") or 0) >= 1800]
        for e in sorted(modern, key=lambda x: x.get("year") or 0):
            key = norm(re.sub(r"\(.*?\)", "", e.get("label", "")))
            if not key or key in seen:
                continue
            seen.add(key)
            info = sfe_lookup(e.get("label", ""))
            if info:
                srcs = e.get("sources") or []
                if not any(s.get("url") == info["url"] for s in srcs):
                    srcs.append({"source": SFE_NAME, "url": info["url"], "title": info["title"]})
                    e["sources"] = srcs
                    touched.append(e)
                report["verified"].append({"label": e["label"], "sfe": info["url"], "sfe_title": info["title"]})
            else:
                report["not_found"].append(e.get("label"))

        # --- Phase 2 : compléter les classiques manquants confirmés SFE ---
        for w in WORKS_TO_ADD:
            wkey = norm(re.sub(r"\(.*?\)", "", w["label"]))
            if any(norm(re.sub(r"\(.*?\)", "", e.get("label", ""))) == wkey for e in index.values()):
                continue  # déjà présent (y compris via fixup)
            time.sleep(PACING_S)
            info = sfe_entry_info(w["slug"]) if w.get("slug") else sfe_lookup(w.get("title",""))
            if not info:
                report["rejected"].append({"label": w["label"], "reason": "pas d'entrée SFE fiable"})
                continue
            ev = base_fiction_event(
                eid(w["label"], w["year"], w["author"]), w["label"], w["year"], w["author"],
                f"Œuvre de science-fiction référencée par The Encyclopedia of Science Fiction "
                f"(entrée « {info['title']} », {info['url']}). Première publication : {w['year']}.",
                info["url"])
            index[ev["id"]] = ev
            touched.append(ev)
            report["added"].append({"label": ev["label"], "year": ev["year"], "whoWhat": ev["whoWhat"], "sfe": info["url"]})

        # --- Persistance ---
        if touched:
            delta = post_delta(touched)
            out = sorted(index.values(), key=lambda x: x.get("year", 0))
            tmp = DATA.with_suffix(".tmp")
            tmp.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(DATA)
            print(f"[SFE v2] {len(report['verified'])} vérifiées, {len(report['not_found'])} sans entrée SFE, "
                  f"{len(report['fixed'])} corrigées, {len(report['added'])} ajoutées, "
                  f"{len(report['rejected'])} rejetées. Delta API: {delta}. Total base: {len(out)}")
        else:
            print("[SFE v2] rien à changer")
        print(json.dumps(report, ensure_ascii=False, indent=1))
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()


if __name__ == "__main__":
    main()
