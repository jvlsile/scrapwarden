// Estructuras: biblioteca de archivos de CopyPaste y pegado en vivo en una posición del mapa.
// Los archivos viven en <framework>/data/copypaste/ del servidor (en local o por FTP/SFTP). Pegar,
// deshacer y el historial van por RCON a ScrapwardenBridge, que llama a la API de CopyPaste.
const config = require('./config');
const files = require('./files');
const { log, bus } = require('./bus');
const { E, L } = require('./i18n');

const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_FILE = 3.5 * 1024 * 1024; // cabe en base64 dentro del límite de 5 MB de las peticiones
// Opciones de pegado de CopyPaste que se ofrecen en el panel (nombre → valor por defecto)
const OPTIONS = { autoheight: false, stability: true, deployables: true, inventories: true, vending: true, auth: false };
const DEFAULTS = { auto: [] };

const settings = () => ({ ...DEFAULTS, ...(config.get().structures || {}) });
const watch = () => require('./watch');

function dir() {
  const fw = config.get().server.framework;
  if (fw !== 'oxide' && fw !== 'carbon') throw E('structures_no_framework');
  return `${fw}/data/copypaste`;
}
function fsx() {
  const f = files.current();
  if (!f) throw E('structures_no_files');
  return f;
}
function checkName(name) {
  const n = String(name || '').replace(/\.json$/i, '');
  if (!NAME_RE.test(n)) throw E('structures_bad_name');
  return n;
}

// ---------- Biblioteca ----------
async function list() {
  let entries = [];
  try { entries = await fsx().list(dir()); } catch (e) { if (e.code === 'structures_no_framework' || e.code === 'structures_no_files') throw e; entries = []; }
  return entries.filter(e => !e.dir && /\.json$/i.test(e.name))
    .map(e => ({ name: e.name.replace(/\.json$/i, ''), size: e.size || 0, mtime: e.mtime || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Comprueba que es un archivo de CopyPaste (objeto con una lista "entities") antes de guardarlo
function validate(buf) {
  if (buf.length > MAX_FILE) throw E('structures_too_big', { mb: MAX_FILE / 1048576 });
  let j;
  try { j = JSON.parse(buf.toString('utf8')); } catch { throw E('structures_not_copypaste'); }
  if (!j || !Array.isArray(j.entities)) throw E('structures_not_copypaste');
  return j.entities.length;
}

async function upload(name, base64) {
  const n = checkName(name);
  const buf = Buffer.from(String(base64 || ''), 'base64');
  const count = validate(buf);
  await fsx().write(`${dir()}/${n}.json`, buf);
  log('panel', L('structures_uploaded', { name: n, count }));
  return { name: n, count, list: await list() };
}

async function download(name) {
  const n = checkName(name);
  const buf = await fsx().read(`${dir()}/${n}.json`);
  return { name: n, base64: Buffer.from(buf).toString('base64') };
}

async function remove(name) {
  const n = checkName(name);
  await fsx().remove(`${dir()}/${n}.json`);
  settingsUpdate({ auto: settings().auto.filter(a => a.file !== n) });
  return list();
}

function settingsUpdate(patch) { config.update('structures', { ...settings(), ...patch }); }

// ---------- Pegar en vivo ----------
const num = (v, min, max) => { const n = Number(v); if (!Number.isFinite(n)) throw E('structures_bad_pos'); return Math.min(max, Math.max(min, n)); };
function pasteArgs(p) {
  const opts = { ...OPTIONS, ...(p.options || {}) };
  const flags = [];
  for (const k of Object.keys(OPTIONS)) flags.push(k, opts[k] ? 'true' : 'false');
  return flags;
}

async function paste(p = {}) {
  const file = checkName(p.file);
  const x = num(p.x, -10000, 10000), z = num(p.z, -10000, 10000);
  const rot = ((Math.round(Number(p.rot) || 0) % 360) + 360) % 360;
  const lift = num(p.lift ?? 0, -50, 200);
  const cmd = `scrapwarden.paste ${file} ${x.toFixed(1)} ${z.toFixed(1)} ${rot} ${lift} ${pasteArgs(p).join(' ')}`;
  const r = await watch().rconJson(cmd, 30000);
  if (!r) throw E('bridge_missing');
  if (r.error === 'copypaste_missing') throw E('structures_no_copypaste');
  if (r.error === 'out_of_map') throw E('structures_out_of_map');
  if (r.error === 'bad_name') throw E('structures_bad_name');
  if (r.error) throw E('structures_paste_failed', { msg: String(r.message || r.error).slice(0, 200) });
  log('panel', L('structures_pasted', { name: file, x: Math.round(x), z: Math.round(z) }));
  return { ok: true, id: r.id };
}

async function history() {
  const r = await watch().rconJson('scrapwarden.paste.history', 15000);
  if (!r) throw E('bridge_missing');
  return r;
}

async function undo(id) {
  const n = Math.round(Number(id));
  if (!(n > 0)) throw E('structures_bad_pos');
  const r = await watch().rconJson(`scrapwarden.paste.undo ${n}`, 30000);
  if (!r) throw E('bridge_missing');
  if (r.error === 'not_found') throw E('structures_undo_missing');
  if (r.error) throw E('structures_paste_failed', { msg: r.error });
  log('panel', L('structures_undone', { id: n, killed: r.killed }));
  return r;
}

// ---------- Pegar automáticamente tras cada wipe ----------
function view() {
  return { auto: settings().auto, options: OPTIONS, remote: config.isRemote(), framework: config.get().server.framework, files: !!files.current() };
}
function setAuto(item, on) {
  const file = checkName(item.file);
  const entry = { file, x: num(item.x, -10000, 10000), z: num(item.z, -10000, 10000), rot: ((Math.round(Number(item.rot) || 0) % 360) + 360) % 360, lift: num(item.lift ?? 0, -50, 200), options: { ...OPTIONS, ...(item.options || {}) } };
  const key = (a) => `${a.file}@${Math.round(a.x)},${Math.round(a.z)}`;
  let auto = settings().auto.filter(a => key(a) !== key(entry));
  if (on) { if (auto.length >= 20) throw E('structures_auto_full', { n: 20 }); auto = [...auto, entry]; }
  settingsUpdate({ auto });
  return view();
}

// Tras un wipe, cuando el complemento vuelve a responder, se pegan las estructuras marcadas
let pendingAuto = false;
function markWiped() { if (settings().auto.length) pendingAuto = true; }
async function runAuto() {
  if (!pendingAuto) return;
  pendingAuto = false;
  for (const a of settings().auto) {
    try { await paste(a); await new Promise(r => setTimeout(r, 4000)); }
    catch (e) { log('panel', L('structures_auto_failed', { name: a.file, error: e.message })); }
  }
}
bus.on('bridge_ready', () => { if (pendingAuto) setTimeout(() => runAuto().catch(() => {}), 60000); });

module.exports = { list, upload, download, remove, paste, history, undo, view, setAuto, markWiped, runAuto, OPTIONS };
