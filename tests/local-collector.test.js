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
    const q = await fetchQuartiers([{ code: '31044', nom: 'Balma', centre: [1.5, 43.61] }], { left: 40 });
    assert.deepEqual(q, [{ name: 'Lasbordes', ll: [1.49, 43.61], commune: '31044' }]);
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

// ── Final review fixes ──────────────────────────────────────────────────────
const rssOf = (titles) => `<rss><channel>${titles.map((t, i) => `<item><title>${t} - ladepeche.fr</title><link>https://news.google.com/rss/articles/${i}</link><pubDate>Mon, 15 Jun 2026 08:00:00 GMT</pubDate><source url="https://www.ladepeche.fr">ladepeche.fr</source></item>`).join('')}</channel></rss>`;
async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

test('searching L\'Union does not pull European Union stories', async () => {
  const titles = ["L'Union européenne lance un chantier de 2 milliards", "Bruxelles : l'Union européenne ouvre une enquête", "L'Union : incendie dans un entrepôt route de Bessières"];
  const r = await withFetch(async (u) => new Response(String(u).includes('api-adresse') ? 'id,q,citycode\n' : rssOf(titles)), () =>
    collectMonth({}, { communes: [{ code: '31561', nom: "L'Union", centre: [1.48, 43.65], population: 12638 }], quartiers: [] }, '2026-06', { left: 40 }, Date.UTC(2026, 11, 18), '31561'));
  assert.deepEqual(r.added.map(a => a.title), ["L'Union : incendie dans un entrepôt route de Bessières"]);
});

test('hyphenated names do not match longer place names, d\' prefix does', () => {
  const communes = [{ code: '31488', nom: 'Saint-Jean' }, { code: '31022', nom: 'Aucamville' }, { code: '97411', nom: 'Saint-Louis' }];
  assert.equal(findCommune('Incendie à Saint-Jean-de-Luz cette nuit', communes), null);
  assert.equal(findCommune('Port-Saint-Louis-du-Rhône : une usine ferme', communes), null);
  assert.equal(findCommune("Le maire d'Aucamville annonce un chantier", communes), '31022');
  assert.equal(findCommune('Saint-Jean : la mairie rénove la place', communes), '31488');
});

import { geocode } from '../local-collector.js';
test('a street never spans a line break', () => {
  assert.equal(extractStreet('Accident avenue de Toulouse\nLe maire réagit'), 'avenue de Toulouse');
});

test('geocode maps results by row id, and only to streets or addresses', async () => {
  let sent = '';
  const csv = 'id,q,citycode,longitude,latitude,result_score,result_type,result_label\n' +
    '1,rue B,31044,,,,,\n' +
    '0,rue A,31555,1.44,43.6,0.95,street,Rue A 31000 Toulouse\n' +
    '2,rue C,31044,1.5,43.61,0.9,municipality,Balma\n';
  const hits = await withFetch(async (u, init) => { sent = await new Response(init.body).text(); return new Response(csv); },
    () => geocode([{ q: 'rue A', citycode: '31555' }, { q: 'rue B', citycode: '31044' }, { q: 'rue C', citycode: '31044' }], { left: 40 }));
  assert.ok(sent.includes('id,q,citycode'));
  assert.deepEqual([...hits.keys()], [0]);
  assert.deepEqual(hits.get(0).ll, [1.44, 43.6]);
});

test('quartiers belong to their nearest commune, generic names are dropped', async () => {
  const communes = [{ code: '31044', nom: 'Balma', centre: [1.5037, 43.6108] }, { code: '31561', nom: "L'Union", centre: [1.483, 43.6515] }];
  const q = await withFetch(async () => new Response(JSON.stringify({ elements: [
    { lon: 1.49, lat: 43.61, tags: { name: 'Lasbordes' } }, { lon: 1.484, lat: 43.65, tags: { name: 'Gare' } }, { lon: 1.482, lat: 43.652, tags: { name: 'Belbèze' } },
  ] })), () => fetchQuartiers(communes, { left: 40 }));
  assert.deepEqual(q.map(x => [x.name, x.commune]), [['Lasbordes', '31044'], ['Belbèze', '31561']]);
});

test("an article is only placed at a quartier of its own commune", async () => {
  const state = {
    communes: [{ code: '31044', nom: 'Balma', centre: [1.5037, 43.6108], population: 17772 }, { code: '31561', nom: "L'Union", centre: [1.483, 43.6515], population: 12638 }],
    quartiers: [{ name: 'Belbèze', ll: [1.482, 43.652], commune: '31561' }, { name: 'Lasbordes', ll: [1.49, 43.61], commune: '31044' }],
  };
  const r = await withFetch(async (u) => new Response(String(u).includes('api-adresse') ? 'id,q,citycode\n' : rssOf(['Balma : cambriolage près de Belbèze', 'Balma : incendie à Lasbordes'])), () =>
    collectMonth({}, state, '2026-06', { left: 40 }, Date.UTC(2026, 11, 18), '31044'));
  const byTitle = Object.fromEntries(r.added.map(a => [a.title, a.place.level + ':' + a.place.label]));
  assert.equal(byTitle['Balma : cambriolage près de Belbèze'], 'commune:Balma');
  assert.equal(byTitle['Balma : incendie à Lasbordes'], 'quartier:Lasbordes');
});

const bigTerritory = () => [
  { code: '75056', nom: 'Paris', centre: [2.35, 48.86], population: 2103778 },
  ...Array.from({ length: 51 }, (_, i) => ({ code: `92${String(i).padStart(3, '0')}`, nom: `Ville${i}`, centre: [2.3 + i * 0.002, 48.9], population: 20000 + i * 1000 })),
];

test('a Paris-size territory fits the budget and completes', async () => {
  const q = buildQueries(bigTerritory(), { after: '2026-06-01', before: '2026-07-01' }, '75056');
  assert.ok(q.length <= 13, `queries=${q.length}`);
  assert.ok(q.some(s => s.startsWith('"Paris" after:')));
  let calls = 0;
  const r = await withFetch(async (u) => { calls++; return new Response(String(u).includes('api-adresse') ? 'id,q,citycode\n' : rssOf(['Paris : incendie dans un immeuble'])); }, () =>
    collectMonth({}, { communes: bigTerritory(), quartiers: [] }, '2026-06', { left: 40 }, Date.UTC(2026, 11, 18), '75056'));
  assert.equal(r.status, 'done');
  assert.ok(calls <= 40, `calls=${calls}`);
});

test('the recent refresh of a Paris-size territory still asks Bing', async () => {
  let bing = 0, actu = 0;
  await withFetch(async (u) => { u = String(u); if (u.includes('bing.com')) u.includes('site%3Aactu.fr') ? actu++ : bing++; return new Response('<rss><channel></channel></rss>'); }, () =>
    refreshRecent({}, { communes: bigTerritory(), quartiers: [] }, { left: 34 }, async () => '', '75056'));
  assert.equal(bing, 5);
  assert.equal(actu, 2);
});

test('an article read that never answers does not hold the refresh', async () => {
  const bing = `<rss><channel><item><title>Balma : un incendie détruit un hangar</title><link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fwww.ladepeche.fr%2fa&amp;c=1</link><description>À Balma…</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  const t0 = Date.now();
  const out = await withFetch(async (u) => new Response(String(u).includes('bing.com') ? bing : (String(u).includes('api-adresse') ? 'id,q,citycode\n' : '<rss><channel></channel></rss>')), () =>
    refreshRecent({}, { communes: [{ code: '31044', nom: 'Balma', centre: [1.5, 43.61], population: 17772 }], quartiers: [] }, { left: 40 }, () => new Promise(() => {}), '31044', { readTimeoutMs: 200 }));
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.equal(out.length, 1);
});

// ── La Dépêche (regional press with one RSS feed per commune) ───────────────
import { depecheFeed, parsePublisherRss } from '../local-collector.js';

test('La Dépêche feed urls follow its commune slugs, only in its départements', () => {
  assert.equal(depecheFeed({ code: '31561', nom: "L'Union" }), 'https://www.ladepeche.fr/communes/lunion,31561/rss.xml');
  assert.equal(depecheFeed({ code: '31506', nom: 'Saint-Orens-de-Gameville' }), 'https://www.ladepeche.fr/communes/saint-orens-de-gameville,31506/rss.xml');
  assert.equal(depecheFeed({ code: '81004', nom: 'Albi' }), 'https://www.ladepeche.fr/communes/albi,81004/rss.xml');
  assert.equal(depecheFeed({ code: '69123', nom: 'Lyon' }), null);
  assert.equal(depecheFeed({ code: '34172', nom: 'Montpellier' }), null);
});

test('publisher RSS keeps direct links, summaries and dates', () => {
  const items = parsePublisherRss(fx('depeche-balma.xml'), 'La Dépêche', 'depeche');
  assert.ok(items.length >= 3);
  assert.ok(items.every(i => i.url.startsWith('https://www.ladepeche.fr/') && i.via === 'depeche' && i.src === 'ladepeche.fr'));
  assert.ok(items.every(i => /^\d{4}-\d{2}-\d{2}$/.test(i.date) && typeof i.desc === 'string'));
});

test('the recent refresh reads La Dépêche commune feeds and files articles under that commune', async () => {
  const feed = `<rss><channel><item><title>Incendie dans un garage cette nuit, les pompiers mobilisés</title><description>Un garage a pris feu avenue des Arènes.</description><pubDate>${new Date().toUTCString()}</pubDate><link>https://www.ladepeche.fr/2026/12/18/incendie-garage-1.php</link></item></channel></rss>`;
  const hosts = [];
  const out = await withFetch(async (u) => { hosts.push(new URL(u).hostname); return new Response(String(u).includes('ladepeche.fr/communes/balma,31044') ? feed : (String(u).includes('api-adresse') ? 'id,q,citycode\n' : '<rss><channel></channel></rss>')); }, () =>
    refreshRecent({}, { communes: [{ code: '31044', nom: 'Balma', centre: [1.5, 43.61], population: 17772 }], quartiers: [] }, { left: 40 }, async () => '', '31044'));
  assert.ok(hosts.includes('www.ladepeche.fr'));
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].commune, out[0].via, out[0].kind], ['31044', 'depeche', 'inc']);
  assert.ok(out[0].url.startsWith('https://www.ladepeche.fr/'));
});

test('no La Dépêche request outside its départements', async () => {
  const hosts = [];
  await withFetch(async (u) => { hosts.push(new URL(u).hostname); return new Response('<rss><channel></channel></rss>'); }, () =>
    refreshRecent({}, { communes: [{ code: '69123', nom: 'Lyon', centre: [4.83, 45.76], population: 520000 }], quartiers: [] }, { left: 40 }, async () => '', '69123'));
  assert.ok(!hosts.includes('www.ladepeche.fr'));
});

// ── AI classification: a retired or unusable model falls back to the next ───
import { classifyPending } from '../local-collector.js';
test('AI classification falls back to the next model and reads either answer format', async () => {
  const tried = [];
  const env = { AI: { run: async (model, input) => {
    tried.push(model);
    if (tried.length === 1) throw new Error('5028: model was deprecated');
    return { choices: [{ message: { content: '1: incident\n2: projet\n3: autre' } }] };
  } } };
  const arts = [{ title: 'a', kind: null }, { title: 'b', kind: null }, { title: 'c', kind: null }];
  await classifyPending(env, arts, { left: 40 });
  assert.equal(tried.length, 2);
  assert.notEqual(tried[0], tried[1]);
  assert.deepEqual(arts.map(a => a.kind), ['inc', 'pro', 'noise']);
});

test('a rate-limited Google is not hammered for the rest of the month', async () => {
  let google = 0;
  const r = await withFetch(async (u) => { if (String(u).includes('news.google.com')) { google++; return new Response('slow down', { status: 429 }); } return new Response('id,q,citycode\n'); }, () =>
    collectMonth({}, { communes: bigTerritory(), quartiers: [] }, '2026-06', { left: 40 }, Date.UTC(2026, 11, 18), '75056'));
  assert.equal(r.status, 'partial');
  assert.ok(google <= 3, `google=${google}`);
});

test('French headlines go to Mistral first (Granite misfiled them on real data)', async () => {
  const tried = [];
  await classifyPending({ AI: { run: async (m) => { tried.push(m); return { response: '1: autre' }; } } }, [{ title: 'x', kind: null }], { left: 40 });
  assert.equal(tried[0], '@cf/mistralai/mistral-small-3.1-24b-instruct');
});

// ── BODACC: legal notices of every commune's businesses ─────────────────────
import { parseBodacc, bodaccUrls, loadTerritory } from '../local-collector.js';
const BALMA_AREA = [
  { code: '31044', nom: 'Balma', centre: [1.5, 43.61], population: 17772, cps: ['31130'] },
  { code: '31445', nom: 'Quint-Fonsegrives', centre: [1.53, 43.58], population: 7000, cps: ['31130'] },
];

test('BODACC keeps openings of insolvency, business purchases and named creations', () => {
  const out = parseBodacc(JSON.parse(fx('bodacc-balma.json')), BALMA_AREA);
  const by = Object.fromEntries(out.map(a => [a.title.split(' — ')[0], a]));
  assert.deepEqual(Object.keys(by).sort(), [
    'Fonds de commerce racheté : MD COURTAGE',
    'Nouvelle entreprise : AYMO BUSINESS',
    'Nouvelle entreprise : LA CRÈME',
    'Nouvelle entreprise : Rémi Paramelle',
    'Redressement judiciaire : WIGOS PREMIERES LOGES EVIAN',
  ]);
  const w = by['Redressement judiciaire : WIGOS PREMIERES LOGES EVIAN'];
  assert.deepEqual([w.kind, w.sub, w.commune, w.via, w.srcName, w.src], ['pro', 'REDRESSEMENT', '31044', 'bodacc', 'BODACC', 'bodacc.fr']);
  assert.equal(w.street, '3 impasse Las Carrerroles');
  assert.equal(w.date, '2026-12-13');
  assert.match(w.url, /^https:\/\/www\.bodacc\.fr\//);
  assert.deepEqual([by['Fonds de commerce racheté : MD COURTAGE'].sub, by['Fonds de commerce racheté : MD COURTAGE'].commune], ['REPRISE', '31445']);
  assert.equal(by['Nouvelle entreprise : LA CRÈME'].sub, 'CRÉATION');
  // the activity is a short readable phrase, not the legal preamble
  const aymo = by['Nouvelle entreprise : AYMO BUSINESS'].title.split(' — ')[1];
  assert.ok(aymo && !/^en france/i.test(aymo) && aymo.length <= 72, aymo);
  assert.ok(out.every(a => a.place.level === 'commune' && a.id));
});

test('BODACC notices of a commune outside the territory are dropped', () => {
  const out = parseBodacc(JSON.parse(fx('bodacc-balma.json')), BALMA_AREA.slice(0, 1));
  assert.ok(out.length >= 2 && out.every(a => a.commune === '31044'));
});

const bodRec = (i, famille, { nature, name = 'SOC ' + i, activite = 'Conseil', enseigne, date = '2026-06-1' + (i % 10) } = {}) => ({ id: 'X' + i, dateparution: date, familleavis: famille, ville: 'Balma', cp: '31130',
  url_complete: 'https://www.bodacc.fr/x' + i,
  listepersonnes: JSON.stringify({ personne: { typePersonne: 'pm', denomination: name, adresseSiegeSocial: { codePostal: '31130', ville: 'Balma' } } }),
  listeetablissements: famille === 'creation' ? JSON.stringify({ etablissement: { origineFonds: 'Création', activite, enseigne, adresse: { ville: 'Balma' } } }) : null,
  jugement: nature ? JSON.stringify({ famille: "Jugement d'ouverture", nature }) : null });

test('BODACC keeps four creations per commune, every failure, shops first', () => {
  const results = [
    ...Array.from({ length: 10 }, (_, i) => bodRec(i, 'creation', { activite: 'Conseil en informatique' })),
    bodRec(20, 'creation', { activite: 'Boulangerie, pâtisserie', date: '2026-06-01' }),
    bodRec(21, 'creation', { activite: 'Conseil', enseigne: 'Le Comptoir', date: '2026-06-02' }),
    ...Array.from({ length: 6 }, (_, i) => bodRec(90 + i, 'collective', { nature: "Jugement d'ouverture de liquidation judiciaire" })),
  ];
  const out = parseBodacc({ results }, BALMA_AREA);
  assert.equal(out.filter(a => a.sub === 'LIQUIDATION').length, 6);
  const created = out.filter(a => a.sub === 'CRÉATION');
  assert.equal(created.length, 4);
  assert.ok(created.some(a => a.name === 'SOC 20') && created.some(a => a.name === 'Le Comptoir'), created.map(a => a.name).join());
});

test('holding companies are not local news', () => {
  const out = parseBodacc({ results: [
    bodRec(1, 'creation', { name: 'WICAP BE ENERGY', activite: 'la Société a pour objet exclusif de détenir des participations dans toutes sociétés' }),
    bodRec(2, 'creation', { name: 'FAMILY HOLDING', activite: 'Conseil' }),
    bodRec(3, 'creation', { name: 'XYZ', activite: 'la gestion de son patrimoine mobilier' }),
    bodRec(4, 'creation', { name: 'TCMA', activite: 'livraison coursier en véhicule non motorisé' }),
  ] }, BALMA_AREA);
  assert.deepEqual(out.map(a => a.name), ['TCMA']);
});

test('a play or a film about a death is not an incident', () => {
  assert.equal(classify('La mort de Jean-Marie de Balma, texte de Vincent Guédon, mise en scène de Pascal Kirsch au Théâtre de la Tempête').kind, 'noise');
  assert.equal(classify('Un film tourné à Balma sur la mort de son grand-père').kind, 'noise');
  assert.equal(classify('Balma : un mort dans un accident de la route').kind, 'inc');
});

test('BODACC queries ask the territory postal codes for the month, two families per call at most', () => {
  const urls = bodaccUrls(BALMA_AREA, { after: '2026-06-01', before: '2026-07-01' });
  assert.equal(urls.length, 2);
  for (const u of urls) {
    const where = new URL(u).searchParams.get('where');
    assert.match(where, /cp in \("31130"\)/);
    assert.match(where, /dateparution>=date'2026-06-01' and dateparution<date'2026-07-01'/);
  }
  assert.deepEqual(bodaccUrls([{ code: '1', nom: 'X' }], { after: '2026-06-01', before: '2026-07-01' }), []);
});

test('a month collects BODACC notices and places them at their address', async () => {
  const body = fx('bodacc-balma.json');
  const r = await withFetch(async (u) => {
    u = String(u);
    if (u.includes('bodacc')) return new Response(u.includes('creation') ? '{"results":[]}' : body);
    if (u.includes('api-adresse')) return new Response('id,q,citycode,result_label,result_score,result_type,longitude,latitude\n0,x,31044,3 Impasse Las Carrerroles 31130 Balma,0.9,housenumber,1.49,43.62\n');
    return new Response('<rss><channel></channel></rss>');
  }, () => collectMonth({}, { communes: BALMA_AREA, quartiers: [] }, '2026-12', { left: 40 }, Date.UTC(2026, 11, 19), '31044'));
  const w = r.added.find(a => a.sub === 'REDRESSEMENT');
  assert.ok(w, JSON.stringify(r.added.map(a => a.title)));
  assert.deepEqual([w.place.level, w.place.ll], ['address', [1.49, 43.62]]);
  assert.ok(!('street' in w));
});

test('a failing BODACC leaves the month partial', async () => {
  const r = await withFetch(async (u) => String(u).includes('bodacc') ? new Response('busy', { status: 503 }) : new Response('<rss><channel></channel></rss>'), () =>
    collectMonth({}, { communes: BALMA_AREA, quartiers: [] }, '2026-06', { left: 40 }, Date.UTC(2026, 11, 19), '31044'));
  assert.equal(r.status, 'partial');
});

test('the territory carries each commune\'s postal codes', async () => {
  const t = await withFetch(async (u) => new Response(JSON.stringify({ nom: 'Île-de-Sein', code: '29083', codeEpci: null, centre: { type: 'Point', coordinates: [-4.85, 48.04] }, population: 250, codesPostaux: ['29990'] })), () => loadTerritory('29083'));
  assert.deepEqual(t.communes[0].cps, ['29990']);
});

// ── actu.fr (local weeklies) through Bing: the commune is in the URL ────────
test('the recent refresh asks Bing for actu.fr and files its articles by the URL commune', async () => {
  const actu = `<rss><channel><item><title>Près de Toulouse. Un nouveau commerce ouvre ses portes avenue de Toulouse</title><link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2factu.fr%2foccitanie%2fbalma_31044%2fun-commerce_1.html&amp;c=1</link><description>Un commerce…</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`;
  const asked = [];
  const out = await withFetch(async (u) => {
    u = String(u);
    if (u.includes('bing.com')) { asked.push(new URL(u).searchParams.get('q')); return new Response(u.includes('site%3Aactu.fr') ? actu : '<rss><channel></channel></rss>'); }
    return new Response(u.includes('api-adresse') ? 'id,q,citycode\n' : '<rss><channel></channel></rss>');
  }, () => refreshRecent({}, { communes: [{ code: '31555', nom: 'Toulouse', centre: [1.43, 43.6], population: 514819 }, ...BALMA_AREA], quartiers: [] }, { left: 40 }, async () => '', '31044'));
  assert.ok(asked.includes('site:actu.fr Balma'), asked.join(' | '));
  const a = out.find(x => x.src === 'actu.fr');
  assert.ok(a);
  assert.equal(a.commune, '31044');   // not Toulouse, which the title names
});

test('the searched commune gets its own BODACC queries, the rest of the territory the others', () => {
  const area = [...BALMA_AREA, { code: '31555', nom: 'Toulouse', centre: [1.43, 43.6], population: 514819, cps: ['31000', '31100'] }];
  const urls = bodaccUrls(area, { after: '2026-06-01', before: '2026-07-01' }, '31555');
  const cps = urls.map(u => new URL(u).searchParams.get('where').match(/cp in \(([^)]*)\)/)[1]);
  assert.deepEqual(cps, ['"31000","31100"', '"31000","31100"', '"31130"', '"31130"']);
  assert.equal(bodaccUrls(BALMA_AREA, { after: '2026-06-01', before: '2026-07-01' }, '31044').length, 2);   // nothing else to ask
});

test('BODACC activities read as a phrase and addresses lose their flat numbers', () => {
  const r = { id: 'Z1', dateparution: '2026-06-10', familleavis: 'collective', ville: 'Balma', url_complete: 'https://www.bodacc.fr/z',
    jugement: JSON.stringify({ famille: "Jugement d'ouverture", nature: "Jugement d'ouverture de liquidation judiciaire" }),
    listepersonnes: JSON.stringify({ personne: { typePersonne: 'pm', denomination: 'MISSBIO', activite: "L'exploitation de salons de coiffure",
      adresseSiegeSocial: { numeroVoie: '10', typeVoie: 'rue', nomVoie: 'du Vignemale Appartement B02', ville: 'Balma' } } }) };
  const [a] = parseBodacc({ results: [r] }, BALMA_AREA);
  assert.equal(a.title, "Liquidation judiciaire : MISSBIO — l'exploitation de salons de coiffure");
  assert.equal(a.street, '10 rue du Vignemale');
});

test('property holding companies (SCI) are not local news', () => {
  const r = (id, denomination, formeJuridique) => ({ id, dateparution: '2026-06-10', familleavis: 'creation', ville: 'Balma', url_complete: 'https://www.bodacc.fr/' + id,
    listepersonnes: JSON.stringify({ personne: { typePersonne: 'pm', denomination, formeJuridique } }),
    listeetablissements: JSON.stringify({ etablissement: { origineFonds: 'Création', activite: 'la propriété et la gestion de biens', adresse: { ville: 'Balma' } } }) });
  const out = parseBodacc({ results: [r('A', 'SCI DU GRAND BAZAR', 'Société civile'), r('B', 'CLOS OLVÉBA', 'Société civile immobilière'), r('C', 'ATELIER 03', 'SAS')] }, BALMA_AREA);
  assert.deepEqual(out.map(a => a.title.split(' — ')[0]), ['Nouvelle entreprise : ATELIER 03']);
  assert.equal(out[0].name, 'ATELIER 03');
});

test('an obituary notice is not an incident', () => {
  assert.equal(classify('Mme PEYROUS Léonie : Décès (03 novembre 2026) Sud-Ouest').kind, 'noise');
  assert.equal(classify('Gelos : décès d\'un motard après une chute').kind, 'inc');
});
