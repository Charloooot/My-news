import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

// A lone commune (no EPCI) keeps geo.api simple; Google/Bing/BAN/Overpass are faked.
const COMMUNE = { nom: 'Île-de-Sein', code: '29083', codeEpci: null, centre: { type: 'Point', coordinates: [-4.85, 48.04] }, population: 250 };
const day = (d) => new Date(Date.now() - d * 864e5).toUTCString();
const rss = (items) => `<rss><channel>${items.map(([t, d], i) => `<item><title>${t} - ouest-france.fr</title><link>https://news.google.com/rss/articles/${i}</link><pubDate>${d}</pubDate><source url="https://www.ouest-france.fr">ouest-france.fr</source></item>`).join('')}</channel></rss>`;

function setup({ failPut = false, commune = COMMUNE } = {}) {
  const store = new Map();
  const stats = { puts: 0, google: 0 };
  const env = { NEWS: {
    get: async (k, t) => store.has(k) ? (t === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null,
    put: async (k, v) => { stats.puts++; if (failPut) throw new Error('KV put() limit exceeded for the day'); store.set(k, v); },
  } };
  globalThis.fetch = async (u) => {
    u = String(u);
    if (u.includes('geo.api.gouv.fr')) return new Response(JSON.stringify(commune));
    if (u.includes('bodacc')) return new Response('{"results":[]}');
    if (u.includes('news.google.com')) {
      stats.google++;
      return new Response(u.includes('when%3A3d')
        ? rss([['Île-de-Sein : incendie au port', day(1)]])
        : rss([['Île-de-Sein : la digue sera reconstruite, chantier en 2026', 'Mon, 15 Jun 2026 08:00:00 GMT']]));
    }
    if (u.includes('overpass')) return new Response(JSON.stringify({ elements: [] }));
    if (u.includes('api-adresse')) return new Response('id,q,citycode\n');
    return new Response('<rss><channel></channel></rss>');
  };
  const call = async (path) => { const r = await worker.fetch(new Request('https://x' + path), env, { waitUntil() {} }); return [r.status, await r.json()]; };
  return { call, stats, store };
}
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });

test('/local/fill only accepts months of the last 12', async () => {
  const { call } = setup();
  assert.equal((await call('/local/fill?commune=29083&month=1999-01'))[0], 400);
  assert.equal((await call('/local/fill?commune=29083&month=2099-12'))[0], 400);
});

test('a done month is served from storage without collecting or writing again', async () => {
  const { call, stats } = setup();
  const [s1, j1] = await call('/local/fill?commune=29083&month=2026-06');
  assert.equal(s1, 200);
  assert.equal(j1.status, 'done');
  assert.equal(j1.articles.length, 1);
  const puts = stats.puts, google = stats.google;
  const [, j2] = await call('/local/fill?commune=29083&month=2026-06');
  assert.equal(j2.status, 'done');
  assert.equal(j2.articles.length, 1);
  assert.equal(stats.puts, puts);
  assert.equal(stats.google, google);
});

test('/local returns the last 60 days only', async () => {
  const { call } = setup();
  await call('/local/fill?commune=29083&month=2026-06');
  const [s, j] = await call('/local?commune=29083');
  assert.equal(s, 200);
  assert.deepEqual(j.articles.map(a => a.title), ['Île-de-Sein : incendie au port']);
});

test('a failing KV write still answers', async () => {
  const { call } = setup({ failPut: true });
  const [s, j] = await call('/local?commune=29083');
  assert.equal(s, 200);
  assert.equal(j.articles.length, 1);
});

test('a stored month with titles still waiting for the AI gets them classified once', async () => {
  const store = new Map();
  let puts = 0;
  const env = {
    NEWS: { get: async (k) => store.has(k) ? JSON.parse(store.get(k)) : null, put: async (k, v) => { puts++; store.set(k, v); } },
    AI: { run: async () => ({ response: '1: projet' }) },
  };
  globalThis.fetch = async (u) => new Response(String(u).includes('geo.api') ? JSON.stringify(COMMUNE) : (String(u).includes('overpass') ? '{"elements":[]}' : '<rss><channel></channel></rss>'));
  store.set('local:29083', JSON.stringify({ id: '29083', name: 'Île-de-Sein', epci: null, communes: [{ code: '29083', nom: 'Île-de-Sein', centre: [-4.85, 48.04], population: 250, cps: [] }], quartiers: [{ name: 'Le Port', ll: [-4.85, 48.04], commune: '29083' }], quartiersAt: new Date().toISOString() }));
  store.set('local:29083:2026-06', JSON.stringify({ status: 'done', filledAt: '2026-07-02T00:00:00Z', updated: null, articles: [
    { id: 'p1', title: 'Île-de-Sein : la mairie lance la rénovation du quai', date: '2026-06-10', kind: null, sub: null, commune: '29083', place: { level: 'commune', label: 'Île-de-Sein', ll: [-4.85, 48.04] } },
  ] }));
  const r1 = await (await worker.fetch(new Request('https://x/local/fill?commune=29083&month=2026-06'), env, { waitUntil() {} })).json();
  assert.deepEqual(r1.articles.map(a => a.kind), ['pro']);
  assert.equal(puts, 1);
  await worker.fetch(new Request('https://x/local/fill?commune=29083&month=2026-06'), env, { waitUntil() {} });
  assert.equal(puts, 1);
});

test('titles filed by an older AI classification are filed again once', async () => {
  const store = new Map();
  let puts = 0;
  const env = {
    NEWS: { get: async (k) => store.has(k) ? JSON.parse(store.get(k)) : null, put: async (k, v) => { puts++; store.set(k, v); } },
    AI: { run: async () => ({ response: '1: autre' }) },
  };
  globalThis.fetch = async (u) => new Response(String(u).includes('geo.api') ? JSON.stringify(COMMUNE) : '<rss><channel></channel></rss>');
  store.set('local:29083', JSON.stringify({ id: '29083', name: 'Île-de-Sein', epci: null, communes: [{ code: '29083', nom: 'Île-de-Sein', centre: [-4.85, 48.04], population: 250, cps: [] }], quartiers: [{ name: 'Le Port', ll: [-4.85, 48.04], commune: '29083' }], quartiersAt: new Date().toISOString() }));
  store.set('local:29083:2026-06', JSON.stringify({ status: 'done', filledAt: '2026-07-02T00:00:00Z', updated: null, articles: [
    { id: 'o1', title: 'Octobre Rose récolte 2 300 €', date: '2026-06-10', kind: 'inc', sub: 'INCIDENT', commune: '29083', place: { level: 'commune', label: 'Île-de-Sein', ll: [-4.85, 48.04] } },
    { id: 'k1', title: 'Incendie au port', date: '2026-06-11', kind: 'inc', sub: 'INCENDIE', commune: '29083', place: { level: 'commune', label: 'Île-de-Sein', ll: [-4.85, 48.04] } },
  ] }));
  const r = await (await worker.fetch(new Request('https://x/local/fill?commune=29083&month=2026-06'), env, { waitUntil() {} })).json();
  assert.deepEqual(r.articles.map(a => a.title), ['Incendie au port']);   // the keyword-filed one stays, the AI one is re-filed as « autre »
  assert.equal(puts, 1);
});

test('a territory stored before postal codes existed gets them', async () => {
  const { call, store } = setup({ commune: { ...COMMUNE, codesPostaux: ['29990'] } });
  store.set('local:29083', JSON.stringify({ id: '29083', name: 'Île-de-Sein', epci: null, quartiersAt: new Date().toISOString(),
    communes: [{ code: '29083', nom: 'Île-de-Sein', centre: [-4.85, 48.04], population: 250 }], quartiers: [{ name: 'Port', ll: [-4.85, 48.04], commune: '29083' }] }));
  await call('/local/fill?commune=29083&month=2026-06');
  const meta = JSON.parse(store.get('local:29083'));
  assert.deepEqual(meta.communes[0].cps, ['29990']);
  assert.equal(meta.quartiers.length, 1);
});

test('a month finished before BODACC existed gets its notices once, without asking Google again', async () => {
  const { call, store, stats } = setup({ commune: { ...COMMUNE, codesPostaux: ['29990'] } });
  let bodacc = 0;
  const base = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (!String(u).includes('bodacc')) return base(u);
    bodacc++;
    return new Response(JSON.stringify({ results: [{ id: 'B1', dateparution: '2026-06-12', familleavis: 'creation', ville: 'Île-de-Sein', url_complete: 'https://www.bodacc.fr/b1',
      listepersonnes: JSON.stringify({ personne: { typePersonne: 'pm', denomination: 'CAFÉ DU PORT' } }),
      listeetablissements: JSON.stringify({ etablissement: { origineFonds: 'Création', activite: 'Bar, restauration', adresse: { ville: 'Île-de-Sein' } } }) }] }));
  };
  store.set('local:29083:2026-06', JSON.stringify({ status: 'done', filledAt: '2026-07-02T00:00:00Z', updated: null, articles: [] }));
  const [, j1] = await call('/local/fill?commune=29083&month=2026-06');
  assert.equal(j1.status, 'done');
  assert.ok(j1.articles.some(a => a.via === 'bodacc'), JSON.stringify(j1.articles));
  assert.equal(stats.google, 0);
  const n = bodacc;
  assert.ok(n >= 1);
  await call('/local/fill?commune=29083&month=2026-06');
  assert.equal(bodacc, n);
});

test('notices filed by an older BODACC rule are replaced, and stored titles that are now noise are hidden', async () => {
  const { call, store } = setup({ commune: { ...COMMUNE, codesPostaux: ['29990'] } });
  const base = globalThis.fetch;
  globalThis.fetch = async (u) => String(u).includes('bodacc') ? new Response('{"results":[]}') : base(u);
  const place = { level: 'commune', label: 'Île-de-Sein', ll: [-4.85, 48.04] };
  store.set('local:29083:2026-06', JSON.stringify({ status: 'done', bodacc: 1, filledAt: '2026-07-02T00:00:00Z', updated: null, articles: [
    { id: 'old', title: 'Nouvelle entreprise : WICAP HOLDING', via: 'bodacc', date: '2026-06-10', kind: 'pro', sub: 'CRÉATION', commune: '29083', place },
    { id: 'play', title: 'La mort de Jean, mise en scène au Théâtre de la Tempête', via: 'gnews', date: '2026-06-11', kind: 'inc', sub: 'DÉCÈS', commune: '29083', place },
    { id: 'fire', title: 'Île-de-Sein : incendie au port', via: 'gnews', date: '2026-06-12', kind: 'inc', sub: 'INCENDIE', commune: '29083', place },
  ] }));
  const [, j] = await call('/local/fill?commune=29083&month=2026-06');
  assert.deepEqual(j.articles.map(a => a.id), ['fire']);
});

test('the running month, collected before BODACC, gets its notices without waiting six hours', async () => {
  const { call, store } = setup({ commune: { ...COMMUNE, codesPostaux: ['29990'] } });
  let bodacc = 0;
  const base = globalThis.fetch;
  globalThis.fetch = async (u) => { if (String(u).includes('bodacc')) { bodacc++; return new Response('{"results":[]}'); } return base(u); };
  const month = new Date().toISOString().slice(0, 7);
  store.set(`local:29083:${month}`, JSON.stringify({ status: 'partial', filledAt: new Date(Date.now() - 3600e3).toISOString(), updated: null, articles: [] }));
  await call(`/local/fill?commune=29083&month=${month}`);
  assert.ok(bodacc >= 1);
  assert.equal(JSON.parse(store.get(`local:29083:${month}`)).bodacc, 2);
});
