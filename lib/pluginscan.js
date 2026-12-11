// Analizador de plugins: busca en el código de los .cs instalados lo típico de las puertas traseras
// de los plugins «leakeados» (darse dueño o permisos, ejecutar programas, cargar código oculto, robar la contraseña RCON,
// mandar datos a webs desconocidas). Es un análisis por patrones: avisa de lo sospechoso, no demuestra que haya malware.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const plugins = require('./plugins');
const files = require('./files');
const { log } = require('./bus');
const { E, L } = require('./i18n');

const BUNDLED_BRIDGE = path.join(__dirname, 'bridge', 'ScrapwardenBridge.cs');
const SEV = { high: 3, medium: 2, low: 1, info: 0 };

// Webs habituales y conocidas en plugins de Rust
const KNOWN_HOSTS = [
  'umod.org', 'oxidemod.org', 'carbonmod.gg', 'codefling.com', 'github.com', 'raw.githubusercontent.com', 'api.github.com',
  'discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com', 'cdn.discordapp.com',
  'steamcommunity.com', 'api.steampowered.com', 'steamcdn-a.akamaihd.net', 'avatars.steamstatic.com', 'avatars.akamai.steamstatic.com', 'store.steampowered.com',
  'rustmaps.com', 'api.rustmaps.com', 'rustlabs.com', 'wiki.facepunch.com', 'facepunch.com', 'rust.facepunch.com',
  'i.imgur.com', 'imgur.com', 'tebex.io', 'plugin.tebex.io', 'headless.tebex.io', 'battlemetrics.com', 'api.battlemetrics.com',
  'ipinfo.io', 'ip-api.com', 'proxycheck.io', 'iphub.info', 'gyazo.com', 'i.ibb.co', 'files.facepunch.com', 'localhost', '127.0.0.1',
];
const known = (host) => KNOWN_HOSTS.some(h => host === h || host.endsWith('.' + h));

const NET = /webrequest\.Enqueue|webrequests\.Enqueue|\bWebClient\b|\bHttpClient\b|UnityWebRequest|WebRequest\.Create|\bTcpClient\b|\bSocket\s*\(/;
const RULES = [
  { code: 'owner', sev: 'high', re: /ServerUsers\.Set\s*\(|["'`]\s*(ownerid|moderatorid)\b|\b(ownerid|moderatorid)\s+["']?\s*\+/i },
  { code: 'process', sev: 'high', re: /System\.Diagnostics\.Process\b|\bProcess\.Start\s*\(|\bProcessStartInfo\b/ },
  { code: 'assembly', sev: 'high', re: /\bAssembly\.(Load|LoadFrom|LoadFile|UnsafeLoadFrom)\s*\(|AppDomain\.CurrentDomain\.Load\s*\(|\bCSharpCodeProvider\b|\bCompileAssemblyFromSource\b/ },
  { code: 'rcon', sev: 'high', re: /rcon\.password|RCon\.Password|ConVar\.Rcon\b|Facepunch\.RCon|"rcon\.(password|port)"/i },
  { code: 'adminflag', sev: 'medium', re: /SetPlayerFlag\s*\(\s*BasePlayer\.PlayerFlags\.IsAdmin\s*,\s*true|\.Connection\.authLevel\s*=\s*[12]\b|net\.connection\.authLevel\s*=/ },
  { code: 'files', sev: 'medium', re: /\bFile\.(WriteAll\w*|Delete|Move|Copy|AppendAll\w*)\s*\(|\bDirectory\.(Delete|Move)\s*\(/ },
  { code: 'reflection', sev: 'low', re: /\.GetMethod\(\s*"[^"]+"\s*,\s*BindingFlags\.NonPublic|\bInvokeMember\s*\(/ },
];
const GRANT = /Grant(User|Group)Permission|AddUserGroup|UserGroup\.Add|usergroup\s+add|oxide\.grant|c\.grant|o\.grant|\.IsAdmin\b|ownerid|moderatorid|authLevel/i;
const STEAMID = /\b7656119\d{10}\b/g;

function stripComments(src) {
  // Quita comentarios /* */ y // conservando las líneas (para dar números de línea correctos)
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:"'])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
}

function analyze(name, src) {
  const findings = [];
  const add = (sev, code, line, text, extra = {}) => {
    if (findings.some(f => f.code === code && f.line === line)) return;
    findings.push({ sev, code, line, snippet: String(text || '').trim().slice(0, 160), ...extra });
  };
  const code = stripComments(src);
  const lines = code.split('\n');
  const usesNet = NET.test(code);
  lines.forEach((ln, i) => {
    for (const r of RULES) if (r.re.test(ln)) {
      const sev = r.code === 'rcon' && !usesNet ? 'medium' : r.sev;
      add(sev, r.code, i + 1, src.split('\n')[i]);
    }
    const ids = ln.match(STEAMID);
    if (ids) {
      // Un SteamID escrito a mano junto a dar permisos o dueño = puerta trasera clásica
      const ctx = lines.slice(Math.max(0, i - 3), i + 4).join('\n');
      if (GRANT.test(ctx)) add('high', 'steamid_grant', i + 1, src.split('\n')[i], { ids: [...new Set(ids)] });
      else add('info', 'steamid', i + 1, src.split('\n')[i], { ids: [...new Set(ids)] });
    }
    // Código oculto: textos base64 muy largos o cadenas llenas de \x / \u
    const b64 = ln.match(/"([A-Za-z0-9+/=]{300,})"/);
    if (b64) add(/FromBase64String/.test(code) ? 'high' : 'medium', 'obfuscated', i + 1, `"${b64[1].slice(0, 60)}…" (${b64[1].length})`);
    if ((ln.match(/\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}/g) || []).length > 20) add('medium', 'obfuscated', i + 1, ln.slice(0, 160));
  });
  // Webs a las que se conecta
  const hosts = new Set();
  for (const m of src.matchAll(/https?:\/\/([a-z0-9.-]+)(?::\d+)?/gi)) hosts.add(m[1].toLowerCase());
  const unknown = [...hosts].filter(h => !known(h));
  if (unknown.length) add(usesNet ? 'medium' : 'low', 'hosts', 0, unknown.join(', '), { hosts: unknown });
  // Base64 + carga de código = muy sospechoso aunque esté repartido
  if (/FromBase64String/.test(code) && RULES[2].re.test(code)) add('high', 'payload', 0, 'FromBase64String + Assembly.Load');
  findings.sort((a, b) => SEV[b.sev] - SEV[a.sev] || a.line - b.line);
  const top = findings[0]?.sev;
  const risk = top === 'high' ? 'high' : top === 'medium' ? 'medium' : top === 'low' ? 'low' : 'ok';
  return { risk, findings: findings.slice(0, 40) };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function scan() {
  const F = files.current();
  if (!F) throw E('remote_no_files');
  const d = plugins.rel();
  let bridgeHash = null;
  try { bridgeHash = sha(fs.readFileSync(BUNDLED_BRIDGE)); } catch { /* sin archivo empaquetado */ }
  const out = [];
  for (const [dir, enabled] of [[d.plugins, true], [d.disabled, false]]) {
    for (const e of await F.list(dir)) {
      if (e.dir || !e.name.endsWith('.cs')) continue;
      const name = e.name.slice(0, -3);
      let buf;
      try { buf = await F.read(`${dir}/${e.name}`); } catch { continue; }
      const src = buf.toString('utf8');
      const info = /\[Info\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"/.exec(src);
      // El complemento del propio panel, si es idéntico al que trae el panel, es de confianza
      if (name === 'ScrapwardenBridge' && bridgeHash && sha(buf) === bridgeHash) { out.push({ name, enabled, author: 'Scrapwarden', version: info?.[3] || null, risk: 'ok', trusted: true, findings: [] }); continue; }
      out.push({ name, enabled, author: info?.[2] || null, version: info?.[3] || null, size: buf.length, ...analyze(name, src) });
    }
  }
  const order = { high: 0, medium: 1, low: 2, ok: 3 };
  out.sort((a, b) => order[a.risk] - order[b.risk] || a.name.localeCompare(b.name));
  const counts = out.reduce((c, p) => { c[p.risk] = (c[p.risk] || 0) + 1; return c; }, {});
  log('panel', L('scan_done', { n: out.length, high: counts.high || 0, medium: counts.medium || 0 }));
  return { t: Date.now(), plugins: out, counts };
}

module.exports = { scan, analyze };
