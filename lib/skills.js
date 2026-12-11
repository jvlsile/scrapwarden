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
];
const XP_KEYS = ['gatherPer100', 'craft', 'npc', 'zombie', 'animal', 'boss', 'heli', 'bradley', 'crate', 'barrel', 'questPerPoint'];
const DEFAULTS = {
  enabled: false, maxLevel: 50, baseXp: 100, growth: 1.2, pointsPerLevel: 1, tierPoints: 5, resetCost: 100, resetOnWipe: true, extraScrap: 10,
  xp: { gatherPer100: 1, craft: 2, npc: 10, zombie: 6, animal: 6, boss: 150, heli: 300, bradley: 300, crate: 3, barrel: 1, questPerPoint: 2 },
  nodes: {},   // id -> { on, max, per, cost, tier } (cambios sobre los valores de NODES)
};
const MSG = ['sk_levelup', 'sk_refund', 'sk_locked', 'sk_no_points', 'sk_reset_cost', 'sk_reset_done', 'ui_title', 'ui_level', 'ui_tier', 'ui_upgrade', 'ui_locked', 'ui_reset', 'ui_hint',
  ...TREES.map(t => 'tree_' + t), ...NODES.map(n => 'n_' + n.id), ...NODES.map(n => 'd_' + n.id)];

const cur = () => { const s = config.get().skills || {}; return { ...DEFAULTS, ...s, xp: { ...DEFAULTS.xp, ...(s.xp || {}) }, nodes: { ...(s.nodes || {}) } }; };
const lang = () => config.get().panel.notifyLang || 'es';
const online = () => !!(rcon.isConnected && rcon.isConnected());
const num = (v, min, max, def) => { const n = +v; return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const int = (v, min, max, def) => Math.round(num(v, min, max, def));
const nodeList = (c) => NODES.map(n => ({ ...n, on: true, ...(c.nodes[n.id] || {}) }));
let lastStats = null;

async function apply() {
  if (!online() || !watch.isBridgeLoaded()) return null;
  const c = cur(), l = lang();
  const payload = { enabled: c.enabled, maxLevel: c.maxLevel, baseXp: c.baseXp, growth: c.growth, pointsPerLevel: c.pointsPerLevel, tierPoints: c.tierPoints, resetCost: c.resetCost, resetOnWipe: c.resetOnWipe, extraScrap: c.extraScrap,
    xp: c.xp, nodes: nodeList(c), msg: Object.fromEntries(MSG.map(k => [k, tr(l, 'game.sk.' + k)])) };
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
  if (input.xp) { n.xp = { ...c.xp }; for (const k of XP_KEYS) if (input.xp[k] !== undefined) n.xp[k] = num(input.xp[k], 0, 100000, DEFAULTS.xp[k]); }
  if (input.nodes) {
    n.nodes = { ...c.nodes };
    for (const def of NODES) {
      const i = input.nodes[def.id]; if (!i) continue;
      const icon = String(i.icon ?? def.icon).trim().toLowerCase();
      if (icon && !/^[a-z0-9][a-z0-9._-]{1,60}$/.test(icon)) throw E('pve_bad_item', { item: icon });
      n.nodes[def.id] = { on: i.on !== false, max: int(i.max ?? def.max, 1, 20, def.max), per: num(i.per ?? def.per, 0.1, 100, def.per), cost: int(i.cost ?? def.cost, 1, 10, def.cost), tier: int(i.tier ?? def.tier, 1, 4, def.tier), icon: icon || def.icon };
    }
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
    settings: { ...c, nodes: nodeList(c) }, trees: TREES, xpKeys: XP_KEYS,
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

module.exports = { start, view, update, playerAction, apply, NODES, TREES, DEFAULTS };
