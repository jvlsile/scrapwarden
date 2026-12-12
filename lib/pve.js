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
  // Mochilas (plugin Backpacks de uMod): el panel da y quita sus permisos al grupo default y a los grupos VIP
  backpacks: { manage: false, size: 24, vipSize: 48, gui: true, gather: true, keepOnDeath: false, noSpoil: false },
  extras: {
    stackMult: 1, stacks: {},
    doors: false, doorSeconds: 5,
    furnace: false,
    kits: [],
    homes: false, maxHomes: 3, homeCooldown: 300,
    tpr: false, tprCooldown: 300,
    countdown: 10, combatBlock: 30,
  },
  events: {
    boss: { enabled: false, everyMin: 180, durationMin: 30, name: '', prefab: 'heavy', health: 1500, damage: 1, guards: 4, guardHealth: 150, crate: 'elite', loot: [], reserveMin: 5, marker: true, places: [],
      count: 5, tiers: { easy: true, normal: true, hard: true, extreme: true },
      scale: { enabled: true, perPlayer: 0.35, perArmor: 0.15, damageShare: 0.5, max: 4, range: 80 },
      abilities: { rage: true, rageBelow: 30, rageDamage: 1.5, summon: true, summonCount: 2, heal: true, healBelow: 40, healPct: 25, shield: true, shieldPct: 50, grenades: true, grenadeEvery: 20, bleed: true, bleedAmount: 8 } },
    zombies: { enabled: false, perPlayer: 3, max: 40, health: 100, damage: 1, minDist: 35, maxDist: 70, day: false, nearBase: false },
  },
};
const EV_MSG = ['boss_wave', 'tier_easy', 'tier_normal', 'tier_hard', 'tier_extreme', 'boss_start', 'boss_escaped', 'boss_killed', 'crate_reserved', 'boss_scaled', 'boss_rage', 'boss_heal', 'boss_summon', 'boss_grenade'];

// Textos que el complemento enseña en el chat (se mandan en el idioma de avisos del panel)
const MSG_KEYS = ['off', 'door_on', 'door_off', 'kit_list', 'kit_unknown', 'kit_given', 'kit_group', 'kit_used', 'kit_wait', 'kit_title', 'kit_claim', 'kit_every', 'kit_left', 'kit_respawn',
  'tp_dead', 'tp_combat', 'tp_blocked', 'tp_mounted', 'tp_pending', 'tp_wait', 'tp_countdown', 'tp_cancel_hurt', 'tp_cancelled',
  'home_need_tc', 'home_max', 'home_set', 'home_usage', 'home_deleted', 'home_unknown', 'home_none', 'home_list',
  'tpr_usage', 'tpr_notfound', 'tpr_sent', 'tpr_got', 'tpa_none', 'tpa_failed', 'tpa_ok'];

// Plugins de uMod recomendados para PvE (nombre exacto en uMod)
// (casas/TP, kits, puertas, hornos y pilas ya los hace el complemento del panel: ver «Funciones del servidor»)
const PACK = ['Backpacks', 'RemoverTool'];

const lang = () => config.get().panel.notifyLang || 'es';
function cur() {
  const p = config.get().pve || {};
  return { ...DEFAULTS, ...p, bases: { ...DEFAULTS.bases, ...(p.bases || {}) }, backpacks: { ...DEFAULTS.backpacks, ...(p.backpacks || {}) }, extras: { ...DEFAULTS.extras, ...(p.extras || {}) }, events: { boss: { ...DEFAULTS.events.boss, ...(p.events?.boss || {}), scale: { ...DEFAULTS.events.boss.scale, ...(p.events?.boss?.scale || {}) }, abilities: { ...DEFAULTS.events.boss.abilities, ...(p.events?.boss?.abilities || {}) }, tiers: { ...DEFAULTS.events.boss.tiers, ...(p.events?.boss?.tiers || {}) } }, zombies: { ...DEFAULTS.events.zombies, ...(p.events?.zombies || {}) } }, zones: Array.isArray(p.zones) ? p.zones : [] };
}
const online = () => !!(rcon.isConnected && rcon.isConnected());

let lastRemote = null;   // respuesta del complemento (si TruePVE está instalado, etc.)
let lastScan = null;     // { t, bases: [...] }
let lastEvents = null;   // estado de jefes y zombis
let lastExtras = null;   // respuesta del complemento a los extras (objetos desconocidos, casas guardadas)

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
  const ex = c.extras, l = lang();
  const msg = Object.fromEntries(MSG_KEYS.map(k => [k, tr(l, 'game.ex.' + k)]));
  const exOut = await watch.rconJson(`scrapwarden.extras ${Buffer.from(JSON.stringify({ ...ex, msg })).toString('base64')}`, 8000).catch(() => null);
  if (exOut && exOut.ok) lastExtras = exOut;
  const evp = { boss: { ...c.events.boss, name: c.events.boss.name || tr(l, 'game.ev.boss_default') }, zombies: c.events.zombies, msg: Object.fromEntries(EV_MSG.map(k => [k, tr(l, 'game.ev.' + k)])) };
  const evOut = await watch.rconJson(`scrapwarden.events ${Buffer.from(JSON.stringify(evp)).toString('base64')}`, 8000).catch(() => null);
  if (evOut && evOut.ok) lastEvents = evOut;
  // La protección del panel sustituye al server.pve de Rust (que devuelve el daño al atacante)
  if (c.enabled) await rcon.command('server.pve false').catch(() => {});
  await applyBackpacks().catch(() => {});
  return !!(out && out.ok);
}

// ---------- Mochilas (Backpacks) ----------
const BP_SIZES = [6, 12, 18, 24, 30, 36, 42, 48, 96, 144];   // los que crea la configuración por defecto de Backpacks
let bpApplied = '';
async function applyBackpacks(force = false) {
  const b = cur().backpacks;
  if (!b.manage || !online()) return false;
  if (!(await packStatus()).find(x => x.name === 'Backpacks')?.installed) return false;
  const vipGroups = (config.get().vip?.groups || ['vip']).filter(g => g !== 'default');
  const key = JSON.stringify([b, vipGroups]);
  if (!force && key === bpApplied) return true;   // ya aplicado en esta conexión
  const pre = plugins.dirs().cmd, run = (c) => rcon.command(pre + c).catch(() => {});
  const set = async (group, perm, on) => run(`${on ? 'grant' : 'revoke'} group ${group} ${perm}`);
  await set('default', 'backpacks.use', true);
  await set('default', 'backpacks.gui', b.gui);
  await set('default', 'backpacks.gather', b.gather);
  await set('default', 'backpacks.keepondeath', b.keepOnDeath);
  await set('default', 'backpacks.nofoodspoiling', b.noSpoil);
  for (const n of BP_SIZES) await set('default', 'backpacks.size.' + n, n === b.size);
  for (const g of vipGroups) {
    await run(`group add ${g}`);
    for (const n of BP_SIZES) await set(g, 'backpacks.size.' + n, b.vipSize > b.size && n === b.vipSize);
  }
  bpApplied = key;
  log('panel', L('pve_backpacks', { n: b.size, v: b.vipSize }));
  return true;
}
function sanitizeBackpacks(x, prev) {
  const out = { ...prev };
  for (const k of ['manage', 'gui', 'gather', 'keepOnDeath', 'noSpoil']) if (x[k] !== undefined) out[k] = !!x[k];
  for (const k of ['size', 'vipSize']) if (x[k] !== undefined) { const n = +x[k]; if (!BP_SIZES.includes(n)) throw E('pve_bad_bpsize'); out[k] = n; }
  return out;
}

function sanitizeZone(z) {
  const n = (v) => Number.isFinite(+v) ? Math.round(+v) : null;
  const x = n(z.x), zz = n(z.z), r = n(z.r);
  if (x === null || zz === null || r === null || r < 20 || r > 1500) throw E('pve_bad_zone');
  return { name: String(z.name || '').slice(0, 60), x, z: zz, r };
}

const SHORT = /^[a-z0-9][a-z0-9._-]{1,60}$/;
const int = (v, min, max, def) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
function sanitizeExtras(x, prev) {
  const o = { ...prev };
  for (const k of ['doors', 'furnace', 'homes', 'tpr']) if (x[k] !== undefined) o[k] = !!x[k];
  if (x.stackMult !== undefined) o.stackMult = [1, 2, 3, 5, 10, 20, 50, 100].includes(+x.stackMult) ? +x.stackMult : 1;
  if (x.stacks !== undefined) {
    const st = {};
    for (const [k, v] of Object.entries(x.stacks || {})) { if (!SHORT.test(k)) throw E('pve_bad_item', { item: k }); st[k] = int(v, 1, 1000000, 1); }
    if (Object.keys(st).length > 300) throw E('pve_too_many');
    o.stacks = st;
  }
  if (x.doorSeconds !== undefined) o.doorSeconds = int(x.doorSeconds, 1, 60, 5);
  if (x.maxHomes !== undefined) o.maxHomes = int(x.maxHomes, 1, 20, 3);
  if (x.homeCooldown !== undefined) o.homeCooldown = int(x.homeCooldown, 0, 86400, 300);
  if (x.tprCooldown !== undefined) o.tprCooldown = int(x.tprCooldown, 0, 86400, 300);
  if (x.countdown !== undefined) o.countdown = int(x.countdown, 0, 120, 10);
  if (x.combatBlock !== undefined) o.combatBlock = int(x.combatBlock, 0, 600, 30);
  if (x.kits !== undefined) {
    if (!Array.isArray(x.kits) || x.kits.length > 30) throw E('pve_too_many');
    const names = new Set();
    o.kits = x.kits.map(k => {
      const name = String(k.name || '').trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,20}$/.test(name)) throw E('pve_bad_kit', { name: k.name || '' });
      if (names.has(name)) throw E('pve_dup_kit', { name });
      names.add(name);
      const items = (Array.isArray(k.items) ? k.items : []).slice(0, 60).map(it => {
        const s2 = String(it.s || '').trim().toLowerCase();
        if (!SHORT.test(s2)) throw E('pve_bad_item', { item: it.s || '' });
        return { s: s2, a: int(it.a, 1, 100000, 1), skin: /^\d{1,12}$/.test(String(it.skin || '')) ? Number(it.skin) : 0 };
      });
      if (!items.length) throw E('pve_empty_kit', { name });
      const group = String(k.group || '').trim();
      if (group && !/^[\w.\-]{1,40}$/.test(group)) throw E('pve_bad_group');
      return { name, items, cooldown: int(k.cooldown, 0, 100000, 0), uses: int(k.uses, 0, 1000, 0), group, respawn: !!k.respawn };
    });
  }
  return o;
}

function sanitizeEvents(x, prev) {
  const b = { ...prev.boss }, z = { ...prev.zombies };
  const num = (v, min, max, def) => { const n = +v; return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  if (x.boss) {
    const i = x.boss;
    for (const k of ['enabled', 'marker']) if (i[k] !== undefined) b[k] = !!i[k];
    if (i.everyMin !== undefined) b.everyMin = int(i.everyMin, 10, 10080, 180);
    if (i.durationMin !== undefined) b.durationMin = int(i.durationMin, 5, 240, 30);
    if (i.name !== undefined) b.name = String(i.name).replace(/[<>]/g, '').trim().slice(0, 32);
    if (i.prefab !== undefined) b.prefab = ['heavy', 'full', 'roam'].includes(i.prefab) ? i.prefab : 'heavy';
    if (i.health !== undefined) b.health = int(i.health, 50, 100000, 1500);
    if (i.damage !== undefined) b.damage = num(i.damage, 0.1, 10, 1);
    if (i.guards !== undefined) b.guards = int(i.guards, 0, 12, 4);
    if (i.guardHealth !== undefined) b.guardHealth = int(i.guardHealth, 10, 10000, 150);
    if (i.crate !== undefined) b.crate = ['elite', 'hackable', 'none'].includes(i.crate) ? i.crate : 'elite';
    if (i.reserveMin !== undefined) b.reserveMin = int(i.reserveMin, 0, 60, 5);
    if (i.count !== undefined) b.count = int(i.count, 1, 10, 5);
    if (i.tiers) {
      b.tiers = { ...prev.boss.tiers };
      for (const k of ['easy', 'normal', 'hard', 'extreme']) if (i.tiers[k] !== undefined) b.tiers[k] = !!i.tiers[k];
      if (!Object.values(b.tiers).some(Boolean)) b.tiers.normal = true;
    }
    if (i.loot !== undefined) {
      if (!Array.isArray(i.loot) || i.loot.length > 48) throw E('pve_too_many');
      b.loot = i.loot.map(it => { const s2 = String(it.s || '').trim().toLowerCase(); if (!SHORT.test(s2)) throw E('pve_bad_item', { item: it.s || '' }); return { s: s2, a: int(it.a, 1, 100000, 1) }; });
    }
    if (i.places !== undefined) {
      if (!Array.isArray(i.places) || i.places.length > 40) throw E('pve_too_many');
      b.places = i.places.map(sanitizeZone);
    }
    if (i.scale) {
      const sc = { ...prev.boss.scale }, q = i.scale;
      if (q.enabled !== undefined) sc.enabled = !!q.enabled;
      if (q.perPlayer !== undefined) sc.perPlayer = num(q.perPlayer, 0, 3, 0.35);
      if (q.perArmor !== undefined) sc.perArmor = num(q.perArmor, 0, 2, 0.15);
      if (q.damageShare !== undefined) sc.damageShare = num(q.damageShare, 0, 1, 0.5);
      if (q.max !== undefined) sc.max = num(q.max, 1, 20, 4);
      if (q.range !== undefined) sc.range = int(q.range, 20, 300, 80);
      b.scale = sc;
    }
    if (i.abilities) {
      const ab = { ...prev.boss.abilities }, q = i.abilities;
      for (const k of ['rage', 'summon', 'heal', 'shield', 'grenades', 'bleed']) if (q[k] !== undefined) ab[k] = !!q[k];
      if (q.rageBelow !== undefined) ab.rageBelow = int(q.rageBelow, 1, 99, 30);
      if (q.rageDamage !== undefined) ab.rageDamage = num(q.rageDamage, 1, 5, 1.5);
      if (q.summonCount !== undefined) ab.summonCount = int(q.summonCount, 1, 6, 2);
      if (q.healBelow !== undefined) ab.healBelow = int(q.healBelow, 1, 99, 40);
      if (q.healPct !== undefined) ab.healPct = int(q.healPct, 1, 100, 25);
      if (q.shieldPct !== undefined) ab.shieldPct = int(q.shieldPct, 0, 90, 50);
      if (q.grenadeEvery !== undefined) ab.grenadeEvery = int(q.grenadeEvery, 5, 300, 20);
      if (q.bleedAmount !== undefined) ab.bleedAmount = int(q.bleedAmount, 1, 50, 8);
      b.abilities = ab;
    }
  }
  if (x.zombies) {
    const i = x.zombies;
    if (i.enabled !== undefined) z.enabled = !!i.enabled;
    if (i.day !== undefined) z.day = !!i.day;
    if (i.nearBase !== undefined) z.nearBase = !!i.nearBase;
    if (i.perPlayer !== undefined) z.perPlayer = int(i.perPlayer, 1, 10, 3);
    if (i.max !== undefined) z.max = int(i.max, 1, 200, 40);
    if (i.health !== undefined) z.health = int(i.health, 10, 5000, 100);
    if (i.damage !== undefined) z.damage = num(i.damage, 0.1, 10, 1);
    if (i.minDist !== undefined) z.minDist = int(i.minDist, 15, 150, 35);
    if (i.maxDist !== undefined) z.maxDist = int(i.maxDist, 20, 200, 70);
    if (z.maxDist < z.minDist + 5) z.maxDist = z.minDist + 5;
  }
  return { boss: b, zombies: z };
}

async function eventsStatus() {
  if (!online() || !watch.isBridgeLoaded()) return { live: false };
  const r = await watch.rconJson('scrapwarden.events', 6000).catch(() => null);
  if (r && r.ok) lastEvents = r;
  return { live: !!(r && r.ok), ...(r || {}) };
}
async function bossAction(action) {
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  await watch.rconJson(`scrapwarden.events boss.${action === 'start' ? 'start' : 'stop'}`, 8000);
  log('panel', L(action === 'start' ? 'ev_boss_manual' : 'ev_boss_stopped'));
  return eventsStatus();
}

async function zombiesAction(action) {
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  await watch.rconJson(`scrapwarden.events zombies.${action === 'start' ? 'now' : 'stop'}`, 8000);
  log('panel', action === 'start' ? L('ev_zombies_manual') : L('ev_zombies_stopped'));
  return eventsStatus();
}

async function update(input = {}) {
  const c = cur();
  const next = { ...c };
  for (const k of ['enabled', 'players', 'buildings', 'sleepers', 'traps', 'heliBases', 'warn']) if (input[k] !== undefined) next[k] = !!input[k];
  if (Array.isArray(input.zones)) {
    if (input.zones.length > 40) throw E('pve_too_many_zones');
    next.zones = input.zones.map(sanitizeZone);
  }
  if (input.extras) next.extras = sanitizeExtras(input.extras, c.extras);
  if (input.events) next.events = sanitizeEvents(input.events, c.events);
  if (input.backpacks) next.backpacks = sanitizeBackpacks(input.backpacks, c.backpacks);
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
  if (done.includes('Backpacks')) setTimeout(() => applyBackpacks(true).catch(() => {}), 8000);   // cuando Oxide ya lo ha cargado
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
    unknownItems: [...new Set([...(lastExtras?.unknown || []), ...(lastEvents?.unknown || [])])],
    events: lastEvents,
    homesSaved: lastExtras?.homes ?? null,
    vipGroups: config.get().vip?.groups || ['vip'],
    serverPve: !!config.get().server.pve,
    monuments: monuments.map(m => ({ name: m.name, x: m.x, z: m.z })),
    lastScan,
  };
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 9000); });
  bus.on('bridge_ready', () => { bpApplied = ''; setTimeout(() => apply().catch(() => {}), 2500); });
  // Limpieza automática cada 6 horas (la primera, 10 minutos después de arrancar)
  setTimeout(() => autoClean(), 10 * 60000);
  setInterval(() => autoClean(), 6 * 3600000);
  bus.on('wipe', () => { lastScan = null; });
  bus.on('pve_event', (ev) => {
    const kind = String(ev.kind || '');
    if (!['boss_start', 'boss_killed', 'boss_escaped'].includes(kind)) return;
    const params = { name: String(ev.name || ''), where: String(ev.where || ''), by: String(ev.by || '') };
    log('panel', L('ev_' + kind, params));
    try {
      const hook = watch.discordWebhook();
      if (hook) watch.sendDiscord({ severity: 'low', kind: 'pve', code: 'ev_' + kind, params, t: Date.now() }, hook).catch(() => {});
    } catch { /* sin Discord configurado */ }
  });
}

module.exports = { BP_SIZES, applyBackpacks, start, view, update, scan, removeBase, setProtected, packStatus, installPack, apply, eventsStatus, bossAction, zombiesAction, PACK, DEFAULTS };
