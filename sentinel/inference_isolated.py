#!/usr/bin/env python3
"""
inference_isolated.py — worker d'inférence/vectorisation ISOLÉ (v3.1.2).

Exécuté dans un sous-processus dédié par sentinel.py (`_isolated_call`) :
  - lit un job JSON (chemin en argv[1]) : backend (ollama|mlx), url, model, messages,
    options (with_tools / json_mode / max_tokens) ou kind=embed pour la vectorisation ;
  - exécute UN UNIQUE appel HTTP vers le backend d'inférence local ;
  - écrit le résultat en JSON sur stdout : {"ok": true, "ms": ..., "json": {...}}
    ou {"ok": false, "ms": ..., "error": "..."}.

Le parent tue ce process (SIGKILL sur tout le process group) si le job dépasse
son timeout dur : un blocage natif dans une bibliothèque C++/Metal (Ollama llama-server,
MLX) ne peut ainsi PLUS JAMAIS figer le démon principal.
"""
import json
import sys
import time


def run_job(job: dict) -> dict:
    import requests
    backend = job.get("backend", "ollama")
    url = str(job.get("url", "")).rstrip("/")
    model = job.get("model", "")
    kind = job.get("kind", "chat")
    connect = float(job.get("connect_timeout", 8))
    read = float(job.get("read_timeout", 150))  # v3.1.3 : 150 s (Ollama peut approcher 88 s sur articles longs)
    timeout = (connect, read)
    t0 = time.time()

    if kind == "embed":
        # vectorisation (Ollama /api/embed, ou endpoint OpenAI-compatible /embeddings)
        payload = {"model": model, "input": str(job.get("input", ""))[:4000]}
        r = requests.post(f"{url}/api/embed", json=payload, timeout=timeout)
        r.raise_for_status()
        j = r.json()
        vec = (j.get("embeddings") or [None])[0] or j.get("embedding")
        return {"ok": True, "ms": int((time.time() - t0) * 1000), "vector": vec, "json": j}

    # chat completion
    messages = job.get("messages") or []
    if backend == "mlx":
        payload = {"model": model, "messages": messages, "stream": False,
                   "max_tokens": int(job.get("max_tokens") or 768), "temperature": 0.1}
        if job.get("json_mode"):
            payload["response_format"] = {"type": "json_object"}
        r = requests.post(f"{url}/chat/completions", json=payload, timeout=timeout)
    else:
        payload = {"model": model, "messages": messages, "stream": False,
                   "keep_alive": "30m",  # v3.1.3 : modèle maintenu en mémoire unifiée Metal
                   "options": {"temperature": 0.1, "num_predict": int(job.get("max_tokens") or 768)}}  # JSON concis, sobre
        if job.get("with_tools") and job.get("tools"):
            payload["tools"] = job["tools"]
        if job.get("json_mode"):
            payload["format"] = "json"
        r = requests.post(f"{url}/api/chat", json=payload, timeout=timeout)
    r.raise_for_status()
    return {"ok": True, "ms": int((time.time() - t0) * 1000), "json": r.json()}


def main() -> int:
    try:
        with open(sys.argv[1], "r", encoding="utf-8") as f:
            job = json.load(f)
    except Exception as e:
        print(json.dumps({"ok": False, "ms": 0, "error": f"job illisible: {e}"}))
        return 0
    t0 = time.time()
    try:
        res = run_job(job)
    except Exception as e:
        res = {"ok": False, "ms": int((time.time() - t0) * 1000), "error": str(e)}
    # une seule ligne JSON sur stdout : le parent la parse
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
