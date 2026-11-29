#!/usr/bin/env python3
"""
Sentinel - Agent de veille technologique pour Cortex Loom
Version backend FastAPI local (Mac), avec analyse par LLM local outillé.

- Analyse "Pharmakon v117" réalisée par un modèle Ollama local (hermes3:8b par
  défaut), outillé pour la recherche web (web_search / fetch_url), avec un
  focus sur l'étude AI2027 (https://ai2027.com).
- Envoi idempotent au backend (upsert par id stable côté serveur).
- Fallback local atomique + verrouillé si le backend est indisponible.
"""
import hashlib
import json
import os
import re
import signal
import sys
import time
import datetime
import random
import logging
import threading
import zlib
from typing import List, Dict, Any, Optional
from pathlib import Path

# Configuration du logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.FileHandler("sentinel.log", encoding='utf-8'),
        logging.StreamHandler()
    ]
)
logger = logging.getLogger(__name__)

from dotenv import load_dotenv
load_dotenv()

# --- Configuration ---
BACKEND_URL = os.environ.get("BACKEND_URL", "http://localhost:8000/api/data")
# V2.9 : ingestion DELTA vers le serveur Node (loom.db SQLite+vecteurs) en priorité, fallback backend Python
EVENTS_URL = os.environ.get("EVENTS_URL", "http://127.0.0.1:8787/api/events")
# /api/events (et PAS /api/data) : renvoie les événements BRUTS (catégories emoji), pas l'enveloppe mappée
DATA_V2_URL = os.environ.get("DATA_V2_URL", "http://127.0.0.1:8787/api/events")
PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOCAL_DATA_FILE = os.environ.get("LOCAL_DATA_FILE", str(PROJECT_ROOT / "loom_data.json"))
SCAN_INTERVAL = int(os.environ.get("SCAN_INTERVAL", 3600))

VERSION = "v188"

# LLM local (Ollama) outillé
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "llama3.1:8b")
OLLAMA_FALLBACK_MODELS = [m for m in os.environ.get("OLLAMA_FALLBACK_MODELS", "qwen3:8b").split(",") if m]
# v3.1.0 : moteur d'inférence natif Apple Silicon — MLX (mlx_lm.server, mémoire unifiée Metal)
# prioritaire, repli transparent sur Ollama si MLX n'est pas actif.
MLX_URL = os.environ.get("MLX_URL", "http://127.0.0.1:8080/v1")


def _mlx_ok() -> bool:
    try:
        import requests
        r = requests.get(f"{MLX_URL}/models", timeout=(3, 5))
        return bool(r.ok)
    except Exception:
        return False


LLM_BACKEND = "mlx-metal" if _mlx_ok() else "ollama"
LLM_LAT_MS = []  # latences d'inférence du cycle (ms), moyenne publiée dans le heartbeat

# =====================================================================
# v3.1.2 — WATCHDOG INTERNE + ISOLEMENT DES INFÉRENCES + GARDE PRÉ-CYCLE
#   - beat() : heartbeat .run/heartbeat.ts (timestamp Unix à chaque étape clé),
#     jamais bloquant (thread daemon) pour ne pas figer le worker sur un disque en veille ;
#   - _isolated_call() : inférence/vectorisation dans un sous-processus isolé, timeout dur
#     au niveau OS puis SIGKILL sur le process group (zéro deadlock natif C++/Metal) ;
#   - pre_cycle_guard() : disque externe + réseau DarkWake + sonde de réveil Metal.
# =====================================================================
RUN_DIR = PROJECT_ROOT / ".run"
HEARTBEAT_FILE = RUN_DIR / "heartbeat.ts"
INFERENCE_TIMEOUT_S = int(os.environ.get("INFERENCE_TIMEOUT_S", "150"))  # v3.1.3 : timeout dur 150 s par appel d'inférence (Ollama peut approcher 88 s sur articles longs) ; le Watchdog global reste à 480 s
INFERENCE_WORKER = str(Path(__file__).resolve().parent / "inference_isolated.py")
_BEAT_LOCK = threading.Lock()


def beat(stage: str = "") -> None:
    """Écrit le timestamp Unix courant dans .run/heartbeat.ts (atomique : tmp + rename).
    JAMAIS bloquant : si le disque externe est en veille, l'écriture part dans un thread
    daemon et le worker continue — c'est le watchdog externe qui décidera du kill."""
    ts = str(int(time.time()))
    if not _BEAT_LOCK.acquire(blocking=False):
        return  # écriture précédente encore coincée (disque en veille) : on ne s'empile pas
    def _w():
        try:
            RUN_DIR.mkdir(parents=True, exist_ok=True)
            tmp = RUN_DIR / "heartbeat.tmp"
            tmp.write_text(ts, encoding="utf-8")
            os.replace(tmp, HEARTBEAT_FILE)
        except Exception:
            pass
        finally:
            _BEAT_LOCK.release()
    threading.Thread(target=_w, daemon=True).start()


def _isolated_call(job: Dict[str, Any]) -> Dict[str, Any]:
    """Exécute un appel d'inférence/vectorisation dans un sous-processus isolé
    (inference_isolated.py). Timeout dur au niveau OS : kill_timeout secondes, puis
    SIGKILL sur tout le process group — un blocage natif C++/Metal ne peut plus figer
    le démon principal."""
    import subprocess
    import tempfile
    kill_timeout = float(job.get("kill_timeout", INFERENCE_TIMEOUT_S))
    fd, job_path = tempfile.mkstemp(prefix="sentinel-job-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(job, f, ensure_ascii=False)
        beat("inference_start")
        proc = subprocess.Popen(
            [sys.executable, INFERENCE_WORKER, job_path],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            out, _ = proc.communicate(timeout=kill_timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            try:
                proc.communicate(timeout=5)
            except Exception:
                pass
            beat("inference_killed")
            logger.error(f"[ISOLATION] appel d'inférence tué par SIGKILL après {kill_timeout:.0f}s (blocage natif C++/Metal)")
            raise TimeoutError(f"inférence isolée > {kill_timeout:.0f}s (SIGKILL)")
        beat("inference_done")
        try:
            res = json.loads(out.decode("utf-8", "replace").strip().splitlines()[-1])
        except Exception:
            raise RuntimeError("worker d'inférence: sortie illisible")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "worker d'inférence en échec")
        return res
    finally:
        try:
            os.unlink(job_path)
        except OSError:
            pass


# --- Garde pré-cycle post-réveil (v3.1.2) ---

def guard_run_dir(max_wait_s: float = 120.0, step_s: float = 10.0) -> bool:
    """Disque externe en sortie de veille : attendre que .run soit monté ET inscriptible
    (boucle avec backoff de 10 s, jusqu'à 120 s) avant d'ouvrir SQLite ou d'appeler le modèle."""
    deadline = time.time() + max_wait_s
    while True:
        try:
            RUN_DIR.mkdir(parents=True, exist_ok=True)
            probe = RUN_DIR / ".wtest"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink()
            beat("run_dir_ok")
            return True
        except Exception as e:
            if time.time() >= deadline:
                logger.error(f"[GUARD] .run non inscriptible après {max_wait_s:.0f}s ({e}) — cycle en mode dégradé")
                return False
            logger.warning(f"[GUARD] .run non inscriptible ({e}) — disque externe en veille ? retry dans {step_s:.0f}s")
            time.sleep(step_s)


def guard_network(timeout_s: float = 3.0) -> bool:
    """Test réseau NON BLOQUANT (timeout court 3 s). En DarkWake sans interface réseau active :
    heartbeat + log [DARKWAKE] + sleep 60 s, au lieu d'échouer en cascade sur les flux RSS."""
    import requests as _rq

    def _check() -> bool:
        try:
            r = _rq.get("https://www.google.com/generate_204", timeout=(timeout_s, timeout_s))
            return r.status_code == 204
        except Exception:
            return False

    ok = _check()
    if not ok:
        beat("darkwake")
        logger.warning("[DARKWAKE] Réseau indisponible, attente réveil")
        time.sleep(60)  # veille/réveil macOS : on ne fait PAS échouer le cycle en cascade
        ok = _check()
    _LAST_NET_CHECK[0] = time.time()
    _LAST_NET_CHECK[1] = ok
    return ok


def _ensure_ollama_running(max_wait_s: float = 60.0) -> bool:
    """Redémarre proprement le serveur d'inférence local Ollama s'il ne répond plus
    (launchd com.ollama.serve, sinon `ollama serve` en arrière-plan)."""
    import subprocess as _sp

    def _ok() -> bool:
        try:
            import requests
            return requests.get(f"{OLLAMA_URL}/api/tags", timeout=(3, 5)).ok
        except Exception:
            return False

    if _ok():
        return True
    logger.warning("[GUARD] Ollama ne répond pas — redémarrage du serveur d'inférence local")
    try:
        _sp.run(["launchctl", "kickstart", "-k", f"gui/{os.getuid()}/com.ollama.serve"],
                capture_output=True, timeout=15)
    except Exception:
        pass
    deadline = time.time() + max_wait_s
    while time.time() < deadline:
        if _ok():
            logger.info("[GUARD] Ollama redémarré (launchd kickstart)")
            return True
        time.sleep(5)
    try:
        with open(os.devnull, "w") as dn:
            _sp.Popen(["ollama", "serve"], stdout=dn, stderr=dn, start_new_session=True)
    except Exception:
        pass
    deadline = time.time() + max_wait_s
    while time.time() < deadline:
        if _ok():
            logger.info("[GUARD] Ollama redémarré (ollama serve)")
            return True
        time.sleep(5)
    return False


def _probe_llm_backend(timeout_s: float = 15.0) -> bool:
    """Sonde de réveil Metal : requête de santé MINIMALE (max_tokens: 1) au backend actif,
    timeout strict 15 s. True si le contexte GPU répond après la veille."""
    try:
        backend = "mlx" if LLM_BACKEND == "mlx-metal" else "ollama"
        url = MLX_URL if backend == "mlx" else OLLAMA_URL
        job = {"kind": "chat", "backend": backend, "url": url, "model": OLLAMA_MODEL,
               "messages": [{"role": "user", "content": "ping"}], "max_tokens": 1,
               "read_timeout": timeout_s, "kill_timeout": timeout_s + 5}
        _isolated_call(job)
        return True
    except Exception as e:
        logger.warning(f"[GUARD] sonde inférence {LLM_BACKEND} KO (>{timeout_s:.0f}s) : {e}")
        return False


def guard_inference_backend(probe_timeout_s: float = 15.0) -> str:
    """Sonde de réveil du backend d'inférence local (MLX/Metal <-> Ollama), max_tokens=1,
    timeout strict 15 s. Si le contexte GPU Metal ne répond pas après la veille :
    redémarrage propre du serveur local, sinon bascule immédiate sur l'autre backend."""
    global LLM_BACKEND
    beat("metal_probe_start")
    for attempt in range(2):
        if _probe_llm_backend(probe_timeout_s):
            beat("metal_probe_ok")
            logger.info(f"[GUARD] sonde de réveil OK (backend={LLM_BACKEND})")
            return LLM_BACKEND
        logger.warning(f"[GUARD] backend {LLM_BACKEND} sans réponse après veille — tentative {attempt + 1}/2 (restart/bascule)")
        _ensure_ollama_running()
        if LLM_BACKEND == "mlx-metal":
            LLM_BACKEND = "ollama"      # bascule MLX -> Ollama
        elif _mlx_ok():
            LLM_BACKEND = "mlx-metal"    # bascule Ollama -> MLX si disponible
    if not _probe_llm_backend(probe_timeout_s):
        beat("metal_probe_ko")
        logger.error("[GUARD] aucun backend d'inférence local ne répond — mode dégradé heuristique pour ce cycle")
        return "degraded"
    beat("metal_probe_ok")
    logger.info(f"[GUARD] bascule de backend effectuée (backend={LLM_BACKEND})")
    return LLM_BACKEND


def pre_cycle_guard() -> None:
    """v3.1.2 — garde exécutée au début de CHAQUE cycle, AVANT d'ouvrir SQLite / d'appeler
    le modèle local : 1) .run monté + inscriptible (backoff 10 s, max 120 s) ;
    2) réseau non bloquant (3 s ; DarkWake -> heartbeat + sleep 60 s) ;
    3) sonde de réveil Metal du backend d'inférence (max_tokens=1, timeout strict 15 s)."""
    beat("cycle_guard_start")
    guard_run_dir()
    guard_network()
    guard_inference_backend()


def _llm_json_chat(model: str, messages: List[Dict[str, Any]]):
    """Chat JSON sans outils : MLX (Metal) si dispo, sinon Ollama (format json forcé).
    v3.1.2 : chaque appel passe par _isolated_call (sous-processus isolé, timeout dur
    90 s, SIGKILL en cas de dépassement). Retourne (content, latence_ms)."""
    import time as _t
    t0 = _t.time()
    if LLM_BACKEND == "mlx-metal":
        try:
            job = {"kind": "chat", "backend": "mlx", "url": MLX_URL, "model": model,
                   "messages": messages, "json_mode": True, "read_timeout": INFERENCE_TIMEOUT_S}
            res = _isolated_call(job)
            ms = res.get("ms") or int((_t.time() - t0) * 1000)
            LLM_LAT_MS.append(ms)
            return (res["json"].get("choices") or [{}])[0].get("message", {}).get("content", ""), ms
        except Exception as e:
            globals()["LLM_BACKEND"] = "ollama"
            logger.warning(f"[LLM] MLX indisponible ({e}) — bascule transparente sur Ollama")
    resp = _ollama_chat(model, messages, with_tools=False, json_mode=True)
    ms = int((_t.time() - t0) * 1000)
    LLM_LAT_MS.append(ms)
    return (resp.get("message", {}) or {}).get("content", ""), ms
ANALYSIS_MODE = os.environ.get("ANALYSIS_MODE", "llm")  # "llm" ou "simulate"
MAX_TOOL_ITERATIONS = int(os.environ.get("MAX_TOOL_ITERATIONS", "4"))

# Focus recherche : étude AI2027
AI2027_URLS = ["https://ai2027.com/", "https://ai2027.com/scenarios/"]

# --- Identifiant stable (même recette que backend/models.compute_event_id) ---
def compute_event_id(label: str, year: float, whoWhat: Optional[str] = None) -> str:
    key = f"{(label or '').strip().lower()}|{round(float(year), 2)}|{(whoWhat or '').strip().lower()}"
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]


import html as _html

def clean_text(t: Optional[str]) -> str:
    """Supprime le HTML brut (RSS Google News en embarque) et normalise les espaces."""
    if not t:
        return ""
    t = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", t)
    t = re.sub(r"<[^>]+>", " ", t)
    t = _html.unescape(t)
    return re.sub(r"\s+", " ", t).strip()


# --- Matrice heuristique par défaut ---
DEFAULT_MATRIX = {
    "🔴 RÉSEAU": {
        "convergences": "Hyperconnectivité + Décentralisation + Vitesse",
        "grand_filter": "Risque de surveillance de masse vs Outil d'émancipation globale."
    },
    "🟡 HARDWARE": {
        "convergences": "Loi de Moore + Efficacité Énergétique + Nouveaux Matériaux",
        "grand_filter": "Dépendance critique aux terres rares et à la chaîne logistique."
    },
    "🔵 COGNITION": {
        "convergences": "Algorithmes + Big Data + Sciences Cognitives",
        "grand_filter": "Alignement des valeurs de l'IA avec la survie humaine."
    },
    "🟢 BIOTECH": {
        "convergences": "Génétique + IA + Nanotechnologies",
        "grand_filter": "Démocratisation des pathogènes vs Guérison universelle."
    },
    "🟣 ESPACE": {
        "convergences": "Propulsion + Robotique + IA",
        "grand_filter": "Colonisation multi-planétaire vs Épuisement des ressources terrestres."
    },
    "☢️ ENTROPIE": {
        "convergences": "Complexité systémique + Fragilité des infrastructures",
        "grand_filter": "Effondrement en cascade des systèmes interconnectés."
    },
    "🏛️ POLITIQUE": {
        "convergences": "Législation + Technologie + Société Civile",
        "grand_filter": "Incapacité des institutions lentes à gérer l'accélération technologique."
    },
    "✨ NOOSPHÈRE": {
        "convergences": "Conscience collective + Internet + Mémétique",
        "grand_filter": "Infobésité et désinformation noyant la sagesse collective."
    },
    "🔮 IMAGINAIRE": {
        "convergences": "Fiction + Réalité + Anticipation",
        "grand_filter": "La fiction comme prophétie auto-réalisatrice ou avertissement ignoré."
    },
    "⚪ SINGULARITÉ": {
        "convergences": "IA Forte + Nanotech + Bio-ingénierie",
        "grand_filter": "Obsolescence de l'espèce biologique humaine."
    }
}


def categorize_text(text: str) -> str:
    """Classifie un texte en fonction de mots-clés."""
    text = text.lower()
    if "noosphere" in text or "teilhard" in text or "kardashev" in text:
        return "✨ NOOSPHÈRE"
    if any(k in text for k in ["cve", "zero-day", "0-day", "faille", "ransomware", "cyberattaque", "malware",
                               "hack", "ddos", "panne", "outage", "indisponible", "incident majeur",
                               "microsoft", "azure", "microsoft 365", "windows", "datacenter", "cloud majeur"]):
        return "☠️ RISQUES CYBER"
    if any(k in text for k in ["climat", "réchauffement", "changement climatique", "biodiversité", "biodiversity",
                               "extinction", "giec", "ipcc", "ipbes", "copernicus", "température", "degrés", "anomalie thermique", "iucn", "liste rouge", "carbone", "émissions",
                               "co2", "méthane", "methane", "effet de serre", "serre", "glacier", "banquise",
                               "antark", "antarctique", "groenland", "corail", "coraux", "blanchissement",
                               "déforestation", "forêt", "amazonie", "amazon", "sécheresse", "inondation",
                               "canicule", "séisme", "tsunami", "ouragan", "cyclone", "tempête", "montée des eaux",
                               "niveau de la mer", "permafrost", "pergélisol", "couche d'ozone", "protole de montréal",
                               "protocole de montréal", "accord de paris", "cop21", "cop26", "cop27", "cop28", "cop29", "cop30",
                               "greehouse", "global warming", "climate change", "espèces menacées", "extinction de masse"]):
        return "🌡️ CLIMAT"
    if any(k in text for k in ["quantum", "chip", "gpu", "hardware", "moore", "nvidia"]):
        return "🟡 HARDWARE"
    if any(k in text for k in ["gpt", "model", "reasoning", "agi", "cognitive", "openai", "anthropic", "ai2027"]):
        return "🔵 COGNITION"
    if any(k in text for k in ["dna", "crispr", "biotech", "neuralink", "organoid"]):
        return "🟢 BIOTECH"
    if any(k in text for k in ["space", "rocket", "mars", "starship", "spacex"]):
        return "🟣 ESPACE"
    if any(k in text for k in ["risk", "danger", "regulation", "bias", "threat", "law", "doomsday"]):
        return "☢️ ENTROPIE"
    return "🔴 RÉSEAU"


# =====================================================================
# OUTILS DE RECHERCHE WEB (pour le LLM local)
# =====================================================================

def web_search(query: str, max_results: int = 6) -> List[Dict[str, str]]:
    """Recherche web sans clé API : Bing RSS en premier, DuckDuckGo HTML en secours."""
    import requests
    import feedparser
    q = query.strip()
    # 1) Bing RSS
    try:
        rss = f"https://www.bing.com/search?q={requests.utils.quote(q)}&format=rss"
        resp = requests.get(rss, timeout=(8, 20), headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        feed = feedparser.parse(resp.content)
        results = []
        for e in feed.entries[:max_results]:
            results.append({
                "title": getattr(e, "title", ""),
                "url": getattr(e, "link", ""),
                "snippet": re.sub(r"<[^>]+>", "", getattr(e, "summary", ""))[:300],
            })
        if results:
            return results
    except Exception as e:
        logger.warning(f"[TOOL] Bing RSS en échec ({e}), fallback DuckDuckGo")
    # 2) DuckDuckGo HTML
    try:
        resp = requests.post(
            "https://html.duckduckgo.com/html/",
            data={"q": q}, timeout=(8, 20), headers={"User-Agent": "Mozilla/5.0"}
        )
        resp.raise_for_status()
        titles = re.findall(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', resp.text)
        snippets = re.findall(r'class="result__snippet"[^>]*>(.*?)</a>', resp.text, re.S)
        results = []
        for i, (url, title) in enumerate(titles[:max_results]):
            results.append({
                "title": re.sub(r"<[^>]+>", "", title),
                "url": url,
                "snippet": re.sub(r"<[^>]+>", "", snippets[i])[:300] if i < len(snippets) else "",
            })
        return results
    except Exception as e:
        logger.warning(f"[TOOL] DuckDuckGo en échec ({e}), fallback Google News RSS")
    # 3) Google News RSS (avec pacing anti-429) : dernier recours, source de corroboration média
    try:
        url = f"https://news.google.com/rss/search?q={requests.utils.quote(q)}&hl=fr&gl=FR&ceid=FR:fr"
        content = _fetch_rss_content(url)
        feed = feedparser.parse(content)
        results = [{
            "title": getattr(e, "title", ""),
            "url": getattr(e, "link", ""),
            "snippet": re.sub(r"<[^>]+>", "", getattr(e, "summary", ""))[:300],
        } for e in feed.entries[:max_results]]
        if results:
            return results
    except Exception as e:
        logger.error(f"[TOOL] web_search en échec: {e}")
    return []


def fetch_url(url: str, max_chars: int = 6000) -> str:
    """Récupère le texte brut d'une page (tronqué)."""
    import requests
    try:
        resp = requests.get(url, timeout=(8, 20), headers={"User-Agent": "Mozilla/5.0 (CortexLoom Sentinel)"})
        resp.raise_for_status()
        text = resp.text[:200_000]
        text = re.sub(r"(?is)<(script|style|nav|footer|header)[^>]*>.*?</\1>", " ", text)
        text = re.sub(r"<[^>]+>", " ", text)
        text = re.sub(r"\s+", " ", text).strip()
        return text[:max_chars]
    except Exception as e:
        return f"ERREUR fetch_url: {e}"


_LAST_NET_CHECK = [0.0, True]


def internet_ok() -> bool:
    """Sonnerie réseau rapide (cache 60 s). False = coupure : le factcheck ne peut plus
    corroborer, et la veille LLM ne doit PAS tourner (ses outils web échouent -> il hallucine)."""
    import requests as _rq
    now = time.time()
    if now - _LAST_NET_CHECK[0] < 60:
        return _LAST_NET_CHECK[1]
    try:
        r = _rq.get("https://www.google.com/generate_204", timeout=(5, 8))
        ok = (r.status_code == 204)
    except Exception:
        ok = False
    _LAST_NET_CHECK[0] = now
    _LAST_NET_CHECK[1] = ok
    return ok


OLLAMA_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Recherche web. Retourne une liste de résultats (title, url, snippet).",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Requête de recherche"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_url",
            "description": "Récupère le texte d'une page web (tronqué à ~6000 caractères).",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string", "description": "URL à récupérer"}},
                "required": ["url"],
            },
        },
    },
]

SYSTEM_PROMPT = """Tu es le veilleur du projet Cortex Loom (persona : lucide, ironique, philosophie "Pharmakon").

Mission : pour l'événement fourni, faire une recherche web rapide puis produire une analyse selon la grille v117 :
1. s_curve_phase : entier 1-5 (1=début lent, 2=croissance, 3=accélération, 4=maturité, 5=plateau/singularité)
2. pharmakon_remedy_percent : entier 0-100 (% remède : abondance, guérison, maîtrise)
3. pharmakon_poison_percent : entier 0-100, EXACTEMENT égal à 100 - pharmakon_remedy_percent
4. convergences : liens avec d'autres domaines (IA, bio, espace, réseau...)
5. grand_filter_analysis : impact sur la survie de l'humanité (Grand Filtre)
6. final_note : une phrase d'humour noir, élégante et désabusée

Règles :
- Utilise les outils web_search / fetch_url pour vérifier et sourcer l'événement.
- FOCUS PRIORITAIRE : l'étude AI2027 (https://ai2027.com) — croise avec ai2027.com quand le sujet s'y prête (scénarios 2027, course à l'AGI, compute, autonomie des agents).
- Réponds UNIQUEMENT avec un objet JSON valide (sans markdown, sans explication) contenant exactement les 6 champs ci-dessus.
"""

# --- PROMPT DE VEILLE ÉDITABLE depuis le dashboard (onglet FILTRE MÉMÉTIQUE → encard) ---
# Écrit dans agent_prompt.txt à la racine du dépôt, relu à CHAQUE cycle (~5 min) :
#  - il est injecté dans le system prompt de l'analyse LLM (research_and_analyze)
#  - la section optionnelle [MOTS-CLÉS À EXCLURE] (si présente) alimenterait le fact-check ;
#    le filtrage hors-sujet repose surtout sur la corroboration par sources de confiance (TRUSTED_SOURCES)
PROMPT_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agent_prompt.txt")


def load_custom_prompt() -> Optional[str]:
    try:
        with open(PROMPT_FILE, "r", encoding="utf-8") as f:
            t = f.read().strip()
        return t or None
    except Exception:
        return None


def load_exclude_keywords() -> list:
    """Mots-clés à exclure du fact-check : section [MOTS-CLÉS À EXCLURE] de agent_prompt.txt."""
    try:
        with open(PROMPT_FILE, "r", encoding="utf-8") as f:
            content = f.read()
        if "[MOTS-CLÉS À EXCLURE]" in content:
            section = content.split("[MOTS-CLÉS À EXCLURE]", 1)[1]
            section = section.split("[", 1)[0] if "[" in section else section
            return [ln.strip().lower().strip("-•* ") for ln in section.splitlines() if ln.strip() and not ln.strip().startswith("[")]
    except Exception:
        pass
    return []


def _ollama_chat(model: str, messages: List[Dict[str, Any]], with_tools: bool = True, json_mode: bool = False) -> Optional[Dict[str, Any]]:
    # v3.1.2/v3.1.3 : l'appel d'inférence est exécuté dans un sous-processus isolé — timeout dur
    # de 150 s par tentative (SIGKILL du process group en cas de dépassement, donc plus de
    # deadlock natif C++/Metal possible dans le démon principal) + 1 retry unique.
    last_err = None
    for attempt in range(2):
        try:
            job = {"kind": "chat", "backend": "ollama", "url": OLLAMA_URL, "model": model,
                   "messages": messages, "with_tools": with_tools, "json_mode": json_mode,
                   "tools": OLLAMA_TOOLS if with_tools else None,
                   "read_timeout": INFERENCE_TIMEOUT_S}
            res = _isolated_call(job)
            return res["json"]
        except Exception as e:
            last_err = e
            logger.warning(f"[OLLAMA] {model} tentative {attempt + 1}/2 en échec: {e}")
    raise last_err


def _execute_tool_call(call: Dict[str, Any]) -> str:
    fn = call.get("function", {})
    name = fn.get("name")
    try:
        args = fn.get("arguments")
        if isinstance(args, str):
            args = json.loads(args)
        args = args or {}
        if name == "web_search":
            return json.dumps(web_search(args.get("query", "")), ensure_ascii=False)
        if name == "fetch_url":
            return fetch_url(args.get("url", ""))
    except Exception as e:
        return json.dumps({"error": str(e)})
    return json.dumps({"error": f"outil inconnu: {name}"})


def _parse_analysis_json(content: str) -> Optional[Dict[str, Any]]:
    if not content:
        return None
    txt = content.strip()
    txt = re.sub(r"^```(?:json)?", "", txt).strip()
    txt = re.sub(r"```$", "", txt).strip()
    # Extraire le premier objet JSON du texte
    m = re.search(r"\{.*\}", txt, re.S)
    if not m:
        return None
    try:
        data = json.loads(m.group(0))
    except json.JSONDecodeError:
        return None
    try:
        # Compatibilité directive "RÔLE ET MISSION" : objets imbriqués pharmakon / s_curve / nela_action
        if "s_curve_phase" not in data and isinstance(data.get("s_curve"), dict):
            data["s_curve_phase"] = data["s_curve"].get("stage", 3)
        if "pharmakon_remedy_percent" not in data and isinstance(data.get("pharmakon"), dict):
            data["pharmakon_remedy_percent"] = data["pharmakon"].get("remedy_pct", 50)
        if not data.get("grand_filter_analysis") and data.get("nela_action"):
            data["grand_filter_analysis"] = data["nela_action"]
        phase = int(data.get("s_curve_phase", 3))
        phase = max(1, min(5, phase))
        remedy = int(data.get("pharmakon_remedy_percent", 50))
        remedy = max(0, min(100, remedy))
        out = {
            "s_curve_phase": phase,
            "pharmakon_remedy_percent": remedy,
            "pharmakon_poison_percent": 100 - remedy,  # un seul tirage : somme = 100
            "convergences": str(data.get("convergences", "")) or "Aucune convergence majeure détectée.",
            "grand_filter_analysis": str(data.get("grand_filter_analysis", "")) or "Impact systémique à surveiller.",
            "final_note": str(data.get("final_note", "")) or "Le futur est décidément mal écrit.",
        }
        # Schéma delta normalisé (prompt V2.9) : champs plats enrichis transmis tels quels
        for k in ("title", "source", "source_url", "date", "summary", "category",
                  "is_kinetic_signal", "impact_score", "remedy_text", "poison_text", "s_curve_label"):
            if data.get(k) is not None:
                out[k] = data[k]
        return out
    except Exception:
        return None


# Prompt V2.9 : 9 catégories normalisées sans emojis (l'UI gère les icônes) -> catégories internes emoji
NORMAL_CAT_TO_EMOJI = {
    "IA & Cognition": "🔵 COGNITION",
    "Entropie & Cyber": "☢️ ENTROPIE",
    "Industrie & Robots": "🤖 ROBOTIQUE",
    "Vivant & Santé": "🟢 BIOTECH",
    "Espace": "🟣 ESPACE",
    "Politique": "🏛️ POLITIQUE",
    "Noosphère & Réseaux": "✨ NOOSPHÈRE",
    "Horloge de l'Apocalypse": "⏰ HORLOGE",
    "Climat & Biodiversité": "🌡️ CLIMAT",
}


# v3.1.0 : canonisation des brins — toutes les variantes émises par le LLM local sont
# mappées sur les brins canoniques de The Loom (fin des pastilles parasites à 3 événements).
CAT_SYNONYMS = {
    "ia & cognition": "IA & Cognition", "ai safety & research": "IA & Cognition",
    "ai safety": "IA & Cognition", "cognition": "IA & Cognition", "recherche ia": "IA & Cognition",
    "infrastructures techniques": "Entropie & Cyber", "panne de service": "Entropie & Cyber",
    "outage": "Entropie & Cyber", "indisponibilité": "Entropie & Cyber",
    "email services (productivity tools)": "Entropie & Cyber", "email services": "Entropie & Cyber",
    "economie": "Politique", "economy": "Politique", "finance": "Politique",
    "industrie": "Industrie & Robots", "robotique": "Industrie & Robots",
    "santé": "Vivant & Santé", "sante": "Vivant & Santé", "médecine": "Vivant & Santé",
    "noosphère": "Noosphère & Réseaux", "noosphere": "Noosphère & Réseaux", "réseaux": "Noosphère & Réseaux",
    "climat": "Climat & Biodiversité", "biodiversité": "Climat & Biodiversité",
    "espace": "Espace", "fiction": "🔮 IMAGINAIRE", "imaginaire": "🔮 IMAGINAIRE",
}


def normalize_category(cat: Any) -> str:
    if not isinstance(cat, str) or not cat:
        return "🔴 RÉSEAU"
    if cat in NORMAL_CAT_TO_EMOJI:
        return NORMAL_CAT_TO_EMOJI[cat]
    # synonyme parasite -> catégorie canonique (puis emoji)
    syn = CAT_SYNONYMS.get(cat.strip().lower())
    if syn:
        return NORMAL_CAT_TO_EMOJI.get(syn, syn if any(ord(ch) > 0x2190 for ch in syn[:4]) else "🔴 RÉSEAU")
    # déjà une catégorie emoji (ou inconnue) : on garde tel quel si préfixe emoji, sinon défaut
    return cat if any(ord(ch) > 0x2190 for ch in cat[:4]) else "🔴 RÉSEAU"


# Clé canonique de catégorie : ramène emoji ("☠️ RISQUES CYBER") et plain ("Cyber") à la même forme,
# pour que events_similar compare correctement quelle que soit la source (API V2 mappée ou brute).
EMOJI_TO_PLAIN = {
    "🔵 COGNITION": "cognition", "⚪ SINGULARITÉ": "cognition", "☠️ RISQUES CYBER": "cyber", "☢️ ENTROPIE": "cyber",
    "🟢 BIOTECH": "vivant", "💊 MÉDECINE": "vivant", "🟣 ESPACE": "espace", "🟡 HARDWARE": "physique",
    "🤖 ROBOTIQUE": "physique", "🏛️ POLITIQUE": "politique", "⏰ HORLOGE": "horloge", "🔮 IMAGINAIRE": "fiction",
    "✨ NOOSPHÈRE": "réseau", "🔴 RÉSEAU": "réseau", "🌡️ CLIMAT": "climat",
}


_EMOJI_TO_PLAIN_LC = {k.lower(): v for k, v in EMOJI_TO_PLAIN.items()}


def cat_key(cat: Any) -> str:
    c = str(cat or "").strip().lower()
    if c in _EMOJI_TO_PLAIN_LC:
        return _EMOJI_TO_PLAIN_LC[c]
    for norm, emoji in NORMAL_CAT_TO_EMOJI.items():
        if c == norm.lower():
            return _EMOJI_TO_PLAIN_LC.get(emoji.lower(), norm.lower())
    return c


def research_and_analyze(title: str, summary: str, url: str, source: str) -> Optional[Dict[str, Any]]:
    """Agent de recherche : le LLM local explore le web (outils) puis produit l'analyse v117 en JSON."""
    user_msg = (
        f"Événement à analyser :\n"
        f"- Titre : {title}\n"
        f"- Résumé : {summary[:800]}\n"
        f"- URL : {url}\n"
        f"- Source : {source}\n\n"
        "Fais 1 à 3 recherches web ciblées (AI2027 en priorité si pertinent), puis réponds UNIQUEMENT "
        "avec le JSON d'analyse v117 (6 champs)."
    )
    custom = load_custom_prompt()
    system = SYSTEM_PROMPT + ("\n\n[PROMPT DE VEILLE PERSONNALISÉ — prioritaire, édité depuis le dashboard]\n" + custom if custom else "")
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user_msg},
    ]
    models = [OLLAMA_MODEL] + [m for m in OLLAMA_FALLBACK_MODELS if m != OLLAMA_MODEL]
    for model in models:
        try:
            for it in range(MAX_TOOL_ITERATIONS):
                last = it == MAX_TOOL_ITERATIONS - 1
                resp = _ollama_chat(model, messages, with_tools=not last, json_mode=last)
                msg = resp.get("message", {})
                tool_calls = msg.get("tool_calls") or []
                if tool_calls and not last:
                    messages.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": tool_calls})
                    for call in tool_calls:
                        result = _execute_tool_call(call)
                        tool_msg = {"role": "tool", "name": call.get("function", {}).get("name"), "content": result}
                        if call.get("id"):
                            tool_msg["tool_call_id"] = call["id"]
                        messages.append(tool_msg)
                    continue
                # Pas d'appel d'outil : le contenu doit être le JSON final
                return _parse_analysis_json(msg.get("content", ""))
            logger.warning(f"[LLM] {model}: nombre max d'itérations d'outils atteint, abandon")
        except Exception as e:
            logger.warning(f"[LLM] {model} indisponible/erreur: {e}")
    return None


# =====================================================================
# ANALYSE (heuristique de secours + LLM local)
# =====================================================================

def analyze_event(entry_title: str, entry_summary: str, entry_url: str, entry_source: str) -> Dict[str, Any]:
    """Analyse un événement : LLM local outillé si ANALYSIS_MODE=llm, sinon heuristique simulée."""
    logger.info(f"[ANALYSE] Analyse de : '{entry_title}'")
    entry_title = clean_text(entry_title)
    entry_summary = clean_text(entry_summary)
    entry_source = clean_text(entry_source)
    # Google News accole " - <source>" au titre : on le retire
    if entry_source and entry_title.endswith(" - " + entry_source):
        entry_title = entry_title[: -(len(entry_source) + 3)]
    today = datetime.date.today()
    event_year = round(today.year + ((today.month - 1) / 12), 3)  # convention 0-based = JS getMonth() côté dashboard
    category = categorize_text(entry_title + " " + entry_summary)

    analysis = None
    if ANALYSIS_MODE == "llm":
        analysis = research_and_analyze(entry_title, entry_summary, entry_url, entry_source)
        if analysis:
            logger.info(f"[LLM] Analyse v117 produite par {OLLAMA_MODEL}")
    if analysis is None:
        # Secours heuristique (déterministe sur le label)
        seed_val = zlib.crc32(entry_title.encode("utf-8"))
        random.seed(seed_val)
        remedy = random.randint(20, 80)
        analysis = {
            "s_curve_phase": random.randint(1, 5),
            "pharmakon_remedy_percent": remedy,
            "pharmakon_poison_percent": 100 - remedy,  # un seul tirage : somme = 100
            "convergences": random.choice([
                "Croise le risque de régulation",
                "Accélère la course au hardware",
                "Impacte la souveraineté des données",
                "Aucune convergence majeure détectée"
            ]),
            "grand_filter_analysis": random.choice([
                "Faible risque de filtre",
                "Pourrait être un petit filtre",
                "Augmente la complexité systémique"
            ]),
            "final_note": random.choice([
                "Et une autre tuile.",
                "Fascinant et terrifiant.",
                "On en reparlera en pleurant.",
                "Le futur est décidément mal écrit."
            ]),
        }
        random.seed()
        cat = category
        if cat in DEFAULT_MATRIX:
            analysis["convergences"] = DEFAULT_MATRIX[cat]["convergences"]
            analysis["grand_filter_analysis"] = DEFAULT_MATRIX[cat]["grand_filter"]

    return {
        "year": event_year,
        "value": random.randint(20000, 50000),
        "label": entry_title,
        "category": category,
        "whoWhat": entry_source,
        "description": entry_summary,
        "url": entry_url,
        "timestamp": datetime.datetime.now().isoformat(),
        "tipping": random.random() > 0.8,
        **analysis,
    }


def enrich_event_if_needed(event: Dict[str, Any]) -> Dict[str, Any]:
    """Enrichit un événement historique avec une analyse v117 si manquante."""
    if "s_curve_phase" in event and event.get("s_curve_phase") is not None:
        return event

    logger.info(f"[ENRICH] Enrichissement de : '{event.get('label')}'")
    year = event.get("year", 1900)
    category = event.get("category", "DEFAUT")

    seed_val = zlib.crc32(event.get('label', '').encode('utf-8'))
    random.seed(seed_val)

    if year < 1940:
        s_curve_phase = 1
    elif year < 1990:
        s_curve_phase = 2
    elif year < 2015:
        s_curve_phase = 3
    elif year < 2030:
        s_curve_phase = 4
    else:
        s_curve_phase = 5

    remedy = 50
    if "ENTROPIE" in category:
        remedy = 10
    elif "BIOTECH" in category or "NOOSPHÈRE" in category:
        remedy = 70
    elif "HARDWARE" in category or "COGNITION" in category:
        remedy = 60
    elif "POLITIQUE" in category:
        remedy = 35
    elif "IMAGINAIRE" in category:
        remedy = 50

    remedy += random.randint(-10, 10)
    remedy = max(5, min(95, remedy))

    event["s_curve_phase"] = s_curve_phase
    event["pharmakon_remedy_percent"] = remedy
    event["pharmakon_poison_percent"] = 100 - remedy
    event["description"] = event.get("description") or event.get("how") or "Description non disponible."
    event["convergences"] = event.get("convergences") or "Analyse simulée : N/A"
    event["grand_filter_analysis"] = event.get("grand_filter_analysis") or "Analyse simulée : N/A"
    event["final_note"] = event.get("final_note") or "Note finale simulée."

    cat = event.get("category", "DEFAUT")
    if cat in DEFAULT_MATRIX:
        if not event.get("convergences") or "N/A" in event.get("convergences", ""):
            event["convergences"] = DEFAULT_MATRIX[cat]["convergences"]
        if not event.get("grand_filter_analysis") or "N/A" in event.get("grand_filter_analysis", ""):
            event["grand_filter_analysis"] = DEFAULT_MATRIX[cat]["grand_filter"]

    random.seed()
    return event


# --- SCANNERS ---

# Requêtes RSS ciblées "haut signal" : benchmarks, preuves, records, découvertes scientifiques
RSS_QUERIES = [
    # 1. IA & Cognition
    '"ARC-AGI" OR "ARC Prize" benchmark OR record 2026',
    'IA a prouvé OR a résolu conjecture OR "open problem" OR FrontierMath OR IMO 2026',
    'DeepMind OR OpenAI OR Anthropic OR Mistral percée OR découverte OR record 2026',
    '"modèle de monde" OR JEPA OR "test-time compute" OR agent autonome IA 2026',
    # 2. Entropie & Cyber
    'CVE critique OR faille zero-day OR cyberattaque OR ransomware 2026',
    'post-quantique OR cryptographie OR attaque infrastructure OR panne cloud majeure 2026',
    'panne Microsoft mondiale OR outage OR indisponible M365 Azure Windows 2026',
    '"Microsoft 365" OR Azure OR Windows OR Outlook OR Teams panne OR down OR "status page" 2026',
    'panne géante OR indisponibilité mondiale OR incident cloud OR datacenter 2026',
    # 3. Industrie & Robots
    'robot humanoïde OR robotique autonome OR "embodied AI" OR puce IA 2026',
    'semi-conducteur OR lithographie OR terres rares OR supply chain puces 2026',
    # 4. Vivant & Santé
    'CRISPR OR thérapie génique OR biotech percée OR interface cerveau 2026',
    'organoïde OR génomique prédictive OR neurotechnologie 2026',
    # 5. Espace
    'Starship OR lanceur réutilisable OR satellite OR constellation OR Lune OR Mars 2026',
    # 6. Politique / géopolitique du silicium
    'AI Act OR régulation IA OR souveraineté numérique OR "puces" OR export controls 2026',
    'traité OR gouvernance OR militaro-numérique 2026',
    # 7. Noosphère & réseaux
    'censure internet OR coupure réseau OR mesh OR protocole décentralisé 2026',
    # 9. Climat & biodiversité
    'réchauffement climatique record 2026 GIEC température degrés',
    'COP climat 2026 négociations bilan émissions CO2 COP30',
    'biodiversité extinction espèces menacées IPBES UICN 2026',
    'canicule inondation sécheresse record 2026 climat extrême',
    'fonte banquise Antarctique Groenland glacier 2026',
    'blanchissement corail déforestation Amazonie 2026',
]
# Filtre anti-hype : un article n'entre dans le flux que s'il contient un de ces signaux factuels
SIGNAL_KEYWORDS = [
    "benchmark", "record", "scored", "score", "proved", "prouvé", "résolu", "solved",
    "discovery", "découvert", "discovered", "arc-agi", "arc prize", "frontiermath",
    "imo", "olympiad", "theorem", "théorème", "conjecture", "physics", "physique",
    "mathematics", "maths", "breakthrough", "percée", "nature", "science",
    "deepmind", "openai", "anthropic", "agi", "nobel", "published", "preprint",
    "panne", "outage", "down", "indisponible", "indisponibilité", "incident", "ddos",
    "climat", "réchauffement", "biodiversité", "giiec", "canicule", "inondation", "sécheresse",
    "extinction", "corail", "banquise", "record", "température",
    "quantique", "qubit", "jensen", "nvidia", "gpu", "crispr", "biotech",
    "thérapie génique", "génome", "fusion nucléaire", "boson", "cern",
]

# Blacklist anti-bruit DURE (indépendante du prompt éditable depuis le dashboard) :
# sport, petites annonces, copypastas viraux. Appliquée au scan RSS, au delta LLM et au factcheck.
NOISE_RE = re.compile(
    r"\bcyclisme\b|\bv[ée]los?\b|\bbicycles?\b|\bbikes?\b|\bpeloton\b|tour de france|环法|自行车|车队"
    r"|\bgiro\b|\bvuelta\b|roubaix|formule\s?1|\broland-garros\b|\bwimbledon\b|\btennis\b"
    r"|\bfootball\b|\bmercato\b|\blequipe\b|jeux olympiques|coupe du monde|\bjo 2026\b"
    r"|petites annonces|sport automobile|\bsupporters?\b",
    re.I)


CJK_RE = re.compile(r"[一-鿿]")


def is_noise(text: str) -> bool:
    """Vrai si le texte tombe dans la blacklist anti-bruit (sport, annonces, viralité).
    Un titre 100% CJK sans aucune lettre latine (court) = charabia viral."""
    t = text or ""
    if NOISE_RE.search(t):
        return True
    if len(t) < 120 and CJK_RE.search(t) and not re.search(r"[A-Za-z]", t):
        return True
    return False


# Google News rate-limite agressivement (429) au-delà de quelques requêtes/min depuis une IP :
# pacing entre requêtes + retry avec backoff exponentiel sur 429.
RSS_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "fr-FR,fr;q=0.9",
}
RSS_PACING_S = float(os.environ.get("RSS_PACING_S", "3"))
RSS_MAX_RETRIES = int(os.environ.get("RSS_MAX_RETRIES", "2"))


def _fetch_rss_content(url: str):
    """GET un flux RSS Google News. Retry avec backoff exponentiel sur 429 (rate limit)."""
    import requests
    last_err = None
    for attempt in range(RSS_MAX_RETRIES + 1):
        if attempt:
            backoff = 20 * (2 ** (attempt - 1))
            logger.warning(f"[SCAN] 429 rate-limit, nouvel essai dans {backoff}s")
            time.sleep(backoff)
        try:
            resp = requests.get(url, timeout=(8, 20), headers=RSS_HEADERS)
            if resp.status_code == 429:
                last_err = RuntimeError("429 Too Many Requests")
                continue
            resp.raise_for_status()
            return resp.content
        except Exception as e:
            last_err = e
            break
    raise last_err


def scan_google_news_rss(max_events: int = 6) -> List[Dict[str, Any]]:
    """Scanne plusieurs flux Google News ciblés et ne retient que les articles à haut signal
    factuel (benchmark/record/preuve/découverte/panne), dédoublonnés par titre, TRIÉS PAR RÉCENCE
    (les plus récents d'abord, quelle que soit la requête d'origine)."""
    logger.info("[SCAN] Scan RSS multi-requêtes (haut signal factuel)...")
    import requests
    import feedparser
    import time as _time

    seen_titles = set()
    candidates = []
    for i, q in enumerate(RSS_QUERIES):
        url = f"https://news.google.com/rss/search?q={requests.utils.quote(q)}&hl=fr&gl=FR&ceid=FR:fr"
        try:
            content = _fetch_rss_content(url)
            feed = feedparser.parse(content)
            beat(f"rss:{i}")  # v3.1.2 : heartbeat après chaque source RSS
        except Exception as e:
            logger.warning(f"[SCAN] RSS en échec pour {q!r}: {e}")
            beat(f"rss:{i}:err")
            continue
        if i < len(RSS_QUERIES) - 1:
            time.sleep(RSS_PACING_S)  # pacing anti-429 entre les requêtes
        for entry in feed.entries[:8]:
            title = getattr(entry, "title", "")
            text = (title + " " + getattr(entry, "summary", "")).lower()
            if title in seen_titles:
                continue
            if is_noise(text) or is_noise(title):
                continue  # anti-bruit dur : sport, petites annonces, charabia CJK...
            if not any(k in text for k in SIGNAL_KEYWORDS):
                continue  # hype/pop filtré
            seen_titles.add(title)
            pp = getattr(entry, "published_parsed", None) or getattr(entry, "updated_parsed", None)
            ts = _time.mktime(pp) if pp else 0
            candidates.append((ts, entry))

    if not candidates:
        logger.info("... Aucun article à haut signal trouvé.")
        return []

    # les plus récents d'abord, parmi TOUTES les requêtes (une panne mondiale ne doit pas
    # être noyée par les doublons ARC-AGI des requêtes précédentes)
    candidates.sort(key=lambda c: c[0], reverse=True)
    events = []
    for _, entry in candidates[:max_events]:
        events.append(analyze_event(
            entry_title=entry.title,
            entry_summary=getattr(entry, "summary", ""),
            entry_url=getattr(entry, "link", "#"),
            entry_source=entry.source.get('title', 'Google News') if hasattr(entry, "source") and entry.source else 'Google News'
        ))
    return events


def delta_item_to_event(item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Convertit un item du JSON delta normalisé (prompt V2.9) en événement interne Loom."""
    title = clean_text(str(item.get("title", "")))
    if not title:
        return None
    if is_noise(title) or is_noise(title + " " + str(item.get("summary", ""))):
        return None  # anti-bruit dur côté veille LLM delta
    url = str(item.get("source_url") or "") or "#"
    source = clean_text(str(item.get("source") or "")) or "Veille LLM"
    date_str = str(item.get("date") or "") or datetime.date.today().isoformat()
    try:
        if datetime.date.fromisoformat(date_str[:10]) > datetime.date.today() + datetime.timedelta(days=1):
            return None  # date future hallucinée par le LLM (un fait ne peut pas être daté du futur)
    except ValueError:
        pass
    year = item.get("year")
    if year is None:
        try:
            year = float(date_str[:4]) + (int(date_str[5:7]) - 1) / 12
        except Exception:
            year = float(datetime.date.today().year)
    year = round(float(year), 3)
    analysis = _parse_analysis_json(json.dumps(item)) or {}
    passthrough = ("title", "source", "source_url", "date", "summary", "category",
                   "is_kinetic_signal", "impact_score", "remedy_text", "poison_text", "s_curve_label")
    # --- Séparation stricte published_at vs ingested_at (fin du "T12:00:00" artificiel) ---
    # Si la source fournit un horodatage complet (YYYY-MM-DDTHH:MM[:SS]) on le conserve tel quel
    # en ISO-8601 UTC ; si elle ne fournit qu'une date brute, AUCUNE heure n'est inventée :
    # c'est l'heure réelle de découverte (ingested_at = now UTC) qui ordonne le flux entrant
    # et positionne le point fin sur la courbe. COALESCE(published_at, ingested_at).
    ingested_at = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    published_at = None
    m_ts = re.match(r"^\s*(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)", date_str)
    if m_ts:
        hhmmss = m_ts.group(2) if len(m_ts.group(2)) == 8 else m_ts.group(2) + ":00"
        published_at = f"{m_ts.group(1)}T{hhmmss}Z"
    ts = published_at or ingested_at
    try:
        impact = float(item.get("impact_score") or 0.5)
    except (TypeError, ValueError):
        impact = 0.5
    impact = max(0.0, min(1.0, impact))  # champ borné
    seed_val = zlib.crc32(title.encode("utf-8"))
    random.seed(seed_val)
    value = random.randint(20000, 50000)
    random.seed()
    ev = {
        "year": year,
        "value": value,
        "label": title,
        "category": normalize_category(item.get("category")),
        "whoWhat": source,
        "description": clean_text(str(item.get("summary") or "")),
        "url": url,
        "timestamp": ts,
        "published_at": published_at or date_str[:10],
        "ingested_at": ingested_at,
        "tipping": bool(item.get("is_kinetic_signal")),
        "verified": True,
        "date": date_str[:10],
        "source_url": url,
        "impact_score": impact,
        "remedy_text": item.get("remedy_text") or analysis.get("remedy_text"),
        "poison_text": item.get("poison_text") or analysis.get("poison_text"),
        "s_curve_label": item.get("s_curve_label") or analysis.get("s_curve_label"),
        **{k: v for k, v in analysis.items() if k not in passthrough},
    }
    return ev


def scan_cycle_delta(max_events: int = 6) -> List[Dict[str, Any]]:
    """V2.9 — Veille LLM en mode DELTA : un seul appel retourne UNIQUEMENT new_events
    (jamais l'historique, évite toute troncature JSON)."""
    if ANALYSIS_MODE != "llm":
        return []
    logger.info("[SCAN] Veille LLM delta (new_events uniquement)...")
    today = datetime.date.today()
    user_msg = (
        f"Cycle de veille du {today.isoformat()} (fenêtre 24-48h). Retourne UNIQUEMENT l'objet JSON delta : "
        '{"cycle_timestamp": "...", "apocalypse_clock_seconds": 85, "singularity_index": 0.915, '
        '"new_events": [ ... ]} — 3 à 6 événements majeurs, 2+ sources primaires fiables, '
        'catégories parmi les 9 normalisées, date/année RÉELLES de chaque fait.'
    )
    custom = load_custom_prompt()
    system = (custom or SYSTEM_PROMPT) + "\n\nRéponds UNIQUEMENT avec l'objet JSON delta (new_events), sans texte ni balise autour."
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user_msg}]
    models = [OLLAMA_MODEL] + [m for m in OLLAMA_FALLBACK_MODELS if m != OLLAMA_MODEL]
    # v3.1.0 : delta en UN seul appel JSON — MLX (Metal) si actif, sinon Ollama format:json.
    # Latence mesurée et publiée dans le heartbeat (llm_backend / llm_ms_avg).
    for model in models:
        try:
            content, ms = _llm_json_chat(model, messages)
            logger.info(f"[LLM Δ] backend={LLM_BACKEND} modèle={model} latence={ms} ms")
            mm = re.search(r"\{.*\}", content, re.S)
            if not mm:
                continue
            try:
                data = json.loads(mm.group(0))
            except json.JSONDecodeError:
                continue
            new_events = data.get("new_events") or []
            out = []
            for item in new_events[:max_events]:
                ev = delta_item_to_event(item)
                if ev:
                    out.append(ev)
            logger.info(f"[LLM Δ] {len(out)} nouveaux événements proposés par {model} ({LLM_BACKEND})")
            return out
        except Exception as e:
            logger.warning(f"[LLM Δ] {model} indisponible/erreur ({LLM_BACKEND}): {e}")
    return []


def scan_ai2027() -> Optional[Dict[str, Any]]:
    """Scrutine AI2027 (étude de référence) : récupère le dernier jalon publié et l'analyse."""
    logger.info("[SCAN] Scrutin de AI2027 (ai2027.com)...")
    page = fetch_url(AI2027_URLS[0], max_chars=4000)
    if page.startswith("ERREUR"):
        return None
    # Extraire les titres/jalons mentionnant 2026/2027 ou des annonces récentes
    candidates = re.findall(r"([^\.\n]{20,140}(?:2026|2027|AGI|agent|compute|autonom)[^\.\n]{0,120})", page)
    candidates = [c.strip() for c in candidates if len(c.strip()) > 30][:5]
    if not candidates:
        return None
    headline = candidates[0]
    return analyze_event(
        entry_title=f"AI2027 : {headline[:120]}",
        entry_summary=f"Extrait de ai2027.com : {headline[:500]}",
        entry_url=AI2027_URLS[0],
        entry_source="AI2027.com"
    )


def scan_doomsday_clock() -> Dict[str, Any]:
    """Horloge de l'Apocalypse : scrape la dernière heure OFFICIELLE (Bulletin of the Atomic
    Scientists) à chaque cycle (la boucle tourne ~toutes les minutes ; le réglage est annuel).
    Label stable par année -> upsert : la description est rafraîchie, pas de doublon."""
    logger.info("[SCAN] Horloge de l'Apocalypse (source officielle)...")
    year_now = datetime.date.today().year
    seconds = 85  # repli : dernier réglage officiel connu (27 janv. 2026, record historique)
    src_date = "janvier 2026"
    page = fetch_url("https://thebulletin.org/doomsday-clock/current-time/", max_chars=8000)
    if not page.startswith("ERREUR"):
        m = re.search(r"(\d+)\s*seconds?\s*(?:to|avant)\s*midnight", page, re.I) or re.search(r"(\d+)\s*secondes?\s*avant\s*minuit", page, re.I)
        if m:
            seconds = int(m.group(1))
        d = re.search(r"(January|janvier|February|février|March|mars|April|avril|May|mai|June|juin|July|juillet|August|août|September|septembre|October|octobre|November|novembre|December|décembre)\s+(\d{1,2}),?\s+(\d{4})", page)
        if d:
            src_date = d.group(0)
    return {
        "year": float(year_now),
        "value": 48000,
        "label": f"⏰ Horloge {year_now} — {seconds} s avant minuit",
        "category": "⏰ HORLOGE",
        "whoWhat": "Bulletin of the Atomic Scientists",
        "description": f"{seconds} secondes avant minuit (dernier réglage officiel, {src_date}). Menaces : nucléaire, climat, IA non régulée, biologie, désinformation.",
        "url": "https://thebulletin.org/doomsday-clock/current-time/",
        "timestamp": datetime.datetime.now().isoformat(),
        "tipping": True,
        "doomsday_minutes": seconds / 60.0,
        "s_curve_phase": 5,
        "pharmakon_remedy_percent": 5,
        "pharmakon_poison_percent": 95,
        "convergences": "Convergence de toutes les menaces existentielles.",
        "grand_filter_analysis": "C'est littéralement l'indicateur du Grand Filtre.",
        "final_note": "Tic, tac. On se sent plus en sécurité, n'est-ce pas ?"
    }


def scan_simulator() -> Optional[Dict[str, Any]]:
    """Simule une veille technologique (secours si aucune source réseau)."""
    logger.info("[SCAN] Scan des signaux faibles (Simulateur)...")

    if random.random() > 0.66:
        logger.info("... Aucun signal significatif détecté.")
        return None

    events_pool = [
        {"l": "Progrès vers la Civilisation Type 1 (Fusion)", "s": "Un nouveau réacteur atteint un Q-plasma de 5 pendant 100 secondes."},
        {"l": "Concept de Noosphère dans le débat public", "s": "Un article viral relance le débat sur la conscience collective planétaire."},
        {"l": "GPT-5 atteint un raisonnement de niveau humain", "s": "Des tests en aveugle montrent des capacités de planification et de créativité indiscernables."},
        {"l": "Puce neuromorphique dépassant le cerveau humain en densité", "s": "Une nouvelle architecture matérielle permet une efficacité énergétique 1000x supérieure."},
    ]

    choice = random.choice(events_pool)
    return analyze_event(
        entry_title=choice['l'],
        entry_summary=choice['s'],
        entry_url="#",
        entry_source="Sentinel Simulator"
    )


def scan_singularity_stage() -> Optional[Dict[str, Any]]:
    """Évalue le stade d'avancement vers la singularité.

    Label STABLE (l'id d'upsert ne change pas) : la valeur estimée va dans la
    description, jamais dans le label → pas de fuite d'événements à chaque cycle.
    """
    logger.info("[SCAN] Évaluation du stade de la Singularité...")
    stage = round(random.uniform(0.7, 0.8), 3)
    today = datetime.date.today()
    event_year = round(today.year + ((today.month - 1) / 12), 3)  # convention 0-based = JS getMonth() côté dashboard
    return {
        "year": event_year,
        "value": 50000,
        "label": "Stade de Singularité (estimation courante)",
        "category": "⚪ SINGULARITÉ",
        "whoWhat": "Cortex Loom Analysis",
        "description": f"Évaluation du niveau de proximité global avec une singularité technologique : stade estimé à {stage} (phase d'accélération avancée, signaux faibles devenant tendances lourdes).",
        "url": "https://ai2027.com/",
        "timestamp": datetime.datetime.now().isoformat(),
        "tipping": False,
        "s_curve_phase": 4,
        "pharmakon_remedy_percent": 50,
        "pharmakon_poison_percent": 50,
        "convergences": "IA Forte + Nanotech + Bio-ingénierie",
        "grand_filter_analysis": "Obsolescence de l'espèce biologique humaine.",
        "final_note": "La courbe accélère. Accrochez-vous."
    }


# --- STOCKAGE LOCAL (fallback) : atomique + verrouillé + upsert par id ---

class LocalStorage:
    """Gestion des données locales (JSON file), écriture atomique verrouillée."""

    def __init__(self, file_path: str = None):
        self.file_path = Path(file_path or LOCAL_DATA_FILE)
        self.lock_path = Path(str(self.file_path) + ".lock")

    def _lock(self):
        import fcntl
        self.file_path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.lock_path, os.O_CREAT | os.O_RDWR, 0o644)
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd

    def _unlock(self, fd):
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)

    def load(self) -> List[Dict[str, Any]]:
        try:
            with open(self.file_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            return []

    def save(self, data: List[Dict[str, Any]]) -> bool:
        try:
            fd = self._lock()
            try:
                sorted_data = sorted(data, key=lambda x: x.get("year", 0))
                tmp = self.file_path.with_suffix(".tmp")
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(sorted_data, f, ensure_ascii=False, separators=(",", ":"))  # compact : ~3x plus petit
                os.replace(tmp, self.file_path)
            finally:
                self._unlock(fd)
            return True
        except Exception as e:
            logger.error(f"[STORAGE] Erreur sauvegarde : {e}")
            return False

    def upsert_events(self, events: List[Dict[str, Any]]) -> tuple:
        """Upsert par id stable (même recette que le backend)."""
        existing = self.load()
        index = {}
        for e in existing:
            e.setdefault("id", compute_event_id(e.get("label", ""), e.get("year", 0), e.get("whoWhat")))
            index[e["id"]] = e
        added = updated = 0
        for ev in events:
            ev.setdefault("id", compute_event_id(ev.get("label", ""), ev.get("year", 0), ev.get("whoWhat")))
            if ev["id"] in index:
                index[ev["id"]] = ev
                updated += 1
            else:
                index[ev["id"]] = ev
                added += 1
        self.save(list(index.values()))
        return added, updated

    def add_events(self, events: List[Dict[str, Any]]) -> bool:
        self.upsert_events(events)
        return True


# --- CLIENT API ---

class APIClient:
    """Client pour le backend FastAPI"""

    def __init__(self, base_url: str = None):
        self.base_url = base_url or BACKEND_URL

    def get_data(self) -> List[Dict[str, Any]]:
        try:
            import requests
            response = requests.get(self.base_url, timeout=(8, 20))
            response.raise_for_status()
            return response.json()
        except Exception as e:
            logger.error(f"[API] Erreur récupération : {e}")
            return []

    def add_events(self, events: List[Dict[str, Any]]) -> bool:
        """POST idempotent (upsert par id côté serveur)."""
        try:
            import requests
            response = requests.post(self.base_url, json=events, timeout=(8, 30))
            response.raise_for_status()
            result = response.json()
            logger.info(f"[API] Upsert OK : {result}")
            return True
        except Exception as e:
            logger.error(f"[API] Erreur envoi : {e}")
            return False

    def heartbeat(self, payload: Dict[str, Any]) -> bool:
        """POST /api/heartbeat : stamp du cycle de veille (fait avancer la MAJ du dashboard)."""
        try:
            import requests
            url = self.base_url.rsplit("/data", 1)[0] + "/heartbeat"
            r = requests.post(url, json=payload, timeout=(8, 15))
            r.raise_for_status()
            return True
        except Exception as e:
            logger.warning(f"[API] heartbeat en échec: {e}")
            return False

    def get_data_v2(self) -> List[Dict[str, Any]]:
        """GET /api/data du serveur Node V2 (loom.db) : source de vérité hybride."""
        try:
            import requests
            r = requests.get(DATA_V2_URL, timeout=(8, 20))
            r.raise_for_status()
            j = r.json()
            return j.get("events", []) if isinstance(j, dict) else j
        except Exception as e:
            logger.warning(f"[API] data V2 (loom.db) indisponible: {e}")
            return []

    def post_delta(self, events: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        """POST /api/events (Node, loom.db) : ingestion DELTA avec dédup stricte + sémantique (vecteurs).
        Retourne {added, updated, duplicates} ou None si indisponible (fallback backend Python)."""
        try:
            import requests
            r = requests.post(EVENTS_URL, json=events, timeout=(8, 60))
            r.raise_for_status()
            return r.json()
        except Exception as e:
            logger.warning(f"[API] POST delta V2 en échec: {e}")
            return None


def stamp_heartbeat(total: int = 0, new: int = 0, merged: int = 0, api_client: "APIClient" = None) -> str:
    """Heartbeat de l'agent, appelé à CHAQUE cycle de recherche/analyse (même sans nouvel événement) :
    1) POST /api/heartbeat vers le backend (patch telemetry.json côté serveur),
    2) écrit scan_heartbeat.json à la racine (lu par le serveur V2 et export-static),
    3) fallback si l'API est down : patch local de telemetry.json (last_scan)."""
    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    payload = {"last_scan": now, "cycle_timestamp": now, "events_total": total, "new_events": new,
               "occurrences_merged": merged, "agent": f"sentinel {VERSION}",
               # v3.1.0/v3.1.3 : métadonnées d'inférence — backend + MODÈLE actifs + latence moyenne ms
               "llm_backend": LLM_BACKEND,
               "llm_model": OLLAMA_MODEL,
               "llm_ms_avg": round(sum(LLM_LAT_MS) / len(LLM_LAT_MS), 1) if LLM_LAT_MS else None}
    api_ok = api_client.heartbeat(payload) if api_client is not None else False
    try:
        hb = PROJECT_ROOT / "scan_heartbeat.json"
        tmp = hb.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, hb)
    except Exception as e:
        logger.warning(f"[HEARTBEAT] scan_heartbeat.json: {e}")
    if not api_ok:
        try:
            tel_path = PROJECT_ROOT / "telemetry.json"
            tel = {}
            if tel_path.exists():
                tel = json.loads(tel_path.read_text(encoding="utf-8"))
            tel["last_scan"] = now
            tmp = tel_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(tel, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, tel_path)
        except Exception as e:
            logger.warning(f"[HEARTBEAT] patch telemetry.json: {e}")
    logger.info(f"[HEARTBEAT] ⏱ last_scan={now} total={total} new={new} merged={merged} (api={'ok' if api_ok else 'fallback local'})")
    return now


# --- DÉDUPLICATION ---
# Empreinte unique d'un événement = url canonique + hash du titre normalisé (+ id stable label|year|who).
# JAMAIS de comparaison "date_article > max_date" : un article du soir daté YYYY-MM-DD (sans heure)
# ne doit pas être rejeté par ce critère.

def canonical_url(u: Any) -> str:
    u = re.sub(r"^https?://(www\.)?", "", str(u or "").strip().lower())
    return u.split("?")[0].split("#")[0].rstrip("/")


def title_fingerprint(t: Any) -> str:
    t = re.sub(r"[^a-z0-9àâäéèêëîïôöùûüç]+", " ", str(t or "").lower()).strip()
    return hashlib.sha1(t.encode("utf-8")).hexdigest()[:16]


def is_duplicate(new_event: Dict[str, Any], existing_events: List[Dict[str, Any]]) -> bool:
    new_id = new_event.get("id") or compute_event_id(
        new_event.get("label", ""), new_event.get("year", 0), new_event.get("whoWhat"))
    new_url = canonical_url(new_event.get("source_url") or new_event.get("url"))
    new_fp = title_fingerprint(new_event.get("label") or new_event.get("title"))
    for event in existing_events:
        ev_id = event.get("id") or compute_event_id(
            event.get("label", ""), event.get("year", 0), event.get("whoWhat"))
        if new_id == ev_id:
            return True
        if new_url and new_url != "#" and new_url == canonical_url(event.get("source_url") or event.get("url")):
            return True  # même url canonique = même fait
        if new_fp and new_fp == title_fingerprint(event.get("label") or event.get("title")):
            return True  # même titre normalisé = même fait
    return False


# --- REGROUPEMENT DES OCCURRENCES MÉDIAS ---
# Un même fait relaté par 10 médias = UN événement, citant ses sources (pas 10 événements).
FR_STOP = {"le", "la", "les", "de", "des", "du", "et", "en", "un", "une", "au", "aux", "ce", "cet", "cette",
           "ces", "pour", "par", "sur", "dans", "que", "qui", "est", "sont", "a", "été", "plus", "pas", "avec",
           "sans", "tout", "tous", "leur", "leurs", "son", "sa", "ses", "il", "elle", "ils", "on", "se", "si",
           "or", "mais", "donc", "car", "ni", "où", "y", "aussi", "très", "comme", "depuis", "entre", "sous", "vers"}


def norm_tokens(text: str) -> set:
    t = re.sub(r"[^a-z0-9àâäéèêëîïôöùûüç\s]", " ", (text or "").lower())
    return {w for w in t.split() if len(w) >= 4 and w not in FR_STOP}


def label_similarity(a: str, b: str) -> float:
    A, B = norm_tokens(a), norm_tokens(b)
    if not A or not B:
        return 0.0
    inter = len(A & B)
    return inter / len(A | B) if inter >= 3 else 0.0  # au moins 3 tokens communs exigés


def events_similar(e1: Dict[str, Any], e2: Dict[str, Any]) -> bool:
    """Deux événements sont la même occurrence si : même catégorie, années proches (<= 1,5 an) et
    labels sémantiquement proches (Jaccard >= 0,5, 3+ tokens communs). Pour les faits RÉCENTS
    (même mois, |Δyear| <= 0,1) : 2+ tokens significatifs partagés (entité, len>=7 ou chiffre)
    + Jaccard >= 0,15 -> occurrences d'un même fait relatées différemment par les médias.
    L'horloge est exclue (chaque réglage officiel est un point distinct)."""
    if e1.get("doomsday_minutes") is not None or e2.get("doomsday_minutes") is not None:
        return False
    # catégorie comparée en forme canonique (emoji ou plain selon la source de l'événement)
    if cat_key(e1.get("category")) != cat_key(e2.get("category")):
        return False
    dy = abs((e1.get("year") or 0) - (e2.get("year") or 0))
    if dy > 1.5:
        return False
    l1, l2 = e1.get("label", ""), e2.get("label", "")
    A, B = norm_tokens(l1), norm_tokens(l2)
    if not A or not B:
        return False
    # titre identique après normalisation (même mois) -> même occurrence, sans discuter
    if dy <= 0.1 and " ".join(sorted(A)) == " ".join(sorted(B)):
        return True
    inter = A & B
    j = len(inter) / len(A | B)
    if j >= 0.5 and len(inter) >= 3:
        return True
    if dy <= 0.1:
        sig = [w for w in inter if len(w) >= 7 or any(c.isdigit() for c in w)]
        if len(sig) >= 1 and j >= 0.15:
            return True
    return False


def merge_occurrence(base: Dict[str, Any], occ: Dict[str, Any]) -> Dict[str, Any]:
    """Fusionne l'occurrence `occ` dans l'événement maître `base` : sources cumulées, verified propagé."""
    srcs = base.get("sources") or []  # le champ peut arriver à None depuis l'API (pydantic)
    base["sources"] = srcs
    if base.get("whoWhat") and not any(s.get("source") == base.get("whoWhat") for s in srcs):
        srcs.insert(0, {"source": base.get("whoWhat", ""), "url": base.get("url", ""), "title": base.get("label", "")})
    entry = {"source": occ.get("whoWhat") or occ.get("source") or "", "url": occ.get("url", ""), "title": occ.get("label", "")}
    if entry["source"] or entry["url"]:
        if not any(s.get("url") == entry["url"] and entry["url"] for s in srcs) and \
           not any(s.get("title") == entry["title"] and not entry["url"] for s in srcs):
            srcs.append(entry)
    # absorber les sources déjà accumulées sur l'occurrence (si elle avait elle-même des occurrences)
    for s in (occ.get("sources") or []):
        if not any(x.get("url") == s.get("url") and s.get("url") for x in srcs) and \
           not any(x.get("title") == s.get("title") and not s.get("url") for x in srcs):
            srcs.append(s)
    base["occurrences"] = len(srcs)
    if occ.get("verified"):
        base["verified"] = True
    if len(occ.get("description") or "") > len(base.get("description") or ""):
        base["description"] = occ["description"]
    return base


def merge_occurrences(events: List[Dict[str, Any]]) -> tuple:
    """Regroupe les occurrences d'un même événement. Retourne (kept, updates) :
    kept = événements maîtres (occurrences retirées), updates = maîtres modifiés + occurrences
    marquées merged_into (à persister par upsert pour être masquées côté dashboard)."""
    kept, updates = [], []
    for ev in events:
        target = None
        for k in kept:
            if events_similar(k, ev):
                target = k
                break
        if target is not None:
            merge_occurrence(target, ev)
            ev["merged_into"] = target.get("id")
            updates.append(ev)
            if target not in updates:
                updates.append(target)
        else:
            kept.append(ev)
    return kept, updates


def remove_duplicates(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    unique = []
    seen = set()
    for event in events:
        key = event.get("id") or compute_event_id(
            event.get("label", ""), event.get("year", 0), event.get("whoWhat"))
        event["id"] = key
        if key not in seen:
            seen.add(key)
            unique.append(event)
    return unique


# --- CYCLE PRINCIPAL ---

def run_sentinel_cycle(api_client: APIClient = None, storage: LocalStorage = None):
    """Exécute un cycle complet de veille."""
    api_client = api_client or APIClient()
    storage = storage or LocalStorage()

    # v3.1.2 : garde pré-cycle post-réveil (disque externe + réseau DarkWake + sonde Metal),
    # AVANT d'ouvrir SQLite ou d'appeler le modèle local.
    pre_cycle_guard()
    beat("cycle_start")

    logger.info("=" * 60)
    logger.info("🚀 DEBUT DU CYCLE SENTINEL %s (LLM local: %s, mode: %s)", VERSION, OLLAMA_MODEL, ANALYSIS_MODE)
    logger.info("=" * 60)

    # 1. Récupère les données existantes
    existing_data = api_client.get_data_v2()  # V2.9 : loom.db (SQLite+vecteurs) d'abord
    if not existing_data:
        existing_data = api_client.get_data()
    if not existing_data:
        existing_data = storage.load()
        logger.info(f"[CYCLE] Fallback stockage local: {len(existing_data)} événements")
    else:
        logger.info(f"[CYCLE] {len(existing_data)} événements chargés via API")
    existing_data = remove_duplicates(existing_data)
    # V2.8.2 : regroupe les occurrences médias d'un même fait en UN événement (sources cumulées) ;
    # les occurrences écartées sont marquées merged_into et persistées via l'upsert ci-dessous.
    existing_data, merged_updates = merge_occurrences(existing_data)

    # 2. Scanners — le simulateur n'est actif que si SIMULATOR=1 (le flux doit rester factuel)
    scanners = [
        ("Veille LLM Δ", scan_cycle_delta),  # V2.9 : delta new_events uniquement
        ("AI2027", scan_ai2027),
        ("Doomsday Clock", scan_doomsday_clock),
        ("Google News RSS", scan_google_news_rss),
        ("Singularity Stage", scan_singularity_stage),
    ]
    if os.environ.get("SIMULATOR", "0") == "1":
        scanners.append(("Simulateur", scan_simulator))
    if not internet_ok():
        # Coupure réseau : sans outils web, le LLM local hallucine un delta (événements slop
        # avec dates futures). On désactive la veille LLM Δ et le scan RSS le temps de la coupure.
        logger.warning("[CYCLE] ⚠️ Coupure réseau détectée : veille LLM Δ et scan RSS désactivés (anti-hallucination), factcheck bloqué.")
        scanners = [s for s in scanners if s[0] not in ("Veille LLM Δ", "Google News RSS")]

    new_events = []
    updates = list(merged_updates)
    for name, scanner in scanners:
        try:
            result = scanner()
            events = result if isinstance(result, list) else ([result] if result else [])
            for event in events:
                event = enrich_event_if_needed(event)
                event["id"] = compute_event_id(event.get("label", ""), event.get("year", 0), event.get("whoWhat"))
                if is_duplicate(event, existing_data):
                    # occurrence exacte déjà connue : on cumule juste la source si nouvelle
                    base = next((x for x in existing_data if x.get("id") == event.get("id")), None)
                    if base is not None and event.get("whoWhat"):
                        before = base.get("occurrences") or 1
                        merge_occurrence(base, event)
                        if (base.get("occurrences") or 1) > before and base not in updates:
                            updates.append(base)
                    logger.info(f"[CYCLE] ⏭️ {name}: doublon exact, ignoré")
                    continue
                if not factcheck(event):
                    logger.info(f"[CYCLE] ⏭️ {name}: non vérifié, ignoré")
                    continue
                # occurrence sémantique d'un fait déjà connu ? -> regroupée, pas un nouvel événement
                base = next((x for x in existing_data if events_similar(x, event)), None) \
                    or next((x for x in new_events if events_similar(x, event)), None)
                if base is not None:
                    merge_occurrence(base, event)
                    if base in existing_data and base not in updates:
                        updates.append(base)
                    logger.info(f"[CYCLE] 🔗 {name}: occurrence regroupée dans « {str(base.get('label'))[:60]} » ({base.get('occurrences')} sources)")
                    continue
                new_events.append(event)
                logger.info(f"[CYCLE] ✅ {name}: {event['label']}")
        except Exception as e:
            logger.error(f"[CYCLE] ❌ {name}: {e}")

    # 3. Envoi DELTA : serveur Node V2 (loom.db, dédup stricte + sémantique vecteurs) d'abord,
    #    fallback backend Python (upsert idempotent par id), puis stockage local
    payload = new_events + updates
    api_ok = False
    if payload:
        logger.info(f"[CYCLE] {len(new_events)} nouveaux événements + {len(updates)} mises à jour (occurrences) à envoyer")
        delta = api_client.post_delta(payload)
        if delta is not None:
            api_ok = True
            logger.info(f"[CYCLE] ✅ Delta ingéré dans loom.db: +{delta.get('added', 0)} / ~{delta.get('updated', 0)} / {len(delta.get('duplicates') or [])} doublons")
            for d in (delta.get("duplicates") or [])[:6]:
                logger.info(f"[CYCLE] 🔗 doublon {d.get('reason')}: {str(d.get('id'))[:10]} -> {str(d.get('of'))[:10]} (sim={d.get('similarity')})")
        elif api_client.add_events(payload):
            logger.info("[CYCLE] ✅ Événements envoyés à l'API Python (upsert)")
            api_ok = True
        else:
            added, updated = storage.upsert_events(payload)
            logger.info(f"[CYCLE] 💾 Fallback local: +{added} / ~{updated} événements")
    else:
        logger.info("[CYCLE] Aucun nouvel événement trouvé")

    # 4. Miroir local UNIQUEMENT si l'API était indisponible (même fichier que le backend sinon) :
    #    on n'upsert que les nouveaux événements pour ne jamais écraser des champs enrichis
    #    (realYear/predictedBy...) par un snapshot périmé.
    if payload and not api_ok:
        storage.upsert_events(payload)

    all_data = existing_data + new_events
    all_data = remove_duplicates(all_data)
    # 5. HEARTBEAT : la métrique MAJ du flux avance à CHAQUE cycle (POST /api/heartbeat),
    #    même quand aucun nouvel événement n'a été trouvé.
    stamp_heartbeat(total=len(all_data), new=len(new_events), merged=len(updates), api_client=api_client)
    # 6. Export lissé loom_data.json (racine + v2/web/public + dist si présent) à CHAQUE cycle,
    #    même sans nouvel événement : cycle_timestamp / last_scan reflètent la santé réelle du démon.
    try:
        import subprocess
        beat("export_start")
        subprocess.run(["node", str(PROJECT_ROOT / "db" / "export_snapshot.js")],
                       cwd=str(PROJECT_ROOT), capture_output=True, timeout=120)
        beat("export_done")
    except Exception as e:
        logger.warning(f"[CYCLE] export snapshot en échec (ignoré, heartbeat déjà posé) : {e}")
    all_data.sort(key=lambda x: x.get("year", 0))

    logger.info(f"[CYCLE] Total: {len(all_data)} événements")
    logger.info("=" * 60)
    return all_data

# --- FACT-CHECK : toute info entrante doit être corroborée ET dans le domaine du projet ---
# Mots-clés de pertinence (veille singularité / tech / science / risques). Le reste (sport,
# faits divers, culture pop) est rejeté même si sourcé.
RELEVANCE_KEYWORDS = [
    "ia", " ai", "intelligence artificielle", "agi", "llm", "modèle", "benchmark", "arc-agi",
    "arc prize", "deepmind", "openai", "anthropic", "mistral", "agi", "robot", "androïde",
    "quantique", "qubit", "compute", "gpu", "puce", "semi-conducteur", "transistor",
    "espace", "fusée", "starship", "mars", "lunaire", "satellite", "nasa", "esa", "spacex",
    "biotech", "génétique", "crispr", "adn", "arn", "vaccin", "virus", "pandémie", "médecine",
    "climat", "climate", "énergie", "fusion", "solaire", "nucléaire", "batterie",
    "cyber", "hack", "ransomware", "attaque", "sécurité", "cyberattaque", "malware",
    "régulation", "ai act", "loi", "traité", "gouvernance", "souveraineté", "géopolitique",
    "physique", "maths", "mathématiques", "théorème", "conjecture", "cern", "boson", "trou noir",
    "5g", "6g", "réseau", "internet", "web", "donnée", "algorithme", "singularité", "transhumanisme",
    "neuralink", "interface cerveau", "exosquelette", "drone", "autonome", "véhicule autonome",
    "fusion nucléaire", "réacteur", "collisionneur", "gravitation",
    "panne", "outage", "indisponible", "indisponibilité", "microsoft", "azure", "microsoft 365",
    "windows", "datacenter", "ddos", "incident majeur", "cloud",
    "climat", "réchauffement", "biodiversité", "giec", "record température", "degrés", "canicule",
    "inondation", "sécheresse", "extinction", "espèces menacées", "émissions", "corail", "banquise",
]


def _domain_of(url: str) -> str:
    m = re.sub(r"^https?://(www\.)?", "", (url or "").strip().lower())
    return m.split("/")[0]


# Sources primaires de confiance : un événement sourcé là est corroboré d'office.
# Le fact-check compte les DOMAINES DE CONFIANCE DISTINCTS (une URL joignable ne suffit pas).
TRUSTED_SOURCES = [
    "ai2027.com", "thebulletin.org", "arxiv.org", "nature.com", "science.org",
    "cve.org", "nvd.nist.gov", "cert.europa.eu", "cisa.gov", "anssi.gouv.fr", "cert.ssi.gouv.fr",
    "esa.int", "nasa.gov", "reuters.com", "afp.com", "bbc.com", "lemonde.fr",
    "franceinfo.fr", "lesechos.fr", "spectrum.ieee.org", "technologyreview.com",
    "github.blog", "openai.com", "deepmind.google", "anthropic.com", "mistral.ai",
    # statut/infrastructure & presse tech (pannes, incidents cloud, outages)
    "downdetector.com", "downdetector.fr", "status.azure.com", "azure.status.microsoft.com",
    "status.microsoft.com", "learn.microsoft.com", "microsoft.com",
    "bleepingcomputer.com", "theregister.com", "techcrunch.com", "theverge.com",
    "arstechnica.com", "zdnet.com", "nextinpact.com", "01net.com", "anandtech.com",
    "status.aws.amazon.com", "status.cloud.google.com", "cloudflare.com/status",
    # presse FR généraliste/tech reconnue (pannes, incidents, géopolitique tech)
    "bfmtv.com", "tf1info.fr", "boursorama.com", "20minutes.fr", "clubic.com",
    "journaldugeek.com", "numerama.com", "futura-sciences.com", "lesnumeriques.com",
    "phonandroid.com", "pressecitron.net", "korben.info", "siecledigital.fr", "latribune.fr",
]


def factcheck(ev):
    label = ev.get("label", "")
    if any(label.startswith(p) for p in ("Horloge de l'Apocalypse", "⏰ Horloge", "Stade de Singularité")):
        ev["verified"] = True
        return True
    if not internet_ok():
        # Coupure réseau : aucune corroboration possible (search + fetch down). Un domaine
        # "trusted" seul ne suffit pas — le LLM local hallucine justement des URLs trusted.
        logger.warning(f"[FACTCHECK] coupure réseau : aucune corroboration possible, ignoré: {label}")
        ev["verified"] = False
        return False
    url = ev.get("url", "") or ""
    source = (ev.get("whoWhat", "") or "").lower()
    try:
        res = web_search(label[:90], max_results=5)
    except Exception:
        res = []
    # texte de pertinence : label + résumé + url + source + résultats de recherche
    text = (label + " " + (ev.get("description", "") or "") + " " + url + " " + source + " " +
            " ".join(r.get("title", "") + " " + r.get("snippet", "") for r in res)).lower()
    relevant = any(k in text for k in RELEVANCE_KEYWORDS)
    excluded = any(x in text for x in load_exclude_keywords())  # section [MOTS-CLÉS À EXCLURE] du prompt
    if is_noise(label) or is_noise(label + " " + (ev.get("description", "") or "")):
        logger.warning(f"[FACTCHECK] bruit (blacklist dure), ignoré: {label}")
        ev["verified"] = False
        return False
    if excluded:
        logger.warning(f"[FACTCHECK] mot-clé exclu (prompt perso), ignoré: {label}")
    # CORROBORATION DURcie : on ne compte que les sources de confiance —
    # (a) la source/URL de l'événement elle-même est un domaine de confiance, OU
    # (b) 2+ domaines de confiance DISTINCTS dans les résultats de recherche, OU
    # (c) URL de l'événement joignable ET au moins 1 domaine de confiance dans les résultats.
    # Une URL seulement joignable ne suffit plus.
    def is_trusted(u, s=""):
        d = _domain_of(u)
        sl = (s or "").lower()
        for t in TRUSTED_SOURCES:
            if t in d or t in (u or "").lower() or t in sl:
                return True
            base = t.split(".")[0]
            if len(base) >= 5 and base in sl:  # "franceinfo" -> franceinfo.fr
                return True
        return False
    trusted_event = is_trusted(url, source)
    trusted_domains = { _domain_of(r.get("url", "")) for r in res if is_trusted(r.get("url", "")) }
    trusted_domains.discard("")
    corroborated = trusted_event or len(trusted_domains) >= 2
    if not corroborated and url.startswith("http"):
        page = fetch_url(url, max_chars=800)
        corroborated = (not page.startswith("ERREUR")) and len(trusted_domains) >= 1
    ok = corroborated and relevant and not excluded
    ev["verified"] = ok
    if not ok:
        logger.warning(f"[FACTCHECK] hors sujet ou non corroboré, ignoré: {label}")
    return ok



def continuous_scan(interval: int = None, stop_flag: Optional[Dict[str, bool]] = None):
    """Boucle principale H24 : while True + interception globale des exceptions par cycle,
    pause calibrée entre deux cycles (interruptible par signal pour un arrêt propre)."""
    interval = interval or SCAN_INTERVAL
    logger.info(f"🔄 Mode continu H24 activé (intervalle: {interval}s)")

    while True:
        if stop_flag and stop_flag.get("flag"):
            logger.info("⏹️ Arrêt demandé (signal) — sortie de boucle propre")
            break
        try:
            run_sentinel_cycle()
        except KeyboardInterrupt:
            logger.info("⏹️ Arrêt demandé (Ctrl+C)")
            break
        except Exception as e:
            # aucune exception ne doit tuer la boucle H24
            logger.error(f"[CONTINUOUS] Erreur cycle (ignorée, on continue) : {e}")
            # v3.1.2 : même si le cycle a basculé en mode dégradé, last_scan / cycle_timestamp
            # et l'export JSON sont posés atomiquement en fin de cycle.
            try:
                stamp_heartbeat(total=0, new=0, merged=0, api_client=APIClient())
                import subprocess as _sp
                _sp.run(["node", str(PROJECT_ROOT / "db" / "export_snapshot.js")],
                        cwd=str(PROJECT_ROOT), capture_output=True, timeout=120)
                beat("export_done_degraded")
            except Exception as e2:
                logger.error(f"[CONTINUOUS] finalisation dégradée en échec (ignorée) : {e2}")

        for i in range(interval, 0, -1):
            if stop_flag and stop_flag.get("flag"):
                break
            sys.stdout.write(f"\r⏳ Prochain scan dans {i}s...")
            sys.stdout.flush()
            time.sleep(1)
        print()


if __name__ == "__main__":
    import signal
    _stop = {"flag": False}

    def _handle_signal(signum, frame):
        logger.info(f"⏹️ Signal {signum} reçu — arrêt propre après le cycle en cours")
        _stop["flag"] = True

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    if os.environ.get("SENTINEL_ONCE", "0") == "1":
        logger.info("🎯 Mode: Cycle unique — Sentinel Exocortex %s", VERSION)
        data = run_sentinel_cycle()
        logger.info(f"💾 Miroir local: {LOCAL_DATA_FILE} ({len(data)} événements)")
    else:
        logger.info("🎯 Mode: continu H24 — Sentinel Exocortex %s (SENTINEL_ONCE=1 pour un cycle unique)", VERSION)
        continuous_scan(stop_flag=_stop)
