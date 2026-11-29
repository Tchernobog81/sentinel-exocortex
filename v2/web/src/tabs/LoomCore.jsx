import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock3, Radio, X, ArrowLeftRight, FileJson } from 'lucide-react';
import OscilloScope, { XMIN, XMAX, SYN_COLOR, INITIAL_VIEW_STATE } from './OscilloScope.jsx';
import { LOOM_VERSION } from '../version.js';

export { LOOM_VERSION };

// ============================================================
//  LOOM CORE — moteur « Oscilloscope Télémétrique » (SVG 78%)
//  + « Sismographe Spectral & Scrubber Magnétique » (22%).
//  Acquis préservés : modale centrée + nav ⇄, verrou 100dvh,
//  bandeau supérieur non tronqué, chemins relatifs, air-gap.
// ============================================================

// similarité sémantique légère (Jaccard sur tokens) pour les ponts de convergence
const STOP = new Set(['le','la','les','de','des','du','et','en','un','une','au','aux','ce','cet','cette','pour','par','sur','dans','que','qui','est','sont','a','été','plus','pas','avec','sans','the','of','and','a','an','in','to','or']);
const toks = s => new Set(String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9àâäéèêëîïôöùûüç\s]/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)));
const jaccard = (A, B) => { if (!A.size || !B.size) return 0; let i = 0; for (const w of A) if (B.has(w)) i++; return i / (A.size + B.size - i); };

const isFiction = e => /fiction|imaginaire/i.test((e.category || '') + ' ' + (e.group || ''));

export default function LoomCore({ envelope, events, allEvents, filters, setFilters, clockSmooth, clockAlpha = 0.22, lastScan }) {
  const [selected, setSelected] = useState(null);
  const [activeId, setActiveId] = useState(null);   // carte active de la liste (jump & zoom)
  const [hiddenGroups, setHiddenGroups] = useState({});
  const [hoverGroup, setHoverGroup] = useState(null);
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);
  const [kineticOnly, setKineticOnly] = useState(false);
  const [win, setWin] = useState({ ...INITIAL_VIEW_STATE.win }); // ouverture par défaut : 1900 -> aujourd'hui
  const winRef = useRef(win);
  winRef.current = win;
  const hiddenRef = useRef(hiddenGroups); hiddenRef.current = hiddenGroups;
  const searchStateRef = useRef(search); searchStateRef.current = search;

  window.__selectEvent = ev => setSelected(ev);
  window.__loom = {
    version: LOOM_VERSION,
    selectEvent: ev => setSelected(ev),
    setWindow: w => setWin(w),
    getWindow: () => ({ ...winRef.current }),
    reset: () => setWin({ x0: XMIN, x1: XMAX }),
    getState: () => ({ win: { ...winRef.current }, hidden: { ...hiddenRef.current }, search: searchStateRef.current, kineticOnly }),
  };

  const allEvts = useMemo(() => (allEvents || events || []).filter(e => !e.mergedInto), [allEvents, events]);
  const evts = useMemo(() => (events || []).filter(e => !e.mergedInto), [events]);
  const nowYear = new Date().getFullYear() + new Date().getMonth() / 12;
  window.__loomEvents = evts;

  const groups = useMemo(() => {
    const g = {};
    for (const e of allEvts) g[e.group] = e.groupColor;
    return g;
  }, [allEvts]);

  // ---- horloge de l'apocalypse (header) ----
  const clockSeries = useMemo(() => {
    return allEvts.filter(e => e.doomsday_minutes != null).sort((a, b) => (a.year || 0) - (b.year || 0))
      .map(e => ({ year: e.year, seconds: Math.round(e.doomsday_minutes * 60) }));
  }, [allEvts]);
  const smoothed = useMemo(() => {
    if (!clockSeries.length) return envelope.apocalypse_clock_seconds ?? 85;
    const w = Math.max(1, clockSmooth | 0);
    const tail = clockSeries.slice(-w).map(c => c.seconds);
    return Math.round(tail.reduce((a, b) => a + b, 0) / tail.length) || clockSeries[clockSeries.length - 1].seconds;
  }, [clockSeries, envelope.apocalypse_clock_seconds, clockSmooth]);

  // ---- index plein texte + index des labels : pré-calculés en UNE passe mémoïsée ----
  const searchIndex = useMemo(() => allEvts.map(e => ({ e, hay: `${e.title || ''} ${e.description || ''} ${e.convergences || ''}`.toLowerCase() })), [allEvts]);
  const labelIndex = useMemo(() => {
    const m = new Map();
    for (const e of allEvts) {
      const k = e.title || '';
      if (!k) continue;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(e);
    }
    return m;
  }, [allEvts]);

  // ---- ponts de convergence inter-brins (nav ⇄ de secours) : calculés en tâche idle ----
  const [bridges, setBridges] = useState([]);
  useEffect(() => {
    const compute = () => {
      const base = evts.filter(e => (e.year || 0) >= 1500).slice(-300);
      const items = base.map(e => ({ e, t: new Set([...toks(e.title), ...toks(e.convergences), ...toks(e.description)]) }));
      const out = [];
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i], b = items[j];
          if (a.e.group === b.e.group) continue;
          const s = jaccard(a.t, b.t);
          if (s >= 0.8) out.push({ a: a.e, b: b.e, score: s });
        }
      }
      out.sort((x, y) => y.score - x.score);
      setBridges(out.slice(0, 60));
    };
    // tâche non critique : décalée en requestIdleCallback (repli setTimeout) pour libérer le main thread au montage
    if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(compute, { timeout: 2500 }); return () => cancelIdleCallback(id); }
    const t = setTimeout(compute, 0);
    return () => clearTimeout(t);
  }, [evts]);

  const linkedByBridge = useMemo(() => {
    if (!selected) return [];
    const explicit = new Set([selected.realLabel, ...(selected.predictedBy || [])].filter(Boolean));
    return bridges
      .filter(b => b.a.id === selected.id || b.b.id === selected.id)
      .map(b => ({ ev: b.a.id === selected.id ? b.b : b.a, score: b.score }))
      .filter(x => !explicit.has(x.ev.title))
      .slice(0, 3);
  }, [selected, bridges]);

  // ---- dates / flux ----
  const realDate = e => {
    const raw = new Date(e.timestamp);
    const y = e.year || 0, yi = Math.floor(y);
    if (!isNaN(raw.getTime()) && raw.getFullYear() > 0 && Math.abs(raw.getFullYear() - yi) <= 1) return raw;
    const frac = y - yi;
    return new Date(yi, Math.min(11, Math.floor(frac * 12)), 1 + Math.floor((frac * 12 % 1) * 28));
  };
  const tsCoherent = e => {
    const raw = new Date(e.timestamp);
    return !isNaN(raw.getTime()) && raw.getFullYear() > 0 && Math.abs(raw.getFullYear() - Math.floor(e.year || 0)) <= 1;
  };
  const fmtTs = e => {
    const d = realDate(e);
    if (isNaN(d.getTime())) return String(Math.floor(e.year || 0));
    const dd = String(d.getDate()).padStart(2, '0'), mm = String(d.getMonth() + 1).padStart(2, '0'), yy = d.getFullYear();
    if (tsCoherent(e)) {
      const raw = new Date(e.timestamp);
      if (raw.getHours() !== 0 || raw.getMinutes() !== 0 || raw.getSeconds() !== 0)
        return `${dd}/${mm}/${yy} ${String(raw.getHours()).padStart(2, '0')}:${String(raw.getMinutes()).padStart(2, '0')}`;
    }
    return `${dd}/${mm}/${yy}`;
  };
  // flux fenêtré : 60 cartes initiales, +60 à chaque fois que le sentinel entre dans le viewport ;
  // la recherche (/) filtre instantanément sur l'ensemble des événements
  const [feedCount, setFeedCount] = useState(60);
  const sentinelRef = useRef(null);
  const feedBase = useMemo(() => {
    const now = new Date();
    const from = new Date(now.getTime() - 45 * 24 * 3600e3);
    return allEvts
      .filter(e => !/fiction|horloge/i.test(e.category || '') && e.verified !== false)
      .map(e => ({ e, t: realDate(e) }))
      .filter(x => !isNaN(x.t) && x.t >= from && x.t <= new Date(now.getTime() + 6 * 3600e3))
      .sort((a, b) => b.t - a.t)
      .map(x => x.e)
      .filter(e => !kineticOnly || e.is_kinetic_signal);
  }, [allEvts, kineticOnly]);
  const feed = useMemo(() => {
    if (search) {
      const q = search.toLowerCase();
      return searchIndex.filter(x => x.hay.includes(q)).map(x => x.e).slice(0, 200);
    }
    return feedBase.slice(0, feedCount);
  }, [search, searchIndex, feedBase, feedCount]);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(es => { if (es[0].isIntersecting) setFeedCount(c => Math.min(c + 60, feedBase.length)); });
    io.observe(el);
    return () => io.disconnect();
  }, [feedBase.length]);
  useEffect(() => { setFeedCount(60); }, [search, kineticOnly]);
  const lastMaj = useMemo(() => {
    const now = new Date();
    let mx = null;
    for (const e of allEvts) {
      const d = new Date(e.timestamp);
      if (isNaN(d.getTime()) || d > now) continue;
      if (!mx || d > mx) mx = d;
    }
    if (lastScan) {
      const d = new Date(lastScan);
      if (!isNaN(d.getTime()) && d <= new Date(now.getTime() + 6 * 3600e3) && (!mx || d > mx)) mx = d;
    }
    if (!mx) return { txt: '--:--', full: '' };
    const dd = String(mx.getDate()).padStart(2, '0'), mm = String(mx.getMonth() + 1).padStart(2, '0');
    const hh = String(mx.getHours()).padStart(2, '0'), mi = String(mx.getMinutes()).padStart(2, '0');
    return { txt: `${dd}/${mm} ${hh}:${mi}`, full: `${dd}/${mm}/${mx.getFullYear()} ${hh}:${mi}:${String(mx.getSeconds()).padStart(2, '0')}` };
  }, [allEvts, lastScan]);

  // ---- saut vers un événement : recentre la fenêtre du scrubber si hors champ + ouvre la modale ----
  const centerOn = target => {
    if (!target || target.year == null) return;
    const w = winRef.current;
    const span = w.x1 - w.x0;
    if (target.year < w.x0 || target.year > w.x1) {
      const half = Math.max(3, span * 0.06);
      let x0 = target.year - half, x1 = target.year + half;
      if (x0 < XMIN) { x0 = XMIN; x1 = XMIN + 2 * half; }
      if (x1 > XMAX) { x1 = XMAX; x0 = XMAX - 2 * half; }
      setWin({ x0, x1 });
    }
  };
  const jumpToEvent = target => {
    centerOn(target);
    setSelected(target);
    setActiveId(target.id);
    scrollToCard(target.id);
    window.__loomOsc.lockTarget?.(target);   // met à jour le réticule derrière la modale
  };

  // surligne la carte active dans la liste et scrolle doucement dessus (étend la tranche paginée si besoin)
  const scrollToCard = id => {
    const idx = feedBase.findIndex(e => e.id === id);
    if (idx >= 0 && idx >= feed.length) setFeedCount(Math.min(feedBase.length, Math.ceil((idx + 1) / 60) * 60));
    setTimeout(() => {
      document.querySelector(`[data-ev-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
  };

  // clic sur une carte du flux : Jump & Zoom raisonnable (PAS de modale) + carte active + [DÉTAILS ↗]
  const jumpToList = e => {
    if (activeId === e.id) { setSelected(e); return; }                 // second clic sur carte active -> modale
    setActiveId(e.id);
    setSelected(null);                                                 // le graphe reste visible
    if (hiddenRef.current[e.group]) setHiddenGroups(h => ({ ...h, [e.group]: false })); // réactive le brin masqué
    const cur = winRef.current;
    const range = cur.x1 - cur.x0;
    const yr = e.year || 0;
    let half;
    if (yr >= 2024) half = range > 1 ? 180 / 365.25 : range / 2;         // récent : ±180 j (span ~1 an de contexte) si fenêtre > 1 an, sinon on recentre seul
    else half = Math.max(5, Math.min(range / 2, 25));                  // ancien : fenêtre proportionnelle (<= 50 ans de contexte)
    let x0 = yr - half, x1 = yr + half;
    if (x0 < XMIN) { x0 = XMIN; x1 = XMIN + 2 * half; }
    if (x1 > XMAX) { x1 = XMAX; x0 = XMAX - 2 * half; }
    setWin({ x0, x1 });                                                // centre + zoom X raisonnable (sismo synchronisé)
    window.__loomOsc.centerYOn?.(e);                                   // centrage vertical Y sur le point (~47% de haut)
    window.__loomOsc.lockTarget?.(e);                                  // target lock + impulsion lumineuse ~1.2 s
  };
  const jumpToLabel = (label, yearHint) => {
    const cands = labelIndex.get(label) || [];
    if (!cands.length) return;
    const target = yearHint != null
      ? cands.slice().sort((a, b) => Math.abs((a.year || 0) - yearHint) - Math.abs((b.year || 0) - yearHint))[0]
      : (cands.find(e => e.realYear || e.predictedBy?.length) || cands[0]);
    jumpToEvent(target);
  };

  // ---- clavier : Échap ferme la modale, ←/→ parcourent les événements, / focus recherche ----
  const navList = useMemo(() => [...evts].sort((a, b) => realDate(a) - realDate(b)), [evts]);
  useEffect(() => {
    const onKey = ev => {
      const inField = ev.target && /input|textarea|select/i.test(ev.target.tagName);
      if (ev.key === 'Escape') {
        if (inField) { ev.target.blur(); return; }
        setSelected(null); return;
      }
      if (inField) return;
      if (ev.key === '/') { ev.preventDefault(); searchRef.current?.focus(); return; }
      if (ev.key === 'r' || ev.key === 'R') { window.__loomOsc?.resetY(); return; } // CADRER Y
      if (ev.key === 'Enter') { const f = activeId ? navList.find(x => x.id === activeId) : null; if (f) setSelected(f); return; } // modale sur la carte active
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const cur = selected ? navList.findIndex(x => x.id === selected.id) : -1;
        const n = ev.key === 'ArrowRight' ? cur + 1 : (cur < 0 ? navList.length - 1 : cur - 1);
        const t = navList[Math.max(0, Math.min(navList.length - 1, n))];
        if (t) jumpToEvent(t);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navList, selected]);

  // [ORIGINE] : restaure la présentation initiale complète (fenêtre, échelle Y auto, filtres, recherche, modale)
  const resetAll = () => {
    setWin({ ...INITIAL_VIEW_STATE.win });
    setHiddenGroups({});
    setSearch('');
    setKineticOnly(false);
    setSelected(null);
    setHoverGroup(null);
  };

  const exportSlice = () => {
    const nodes = evts.map(e => ({
      id: e.id, title: e.title, year: e.year, category: e.category, group: e.group,
      kinetic: !!e.is_kinetic_signal, remedy: e.remedy ?? 50, poison: e.poison ?? 50,
      impact: e.impact_score ?? null, source: e.source ?? null, url: e.url || e.source_url || '',
    }));
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), window: winRef.current, node_count: nodes.length, nodes }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `loom_slice_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };

  const allVisible = Object.keys(groups).every(g => !hiddenGroups[g]);

  // feuilletage chronologique dans la modale (parmi les événements des brins actifs)
  const selIdx = selected ? navList.findIndex(x => x.id === selected.id) : -1;
  const prevEv = selIdx > 0 ? navList[selIdx - 1] : null;
  const nextEv = selIdx >= 0 && selIdx < navList.length - 1 ? navList[selIdx + 1] : null;

  return (
    // verrouillage strict : hauteur écran (100dvh via #root), overflow-hidden, colonne grid bornée minmax(0,1fr)
    <div className="h-full flex flex-col gap-2 sm:gap-3 min-h-0 overflow-hidden lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
      {/* panneau gauche : flux */}
      <aside className="panel p-3 overflow-y-auto min-h-0 min-w-0 order-2 lg:order-1 max-h-[42vh] lg:max-h-none shrink-0">
        <div className="flex items-center gap-2 text-neon-cyan text-[10px] tracking-widest mb-2"
             title={lastMaj.full ? `Dernière mise à jour : ${lastMaj.full}` : 'Aucune donnée datée'}>
          <Radio size={12} className="animate-pulse" /> FLUX ENTRANT · MAJ {lastMaj.txt}
        </div>
        <div className="flex items-center gap-1.5 mb-2">
          <input ref={searchRef} value={search} onChange={ev => setSearch(ev.target.value)} placeholder="Rechercher dans le flux…  ( / )"
                 className="flex-1 bg-transparent border border-cyan-500/30 rounded-md px-2 py-1 text-[10px] text-zinc-200 focus:border-cyan-400 focus:outline-none"
                 style={{ background: 'rgba(0,20,26,0.6)' }} />
          <span className={`chip ${kineticOnly ? 'on' : 'opacity-50'} shrink-0`} title="Signaux cinétiques uniquement"
                onClick={() => setKineticOnly(k => !k)}>⚡</span>
        </div>
        {feed.length === 0 && <div className="text-[11px] text-zinc-600 italic mb-2">Aucun fait récent — veille en pause.</div>}
        <ul className="space-y-1.5">
          {feed.map(e => (
            <li key={e.id} data-ev-id={e.id}
                className={`text-[11px] leading-snug cursor-pointer hover:bg-cyan-500/10 rounded px-1 py-0.5 ${activeId === e.id ? 'bg-cyan-500/20 ring-1 ring-cyan-400/60' : ''}`}
                onClick={() => jumpToList(e)}
                title={`Événement : ${fmtTs(e)} · ingéré le ${isNaN(new Date(e.timestamp).getTime()) ? '—' : new Date(e.timestamp).toLocaleString('fr-FR')}`}>
              <span style={{ color: e.groupColor }}>●</span>{' '}
              <span className="text-zinc-500">[{fmtTs(e)}]</span>{' '}
              {e.title}
              {e.occurrences > 1 && <span className="text-zinc-600"> · {e.occurrences} sources</span>}
              {activeId === e.id && (
                <button className="chip on ml-1 text-[9px] align-middle"
                        onClick={ev => { ev.stopPropagation(); setSelected(e); setActiveId(e.id); }}
                        title="Ouvrir la boîte de détails centrée">[DÉTAILS ↗]</button>
              )}
            </li>
          ))}
        </ul>
        {!search && feed.length < feedBase.length && <div ref={sentinelRef} className="h-3 text-center text-[9px] text-zinc-600 pt-1">{feed.length} / {feedBase.length} — défiler pour charger +60…</div>}
        {!search && feed.length >= feedBase.length && feedBase.length > 60 && <div className="h-3" />}
      </aside>

      {/* zone centrale */}
      <section className="flex flex-col gap-2 sm:gap-3 min-h-0 min-w-0 overflow-hidden flex-1 order-1 lg:order-2">
        {/* panneau haut compact : horloge + singularité + légende brins (jamais tronqué) */}
        <div className="panel px-4 py-2 flex items-center gap-3 sm:gap-4 shrink-0 flex-wrap overflow-hidden">
          <div className="flex items-center gap-2 shrink-0">
            <Clock3 size={16} className="red-text" />
            <div>
              <div className="red-text font-black text-xl sm:text-2xl leading-none">{smoothed}<span className="text-xs ml-1">s</span></div>
              <div className="text-[9px] text-zinc-500 uppercase tracking-widest">avant minuit</div>
            </div>
          </div>
          <div className="text-[10px] text-zinc-400 shrink-0">Singularité: <b className="amber-text">{(envelope.singularity_index ?? 0).toFixed(3)}</b></div>
          {/* légende des brins : survol = focus (filigrane des autres), clic = masquer/afficher */}
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="chip flex items-center gap-1.5 shrink-0" title="Tout allumer / tout éteindre"
                  style={allVisible ? { borderColor: SYN_COLOR, color: SYN_COLOR } : { opacity: 0.4, borderColor: SYN_COLOR, color: SYN_COLOR }}
                  onClick={() => {
                    const hideAll = Object.keys(groups).some(g => !hiddenGroups[g]);
                    setHiddenGroups(Object.fromEntries(Object.keys(groups).map(g => [g, hideAll])));
                  }}>
              <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: SYN_COLOR, boxShadow: `0 0 6px ${SYN_COLOR}` }} />
              ✦ SINGULARITÉ
            </span>
            {Object.entries(groups).map(([g, color]) => (
              <span key={g} className="chip flex items-center gap-1.5 max-w-[180px] truncate"
                    title={`${hiddenGroups[g] ? 'Afficher' : 'Masquer'} la courbe ${g} — survol = isoler le brin`}
                    style={hiddenGroups[g] ? { opacity: 0.35 } : { borderColor: color, color, opacity: hoverGroup && hoverGroup !== g ? 0.25 : 1 }}
                    onClick={() => setHiddenGroups(h => ({ ...h, [g]: !h[g] }))}
                    onMouseEnter={() => setHoverGroup(g)} onMouseLeave={() => setHoverGroup(null)}>
                <span style={{ background: color, boxShadow: `0 0 6px ${color}` }} className="inline-block w-2.5 h-2.5 rounded-full shrink-0" /> <span className="truncate">{g}</span>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1 ml-auto shrink-0">
            <button className="chip flex items-center gap-1" title="Exporter la vue filtrée en JSON" onClick={exportSlice}><FileJson size={11} /> EXPORT</button>
            <button className="chip flex items-center gap-1" title="Réinitialiser la vue sur 1900 à nos jours (idem [TOUT])" onClick={resetAll}>
              <ArrowLeftRight size={11} /> ⟲ TOUT
            </button>
          </div>
        </div>

        {/* conteneur borné des deux étages synchronisés (78% / 1px / 22%) — jamais de mesure du <svg> */}
        <div className="relative w-full flex-1 min-h-0 overflow-hidden panel">
          <OscilloScope
            events={evts}
            allEvents={allEvts}
            win={win}
            setWin={setWin}
            hidden={hiddenGroups}
            hoverGroup={hoverGroup}
            setHoverGroup={setHoverGroup}
            onSelect={jumpToEvent}
            onResetAll={resetAll}
          />
        </div>
      </section>

      {/* boîte de détails modale classique (centrée) : fond assombri + flou, fermeture × / clic extérieur / Échap.
          Navigation ⇄ Élément fictionnel ↔ Élément avéré pleine largeur, avec recentrage auto du scrubber. */}
      {selected && (
        <div className="fixed inset-0 z-[5000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
             onClick={() => setSelected(null)}>
        <div className="bubble relative w-full max-w-2xl max-h-[85vh] overflow-y-auto p-5 sm:p-6"
               style={{ borderColor: selected.groupColor, boxShadow: `0 0 40px ${selected.groupColor}33` }}
               onClick={e => e.stopPropagation()}>
          <button onClick={() => setSelected(null)} className="absolute top-3 right-3 text-zinc-500 hover:text-white text-2xl leading-none" title="Échap"><X size={18} /></button>
          <h2 className="text-lg font-black uppercase pr-8" style={{ color: selected.groupColor }}>{selected.title}</h2>
          <div className="flex gap-3 items-center flex-wrap text-[10px] text-zinc-500 uppercase mt-1 mb-2">
            <span className={`px-2 py-0.5 rounded border ${isFiction(selected) ? 'border-fuchsia-400/60 text-fuchsia-300 bg-fuchsia-500/10' : 'border-cyan-500/50 text-neon-cyan bg-cyan-500/10'}`}>
              {isFiction(selected) ? '🔮 FICTION / PROSPECTIVE' : '✓ FAIT AVÉRÉ'}
            </span>
            {selected.group && (
              <span className="px-2 py-0.5 rounded border border-zinc-700 text-zinc-400">{selected.group}</span>
            )}
            <span>Source: <b className="text-zinc-300">{selected.source || 'N/A'}</b></span>
            {(selected.url || selected.source_url) && (
              <a href={selected.url || selected.source_url} target="_blank" rel="noreferrer" className="text-neon-cyan hover:underline normal-case">source primaire ↗</a>
            )}
            <span className="font-mono">ID: <b className="text-zinc-400">{selected.id}</b></span>
            <span>Événement : <b className="text-zinc-300">{fmtTs(selected)}</b></span>
            <span className={`px-2 py-0.5 rounded border ${selected.is_kinetic_signal ? 'border-red-500/60 text-red-400' : 'border-zinc-700 text-zinc-500'}`}>
              {selected.is_kinetic_signal ? '⟡ IMPACT CINÉTIQUE : OUI' : 'IMPACT CINÉTIQUE : NON'}
            </span>
          </div>
          {Array.isArray(selected.sources) && selected.sources.length > 1 && (
            <div className="mb-3">
              <div className="text-[9px] uppercase text-zinc-500 mb-1">Occurrences médias regroupées ({selected.sources.length})</div>
              <ul className="text-[10px] space-y-0.5 max-h-28 overflow-y-auto">
                {selected.sources.map((s, i) => (
                  <li key={i} className="truncate">
                    {s.url ? <a href={s.url} target="_blank" rel="noreferrer" className="text-neon-cyan hover:underline">{s.source || s.url}</a>
                           : <span className="text-zinc-400">{s.source || '—'}</span>}
                    {s.title && <span className="text-zinc-600"> — {s.title.slice(0, 90)}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mb-3">
            <div className="flex justify-between text-[9px] uppercase mb-0.5">
              <span className="text-emerald-400">Remède {selected.remedy ?? selected.pharmakon_remedy_percent ?? 50}%</span>
              <span className="text-red-400">Poison {selected.poison ?? selected.pharmakon_poison_percent ?? 50}%</span>
            </div>
            <div className="flex h-3 rounded-full overflow-hidden border border-zinc-800">
              <div className="h-full bg-emerald-500" style={{ width: `${selected.remedy ?? selected.pharmakon_remedy_percent ?? 50}%` }} />
              <div className="h-full bg-red-500" style={{ width: `${selected.poison ?? selected.pharmakon_poison_percent ?? 50}%` }} />
            </div>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-zinc-500 uppercase mb-2">
            <span>Courbe en S :</span>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map(n => (
                <span key={n} className={`inline-block w-4 h-4 rounded text-center text-[9px] leading-4 border ${n === (selected.sCurve ?? selected.s_curve_phase ?? 3) ? 'border-neon-cyan text-neon-cyan bg-cyan-500/20' : 'border-zinc-800 text-zinc-600'}`}>{n}</span>
              ))}
            </div>
          </div>
          {/* navigation bidirectionnelle Élément fictionnel ↔ Élément avéré :
              liens explicites (realLabel / predictedBy) + ponts de similarité sémantique.
              Un clic bascule la modale sur la cible et recentre le scrubber + l'oscilloscope. */}
          {(selected.realLabel || (selected.predictedBy || []).length > 0 || linkedByBridge.length > 0) && (
            <div className="mb-3">
              <div className="text-[9px] uppercase text-zinc-500 mb-1">⇄ Élément fictionnel ↔ Élément avéré</div>
              <div className="flex gap-2 flex-wrap">
                {selected.realLabel && (
                  <button className="chip on flex items-center gap-1" style={{ borderColor: selected.groupColor, color: selected.groupColor }}
                          onClick={() => jumpToLabel(selected.realLabel, selected.realYear)}>
                    <ArrowLeftRight size={11} /> → Voir le signal avéré : {selected.realLabel} ({Math.floor(selected.realYear)})
                  </button>
                )}
                {(selected.predictedBy || []).map(t => (
                  <button key={t} className="chip on flex items-center gap-1" style={{ borderColor: selected.groupColor, color: selected.groupColor }}
                          onClick={() => jumpToLabel(t)}>
                    <ArrowLeftRight size={11} /> → Voir l'écho fictionnel : {t}
                  </button>
                ))}
                {linkedByBridge.map(x => (
                  <button key={x.ev.id} className="chip flex items-center gap-1" style={{ borderColor: x.ev.groupColor, color: x.ev.groupColor }}
                          title={`Similarité sémantique ${(x.score * 100) | 0}% — bascule sur « ${x.ev.title} »`}
                          onClick={() => jumpToEvent(x.ev)}>
                    <ArrowLeftRight size={11} /> → {x.ev.title.slice(0, 28)} ({(x.score * 100) | 0}%)
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="text-sm text-zinc-300 italic leading-relaxed">{selected.description || selected.summary || 'Pas de description.'}</p>
          <div className="mt-3 pt-2 border-t border-zinc-800 text-[11px] leading-relaxed">
            <div><b className="text-neon-cyan uppercase text-[9px]">Convergences :</b> <span className="text-zinc-400">{selected.convergences || `Convergence ${selected.category} — signal intégré à la J-curve (groupe ${selected.group}).`}</span></div>
            {(selected.grandFilter || selected.grand_filter_analysis) && <div><b className="text-amber-400 uppercase text-[9px]">Grand Filtre :</b> <span className="text-zinc-400">{selected.grandFilter || selected.grand_filter_analysis}</span></div>}
            <div className="mt-1 text-zinc-500"><b className="uppercase text-[9px]">Directive NELA :</b> {selected.final_note || `prioriser la veille sur « ${String(selected.title).slice(0, 24)}… », corroboration 2+ sources, impact estimé ${(selected.impact_score ?? 0) >= 0.5 ? 'élevé' : 'modéré'}.`}</div>
          </div>
          {/* feuilletage chronologique ← précédent / suivant → (caméra + réticule mis à jour derrière) */}
          <div className="mt-3 pt-2 border-t border-zinc-800 flex items-center gap-2">
            <button className="chip flex items-center gap-1" disabled={!prevEv} style={{ opacity: prevEv ? 1 : 0.35 }}
                    onClick={() => prevEv && jumpToEvent(prevEv)}>← Événement précédent</button>
            <button className="chip flex items-center gap-1" disabled={!nextEv} style={{ opacity: nextEv ? 1 : 0.35 }}
                    onClick={() => nextEv && jumpToEvent(nextEv)}>Événement suivant →</button>
            <span className="ml-auto text-[9px] text-zinc-600 font-mono">{selIdx >= 0 ? selIdx + 1 : '—'} / {navList.length}</span>
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
