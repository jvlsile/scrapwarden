// Habilidades: experiencia, niveles y árboles de mejoras (recolección, fabricación, combate, supervivencia y saqueo).
// Las reglas las aplica el complemento del servidor; el panel guarda la configuración y enseña el ranking.
const config = require('./config');
const rcon = require('./rcon');
const watch = require('./watch');
const { bus, log } = require('./bus');
const { E, L, tr } = require('./i18n');

const TREES = ['gather', 'craft', 'combat', 'survival', 'loot'];
const NODES = [
  { id: 'wood', icon: 'hatchet', tree: 'gather', tier: 1, max: 5, per: 5, cost: 1 }, { id: 'ore', icon: 'pickaxe', tree: 'gather', tier: 1, max: 5, per: 5, cost: 1 }, { id: 'double', icon: 'jackhammer', tree: 'gather', tier: 2, max: 5, per: 2, cost: 1 },
  { id: 'speed', icon: 'workbench2', tree: 'craft', tier: 1, max: 5, per: 6, cost: 1 }, { id: 'refund', icon: 'box.repair.bench', tree: 'craft', tier: 2, max: 5, per: 3, cost: 1 },
  { id: 'dmg', icon: 'rifle.ak', tree: 'combat', tier: 1, max: 5, per: 4, cost: 1 }, { id: 'armor', icon: 'metal.plate.torso', tree: 'combat', tier: 1, max: 5, per: 3, cost: 1 }, { id: 'bleed', icon: 'bandage', tree: 'combat', tier: 2, max: 3, per: 15, cost: 1 },
  { id: 'food', icon: 'apple', tree: 'survival', tier: 1, max: 5, per: 2, cost: 1 }, { id: 'rad', icon: 'hazmatsuit', tree: 'survival', tier: 1, max: 5, per: 8, cost: 1 }, { id: 'fall', icon: 'parachute', tree: 'survival', tier: 2, max: 5, per: 10, cost: 1 },
  { id: 'scrap', icon: 'scrap', tree: 'loot', tier: 1, max: 5, per: 4, cost: 1 }, { id: 'skin', icon: 'knife.bone', tree: 'loot', tier: 1, max: 5, per: 6, cost: 1 },
  { id: 'regen', icon: 'largemedkit', tree: 'survival', tier: 2, max: 3, per: 1, cost: 1 },
  // Definitivas (escalón 3)
  { id: 'smelt', icon: 'furnace', tree: 'gather', tier: 3, max: 1, per: 100, cost: 3 }, { id: 'instant', icon: 'workbench3', tree: 'craft', tier: 3, max: 1, per: 25, cost: 3 },
  { id: 'lifesteal', icon: 'blood', tree: 'combat', tier: 3, max: 1, per: 10, cost: 3 }, { id: 'revive', icon: 'syringe.medical', tree: 'survival', tier: 3, max: 1, per: 100, cost: 3 },
  { id: 'jackpot', icon: 'supply.signal', tree: 'loot', tier: 3, max: 1, per: 15, cost: 3 },
];
const EFFECTS = NODES.map(n => n.id);
const MAX_CUSTOM = 20, MAX_PER_TREE = 8;
const SHORT = /^[a-z0-9][a-z0-9._-]{1,60}$/;
const XP_KEYS = ['gatherPer100', 'craft', 'npc', 'zombie', 'animal', 'boss', 'heli', 'bradley', 'crate', 'barrel', 'questPerPoint'];
const DEFAULTS = {
  enabled: false, maxLevel: 50, baseXp: 100, growth: 1.2, pointsPerLevel: 1, tierPoints: 5, resetCost: 100, resetOnWipe: true, extraScrap: 10, reviveCooldown: 15, reviveHealth: 30,
  xp: { gatherPer100: 1, craft: 2, npc: 10, zombie: 6, animal: 6, boss: 150, heli: 300, bradley: 300, crate: 3, barrel: 1, questPerPoint: 2 },
  nodes: {},   // id -> { on, max, per, cost, tier, icon } (cambios sobre los valores de NODES)
  custom: [],  // mejoras creadas en el panel: { id, name, desc, effect, tree, tier, max, per, cost, icon, on }
};
const MSG = ['sk_levelup', 'sk_refund', 'sk_locked', 'sk_no_points', 'sk_reset_cost', 'sk_reset_done', 'ui_title', 'ui_level', 'ui_tier', 'ui_upgrade', 'ui_locked', 'ui_reset', 'ui_hint', 'ui_ultimate', 'sk_revived', 'sk_revive_wait', 'sk_jackpot',
  ...TREES.map(t => 'tree_' + t), ...NODES.map(n => 'n_' + n.id), ...NODES.map(n => 'd_' + n.id)];

const cur = () => { const s = config.get().skills || {}; return { ...DEFAULTS, ...s, xp: { ...DEFAULTS.xp, ...(s.xp || {}) }, nodes: { ...(s.nodes || {}) }, custom: Array.isArray(s.custom) ? s.custom : [] }; };
const lang = () => config.get().panel.notifyLang || 'es';
const online = () => !!(rcon.isConnected && rcon.isConnected());
const num = (v, min, max, def) => { const n = +v; return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const int = (v, min, max, def) => Math.round(num(v, min, max, def));
const nodeList = (c) => [...NODES.map(n => ({ ...n, on: true, ...(c.nodes[n.id] || {}) })), ...c.custom.map(n => ({ ...n, custom: true }))];
const clean = (v, max) => String(v ?? '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, max);
const newId = () => 'c_' + require('crypto').randomBytes(4).toString('hex');

function checkIcon(v, def) {
  const icon = String(v ?? def).trim().toLowerCase();
  if (icon && !SHORT.test(icon)) throw E('pve_bad_item', { item: icon });
  return icon || def;
}
function checkCustom(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_CUSTOM) throw E('sk_too_many', { n: MAX_CUSTOM });
  const seen = new Set();
  return list.map((i) => {
    const name = clean(i.name, 40);
    if (!name) throw E('sk_need_name');
    const effect = EFFECTS.includes(i.effect) ? i.effect : null;
    if (!effect) throw E('sk_bad_effect');
    const base = NODES.find(n => n.id === effect);
    let id = /^c_[a-f0-9]{8}$/.test(String(i.id)) && !seen.has(i.id) ? i.id : newId();
    seen.add(id);
    return { id, name, desc: clean(i.desc, 140), effect, tree: TREES.includes(i.tree) ? i.tree : base.tree,
      tier: int(i.tier, 1, 4, base.tier), max: int(i.max, 1, 20, base.max), per: num(i.per, 0.1, 100, base.per), cost: int(i.cost, 1, 10, base.cost),
      icon: checkIcon(i.icon, base.icon), on: i.on !== false };
  });
}
let lastStats = null;

async function apply() {
  if (!online() || !watch.isBridgeLoaded()) return null;
  const c = cur(), l = lang();
  const payload = { enabled: c.enabled, maxLevel: c.maxLevel, baseXp: c.baseXp, growth: c.growth, pointsPerLevel: c.pointsPerLevel, tierPoints: c.tierPoints, resetCost: c.resetCost, resetOnWipe: c.resetOnWipe, extraScrap: c.extraScrap,
    reviveCooldown: c.reviveCooldown, reviveHealth: c.reviveHealth, xp: c.xp, nodes: nodeList(c), msg: Object.fromEntries(MSG.map(k => [k, tr(l, 'game.sk.' + k)])) };
  const out = await watch.rconJson(`scrapwarden.skills ${Buffer.from(JSON.stringify(payload)).toString('base64')}`, 10000).catch(() => null);
  if (out && out.ok) lastStats = out;
  return out;
}

async function update(input = {}) {
  const c = cur(), n = { ...c };
  if (input.enabled !== undefined) n.enabled = !!input.enabled;
  if (input.resetOnWipe !== undefined) n.resetOnWipe = !!input.resetOnWipe;
  if (input.maxLevel !== undefined) n.maxLevel = int(input.maxLevel, 5, 200, 50);
  if (input.baseXp !== undefined) n.baseXp = int(input.baseXp, 10, 100000, 100);
  if (input.growth !== undefined) n.growth = num(input.growth, 1.01, 2, 1.2);
  if (input.pointsPerLevel !== undefined) n.pointsPerLevel = int(input.pointsPerLevel, 1, 5, 1);
  if (input.tierPoints !== undefined) n.tierPoints = int(input.tierPoints, 0, 50, 5);
  if (input.resetCost !== undefined) n.resetCost = int(input.resetCost, 0, 100000, 100);
  if (input.extraScrap !== undefined) n.extraScrap = int(input.extraScrap, 1, 1000, 10);
  if (input.reviveCooldown !== undefined) n.reviveCooldown = int(input.reviveCooldown, 1, 240, 15);
  if (input.reviveHealth !== undefined) n.reviveHealth = int(input.reviveHealth, 5, 100, 30);
  if (input.xp) { n.xp = { ...c.xp }; for (const k of XP_KEYS) if (input.xp[k] !== undefined) n.xp[k] = num(input.xp[k], 0, 100000, DEFAULTS.xp[k]); }
  if (input.nodes) {
    n.nodes = { ...c.nodes };
    for (const def of NODES) {
      const i = input.nodes[def.id]; if (!i) continue;
      const icon = checkIcon(i.icon, def.icon);
      n.nodes[def.id] = { on: i.on !== false, max: int(i.max ?? def.max, 1, 20, def.max), per: num(i.per ?? def.per, 0.1, 100, def.per), cost: int(i.cost ?? def.cost, 1, 10, def.cost), tier: int(i.tier ?? def.tier, 1, 4, def.tier), icon };
    }
  }
  if (input.custom !== undefined) n.custom = checkCustom(input.custom);
  // Como mucho 8 mejoras activas por árbol (lo que cabe en la ventana del juego)
  for (const tree of TREES) {
    const count = nodeList(n).filter(x => x.on && x.tree === tree).length;
    if (count > MAX_PER_TREE) throw E('sk_tree_full', { tree: tr(lang(), 'sk.t.' + tree), n: MAX_PER_TREE });
  }
  config.update('skills', n);
  const out = await apply();
  if (input.enabled !== undefined && input.enabled !== c.enabled) log('panel', L(n.enabled ? 'skills_on' : 'skills_off'));
  return { ...(await view()), applied: !!(out && out.ok) };
}

async function playerAction(steamid, action, amount) {
  if (!/^\d{17}$/.test(String(steamid))) throw E('bad_steamid');
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  if (action === 'reset') await watch.rconJson(`scrapwarden.skills resetplayer ${steamid}`, 8000);
  else await watch.rconJson(`scrapwarden.skills xp ${steamid} ${num(amount, 1, 1000000, 100)}`, 8000);
  log('panel', L(action === 'reset' ? 'skills_reset_player' : 'skills_xp_player', { name: watch.displayName(steamid), n: amount }));
  return view();
}

async function view() {
  const c = cur();
  if (online() && watch.isBridgeLoaded()) { const s = await watch.rconJson('scrapwarden.skills stats', 8000).catch(() => null); if (s && s.ok) lastStats = s; }
  return {
    settings: { ...c, nodes: nodeList(c).filter(x => !x.custom) }, trees: TREES, xpKeys: XP_KEYS, effects: EFFECTS,
    stats: lastStats ? { ...lastStats, top: (lastStats.top || []).map(t => ({ ...t, name: watch.displayName(t.steamid) })) } : null,
    online: online(), bridge: !!watch.isBridgeLoaded(), bridgeInfo: watch.bridgeInfo(), framework: config.get().server.framework,
    players: (watch.onlineIds ? watch.onlineIds() : []).map(id => ({ steamid: id, name: watch.displayName(id) })),
  };
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 10500); });
  bus.on('bridge_ready', () => { setTimeout(() => apply().catch(() => {}), 4000); });
  bus.on('skill_level', (ev) => log('panel', L('skills_level', { name: String(ev.name || ev.steamid || '?'), n: +ev.level || 0 })));
}

module.exports = { start, view, update, playerAction, apply, NODES, TREES, DEFAULTS, EFFECTS };
