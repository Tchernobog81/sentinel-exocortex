# AGENTS.md — règles impératives du projet Sentinel Exocortex / The Loom

## Versionnement (RÈGLE IMPÉRATIVE)
**Toute correction ou évolution doit faire évoluer le numéro de version AVANT build et commit.**
- `./scripts/bump-version.sh [patch|minor|major]` (défaut `patch`, initialisé à `3.0.1`) met à jour en une fois :
  1. `v2/web/package.json` (`"version"`) — source unique, importée par `v2/web/src/version.js`
     (badge `VX.Y.Z` du bandeau supérieur) ;
  2. le `<title>` de `v2/web/index.html` (`THE LOOM vX.Y.Z — NELA`) ;
  3. le `CACHE_NAME` de `v2/web/public/sw.js` (`the-loom-vX.Y.Z`) pour purger les anciens caches ;
  4. l'en-tête `version:` du rapport d'audit statique dans `dist/index.html` (hash git court).
- Release complète (bump + build + Caddy/Funnel + commit + `git tag -a vX.Y.Z`) :
  `./scripts/sovereign-ctl.sh deploy`  ou  `npm run release` dans `v2/web/`.
- Ne jamais builder ni committer un changement de code sans bump préalable.

## Contraintes d'interface non négociables
- Verrouillage `100dvh` strict (`#root { height: 100dvh; overflow: hidden }`) : aucun scroll vertical infini.
- Boîte de détails en **modale centrée** (`fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm`),
  jamais de panneau latéral droit ; navigation `Élément fictionnel ↔ Élément avéré` à l'intérieur.
- Graphe en deux étages (Oscilloscope 78% / Sismographe 22%) en SVG à viewBox fixes ; aucun `ResizeObserver` sur un `<svg>`.
- Zéro filtre SVG coûteux (`drop-shadow`, `feGaussianBlur`) ; zéro cercle concentrique autour des points.
- Chemins relatifs (`./`), zéro requête réseau externe (air-gap), compression `encode zstd gzip` (Caddy).
- `dist/loom_data.json` exporté compact et épuré (pas de vecteurs/champs internes) par `db/export_snapshot.js`.

## Déploiement souverain
- `./scripts/sovereign-ctl.sh start` : build + Caddy `127.0.0.1:8443` + `tailscale funnel --bg 8443`.
- `./scripts/sovereign-ctl.sh status|stop|lan-only|clean-audit|deploy`.
- Audit statique headless : playwright (python) -> `dist/audit.html` + `dist/audit-report.txt` injecté
  dans `dist/index.html` (`#loom-static-audit`, bloc masqué) via `scripts/inject-audit.mjs` (postbuild).

## Contrat formel déterministe (arbitre froid IASN — v3.2.0)
- **RÈGLE IMPÉRATIVE** : à chaque modification de données (`loom.db` / `dist/loom_data.json`),
  build, réanalyse ou quarantaine Steri-Net, exécuter `./scripts/sovereign-ctl.sh verify-contract`
  (arbitre Python sans token LLM : `sentinel/formal_contract.py`) qui prouve les **8 invariants**
  INV-1..INV-8 (chronologie & `canonical_year` vs `ingested_at`, zéro valeur manquante, brins
  canoniques, symétrie `Fiction ↔ Avéré` 100 %, bornes KPI, frontière `MAINTENANT`, alignement
  `sqlite-vec`+FTS5, compacité Lean du JSON). Code de sortie non nul au moindre écart.
- La spécification formelle Lean 4 de référence est `specs/loom_invariants.lean` ; si `lean`/`lake`
  est installé, `verify-contract` la compile, sinon l'arbitre Python en est la preuve exécutable.
- Réanalyse intégrale idempotente : `python3 sentinel/reanalyze_all.py --apply`
  (bilan dans `logs/reanalyze_report.json`).
