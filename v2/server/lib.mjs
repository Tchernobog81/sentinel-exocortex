// Lib commune V2 : enveloppe données + télémétrie + RAG (utilisée par index.js et export-static.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import si from 'systeminformation';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const DATA_FILE = process.env.LOOM_DATA || path.join(ROOT, 'loom_data.json');
export const RAG_DIR = process.env.RAG_DIR || path.join(ROOT, '.vibe', 'knowledge');
export const QUARANTINE_LOG = path.join(__dirname, '..', 'data', 'quarantine.log');
export const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
export const EXO_URL = process.env.EXO_URL || 'http://127.0.0.1:5000';

export const CAT_FILTER = {
  '🔵 COGNITION': 'IA', '⚪ SINGULARITÉ': 'IA',
  '☠️ RISQUES CYBER': 'Cyber', '☢️ ENTROPIE': 'Cyber',
  '🟢 BIOTECH': 'Vivant', '💊 MÉDECINE': 'Vivant',
  '🟣 ESPACE': 'Espace',
  '🟡 HARDWARE': 'Physique', '🤖 ROBOTIQUE': 'Physique',
  '🏛️ POLITIQUE': 'Politique',
  '⏰ HORLOGE': 'Horloge', '🌡️ CLIMAT': 'Climat',
  '🔮 IMAGINAIRE': 'Fiction',
  '✨ NOOSPHÈRE': 'Réseau', '🔴 RÉSEAU': 'Réseau',
};
export const GROUP_COLOR = {
  '⚙️ INDUSTRIE & ROBOTS': '#fbbf24', '🚀 ESPACE': '#8b5cf6', '🧠 IA & COGNITION': '#3b82f6',
  '🌍 NOOSPHÈRE & RÉSEAUX': '#0ea5e9', '🧬 VIVANT & SANTÉ': '#10b981', '🏛️ POLITIQUE': '#d946ef',
  '☢️ ENTROPIE & CYBER': '#f97316', '🎬 FICTION': '#f472b6', "⏰ HORLOGE DE L'APOCALYPSE": '#ef4444', '🌡️ CLIMAT & BIODIVERSITÉ': '#a3e635',
};
export const GROUP_OF = {};
{
  const G = [
    ['🟡 HARDWARE', '⚙️ INDUSTRIE & ROBOTS'], ['🤖 ROBOTIQUE', '⚙️ INDUSTRIE & ROBOTS'],
    ['🟣 ESPACE', '🚀 ESPACE'],
    ['🔵 COGNITION', '🧠 IA & COGNITION'], ['⚪ SINGULARITÉ', '🧠 IA & COGNITION'],
    ['✨ NOOSPHÈRE', '🌍 NOOSPHÈRE & RÉSEAUX'], ['🔴 RÉSEAU', '🌍 NOOSPHÈRE & RÉSEAUX'],
    ['🟢 BIOTECH', '🧬 VIVANT & SANTÉ'], ['💊 MÉDECINE', '🧬 VIVANT & SANTÉ'],
    ['🏛️ POLITIQUE', '🏛️ POLITIQUE'],
    ['☢️ ENTROPIE', '☢️ ENTROPIE & CYBER'], ['☠️ RISQUES CYBER', '☢️ ENTROPIE & CYBER'],
    ['🔮 IMAGINAIRE', '🎬 FICTION'],
    ['⏰ HORLOGE', "⏰ HORLOGE DE L'APOCALYPSE"],
    ['🌡️ CLIMAT', '🌡️ CLIMAT & BIODIVERSITÉ'],
  ];
  for (const [c, g] of G) GROUP_OF[c] = g;
}

// Base hybride locale (SQLite + vecteurs) : source de vérité si data/loom.db existe et est peuplée,
// sinon fallback sur le fichier loom_data.json (export lissé).
import { createRequire } from 'node:module';
const require2 = createRequire(import.meta.url);
let _db = null;
function getDb() {
  if (_db !== null) return _db;
  try {
    const mod = require2('../../db/database.js');
    const c = mod.counts();
    _db = c.events > 0 ? mod : false;
  } catch { _db = false; }
  return _db || null;
}
export function readEvents() {
  const d = getDb();
  if (d) { try { return d.allEvents(); } catch {} }
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return []; }
}

// Ingestion DELTA avec déduplication stricte (id / source_url) + sémantique (vec_events, 7 jours,
// similarité cosinus > 0.88 -> occurrence multi-source : on ajoute la source, pas de doublon) +
// related_ids (2 plus proches sémantiquement) + embedding Ollama local (fallback gracieux sans vecteur).
// Durci V2.9.1 : un candidat récent est aussi un doublon si (a) titre identique après normalisation,
// ou (b) similarité > 0.75 ET même catégorie ET au moins 1 token significatif partagé (entité/chiffre).
function normTitleTokens(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9àâäéèêëîïôöùûüç]+/g, ' ').trim().split(/\s+/)
    .filter(w => w.length >= 4).sort();
}
function sigTokens(s) {
  return new Set(String(s || '').toLowerCase().replace(/[^a-z0-9àâäéèêëîïôöùûüç\s-]+/g, ' ').split(/\s+/)
    .filter(w => w.length >= 7 || /\d/.test(w)));
}
function catKey(c) {
  const m = { '🔵 cognition': 'cognition', '⚪ singularité': 'cognition', '☠️ risques cyber': 'cyber', '☢️ entropie': 'cyber',
    '🟢 biotech': 'vivant', '💊 médecine': 'vivant', '🟣 espace': 'espace', '🟡 hardware': 'physique', '🤖 robotique': 'physique',
    '🏛️ politique': 'politique', '⏰ horloge': 'horloge', '🔮 imaginaire': 'fiction', '✨ noosphère': 'réseau', '🔴 réseau': 'réseau', '🌡️ climat': 'climat' };
  const k = String(c || '').trim().toLowerCase();
  return m[k] || k;
}
export async function ingestEvents(events) {
  const d = getDb();
  if (!d) return { ok: false, reason: 'no-db', added: 0, updated: 0, duplicates: [] };
  const out = { ok: true, added: 0, updated: 0, duplicates: [], related: 0, convergences: 0, errors: [] };
  for (const e of events || []) {
    if (!e.id) continue;
    try { // V2.9.4 : un événement en erreur ne doit jamais faire échouer tout le delta (500)
    const byUrl = (e.source_url || e.url) ? d.findBySourceUrl(e.source_url || e.url) : null;
    const byId = d.getEvent(e.id);
    if (byUrl && byUrl.id !== e.id) {
      // doublon strict d'URL -> occurrence de l'existant
      d.addSource(byUrl.id, { source: e.source || e.whoWhat || '', url: e.source_url || e.url || '', title: e.title || e.label || '', verified: e.verified });
      e.merged_into = byUrl.id;
      await d.upsertEvent(e, { embedIt: false });
      out.duplicates.push({ id: e.id, of: byUrl.id, reason: 'source_url' });
      continue;
    }
    if (byId) {
      const merged = { ...byId, ...e, id: byId.id };
      await d.upsertEvent(merged, { embedIt: true });
      out.updated++;
      continue;
    }
    // dédup sémantique v3.1.0 : vecteur local, fenêtre 72 h, cosinus > 0.92 (fusion +N sources),
    // + règles durcies : titre identique normalisé, ou sim > 0.75 + même catégorie + token partagé
    const vec = await d.embed(`${e.title || e.label || ''}\n${e.summary || e.description || ''}`);
    if (vec) {
      const near = d.semanticSearch(vec, { limit: 20, sinceDays: 3, excludeId: e.id });
      const candTitle = e.title || e.label || '';
      const candNorm = normTitleTokens(candTitle).join(' ');
      const candSig = sigTokens(candTitle);
      let dup = null;
      for (const n of near) {
        const ev = d.getEvent(n.event_id);
        if (!ev) continue;
        if (n.similarity > 0.92) { dup = { of: n.event_id, reason: 'semantic', similarity: n.similarity }; break; }
        const evNorm = normTitleTokens(ev.title || ev.label || '').join(' ');
        if (candNorm && candNorm === evNorm && catKey(ev.category) === catKey(e.category)) {
          dup = { of: n.event_id, reason: 'title', similarity: n.similarity }; break;
        }
        if (n.similarity > 0.75 && catKey(ev.category) === catKey(e.category)) {
          const evSig = sigTokens(ev.title || ev.label || '');
          const shared = [...candSig].filter(w => evSig.has(w));
          if (shared.length >= 1) { dup = { of: n.event_id, reason: 'semantic+entity', similarity: n.similarity, token: shared[0] }; break; }
        }
      }
      if (dup) {
        d.addSource(dup.of, { source: e.source || e.whoWhat || '', url: e.source_url || e.url || '', title: candTitle, verified: e.verified });
        e.merged_into = dup.of;
        await d.upsertEvent(e, { embedIt: false });
        out.duplicates.push({ id: e.id, of: dup.of, reason: dup.reason, similarity: +(dup.similarity || 0).toFixed(3), token: dup.token });
        continue;
      }
      // related_ids : 2 plus proches sémantiquement (toute la base)
      const rel = d.semanticSearch(vec, { limit: 3, excludeId: e.id }).slice(0, 2).map(r => r.event_id);
      if (rel.length) { e.related_ids = rel; out.related++; }
    }
    await d.upsertEvent(e, { embedIt: true });
    out.added++;
    // v3.1.0 : convergences croisées auto Fiction <-> Avéré (cosinus > 0.78 entre un réel et
    // un jalon fiction) -> liens bidirectionnels realLabel / predictedBy posés automatiquement.
    if (vec) {
      try {
        const isFic = /imaginaire|fiction/i.test(e.category || '');
        for (const n of d.semanticSearch(vec, { limit: 30, excludeId: e.id })) {
          if (n.similarity < 0.78) continue;
          const other = d.getEvent(n.event_id);
          if (!other) continue;
          const otherFic = /imaginaire|fiction/i.test(other.category || '');
          if (otherFic === isFic) continue; // on ne ponte que fiction <-> réel
          const ficEv = isFic ? { ...e } : other;
          const realEv = isFic ? other : { ...e };
          ficEv.realLabel = realEv.title || realEv.label || ficEv.realLabel || null;
          ficEv.realYear = realEv.year ?? ficEv.realYear ?? null;
          let pb = [];
          try { pb = Array.isArray(realEv.predictedBy) ? realEv.predictedBy : JSON.parse(realEv.predictedBy || '[]'); } catch {}
          const ficTitle = ficEv.title || ficEv.label;
          if (ficTitle && !pb.includes(ficTitle)) pb.push(ficTitle);
          realEv.predictedBy = pb;
          d.upsertEventSync(ficEv);
          d.upsertEventSync(realEv);
          out.convergences++;
        }
      } catch {}
    }
    } catch (err) {
      out.errors.push({ id: e.id, error: String((err && err.message) || err) });
    }
  }
  return out;
}

export function buildEnvelope() {
  const events = readEvents();
  const clocks = events.filter(e => e.category === '⏰ HORLOGE' && e.doomsday_minutes != null)
                       .sort((a, b) => (b.year || 0) - (a.year || 0));
  const apocalypse_clock_seconds = clocks.length ? Math.round(clocks[0].doomsday_minutes * 60) : 85;
  const tip = events.filter(e => e.tipping && (e.year || 0) <= new Date().getFullYear() + 1);
  const recency = events.length ? tip.reduce((a, e) => a + Math.min(1, Math.max(0, ((e.year || 0) + 2100) / 4200)), 0) / events.length : 0;
  const singularity_index = Math.round(Math.min(1, 0.35 + 0.65 * recency) * 1000) / 1000;
  const mapped = events.map(e => {
    const group = GROUP_OF[e.category] || e.category || 'AUTRE';
    return {
      id: e.id || `evt-${e.year}-${(e.label || '').slice(0, 12)}`,
      timestamp: e.timestamp || new Date((e.year || 1970), 0, 1).toISOString(),
      year: e.year,
      category: (CAT_FILTER[e.category] || e.category || 'Autre'),
      group,
      groupColor: GROUP_COLOR[group] || '#9ca3af',
      title: e.label,
      description: e.description || '',
      url: e.url || '',
      source: e.whoWhat || '',
      impact_score: Math.round(Math.min(1, (e.value || 1000) / 49000) * 100) / 100,
      value: e.value,
      is_kinetic_signal: !!(e.tipping || e.verified),
      tipping: !!e.tipping,
      verified: e.verified !== false,
      doomsday_minutes: e.doomsday_minutes ?? null,
      realYear: e.realYear ?? null, realLabel: e.realLabel ?? null,
      predictedBy: Array.isArray(e.predictedBy) ? e.predictedBy : [],
      sources: Array.isArray(e.sources) ? e.sources : null,
      occurrences: e.occurrences ?? null,
      mergedInto: e.merged_into || null,
      relatedIds: Array.isArray(e.related_ids) ? e.related_ids : null,
      remedy: e.pharmakon_remedy_percent ?? e.remedy_percent ?? 50, poison: e.pharmakon_poison_percent ?? e.poison_percent ?? 50,
      sCurve: e.s_curve_phase ?? 3, convergences: e.convergences || '', grandFilter: e.grand_filter_analysis || '',
    };
  });
  return { apocalypse_clock_seconds, singularity_index, nela_status: { airgap: true, joules_per_action_score: 'Optimal', active_engine: 'Ollama' }, generated_at: new Date().toISOString(), events: mapped };
}

async function probe(url, ms = 1200) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    const r = await fetch(url, { signal: ctl.signal });
    clearTimeout(t);
    return r.ok ? await r.json().catch(() => ({})) : null;
  } catch { return null; }
}

// Dernier scan de la boucle agent : max(telemetry.json, scan_heartbeat.json) —
// le heartbeat est POSTé par l'agent (sentinel) à CHAQUE cycle de recherche/analyse.
export function readLastScan() {
  let best = null;
  const consider = (v) => { if (v && (!best || v > best)) best = v; };
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'telemetry.json'), 'utf8'));
    consider(j.last_scan || null); consider(j.ts || null);
  } catch {}
  try {
    const h = JSON.parse(fs.readFileSync(path.join(ROOT, 'scan_heartbeat.json'), 'utf8'));
    consider(h.last_scan || null);
  } catch {}
  return best;
}

export async function telemetry() {
  // v3.1.3 : plus de sonde cpuTemperature (Apple Silicon sans privilèges SMC -> pastille TEMP CPU supprimée)
  const [mem, cpu, graphics, fsSize, netConnsRaw, netStats] = await Promise.all([
    si.mem(), si.currentLoad(), si.graphics(), si.fsSize(), si.networkConnections(), si.networkStats(),
  ]);
  let netConns = netConnsRaw || [];
  if (netConns.length === 0) {
    const lsof = await new Promise(res => exec('lsof -iTCP -sTCP:LISTEN -P -n 2>/dev/null', { maxBuffer: 1 << 20 }, (e, out) => res(out || '')));
    netConns = (lsof || '').split('\n').slice(1).filter(Boolean).map(l => {
      const p = l.trim().split(/\s+/);
      const m = (p[8] || '').match(/^(.+):(\d+)$/);
      return { state: 'LISTEN', localAddress: m ? m[1] : '', localPort: m ? +m[2] : 0, protocol: 'TCP', pid: +p[1] };
    }).filter(c => c.localPort);
  }
  const listeners = netConns.filter(c => c.state === 'LISTEN');
  const external = listeners.filter(c => {
    const l = (c.localAddress || '').toLowerCase();
    if (l === '127.0.0.1' || l === '::1' || l === 'localhost' || l === '' || l === '::ffff:127.0.0.1') return false;
    if (l === '*' || l === '0.0.0.0' || l === '::') return false;
    return true;
  });
  const ollamaTags = await probe(`${OLLAMA_URL}/api/tags`);
  const ollamaUp = !!ollamaTags;
  const ollamaModels = (ollamaTags?.models || []).map(m => ({ name: m.name, size: m.size }));
  const exo = await probe(`${EXO_URL}/v1/models`, 800);
  const loadedBytes = ollamaModels.reduce((a, m) => a + (m.size || 0), 0);
  const cpuLoad = cpu.currentLoad || 0;
  const joulesPerAction = loadedBytes ? Math.round((cpuLoad / 100) * (loadedBytes / 1e9) * 12 * 10) / 10 : 0;
  const score = joulesPerAction === 0 ? 'Optimal' : joulesPerAction < 5 ? 'Élevé' : 'Critique';
  const gpu = (graphics?.controllers || [])[0] || {};
  // systeminformation renvoie le modèle GPU dans `model`, pas `name` (Apple Silicon)
  if (!gpu.name && gpu.model) gpu.name = gpu.model;
  // Fallback VRAM (VM / Apple Silicon UMA) : system_profiler SPDisplaysDataType
  if (!gpu.vram) {
    const sp = await new Promise(res => exec('system_profiler SPDisplaysDataType 2>/dev/null', { maxBuffer: 1 << 20 }, (e, out) => res(out || '')));
    const mv = (sp || '').match(/VRAM[^:]*:\s*([\d.]+)\s*(GB|Go|MB|Mo)/i);
    const mdyn = (sp || '').match(/VRAM \(Dynamic, Max\):\s*([\d.]+)\s*(GB|Go)/i);
    const chip = (sp || '').match(/Chipset Model:\s*(.+)/i);
    if (mv) gpu.vram = Math.round(parseFloat(mv[1]) * (mv[2].toUpperCase().startsWith('G') ? 1024 : 1));
    else if (mdyn) gpu.vram = Math.round(parseFloat(mdyn[1]) * 1024);
    if (chip && !(gpu.name || '').includes(chip[1].trim())) gpu.name = ((gpu.name || '') + ' ' + chip[1].trim()).trim();
    // Apple Silicon (M*) : pas de VRAM dédiée -> mémoire unifiée = RAM.
    // vramDynamic=true (remonté par systeminformation même sans system_profiler,
    // ex. PATH launchd sans /usr/sbin) suffit à conclure UMA.
    if (!gpu.vram && (/apple m/i.test(gpu.name || '') || gpu.vramDynamic)) {
      gpu.vram = Math.round(mem.total / 1e6);
      gpu.vramUsed = Math.round((mem.used || mem.active || 0) / 1e6);
      gpu.uma = true;
    }
    if (gpu.vram && gpu.vramUsed == null) gpu.uma = true; // mémoire unifiée: used non mesurable -> UMA
  }
  // v3.1.3 : modèle d'inférence ACTIF lu depuis le dernier cycle (scan_heartbeat.json),
  // exposé tel quel au front (pastille "Démon d'inférence" = modèle en service uniquement).
  let hb = {};
  try { hb = JSON.parse(fs.readFileSync(path.join(ROOT, 'scan_heartbeat.json'), 'utf8')); } catch {}
  const activeEngine = (hb.llm_backend === 'mlx-metal' ? 'MLX' : null) || (ollamaUp ? 'Ollama' : (exo ? 'Exo' : 'Aucun'));
  return {
    ts: new Date().toISOString(),
    last_scan: readLastScan(), // stamp du dernier cycle de l'agent de veille (boucle ~5 min)
    airgap: external.length === 0,
    external_listeners: external.map(c => `${c.localAddress}:${c.localPort} (${c.protocol})`),
    open_ports: listeners.map(c => ({ port: c.localPort, addr: c.localAddress, proto: c.protocol, pid: c.pid })),
    mem: { used: mem.active, total: mem.total, pct: Math.round((mem.active / mem.total) * 100) },
    cpu: { load: Math.round(cpuLoad * 10) / 10, cores: cpu.cpus?.length || null }, // plus de temp (pas de capteur SMC sans privilèges)
    gpu: { name: gpu.name || null, vram: gpu.vram || null, vramUsed: gpu.vramUsed ?? gpu.memoryUsed ?? null, uma: !!gpu.uma, temp: gpu.temperatureGpu || null },
    disk: (fsSize || []).map(d => ({ fs: d.fs, size: d.size, used: d.used, pct: Math.round(d.use) })),
    net: (netStats || [])[0] ? { rx: netStats[0].rx_bytes, tx: netStats[0].tx_bytes } : null,
    daemons: { ollama: { up: ollamaUp, url: OLLAMA_URL, models: ollamaModels }, exo: { up: !!exo, url: EXO_URL } },
    joules_per_action: joulesPerAction,
    joules_per_action_score: score,
    active_engine: activeEngine,
    active_model: hb.llm_model || null,   // modèle actuellement en service (dernier cycle)
    llm_backend: hb.llm_backend || null,
    llm_ms_avg: hb.llm_ms_avg ?? null,
  };
}

export function ragStatus() {
  let docs = 0, bytes = 0, files = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(db|sqlite|sqlite3|index|bin|jsonl|parquet|md|txt)$/i.test(f)) { docs++; bytes += st.size; files.push({ name: f, size: st.size, mtime: st.mtime }); }
    }
  };
  walk(RAG_DIR);
  let quarantine = [];
  if (fs.existsSync(QUARANTINE_LOG)) {
    quarantine = fs.readFileSync(QUARANTINE_LOG, 'utf8').split('\n').filter(Boolean).slice(-200).map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  }
  return { dir: RAG_DIR, documents: docs, bytes, db_mb: Math.round(bytes / 1e6 * 10) / 10, files: files.slice(-50), quarantine };
}

export async function purgeVram() {
  const actions = [];
  const tags = await probe(`${OLLAMA_URL}/api/tags`);
  for (const m of (tags?.models || [])) {
    try {
      await fetch(`${OLLAMA_URL}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m.name, keep_alive: 0 }) });
      actions.push(`ollama unload ${m.name}`);
    } catch {}
  }
  await new Promise(res => exec('purge', () => res()));
  actions.push('macOS purge (mémoire inactive libérée)');
  return { ok: true, actions, at: new Date().toISOString() };
}
