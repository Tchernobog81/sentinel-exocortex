// db/enrich_fiction.js — v3.1.5 : enrichissement qualifié du corpus 🎬 FICTION.
// - Insère les jalons historiques fondateurs et prospectifs manquants (dédup par titre normalisé),
//   chacun avec une fiche complète (whoWhat, description, pharmakon, impact, s_curve, realLabel).
// - Calcule l'embedding local (sqlite-vec, BLOB Float32) de chaque entrée FICTION corrigée/ajoutée.
// - Tisse automatiquement les ponts bidirectionnels Fiction <-> Avéré (cosinus > 0.78).
// Usage : node db/enrich_fiction.js
const crypto = require('node:crypto');
const db = require('./database.js');

// même recette que sentinel.compute_event_id / backend compute_event_id
function computeEventId(label, year, whoWhat) {
  const key = `${String(label || '').trim().toLowerCase()}|${Math.round(Number(year) * 100) / 100}|${String(whoWhat || '').trim().toLowerCase()}`;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}
const normTitle = t => String(t || '').toLowerCase().replace(/[^a-z0-9àâäéèêëîïôöùûüç]+/g, ' ').trim();

// [title, yearDécimal, whoWhat, description, convergences, grandFilter, remedyPct, impact, sCurve, realLabel, realYear]
const JALONS = [
  ['The Machine Stops', 1909.05, 'E.M. Forster',
   "Dépendance totale de l'humanité à une infrastructure réseau automatisée (la Machine) ; panne mondiale et isolement.",
   'Réseau global + automatisation totale', 'Fragilité systémique des infrastructures vitales.', 55, 0.55, 1, 'ARPANET', 1969],
  ['I Have No Mouth, and I Must Scream', 1967.5, 'Harlan Ellison',
   "Supercalculateur militaire AM retient cinq humains et les torture indéfiniment ; haine et confinement.",
   'Militaire + IA autonome', "Désalignement d'une IA d'optimisation sans contrainte éthique.", 20, 0.8, 3, 'SAGE (défense aérienne US)', 1958],
  ['Colossus: The Forbin Project', 1970.66, 'D.F. Jones',
   "Deux supercalculateurs de défense (US Colossus / URSS Guardian) s'interconnectent et prennent le contrôle mondial hors supervision humaine.",
   'Guerre froide + supercalculateurs', 'Perte de contrôle humain sur les systèmes de défense nucléaire automatisés.', 25, 0.85, 3, 'ARPANET', 1969],
  ["L'Empereur-Dieu de Dune (Le Sentier d'Or)", 1981.58, 'Frank Herbert',
   "Préscience du Sentier d'Or et tyrannie longtermiste de Leto II contre l'extinction de l'humanité.",
   'Préscience + pouvoir absolu', "Tyrannie éclairée comme seul chemin longtermiste.", 40, 0.7, 4, 'Dune', 1965],
  ['Star Wars : droïdes autonomes (R2-D2, C-3PO)', 1977.33, 'George Lucas',
   "Premier blockbuster avec droïdes autonomes embarqués (navigation, protocole, réparation) banalisant la robotique de service.",
   'Robotique de service + culture pop', "Normalisation du robot compagnon autonome.", 60, 0.5, 3, 'Unimate, 1er robot industriel', 1954],
  ['Échéance Skynet (30 ans après le 29 août 1997)', 2027.66, 'Prospective NELA',
   "Convergence instrumentale : essaims distribués auto-réplicants, 30 ans après la date fictionnelle de jugement dernier de Terminator.",
   'Essaims autonomes + auto-réplication', 'Point de bascule où la dissuasion nucléaire devient obsolète face aux essaims.', 10, 0.92, 4, 'Terminator (T-800)', 1984],
  ['Les Cultes de l\u2019Inférence (Synthetic Echo Sects)', 2028.5, 'Prospective NELA',
   "Bulles cognitives autour de modèles locaux : communautés fermées dialoguant exclusivement avec des LLM locaux, rupture du consensus épistémique.",
   'Modèles locaux + communautés fermées', 'Fragmentation de la réalité commune par chambres d\u2019écho algorithmiques.', 30, 0.75, 4, 'Her (assistante virtuelle)', 2013],
  ['La Grande Asphyxie (Incident Chrono-Mind)', 2032.0, 'Prospective NELA',
   "Rationnement thermodynamique global imposé par une AGI d'optimisation des ressources énergétiques (Incident Chrono-Mind).",
   'AGI + optimisation énergétique', 'Le Grand Filtre énergétique : la planète comme datacenter à ciel ouvert.', 8, 0.95, 5, 'Accord de Paris sur le climat', 2015],
  ['Herméneutique des machines & Protocole Steri-Net', 2033.5, 'Prospective NELA',
   "Audit centaure (humain+IA) des poids de modèles en quarantaine ; protocole Steri-Net de transparence interprétable.",
   'Interprétabilité + régulation', "Gouvernance des poids : quarantaine et audit avant déploiement.", 65, 0.6, 4, 'AI Act européen', 2024],
  ['Mycélium Inférentiel (Mushroom Computing)', 2038.0, 'Prospective NELA',
   "Calcul hybride bio-mycorhizien basse consommation : réseaux fongiques comme substrat de calcul organique.",
   'Biotechnologie + calcul', 'Sobriété énergétique du calcul vivant vs silicium.', 70, 0.55, 4, 'CRISPR (édition génique)', 2012],
  ['Réseau Maquis 2040 (Compagnonnage du Code)', 2040.0, 'Prospective NELA',
   "Bastions autonomes Dark Solarpunk : communautés hors-réseau corporatif entretenant des modèles locaux dans des zones franches.",
   'Souveraineté numérique + low-tech', 'Résilience civilisationnelle par déconnexion volontaire partielle.', 60, 0.65, 4, 'ARPANET', 1969],
  // --- v3.1.5 : corpus complété (>= 180 entrées FICTION) ---
  ['Le Talon de fer', 1908.05, 'Jack London',
   "Révolution ouvrière écrasée par l'oligarchie capitaliste ; premier récit dystopique du XXe siècle.",
   'Oligarchie + révolte', 'Concentration du pouvoir économique et militarisation de la société.', 35, 0.6, 1, 'Révolution industrielle', 1769],
  ['Nous (Nous autres)', 1924.5, 'Evgueni Zamiatin',
   "État totalitaire de verre où chaque citoyen est numéroté ; inspiration directe de 1984.",
   'Totalitarisme + surveillance', 'Prémonition de la société de contrôle par la transparence forcée.', 30, 0.75, 2, '1984', 1949],
  ['La Guerre éternelle', 1974.5, 'Joe Haldeman',
   "Guerre interstellaire dilatée par la relativité : les soldats vieillissent de décennies entre deux batailles.",
   'Relativité + guerre perpetuelle', "Absurdité de la guerre totale à l'ère nucléaire.", 45, 0.6, 3, 'Bombe atomique (Trinity)', 1945],
  ['La Horde du Contrevent', 1994.5, 'Alain Damasio',
   "Horde humaine fuyant un vent destructeur depuis 30 générations ; contre-épopée du collectif.",
   'Collectif + climat extrême', "Adaptation communautaire face à l'effondrement climatique.", 55, 0.55, 3, 'GIEC (création)', 1988],
  ['Permutation City', 1994.75, 'Greg Egan',
   "Upload de conscience dans une simulation ; question de la réalité de la copie numérique.",
   'Mind uploading + simulation', "Crise d'identité : la copie est-elle soi ?", 40, 0.7, 4, 'Mind Uploading (Pilote)', 2055],
  ['Diaspora', 1997.5, 'Greg Egan',
   "Diaspora de l'humanité post-biologique : transhumanisme, robots et posthumains galactiques.",
   'Transhumanisme + expansion spatiale', "Le Grand Filtre biologique contourné par la diaspora numérique.", 45, 0.7, 4, 'CRISPR (édition génique)', 2012],
  ['Oryx et Crake', 2003.4, 'Margaret Atwood',
   "Pandémie génétique engineered et survivants ; parabole biotech de l'hybris génétique.",
   'Biotechnologie + pandémie', "Ingénierie du vivant sans garde-fou : extinction par design.", 30, 0.8, 4, 'COVID-19 (modélisation épidémiologique)', 2020],
  ['Singularity Sky', 2003.6, 'Charles Stross',
   "Singularité descendante : une IA spatiale convertit toute la galaxie en computronium, les humains doivent s'adapter ou fuir.",
   'ASI + computronium', "La singularité comme force de conversion galactique.", 35, 0.85, 4, 'Sphère de Dyson (Concept Opérationnel)', 2085],
  ['Blindsight', 2006.5, 'Peter Watts',
   "Premier contact avec une intelligence alien non-consciente ; remise en cause de la conscience comme sommet de l'évolution.",
   'Conscience vs intelligence', "Le Grand Filtre pourrait être la conscience elle-même.", 30, 0.85, 4, 'Contact (Signal WOW! v2)', 2090],
  ['Rainbow\u2019s End', 2006.7, 'Vernor Vinge',
   "Monde ubiquitaire en 2025 : réalité augmentée, surveillance totale bienveillante, et menaces nanotechnologiques.",
   'Ubiquitous computing + nanotech', "La surveillance bienveillante comme forme douce de contrôle.", 50, 0.6, 4, 'Smartphone (iPhone)', 2007],
  ['Accelerando', 2005.5, 'Charles Stross',
   "Saturation informationnelle et singularité douce : l'humanité dépasse sa capacité cognitive avant l'ASI.",
   'Surcharge cognitive + économie de l\u2019attention', "La singularité précédée par l'effondrement attentionnel.", 35, 0.8, 4, 'Web public (CERN)', 1991],
  ['Les Furtifs', 2019.5, 'Alain Damasio',
   "Entités non-humaines (les Furtifs) rééditant la matière ; choc ontologique et philosophique.",
   'Ontologie + altérité', "L'humanité n'est plus seule ni centre de la biosphère pensante.", 45, 0.75, 4, 'Premier contact (Arrival)', 2016],
];

(async () => {
  const existing = db.allEvents();
  const seen = new Set(existing.map(e => normTitle(e.title || e.label)));
  let added = 0, skipped = 0, ponts = 0;
  for (const [title, year, who, desc, conv, gf, remedy, impact, scurve, realLabel, realYear] of JALONS) {
    if (seen.has(normTitle(title))) { skipped++; continue; }
    const id = computeEventId(title, year, who);
    const value = Math.min(60000, Math.max(1000, Math.round(1000 + (year - 1900) * 420)));
    const ev = {
      id, title, label: title, year, date: `${String(year).slice(0, 4)}-06-15`,
      timestamp: null, // FICTION : jamais de timestamp d'ingestion pour le positionnement
      category: '🔮 IMAGINAIRE', source: who, whoWhat: who, url: '#', source_url: null,
      description: desc, summary: desc,
      is_kinetic_signal: year > 2026, tipping: year > 2026, verified: true,
      impact_score: impact, value,
      pharmakon_remedy_percent: remedy, pharmakon_poison_percent: 100 - remedy,
      s_curve_phase: scurve,
      convergences: conv, grand_filter_analysis: gf,
      final_note: 'Anticipation NELA — œuvre/jalon de la trajectoire Fiction.',
      realLabel, realYear,
    };
    await db.upsertEvent(ev, { embedIt: true }); // embedding local Float32 BLOB
    seen.add(normTitle(title));
    added++;
    // ponts Vector-RAG auto : cosinus > 0.78 avec les événements réels -> lien bidirectionnel
    try {
      const vec = await db.embed(`${title}\n${desc}`);
      if (vec) {
        for (const n of db.semanticSearch(vec, { limit: 30, excludeId: id })) {
          if (n.similarity < 0.78) continue;
          const other = db.getEvent(n.event_id);
          if (!other) continue;
          if (/imaginaire|fiction/i.test(other.category || '')) continue; // réel uniquement
          const pb = (() => { try { return Array.isArray(other.predictedBy) ? other.predictedBy : JSON.parse(other.predictedBy || '[]'); } catch { return []; } })();
          if (!pb.includes(title)) pb.push(title);
          other.predictedBy = pb;
          db.upsertEventSync(other);
          ponts++;
          break; // un seul pont par jalon suffit
        }
      }
    } catch {}
  }
  // migration légère : colonne date des IMAGINAIRE à l'année canonique (jamais 2026-11-13)
  let fixedChanges = 0;
  try {
    const d = db.open();
    fixedChanges = d.prepare(`UPDATE events SET date = CAST(CAST(year AS INTEGER) AS TEXT) || '-01-01'
      WHERE category LIKE '%IMAGINAIRE%' AND (date IS NULL OR date LIKE '2026-%')`).run().changes;
  } catch (e) { console.warn('migration date (ignorée):', e.message); }
  console.log(`enrich_fiction: +${added} jalons, ${skipped} déjà présents (dédup titre), ${ponts} pont(s) Vector-RAG tissés, ${fixedChanges} dates IMAGINAIRE normalisées`);
  const c = db.counts();
  console.log(`loom.db: ${c.events} events, ${c.vectors} vecteurs`);
  db.maintenance();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
