// Buscador de mapas con la API de RustMaps (https://api.rustmaps.com, v4).
// Permite buscar mapas procedurales por características, ver uno por tamaño y semilla (o generarlo
// si nadie lo ha hecho), guardar favoritos y dejar una cola de mapas para los próximos wipes.
// La clave de API se guarda en data/config.json y nunca se devuelve a la interfaz.
const config = require('./config');
const { E } = require('./i18n');

const API = process.env.RUSTMAPS_API_BASE || 'https://api.rustmaps.com/v4';
const SITE = 'https://rustmaps.com';
// Monumentos grandes que acepta el filtro de búsqueda (nombres exactos de la API)
const LARGE = ['Airfield', 'Apartments Complex', 'Bandit Town', 'Excavator', 'Ferry Terminal', 'Junkyard', 'Large Harbor',
  'Launch Site', 'Military Tunnels', 'Nuclear Missile Silo', 'Outpost', 'Powerplant', 'Radtown', 'Satellite Dish',
  'Sewer Branch', 'Small Harbor', 'Sphere Tank', 'Trainyard', 'Water Treatment', 'Ziggurat'];
const BIOMES = ['Snow', 'Desert', 'Forest', 'Tundra', 'Jungle'];
const SORTS = ['createdDesc', 'createdAsc', 'monumentCountDesc', 'monumentCountAsc', 'mapSizeAsc', 'mapSizeDesc'];
const DEFAULTS = { apiKey: '', favorites: [], queue: [] };
const MAX_FAV = 60, MAX_QUEUE = 10;

const settings = () => ({ ...DEFAULTS, ...(config.get().rustmaps || {}) });
const int = (v, min, max, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const size = (v) => { const n = Math.round(Number(v)); if (!(n >= 1000 && n <= 6000)) throw E('rustmaps_size'); return n; };
const seed = (v) => { const n = Math.round(Number(v)); if (!(n >= 1 && n <= 2147483647)) throw E('rustmaps_seed'); return n; };

// ---------- Llamadas a la API ----------
async function call(method, path, body) {
  const key = settings().apiKey;
  if (!key) throw E('rustmaps_no_key');
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { 'X-API-Key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), 'User-Agent': 'Scrapwarden' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw E('rustmaps_unreachable'); }
  const json = await res.json().catch(() => null);
  if (res.status === 401) throw E('rustmaps_key_invalid');
  if (res.status === 403) throw E('rustmaps_subscription');
  if (res.status === 429) throw E('rustmaps_rate');
  if (res.status === 400) throw E('rustmaps_bad', { msg: String(json?.meta?.errors?.[0] || json?.errors?.[0] || json?.message || json?.title || '').slice(0, 200) });
  if (res.status >= 500) throw E('rustmaps_down', { status: res.status });
  return { status: res.status, json };
}

// Ficha de un mapa en el formato que usa la interfaz
function normalize(d) {
  if (!d) return null;
  const counts = {};
  for (const m of d.monuments || []) {
    const t = m.nameOverride || m.type;
    if (t) counts[t] = (counts[t] || 0) + 1;
  }
  return {
    state: 'ready', id: d.id, seed: d.seed, size: d.size,
    url: d.url || `${SITE}/map/${d.size}_${d.seed}`,
    image: d.imageIconUrl || d.imageUrl || null, raw: d.rawImageUrl || null, thumb: d.thumbnailUrl || d.imageIconUrl || d.imageUrl || null,
    monuments: Object.entries(counts).map(([type, n]) => ({ type, n })).sort((a, b) => b.n - a.n || a.type.localeCompare(b.type)),
    total: d.totalMonuments ?? (d.monuments || []).length,
    biomes: d.biomePercentages || null, land: d.landPercentageOfMap ?? null, islands: d.islands ?? null,
  };
}

// Caché de fichas (las búsquedas no traen imagen y la API tiene límite de peticiones)
const cache = new Map();
const CACHE_MS = 6 * 3600 * 1000;
const ck = (s, sd) => `${s}_${sd}`;

async function map(sizeV, seedV) {
  const s = size(sizeV), sd = seed(seedV);
  const hit = cache.get(ck(s, sd));
  if (hit && Date.now() - hit.t < CACHE_MS) return hit.v;
  const { status, json } = await call('GET', `/maps/${s}/${sd}?staging=false`);
  let v;
  if (status === 200) v = normalize(json?.data);
  else if (status === 404) v = { state: 'missing', size: s, seed: sd };
  else if (status === 409) v = { state: 'generating', size: s, seed: sd, step: json?.data?.state || null };
  else throw E('rustmaps_down', { status });
  if (v?.state === 'ready') cache.set(ck(s, sd), { t: Date.now(), v });
  return v;
}

async function generate(sizeV, seedV) {
  const s = size(sizeV), sd = seed(seedV);
  const { status, json } = await call('POST', '/maps', { size: s, seed: sd, staging: false });
  if (status === 200) return map(s, sd);
  if (status === 201) return { state: 'generating', size: s, seed: sd, queue: json?.data?.queuePosition ?? null, step: json?.data?.state || 'Queued' };
  if (status === 409) return { state: 'generating', size: s, seed: sd, step: json?.data?.state || null };
  throw E('rustmaps_down', { status });
}

async function search(q = {}) {
  const sq = {};
  const smin = int(q.sizeMin, 1000, 6000, 1000), smax = int(q.sizeMax, 1000, 6000, 6000);
  sq.size = { min: Math.min(smin, smax), max: Math.max(smin, smax) };
  const want = (Array.isArray(q.wanted) ? q.wanted : []).filter(m => LARGE.includes(m));
  const avoid = (Array.isArray(q.notWanted) ? q.notWanted : []).filter(m => LARGE.includes(m) && !want.includes(m));
  if (want.length || avoid.length) {
    sq.largeMonuments = [...want.map(type => ({ type, selectionStatus: 'Wanted', requiredBiomes: [], blockedBiomes: [] })),
      ...avoid.map(type => ({ type, selectionStatus: 'NotWanted', requiredBiomes: [], blockedBiomes: [] }))];
  }
  if (q.monumentsMin != null && q.monumentsMin !== '') sq.monuments = { min: int(q.monumentsMin, 0, 300, 0), max: 300 };
  if (q.islandsMax != null && q.islandsMax !== '') sq.islands = { min: 0, max: int(q.islandsMax, 0, 30, 30) };
  if (q.riversMin != null && q.riversMin !== '') sq.rivers = { min: int(q.riversMin, 0, 20, 0), max: 20 };
  const biomes = [];
  for (const b of BIOMES) {
    const r = q.biomes?.[b];
    if (r && (r.min != null || r.max != null)) biomes.push({ type: b, settings: { min: int(r.min, 0, 100, 0), max: int(r.max, 0, 100, 100) } });
  }
  if (biomes.length) sq.biomes = biomes;
  const page = int(q.page, 0, 500, 0);
  const sort = SORTS.includes(q.sortBy) ? q.sortBy : 'createdDesc';
  const { status, json } = await call('POST', `/maps/search?page=${page}&staging=false&sortBy=${sort}`, { searchQuery: sq });
  if (status !== 200) throw E('rustmaps_down', { status });
  const meta = json?.meta || {};
  return {
    page, lastPage: meta.lastPage ?? page, total: meta.totalItems ?? null,
    items: (json?.data || []).map(h => ({ mapId: h.mapId, seed: h.seed, size: h.size, url: h.url })).filter(h => h.seed && h.size),
  };
}

async function limits() {
  const { status, json } = await call('GET', '/maps/limits');
  return status === 200 ? json?.data || json : null;
}

// ---------- Ajustes, favoritos y cola ----------
function publicSettings() {
  const s = settings();
  return { hasKey: !!s.apiKey, keyHint: s.apiKey ? '••••' + s.apiKey.slice(-4) : '', favorites: s.favorites, queue: s.queue, large: LARGE, biomes: BIOMES, sorts: SORTS };
}

function setKey(v) {
  if (v.clearKey) config.update('rustmaps', { apiKey: '' });
  else if (v.apiKey) {
    const k = String(v.apiKey).trim();
    if (!/^[\w-]{16,128}$/.test(k)) throw E('rustmaps_key_format');
    config.update('rustmaps', { apiKey: k });
    cache.clear();
  }
  return publicSettings();
}

const pick = (m) => ({ size: size(m.size), seed: seed(m.seed), thumb: typeof m.thumb === 'string' && /^https:\/\//.test(m.thumb) ? m.thumb.slice(0, 500) : null, total: Number.isFinite(+m.total) ? +m.total : null, at: Date.now() });

function favorite(m, on) {
  const s = settings();
  const k = ck(size(m.size), seed(m.seed));
  let favs = s.favorites.filter(f => ck(f.size, f.seed) !== k);
  if (on) favs = [pick(m), ...favs].slice(0, MAX_FAV);
  config.update('rustmaps', { favorites: favs });
  return publicSettings();
}

function queue(m, on) {
  const s = settings();
  const k = ck(size(m.size), seed(m.seed));
  let q = s.queue.filter(f => ck(f.size, f.seed) !== k);
  if (on) { if (q.length >= MAX_QUEUE) throw E('rustmaps_queue_full', { n: MAX_QUEUE }); q = [...q, pick(m)]; }
  config.update('rustmaps', { queue: q });
  return publicSettings();
}

function moveQueue(from, to) {
  const q = [...settings().queue];
  if (!q[from] || to < 0 || to >= q.length) return publicSettings();
  q.splice(to, 0, q.splice(from, 1)[0]);
  config.update('rustmaps', { queue: q });
  return publicSettings();
}

// Pone tamaño y semilla en el servidor; se usan al generar el mapa en el próximo wipe
function apply(m) {
  const s = size(m.size), sd = seed(m.seed);
  config.update('server', { worldsize: s, seed: sd });
  return { worldsize: s, seed: sd };
}

// Lo usa el wipe con «semilla nueva»: si hay mapas en cola, toma el primero en vez de uno al azar
function takeQueued() {
  const q = [...settings().queue];
  const next = q.shift();
  if (!next) return null;
  config.update('rustmaps', { queue: q });
  return apply(next);
}

module.exports = { search, map, generate, limits, publicSettings, setKey, favorite, queue, moveQueue, apply, takeQueued, LARGE, BIOMES };
