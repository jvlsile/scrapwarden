// Mapas personalizados (.map hechos con RustEdit). Rust los carga con +server.levelurl y los jugadores
// los descargan de esa misma dirección al entrar, así que tiene que ser una URL pública.
// Opciones: subir el .map al panel, que lo sirve en /custommaps/<token>/<nombre>.map, o usar una URL
// externa (GitHub, Dropbox con descarga directa, tu web...).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { log } = require('./bus');
const { E, L } = require('./i18n');

const DIR = () => path.join(config.DATA_DIR, 'maps');
const INDEX = () => path.join(DIR(), 'index.json');
const MAX_SIZE = 600 * 1024 * 1024;
const NAME_RE = /^[\w .()-]{1,64}$/;

const settings = () => ({ publicUrl: '', ...(config.get().custommaps || {}) });
function readIndex() { try { return JSON.parse(fs.readFileSync(INDEX(), 'utf8')); } catch { return []; } }
function writeIndex(list) { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(INDEX(), JSON.stringify(list, null, 2)); }
const slug = (n) => n.replace(/[^\w.-]+/g, '_').replace(/\.map$/i, '').slice(0, 60) || 'map';

function checkName(n) {
  const s = String(n || '').trim().replace(/\.map$/i, '');
  if (!NAME_RE.test(s)) throw E('custommaps_bad_name');
  return s;
}
function base() {
  const u = settings().publicUrl;
  return u ? u.replace(/\/+$/, '') : '';
}
function urlOf(m) {
  if (m.url) return m.url;
  const b = base();
  return b ? `${b}/custommaps/${m.token}/${slug(m.name)}.map` : null;
}

function view() {
  const s = config.get().server;
  const list = readIndex().map(m => ({ id: m.id, name: m.name, size: m.size || null, at: m.at, external: !!m.url, url: urlOf(m) }));
  const current = s.levelurl ? (list.find(m => m.url === s.levelurl) || { name: null, url: s.levelurl }) : null;
  return { list, publicUrl: settings().publicUrl, levelurl: s.levelurl || '', current, remote: config.isRemote(), worldsize: s.worldsize, seed: s.seed, level: s.level };
}

function setPublicUrl(u) {
  const v = String(u || '').trim().replace(/\/+$/, '');
  if (v && !/^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*)?$/i.test(v)) throw E('custommaps_bad_url');
  config.update('custommaps', { ...settings(), publicUrl: v });
  return view();
}

// Un .map de Rust empieza por un entero de 4 bytes con la versión del formato (valores pequeños)
function looksLikeMap(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(4);
    if (fs.readSync(fd, b, 0, 4, 0) < 4) return false;
    const v = b.readUInt32LE(0);
    return v >= 1 && v <= 1000;
  } finally { fs.closeSync(fd); }
}

// Subida en streaming (los mapas pesan decenas o cientos de MB): el cuerpo es el archivo tal cual
function upload(req, rawName) {
  const name = checkName(rawName);
  const len = Number(req.headers['content-length'] || 0);
  if (len && len > MAX_SIZE) return Promise.reject(E('custommaps_too_big', { mb: MAX_SIZE / 1048576 }));
  fs.mkdirSync(DIR(), { recursive: true });
  const id = crypto.randomBytes(6).toString('hex');
  const tmp = path.join(DIR(), `${id}.part`);
  return new Promise((resolve, reject) => {
    let size = 0, failed = false;
    const out = fs.createWriteStream(tmp);
    const fail = (e) => { if (failed) return; failed = true; out.destroy(); fs.rm(tmp, { force: true }, () => {}); reject(e); };
    req.on('data', (c) => { size += c.length; if (size > MAX_SIZE) { fail(E('custommaps_too_big', { mb: MAX_SIZE / 1048576 })); req.destroy(); } });
    req.on('error', () => fail(E('custommaps_upload_failed')));
    out.on('error', () => fail(E('custommaps_upload_failed')));
    req.pipe(out);
    out.on('finish', () => {
      if (failed) return;
      try {
        if (size < 1024 || !looksLikeMap(tmp)) { fs.rmSync(tmp, { force: true }); return reject(E('custommaps_not_map')); }
        fs.renameSync(tmp, path.join(DIR(), `${id}.map`));
        const list = readIndex();
        list.unshift({ id, name, size, at: Date.now(), token: crypto.randomBytes(16).toString('hex') });
        writeIndex(list);
        log('panel', L('custommaps_uploaded', { name, mb: (size / 1048576).toFixed(1) }));
        resolve(view());
      } catch (e) { reject(e); }
    });
  });
}

function addExternal(v = {}) {
  const name = checkName(v.name);
  const url = String(v.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url) || url.length > 1000) throw E('custommaps_bad_url');
  const list = readIndex();
  list.unshift({ id: crypto.randomBytes(6).toString('hex'), name, url, at: Date.now() });
  writeIndex(list);
  return view();
}

function remove(id) {
  const list = readIndex();
  const m = list.find(x => x.id === id);
  if (!m) throw E('custommaps_not_found');
  if (config.get().server.levelurl && config.get().server.levelurl === urlOf(m)) throw E('custommaps_in_use');
  if (!m.url) fs.rmSync(path.join(DIR(), `${m.id}.map`), { force: true });
  writeIndex(list.filter(x => x.id !== id));
  return view();
}

// Se aplica en el próximo arranque del servidor (cambiar de mapa implica wipe)
function apply(id) {
  if (config.isRemote()) throw E('custommaps_remote');
  const m = readIndex().find(x => x.id === id);
  if (!m) throw E('custommaps_not_found');
  const url = urlOf(m);
  if (!url) throw E('custommaps_need_public');
  config.update('server', { levelurl: url });
  log('panel', L('custommaps_applied', { name: m.name }));
  return view();
}
function clear() {
  config.update('server', { levelurl: '' });
  log('panel', L('custommaps_cleared'));
  return view();
}

// GET /custommaps/:token/:file — público (los jugadores lo descargan al entrar). Sin token correcto, 404.
function serve(req, res) {
  const m = readIndex().find(x => x.token && x.token.length === String(req.params.token).length && crypto.timingSafeEqual(Buffer.from(x.token), Buffer.from(String(req.params.token))));
  const file = m && path.join(DIR(), `${m.id}.map`);
  if (!m || m.url || !fs.existsSync(file)) { res.status(404).end(); return; }
  const st = fs.statSync(file);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', st.size);
  res.setHeader('Content-Disposition', `attachment; filename="${slug(m.name)}.map"`);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  fs.createReadStream(file).pipe(res);
}

module.exports = { view, setPublicUrl, upload, addExternal, remove, apply, clear, serve };
