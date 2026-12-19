// LOCAL tab: search a French commune → 3D holographic view of its territory,
// incidents (red) and projects (green) of the last 30 days, 12-month archives.
// Loaded on demand by index.html (dynamic import) the first time the tab opens.
import { holoMapStyle, periodOf, inPeriod, communeStats, timelineBuckets, monthsToFetch, extractStreet, pickBanResult, extractLandmarks, pickNominatim, wheelIntent, pinLabel, declutter, communeToFocus, markerPlan, communeNames } from './local-core.js';

const GEO = 'https://geo.api.gouv.fr';
const MONTHS_LONG = ['JANVIER', 'FÉVRIER', 'MARS', 'AVRIL', 'MAI', 'JUIN', 'JUILLET', 'AOÛT', 'SEPTEMBRE', 'OCTOBRE', 'NOVEMBRE', 'DÉCEMBRE'];
const PRECISE = new Set(['address', 'street', 'landmark']);
const phone = () => matchMedia('(max-width: 760px)').matches;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let ctx = null;          // { root, apiBase, loadMapLibre }
let ml = null, map = null, mapReady = null;
let gen = 0;             // bumps on every new search; stale results are dropped
let open = false;
let S = null;            // { state, searched, view, sel } — null while a search loads
let MARKERS = [];        // every marker on the map (signals, halos, cards), whatever search drew them
let filling = 0;         // generation of the running backfill loop (0 = none)
let rotating = false, lastT = 0;

// Before any search the tab shows Paris in 3D, slowly turning: scenery only,
// no articles and no call to the Worker.
const PARIS_VIEW = { center: [2.3376, 48.8606], zoom: 15.3, pitch: 62, bearing: -25 };
export function openLocal(root, opts) {
  open = true;
  const first = !ctx;
  if (first) { ctx = { root, ...opts }; injectCss(); buildShell(); }
  if (map) map.resize();
  if (S && filling !== gen) fillLoop(gen);
  if (first) ensureMap(PARIS_VIEW.center).then(m => {
    if (S || gen) return;                // a search already took over
    m.jumpTo(PARIS_VIEW);
    rotating = true; lastT = 0; requestAnimationFrame(spin);
  }).catch(() => { /* the hint still invites a search */ });
  else if (!S && !gen && map) { rotating = true; lastT = 0; requestAnimationFrame(spin); }
}
export function closeLocal() {
  open = false;
  rotating = false;
  ctx?.root.querySelector('#lcRot')?.classList.remove('on');
}

// ── Shell and search ────────────────────────────────────────────────────────
function buildShell() {
  ctx.root.innerHTML = `
    <div id="lcMap"></div><div class="lc-scan"></div><div class="lc-vig"></div>
    <div class="lc-top">
      <div class="lc-search"><input id="lcQ" placeholder="Commune… (ex : Balma)" autocomplete="off" spellcheck="false" aria-label="Rechercher une commune"><div id="lcSug" role="listbox"></div></div>
      <div class="lc-brand" id="lcBrand"></div>
      <div class="lc-ctrl" id="lcCtrl" hidden>
        <button data-v="commune">COMMUNE</button><button data-v="rue">RUE</button><button data-v="agglo">AGGLOMÉRATION</button><button id="lcRot">⟳ ROTATION</button>
      </div>
    </div>
    <div class="lc-hint" id="lcHint">Cherchez une commune française pour voir ses <b class="r">incidents</b> et ses <b class="g">projets</b> des 30 derniers jours.</div>
    <div class="lc-banner" id="lcBanner" hidden></div>
    <div class="lc-panel" id="lcPanel" hidden></div>
    <div class="lc-tl" id="lcTl" hidden></div>`;
  const q = $('#lcQ'), sug = $('#lcSug');
  let t, lastQ = '';
  q.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const v = q.value.trim();
      if (v.length < 2) { sug.innerHTML = ''; return; }
      lastQ = v;
      try {
        const r = await fetch(`${GEO}/communes?nom=${encodeURIComponent(v)}&fields=nom,code,codeDepartement,population,centre&boost=population&limit=6`);
        const list = await r.json();
        if (q.value.trim() !== lastQ) return;
        sug.innerHTML = list.map((c, i) => `<button role="option" data-i="${i}">${esc(c.nom)} <span>(${esc(c.codeDepartement)})</span></button>`).join('')
          || '<div class="lc-none">Aucune commune</div>';
        sug.querySelectorAll('button').forEach(b => b.addEventListener('click', () => pick(list[+b.dataset.i])));
        sug._list = list;
      } catch { sug.innerHTML = '<div class="lc-none">Recherche indisponible</div>'; }
    }, 250);
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && sug._list?.[0]) pick(sug._list[0]); if (e.key === 'Escape') sug.innerHTML = ''; });
  const pick = (c) => { sug.innerHTML = ''; q.value = `${c.nom} (${c.codeDepartement})`; q.blur(); search(c); };
  ctx.root.querySelectorAll('#lcCtrl [data-v]').forEach(b => b.addEventListener('click', () => camera(b.dataset.v)));
  $('#lcRot').addEventListener('click', () => { rotating = !rotating; $('#lcRot').classList.toggle('on', rotating); lastT = 0; if (rotating) requestAnimationFrame(spin); });
}
const $ = (sel) => ctx.root.querySelector(sel);

// ── Map ─────────────────────────────────────────────────────────────────────
function ensureMap(center) {
  if (mapReady) return mapReady;
  mapReady = ctx.loadMapLibre().then(lib => new Promise((resolve) => {
    ml = lib;
    map = new ml.Map({ container: $('#lcMap'), style: holoMapStyle({ glyphs: true }), center, zoom: 11, pitch: 45, maxPitch: 80, antialias: true, attributionControl: false });
    map.addControl(new ml.AttributionControl({ compact: true, customAttribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · communes : geo.api.gouv.fr' }), 'bottom-right');
    map.on('mousedown', stopSpin); map.on('touchstart', stopSpin);
    map.on('move', scheduleDeclutter);
    map.touchZoomRotate.enable(); map.touchPitch.enable(); map.dragRotate.enable();
    bindTrackpad($('#lcMap'));
    map.on('load', () => {
      map.addSource('lc-communes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'lc-fill', type: 'fill', source: 'lc-communes', paint: { 'fill-color': '#00f0ff', 'fill-opacity': 0.015 } }, 'bld-foot');
      map.addLayer({ id: 'lc-glow', type: 'line', source: 'lc-communes', paint: { 'line-color': '#00f0ff', 'line-blur': 6, 'line-width': 7, 'line-opacity': 0.3 } });
      map.addLayer({ id: 'lc-line', type: 'line', source: 'lc-communes', paint: { 'line-color': '#bff9ff', 'line-width': 1.4, 'line-opacity': 0.75, 'line-dasharray': [3, 2] } });
      // The name of every commune one can click; the focused one brighter.
      map.addSource('lc-names', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'lc-names', type: 'symbol', source: 'lc-names',
        layout: { 'text-field': ['get', 'nom'], 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase',
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, ['case', ['get', 'sel'], 12, 9.5], 14, ['case', ['get', 'sel'], 15, 12]],
          'text-letter-spacing': 0.14, 'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-max-width': 10, 'text-padding': 6,
          'symbol-sort-key': ['get', 'rank'] },
        paint: { 'text-color': ['case', ['get', 'sel'], '#eaffff', 'rgba(0,240,255,0.78)'], 'text-halo-color': 'rgba(2,6,14,0.92)', 'text-halo-width': 1.6, 'text-halo-blur': 0.4 } });
      map.on('click', 'lc-names', (e) => { if (S) { const code = communeToFocus(e.features, S.state.communes.map(c => c.code), S.sel); if (code) selectCommune(code); } });
      map.on('mouseenter', 'lc-names', (e) => { map.getCanvas().style.cursor = S && communeToFocus(e.features, S.state.communes.map(c => c.code), S.sel) ? 'pointer' : ''; });
      map.on('mouseleave', 'lc-names', () => { map.getCanvas().style.cursor = ''; });
      // Zoomed out, a click on another commune of the territory focuses it.
      map.on('click', 'lc-fill', (e) => { if (S) { const code = communeToFocus(e.features, S.state.communes.map(c => c.code), S.sel); if (code) selectCommune(code); } });
      map.on('mousemove', 'lc-fill', (e) => { map.getCanvas().style.cursor = S && communeToFocus(e.features, S.state.communes.map(c => c.code), S.sel) ? 'pointer' : ''; });
      map.on('mouseleave', 'lc-fill', () => { map.getCanvas().style.cursor = ''; });
      resolve(map);
    });
  }));
  return mapReady;
}
// Trackpad: pinch zooms (MapLibre), a two-finger swipe turns (sideways) and
// tilts (up/down); Safari's two-finger rotation turns too. Listeners sit on
// the map's container in the capture phase, so a swipe never reaches
// MapLibre's wheel zoom. Touch screens keep MapLibre's own gestures: pinch,
// two-finger twist to turn, two fingers up/down to tilt.
function bindTrackpad(el) {
  let latchUntil = 0;
  el.addEventListener('wheel', (e) => {
    const now = performance.now();
    if (wheelIntent(e, now < latchUntil) !== 'orbit') return;
    e.preventDefault(); e.stopPropagation();
    latchUntil = now + 250;
    stopSpin();
    map.jumpTo({ bearing: map.getBearing() - e.deltaX * 0.3, pitch: Math.max(0, Math.min(80, map.getPitch() + e.deltaY * 0.25)) });
  }, { capture: true, passive: false });
  let g = null;   // Safari gesture events (trackpad pinch/rotate)
  el.addEventListener('gesturestart', (e) => { e.preventDefault(); g = { bearing: map.getBearing(), zoom: map.getZoom() }; });
  el.addEventListener('gesturechange', (e) => {
    if (!g) return;
    e.preventDefault(); stopSpin();
    map.jumpTo({ bearing: g.bearing - e.rotation, zoom: Math.max(2, Math.min(19, g.zoom + Math.log2(e.scale))) });
  });
  el.addEventListener('gestureend', (e) => { e.preventDefault(); g = null; });
}
function styleCommunes(searched, inTerritory) {
  const isSel = ['==', ['get', 'code'], searched];
  const inT = ['in', ['get', 'code'], ['literal', inTerritory]];
  map.setPaintProperty('lc-fill', 'fill-opacity', ['case', isSel, 0.07, inT, 0.015, 0]);
  map.setPaintProperty('lc-glow', 'line-width', ['case', isSel, 12, 7]);
  map.setPaintProperty('lc-glow', 'line-opacity', ['case', isSel, 0.6, inT, 0.3, 0.08]);
  map.setPaintProperty('lc-line', 'line-width', ['case', isSel, 2.6, 1.4]);
  map.setPaintProperty('lc-line', 'line-opacity', ['case', isSel, 1, inT, 0.75, 0.2]);
}
function bounds(communes) {
  const lons = communes.map(c => c.centre[0]), lats = communes.map(c => c.centre[1]);
  return [[Math.min(...lons) - 0.03, Math.min(...lats) - 0.03], [Math.max(...lons) + 0.03, Math.max(...lats) + 0.03]];
}
// The focus moves to another commune: outline, cards, panel and camera follow.
function setNames() {
  const src = map?.getSource('lc-names');
  if (src) src.setData(S ? communeNames(S.state.communes, S.sel) : { type: 'FeatureCollection', features: [] });
}
function selectCommune(code) {
  if (!S) return;
  S.sel = code;
  stopSpin();
  if (map.getSource('lc-communes')) styleCommunes(code, S.state.communes.map(x => x.code));
  setNames();
  render();
  camera('commune');
}
function camera(v) {
  if (!S || !map) return;
  const c = S.state.communes.find(x => x.code === S.sel) || S.searched;
  if (v === 'agglo') map.fitBounds(bounds(S.state.communes), { pitch: 45, bearing: 0, duration: 2200, padding: 40 });
  else map.flyTo({ center: c.centre, zoom: v === 'rue' ? 17.2 : 14.6, pitch: v === 'rue' ? 68 : 60, bearing: v === 'rue' ? -28 : -20, duration: 2400 });
}
function stopSpin() { rotating = false; ctx?.root.querySelector('#lcRot')?.classList.remove('on'); }
function spin(t) { if (!rotating || !open) return; if (lastT) map.setBearing(map.getBearing() + (t - lastT) * 0.004); lastT = t; requestAnimationFrame(spin); }

// ── Search → territory ──────────────────────────────────────────────────────
async function search(c) {
  const my = ++gen;               // the Paris scenery keeps turning while the articles load
  filling = 0;
  S = null;                       // the old territory can't be rendered or filled any more
  clearMarkers();
  setNames();
  $('#lcTl').hidden = true; $('#lcBanner').hidden = true; $('#lcCtrl').hidden = true;
  $('#lcHint').hidden = true;
  showPanel(`<div class="lc-k">CHARGEMENT…</div><h3>${esc(c.nom)}</h3><div class="lc-k">Collecte des articles des 30 derniers jours.</div>`);
  const centre = c.centre?.coordinates || [2.35, 46.6];
  let state;
  try {
    const [, r] = await Promise.all([ensureMap(centre), fetch(`${ctx.apiBase}/local?commune=${c.code}`)]);
    if (!r.ok) throw new Error('http ' + r.status);
    state = await r.json();
  } catch {
    if (my !== gen) return;
    showPanel(`<div class="lc-k">${esc(c.nom.toUpperCase())}</div><h3>Collecte indisponible pour le moment</h3><button class="lc-btn" id="lcRetry">RÉESSAYER</button>`);
    $('#lcRetry').addEventListener('click', () => search(c));
    return;
  }
  if (my !== gen) return;
  const searched = state.communes.find(x => x.code === c.code) || { code: c.code, nom: c.nom, centre };
  state.months = state.months || {};
  S = { state, searched, view: { mode: 'recent' }, sel: c.code };
  $('#lcBrand').innerHTML = `<span class="lc-k">LOCAL // </span><b>${esc(state.name.toUpperCase())}</b><br><span class="lc-k">${state.communes.length} COMMUNE${state.communes.length > 1 ? 'S' : ''} · RECHERCHE « ${esc(c.nom.toUpperCase())} »</span>`;
  $('#lcCtrl').hidden = false;
  loadContours(state, c.code, my);
  setNames();
  stopSpin();                     // articles are here: leave the Paris scenery
  map.fitBounds(bounds(state.communes), { pitch: 45, bearing: 0, duration: 1800, padding: 40 });
  setTimeout(() => { if (my === gen) camera('commune'); }, 2000);
  render();
  fillLoop(my);
}
async function loadContours(state, searchedCode, my) {
  try {
    const url = state.epci
      ? `${GEO}/communes?codeEpci=${state.epci}&format=geojson&geometry=contour&fields=nom,code`
      : `${GEO}/communes/${searchedCode}?format=geojson&geometry=contour&fields=nom,code`;
    const gj = await (await fetch(url)).json();
    if (my !== gen) return;
    map.getSource('lc-communes').setData(gj);
    styleCommunes(searchedCode, state.communes.map(x => x.code));
  } catch { /* outlines are decoration: signals still show */ }
}

// ── Archives backfill: one month at a time, newest first ────────────────────
async function fillLoop(my) {
  const s = S;                    // this loop only ever fills the search it started for
  if (!s || filling === my) return;
  filling = my;
  const retried = new Set();
  const alive = () => my === gen && S === s && open;
  for (;;) {
    if (!alive()) { if (filling === my) filling = 0; return; }
    const todo = monthsToFetch(s.state.months, Date.now()).filter(m => s.state.months[m] !== 'partial' || !retried.has(m));
    if (!todo.length) break;
    const month = todo[0];
    let res = null;
    try {
      const r = await fetch(`${ctx.apiBase}/local/fill?commune=${s.searched.code}&month=${month}`);
      if (r.ok) res = await r.json();
    } catch { /* counted as partial */ }
    if (my !== gen || S !== s) return;
    s.state.months[month] = res?.status === 'done' ? 'done' : 'partial';
    retried.add(month);
    const got = res?.articles || res?.added || [];   // /local/fill sends the whole month
    if (got.length) {
      const byId = new Map(s.state.articles.map(a => [a.id, a]));
      let changed = false;
      for (const a of got) if (!byId.has(a.id)) { byId.set(a.id, a); changed = true; }
      s.state.articles = [...byId.values()];
      const p = periodOf(s.view, Date.now());
      const touches = changed && got.some(a => { const t = Date.parse(a.date); return t >= p.prevFrom && t < p.to; });
      if (touches) render(); else renderTimeline();
    } else renderTimeline();
  }
  if (filling === my) filling = 0;
  renderTimeline();
}

// ── Rendering ───────────────────────────────────────────────────────────────
function clearMarkers() {
  for (const m of MARKERS) m.remove();
  MARKERS = [];
}
function render() {
  if (!S) return;
  clearMarkers();
  const now = Date.now();
  const period = periodOf(S.view, now);
  const arts = inPeriod(S.state.articles, period);
  // The focused commune shows its exact places; the others are one point each.
  const plan = markerPlan(arts, S.state.communes, S.sel, PRECISE);
  for (const a of plan.pins) MARKERS.push(pin(a));
  for (const h of plan.halos) MARKERS.push(halo(h.list, h.ll));
  const stats = communeStats(S.state.articles, S.state.communes, period);
  const shownCards = phone() ? stats.filter(s => s.code === S.searched.code)
    : [stats.find(s => s.code === S.searched.code), ...stats.filter(s => s.code !== S.searched.code && s.inc + s.pro > 0).slice(0, 5)].filter(Boolean);
  for (const s of shownCards) MARKERS.push(card(s));
  scheduleDeclutter();
  renderPanel(arts);
  renderTimeline();
  const b = $('#lcBanner');
  b.hidden = S.view.mode !== 'month';
  if (!b.hidden) b.innerHTML = `ARCHIVES · ${MONTHS_LONG[+S.view.month.slice(5) - 1]} ${S.view.month.slice(0, 4)} <span>· positions souvent à la commune</span>`;
}
const FAILURES = new Set(['LIQUIDATION', 'REDRESSEMENT', 'SAUVEGARDE', 'FERMETURE']);
// Labels that would overlap on screen: the most important one stays.
let declutterQueued = false;
function scheduleDeclutter() {
  if (declutterQueued) return;
  declutterQueued = true;
  requestAnimationFrame(() => {
    declutterQueued = false;
    const labs = [...document.querySelectorAll('#localStage .lc-sig .lab')];
    const boxes = labs.map(l => { const r = l.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, prio: +l.parentElement.dataset.prio || 0 }; });
    const show = declutter(boxes);
    labs.forEach((l, i) => { l.style.visibility = show.has(i) ? '' : 'hidden'; });
  });
}
function pin(a) {
  const el = document.createElement('div');
  el.className = `lc-sig ${a.kind}`;
  el.innerHTML = `<div class="stem"></div><div class="ring"></div><div class="ring ring2"></div><div class="lab">${esc(pinLabel(a))}</div>`;
  el.dataset.prio = a.kind === 'inc' ? 0 : FAILURES.has(a.sub) ? 1 : 2;
  el.title = a.title;
  el.addEventListener('click', (e) => { e.stopPropagation(); focus(a); });
  return new ml.Marker({ element: el, anchor: 'bottom' }).setLngLat(a.place.ll).addTo(map);
}
function halo(list, ll) {
  const inc = list.filter(a => a.kind === 'inc').length, pro = list.length - inc;
  const el = document.createElement('div');
  const size = Math.min(70, 22 + Math.sqrt(list.length) * 8);
  el.className = `lc-halo ${inc >= pro ? 'inc' : 'pro'}`;
  el.style.width = el.style.height = size + 'px';
  el.innerHTML = `<span>${inc ? `<i class="r">${inc}</i>` : ''}${pro ? `<i class="g">${pro}</i>` : ''}</span>`;
  const c = S.state.communes.find(x => x.code === list[0].commune);
  el.title = `${list[0].commune === S.sel ? list[0].place.label : c?.nom || list[0].place.label} · ${inc} incident${inc > 1 ? 's' : ''}, ${pro} projet${pro > 1 ? 's' : ''}`;
  el.addEventListener('click', (e) => { e.stopPropagation(); if (list[0].commune !== S.sel) selectCommune(list[0].commune); else renderPanel(inPeriod(S.state.articles, periodOf(S.view, Date.now()))); });
  return new ml.Marker({ element: el }).setLngLat(ll).addTo(map);
}
function card(s) {
  const c = S.state.communes.find(x => x.code === s.code);
  const el = document.createElement('div');
  el.className = 'lc-card' + (s.code === S.sel ? ' sel' : '');
  el.innerHTML = `<b>${esc(s.nom.toUpperCase())}</b><br><span class="r">${s.incTrend} ${s.inc} incident${s.inc > 1 ? 's' : ''}</span> · <span class="g">${s.proTrend} ${s.pro} projet${s.pro > 1 ? 's' : ''}</span>`;
  el.addEventListener('click', (e) => { e.stopPropagation(); selectCommune(s.code); });
  return new ml.Marker({ element: el, anchor: 'bottom', offset: [0, -14] }).setLngLat(c.centre).addTo(map);
}
// Clicking an article takes the camera to where it happened. When only the
// commune is known, the article is read (the site's /extract reader), the
// street it names is found with the Base Adresse Nationale, and the pin moves
// there. Never a guess: no street in the text → the commune, and we say so.
const flyTo = (a) => map.flyTo({ center: a.place.ll, zoom: PRECISE.has(a.place.level) ? 17.4 : 14.5, pitch: 68, bearing: map.getBearing(), duration: 2200 });
async function focus(a) {
  S.sel = a.commune;
  const s = S;
  renderPanel(inPeriod(s.state.articles, periodOf(s.view, Date.now())), a.id);
  if (PRECISE.has(a.place.level) || a.locateTried) { flyTo(a); if (!PRECISE.has(a.place.level)) note(a, a.locateNote); return; }
  flyTo(a);
  note(a, 'Recherche du lieu exact dans l’article…');
  a.locateTried = true;
  a.locateNote = await locate(a);
  if (S !== s) return;                       // another search started meanwhile
  if (PRECISE.has(a.place.level)) { render(); renderPanel(inPeriod(s.state.articles, periodOf(s.view, Date.now())), a.id); flyTo(a); }
  else note(a, a.locateNote);
}
// Street first (Base Adresse Nationale), then a named place (OpenStreetMap,
// near the commune). Google News links can't be opened: their title is tried.
async function locate(a) {
  const google = /news\.google\./.test(a.url);
  let text = '';
  if (!google) {
    try { const r = await fetch(`${ctx.apiBase}/extract?url=${encodeURIComponent(a.url)}`); text = r.ok ? await r.text() : ''; }
    catch { /* the title is all we have */ }
  }
  const all = `${a.title}\n${text.slice(0, 6000)}`;
  try {
    const street = extractStreet(all);
    if (street) {
      const hit = pickBanResult(await (await fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(street)}&citycode=${a.commune}&limit=1`)).json());
      if (hit) { a.place = hit; return null; }
    }
    const centre = (S?.state.communes.find(c => c.code === a.commune) || {}).centre || a.place.ll;
    for (const [i, name] of extractLandmarks(all).slice(0, 2).entries()) {
      if (i) await new Promise(r => setTimeout(r, 1100));     // Nominatim: one request per second
      const box = [centre[0] - 0.08, centre[1] + 0.06, centre[0] + 0.08, centre[1] - 0.06].map(x => x.toFixed(4)).join(',');
      const res = await (await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(name)}&format=jsonv2&limit=5&countrycodes=fr&viewbox=${box}&bounded=1`)).json();
      const hit = pickNominatim(res, centre);
      if (hit) { a.place = hit; return null; }
    }
  } catch { return 'Localisation impossible pour le moment : centre de la commune.'; }
  if (google && !text) return 'Lieu exact inconnu : cet article ne peut pas être lu (lien Google News) et son titre ne cite aucun lieu. Centre de la commune.';
  return text || google ? 'L’article ne cite ni rue, ni adresse, ni lieu identifiable : centre de la commune.'
    : 'Article illisible (accès réservé ou bloqué) et titre sans lieu : centre de la commune.';
}
function note(a, text) {
  const el = ctx.root.querySelector(`.lc-it[data-id="${CSS.escape(a.id)}"] .lc-note`);
  if (el) { el.textContent = text || ''; el.hidden = !text; }
}
const ago = (d) => {
  const days = Math.floor((Date.now() - Date.parse(d + 'T12:00:00Z')) / 864e5);
  return days <= 0 ? "aujourd'hui" : days === 1 ? 'hier' : days < 31 ? `il y a ${days} j` : new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
};
function showPanel(html) { const p = $('#lcPanel'); p.hidden = false; p.innerHTML = html; }
function renderPanel(arts, focusId) {
  const c = S.state.communes.find(x => x.code === S.sel) || S.searched;
  const list = arts.filter(a => a.commune === c.code).sort((a, b) => b.date.localeCompare(a.date));
  const when = S.view.mode === 'recent' ? '30 DERNIERS JOURS' : `${MONTHS_LONG[+S.view.month.slice(5) - 1]} ${S.view.month.slice(0, 4)}`;
  const inc = list.filter(a => a.kind === 'inc').length;
  showPanel(`<div class="lc-k">${esc(c.nom.toUpperCase())} · ${when}</div>
    <h3>${inc} incident${inc > 1 ? 's' : ''} · ${list.length - inc} projet${list.length - inc > 1 ? 's' : ''}</h3>
    ${list.map(a => `<div class="lc-it ${a.kind}${a.id === focusId ? ' on' : ''}" data-id="${esc(a.id)}">
        <span class="lc-tag ${a.kind}">${a.kind === 'inc' ? 'INCIDENT' : 'PROJET'}</span>${esc(a.title)}
        <small>${esc(a.srcName || a.src)} · ${ago(a.date)}${PRECISE.has(a.place?.level) ? ` · ${esc(a.place.label)}` : ''} · <a href="${esc(a.url)}" target="_blank" rel="noopener">lire ↗</a></small>
        <small class="lc-note" hidden></small></div>`).join('')
      || `<div class="lc-k lc-emptymsg">Aucun incident ni projet ${S.view.mode === 'recent' ? 'sur les 30 derniers jours' : 'sur ce mois'}.</div>`}`);
  $('#lcPanel').querySelectorAll('.lc-it').forEach(el => el.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const a = S.state.articles.find(x => x.id === el.dataset.id);
    if (a) focus(a);
  }));
}
function renderTimeline() {
  if (!S) return;
  const tl = $('#lcTl');
  tl.hidden = false;
  const now = Date.now();
  const recent = S.view.mode === 'recent';
  const buckets = timelineBuckets(S.state.articles, recent ? { mode: 'recent' } : S.view, now);
  const max = Math.max(1, ...buckets.map(b => b.inc + b.pro));
  const fetched = Object.keys(S.state.months).length;
  const bar = (b) => {
    const h = (n) => n ? Math.max(2, Math.round(n / max * 34)) : 0;
    const pending = !recent && !S.state.months[b.key];
    const on = !recent && b.key === S.view.month;
    return `<div class="m${on ? ' on' : ''}${pending ? ' pend' : ''}" ${recent ? '' : `data-m="${b.key}"`} title="${b.key} · ${b.inc} incidents · ${b.pro} projets"><i class="g" style="height:${h(b.pro)}px"></i><i class="r" style="height:${h(b.inc)}px"></i><span>${b.label}</span></div>`;
  };
  tl.innerHTML = `<div class="lc-tl-side">
      <button class="lc-btn" id="lcMode">${recent ? 'HISTORIQUE' : '30 DERNIERS JOURS'}</button>
      <span class="lc-k">historique : ${Math.min(12, fetched)}/12 mois</span>
    </div><div class="lc-bars${recent ? ' days' : ''}">${buckets.map(bar).join('')}</div>`;
  $('#lcMode').addEventListener('click', () => {
    S.view = recent ? { mode: 'month', month: new Date(now).toISOString().slice(0, 7) } : { mode: 'recent' };
    render();
  });
  tl.querySelectorAll('[data-m]').forEach(el => el.addEventListener('click', () => { S.view = { mode: 'month', month: el.dataset.m }; render(); }));
}

// ── Styles (scoped to the LOCAL stage, injected on first open) ──────────────
function injectCss() {
  const css = document.createElement('style');
  css.textContent = `
  #localStage [hidden] { display: none !important; }
  #localStage #lcMap { position: absolute; inset: 0; }
  #localStage .lc-scan { position: absolute; inset: 0; pointer-events: none; z-index: 1; background: repeating-linear-gradient(0deg, rgba(0,240,255,0.03) 0 1px, transparent 1px 3px); }
  #localStage .lc-vig { position: absolute; inset: 0; pointer-events: none; z-index: 1; background: radial-gradient(ellipse at 50% 45%, transparent 55%, rgba(2,6,14,0.85) 100%); }
  #localStage .lc-k { color: var(--dim); font-size: 9px; letter-spacing: 0.22em; }
  #localStage .lc-top { position: absolute; top: 14px; left: 14px; z-index: 3; display: flex; flex-direction: column; gap: 10px; max-width: min(520px, 60vw); }
  #localStage .lc-search { position: relative; }
  #localStage #lcQ { width: 300px; max-width: 100%; box-sizing: border-box; background: rgba(5,11,24,0.9); border: 1px solid var(--line2); color: var(--paper); font: inherit; font-size: 12px; letter-spacing: 0.06em; padding: 9px 11px; outline: none; }
  #localStage #lcQ:focus { border-color: var(--cyan); box-shadow: 0 0 12px rgba(0,240,255,0.25); }
  #localStage #lcSug { position: absolute; top: 100%; left: 0; width: 300px; max-width: 100%; background: rgba(5,11,24,0.96); border: 1px solid var(--line); border-top: none; }
  #localStage #lcSug button, #localStage .lc-none { display: block; width: 100%; text-align: left; background: none; border: none; color: var(--paper); font: inherit; font-size: 12px; padding: 8px 11px; cursor: pointer; }
  #localStage #lcSug button:hover { background: rgba(0,240,255,0.1); } #localStage #lcSug span, #localStage .lc-none { color: var(--dim); }
  #localStage .lc-brand { font-size: 11px; letter-spacing: 0.14em; } #localStage .lc-brand b { color: var(--cyan); text-shadow: 0 0 10px rgba(0,240,255,0.6); }
  #localStage .lc-ctrl { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }

  #localStage .lc-ctrl button, #localStage .lc-btn { background: rgba(5,11,24,0.82); color: var(--cyan); border: 1px solid var(--line2); font: inherit; font-size: 10px; letter-spacing: 0.16em; padding: 6px 10px; cursor: pointer; }
  #localStage .lc-ctrl button:hover, #localStage .lc-ctrl button.on, #localStage .lc-btn:hover { background: rgba(0,240,255,0.12); }
  #localStage .lc-hint { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 2; max-width: 420px; text-align: center; color: var(--paper); font-size: 12px; line-height: 1.6;
    background: rgba(5,11,24,0.78); border: 1px solid var(--line2); padding: 14px 18px; backdrop-filter: blur(4px); }
  #localStage .r { color: var(--red); } #localStage .g { color: var(--green); }
  #localStage .lc-banner { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); z-index: 3; background: rgba(5,11,24,0.88); border: 1px solid var(--cyan); color: var(--cyan); font-size: 10px; letter-spacing: 0.2em; padding: 6px 12px; }
  #localStage .lc-banner span { color: var(--dim); letter-spacing: 0.08em; }
  #localStage .lc-panel { position: absolute; top: 14px; right: 14px; bottom: 92px; width: min(340px, 38vw); z-index: 3; background: rgba(5,11,24,0.88); border: 1px solid var(--line); padding: 12px; overflow: auto; backdrop-filter: blur(4px); }
  #localStage .lc-panel h3 { margin: 4px 0 10px; font-size: 13px; color: var(--paper); letter-spacing: 0.06em; }
  #localStage .lc-it { border-left: 2px solid; padding: 6px 8px; margin-bottom: 7px; background: rgba(255,255,255,0.025); font-size: 11px; line-height: 1.4; cursor: pointer; }
  #localStage .lc-it:hover, #localStage .lc-it.on { background: rgba(0,240,255,0.07); } #localStage .lc-it.on { outline: 1px solid var(--cyan); }
  #localStage .lc-it.inc { border-color: var(--red); } #localStage .lc-it.pro { border-color: var(--green); }
  #localStage .lc-it small { display: block; color: var(--dim); font-size: 9.5px; margin-top: 3px; } #localStage .lc-it a { color: var(--cyan); }
  #localStage .lc-tag { font-size: 8.5px; letter-spacing: 0.18em; padding: 1px 5px; border: 1px solid; margin-right: 6px; }
  #localStage .lc-tag.inc { color: var(--red); } #localStage .lc-tag.pro { color: var(--green); }
  #localStage .lc-emptymsg { margin-top: 12px; line-height: 1.6; letter-spacing: 0.1em; }
  #localStage .lc-it .lc-note { color: var(--cyan); font-style: italic; }
  #localStage .lc-tl { position: absolute; left: 14px; right: 14px; bottom: 12px; height: 66px; z-index: 3; display: flex; gap: 12px; align-items: flex-end; border-top: 1px solid var(--line); padding-top: 6px; background: linear-gradient(transparent, rgba(2,6,14,0.75)); }
  #localStage .lc-tl-side { display: flex; flex-direction: column; gap: 6px; padding-bottom: 12px; white-space: nowrap; }
  #localStage .lc-bars { flex: 1; display: flex; gap: 4px; align-items: flex-end; height: 100%; } #localStage .lc-bars.days { gap: 2px; }
  #localStage .lc-bars .m { flex: 1; display: flex; flex-direction: column-reverse; gap: 1px; position: relative; padding-bottom: 13px; min-width: 0; }
  #localStage .lc-bars .m[data-m] { cursor: pointer; }
  #localStage .lc-bars i { display: block; } #localStage .lc-bars .r { background: var(--red); opacity: .8; } #localStage .lc-bars .g { background: var(--green); opacity: .8; }
  #localStage .lc-bars span { position: absolute; bottom: 0; left: 0; right: 0; text-align: center; font-size: 8.5px; color: var(--dim); letter-spacing: 0.06em; overflow: hidden; }
  #localStage .lc-bars .m.on { outline: 1px solid var(--cyan); outline-offset: 2px; } #localStage .lc-bars .m.on span { color: var(--cyan); }
  #localStage .lc-bars .m.pend { outline: 1px dashed rgba(0,240,255,0.35); outline-offset: 1px; min-height: 20px; }
  #localStage .lc-sig { position: relative; width: 0; height: 0; cursor: pointer; }
  #localStage .lc-sig .ring { position: absolute; left: -9px; top: -5px; width: 18px; height: 10px; border-radius: 50%; border: 2px solid; box-shadow: 0 0 10px currentColor; box-sizing: border-box; }
  #localStage .lc-sig .ring2 { animation: lcPulse 2s ease-out infinite; }
  #localStage .lc-sig.inc { color: var(--red); } #localStage .lc-sig.pro { color: var(--green); }
  #localStage .lc-sig .stem { position: absolute; left: -1px; bottom: 0; width: 2px; height: 52px; background: currentColor; box-shadow: 0 0 8px currentColor; }
  #localStage .lc-sig.pro .stem { left: -4px; width: 8px; height: 80px; background: linear-gradient(to top, rgba(63,255,142,0.7), rgba(63,255,142,0)); box-shadow: none; }
  #localStage .lc-sig .lab { position: absolute; left: 8px; bottom: 46px; white-space: nowrap; font-size: 9.5px; letter-spacing: 0.08em; text-shadow: 0 0 6px currentColor; background: rgba(2,6,14,0.55); padding: 1px 4px; }
  #localStage .lc-sig.pro .lab { bottom: 72px; }
  @keyframes lcPulse { 0% { transform: scale(1); opacity: 1; } 100% { transform: scale(2.6); opacity: 0; } }
  #localStage .lc-halo { border-radius: 50%; display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 10px; font-weight: 700; }
  #localStage .lc-halo.inc { background: radial-gradient(circle, rgba(255,48,92,0.35), rgba(255,48,92,0.05) 70%); box-shadow: 0 0 18px rgba(255,48,92,0.35); border: 1px solid rgba(255,48,92,0.6); }
  #localStage .lc-halo.pro { background: radial-gradient(circle, rgba(63,255,142,0.3), rgba(63,255,142,0.04) 70%); box-shadow: 0 0 18px rgba(63,255,142,0.3); border: 1px solid rgba(63,255,142,0.6); }
  #localStage .lc-halo i { font-style: normal; margin: 0 2px; text-shadow: 0 0 4px #000; }
  #localStage .lc-card { background: rgba(5,11,24,0.88); border: 1px solid var(--line2); padding: 5px 8px; font-size: 10px; line-height: 1.5; white-space: nowrap; cursor: pointer; }
  #localStage .lc-card b { color: var(--paper); letter-spacing: 0.12em; } #localStage .lc-card.sel { border-color: var(--cyan); box-shadow: 0 0 14px rgba(0,240,255,0.35); }
  #localStage .maplibregl-ctrl-attrib { background: rgba(2,6,14,0.6) !important; color: var(--dim) !important; font-size: 9px; }
  @media (max-width: 760px) {
    #localStage .lc-top { left: 8px; right: 8px; max-width: none; top: 8px; }
    #localStage #lcQ, #localStage #lcSug { width: 100%; }
    #localStage .lc-brand { display: none; }

    #localStage .lc-panel { top: auto; left: 8px; right: 8px; bottom: 84px; width: auto; max-height: 38%; }
    #localStage .lc-tl { left: 8px; right: 8px; height: 60px; }
    #localStage .lc-banner { top: auto; bottom: calc(38% + 92px); }
  }`;
  document.head.appendChild(css);
}
