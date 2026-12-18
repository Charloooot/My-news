import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  selectTerritory, parseGoogleNewsRss, parseBingNewsRss, classify, extractStreet,
  findCommune, articleId, mergeArticles,
} from '../local-collector.js';

const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

const c = (code, nom, lon, lat, population = 1000) => ({ code, nom, centre: [lon, lat], population });

test('small EPCI keeps all communes, id = epci', () => {
  const communes = [c('31555', 'Toulouse', 1.4328, 43.6007, 514819), c('31044', 'Balma', 1.5037, 43.6108)];
  const t = selectTerritory({ code: '31044', nom: 'Balma', codeEpci: '243100518', centre: [1.5037, 43.6108] }, communes);
  assert.equal(t.id, '243100518');
  assert.equal(t.communes.length, 2);
});

test('EPCI over 40 communes keeps only those within 10 km, id = epci-insee', () => {
  const near = Array.from({ length: 30 }, (_, i) => c(`750${String(i).padStart(2, '0')}`, `Near${i}`, 2.35 + i * 0.001, 48.85));
  const far = Array.from({ length: 20 }, (_, i) => c(`950${String(i).padStart(2, '0')}`, `Far${i}`, 2.35, 49.2 + i * 0.01));
  const t = selectTerritory({ code: '75056', nom: 'Paris', codeEpci: '200054781', centre: [2.35, 48.85] }, [...near, ...far]);
  assert.equal(t.id, '200054781-75056');
  assert.equal(t.communes.length, 30);
});

test('commune without EPCI is alone', () => {
  const t = selectTerritory({ code: '29083', nom: 'Île-de-Sein', codeEpci: null, centre: [-4.85, 48.04] }, []);
  assert.equal(t.id, '29083');
  assert.deepEqual(t.communes.map(x => x.code), ['29083']);
});

test('google titles lose the source suffix', () => {
  const items = parseGoogleNewsRss(fx('gnews-balma.xml'));
  assert.ok(items.length >= 3);
  for (const i of items) {
    assert.ok(i.srcName && !i.title.endsWith(' - ' + i.srcName), i.title);
    assert.match(i.src, /^[a-z0-9.-]+\.[a-z]{2,}$/);
    assert.match(i.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(i.via, 'gnews');
  }
});

test('bing gives direct publisher urls and decoded titles', () => {
  const items = parseBingNewsRss(fx('bing-balma.xml'));
  assert.ok(items.length >= 3);
  assert.ok(items.every(i => /^https?:\/\//.test(i.url) && !i.url.includes('bing.com')), JSON.stringify(items.map(i => i.url)));
  assert.ok(items.every(i => !/&#\d+;/.test(i.title)));
});

test('classify', () => {
  assert.equal(classify('Incendie dans un immeuble avenue des Arènes à Balma').kind, 'inc');
  assert.equal(classify("Leasetic s'agrandit : 40 emplois créés à Balma").kind, 'pro');
  assert.equal(classify('Fermeture de l’usine : 120 licenciements').kind, 'pro');
  assert.equal(classify('Orden Ogan en concert à Balma le 24 janvier').kind, 'noise');
  assert.equal(classify("Horaires de prière à Balma aujourd'hui").kind, 'noise');
  assert.equal(classify("Balma (31130) - Résultats de l'élection présidentielle 2027").kind, 'noise');
  assert.equal(classify('Le conseil municipal de Balma se réunit jeudi').kind, null);
  assert.equal(classify('Perene annonce 3 ouvertures et 5 reprises de magasins en France').kind, 'pro');
  assert.equal(classify("Balma. Le club d'athlétisme a conclu la saison avec treize médailles").kind, 'noise');
  assert.equal(classify("Foot : dans les pas d'Aaron Saliba, capitaine").kind, 'noise');
  assert.equal(classify('Décès de Casimir BALMA : Remerciements').kind, 'noise');
  assert.equal(classify('La France a un incroyable talent sur M6 : le projet Voxoria en demi-finale').kind, 'noise');
  assert.equal(classify('Avis de décès et obsèques à Balma').kind, 'noise');
});

test('extractStreet', () => {
  assert.equal(extractStreet('Incendie au 10 rue de Metz cette nuit'), '10 rue de Metz');
  assert.equal(extractStreet('Route de Lavaur : un motard grièvement blessé'), 'Route de Lavaur');
  assert.equal(extractStreet('Un incendie à Balma'), null);
});

test('findCommune ignores ordinary-word matches', () => {
  const communes = [{ code: '31561', nom: "L'Union" }, { code: '31044', nom: 'Balma' }];
  assert.equal(findCommune("Sommet de l'Union européenne à Bruxelles", communes), null);
  assert.equal(findCommune("L'Union : la nouvelle zone d'activités ouvre", communes), '31561');
  assert.equal(findCommune('Balma. Un marché de Noël', communes), '31044');
});

test('merge dedupes google and bing copies and purges > 13 months', () => {
  const now = Date.UTC(2026, 11, 18);
  const a = { id: articleId('Incendie avenue des Arènes', 'ladepeche.fr'), date: '2026-12-16', place: { level: 'commune' } };
  const b = { ...a, place: { level: 'address' } };
  const old = { id: 'x', date: '2025-10-01', place: { level: 'commune' } };
  const out = mergeArticles([a, old], [b], now);
  assert.equal(out.length, 1);
  assert.equal(out[0].place.level, 'address');
});

import { buildQueries, collectMonth } from '../local-collector.js';

test('queries batch names and isolate the big city', () => {
  const communes = [{ nom: 'Toulouse', population: 514819 }, ...Array.from({ length: 10 }, (_, i) => ({ nom: `C${i}`, population: 5000 }))];
  const q = buildQueries(communes, { after: '2026-03-01', before: '2026-04-01' });
  assert.ok(q.some(s => s.startsWith('"Toulouse" after:')), q.join('\n'));
  assert.ok(q.every(s => s.length <= 400 && (s.match(/"/g).length / 2) <= 8));
  assert.ok(q.every(s => s.endsWith('after:2026-03-01 before:2026-04-01')));
  assert.equal(q.join(' ').match(/"/g).length / 2, 11);
});

test('a failing source leaves the month partial and keeps stored articles', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('busy', { status: 503 });
  try {
    const state = { communes: [{ code: '31044', nom: 'Balma', centre: [1.5, 43.6], population: 17772 }], quartiers: [{ name: 'Lasbordes', ll: [1.49, 43.61] }], articles: [{ id: 'keep' }], months: {} };
    const r = await collectMonth({}, state, '2026-03', { left: 40 });
    assert.equal(r.status, 'partial');
    assert.deepEqual(r.added, []);
    assert.equal(state.articles[0].id, 'keep');
  } finally { globalThis.fetch = realFetch; }
});

test('a capped month is split a bounded number of times and still completes', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  const item = (i) => `<item><title>Incendie rue ${i} à Toulouse - ladepeche.fr</title><link>https://news.google.com/rss/articles/${i}</link><pubDate>Mon, 15 Jun 2026 08:00:00 GMT</pubDate><source url="https://www.ladepeche.fr">ladepeche.fr</source></item>`;
  const rss = `<rss><channel>${Array.from({ length: 100 }, (_, i) => item(i)).join('')}</channel></rss>`;
  globalThis.fetch = async (u) => { calls++; return String(u).includes('api-adresse') ? new Response('q,citycode\n', { status: 200 }) : new Response(rss, { status: 200 }); };
  try {
    const state = { communes: [{ code: '31555', nom: 'Toulouse', centre: [1.43, 43.6], population: 514819 }], quartiers: [], articles: [] };
    const r = await collectMonth({}, state, '2026-06', { left: 40 }, Date.UTC(2026, 11, 18));
    assert.equal(r.status, 'done');
    assert.ok(calls <= 8, `calls=${calls}`);   // 1 + 2 + 4 Google fetches (each level asks before splitting) + 1 geocode
  } finally { globalThis.fetch = realFetch; }
});

test('a flight is not a theft', () => {
  assert.notEqual(classify("Toulouse-Blagnac est désormais à un jet d'avion de La Réunion, nouveau vol direct").kind, 'inc');
  assert.equal(classify('Vol de voiture à Balma : deux suspects interpellés').kind, 'inc');
});

import { fetchQuartiers } from '../local-collector.js';
test('quartiers fall back to an Overpass mirror', async () => {
  const realFetch = globalThis.fetch;
  const hosts = [];
  globalThis.fetch = async (u) => {
    hosts.push(new URL(u).hostname);
    if (hosts.length === 1) return new Response('overloaded', { status: 502 });
    return new Response(JSON.stringify({ elements: [{ lon: 1.49, lat: 43.61, tags: { name: 'Lasbordes' } }] }), { status: 200 });
  };
  try {
    const q = await fetchQuartiers([{ nom: 'Balma', centre: [1.5, 43.61] }], { left: 40 });
    assert.deepEqual(q, [{ name: 'Lasbordes', ll: [1.49, 43.61] }]);
    assert.notEqual(hosts[0], hosts[1]);
  } finally { globalThis.fetch = realFetch; }
});

test('the searched commune and mid-size towns get their own query', () => {
  const communes = [
    { code: '31555', nom: 'Toulouse', population: 514819 }, { code: '31044', nom: 'Balma', population: 17772 },
    { code: '31561', nom: "L'Union", population: 12638 },
    ...Array.from({ length: 6 }, (_, i) => ({ code: `3100${i}`, nom: `Petit${i}`, population: 1500 })),
  ];
  const q = buildQueries(communes, { after: '2026-06-01', before: '2026-07-01' }, "31561");
  assert.ok(q.some(s => s.startsWith('"Balma" after:')), q.join('\n'));
  assert.ok(q.some(s => s.startsWith(`"L'Union" after:`)), q.join('\n'));
  assert.ok(q.some(s => s.includes('"Petit0" OR ')));
});

import { refreshRecent } from '../local-collector.js';
test('a Bing result that names no commune of the territory is dropped', async () => {
  const realFetch = globalThis.fetch;
  const bing = `<rss><channel><item><title>Port-Launay. Unique en son genre, la crèche de Noël ouvre ses portes</title><link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fwww.ouest-france.fr%2fa&amp;c=1</link><description>À Port-Launay, une crèche…</description><pubDate>Thu, 17 Dec 2026 08:00:00 GMT</pubDate></item><item><title>Île-de-Sein : la digue n'est toujours pas reconstruite après la tempête</title><link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fwww.ici.fr%2fb&amp;c=1</link><description>La digue…</description><pubDate>Sun, 13 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
  globalThis.fetch = async (u) => new Response(String(u).includes('bing.com') ? bing : '<rss><channel></channel></rss>', { status: 200 });
  try {
    const state = { communes: [{ code: '29083', nom: 'Île-de-Sein', centre: [-4.85, 48.04], population: 250 }], quartiers: [], articles: [] };
    const out = await refreshRecent({}, state, { left: 40 }, async () => '', '29083');
    assert.deepEqual(out.map(a => a.title), ["Île-de-Sein : la digue n'est toujours pas reconstruite après la tempête"]);
  } finally { globalThis.fetch = realFetch; }
});
