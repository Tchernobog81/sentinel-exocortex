// Hooks data — 100 % local. Deux modes :
//  - "server" : serveur Node local (127.0.0.1:8787) -> SSE /api/stream + /api/telemetry/stream
//  - "static" : GitHub Pages -> polling de loom_data.json / telemetry.json / rag.json (poussés par l'agent local)
import { useEffect, useRef, useState } from 'react';
import { FALLBACK_LOOM_DATA } from './fallback_loom_data.js';

const BASE = './'; // base relative : marche à la racine (serveur local) et sous /sentinel-exocortex/ (Pages)
// Hôte souverain (Caddy+Funnel local) : on lit d'abord les fichiers locaux frais (écrits toutes les 5 min
// dans dist/ par l'agent), le CDN raw.githubusercontent n'étant qu'un secours. Sur github.io c'est l'inverse.
const SOVEREIGN_HOST = /\.ts\.net$/.test(location.hostname) || location.hostname === 'localhost' || location.hostname === '127.0.0.1';

// GitHub Pages : source de fraîcheur des données = raw.githubusercontent (CDN), servi à chaque
// push de l'agent local sans attendre un redéploiement Pages du site (le déploiement
// ne se déclenche plus que sur les mises à jour du code de la page).
const RAW_BASE = 'https://raw.githubusercontent.com/Tchernobog81/sentinel-exocortex/main/';

// Polling intelligent : HEAD d'abord (Last-Modified/ETag), GET complet seulement si modifié ;
// toute requête pendante est annulée via AbortController à chaque nouveau tick.
// (lastHeadKey / pendingCtl vivent en refs DANS useSSE : chaque hook a les siens.)

let modePromise = null;
export function detectMode() {
  if (!modePromise) {
    modePromise = fetch(BASE + 'api/data', { cache: 'no-store' })
      .then(r => (r.ok ? 'server' : 'static'))
      .catch(() => 'static');
  }
  return modePromise;
}

// Service Worker PWA : offline-first (cache-first + fallback réseau)
export function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(BASE + 'sw.js', { scope: BASE }).catch(() => {});
  }
}

// ---- mapping statique V1 -> enveloppe V2 (miroir de v2/server/lib.mjs) ----
const CAT_FILTER = {
  '🔵 COGNITION': 'IA', '⚪ SINGULARITÉ': 'IA', '☠️ RISQUES CYBER': 'Cyber', '☢️ ENTROPIE': 'Cyber',
  '🟢 BIOTECH': 'Vivant', '💊 MÉDECINE': 'Vivant', '🟣 ESPACE': 'Espace',
  '🟡 HARDWARE': 'Physique', '🤖 ROBOTIQUE': 'Physique', '🏛️ POLITIQUE': 'Politique',
  '⏰ HORLOGE': 'Horloge', '🔮 IMAGINAIRE': 'Fiction', '✨ NOOSPHÈRE': 'Réseau', '🔴 RÉSEAU': 'Réseau',
  '🌡️ CLIMAT': 'Climat',
};
const GROUP_COLOR = {
  '⚙️ INDUSTRIE & ROBOTS': '#fbbf24', '🚀 ESPACE': '#8b5cf6', '🧠 IA & COGNITION': '#3b82f6',
  '🌍 NOOSPHÈRE & RÉSEAUX': '#0ea5e9', '🧬 VIVANT & SANTÉ': '#10b981', '🏛️ POLITIQUE': '#d946ef',
  '☢️ ENTROPIE & CYBER': '#f97316', '🎬 FICTION': '#f472b6', "⏰ HORLOGE DE L'APOCALYPSE": '#ef4444',
  '🌡️ CLIMAT & BIODIVERSITÉ': '#a3e635',
};
const GROUP_OF = {};
for (const [c, g] of Object.entries({
  '🟡 HARDWARE': '⚙️ INDUSTRIE & ROBOTS', '🤖 ROBOTIQUE': '⚙️ INDUSTRIE & ROBOTS', '🟣 ESPACE': '🚀 ESPACE',
  '🔵 COGNITION': '🧠 IA & COGNITION', '⚪ SINGULARITÉ': '🧠 IA & COGNITION',
  '✨ NOOSPHÈRE': '🌍 NOOSPHÈRE & RÉSEAUX', '🔴 RÉSEAU': '🌍 NOOSPHÈRE & RÉSEAUX',
  '🟢 BIOTECH': '🧬 VIVANT & SANTÉ', '💊 MÉDECINE': '🧬 VIVANT & SANTÉ', '🏛️ POLITIQUE': '🏛️ POLITIQUE',
  '☢️ ENTROPIE': '☢️ ENTROPIE & CYBER', '☠️ RISQUES CYBER': '☢️ ENTROPIE & CYBER',
  '🌡️ CLIMAT': '🌡️ CLIMAT & BIODIVERSITÉ',
  '🔮 IMAGINAIRE': '🎬 FICTION', '⏰ HORLOGE': "⏰ HORLOGE DE L'APOCALYPSE",
})) GROUP_OF[c] = g;

// Année décimale exacte depuis un timestamp ISO (YYYY-MM-DDTHH:MM:SSZ -> 2026.912...).
// Utilisée pour la position horizontale x des événements (supprime les artefacts "2026.0").
export function tsToYear(ts) {
  const t = new Date(ts);
  if (isNaN(t.getTime())) return null;
  const y = t.getUTCFullYear();
  return y + (t.getTime() - Date.UTC(y, 0, 1)) / (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1));
}

export function mapEnvelope(events) {
  const clocks = events.filter(e => e.category === '⏰ HORLOGE' && e.doomsday_minutes != null).sort((a, b) => (b.year || 0) - (a.year || 0));
  const apocalypse_clock_seconds = clocks.length ? Math.round(clocks[0].doomsday_minutes * 60) : 85;
  const nowY = new Date().getFullYear();
  const tip = events.filter(e => e.tipping && (e.year || 0) <= nowY + 1);
  const recency = events.length ? tip.reduce((a, e) => a + Math.min(1, Math.max(0, ((e.year || 0) + 2100) / 4200)), 0) / events.length : 0;
  const singularity_index = Math.round(Math.min(1, 0.35 + 0.65 * recency) * 1000) / 1000;
  return {
    apocalypse_clock_seconds,
    singularity_index,
    nela_status: { airgap: true, joules_per_action_score: 'Optimal', active_engine: 'Ollama' },
    generated_at: new Date().toISOString(),
    events: events.map(e => {
      const group = GROUP_OF[e.category] || e.category || 'AUTRE';
      const ts = e.timestamp || new Date((e.year || 1970), 0, 1).toISOString();
      // x précis : x_year exporté (4 décimales) ou année décimale du timestamp ISO ; year entier en secours
      const year = (typeof e.x_year === 'number' && isFinite(e.x_year)) ? e.x_year
                 : (tsToYear(ts) ?? e.year);
      return {
        id: e.id || `evt-${e.year}-${(e.label || '').slice(0, 12)}`,
        timestamp: ts,
        year, category: CAT_FILTER[e.category] || e.category || 'Autre', group,
        groupColor: GROUP_COLOR[group] || '#9ca3af', title: e.label, description: e.description || '',
        url: e.url || '', source: e.whoWhat || '',
        impact_score: Math.round(Math.min(1, (e.value || 1000) / 49000) * 100) / 100,
        value: e.value, is_kinetic_signal: !!(e.tipping || e.verified), tipping: !!e.tipping,
        verified: e.verified !== false, doomsday_minutes: e.doomsday_minutes ?? null,
        realYear: e.realYear ?? null, realLabel: e.realLabel ?? null,
        predictedBy: Array.isArray(e.predictedBy) ? e.predictedBy : [],
        sources: Array.isArray(e.sources) ? e.sources : null,
        occurrences: e.occurrences ?? null,
        mergedInto: e.merged_into || null,
        relatedIds: Array.isArray(e.related_ids) ? e.related_ids : null,
        remedy: e.pharmakon_remedy_percent ?? e.remedy_percent ?? 50, poison: e.pharmakon_poison_percent ?? e.poison_percent ?? 50,
        sCurve: e.s_curve_phase ?? 3, convergences: e.convergences || '', grandFilter: e.grand_filter_analysis || '',
      };
    }),
  };
}

// v3.1.0 : chargement via Web Worker dédié (fetch + parse + mapEnvelope + index hors thread UI).
// Essaie les URLs en ordre (souverain local d'abord), renvoie le premier OK.
export function loadEnvelopeViaWorker(urls) {
  return new Promise((resolve, reject) => {
    let w;
    try {
      w = new Worker(new URL('./loom.worker.js', import.meta.url), { type: 'module' });
    } catch (err) { reject(err); return; }
    const to = setTimeout(() => { try { w.terminate(); } catch {} reject(new Error('worker-timeout')); }, 20000);
    w.onmessage = ev => {
      clearTimeout(to);
      try { w.terminate(); } catch {}
      if (ev.data && ev.data.ok) resolve(ev.data); else reject(new Error('worker-fail'));
    };
    w.onerror = () => { clearTimeout(to); try { w.terminate(); } catch {} reject(new Error('worker-error')); };
    w.postMessage({ urls });
  });
}

export function useSSE(url, onMessage, pollMs = 5000) {
  const [data, setData] = useState(null);
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const dataRef = useRef(null);
  const headKeyRef = useRef(null);   // dernier Last-Modified/ETag vu pour CE fichier
  const ctlRef = useRef(null);       // AbortController de CE hook uniquement

  useEffect(() => {
    let es = null, iv = null, cancelled = false;
    const isTelemetry = url.includes('telemetry');
    const apiPath = isTelemetry ? 'api/telemetry' : 'api/data';
    const staticFile = isTelemetry ? 'telemetry.json' : 'loom_data.json';

    (async () => {
      const m = await detectMode();
      if (cancelled) return;
      setMode(m);

      if (m === 'server') {
        try {
          es = new EventSource(BASE + url.replace(/^\//, '')); // './' + 'api/stream' (pas de //)
          es.onopen = () => setConnected(true);
          es.onmessage = ev => {
            try { const j = JSON.parse(ev.data); dataRef.current = j; setData(j); setConnected(true); onMessageRef.current?.(j); } catch {}
          };
          es.onerror = () => { if (!dataRef.current) setConnected(false); };
        } catch { setConnected(false); }
      }

      const tick = async () => {
        try {
          if (ctlRef.current) { try { ctlRef.current.abort(); } catch {} }
          ctlRef.current = new AbortController();
          const sig = ctlRef.current.signal;
          const cb = '?cb=' + Date.now();
          let r = null;
          if (m === 'static') {
            // Souverain (.ts.net/localhost) : fichier local d'abord (frais, toutes les 5 min), CDN raw en secours.
            // Pages (github.io) : CDN raw d'abord, fichiers servis en secours.
            // Air-Gap pur en souverain : AUCUNE requête externe, fichier local uniquement.
            const order = SOVEREIGN_HOST ? [BASE] : [RAW_BASE, BASE];
            // v3.1.0 : premier chargement complet via Web Worker (0 ms de blocage UI),
            // le polling HEAD ne démarre qu'après ce premier rendu.
            if (!isTelemetry && !headKeyRef.current && typeof Worker !== 'undefined') {
              try {
                const wres = await loadEnvelopeViaWorker(order.map(b => b + staticFile + cb));
                if (wres && wres.envelope) {
                  if (wres.key) headKeyRef.current = wres.key;
                  window.__loomIndex = wres.index || null; // index de recherche construit dans le worker
                  dataRef.current = wres.envelope;
                  setData(wres.envelope);
                  setConnected(true);
                  onMessageRef.current?.(wres.envelope);
                  return;
                }
              } catch { /* fallback inline ci-dessous */ }
            }
            for (const b of order) {
              const url = b + staticFile + cb;
              // Polling intelligent : HEAD seulement APRÈS le premier chargement complet
              // (au montage, un seul GET pour loom_data.json — zéro double-fetch)
              if (headKeyRef.current) {
                const h = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: sig }).catch(() => null);
                const key = h && h.ok ? (h.headers.get('last-modified') || h.headers.get('etag') || '') : null;
                if (h && h.ok && key && key === headKeyRef.current && dataRef.current) { setConnected(true); return; }
              }
              r = await fetch(url, { cache: 'no-store', signal: sig }).catch(() => null);
              if (r && r.ok) {
                const key = r.headers.get('last-modified') || r.headers.get('etag') || '';
                if (key) headKeyRef.current = key; // mémorisé depuis le GET initial
                break;
              }
            }
          } else {
            r = await fetch(BASE + apiPath + cb, { cache: 'no-store', signal: sig }).catch(() => null);
            if (!r || !r.ok) r = await fetch(BASE + staticFile + cb, { cache: 'no-store', signal: sig }).catch(() => null);
          }
          if (!r || !r.ok) throw new Error('no-data');
          let j = await r.json();
          if (!isTelemetry && Array.isArray(j)) j = mapEnvelope(j);
          dataRef.current = j;
          setData(j);
          setConnected(true);
          onMessageRef.current?.(j);
        } catch {
          if (isTelemetry || dataRef.current) { setConnected(false); return; }
          // FALLBACK DÉTERMINISTE : données d'urgence embarquées (jamais bloqué, jamais vide)
          const fb = mapEnvelope(FALLBACK_LOOM_DATA);
          fb.fallback = true;
          dataRef.current = fb;
          setData(fb);
          onMessageRef.current?.(fb);
          setConnected(false);
        }
      };
      await tick();
      // le timer de polling (HEAD) ne démarre qu'après le premier rendu, en idle callback
      const startPolling = () => { iv = setInterval(tick, m === 'server' ? pollMs : Math.max(pollMs, 8000)); };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(startPolling, { timeout: 3000 });
      else iv = setTimeout(startPolling, 0);
    })();

    return () => { cancelled = true; es?.close(); clearInterval(iv); if (ctlRef.current) { try { ctlRef.current.abort(); } catch {} } };
  }, [url, pollMs]);

  return { data, connected, mode };
}

// RAG : server -> /api/rag, static -> raw.githubusercontent (frais) puis rag.json (Pages)
export async function fetchRag() {
  const m = await detectMode();
  try {
    const cb = '?cb=' + Date.now();
    let r = null;
    if (m === 'static') {
      const order = SOVEREIGN_HOST ? [BASE] : [RAW_BASE, BASE];
      for (const b of order) {
        r = await fetch(b + 'rag.json' + cb, { cache: 'no-store' }).catch(() => null);
        if (r && r.ok) break;
      }
    } else {
      r = await fetch(BASE + 'api/rag' + cb, { cache: 'no-store' }).catch(() => null);
      if (!r || !r.ok) r = await fetch(BASE + 'rag.json' + cb, { cache: 'no-store' }).catch(() => null);
    }
    if (r && r.ok) return await r.json();
  } catch {}
  return null;
}

// Purge VRAM : ne marche que si le serveur local tourne (127.0.0.1:8787)
export async function purgeVram() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch('http://127.0.0.1:8787/api/purge', { method: 'POST', signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) return await r.json();
    throw new Error('HTTP ' + r.status);
  } catch (e) {
    return { ok: false, error: 'serveur local non détecté sur 127.0.0.1:8787 — lance `node v2/server/index.js` pour activer la purge' };
  }
}
