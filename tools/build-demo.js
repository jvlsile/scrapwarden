#!/usr/bin/env node
// Genera la demo de la web (docs/demo/): el panel real, con un servidor de Rust simulado
// (tools/demo/fake-rust.js) y una semana de estadísticas de ejemplo. Graba las respuestas de la API y
// los mensajes en directo, y los empaqueta con tools/demo/runtime.js, que los sirve en el navegador.
// Uso: node tools/build-demo.js   (tarda ~1 minuto)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'demo');
const PORT = 18911, RCON = 28911, PASS = 'demo-rcon';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------- Copia temporal del panel con datos de ejemplo ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-demo-'));
const APP = path.join(TMP, 'app');
fs.cpSync(ROOT, APP, { recursive: true, filter: (s) => !/[\\/](\.git|docs|data|backups|server|steamcmd)([\\/]|$)/.test(s.slice(ROOT.length)) });
const DATA = path.join(APP, 'data');
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({
  server: { mode: 'remote', framework: 'oxide', hostname: '[EU] Scrapwarden Demo | 2x | Weekly', description: 'Weekly wipes, 2x gather, active admins.', maxplayers: 100, worldsize: 3500, seed: 1832 },
  remote: { host: '127.0.0.1', rconPort: RCON, rconPassword: PASS },
  public: { enabled: true, address: 'play.example.net:28015', tagline: 'Weekly wipes · 2x gather · Active admins', description: 'A friendly 2x server with weekly map wipes on Thursdays, monthly blueprint wipes and admins online every day. Teams of up to 4. Report cheaters with F7 and we act fast.', rules: ['No cheating, scripting or exploiting', 'Max team size: 4', 'No racism or harassment in chat', 'No building in monuments or blocking roads', 'Admin decisions are final'], links: { website: 'https://jvlsile.github.io/scrapwarden/' }, showPlayers: true, showRankings: true, showChart: true, showMap: true },
  wipes: { enabled: true, schedule: 'weekly', weekday: 4, time: '19:00', newSeed: true },
  schedule: { restarts: ['06:00'], restartWarningMinutes: 10 },
  rustmaps: { apiKey: '' },
  rates: { gather: 2, pickup: 2, quarry: 2 },
}, null, 2));

// Una semana de historial: [t, jugadores, cola, fps, entidades, cpu, ramMB] cada 5 minutos
const now = Date.now(), DAYMS = 864e5;
const samples = [];
for (let t = now - 7 * DAYMS; t < now; t += 5 * 60e3) {
  const h = new Date(t).getHours() + new Date(t).getMinutes() / 60;
  const wave = Math.max(0, Math.sin((h - 10) / 24 * Math.PI * 2)) ;
  const day = Math.floor((now - t) / DAYMS);
  const pl = Math.round(8 + wave * (42 - day * 3) + Math.sin(t / 7e5) * 2);
  samples.push([t, Math.max(2, pl), pl > 40 ? Math.round((pl - 40) / 2) : 0, Math.round(60 - pl / 6 + Math.sin(t / 3e5) * 2), Math.round(120000 + (7 - day) * 4200 + pl * 90), Math.round(25 + pl * 0.7), Math.round(6200 + pl * 30 + (7 - day) * 120)]);
}
const ids = Array.from({ length: 64 }, (_, i) => String(76561198000000000n + BigInt(1000 + i * 7919)));
const pad = (n) => String(n).padStart(2, '0');
const key = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const days = {}, playersDb = {};
const pnames = ['Kraken', 'lunaSol', 'DoorCamper', 'Mr. Pickles', 'xX_Raider_Xx', 'Valkyria', 'tomás', 'Brutus', 'nightowl', 'SulfurQueen', 'el_pescador', 'Hazel', 'Gr1nd', 'Botas', 'Captain Scrap', 'ruth'];
pnames.push('Ghost', 'Mia', 'old_salt', 'Nomad', 'Pixel', 'Rook', 'bearhunter', 'Zeta', 'Lobo', 'kiki', 'Tank', 'Orion', 'mr_bean', 'Skadi', 'Pepe', 'Juno', 'Rusty', 'Ivy', 'Frosty', 'Draco', 'sami', 'Odin', 'Nova', 'Bjorn', 'Cleo', 'Atlas', 'Hugo', 'Yuki', 'Dante', 'Lina', 'Moss', 'Kai', 'Vera', 'Felix', 'Nyx', 'Ragnar', 'Toto', 'Iris', 'Bram', 'Mika', 'Sol', 'Echo', 'Zane', 'Wren', 'Duke', 'Lola', 'Fen', 'Axel');
ids.forEach((id, i) => { playersDb[id] = { n: pnames[i] || `player${i}`, f: now - (i % 9) * DAYMS - 3600e3, l: now - (i % 5) * 3600e3, s: 3 + (i * 7) % 20 }; });
for (let d = 6; d >= 0; d--) {
  const k = key(now - d * DAYMS); const o = days[k] = { p: {}, k: {}, x: {}, h: {} };
  ids.forEach((id, i) => { if ((i + d) % 3 === 0 && i > 20) return; o.p[id] = 1800 + ((i * 977 + d * 131) % 14000); o.k[id] = (i * 3 + d) % 14; o.x[id] = (i + d * 2) % 9; o.h[id] = (i * 5 + d) % 6; });
}
fs.writeFileSync(path.join(DATA, 'stats.json'), JSON.stringify({ samples, days, players: playersDb, wipeStart: now - 4 * DAYMS }));

// ---------- Arranque ----------
const procs = [];
const run = (args, env = {}) => { const p = spawn(process.execPath, args, { cwd: APP, env: { ...process.env, ...env }, stdio: 'ignore' }); procs.push(p); return p; };
run([path.join(__dirname, 'demo', 'fake-rust.js'), String(RCON), PASS]);
run([path.join(APP, 'server.js')], { PORT: String(PORT), NO_PROXY: '*' });
const cleanup = () => { for (const p of procs) try { p.kill(); } catch {} fs.rmSync(TMP, { recursive: true, force: true }); };
process.on('exit', cleanup);

let cookie = '';
function req(method, p, body, raw = false) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { Cookie: cookie, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const sc = res.headers['set-cookie']; if (sc) cookie = sc.map(c => c.split(';')[0]).join('; ');
        const buf = Buffer.concat(chunks);
        if (raw) return resolve({ status: res.statusCode, buf });
        let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', () => resolve({ status: 0, json: null }));
    if (data) r.write(data); r.end();
  });
}

(async () => {
  for (let i = 0; i < 40; i++) { const r = await req('GET', '/api/setup'); if (r.status === 200) break; await sleep(500); }
  await req('POST', '/api/setup', { username: 'demo', password: 'Demo-pass-12345!' });
  await req('POST', '/api/login', { username: 'demo', password: 'Demo-pass-12345!' });
  console.log('panel listo, esperando datos en directo…');
  await sleep(35000);
  await req('GET', '/api/map'); // genera el mapa con el complemento simulado
  await sleep(2000);

  // ---------- Grabación de la API ----------
  const GETS = ['/api/setup', '/api/languages', '/api/me', '/api/users', '/api/audit', '/api/panel', '/api/rates', '/api/world', '/api/stats', '/api/stats?range=24h', '/api/stats?range=30d', '/api/stats?range=wipe',
    '/api/wipes', '/api/perf', '/api/public', '/api/discord', '/api/tickets', '/api/vip', '/api/remote', '/api/remote/files', '/api/banlist', '/api/update', '/api/diag', '/api/update/self', '/api/store',
    '/api/staff', '/api/status', '/api/config', '/api/console', '/api/players', '/api/bans', '/api/admins', '/api/watch', '/api/watch/alerts', '/api/watch/suspects', '/api/chat', '/api/mod',
    '/api/mod/policy', '/api/mod/filter', '/api/steam/settings', '/api/ipcheck', '/api/custommaps', '/api/structures', '/api/structures/history', '/api/rustmaps', '/api/teams', '/api/map',
    '/api/map/positions', '/api/plugins', '/api/plugins/updates', '/api/backups'];
  const get = {};
  for (const p of GETS) { const r = await req('GET', p); if (r.status === 200) get[p] = r.json; else console.log('  sin datos:', p, r.status); }
  // Rutas con parámetros: un ejemplo de cada una
  const pl = get['/api/players'] || [];
  if (pl[0]) {
    const inv = await req('GET', `/api/players/${pl[0].SteamID}/inventory`); if (inv.status === 200) get['inventory'] = inv.json;
    const wp = await req('GET', `/api/watch/player/${pl[4]?.SteamID || pl[0].SteamID}`); if (wp.status === 200) get['watchPlayer'] = wp.json;
    const mp = await req('GET', `/api/mod/${pl[1]?.SteamID || pl[0].SteamID}`); if (mp.status === 200) get['modPlayer'] = mp.json;
  }
  const tk = {};
  for (const t of (get['/api/tickets']?.items || [])) { const r = await req('GET', `/api/tickets/${t.id}`); if (r.status === 200) tk[t.id] = r.json; }
  get['tickets'] = tk;
  // Tienda de ejemplo (Tebex): cuenta conectada y compras ya entregadas
  const hAgo = (h) => Date.now() - h * 3600e3;
  const sp = get['/api/players'] || [];
  const buy = (h, k, pkg, cmds, ok = true) => ({ t: hAgo(h), payment: 'tbx-' + (8123401 + k), packages: [pkg], steamid: sp[k]?.SteamID || '', name: sp[k]?.DisplayName || '', kind: 'offline', ok,
    commands: cmds.map(c => ({ line: c.replace('{id}', sp[k]?.SteamID || ''), ok })) });
  const purchases = [
    buy(0.4, 3, 'VIP · 30 days', ['oxide.usergroup add {id} vip', 'say Thanks for supporting the server!']),
    buy(2.1, 9, 'Starter kit', ['inventory.giveto {id} rifle.ak 1', 'inventory.giveto {id} ammo.rifle 128']),
    buy(5.6, 0, 'VIP+ · 30 days', ['oxide.usergroup add {id} vipplus', 'oxide.grant user {id} kits.vipplus']),
    buy(19, 12, 'Skip queue · 7 days', ['oxide.usergroup add {id} priority']),
    buy(30, 6, 'Starter kit', ['inventory.giveto {id} rifle.ak 1', 'inventory.giveto {id} ammo.rifle 128']),
    buy(47, 14, 'VIP · 30 days', ['oxide.usergroup add {id} vip']),
  ];
  get['/api/store'] = {
    settings: { ...(get['/api/store']?.settings || {}), enabled: true, announce: true, discord: true, hasSecret: true, secretHint: '••••7f3a' },
    state: { status: 'ready', error: null, account: { name: 'Scrapwarden Demo Store', domain: 'demo-store.tebex.io' }, lastCheck: hAgo(0.02), nextCheck: Date.now() + 120e3, pending: 0, delayed: 0 },
    purchases, totals: { payments: 37, commands: 81 },
  };
  if (get['/api/watch']) Object.assign(get['/api/watch'], { installed: true, loaded: true }); // sin FTP no se puede mirar el archivo
  for (const k of Object.keys(get)) if (k.startsWith('/api/stats') && get[k]) get[k].online = (get['/api/players'] || []).length;
  // En modo remoto sin FTP no hay archivos: plugins y copias de ejemplo con la forma real de la API
  const ago = (h) => Date.now() - h * 3600e3;
  get['/api/plugins'] = [
    ['AdminRadar', 'Admin Radar', 'nivex', '5.3.9', 'Radar ESP for admins', true, true],
    ['BetterChat', 'Better Chat', 'LaserHydra', '5.2.15', 'Chat groups, colors and titles', true, true],
    ['CopyPaste', 'Copy Paste', 'misticos', '4.2.1', 'Copy and paste buildings', true, true],
    ['Kits', 'Kits', 'k1lly0u', '4.4.3', 'Create kits of items players can redeem', true, true],
    ['NTeleportation', 'NTeleportation', 'nivex', '1.8.6', 'Teleports, homes and town', true, true],
    ['RemoverTool', 'Remover Tool', 'Tryhard', '4.3.42', 'Remove building blocks and deployables', true, true],
    ['ScrapwardenBridge', 'ScrapwardenBridge', 'Scrapwarden', '1.8.0', 'Companion plugin for Scrapwarden', true, false],
    ['TruePVE', 'TruePVE', 'nivex', '2.2.3', 'Damage rules for PvE servers', false, true],
  ].map(([name, title, author, version, description, enabled, hasConfig], i) => ({ name, enabled, title, author, version, description, size: 18000 + i * 7331, modified: ago(20 + i * 13), hasConfig }));
  get['/api/plugins/updates'] = [{ name: 'Kits', installed: '4.4.3', latest: '4.4.5', onUmod: true, update: true }, { name: 'BetterChat', installed: '5.2.15', latest: '5.2.15', onUmod: true, update: false }];
  get['/api/backups'] = [1, 25, 49, 73].map((h, i) => ({ name: `rust_server_${['auto', 'auto', 'wipe', 'manual'][i]}_${i}.zip`, size: 412e6 - i * 31e6, created: ago(h) }));
  const img = await req('GET', '/api/map/image', null, true);
  const pubData = await req('GET', '/public-api/data');
  const pubMap = await req('GET', '/public-api/map.jpg', null, true);

  // ---------- Grabación de los mensajes en directo (WebSocket) ----------
  const { WebSocket } = require(path.join(APP, 'node_modules', 'ws'));
  const live = [];
  await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: cookie } });
    const t0 = Date.now();
    ws.on('message', (m) => { try { const j = JSON.parse(m.toString()); if (!['auth', 'hello'].includes(j.type)) live.push([Date.now() - t0, j]); } catch {} });
    ws.on('error', () => resolve());
    setTimeout(() => { ws.close(); resolve(); }, 45000);
  });

  // ---------- Empaquetado ----------
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true });
  if (img.status === 200) fs.writeFileSync(path.join(OUT, 'demo-map.jpg'), img.buf);
  const data = { builtAt: Date.now(), get, live };
  // La dirección interna del servidor simulado se sustituye por una de ejemplo
  const text = JSON.stringify(data).replace(/127\.0\.0\.1(:\d+)?/g, 'play.example.net$1').replace(new RegExp(String(RCON), 'g'), '28016');
  fs.writeFileSync(path.join(OUT, 'demo-data.js'), 'window.SW_DEMO = ' + text.replace(/</g, '\\u003c') + ';\n');
  fs.copyFileSync(path.join(__dirname, 'demo', 'runtime.js'), path.join(OUT, 'demo-runtime.js'));
  // Web pública del servidor: la misma página, con sus datos grabados como archivos estáticos
  fs.mkdirSync(path.join(OUT, 'public-api'), { recursive: true });
  if (pubData.status === 200) fs.writeFileSync(path.join(OUT, 'public-api', 'data'), JSON.stringify(pubData.json).replace(/127\.0\.0\.1/g, 'play.example.net'));
  if (pubMap.status === 200) fs.writeFileSync(path.join(OUT, 'public-api', 'map.jpg'), pubMap.buf);
  let sh = fs.readFileSync(path.join(OUT, 'server.html'), 'utf8');
  sh = sh.replace('<head>', '<head>\n<meta name="robots" content="noindex">');
  sh = sh.replace('<base href="/">', ''); // en GitHub Pages la demo no está en la raíz del dominio
  sh = sh.replace('</body>', '<div style="position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:50;display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:center;max-width:calc(100vw - 24px);padding:8px 14px;border-radius:12px;background:#1b2329;border:1px solid #E0A93B;color:#E6EBEE;font:14px/1.35 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45)"><span>Public server page made by Scrapwarden · demo with sample data</span><a href="./" style="color:#0D2621;background:#5BB5A2;border-radius:8px;padding:5px 11px;font-weight:600;text-decoration:none">Back to the panel</a></div>\n</body>');
  fs.writeFileSync(path.join(OUT, 'server.html'), sh);
  // El panel abre la web pública en /server; en la demo es server.html junto al panel
  const appjs = path.join(OUT, 'app.js');
  fs.writeFileSync(appjs, fs.readFileSync(appjs, 'utf8').replace('const pubUrl = () => `${location.origin}/server`;', "const pubUrl = () => new URL('server.html', location.href).href;"));
  // Los scripts de la demo se cargan antes que app.js para sustituir fetch y WebSocket
  let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');
  html = html.replace(/<script src="app\.js/, '<script src="demo-data.js"></script>\n<script src="demo-runtime.js"></script>\n<script src="app.js');
  html = html.replace('<head>', '<head>\n<meta name="robots" content="noindex">');
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  const kb = Math.round(fs.statSync(path.join(OUT, 'demo-data.js')).size / 1024);
  console.log(`docs/demo listo: ${Object.keys(get).length} respuestas, ${live.length} mensajes en directo, ${kb} KB de datos`);
  process.exit(0);
})();
