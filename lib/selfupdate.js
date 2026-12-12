// Actualización del panel con un botón.
//
// 1. Descarga el zip de la release (scrapwarden-<versión>.zip) desde GitHub y, si GitHub publica su
//    sha256, lo comprueba.
// 2. Guarda una copia de los archivos actuales en backups/panel/<versión>-<fecha>/.
// 3. Sustituye los archivos del panel. Nunca toca data/, server/, steamcmd/, backups/ ni node_modules/.
// 4. Ejecuta `npm install --omit=dev`. Si falla, restaura la copia y no reinicia nada.
// 5. Si el servidor de Rust lo había arrancado el panel, lo guarda y lo detiene (al reiniciar el
//    panel se cerraría igualmente) y deja una marca para volver a arrancarlo.
// 6. Reinicia el panel: con systemd o el .bat nuevo basta con salir; si no, lanza un proceso nuevo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const config = require('./config');
const { log, bus } = require('./bus');
const { E, L, errParam } = require('./i18n');
const update = require('./update');

const ROOT = path.join(__dirname, '..');
const REPO = 'jvlsile/scrapwarden';
// Lo que nunca se sustituye: datos, servidor, dependencias y el .bat (cmd.exe lo lee mientras corre)
const KEEP = new Set(['data', 'server', 'steamcmd', 'backups', 'node_modules', '.git', 'start-windows.bat']);
const MAX_ZIP = 50 * 1024 * 1024;
const RESUME_FILE = () => path.join(config.DATA_DIR, 'resume-server.json');
const RESTART_CODE = 75;

const state = { running: false, step: null, error: null, target: null };
const emit = () => bus.emit('selfupdate', view());

function blocked() {
  if (fs.existsSync(path.join(ROOT, '.git'))) return 'git';
  try { fs.accessSync(ROOT, fs.constants.W_OK); } catch { return 'readonly'; }
  return null;
}

function view() {
  return { ...state, blocked: blocked() };
}

function step(name) {
  state.step = name;
  log('panel', L('selfupdate_step_' + name, { v: state.target }));
  emit();
}

async function download(url, dest, digest) {
  const res = await fetch(url, { headers: { 'User-Agent': `Scrapwarden/${update.CURRENT}` }, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw E('selfupdate_download', { status: res.status });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ZIP) throw E('selfupdate_download', { status: 'size' });
  if (digest && /^sha256:[0-9a-f]{64}$/i.test(digest)) {
    const got = crypto.createHash('sha256').update(buf).digest('hex');
    if (got !== digest.slice(7).toLowerCase()) throw E('selfupdate_checksum');
  }
  fs.writeFileSync(dest, buf);
}

// Carpeta del zip que contiene el package.json del panel (normalmente «scrapwarden/»)
function findRoot(dir) {
  if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory());
  if (subs.length === 1) return findRoot(path.join(dir, subs[0].name));
  return null;
}

function npmInstall() {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const p = spawn(win ? 'npm.cmd' : 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: ROOT, shell: win, windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => { p.kill(); }, 10 * 60 * 1000);
    p.on('error', (e) => { clearTimeout(timer); reject(E('selfupdate_npm', { error: e.message })); });
    p.on('close', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(E('selfupdate_npm', { error: out.trim().split('\n').slice(-3).join(' ').slice(0, 300) }));
    });
  });
}

function copyEntry(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true });
}

// Copia de seguridad de lo que se va a sustituir; se conservan las 3 últimas
function backupCurrent(names) {
  const base = path.join(config.get().paths.backups, 'panel');
  const dir = path.join(base, `${update.CURRENT}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const n of names) if (fs.existsSync(path.join(ROOT, n))) fs.cpSync(path.join(ROOT, n), path.join(dir, n), { recursive: true });
  const old = fs.readdirSync(base).sort();
  for (const o of old.slice(0, Math.max(0, old.length - 3))) fs.rmSync(path.join(base, o), { recursive: true, force: true });
  return dir;
}

function restore(backupDir, names) {
  for (const n of names) {
    const src = path.join(backupDir, n);
    if (fs.existsSync(src)) copyEntry(src, path.join(ROOT, n));
    else fs.rmSync(path.join(ROOT, n), { recursive: true, force: true }); // no existía antes
  }
}

async function apply() {
  if (state.running) throw E('selfupdate_running');
  const why = blocked();
  if (why) throw E('selfupdate_blocked_' + why);
  const u = await update.check();
  if (!u.available) throw E('selfupdate_none');

  Object.assign(state, { running: true, error: null, target: u.latest, step: null });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scrapwarden-update-'));
  let backupDir = null, names = [];
  try {
    step('download');
    const rel = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/v${u.latest}`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Scrapwarden/${update.CURRENT}` }, signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.json() : null);
    const asset = rel?.assets?.find(a => /^scrapwarden-.*\.zip$/i.test(a.name));
    if (!asset) throw E('selfupdate_no_asset', { v: u.latest });
    if (!String(asset.browser_download_url || '').startsWith(`https://github.com/${REPO}/releases/download/`)) throw E('selfupdate_no_asset', { v: u.latest });
    const zipPath = path.join(tmp, 'update.zip');
    await download(asset.browser_download_url, zipPath, asset.digest);

    step('extract');
    const out = path.join(tmp, 'x');
    new AdmZip(zipPath).extractAllTo(out, true);
    const src = findRoot(out);
    const pkg = src && JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
    if (!pkg || pkg.name !== 'scrapwarden' || update.cmp(pkg.version, update.CURRENT) <= 0) throw E('selfupdate_bad_zip');

    step('install');
    names = fs.readdirSync(src).filter(n => !KEEP.has(n));
    backupDir = backupCurrent(names);
    try {
      for (const n of names) copyEntry(path.join(src, n), path.join(ROOT, n));
      await npmInstall();
    } catch (e) {
      restore(backupDir, names);
      throw e;
    }

    step('restart');
    const server = require('./server');
    if (!config.isRemote() && server.isManaged()) {
      fs.writeFileSync(RESUME_FILE(), JSON.stringify({ at: Date.now(), from: update.CURRENT }));
      await server.stop({ timeoutSec: 60 });
    }
    setTimeout(restartProcess, 1500);
    return view();
  } catch (e) {
    state.running = false;
    state.error = e.code || e.message;
    log('panel', L('selfupdate_failed', { error: errParam(e) }));
    emit();
    throw e;
  } finally {
    fs.rm(tmp, { recursive: true, force: true }, () => {});
  }
}

function restartProcess() {
  log('panel', L('selfupdate_restarting'));
  // systemd (Restart=always) o el .bat con bucle: basta con salir y nos vuelven a lanzar
  if (process.env.INVOCATION_ID || process.env.SCRAPWARDEN_SUPERVISOR) return process.exit(RESTART_CODE);
  // Sin supervisor: se lanza un panel nuevo, que reintenta el puerto hasta que este lo suelte
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT, detached: true, stdio: 'ignore', env: { ...process.env, SCRAPWARDEN_RESTARTED: '1' },
  });
  child.unref();
  process.exit(0);
}

// Al arrancar tras una actualización: vuelve a encender el servidor si se apagó para actualizar
function resumeServerIfNeeded() {
  let flag;
  try { flag = JSON.parse(fs.readFileSync(RESUME_FILE(), 'utf8')); } catch { return false; }
  fs.rmSync(RESUME_FILE(), { force: true });
  if (!flag || Date.now() - flag.at > 30 * 60 * 1000) return false; // marca antigua: no se usa
  log('panel', L('selfupdate_done', { from: flag.from, v: update.CURRENT }));
  return true;
}

module.exports = { apply, view, resumeServerIfNeeded, restartProcess, RESTART_CODE };
