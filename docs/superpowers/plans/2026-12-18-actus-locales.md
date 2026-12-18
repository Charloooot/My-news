# Actus locales 3D, bouton « actualiser », carte MAP holographique — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a refresh button to the WIRE feed, a LOCAL tab (search a French commune → 3D holographic view of its agglomeration with incidents and projects, 30-day default view, 12-month archives), and give the global MAP view the same holographic map style.

**Architecture:** The Worker gains a `local-collector.js` module (Google News + Bing News RSS, keyword/AI classification, BAN geocoding, KV storage per territory) behind `GET /local` and `GET /local/fill`. The page gains two ES modules loaded on demand: `local-core.js` (pure logic + the shared `holoMapStyle()`) and `local-view.js` (DOM + MapLibre). `index.html` only adds the tab, the stage, the refresh button and imports `holoMapStyle()` for the MAP basemap.

**Tech Stack:** Cloudflare Workers (free plan, KV binding `NEWS`, Workers AI binding `AI`), MapLibre GL 4.7.1 + OpenFreeMap (`https://tiles.openfreemap.org/planet`), geo.api.gouv.fr, api-adresse.data.gouv.fr, Overpass API, Node 26 built-in test runner (`node --test`), Playwright for browser checks.

**Spec:** `docs/superpowers/specs/2026-12-18-actus-locales-design.md` (validated). Visual reference: `.superpowers/brainstorm/46662-1797600257/content/proto-maplibre.html`.

## Global Constraints

- Nothing local loads at site start: `local-view.js`, MapLibre and any `/local` call happen only after the LOCAL tab is opened.
- Never invent a position: an article gets `place.level` `address`/`street` only when its text names that street; otherwise `quartier` or `commune`.
- Two kinds only: `'inc'` (incidents) and `'pro'` (projets & économie, including closures/layoffs). Noise (concerts, festivals, sport, agendas, horaires de prière, résultats d'élection, immobilier) is dropped.
- Default view = last 30 days; archives = 12 months via the timeline (`HISTORIQUE` / `30 DERNIERS JOURS`).
- Territory = commune's intercommunality (`codeEpci`); if it has more than 40 communes, keep communes whose centre is within 10 km of the searched commune; commune with no EPCI → itself alone.
- Worker free plan: ≤ 50 subrequests per invocation (stop at 40 and mark the month `'partial'`); KV writes ≤ 1 per `/local/fill` call and ≤ 1 per `/local` refresh; recent refresh only if `updated` is older than 3 h.
- Google News: 100 items max per query → split the date range in two when a query returns 100 (max depth 3). No decoding of Google News links via Google internals.
- BAN geocoding restricted to the commune (`citycode`), kept only if `result_score ≥ 0.6`.
- Articles older than 13 months are purged on every write.
- Trend: ▲/▼ when the change is ≥ 20 % **and** ≥ 2 articles, else `=`; initial view compares last 30 days with the 30 before; archives compare the selected month with the previous one.
- HUD cards: searched commune + 5 most active communes (phone: searched commune only).
- MapLibre 4.7.1 via the existing `loadMapLibre()`; attribution OpenFreeMap / OpenMapTiles / OpenStreetMap (+ geo.api.gouv.fr in LOCAL).
- UI copy in French, existing style tokens (`--cyan`, `--red`, `--green`, `--ink`, `--paper`, `--dim`, `--line`, `--line2`).

## Review Focus

- **Commune names that are ordinary words** (« L'Union », « Le Pin », « Sainte-Foy ») must not pull national stories: « L'Union européenne » is not the commune L'Union. → test in Task 2.
- **Google News titles end with « - Source »** and the same story comes from Bing too: it must appear once. → test in Task 2.
- **Paris, Lyon, Marseille** (EPCI > 40 communes) and **communes without EPCI** must give a sane territory, never 130 communes. → test in Task 1.
- **A source failing or rate-limiting** (Google 503, Bing empty, AI quota exhausted) must leave the month `'partial'` / articles pending, never crash `/local` or wipe stored articles. → test in Task 3.
- **Switching commune while the archive backfill runs** must stop the old loop and never draw the old territory's articles on the new map. → check in Task 7.

---

## File Structure

| File | Responsibility |
|---|---|
| `local-collector.js` (create) | Worker side: territory selection, RSS parsing, classification, street/commune extraction, merge/dedupe, query building, month collection, recent refresh, BAN/Overpass/AI calls. |
| `worker.js` (modify) | Routes `/local`, `/local/fill`; KV read/write; reuse article-text extraction. |
| `local-core.js` (create) | Page side, pure: `holoMapStyle()`, period filtering, commune stats + trend, timeline buckets, months to fetch. |
| `local-view.js` (create) | Page side, DOM + MapLibre: search box, map, signals, HUD cards, panel, timeline, backfill loop. |
| `index.html` (modify) | Tab `11 LOCAL`, `#localStage`, `body.local-mode` CSS, WIRE refresh button, MAP basemap style. |
| `tests/local-collector.test.js`, `tests/local-core.test.js`, `tests/fixtures/*.xml` (create) | `node --test tests/` |

Article shape (stored and served), from the spec:
`{ id, title, url, src, via:'gnews'|'bing', date:'YYYY-MM-DD', kind:'inc'|'pro'|null, sub:string|null, commune:'31044', place:{ level:'address'|'street'|'quartier'|'commune', label:string, ll:[lon,lat] } }` — `kind:null` = waiting for AI, never displayed.

Stored territory shape (KV `local:<id>`):
`{ id, name, epci, communes:[{ code, nom, centre:[lon,lat], population }], quartiers:[{ name, ll:[lon,lat] }], months:{ 'YYYY-MM':'done'|'partial' }, updated:ISO, articles:[Article] }`

---

### Task 1: Territory selection and Worker plumbing

**Files:**
- Create: `local-collector.js`
- Modify: `worker.js` (imports at top; routes in `fetch()` next to `/extract`; new `handleLocal`, `handleLocalFill` after `handleExtract`)
- Create: `tests/local-collector.test.js`

**Interfaces:**
- Produces: `selectTerritory(searched, communes) -> { id: string, communes: Commune[] }` where `searched = { code, nom, codeEpci|null, centre:[lon,lat] }`, `Commune = { code, nom, centre:[lon,lat], population }`.
- Produces: `async loadTerritory(inseeCode) -> { id, name, epci, communes }` (geo.api.gouv.fr: `/communes/{code}?fields=nom,code,codeEpci,centre,population` then `/epcis/{epci}/communes?fields=nom,code,centre,population` and `/epcis/{epci}?fields=nom`), throws `Error('bad commune')` on unknown code.
- Produces in `worker.js`: `GET /local?commune=` → `json(state)`; `GET /local/fill?commune=&month=` → `json({ month, status, added: Article[] })`; input validation `^\d[\dAB]\d{3}$` for INSEE, `^\d{4}-(0[1-9]|1[0-2])$` for month, else 400.

- [ ] **Step 1: Write the failing tests**

```js
// tests/local-collector.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTerritory } from '../local-collector.js';

const c = (code, nom, lon, lat, population = 1000) => ({ code, nom, centre: [lon, lat], population });
test('small EPCI keeps all communes, id = epci', () => {
  const communes = [c('31555', 'Toulouse', 1.4328, 43.6007, 514819), c('31044', 'Balma', 1.5037, 43.6108)];
  const t = selectTerritory({ code: '31044', nom: 'Balma', codeEpci: '243100518', centre: [1.5037, 43.6108] }, communes);
  assert.equal(t.id, '243100518'); assert.equal(t.communes.length, 2);
});
test('EPCI over 40 communes keeps only those within 10 km, id = epci-insee', () => {
  const near = Array.from({ length: 30 }, (_, i) => c(`750${String(i).padStart(2, '0')}`, `Near${i}`, 2.35 + i * 0.001, 48.85));
  const far = Array.from({ length: 20 }, (_, i) => c(`950${String(i).padStart(2, '0')}`, `Far${i}`, 2.35, 49.2 + i * 0.01));
  const t = selectTerritory({ code: '75056', nom: 'Paris', codeEpci: '200054781', centre: [2.35, 48.85] }, [...near, ...far]);
  assert.equal(t.id, '200054781-75056'); assert.equal(t.communes.length, 30);
});
test('commune without EPCI is alone', () => {
  const t = selectTerritory({ code: '29083', nom: 'Île-de-Sein', codeEpci: null, centre: [-4.85, 48.04] }, []);
  assert.equal(t.id, '29083'); assert.deepEqual(t.communes.map(x => x.code), ['29083']);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test tests/`
Expected: FAIL, `does not provide an export named 'selectTerritory'`.

- [ ] **Step 3: Implement `selectTerritory`, `loadTerritory` in `local-collector.js`, and the two routes in `worker.js`**

Distance = haversine km between centres. For now `handleLocal` returns the stored KV value `local:<id>` or a fresh `{ ...territory, quartiers: [], months: {}, updated: null, articles: [] }`; `handleLocalFill` returns `{ month, status: 'partial', added: [] }` (filled in Task 3). No edge cache on `/local*` (`Cache-Control: no-store`).

- [ ] **Step 4: Run tests and a live smoke check**

Run: `node --test tests/` → PASS. Then `npx wrangler dev` and `curl -s "localhost:8787/local?commune=31044" | head -c 300` → JSON with `"id":"243100518"` and 37 communes; `curl -s "localhost:8787/local?commune=abc"` → `{"error":"bad commune"}` status 400.

- [ ] **Step 5: Commit**

```bash
git add local-collector.js worker.js tests/local-collector.test.js
git commit -m "LOCAL: territory selection and /local, /local/fill routes"
```

---

### Task 2: Parsing, classification, extraction, merge

**Files:**
- Modify: `local-collector.js`, `news-collector.js` (export `decodeEntities`)
- Create: `tests/fixtures/gnews-balma.xml`, `tests/fixtures/bing-balma.xml` (trimmed real responses: 5 items each, captured with `curl` from `https://news.google.com/rss/search?q=%22Balma%22+when:7d&hl=fr&gl=FR&ceid=FR:fr` and `https://www.bing.com/news/search?q=Balma&format=rss&setlang=fr&cc=FR`)
- Modify: `tests/local-collector.test.js`

**Interfaces:**
- Produces: `parseGoogleNewsRss(xml) -> [{ title, url, src, date, via:'gnews' }]` — title without the trailing ` - <source>`; `date` `YYYY-MM-DD` from `pubDate`.
- Produces: `parseBingNewsRss(xml) -> [{ title, url, src, date, desc, via:'bing' }]` — `url` = the `url` query parameter of Bing's link; entities decoded.
- Produces: `classify(text) -> { kind:'inc'|'pro'|'noise'|null, sub:string|null }` (`null` = ambiguous, goes to AI).
- Produces: `extractStreet(text) -> string|null` (e.g. `'10 rue de Metz'`, `'Route de Lavaur'`).
- Produces: `findCommune(text, communes) -> code|null`.
- Produces: `articleId(title, src) -> string` (stable hash of lowercased, accent-stripped, punctuation-free title + src host).
- Produces: `mergeArticles(stored, incoming, nowMs) -> Article[]` (dedupe by `id`, keep the entry with the better `place.level`, drop `date` older than 13 months, newest first).

- [ ] **Step 1: Write the failing tests**

```js
import { parseGoogleNewsRss, parseBingNewsRss, classify, extractStreet, findCommune, articleId, mergeArticles } from '../local-collector.js';
import { readFileSync } from 'node:fs';
const fx = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('google titles lose the source suffix', () => {
  const items = parseGoogleNewsRss(fx('gnews-balma.xml'));
  assert.ok(items.length >= 3);
  for (const i of items) { assert.ok(!i.title.endsWith(' - ' + i.src)); assert.match(i.date, /^\d{4}-\d{2}-\d{2}$/); }
});
test('bing gives direct publisher urls and decoded titles', () => {
  const items = parseBingNewsRss(fx('bing-balma.xml'));
  assert.ok(items.every(i => /^https?:\/\//.test(i.url) && !i.url.includes('bing.com')));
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
  assert.equal(out.length, 1); assert.equal(out[0].place.level, 'address');
});
```

- [ ] **Step 2: Run and confirm failure** — `node --test tests/` → FAIL (missing exports).

- [ ] **Step 3: Implement the seven functions**

Keyword lists from the spec (« Classement » §1–3), as accent-insensitive whole-word regexes; noise is tested first. `sub` = upper-case label of the first matched keyword family (`INCENDIE`, `ACCIDENT`, `AGRESSION`, `CAMBRIOLAGE`, `EMPLOIS`, `CHANTIER`, `FERMETURE`…; for `pro` titles containing `\d+ emplois`, `sub = '+N EMPLOIS'`). Street regex: optional house number, then one of `rue|avenue|av\.|boulevard|bd|place|allées?|chemin|route|impasse|quai|cours|esplanade|rond-point|square`, then up to 5 words, stopping at punctuation. `findCommune`: case-sensitive whole-name match, rejected when followed by ` européenne| africaine| nationale| des | sacrée` (list in code). Reuse `decodeEntities` by exporting it from `news-collector.js`.

- [ ] **Step 4: Run tests** — `node --test tests/` → PASS.

- [ ] **Step 5: Commit**

```bash
git add local-collector.js news-collector.js tests/
git commit -m "LOCAL: RSS parsing, classification, street and commune extraction, merge"
```

---

### Task 3: Month collection, recent refresh, geocoding, AI, quartiers

**Files:**
- Modify: `local-collector.js`, `worker.js` (`handleLocal`, `handleLocalFill`; factor `extractArticleText(url)` out of `handleExtract` and reuse it)
- Modify: `tests/local-collector.test.js`

**Interfaces:**
- Consumes: Task 1–2 functions.
- Produces: `buildQueries(communes, range) -> string[]` with `range = { after:'YYYY-MM-DD', before:'YYYY-MM-DD' }`; names quoted, batched with ` OR `, ≤ 8 names and ≤ 400 chars per query, the most populous commune alone if its population > 100 000.
- Produces: `async collectMonth(env, state, month, budget) -> { status:'done'|'partial', added: Article[] }` — `budget = { left: 40 }`, decremented per subrequest; `status 'done'` only when the month has ended and no query hit the budget or failed.
- Produces: `async refreshRecent(env, state, budget, readText) -> Article[]` — Google `when:3d` per batch + Bing for the 5 most populous communes; reads up to 8 Bing articles without street via `readText(url)`.
- Produces: `async geocode(rows, budget) -> Map<rowIndex, [lon,lat]>` — one POST to `https://api-adresse.data.gouv.fr/search/csv/` (columns `q,citycode`), keeps `result_score ≥ 0.6`.
- Produces: `async classifyPending(env, articles, budget) -> void` — batches of 20 titles to `@cf/meta/llama-3.1-8b-instruct`, answers `incident|projet|autre`; on any AI error, leaves `kind:null`.
- Produces: `async fetchQuartiers(communes, budget) -> [{ name, ll }]` — one Overpass query (`place~"suburb|quarter|neighbourhood"`) over the communes' bounding box; called once per territory (when `state.quartiers` is empty).
- Place resolution order per article: street (geocoded) → quartier name in text → `findCommune` → commune queried → territory's main commune; `place.ll` from BAN, quartier or `communes[].centre`.

- [ ] **Step 1: Write the failing tests**

```js
import { buildQueries, collectMonth } from '../local-collector.js';
test('queries batch names and isolate the big city', () => {
  const communes = [{ nom: 'Toulouse', population: 514819 }, ...Array.from({ length: 10 }, (_, i) => ({ nom: `C${i}`, population: 5000 }))];
  const q = buildQueries(communes, { after: '2026-03-01', before: '2026-04-01' });
  assert.ok(q.some(s => s.startsWith('"Toulouse" after:')));
  assert.ok(q.every(s => s.length <= 400 && (s.match(/"/g).length / 2) <= 8));
  assert.ok(q.every(s => s.endsWith('after:2026-03-01 before:2026-04-01')));
});
test('a failing source leaves the month partial and keeps stored articles', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('busy', { status: 503 });
  try {
    const state = { communes: [{ code: '31044', nom: 'Balma', centre: [1.5, 43.6], population: 17772 }], quartiers: [{ name: 'Lasbordes', ll: [1.49, 43.61] }], articles: [{ id: 'keep' }], months: {} };
    const r = await collectMonth({}, state, '2026-03', { left: 40 });
    assert.equal(r.status, 'partial'); assert.deepEqual(r.added, []); assert.equal(state.articles[0].id, 'keep');
  } finally { globalThis.fetch = realFetch; }
});
```

- [ ] **Step 2: Run and confirm failure** — `node --test tests/` → FAIL.

- [ ] **Step 3: Implement the functions and wire them into `handleLocal` / `handleLocalFill`**

`handleLocalFill`: load state, `collectMonth`, `classifyPending`, `mergeArticles`, set `months[month]`, one KV `put`. `handleLocal`: load state (or create + `fetchQuartiers`), and if `updated` is null or older than 3 h run `refreshRecent` + `classifyPending` + merge + one KV `put`; always return the state with `articles` filtered to `kind !== null && kind !== 'noise'`. Recursive split when a query returns 100 items: halve `range`, max depth 3, each half counts against `budget`.

- [ ] **Step 4: Run tests and live check**

Run: `node --test tests/` → PASS. With `npx wrangler dev`: `curl -s "localhost:8787/local/fill?commune=31044&month=2026-06" | python3 -m json.tool | head -40` → `status` `done`, several `added` with `kind` `inc`/`pro`. Then `curl -s "localhost:8787/local?commune=31044"` twice: the second call must not refresh again (same `updated`).

- [ ] **Step 5: Commit**

```bash
git add local-collector.js worker.js tests/
git commit -m "LOCAL: month backfill, recent refresh, BAN geocoding, AI fallback, quartiers"
```

---

### Task 4: Shared holographic style and page-side pure logic

**Files:**
- Create: `local-core.js`
- Create: `tests/local-core.test.js`

**Interfaces:**
- Produces: `holoMapStyle({ buildings = true } = {}) -> MapLibreStyle` — exactly the prototype's final style (source `omt` = `https://tiles.openfreemap.org/planet`; layers `bg, park, water, water-edge, roads-glow, roads, bld-foot, bld`, `light`), building layers only when `buildings`.
- Produces: `periodOf(view, nowMs) -> { from:ms, to:ms, prevFrom:ms, prevTo:ms }` with `view = { mode:'recent' } | { mode:'month', month:'YYYY-MM' }`.
- Produces: `inPeriod(articles, period) -> Article[]`.
- Produces: `communeStats(articles, communes, period) -> [{ code, nom, inc, pro, incTrend:'▲'|'▼'|'=', proTrend }]` sorted by `inc + pro` desc.
- Produces: `trend(cur, prev) -> '▲'|'▼'|'='` (≥ 20 % and ≥ 2 articles).
- Produces: `timelineBuckets(articles, view, nowMs) -> [{ label, inc, pro, key }]` — recent: 30 daily buckets; month mode: 12 monthly buckets ending with the current month.
- Produces: `monthsToFetch(months, nowMs) -> string[]` — the current month and the 2 before first (needed for the 30 + 30 days), then the 9 older ones, skipping `'done'`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { holoMapStyle, periodOf, inPeriod, trend, timelineBuckets, monthsToFetch } from '../local-core.js';
const now = Date.UTC(2026, 11, 18);
test('style has the prototype layers', () => {
  assert.deepEqual(holoMapStyle().layers.map(l => l.id), ['bg','park','water','water-edge','roads-glow','roads','bld-foot','bld']);
  assert.ok(!holoMapStyle({ buildings: false }).layers.some(l => l.id.startsWith('bld')));
});
test('recent period is 30 days, previous is the 30 before', () => {
  const p = periodOf({ mode: 'recent' }, now);
  assert.equal(p.to - p.from, 30 * 864e5); assert.equal(p.prevTo, p.from);
  assert.equal(inPeriod([{ date: '2026-12-10' }, { date: '2026-10-01' }], p).length, 1);
});
test('trend thresholds', () => {
  assert.equal(trend(10, 8), '▲'); assert.equal(trend(3, 2), '='); assert.equal(trend(1, 4), '▼'); assert.equal(trend(5, 5), '=');
});
test('months to fetch: newest three first, done ones skipped', () => {
  assert.deepEqual(monthsToFetch({ '2026-11': 'done' }, now).slice(0, 2), ['2026-12', '2026-10']);
  assert.equal(monthsToFetch({}, now).length, 12);
});
test('timeline sizes', () => {
  assert.equal(timelineBuckets([], { mode: 'recent' }, now).length, 30);
  assert.equal(timelineBuckets([], { mode: 'month', month: '2026-03' }, now).length, 12);
});
```

- [ ] **Step 2: Run and confirm failure** — `node --test tests/` → FAIL.

- [ ] **Step 3: Implement `local-core.js`** (no DOM, no globals; copy the style values from the prototype).

- [ ] **Step 4: Run tests** — `node --test tests/` → PASS.

- [ ] **Step 5: Commit**

```bash
git add local-core.js tests/local-core.test.js
git commit -m "LOCAL: shared holographic map style and period/trend/timeline logic"
```

---

### Task 5: Global MAP basemap uses the holographic style

**Files:**
- Modify: `index.html` — module imports (top of `<script type="module">`, ~line 7391), `useVectorBasemap()` (~line 16056)

**Interfaces:**
- Consumes: `holoMapStyle()` from Task 4 (`import { holoMapStyle } from './local-core.js';`).

- [ ] **Step 1: Replace `style: 'https://tiles.openfreemap.org/styles/dark'` with `style: holoMapStyle()` in `useVectorBasemap()`; keep the Esri fallback and the five Leaflet layers untouched.**

- [ ] **Step 2: Browser check (Playwright on the page served from the repo)**

Open the page, click `MAP`, wait 6 s, screenshot at zoom 3 and after `leafletMap.setView([43.604, 1.444], 15)`. Expected: dark ink background, cyan neon roads, blue-night water, cyan building footprints at zoom 15; WIRE news dots, then CONFLICTS arcs, QUAKES markers visible on top (switch tabs and screenshot each). Console: no new errors.

- [ ] **Step 3: Commit**

```bash
git add index.html
git commit -m "MAP view: holographic basemap shared with LOCAL"
```

---

### Task 6: WIRE refresh button

**Files:**
- Modify: `index.html` — `loadNews()` (~line 11336: keep `j.generated` in `state.newsGenerated`), `renderFeedWire()` title (~line 12602), CSS near `.feed-back`.

**Interfaces:**
- Consumes: existing `forceReloadNews()`.

- [ ] **Step 1: Add `⟳ ACTUALISER` and « collecte il y a X min » to the world-view title of `renderFeedWire` (not the per-country title). Click → spinner class, `disabled`, `await forceReloadNews()`, re-enable. X from `state.newsGenerated` (minutes, « < 1 min » under one).**

- [ ] **Step 2: Browser check**

Open the page on WIRE: the button and « collecte il y a N min » show in the feed title. Click it: it spins, the feed re-renders, the status badge reads `live · … stories`. Click again within 30 s: status shows `wait Ns · don't hammer retries` and nothing breaks. Phone width 390 px: title fits on one line or wraps cleanly.

- [ ] **Step 3: Commit**

```bash
git add index.html
git commit -m "WIRE: visible refresh button with last-collection age"
```

---

### Task 7: LOCAL tab — search, map, signals, cards, panel, timeline

**Files:**
- Create: `local-view.js`
- Modify: `index.html` — tab button after DEFCON (`<button class="tab" data-tab="local"><span class="num">11</span>LOCAL</button>`), `<div class="local-stage" id="localStage"></div>` next to `#camStage`, CSS `body.local-mode` (same hiding rules as `body.cam-mode`, ~line 899) and the stage, `setTab()` (~line 13589: toggle `local-mode`, on `'local'` → `import('./local-view.js').then(m => m.openLocal(document.getElementById('localStage'), { apiBase: API_PROXY, loadMapLibre }))`, else `m.closeLocal()` if loaded).

**Interfaces:**
- Consumes: `/local`, `/local/fill` (Tasks 1–3), `local-core.js` (Task 4), `loadMapLibre()` from `index.html` (passed in).
- Produces: `openLocal(root, { apiBase, loadMapLibre }) -> void`, `closeLocal() -> void` (stops the backfill loop and rotation, keeps the map for a quick return).

Behaviour (spec « Parcours », « Affichage »; visuals = prototype):
- Search box with suggestions from `https://geo.api.gouv.fr/communes?nom=<q>&fields=nom,code,codeDepartement,population&boost=population&limit=6` (debounce 250 ms), label `Nom (dép.)`.
- On choice: `GET /local?commune=` → draw territory (contours from `https://geo.api.gouv.fr/communes?codeEpci=<epci>&format=geojson&geometry=contour&fields=nom,code`, or `/communes/<code>?format=geojson&geometry=contour` for a lone commune), fly metro → commune, render the 30-day view. Then loop `monthsToFetch()` → `GET /local/fill` one at a time; after each, merge `added`, update the counter « historique : N/12 mois », re-render only if the visible period is affected. A `partial` month is retried once at the end of the loop.
- Signals: incident = red pulsing ring + stem, projet = green beam (prototype CSS); `place.level` `commune`/`quartier` = soft halo instead of a pin.
- HUD cards: searched commune + top 5 by `communeStats` (phone ≤ 700 px: searched only).
- Panel: articles of the selected commune in the period; click = fly to `place.ll` (zoom 17.4, pitch 68); link opens `url` in a new tab.
- Timeline: recent mode = 30 daily bars + `HISTORIQUE` button; month mode = 12 monthly bars + `30 DERNIERS JOURS`; months not yet fetched drawn dashed; archives banner « ARCHIVES · MARS 2026 · positions souvent à la commune ».
- Buttons `COMMUNE · RUE · AGGLOMÉRATION · ⟳ ROTATION` as in the prototype.
- Every async result carries a generation counter; results from an older search are ignored and the old loop stops (Review Focus).
- Empty / error states: « Aucun incident ni projet sur les 30 derniers jours », « Collecte indisponible pour le moment — réessayer ».

- [ ] **Step 1: Implement `local-view.js` and the `index.html` changes above.**

- [ ] **Step 2: Browser check — main path**

Open the page: before clicking LOCAL, the network log has no `/local`, no `maplibre-gl.js` loaded by LOCAL, no geo.api call. Click `11 LOCAL`, type `balma`, pick « Balma (31) »: the map flies to Toulouse Métropole then Balma, contours visible, Balma highlighted, signals and HUD cards appear, panel lists Balma's articles of the last 30 days, counter climbs to « historique : 12/12 mois ». Click `HISTORIQUE`, then a past month: map, cards and list switch to that month, banner shows; `30 DERNIERS JOURS` returns. Screenshot each state.

- [ ] **Step 3: Browser check — Review Focus cases**

Search « Paris »: fewer than 41 communes drawn with articles, no freeze. Search a commune without EPCI (« Île-de-Sein »): the commune alone, no error. Search Balma then immediately Lyon while the counter is below 12/12: no Balma signal ever appears on Lyon, and the network log shows no further `/local/fill?commune=31044` after the switch. Phone width 390 px: panel is a bottom sheet, one HUD card.

- [ ] **Step 4: Commit**

```bash
git add local-view.js index.html
git commit -m "LOCAL tab: 3D holographic view of a commune's agglomeration with 30-day view and archives"
```

---

### Task 8: Deploy and verify end to end

**Files:** none new.

- [ ] **Step 1: Run all tests** — `node --test tests/` → all PASS.
- [ ] **Step 2: Deploy the Worker** — the user runs `npx wrangler deploy` (they deploy themselves); then `curl -s "https://wrld-news.mat-charles13-d43.workers.dev/local?commune=31044" | head -c 200` → JSON with `"id":"243100518"`.
- [ ] **Step 3: Push** — `git push origin main` (GitHub Pages publishes the page and the two new modules).
- [ ] **Step 4: Live check** — on `https://charloooot.github.io/My-news/`: WIRE refresh button works, MAP view has the holographic style, LOCAL with Balma and Toulouse loads the 30-day view and fills the archives.
