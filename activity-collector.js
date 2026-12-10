/**
 * Country activity for the globe's country view: how long a country has been
 * in the news without a break, when it was last reported, and how many
 * articles a day. Built by the TLE Cron Trigger from the merged world feed
 * (news:latest), so the history outlives the feed's 36 h window.
 *
 * Rule (shown on the page): every article placed in a country resets a 48 h
 * timer; once 48 h pass without one, the streak ends and the next article
 * starts a new one.
 *
 * Places are found with the page's own tables (geo-data.js, generated from
 * index.html), through a word lookup rather than the page's single big regex:
 * compiling that regex alone costs more CPU than the free plan allows.
 * Only articles not seen in an earlier run are read.
 */
import { CENTROIDS, ALIASES, CAPITALS, MAJOR_CITIES, GEO_TERMS, GEO_SINKS, GEO_WEAK, GEO_ACTOR,
  GEO_CONTEXT, GEO_I18N, LOOSE_SCRIPT, deaccent } from './geo-data.js';

const HOUR = 3600e3, DAY = 24 * HOUR;
export const QUIET_AFTER_MS = 48 * HOUR;   // no article for this long ends a streak
const KEEP_DAYS = 30;                      // daily counts kept per country
const FORGET_MS = KEEP_DAYS * DAY;         // a country silent this long is dropped
const SEEN_DAYS = 3;                       // article hashes kept (the feed spans 36 h)
// Articles read per run (oldest first). A normal run sees about 60; the
// first one sees the whole feed and catches up over a few runs instead of
// overrunning the free plan's CPU limit.
const MAX_PER_RUN = 120;

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
function gdeltMs(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN;
}
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

// Same entries, order and weights as buildGazetteer() in index.html.
let TERMS = null;
function terms() {
  if (TERMS) return TERMS;
  const map = new Map(), stems = new Map();
  const add = (term, country, city = null) => {
    const k = deaccent(term);
    if (!k || map.has(k)) return;
    map.set(k, { country, city, w: GEO_WEAK.has(term) ? 0.35 : GEO_ACTOR.has(term) ? 0.6 : 1 });
  };
  for (const s of GEO_SINKS) map.set(deaccent(s), { country: null });
  for (const country of Object.keys(CENTROIDS)) add(country, country);
  for (const [country, list] of Object.entries(MAJOR_CITIES)) for (const [city] of list) add(city, country, city);
  for (const [country, [city]] of Object.entries(CAPITALS)) if (city !== country) add(city, country, city);
  for (const [country, list] of Object.entries(GEO_TERMS)) for (const t of list.split('|')) add(t, country);
  for (const [alias, country] of Object.entries(ALIASES)) if (CENTROIDS[country]) add(alias, country);
  for (const [country, list] of Object.entries(GEO_I18N)) {
    for (const raw of list.split('|')) {
      if (LOOSE_SCRIPT.test(raw)) continue;          // scripts without spaces: not reachable by word lookup
      const k = deaccent(raw.replace(/^~|\*$/g, ''));
      if (map.has(k)) continue;
      const entry = { country, city: null, w: raw.startsWith('~') ? 0.6 : 1 };
      if (raw.endsWith('*')) { const p = k.slice(0, 2); (stems.get(p) || stems.set(p, []).get(p)).push([k, entry]); }
      else map.set(k, entry);
    }
  }
  let longest = 1;
  for (const k of map.keys()) longest = Math.max(longest, k.split(' ').length);
  return (TERMS = { map, stems, longest });
}

// Place names in a text, longest phrase first ("South Korea" before "Korea").
const WORD = /[\p{L}\p{N}]+(?:[.'’&-][\p{L}\p{N}]+)*\.?/gu;
function* placesIn(text, T) {
  const words = deaccent(text).match(WORD) || [];
  for (let i = 0; i < words.length; i++) {
    let hit = null;
    for (let n = Math.min(T.longest, words.length - i); n >= 1 && !hit; n--) {
      const phrase = words.slice(i, i + n).join(' ');
      const key = T.map.has(phrase) ? phrase : phrase.endsWith('.') && T.map.has(phrase.slice(0, -1)) ? phrase.slice(0, -1) : null;
      if (key) { hit = [key, T.map.get(key)]; i += n - 1; }
    }
    if (!hit) for (const [stem, entry] of T.stems.get(words[i].slice(0, 2)) || []) if (words[i].startsWith(stem)) { hit = [stem, entry]; break; }
    if (hit) yield hit;
  }
}

// The country an article is about, scored like locateArticle() in index.html
// (without its outlet-country fallback: an unplaced article is skipped).
export function placeArticle(a) {
  const T = terms(), score = new Map();
  const bump = (c, w) => score.set(c, (score.get(c) || 0) + w);
  const scan = (text, weight) => {
    if (!text) return;
    let first = true;
    for (const [term, hit] of placesIn(text, T)) {
      if (!hit.country) continue;
      let country = hit.country;
      const ctx = GEO_CONTEXT[term];
      if (ctx && (ctx.when.test(a.title || '') || ctx.when.test(a.desc || ''))) { if (!ctx.to) continue; country = ctx.to; }
      bump(country, weight * hit.w + (first && hit.w === 1 ? weight * 0.34 : 0));
      first = false;
    }
  };
  scan(a.title, 3);
  scan(a.titleOrig, 3);
  scan(a.desc, 1);
  const hint = a.countryHint && (CENTROIDS[a.countryHint] ? a.countryHint : ALIASES[a.countryHint]);
  if (hint && CENTROIDS[hint]) bump(hint, 10);
  let best = null, top = 0;
  for (const [c, s] of score) if (s > top) { best = c; top = s; }
  return top >= 1 ? best : null;
}

export async function collectActivity(env = {}, previous = null) {
  const started = Date.now(), now = started;
  if (!env.NEWS) return { unchanged: true };
  const txt = await env.NEWS.get('news:latest');
  const feed = txt ? JSON.parse(txt) : null;
  if (!feed?.articles?.length) return { unchanged: true };

  const countries = structuredClone(previous?.countries || {});
  const liveDays = new Set(Array.from({ length: SEEN_DAYS }, (_, i) => dayKey(now - i * DAY)));
  const seen = Object.fromEntries(Object.entries(previous?._seen || {}).filter(([d]) => liveDays.has(d)).map(([d, l]) => [d, new Set(l)]));

  // New articles only, oldest first, so streaks are walked in time order.
  const fresh = [];
  for (const a of feed.articles) {
    if ((a.tags || []).includes('markets')) continue;      // same rule as the globe
    const t = gdeltMs(a.seendate);
    if (!Number.isFinite(t) || t > now + HOUR) continue;
    const d = dayKey(t);
    if (!liveDays.has(d)) continue;
    const h = hash(String(a.url || a.title));
    if (seen[d]?.has(h)) continue;
    fresh.push([t, a, d, h]);
  }
  if (!fresh.length && previous) return { unchanged: true };
  fresh.sort((x, y) => x[0] - y[0]);
  fresh.length = Math.min(fresh.length, MAX_PER_RUN);
  for (const [, , d, h] of fresh) (seen[d] || (seen[d] = new Set())).add(h);

  let placed = 0;
  for (const [t, a] of fresh) {
    const c = placeArticle(a);
    if (!c) continue;
    placed++;
    const r = countries[c] || (countries[c] = { since: t, last: t, days: {} });
    if (t > r.last) { if (t - r.last > QUIET_AFTER_MS) r.since = t; r.last = t; }
    else if (t < r.since && r.since - t <= QUIET_AFTER_MS) r.since = t;   // a late article from just before
    const d = dayKey(t);
    r.days[d] = (r.days[d] || 0) + 1;
  }

  const keep = new Set(Array.from({ length: KEEP_DAYS }, (_, i) => dayKey(now - i * DAY)));
  for (const [c, r] of Object.entries(countries)) {
    if (now - r.last > FORGET_MS) { delete countries[c]; continue; }
    for (const d of Object.keys(r.days)) if (!keep.has(d)) delete r.days[d];
  }

  // `generated` must stay the first field (worker.js reads it without parsing).
  return {
    generated: new Date(now).toISOString(), tookMs: Date.now() - started,
    count: Object.keys(countries).length, read: fresh.length, placed,
    trackingSince: previous?.trackingSince || new Date(now).toISOString(),
    quietAfterH: QUIET_AFTER_MS / HOUR,
    countries,
    _seen: Object.fromEntries(Object.entries(seen).map(([d, s]) => [d, [...s]])),
  };
}
