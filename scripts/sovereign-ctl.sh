#!/bin/bash
# sovereign-ctl.sh — contrôle de l'hébergement souverain (Caddy + Tailscale Funnel),
# EN PARALLÈLE du déploiement GitHub Pages (aucun impact sur Pages).
#
# Caddy est géré par launchd (LaunchAgent com.tcherno.sovereign-caddy, KeepAlive=true) :
# robuste aux kills / redémarrages — launchd le relance automatiquement.
# usage: scripts/sovereign-ctl.sh {start|lan-only|stop|status}
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB="$ROOT/v2/web"
DIST="$WEB/dist"
DEPLOY="$ROOT/deploy"
PORT=8443
LABEL="com.tcherno.sovereign-caddy"
LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
PLIST_SRC="$DEPLOY/$LABEL.plist"
PLIST_DST="$LAUNCH_AGENTS/$LABEL.plist"
CADDY="${CADDY:-$(command -v caddy 2>/dev/null || true)}"
PIDFILE="$ROOT/.sovereign-caddy.pid"
LOG="$DEPLOY/caddy.log"

say() { echo "[sovereign] $*"; }

caddy_pid() {
  # pid launchd si chargé, sinon pidfile, sinon pgrep
  local p
  p="$(launchctl list 2>/dev/null | awk -v l="$LABEL" '$3==l{print $1}' | head -1)"
  [ -n "$p" ] && { echo "$p"; return; }
  [ -f "$PIDFILE" ] && cat "$PIDFILE" 2>/dev/null && return
  pgrep -f "caddy run" 2>/dev/null | head -1 || true
}
caddy_running() {
  # v190 — health-check HTTP prioritaire (le pid peut être un process session hors launchd)
  curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" && return 0
  local p; p="$(caddy_pid)"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null
}

funnel_url() {
  tailscale funnel status --json 2>/dev/null | python3 -c "
import json,sys
try:
    d=json.load(sys.stdin)
    web=d.get('Web') or {}
    k=list(web.keys())
    print('https://' + k[0].split(':')[0] if k else '')
except Exception:
    print('')" || true
}

install_plist() {
  mkdir -p "$LAUNCH_AGENTS"
  cp "$PLIST_SRC" "$PLIST_DST"
}

launchd_loaded() { launchctl list 2>/dev/null | awk -v l="$LABEL" '$3==l{found=1} END{exit !found}'; }

start_caddy() {
  # v190 — si le projet vit sur un volume amovible (/Volumes/...), les jobs launchd du domaine
  # user n'y ont PAS accès (TCC Full Disk Access non hérité -> EPERM, crash-loop exit 78/126) :
  # on saute launchd et on lance caddy en mode session (process direct, pidfile), lancé depuis
  # un contexte avec FDA (Terminal/Vibe). Sinon, launchd KeepAlive comme avant.
  if [[ "$ROOT" == /Volumes/* ]]; then
    say "ROOT=$ROOT sur volume amovible — launchd inutilisable (TCC), mode session direct"
    rm -f "$PLIST_DST" 2>/dev/null || true
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  elif launchd_loaded; then
    say "launchd: $LABEL déjà chargé"
  else
    install_plist
    launchctl bootstrap "gui/$(id -u)" "$PLIST_DST" 2>/dev/null && say "launchd: $LABEL démarré (KeepAlive)" || true
  fi
  sleep 1
  if ! caddy_running; then
    say "lancement direct de caddy (mode session, pidfile $PIDFILE)"
    DIST_DIR="$DIST" nohup "$CADDY" run --config "$DEPLOY/Caddyfile" >>"$LOG" 2>&1 < /dev/null &
    disown 2>/dev/null || true
    echo $! > "$PIDFILE"
  fi
  sleep 2
  curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/" || { say "ERREUR: caddy ne répond pas sur 127.0.0.1:$PORT — voir $LOG"; exit 1; }
  say "caddy actif (pid $(caddy_pid)) sur 127.0.0.1:$PORT"
}

stop_caddy() {
  if launchd_loaded; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload -w "$PLIST_DST" 2>/dev/null || true
    say "launchd: $LABEL déchargé"
  fi
  p="$(caddy_pid)"; [ -n "$p" ] && kill "$p" 2>/dev/null || true
  pkill -f "caddy run --config $DEPLOY/Caddyfile" 2>/dev/null || true
  rm -f "$PIDFILE"
}

# --- Démon de veille H24 (launchd com.nela.sentinel-daemon, KeepAlive) ---
DAEMON_LABEL="com.nela.sentinel-daemon"
DAEMON_PLIST_SRC="$DEPLOY/$DAEMON_LABEL.plist"
DAEMON_PLIST_DST="$LAUNCH_AGENTS/$DAEMON_LABEL.plist"
DAEMON_PIDFILE="$ROOT/.run/sentinel-daemon.pid"
DAEMON_LOG="$ROOT/logs/sentinel-daemon.log"

daemon_pid() {
  # v3.1.3 : pidfile UNIQUEMENT s'il est vivant (anti pidfile périmé), sinon pgrep réel
  local p pf
  p="$(launchctl list 2>/dev/null | awk -v l="$DAEMON_LABEL" '$3==l{print $1}' | head -1)"
  [ -n "$p" ] && { echo "$p"; return; }
  if [ -f "$DAEMON_PIDFILE" ]; then
    pf="$(cat "$DAEMON_PIDFILE" 2>/dev/null)"
    if [ -n "$pf" ] && kill -0 "$pf" 2>/dev/null; then echo "$pf"; return; fi
  fi
  pgrep -f "sentinel\.py" 2>/dev/null | head -1 || true
}
daemon_running() {
  local p; p="$(daemon_pid)"; [ -n "$p" ] && kill -0 "$p" 2>/dev/null
}

daemon_start() {
  mkdir -p "$LAUNCH_AGENTS" "$ROOT/.run" "$ROOT/logs"
  cp "$DAEMON_PLIST_SRC" "$DAEMON_PLIST_DST"
  # v3.1.0 : vrai enregistrement launchd — bootstrap gui/<uid> + kickstart -k (KeepAlive).
  launchctl bootout "gui/$(id -u)/$DAEMON_LABEL" 2>/dev/null || true
  if launchctl bootstrap "gui/$(id -u)" "$DAEMON_PLIST_DST" 2>/dev/null; then
    launchctl kickstart -k "gui/$(id -u)/$DAEMON_LABEL" 2>/dev/null || true
    say "launchd: $DAEMON_LABEL bootstrapé + kickstart (RunAtLoad+KeepAlive)"
  else
    say "launchd bootstrap refusé (TCC sur volume externe ?) — fallback session directe"
  fi
  sleep 4
  # si launchd n'a pas pu lancer (TCC / volume amovible), fallback session avec caffeinate
  if ! daemon_running; then
    launchctl bootout "gui/$(id -u)/$DAEMON_LABEL" 2>/dev/null || true
    nohup bash "$ROOT/scripts/run-sentinel-daemon.sh" >>"$DAEMON_LOG" 2>&1 < /dev/null &
    disown 2>/dev/null || true
    echo $! > "$DAEMON_PIDFILE"
    sleep 3
  fi
  if daemon_running; then
    local lp; lp="$(launchctl list 2>/dev/null | awk -v l="$DAEMON_LABEL" '$3==l{print $1}' | head -1)"
    say "démon sentinel H24: ACTIF pid=$(daemon_pid) launchd_pid=${lp:-n/a} (log: $DAEMON_LOG)"
  else
    say "ERREUR: démon non démarré — voir $DAEMON_LOG"; exit 1
  fi
}

daemon_stop() {
  launchctl bootout "gui/$(id -u)/$DAEMON_LABEL" 2>/dev/null || true
  local p; p="$(daemon_pid)"
  [ -n "$p" ] && kill "$p" 2>/dev/null || true
  pkill -f "run-sentinel-daemon.sh" 2>/dev/null || true
  pkill -f "sentinel\.py" 2>/dev/null || true
  rm -f "$DAEMON_PIDFILE"
  say "démon sentinel H24: ARRÊTÉ"
}

daemon_status() {
  if daemon_running; then
    local p up
    p="$(daemon_pid)"
    up="$(ps -o etime= -p "$p" 2>/dev/null | tr -d ' ')"
    say "daemon: ACTIF pid=$p uptime=${up:-?} (launchd KeepAlive: $(launchctl list 2>/dev/null | awk -v l="$DAEMON_LABEL" '$3==l{print "chargé"; exit}'))"
  else
    say "daemon: ARRÊTÉ"
  fi
  # v3.1.3 : diagnostic TCC explicite — launchd refuse d'exécuter depuis /Volumes (exit 78 EX_CONFIG)
  local lp78
  lp78="$(launchctl list 2>/dev/null | awk -v l="$DAEMON_LABEL" '$3==l{print $2}' | head -1)"
  if [ "$lp78" = "78" ] || { launchctl print "gui/$(id -u)/$DAEMON_LABEL" 2>&1 | grep -q "last exit status = 78"; }; then
    say "TCC: launchd exit 78 (EX_CONFIG) sur /Volumes/$... — /bin/bash sans Accès complet au disque ; la boucle de session supervisée a pris le relais (pid $(daemon_pid))"
  fi
  # v3.1.3 : anti-doublon — un seul watchdog + un seul worker sentinel (pidfiles .run/*.pid + pgrep)
  local n_watch n_work
  n_watch="$(pgrep -fc 'watchdog|run-sentinel-daemon' 2>/dev/null || echo 0)"
  n_work="$(pgrep -fc 'sentinel\.py' 2>/dev/null || echo 0)"
  say "pidfiles .run: $(ls "$ROOT"/.run/*.pid 2>/dev/null | xargs -n1 basename 2>/dev/null | tr '\n' ' ')"
  say "watchdogs actifs: $n_watch — workers sentinel actifs: $n_work $([ "$n_watch" -gt 1 ] && echo '⚠ DOUBLON WATCHDOG' || true)$([ "$n_work" -gt 1 ] && echo '⚠ DOUBLON WORKER' || echo '(OK, pas de doublon)')"
  if [ -f "$ROOT/scan_heartbeat.json" ]; then
    python3 - "$ROOT/scan_heartbeat.json" <<'PY' || true
import json, sys, datetime
try:
    hb = json.load(open(sys.argv[1]))
    last = hb.get("last_scan", "?")
    age = ""
    try:
        t = datetime.datetime.fromisoformat(last.replace("Z", "+00:00"))
        age = f" (il y a {int((datetime.datetime.now(datetime.timezone.utc)-t).total_seconds())}s)"
    except Exception: pass
    print(f"[sovereign] daemon dernier cycle: last_scan={last}{age} events_total={hb.get('events_total')} agent={hb.get('agent')}")
except Exception as e:
    print(f"[sovereign] scan_heartbeat.json illisible: {e}")
PY
  else
    say "scan_heartbeat.json: absent (aucun cycle exécuté)"
  fi
}

case "${1:-status}" in
  start)
    [ -n "$CADDY" ] || { say "ERREUR: caddy introuvable — installer avec: brew install caddy"; exit 1; }
    command -v tailscale >/dev/null 2>&1 || { say "ERREUR: tailscale introuvable"; exit 1; }
    say "build du frontend (npm run build dans v2/web)..."
    (cd "$WEB" && npm run build) || { say "ERREUR: build échoué"; exit 1; }
    [ -d "$DIST" ] || { say "ERREUR: $DIST absent après build"; exit 1; }
    start_caddy
    say "activation Tailscale Funnel (--bg $PORT)..."
    tailscale funnel --bg "$PORT" >/dev/null 2>&1 || tailscale funnel "$PORT" >/dev/null 2>&1 || say "Funnel déjà actif ou à activer dans l'admin Tailscale (Funnel opt-in)"
    sleep 1
    say "URL publique Funnel: $(funnel_url || echo '(voir: tailscale funnel status)')"
    say "OK — http://127.0.0.1:$PORT en local, et https://<machine>.ts.net via Funnel. GitHub Pages inchangé."
    ;;
  lan-only)
    say "coupure du Funnel (le dashboard reste servi en LAN / ts.net via Caddy sur 127.0.0.1:$PORT)"
    tailscale funnel reset >/dev/null 2>&1 || true
    if caddy_running; then say "Funnel OFF. Caddy: ACTIF (pid $(caddy_pid)) — mode LAN/Air-Gap."; else say "Funnel OFF. Caddy: ARRÊTÉ."; fi
    ;;
  stop)
    stop_caddy
    tailscale funnel reset >/dev/null 2>&1 || true
    say "Funnel OFF. Hébergement souverain stoppé. GitHub Pages inchangé."
    ;;
  status)
    if caddy_running; then say "caddy: ACTIF pid=$(caddy_pid) sur 127.0.0.1:$PORT (root=$DIST, launchd KeepAlive)"; else say "caddy: ARRÊTÉ"; fi
    u="$(funnel_url)"; [ -n "$u" ] && say "funnel: ACTIF $u" || say "funnel: OFF"
    daemon_status
    if [ -f "$DIST/loom_data.json" ]; then
      mtime="$(date -r "$DIST/loom_data.json" '+%Y-%m-%d %H:%M:%S')"
      n="$(python3 -c "import json;print(len(json.load(open('$DIST/loom_data.json'))))" 2>/dev/null || echo '?')"
      say "dist/loom_data.json: modifié $mtime — $n événement(s)"
    else
      say "dist/loom_data.json: absent (build pas encore fait)"
    fi
    ;;
  deploy)
    # release complète : bump de version -> build -> Caddy+Funnel -> commit + tag git vX.Y.Z
    say "bump de version (patch)..."
    bash "$ROOT/scripts/bump-version.sh" patch
    "$0" start
    VER="$(python3 -c "import json;print(json.load(open('$WEB/package.json'))['version'])")"
    git -C "$ROOT" add -A 2>/dev/null || true
    git -C "$ROOT" commit -m "🔖 release v$VER" >/dev/null 2>&1 || say "(commit rien à committer ou non autorisé)"
    git -C "$ROOT" tag -a "v$VER" -m "release v$VER" 2>/dev/null || true
    say "release v$VER terminée (tag v$VER)."
    ;;
  clean-audit)
    # supprime la page d'audit statique générée après validation externe
    if [ -f "$DIST/audit.html" ]; then
      rm -f "$DIST/audit.html"
      say "audit supprimé: $DIST/audit.html"
    else
      say "aucun audit présent ($DIST/audit.html)"
    fi
    ;;
  daemon-start)   daemon_start ;;
  daemon-stop)    daemon_stop ;;
  daemon-restart) daemon_stop; sleep 2; daemon_start ;;
  daemon-logs)    say "--- 40 dernières lignes de $DAEMON_LOG ---"; tail -n 40 "$DAEMON_LOG" 2>/dev/null || say "(log absent)" ;;
  verify-contract)
    # v3.2.0 : arbitre formel FROID (doctrine IASN, sans token LLM) — 8 invariants sur
    # loom.db + dist/loom_data.json, spec Lean 4 dans specs/loom_invariants.lean.
    PY="$(command -v python3 || true)"
    say "arbitre formel: sentinel/formal_contract.py (spec: specs/loom_invariants.lean)"
    "$PY" "$ROOT/sentinel/formal_contract.py"
    ;;
  *)
    echo "usage: $0 {start|lan-only|stop|status|clean-audit|deploy|verify-contract|daemon-start|daemon-stop|daemon-restart|daemon-logs}"; exit 2;;
esac
