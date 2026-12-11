// Misiones: Quest Houses (encargados en el mapa), generador de misiones diarias y semanales, misiones propias,
// tienda de puntos y recompensas (objetos, puntos, kits y VIP por días). El progreso lo lleva el complemento del servidor.
const config = require('./config');
const rcon = require('./rcon');
const watch = require('./watch');
const map = require('./map');
const vip = require('./vip');
const { bus, log } = require('./bus');
const { E, L, tr } = require('./i18n');

const TYPES = ['gather', 'craft', 'kill', 'loot', 'visit', 'deliver'];
const SHORT = /^[a-z0-9][a-z0-9._-]{1,60}$/;

// Plantillas del generador: objetivo y cantidad base (dificultad normal, rates 1x)
// 20 tipos por categoría (las visitas dependen de los monumentos del mapa)
const POOL = {
  gather: [['wood', 3000], ['stones', 3000], ['metal.ore', 1500], ['sulfur.ore', 1000], ['hq.metal.ore', 100], ['cloth', 200], ['leather', 150], ['fat.animal', 100],
    ['bone.fragments', 150], ['mushroom', 10], ['corn', 10], ['potato', 10], ['pumpkin', 5], ['red.berry', 10], ['blue.berry', 10], ['meat.boar', 10],
    ['bearmeat', 10], ['wolfmeat.raw', 10], ['deermeat.raw', 10], ['chicken.raw', 6]],
  craft: [['arrow.wooden', 30], ['bandage', 10], ['syringe.medical', 5], ['lowgradefuel', 100], ['gunpowder', 300], ['ammo.pistol', 64], ['wall.external.high.stone', 2],
    ['box.wooden.large', 2], ['spear.wooden', 3], ['bow.hunting', 2], ['stonehatchet', 3], ['stone.pickaxe', 3], ['torch', 5], ['campfire', 3], ['furnace', 2],
    ['sleepingbag', 3], ['box.wooden', 4], ['door.hinged.wood', 3], ['lock.key', 4], ['cupboard.tool', 1]],
  kill: [['npc', 8], ['scientist', 6], ['heavy', 2], ['oilrig', 5], ['cargo', 5], ['patrol', 4], ['tunnel', 5], ['underwater', 3], ['zombie', 15], ['boss', 1],
    ['animal', 6], ['bear', 2], ['polarbear', 1], ['wolf', 3], ['boar', 4], ['stag', 3], ['chicken', 5], ['shark', 1], ['heli', 1], ['bradley', 1]],
  loot: [['crate', 12], ['barrel', 25], ['oilbarrel', 4], ['common', 8], ['military', 4], ['elite', 2], ['tools', 5], ['basic', 8], ['food', 4], ['medical', 3],
    ['underwater', 3], ['ammo', 3], ['mine', 3], ['minecart', 3], ['vehicle', 3], ['trash', 6], ['supply', 1], ['helicrate', 2], ['bradleycrate', 2], ['hackable', 1]],
  visit: [],   // se rellena con los monumentos del mapa
  deliver: [['wood', 8000], ['stones', 8000], ['metal.fragments', 2500], ['scrap', 250], ['lowgradefuel', 150], ['cloth', 250], ['leather', 200], ['sulfur', 1000],
    ['charcoal', 2000], ['metal.refined', 50], ['fat.animal', 300], ['bone.fragments', 300], ['gunpowder', 300], ['techparts', 5], ['gears', 5], ['metalpipe', 5],
    ['rope', 8], ['sewingkit', 5], ['tarp', 4], ['roadsigns', 5]],
};
const WEEKLY_EXTRA = { kill: [['boss', 3]], loot: [['hackable', 3], ['supply', 3]] };
const HARD = ['heli', 'bradley', 'helicrate', 'bradleycrate', 'oilrig', 'cargo'];        // solo en las semanales
const FIXED = ['boss', 'heli', 'bradley', 'hackable', 'supply', 'helicrate', 'bradleycrate', 'polarbear', 'shark'];   // cantidades que no se escalan
const KILL_TARGETS = [...POOL.kill.map(([t]) => t), 'any'];
const LOOT_TARGETS = [...POOL.loot.map(([t]) => t), 'any'];
const DIFF = { easy: 0.6, normal: 1, hard: 1.8 };
const PTS = { gather: 10, craft: 12, kill: 15, loot: 12, visit: 8, deliver: 14 };
const SCALES = new Set(['gather', 'deliver']);   // estas cantidades suben con los rates

const DEFAULTS = {
  enabled: false, maxActive: 3, claimAtHouse: true,
  houses: [],                 // [{ name, x, y, z, ry, grid }]
  custom: [],                 // misiones propias
  shop: [],                   // [{ s, a, price }]
  generator: { enabled: true, daily: 4, weekly: 2, difficulty: 'normal', types: { gather: true, craft: true, kill: true, loot: true, visit: true, deliver: true }, scrap: true, hour: 6 },
  current: { dayKey: '', weekKey: '', daily: [], weekly: [] },
};
const cur = () => {
  const q = config.get().quests || {};
  return { ...DEFAULTS, ...q, generator: { ...DEFAULTS.generator, ...(q.generator || {}), types: { ...DEFAULTS.generator.types, ...(q.generator?.types || {}) } }, current: { ...DEFAULTS.current, ...(q.current || {}) },
    houses: q.houses || [], custom: q.custom || [], shop: q.shop || [] };
};
const lang = () => config.get().panel.notifyLang || 'es';
const online = () => !!(rcon.isConnected && rcon.isConnected());
const int = (v, min, max, def) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const nice = (n) => (n >= 1000 ? Math.round(n / 500) * 500 : n >= 100 ? Math.round(n / 10) * 10 : Math.max(1, Math.round(n)));

let lastStatus = null;

// ---------- Generador ----------
function periodKeys(now = new Date(), hour = 6) {
  const d = new Date(now.getTime() - hour * 3600000);            // el «día» cambia a la hora elegida
  const day = d.toISOString().slice(0, 10).replace(/-/g, '');
  const monday = new Date(d); monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const next = new Date(d); next.setUTCDate(d.getUTCDate() + 1); next.setUTCHours(0, 0, 0, 0);
  const nextMon = new Date(monday); nextMon.setUTCDate(monday.getUTCDate() + 7); nextMon.setUTCHours(0, 0, 0, 0);
  return { day, week: monday.toISOString().slice(0, 10).replace(/-/g, ''), dayEnds: next.getTime() + hour * 3600000, weekEnds: nextMon.getTime() + hour * 3600000 };
}

function title(l, type, target, amount) {
  const name = type === 'kill' ? tr(l, 'qg.k.' + target) : type === 'loot' ? tr(l, 'qg.l.' + target) : type === 'visit' ? target : tr(l, 'qg.i.' + target);
  return tr(l, 'qg.t.' + type, { n: amount.toLocaleString(l), item: name });
}

function generate(kind, count, g, used) {
  const l = lang(), gather = Math.max(1, +(config.get().rates?.gather || 1));
  const mons = ((map.cached && map.cached())?.monuments || []).map(m => m.name).filter(n => n && !/lighthouse|cave|power|substation|rock|iceberg|tunnel|entrance|swamp|ranch|lake|canyon|oasis|mountain/i.test(n));
  const types = TYPES.filter(t => g.types[t] && (t !== 'visit' || mons.length));
  const out = [];
  for (let i = 0, tries = 0; out.length < count && tries < 60; tries++, i++) {
    const type = pick(types); if (!type) break;
    let pool = type === 'visit' ? mons.map(n => [n, 1]) : POOL[type];
    if (kind === 'weekly' && WEEKLY_EXTRA[type]) pool = pool.concat(WEEKLY_EXTRA[type]);
    if (kind === 'daily') pool = pool.filter(([t]) => !HARD.includes(t));
    // Sin jefes o zombis activados no se piden misiones de ellos
    const ev = config.get().pve?.events || {};
    if (type === 'kill') pool = pool.filter(([t]) => (t !== 'boss' || ev.boss?.enabled) && (t !== 'zombie' || ev.zombies?.enabled));
    if (!pool.length) continue;
    const [target, base] = pick(pool);
    const key = type + ':' + target;
    if (used.has(key)) continue;
    used.add(key);
    let amount = type === 'visit' ? 1 : base * (DIFF[g.difficulty] || 1) * (kind === 'weekly' ? 3 : 1) * (SCALES.has(type) ? gather : 1);
    amount = FIXED.includes(target) ? Math.max(1, base) : nice(amount);
    const points = Math.round((PTS[type] || 10) * (DIFF[g.difficulty] || 1) * (kind === 'weekly' ? 4 : 1) * (HARD.includes(target) || target === 'boss' ? 2 : 1));
    out.push({ type, target, amount, points, title: title(l, type, target, amount), items: g.scrap ? [{ s: 'scrap', a: points * 5 }] : [] });
  }
  return out;
}

function rotate(force = false) {
  const c = cur(), g = c.generator, k = periodKeys(new Date(), g.hour);
  const next = { ...c.current };
  let changed = false;
  if (force || next.dayKey !== k.day) {
    next.dayKey = k.day; next.dayEnds = k.dayEnds;
    next.daily = g.enabled ? generate('daily', int(g.daily, 0, 10, 4), g, new Set()).map((q, i) => ({ ...q, id: `d${k.day}-${i}` })) : [];
    changed = true;
  }
  if (force || next.weekKey !== k.week) {
    next.weekKey = k.week; next.weekEnds = k.weekEnds;
    next.weekly = g.enabled ? generate('weekly', int(g.weekly, 0, 6, 2), g, new Set(next.daily.map(q => q.type + ':' + q.target))).map((q, i) => ({ ...q, id: `w${k.week}-${i}` })) : [];
    changed = true;
  }
  if (changed) { config.update('quests', { ...c, current: next }); log('panel', L('quests_rotated', { d: next.daily.length, w: next.weekly.length })); }
  return changed;
}

// ---------- Enviar al complemento ----------
function questList(c) {
  const list = [];
  for (const q of c.current.daily || []) list.push({ ...q, period: 'daily', ends: Math.round((c.current.dayEnds || 0) / 1000), desc: '' });
  for (const q of c.current.weekly || []) list.push({ ...q, period: 'weekly', ends: Math.round((c.current.weekEnds || 0) / 1000), desc: '' });
  for (const q of c.custom) if (q.enabled !== false) list.push({ ...q, ends: 0 });
  return list.map(q => ({ id: q.id, title: q.title, desc: q.desc || '', type: q.type, target: q.target || '', period: q.period || 'once', amount: q.amount, points: q.points || 0, cooldownH: q.cooldownH || 24,
    items: q.items || [], kit: q.kit || '', group: q.group || '', groupDays: q.groupDays || 0, ends: q.ends || 0 }));
}

const MSG = ['q_ready', 'q_progress', 'q_go_house', 'q_max', 'q_accepted', 'q_need', 'q_done', 'q_no_points', 'q_bought', 'q_abandoned',
  'ui_title', 'ui_points', 'ui_tab_quests', 'ui_tab_shop', 'ui_far', 'ui_price', 'ui_buy', 'ui_empty', 'ui_weekly', 'ui_daily', 'ui_accept', 'ui_deliver', 'ui_claim', 'ui_abandon', 'ui_done',
  't_gather', 't_craft', 't_kill', 't_loot', 't_visit', 't_deliver', 'k_npc', 'k_zombie', 'k_animal', 'k_boss', 'k_heli', 'k_bradley', 'k_any', 'k_barrel', 'k_crate', 'k_hackable'];

async function apply() {
  if (!online() || !watch.isBridgeLoaded()) return null;
  const c = cur(), l = lang();
  const payload = { enabled: c.enabled, maxActive: c.maxActive, claimAtHouse: c.claimAtHouse, houses: c.houses.map(h => ({ name: h.name, x: h.x, y: h.y, z: h.z, ry: h.ry })), list: questList(c), shop: c.shop,
    msg: Object.fromEntries(MSG.map(k => [k, tr(l, 'game.q.' + k)])) };
  const out = await watch.rconJson(`scrapwarden.quests ${Buffer.from(JSON.stringify(payload)).toString('base64')}`, 10000).catch(() => null);
  if (out && out.ok) lastStatus = out;
  return out;
}

// ---------- Validación ----------
function cleanItems(list, max = 20) {
  if (!Array.isArray(list) || list.length > max) throw E('pve_too_many');
  return list.map(it => { const s = String(it.s || '').trim().toLowerCase(); if (!SHORT.test(s)) throw E('pve_bad_item', { item: it.s || '' }); return { s, a: int(it.a, 1, 100000, 1) }; });
}
function cleanQuest(q, i) {
  const type = TYPES.includes(q.type) ? q.type : null;
  if (!type) throw E('quests_bad_type');
  const t = String(q.title || '').replace(/[<>]/g, '').trim().slice(0, 60);
  if (!t) throw E('quests_no_title');
  let target = String(q.target || '').trim();
  if (type === 'kill' && !KILL_TARGETS.includes(target)) throw E('quests_bad_target', { t: target });
  if (type === 'loot' && !LOOT_TARGETS.includes(target)) throw E('quests_bad_target', { t: target });
  if (['gather', 'craft', 'deliver'].includes(type)) { target = target.toLowerCase(); if (!SHORT.test(target) && !(target === 'any' && type !== 'deliver')) throw E('pve_bad_item', { item: target }); }
  if (type === 'visit' && !target) throw E('quests_bad_target', { t: '' });
  const group = String(q.group || '').trim();
  if (group && !/^[\w.\-]{1,40}$/.test(group)) throw E('pve_bad_group');
  return {
    id: /^m[\w-]{1,20}$/.test(q.id || '') ? q.id : 'm' + Date.now().toString(36) + i,
    enabled: q.enabled !== false, title: t, desc: String(q.desc || '').replace(/[<>]/g, '').slice(0, 140), type, target: target.slice(0, 60),
    amount: int(q.amount, 1, 1000000, 1), points: int(q.points, 0, 100000, 0), period: q.period === 'repeat' ? 'repeat' : 'once', cooldownH: int(q.cooldownH, 1, 720, 24),
    items: cleanItems(q.items || []), kit: String(q.kit || '').trim().toLowerCase().slice(0, 20), group, groupDays: int(q.groupDays, 0, 365, 0),
  };
}

async function update(input = {}) {
  const c = cur(), next = { ...c };
  if (input.enabled !== undefined) next.enabled = !!input.enabled;
  if (input.maxActive !== undefined) next.maxActive = int(input.maxActive, 1, 10, 3);
  if (input.claimAtHouse !== undefined) next.claimAtHouse = !!input.claimAtHouse;
  if (input.custom !== undefined) { if (!Array.isArray(input.custom) || input.custom.length > 60) throw E('pve_too_many'); next.custom = input.custom.map(cleanQuest); }
  if (input.shop !== undefined) { if (!Array.isArray(input.shop) || input.shop.length > 40) throw E('pve_too_many'); next.shop = cleanItems(input.shop, 40).map((it, i) => ({ ...it, price: int(input.shop[i].price, 1, 1000000, 10) })); }
  if (input.houses !== undefined) { if (!Array.isArray(input.houses) || input.houses.length > 10) throw E('pve_too_many'); next.houses = input.houses.map(h => ({ name: String(h.name || '').replace(/[<>]/g, '').slice(0, 32) || 'Quest House', x: +h.x || 0, y: +h.y || 0, z: +h.z || 0, ry: +h.ry || 0, grid: String(h.grid || '').slice(0, 8) })); }
  let regen = false;
  if (input.generator) {
    const g = { ...c.generator }, i = input.generator;
    if (i.enabled !== undefined) g.enabled = !!i.enabled;
    if (i.daily !== undefined) g.daily = int(i.daily, 0, 10, 4);
    if (i.weekly !== undefined) g.weekly = int(i.weekly, 0, 6, 2);
    if (i.difficulty !== undefined) g.difficulty = DIFF[i.difficulty] ? i.difficulty : 'normal';
    if (i.scrap !== undefined) g.scrap = !!i.scrap;
    if (i.hour !== undefined) g.hour = int(i.hour, 0, 23, 6);
    if (i.types) for (const t of TYPES) if (i.types[t] !== undefined) g.types[t] = !!i.types[t];
    regen = JSON.stringify(g) !== JSON.stringify(c.generator);
    next.generator = g;
  }
  config.update('quests', next);
  if (regen || (next.enabled && !c.enabled)) rotate(true);
  const out = await apply();
  if (input.enabled !== undefined && input.enabled !== c.enabled) log('panel', L(next.enabled ? 'quests_on' : 'quests_off'));
  return { ...(await view()), applied: !!(out && out.ok) };
}

async function addHereHouse(steamid, name) {
  if (!/^\d{17}$/.test(String(steamid))) throw E('bad_steamid');
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  const r = await watch.rconJson(`scrapwarden.quests house.here ${steamid}`, 8000);
  const c = cur();
  if (c.houses.length >= 10) throw E('pve_too_many');
  const houses = [...c.houses, { name: String(name || '').replace(/[<>]/g, '').slice(0, 32) || 'Quest House', ...r.house }];
  config.update('quests', { ...c, houses });
  await apply();
  log('panel', L('quests_house', { grid: r.house.grid || '' }));
  return view();
}

async function regenerate() { rotate(true); await apply(); return view(); }

async function addPoints(steamid, n) {
  if (!/^\d{17}$/.test(String(steamid))) throw E('bad_steamid');
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  const r = await watch.rconJson(`scrapwarden.quests points ${steamid} ${int(n, -1000000, 1000000, 0)}`, 8000);
  return { points: r.points };
}

async function view() {
  const c = cur();
  if (online() && watch.isBridgeLoaded()) {
    const s = await watch.rconJson('scrapwarden.quests stats', 8000).catch(() => null);
    if (s && s.ok) lastStatus = s;
  }
  const top = (lastStatus?.top || []).map(t => ({ ...t, name: watch.displayName(t.steamid) }));
  return {
    settings: { enabled: c.enabled, maxActive: c.maxActive, claimAtHouse: c.claimAtHouse, houses: c.houses, custom: c.custom, shop: c.shop, generator: c.generator },
    current: c.current, status: lastStatus ? { ...lastStatus, top } : null,
    online: online(), bridge: !!watch.isBridgeLoaded(), bridgeInfo: watch.bridgeInfo(), framework: config.get().server.framework,
    players: (watch.onlineIds ? watch.onlineIds() : []).map(id => ({ steamid: id, name: watch.displayName(id) })),
    monuments: ((map.cached && map.cached())?.monuments || []).map(m => m.name).filter(Boolean),
    kits: (config.get().pve?.extras?.kits || []).map(k => k.name), vipGroups: config.get().vip?.groups || ['vip'],
    options: { types: TYPES, kill: KILL_TARGETS, loot: LOOT_TARGETS },
  };
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 10000); });
  bus.on('bridge_ready', () => { setTimeout(() => apply().catch(() => {}), 3500); });
  // Rotación de diarias y semanales: se comprueba cada 5 minutos
  setInterval(() => { if (cur().enabled && rotate()) apply().catch(() => {}); }, 5 * 60000);
  bus.on('quest_done', async (ev) => {
    log('panel', L('quests_done', { name: String(ev.name || ev.steamid || '?'), q: String(ev.quest || ''), p: +ev.points || 0 }));
    const group = String(ev.group || '').trim();
    if (group && /^\d{17}$/.test(String(ev.steamid))) {
      try { await vip.grant({ steamid: ev.steamid, name: ev.name, group, days: +ev.groupDays || 0, note: 'quest: ' + String(ev.quest || '').slice(0, 60) }, 'quests'); } catch (e) { log('panel', L('quests_vip_fail', { error: e.message })); }
    }
  });
}

module.exports = { start, view, update, addHereHouse, regenerate, addPoints, apply, rotate, generate, periodKeys, DEFAULTS, TYPES };
