/* Explorateur RTE7000 : site statique (aucun serveur). Données produites par `python -m rte7k.site_build`. */
'use strict';

const SVGNS = 'http://www.w3.org/2000/svg';
const KV_LEVELS = [400, 225, 150, 90, 63, 45];            // 45 regroupe 45 kV et moins
const KV_WIDTH = { 400: 3, 225: 2, 150: 1.5, 90: 1.2, 63: 0.9, 45: 0.7, 20: 0.6 }; // épaisseur à l'écran (px)
const KV_COLOR = { 400: '#3e3e3d', 225: '#5a5958', 150: '#737272', 90: '#8a8988', 63: '#a1a1a0', 45: '#b5b4b3', 20: '#b5b4b3' };
const FEEDER = { G: 'Groupe', C: 'Charge', L: 'Ligne', T: 'Transformateur', S: 'Compensation', X: 'Interconnexion' };
const SRC = { NUCLEAR: 'nucléaire', THERMAL: 'thermique', HYDRO: 'hydraulique', WIND: 'éolien', SOLAR: 'solaire', OTHER: 'autre' };

const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('aria-') && typeof v === 'boolean') { e.setAttribute(k, String(v)); continue; }
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const s_ = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); return e; };
const fmt = (x, n = 0) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toLocaleString('fr-FR', { minimumFractionDigits: n, maximumFractionDigits: n });
const kvBand = (kv) => (kv <= 45 ? 45 : kv);

/* Échelle divergente : rouge = hausse, bleu = baisse (tokens Luciole) */
function mix(a, c, t) {
  const p = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
  const A = p(a), C = p(c);
  return '#' + A.map((v, i) => Math.round(v + (C[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
function divColor(v) {
  const t = Math.sqrt(Math.min(1, Math.abs(v)));
  if (t < 0.15) return null;
  if (v > 0) return t < 0.5 ? mix('#f9cdd6', '#de2048', t * 2) : mix('#de2048', '#7a0f2a', t * 2 - 1);
  return t < 0.5 ? mix('#c7dbf0', '#2964a0', t * 2) : mix('#2964a0', '#15253c', t * 2 - 1);
}
function chip(v, text) {
  const c = divColor(v) || '#e1e1e0';
  return h('span', { class: 'val-chip', style: `background:${c};color:${Math.abs(v) > 0.3 ? '#fff' : '#201f1f'}` }, text);
}

async function fetchMaybeGz(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' : ' + r.status);
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(ds).text();
  }
  return new TextDecoder().decode(buf);
}

/* ------------------------------------------------------------------ état */
const S = {
  snaps: [], snap: null, geo: null, data: null,
  mode: 'explore', sub: 'vary', sel: null, kv: new Set(KV_LEVELS), showOpen: true,
  edits: new Map(), variants: [], detail: null, sldZoom: 1, topoSel: 'current', marks: [],
  mains: [], comps: [], compMode: 'uniform', adding: null, addCardSub: null,
  lineSel: null, highlight: null, lineFactors: null, lineScale: 1, subFactors: null,
  view: null, rows: new Map(), cols: new Map(),
};

/* ------------------------------------------------------------------ chargement */
async function init() {
  const [snaps, geo] = await Promise.all([fetch('data/snapshots.json').then((r) => r.json()), fetch('data/geo.json').then((r) => r.json())]);
  S.snaps = snaps; S.geo = geo;
  const sel = $('snapSelect');
  snaps.forEach((s) => sel.append(h('option', { value: s.key }, s.label)));
  sel.addEventListener('change', () => loadSnapshot(sel.value, false));
  buildKvToggles();
  setupMap();
  setupSearch();
  $('tabExplore').addEventListener('click', () => setMode('explore'));
  $('tabSimu').addEventListener('click', () => setMode('simu'));
  await loadSnapshot(snaps[0].key, true);
}

async function loadSnapshot(key, first) {
  $('loading').hidden = false;
  const d = await fetch(`data/${key}/base.json`).then((r) => r.json());
  const obj = (fields, row) => Object.fromEntries(fields.map((f, i) => [f, row[i]]));
  d.subs = d.subs.map((r, i) => Object.assign(obj(d.subs_fields, r), { i }));
  d.lines = d.lines.map((r, i) => Object.assign(obj(d.lines_fields, r), { i }));
  d.gens = d.gens.map((r, i) => Object.assign(obj(d.gens_fields, r), { i }));
  d.subById = new Map(d.subs.map((s) => [s.id, s]));
  d.genById = new Map(d.gens.map((g) => [g.id, g]));
  d.gensBySub = new Map();
  d.gens.forEach((g) => { if (!d.gensBySub.has(g.sub)) d.gensBySub.set(g.sub, []); d.gensBySub.get(g.sub).push(g); });
  d.gensBySub.forEach((a) => a.sort((x, y) => y.pmax - x.pmax));
  d.ptdfLines = d.lines.filter((l) => l.ptdf >= 0).sort((a, b) => a.ptdf - b.ptdf);
  d.nL = d.ptdfLines.length; d.nConn = d.gens.filter((g) => g.on).length;
  d.sum = Float64Array.from(d.ptdf_sum);
  S.data = d; S.snap = key; S.rows = new Map(); S.cols = new Map(); S.detail = null; S.edits = new Map();
  $('snapLabel').textContent = `Snapshot du ${d.label} · ${d.subs.length.toLocaleString('fr-FR')} postes, ${d.lines.length.toLocaleString('fr-FR')} lignes, ${d.nConn.toLocaleString('fr-FR')} groupes connectés`;
  // remise à zéro complète : topologie, variantes, simulation, vue
  S.sel = null; S.lineFilter = { q: '', src: '' };
  S.variants = []; S.topoSel = 'current'; S.sldZoom = 1; S.marks = []; S.sldSrv = null; S.srvLines = null;
  S.mains = []; S.comps = []; S.compMode = 'uniform'; S.adding = null; S.addCardSub = null;
  S.lineSel = null; S.highlight = null; S.lineFactors = null; S.subFactors = null; S.dp = null;
  if (first) {   // exemple à l'ouverture du site
    const pick = (id) => d.genById.get(id);
    S.mains = [['GRAV57GRAV5T1', 200], ['BLAYA7GR1', 500]].filter(([id]) => pick(id)).map(([id, mw]) => ({ g: pick(id).i, mw }));
  }
  $('q').value = ''; $('qHits').hidden = true; renderAddCard();
  drawBase();
  fitFrance();
  $('loading').hidden = true;
  await refresh();
}

async function genRow(row) {
  if (!S.rows.has(row)) S.rows.set(row, fetch(`data/${S.snap}/ptdf/g/${row}.bin`).then((r) => r.arrayBuffer()).then((b) => new Int16Array(b)));
  return S.rows.get(row);
}

/* Topologie utilisée par la simulation : groupes connectés ou non (les PTDF restent celles du snapshot) */
function topoEdits() {
  if (S.topoSel === 'orig') return new Map();
  if (S.topoSel === 'current') return S.edits;
  return (S.variants[+S.topoSel] || { edits: new Map() }).edits;
}
function genKey(g) { return editKey(S.data.subs[g.sub].id, 'dep', `${g.vl}/G/${g.id}`); }
function genOn(g, E = topoEdits()) { const k = genKey(g); return E.has(k) ? E.get(k) : !!g.on; }
const genAvail = (g, E) => g.row >= 0 && genOn(g, E);
async function topoSum() {
  const d = S.data, E = topoEdits(), sum = Float64Array.from(d.sum);
  let N = d.nConn;
  for (const g of d.gens) {
    if (g.row < 0) continue;
    const on = genOn(g, E);
    if (on === !!g.on) continue;
    const r = await genRow(g.row), sg = on ? 1 : -1;
    for (let j = 0; j < sum.length; j++) sum[j] += sg * r[j] / d.scale;
    N += sg;
  }
  return { sum, N, E };
}
/* API de recalcul (server/app.py), utilisée dès que la topologie diffère du snapshot */
const API = (window.RTE7K_API || '').replace(/\/+$/, '');
const useServer = () => !!API && topoEdits().size > 0;
const b64i16 = (str) => { const bin = atob(str), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Int16Array(u.buffer); };
async function api(path, body) {
  const r = await fetch(`${API}/api/${S.snap}/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error(`serveur : ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
async function serverLineMap() {   // indice serveur -> indice PTDF du site
  if (!S.srvLines || S.srvLines.key !== S.snap) {
    const { lines } = await api('lines');
    const d = S.data, byId = new Map(d.ptdfLines.map((l) => [l.id, l.ptdf]));
    S.srvLines = { key: S.snap, map: lines.map((id) => (byId.has(id) ? byId.get(id) : -1)) };
  }
  return S.srvLines.map;
}
const editList = () => [...topoEdits().entries()];

function reconnect(g) {
  const k = genKey(g);
  if (g.on) S.edits.delete(k); else S.edits.set(k, true);
  S.topoSel = 'current';
}
async function lineCol(j) {
  if (!S.cols.has(j)) S.cols.set(j, fetch(`data/${S.snap}/ptdf/l/${j}.bin`).then((r) => r.arrayBuffer()).then((b) => new Int16Array(b)));
  return S.cols.get(j);
}

/* ------------------------------------------------------------------ carte */
const M = { svg: null, gGeo: null, gLines: null, gSubs: null, lineEls: [], subEls: [], drag: null };

function setupMap() {
  const svg = $('map');
  M.svg = svg;
  M.gGeo = s_('g'); M.gLines = s_('g'); M.gHi = s_('g'); M.gSubs = s_('g'); M.gMarks = s_('g');
  svg.append(M.gGeo, M.gLines, M.gHi, M.gSubs, M.gMarks);
  S.geo.countries.forEach((c) => M.gGeo.append(s_('path', { d: c.d, fill: c.fr ? '#ffffff' : '#f4f5f4', stroke: '#a1a1a0', 'stroke-width': 0.8, 'vector-effect': 'non-scaling-stroke' })));
  fitFrance();
  svg.addEventListener('wheel', (e) => { e.preventDefault(); const p = toUser(e); zoomAt(p.x, p.y, e.deltaY < 0 ? 1.25 : 0.8); }, { passive: false });
  svg.addEventListener('pointerdown', (e) => { M.drag = { x: e.clientX, y: e.clientY, v: { ...S.view }, moved: false }; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener('pointermove', (e) => {
    if (M.drag) {
      const dx = e.clientX - M.drag.x, dy = e.clientY - M.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) { M.drag.moved = true; svg.classList.add('dragging'); }
      if (M.drag.moved) { const k = S.view.w / svg.clientWidth; setView({ x: M.drag.v.x - dx * k, y: M.drag.v.y - dy * k, w: S.view.w, h: S.view.h }); }
      return;
    }
    hover(e);
  });
  svg.addEventListener('pointerup', (e) => {
    const d = M.drag; M.drag = null; svg.classList.remove('dragging');
    if (d && !d.moved) clickMap(e);
  });
  svg.addEventListener('pointerleave', () => { $('tooltip').hidden = true; });
  new ResizeObserver(() => setView(S.view)).observe(svg);
  $('zoomIn').addEventListener('click', () => zoomAt(S.view.x + S.view.w / 2, S.view.y + S.view.h / 2, 1.6));
  $('zoomOut').addEventListener('click', () => zoomAt(S.view.x + S.view.w / 2, S.view.y + S.view.h / 2, 1 / 1.6));
  $('zoomFit').addEventListener('click', fitFrance);
}
function fitFrance() { fitBox(0, 0, S.geo.w, S.geo.h, 0.02); }
function fitBox(x0, y0, x1, y1, pad = 0.12) {
  const svg = M.svg, ar = (svg.clientHeight || 600) / (svg.clientWidth || 800);
  let w = Math.max(x1 - x0, 40), hh = Math.max(y1 - y0, 40);
  w *= 1 + 2 * pad; hh *= 1 + 2 * pad;
  if (hh / w > ar) w = hh / ar; else hh = w * ar;
  setView({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - hh / 2, w, h: hh });
}
function setView(v) {
  if (!v) return;
  const svg = M.svg, ar = (svg.clientHeight || 600) / (svg.clientWidth || 800);
  const w = Math.min(Math.max(v.w, 8), S.geo.w * 3), hh = w * ar;
  const cx = v.x + v.w / 2, cy = v.y + (v.h || hh) / 2;
  S.view = { x: cx - w / 2, y: cy - hh / 2, w, h: hh };
  svg.setAttribute('viewBox', `${S.view.x} ${S.view.y} ${S.view.w} ${S.view.h}`);
  scheduleSubs();
}
function zoomAt(x, y, f) {
  const v = S.view, w = v.w / f, hh = v.h / f;
  setView({ x: x - (x - v.x) / f, y: y - (y - v.y) / f, w, h: hh });
}
function toUser(e) {
  const r = M.svg.getBoundingClientRect();
  return { x: S.view.x + (e.clientX - r.left) / r.width * S.view.w, y: S.view.y + (e.clientY - r.top) / r.height * S.view.h, px: S.view.w / r.width };
}
const zoomLevel = () => S.geo.w / S.view.w;

function lineVisible(l) { return S.kv.has(kvBand(l.kv)) && (l.on || S.showOpen); }
function subMinKv() { const z = zoomLevel(); return z < 1.8 ? 225 : z < 4 ? 90 : z < 8 ? 63 : 0; }

function drawBase() {
  const d = S.data;
  M.gLines.replaceChildren(); M.gSubs.replaceChildren(); M.gHi.replaceChildren();
  M.lineEls = d.lines.map((l) => {
    const a = d.subs[l.a], b = d.subs[l.b];
    const e = s_('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, 'vector-effect': 'non-scaling-stroke', 'stroke-linecap': 'round' });
    M.gLines.append(e);
    return e;
  });
  // les lignes 400 kV au-dessus
  [...M.lineEls].map((e, i) => [e, d.lines[i].kv]).sort((x, y) => x[1] - y[1]).forEach(([e]) => M.gLines.append(e));
  M.subEls = d.subs.map((s) => { const c = s_('circle', { cx: s.x, cy: s.y }); M.gSubs.append(c); return c; });
  styleLines(); styleSubs();
}

function styleLines() {
  const d = S.data, simu = S.mode === 'simu', F = S.lineFactors;
  d.lines.forEach((l, i) => {
    const e = M.lineEls[i];
    if (!lineVisible(l)) { e.setAttribute('display', 'none'); return; }
    e.removeAttribute('display');
    let color = KV_COLOR[l.kv] || '#a1a1a0', op = 0.55, w = KV_WIDTH[l.kv] || 0.6;
    if (simu) { color = '#b5b4b3'; op = 0.2; }
    if (simu && S.sub === 'vary' && F && l.ptdf >= 0) {
      const c = divColor(F[l.ptdf] / S.lineScale);
      if (c) { color = c; op = 1; w = Math.max(w, 1.4); }
    }
    e.setAttribute('stroke', color); e.setAttribute('stroke-opacity', op); e.setAttribute('stroke-width', w);
    e.setAttribute('stroke-dasharray', l.on ? '' : '3 3');
  });
  M.gHi.replaceChildren();
  const hi = simu && S.sub === 'line' ? S.lineSel : S.highlight;
  if (hi !== null && hi !== undefined) {
    const l = d.lines[hi], a = d.subs[l.a], b = d.subs[l.b];
    M.gHi.append(s_('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#201f1f', 'stroke-width': 6, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke', 'stroke-opacity': 0.85 }));
  }
}

let subsPending = false;
function scheduleSubs() { if (!subsPending && S.data) { subsPending = true; requestAnimationFrame(() => { subsPending = false; styleSubs(); }); } }
function styleSubs() {
  const d = S.data; if (!d) return;
  const k = S.view.w / M.svg.clientWidth, minKv = subMinKv(), simu = S.mode === 'simu';
  const SF = simu && S.sub === 'line' ? S.subFactors : null;
  d.subs.forEach((s, i) => {
    const e = M.subEls[i];
    const shownKv = S.kv.has(kvBand(s.kv));
    let show = shownKv && s.kv >= minKv, r = s.kv >= 400 ? 3 : s.kv >= 225 ? 2.4 : 1.8, fill = '#3e3e3d', stroke = '#ffffff', sw = 0.8;
    if (simu) fill = '#a1a1a0';
    let fo = 1;
    if (SF && SF.has(i)) { const o = SF.get(i); fill = divColor(o.x) || '#cdcccb'; r = subGenRadius(o); fo = 0.85; stroke = '#3e3e3d'; sw = 0.8; show = true; }
    if (i === S.sel && !simu) { fill = '#2964a0'; stroke = '#ffffff'; sw = 2.5; r = 8; show = true; }
    if (!show) { e.setAttribute('display', 'none'); return; }
    e.removeAttribute('display');
    e.setAttribute('r', r * k); e.setAttribute('fill', fill); e.setAttribute('fill-opacity', fo); e.setAttribute('stroke', stroke); e.setAttribute('stroke-width', sw * k);
  });
  // le poste sélectionné et les postes de simulation au premier plan
  if (!simu && S.sel !== null && M.subEls[S.sel]) M.gSubs.append(M.subEls[S.sel]);
  // groupes de la ligne étudiée : les plus gros dessous, les petits restent visibles
  if (SF) [...SF.entries()].sort((a, b) => b[1].p - a[1].p).forEach(([i]) => M.gSubs.append(M.subEls[i]));
  drawMarks(k);
}

/* Rayon (px écran) d'un rond de groupes en mode ligne : surface proportionnelle à la Pmax cumulée */
const GEN_PREF = 5500, GEN_RMAX = 18;
const genRadius = (p) => Math.max(2.5, GEN_RMAX * Math.sqrt(p / GEN_PREF));
// mode « influence × Pmax » : surface relative au poste le plus impactant de la ligne étudiée
const impactRadius = (w) => Math.max(2.5, GEN_RMAX * Math.sqrt(Math.abs(w) / (S.genWMax || 1)));
const subGenRadius = (o) => S.genSize === 'pmax' ? genRadius(o.p) : impactRadius(o.w);

/* Pictos des groupes simulés : rond = principal, losange = compensation ; couleur et taille = variation */
function drawMarks(k) {
  M.gMarks.replaceChildren();
  const marks = S.mode === 'simu' && S.sub === 'vary' ? S.marks : [];
  if (!marks.length) return;
  const d = S.data, mx = Math.max(1, ...marks.map((m) => Math.abs(m.mw)));
  marks.slice().sort((a, b) => Math.abs(b.mw) - Math.abs(a.mw)).forEach((m) => {
    const s = d.subs[m.sub], t = Math.abs(m.mw) / mx, r = (7 + 9 * Math.sqrt(t)) * k;
    const fill = m.mw === 0 ? '#e1e1e0' : divColor(Math.sign(m.mw) * Math.max(0.3, t));
    const x = s.x + (m.kind === 'comp' && m.shift ? r * 1.2 : 0), y = s.y;
    const shape = m.kind === 'main'
      ? s_('circle', { cx: x, cy: y, r })
      : s_('polygon', { points: `${x},${y - r * 1.25} ${x + r * 1.25},${y} ${x},${y + r * 1.25} ${x - r * 1.25},${y}` });
    shape.setAttribute('fill', fill); shape.setAttribute('stroke', '#15253c'); shape.setAttribute('stroke-width', 1.5 * k);
    const title = s_('title'); title.textContent = `${m.kind === 'main' ? 'Groupe(s) principal(aux)' : 'Compensation'} · ${s.nom} : ${fmt(m.mw)} MW`;
    shape.append(title);
    const label = s_('text', { x, y: y - r * 1.35 - 3 * k, 'text-anchor': 'middle', 'font-size': 12 * k, 'font-weight': 700,
      fill: '#201f1f', stroke: '#ffffff', 'stroke-width': 3 * k, 'paint-order': 'stroke', 'font-family': 'Nunito, sans-serif' });
    label.textContent = fmt(m.mw);
    M.gMarks.append(shape, label);
  });
}

function nearestSub(p, tolPx = 9) {
  const d = S.data, minKv = subMinKv(), tol = tolPx * p.px;
  let best = null, bd = tol * tol;
  d.subs.forEach((s, i) => {
    if (M.subEls[i].getAttribute('display') === 'none' && s.kv < minKv) return;
    if (!S.kv.has(kvBand(s.kv))) return;
    const dd = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
    if (dd < bd) { bd = dd; best = i; }
  });
  return best;
}
function nearestLine(p, tolPx = 7) {
  const d = S.data, tol = tolPx * p.px;
  let best = null, bd = tol;
  d.lines.forEach((l, i) => {
    if (!lineVisible(l) || !l.on || l.ptdf < 0) return;
    const a = d.subs[l.a], b = d.subs[l.b], vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy;
    const t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2)) : 0;
    const dd = Math.hypot(a.x + t * vx - p.x, a.y + t * vy - p.y);
    if (dd < bd) { bd = dd; best = i; }
  });
  return best;
}
function nearestGenSub(p) {
  const SF = S.subFactors, d = S.data;
  if (!SF || !SF.size) return null;
  let best = null, bd = Infinity;
  SF.forEach((o, i) => {
    const s = d.subs[i], dd = Math.hypot(s.x - p.x, s.y - p.y) / p.px, r = subGenRadius(o);
    if (dd <= Math.max(r, 4) && dd - r < bd) { bd = dd - r; best = i; }
  });
  return best;
}
function hover(e) {
  if (!S.data) return;
  const p = toUser(e), tip = $('tooltip'), d = S.data;
  let text = null;
  if (S.mode === 'simu' && S.sub === 'line') {
    const gi = nearestGenSub(p);
    if (gi !== null) {
      const o = S.subFactors.get(gi), s = d.subs[gi];
      text = `${s.nom} · ${o.n} groupe${o.n > 1 ? 's' : ''}, ${o.p.toLocaleString('fr-FR')} MW max · ${fmt(100 * o.x * S.lineScaleMW, 1)} MW sur la ligne pour +100 MW, ${fmt(o.w)} MW à Pmax`;
    } else {
      const li = nearestLine(p);
      if (li !== null) text = lineLabel(d.lines[li]);
    }
  } else {
    const si = nearestSub(p, S.lineFactors ? 5 : 9);
    if (si !== null) { const s = d.subs[si]; text = `${s.nom} (${s.id}) · ${s.kv} kV`; }
    else if (S.mode === 'simu' && S.lineFactors) {
      const li = nearestLine(p, 5);
      if (li !== null) { const l = d.lines[li], dp = S.dp[l.ptdf]; text = `${lineLabel(l)} : ${fmt(dp)} MW` + (l.cap ? ` (${fmt(100 * dp / l.cap, 1)} % de la limite)` : ''); }
    }
  }
  M.svg.classList.toggle('pointer', !!text);
  if (!text) { tip.hidden = true; return; }
  const r = $('mapWrap').getBoundingClientRect();
  tip.textContent = text; tip.hidden = false;
  tip.style.left = (e.clientX - r.left) + 'px'; tip.style.top = (e.clientY - r.top) + 'px';
}
const lineLabel = (l) => `${l.id} · ${l.kv} kV · ${S.data.subs[l.a].nom} → ${S.data.subs[l.b].nom}${l.on ? '' : ' (ouverte)'}`;

function clickMap(e) {
  const p = toUser(e);
  if (S.mode === 'simu' && S.sub === 'line') {
    const li = nearestLine(p);
    if (li !== null) { S.lineSel = li; refresh(); }
    return;
  }
  const si = nearestSub(p);
  if (si === null) {
    if (S.mode === 'simu') { S.addCardSub = null; renderAddCard(); } else if (S.sel !== null) { S.sel = null; styleSubs(); renderExplore(); }
    return;
  }
  selectSub(si);
}
function selectSub(i, center) {
  if (S.mode === 'explore') S.sel = i;   // la sélection d'exploration n'est pas modifiée en simulation
  if (S.mode === 'simu' && S.sub === 'vary') { S.addCardSub = i; renderAddCard(); }
  if (center) { const s = S.data.subs[i]; const w = Math.min(S.view.w, 120); setView({ x: s.x - w / 2, y: s.y - w / 2, w, h: w }); }
  styleSubs();
  if (S.mode === 'explore') renderExplore();
}

/* ------------------------------------------------------------------ barre d'outils */
function buildKvToggles() {
  const box = $('kvToggles');
  KV_LEVELS.forEach((kv) => {
    const b = h('button', { class: 'chip-toggle', 'aria-pressed': 'true' }, h('span', { class: 'sw', style: `height:${KV_WIDTH[kv]}px` }), kv === 45 ? '≤ 45 kV' : kv + ' kV');
    b.addEventListener('click', () => { S.kv.has(kv) ? S.kv.delete(kv) : S.kv.add(kv); b.setAttribute('aria-pressed', S.kv.has(kv)); styleLines(); styleSubs(); });
    box.append(b);
  });
  const o = h('button', { class: 'chip-toggle', 'aria-pressed': 'true' }, h('span', { class: 'sw', style: 'height:0;border-top:2px dashed #a1a1a0;background:none' }), 'Ouvertes');
  o.addEventListener('click', () => { S.showOpen = !S.showOpen; o.setAttribute('aria-pressed', S.showOpen); styleLines(); });
  box.append(o);
}
function setupSearch() {
  const q = $('q'), box = $('qHits');
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    box.replaceChildren();
    if (t.length < 2 || !S.data) { box.hidden = true; return; }
    const hits = S.data.subs.filter((s) => s.id.toLowerCase().includes(t) || s.nom.toLowerCase().includes(t))
      .sort((a, b) => b.kv - a.kv).slice(0, 8);
    hits.forEach((s) => box.append(h('button', { class: 'hit', onclick: () => { q.value = ''; box.hidden = true; selectSub(s.i, true); } },
      h('span', {}, h('b', {}, s.nom), ` · ${s.kv} kV`), h('span', { class: 'code' }, s.id))));
    box.hidden = !hits.length;
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const f = box.querySelector('button'); if (f) f.click(); } if (e.key === 'Escape') { box.hidden = true; } });
}

/* ------------------------------------------------------------------ modes */
function setMode(m) {
  S.mode = m;
  $('tabExplore').setAttribute('aria-selected', m === 'explore');
  $('tabSimu').setAttribute('aria-selected', m === 'simu');
  S.addCardSub = null; renderAddCard();
  refresh(true);
}
async function refresh(fit) {
  if (!S.data) return;
  S.lineFactors = null; S.subFactors = null; S.highlight = null;
  if (!(S.mode === 'simu' && S.sub === 'vary')) S.marks = [];
  if (S.mode === 'explore') { renderExplore(); renderLegend(); }
  else if (S.sub === 'vary') await renderVary();
  else await renderLine(fit);
  styleLines(); styleSubs();
}

/* ------------------------------------------------------------------ exploration */
function editKey(sub, kind, id) { return `${sub}|${kind}|${id}`; }
async function renderExplore() {
  const d = S.data, side = $('side');
  if (S.sel === null) {
    const n = S.edits.size;
    side.replaceChildren(h('div', { class: 'side-body' }, h('h2', {}, 'Aucun poste sélectionné'),
      h('div', { class: 'note' }, 'Cliquez un poste sur la carte ou cherchez-le par son nom ou son code pour voir son schéma unifilaire et modifier sa topologie.'),
      n ? h('div', { class: 'msg ok' }, `${n} modification${n > 1 ? 's' : ''} de topologie en cours.`) : null));
    return;
  }
  const s = d.subs[S.sel];
  const head = h('div', { class: 'side-head' },
    h('div', { class: 'row-between' }, h('div', { class: 'code' }, `${s.id} · ${s.kv} kV max`),
      h('button', { class: 'icon-btn', 'aria-label': 'Fermer le poste', title: 'Fermer le poste', onclick: () => { S.sel = null; styleSubs(); renderExplore(); } }, '✕')),
    h('h1', {}, s.nom),
    h('div', { class: 'place' }, [s.dep, s.region && 'centre de ' + s.region].filter(Boolean).join(', ') + ' · position ' + (s.osm ? 'OpenStreetMap' : 'estimée (voisins)')));
  const sldBox = h('div', { class: 'sld-scroll' }, h('div', { class: 'muted', style: 'padding:12px' }, 'Chargement du schéma…'));
  const swInfo = h('span', { class: 'muted' });
  const body = h('div', { class: 'side-body' },
    h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
      h('div', { class: 'row-between' }, h('h2', {}, 'Schéma unifilaire'),
        h('div', { style: 'display:flex;gap:6px;align-items:center' }, swInfo,
          h('button', { class: 'zoom-btn btn small', 'aria-label': 'Réduire le schéma', onclick: () => { S.sldZoom = Math.max(0.4, S.sldZoom / 1.25); sizeSld(sldBox); } }, '−'),
          h('button', { class: 'btn small', 'aria-label': 'Agrandir le schéma', onclick: () => { S.sldZoom = Math.min(3, S.sldZoom * 1.25); sizeSld(sldBox); } }, '+'))),
      API ? h('div', { class: 'row-between' },
        h('span', { class: 'muted', id: 'sldSrvInfo' }, S.sldSrv && S.sldSrv.sub === s.id ? 'Schéma recalculé par le serveur avec vos modifications.' : 'Schéma du snapshot ; les modifications sont signalées en bleu.'),
        h('button', { class: 'btn small', onclick: async (e) => {
          e.target.disabled = true; e.target.textContent = 'Calcul…';
          try { const r = await api(`sld/${encodeURIComponent(s.id)}`, { edits: [...S.edits.entries()] }); S.sldSrv = { sub: s.id, svg: r.svg, sw: r.sw }; }
          catch (err) { $('sldSrvInfo').textContent = 'Serveur indisponible : ' + err.message; e.target.disabled = false; e.target.textContent = 'Recalculer le schéma'; return; }
          renderExplore(); } }, 'Recalculer le schéma')) : null,
      sldBox,
      h('div', { class: 'note' }, 'Cliquez un disjoncteur ou un sectionneur sur le schéma pour l\'ouvrir ou le fermer. Un organe modifié est surligné en bleu.')),
  );
  const feedersBox = h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, h('h2', {}, 'Départs par niveau de tension'));
  body.append(feedersBox);
  const pending = h('span', { style: 'font-size:13px;font-weight:600' });
  const variants = h('div', { class: 'muted' });
  const bar = h('div', { class: 'save-bar' },
    h('div', { class: 'row-between' }, pending,
      h('div', { style: 'display:flex;gap:8px' },
        h('button', { class: 'btn', onclick: () => { S.edits.clear(); S.sldSrv = null; renderExplore(); } }, 'Annuler'),
        h('button', { class: 'btn primary', onclick: saveVariant }, 'Enregistrer la variante'))),
    variants);
  side.replaceChildren(head, body, bar);
  const updatePending = () => {
    const n = S.edits.size, here = [...S.edits.keys()].filter((k) => k.startsWith(s.id + '|')).length;
    const saved = S.variants.find((v) => sameEdits(v.edits, S.edits));
    const pl = n > 1 ? 's' : '', ici = here < n ? ` (dont ${here} ici)` : '';
    pending.textContent = !n ? 'Topologie du snapshot d\'origine'
      : saved ? `${n} modification${pl}${ici}, enregistrée${pl} : ${saved.label.split(' :')[0]}`
        : `${n} modification${pl} non enregistrée${pl}${ici}`;
    pending.style.color = !n ? '#737272' : saved ? '#0e6d40' : '#2964a0';
    variants.replaceChildren(...S.variants.map((v) => h('div', {}, '✓ ' + v.label)));
  };
  updatePending();

  let det;
  try {
    if (!S.detail || S.detail.i !== S.sel) {
      S.detail = Object.assign(JSON.parse(await fetchMaybeGz(`data/${S.snap}/subs/${S.sel}.json.gz`)), { i: S.sel });
      // état d'origine des organes, lu dans le schéma du snapshot
      S.detail.origByEq = {};
      if (S.detail.svg) {
        const doc = new DOMParser().parseFromString(S.detail.svg, 'image/svg+xml');
        for (const [nodeId, [eq]] of Object.entries(S.detail.sw)) { const el = doc.getElementById(nodeId); if (el) S.detail.origByEq[eq] = !el.classList.contains('sld-open'); }
      }
    }
    det = S.detail;
  } catch (err) { sldBox.replaceChildren(h('div', { class: 'muted', style: 'padding:12px' }, 'Schéma indisponible.')); return; }
  if (S.sel !== s.i || S.mode !== 'explore') return;

  // schéma unifilaire : SVG produit par PyPowsybl, organes rendus cliquables
  const shown = S.sldSrv && S.sldSrv.sub === s.id ? S.sldSrv : det;
  if (shown.svg) {
    sldBox.innerHTML = shown.svg;
    const svg = sldBox.querySelector('svg');
    svg.dataset.w = svg.width.baseVal.value || svg.viewBox.baseVal.width; svg.dataset.h = svg.height.baseVal.value || svg.viewBox.baseVal.height;
    sizeSld(sldBox);
    let nOpen = 0, nAll = 0;
    for (const [nodeId, [eq, kind]] of Object.entries(shown.sw)) {
      const el = svg.getElementById ? svg.getElementById(nodeId) : sldBox.querySelector('#' + CSS.escape(nodeId));
      if (!el) continue;
      nAll++;
      const orig = eq in det.origByEq ? det.origByEq[eq] : !el.classList.contains('sld-open');
      if (!orig) nOpen++;
      const key = editKey(s.id, 'sw', eq);
      el.classList.add('sld-switch');
      try { const bb = el.getBBox(); const pad = Math.max(0, (14 - Math.min(bb.width, bb.height)) / 2);
        el.prepend(s_('rect', { class: 'sw-hit', x: bb.x - pad, y: bb.y - pad, width: bb.width + 2 * pad, height: bb.height + 2 * pad, rx: 2 })); } catch (_) { /* rien */ }
      const paint = () => {
        const closed = S.edits.has(key) ? S.edits.get(key) : orig;
        el.classList.toggle('sld-open', !closed); el.classList.toggle('sld-closed', closed);
        el.classList.toggle('sw-mod', S.edits.has(key));
        const t = el.querySelector('title') || el.appendChild(s_('title'));
        t.textContent = `${kind === 'B' ? 'Disjoncteur' : kind === 'L' ? 'Interrupteur' : 'Sectionneur'} ${eq} : ${closed ? 'fermé' : 'ouvert'}${S.edits.has(key) ? ' (modifié)' : ''}`;
      };
      paint();
      el.addEventListener('click', () => {
        const closed = S.edits.has(key) ? S.edits.get(key) : orig;
        if (!closed === orig) S.edits.delete(key); else S.edits.set(key, !closed);
        paint(); updatePending();
      });
    }
    swInfo.textContent = `${nOpen} ouverts sur ${nAll}`;
  } else sldBox.replaceChildren(h('div', { class: 'muted', style: 'padding:12px' }, 'Pas de schéma pour ce poste.'));

  // départs
  det.vls.forEach((v) => {
    const chips = h('div', { class: 'feeders' });
    v.departs.forEach(([id, t, on]) => {
      const key = editKey(s.id, 'dep', `${v.id}/${t}/${id}`);
      const b = h('button', {});
      const paint = () => {
        const cur = S.edits.has(key) ? S.edits.get(key) : !!on;
        b.className = 'feeder' + (cur ? '' : ' off') + (S.edits.has(key) ? ' mod' : '');
        b.title = `${FEEDER[t]} ${cur ? 'connecté' : 'déconnecté'}${S.edits.has(key) ? ' (modifié)' : ''}`;
        b.setAttribute('aria-pressed', cur);
      };
      b.textContent = `${t} ${id}`;
      b.addEventListener('click', () => { const cur = S.edits.has(key) ? S.edits.get(key) : !!on; if (!cur === !!on) S.edits.delete(key); else S.edits.set(key, !cur); paint(); updatePending(); });
      paint(); chips.append(b);
    });
    feedersBox.append(h('div', { class: 'vl-box' },
      h('div', { class: 'vl-head' }, h('span', { class: 'code' }, `${v.id} · ${v.kv} kV`), h('span', { class: 'muted' }, `${v.jdb} jeux de barres · ${v.noeuds} nœuds · ${v.ouverts}/${v.organes} organes ouverts`)),
      chips));
  });
  feedersBox.append(h('div', { class: 'muted' }, 'Cliquez un départ pour le connecter ou le déconnecter. G groupe, C charge, L ligne, T transformateur, S compensation, X interconnexion.'));
}
function sizeSld(box) {
  const svg = box.querySelector('svg'); if (!svg) return;
  const w = +svg.dataset.w, hh = +svg.dataset.h, base = Math.min(1, (box.clientWidth - 2) / w);
  svg.style.width = (w * base * S.sldZoom) + 'px'; svg.style.height = (hh * base * S.sldZoom) + 'px';
}
function sameEdits(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
function saveVariant() {
  const n = S.edits.size; if (!n || S.variants.some((v) => sameEdits(v.edits, S.edits))) return;
  const subs = new Set([...S.edits.keys()].map((k) => k.split('|')[0]));
  S.variants.push({ label: `Variante ${S.variants.length + 1} : ${n} modification${n > 1 ? 's' : ''} (${[...subs].join(', ')}), ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, edits: new Map(S.edits) });
  renderExplore();
}

/* ------------------------------------------------------------------ simulation : commun */
function simuShell(content) {
  const side = $('side');
  const tabs = h('div', { class: 'tabs', role: 'tablist' },
    h('button', { role: 'tab', 'aria-selected': S.sub === 'vary', onclick: () => { if (S.sub !== 'vary') { S.sub = 'vary'; refresh(); } } }, 'Faire varier des groupes'),
    h('button', { role: 'tab', 'aria-selected': S.sub === 'line', onclick: () => { if (S.sub !== 'line') { S.sub = 'line'; S.addCardSub = null; renderAddCard(); fitFrance(); refresh(); } } }, 'Groupes influents sur une ligne'));
  const nCur = S.edits.size;
  const topo = h('select', { id: 'topo', onchange: (e) => { S.topoSel = e.target.value; refresh(); } },
    h('option', { value: 'current' }, nCur ? `Topologie en cours (${nCur} modification${nCur > 1 ? 's' : ''})` : 'Topologie en cours (identique au snapshot)'),
    h('option', { value: 'orig' }, 'Snapshot d\'origine'),
    ...S.variants.map((v, i) => h('option', { value: String(i) }, v.label)));
  topo.value = S.topoSel;
  const band = h('div', { class: 'info-band' }, h('label', { for: 'topo', style: 'font-weight:700' }, 'Topologie'), topo,
    h('span', {}, API ? 'Topologie modifiée : les PTDF sont recalculées par le serveur (organes et départs). Topologie d\'origine : PTDF précalculées.'
      : 'Les groupes connectés ou déconnectés dans l\'exploration sont pris en compte. Les PTDF restent celles du snapshot : sans serveur de recalcul, les manœuvres d\'organes ne les modifient pas.'));
  side.replaceChildren(tabs, band, content);
}
const genName = (g) => { const d = S.data, s = d.subs[g.sub]; return `${s.nom} · ${SRC[g.src] || g.src} · ${g.pmax} MW`; };

function genSearchPanel(list, extra) {
  const input = h('input', { type: 'search', placeholder: 'Code du groupe ou nom du poste, ex. CRUAS', autocomplete: 'off' });
  const hits = h('div', { style: 'display:flex;flex-direction:column;gap:4px' });
  input.addEventListener('input', () => {
    const t = input.value.trim().toLowerCase(); hits.replaceChildren();
    if (t.length < 2) return;
    const have = new Set(S[list].map((x) => x.g));
    const E = topoEdits();
    S.data.gens.filter((g) => g.row >= 0 && !have.has(g.i) && (g.id.toLowerCase().includes(t) || S.data.subs[g.sub].nom.toLowerCase().includes(t)))
      .sort((a, b) => genOn(b, E) - genOn(a, E) || b.pmax - a.pmax).slice(0, 8)
      .forEach((g) => { const on = genOn(g, E);
        hits.append(h('button', { class: 'gen-hit', onclick: () => { if (!on) reconnect(g); addGen(list, g.i); } },
          h('span', {}, g.id), h('span', { class: 'muted' }, genName(g) + (on ? '' : ' · déconnecté : sera reconnecté')))); });
  });
  setTimeout(() => input.focus(), 0);
  return h('div', { class: 'add-panel' }, h('label', { class: 'field-label' }, 'Rechercher un groupe'), input, hits, extra);
}
function addGen(list, gi) {
  if (S[list].some((x) => x.g === gi)) return;
  S[list].push(list === 'mains' ? { g: gi, mw: 100 } : { g: gi, w: S.comps.length ? 0 : 100 });
  S.adding = null; renderAddCard(); refresh();
}

function renderAddCard() {
  const card = $('addCard');
  if (S.addCardSub === null || S.mode !== 'simu' || S.sub !== 'vary') { card.hidden = true; return; }
  const d = S.data, s = d.subs[S.addCardSub], gens = d.gensBySub.get(S.addCardSub) || [];
  const mains = new Set(S.mains.map((m) => m.g)), comps = new Set(S.comps.map((c) => c.g)), E = topoEdits();
  const genRowEl = (g) => {
    const on = genOn(g, E);
    const head = h('span', { style: 'font:12px var(--mono)' }, `${g.id} · ${SRC[g.src] || g.src} · ${g.pmax} MW`, on ? '' : h('b', { style: 'color:#9d1439' }, ' · déconnecté'));
    if (g.row < 0) return h('div', { class: 'add-row' }, head, h('div', { class: 'muted' }, 'Non simulable : pas de point de raccordement connu.'));
    const act = (list) => () => { if (!on) reconnect(g); addGen(list, g.i); };
    const pre = on ? '' : 'Reconnecter et ajouter';
    return h('div', { class: 'add-row' }, head,
      h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
        h('button', { class: 'btn primary small', disabled: mains.has(g.i), onclick: act('mains') }, mains.has(g.i) ? 'Déjà principal' : on ? 'Ajouter en principal' : pre + ' en principal'),
        S.compMode === 'chosen' ? h('button', { class: 'btn small', disabled: comps.has(g.i), onclick: act('comps') }, comps.has(g.i) ? 'Déjà en compensation' : on ? 'Ajouter en compensation' : pre + ' en compensation') : null));
  };
  card.replaceChildren(
    h('div', { class: 'row-between' }, h('div', {}, h('div', { style: 'font-weight:700' }, s.nom), h('div', { class: 'muted', style: 'font-family:var(--mono)' }, `${s.id} · ${s.kv} kV`)),
      h('button', { class: 'icon-btn', 'aria-label': 'Fermer', onclick: () => { S.addCardSub = null; renderAddCard(); } }, '✕')),
    ...gens.map(genRowEl),
    ...(gens.length ? [] : [h('div', { class: 'muted' }, 'Aucun groupe de production dans ce poste.')]));
  card.hidden = false;
}

/* ------------------------------------------------------------------ simulation : faire varier */
/* ------------------------------------------------------------ curseur « étoile » des pondérations
   Un seul curseur répartit 100 % entre n groupes : segment pour 2 groupes, triangle pour 3
   (coordonnées barycentriques), polygone régulier au-delà (coordonnées de Wachspress : chaque sommet
   vaut 100 % pour son groupe, le centre donne une répartition uniforme, et la position du curseur
   reste le barycentre des sommets pondérés). */
const STAR_W = 300, STAR_H2 = 110, STAR_HN = 270;
function starGeometry(n) {
  if (n === 2) return { verts: [[50, 55], [STAR_W - 50, 55]], h: STAR_H2 };
  const cx = STAR_W / 2, cy = n === 3 ? 158 : 140, R = n === 3 ? 108 : 98;
  return { verts: Array.from({ length: n }, (_, i) => { const a = -Math.PI / 2 + 2 * Math.PI * i / n; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; }), h: STAR_HN };
}
const tri2 = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
function starWeights(verts, p) {
  const n = verts.length;
  if (n === 2) {
    const [a, b] = verts, t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)));
    return { w: [1 - t, t], p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] };
  }
  // ramener le point dans le polygone (projection sur le bord le plus proche)
  const orient = Math.sign(tri2(verts[0], verts[1], verts[2]));
  const inside = verts.every((v, i) => orient * tri2(v, verts[(i + 1) % n], p) >= 0);
  if (!inside) {
    let best = null, bd = Infinity;
    verts.forEach((a, i) => { const b = verts[(i + 1) % n], L2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L2));
      const q = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], dd = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (dd < bd) { bd = dd; best = q; } });
    p = best;
  }
  // sur un bord : interpolation entre ses deux sommets
  for (let i = 0; i < n; i++) {
    const a = verts[i], b = verts[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (Math.abs(tri2(a, b, p)) * 2 / L < 1e-6) {
      const t = Math.max(0, Math.min(1, Math.hypot(p[0] - a[0], p[1] - a[1]) / L)), w = new Array(n).fill(0);
      w[i] = 1 - t; w[(i + 1) % n] += t; return { w, p };
    }
  }
  const w = verts.map((v, i) => { const a = verts[(i + n - 1) % n], b = verts[(i + 1) % n];
    return orient * tri2(a, v, b) / (orient * tri2(p, a, v) * orient * tri2(p, v, b)); });
  const s = w.reduce((x, y) => x + y, 0);
  return { w: w.map((x) => x / s), p };
}
// pourcentages entiers qui totalisent exactement 100 (plus forts restes)
function roundPct(w) {
  const raw = w.map((x) => x * 100), fl = raw.map(Math.floor);
  let rest = 100 - fl.reduce((a, b) => a + b, 0);
  raw.map((x, i) => [x - fl[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (rest > 0) { fl[i] += 1; rest -= 1; } });
  return fl;
}
function starWidget(names, pct, onset, label) {
  const n = names.length, { verts, h: H } = starGeometry(n);
  const svg = s_('svg', { viewBox: `0 0 ${STAR_W} ${H}`, class: 'star', role: 'slider', tabindex: 0, 'aria-label': label });
  const sum = pct.reduce((a, b) => a + Math.max(0, +b || 0), 0) || 1;
  let pos = verts.reduce((acc, v, i) => [acc[0] + v[0] * Math.max(0, +pct[i] || 0) / sum, acc[1] + v[1] * Math.max(0, +pct[i] || 0) / sum], [0, 0]);
  let cur = pct.map((x) => Math.round(+x || 0));
  svg.append(n === 2 ? s_('line', { x1: verts[0][0], y1: verts[0][1], x2: verts[1][0], y2: verts[1][1], class: 'star-edge' })
    : s_('polygon', { points: verts.map((v) => v.join(',')).join(' '), class: 'star-edge' }));
  const cx = verts.reduce((a, v) => a + v[0], 0) / n, cy = verts.reduce((a, v) => a + v[1], 0) / n;
  const spokes = verts.map((v) => { const l = s_('line', { x1: v[0], y1: v[1], x2: pos[0], y2: pos[1], class: 'star-spoke' }); svg.append(l); return l; });
  if (n > 2) verts.forEach((v) => svg.append(s_('line', { x1: cx, y1: cy, x2: v[0], y2: v[1], class: 'star-axis' })));
  const labels = verts.map((v, i) => {
    svg.append(s_('circle', { cx: v[0], cy: v[1], r: 4, class: 'star-vertex' }));
    const dx = v[0] - cx, dy = v[1] - cy, L = Math.hypot(dx, dy) || 1;
    const lx = n === 2 ? v[0] : v[0] + 14 * dx / L, ly = n === 2 ? v[1] + 24 : v[1] + 14 * dy / L + (dy > 1 ? 10 : dy < -1 ? -14 : 0);
    const anchor = n === 2 ? 'middle' : dx > 8 ? 'start' : dx < -8 ? 'end' : 'middle';
    const t = s_('text', { x: lx, y: ly, 'text-anchor': anchor, class: 'star-label' });
    const tn = s_('tspan', { x: lx, class: 'star-name' }); tn.textContent = names[i];
    const tp = s_('tspan', { x: lx, dy: 15, class: 'star-pct' });
    t.append(tn, tp); svg.append(t);
    return tp;
  });
  const knob = s_('circle', { r: 9, class: 'star-knob' }); svg.append(knob);
  const paint = () => {
    knob.setAttribute('cx', pos[0]); knob.setAttribute('cy', pos[1]);
    spokes.forEach((l, i) => { l.setAttribute('x2', pos[0]); l.setAttribute('y2', pos[1]); l.setAttribute('stroke-opacity', 0.15 + 0.85 * cur[i] / 100); });
    labels.forEach((t, i) => { t.textContent = cur[i] + ' %'; });
    svg.setAttribute('aria-valuetext', names.map((x, i) => `${x} ${cur[i]} %`).join(', '));
  };
  const toLocal = (e) => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * STAR_W, (e.clientY - r.top) / r.height * H]; };
  const moveTo = (p) => {
    const snap = verts.findIndex((v) => Math.hypot(v[0] - p[0], v[1] - p[1]) < 10);
    if (snap >= 0) { pos = verts[snap].slice(); cur = verts.map((_, i) => (i === snap ? 100 : 0)); }
    else { const r = starWeights(verts, p); pos = r.p; cur = roundPct(r.w); }
    paint();
  };
  let drag = false;
  svg.addEventListener('pointerdown', (e) => { drag = true; svg.setPointerCapture(e.pointerId); moveTo(toLocal(e)); e.preventDefault(); });
  svg.addEventListener('pointermove', (e) => { if (drag) moveTo(toLocal(e)); });
  const end = () => { if (drag) { drag = false; onset(cur.slice()); } };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  // clavier : flèches pour déplacer le curseur, Entrée ou relâchement pour appliquer
  svg.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[e.key];
    if (k) { moveTo([pos[0] + k[0], pos[1] + k[1]]); e.preventDefault(); }
  });
  svg.addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow')) onset(cur.slice()); });
  paint();
  return svg;
}

async function renderVary() {
  const d = S.data, topoP = topoSum(), E = topoEdits();
  // saisie « total + répartition » : la variation de chaque groupe principal découle du total et des parts
  const split = S.mainMode === 'split' && S.mains.length >= 2;
  if (split) {
    if (S.mains.some((m) => m.share === undefined)) roundPct(S.mains.map(() => 1 / S.mains.length)).forEach((x, i) => { S.mains[i].share = x; });
    S.mains.forEach((m) => { m.mw = Math.round((S.mainTotal || 0) * m.share / 100); });
  }
  const starView = S.weightView !== 'sliders';
  const okMain = S.mains.filter((m) => genAvail(d.gens[m.g], E)), okComp = S.comps.filter((c) => genAvail(d.gens[c.g], E));
  const total = okMain.reduce((a, m) => a + (+m.mw || 0), 0);
  const chosen = S.compMode === 'chosen';
  const wsum = okComp.reduce((a, c) => a + Math.max(0, +c.w || 0), 0);
  const weightsOk = !chosen || (okComp.length > 0 && Math.abs(wsum - 100) < 0.01);
  const { N } = await topoP;
  const others = N - okMain.length;
  const offNote = (g) => genAvail(g, E) ? null : h('div', { class: 'msg err' }, 'Déconnecté dans cette topologie : ignoré. ',
    h('button', { class: 'btn small', onclick: () => { reconnect(g); refresh(); } }, 'Reconnecter'));
  // pictos : un par poste et par rôle
  const marks = new Map();
  const addMark = (g, mw, kind) => { const key = g.sub + kind; const m = marks.get(key) || { sub: g.sub, kind, mw: 0 }; m.mw += mw; marks.set(key, m); };
  okMain.forEach((m) => addMark(d.gens[m.g], +m.mw || 0, 'main'));
  if (chosen) okComp.forEach((c) => addMark(d.gens[c.g], -total * (+c.w || 0) / 100, 'comp'));
  S.marks = [...marks.values()];
  S.marks.forEach((m) => { if (m.kind === 'comp') m.shift = marks.has(m.sub + 'main'); });

  const sliderRow = (value, min, max, step, unit, onset, label) => {
    const r = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
    const n = h('input', { type: 'number', step, value, 'aria-label': label + ' (' + unit + ')' });
    r.addEventListener('input', () => { n.value = r.value; });
    r.addEventListener('change', () => onset(+r.value));
    n.addEventListener('change', () => onset(+n.value));
    return h('div', { class: 'slider-row' }, r, n, h('span', { class: 'muted' }, unit));
  };
  const toggle = (cur, opts, onpick, label) => h('div', { class: 'mini-seg', role: 'group', 'aria-label': label },
    ...opts.map(([val, txt]) => h('button', { class: 'chip-toggle', 'aria-pressed': cur === val, onclick: () => { if (cur !== val) onpick(val); } }, txt)));
  const viewToggle = () => toggle(starView ? 'star' : 'sliders', [['star', 'Étoile'], ['sliders', 'Curseurs']],
    (v) => { S.weightView = v; renderVary(); }, 'Affichage des pondérations');
  const removeBtn = (list, i, g) => h('button', { class: 'icon-btn', 'aria-label': 'Retirer ' + g.id, onclick: () => { list.splice(i, 1); if (list === S.mains) S.mains.forEach((m) => { delete m.share; }); refresh(); } }, '✕');
  const pmaxSum = S.mains.reduce((a, m) => a + d.gens[m.g].pmax, 0);
  const mainItems = split
    ? [h('div', { class: 'gen-box' }, h('div', { style: 'font-weight:700' }, 'Variation totale'),
        sliderRow(S.mainTotal || 0, -pmaxSum, pmaxSum, 10, 'MW', (v) => { S.mainTotal = v; refresh(); }, 'Variation totale des groupes principaux')),
      h('div', { class: 'row-between' }, h('span', { class: 'field-label' }, 'Répartition (100 %)'), viewToggle()),
      starView ? starWidget(S.mains.map((m) => d.gens[m.g].id), S.mains.map((m) => m.share),
        (w) => { w.forEach((x, i) => { S.mains[i].share = x; }); refresh(); }, 'Répartition de la variation entre les groupes principaux') : null,
      ...S.mains.map((m, i) => { const g = d.gens[m.g], over = Math.abs(m.mw) > g.pmax;
        return h('div', { class: 'gen-box' },
          h('div', { class: 'row-between' }, h('span', { class: 'id' }, g.id),
            h('span', { style: 'display:flex;align-items:center;gap:4px;font-weight:700' }, `${m.share} % · ${fmt(m.mw)} MW`, removeBtn(S.mains, i, g))),
          h('div', { class: 'muted' }, genName(g)),
          over ? h('div', { class: 'msg err' }, `Dépasse la Pmax du groupe (${g.pmax} MW).`) : null,
          offNote(g),
          starView ? null : sliderRow(m.share, 0, 100, 5, '%', (v) => { m.share = Math.max(0, Math.min(100, v)); refresh(); }, 'Part de ' + g.id)); }),
      (() => { const ss = S.mains.reduce((a, m) => a + m.share, 0);
        return ss === 100 ? null : h('div', { class: 'msg err', role: 'alert' }, `Les parts totalisent ${ss} % au lieu de 100 % : la variation totale réelle est de ${fmt(S.mains.reduce((a, m) => a + m.mw, 0))} MW.`); })()]
    : S.mains.map((m, i) => { const g = d.gens[m.g];
      return h('div', { class: 'gen-box' },
        h('div', { class: 'row-between' }, h('span', { class: 'id' }, g.id),
          h('span', { class: 'muted', style: 'display:flex;align-items:center;gap:4px' }, genName(g), removeBtn(S.mains, i, g))),
        offNote(g),
        sliderRow(m.mw, -g.pmax, g.pmax, 10, 'MW', (v) => { m.mw = v; refresh(); }, 'Variation de ' + g.id)); });
  const mainsBox = h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', { class: 'row-between' }, h('h2', {}, 'Groupes principaux'),
      h('button', { class: 'btn primary', onclick: () => { S.adding = S.adding === 'mains' ? null : 'mains'; renderVary(); } }, '+ Ajouter')),
    S.adding === 'mains' ? genSearchPanel('mains', h('div', { class: 'muted' }, 'Vous pouvez aussi cliquer un poste sur la carte.')) : null,
    S.mains.length >= 2 ? h('div', { class: 'row-between' }, h('span', { class: 'field-label' }, 'Saisie'),
      toggle(split ? 'split' : 'each', [['each', 'MW par groupe'], ['split', 'Total + répartition']], (v) => {
        if (v === 'split') {
          const tot = S.mains.reduce((a, m) => a + (+m.mw || 0), 0), abs = S.mains.reduce((a, m) => a + Math.abs(+m.mw || 0), 0);
          S.mainTotal = tot;
          roundPct(S.mains.map((m) => (abs ? Math.abs(+m.mw || 0) / abs : 1 / S.mains.length))).forEach((x, i) => { S.mains[i].share = x; });
        }
        S.mainMode = v; refresh();
      }, 'Mode de saisie des groupes principaux')) : null,
    ...mainItems,
    S.mains.length ? null : h('div', { class: 'muted' }, 'Ajoutez un groupe avec le bouton ou en cliquant un poste sur la carte.'),
    h('div', { style: 'font-weight:700' }, `Variation totale : ${fmt(total)} MW`));

  const radio = (val, label) => h('label', { class: 'radio' },
    h('input', { type: 'radio', name: 'cmode', checked: S.compMode === val, onchange: () => { S.compMode = val; renderAddCard(); refresh(); } }), label);
  const compBox = h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, h('h2', {}, 'Compensation'),
    radio('uniform', h('span', {}, h('b', {}, 'Uniforme'), ` sur tous les autres groupes de production (${others.toLocaleString('fr-FR')} groupes, ${fmt(-total / Math.max(1, others), 2)} MW chacun)`)),
    radio('chosen', h('span', {}, h('b', {}, 'Groupes choisis'), ', avec une pondération')));
  if (chosen) {
    compBox.append(
      h('div', { style: 'display:flex;justify-content:flex-end' },
        h('button', { class: 'btn primary', onclick: () => { S.adding = S.adding === 'comps' ? null : 'comps'; renderVary(); } }, '+ Ajouter')),
      S.adding === 'comps' ? genSearchPanel('comps') : '',
      ...S.comps.map((c, i) => { const g = d.gens[c.g];
        return h('div', { class: 'gen-box' },
          h('div', { class: 'row-between' }, h('span', { class: 'id' }, g.id),
            h('span', { style: 'display:flex;align-items:center;gap:4px;font-weight:700' }, `${fmt(-total * (+c.w || 0) / 100)} MW`,
              removeBtn(S.comps, i, g))),
          h('div', { class: 'muted' }, genName(g)),
          offNote(g),
          sliderRow(c.w, 0, 100, 5, '%', (v) => { c.w = Math.max(0, Math.min(100, v)); refresh(); }, 'Pondération de ' + g.id)); }),
      h('div', { class: 'msg ' + (weightsOk ? 'ok' : 'err'), role: weightsOk ? null : 'alert' },
        !okComp.length ? 'Erreur : ajoutez au moins un groupe de compensation connecté.'
          : weightsOk ? `Pondérations : 100 %, compensation totale ${fmt(-total)} MW.` : `Erreur : les pondérations totalisent ${wsum.toLocaleString('fr-FR')} % au lieu de 100 %.`));
  }
  const resBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' }, h('h2', {}, 'Lignes les plus impactées'));
  simuShell(h('div', { class: 'side-body' }, mainsBox, compBox, resBox));

  if (!weightsOk || !okMain.length) {
    resBox.append(h('div', { class: 'note' }, !okMain.length ? 'Aucun groupe principal connecté.' : 'Le calcul reprendra quand les pondérations feront 100 %.'));
    renderLegend(); styleLines(); styleSubs(); return;
  }
  resBox.append(h('div', { class: 'muted' }, 'Calcul…'));
  const sc = d.scale, nL = d.nL, dp = new Float64Array(nL);
  let mainRows, compRows, sum, nAll = N, srvNote = null;
  if (useServer()) {
    try {
      const ids = [...okMain, ...(chosen ? okComp : [])].map((x) => d.gens[x.g].id);
      const [res, map] = await Promise.all([api('rows', { edits: editList(), gens: ids }), serverLineMap()]);
      const flat = b64i16(res.rows), L = res.lines, byGen = new Map();
      res.gens.forEach((id, k) => { const row = new Int16Array(nL); for (let j = 0; j < L; j++) if (map[j] >= 0) row[map[j]] = flat[k * L + j]; byGen.set(id, row); });
      const zero = new Int16Array(nL), lost = ids.filter((id) => !byGen.has(id));
      mainRows = okMain.map((m) => byGen.get(d.gens[m.g].id) || zero);
      compRows = chosen ? okComp.map((c) => byGen.get(d.gens[c.g].id) || zero) : [];
      sum = new Float64Array(nL); res.mean.forEach((v, j) => { if (map[j] >= 0) sum[map[j]] = v * res.n_conn; });
      nAll = res.n_conn;
      srvNote = h('div', { class: 'msg ok' }, `PTDF recalculées par le serveur sur la topologie modifiée (${res.n_conn.toLocaleString('fr-FR')} groupes connectés).`,
        lost.length ? ` Non connectés après les manœuvres, donc sans effet : ${lost.join(', ')}.` : '',
        res.failed.length ? ` Modifications non appliquées : ${res.failed.join(', ')}.` : '');
    } catch (err) {
      srvNote = h('div', { class: 'msg err' }, `Recalcul serveur indisponible (${err.message}) : PTDF du snapshot d'origine.`);
    }
  }
  if (!mainRows) {
    sum = (await topoP).sum;
    mainRows = await Promise.all(okMain.map((m) => genRow(d.gens[m.g].row)));
    compRows = chosen ? await Promise.all(okComp.map((c) => genRow(d.gens[c.g].row))) : [];
  }
  const othersN = Math.max(1, nAll - okMain.length);
  for (let j = 0; j < nL; j++) {
    let s = 0, sm = 0;
    for (let k = 0; k < mainRows.length; k++) { const p = mainRows[k][j] / sc; s += (+okMain[k].mw || 0) * p; sm += p; }
    let comp = 0;
    if (chosen) for (let k = 0; k < compRows.length; k++) comp += (+okComp[k].w / 100) * compRows[k][j] / sc;
    else comp = (sum[j] - sm) / othersN;
    dp[j] = s - total * comp;
  }
  // facteur coloré : variation / limite thermique (ou / 1000 MW si limite inconnue)
  const F = new Float64Array(nL);
  d.ptdfLines.forEach((l) => { F[l.ptdf] = l.cap ? dp[l.ptdf] / l.cap : dp[l.ptdf] / 1000; });
  let mx = 0.02; for (let j = 0; j < nL; j++) if (Math.abs(F[j]) > mx) mx = Math.abs(F[j]);
  S.lineFactors = F; S.lineScale = mx; S.dp = dp;
  const top = d.ptdfLines.slice().sort((a, b) => Math.abs(dp[b.ptdf]) - Math.abs(dp[a.ptdf])).slice(0, 20);
  const tbody = h('tbody', {}, ...top.map((l) => h('tr', { onclick: () => focusLine(l.i), title: lineLabel(l) },
    h('td', { class: 'id' }, l.id), h('td', {}, l.kv), h('td', { class: 'num' }, fmt(dp[l.ptdf])),
    h('td', { class: 'num' }, chip(F[l.ptdf] / mx, l.cap ? fmt(100 * F[l.ptdf], 1) + ' %' : 'n.c.')))));
  resBox.lastChild.remove();
  if (srvNote) resBox.append(srvNote);
  resBox.append(h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Ligne'), h('th', {}, 'kV'), h('th', { class: 'num' }, 'ΔP (MW)'), h('th', { class: 'num' }, 'Δ charge'))), tbody)),
  h('div', { class: 'muted' }, 'Δ charge : variation du transit rapportée à la limite thermique permanente, sens côté 1 → côté 2. Cliquez une ligne pour la situer sur la carte.'));
  renderLegend(); styleLines(); styleSubs();
}
function focusLine(i) {
  const d = S.data, l = d.lines[i], a = d.subs[l.a], b = d.subs[l.b];
  S.highlight = i; styleLines();
  fitBox(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y), 1.2);
}

/* ------------------------------------------------------------------ simulation : ligne */
async function renderLine(fit) {
  const d = S.data;
  const input = h('input', { type: 'search', placeholder: 'Code de ligne ou nom de poste', autocomplete: 'off' });
  const hits = h('div', { style: 'display:flex;flex-direction:column;gap:4px' });
  input.addEventListener('input', () => {
    const t = input.value.trim().toLowerCase(); hits.replaceChildren();
    if (t.length < 2) return;
    d.ptdfLines.filter((x) => x.id.toLowerCase().includes(t) || d.subs[x.a].nom.toLowerCase().includes(t) || d.subs[x.b].nom.toLowerCase().includes(t))
      .sort((a, b) => b.kv - a.kv).slice(0, 8)
      .forEach((x) => hits.append(h('button', { class: 'gen-hit', onclick: () => { S.lineSel = x.i; refresh(); } }, h('span', {}, x.id), h('span', { class: 'muted' }, `${x.kv} kV · ${d.subs[x.a].nom} → ${d.subs[x.b].nom}`))));
  });
  const picker = h('div', { style: 'display:flex;flex-direction:column;gap:4px' }, h('label', { class: 'field-label' }, 'Choisir une ligne (ou cliquez-la sur la carte)'), input, hits);
  const help = h('div', { class: 'muted' }, 'Chaque groupe varie seul de +100 MW, compensé uniformément par tous les autres groupes de production connectés. Rouge : le transit augmente (sens côté 1 → côté 2) ; bleu : il diminue.');
  if (S.lineSel === null) {
    S.subFactors = null; S.lineScaleMW = 0;
    simuShell(h('div', { class: 'side-body' }, picker, h('div', { class: 'note' }, 'Aucune ligne sélectionnée. Cliquez une ligne sur la carte ou cherchez-la ci-dessus.'), help));
    renderLegend(); return;
  }
  const l = d.lines[S.lineSel];
  const res = h('div', { class: 'muted' }, 'Calcul…');
  simuShell(h('div', { class: 'side-body' }, picker,
    h('div', { style: 'display:flex;flex-direction:column;gap:4px' },
      h('div', { class: 'row-between' }, h('h2', {}, 'Ligne étudiée : ', h('span', { style: 'font-family:var(--mono)' }, l.id)),
        h('button', { class: 'btn small', onclick: () => { S.lineSel = null; fitFrance(); refresh(); } }, 'Retirer la ligne')),
      h('div', { class: 'note' }, `${l.kv} kV, ${d.subs[l.a].nom} → ${d.subs[l.b].nom}${l.cap ? `, limite thermique ${l.cap.toLocaleString('fr-FR')} MW` : ''}`)),
    res, help));
  const sc = d.scale;
  let v = null, srvNote = null;
  if (useServer()) {
    try {
      const res = await api('col', { edits: editList(), line: l.id });
      const colS = b64i16(res.col), sum = res.mean * res.n_conn, N = res.n_conn;
      v = new Map();
      res.gens.forEach((id, k) => { const g = d.genById.get(id); if (g) { const p = colS[k] / sc; v.set(g.i, p - (sum - p) / (N - 1)); } });
      srvNote = h('div', { class: 'msg ok' }, `PTDF recalculées par le serveur sur la topologie modifiée (${N.toLocaleString('fr-FR')} groupes connectés).`);
    } catch (err) {
      srvNote = h('div', { class: 'msg err' }, `Recalcul serveur indisponible (${err.message}) : PTDF du snapshot d'origine.`);
    }
  }
  if (!v) {
    const [col, { sum: sumAll, N, E }] = await Promise.all([lineCol(l.ptdf), topoSum()]);
    const sum = sumAll[l.ptdf];
    v = new Map(d.gens.filter((g) => genAvail(g, E)).map((g) => { const p = col[g.row] / sc; return [g.i, p - (sum - p) / (N - 1)]; }));
  }
  if (S.mode !== 'simu' || S.sub !== 'line' || d.lines[S.lineSel] !== l) return;
  const avail = [...v.keys()].map((i) => d.gens[i]);
  const order = avail.map((g) => g.i).sort((a, b) => Math.abs(v.get(b)) - Math.abs(v.get(a)));
  if (srvNote) res.before(srvNote);
  if (!order.length || Math.abs(v.get(order[0])) < 1e-4) {
    res.replaceWith(h('div', { class: 'msg err' }, 'Aucun groupe n\'influence cette ligne : elle est en antenne (elle n\'alimente que des consommations) ou isolée du reste du réseau.'));
    S.subFactors = new Map(); renderLegend(); styleLines(); styleSubs(); return;
  }
  const mx = Math.max(0.005, Math.abs(v.get(order[0])));
  S.lineScaleMW = mx;
  // filtres : nom (groupe ou poste) et filière ; ils s'appliquent au tableau et à la carte
  const F = S.lineFilter || (S.lineFilter = { q: '', src: '' });
  const srcs = [...new Set(avail.map((g) => g.src))].sort((a, b) => (SRC[a] || a).localeCompare(SRC[b] || b));
  const qIn = h('input', { type: 'search', value: F.q, placeholder: 'Nom du groupe ou du poste', autocomplete: 'off', 'aria-label': 'Filtrer par nom', style: 'flex:2 1 160px;min-width:0' });
  const srcSel = h('select', { 'aria-label': 'Filtrer par filière', style: 'flex:1 1 120px;height:40px;border-radius:4px;border:1px solid #737272;padding:0 8px;background:#fff' },
    h('option', { value: '' }, 'Toutes filières'), ...srcs.map((x) => h('option', { value: x }, SRC[x] || x)));
  srcSel.value = F.src;
  const tableBox = h('div', { style: 'overflow-x:auto' });
  const draw = () => {
    const q = F.q.trim().toLowerCase();
    const impact = S.genSize !== 'pmax';
    const w = (g) => v.get(g) * d.gens[g].pmax;  // MW induits sur la ligne si le groupe varie de toute sa Pmax
    const kept = (impact ? [...order].sort((a, b) => Math.abs(w(b)) - Math.abs(w(a))) : order).filter((g) => { const G = d.gens[g]; return (!F.src || G.src === F.src) && (!q || G.id.toLowerCase().includes(q) || d.subs[G.sub].nom.toLowerCase().includes(q)); });
    const SF = new Map();
    // un rond par poste, couleur = influence ; surface proportionnelle à |influence × Pmax| cumulée (par défaut)
    // ou à la Pmax cumulée des groupes retenus
    const wTop = kept.length ? Math.abs(w(kept[0])) : 0;
    kept.filter((g) => impact ? Math.abs(w(g)) >= 0.01 * wTop : Math.abs(v.get(g)) >= 0.02 * mx).slice(0, 2000).forEach((g) => {
      const G = d.gens[g], x = v.get(g) / mx, o = SF.get(G.sub) || { x: 0, p: 0, n: 0, w: 0 };
      if (Math.abs(x) > Math.abs(o.x)) o.x = x;
      o.p += G.pmax; o.w += w(g); o.n += 1; SF.set(G.sub, o);
    });
    S.subFactors = SF;
    S.genWMax = Math.max(1, ...[...SF.values()].map((o) => Math.abs(o.w)));
    const top = kept.slice(0, 20);
    tableBox.replaceChildren(...[!top.length ? h('div', { class: 'note' }, 'Aucun groupe ne correspond au filtre.') : h('table', { class: 't' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Groupe'), h('th', {}, 'Poste · filière'), h('th', { class: 'num' }, 'MW sur la ligne pour +100 MW'), h('th', { class: 'num' }, 'MW sur la ligne à Pmax'))),
      h('tbody', {}, ...top.map((g) => { const G = d.gens[g];
        return h('tr', { onclick: () => { const sb = d.subs[G.sub]; setView({ x: sb.x - 40, y: sb.y - 40, w: 80, h: 80 }); }, title: genName(G) },
          h('td', { class: 'id' }, G.id), h('td', { style: 'font-size:12px' }, `${d.subs[G.sub].nom} · ${SRC[G.src] || G.src}`), h('td', { class: 'num' }, chip(v.get(g) / mx, fmt(100 * v.get(g), 1))), h('td', { class: 'num' }, fmt(w(g)))); }))),
      kept.length > 20 && h('div', { class: 'muted', style: 'padding-top:6px' }, `20 premiers sur ${kept.length.toLocaleString('fr-FR')} groupes.`)].filter(Boolean));
    styleSubs();
  };
  const sizeBtn = (mode, label) => h('button', { class: 'chip-toggle', 'aria-pressed': (S.genSize === 'pmax') === (mode === 'pmax'),
    onclick: (e) => { S.genSize = mode; sizeBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === e.currentTarget)); draw(); renderLegend(); } }, label);
  const sizeBox = h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap' },
    h('span', { class: 'field-label' }, 'Taille des ronds :'), sizeBtn('impact', 'Influence × Pmax'), sizeBtn('pmax', 'Pmax seule'));
  qIn.addEventListener('input', () => { F.q = qIn.value; draw(); });
  srcSel.addEventListener('change', () => { F.src = srcSel.value; draw(); });
  res.replaceWith(h('div', { style: 'display:flex;flex-direction:column;gap:8px' },
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, qIn, srcSel), sizeBox, tableBox));
  draw();
  renderLegend(); styleLines(); styleSubs();
}

/* ------------------------------------------------------------------ légende */
// trois valeurs rondes de référence sous le maximum (1, 2 ou 5 × 10^n)
function niceRefs(max) {
  const nice = (x) => { const e = 10 ** Math.floor(Math.log10(x)), m = x / e; return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * e; };
  return [...new Set([nice(max / 25), nice(max / 5), nice(max)])].filter((x) => x >= 1);
}
function renderLegend() {
  const L = $('legend');
  const kvKey = h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:center' },
    ...[400, 225, 90, 63].map((kv) => h('span', {}, h('span', { style: `display:inline-block;width:20px;height:${KV_WIDTH[kv]}px;background:#3e3e3d;vertical-align:middle;margin-right:4px` }), kv + ' kV')));
  if (S.mode === 'explore') {
    L.replaceChildren(h('b', {}, 'Exploration'), h('div', {}, 'Cliquez un poste pour voir et modifier sa topologie. Molette ou boutons pour zoomer, glisser pour se déplacer.'), kvKey);
  } else if (S.sub === 'vary') {
    const ok = !!S.lineFactors;
    L.replaceChildren(...[h('b', {}, 'Δ charge des lignes'),
      ok && h('div', { class: 'ramp' }),
      ok && h('div', { class: 'ramp-labels' }, h('span', {}, fmt(-100 * S.lineScale) + ' %'), h('span', {}, '0'), h('span', {}, fmt(100 * S.lineScale) + ' %')),
      h('div', {}, ok ? 'Rouge : hausse du transit, bleu : baisse. Cliquez un poste pour y ajouter des groupes.' : 'Pas de calcul en cours.'),
      S.marks.length && h('div', { style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' },
        h('span', {}, h('span', { style: 'display:inline-block;width:12px;height:12px;border-radius:50%;background:#de2048;border:1.5px solid #15253c;vertical-align:middle;margin-right:4px' }), 'groupe principal'),
        S.compMode === 'chosen' && h('span', {}, h('span', { style: 'display:inline-block;width:10px;height:10px;transform:rotate(45deg);background:#2964a0;border:1.5px solid #15253c;vertical-align:middle;margin-right:6px' }), 'compensation')),
      kvKey].filter(Boolean));
  } else {
    const mx = S.lineScaleMW || 0;
    L.replaceChildren(...[h('b', {}, 'Influence sur la ligne étudiée'),
      mx && h('div', { class: 'ramp' }), mx && h('div', { class: 'ramp-labels' }, h('span', {}, fmt(-100 * mx) + ' MW'), h('span', {}, '0'), h('span', {}, fmt(100 * mx) + ' MW')),
      h('div', {}, mx ? 'Groupes regroupés par poste, colorés selon les MW induits sur la ligne pour +100 MW produits.' : 'Cliquez une ligne sur la carte pour voir les groupes qui l\'influencent.'),
      mx && h('div', {}, S.genSize === 'pmax' ? 'Surface des ronds : Pmax cumulée des groupes du poste.'
        : 'Surface des ronds : MW induits sur la ligne si les groupes du poste varient de toute leur Pmax (influence × Pmax).'),
      mx && h('div', { style: 'display:flex;gap:10px;align-items:center;white-space:nowrap' },
        ...(S.genSize === 'pmax' ? [100, 1000, 5000] : niceRefs(S.genWMax || 1)).map((p) => { const r = S.genSize === 'pmax' ? genRadius(p) : impactRadius(p);
          return h('span', { style: 'display:inline-flex;align-items:center;gap:4px' },
            h('span', { style: `display:inline-block;width:${2 * r}px;height:${2 * r}px;border-radius:50%;background:#e1e1e0;border:1px solid #3e3e3d` }), p.toLocaleString('fr-FR') + ' MW'); })),
      kvKey].filter(Boolean));
  }
}

init().catch((e) => { $('loading').textContent = 'Erreur de chargement : ' + e.message; console.error(e); });
