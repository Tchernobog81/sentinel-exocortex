// loom.worker.js — v3.1.0 : Web Worker dédié au chargement des données.
// Déporte fetch + JSON.parse + mapEnvelope + construction de l'index de recherche
// hors du thread UI : 0 ms de blocage même à 10 000 événements.
import { mapEnvelope } from './api.js';

self.onmessage = async (e) => {
  const urls = (e.data && e.data.urls) || [e.data && e.data.url];
  const t0 = performance.now();
  for (const url of urls) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r || !r.ok) continue;
      const key = r.headers.get('last-modified') || r.headers.get('etag') || '';
      const j = await r.json();
      const env = mapEnvelope(Array.isArray(j) ? j : (j.events || []));
      // index de recherche plein texte léger (tokens par événement), construit ici
      const index = env.events.map(ev => ({
        id: ev.id,
        t: ((ev.title || '') + ' ' + (ev.description || '') + ' ' + (ev.category || '') + ' ' + (ev.group || '')).toLowerCase(),
      }));
      self.postMessage({
        ok: true, url, key, envelope: env, index,
        ms: Math.round(performance.now() - t0), count: env.events.length,
      });
      return;
    } catch { /* essaie l'URL suivante */ }
  }
  self.postMessage({ ok: false });
};
