// «Jugar con amigos»: partida privada con lista de invitados y comprobador de si los amigos pueden entrar.
const os = require('os');
const config = require('./config');
const rcon = require('./rcon');
const watch = require('./watch');
const server = require('./server');
const upnp = require('./upnp');
const { bus, log } = require('./bus');
const { E, L, tr } = require('./i18n');

const DEFAULTS = { enabled: false, list: [] };   // list: [{ steamid, name, at }]
const cur = () => { const f = config.get().friends || {}; return { ...DEFAULTS, ...f, list: Array.isArray(f.list) ? f.list : [] }; };
const lang = () => config.get().panel.notifyLang || 'es';
const online = () => !!(rcon.isConnected && rcon.isConnected());
const ID_RE = /^7656119\d{10}$/;

let lastApply = null;

async function apply() {
  if (!online() || !watch.isBridgeLoaded()) return null;
  const c = cur();
  const payload = { enabled: c.enabled, ids: c.list.map(x => x.steamid), msg: tr(lang(), 'game.friends_denied') };
  const out = await watch.rconJson(`scrapwarden.friends ${Buffer.from(JSON.stringify(payload)).toString('base64')}`, 8000).catch(() => null);
  if (out && out.ok) lastApply = out;
  return out;
}

// Acepta un SteamID64, un enlace /profiles/<id> o un enlace /id/<nombre> (este último necesita la clave de Steam)
async function resolveId(input) {
  const s = String(input || '').trim();
  const direct = /(7656119\d{10})/.exec(s);
  if (direct) return direct[1];
  const vanity = /steamcommunity\.com\/id\/([\w-]{2,64})/i.exec(s)?.[1] || (/^[\w-]{2,32}$/.test(s) ? s : null);
  if (!vanity) throw E('friends_bad_id');
  const key = (config.get().steam || {}).apiKey;
  if (!key) throw E('friends_vanity_key');
  const r = await fetch(`https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(key)}&vanityurl=${encodeURIComponent(vanity)}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  const id = j?.response?.success === 1 ? j.response.steamid : null;
  if (!id || !ID_RE.test(id)) throw E('friends_not_found', { name: vanity });
  return id;
}

async function add(input, name) {
  const id = await resolveId(input);
  const c = cur();
  if (c.list.some(x => x.steamid === id)) throw E('friends_dup');
  if (c.list.length >= 200) throw E('friends_too_many');
  const nm = String(name || '').trim().slice(0, 40) || (watch.displayName(id) !== id ? watch.displayName(id) : '');
  config.update('friends', { ...c, list: [...c.list, { steamid: id, name: nm, at: Date.now() }] });
  await apply();
  return view();
}

async function remove(id) {
  const c = cur();
  config.update('friends', { ...c, list: c.list.filter(x => x.steamid !== String(id)) });
  await apply();
  return view();
}

async function setEnabled(on) {
  const c = cur();
  if (on && !c.list.length) throw E('friends_empty');
  config.update('friends', { ...c, enabled: !!on });
  const out = await apply();
  log('panel', L(on ? 'friends_on' : 'friends_off', { n: c.list.length }));
  return { ...(await view()), kicked: out?.kicked || 0, applied: !!(out && out.ok) };
}

async function view() {
  const c = cur();
  const invited = new Set(c.list.map(x => x.steamid));
  return {
    enabled: c.enabled,
    list: c.list.map(x => ({ ...x, name: x.name || (watch.displayName(x.steamid) !== x.steamid ? watch.displayName(x.steamid) : '') })),
    candidates: (watch.recentPlayers ? watch.recentPlayers(30) : []).filter(p => !invited.has(p.steamid)).slice(0, 12),
    bridge: !!watch.isBridgeLoaded(), online: online(),
    hasSteamKey: !!(config.get().steam || {}).apiKey,
  };
}

// ---------- ¿Pueden entrar mis amigos? ----------
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.)/.test(ip || '');
const isCgnat = (ip) => { const m = /^100\.(\d+)\./.exec(ip || ''); return !!m && +m[1] >= 64 && +m[1] <= 127; };

async function publicIp() {
  for (const url of ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json']) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (/^\d+\.\d+\.\d+\.\d+$/.test(j.ip)) return j.ip;
    } catch { /* siguiente */ }
  }
  return null;
}

async function steamSees(ip, gamePort, queryPort) {
  try {
    const r = await fetch(`https://api.steampowered.com/ISteamApps/GetServersAtAddress/v1/?addr=${ip}`, { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    const list = j?.response?.servers || [];
    return list.some(s => s.appid === 252490 && (s.gameport === gamePort || String(s.addr || '').endsWith(':' + queryPort)));
  } catch { return null; }   // no se pudo preguntar a Steam
}

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

async function check() {
  const s = config.get().server;
  const remote = config.isRemote();
  const st = server.getStatus();
  const running = st.status === 'running' || st.status === 'online' || online();
  const ip = remote ? config.get().remote.host : await publicIp();
  const gamePort = +s.port || 28015, queryPort = +s.queryPort || 28017;
  const sees = running && ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? await steamSees(ip, gamePort, queryPort) : null;
  let router = null;
  if (!remote && !sees) router = await upnp.probe().catch(() => null);
  const cgnat = !!(router?.wan && ip && router.wan !== ip && (isCgnat(router.wan) || isPrivate(router.wan)));
  return {
    running, remote, ip, gamePort, queryPort,
    reachable: sees,                         // true: Steam lo ve desde fuera; false: no lo ve; null: no se pudo comprobar
    upnp: router ? { found: !!router.found, router: router.router || null } : null,
    cgnat,
    lan: remote ? [] : lanIps(),
    connect: ip ? `${ip}:${gamePort}` : null,
    startedAgo: st.startedAt ? Date.now() - st.startedAt : null,
  };
}

async function openPorts() {
  if (config.isRemote()) throw E('friends_upnp_remote');
  const s = config.get().server;
  const gamePort = +s.port || 28015, queryPort = +s.queryPort || 28017;
  const r = await upnp.mapPorts([{ port: gamePort, proto: 'UDP' }, { port: queryPort, proto: 'UDP' }]);
  if (r.ok) log('panel', L('friends_upnp_ok', { ports: `${gamePort}, ${queryPort}`, lan: r.lan }));
  return r;
}

function start() {
  bus.on('rcon', ({ connected }) => { if (connected) setTimeout(() => apply().catch(() => {}), 9500); });
  bus.on('bridge_ready', () => { setTimeout(() => apply().catch(() => {}), 3000); });
  bus.on('friends_denied', (ev) => log('panel', L('friends_denied', { name: String(ev.name || '?'), id: String(ev.steamid || '') })));
}

module.exports = { start, view, add, remove, setEnabled, check, openPorts, apply, DEFAULTS };
