/**
 * Politician profiles for the POLITICS tab, kept up to date from Wikidata
 * (facts: birth, education, party, offices with dates) and Wikipedia (lead
 * paragraph). Built by the TLE Cron Trigger, which otherwise sits idle.
 *
 * Who gets a profile:
 *   - every hand-written fiche in index.html (SEEDS, pinned to its Wikidata
 *     item so a namesake can never take its place);
 *   - every candidate in the French voting-intention polls (polls:latest);
 *   - anyone named in at least MIN_ARTICLES articles of a politics desk
 *     (fr:latest / us:latest) whom Wikidata knows as a politician of that
 *     country.
 *
 * What it never does: write controversies or court cases. Those stay
 * hand-written in index.html — they cannot be summarised safely by a script.
 *
 * Free-plan budget (per run, every 30 min): at most ~25 subrequests, and one
 * KV write only when something changed. Profiles are re-checked every
 * REFRESH_MS, a few at a time.
 */

const UA = { 'User-Agent': 'WRLD_NEWS/1.0 (https://github.com/Charloooot/My-News)' };
const DAY = 86400e3;
const REFRESH_MS = 3 * DAY;        // facts re-checked this often
const DISCOVER_MS = 3 * 3600e3;    // feeds scanned for new names this often
const FORGET_MS = 45 * DAY;        // an automatic profile nobody mentions for this long is dropped
const REJECT_MS = 14 * DAY;        // a name Wikidata could not match is retried after this
const MIN_ARTICLES = 4;            // articles (48 h) naming someone before they get a profile
const MAX_LOOKUPS = 4;             // new names resolved per desk and run
const MAX_REFRESH = 15;            // profiles refreshed per desk and run
const MAX_SUMMARIES = 5;           // Wikipedia leads fetched per desk and run

// Capitalised words that start non-person bigrams (same lists as index.html).
const FR_STOP = new Set(('Assemblee Conseil Front Rassemblement Parti Union Gouvernement Premier Ministre President Presidente Senat Paris France ' +
  'Nouvelle Nouveau Haute Haut Cour Garde Projet Loi Elysee Matignon Europe Etats Moyen Proche Saint Sainte Notre Le La Les Un Une Des Du De En Au Aux ' +
  'Pour Avec Sans Sur Dans Apres Avant Selon Comment Pourquoi Quand Qui Que Quoi Ce Cette Ces Il Elle Ils Elles On Nous Vous Budget Direct Video Info ' +
  'Infos Politique Municipales Presidentielle Legislatives Sondage Republique Republicains Ecologistes Socialistes Insoumis Renaissance Horizons ' +
  'Reconquete Mairie Ville Grand Grande Etat Defense Interieur Justice Sante Education Economie Travail Culture Agriculture Bercy Lycees Colere ' +
  'Hauts Bouches Seine Val Pays Ile Cote Alpes Corse Outre Nouvelle-Caledonie Mayotte Guadeloupe Martinique Reunion Guyane Nationale Armee ' +
  'Jeux Coupe Tour Prix Journal Monde Figaro Liberation Express Point Echos Media Mediapart Radio Tele Canal Chaine BFM LCI CNews TF1 France2 ' +
  'Par By Selon Etats-Unis Royaume-Uni Union Europeenne Commission Banque Caisse Societe Generale Air Total Orange Fete Noel Pacs Black Friday').split(' '));
const US_STOP = new Set(('White House Senate Congress Supreme Court Department Justice State States United America American Americans New York Los Angeles San North South East West ' +
  'Democrats Democrat Democratic Republicans Republican President Vice Speaker Secretary Sen Rep Gov Governor Mayor Judge Attorney General Federal Reserve National Guard Security ' +
  'Homeland Pentagon Capitol Oval Office Fox News Washington Post Times Politico Hill Press Associated Trump Administration Party Freedom Caucus Election Day Midterm Midterms Big Beautiful Bill ' +
  'The This That These Those What When Where Why How Who After Before From With Here Live Updates Watch Opinion Analysis Breaking Monday Tuesday Wednesday Thursday Friday Saturday Sunday ' +
  'Decision Desk Minority Majority Leader Whip January February March April May June July August September October November December District Columbia Texas California Florida Ohio Virginia Carolina Dakota Jersey Hampshire Mexico').split(' '));

const DESKS = {
  fr: {
    lang: 'fr', labels: 'fr,en', wiki: 'fr', country: 'Q142', feed: 'fr:latest', stop: FR_STOP, polls: true,
    seeds: {
      'Emmanuel Macron': 'Q3052772', 'Sébastien Lecornu': 'Q20089181', 'Marine Le Pen': 'Q12927', 'Jordan Bardella': 'Q40655898',
      'Jean-Luc Mélenchon': 'Q5829', 'Édouard Philippe': 'Q3579995', 'Gabriel Attal': 'Q30339350', 'Bruno Retailleau': 'Q2926942',
      'François Bayrou': 'Q12963', 'Gérald Darmanin': 'Q3123610', 'Rachida Dati': 'Q27182', 'Laurent Wauquiez': 'Q984375',
      'David Lisnard': 'Q3018298', 'Éric Ciotti': 'Q1844180', 'Éric Zemmour': 'Q288477', 'Olivier Faure': 'Q3351018',
      'Raphaël Glucksmann': 'Q556149', 'Marine Tondelier': 'Q29917987', 'François Ruffin': 'Q3085763', 'François Hollande': 'Q157',
      'Nicolas Sarkozy': 'Q329',
    },
  },
  us: {
    lang: 'en', labels: 'en', wiki: 'en', country: 'Q30', feed: 'us:latest', stop: US_STOP, polls: false,
    seeds: {
      'Donald Trump': 'Q22686', 'JD Vance': 'Q28935729', 'Marco Rubio': 'Q324546', 'Pete Hegseth': 'Q7172014',
      'Robert F. Kennedy Jr.': 'Q1352872', 'Mike Johnson': 'Q19880665', 'John Thune': 'Q462981', 'Hakeem Jeffries': 'Q5640425',
      'Chuck Schumer': 'Q380900', 'Kamala Harris': 'Q10853588', 'Gavin Newsom': 'Q461391', 'Alexandria Ocasio-Cortez': 'Q55223040',
      'Bernie Sanders': 'Q359442', 'Zohran Mamdani': 'Q28034971', 'Ron DeSantis': 'Q3105215', 'Pete Buttigieg': 'Q7173106',
      'Elon Musk': 'Q317521',
    },
  },
};

const deaccent = (s) => s.normalize('NFD').replace(/\p{M}/gu, '');
const norm = (s) => deaccent(s).toLowerCase().trim();

// ── Names in the news ──────────────────────────────────────────────────────
// "Prénom Nom" bigrams (plus "Marine Le Pen", "Dominique de Villepin"),
// counted once per article. Bylines ("Par Anne Dupont") are skipped.
const NAME_TOKEN = /^\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)?$/u;
const PARTICLES = new Set(['Le', 'La', 'De', 'de', 'du', 'Du']);
export function namesInArticles(articles, stop) {
  const isName = (w) => w && NAME_TOKEN.test(w) && !stop.has(deaccent(w));
  const counts = new Map();
  for (const a of articles) {
    const text = (a.title || '') + '. ' + (a.desc || '');
    const words = text.split(/[\s,;:!?«»"“”()\[\]]+/).map(w => w.replace(/[.'’]+$/, ''));
    const seen = new Set();
    for (let i = 0; i < words.length - 1; i++) {
      if (words[i - 1] === 'Par' || words[i - 1] === 'par' || words[i - 1] === 'By') continue;
      const [x, y, z] = [words[i], words[i + 1], words[i + 2]];
      if (!isName(x)) continue;
      let name = null;
      if (PARTICLES.has(y) && z && NAME_TOKEN.test(z)) name = `${x} ${y} ${z}`;
      else if (isName(y)) name = `${x} ${y}`;
      if (name && !seen.has(name)) { seen.add(name); counts.set(name, (counts.get(name) || 0) + 1); }
    }
  }
  return counts;
}

// ── Wikidata / Wikipedia ───────────────────────────────────────────────────
async function getJson(url, accept = 'application/json') {
  const r = await fetch(url, { headers: { ...UA, Accept: accept }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).host} http ${r.status}`);
  return r.json();
}
async function sparql(query) {
  const j = await getJson('https://query.wikidata.org/sparql?query=' + encodeURIComponent(query), 'application/sparql-results+json');
  return j.results.bindings;
}
const qid = (uri) => uri.split('/').pop();
const val = (b, k) => b[k]?.value;

// Items whose label or alias is exactly this name (a prefix match is not enough).
async function searchName(name, lang) {
  const j = await getJson(`https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&type=item&limit=5` +
    `&language=${lang}&uselang=${lang}&search=${encodeURIComponent(name)}`);
  return (j.search || []).filter(x => ['label', 'alias'].includes(x.match?.type) && norm(x.match.text) === norm(name)).map(x => x.id);
}

// Which of these items are people of this country, and which are politicians.
async function classify(ids, country) {
  if (!ids.length) return new Map();
  const rows = await sparql(`SELECT ?item ?pol WHERE { VALUES ?item { ${ids.map(i => 'wd:' + i).join(' ')} }
    ?item wdt:P31 wd:Q5 ; wdt:P27 wd:${country} .
    BIND(EXISTS { ?item wdt:P39 [] } || EXISTS { ?item wdt:P102 [] } || EXISTS { ?item wdt:P106 wd:Q82955 } AS ?pol) }`);
  return new Map(rows.map(b => [qid(val(b, 'item')), val(b, 'pol') === 'true']));
}

// Wikidata time + precision → '2014', '2014-03' or '2014-03-23'.
function wdDate(time, precision) {
  if (!time) return null;
  const p = Number(precision) || 11;
  const d = time.replace(/^\+/, '').slice(0, 10);
  return p >= 11 ? d : p === 10 ? d.slice(0, 7) : d.slice(0, 4);
}

async function fetchFacts(entries, desk) {
  const values = entries.map(e => 'wd:' + e.qid).join(' ');
  const label = `SERVICE wikibase:label { bd:serviceParam wikibase:language "${desk.labels}". }`;
  // Statement start/end dates with their precision (year, month or day).
  const dates = `OPTIONAL { ?st pqv:P580 ?sv . ?sv wikibase:timeValue ?start ; wikibase:timePrecision ?sp }
      OPTIONAL { ?st pqv:P582 ?ev . ?ev wikibase:timeValue ?end ; wikibase:timePrecision ?ep }`;
  const live = `?st wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank)`;
  // Three small queries: one UNION over every statement type with the rank
  // filter outside the branches makes the query service time out.
  const [heads, offices, other] = await Promise.all([
    sparql(`SELECT ?item ?itemLabel ?itemDescription ?birth ?bp ?placeLabel ?article WHERE { VALUES ?item { ${values} }
      OPTIONAL { ?item p:P569/psv:P569 [ wikibase:timeValue ?birth ; wikibase:timePrecision ?bp ] }
      OPTIONAL { ?item wdt:P19 ?place }
      OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://${desk.wiki}.wikipedia.org/> }
      ${label} }`),
    sparql(`SELECT ?item ?kind ?vLabel ?dLabel ?oLabel ?start ?sp ?end ?ep WHERE { VALUES ?item { ${values} }
      ?item p:P39 ?st . ?st ps:P39 ?v . ${live} BIND("pos" AS ?kind)
      OPTIONAL { ?st pq:P768 ?d } OPTIONAL { ?st pq:P642 ?o }
      ${dates}
      ${label} }`),
    sparql(`SELECT ?item ?kind ?vLabel ?start ?sp ?end ?ep WHERE { VALUES ?item { ${values} }
      { ?item p:P102 ?st . ?st ps:P102 ?v . ${live} BIND("party" AS ?kind) ${dates} }
      UNION { ?item wdt:P69 ?v . BIND("edu" AS ?kind) }
      ${label} }`),
  ]);
  const stmts = offices.concat(other);
  // An unlabelled item comes back as its bare Q-id: useless on screen.
  const named = (s) => s && !/^Q\d+$/.test(s) ? s : null;
  const byId = new Map(entries.map(e => [e.qid, { pos: new Map(), parties: [], edu: new Set(), head: null }]));
  for (const b of heads) {
    const acc = byId.get(qid(val(b, 'item')));
    if (acc && !acc.head) acc.head = b;
  }
  for (const b of stmts) {
    const acc = byId.get(qid(val(b, 'item')));
    const v = named(val(b, 'vLabel'));
    if (!acc || !v) continue;
    const start = wdDate(val(b, 'start'), val(b, 'sp')), end = wdDate(val(b, 'end'), val(b, 'ep'));
    if (val(b, 'kind') === 'edu') acc.edu.add(v);
    else if (val(b, 'kind') === 'party') acc.parties.push({ label: v, start, end });
    else {
      const where = named(val(b, 'dLabel')) || named(val(b, 'oLabel'));
      const key = `${v}|${where || ''}|${start || ''}`;
      if (!acc.pos.has(key)) acc.pos.set(key, { label: v, where, start, end });
    }
  }
  for (const e of entries) {
    const acc = byId.get(e.qid), h = acc.head;
    if (!h) continue;            // item gone or merged: keep the old facts
    e.name = named(val(h, 'itemLabel')) || e.name || e.key;
    e.desc = val(h, 'itemDescription') || null;
    e.born = wdDate(val(h, 'birth'), val(h, 'bp'));
    e.birthPlace = named(val(h, 'placeLabel'));
    e.wiki = val(h, 'article') || null;
    e.education = [...acc.edu].slice(0, 4);
    const current = acc.parties.filter(p => !p.end).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
    e.party = current[0] || null;
    // Undated offices cannot be placed on the timeline; keep the 30 most recent.
    e.positions = [...acc.pos.values()].filter(p => p.start).sort((a, b) => a.start.localeCompare(b.start)).slice(-30);
  }
}

async function fetchSummary(articleUrl) {
  const [origin, title] = articleUrl.split('/wiki/');
  const j = await getJson(`${origin}/api/rest_v1/page/summary/${title}`);
  return (j.extract || '').slice(0, 1500) || null;
}

// ── Discovery ──────────────────────────────────────────────────────────────
async function readJson(env, key) {
  const txt = await env.NEWS.get(key);
  return txt ? JSON.parse(txt) : null;
}

async function discover(env, desk, list, state, now, pollNames) {
  const feed = await readJson(env, desk.feed);
  const counts = namesInArticles(feed?.articles || [], desk.stop);
  const mentionsOf = (n) => counts.get(n) || 0;
  const wanted = new Map();
  if (desk.polls) for (const n of pollNames) wanted.set(n, { via: 'polls', politician: false });
  for (const [n, c] of counts) if (c >= MIN_ARTICLES && !wanted.has(n)) wanted.set(n, { via: 'news', politician: true });

  const byName = new Map();
  for (const e of list) {
    e.mentions = Math.max(mentionsOf(e.key), e.name ? mentionsOf(e.name) : 0);
    byName.set(norm(e.key), e);
    if (e.name) byName.set(norm(e.name), e);
  }
  const todo = [];
  for (const [n, w] of wanted) {
    const e = byName.get(norm(n));
    if (e) { e.lastSeen = now; if (w.via === 'polls' && !e.seed) e.via = 'polls'; }
    else if (!state.rejected[n]) todo.push([n, w]);
  }
  const rank = ([n, w]) => (w.via === 'polls' ? 1e6 : 0) + mentionsOf(n);
  todo.sort((a, b) => rank(b) - rank(a));
  const batch = todo.slice(0, MAX_LOOKUPS);
  if (!batch.length) return;

  const hits = await Promise.all(batch.map(([n]) => searchName(n, desk.lang).catch(() => null)));
  const kinds = await classify([...new Set(hits.flat().filter(Boolean))], desk.country);
  batch.forEach(([n, w], i) => {
    if (!hits[i]) return;                          // search failed: try again next run
    const id = hits[i].find(q => kinds.has(q) && (!w.politician || kinds.get(q)));
    if (!id) { state.rejected[n] = now; return; }
    const known = list.find(e => e.qid === id);    // same person, other spelling
    if (known) { known.lastSeen = now; return; }
    list.push({ key: n, qid: id, seed: false, via: w.via, mentions: mentionsOf(n), firstSeen: now, lastSeen: now, checked: 0 });
  });
}

// ── Entry point ────────────────────────────────────────────────────────────
// Returns { unchanged: true } when there is nothing new, so the caller skips
// the KV write (it only stores results that carry a `count`).
export async function collectFiches(env = {}, previous = null) {
  const started = Date.now(), now = started;
  const prev = previous?.desks ? previous : null;
  const state = { rejected: { ...(prev?._state?.rejected || {}) }, discoveredAt: prev?._state?.discoveredAt || 0 };
  const errors = [];
  let dirty = !prev;

  const desks = {};
  for (const [key, desk] of Object.entries(DESKS)) {
    const list = (prev?.desks?.[key] || []).map(e => ({ ...e }));
    for (const [name, id] of Object.entries(desk.seeds)) {
      const e = list.find(x => x.qid === id);
      if (e) { e.seed = true; e.key = name; e.via = 'seed'; }
      else { list.push({ key: name, qid: id, seed: true, via: 'seed', mentions: 0, firstSeen: now, lastSeen: now, checked: 0 }); dirty = true; }
    }
    desks[key] = list;
  }
  for (const [n, t] of Object.entries(state.rejected)) if (now - t > REJECT_MS) delete state.rejected[n];

  if (env.NEWS && now - state.discoveredAt > DISCOVER_MS) {
    state.discoveredAt = now; dirty = true;
    let pollNames = [];
    try { pollNames = ((await readJson(env, 'polls:latest'))?.fr?.candidates || []).map(c => c.name); }
    catch (e) { errors.push('polls: ' + e.message); }
    for (const [key, desk] of Object.entries(DESKS)) {
      try { await discover(env, desk, desks[key], state, now, pollNames); }
      catch (e) { errors.push(`discover ${key}: ${e.message}`); }
    }
  }

  for (const [key, desk] of Object.entries(DESKS)) {
    const list = desks[key];
    const due = list.filter(e => now - (e.checked || 0) > REFRESH_MS)
      .sort((a, b) => (a.checked || 0) - (b.checked || 0)).slice(0, MAX_REFRESH);
    if (due.length) {
      try { await fetchFacts(due, desk); for (const e of due) e.checked = now; dirty = true; }
      catch (e) { errors.push(`facts ${key}: ${e.message}`); }
    }
    // Hand-written fiches have their own text: only automatic ones need the lead.
    const needText = list.filter(e => !e.seed && e.wiki && now - (e.summaryAt || 0) > REFRESH_MS).slice(0, MAX_SUMMARIES);
    await Promise.all(needText.map(async e => {
      try { e.extract = await fetchSummary(e.wiki); e.summaryAt = now; dirty = true; }
      catch (err) { errors.push(`summary ${e.key}: ${err.message}`); }
    }));
    const kept = list.filter(e => e.seed || now - (e.lastSeen || 0) < FORGET_MS);
    if (kept.length !== list.length) dirty = true;
    desks[key] = kept;
  }

  if (!dirty) return { unchanged: true };
  const count = Object.values(desks).reduce((n, l) => n + l.length, 0);
  // `generated` must stay the first field (worker.js reads it without parsing).
  return { generated: new Date(now).toISOString(), tookMs: Date.now() - started, count, errors, desks, _state: state };
}
