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
// `world: true` (the global MAP view) adds country borders and place names.
export function holoMapStyle({ buildings = true, world = false } = {}) {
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
  if (world) {
    style.glyphs = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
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
