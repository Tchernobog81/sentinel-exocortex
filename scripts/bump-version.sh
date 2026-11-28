#!/bin/bash
# bump-version.sh [patch|minor|major] — versionnement systématique du projet The Loom.
# Règle impérative (AGENTS.md) : TOUTE correction ou évolution fait évoluer le numéro de
# version AVANT build et commit. Initialisé à 3.0.1 (refonte Oscilloscope v3).
# Met à jour : v2/web/package.json, le <title> de v2/web/index.html, le badge VX.Y.Z du
# bandeau (via src/version.js qui importe package.json), le CACHE_NAME du sw.js, et
# l'en-tête du rapport d'audit statique dans dist/ (via inject-audit.mjs).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/v2/web/package.json"
IDX="$ROOT/v2/web/index.html"
SW="$ROOT/v2/web/public/sw.js"
MODE="${1:-patch}"

bump() {
  # $1 = version x.y.z, $2 = patch|minor|major
  local v="$1" mode="$2"
  local IFS='.'
  read -r MAJ MIN PAT <<< "$v"
  # si la version courante est < 3.0.0 (vieille numérotation 2.x), on initialise à 3.0.1
  if [ "${MAJ:-0}" -lt 3 ]; then echo "3.0.1"; return; fi
  case "$mode" in
    major) echo "$((MAJ+1)).0.0" ;;
    minor) echo "$MAJ.$((MIN+1)).0" ;;
    *)     echo "$MAJ.$MIN.$((PAT+1))" ;;
  esac
}

CUR="$(python3 -c "import json;print(json.load(open('$PKG'))['version'])")"
NEW="$(bump "$CUR" "$MODE")"
[ "$CUR" = "$NEW" ] && { echo "[bump] version inchangée ($CUR)"; exit 0; }

echo "[bump] $CUR -> $NEW ($MODE)"

# 1) package.json (source unique de version, importée par src/version.js)
python3 - "$PKG" "$NEW" << 'PY'
import json, sys
p, v = sys.argv[1], sys.argv[2]
d = json.load(open(p))
d['version'] = v
json.dump(d, open(p, 'w'), indent=2, ensure_ascii=False)
open(p, 'a').write('\n')
PY

# 2) <title> HTML
sed -i.bak -E "s|<title>THE LOOM ?[vV]?[0-9][^<]*</title>|<title>THE LOOM v${NEW} — NELA</title>|" "$IDX" && rm -f "$IDX.bak"

# 3) CACHE_NAME du service worker (purge les anciens caches au déploiement)
sed -i.bak -E "s|const CACHE_NAME = 'the-loom-v[0-9.]+';|const CACHE_NAME = 'the-loom-v${NEW}';|" "$SW" && rm -f "$SW.bak"

# 4) en-tête du rapport d'audit statique dans dist/ + réinjection dans index.html
HASH="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo 'nohash')"
REPORT="$ROOT/v2/web/dist/audit-report.txt"
if [ -f "$REPORT" ]; then
  python3 - "$REPORT" "$NEW" "$HASH" << 'PY'
import sys, re
p, v, h = sys.argv[1], sys.argv[2], sys.argv[3]
s = open(p).read()
head = f"version: v{v} — git {h}\n"
if s.startswith('version:'):
    s = re.sub(r'^version:.*\n', head, s, count=1)
else:
    s = head + s
open(p, 'w').write(s)
PY
  node "$ROOT/scripts/inject-audit.mjs" >/dev/null 2>&1 || true
fi

echo "[bump] OK — v$NEW (git $HASH). Le badge du bandeau (src/version.js) suit automatiquement."
