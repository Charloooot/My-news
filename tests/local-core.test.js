import test from 'node:test';
import assert from 'node:assert/strict';
import { holoMapStyle, periodOf, inPeriod, trend, communeStats, timelineBuckets, monthsToFetch } from '../local-core.js';

const now = Date.UTC(2026, 11, 18);

test('style has the prototype layers', () => {
  assert.deepEqual(holoMapStyle().layers.map(l => l.id), ['bg', 'park', 'water', 'water-edge', 'roads-glow', 'roads', 'bld-foot', 'bld']);
  assert.ok(!holoMapStyle({ buildings: false }).layers.some(l => l.id.startsWith('bld')));
  assert.equal(holoMapStyle().sources.omt.url, 'https://tiles.openfreemap.org/planet');
});

test('recent period is 30 days, previous is the 30 before', () => {
  const p = periodOf({ mode: 'recent' }, now);
  assert.equal(p.to - p.from, 30 * 864e5);
  assert.equal(p.prevTo, p.from);
  assert.equal(p.prevTo - p.prevFrom, 30 * 864e5);
  assert.equal(inPeriod([{ date: '2026-12-10' }, { date: '2026-10-01' }], p).length, 1);
});

test('month period covers the month, previous is the month before', () => {
  const p = periodOf({ mode: 'month', month: '2026-03' }, now);
  assert.equal(new Date(p.from).toISOString().slice(0, 10), '2026-03-01');
  assert.equal(new Date(p.to).toISOString().slice(0, 10), '2026-04-01');
  assert.equal(new Date(p.prevFrom).toISOString().slice(0, 10), '2026-02-01');
});

test('trend thresholds', () => {
  assert.equal(trend(10, 8), '▲');
  assert.equal(trend(3, 2), '=');
  assert.equal(trend(1, 4), '▼');
  assert.equal(trend(5, 5), '=');
  assert.equal(trend(2, 0), '▲');
});

test('commune stats count the period and rank by activity', () => {
  const communes = [{ code: 'A', nom: 'Alpha' }, { code: 'B', nom: 'Beta' }];
  const arts = [
    { commune: 'B', kind: 'inc', date: '2026-12-10' }, { commune: 'B', kind: 'pro', date: '2026-12-11' },
    { commune: 'A', kind: 'inc', date: '2026-12-12' }, { commune: 'A', kind: 'inc', date: '2026-11-01' },
  ];
  const s = communeStats(arts, communes, periodOf({ mode: 'recent' }, now));
  assert.equal(s[0].code, 'B');
  assert.deepEqual([s[0].inc, s[0].pro], [1, 1]);
  assert.deepEqual([s[1].inc, s[1].incTrend], [1, '=']);
});

test('months to fetch: newest three first, done ones skipped', () => {
  assert.deepEqual(monthsToFetch({ '2026-11': 'done' }, now).slice(0, 2), ['2026-12', '2026-10']);
  assert.equal(monthsToFetch({}, now).length, 12);
  assert.equal(monthsToFetch({}, now)[11], '2026-01');
});

test('timeline sizes', () => {
  assert.equal(timelineBuckets([], { mode: 'recent' }, now).length, 30);
  const months = timelineBuckets([{ date: '2026-03-04', kind: 'inc' }], { mode: 'month', month: '2026-03' }, now);
  assert.equal(months.length, 12);
  assert.equal(months.at(-1).key, '2026-12');
  assert.equal(months.find(b => b.key === '2026-03').inc, 1);
});

test('the world map adds borders and place names, LOCAL stays clean', () => {
  const world = holoMapStyle({ world: true });
  const ids = world.layers.map(l => l.id);
  for (const id of ['boundary', 'place-country', 'place-city']) assert.ok(ids.includes(id), id);
  assert.match(world.glyphs, /^https:\/\/tiles\.openfreemap\.org\/fonts\/\{fontstack\}\/\{range\}\.pbf$/);
  const local = holoMapStyle();
  assert.ok(!local.layers.some(l => l.type === 'symbol' || l.id === 'boundary'));
});

import { pickBanResult, extractStreet as coreStreet } from '../local-core.js';
test('the page picks only a confident street or address from the BAN', () => {
  const f = (type, score) => ({ features: [{ geometry: { type: 'Point', coordinates: [1.49032, 43.613597] }, properties: { label: 'Avenue des Arènes 31130 Balma', score, type } }] });
  assert.deepEqual(pickBanResult(f('street', 0.96)), { level: 'street', label: 'Avenue des Arènes 31130 Balma', ll: [1.49032, 43.613597] });
  assert.equal(pickBanResult(f('housenumber', 0.9)).level, 'address');
  assert.equal(pickBanResult(f('municipality', 0.99)), null);
  assert.equal(pickBanResult(f('street', 0.4)), null);
  assert.equal(pickBanResult({ features: [] }), null);
});
test('street extraction is shared with the page', () => {
  assert.equal(coreStreet('Incendie au 10 rue de Metz cette nuit'), '10 rue de Metz');
});

import { extractLandmarks, pickNominatim } from '../local-core.js';
test('named places are found in a text', () => {
  assert.deepEqual(extractLandmarks('Bagarre devant le lycée Déodat-de-Séverac, la police est intervenue près de la gare Matabiau'),
    ['lycée Déodat-de-Séverac', 'gare Matabiau']);
  assert.deepEqual(extractLandmarks('Le stade Ernest-Wallon accueillera le match'), ['stade Ernest-Wallon']);
  assert.deepEqual(extractLandmarks('Un incendie au collège de Balma'), []);          // « de Balma » is just the town
  assert.deepEqual(extractLandmarks('Rien de précis ici'), []);
});

test('the named place must be near the commune, buildings beat bus stops', () => {
  const r = (category, type, lat, lon, name = 'X') => ({ category, type, lat: String(lat), lon: String(lon), name, display_name: name });
  assert.deepEqual(pickNominatim([r('highway', 'bus_stop', 43.587, 1.4257, 'Lycée D'), r('amenity', 'school', 43.588, 1.4252, 'Lycée D')], [1.4328, 43.6007]),
    { level: 'landmark', label: 'Lycée D', ll: [1.4252, 43.588] });
  assert.equal(pickNominatim([r('amenity', 'school', 48.85, 2.35)], [1.4328, 43.6007]), null);      // in Paris, not Toulouse
  assert.equal(pickNominatim([r('boundary', 'administrative', 43.6, 1.43)], [1.4328, 43.6007]), null);
  assert.equal(pickNominatim([], [1.4328, 43.6007]), null);
});

import { wheelIntent } from '../local-core.js';
test('trackpad gestures: pinch zooms, two-finger swipe orbits, a mouse wheel zooms', () => {
  const ev = (o) => ({ ctrlKey: false, deltaX: 0, deltaY: 0, deltaMode: 0, ...o });
  assert.equal(wheelIntent(ev({ ctrlKey: true, deltaY: -3.2 }), false), 'zoom');              // trackpad pinch (browsers send ctrl+wheel)
  assert.equal(wheelIntent(ev({ deltaX: 6, deltaY: 1 }), false), 'orbit');                     // two-finger swipe sideways
  assert.equal(wheelIntent(ev({ deltaY: 2.5 }), false), 'orbit');                              // small fractional vertical swipe
  assert.equal(wheelIntent(ev({ deltaY: 4 }), true), 'orbit');                                 // same swipe, gesture already identified
  assert.equal(wheelIntent(ev({ deltaY: 100 }), false), 'zoom');                               // a mouse wheel notch
  assert.equal(wheelIntent(ev({ deltaY: 3, deltaMode: 1 }), false), 'zoom');                   // Firefox mouse wheel (lines)
});

import { declutter, pinLabel } from '../local-core.js';
test('overlapping map labels: the most important one stays', () => {
  const box = (x, y, prio) => ({ x, y, w: 80, h: 14, prio });
  // 0 and 1 overlap; 1 is an incident (prio 0) → 0 hides. 2 is apart.
  assert.deepEqual([...declutter([box(0, 0, 2), box(40, 5, 0), box(300, 0, 2)])].sort(), [1, 2]);
  assert.deepEqual([...declutter([box(0, 0, 1), box(0, 20, 1)])].sort(), [0, 1]);
});
test('pins name the new business, other events keep their category', () => {
  assert.equal(pinLabel({ kind: 'pro', sub: 'CRÉATION', name: 'TCMA' }), 'TCMA');
  assert.equal(pinLabel({ kind: 'pro', sub: 'CRÉATION', name: 'Montagne Escalade Occitanie Grand Sud' }).length <= 22, true);
  assert.equal(pinLabel({ kind: 'pro', sub: 'LIQUIDATION', name: 'NAND' }), 'LIQUIDATION');
  assert.equal(pinLabel({ kind: 'inc', sub: 'INCENDIE' }), 'INCENDIE');
  assert.equal(pinLabel({ kind: 'pro', sub: 'CRÉATION' }), 'CRÉATION');
});

import { communeToFocus } from '../local-core.js';
test('clicking another commune of the territory moves the focus there', () => {
  const f = (code) => ({ properties: { code } });
  const territory = ['31044', '31555', '31445'];
  assert.equal(communeToFocus([f('31555')], territory, '31044'), '31555');
  assert.equal(communeToFocus([f('31044')], territory, '31044'), null);    // already focused: the camera stays
  assert.equal(communeToFocus([f('69123')], territory, '31044'), null);    // outside the territory
  assert.equal(communeToFocus([], territory, '31044'), null);
});

import { markerPlan } from '../local-core.js';
test('only the focused commune shows its exact places; the others are one point each', () => {
  const PRECISE = new Set(['address', 'street', 'landmark']);
  const communes = [{ code: 'B', centre: [1.5, 43.6] }, { code: 'T', centre: [1.43, 43.6] }];
  const art = (id, commune, level, ll) => ({ id, commune, kind: 'inc', place: { level, ll } });
  const arts = [
    art('b1', 'B', 'address', [1.49, 43.61]), art('b2', 'B', 'street', [1.51, 43.62]), art('b3', 'B', 'commune', [1.5, 43.6]),
    art('t1', 'T', 'address', [1.44, 43.61]), art('t2', 'T', 'street', [1.42, 43.59]), art('t3', 'T', 'quartier', [1.45, 43.58]),
  ];
  const plan = markerPlan(arts, communes, 'B', PRECISE);
  assert.deepEqual(plan.pins.map(a => a.id), ['b1', 'b2']);
  assert.equal(plan.halos.length, 2);
  const t = plan.halos.find(h => h.list[0].commune === 'T');
  assert.deepEqual(t.ll, [1.43, 43.6]);                          // the commune's centre, not one of its addresses
  assert.deepEqual(t.list.map(a => a.id), ['t1', 't2', 't3']);
  // focus moves to T: its places open up, B folds into one point
  const p2 = markerPlan(arts, communes, 'T', PRECISE);
  assert.deepEqual(p2.pins.map(a => a.id), ['t1', 't2']);
  assert.deepEqual(p2.halos.find(h => h.list[0].commune === 'B').list.map(a => a.id), ['b1', 'b2', 'b3']);
});

import { communeNames } from '../local-core.js';
test('the LOCAL map can carry text without the world map\'s place names', () => {
  const st = holoMapStyle({ glyphs: true });
  assert.match(st.glyphs, /openfreemap\.org\/fonts/);
  assert.ok(!st.layers.some(l => l.type === 'symbol'));
});
test('commune names: one point per clickable commune, the focused one first, then by population', () => {
  const communes = [{ code: 'A', nom: 'Aussonne', centre: [1, 43], population: 7000 }, { code: 'T', nom: 'Toulouse', centre: [1.4, 43.6], population: 500000 }, { code: 'M', nom: 'Mondonville', centre: [1.2, 43.7], population: 4800 }];
  const fc = communeNames(communes, 'M');
  assert.equal(fc.type, 'FeatureCollection');
  const by = Object.fromEntries(fc.features.map(f => [f.properties.code, f]));
  assert.deepEqual(by.M.geometry.coordinates, [1.2, 43.7]);
  assert.deepEqual([by.M.properties.sel, by.T.properties.sel], [true, false]);
  assert.ok(by.M.properties.rank < by.T.properties.rank && by.T.properties.rank < by.A.properties.rank);
  assert.equal(by.T.properties.nom, 'Toulouse');
});
