// Catálogo de objetos de Rust para el selector de objetos (kits, recompensas, tienda, botín, pilas).
// Se lee de los archivos que trae el propio servidor (server/Bundles/items/*.json), así siempre coincide
// con la versión instalada. Si el servidor está en otra máquina, se pide al complemento por RCON.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const watch = require('./watch');

let cache = null, cacheKey = '';
const ORDER = ['Weapon', 'Ammunition', 'Attire', 'Medical', 'Tool', 'Construction', 'Items', 'Resources', 'Component', 'Food', 'Traps', 'Electrical', 'Fun', 'Misc'];

function readLocal() {
  const dir = path.join(config.get().paths.server, 'Bundles', 'items');
  let st; try { st = fs.statSync(dir); } catch { return null; }
  const key = dir + ':' + st.mtimeMs;
  if (cache && cacheKey === key) return cache;
  const items = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j.shortname) items.push({ s: j.shortname, n: j.Name || j.shortname, c: j.Category || 'Misc', st: j.stackable || 1 });
    } catch {}
  }
  cache = sort(items); cacheKey = key;
  return cache;
}
function sort(items) {
  const rank = (c) => { const i = ORDER.indexOf(c); return i < 0 ? 99 : i; };
  return items.sort((a, b) => rank(a.c) - rank(b.c) || a.n.localeCompare(b.n));
}

async function catalog() {
  if (!config.isRemote()) { const local = readLocal(); if (local && local.length) return { source: 'files', items: local }; }
  if (watch.isBridgeLoaded()) {
    if (cache && cacheKey === 'bridge') return { source: 'bridge', items: cache };
    const r = await watch.rconJson('scrapwarden.items', 15000).catch(() => null);
    if (r && r.ok && Array.isArray(r.items) && r.items.length) { cache = sort(r.items); cacheKey = 'bridge'; return { source: 'bridge', items: cache }; }
  }
  return { source: 'none', items: [] };
}

module.exports = { catalog };
