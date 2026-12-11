// Equipo modesto: mira la memoria, el procesador y el disco de este PC y propone ajustes de bajo consumo.
// Las cifras de memoria son estimaciones orientativas (mapa procedural, pocos plugins).
const os = require('os');
const fs = require('fs');
const config = require('./config');
const rcon = require('./rcon');
const server = require('./server');
const { log } = require('./bus');
const { L } = require('./i18n');

const GB = 1024 ** 3;
const SIZES = [4500, 4000, 3500, 3000, 2500, 2000];   // menos de 2000 se queda sin monumentos
const OS_RESERVE = 3;       // GB para Windows, el panel y lo que tengas abierto
const CLIENT_GB = 8;        // lo que usa el juego Rust si juegas en este mismo PC
const round1 = (n) => Math.round(n * 10) / 10;

// Memoria que suele usar RustDedicated según el tamaño del mapa y los jugadores
const needGB = (ws, players) => round1(2 + Math.pow(ws / 1000, 2) * 0.5 + Math.min(players, 200) * 0.03);

const tierOf = () => { const t = os.totalmem() / GB, c = os.cpus().length; return t < 12 || c <= 4 ? 'low' : t < 20 || c <= 6 ? 'mid' : 'high'; };
const budgetOf = (play) => os.totalmem() / GB - OS_RESERVE - (play ? CLIENT_GB : 0);
const fitFor = (budget, players) => SIZES.find(ws => needGB(ws, players) <= budget) || 2000;
// Tamaño de mapa recomendado para este PC (lo usa también el asistente «Crear mi partida»)
const fitSize = (play, players) => Math.min(4000, fitFor(budgetOf(play), players));

function diskFreeGB() {
  try { const s = fs.statfsSync(config.get().paths.server); return round1((s.bavail * s.bsize) / GB); } catch { return null; }
}
function fpsLimit(extra) { const m = /\+fps\.limit\s+(\d+)/.exec(extra || ''); return m ? +m[1] : null; }

function analyze(play = false) {
  const s = config.get().server;
  const totalGB = round1(os.totalmem() / GB), freeGB = round1(os.freemem() / GB), cpus = os.cpus().length;
  const tier = tierOf();
  const budget = budgetOf(play);
  const players = s.maxplayers;
  const need = needGB(s.worldsize, players);
  const disk = diskFreeGB();
  const fps = fpsLimit(s.extraArgs);
  const tips = [];
  const add = (id, sev, current, suggested, p = {}) => tips.push({ id, sev, current, suggested, p, fix: suggested !== undefined });

  // Mapa: el más grande que cabe en la memoria que queda
  const fitSize = fitFor(budget, Math.min(players, tier === 'low' ? 10 : 25));
  if (!s.levelurl && s.worldsize > fitSize) add('worldsize', need > budget ? 'high' : 'medium', s.worldsize, fitSize, { need, budget: round1(Math.max(0, budget)) });
  const maxP = tier === 'low' ? 10 : tier === 'mid' ? 25 : null;
  if (maxP && players > maxP) add('maxplayers', 'medium', players, maxP);
  const fpsTarget = tier === 'low' ? 60 : tier === 'mid' ? 100 : null;
  if (fpsTarget && (fps === null || fps > fpsTarget)) add('fps', 'medium', fps ?? 256, fpsTarget);
  if (tier === 'low' && s.tickrate > 10) add('tickrate', 'low', s.tickrate, 10);
  if (tier !== 'high' && s.saveinterval < 600) add('saveinterval', 'low', s.saveinterval, 600);
  if (tier !== 'high' && !s.highPriority) add('priority', 'low', false, true);
  // Avisos sin arreglo automático
  if (disk !== null && disk < 25) add('disk', disk < 12 ? 'high' : 'medium', undefined, undefined, { gb: disk });
  if (freeGB < Math.min(need, s.worldsize ? needGB(Math.min(s.worldsize, fitSize), players) : need)) add('freeram', 'medium', undefined, undefined, { free: freeGB });
  if (cpus <= 2) add('cpu', 'high', undefined, undefined, { n: cpus });
  if (play && totalGB < 16) add('play', 'high', undefined, undefined, { total: totalGB });
  if (tier !== 'high') add('plugins', 'low');
  for (const t of tips) if (!t.fix) delete t.current;

  if (config.isRemote()) tips.length = 0;   // el servidor está en otra máquina: los consejos de este PC no aplican
  return {
    remote: config.isRemote(), tier, play, totalGB, freeGB, cpus, cpu: os.cpus()[0]?.model || '', diskGB: disk,
    worldsize: s.worldsize, customMap: !!s.levelurl, need, budget: round1(Math.max(0, budget)), fits: need <= budget,
    tips: tips.map(({ fix, ...t }) => ({ ...t, fixable: fix })),
  };
}

async function apply(ids = [], play = false) {
  const a = analyze(play), pick = a.tips.filter(t => t.fixable && ids.includes(t.id));
  if (!pick.length) return { ...analyze(play), applied: [] };
  const s = config.get().server, patch = {};
  for (const t of pick) {
    if (t.id === 'worldsize') patch.worldsize = t.suggested;
    if (t.id === 'maxplayers') patch.maxplayers = t.suggested;
    if (t.id === 'tickrate') patch.tickrate = t.suggested;
    if (t.id === 'saveinterval') patch.saveinterval = t.suggested;
    if (t.id === 'priority') patch.highPriority = true;
    if (t.id === 'fps') patch.extraArgs = `${String(s.extraArgs || '').replace(/\+fps\.limit\s+\d+/g, '').trim()} +fps.limit ${t.suggested}`.trim();
  }
  config.update('server', patch);
  // Lo que se puede cambiar en caliente se manda ya; el resto vale desde el próximo arranque
  if (rcon.isConnected()) {
    if (patch.maxplayers) await rcon.command(`server.maxplayers ${patch.maxplayers}`).catch(() => {});
    if (patch.extraArgs) await rcon.command(`fps.limit ${pick.find(t => t.id === 'fps').suggested}`).catch(() => {});
    if (patch.saveinterval) await rcon.command(`server.saveinterval ${patch.saveinterval}`).catch(() => {});
  }
  log('panel', L('lowspec_applied', { n: pick.length }));
  const running = server.getStatus().status !== 'stopped';
  return { ...analyze(play), applied: pick.map(t => t.id), restart: running && pick.some(t => ['worldsize', 'tickrate', 'priority'].includes(t.id)) };
}

module.exports = { analyze, apply, needGB, fitSize, tierOf };
