// Varios servidores guardados, uno encendido cada vez.
// Cada servidor tiene su carpeta de Rust, sus ajustes del panel (rates, PvE, misiones, habilidades, amigos,
// tareas, página pública…) y sus datos (jugadores, estadísticas, chat, alertas, staff, VIP, tickets, wipes).
// Los usuarios del panel, la lista de baneos y el registro de actividad son comunes.
// El cambio de servidor se hace al arrancar el panel (applyPending), antes de que se carguen los módulos,
// para que nadie escriba los datos del servidor anterior encima de los del nuevo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const FILE = path.join(config.DATA_DIR, 'servers.json');
const PDIR = path.join(config.DATA_DIR, 'servers');
const PENDING = path.join(config.DATA_DIR, 'servers-switch.json');
const SERVERS_ROOT = path.join(config.ROOT, 'servers');
const KEYS = ['server', 'remote', 'rates', 'pve', 'friends', 'quests', 'skills', 'schedule', 'wizard', 'public', 'rustmaps'];
const DATA = ['alerts.json', 'chat.json', 'disabled-plugins', 'map', 'moderation.json', 'perf.json', 'players.json', 'staff.json', 'stats.json', 'store.json', 'tickets.json', 'vip.json', 'wipes.json'];

let db = null;
const E = (code, params) => require('./i18n').E(code, params);   // perezoso: este módulo se carga antes que el resto
function read() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = null; }
  if (!db || !Array.isArray(db.list) || !db.list.length) {
    const c = config.get();
    db = { active: 'srv1', list: [{ id: 'srv1', name: (c.server.hostname || 'Servidor 1').slice(0, 40), created: Date.now() }] };
    write();
  }
  return db;
}
function write() { fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db, null, 2)); }
const pdir = (id) => path.join(PDIR, id);
function snapshot() {
  const c = config.get(), o = {};
  for (const k of KEYS) if (c[k] !== undefined) o[k] = c[k];
  o.paths = { server: c.paths.server, backups: c.paths.backups };
  return JSON.parse(JSON.stringify(o));
}
function readProfile(id) { try { return JSON.parse(fs.readFileSync(path.join(pdir(id), 'profile.json'), 'utf8')); } catch { return null; } }
function writeProfile(id, p) { fs.mkdirSync(pdir(id), { recursive: true }); fs.writeFileSync(path.join(pdir(id), 'profile.json'), JSON.stringify(p, null, 2)); }
function moveData(fromDir, toDir) {
  fs.mkdirSync(toDir, { recursive: true });
  for (const f of DATA) {
    const a = path.join(fromDir, f), b = path.join(toDir, f);
    if (!fs.existsSync(a)) { fs.rmSync(b, { recursive: true, force: true }); continue; }
    fs.rmSync(b, { recursive: true, force: true });
    try { fs.renameSync(a, b); } catch { fs.cpSync(a, b, { recursive: true }); fs.rmSync(a, { recursive: true, force: true }); }
  }
}
function moveIn(fromDir) {
  for (const f of DATA) {
    const a = path.join(fromDir, f), b = path.join(config.DATA_DIR, f);
    fs.rmSync(b, { recursive: true, force: true });
    if (!fs.existsSync(a)) continue;
    try { fs.renameSync(a, b); } catch { fs.cpSync(a, b, { recursive: true }); fs.rmSync(a, { recursive: true, force: true }); }
  }
}

// Al arrancar: si se pidió cambiar de servidor, se guarda el actual y se carga el nuevo
function applyPending() {
  if (!fs.existsSync(PENDING)) { read(); return null; }
  let to = null;
  try { to = JSON.parse(fs.readFileSync(PENDING, 'utf8')).to; } catch {}
  fs.rmSync(PENDING, { force: true });
  const d = read(), target = d.list.find(x => x.id === to);
  if (!target || to === d.active) return null;
  const from = d.active;
  writeProfile(from, snapshot());
  moveData(config.DATA_DIR, path.join(pdir(from), 'data'));
  const p = readProfile(to) || {};
  const c = config.get();
  for (const k of KEYS) { if (p[k] !== undefined) c[k] = p[k]; else delete c[k]; }
  c.paths = { ...c.paths, ...(p.paths || {}) };
  moveIn(path.join(pdir(to), 'data'));
  config.save();
  config.load();   // vuelve a poner los valores por defecto de lo que falte
  d.active = to; write();
  console.log(`  Servidor activo: ${target.name}`);
  return { from, to };
}

const hasRust = (dir) => { try { return fs.existsSync(path.join(dir, 'RustDedicated.exe')) || fs.existsSync(path.join(dir, 'RustDedicated')); } catch { return false; } };
function summary(p) {
  const s = p.server || {};
  return { folder: p.paths?.server || '', installed: !!p.paths?.server && hasRust(p.paths.server), hostname: s.hostname || '', worldsize: s.worldsize || null,
    maxplayers: s.maxplayers || null, framework: s.framework || 'none', remote: (s.mode || 'local') === 'remote', template: p.wizard?.template || null };
}
function view() {
  const d = read();
  const st = require('./server').getStatus();
  return {
    active: d.active,
    status: st.status,
    list: d.list.map(x => ({ ...x, active: x.id === d.active, ...summary(x.id === d.active ? snapshot() : (readProfile(x.id) || {})) })),
  };
}

const cleanName = (v) => String(v || '').replace(/[<>\r\n"]/g, '').trim().slice(0, 40);
function create(input = {}) {
  const d = read();
  if (d.list.length >= 20) throw E('srv_too_many');
  const name = cleanName(input.name);
  if (!name) throw E('srv_need_name');
  const id = 'srv-' + crypto.randomBytes(3).toString('hex');
  const mode = ['fresh', 'copy', 'existing'].includes(input.mode) ? input.mode : 'fresh';
  let folder = path.join(SERVERS_ROOT, id);
  if (mode === 'existing') {
    folder = path.resolve(String(input.folder || '').trim());
    let st; try { st = fs.statSync(folder); } catch {}
    if (!st || !st.isDirectory()) throw E('srv_bad_folder');
    if (d.list.some(x => (x.id === d.active ? snapshot() : readProfile(x.id) || {}).paths?.server === folder)) throw E('srv_folder_used');
  } else fs.mkdirSync(folder, { recursive: true });
  let p;
  if (mode === 'copy') p = snapshot();
  else {
    const def = config.defaultsCopy(), cur = config.get();
    // Mismos puertos y contraseña RCON que el actual (solo hay uno encendido cada vez)
    p = { server: { ...def.server, port: cur.server.port, queryPort: cur.server.queryPort, rconPort: cur.server.rconPort, appPort: cur.server.appPort, rconPassword: cur.server.rconPassword, framework: mode === 'existing' ? cur.server.framework : def.server.framework } };
  }
  p.server = { ...p.server, hostname: name };
  p.paths = { server: folder, backups: path.join(config.ROOT, 'backups', id) };
  if (mode !== 'copy') p.wizard = { done: false };
  writeProfile(id, p);
  d.list.push({ id, name, created: Date.now() });
  write();
  return view();
}
function rename(id, name) {
  const d = read(), x = d.list.find(s => s.id === id);
  if (!x) throw E('srv_not_found');
  const n = cleanName(name); if (!n) throw E('srv_need_name');
  x.name = n; write();
  return view();
}
// Cambiar de servidor: con el servidor apagado; el panel se reinicia y carga el otro
function switchTo(id) {
  const d = read();
  if (!d.list.some(x => x.id === id)) throw E('srv_not_found');
  if (id === d.active) throw E('srv_already');
  const st = require('./server').getStatus();
  if (st.status !== 'stopped' && !config.isRemote()) throw E('srv_running');
  fs.writeFileSync(PENDING, JSON.stringify({ to: id, at: Date.now() }));
  setTimeout(() => require('./selfupdate').restartProcess(), 700);
  return { ok: true, restarting: true };
}
// Borrar un servidor guardado (nunca el activo). Con files, también su carpeta de Rust, si es seguro.
function remove(id, files = false) {
  const d = read(), x = d.list.find(s => s.id === id);
  if (!x) throw E('srv_not_found');
  if (id === d.active) throw E('srv_active');
  const p = readProfile(id) || {};
  let deletedFolder = false;
  if (files && p.paths?.server) {
    const dir = path.resolve(p.paths.server);
    const inside = dir.startsWith(SERVERS_ROOT + path.sep);
    const safe = dir !== path.parse(dir).root && !config.ROOT.startsWith(dir) && (inside || hasRust(dir));
    const usedByOther = d.list.some(s => s.id !== id && (s.id === d.active ? snapshot() : readProfile(s.id) || {}).paths?.server === dir);
    if (!safe || usedByOther) throw E('srv_unsafe_delete', { dir });
    fs.rmSync(dir, { recursive: true, force: true });
    deletedFolder = true;
  }
  fs.rmSync(pdir(id), { recursive: true, force: true });
  d.list = d.list.filter(s => s.id !== id);
  write();
  return { ...view(), deletedFolder };
}
const activeName = () => { const d = read(); return d.list.find(x => x.id === d.active)?.name || ''; };

module.exports = { applyPending, view, create, rename, switchTo, remove, activeName };
