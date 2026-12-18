/**
 * LOCAL tab collector — runs inside the Cloudflare Worker (imported by worker.js).
 *
 * A search for a French commune resolves to a "territory": its intercommunality
 * (EPCI), or the part of a very large EPCI within 10 km of the commune. Articles
 * about the territory come from Google News RSS (a year of history, titles
 * only) and Bing News RSS (recent weeks, direct publisher links), are sorted
 * into incidents / projects, placed as precisely as their text allows, and
 * stored in KV under `local:<territory id>`.
 *
 * Nothing here runs on a cron: everything starts from a search on the page.
 */

import { decodeEntities } from './news-collector.js';
import { extractStreet } from './local-core.js';   // shared with the page
export { extractStreet };

const GEO = 'https://geo.api.gouv.fr';
const BIG_EPCI = 40;         // communes; above this, keep only the neighbourhood
const NEAR_KM = 10;

// ── Territory ───────────────────────────────────────────────────────────────
function km([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// searched = { code, nom, codeEpci|null, centre:[lon,lat] }; communes = the EPCI's communes.
export function selectTerritory(searched, communes) {
  if (!searched.codeEpci || !communes.length) {
    return { id: searched.code, communes: [{ code: searched.code, nom: searched.nom, centre: searched.centre, population: searched.population || 0 }] };
  }
  if (communes.length <= BIG_EPCI) return { id: searched.codeEpci, communes };
  return {
    id: `${searched.codeEpci}-${searched.code}`,
    communes: communes.filter(c => c.code === searched.code || km(c.centre, searched.centre) <= NEAR_KM),
  };
}

const toCommune = (c) => ({ code: c.code, nom: c.nom, centre: c.centre?.coordinates || null, population: c.population || 0 });

async function geoJson(path) {
  const r = await fetch(GEO + path, { headers: { Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('geo.api http ' + r.status);
  return r.json();
}

// INSEE code → { id, name, epci, searched, communes }
export async function loadTerritory(insee) {
  const c = await geoJson(`/communes/${insee}?fields=nom,code,codeEpci,centre,population`);
  if (!c || !c.code) throw new Error('bad commune');
  const searched = { ...toCommune(c), codeEpci: c.codeEpci || null };
  let communes = [], name = c.nom;
  if (searched.codeEpci) {
    const [list, epci] = await Promise.all([
      geoJson(`/epcis/${searched.codeEpci}/communes?fields=nom,code,centre,population`),
      geoJson(`/epcis/${searched.codeEpci}?fields=nom`),
    ]);
    communes = (list || []).map(toCommune).filter(x => x.centre);
    name = epci?.nom || name;
  }
  const t = selectTerritory(searched, communes);
  if (t.communes.length < communes.length) name = `${c.nom} et alentours`;
  return { id: t.id, name, epci: searched.codeEpci, searched: searched.code, communes: t.communes };
}

// ── RSS parsing ─────────────────────────────────────────────────────────────
const items = (xml) => String(xml || '').match(/<item>[\s\S]*?<\/item>/g) || [];
const field = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : '';
};
const isoDay = (s) => { const d = new Date(s); return isNaN(d) ? null : d.toISOString().slice(0, 10); };
export const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Google News: titles end with " - <source name>"; links are Google redirects.
export function parseGoogleNewsRss(xml) {
  const out = [];
  for (const b of items(xml)) {
    const srcName = field(b, 'source');
    const srcUrl = (b.match(/<source[^>]*url="([^"]+)"/i) || [])[1] || '';
    let title = field(b, 'title');
    if (srcName && title.endsWith(' - ' + srcName)) title = title.slice(0, -(srcName.length + 3)).trim();
    const date = isoDay(field(b, 'pubDate'));
    const url = field(b, 'link');
    if (!title || !url || !date) continue;
    out.push({ title, url, src: hostOf(srcUrl) || srcName.toLowerCase(), srcName: srcName || hostOf(srcUrl), date, via: 'gnews' });
  }
  return out;
}

// Bing News: the publisher URL rides in the `url` parameter of an apiclick link.
export function parseBingNewsRss(xml) {
  const out = [];
  for (const b of items(xml)) {
    const link = field(b, 'link');
    let url = link;
    try { url = new URL(link).searchParams.get('url') || link; } catch { /* keep link */ }
    if (!/^https?:\/\//.test(url) || hostOf(url).endsWith('bing.com')) continue;
    const title = field(b, 'title');
    const date = isoDay(field(b, 'pubDate'));
    if (!title || !date) continue;
    out.push({ title, url, src: hostOf(url), srcName: field(b, 'News:Source') || hostOf(url), date, desc: field(b, 'description'), via: 'bing' });
  }
  return out;
}

// A publisher's own RSS: direct links, a summary, the publisher's date.
export function parsePublisherRss(xml, srcName, via) {
  const out = [];
  for (const b of items(xml)) {
    const url = field(b, 'link');
    const title = field(b, 'title');
    const date = isoDay(field(b, 'pubDate'));
    if (!title || !date || !/^https?:\/\//.test(url)) continue;
    out.push({ title, url, src: hostOf(url), srcName, date, desc: field(b, 'description').replace(/<[^>]+>/g, ' ').trim(), via });
  }
  return out;
}

// La Dépêche du Midi publishes one RSS feed per commune of its ten
// départements: /communes/<slug>,<insee>/rss.xml, slug = name without accents
// or apostrophes (« L'Union » → lunion).
const DEPECHE_DEPTS = new Set(['09', '11', '12', '31', '32', '46', '47', '65', '81', '82']);
export function depecheFeed(c) {
  if (!DEPECHE_DEPTS.has(String(c.code).slice(0, 2))) return null;
  const slug = String(c.nom).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’‘]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `https://www.ladepeche.fr/communes/${slug},${c.code}/rss.xml`;
}

// ── Classification ──────────────────────────────────────────────────────────
const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
const words = (list) => new RegExp(`(?:^|[^a-z0-9])(?:${list})(?![a-z0-9])`);
const NOISE = words([
  'concerts?', 'festivals?', 'spectacles?', 'expositions?', 'matchs?', 'score', 'championnat', 'tournoi', 'coupe de france',
  'football', 'foot', 'rugby', 'handball', 'basket', 'volley', 'athletisme', 'medailles?', 'interclubs', 'mma',
  'federale \\d', 'horaires? de priere', "resultats? de l'election",
  'resultats? des elections', 'annonces? immobilieres?', 'immobilier', 'location (?:appartement|maison|bien)', 'agenda', 'que faire',
  'sortir', 'marche de noel', 'braderie', 'loto', 'vide-greniers?', 'horoscope', 'meteo',
  'remerciements', 'avis de deces', 'obseques', 'necrologie', 'incroyable talent', 'the voice', 'star academy', 'koh-lanta',
].join('|'));
const INC = [
  ['INCENDIE', 'incendies?|feux? de|flammes|brule|pompiers'],
  ['ACCIDENT', 'accidents?|collision|percute|renverse|carambolage'],
  ['AGRESSION', 'agressions?|agresse|rixes?|bagarre|poignarde|coups? de couteau|violences?'],
  ['FUSILLADE', 'fusillade|coups? de feu|tirs? sur'],
  ['CAMBRIOLAGE', "cambriolages?|cambriole|vols? (?:de|d'|a l'arrache|avec violence|a main armee)|volee?s?|braquages?|braque"],
  ['INTERPELLATION', 'interpelle|interpellations?|garde a vue|arrestations?|interpelles'],
  ['DÉCÈS', 'morts?|meurt|tue|deces|decede|blesses?|noyade|noye'],
  ['POLLUTION', 'pollutions?|pollue'],
  ['INONDATION', 'inondations?|inonde|crue'],
  ['EFFONDREMENT', 'effondrement|effondre'],
].map(([sub, re]) => [sub, words(re)]);
const PRO = [
  ['FERMETURE', 'fermetures?|ferme ses portes|plan social|liquidation|licenciements?|redressement judiciaire'],
  ['EMPLOIS', 'emplois?|recrute|embauches?'],
  ['IMPLANTATION', "s'installe|s'implante|implantation|s'agrandit|extension|demenage|nouveau siege"],
  ['CHANTIER', 'chantiers?|travaux|construction|permis de construire|renovation'],
  ['OUVERTURE', 'ouvertures?|ouvre|inaugurations?|inaugure|reprises? de'],
  ['PROJET', "projets?|zac|zone d'activites?|amenagement|reamenagement|usines?|equipement|logements"],
].map(([sub, re]) => [sub, words(re)]);

export function classify(text) {
  const t = norm(text).replace(/feu vert/g, ' ');
  if (NOISE.test(t)) return { kind: 'noise', sub: null };
  for (const [sub, re] of INC) if (re.test(t)) return { kind: 'inc', sub };
  for (const [sub, re] of PRO) if (re.test(t)) {
    const jobs = t.match(/(\d[\d\s]*)\s*emplois/);
    return { kind: 'pro', sub: jobs ? `+${jobs[1].replace(/\s/g, '')} EMPLOIS` : sub };
  }
  return { kind: null, sub: null };
}

// ── Places in text ──────────────────────────────────────────────────────────
const NOT_A_PLACE = /^\s+(?:européenne|africaine|nationale|sacrée|des |de la |du )/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const apos = (s) => String(s || '').replace(/[’‘]/g, "'");
// A name matches as a whole place name: not inside a longer hyphenated name
// (Saint-Jean ≠ Saint-Jean-de-Luz), but « d'Aucamville » still counts.
// Regexes are compiled once per name (CPU: the free plan allows 10 ms).
const NAME_RE = new Map();
function nameRe(nom, flags = 'gu') {
  const key = flags + '|' + nom;
  let re = NAME_RE.get(key);
  if (!re) {
    re = new RegExp(`(?<![\\p{L}-])${esc(apos(nom))}(?![\\p{L}]|-\\p{L})`, flags);
    if (NAME_RE.size > 5000) NAME_RE.clear();
    NAME_RE.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}
// 'place' — named as a place at least once; 'other' — the name only appears as
// something else (« l'Union européenne »); 'none' — not in the text at all.
export function mentionAs(text, nom) {
  const t = apos(text);
  let seen = false;
  for (const m of t.matchAll(nameRe(nom, 'giu'))) {
    seen = true;
    if (m[0] === apos(nom) && !NOT_A_PLACE.test(t.slice(m.index + m[0].length))) return 'place';
  }
  return seen ? 'other' : 'none';
}
export function findCommune(text, communes) {
  const byLength = [...communes].sort((a, b) => b.nom.length - a.nom.length);
  for (const c of byLength) if (mentionAs(text, c.nom) === 'place') return c.code;
  return null;
}

// ── Merge ───────────────────────────────────────────────────────────────────
export function articleId(title, src) {
  const key = norm(title).replace(/[^a-z0-9]+/g, ' ').trim() + '|' + String(src || '').replace(/^www\./, '');
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const LEVEL = { address: 3, street: 2, quartier: 1, commune: 0 };
const MAX_AGE_MS = 395 * 864e5;   // 13 months
export function mergeArticles(stored, incoming, nowMs = Date.now()) {
  const byId = new Map();
  for (const a of [...(stored || []), ...(incoming || [])]) {
    const prev = byId.get(a.id);
    if (!prev) { byId.set(a.id, a); continue; }
    const better = (LEVEL[a.place?.level] ?? -1) > (LEVEL[prev.place?.level] ?? -1);
    byId.set(a.id, { ...prev, ...(prev.kind == null && a.kind != null ? { kind: a.kind, sub: a.sub } : {}),
      ...(better ? { place: a.place } : {}), ...(prev.via === 'gnews' && a.via !== 'gnews' ? { url: a.url, via: a.via, srcName: a.srcName } : {}) });
  }
  const cutoff = nowMs - MAX_AGE_MS;
  return [...byId.values()]
    .filter(a => !a.date || Date.parse(a.date) >= cutoff)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// ── Fetching under the free plan's subrequest budget ────────────────────────
// `budget = { left: 40 }` is shared by everything one request does; stopping
// at 40 keeps a margin under the 50-subrequest limit.
const UA = 'wrld-news/1.0 (+https://github.com/Charloooot/My-news)';   // Overpass refuses anonymous clients
class OutOfBudget extends Error {}
async function spend(budget, url, init = {}, timeoutMs = 15000) {
  if (budget.left <= 0) throw new OutOfBudget('budget');
  budget.left--;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: '*/*', ...(init.headers || {}) }, signal: ctl.signal });
    if (!r.ok) throw new Error(`http ${r.status} ${hostOf(url)}`);
    return r;
  } finally { clearTimeout(t); }
}
// At most `n` requests in flight: a burst of a dozen parallel queries is the
// kind of traffic news sites throttle.
async function pool(list, n, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}
const warn = (what, e) => console.warn(`local ${what}:`, e?.message || e);
const gnewsUrl = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=fr&gl=FR&ceid=FR:fr`;
const bingUrl = (q) => `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=fr&cc=FR`;

// ── Queries ─────────────────────────────────────────────────────────────────
const MAX_NAMES = 8, MAX_QUERY = 400, BIG_CITY = 100000;
// Towns above this get their own query: in a batch, the bigger names take all
// 100 slots and a town like Balma (17 700) vanishes. The searched commune
// always gets its own query too — it is the one the user is looking at.
const OWN_QUERY = 15000;
// …but at most this many own queries (searched commune first, then the most
// populous): around Paris nearly every commune is above 15 000, and 50 queries
// would never fit the 40-subrequest budget.
const MAX_OWN = 6;
const rangeSuffix = (range) => range ? `after:${range.after} before:${range.before}` : 'when:3d';

// → [{ q, names }] ; names = the communes the query asks for
function queryGroups(communes, range, focus = null) {
  const suffix = ' ' + rangeSuffix(range);
  const sorted = [...communes].sort((a, b) => (b.population || 0) - (a.population || 0));
  const key = (c) => c.code ?? c.nom;
  const own = new Set([focus, ...sorted.filter(c => (c.population || 0) > OWN_QUERY).map(key)].filter(Boolean).slice(0, MAX_OWN));
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) groups.push(cur); cur = []; };
  for (const c of sorted) {
    if (own.has(key(c))) { groups.push([c]); continue; }
    const next = [...cur, c];
    const len = next.map(x => `"${x.nom}"`).join(' OR ').length + suffix.length;
    if (next.length > MAX_NAMES || len > MAX_QUERY) { flush(); cur = [c]; } else cur = next;
  }
  flush();
  return groups.map(g => ({ q: g.map(x => `"${x.nom}"`).join(' OR ') + suffix, names: g }));
}
export function buildQueries(communes, range, focus = null) {
  return queryGroups(communes, range, focus).map(g => g.q);
}

// ── Placing articles ────────────────────────────────────────────────────────
function quartierIn(text, quartiers, code) {
  for (const qr of quartiers || []) {
    if (qr.commune !== code) continue;   // a « Gare » in another commune is not this one
    if (mentionAs(text, qr.name) === 'place') return qr;
  }
  return null;
}
// raw = { title, url, src, srcName, via, date, desc? }, text = what we know of it.
// Returns an Article with a commune-or-quartier place, plus `street` to geocode.
function toArticle(raw, text, state, fallbackCommune) {
  const cls = classify(text);
  if (cls.kind === 'noise') return null;
  let code = findCommune(text, state.communes);
  if (!code && fallbackCommune) {
    // Google matched the commune's name somewhere: keep it, unless the text
    // only uses that name for something else (« l'Union européenne »).
    const fb = state.communes.find(c => c.code === fallbackCommune);
    if (fb && mentionAs(text, fb.nom) !== 'other') code = fallbackCommune;
  }
  if (!code) return null;
  const commune = state.communes.find(c => c.code === code);
  const qr = quartierIn(text, state.quartiers, code);
  return {
    id: articleId(raw.title, raw.src), title: raw.title, url: raw.url, src: raw.src, srcName: raw.srcName,
    via: raw.via, date: raw.date, kind: cls.kind, sub: cls.sub, commune: code,
    place: qr ? { level: 'quartier', label: qr.name, ll: qr.ll } : { level: 'commune', label: commune.nom, ll: commune.centre },
    street: extractStreet(text),
  };
}

// Batch geocoding with the Base Adresse Nationale, restricted to each commune.
// rows = [{ q, citycode }] → Map(index → { ll, level })
export async function geocode(rows, budget) {
  const out = new Map();
  if (!rows.length) return out;
  // Results are mapped back by our own `id` column, never by line position.
  const clean = (q) => q.replace(/\s+/g, ' ').trim().replace(/"/g, '""');
  const csv = 'id,q,citycode\n' + rows.map((r, i) => `${i},"${clean(r.q)}",${r.citycode}`).join('\n');
  const form = new FormData();
  form.append('data', new Blob([csv], { type: 'text/csv' }), 'rows.csv');
  form.append('columns', 'q');
  form.append('citycode', 'citycode');
  const text = await (await spend(budget, 'https://api-adresse.data.gouv.fr/search/csv/', { method: 'POST', body: form }, 20000)).text();
  const lines = text.trim().split('\n');
  const head = parseCsvLine(lines[0]);
  const col = (n) => head.indexOf(n);
  for (const line of lines.slice(1)) {
    const f = parseCsvLine(line);
    const i = Number(f[col('id')]);
    const type = f[col('result_type')];
    if (!Number.isInteger(i) || i < 0 || i >= rows.length) continue;
    if (!(Number(f[col('result_score')]) >= 0.6) || (type !== 'housenumber' && type !== 'street')) continue;
    out.set(i, { ll: [+f[col('longitude')], +f[col('latitude')]], level: type === 'housenumber' ? 'address' : 'street', label: f[col('result_label')] });
  }
  return out;
}
function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}
async function placeStreets(articles, budget) {
  const todo = articles.filter(a => a.street);
  if (todo.length) {
    try {
      const hits = await geocode(todo.map(a => ({ q: a.street, citycode: a.commune })), budget);
      todo.forEach((a, i) => { const h = hits.get(i); if (h) a.place = { level: h.level, label: h.label, ll: h.ll }; });
    } catch (e) { if (!(e instanceof OutOfBudget)) console.warn('geocode', e.message); }
  }
  for (const a of articles) delete a.street;
  return articles;
}

// ── One month of history ────────────────────────────────────────────────────
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
const midDay = (a, b) => new Date((Date.parse(a) + Date.parse(b)) / 2).toISOString().slice(0, 10);

export async function collectMonth(env, state, month, budget, nowMs = Date.now(), focus = null) {
  const range = { after: `${month}-01`, before: `${nextMonth(month)}-01` };
  let complete = true, throttled = false;
  const raws = [];
  const run = async (names, r, depth) => {
    if (throttled) { complete = false; return; }   // Google said slow down: stop asking for this month
    const q = names.map(x => `"${x.nom}"`).join(' OR ') + ' ' + rangeSuffix(r);
    let list;
    try { list = parseGoogleNewsRss(await (await spend(budget, gnewsUrl(q))).text()); }
    catch (e) { warn('google month', e); complete = false; if (/http (429|503)/.test(e.message)) throttled = true; return; }
    // A capped answer (100) is split in two: up to 4 slices for a big city,
    // 2 for a town with its own query, none for a batch of small communes.
    // Past that the 100 most relevant stay — within the 40-subrequest budget.
    const maxDepth = names.length > 1 ? 0 : (names[0].population || 0) > BIG_CITY ? 2 : 1;
    if (list.length >= 100 && depth < maxDepth) {
      const mid = midDay(r.after, r.before);
      if (mid > r.after && mid < r.before) {
        await run(names, { after: r.after, before: mid }, depth + 1);
        await run(names, { after: mid, before: r.before }, depth + 1);
        return;
      }
    }
    for (const it of list) raws.push({ it, single: names.length === 1 ? names[0].code : null });
  };
  await pool(queryGroups(state.communes, range, focus), 3, g => run(g.names, range, 0));

  const seen = new Set();
  const added = [];
  for (const { it, single } of raws) {
    if (it.date < range.after || it.date >= range.before) continue;
    const a = toArticle(it, it.title, state, single);
    if (!a || seen.has(a.id)) continue;
    seen.add(a.id); added.push(a);
  }
  await placeStreets(added, budget);
  const ended = Date.parse(range.before) <= nowMs;
  return { status: complete && ended ? 'done' : 'partial', added };
}

// ── Recent news (last days): Google + Bing, reading Bing articles ────────────
const READ_TIMEOUT_MS = 8000;     // a publisher page that hangs must not hold /local
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
export async function refreshRecent(env, state, budget, readText, focus = null, { readTimeoutMs = READ_TIMEOUT_MS } = {}) {
  const raws = [];
  const byPop = [...state.communes].sort((a, b) => (b.population || 0) - (a.population || 0));
  const ordered = [...byPop.filter(c => c.code === focus), ...byPop.filter(c => c.code !== focus)];
  // La Dépêche first (one feed per commune: the article's commune is known),
  // then Bing, then Google — each takes its budget in that order.
  const depeche = ordered.filter(c => depecheFeed(c)).slice(0, 8);
  const bingFor = ordered.slice(0, depeche.length ? 2 : 5);
  const fetchList = async (what, url, parse, push) => {
    try { for (const it of parse(await (await spend(budget, url)).text())) push(it); }
    catch (e) { warn(what, e); }
  };
  const jobs = [
    ...depeche.map(c => () => fetchList('depeche', depecheFeed(c), x => parsePublisherRss(x, 'La Dépêche', 'depeche'),
      it => raws.push({ it, text: `${it.title}. ${it.desc || ''}`, single: c.code }))),
    ...bingFor.map(c => () => fetchList('bing', bingUrl(`"${c.nom}"`), parseBingNewsRss,
      it => raws.push({ it, text: `${it.title}. ${it.desc || ''}`, single: null }))),   // Bing ignores quotes: the text must name a commune
    ...queryGroups(state.communes, null, focus).map(g => () => fetchList('google recent', gnewsUrl(g.q), parseGoogleNewsRss,
      it => raws.push({ it, text: it.title, single: g.names.length === 1 ? g.names[0].code : null }))),
  ];
  await pool(jobs, 4, job => job());
  const byId = new Map();
  for (const { it, text, single } of raws) {
    const a = toArticle(it, text, state, single);
    if (a && (!byId.has(a.id) || a.via !== 'gnews')) byId.set(a.id, a);
  }
  const out = [...byId.values()];
  // Read up to 8 Bing articles that name no street yet, to find one in the body.
  const toRead = out.filter(a => a.via !== 'gnews' && !a.street && a.kind !== null)
    .slice(0, Math.max(0, Math.min(8, Math.floor((budget.left - 2) / 2))));
  budget.left -= toRead.length * 2;    // jina, then possibly the raw page
  await Promise.all(toRead.map(async a => {
    try { a.street = extractStreet(String(await withTimeout(readText(a.url), readTimeoutMs) || '').slice(0, 4000)); }
    catch { /* article stays at its commune */ }
  }));
  return placeStreets(out, budget);
}

// ── AI for titles the keywords can't decide ─────────────────────────────────
// Cheapest first; the next one takes over when a model is retired (Cloudflare
// retired llama-3.1-8b on 2026-05-30) or answers in an unusable form.
// Mistral Small is the model the headline translation already relies on.
// Mistral first: on real headlines Granite filed rugby, charity runs and jazz
// concerts as incidents. Granite stays as the fallback when Mistral fails.
const AI_MODELS = ['@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/ibm-granite/granite-4.0-h-micro'];
const AI_BATCH = 20;
// Bump when the prompt or the model order changes: titles the AI filed under
// an older revision are filed again (keyword-filed ones are left alone).
export const AI_REV = 2;
export const needsAi = (a) => a.kind === null || (a.aiRev !== AI_REV && (a.sub === 'INCIDENT' || a.sub === 'PROJET' || (a.kind === 'noise' && a.aiRev)));
const AI_SYSTEM = `Tu classes des titres d'actualité locale française pour une carte des incidents et des projets d'une commune.
Pour chaque titre numéroté, réponds une seule ligne "numéro: catégorie", catégorie parmi :
incident = un événement négatif qui s'est produit à un endroit : incendie, accident, agression, vol, cambriolage, interpellation, décès, noyade, pollution, inondation, effondrement, fermeture d'urgence pour danger.
projet = un changement durable pour la commune : entreprise qui s'installe, s'agrandit ou ferme, emplois créés ou supprimés, chantier, construction, urbanisme, nouvel équipement public, commerce qui ouvre ou ferme.
autre = tout le reste, en cas de doute : sport, résultats, culture, concerts, fêtes, collectes et dons, vie associative, portraits, politique, tribunes, procès sans lieu précis, météo.
Exemples :
"Incendie dans un garage avenue Gambetta" → incident
"Une nouvelle usine va créer 200 emplois" → projet
"Le club de rugby remporte son match" → autre
"Octobre Rose récolte 2 300 €" → autre
"Malgré la pluie, 750 participants à la course" → autre
"Portrait d'un luthier passionné" → autre
Aucune autre phrase.`;
const aiText = (r) => String(r?.response ?? r?.choices?.[0]?.message?.content ?? r?.output_text ?? '');
export async function classifyPending(env, articles, budget) {
  if (!env.AI) return;
  const pending = articles.filter(needsAi);
  let m = 0;   // index of the model that works, kept for the following batches
  for (let i = 0; i < pending.length && budget.left > 0 && m < AI_MODELS.length; i += AI_BATCH) {
    const batch = pending.slice(i, i + AI_BATCH);
    while (m < AI_MODELS.length) {
      budget.left--;
      let answers = [];
      try {
        const r = await env.AI.run(AI_MODELS[m], { messages: [
          { role: 'system', content: AI_SYSTEM },
          { role: 'user', content: batch.map((a, k) => `${k + 1}: ${a.title}`).join('\n') },
        ], max_tokens: 400 });
        answers = [...aiText(r).matchAll(/(\d+)\s*[:.)-]\s*\**\s*(incident|projet|autre)/gi)];
      } catch (e) { warn(`ai ${AI_MODELS[m]}`, e); }
      if (!answers.length) { m++; continue; }   // retired, failing or unusable: try the next model
      for (const a of answers) {
        const art = batch[+a[1] - 1];
        if (!art) continue;
        const k = a[2].toLowerCase();
        art.kind = k === 'incident' ? 'inc' : k === 'projet' ? 'pro' : 'noise';
        art.sub = art.kind === 'inc' ? 'INCIDENT' : art.kind === 'pro' ? 'PROJET' : null;
        art.aiRev = AI_REV;
      }
      break;
    }
  }
}

// ── Quartiers (OpenStreetMap place nodes) ───────────────────────────────────
export async function fetchQuartiers(communes, budget) {
  const lons = communes.map(c => c.centre[0]), lats = communes.map(c => c.centre[1]);
  const pad = 0.04;
  const bbox = [Math.min(...lats) - pad, Math.min(...lons) - pad, Math.max(...lats) + pad, Math.max(...lons) + pad].map(x => x.toFixed(4)).join(',');
  const q = `[out:json][timeout:20];node[place~"^(suburb|quarter|neighbourhood)$"][name](${bbox});out 400;`;
  const communeNames = new Set(communes.map(c => c.nom));
  const nearest = (ll) => communes.reduce((best, c) => { const d = km(ll, c.centre); return d < best.d ? { d, code: c.code } : best; }, { d: Infinity, code: null }).code;
  for (const host of OVERPASS) {
    try {
      const j = await (await spend(budget, host, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 12000)).json();
      return (j.elements || [])
        .filter(e => e.tags?.name && e.tags.name.length >= 4 && !communeNames.has(e.tags.name) && !GENERIC_QUARTIER.test(e.tags.name))
        .map(e => ({ name: e.tags.name, ll: [e.lon, e.lat], commune: nearest([e.lon, e.lat]) }));
    } catch (e) { console.warn('quartiers', e.message); }
  }
  return [];
}
// Names every town has: they would place an article anywhere.
const GENERIC_QUARTIER = /^(?:centre(?:-ville)?|gare|port|bourg|village|quartier|zone industrielle|zone artisanale|zi|za|le bourg|la gare)$/i;
// The main Overpass instance is often overloaded (502/504): try a mirror next.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
