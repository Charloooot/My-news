// Page-side helpers shared by the LOCAL tab and the global MAP view.
// Pure functions only (no DOM, no globals) so they run under `node --test`.

const DAY = 864e5;

// ── Streets named in a text (shared by the Worker and the page) ─────────────
const STREET_TYPES = ['rue', 'avenue', 'av.', 'boulevard', 'bd', 'place', 'allées', 'allée', 'allee', 'chemin', 'route',
  'impasse', 'quai', 'cours', 'esplanade', 'rond-point', 'square'];
const typeAlt = STREET_TYPES.map(w => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1).replace('.', '\\.')}`).join('|');
const LINK = "(?:de la |de l['’]|des |du |de |d['’]|la |le |les |et )";
const NAME = "\\p{Lu}[\\p{L}'’-]*";
// Spaces only ([ \t]), never a line break: text read from an article must not
// glue a street to the next line.
const STREET_RE = new RegExp(`(?:\\b(\\d{1,4}(?:[ \\t]?(?:bis|ter))?),?[ \\t]+)?\\b(${typeAlt})[ \\t]+(${LINK}?${NAME}(?:[ \\t]+${LINK}?${NAME}){0,3})`, 'u');

export function extractStreet(text) {
  const m = String(text || '').match(STREET_RE);
  if (!m) return null;
  return [m[1], m[2], m[3]].filter(Boolean).join(' ').trim();
}

// ── Named places (« lycée Déodat-de-Séverac », « gare Matabiau ») ──────────
// A kind of place followed by its proper name. « collège de Balma » is left
// out: « de <Name> » is usually just the town.
const LANDMARK_TYPES = ['lycée', 'collège', 'école', 'groupe scolaire', 'université', 'campus', 'gare', 'station', 'stade', 'complexe sportif',
  'gymnase', 'piscine', 'centre commercial', 'hôpital', 'clinique', 'mairie', 'église', 'cathédrale', 'basilique', 'parc', 'jardin', 'pont',
  'aéroport', 'parking', 'médiathèque', 'théâtre', 'cinéma', 'musée', 'résidence', 'cité', 'prison', 'caserne', 'commissariat', 'usine', 'marché'];
const lmAlt = LANDMARK_TYPES.map(w => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`).join('|');
const LM_NAME = "\\p{Lu}[\\p{L}'’-]*";
const LANDMARK_RE = new RegExp(`(?<![\\p{L}])(${lmAlt})[ \\t]+((?:(?:de la |des |du )?)${LM_NAME}(?:[ \\t]+(?:de la |des |du |de |d['’])?${LM_NAME}){0,2})`, 'gu');
export function extractLandmarks(text) {
  const out = [];
  for (const m of String(text || '').matchAll(LANDMARK_RE)) {
    const found = `${m[1]} ${m[2]}`.trim();
    if (!out.includes(found)) out.push(found);
  }
  return out.slice(0, 3);
}

// Best OpenStreetMap (Nominatim) answer for a named place: within `maxKm` of
// the commune, buildings and amenities before bus stops, never a boundary.
const KM = (a, b) => { const r = Math.PI / 180, x = Math.sin((b[1] - a[1]) * r / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin((b[0] - a[0]) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
const CATEGORY_RANK = { amenity: 0, building: 0, leisure: 0, railway: 0, tourism: 0, shop: 0, historic: 0, office: 0, aeroway: 0, man_made: 0, highway: 1, public_transport: 1 };
export function pickNominatim(results, centre, maxKm = 8) {
  const ok = (results || [])
    .filter(r => r.category in CATEGORY_RANK)
    .map(r => ({ r, ll: [Number(r.lon), Number(r.lat)] }))
    .filter(x => KM(x.ll, centre) <= maxKm)
    .sort((a, b) => (CATEGORY_RANK[a.r.category] - CATEGORY_RANK[b.r.category]) || (KM(a.ll, centre) - KM(b.ll, centre)));
  if (!ok.length) return null;
  const { r, ll } = ok[0];
  return { level: 'landmark', label: r.name || String(r.display_name || '').split(',')[0], ll };
}

// Best Base Adresse Nationale answer, kept only if it is a confident street or
// address (a municipality-level hit would look precise without being so).
export function pickBanResult(json) {
  const f = json?.features?.[0];
  const p = f?.properties;
  if (!p || !(p.score >= 0.6) || (p.type !== 'street' && p.type !== 'housenumber')) return null;
  return { level: p.type === 'housenumber' ? 'address' : 'street', label: p.label, ll: f.geometry.coordinates };
}


// ── Holographic map style (MapLibre, OpenFreeMap vector tiles) ──────────────
// Dark ink ground, cyan neon roads dimmed when zoomed out, blue-night water,
// translucent cyan building volumes with a glowing footprint from zoom 13.
// `world: true` (the global MAP view) adds country borders and place names;
// `glyphs: true` only lets the page add its own text layers (LOCAL's commune names).
export function holoMapStyle({ buildings = true, world = false, glyphs = false } = {}) {
  const layers = [
    { id: 'bg', type: 'background', paint: { 'background-color': '#02060e' } },
    { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#031512', 'fill-opacity': 0.8 } },
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#041a30' } },
    { id: 'water-edge', type: 'line', source: 'omt', 'source-layer': 'water', paint: { 'line-color': '#00f0ff', 'line-opacity': 0.18, 'line-width': 1 } },
    { id: 'roads-glow', type: 'line', source: 'omt', 'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]],
      paint: { 'line-color': '#00f0ff', 'line-opacity': 0.16, 'line-blur': 3, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 16, 10] } },
    { id: 'roads', type: 'line', source: 'omt', 'source-layer': 'transportation',
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'street']]],
      paint: { 'line-color': '#00f0ff',
        'line-opacity': ['interpolate', ['linear'], ['zoom'],
          11, ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], 0.25, ['secondary', 'tertiary'], 0.17, 0.09],
          14, ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], 0.55, ['secondary', 'tertiary'], 0.38, 0.2]],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.3, 16, 1.6] } },
  ];
  if (buildings) layers.push(
    { id: 'bld-foot', type: 'line', source: 'omt', 'source-layer': 'building', minzoom: 13,
      paint: { 'line-color': '#00f0ff', 'line-opacity': 0.6, 'line-width': 0.8 } },
    { id: 'bld', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13,
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 0, '#0a3a58', 10, '#0f5f80', 25, '#1595b5', 50, '#2fe2ff'],
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 13.6, ['coalesce', ['get', 'render_height'], 6]],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.78,
        'fill-extrusion-vertical-gradient': true } },
  );
  const style = {
    version: 8,
    light: { anchor: 'viewport', color: '#9ff3ff', intensity: 0.35, position: [1.3, 200, 35] },
    sources: { omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
    layers,
  };
  if (world || glyphs) style.glyphs = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
  if (world) {
    const label = (id, filter, minzoom, maxzoom, size, color, spacing) => ({
      id, type: 'symbol', source: 'omt', 'source-layer': 'place', filter, minzoom, maxzoom,
      layout: { 'text-field': ['coalesce', ['get', 'name:fr'], ['get', 'name:latin'], ['get', 'name']], 'text-font': ['Noto Sans Regular'],
        'text-size': size, 'text-letter-spacing': spacing, 'text-transform': 'uppercase', 'text-max-width': 8 },
      paint: { 'text-color': color, 'text-halo-color': 'rgba(2,6,14,0.9)', 'text-halo-width': 1.2 },
    });
    layers.push(
      { id: 'boundary', type: 'line', source: 'omt', 'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': '#00f0ff', 'line-opacity': 0.45, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 6, 1.2] } },
      label('place-country', ['==', ['get', 'class'], 'country'], 1, 7, ['interpolate', ['linear'], ['zoom'], 2, 9, 6, 13], 'rgba(207,234,255,0.75)', 0.18),
      label('place-city', ['in', ['get', 'class'], ['literal', ['city', 'town']]], 4, 24, ['interpolate', ['linear'], ['zoom'], 4, 9, 12, 13], 'rgba(0,240,255,0.8)', 0.08),
    );
  }
  return style;
}

// ── Periods ─────────────────────────────────────────────────────────────────
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const monthStart = (m) => Date.parse(`${m}-01T00:00:00Z`);
const addMonths = (m, n) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const tomorrow = (nowMs) => Date.parse(ymd(nowMs) + 'T00:00:00Z') + DAY;

// view = { mode: 'recent' } | { mode: 'month', month: 'YYYY-MM' }
export function periodOf(view, nowMs) {
  if (view.mode === 'month') {
    const from = monthStart(view.month), to = monthStart(addMonths(view.month, 1));
    return { from, to, prevFrom: monthStart(addMonths(view.month, -1)), prevTo: from };
  }
  const to = tomorrow(nowMs), from = to - 30 * DAY;
  return { from, to, prevFrom: from - 30 * DAY, prevTo: from };
}
const at = (a) => Date.parse(a.date + 'T00:00:00Z');
export const inPeriod = (articles, p) => articles.filter(a => at(a) >= p.from && at(a) < p.to);
const inPrev = (articles, p) => articles.filter(a => at(a) >= p.prevFrom && at(a) < p.prevTo);

// ▲/▼ only when the change is at least 20 % and at least 2 articles.
export function trend(cur, prev) {
  const d = cur - prev;
  if (Math.abs(d) < 2 || (prev > 0 && Math.abs(d) / prev < 0.2)) return '=';
  return d > 0 ? '▲' : '▼';
}

export function communeStats(articles, communes, period) {
  const cur = inPeriod(articles, period), prev = inPrev(articles, period);
  const count = (list, code, kind) => list.filter(a => a.commune === code && a.kind === kind).length;
  return communes.map(c => {
    const inc = count(cur, c.code, 'inc'), pro = count(cur, c.code, 'pro');
    return { code: c.code, nom: c.nom, inc, pro,
      incTrend: trend(inc, count(prev, c.code, 'inc')), proTrend: trend(pro, count(prev, c.code, 'pro')) };
  }).sort((a, b) => (b.inc + b.pro) - (a.inc + a.pro));
}

// ── Timeline ────────────────────────────────────────────────────────────────
const MONTHS_FR = ['JAN', 'FÉV', 'MAR', 'AVR', 'MAI', 'JUIN', 'JUIL', 'AOÛT', 'SEPT', 'OCT', 'NOV', 'DÉC'];
export function timelineBuckets(articles, view, nowMs) {
  const tally = (key, match) => {
    const list = articles.filter(match);
    return { key, inc: list.filter(a => a.kind === 'inc').length, pro: list.filter(a => a.kind === 'pro').length };
  };
  if (view.mode === 'month') {
    const last = ymd(nowMs).slice(0, 7);
    return Array.from({ length: 12 }, (_, i) => {
      const m = addMonths(last, i - 11);
      return { ...tally(m, a => String(a.date).startsWith(m)), label: MONTHS_FR[+m.slice(5) - 1] };
    });
  }
  const end = tomorrow(nowMs);
  return Array.from({ length: 30 }, (_, i) => {
    const d = ymd(end - (30 - i) * DAY);
    return { ...tally(d, a => a.date === d), label: String(+d.slice(8)) };
  });
}

// Newest three months first (they cover the 30 days and the 30 before),
// then the nine older ones; months already complete are skipped.
export function monthsToFetch(months, nowMs) {
  const cur = ymd(nowMs).slice(0, 7);
  return Array.from({ length: 12 }, (_, i) => addMonths(cur, -i)).filter(m => months?.[m] !== 'done');
}

// ── Trackpad gestures on the 3D map ─────────────────────────────────────────
// Browsers report a trackpad pinch as ctrl+wheel (→ zoom). A two-finger swipe
// comes as small pixel deltas, often sideways (→ orbit: turn and tilt). A
// mouse wheel sends line deltas or big notches (→ zoom). Once a swipe is
// identified, the rest of the same gesture (`latched`) keeps orbiting.
export function wheelIntent(e, latched) {
  if (e.ctrlKey) return 'zoom';
  if (e.deltaMode !== 0) return 'zoom';
  if (latched) return 'orbit';
  if (e.deltaX !== 0) return 'orbit';
  return Math.abs(e.deltaY) < 50 ? 'orbit' : 'zoom';
}

// ── Map labels ──────────────────────────────────────────────────────────────
// A new business is named on its pin (the category is in the colour); other
// events keep their category.
const LABEL_MAX = 22;
export function pinLabel(a) {
  const text = a.sub === 'CRÉATION' && a.name ? a.name : (a.sub || '');
  return text.length > LABEL_MAX ? text.slice(0, LABEL_MAX - 1).trimEnd() + '…' : text;
}
// boxes = [{ x, y, w, h, prio }] (screen px, lower prio = more important)
// → Set of the indices to show: greedy, most important first, no overlap.
export function declutter(boxes, pad = 2) {
  const order = boxes.map((b, i) => i).sort((i, j) => boxes[i].prio - boxes[j].prio || i - j);
  const kept = [], show = new Set();
  for (const i of order) {
    const b = boxes[i];
    if (kept.some(k => b.x < k.x + k.w + pad && k.x < b.x + b.w + pad && b.y < k.y + k.h + pad && k.y < b.y + b.h + pad)) continue;
    kept.push(b); show.add(i);
  }
  return show;
}

// A click on the map's commune outlines → the commune to focus, or null when
// it is the one already focused or not part of the territory.
export function communeToFocus(features, territory, current) {
  const code = features?.[0]?.properties?.code;
  return code && code !== current && territory.includes(code) ? code : null;
}

// Only the focused commune shows its exact places (pins, plus one halo per
// imprecise place); every other commune is a single point at its centre with
// its counts. → { pins: [article], halos: [{ ll, list }] }
export function markerPlan(articles, communes, sel, precise) {
  const centre = new Map(communes.map(c => [c.code, c.centre]));
  const pins = [], halos = new Map();
  for (const a of articles) {
    if (!a.place?.ll) continue;
    const mine = a.commune === sel;
    if (mine && precise.has(a.place.level)) { pins.push(a); continue; }
    const ll = mine ? a.place.ll : (centre.get(a.commune) || a.place.ll);
    const k = mine ? 'p:' + ll.join(',') : 'c:' + a.commune;
    if (!halos.has(k)) halos.set(k, { ll, list: [] });
    halos.get(k).list.push(a);
  }
  return { pins, halos: [...halos.values()] };
}

// The names of the communes one can click, as points at their centres.
// rank orders the labels when they collide: the focused commune, then the most populous.
export function communeNames(communes, sel) {
  const order = [...communes].sort((a, b) => (b.code === sel) - (a.code === sel) || (b.population || 0) - (a.population || 0));
  return { type: 'FeatureCollection', features: order.filter(c => c.centre).map((c, rank) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: c.centre },
    properties: { code: c.code, nom: c.nom, sel: c.code === sel, rank },
  })) };
}
