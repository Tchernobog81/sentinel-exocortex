#!/bin/bash
# run-sentinel-daemon.sh — wrapper du démon de veille H24 (Sentinel Exocortex / The Loom).
# Lancé par launchd (com.nela.sentinel-daemon, RunAtLoad + KeepAlive) OU en direct par
# `scripts/sovereign-ctl.sh daemon-start` (fallback session si launchd n'a pas accès au volume).
#
# Responsabilités :
#   1. attendre que le volume /Volumes/Didier_Data soit monté (démarrage du Mac disque éteint) ;
#   2. vérifier/démarrer Ollama (modèle local de qualification) si nécessaire ;
#   3. lancer sentinel.py en mode continu H24 (boucle while True + signaux SIGTERM/SIGINT) ;
#   4. log rotatif logs/sentinel-daemon.log (max 10 Mo, 1 génération).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG_DIR="$ROOT/logs"
LOG="$LOG_DIR/sentinel-daemon.log"
PIDFILE="$ROOT/.run/sentinel-daemon.pid"
SCAN_INTERVAL="${SCAN_INTERVAL:-300}"

mkdir -p "$LOG_DIR" "$ROOT/.run"

# --- 1. attendre le montage du volume externe (démarrage Mac, disque pas encore là) ---
if [[ "$ROOT" == /Volumes/* ]]; then
  for i in $(seq 1 60); do
    [ -d "$ROOT/sentinel" ] && break
    sleep 5
  done
fi
[ -d "$ROOT/sentinel" ] || { echo "[$(date '+%F %T')] FATAL: $ROOT inaccessible (volume non monté)" >> "$LOG"; exit 1; }

# --- 2. Ollama up ? sinon tenter de le démarrer (launchd com.ollama.serve, sinon ollama serve) ---
ollama_ok() { curl -s -o /dev/null --max-time 3 http://127.0.0.1:11434/api/tags && return 0; return 1; }
if ! ollama_ok; then
  echo "[$(date '+%F %T')] Ollama ne répond pas — tentative de démarrage..." >> "$LOG"
  launchctl kickstart -k "gui/$(id -u)/com.ollama.serve" 2>/dev/null || true
  for i in $(seq 1 12); do ollama_ok && break; sleep 5; done
  if ! ollama_ok; then
    nohup ollama serve >> "$LOG" 2>&1 < /dev/null &
    disown 2>/dev/null || true
    for i in $(seq 1 12); do ollama_ok && break; sleep 5; done
  fi
  ollama_ok && echo "[$(date '+%F %T')] Ollama démarré." >> "$LOG" || echo "[$(date '+%F %T')] Ollama toujours down — fallback heuristique actif dans sentinel." >> "$LOG"
fi

# --- 3. rotation du log (max 10 Mo, 1 génération) ---
if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG" 2>/dev/null || echo 0)" -gt 10485760 ]; then
  mv -f "$LOG" "$LOG.1"
fi

PY="$ROOT/backend/venv/bin/python"
[ -x "$PY" ] || PY="$(command -v python3)"

echo "[$(date '+%F %T')] === démon sentinel H24 démarré (pid $$, intervalle ${SCAN_INTERVAL}s, mode continu) ===" >> "$LOG"
echo $$ > "$PIDFILE"

# --- 4. surveillance réactive : dès qu'un commit d'ingestion touche loom.db-wal,
#     régénère immédiatement dist/loom_data.json (fswatch si dispo, sinon stat toutes les 2 s) ---
(
  lastsig=""
  while true; do
    sig="$(stat -f '%m %s' "$ROOT/data/loom.db-wal" 2>/dev/null || echo '0 0')"
    if [ "$sig" != "$lastsig" ] && [ "$sig" != "0 0" ]; then
      lastsig="$sig"
      echo "[$(date '+%F %T')] [WATCH] loom.db-wal modifié -> export snapshot" >> "$LOG"
      (cd "$ROOT" && node db/export_snapshot.js >> "$LOG" 2>&1) || true
    fi
    sleep 2
  done
) &
WATCHER_PID=$!
echo "[$(date '+%F %T')] watcher loom.db-wal actif (pid $WATCHER_PID)" >> "$LOG"

cd "$ROOT/sentinel"
# caffeinate -i : empêche la mise en veille CPU pendant l'inférence Metal (veille écran libre).
# SENTINEL_ONCE=0 (défaut) : boucle while True infinie, arrêt propre sur SIGTERM/SIGINT.
# Le heartbeat (cycle_timestamp/last_scan + llm_backend/llm_ms_avg) est posé à CHAQUE cycle.
SENTINEL_ONCE=0 ANALYSIS_MODE=llm SCAN_INTERVAL="$SCAN_INTERVAL" \
  BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:8000/api/data}" \
  exec caffeinate -i "$PY" sentinel.py >> "$LOG" 2>&1
