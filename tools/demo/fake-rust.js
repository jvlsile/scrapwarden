// Servidor de Rust simulado (WebRCON + respuestas de ScrapwardenBridge) para generar la demo de la web.
// No es un servidor de verdad: responde como uno para que el panel genere datos realistas.
// Uso: node tools/demo/fake-rust.js <puerto> <contraseña>
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require(path.join(__dirname, '..', '..', 'node_modules', 'ws'));

const PORT = +process.argv[2] || 28099, PASS = process.argv[3] || 'demo';
const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'map.json'), 'utf8'));
const IMG = fs.readFileSync(path.join(__dirname, 'map.jpg')).toString('base64');
const started = Date.now();
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

const NAMES = ['Kraken', 'lunaSol', 'DoorCamper', 'Mr. Pickles', 'xX_Raider_Xx', 'Valkyria', 'tomás', 'Brutus', 'nightowl', 'SulfurQueen', 'el_pescador', 'Hazel', 'Gr1nd', 'Botas', 'Captain Scrap', 'ruth'];
const TEAMS = [[0, 1, 2], [3, 4], [5, 6, 7, 8], [9, 10]];
const players = NAMES.map((n, i) => {
  const a = rnd() * Math.PI * 2, d = 150 + rnd() * 900;
  return { id: String(76561198000000000n + BigInt(1000 + i * 7919)), name: n, x: Math.cos(a) * d, z: Math.sin(a) * d, rot: rnd() * 360, vx: 0, vz: 0, hp: 60 + Math.round(rnd() * 40), ping: 20 + Math.round(rnd() * 90), conn: 600 + Math.round(rnd() * 9000), ip: `203.0.113.${20 + i}`, team: 0 };
});
TEAMS.forEach((t, i) => t.forEach(p => { players[p].team = 1000 + i; }));
const sleepers = ['Ghost', 'Mia', 'old_salt', 'Nomad'].map((n, i) => ({ id: String(76561198000000000n + BigInt(9000 + i * 13)), name: n, x: -600 + i * 380, z: -200 + i * 150, rot: 0, hp: 100, team: 0 }));
const events = [{ kind: 'cargo', x: 1700, z: -900 }, { kind: 'heli', x: -300, z: 600 }];

function step() {
  for (const p of players) {
    p.vx = p.vx * 0.8 + (rnd() - 0.5) * 14; p.vz = p.vz * 0.8 + (rnd() - 0.5) * 14;
    p.x += p.vx; p.z += p.vz;
    const r = Math.hypot(p.x, p.z); if (r > 1000) { p.x *= 1000 / r; p.z *= 1000 / r; p.vx = -p.vx; p.vz = -p.vz; }
    p.rot = (Math.atan2(p.vx, p.vz) * 180 / Math.PI + 360) % 360;
  }
  events[0].x -= 6; events[0].z += 3; if (events[0].x < -1800) events[0].x = 1800;
  const t = (Date.now() - started) / 20000; events[1].x = Math.cos(t) * 800; events[1].z = Math.sin(t) * 700;
}
setInterval(step, 1000);

const ITEMS = [['rifle.ak', 'Assault Rifle', 1, 0.82], ['ammo.rifle', '5.56 Rifle Ammo', 128, -1], ['metal.facemask', 'Metal Facemask', 1, 0.7], ['metal.plate.torso', 'Metal Chest Plate', 1, 0.64], ['roadsign.kilt', 'Road Sign Kilt', 1, 0.9], ['hoodie', 'Hoodie', 1, 0.95], ['pants', 'Pants', 1, 0.9], ['shoes.boots', 'Boots', 1, 0.88], ['syringe.medical', 'Medical Syringe', 4, -1], ['bandage', 'Bandage', 6, -1], ['bearmeat.cooked', 'Cooked Bear Meat', 8, -1], ['pistol.semiauto', 'Semi-Automatic Pistol', 1, 0.5], ['ammo.pistol', 'Pistol Bullet', 64, -1], ['wood', 'Wood', 2400, -1], ['stones', 'Stones', 1800, -1], ['metal.fragments', 'Metal Fragments', 950, -1], ['scrap', 'Scrap', 412, -1], ['explosive.satchel', 'Satchel Charge', 2, -1], ['hammer', 'Hammer', 1, 0.99], ['building.planner', 'Building Plan', 1, -1]];
const it = (k, slot) => { const [shortname, name, amount, condition] = ITEMS[k]; return { slot, shortname, name, amount, skin: 0, condition, ammo: shortname.startsWith('rifle') || shortname.startsWith('pistol') ? 24 : -1, mods: shortname === 'rifle.ak' ? ['Holosight', 'Muzzle Boost'] : null }; };
function inventory(p) {
  return { steamid: p.id, name: p.name, online: true, sleeping: false, dead: false, health: p.hp, position: { x: Math.round(p.x), y: 30, z: Math.round(p.z) },
    wear: { capacity: 8, items: [2, 3, 4, 7].map((k, i) => it(k, i)) },
    belt: { capacity: 6, items: [0, 11, 8, 9, 10, 18].map((k, i) => it(k, i)) },
    main: { capacity: 24, items: [1, 12, 13, 14, 15, 16, 17, 19, 5, 6].map((k, i) => it(k, i + 2)) } };
}
const dump = (p) => ({ steamid: p.id, name: p.name, x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, rot: Math.round(p.rot), team: String(p.team), health: p.hp, dead: false });

function reply(cmd) {
  const [c, ...a] = cmd.trim().split(/\s+/);
  switch (c) {
    case 'serverinfo': return JSON.stringify({ Hostname: '[EU] Scrapwarden Demo | 2x | Weekly', MaxPlayers: 100, Players: players.length, Queued: 2, Joining: 1, EntityCount: 148213, GameTime: '12/10/2026 14:22:05', Uptime: Math.round((Date.now() - started) / 1000) + 86400 * 2 + 3600 * 5, Map: 'Procedural Map', Framerate: 58 + Math.round(rnd() * 6), Memory: 7412, MemoryUsageSystem: 9120, Collections: 912, NetworkIn: 412000, NetworkOut: 1880000, Restarting: false, SaveCreatedTime: new Date(Date.now() - 4 * 864e5).toISOString(), Version: 2605, Protocol: '2605.268.1' });
    case 'playerlist': return JSON.stringify(players.map(p => ({ SteamID: p.id, OwnerSteamID: '0', DisplayName: p.name, Ping: p.ping, Address: `${p.ip}:${50000 + (p.id.slice(-4) % 9000)}`, ConnectedSeconds: p.conn + Math.round((Date.now() - started) / 1000), VoiationLevel: 0, CurrentLevel: 0, UnspentXp: 0, Health: p.hp })));
    case 'banlistex': return '1 76561198011112222 "xX_Aimbot_Xx" "Cheating (aimbot)" -1\n2 76561198033334444 "spammer" "Advertising" 1797000000\n3 76561198055556666 "Ban evader" "Alt account of a banned player" -1';
    case 'moderatorlist': return '';
    case 'oxide.version': return 'Oxide.Rust Version: 2.0.6512';
    case 'c.version': return '';
    case 'env.time': return 'env.time: "14.2"';
    case 'server.pve': return 'server.pve: "False"';
    case 'status': return `hostname: [EU] Scrapwarden Demo\nplayers : ${players.length} (100 max)`;
    case 'scrapwarden.ping': return JSON.stringify({ ok: true, version: '1.8.0' });
    case 'scrapwarden.map': return JSON.stringify({ image: IMG, width: MAP.width, height: MAP.height, worldSize: MAP.worldSize, seed: MAP.seed, scale: MAP.scale, oceanMargin: MAP.oceanMargin, monuments: MAP.monuments });
    case 'scrapwarden.positions': return JSON.stringify({ players: players.map(dump), sleepers: sleepers.map(dump), events });
    case 'scrapwarden.teams': return JSON.stringify({ teams: TEAMS.map((t, i) => ({ id: String(1000 + i), leader: players[t[0]].id, members: t.map(k => ({ steamid: players[k].id, name: players[k].name, online: true })) })), cupboards: [{ id: '91234', pos: { x: -420, y: 22, z: 310 }, authed: TEAMS[2].map(k => players[k].id) }, { id: '91240', pos: { x: -400, y: 22, z: 330 }, authed: [players[7].id, players[12].id] }] });
    case 'scrapwarden.inventory': { const p = players.find(x => x.id === a[0]) || players[0]; return JSON.stringify(inventory(p)); }
    case 'scrapwarden.rates': return JSON.stringify({ ok: true, rates: {} });
    case 'scrapwarden.paste.history': return JSON.stringify({ copypaste: true, version: '4.2.1', items: [{ id: 3, file: 'arena_pvp', x: 640, z: 120, rot: 90, at: Date.now() - 3 * 3600e3, count: 312, alive: 309 }, { id: 2, file: 'trader_hut', x: -180, z: -420, rot: 0, at: Date.now() - 26 * 3600e3, count: 58, alive: 58 }] });
    default:
      if (c.startsWith('scrapwarden.')) return JSON.stringify({ ok: true });
      return '';
  }
}

const wss = new WebSocketServer({ port: PORT });
const clients = new Set();
wss.on('connection', (ws, req) => {
  if (req.url !== '/' + PASS) { ws.close(); return; }
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    ws.send(JSON.stringify({ Identifier: m.Identifier, Message: reply(String(m.Message || '')), Type: 'Generic', Stacktrace: '' }));
  });
});
const push = (Message, Type = 'Generic') => { for (const ws of clients) ws.send(JSON.stringify({ Identifier: -1, Message, Type, Stacktrace: '' })); };
const ev = (o) => push('RPANEL|' + JSON.stringify(o));

const CHAT = [[0, 'anyone selling sulfur? paying scrap'], [5, 'wipe was great this week'], [9, 'heli is over launch site right now'], [3, 'who is building near the dome lol'], [12, 'gg on the raid last night'], [7, 'admin, can we get a trader at outpost?'], [1, 'roof camper at T14 again'], [14, '¿alguien de España? buscamos grupo'], [10, 'cargo just spawned east'], [4, 'lf 2 for oil rig, have keycards']];
const CONSOLE = ['Saved 148,213 ents, cache(0.12), write(0.08), disk(0.03).', 'Kraken[76561198000001000] was killed by xX_Raider_Xx[76561198000032676]', '[event] assets/prefabs/npc/cargo plane/cargo_plane.prefab', 'Calling hook OnServerSave took 12ms', 'SulfurQueen[76561198000072071] has auth level 0', '[Oxide] 14:22 [Info] [ScrapwardenBridge] chat filter: 1 message blocked', 'Gr1nd joined [windows/76561198000096028]', 'Hazel[76561198000088109] disconnecting: disconnect'];
let ci = 0, li = 0, tick = 0;
setInterval(() => {
  tick++;
  if (!clients.size) return;
  if (tick % 6 === 0) { const [k, msg] = CHAT[ci++ % CHAT.length]; const p = players[k]; push(JSON.stringify({ Channel: tick % 12 === 0 ? 1 : 0, Message: msg, UserId: p.id, Username: p.name, Color: '#5af', Time: Math.floor(Date.now() / 1000) }), 'Chat'); }
  if (tick % 4 === 0) push(CONSOLE[li++ % CONSOLE.length]);
}, 1000);
// Eventos del complemento poco después de conectar el panel: reportes F7, conexiones, combates sospechosos
function burst() {
  players.forEach((p) => ev({ type: 'connect', steamid: p.id, name: p.name, ip: p.ip }));
  const rep = (from, to, subject, message, kind) => ev({ type: 'report', steamid: players[to].id, name: players[to].name, reporter: players[from].id, reporterName: players[from].name, subject, message, kind });
  rep(5, 4, 'Cheating', 'He hit me 6 times through a wall at the dome, check him please', 'cheat');
  rep(11, 4, 'Aimbot', 'every shot is a headshot from 200m', 'cheat');
  rep(9, 1, 'Abusive', 'Keeps insulting everyone in global chat', 'abusive');
  rep(13, 2, 'Flying', 'Flying around our base, no hacks??', 'cheat');
  for (let i = 0; i < 9; i++) ev({ type: 'hit', steamid: players[4].id, name: players[4].name, victimName: players[(i % 10) + 5].name, weapon: 'rifle.ak', distance: 180 + i * 12, headshot: i < 8 });
  ev({ type: 'kill', steamid: players[4].id, name: players[4].name, victimName: players[6].name, weapon: 'rifle.bolt', distance: 412, headshot: true });
  for (let i = 0; i < 4; i++) ev({ type: 'violation', steamid: players[2].id, name: players[2].name, kind: i % 2 ? 'NoClip' : 'FlyHack', amount: 2 + i, pos: { x: 120, y: 80, z: -300 } });
  ev({ type: 'chatblock', steamid: players[1].id, name: players[1].name, message: '*** (blocked word)' });
}
let bursted = false;
wss.on('connection', () => { if (!bursted) { bursted = true; setTimeout(burst, 8000); } });
console.log('fake rust on', PORT);
