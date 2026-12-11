// Herramientas para servidores PvE:
//  - Protección: reglas de daño que aplica el complemento ScrapwardenBridge (sin daño entre jugadores ni a bases ajenas)
//    con zonas PvP opcionales en monumentos.
//  - Bases abandonadas: lista de armarios cuyos autorizados llevan días sin conectarse, borrado manual o automático.
//  - Pack PvE: plugins de uMod habituales en un PvE, instalables de una vez.
const config = require('./config');
const rcon = require('./rcon');
const watch = require('./watch');
const plugins = require('./plugins');
const map = require('./map');
const { bus, log } = require('./bus');
const { E, L, tr } = require('./i18n');

const DEFAULTS = {
  enabled: false,
  players: true,
  buildings: true,
  sleepers: true,
  traps: true,
  heliBases: false,
  warn: true,
  zones: [],                 // [{ name, x, z, r }]
  bases: { auto: false, days: 14, protected: [] },
};

// Plugins de uMod recomendados para PvE (nombre exacto en uMod)
const PACK = ['NTeleportation', 'RemoverTool', 'Backpacks', 'Kits', 'AutoDoors', 'FurnaceSplitter', 'StackSizeController'];

const lang = () => config.get().panel.notifyLang || 'es';
function cur() {
  const p = config.get().pve || {};
  return { ...DEFAULTS, ...p, bases: { ...DEFAULTS.bases, ...(p.bases || {}) }, zones: Array.isArray(p.zones) ? p.zones : [] };
}
const online = () => !!(rcon.isConnected && rcon.isConnected());

let lastRemote = null;   // respuesta del complemento (si TruePVE está instalado, etc.)
let lastScan = null;     // { t, bases: [...] }

// ---------- Protección ----------
async function apply() {
  const c = cur();
  if (!online() || !watch.isBridgeLoaded()) return false;
  const payload = {
    enabled: c.enabled, players: c.players, buildings: c.buildings, sleepers: c.sleepers, traps: c.traps, heliBases: c.heliBases,
    msg: c.warn ? tr(lang(), 'game.pve_blocked') : '',
    zones: c.zones.map(z => ({ name: z.name, x: z.x, z: z.z, r: z.r })),
  };
  const out = await watch.rconJson(`scrapwarden.pve ${Buffer.from(JSON.stringify(payload)).toString('base64')}`, 8000).catch(() => null);
  if (out && out.ok) lastRemote = out;
  // La protección del panel sustituye al server.pve de Rust (que devuelve el daño al atacante)
  if (c.enabled) await rcon.command('server.pve false').catch(() => {});
  return !!(out && out.ok);
}

function sanitizeZone(z) {
  const n = (v) => Number.isFinite(+v) ? Math.round(+v) : null;
  const x = n(z.x), zz = n(z.z), r = n(z.r);
  if (x === null || zz === null || r === null || r < 20 || r > 1500) throw E('pve_bad_zone');
  return { name: String(z.name || '').slice(0, 60), x, z: zz, r };
}

async function update(input = {}) {
  const c = cur();
  const next = { ...c };
  for (const k of ['enabled', 'players', 'buildings', 'sleepers', 'traps', 'heliBases', 'warn']) if (input[k] !== undefined) next[k] = !!input[k];
  if (Array.isArray(input.zones)) {
    if (input.zones.length > 40) throw E('pve_too_many_zones');
    next.zones = input.zones.map(sanitizeZone);
  }
  if (input.bases) {
    const b = input.bases;
    next.bases = { ...c.bases };
    if (b.auto !== undefined) next.bases.auto = !!b.auto;
    if (b.days !== undefined) {
      const d = Math.round(+b.days);
      if (!(d >= 3 && d <= 120)) throw E('pve_bad_days');
      next.bases.days = d;
    }
  }
  config.update('pve', next);
  // server.pve de Rust devuelve el daño al atacante: con la protección del panel se desactiva
  if (next.enabled && config.get().server.pve) config.update('server', { pve: false });
  const applied = await apply();
  if (input.enabled !== undefined) log('panel', L(next.enabled ? 'pve_on' : 'pve_off'));
  return { ...(await view()), applied };
}

// ---------- Bases abandonadas ----------
const DAY = 86400000;

async function scan() {
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  const out = await watch.rconJson('scrapwarden.bases', 15000);
  if (!out || !out.ok) throw E('pve_scan_failed');
  const c = cur(), now = Date.now(), prot = new Set(c.bases.protected);
  const since = watch.trackingSince ? watch.trackingSince() : now;
  const onlineIds = new Set(watch.onlineIds ? watch.onlineIds() : []);
  const bases = (out.bases || []).map(b => {
    const ids = [...new Set([...(b.authed || []), b.owner].filter(id => /^\d{17}$/.test(id)))];
    let last = 0, unknown = 0, on = false;
    for (const id of ids) {
      if (onlineIds.has(id)) on = true;
      const s = watch.seen ? watch.seen(id) : null;
      if (s && s.lastSeen) last = Math.max(last, s.lastSeen); else unknown++;
    }
    // Si nadie del armario ha pasado por el panel, solo sabemos que no ha entrado desde que el panel lo vigila
    const noData = !ids.length || unknown === ids.length;
    const ref = on ? now : last || since;
    const idleDays = Math.floor((now - ref) / DAY);
    return {
      id: b.id, x: b.x, z: b.z, blocks: b.blocks, entities: b.entities,
      players: ids.slice(0, 6).map(id => ({ steamid: id, name: watch.displayName(id) })), count: ids.length,
      online: on, lastSeen: last || null, noData, idleDays,
      protected: prot.has(b.id),
      abandoned: !on && !prot.has(b.id) && !noData && idleDays >= c.bases.days,
    };
  }).sort((a, b) => (b.abandoned - a.abandoned) || (a.noData - b.noData) || (b.idleDays - a.idleDays));
  lastScan = { t: now, bases };
  return lastScan;
}

async function removeBase(id, { auto = false } = {}) {
  if (!/^\d{1,20}$/.test(String(id))) throw E('pve_bad_id');
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  let out;
  try { out = await watch.rconJson(`scrapwarden.base.remove ${id}`, 15000); } catch (e) {
    if (e.code === 'bridge_not_found') throw E('pve_base_gone');
    throw e;
  }
  if (!out || !out.ok) throw E('pve_remove_failed');
  const b = lastScan?.bases.find(x => x.id === String(id));
  const who = b ? b.players.map(p => p.name).join(', ') : '';
  log('panel', L(auto ? 'pve_base_auto' : 'pve_base_removed', { n: out.removed, who: who || '?', x: b?.x ?? '?', z: b?.z ?? '?' }));
  if (lastScan) lastScan.bases = lastScan.bases.filter(x => x.id !== String(id));
  return { removed: out.removed };
}

async function setProtected(id, on) {
  if (!/^\d{1,20}$/.test(String(id))) throw E('pve_bad_id');
  const c = cur();
  const set = new Set(c.bases.protected);
  if (on) set.add(String(id)); else set.delete(String(id));
  config.update('pve', { ...c, bases: { ...c.bases, protected: [...set].slice(-500) } });
  if (lastScan) for (const b of lastScan.bases) if (b.id === String(id)) { b.protected = !!on; b.abandoned = b.abandoned && !on; }
  return { ok: true };
}

let autoBusy = false;
async function autoClean() {
  const c = cur();
  if (!c.bases.auto || autoBusy || !online() || !watch.isBridgeLoaded()) return;
  autoBusy = true;
  try {
    const { bases } = await scan();
    const victims = bases.filter(b => b.abandoned).slice(0, 25);
    for (const b of victims) await removeBase(b.id, { auto: true }).catch(() => {});
    if (victims.length) {
      const hook = watch.discordWebhook();
      if (hook) watch.sendDiscord({ severity: 'low', kind: 'pve', code: 'pve_cleanup', params: { n: victims.length, d: c.bases.days }, t: Date.now() }, hook).catch(() => {});
    }
  } catch { /* sin conexión o sin complemento: se intenta en la siguiente vuelta */ } finally { autoBusy = false; }
}

// ---------- Pack PvE ----------
async function packStatus() {
  const installed = new Set((await plugins.list().catch(() => [])).map(p => String(p.name).toLowerCase()));
  return PACK.map(name => ({ name, installed: installed.has(name.toLowerCase()) }));
}

async function installPack(names) {
  const want = (Array.isArray(names) && names.length ? names : PACK).filter(n => PACK.includes(n));
  const done = [], failed = [];
  for (const n of want) {
    try { await plugins.installFromUmod(n); done.push(n); } catch (e) { failed.push({ name: n, error: e.message }); }
  }
  log('panel', L('pve_pack', { n: done.length }));
  return { done, failed, pack: await packStatus() };
}

// ---------- Vista ----------
async function view() {
  const c = cur();
  let monuments = [];
  try { monuments = (map.cached ? map.cached() : null)?.monuments || []; } catch { /* sin mapa todavía */ }
  return {
    settings: c,
    online: online(),
    bridge: !!watch.isBridgeLoaded(),
    bridgeInfo: watch.bridgeInfo(),
    framework: config.get().server.framework,
    truepve: !!lastRemote?.truepve,
    serverPve: !!config.get().server.pve,
    monuments: monuments.map(m => ({ name: m.name, x: m.x, z: m.z })),
    lastScan,
  };
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 9000); });
  bus.on('bridge_ready', () => { setTimeout(() => apply().catch(() => {}), 2500); });
  // Limpieza automática cada 6 horas (la primera, 10 minutos después de arrancar)
  setTimeout(() => autoClean(), 10 * 60000);
  setInterval(() => autoClean(), 6 * 3600000);
  bus.on('wipe', () => { lastScan = null; });
}

module.exports = { start, view, update, scan, removeBase, setProtected, packStatus, installPack, apply, PACK, DEFAULTS };
