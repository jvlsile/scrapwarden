// Asistente «Crear mi partida»: elige una plantilla y deja la partida configurada de una vez
// (rates, protección PvE, funciones del servidor, eventos, habilidades, misiones, acceso y tamaño del mapa),
// con valores ajustados a lo que aguanta este PC.
const config = require('./config');
const server = require('./server');
const rates = require('./rates');
const pve = require('./pve');
const skills = require('./skills');
const quests = require('./quests');
const friends = require('./friends');
const lowspec = require('./lowspec');
const watch = require('./watch');
const { log } = require('./bus');
const { E, L } = require('./i18n');

const STARTER = { name: 'inicio', respawn: true, cooldown: 0, uses: 0, group: '', items: [
  { s: 'stonehatchet', a: 1 }, { s: 'stone.pickaxe', a: 1 }, { s: 'torch', a: 1 }, { s: 'bandage', a: 3 }, { s: 'apple', a: 2 },
  { s: 'burlap.shirt', a: 1 }, { s: 'burlap.trousers', a: 1 }] };
const BUILDER = { name: 'constructor', respawn: false, cooldown: 600, uses: 0, group: '', items: [
  { s: 'building.planner', a: 1 }, { s: 'hammer', a: 1 }, { s: 'cupboard.tool', a: 1 }, { s: 'wood', a: 10000 }, { s: 'stones', a: 10000 },
  { s: 'metal.fragments', a: 5000 }, { s: 'metal.refined', a: 500 }, { s: 'lock.code', a: 3 }, { s: 'box.wooden.large', a: 2 }] };
const OWN_KITS = [STARTER.name, BUILDER.name];
const COMFORT = { stackMult: 2, doors: true, furnace: true, homes: true, maxHomes: 2, tpr: true };

const TEMPLATES = {
  vanilla: { players: 50, rates: { gather: 1, pickup: 1, quarry: 1, craft: 1, decayScale: 1, upkeep: true, radiation: true, stability: true, crateSeconds: 900 },
    protection: false, extras: { stackMult: 1, doors: false, furnace: false, homes: false, tpr: false }, kits: [], boss: false, zombies: false, autoBases: false, skills: false, quests: false },
  friends: { players: 20, rates: { gather: 2, pickup: 2, quarry: 2, craft: 2, decayScale: 0.5, upkeep: true, radiation: true, stability: true, crateSeconds: 600 },
    protection: false, extras: COMFORT, kits: [STARTER], boss: false, zombies: false, autoBases: false, skills: true, quests: true },
  pve: { players: 30, rates: { gather: 2, pickup: 2, quarry: 2, craft: 2, decayScale: 0, upkeep: false, radiation: true, stability: true, crateSeconds: 600 },
    protection: true, extras: { ...COMFORT, stackMult: 3, maxHomes: 3 }, kits: [STARTER], boss: true, zombies: true, autoBases: true, skills: true, quests: true },
  creative: { players: 10, rates: { gather: 10, pickup: 10, quarry: 10, craft: 10, decayScale: 0, upkeep: false, radiation: false, stability: true, crateSeconds: 60 },
    protection: true, extras: { ...COMFORT, stackMult: 10, maxHomes: 5 }, kits: [STARTER, BUILDER], boss: false, zombies: false, autoBases: false, skills: false, quests: false },
};
const SIZES = { small: 2000, medium: 3000, large: 4000 };

function view(play = false) {
  const s = config.get().server, st = server.getStatus();
  const tier = lowspec.tierOf();
  return {
    templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, players: t.players, rates: t.rates.gather, protection: t.protection, boss: t.boss, zombies: t.zombies, skills: t.skills, quests: t.quests, kits: t.kits.map(k => k.name) })),
    recommended: tier === 'low' ? 'friends' : null,
    autoSize: lowspec.fitSize(play, tier === 'low' ? 10 : 20), sizes: SIZES,
    lowspec: lowspec.analyze(play),
    hostname: s.hostname, done: !!config.get().wizard?.done, last: config.get().wizard?.template || null,
    remote: config.isRemote(), installed: st.installed, status: st.status, framework: s.framework, bridge: !!watch.isBridgeLoaded(),
    friendsCount: (config.get().friends?.list || []).length,
  };
}

async function create(input = {}) {
  const tpl = TEMPLATES[input.template];
  if (!tpl) throw E('wz_bad_template');
  if (config.isRemote()) throw E('wz_remote');
  const play = !!input.play, tier = lowspec.tierOf(), notes = [];
  const name = String(input.hostname || '').replace(/[\r\n]+/g, ' ').replace(/"/g, '').trim().slice(0, 60);
  const size = input.size === 'auto' || !SIZES[input.size] ? lowspec.fitSize(play, tier === 'low' ? 10 : 20) : SIZES[input.size];
  const cap = tier === 'low' ? 10 : tier === 'mid' ? 25 : 100;
  const players = Math.min(tpl.players, cap);
  const prevSize = config.get().server.worldsize;

  // 1. Servidor: nombre, mapa y plazas (el mapa nuevo vale para un servidor sin partida o tras un wipe)
  config.update('server', { ...(name ? { hostname: name } : {}), worldsize: size, maxplayers: players });
  if (config.get().server.levelurl) notes.push('customMap');
  // 2. Rates y modo (la protección PvE del panel sustituye a server.pve de Rust)
  await rates.update(tpl.rates).catch(() => {});
  await rates.setMode(false).catch(() => {});
  // 3. Protección, funciones del servidor, kits y eventos
  // Los kits del asistente se sustituyen; los que creaste tú se conservan
  const kits = [...(config.get().pve?.extras?.kits || []).filter(k => !OWN_KITS.includes(k.name)), ...tpl.kits];
  await pve.update({ enabled: tpl.protection, extras: { ...tpl.extras, kits }, events: { boss: { enabled: tpl.boss }, zombies: { enabled: tpl.zombies } }, bases: { auto: tpl.autoBases } });
  // 4. Habilidades y misiones
  await skills.update({ enabled: tpl.skills });
  await quests.update({ enabled: tpl.quests });
  // 5. Quién puede entrar
  const fr = config.get().friends || {};
  if (input.who === 'friends') {
    if ((fr.list || []).length) await friends.setEnabled(true); else notes.push('friendsEmpty');
  } else if (fr.enabled) await friends.setEnabled(false);
  // 6. Ajustes de bajo consumo para este PC (FPS, tick rate, guardado, prioridad)
  if (input.lowspec !== false && tier !== 'high') {
    const ids = lowspec.analyze(play).tips.filter(t => t.fixable && !['worldsize', 'maxplayers'].includes(t.id)).map(t => t.id);
    if (ids.length) { await lowspec.apply(ids, play); notes.push('lowspec'); }
  }
  if (config.get().server.framework === 'none') notes.push('needOxide');
  else if (!watch.isBridgeLoaded()) notes.push('needBridge');
  const st = server.getStatus();
  if (st.status !== 'stopped' && prevSize !== size) notes.push('mapWipe');
  else if (st.status !== 'stopped') notes.push('restart');
  if (!st.installed) notes.push('install');

  config.update('wizard', { done: true, template: input.template, at: Date.now() });
  log('panel', L('wz_created', { t: input.template, size, n: players }));
  return { ok: true, template: input.template, size, players, notes, view: view(play) };
}

module.exports = { view, create, TEMPLATES };
