import { useEffect, useMemo, useState } from 'react';
import { Landmark, Zap, ShieldCheck, BrainCircuit, Radio } from 'lucide-react';
import { useSSE } from './api.js';
import LoomCore from './tabs/LoomCore.jsx';
import { LOOM_VERSION } from './version.js';
import NelaSubstrat from './tabs/NelaSubstrat.jsx';
import SteriNet from './tabs/SteriNet.jsx';
import FiltreMemetique from './tabs/FiltreMemetique.jsx';

const TABS = [
  { id: 'core', label: 'LOOM CORE', icon: Landmark },
  { id: 'nela', label: 'NELA SUBSTRAT', icon: Zap },
  { id: 'steri', label: 'STERI-NET & RAG', icon: ShieldCheck },
  { id: 'filtre', label: 'FILTRE MÉMÉTIQUE', icon: BrainCircuit },
];

export default function App() {
  const [tab, setTab] = useState('core');
  // Raccourcis clavier : Tab / Maj+Tab pour naviguer entre les onglets (hors champ de saisie).
  // (les touches 1-5 sont réservées aux brins IASN dans LoomCore — V2.10.0)
  useEffect(() => {
    const onKey = (ev) => {
      if (ev.target && /input|textarea|select/i.test(ev.target.tagName)) return;
      if (ev.key !== 'Tab') return;
      ev.preventDefault();
      const order = ['core', 'nela', 'steri', 'filtre'];
      const i = order.indexOf(tab);
      const n = ev.shiftKey ? (i - 1 + order.length) % order.length : (i + 1) % order.length;
      setTab(order[n]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);
  const [filters, setFilters] = useState({});            // {cat: bool} — filtres catégories onglet 1
  const [memetic, setMemetic] = useState({ noiseRatio: 30, smoothWindow: 3, clockAlpha: 0.22 }); // onglet 4 -> partagé
  const { data, connected, mode } = useSSE('/api/stream', null, 5000);
  const { data: tel, connected: telOn } = useSSE('/api/telemetry/stream', null, 4000);

  const envelope = data || { apocalypse_clock_seconds: 85, singularity_index: 0.915, events: [] };
  const events = envelope.events || [];

  // Badge discret de source du nœud (double cible : GitHub Pages / souverain local ts.net)
  const host = (window.location.hostname || '').toLowerCase();
  const nodeLabel = host.endsWith('.ts.net') || host === 'localhost' || host === '127.0.0.1'
    ? 'SOVEREIGN-LOCAL' : host.endsWith('github.io') ? 'GITHUB-MIRROR' : 'LOCAL';
  // Fraîcheur des données : timestamp réel le plus récent (futurs exclus)
  let dataTs = null;
  for (const e of events) {
    const t = e && e.timestamp ? new Date(e.timestamp) : null;
    if (t && !isNaN(t.getTime()) && t.getTime() <= Date.now() && (!dataTs || t > dataTs)) dataTs = t;
  }
  const dataFresh = dataTs ? dataTs.toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '—';
  // Watchdog de fraîcheur : âge du dernier cycle (last_scan télémétrie ou max timestamp des données)
  const syncDate = (() => {
    const a = tel?.last_scan ? new Date(tel.last_scan) : null;
    const b = dataTs;
    if (a && !isNaN(a.getTime()) && (!b || a > b)) return a;
    return b;
  })();
  const syncMin = syncDate && !isNaN(syncDate.getTime()) ? (Date.now() - syncDate.getTime()) / 60000 : null;
  const syncState = syncMin == null || syncMin > 60 ? 'red' : syncMin > 10 ? 'amber' : 'green';
  const syncTxt = syncMin == null ? 'SYNC: —' : syncMin < 60 ? `SYNC: ${Math.max(0, Math.round(syncMin))} min` : `SYNC: ${(syncMin / 60).toFixed(1)} h`;
  const syncColor = syncState === 'green' ? '#34d399' : syncState === 'amber' ? '#fbbf24' : '#ef4444';

  const filtered = useMemo(() => {
    const off = Object.keys(filters).filter(k => filters[k] === false);
    let evs = off.length ? events.filter(e => !off.includes(e.category)) : events;
    if (memetic.noiseRatio < 100) {
      // ratio bruit marketing / signal cinétique : on garde les signaux cinétiques + une fraction du reste.
      // Les œuvres Fiction et jalons prospectifs (> aujourd'hui) ne sont JAMAIS tronqués par ce filtre.
      const nowY = new Date().getFullYear();
      const isPros = e => /fiction|imaginaire/i.test((e.category || '') + ' ' + (e.group || '')) || (e.year || 0) > nowY;
      const kinetic = evs.filter(e => e.is_kinetic_signal);
      const fic = evs.filter(e => !e.is_kinetic_signal && isPros(e));
      const rest = evs.filter(e => !e.is_kinetic_signal && !isPros(e));
      const keep = Math.round(rest.length * (100 - memetic.noiseRatio) / 100);
      evs = [...kinetic, ...fic, ...rest.slice(0, keep)];
    }
    return evs;
  }, [events, filters, memetic.noiseRatio]);

  return (
    <div className="h-[100dvh] overflow-hidden flex flex-col p-2 sm:p-3 gap-2 sm:gap-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))] sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
      {/* barre d'onglets : repliable, icônes seules sur mobile */}
      <header className="panel flex items-center gap-2 px-3 py-2 shrink-0 flex-wrap overflow-hidden">
        <div className="amber-text font-black tracking-widest text-xs sm:text-sm mr-1 sm:mr-2 whitespace-nowrap">THE LOOM <span className="text-neon-cyan">V{LOOM_VERSION}</span></div>
        {TABS.map(t => {
          const Icon = t.icon;
          return (
            <button key={t.id} className={`tab-btn flex items-center gap-1.5 sm:gap-2 shrink-0 ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)} title={t.label}>
              <Icon size={14} /> <span className="hidden sm:inline">{t.label}</span>
            </button>
          );
        })}
        <div className="ml-auto flex items-center gap-1.5 sm:gap-2 text-[9px] sm:text-[10px] flex-nowrap overflow-hidden">
          <span className={`flex items-center gap-1 whitespace-nowrap ${connected ? 'text-neon-green' : 'text-neon-red'}`}>
            <Radio size={12} className={connected ? 'animate-pulse' : ''} /> {mode === 'static' ? 'POLL' : 'SSE'} {connected ? 'LIVE' : 'OFF'}
          </span>
          <span className={`hidden sm:inline whitespace-nowrap ${telOn ? 'text-neon-cyan' : 'text-zinc-500'}`}>TEL {telOn ? 'LIVE' : 'OFF'}</span>
          {envelope.fallback && <span className="red-text whitespace-nowrap">· DONNÉES D'URGENCE</span>}
          <span className="hidden md:inline text-zinc-500 whitespace-nowrap">AIR-GAP {tel?.airgap === false ? <b className="red-text">OUVERT</b> : <b className="text-neon-green">ON</b>}</span>
          <span className="hidden xl:inline text-zinc-600 whitespace-nowrap" title={`host=${host} — fraîcheur de loom_data.json`}>NODE:{nodeLabel} · DATA:{dataFresh}</span>
          <span className="inline-flex items-center gap-1 text-zinc-600 whitespace-nowrap shrink-0" title={`Dernier cycle du collecteur (${syncDate ? syncDate.toISOString() : 'inconnu'}) — vert <10 min, ambre 10-60 min, rouge >60 min ou invalide`}>
            <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: syncColor, boxShadow: `0 0 6px ${syncColor}` }} />
            {syncTxt}
          </span>
        </div>
      </header>

      {/* contenu */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {tab === 'core' && <LoomCore envelope={envelope} events={filtered} allEvents={events} filters={filters} setFilters={setFilters} clockSmooth={memetic.smoothWindow} clockAlpha={memetic.clockAlpha} lastScan={tel?.last_scan || tel?.ts} />}
        {tab === 'nela' && <NelaSubstrat tel={tel} />}
        {tab === 'steri' && <SteriNet />}
        {tab === 'filtre' && <FiltreMemetique memetic={memetic} setMemetic={setMemetic} events={events} />}
      </main>
    </div>
  );
}
