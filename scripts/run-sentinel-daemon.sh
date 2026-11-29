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
#
#   --watchdog (v3.1.2) : dead-man's switch EXTERNE, exécuté toutes les 300 s par launchd
#   (com.tcherno.sentinel-watchdog, StartInterval=300). Passe unique : si le démon est censé
#   tourner (label launchd KeepAlive ou pidfile présent) mais que .run/heartbeat.ts a plus de
#   480 s de retard (processus figé en veille/réveil macOS), envoie SIGKILL au PID figé,
#   logge dans logs/sentinel-daemon.log, et laisse launchd relancer un worker propre
#   (en mode session sans launchd : relance directe du wrapper).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)"
[ -n "$ROOT" ] || ROOT="$(dirname "$0")/.."
LOG_DIR="$ROOT/logs"
LOG="$LOG_DIR/sentinel-daemon.log"
PIDFILE="$ROOT/.run/sentinel-daemon.pid"
WORKER_PIDFILE="$ROOT/.run/sentinel-worker.pid"
SCAN_INTERVAL="${SCAN_INTERVAL:-300}"

# --- mode --watchdog : passe unique de vérification du heartbeat (voir en-tête) ---
if [[ "${1:-}" == "--watchdog" ]]; then
  WATCHDOG_THRESHOLD="${WATCHDOG_THRESHOLD:-480}"   # 8 minutes
  HB="$ROOT/.run/heartbeat.ts"
  WLOG="$LOG_DIR/sentinel-watchdog.log"
  mkdir -p "$LOG_DIR" "$ROOT/.run" 2>/dev/null || true
  wlog() { echo "[$(date '+%F %T')] $*" >> "$WLOG" 2>/dev/null || true; }

  daemon_expected=0
  if launchctl list 2>/dev/null | awk '$3=="com.tcherno.system-sentinel" || $3=="com.nela.sentinel-daemon" {f=1} END{exit !f}'; then
    daemon_expected=1   # un label launchd supervise le démon (KeepAlive=true)
  fi
  [ -f "$PIDFILE" ] && daemon_expected=1
  [ "$daemon_expected" -eq 0 ] && exit 0   # démon volontairement arrêté : rien à surveiller

  # disque externe possiblement en sortie de veille : 3 lectures espacées de 10 s
  hb_age=""
  for _ in 1 2 3; do
    if [ -f "$HB" ]; then
      hb="$(tr -dc '0-9' < "$HB" 2>/dev/null | head -c 12)"
      if [ -n "$hb" ]; then hb_age=$(( $(date +%s) - hb )); break; fi
    fi
    sleep 10
  done
  if [ -z "$hb_age" ]; then
    # heartbeat illisible : repli sur le mtime du pidfile (démarrage = signe de vie initial)
    if [ -f "$PIDFILE" ]; then
      hb_age=$(( $(date +%s) - $(stat -f %m "$PIDFILE" 2>/dev/null || date +%s) ))
    else
      hb_age=0
    fi
  fi

  if [ "$hb_age" -gt "$WATCHDOG_THRESHOLD" ]; then
    WPID="$(cat "$PIDFILE" 2>/dev/null || true)"
    KPID="$(cat "$WORKER_PIDFILE" 2>/dev/null || true)"
    SPIDS="$(pgrep -f 'sentinel\.py' 2>/dev/null | tr '\n' ' ' || true)"
    echo "[$(date '+%F %T')] [WATCHDOG] Processus figé tué (heartbeat stale > ${WATCHDOG_THRESHOLD}s) — age=${hb_age}s wrapper=${WPID:-?} worker=${KPID:-?} pgrep=${SPIDS:-none}" >> "$LOG" 2>/dev/null || true
    wlog "[WATCHDOG] Processus figé tué (heartbeat stale > ${WATCHDOG_THRESHOLD}s) age=${hb_age}s wrapper=${WPID:-?} worker=${KPID:-?}"
    [ -n "$WPID" ] && kill -9 "$WPID" 2>/dev/null
    [ -n "$KPID" ] && kill -9 "$KPID" 2>/dev/null
    [ -n "$SPIDS" ] && kill -9 $SPIDS 2>/dev/null
    rm -f "$WORKER_PIDFILE" 2>/dev/null || true
    # launchd ne relance effectivement QUE s'il arrive à exécuter le programme : sur volume
    # amovible sans FDA (TCC), le job sort en 78/126 (I/O error) -> relance en mode session.
    if launchctl list 2>/dev/null | awk '$3=="com.tcherno.system-sentinel" || $3=="com.nela.sentinel-daemon" {if ($2!=78 && $2!=126) f=1} END{exit !f}'; then
      echo "[$(date '+%F %T')] [WATCHDOG] launchd (KeepAlive) relance instantanément un worker propre" >> "$LOG" 2>/dev/null || true
    elif ! pgrep -f 'run-sentinel-daemon\.sh[[:space:]]*$' >/dev/null 2>&1; then
      # mode session (launchd sans accès au volume externe, TCC) : relance directe du wrapper
      nohup bash "$0" >> "$LOG" 2>&1 < /dev/null &
      disown 2>/dev/null || true
      echo $! > "$PIDFILE"
      date +%s > "$HB" 2>/dev/null || true
      echo "[$(date '+%F %T')] [WATCHDOG] relance en mode session (pid $!)" >> "$LOG" 2>/dev/null || true
    fi
  fi
  exit 0
fi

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
# v3.1.2 : amorçage du heartbeat (signe de vie initial pour le watchdog externe)
date +%s > "$ROOT/.run/heartbeat.ts" 2>/dev/null || true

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
# v3.1.1 : boucle de supervision du worker — relance automatique après chaque arrêt, avec
# garde de sobriété mémoire : si la RAM RSS du process dépasse 1.5 Go, arrêt propre (SIGTERM,
# sentinel gère le signal et sort à 0) puis relance sur un processus vierge. Sous launchd
# (KeepAlive), c'est launchd qui relance ; en session, c'est cette boucle.
# caffeinate -i encadre l'inférence locale (veille CPU inhibée, veille écran libre).
# Rotation de logs/sentinel-daemon.log au-delà de 10 Mo à chaque itération.
MAX_RSS_KB=1572864   # 1.5 Go
while true; do
  if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG" 2>/dev/null || echo 0)" -gt 10485760 ]; then
    mv -f "$LOG" "$LOG.1"
    echo "[$(date '+%F %T')] [ROTATE] log > 10 Mo -> sentinel-daemon.log.1" >> "$LOG"
  fi
  SENTINEL_ONCE=0 ANALYSIS_MODE=llm SCAN_INTERVAL="$SCAN_INTERVAL" \
    BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:8000/api/data}" \
    caffeinate -i "$PY" sentinel.py >> "$LOG" 2>&1 &
  SPID=$!
  echo "$SPID" > "$WORKER_PIDFILE" 2>/dev/null || true   # v3.1.2 : pid worker pour le watchdog
  echo "[$(date '+%F %T')] sentinel.py lancé (pid $SPID)" >> "$LOG"
  while kill -0 "$SPID" 2>/dev/null; do
    rss=$(ps -o rss= -p "$SPID" 2>/dev/null | tr -d ' ')
    if [ -n "$rss" ] && [ "$rss" -gt "$MAX_RSS_KB" ] 2>/dev/null; then
      echo "[$(date '+%F %T')] [RSS] ${rss} Ko > ${MAX_RSS_KB} Ko (1.5 Go) — arrêt propre SIGTERM, relance sur processus vierge" >> "$LOG"
      kill -TERM "$SPID" 2>/dev/null
      sleep 5
      kill -9 "$SPID" 2>/dev/null || true
      break
    fi
    sleep 15
  done
  wait "$SPID" 2>/dev/null; code=$?
  echo "[$(date '+%F %T')] sentinel.py arrêté (code $code) — relance dans 5 s" >> "$LOG"
  sleep 5
done
