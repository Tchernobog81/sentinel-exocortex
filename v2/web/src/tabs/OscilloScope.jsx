import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';

// ============================================================
//  OSCILLOSCOPE TÉLÉMÉTRIQUE (étage haut, 78%) + SISMOSGRAPHE
//  SPECTRAL AGRÉGÉ (étage bas, 22% — 240 bins max, React.memo).
//  - Pan 2D par Pointer Events + setPointerCapture (+ window secours)
//  - Réticule laser piloté en DOM direct (refs + rAF), zéro useState souris
//  - Aucun filtre SVG (drop-shadow/feGaussianBlur) : tracés purs 1.5px
//  - Micro-nœuds groupés en <path> (1 par brin cinétique + 1 Fiction)
//  - viewBox fixes ; jamais de mesure du <svg> dans un ResizeObserver
// ============================================================

export const XMIN = -2700;
export const XMAX = 2110;
export const SYN_COLOR = '#f8fafc';
// État initial immuable du graphe (clic sur [TOUT]) : fenêtre 1900 -> aujourd'hui + marge droite ~2%
// après MAINTENANT (ligne jaune et événements 2026 lisibles, non collés au bord)
// Année décimale EXACTE du moment présent (ex. 29 nov 2026 -> 2026.912), pas le 1er du mois :
// la frontière MAINTENANT et les événements du jour courant doivent rester du côté factuel.
const _nowD = new Date();
const _y0 = _nowD.getUTCFullYear();
const NOW_YEAR = _y0 + (_nowD.getTime() - Date.UTC(_y0, 0, 1)) / (Date.UTC(_y0 + 1, 0, 1) - Date.UTC(_y0, 0, 1));
const NOW_YEAR0 = NOW_YEAR;
const SPAN0 = NOW_YEAR0 - 1900;
export const INITIAL_VIEW_STATE = Object.freeze({
  win: Object.freeze({ x0: 1900, x1: NOW_YEAR0 + 0.02 * SPAN0 }),
  zoomMode: 'x',
});

const OW = 1000, OH = 400;   // viewBox oscilloscope
const SW = 1000, SH = 100;   // viewBox sismographe
const PAD = { l: 46, r: 12, t: 20, b: 24 };
const SIS_BINS = 240;

const F = v => (typeof v === 'number' && isFinite(v)) ? v : null;
const pathFrom = pts => {
  let d = '', pen = false;
  for (const p of pts) {
    const x = F(p[0]), y = F(p[1]);
    if (x == null || y == null) { pen = false; continue; }
    d += (pen ? ' L' : ' M') + x.toFixed(2) + ' ' + y.toFixed(2);
    pen = true;
  }
  return d;
};
// arc plein de rayon r en (cx,cy) — un seul path regroupe tous les points cinétiques d'un brin
const arcAt = (cx, cy, r) => `M ${(cx - r).toFixed(2)} ${cy.toFixed(2)} a ${r} ${r} 0 1 0 ${(2 * r).toFixed(2)} 0 a ${r} ${r} 0 1 0 ${(-2 * r).toFixed(2)} 0 Z `;
// ---- calendrier : année décimale -> Date UTC, et formats humains ----
const MOIS = ['Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin', 'Juil', 'Août', 'Sept', 'Oct', 'Nov', 'Déc'];
const MOIS_L = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const decToDate = x => {
  const y = Math.floor(x);
  return new Date(Date.UTC(y, 0, 1) + (x - y) * 365.25 * 86400e3);
};
const fmtCal = x => { const d = decToDate(F(x) ?? 0); return `${d.getUTCDate()} ${MOIS_L[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const fmtVal = v => {
  if (!isFinite(v)) return '—';
  if (Math.abs(v) >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v * 10) / 10);
};
const isFictionEv = e => /fiction|imaginaire/i.test((e.category || '') + ' ' + (e.group || ''));
const isClockEv = e => /horloge/i.test(e.group || '');
// recherche dichotomique sur un tableau de X triés (nombres) — O(log n)
function nearestIdx(xs, x) {
  const n = xs.length;
  if (!n) return -1;
  if (x <= xs[0]) return 0;
  if (x >= xs[n - 1]) return n - 1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
  return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

// ---------- Sismographe agrégé (240 bins) + scrubber — mémoïsé ----------
const Seismograph = React.memo(function Seismograph({ allEvts, synPts, winPct, presets, setWin, win, zoomMode, setZoomMode, onCadrerY, onOrigin }) {
  const sisRef = useRef(null);
  const bins = useMemo(() => {
    const arr = new Array(SIS_BINS).fill(null);
    for (const e of allEvts) {
      const x = F(e.year); if (x == null) continue;
      const b = Math.max(0, Math.min(SIS_BINS - 1, Math.floor((x - XMIN) / (XMAX - XMIN) * SIS_BINS)));
      const imp = e.impact_score ?? 0.5;
      if (!arr[b] || imp > arr[b].imp) arr[b] = { imp, color: e.groupColor || '#9ca3af', clock: isClockEv(e) };
    }
    return arr;
  }, [allEvts]);
  const synMini = useMemo(() => {
    let mn = Infinity, mx = -Infinity;
    for (const p of synPts) { if (isFinite(p[1])) { mn = Math.min(mn, p[1]); mx = Math.max(mx, p[1]); } }
    if (!isFinite(mn)) { mn = 0; mx = 1; }
    const rg = Math.max(1e-9, mx - mn);
    return pathFrom(synPts.map(p => [(p[0] - XMIN) / (XMAX - XMIN) * SW, SH - 6 - ((p[1] - mn) / rg) * (SH - 16)]));
  }, [synPts]);

  const sToPct = clientX => {
    const svg = sisRef.current; if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (r.width < 2) return null;
    return Math.max(0, Math.min(100, (clientX - r.left) / r.width * 100));
  };
  const pctToYear = p => XMIN + p / 100 * (XMAX - XMIN);
  const dragSis = useRef(null);
  window.__loomSis = dragSis;

  const onDown = e => {
    const p = sToPct(e.clientX); if (p == null) return;
    const dS = Math.abs(p - winPct.s), dE = Math.abs(p - winPct.e);
    if (Math.min(dS, dE) * SW / 100 < 8) dragSis.current = { mode: dS <= dE ? 'l' : 'r', p0: p, win0: { ...win } };
    else if (p > winPct.s && p < winPct.e) dragSis.current = { mode: 'pan', p0: p, win0: { ...win } };
    else dragSis.current = { mode: 'new', p0: p, win0: { ...win } };
    e.preventDefault();
  };
  const rafS = useRef(0);
  const onMove = e => {
    if (!dragSis.current) return;
    cancelAnimationFrame(rafS.current);
    rafS.current = requestAnimationFrame(() => {
      const p = sToPct(e.clientX); if (p == null) return;
      const d = dragSis.current;
      window.__loomSisLast = { mode: d.mode, p, p0: d.p0 };
      const span = XMAX - XMIN;
      if (d.mode === 'pan') {
        const dYears = (p - d.p0) / 100 * span;
        let x0 = d.win0.x0 + dYears, x1 = d.win0.x1 + dYears;
        const w = d.win0.x1 - d.win0.x0;
        if (x0 < XMIN) { x0 = XMIN; x1 = XMIN + w; }
        if (x1 > XMAX) { x1 = XMAX; x0 = XMAX - w; }
        setWin({ x0, x1 });
      } else if (d.mode === 'l') {
        setWin({ x0: Math.max(XMIN, Math.min(pctToYear(p), win.x1 - span * 0.005)), x1: win.x1 });
      } else if (d.mode === 'r') {
        setWin({ x0: win.x0, x1: Math.min(XMAX, Math.max(pctToYear(p), win.x0 + span * 0.005)) });
      } else {
        const half = span * 0.04;
        const c = pctToYear(d.p0);
        let x0 = c - half, x1 = c + half;
        if (x0 < XMIN) { x0 = XMIN; x1 = Math.min(XMAX, x0 + 2 * half); }
        if (x1 > XMAX) { x1 = XMAX; x0 = Math.max(XMIN, x1 - 2 * half); }
        const dYears = (p - d.p0) / 100 * span;
        setWin({ x0: Math.max(XMIN, Math.min(XMAX - 2 * half, x0 + dYears)), x1: Math.max(XMIN + 2 * half, Math.min(XMAX, x1 + dYears)) });
      }
    });
  };
  const onUp = () => { dragSis.current = null; };

  return (
    <div className="absolute left-0 right-0 bottom-0 flex flex-col" style={{ top: 'calc(78% + 1px)' }}>
      <div className="flex items-center gap-1 px-2 py-1 shrink-0" style={{ background: 'rgba(2,2,4,0.9)' }}>
        <span className="text-[8.5px] uppercase tracking-widest text-zinc-500 mr-1">Sismographe</span>
        {presets.map(([label, w]) => (
          <button key={label} className="chip text-[9px] px-1.5 py-0.5"
                  onClick={() => label === 'TOUT' ? onOrigin() : setWin(w)}
                  title={label === 'TOUT' ? 'Réinitialiser la vue sur 1900 à nos jours' : `Cadrage ${label}`}>[{label}]</button>
        ))}
        <button className={`chip text-[9px] px-1.5 py-0.5 ${zoomMode === 'xy' ? 'on' : ''}`} onClick={() => setZoomMode(m => m === 'x' ? 'xy' : 'x')}
                title="Molette : zoom X seul, ou X+Y (Shift+molette force X+Y)">[ZOOM: {zoomMode === 'x' ? 'X' : 'X+Y'}]</button>
        <button className="chip text-[9px] px-1.5 py-0.5" onClick={onCadrerY}
                title="Recadrer l'échelle Y (double-clic fond ou touche R)">[CADRER Y]</button>
        <span className="ml-auto text-[8.5px] text-zinc-600 font-mono">{Math.floor(win.x0)} → {Math.floor(win.x1)}</span>
      </div>
      <svg ref={sisRef} id="loom-sismo" className="block w-full flex-1 min-h-0" viewBox={`0 0 ${SW} ${SH}`} preserveAspectRatio="none"
           onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} onDoubleClick={onOrigin}
           style={{ background: '#020204', cursor: 'ew-resize', minHeight: 0, userSelect: 'none', touchAction: 'none' }}>
        {bins.map((b, i) => b ? (
          <rect key={i} className="loom-sis-bar" x={i / SIS_BINS * SW} y={SH - (6 + b.imp * (SH - 14))} width={SW / SIS_BINS + 0.5} height={6 + b.imp * (SH - 14)} fill={b.color} opacity={b.clock ? 0.8 : 0.45} />
        ) : null)}
        <path className="loom-sis-syn" d={synMini} fill="none" stroke={SYN_COLOR} strokeWidth="1" opacity="0.55" pointerEvents="none" />
        <g className="loom-scrubber">
          <rect className="loom-scrub-win" x={winPct.s / 100 * SW} y={0} width={(winPct.e - winPct.s) / 100 * SW} height={SH}
                fill="rgba(0,240,255,0.08)" stroke="rgba(0,240,255,0.55)" strokeWidth="1" style={{ cursor: 'grab' }} />
          <rect className="loom-scrub-handle" data-handle="left" x={winPct.s / 100 * SW - 3} y={0} width="6" height={SH}
                fill="rgba(0,240,255,0.4)" stroke="#00f0ff" strokeWidth="0.8" style={{ cursor: 'ew-resize' }} />
          <rect className="loom-scrub-handle" data-handle="right" x={winPct.e / 100 * SW - 3} y={0} width="6" height={SH}
                fill="rgba(0,240,255,0.4)" stroke="#00f0ff" strokeWidth="0.8" style={{ cursor: 'ew-resize' }} />
        </g>
      </svg>
    </div>
  );
});

export default function OscilloScope({ events, allEvents, win, setWin, hidden, hoverGroup, setHoverGroup, onSelect, onResetAll }) {
  const oscRef = useRef(null);
  const crossXRef = useRef(null), crossYRef = useRef(null), snapRectRef = useRef(null);
  const cartRef = useRef(null), cartTitleRef = useRef(null), cartMetaRef = useRef(null), cartValRef = useRef(null);
  const [yUser, setYUser] = useState(null);
  const [zoomMode, setZoomMode] = useState('x');
  const [dragging, setDragging] = useState(false);
  const [flash, setFlash] = useState(null);       // impulsion lumineuse de repérage (~1.2 s, jamais permanente)
  const lockRef = useRef(null);                   // target lock : { vx, vy, ev }
  const winRef = useRef(win); winRef.current = win;
  const zoomModeRef = useRef(zoomMode); zoomModeRef.current = zoomMode;
  const yViewRef = useRef(null);
  const hoverRef = useRef(null);
  const loomOscRef = useRef(null);
  if (!loomOscRef.current) {
    loomOscRef.current = {
      resetY: () => setYUser(null),
      getYView: () => yViewRef.current,
      setZoomMode,
      getZoomMode: () => zoomModeRef.current,
    };
  }
  window.__loomOsc = loomOscRef.current; // objet stable : les clés ajoutées par useEffect persistent

  const evts = useMemo(() => (events || []).filter(e => !e.mergedInto), [events]);
  const allEvts = useMemo(() => (allEvents || events || []).filter(e => !e.mergedInto), [allEvents, events]);

  // ---------- modèle de courbes ----------
  const model = useMemo(() => {
    // v3.0.6 : frontière temporelle stricte — aucun événement FACTUEL daté > MAINTENANT
    // n'entre dans les séries empiriques (SINGULARITÉ comprise). Seuls les jalons
    // Fiction/prospectifs peuvent exister à droite de nowYear (tracés en pointillés).
    const nonClock = allEvts.filter(e => !isClockEv(e) && (F(e.year) ?? 0) <= NOW_YEAR).sort((a, b) => (a.year || 0) - (b.year || 0));
    const byYear = {};
    for (const e of nonClock) {
      const y = Math.floor(F(e.year) ?? 0);
      (byYear[y] ||= []).push(F(e.value) ?? 0);
    }
    const synMap = {}; const synPts = [];
    for (const [y, vals] of Object.entries(byYear)) {
      const v = vals.reduce((a, b) => a + b, 0) / vals.length;
      if (!isFinite(v)) continue;
      synMap[+y] = v; synPts.push([+y, v]);
    }
    synPts.sort((a, b) => a[0] - b[0]);
    const totalAll = nonClock.length || 1;
    const cumAll = {}, totG = {}, cumG = {};
    let acc = 0;
    for (const e of nonClock) {
      acc++;
      const y = Math.floor(F(e.year) ?? 0);
      cumAll[y] = acc;
      totG[e.group] = (totG[e.group] || 0) + 1;
      (cumG[e.group] ||= {})[y] = (cumG[e.group][y] || 0) + 1;
    }
    const rMap = {};
    const years = Object.keys(byYear).map(Number).sort((a, b) => a - b);
    for (const g of Object.keys(totG)) {
      rMap[g] = {};
      let cg = 0;
      for (const y of years) {
        cg += (cumG[g][y] || 0);
        const ca = cumAll[y] || 0;
        const denom = ca / totalAll;
        rMap[g][y] = denom > 0 ? Math.max(0.55, Math.min(1.8, (cg / totG[g]) / denom)) : 1;
      }
    }
    const yOf = e => {
      const yy = Math.floor(F(e.year) ?? 0);
      const s = synMap[yy];
      if (s == null) return F(e.value) ?? 0;
      return s * (rMap[e.group]?.[yy] ?? 1);
    };
    // v3.1.4 : yOfEv — FICTION = valeur (EMA export) des DEUX côtés de MAINTENANT (sinon
    // yOf retombe sur la valeur brute côté futur, synMap étant filtré à nowYear -> chute
    // verticale artificielle à la jonction). Les faits gardent yOf (scalé synMap x rMap).
    const yOfEv = e => isFictionEv(e) ? (F(e.value) ?? 0) : yOf(e);
    const byGroup = {};
    for (const e of evts) {
      if (isClockEv(e)) continue;
      const x = F(e.year);
      if (x == null) continue;
      // les faits s'arrêtent à MAINTENANT ; la Fiction conserve ses jalons prospectifs (> nowYear)
      if (!isFictionEv(e) && x > NOW_YEAR) continue;
      // v3.1.4 : FICTION utilise sa valeur (EMA export) directement des DEUX côtés de
      // MAINTENANT — sinon yOf retombe sur la valeur brute côté futur (synMap filtré à
      // nowYear) et provoque une chute verticale artificielle à la jonction.
      (byGroup[e.group] ||= { color: e.groupColor || '#9ca3af', pts: [] }).pts.push([x, yOfEv(e), e]);
    }
    for (const g of Object.keys(byGroup)) {
      byGroup[g].pts.sort((a, b) => a[0] - b[0]);
      byGroup[g].xs = byGroup[g].pts.map(p => p[0]); // axe X pré-extrait pour la recherche dichotomique
    }
    return { synPts, byGroup, yOf, yOfEv };
  }, [allEvts, evts]);

  // ---------- échelles ----------
  const range = Math.max(1e-6, win.x1 - win.x0);
  const sx = useCallback(y => PAD.l + ((F(y) ?? win.x0) - win.x0) / range * (OW - PAD.l - PAD.r), [win, range]);
  const yAuto = useMemo(() => {
    let hi = -Infinity, lo = Infinity;
    const inWin = p => p[0] != null && p[0] >= win.x0 && p[0] <= win.x1;
    for (const g of Object.keys(model.byGroup)) {
      if (hidden[g]) continue;
      for (const p of model.byGroup[g].pts) if (inWin(p) && p[1] != null && isFinite(p[1])) { hi = Math.max(hi, p[1]); lo = Math.min(lo, p[1]); }
    }
    for (const p of model.synPts) if (inWin(p) && isFinite(p[1])) { hi = Math.max(hi, p[1]); lo = Math.min(lo, p[1]); }
    if (!isFinite(hi) || !isFinite(lo)) { lo = 0; hi = 1; }
    let min = Math.max(0, Math.floor(lo * 0.9)), max = Math.ceil(hi * 1.05);
    if (!(min < max)) { min = 0; max = Math.max(1, min + 1); }
    return { min, max };
  }, [model, win, hidden]);
  const yView = yUser ?? yAuto;
  yViewRef.current = yView;
  const sy = useCallback(v => {
    const f = F(v);
    if (f == null) return NaN;
    return PAD.t + (1 - (f - yView.min) / (yView.max - yView.min)) * (OH - PAD.t - PAD.b);
  }, [yView]);

  // ---------- grille X à granularité dynamique (années -> mois -> jours -> heures) ----------
  const grid = useMemo(() => {
    const plotW = OW - PAD.l - PAD.r;                 // ~942 unités viewBox
    const maxTicks = Math.max(2, Math.floor(plotW / 64)); // >= ~75 px écran entre graduations
    const niceOf = arr => v => { for (const n of arr) if (v <= n * (1 + 1e-9)) return n; return arr[arr.length - 1]; };
    const span = range;
    let step, fmt;
    if (span > 8) {
      // macro : années rondes (1900, 1920, ... 2026)
      step = niceOf([1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000])(span / maxTicks);
      fmt = x => String(Math.round(x));
    } else if (span > 1) {
      // pluriannuel : années + semestres (2024, Juil 2024, 2025, ...)
      const raw = span / maxTicks;
      step = raw <= 0.25 ? 0.25 : raw <= 0.5 ? 0.5 : 1;
      fmt = x => {
        const d = decToDate(x);
        const m = d.getUTCMonth();
        if (m === 0) return String(d.getUTCFullYear());
        if (step < 1 && m === 6) return `Juil ${d.getUTCFullYear()}`;
        return '';
      };
    } else if (span > 0.12) {
      // ~45 j à 1 an : mois + année (Août 2026, Sept 2026, ...)
      step = 1 / 12;
      fmt = x => { const d = decToDate(x); return `${MOIS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
    } else if (span > 0.008) {
      // < 45 j : jours (05 Nov, 12 Nov, 26 Nov 2026)
      step = niceOf([1, 2, 5, 7, 14, 30])(span * 365.25 / maxTicks) / 365.25;
      fmt = (x, i) => {
        const d = decToDate(x);
        const withYear = d.getUTCMonth() === 0 || i === 0;
        return `${String(d.getUTCDate()).padStart(2, '0')} ${MOIS[d.getUTCMonth()]}${withYear ? ' ' + d.getUTCFullYear() : ''}`;
      };
    } else {
      // < ~3 j : heures (28 Nov 06h, 12h, 18h)
      step = niceOf([1, 2, 3, 6, 12, 24])(span * 8766 / maxTicks) / 8766;
      fmt = x => { const d = decToDate(x); return `${String(d.getUTCDate()).padStart(2, '0')} ${MOIS[d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, '0')}h`; };
    }
    const vMaj = [], labels = [];
    const start = Math.ceil(win.x0 / step) * step;
    let i = 0;
    for (let x = start; x <= win.x1 + 1e-9; x += step, i++) {
      vMaj.push(x);
      const t = fmt(x, i);
      // dédup : jamais deux libellés consécutifs identiques (ex. "Janv 2026" deux fois à la jointure d'année)
      if (t) {
        const prev = labels[labels.length - 1];
        if (!prev || prev[1] !== t) labels.push([x, t]);
      }
    }
    const minor = step / 5;
    const vMin = [];
    const mStart = Math.ceil(win.x0 / minor) * minor;
    for (let x = mStart; x <= win.x1 + 1e-9; x += minor) if (Math.abs(x / step - Math.round(x / step)) > 1e-6) vMin.push(x);
    const h = [];
    for (let k = 0; k <= 5; k++) h.push({ v: yView.min + (yView.max - yView.min) * k / 5 });
    return { vMaj, vMin, labels, h };
  }, [win, range, yView]);

  // ---------- courbes ----------
  // v3.0.6 : cohérence temporelle stricte.
  // - AUCUN filtrage des sommets sur [x0, x1] : chaque courbe est tracée sur toute sa série
  //   triée, avec palier gauche jusqu'au bord de la fenêtre (aucun brin ne s'interrompt dans
  //   le vide) ; découpage propre aux bords par le <clipPath> SVG.
  // - Courbes FACTUELLES (et SINGULARITÉ) : arrêt NET sur la verticale MAINTENANT
  //   (x = NOW_YEAR) — aucun plateau horizontal futur, aucun point > nowYear.
  // - Brin FICTION / PROSPECTIVE : trait plein jusqu'à MAINTENANT, puis pointillés
  //   (stroke-dasharray) reliant UNIQUEMENT les jalons prospectifs réels, arrêtés
  //   exactement sur le dernier jalon (jamais de trait plat jusqu'au bord droit).
  const curves = useMemo(() => {
    const out = [];
    const ficDash = [];
    for (const [g, gc] of Object.entries(model.byGroup)) {
      if (hidden[g]) continue;
      const fic = /fiction/i.test(g);
      const pts = gc.pts; // [xYear, y, e] triés par x croissant
      if (fic) {
        // v3.1.4 : série unifiée (historiques + prospectifs) triée par x ; interpolation
        // linéaire de y à x=nowYear entre le dernier point <= now et le premier > now.
        // Les deux segments partagent EXACTEMENT le même point de jonction (jx, jy) :
        // zéro décrochage vertical à MAINTENANT.
        const past = pts.filter(p => p[0] <= NOW_YEAR);
        const future = pts.filter(p => p[0] > NOW_YEAR);
        let yNow;
        if (past.length && future.length) {
          const a = past[past.length - 1], b = future[0];
          const t = (NOW_YEAR - a[0]) / Math.max(1e-9, b[0] - a[0]);
          yNow = a[1] + t * (b[1] - a[1]);
        } else if (past.length) yNow = past[past.length - 1][1];
        else yNow = future.length ? future[0][1] : 0;
        const jx = sx(NOW_YEAR), jy = sy(yNow);
        if (past.length) {
          const pp = past.map(p => [sx(p[0]), sy(p[1])]);
          pp.push([jx, jy]);                                                  // jonction à MAINTENANT
          if (past[0][0] > win.x0) pp.unshift([sx(win.x0), sy(past[0][1])]);  // palier gauche
          out.push({ g, color: gc.color, d: pathFrom(pp) });
        }
        if (future.length) {
          const fp = [[jx, jy], ...future.map(p => [sx(p[0]), sy(p[1])])]; // jusqu'au dernier jalon, pas au bord
          ficDash.push({ g, color: gc.color, d: pathFrom(fp) });
        }
        continue;
      }
      // courbe factuelle : arrêt net à MAINTENANT
      const pp = pts.map(p => [sx(p[0]), sy(p[1])]);
      const first = pts[0], last = pts[pts.length - 1];
      if (first && first[0] > win.x0) pp.unshift([sx(win.x0), sy(first[1])]);
      if (last && last[0] < NOW_YEAR) pp.push([sx(NOW_YEAR), sy(last[1])]);
      out.push({ g, color: gc.color, d: pathFrom(pp) });
    }
    // SINGULARITÉ : idem, arrêt net à MAINTENANT (synPts déjà filtrés <= NOW_YEAR côté modèle)
    const synPts = model.synPts;
    const syn = synPts.map(p => [sx(p[0]), sy(p[1])]);
    const firstS = synPts[0], lastS = synPts[synPts.length - 1];
    if (firstS && firstS[0] > win.x0) syn.unshift([sx(win.x0), sy(firstS[1])]);
    if (lastS && lastS[0] < NOW_YEAR) syn.push([sx(NOW_YEAR), sy(lastS[1])]);
    return { groups: out, ficDash, synD: pathFrom(syn) };
  }, [model, win, hidden, sx, sy]);

  // ---------- points de hit triés par X (recherche dichotomique) ----------
  const sortedHits = useMemo(() => {
    const m = range * 0.02;
    const out = [];
    for (const e of evts) {
      if (hidden[e.group]) continue;
      const x = F(e.year); if (x == null || x < win.x0 - m || x > win.x1 + m) continue;
      const px = sx(x), py = sy(model.yOfEv(e));
      if (F(px) == null || F(py) == null) continue;
      out.push({ e, vx: px, vy: py });
    }
    out.sort((a, b) => a.vx - b.vx);
    return out;
  }, [evts, model, win, hidden, sx, sy, range]);

  const sortedXs = useMemo(() => sortedHits.map(h => h.vx), [sortedHits]);

  // ---------- micro-nœuds groupés en paths (culling fenêtre + marge) ----------
  const markers = useMemo(() => {
    const m = range * 0.02;
    const kinByGroup = {};   // groupe -> { color, d, n }
    let ficD = '', ficN = 0;
    for (const e of evts) {
      if (hidden[e.group]) continue;
      const x = F(e.year); if (x == null || x < win.x0 - m || x > win.x1 + m) continue;
      const px = sx(x), py = sy(model.yOfEv(e));
      if (F(px) == null || F(py) == null) continue;
      if (e.is_kinetic_signal) {
        const g = e.group;
        (kinByGroup[g] ||= { color: e.groupColor || '#9ca3af', d: '', n: 0 });
        kinByGroup[g].d += arcAt(px, py, 3);
        kinByGroup[g].n++;
      } else if (isFictionEv(e)) {
        ficD += `M ${px.toFixed(2)} ${(py - 4.2).toFixed(2)} L ${(px + 4.2).toFixed(2)} ${py.toFixed(2)} L ${px.toFixed(2)} ${(py + 4.2).toFixed(2)} L ${(px - 4.2).toFixed(2)} ${py.toFixed(2)} Z `;
        ficN++;
      }
    }
    return { kinByGroup, ficD, ficN, total: Object.values(kinByGroup).reduce((a, g) => a + g.n, 0) + ficN };
  }, [evts, model, win, hidden, sx, sy, range]);

  const toOscPx = useCallback(() => {
    const svg = oscRef.current; if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return { rect: r, kx: r.width / OW, ky: r.height / OH };
  }, []);

  const pickNearest = useCallback((clientX, clientY, radiusPx = 18) => {
    const m = toOscPx(); if (!m || !sortedHits.length) return null;
    const mx = (clientX - m.rect.left) / m.kx, my = (clientY - m.rect.top) / m.ky;
    const idx = nearestIdx(sortedXs, mx);
    let best = null, bd = Infinity;
    for (let i = Math.max(0, idx - 4); i <= Math.min(sortedHits.length - 1, idx + 4); i++) {
      const h = sortedHits[i];
      const d = (h.vx - mx) ** 2 / (m.kx * m.kx) + (h.vy - my) ** 2 / (m.ky * m.ky);
      if (d < bd) { bd = d; best = h; }
    }
    const r2 = (radiusPx / m.kx) ** 2 + (radiusPx / m.ky) ** 2;
    return best && bd <= r2 ? best : null;
  }, [sortedXs, toOscPx]);

  const deltaOf = useCallback(ev => {
    const g = model.byGroup[ev.group];
    if (!g) return null;
    const y = model.yOfEv(ev);
    let prev = null;
    for (const p of g.pts) { if (p[0] < (ev.year || 0)) prev = p; else break; }
    if (!prev || !isFinite(prev[1]) || !isFinite(y)) return null;
    return y - prev[1];
  }, [model]);

  // ---------- PAN 2D : Pointer Events + capture + window secours ----------
  const downRef = useRef(null);
  const raf = useRef(0);
  const handleMove = useCallback(e => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const m = toOscPx(); if (!m) return;
      // target lock : réticule verrouillé sur la cible (tant qu'on ne drague pas)
      const d0 = downRef.current;
      if (lockRef.current && !d0) {
        const L = lockRef.current;
        if (crossXRef.current) { crossXRef.current.setAttribute('x1', L.vx); crossXRef.current.setAttribute('x2', L.vx); crossXRef.current.style.opacity = 1; }
        if (crossYRef.current) { crossYRef.current.setAttribute('y1', L.vy); crossYRef.current.setAttribute('y2', L.vy); crossYRef.current.style.opacity = 1; }
        if (snapRectRef.current) { snapRectRef.current.setAttribute('x', L.vx - 5); snapRectRef.current.setAttribute('y', L.vy - 5); snapRectRef.current.style.opacity = 0.9; }
        return;
      }
      const vx = (e.clientX - m.rect.left) / m.kx, vy = (e.clientY - m.rect.top) / m.ky;
      // réticule laser : DOM direct, aucun setState
      if (crossXRef.current) {
        crossXRef.current.setAttribute('x1', vx); crossXRef.current.setAttribute('x2', vx);
        crossYRef.current.setAttribute('y1', vy); crossYRef.current.setAttribute('y2', vy);
        crossXRef.current.style.opacity = 1; crossYRef.current.style.opacity = 1;
      }
      const hit = pickNearest(e.clientX, e.clientY, 22);
      const sr = snapRectRef.current;
      if (hit) {
        if (sr) { sr.setAttribute('x', hit.vx - 5); sr.setAttribute('y', hit.vy - 5); sr.style.opacity = 0.9; }
        const cart = cartRef.current;
        if (cart) {
          cart.style.display = 'block';
          cart.style.transform = `translate(${Math.max(4, Math.min(hit.vx * m.kx + 14, m.rect.width - 250))}px, ${Math.max(4, Math.min(hit.vy * m.ky - 10, m.rect.height - 90))}px)`;
          const t = hit.e.title || '';
          if (cartTitleRef.current && cartTitleRef.current.textContent !== t) {
            cartTitleRef.current.textContent = t;
            cartTitleRef.current.style.color = hit.e.groupColor || '#fff';
            cartMetaRef.current.textContent = `${fmtCal(hit.e.year)} · ${hit.e.group}`;
            const d = deltaOf(hit.e);
            cartValRef.current.textContent = `valeur ${fmtVal(model.yOfEv(hit.e))}` + (d != null ? ` · Δ ${d >= 0 ? '+' : ''}${d.toFixed(1)}` : '');
            cartValRef.current.style.color = d == null ? '#d1d5db' : (d >= 0 ? '#34d399' : '#ef4444');
            cart.style.borderColor = hit.e.groupColor || '#00f0ff';
          }
        }
        // survol de courbe : brin le plus proche verticalement (<10 unités viewBox) -> filigrane
        let hg = null, hd = 10;
        const yr = win.x0 + (vx - PAD.l) / (OW - PAD.l - PAD.r) * range; // viewBox -> année
        for (const c of curves.groups) {
          const bg = model.byGroup[c.g];
          if (!bg || !bg.pts.length) continue;
          const i = nearestIdx(bg.xs, yr); // xs = années triées du brin
          for (let k = Math.max(0, i - 1); k <= Math.min(bg.pts.length - 1, i + 1); k++) {
            const py = sy(model.yOf(bg.pts[k][2]));
            if (F(py) != null) { const dd = Math.abs(py - vy); if (dd < hd) { hd = dd; hg = c.g; } }
          }
        }
        if (hg !== hoverRef.current) { hoverRef.current = hg; setHoverGroup(hg); }
      } else {
        if (sr) sr.style.opacity = 0;
        if (cartRef.current) cartRef.current.style.display = 'none';
        if (hoverRef.current !== null) { hoverRef.current = null; setHoverGroup(null); }
      }
      // PAN 2D
      const d = downRef.current;
      if (d) {
        const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
        if (!d.moved && Math.hypot(dx, dy) >= 5) { d.moved = true; setDragging(true); }
        if (d.moved) {
          const w0 = d.win0;
          const rg = Math.max(1e-9, w0.x1 - w0.x0);
          const dAnnee = -dx / m.rect.width * rg;
          let x0 = w0.x0 + dAnnee, x1 = w0.x1 + dAnnee;
          if (x0 < XMIN) { x0 = XMIN; x1 = XMIN + rg; }
          if (x1 > XMAX) { x1 = XMAX; x0 = XMAX - rg; }
          setWin({ x0, x1 });                                   // pan X -> sismo synchronisé
          const y0 = d.y0 || yViewRef.current;
          if (y0) {
            const plotPx = Math.max(1, m.rect.height * ((OH - PAD.t - PAD.b) / OH));
            const dYv = dy / plotPx * (y0.max - y0.min);
            setYUser({ min: Math.max(0, y0.min + dYv), max: Math.max(1, y0.max + dYv) });
          }
        }
      }
    });
  }, [toOscPx, pickNearest, deltaOf, model, curves, sy, setWin, setHoverGroup, win, range]);

  const onPointerDown = useCallback(e => {
    if (e.button !== 0) return;
    lockRef.current = null; // tout nouveau geste déverrouille le réticule
    let captured = false;
    try { e.currentTarget.setPointerCapture(e.pointerId); captured = true; } catch {}
    downRef.current = { startX: e.clientX, startY: e.clientY, win0: { ...winRef.current }, y0: yViewRef.current ? { ...yViewRef.current } : null, moved: false, captured };
    window.__loomOsc.lastDown = { x: Math.round(e.clientX), y: Math.round(e.clientY) };
    if (!captured) {
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', onPointerUp);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleMove]);

  const onPointerUp = useCallback(e => {
    const d = downRef.current;
    downRef.current = null; setDragging(false);
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', onPointerUp);
    if (!d) return;
    if (d.moved || Math.hypot(e.clientX - d.startX, e.clientY - d.startY) >= 5) return; // drag => PAS de modale
    const hit = pickNearest(e.clientX, e.clientY, 18);                                    // clic court < 5px
    window.__loomOsc.lastUp = { dist: Math.round(Math.hypot(e.clientX - d.startX, e.clientY - d.startY)), hit: hit ? hit.e.title : null, sorted: sortedHits.length };
    if (hit) onSelect(hit.e);
  }, [handleMove, pickNearest, onSelect]);

  const onPointerLeave = useCallback(() => {
    cancelAnimationFrame(raf.current);
    downRef.current = null; setDragging(false);
    if (crossXRef.current) { crossXRef.current.style.opacity = 0; crossYRef.current.style.opacity = 0; }
    if (snapRectRef.current) snapRectRef.current.style.opacity = 0;
    if (cartRef.current) cartRef.current.style.display = 'none';
  }, []);

  const onOscDbl = useCallback(e => {
    const hit = pickNearest(e.clientX, e.clientY, 18);
    if (hit) onSelect(hit.e);
    else setYUser(null); // double-clic fond = CADRER Y
  }, [pickNearest, onSelect]);

  // ---------- zoom molette (X, ou X+Y) — non-passive ----------
  useEffect(() => {
    const svg = oscRef.current;
    if (!svg) return;
    const onWheel = e => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      if (r.width < 2) return;
      const px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const w = winRef.current;
      const rg = Math.max(1e-9, w.x1 - w.x0);
      const anchor = w.x0 + px * rg;
      const f = e.deltaY < 0 ? 0.8 : 1.25;
      const nr = Math.max(0.01, rg * f);
      let x0 = anchor - px * nr, x1 = anchor + (1 - px) * nr;
      if (x0 < XMIN) { x0 = XMIN; x1 = XMIN + nr; }
      if (x1 > XMAX) { x1 = XMAX; x0 = XMAX - nr; }
      setWin({ x0, x1 });
      if (e.shiftKey || zoomModeRef.current === 'xy') {
        const vy = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        const plotTop = PAD.t / OH, plotH = (OH - PAD.t - PAD.b) / OH;
        const frac = Math.max(0, Math.min(1, (vy - plotTop) / plotH));
        const yv = yViewRef.current || { min: 0, max: 1 };
        const ry = Math.max(1e-9, yv.max - yv.min);
        const vAnchor = yv.min + (1 - frac) * ry;
        const nry = Math.max(1e-6, ry * f);
        const min = Math.max(0, vAnchor - (1 - frac) * nry);
        setYUser({ min, max: Math.max(min + 1e-6, vAnchor + frac * nry) });
      }
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [setWin]);

  // centrage vertical Y : place le point à ~47% de la hauteur en conservant l'amplitude
  const centerYOn = useCallback(ev => {
    const y = model.yOfEv(ev);
    const yv = yViewRef.current;
    if (!yv || !isFinite(y)) return;
    const rangeY = yv.max - yv.min;
    const min = Math.max(0, y - 0.53 * rangeY);
    setYUser({ min, max: min + rangeY });
  }, [model]);

  // target lock : verrouille le réticule + cartouche sur le point, avec impulsion lumineuse ~1.2 s
  const lockTarget = useCallback(ev => {
    const m = toOscPx(); if (!m || !ev) return;
    const px = sx(F(ev.year)), py = sy(model.yOfEv(ev));
    if (F(px) == null || F(py) == null) return;
    lockRef.current = { vx: px, vy: py, ev };
    if (crossXRef.current) { crossXRef.current.setAttribute('x1', px); crossXRef.current.setAttribute('x2', px); crossXRef.current.style.opacity = 1; }
    if (crossYRef.current) { crossYRef.current.setAttribute('y1', py); crossYRef.current.setAttribute('y2', py); crossYRef.current.style.opacity = 1; }
    if (snapRectRef.current) { snapRectRef.current.setAttribute('x', px - 5); snapRectRef.current.setAttribute('y', py - 5); snapRectRef.current.style.opacity = 0.9; }
    const cart = cartRef.current;
    if (cart && cartTitleRef.current) {
      cart.style.display = 'block';
      cart.style.transform = `translate(${Math.max(4, Math.min(px * m.kx + 14, m.rect.width - 250))}px, ${Math.max(4, Math.min(py * m.ky - 10, m.rect.height - 90))}px)`;
      cartTitleRef.current.textContent = ev.title || '';
      cartTitleRef.current.style.color = ev.groupColor || '#fff';
      cartMetaRef.current.textContent = `${fmtCal(ev.year)} · ${ev.group}`;
      const d = deltaOf(ev);
      cartValRef.current.textContent = `valeur ${fmtVal(model.yOfEv(ev))}` + (d != null ? ` · Δ ${d >= 0 ? '+' : ''}${d.toFixed(1)}` : '');
      cart.style.borderColor = ev.groupColor || '#00f0ff';
    }
    setFlash({ x: px, y: py });
  }, [toOscPx, sx, sy, model, deltaOf]);

  // l'impulsion lumineuse disparaît après ~1.2 s (aucun cercle permanent)
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1200);
    return () => clearTimeout(t);
  }, [flash]);

  // hook audit : position écran (px) d'un événement — pour le test de clic headless
  useEffect(() => {
    window.__loomOsc.eventPixel = ev => {
      const m = toOscPx(); if (!m || !ev) return null;
      const px = sx(F(ev.year)), py = sy(model.yOfEv(ev));
      if (F(px) == null || F(py) == null) return null;
      return { x: m.rect.left + px * m.kx, y: m.rect.top + py * m.ky };
    };
    window.__loomOsc.yOfEv = ev => model.yOfEv(ev);
    window.__loomOsc.centerYOn = centerYOn;
    window.__loomOsc.lockTarget = lockTarget;
    window.__loomOsc.getLock = () => lockRef.current;
    window.__loomOsc.pickAt = (x, y) => { const h = pickNearest(x, y, 18); return h ? { t: h.e.title, vx: h.vx, vy: h.vy } : null; };
    window.__loomOsc.pickDebug = (x, y) => {
      const m = toOscPx();
      if (!m) return { m: null };
      const mx = (x - m.rect.left) / m.kx, my = (y - m.rect.top) / m.ky;
      const idx = nearestIdx(sortedXs, mx);
      let bd = Infinity, best = null;
      for (let i = Math.max(0, idx - 4); i <= Math.min(sortedHits.length - 1, idx + 4); i++) {
        const h = sortedHits[i];
        const d = (h.vx - mx) ** 2 / (m.kx * m.kx) + (h.vy - my) ** 2 / (m.ky * m.ky);
        if (d < bd) { bd = d; best = h; }
      }
      const r2 = (18 / m.kx) ** 2 + (18 / m.ky) ** 2;
      return { kx: m.kx, ky: m.ky, left: m.rect.left, top: m.rect.top, mx, my, idx, n: sortedHits.length, bd, r2, best: best ? best.e.title : null, lastVx: sortedHits[sortedHits.length - 1].vx };
    };
    window.__loomOsc.debugSorted = () => ({ n: sortedHits.length, last: sortedHits.slice(-3).map(h => ({ vx: +h.vx.toFixed(1), vy: +h.vy.toFixed(1), t: h.e.title })) });
  }, [toOscPx, sx, sy, model, pickNearest, sortedHits, sortedXs, centerYOn, lockTarget, deltaOf]);

  // [ORIGINE] : restaure l'état initial immuable (fenêtre + échelle Y auto + mode zoom) + filtres via onResetAll
  const onOrigin = useCallback(() => {
    setWin({ ...INITIAL_VIEW_STATE.win });
    setYUser(null);            // échelle Y -> auto-fit initial
    setZoomMode(INITIAL_VIEW_STATE.zoomMode);
    onResetAll?.();
  }, [setWin, onResetAll]);

  const presets = useMemo(() => [
    ['TOUT', INITIAL_VIEW_STATE.win],                                   // reset complet : 1900 -> aujourd'hui
    ['ARCHIVES <1900', { x0: XMIN, x1: 1900 }],                          // jalons antiques / projections lointaines
    ['PROSPECTIVE >2026', { x0: 2025, x1: XMAX }],                       // fenêtre 2025 -> horizon prospectif (pointillés)
    ['2025–2026', { x0: 2025, x1: 2027 }],
    ['30J', { x0: NOW_YEAR - 30 / 365.25, x1: NOW_YEAR + 2 / 365.25 }],
    ['7J', { x0: NOW_YEAR - 7 / 365.25, x1: NOW_YEAR + 2 / 365.25 }],
  ], []);

  const winPct = { s: (win.x0 - XMIN) / (XMAX - XMIN) * 100, e: (win.x1 - XMIN) / (XMAX - XMIN) * 100 };
  const dim = g => hoverGroup && g !== hoverGroup && g !== 'SYN';
  const nowX = (NOW_YEAR >= win.x0 && NOW_YEAR <= win.x1) ? sx(NOW_YEAR) : null;

  return (
    <>
      {/* ================= ÉTAGE SUPÉRIEUR 78% — OSCILLOSCOPE ================= */}
      <div className="absolute top-0 left-0 right-0" style={{ height: '78%' }}>
        <svg ref={oscRef} className="oscillo-svg block w-full h-full" viewBox={`0 0 ${OW} ${OH}`} preserveAspectRatio="none"
             shapeRendering="geometricPrecision"
             onPointerDown={onPointerDown} onPointerMove={handleMove} onPointerUp={onPointerUp} onPointerLeave={onPointerLeave} onDoubleClick={onOscDbl}
             style={{ background: '#020204', cursor: dragging ? 'grabbing' : 'grab', userSelect: 'none', touchAction: 'none' }}>
          <defs>
            <linearGradient id="synFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={SYN_COLOR} stopOpacity="0.30" />
              <stop offset="100%" stopColor={SYN_COLOR} stopOpacity="0" />
            </linearGradient>
            {/* v3.0.5 : découpage natif des courbes aux bords de la zone de tracé */}
            <clipPath id="loom-osc-clip">
              <rect x={PAD.l} y={PAD.t} width={OW - PAD.l - PAD.r} height={OH - PAD.t - PAD.b} />
            </clipPath>
          </defs>
          {/* grille + seuils : pointer-events none (ne bloquent jamais le pointerdown) */}
          <g pointerEvents="none">
            {grid.vMin.map((x, i) => { const px = sx(x); return F(px) == null ? null : <line key={'mn' + i} x1={px} y1={PAD.t} x2={px} y2={OH - PAD.b} stroke="rgba(0,240,255,0.05)" strokeWidth="0.6" />; })}
            {grid.vMaj.map((x, i) => { const px = sx(x); return F(px) == null ? null : <line key={'mj' + i} x1={px} y1={PAD.t} x2={px} y2={OH - PAD.b} stroke="rgba(0,240,255,0.12)" strokeWidth="0.8" />; })}
            {grid.h.map((h, i) => { const py = sy(h.v); return F(py) == null ? null : (
              <g key={'h' + i}>
                <line x1={PAD.l} y1={py} x2={OW - PAD.r} y2={py} stroke={i === 0 || i === 5 ? 'rgba(0,240,255,0.14)' : 'rgba(0,240,255,0.07)'} strokeWidth="0.7" />
                <text x={PAD.l - 5} y={py + 3} textAnchor="end" fontSize="9" fill="#4b5563" fontFamily="monospace">{fmtVal(h.v)}</text>
              </g>); })}
            {grid.labels.map(([x, t], i) => { const px = sx(x); return F(px) == null ? null : <text key={'lb' + i} x={px} y={OH - PAD.b + 14} textAnchor="middle" fontSize="9" fill="#6b7280" fontFamily="monospace">{t}</text>; })}
            <rect x={PAD.l} y={PAD.t} width={OW - PAD.l - PAD.r} height={(OH - PAD.t - PAD.b) * 0.10} fill="rgba(251,191,36,0.055)" />
            <rect x={PAD.l} y={PAD.t} width={OW - PAD.l - PAD.r} height={(OH - PAD.t - PAD.b) * 0.04} fill="rgba(239,68,68,0.075)" />
            <text x={OW - PAD.r - 4} y={PAD.t + 10} textAnchor="end" fontSize="7.5" fill="rgba(251,191,36,0.55)" fontFamily="monospace" letterSpacing="1">SEUIL</text>
            <text x={OW - PAD.r - 4} y={PAD.t + (OH - PAD.t - PAD.b) * 0.04 - 3} textAnchor="end" fontSize="7.5" fill="rgba(239,68,68,0.6)" fontFamily="monospace" letterSpacing="1">ALERTE</text>
          </g>
          {/* courbes tracées sur TOUTE leur série, découpées proprement aux bords par clipPath */}
          <g clipPath="url(#loom-osc-clip)" pointerEvents="none">
            {/* courbe mère SINGULARITÉ : dégradé vertical, tracé pur (pas de filtre) */}
            {curves.synD && (
              <path className="loom-synfill" d={curves.synD + ` L ${sx(NOW_YEAR).toFixed(2)} ${(OH - PAD.b).toFixed(2)} L ${sx(win.x0).toFixed(2)} ${(OH - PAD.b).toFixed(2)} Z`} fill="url(#synFill)" stroke="none" />
            )}
            {/* courbes des brins : 1.5px, sans drop-shadow */}
            {curves.groups.map(c => (
              <path key={c.g} className="loom-curve" data-group={c.g} d={c.d} fill="none" stroke={c.color} strokeWidth="1.5"
                    opacity={dim(c.g) ? 0.18 : 1} />
            ))}
            {curves.synD && (
              <path className="loom-curve loom-syn" data-group="SYN" d={curves.synD} fill="none" stroke={SYN_COLOR} strokeWidth="1.5"
                    opacity={dim('SYN') ? 0.18 : 1} />
            )}
            {/* v3.0.6 : segment prospectif FICTION au-delà de MAINTENANT — pointillés télémétriques,
                arrêtés sur le dernier jalon prospectif réel (jamais de plateau jusqu'au bord) */}
            {curves.ficDash.map(c => (
              <path key={'dash' + c.g} className="loom-curve loom-fic-dash" data-group={c.g} d={c.d} fill="none"
                    stroke={c.color} strokeWidth="1.5" strokeDasharray="5 4" opacity="0.75" />
            ))}
          </g>
          {/* MAINTENANT */}
          {nowX != null && F(nowX) != null && (
            <g pointerEvents="none">
              <line x1={nowX} y1={PAD.t} x2={nowX} y2={OH - PAD.b} stroke="#fbbf24" strokeWidth="1.2" strokeDasharray="5 4" opacity="0.85" />
              <text x={nowX} y={PAD.t + 10} textAnchor="middle" fontSize="8.5" fontWeight="bold" fill="#fbbf24" fontFamily="monospace">MAINTENANT</text>
            </g>
          )}
          {/* micro-nœuds groupés en paths (culling fenêtre) : points pleins r=3 kinétiques par brin, losanges Fiction */}
          <g pointerEvents="none">
            {Object.entries(markers.kinByGroup).map(([g, k]) => (
              <path key={'kin' + g} className="loom-node loom-kin" data-group={g} data-count={k.n} d={k.d} fill={k.color} stroke="#050508" strokeWidth="1" />
            ))}
            {markers.ficD && (
              <path className="loom-node loom-diamond" data-count={markers.ficN} d={markers.ficD} fill="rgba(0,0,0,0.25)" stroke="#f472b6" strokeWidth="1.2" />
            )}
          </g>
          {/* réticule laser : refs, opacity 0 par défaut, pointer-events none */}
          <g pointerEvents="none">
            <line ref={crossXRef} x1={-1} y1={PAD.t} x2={-1} y2={OH - PAD.b} stroke="rgba(0,240,255,0.28)" strokeWidth="0.8" style={{ opacity: 0 }} />
            <line ref={crossYRef} x1={PAD.l} y1={-1} x2={OW - PAD.r} y2={-1} stroke="rgba(0,240,255,0.28)" strokeWidth="0.8" style={{ opacity: 0 }} />
            <rect ref={snapRectRef} x={-10} y={-10} width="10" height="10" fill="none" stroke="#00f0ff" strokeWidth="1" style={{ opacity: 0 }} />
            {flash && <rect className="loom-flash" x={flash.x - 10} y={flash.y - 10} width="20" height="20" fill="none" stroke="#00f0ff" strokeWidth="1.5" />}
          </g>
        </svg>
        {/* cartouche télémétrique : DOM direct, pointer-events none */}
        <div ref={cartRef} className="bubble absolute top-0 left-0 z-40 pointer-events-none px-2.5 py-1.5 text-[10px] leading-snug"
             style={{ display: 'none', maxWidth: 250, background: 'rgba(3,6,10,0.92)', borderColor: '#00f0ff', willChange: 'transform' }}>
          <div ref={cartTitleRef} className="font-bold truncate"></div>
          <div ref={cartMetaRef} className="text-zinc-400"></div>
          <div ref={cartValRef} className="text-zinc-300"></div>
        </div>
      </div>

      {/* ================= SÉPARATION 1px ================= */}
      <div className="absolute left-0 right-0 h-px bg-cyan-500/40 pointer-events-none" style={{ top: '78%' }} />

      {/* ================= ÉTAGE INFÉRIEUR 22% — SISMOSGRAPHE MÉMOÏSÉ ================= */}
      <Seismograph
        allEvts={allEvts}
        synPts={model.synPts}
        winPct={winPct}
        win={win}
        setWin={setWin}
        presets={presets}
        zoomMode={zoomMode}
        setZoomMode={setZoomMode}
        onCadrerY={() => setYUser(null)}
        onOrigin={onOrigin}
      />
    </>
  );
}
