// Minijuego Gun Game (servidor entero): la arena, la lista de armas, la ropa, el premio y los textos
// se configuran aquí y se mandan al complemento.
const config = require('./config');
const rcon = require('./rcon');
const watch = require('./watch');
const { bus, log } = require('./bus');
const { E, L, tr } = require('./i18n');

const WEAPONS = ['bow.hunting', 'crossbow', 'pistol.nailgun', 'pistol.revolver', 'pistol.semiauto', 'pistol.python', 'pistol.m92',
  'shotgun.waterpipe', 'shotgun.double', 'shotgun.pump', 'smg.2', 'smg.thompson', 'smg.mp5', 'rifle.semiauto', 'rifle.m39', 'rifle.lr300', 'rifle.ak', 'rifle.bolt', 'lmg.m249', 'knife.combat'];
const DEFAULTS = {
  enabled: false, arena: 'monument', monument: '', x: 0, z: 0, radius: 80, meleeDemote: true, mags: 3,
  weapons: WEAPONS,
  attire: [{ s: 'hoodie', a: 1 }, { s: 'pants', a: 1 }, { s: 'shoes.boots', a: 1 }, { s: 'metal.facemask', a: 1 }],
  reward: [{ s: 'scrap', a: 100 }],
};
const MSG = ['hud_level', 'hud_leader', 'demoted', 'last_weapon', 'winner', 'out', 'welcome', 'center_set', 'off', 'ladder'];
const SHORT = /^[a-z0-9][a-z0-9._-]{1,60}$/;

const cur = () => { const s = config.get().gungame || {}; return { ...DEFAULTS, ...s }; };
const lang = () => config.get().panel.notifyLang || 'es';
const online = () => !!(rcon.isConnected && rcon.isConnected());
const num = (v, min, max, def) => { const n = +v; return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const int = (v, min, max, def) => Math.round(num(v, min, max, def));
let last = null;

function items(list, max) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, max).map(it => {
    const s = String(it.s || '').trim().toLowerCase();
    if (!SHORT.test(s)) throw E('pve_bad_item', { item: s });
    return { s, a: int(it.a, 1, 100000, 1), skin: /^\d{1,20}$/.test(String(it.skin || '')) ? String(it.skin) : undefined };
  });
}

async function apply(extra) {
  if (!online() || !watch.isBridgeLoaded()) return null;
  const c = cur(), l = lang();
  const payload = { enabled: c.enabled, arena: c.arena, monument: c.monument, x: c.x, z: c.z, radius: c.radius, meleeDemote: c.meleeDemote, mags: c.mags,
    weapons: c.weapons.map(s => ({ s })), attire: c.attire, reward: c.reward, msg: Object.fromEntries(MSG.map(k => [k, tr(l, 'game.gg.' + k)])) };
  const arg = extra || Buffer.from(JSON.stringify(payload)).toString('base64');
  const out = await watch.rconJson(`scrapwarden.gungame ${arg}`, 10000).catch(() => null);
  if (out && out.ok) last = out;
  return out;
}

async function view() {
  let status = null;
  if (online() && watch.isBridgeLoaded()) status = await watch.rconJson('scrapwarden.gungame status', 8000).catch(() => null);
  if (status && status.ok) last = status;
  let monuments = [];
  try { monuments = [...new Set((require('./map').cached()?.monuments || []).map(m => m.name).filter(Boolean))].sort(); } catch {}
  return { settings: cur(), status: status && status.ok ? status : null, bridge: !!watch.isBridgeLoaded(), monuments, pve: !!config.get().pve?.enabled };
}

async function update(input = {}) {
  const c = cur(), n = { ...c };
  if (input.enabled !== undefined) n.enabled = !!input.enabled;
  if (input.meleeDemote !== undefined) n.meleeDemote = !!input.meleeDemote;
  if (input.arena !== undefined) n.arena = input.arena === 'point' ? 'point' : 'monument';
  if (input.monument !== undefined) n.monument = String(input.monument || '').replace(/[<>\r\n]/g, '').slice(0, 60);
  if (input.radius !== undefined) n.radius = int(input.radius, 30, 400, 80);
  if (input.mags !== undefined) n.mags = int(input.mags, 1, 10, 3);
  if (input.weapons !== undefined) {
    const w = (Array.isArray(input.weapons) ? input.weapons : []).map(s => String(s?.s ?? s).trim().toLowerCase()).filter(Boolean);
    for (const s of w) if (!SHORT.test(s)) throw E('pve_bad_item', { item: s });
    if (w.length < 2) throw E('gg_need_weapons');
    n.weapons = w.slice(0, 40);
  }
  if (input.attire !== undefined) n.attire = items(input.attire, 12);
  if (input.reward !== undefined) n.reward = items(input.reward, 20);
  if (n.enabled && n.arena === 'monument' && !n.monument) throw E('gg_need_arena');
  config.update('gungame', n);
  // config.update mezcla: las listas se sustituyen enteras
  const g = config.get().gungame; g.weapons = n.weapons; g.attire = n.attire; g.reward = n.reward; config.save();
  log('panel', n.enabled ? L('gg_on') : L('gg_saved'));
  await apply().catch(() => {});
  return view();
}

async function action(a) {
  if (!['reset', 'resetwins'].includes(a)) throw E('bad_action');
  if (!online() || !watch.isBridgeLoaded()) throw E('pve_need_bridge');
  await apply(a);
  log('panel', a === 'reset' ? L('gg_reset') : L('gg_resetwins'));
  return view();
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 11000); });
  bus.on('bridge_ready', () => { setTimeout(() => apply().catch(() => {}), 4500); });
  bus.on('pve_event', (ev) => {
    if (ev.kind === 'gungame_win') log('panel', L('gg_win', { name: String(ev.name || '?'), n: +ev.wins || 1 }));
    if (ev.kind === 'gungame_center') { config.update('gungame', { arena: 'point', x: +ev.x || 0, z: +ev.z || 0 }); log('panel', L('gg_center')); }
  });
}

module.exports = { start, view, update, action, apply, DEFAULTS, WEAPONS };
