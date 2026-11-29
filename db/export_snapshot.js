// db/export_snapshot.js — Export lissé de la DB vers loom_data.json (PWA hors-ligne + GitHub Pages).
// Règles anti-zigzag sur la série Horloge de l'Apocalypse :
//   1) Time-bucketing : 1 point max par jour (GROUP BY date, valeur de clôture du jour),
//   2) Lissage EMA (alpha = 0.22) sur les valeurs récentes -> champ ema_clock_minutes,
//   3) Valeur brute exacte conservée dans raw_clock_seconds (pour le tooltip).
// Le frontend applique en plus smooth: 0.45 + smoothMonotone: 'x' (interpolation monotone ECharts).
// Écrit : <repo>/loom_data.json (Pages) et v2/web/public/loom_data.json (build PWA).
const fs = require('node:fs');
const path = require('node:path');
const db = require('./database.js');

const EMA_ALPHA = 0.22;

// Pour l'horloge, la date d'un réglage officiel se dérive de son ANNÉE (réglage annuel de janvier),
// pas du timestamp d'ingestion.
function clockDate(year) {
  const y = year ?? 2026;
  const yi = Math.floor(y);
  const frac = y - yi;
  const m = Math.min(11, Math.floor(frac * 12));
  const day = 1 + Math.floor(((frac * 12) % 1) * 28);
  return `${yi}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function exportFromDb() {
  let events = db.allEvents();
  // --- Horloge : bucketing 1 point/jour (clôture) + EMA + raw conservé ---
  const clockEv = events.filter(e => /horloge/i.test(e.category || '') || e.doomsday_minutes != null)
    .sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  if (clockEv.length) {
    const byDay = new Map(); // date -> { date, secs(close), raw[], e }
    for (const e of clockEv) {
      const d = clockDate(e.year);
      const secs = e.doomsday_minutes != null ? Math.round(e.doomsday_minutes * 60) : (e.apocalypse_clock_seconds ?? null);
      const prev = byDay.get(d);
      if (!prev) {
        byDay.set(d, { date: d, secs, raw: secs != null ? [secs] : [], e, timestamp: e.timestamp || `${d}T00:00:00` });
      } else {
        if (secs != null) prev.raw.push(secs);
        // clôture du jour = valeur du relevé le plus récent (par timestamp d'origine)
        if ((e.timestamp || '') >= (prev.timestamp || '')) { prev.secs = secs ?? prev.secs; prev.e = e; prev.timestamp = e.timestamp; }
      }
    }
    const days = [...byDay.values()].filter(x => x.secs != null).sort((a, b) => a.date < b.date ? -1 : 1);
    // EMA alpha=0.22 sur les clôtures journalières (chronologique)
    let ema = null;
    const clockOut = days.map(d => {
      ema = ema == null ? d.secs : EMA_ALPHA * d.secs + (1 - EMA_ALPHA) * ema;
      const y = parseInt(d.date.slice(0, 4), 10);
      return {
        ...d.e,
        id: d.e.id || `clock-${d.date}`,
        year: y + (new Date(d.date + 'T00:00:00Z').getUTCMonth() / 12),
        timestamp: d.timestamp || `${d.date}T00:00:00`,
        date: d.date,
        doomsday_minutes: Math.round((d.secs / 60) * 1000) / 1000, // clôture du jour
        apocalypse_clock_seconds: d.secs,
        ema_clock_minutes: Math.round((ema / 60) * 1000) / 1000,   // lissé EMA (alpha=0.22)
        raw_clock_seconds: d.raw.length ? d.raw : [d.secs],        // brut exact pour tooltip
      };
    });
    const originals = new Set(clockEv.map(e => e.id));
    events = events.filter(e => !originals.has(e.id)).concat(clockOut);
    events.sort((a, b) => (a.year || 0) - (b.year || 0));
  }
  return events;
}

function exportFromJsonFallback() {
  const p = path.join(db.ROOT, 'loom_data.json');
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// ---------- Passe Lean v3.0.5 (loom.db -> loom_data.json) ----------
// 1. x_year float précis (4 décimales) depuis le timestamp ISO complet ; `year` entier
//    uniquement en secours quand aucune date précise n'existe (supprime les artefacts "2026.0").
// 2. Bornes anti-NaN : value bornée, impact_score / singularity_index dans [0,1],
//    événements à date aberrante (hors [-2700, 2110]) écartés, tri strict chronologique.
// 3. Courbe Fiction : indice cumulatif lissé (EMA alpha=0.35) trié par x_year croissant —
//    plus de chute verticale artificielle entre deux œuvres (ex. Problème à trois corps / Avatar).
// 4. Intégrité référentielle : zéro lien orphelin (realLabel sans cible, predictedBy sans
//    fiction, related_ids hors ids connus), liens Fiction<->Avéré rendus strictement
//    bidirectionnels, listes dédupliquées.
function tsToYear(ts) {
  if (!ts || typeof ts !== 'string') return null;
  const t = new Date(ts);
  if (isNaN(t.getTime())) return null;
  const y = t.getUTCFullYear();
  return y + (t.getTime() - Date.UTC(y, 0, 1)) / (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1));
}

// v3.1.0 : canonisation des brins — toute variante émise par le LLM local est mappée sur
// les 11 brins canoniques de The Loom (fin des doublons dans la légende).
const CAT_SYNONYMS = [
  [/cyber|hack|attaque|malware|ransomware|sécurité|securite|virus/i, '☢️ ENTROPIE'],
  [/cognition|ai safety|ai\b|intelligence artificielle|llm|agi/i, '🔵 COGNITION'],
  [/infrastructure|panne|outage|indisponib|email|cloud|datacenter|service/i, '☢️ ENTROPIE'],
  [/économie|economie|economy|finance|bourse|marché|marche/i, '🏛️ POLITIQUE'],
  [/industrie|robot/i, '🤖 ROBOTIQUE'],
  [/santé|sante|médecine|medecine|biotech|vivant|génétique|genetique/i, '🟢 BIOTECH'],
  [/noosph|réseau|reseau|network|internet|web social/i, '✨ NOOSPHÈRE'],
  [/climat|biodivers|environnement|réchauffement|rechauffement/i, '🌡️ CLIMAT'],
  [/espace|spatial|lune|mars|fusée|fusee|satellite|spatial/i, '🟣 ESPACE'],
  [/politique|géopolitique|geopolitique|gouvern|état|etat|loi|régulation|regulation|traité|traite/i, '🏛️ POLITIQUE'],
  [/fiction|imaginaire|prospect/i, '🔮 IMAGINAIRE'],
  [/horloge|apocalypse|doomsday/i, '⏰ HORLOGE'],
  [/singular/i, '⚪ SINGULARITÉ'],
  [/hardware|puce|semiconduct|gpu|compute|transistor|quantum|quantique/i, '🟡 HARDWARE'],
];
// variantes emoji historiques -> brin canonique unique (fin des doublons de légende)
const EMOJI_CANON = {
  '☠️ RISQUES CYBER': '☢️ ENTROPIE',
  '💊 MÉDECINE': '🟢 BIOTECH',
};
function canonCategory(cat) {
  if (!cat || typeof cat !== 'string') return cat;
  if (EMOJI_CANON[cat]) return EMOJI_CANON[cat];
  if (/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u.test(cat)) return cat; // déjà un brin emoji canonique
  for (const [re, canon] of CAT_SYNONYMS) if (re.test(cat)) return canon;
  return cat;
}

function leanPass(events) {
  let orphanRemoved = 0, linksSymmetrized = 0;
  const nowYear = tsToYear(new Date().toISOString());
  // v3.1.5 : mois de sortie réels (fraction d'année) pour les œuvres FICTION connues ;
  // sinon spread déterministe (hash du titre) dans [0.05, 0.85] — jamais d'empilement vertical.
  const FICTION_MONTH = {
    'wargames': 5 / 12, 'gattaca': 9 / 12, 'minority report': 5 / 12, 'terminator': 9 / 12,
    'neuromancien': 6 / 12, 'neuromancer': 6 / 12, 'ghost in the shell': 5 / 12, 'matrix': 2 / 12,
    'carbone modifié': 4 / 12, 'altered carbon': 4 / 12, 'pluto': 0.10, 'problème à trois corps': 0.5,
    'three-body': 0.5, 'avatar': 11 / 12, 'her': 11 / 12, 'ex machina': 3 / 12, 'westworld': 0.5,
    "don't look up": 11 / 12, '1984': 5 / 12, 'fondation': 0.5, 'meilleur des mondes': 0.5,
    'brave new world': 0.5, 'r.u.r.': 0.05, 'metropolis': 0.05, '2001': 3 / 12, 'colossus': 8 / 12,
    'blade runner': 5 / 12, 'snow crash': 0.5, 'samouraï virtuel': 0.5, 'dune': 7 / 12,
    'machine stops': 0.05, 'i have no mouth': 0.5, 'star wars': 4 / 12, 'frankenstein': 0.05,
    'guerre des mondes': 0.5, 'planète des singes': 0.5, 'solaris': 0.5,
  };
  const ficSpread = (title, year) => {
    const t = String(title || '').toLowerCase();
    for (const [k, m] of Object.entries(FICTION_MONTH)) if (t.includes(k)) return m;
    let h = 0; for (const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return 0.05 + (h % 81) / 100; // 0.05..0.85 déterministe
  };
  const isFicCat = c => /imaginaire|fiction/i.test(c || '');
  for (const e of events) {
    const xy = tsToYear(e.timestamp);
    // v3.1.5 : FICTION -> x_year depuis l'ANNÉE CANONIQUE de l'œuvre (year), jamais depuis
    // ingested_at (2026-11-13) ; spread par mois de sortie si year entier.
    const fic = isFicCat(e.category) || (isFinite(e.year) && e.year > nowYear + 1e-9);
    if (fic && isFinite(e.year)) {
      const frac = Number.isInteger(e.year) ? ficSpread(e.title || e.label, e.year) : (e.year % 1);
      e.x_year = Math.round((e.year + (frac || 0)) * 1e4) / 1e4;
      e.year = e.x_year;
      // v3.1.5 : date affichée = date canonique de l'œuvre, JAMAIS la date d'ingestion (2026-11-13)
      e.date = `${Math.floor(e.x_year)}-${String(1 + Math.floor(((frac || 0) * 12)) % 12).padStart(2, '0')}-15`;
    } else if (xy != null && isFinite(xy)) {
      e.x_year = Math.round(xy * 1e4) / 1e4;
      e.year = e.x_year;
      if (!e.date) e.date = String(e.timestamp).slice(0, 10);
    } else if (typeof e.x_year === 'number' && isFinite(e.x_year)) {
      e.year = e.x_year;
    } else if (isFinite(e.year)) {
      e.x_year = Math.round(e.year * 1e4) / 1e4; // v3.1.4 : aucun x_year null (year entier en secours)
    }
    // v3.0.6 : aucun fait ne peut être daté du futur — tout jalon x_year > MAINTENANT
    // est un prospectif, rattaché au brin FICTION / IMAGINAIRE (seul brin autorisé > now).
    if (isFinite(e.year) && e.year > nowYear + 1e-9 && !/imaginaire|fiction/i.test(e.category || '')) {
      e.category = '🔮 IMAGINAIRE';
    }
    // v3.1.0 : canonisation du brin (variantes LLM -> 11 brins canoniques)
    e.category = canonCategory(e.category);
    if (!isFinite(+e.value) || e.value == null) e.value = 1000;
    e.value = Math.min(60000, Math.max(0, Number(e.value) || 0));
    if (e.impact_score != null && isFinite(+e.impact_score)) e.impact_score = Math.min(1, Math.max(0, +e.impact_score));
    if (e.singularity_index != null && isFinite(+e.singularity_index)) e.singularity_index = Math.min(1, Math.max(0, +e.singularity_index));
  }
  events = events.filter(e => isFinite(e.year) && e.year >= -2700 && e.year <= 2110);
  events.sort((a, b) => (a.x_year ?? a.year) - (b.x_year ?? b.year)); // tri strict chronologique
  // v3.1.4 : x_year EXPLICITES pour tous les jalons prospectifs (aucun None), strictement
  // croissants sur l'horizon 2028 -> 2100 (ex-aequo étalés de +0.002 an).
  let lastProsX = nowYear;
  for (const e of events) {
    const y0 = e.x_year ?? e.year;
    if (!(y0 > nowYear + 1e-9)) continue;
    let x = (typeof e.x_year === 'number' && isFinite(e.x_year)) ? e.x_year : (isFinite(e.year) ? e.year : nowYear + 1);
    if (x <= lastProsX) x = lastProsX + 0.002;
    e.x_year = Math.round(x * 1e4) / 1e4;
    e.year = e.x_year;
    if (!e.date) e.date = `${Math.floor(e.x_year)}-06-01`;
    lastProsX = e.x_year;
  }
  events.sort((a, b) => (a.x_year ?? a.year) - (b.x_year ?? b.year)); // re-tri après normalisation
  // courbe Fiction : EMA cumulée sur la série UNIFIÉE (historiques + prospectifs, un seul
  // tenant, triée par x_year) — chaque jalon prospectif s'additionne dans la continuité du
  // niveau atteint à MAINTENANT : zéro remise à zéro, zéro chute à la frontière.
  const fic = events.filter(e => /imaginaire|fiction/i.test(e.category || ''));
  let ema = null; const A = 0.35;
  for (const e of fic) { ema = ema == null ? e.value : A * e.value + (1 - A) * ema; e.value = Math.round(ema); }
  // relations Fiction <-> Avéré
  const ids = new Set(events.map(e => e.id));
  const byTitle = new Map();
  for (const e of events) { const t = e.title || e.label; if (t && !byTitle.has(t)) byTitle.set(t, e); }
  const ficTitles = new Set(fic.map(e => e.title || e.label));
  const parseList = v => {
    if (Array.isArray(v)) return v;
    try { const p = JSON.parse(v || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
  };
  for (const e of events) {
    const selfTitle = e.title || e.label;
    if (e.realLabel) {
      const target = byTitle.get(e.realLabel);
      if (target && Math.abs((target.year || 0) - (e.realYear ?? target.year ?? 0)) <= 2) {
        const pb = parseList(target.predictedBy);
        if (!pb.includes(selfTitle)) { pb.push(selfTitle); linksSymmetrized++; }
        target.predictedBy = pb;
      } else { e.realLabel = null; e.realYear = null; orphanRemoved++; } // lien mort
    }
    if (e.predictedBy != null) {
      const pb = parseList(e.predictedBy);
      const clean = [...new Set(pb.filter(l => ficTitles.has(l)))];
      orphanRemoved += pb.length - clean.length;
      e.predictedBy = clean.length ? clean : null;
    }
    if (e.related_ids != null) {
      const r = parseList(e.related_ids);
      const clean = [...new Set(r.filter(id => ids.has(id)))];
      orphanRemoved += r.length - clean.length;
      e.related_ids = clean.length ? clean : null;
    }
  }
  return { events, orphanRemoved, linksSymmetrized, fictionPoints: fic.length };
}

(async () => {
  let events;
  try {
    const c = db.counts();
    events = c.events > 0 ? exportFromDb() : exportFromJsonFallback();
    console.log(`export depuis ${c.events > 0 ? 'loom.db' : 'loom_data.json (fallback)'} : ${events.length} événements`);
  } catch (e) {
    console.warn('DB indisponible, fallback JSON:', e.message);
    events = exportFromJsonFallback();
  }
  // --- Passe Lean : x_year précis, tri strict, EMA Fiction, relations nettoyées ---
  const lean = leanPass(events);
  events = lean.events;
  console.log(`lean: -${lean.orphanRemoved} lien(s) orphelin(s), +${lean.linksSymmetrized} lien(s) symétrisé(s), ${lean.fictionPoints} points Fiction lissés (EMA)`);
  // --- Allègement du snapshot : aucun vecteur/champ interne, doublons supprimés, JSON compact ---
  // Le front PWA ne consomme pas : summary (doublon de description), remedy_text/poison_text
  // (non mappés), final_note (non mappé), title/source/source_url (doublons de label/whoWhat/url),
  // img, raw, et aucun embedding/vecteur. On ne garde que les champs lus par v2/web/src.
  const DROP = new Set(['summary', 'remedy_text', 'poison_text', 'final_note', 'img', 'raw', 'embedding', 'vector', 'raw_html',
    'remedy_percent', 'poison_percent',            // doublons de pharmakon_*_percent
    'singularity_index',                            // recalculé côté front (champ global)
    'source',                                       // v3.2.0 : doublon mort de whoWhat (front ne lit que whoWhat)
    'title', 'source_url',                          // v3.2.0 : doublons morts de label/url (front ne lit que label/url)
    'apocalypse_clock_seconds', 'ema_clock_minutes', 'raw_clock_seconds']); // dérivés horloge (doomsday_minutes suffit)
  const light = events.map(e => {
    const o = {};
    for (const [k, v] of Object.entries(e)) {
      if (DROP.has(k)) continue;
      if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) continue; // aucun champ vide/null inutile
      if (k === 'title' && 'label' in e && v === e.label) continue;
      if (k === 'source' && 'whoWhat' in e && v === e.whoWhat) continue;
      if (k === 'source_url' && 'url' in e && v === e.url) continue;
      if (k === 's_curve_label') continue; // doublon textuel de s_curve_phase
      if (k === 'sources' && Array.isArray(v)) {
        // occurrences médias : on garde source + url uniquement (le title de chaque occurrence alourdit sans être affiché)
        o[k] = v.map(s => (s && typeof s === 'object' ? { ...(s.source ? { source: s.source } : {}), ...(s.url ? { url: s.url } : {}) } : s));
        continue;
      }
      o[k] = v;
    }
    return o;
  });
  const json = JSON.stringify(light); // compact : pas d'indentation (divise la taille par ~3)
  const targets = [
    path.join(db.ROOT, 'loom_data.json'),
    path.join(db.ROOT, 'v2', 'web', 'public', 'loom_data.json'),
  ];
  // v3.1.2 : last_scan / cycle_timestamp estampillés à CHAQUE export, atomiquement
  // (tmp + rename), dans public/ ET dist/ à côté de loom_data.json — même en mode dégradé.
  const stampTelemetry = () => {
    const now = new Date().toISOString();
    let hb = {};
    try { hb = JSON.parse(fs.readFileSync(path.join(db.ROOT, 'scan_heartbeat.json'), 'utf8')); } catch {}
    let tel = {};
    try { tel = JSON.parse(fs.readFileSync(path.join(db.ROOT, 'telemetry.json'), 'utf8')); } catch {}
    const lastScan = hb.last_scan || tel.last_scan || now;
    const cycleTs = hb.cycle_timestamp || lastScan;
    // on ne fait QUE rafraîchir les stamps de cycle : la télémétrie riche (mem/gpu/cpu/daemons)
    // du HUD NelaSubstrat est conservée telle quelle — aucune régression visuelle.
    tel.ts = now;
    tel.last_scan = lastScan;
    tel.cycle_timestamp = cycleTs;
    return {
      'telemetry.json': JSON.stringify(tel),
      'scan_heartbeat.json': JSON.stringify({ ...hb, last_scan: lastScan, cycle_timestamp: cycleTs }),
    };
  };
  const stamped = stampTelemetry();
  // Cible souveraine : si le build dist/ existe, le mettre à jour directement à chaque cycle
  // (l'instance Caddy+Funnel voit les données fraîches sans recompiler l'UI). On y copie aussi
  // les fichiers de télémétrie volatils pour que le dashboard statique les lise frais.
  const distDir = path.join(db.ROOT, 'v2', 'web', 'dist');
  const extraDirs = [path.join(db.ROOT, 'v2', 'web', 'public')];
  if (fs.existsSync(distDir)) {
    targets.push(path.join(distDir, 'loom_data.json'));
    extraDirs.push(distDir);
  }
  for (const dir of extraDirs) {
    for (const [name, content] of Object.entries(stamped)) {
      try {
        const dst = path.join(dir, name);
        fs.writeFileSync(dst + '.tmp', content);
        fs.renameSync(dst + '.tmp', dst); // écriture atomique
      } catch {}
    }
    for (const extra of ['rag.json']) {
      const src = path.join(db.ROOT, extra);
      if (fs.existsSync(src)) {
        try {
          const dst = path.join(dir, extra);
          fs.copyFileSync(src, dst + '.tmp');
          fs.renameSync(dst + '.tmp', dst);
        } catch {}
      }
    }
  }
  for (const t of targets) {
    fs.mkdirSync(path.dirname(t), { recursive: true });
    // écriture atomique : tmp + rename (jamais de loom_data.json tronqué en cours de lecture)
    const tmp = t + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, t);
    console.log('écrit:', path.relative(db.ROOT, t));
  }
  const clock = events.filter(e => e.doomsday_minutes != null);
  console.log(`horloge exportée: ${clock.length} points (bucket 1/jour, EMA alpha=${EMA_ALPHA}, raw_clock_seconds conservé)`);
  // v3.1.1 : hygiène H24 à chaque cycle — checkpoint WAL (tronque loom.db-wal) + optimize
  try { db.maintenance(); console.log('maintenance: wal_checkpoint(TRUNCATE) + optimize OK'); } catch (e) { console.warn('maintenance:', e.message); }
})().catch(e => { console.error('FATAL', e); process.exit(1); });
