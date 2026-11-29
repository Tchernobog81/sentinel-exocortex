#!/bin/bash
# start_services_session.sh — démarre les services du projet EN CONTEXTE SESSION.
#
# Pourquoi pas launchd ? Le projet vit sur /Volumes/Didier_Data/didier_share (volume amovible) :
# les jobs launchd du domaine user n'ont PAS Full Disk Access sur les volumes amovibles (TCC) ->
# EPERM en lecture, crash-loop (exit 78/126). Un processus lancé depuis une session interactive
# (Terminal / Vibe, qui a FDA) hérite de l'accès et le conserve après reparentage.
#
# Usage : ./scripts/start_services_session.sh   (idempotent : ne redémarre pas ce qui tourne déjà)
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIDDIR="$ROOT/.run"
mkdir -p "$PIDDIR"

alive() { # alive <pidfile>
  local p; [ -f "$1" ] || return 1
  p="$(cat "$1" 2>/dev/null)"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null
}

start() { # start <name> <pidfile> <cmd...>
  local name="$1" pf="$2"; shift 2
  if alive "$pf"; then echo "[services] $name déjà actif (pid $(cat "$pf"))"; return 0; fi
  nohup "$@" >> "$ROOT/$name.log" 2>&1 &
  echo $! > "$pf"
  sleep 2
  if alive "$pf"; then echo "[services] $name démarré (pid $(cat "$pf"))"; else echo "[services] $name A ÉCHOUÉ — voir $ROOT/$name.log"; return 1; fi
}

# 1) Caddy souverain : 127.0.0.1:8443 (Funnel ts.net -> 8443)
DIST_DIR="$ROOT/v2/web/dist" start caddy "$PIDDIR/caddy.pid" \
  /opt/homebrew/bin/caddy run --config "$ROOT/deploy/Caddyfile"

# 2) Serveur V2 Fastify (SSE) : 127.0.0.1:8787
LOOM_HOST=127.0.0.1 LOOM_PORT=8787 start loom-v2 "$PIDDIR/loom-v2.pid" \
  /Users/tcherno/.local/bin/node "$ROOT/v2/server/index.js"

# 3) Backend V1 uvicorn : 127.0.0.1:8000 (cwd=$ROOT requis : mount /static relatif)
start sentinel-v1 "$PIDDIR/sentinel-v1.pid" \
  /bin/bash -c "cd '$ROOT' && PYTHONPATH='$ROOT' exec '$ROOT/backend/venv/bin/python' -m uvicorn backend.main:app --host 127.0.0.1 --port 8000"

# 4) Boucle agent push (sentinel ~5 min, git push main)
start push-agent "$PIDDIR/push-agent.pid" \
  /bin/bash "$ROOT/scripts/run_push_agent.sh"

# 5) v3.1.2 — Watchdog externe (dead-man's switch) en boucle session : toutes les 300 s,
#    `run-sentinel-daemon.sh --watchdog` lit .run/heartbeat.ts et envoie SIGKILL au PID figé
#    si heartbeat stale > 480 s (logué dans logs/sentinel-daemon.log), puis relance un worker
#    propre. Le plist launchd com.tcherno.sentinel-watchdog.plist couvre le cas où launchd a
#    accès au volume ; sur volume amovible sans FDA launchd (TCC), c'est cette boucle qui est
#    effective.
start sentinel-watchdog "$PIDDIR/sentinel-watchdog.pid" \
  /bin/bash -c "while true; do '$ROOT/scripts/run-sentinel-daemon.sh' --watchdog; sleep 300; done"

# Funnel Tailscale -> 8443 (idempotent)
if command -v tailscale >/dev/null 2>&1; then
  tailscale funnel --bg 8443 >/dev/null 2>&1 || true
fi

echo "[services] état:"
for p in 8443 8787 8000; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:$p/" 2>/dev/null || echo 000)
  echo "  127.0.0.1:$p -> $code"
done
